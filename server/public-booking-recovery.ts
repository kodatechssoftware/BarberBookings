import { createHash, createHmac, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { auditLogs } from "@shared/schema";
import type {
  BookingMaintenanceSchedule, BookingOutcome, BookingPolicy, BookingReceipt,
  BookingRecoveryMode, BookingResult, BookingSelection,
} from "@shared/public-booking-recovery";
import { db } from "./db";
import { appointmentNotificationEventsEnabled } from "./runtime-environment";

type BookingTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

const schemaName = process.env.DATABASE_SCHEMA?.trim() || "public";
const schema = sql.identifier(schemaName);
const attempts = sql`${schema}.public_booking_attempts`;
const maintenance = sql`${schema}.public_booking_maintenance`;
const rollout = sql`${schema}.public_booking_rollout`;
export const recoveryMode = (process.env.PUBLIC_BOOKING_RECOVERY_MODE || "off") as BookingRecoveryMode;
const admissionLockNamespace = 37_701;
const rateLimitLockNamespace = 37_702;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const issuanceLimit = 40;

export const bookingSelectionSchema = z.object({
  serviceId: z.number().int().positive(),
  barberId: z.number().int().nonnegative(),
  startTime: z.string().datetime({ offset: true }),
}).strict();

export const maintenanceUpdateSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reopen"), revision: z.number().int().nonnegative() }).strict(),
  z.object({
    action: z.literal("schedule"),
    revision: z.number().int().nonnegative(),
    warnAt: z.string().datetime({ offset: true }),
    stopAdmissionAt: z.string().datetime({ offset: true }),
    closeAt: z.string().datetime({ offset: true }),
    message: z.string().trim().min(1).max(300),
  }).strict(),
]);

type MaintenanceUpdate = z.infer<typeof maintenanceUpdateSchema>;
type PolicyRow = {
  revision: number; warn_at: Date | null; stop_admission_at: Date | null;
  close_at: Date | null; message: string | null; observed_at: Date;
};
type AttemptRow = {
  service_id: number; barber_preference: number; starts_at: Date; request_hash: string | null;
  admit_until: Date; recover_until: Date; observed_at: Date; outcome: BookingOutcome | null;
};

export class BookingRecoveryError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

const unavailable = () => new BookingRecoveryError(404, "ATTEMPT_UNKNOWN", "Não foi possível localizar a tentativa.");
const expired = () => new BookingRecoveryError(410, "ATTEMPT_EXPIRED", "A tentativa expirou sem criar uma marcação.");
const blocked = () => new BookingRecoveryError(503, "BOOKING_MAINTENANCE", "As novas marcações estão temporariamente indisponíveis.");

export type BookingWriteContext = "legacy" | "public-recovery" | "public-reschedule" | "admin";

export async function setBookingWriteContext(tx: BookingTransaction, source: BookingWriteContext) {
  await tx.execute(sql`SELECT set_config('barberbookings.appointment_write', ${source}, true)`);
}

export async function bookingWriteFenceEnabled(tx: typeof db | BookingTransaction = db): Promise<boolean> {
  const { rows: [state] } = await tx.execute<{ enforced: boolean; installed: boolean }>(sql`
    SELECT enforced_at IS NOT NULL AS enforced, EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = to_regclass(format('%I.appointments', ${schemaName}::text))
        AND tgname = 'public_booking_write_fence' AND tgenabled IN ('O', 'A')
    ) AS installed FROM ${rollout} WHERE singleton
  `);
  if (!state?.installed) throw new Error("Booking write fence is absent or disabled");
  return state.enforced;
}

export async function assertBookingRecoveryReady() {
  if (!["off", "optional", "required"].includes(recoveryMode)) {
    throw new Error("PUBLIC_BOOKING_RECOVERY_MODE must be off, optional or required");
  }
  if (recoveryMode === "off") {
    if (process.env.USE_MEMORY_STORAGE !== "true") {
      const { rows: [result] } = await db.execute<{ present: boolean }>(sql`
        SELECT to_regclass(format('%I.public_booking_rollout', ${schemaName}::text)) IS NOT NULL AS present
      `);
      if (result.present && await bookingWriteFenceEnabled()) {
        throw new Error("The database requires booking recovery. Keep an optional or required artifact available.");
      }
    }
    return;
  }
  if (process.env.USE_MEMORY_STORAGE === "true" || !appointmentNotificationEventsEnabled || !process.env.SESSION_SECRET) {
    throw new Error("Booking recovery requires PostgreSQL, the appointment notification outbox and SESSION_SECRET");
  }
  // Inspect the actual runtime grants. Supabase Data API roles are intentionally excluded.
  const { rows } = await db.execute<{ ready: boolean }>(sql`
    SELECT NOT row_security_active(c.oid)
      AND has_table_privilege(c.oid, 'SELECT') AND has_table_privilege(c.oid, 'INSERT')
      AND has_table_privilege(c.oid, 'UPDATE')
      AND (c.relname <> 'public_booking_attempts' OR has_table_privilege(c.oid, 'DELETE')) AS ready
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${process.env.DATABASE_SCHEMA?.trim() || "public"}
      AND c.relname IN ('public_booking_attempts', 'public_booking_maintenance')
  `);
  if (rows.length !== 2 || rows.some((row) => !row.ready)) {
    throw new Error("Booking recovery tables are missing or unavailable to the runtime role");
  }
  const { rows: [writer] } = await db.execute<{ trusted: boolean }>(sql`
    SELECT r.rolname NOT IN ('anon', 'authenticated', 'service_role')
      AND (r.rolsuper OR pg_has_role(r.oid, c.relowner, 'USAGE')) AS trusted
    FROM pg_roles r
    JOIN pg_class c ON c.oid = to_regclass(format('%I.public_booking_rollout', ${schemaName}::text))
    WHERE r.rolname = current_user
  `);
  if (!writer?.trusted) throw new Error("The runtime role is not a trusted booking writer");
  if (!await bookingWriteFenceEnabled() && recoveryMode === "required") {
    throw new Error("Enable the database write fence before starting in required mode");
  }
}

export function bookingAttemptKey(header: string | undefined) {
  if (!header || !tokenPattern.test(header)) throw unavailable();
  return createHash("sha256").update(header).digest("hex");
}

export function bookingRequestHash(token: string, selection: BookingSelection, recipient: {
  name: string; phone: string; email: string | null; whatsappOptIn: boolean; smsOptIn?: boolean;
}) {
  return createHmac("sha256", token).update(JSON.stringify([
    selection.serviceId, selection.barberId, new Date(selection.startTime).toISOString(),
    recipient.name, recipient.phone, recipient.email, recipient.whatsappOptIn,
    ...(recipient.smsOptIn === undefined ? [] : [recipient.smsOptIn]),
  ])).digest("hex");
}

async function readPolicy(locationId: number, tx: typeof db | BookingTransaction = db): Promise<PolicyRow> {
  const { rows } = await tx.execute<{
    revision: number | null; warn_at: string | null; stop_admission_at: string | null;
    close_at: string | null; message: string | null; observed_at: string;
  }>(sql`
    SELECT m.revision, m.warn_at, m.stop_admission_at, m.close_at, m.message, clock_timestamp() AS observed_at
    FROM (SELECT ${locationId}::integer AS id) AS location
    LEFT JOIN ${maintenance} m ON m.location_id = location.id
  `);
  const row = rows[0];
  return { ...row, revision: row.revision ?? 0, warn_at: row.warn_at ? new Date(row.warn_at) : null,
    stop_admission_at: row.stop_admission_at ? new Date(row.stop_admission_at) : null,
    close_at: row.close_at ? new Date(row.close_at) : null, observed_at: new Date(row.observed_at) };
}

function phaseFor(row: PolicyRow): BookingPolicy["phase"] {
  if (row.close_at && row.observed_at >= row.close_at) return "closed";
  if (row.stop_admission_at && row.observed_at >= row.stop_admission_at) return "draining";
  if (row.warn_at && row.observed_at >= row.warn_at) return "warning";
  return "open";
}

export async function publicBookingPolicy(locationId: number): Promise<BookingPolicy> {
  if (recoveryMode === "off" || !await bookingWriteFenceEnabled()) {
    return { mode: recoveryMode, phase: "open", message: null };
  }
  const row = await readPolicy(locationId);
  const phase = phaseFor(row);
  return { mode: "required", phase, message: phase === "open" ? null : row.message };
}

export async function lockBookingAdmission(tx: BookingTransaction, locationId: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${admissionLockNamespace}, ${locationId})`);
}

export async function issueBookingAttempt(locationId: number, selection: BookingSelection, ip: string) {
  const token = randomBytes(32).toString("base64url");
  const key = bookingAttemptKey(token);
  const issuer = createHmac("sha256", process.env.SESSION_SECRET!).update(`booking-issuance:${ip}`).digest("hex");
  return db.transaction(async (tx) => {
    await lockBookingAdmission(tx, locationId);
    await bookingWriteFenceEnabled(tx);
    const startTime = new Date(selection.startTime);
    if (startTime <= new Date()) {
      throw new BookingRecoveryError(400, "INVALID_BOOKING_TIME", "Escolha uma data e hora futuras.");
    }
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${rateLimitLockNamespace}, hashtext(${issuer}))`);
    const { rows: [counts] } = await tx.execute<{ count: number }>(sql`
      SELECT count(*)::integer AS count FROM ${attempts}
      WHERE location_id = ${locationId} AND issuer_hash = ${issuer}
        AND created_at >= clock_timestamp() - interval '30 minutes'
    `);
    if (counts.count >= issuanceLimit) {
      throw new BookingRecoveryError(429, "BOOKING_RATE_LIMIT", "Aguarde antes de iniciar outra tentativa.");
    }
    await tx.execute(sql`
      DELETE FROM ${attempts}
      WHERE token_hash IN (
        SELECT token_hash FROM ${attempts} WHERE recover_until <= clock_timestamp()
        ORDER BY recover_until LIMIT 100 FOR UPDATE SKIP LOCKED
      )
    `);
    const { rows: [row] } = await tx.execute<{ admit_until: string }>(sql`
      WITH admission_clock AS MATERIALIZED (SELECT clock_timestamp() AS admitted_at)
      INSERT INTO ${attempts} (token_hash, location_id, service_id, barber_preference, starts_at, issuer_hash,
        created_at, admit_until, recover_until)
      SELECT ${key}, ${locationId}, ${selection.serviceId}, ${selection.barberId}, ${startTime.toISOString()}::timestamptz,
        ${issuer}, admitted_at, admitted_at + interval '30 minutes', admitted_at + interval '48 hours 30 minutes'
      FROM admission_clock
      WHERE NOT EXISTS (
        SELECT 1 FROM ${maintenance} WHERE location_id = ${locationId} AND stop_admission_at <= admitted_at
      )
      RETURNING admit_until
    `);
    if (!row) throw blocked();
    return { token, admitUntil: new Date(row.admit_until).toISOString() };
  });
}

// Read the database clock after obtaining the row lock. While a request holds
// that lock a status lookup must never interpret an expired admission as failure.
async function lockedAttempt(tx: BookingTransaction, locationId: number, key: string, nowait = false) {
  const { rows } = await tx.execute<Omit<AttemptRow, "starts_at" | "admit_until" | "recover_until" | "observed_at"> & {
    starts_at: string; admit_until: string; recover_until: string;
  }>(sql`
    SELECT service_id, barber_preference, starts_at, request_hash, admit_until, recover_until, outcome
    FROM ${attempts} WHERE token_hash = ${key} AND location_id = ${locationId}
    ${nowait ? sql`FOR SHARE NOWAIT` : sql`FOR UPDATE`}
  `);
  if (!rows[0]) throw unavailable();
  const { rows: [clock] } = await tx.execute<{ observed_at: string }>(sql`SELECT clock_timestamp() AS observed_at`);
  const stored = rows[0];
  const row: AttemptRow = { ...stored, starts_at: new Date(stored.starts_at), admit_until: new Date(stored.admit_until),
    recover_until: new Date(stored.recover_until), observed_at: new Date(clock.observed_at) };
  if (row.observed_at >= row.recover_until) throw unavailable();
  return row;
}

export async function recoverBooking(locationId: number, key: string): Promise<BookingResult> {
  try {
    return await db.transaction(async (tx) => {
      const row = await lockedAttempt(tx, locationId, key, true);
      return row.outcome ?? { state: row.observed_at >= row.admit_until ? "expired" : "pending" };
    });
  } catch (error) {
    const pgError = (error as { cause?: { code?: string }; code?: string });
    if ((pgError.cause?.code ?? pgError.code) === "55P03") return { state: "pending" };
    throw error;
  }
}

export type BookingAttemptContext = { key: string; locationId: number; requestHash: string };

function assertRequestMatches(row: AttemptRow, requestHash: string, selection?: BookingSelection) {
  if ((row.request_hash && row.request_hash !== requestHash)
    || (selection && (row.service_id !== selection.serviceId || row.barber_preference !== selection.barberId
      || row.starts_at.getTime() !== Date.parse(selection.startTime)))) {
    throw new BookingRecoveryError(409, "ATTEMPT_DATA_MISMATCH", "Esta tentativa já está associada a outros dados.");
  }
}

export async function bindBookingAttempt(context: BookingAttemptContext, selection: BookingSelection) {
  return db.transaction(async (tx) => {
    const row = await lockedAttempt(tx, context.locationId, context.key);
    assertRequestMatches(row, context.requestHash, selection);
    if (row.outcome) return row.outcome;
    if (row.observed_at >= row.admit_until) throw expired();
    if (!row.request_hash) {
      await tx.execute(sql`UPDATE ${attempts} SET request_hash = ${context.requestHash} WHERE token_hash = ${context.key}`);
    }
    return null;
  });
}

export async function finishBookingAttempt(
  context: BookingAttemptContext,
  finish: (tx: BookingTransaction) => Promise<BookingOutcome> | BookingOutcome,
): Promise<BookingOutcome> {
  return db.transaction(async (tx) => {
    await lockBookingAdmission(tx, context.locationId);
    const row = await lockedAttempt(tx, context.locationId, context.key);
    assertRequestMatches(row, context.requestHash);
    if (row.outcome) return row.outcome;
    if (row.observed_at >= row.admit_until) throw expired();
    if (await bookingWriteFenceEnabled(tx) && phaseFor(await readPolicy(context.locationId, tx)) === "closed") throw blocked();

    const outcome = await finish(tx);
    await tx.execute(sql`
      UPDATE ${attempts} SET outcome = ${JSON.stringify(outcome)}::jsonb,
        recover_until = greatest(recover_until, clock_timestamp() + interval '48 hours')
      WHERE token_hash = ${context.key}
    `);
    return outcome;
  });
}

export function bookingReceipt(appointment: {
  id: number; locationId: number; startTime: Date | string; barberId: number; serviceId: number | null;
}): BookingReceipt {
  if (appointment.serviceId === null) throw new Error("Public booking receipt requires a service");
  return {
    id: appointment.id, locationId: appointment.locationId, barberId: appointment.barberId,
    serviceId: appointment.serviceId, startTime: new Date(appointment.startTime).toISOString(),
  };
}

function scheduleFrom(row: PolicyRow): BookingMaintenanceSchedule | null {
  if (!row.warn_at || !row.stop_admission_at || !row.close_at || !row.message) return null;
  return { revision: row.revision, warnAt: row.warn_at.toISOString(), stopAdmissionAt: row.stop_admission_at.toISOString(),
    closeAt: row.close_at.toISOString(), message: row.message };
}

export async function getBookingMaintenance(locationId: number) {
  const row = await readPolicy(locationId);
  return { revision: row.revision, phase: phaseFor(row), schedule: scheduleFrom(row) };
}

export async function updateBookingMaintenance(
  locationId: number,
  actor: { actorId: number | null; actorName: string | null; actorUserId?: number | null },
  update: MaintenanceUpdate,
) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${admissionLockNamespace}, ${locationId})`);
    if (!await bookingWriteFenceEnabled(tx)) {
      throw new BookingRecoveryError(409, "BOOKING_FENCE_REQUIRED", "Ative primeiro a proteção de escrita da base de dados.");
    }
    const row = await readPolicy(locationId, tx);
    if (update.revision !== row.revision) {
      throw new BookingRecoveryError(409, "MAINTENANCE_CHANGED", "A configuração mudou. Atualize a página.");
    }
    if (update.action === "reopen" && !row.close_at) {
      throw new BookingRecoveryError(409, "MAINTENANCE_NOT_SCHEDULED", "As marcações já estão abertas.");
    }
    const schedule = update.action === "schedule" ? update : null;
    if (schedule) {
      const warn = Date.parse(schedule.warnAt);
      const stop = Date.parse(schedule.stopAdmissionAt);
      const close = Date.parse(schedule.closeAt);
      if (phaseFor(row) !== "open" || warn < row.observed_at.getTime() || warn >= stop || stop >= close) {
        throw new BookingRecoveryError(400, "INVALID_MAINTENANCE", "Indique datas futuras por ordem de aviso, pausa e fecho.");
      }
    }
    const revision = update.revision + 1;
    await tx.execute(sql`
      INSERT INTO ${maintenance} (location_id, revision, warn_at, stop_admission_at, close_at, message)
      VALUES (${locationId}, ${revision}, ${schedule?.warnAt ?? null}::timestamptz,
        ${schedule?.stopAdmissionAt ?? null}::timestamptz, ${schedule?.closeAt ?? null}::timestamptz, ${schedule?.message ?? null})
      ON CONFLICT (location_id) DO UPDATE SET revision = excluded.revision, warn_at = excluded.warn_at,
        stop_admission_at = excluded.stop_admission_at, close_at = excluded.close_at, message = excluded.message
    `);
    await tx.insert(auditLogs).values({
      actorType: "admin", ...actor, locationId, action: `public_booking_maintenance.${update.action}`,
      entityType: "location", entityId: locationId, summary: "Alteração da manutenção das marcações públicas",
      metadata: JSON.stringify({ locationId, revision, previous: scheduleFrom(row), next: schedule }),
    });
    return { revision, phase: "open", schedule: schedule ? { ...schedule, revision } : null };
  });
}
