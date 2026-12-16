import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { appointmentReceiptHref, appointmentReceiptPath, appointmentReceiptTokenPattern } from "@shared/appointment-receipts";
import { getPublicBaseUrl } from "./public-url";

export type ReceiptSubject = { kind: "request" | "appointment"; id: number; locationId: number };
type ReceiptRow = { nonce: string; token_digest: string; expires_at: Date; public_reference: string; public_replay: boolean };
type ReceiptDatabase = Pick<PoolClient, "query">;

export function receiptTable(name: string) {
  const schema = process.env.DATABASE_SCHEMA?.trim() || "public";
  return `"${schema.replaceAll('"', '""')}"."${name}"`;
}

export async function appointmentReceiptsEnabled(database: ReceiptDatabase, locationId: number) {
  const result = await database.query<{ enabled: boolean }>(`
    SELECT to_jsonb(location)->>'appointment_receipts_enabled' = 'true' AS enabled
    FROM ${receiptTable("locations")} location WHERE id = $1 AND is_active
  `, [locationId]);
  return result.rows[0]?.enabled === true;
}

export function digestAppointmentReceipt(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function receiptToken(subject: ReceiptSubject, nonce: string) {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("Missing session secret for Beauty receipt issuance");
  return createHmac("sha256", secret)
    .update(`beauty-appointment-receipt:v1:${subject.locationId}:${subject.kind}:${subject.id}:${nonce}`)
    .digest("base64url");
}

function subjectColumn(kind: ReceiptSubject["kind"]) {
  return kind === "request" ? "request_id" : "appointment_id";
}

async function loadActiveReceipt(database: ReceiptDatabase, subject: ReceiptSubject) {
  const result = await database.query<ReceiptRow>(`
    SELECT nonce, token_digest, expires_at, public_reference, public_replay
    FROM ${receiptTable("beauty_appointment_receipts")}
    WHERE ${subjectColumn(subject.kind)} = $1 AND location_id = $2 AND revoked_at IS NULL AND expires_at > now()
  `, [subject.id, subject.locationId]);
  return result.rows[0];
}

function materializeReceipt(subject: ReceiptSubject, row: ReceiptRow | undefined) {
  if (!row) return null;
  const token = receiptToken(subject, row.nonce);
  return digestAppointmentReceipt(token) === row.token_digest
    ? { token, expiresAt: row.expires_at.toISOString(), reference: row.public_reference }
    : null;
}

export async function replayPublicRequestReceipt(database: ReceiptDatabase, subject: ReceiptSubject) {
  const row = await loadActiveReceipt(database, subject);
  return row?.public_replay ? materializeReceipt(subject, row) : null;
}

// The caller locks the subject row (or is creating it in this transaction).
export async function issueAppointmentReceipt(
  client: PoolClient, subject: ReceiptSubject, options: { rotate?: boolean; publicReplay?: boolean } = {},
) {
  if (!options.rotate) {
    const active = materializeReceipt(subject, await loadActiveReceipt(client, subject));
    if (active) return active;
  }
  const nonce = randomBytes(32).toString("hex");
  const token = receiptToken(subject, nonce);
  const column = subjectColumn(subject.kind);
  const { rows } = await client.query<{ expires_at: Date; public_reference: string }>(`
    INSERT INTO ${receiptTable("beauty_appointment_receipts")}
      (${column}, location_id, nonce, token_digest, expires_at, public_replay, public_reference)
    VALUES ($1, $2, $3, $4, now() + interval '365 days', $5, $6)
    ON CONFLICT (${column}) DO UPDATE SET location_id = EXCLUDED.location_id,
      nonce = EXCLUDED.nonce, token_digest = EXCLUDED.token_digest,
      expires_at = EXCLUDED.expires_at, revoked_at = NULL, public_replay = EXCLUDED.public_replay
    RETURNING expires_at, public_reference
  `, [subject.id, subject.locationId, nonce, digestAppointmentReceipt(token), options.publicReplay === true,
    randomBytes(8).toString("hex").toUpperCase()]);
  return { token, expiresAt: rows[0].expires_at.toISOString(), reference: rows[0].public_reference };
}

export async function issueAdminAppointmentReceipt(
  pool: Pool, subject: ReceiptSubject, rotate: boolean,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const request = await client.query<{ id: number; appointment_id: number | null }>(`
      SELECT id, appointment_id FROM ${receiptTable("appointment_requests")}
      WHERE location_id = $1 AND ${subject.kind === "request" ? "id" : "appointment_id"} = $2
      FOR UPDATE
    `, [subject.locationId, subject.id]);
    const appointmentId = subject.kind === "appointment" ? subject.id : request.rows[0]?.appointment_id;
    if (subject.kind === "request" && !request.rowCount) return null;
    if (appointmentId) {
      const appointment = await client.query(`
        SELECT id FROM ${receiptTable("appointments")}
        WHERE id = $1 AND location_id = $2 AND (
          service_id IS NOT NULL OR service_name_snapshot IS NOT NULL OR service_price_cents_snapshot IS NOT NULL
          OR EXISTS (SELECT 1 FROM ${receiptTable("appointment_service_sets")} WHERE appointment_id = $1)
        )
        FOR UPDATE
      `, [appointmentId, subject.locationId]);
      if (!appointment.rowCount) return null;
    }
    const canonical = request.rows[0] ? { ...subject, kind: "request" as const, id: request.rows[0].id } : subject;
    const link = await issueAppointmentReceipt(client, canonical, { rotate });
    await client.query("COMMIT");
    return link;
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

export async function getReceiptEmailUrl(
  database: ReceiptDatabase, kind: ReceiptSubject["kind"], id: number, recipient: string,
) {
  try {
    return await loadReceiptUrl(database, kind, id, "customer_email", recipient);
  } catch {
    // This optional link must not stop an otherwise eligible notification.
    console.warn("Beauty receipt link unavailable for email.");
    return undefined;
  }
}

export async function getAppointmentReceiptSmsUrl(database: ReceiptDatabase, id: number, recipient: string) {
  const url = await loadReceiptUrl(database, "appointment", id, "customer_phone", recipient);
  if (!url || !URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  return parsed.protocol === "https:" && parsed.pathname === appointmentReceiptPath && !parsed.search
    && !parsed.username && !parsed.password && parsed.hash.startsWith("#ref=")
    && appointmentReceiptTokenPattern.test(parsed.hash.slice(5)) ? url : undefined;
}

async function loadReceiptUrl(
  database: ReceiptDatabase, kind: ReceiptSubject["kind"], id: number,
  contact: "customer_phone" | "customer_email", recipient: string,
) {
  const subjectTable = kind === "request" ? "appointment_requests" : "appointments";
  const enabled = await database.query(`
    SELECT 1 FROM ${receiptTable(subjectTable)} subject
    JOIN ${receiptTable("locations")} location ON location.id = subject.location_id
    WHERE subject.id = $1 AND to_jsonb(location)->>'appointment_receipts_enabled' = 'true'
  `, [id]);
  if (!enabled.rowCount) return undefined;
  // Match the current contact and active capability in the same snapshot. A concurrent
  // contact change revokes any link already read before the change.
  const join = kind === "request"
    ? "receipt.request_id = subject.id"
    : "(receipt.appointment_id = subject.id OR receipt.request_id = request.id)";
  const pendingRequest = kind === "request" ? "AND subject.appointment_id IS NULL" : "";
  const result = await database.query<ReceiptRow & { location_id: number; request_id: number | null }>(`
    SELECT receipt.* FROM ${receiptTable(subjectTable)} subject
    ${kind === "appointment" ? `LEFT JOIN ${receiptTable("appointment_requests")} request
      ON request.appointment_id = subject.id AND request.location_id = subject.location_id` : ""}
    JOIN ${receiptTable("beauty_appointment_receipts")} receipt ON ${join} AND receipt.location_id = subject.location_id
    WHERE subject.id = $1 AND subject.${contact} = $2 ${pendingRequest}
      AND receipt.revoked_at IS NULL AND receipt.expires_at > now()
  `, [id, recipient]);
  const row = result.rows[0];
  if (!row) return undefined;
  const subject = row.request_id === null ? { kind: "appointment" as const, id } : { kind: "request" as const, id: row.request_id };
  const receipt = materializeReceipt({ ...subject, locationId: row.location_id }, row);
  return receipt ? `${getPublicBaseUrl()}${appointmentReceiptHref(receipt.token)}` : undefined;
}
