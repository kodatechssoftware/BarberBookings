import { effectiveSmsConsent } from "./booking-consent";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { smsAllowsEmail, type AppointmentSmsStatus } from "@shared/appointment-sms";
import { appointmentCommunicationEventTypes, type AppointmentCommunicationEventType } from "@shared/appointment-communications";
import { normalizePhoneNumber } from "@shared/phone-countries";
import { notificationTable as table, notificationManualContactSql, notificationSuppressedSql } from "./notification-sms-profile";
import { isAppointmentReminderDeliveryWindow } from "./appointment-reminders";
import { classifyMetaAppointmentError } from "./meta-appointment-errors";
import { measureSmsSegments, type SmsOutcome, type SmsProvider, type SmsReceipt, type SmsSubmission } from "./sms-provider";
import { formatAppointmentSms } from "./appointment-sms-message";

type PilotLimits = {
  monthlySegments: number;
  monthlyBudgetEurMicros: number;
  segmentCostEurMicros: number;
  hourlyMessages: number;
  dailyMessages: number;
  dailyPerContact: number;
  perAppointment: number;
  spikeWindowMinutes: number;
  spikeMinimumFailures: number;
  spikeFailurePercent: number;
};

const eurMicrosPerCent = 10_000;
const budgetedCostSql = "coalesce(charged_cost_eur_micros, estimated_cost_eur_micros, estimated_cost_cents::bigint * 10000)";
const defaultLimits: PilotLimits = {
  monthlySegments: 100,
  monthlyBudgetEurMicros: 8_000_000,
  segmentCostEurMicros: 80_000,
  hourlyMessages: 10,
  dailyMessages: Number.MAX_SAFE_INTEGER,
  dailyPerContact: 2,
  perAppointment: 3,
  spikeWindowMinutes: 60,
  spikeMinimumFailures: 5,
  spikeFailurePercent: 50,
};

export type SmsPilotPolicy = {
  enabled?: boolean;
  businessKey: string;
  // Identifies the provider account used by this engine. It is not a credential.
  providerKey?: string;
  businessTimeZone?: string;
  locationIds: readonly number[];
  eligibleFrom: Date;
  eventTypes?: readonly AppointmentCommunicationEventType[];
  contactKeySecret: string;
  submissionTimeoutMs?: number;
  limits?: Partial<PilotLimits & { monthlyCents: number; segmentCostCents: number }>;
};

type LockedEvent = {
  id: number;
  appointment_id: number;
  location_id: number;
  event_type: AppointmentCommunicationEventType;
  event_revision: number;
  booking_sms: boolean | null;
  silent_booking: boolean;
  event_created: Date;
  start_time: Date;
  available_at: Date;
  timezone: string;
  location_name: string;
  service_name: string | null;
  new_barber: string | null;
  customer_phone: string | null;
  whatsapp_status: string;
  provider_status: string | null;
  error_code: string | null;
  email_status: string;
  email_attempted_at: Date | null;
  current: boolean;
  manual: boolean;
  suppressed: boolean;
  whatsapp_delivered: boolean;
};

type Attempt = {
  id: string;
  event_id: number;
  status: AppointmentSmsStatus;
  contact_key: string | null;
  provider: string;
  provider_message_id: string | null;
  provider_part_id: string | null;
  started_at: Date | null;
  reserved_at: Date;
  budget_month: string;
  segments: number;
};

type Reservation = { decision: "email" | "hold" } | { attemptId: string; eventId: number; body: string };

export function smsContactKey(policy: Pick<SmsPilotPolicy, "businessKey" | "contactKeySecret">, recipient: string) {
  return createHmac("sha256", policy.contactKeySecret).update(policy.businessKey).update("\0").update(recipient).digest("hex");
}

function isPilotEvent(policy: SmsPilotPolicy, event: LockedEvent) {
  return policy.locationIds.includes(event.location_id) && event.event_created >= policy.eligibleFrom;
}

function canSubmit(event: LockedEvent, now: Date) {
  if (!event.current || event.suppressed || event.manual || event.whatsapp_delivered || event.email_attempted_at) return false;
  if (!["not_needed", "pending"].includes(event.email_status)) return false;
  if (event.whatsapp_status !== "skipped" && (event.whatsapp_status !== "failed"
    || event.provider_status === "META_CONFIGURATION" || classifyMetaAppointmentError(event.error_code) !== "definitive")) return false;
  if (event.event_type === "appointment_cancelled") {
    return now.getTime() - event.event_created.getTime() < 86_400_000;
  }
  if (event.start_time <= now) return false;
  return event.event_type !== "appointment_reminder_day_before"
    || isAppointmentReminderDeliveryWindow(event.start_time, event.available_at, event.timezone, now);
}

async function transaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function lockEvent(client: PoolClient, id: number) {
  // Booking mutations lock the appointment first. Follow its lock order and read
  // current contact, QA classification and receipt evidence after both locks.
  await client.query(`
    SELECT a.id FROM ${table("appointments")} a
    JOIN ${table("appointment_notification_events")} e ON e.appointment_id = a.id
    WHERE e.id = $1 FOR UPDATE OF a
  `, [id]);
  const locked = await client.query(`SELECT id FROM ${table("appointment_notification_events")} WHERE id = $1 FOR UPDATE`, [id]);
  return Boolean(locked.rowCount);
}

async function readEvent(client: PoolClient, id: number) {
  const result = await client.query<LockedEvent>(`
    SELECT e.id, e.appointment_id, a.location_id, e.event_type, e.event_revision,
      consent.location_id=a.location_id AND consent.selected_action='silent'
        AND consent.contact_changed_at IS NULL AS silent_booking,
      CASE WHEN consent.contact_changed_at IS NOT NULL OR consent.location_id <> a.location_id
        THEN false ELSE consent.sms_opt_in END AS booking_sms,
      e.created_at AT TIME ZONE 'UTC' AS event_created, e.available_at AT TIME ZONE 'UTC' AS available_at,
      a.start_time AT TIME ZONE 'UTC' AS start_time, a.customer_phone,
      l.timezone, l.name AS location_name,
      CASE WHEN e.payload_snapshot->>'barberChanged' = 'true' THEN coalesce(b.name, '') END AS new_barber,
      coalesce(nullif(a.service_name_snapshot, ''), service.name) AS service_name, e.whatsapp_status, e.provider_status, e.error_code,
      e.email_status, e.email_attempted_at,
      (e.event_revision = a.notification_revision AND e.appointment_start_time = a.start_time
        AND CASE WHEN e.event_type = 'appointment_cancelled' THEN a.status IN ('cancelled', 'late_cancelled')
          ELSE a.status = 'booked' END) AS current,
      ${notificationManualContactSql("e")} AS manual,
      ${notificationSuppressedSql("e")} AS suppressed,
      (e.whatsapp_status IN ('delivered', 'read') OR EXISTS (
        SELECT FROM ${table("meta_webhook_receipts")} r WHERE r.provider_message_id = e.provider_message_id
          AND r.status IN ('delivered', 'read'))) AS whatsapp_delivered
    FROM ${table("appointment_notification_events")} e
    JOIN ${table("appointments")} a ON a.id = e.appointment_id
    LEFT JOIN ${table("appointment_channel_consents")} consent ON consent.appointment_id = a.id
    JOIN ${table("locations")} l ON l.id = a.location_id
    LEFT JOIN ${table("barbers")} b ON b.id = a.barber_id
    LEFT JOIN ${table("services")} service ON service.id = a.service_id
    WHERE e.id = $1
  `, [id]);
  return result.rows[0];
}

async function hasPreference(client: PoolClient, event: LockedEvent, key: string, lock = false) {
  const locationId = event.location_id;
  // Serialize with administrative revocation even when the contact has no preference row yet.
  if (lock) await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [locationId, key]);
  const result = await client.query<{ opted_in: boolean }>(`
    SELECT opted_in FROM ${table("appointment_sms_preferences")}
    WHERE location_id = $1 AND contact_key = $2 ${lock ? "FOR SHARE" : ""}
  `, [locationId, key]);
  return effectiveSmsConsent(event.booking_sms, result.rows[0]?.opted_in) === true;
}

const receiptPrecedence = ["pending", "unknown", "accepted", "sent", "failed", "delivered"];

function validate(policy: SmsPilotPolicy, limits: PilotLimits) {
  if (!/^[a-z0-9._-]{1,80}$/i.test(policy.businessKey) || policy.contactKeySecret.length < 32
    || !Number.isFinite(policy.eligibleFrom.getTime()) || !policy.locationIds.length
    || policy.locationIds.some(id => !Number.isSafeInteger(id) || id < 1)
    || Object.values(limits).some(value => !Number.isSafeInteger(value) || value <= 0)
    || limits.monthlyBudgetEurMicros > 2_147_483_647 * eurMicrosPerCent
    || limits.spikeFailurePercent > 100
    || (policy.submissionTimeoutMs !== undefined && (!Number.isSafeInteger(policy.submissionTimeoutMs)
      || policy.submissionTimeoutMs < 1 || policy.submissionTimeoutMs > 30_000))) throw new Error("Invalid SMS pilot policy");
  new Intl.DateTimeFormat("pt-PT", { timeZone: policy.businessTimeZone ?? "Europe/Lisbon" });
}

export type AppointmentSmsFallback = ReturnType<typeof createAppointmentSmsFallback>;

export function createAppointmentSmsFallback(pool: Pool, provider: SmsProvider, policy: SmsPilotPolicy, now = () => new Date()) {
  function message(event: LockedEvent) {
    return formatAppointmentSms(
      event.location_name, event.event_type, event.start_time, event.timezone, event.service_name, provider.verifiedSenderId, event.new_barber,
    );
  }

  const { monthlyCents, segmentCostCents, ...configuredLimits } = policy.limits ?? {};
  const providerKey = policy.providerKey ?? "simulated";
  if ((monthlyCents !== undefined && configuredLimits.monthlyBudgetEurMicros !== undefined)
    || (segmentCostCents !== undefined && configuredLimits.segmentCostEurMicros !== undefined)
    || [monthlyCents, segmentCostCents].some(value => value !== undefined && !Number.isSafeInteger(value))
    || !/^[a-z0-9._-]{1,80}$/.test(providerKey)) throw new Error("Invalid SMS cost or provider configuration");
  if (providerKey !== "simulated"
    && (configuredLimits.monthlyBudgetEurMicros === undefined || configuredLimits.segmentCostEurMicros === undefined)) {
    throw new Error("SMS provider requires an explicit budget and segment tariff");
  }
  const limits = {
    ...defaultLimits,
    ...(monthlyCents === undefined ? {} : { monthlyBudgetEurMicros: monthlyCents * eurMicrosPerCent }),
    ...(segmentCostCents === undefined ? {} : { segmentCostEurMicros: segmentCostCents * eurMicrosPerCent }),
    ...configuredLimits,
  };
  const timeoutMs = policy.submissionTimeoutMs ?? 5_000;
  if (policy.enabled) validate(policy, limits);

  async function submissionsPaused(client: PoolClient) {
    if (providerKey === "simulated") {
      await client.query(`
        INSERT INTO ${table("appointment_sms_submission_control")} (business_key, provider, paused)
        VALUES ($1, 'simulated', false) ON CONFLICT (business_key) DO NOTHING
      `, [policy.businessKey]);
    }
    // The operator's UPDATE and this check serialize in PostgreSQL. At submit
    // the lock is held until the provider call starts, without awaiting its result.
    const { rows: [control] } = await client.query<{ paused: boolean; provider: string }>(`
      SELECT paused, provider FROM ${table("appointment_sms_submission_control")}
      WHERE business_key = $1 FOR SHARE
    `, [policy.businessKey]);
    return !control || control.paused || control.provider !== providerKey;
  }

  function lockBudget(client: PoolClient) {
    return client.query("SELECT pg_advisory_xact_lock(hashtext('beauty_sms_budget'), hashtext($1))", [policy.businessKey]);
  }

  async function setPreference(locationId: number, phone: string, optedIn: boolean, onlyIfMissing = false) {
    if (!policy.enabled || !policy.locationIds.includes(locationId)) throw new Error("SMS pilot location is disabled");
    const recipient = normalizePhoneNumber(phone);
    if (!recipient) throw new Error("Invalid SMS preference recipient");
    await pool.query(`
      INSERT INTO ${table("appointment_sms_preferences")} (location_id, contact_key, opted_in, updated_at)
      VALUES ($1, $2, $3, $4) ON CONFLICT (location_id, contact_key)
      ${onlyIfMissing ? "DO NOTHING" : "DO UPDATE SET opted_in = EXCLUDED.opted_in, updated_at = EXCLUDED.updated_at"}
    `, [locationId, smsContactKey(policy, recipient), optedIn, now()]);
  }

  async function recordReceipt(receipt: SmsReceipt): Promise<boolean> {
    if (!policy.enabled) return false;
    return transaction(pool, async client => {
      const { rows: [attempt] } = await client.query<Attempt>(`
        SELECT id, event_id FROM ${table("appointment_sms_attempts")} WHERE id = $1 AND business_key = $2
          AND location_id = ANY($3::int[]) AND provider = $4
      `, [receipt.attemptId, policy.businessKey, policy.locationIds, providerKey]);
      if (!attempt || !await lockEvent(client, attempt.event_id)) return false;
      const { rows: [saved] } = await client.query<Attempt>(`SELECT * FROM ${table("appointment_sms_attempts")} WHERE id = $1`, [attempt.id]);
      if (!saved || saved.status === "skipped" || saved.status === "suppressed"
        || (receipt.messageId && saved.provider_message_id && receipt.messageId !== saved.provider_message_id)
        || (receipt.partId && (!receipt.messageId || saved.segments !== 1
          || (saved.provider_part_id && receipt.partId !== saved.provider_part_id)))) return false;
      const receivedAt = now();
      const reason = "reason" in receipt ? receipt.reason : null;
      const inserted = await client.query(`
        INSERT INTO ${table("appointment_sms_receipts")}
          (attempt_id, receipt_key, provider_message_id, status, reason, received_at)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING
      `, [attempt.id, receipt.receiptKey, receipt.messageId ?? null, receipt.status, reason, receivedAt]);
      if (!inserted.rowCount) return false;
      const status = receipt.status === "temporary" ? "unknown" : receipt.status;
      const advances = receiptPrecedence.indexOf(status) > receiptPrecedence.indexOf(saved.status);
      const identifiesHold = saved.status === "unknown" && status === "unknown"
        && receipt.receiptKey === "submission:result" && (reason === "SMS_PROVIDER_HELD" || reason === "SMS_PROVIDER_DEFERRED");
      await client.query(`
        UPDATE ${table("appointment_sms_attempts")}
        SET status = CASE WHEN $2 THEN $3 ELSE status END, reason = CASE WHEN $2 OR $8 THEN $4 ELSE reason END,
          provider_message_id = coalesce(provider_message_id, $5), provider_part_id = coalesce(provider_part_id, $7),
          updated_at = $6, started_at = coalesce(started_at, $6)
        WHERE id = $1
      `, [attempt.id, advances, status, reason, receipt.messageId ?? null, receivedAt, receipt.partId ?? null, identifiesHold]);
      if (receipt.status === "delivered") await client.query(`
        UPDATE ${table("appointment_notification_events")}
        SET email_status = 'not_needed', updated_at = $2::timestamptz AT TIME ZONE 'UTC'
        WHERE id = $1 AND email_status = 'pending' AND email_attempted_at IS NULL
      `, [attempt.event_id, receivedAt]);
      return true;
    });
  }

  async function recordCharge(attemptId: string, messageId: string, chargedCostEurMicros: number) {
    if (!policy.enabled || !messageId || !Number.isSafeInteger(chargedCostEurMicros) || chargedCostEurMicros < 0) return false;
    return transaction(pool, async client => {
      await lockBudget(client);
      // Input is the authoritative total for this message, including zero.
      // Replays with the same amount are harmless; disagreements remain visible to the caller.
      const { rowCount } = await client.query(`
        UPDATE ${table("appointment_sms_attempts")}
        SET charged_cost_eur_micros = $5, charge_reconciled_at = coalesce(charge_reconciled_at, $6)
        WHERE id = $1 AND business_key = $2 AND location_id = ANY($3::int[]) AND provider = $4
          AND provider_message_id = $7 AND started_at IS NOT NULL
          AND (charged_cost_eur_micros IS NULL OR charged_cost_eur_micros = $5)
      `, [attemptId, policy.businessKey, policy.locationIds, providerKey, chargedCostEurMicros, now(), messageId]);
      return rowCount === 1;
    });
  }

  async function budgetReason(client: PoolClient, event: LockedEvent, key: string, segments: number, at: Date, month: string) {
    const { rows: [usage] } = await client.query<{
      segments: number; micros: string; hourly: number; daily: number; contact: number; appointment: number; wa_total: number; wa_failures: number;
    }>(`
      WITH usage AS (
        SELECT coalesce(sum(segments) FILTER (WHERE budget_month = $2::date), 0)::int AS segments,
          coalesce(sum(${budgetedCostSql}) FILTER (WHERE budget_month = $2::date), 0)::text AS micros,
          count(*) FILTER (WHERE reserved_at > $3::timestamptz - interval '1 hour')::int AS hourly,
          count(*) FILTER (WHERE reserved_at >= date_trunc('day', $3::timestamptz, $9::text))::int AS daily,
          count(*) FILTER (WHERE contact_key = $4 AND reserved_at > $3::timestamptz - interval '1 day')::int AS contact,
          count(*) FILTER (WHERE appointment_id = $5)::int AS appointment
        FROM ${table("appointment_sms_attempts")} WHERE business_key = $1 AND status NOT IN ('skipped', 'suppressed')
      ), whatsapp AS (
        SELECT count(*)::int AS wa_total, count(*) FILTER (WHERE n.whatsapp_status = 'failed')::int AS wa_failures
        FROM ${table("appointment_notification_events")} n JOIN ${table("appointments")} a ON n.appointment_id = a.id
        WHERE a.location_id = ANY($6::int[]) AND n.created_at >= ($8::timestamptz AT TIME ZONE 'UTC')
          AND n.whatsapp_attempted_at >= ($3::timestamptz AT TIME ZONE 'UTC') - ($7::int * interval '1 minute')
      )
      SELECT * FROM usage CROSS JOIN whatsapp
    `, [policy.businessKey, month, at, key, event.appointment_id, policy.locationIds, limits.spikeWindowMinutes, policy.eligibleFrom, policy.businessTimeZone ?? "Europe/Lisbon"]);
    if (usage.wa_failures >= limits.spikeMinimumFailures
      && 100 * usage.wa_failures >= limits.spikeFailurePercent * usage.wa_total) return "WHATSAPP_FAILURE_SPIKE";
    if (usage.appointment >= limits.perAppointment) return "APPOINTMENT_LIMIT";
    if (usage.contact >= limits.dailyPerContact) return "CONTACT_LIMIT";
    if (usage.hourly >= limits.hourlyMessages) return "HOURLY_LIMIT";
    if (usage.daily >= limits.dailyMessages) return "DAILY_LIMIT";
    const newSegments = usage.segments + segments;
    const usedMicros = BigInt(usage.micros);
    const newMicros = usedMicros + BigInt(segments) * BigInt(limits.segmentCostEurMicros);
    const budget = BigInt(limits.monthlyBudgetEurMicros);
    const exceedsLimit = newSegments > limits.monthlySegments || newMicros > budget;
    // At 100% a message may fit exactly. Persist a cut-off alert also when
    // the next complete message does not fit the remaining budget.
    const thresholds = [70, 90, 100].filter(value =>
      (exceedsLimit ? usage.segments : newSegments) * 100 >= value * limits.monthlySegments
      || (exceedsLimit ? usedMicros : newMicros) * BigInt(100) >= BigInt(value) * budget || (exceedsLimit && value === 100));
    for (const threshold of thresholds) {
      await client.query(`
        INSERT INTO ${table("appointment_sms_budget_alerts")} (business_key, budget_month, threshold_pct, created_at)
        VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING
      `, [policy.businessKey, month, threshold, at]);
    }
    return exceedsLimit ? "MONTHLY_BUDGET_LIMIT" : null;
  }

  async function reserve(id: number): Promise<Reservation> {
    return transaction(pool, async client => {
      if (!await lockEvent(client, id)) return { decision: "hold" };
      const { rows: [existing] } = await client.query<Attempt>(`
        SELECT status FROM ${table("appointment_sms_attempts")} WHERE event_id = $1
      `, [id]);
      if (existing) return { decision: smsAllowsEmail(existing.status) ? "email" : "hold" };
      const event = await readEvent(client, id);
      if (!event || !isPilotEvent(policy, event)) return { decision: "email" };
      const at = now();
      if (!canSubmit(event, at)) return { decision: "hold" };
      const eligibleType = (policy.eventTypes ?? appointmentCommunicationEventTypes).includes(event.event_type);
      const recipient = normalizePhoneNumber(event.customer_phone);
      const key = recipient && provider.supportsRecipient?.(recipient) !== false ? smsContactKey(policy, recipient) : null;
      const body = eligibleType ? message(event) : undefined;
      const segments = body ? measureSmsSegments(body).segments : 0;
      let reason = event.silent_booking ? "SMS_BOOKING_DECLINED" : !eligibleType ? "EVENT_TYPE_DISABLED" : segments !== 1 ? "SMS_CONTENT_DOES_NOT_FIT" : !key ? "PHONE_INELIGIBLE" :
        !await hasPreference(client, event, key) ? "SMS_OPT_IN_MISSING" : null;
      const { rows: [{ month }] } = await client.query<{ month: string }>(
        `SELECT to_char(timezone($1, $2::timestamptz), 'YYYY-MM-01') AS month`, [policy.businessTimeZone ?? "Europe/Lisbon", at],
      );
      if (!reason && await submissionsPaused(client)) reason = "SMS_SUBMISSIONS_PAUSED";
      if (!reason && key) {
        await lockBudget(client);
        reason = await budgetReason(client, event, key, segments, at, month);
      }
      const attemptId = randomUUID();
      const estimatedCost = reason ? 0 : segments * limits.segmentCostEurMicros;
      await client.query(`
        INSERT INTO ${table("appointment_sms_attempts")}
          (id, event_id, event_revision, appointment_id, location_id, business_key, contact_key,
           status, reason, segments, estimated_cost_cents, budget_month, reserved_at, updated_at, provider, estimated_cost_eur_micros)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::date, $13, $13, $14, $15)
      `, [attemptId, id, event.event_revision, event.appointment_id, event.location_id, policy.businessKey, key,
        reason ? "skipped" : "pending", reason, reason ? 0 : segments, Math.ceil(estimatedCost / eurMicrosPerCent),
        month, at, providerKey, estimatedCost]);
      if (!reason) await client.query(`
        UPDATE ${table("appointment_notification_events")}
        SET email_status = 'pending', updated_at = $2::timestamptz AT TIME ZONE 'UTC'
        WHERE id = $1 AND email_status = 'not_needed' AND email_attempted_at IS NULL
      `, [id, at]);
      return reason || !body ? { decision: "email" } : { attemptId, eventId: id, body };
    });
  }

  async function submit(reservation: Extract<Reservation, { attemptId: string }>) {
    // Keep the balance lookup outside the dispatch transaction. The original
    // lock, pause check and reservation expiry still fence the actual send.
    const unavailable = await provider.checkAvailability?.().catch(() => "SMS_PROVIDER_BALANCE_UNVERIFIED" as const);
    const submission = await transaction(pool, async client => {
      if (!await lockEvent(client, reservation.eventId)) return undefined;
      const event = await readEvent(client, reservation.eventId);
      const { rows: [attempt] } = await client.query<Attempt>(`
        SELECT *, budget_month::text AS budget_month FROM ${table("appointment_sms_attempts")}
        WHERE id = $1 AND status = 'pending' AND started_at IS NULL
      `, [reservation.attemptId]);
      if (!attempt) return undefined;
      const at = now();
      const recipient = normalizePhoneNumber(event?.customer_phone);
      const key = recipient ? smsContactKey(policy, recipient) : null;
      if (!event || !recipient || !key || key !== attempt.contact_key || !canSubmit(event, at)
        || at.getTime() - attempt.reserved_at.getTime() > 30_000) {
        await client.query(`
          UPDATE ${table("appointment_sms_attempts")} SET status = 'suppressed', reason = 'ELIGIBILITY_CHANGED', updated_at = $2
          WHERE id = $1
        `, [attempt.id, at]);
        return undefined;
      }
      const { rows: [{ month, same_day }] } = await client.query<{ month: string; same_day: boolean }>(
        `SELECT to_char(timezone($1, $2::timestamptz), 'YYYY-MM-01') AS month,
          timezone($1, $2::timestamptz)::date=timezone($1, $3::timestamptz)::date AS same_day`,
        [policy.businessTimeZone ?? "Europe/Lisbon", at, attempt.reserved_at],
      );
      const body = message(event);
      let skipReason = !body || attempt.segments !== 1 || measureSmsSegments(body).segments !== 1
        ? "SMS_CONTENT_DOES_NOT_FIT" : month !== attempt.budget_month ? "BUDGET_MONTH_CHANGED" : !same_day ? "BUDGET_DAY_CHANGED" : null;
      if (!skipReason && body !== reservation.body) {
        await client.query(`
          UPDATE ${table("appointment_sms_attempts")} SET status = 'suppressed', reason = 'ELIGIBILITY_CHANGED', updated_at = $2
          WHERE id = $1
        `, [attempt.id, at]);
        return undefined;
      }
      if (!skipReason && !await hasPreference(client, event, key, true)) skipReason = "SMS_OPT_IN_REVOKED";
      if (!skipReason && (attempt.provider !== providerKey || await submissionsPaused(client))) skipReason = "SMS_SUBMISSIONS_PAUSED";
      if (!skipReason) {
        // A charge may have raised the total since this attempt was reserved.
        await lockBudget(client);
        const { rows: [usage] } = await client.query<{ within_budget: boolean }>(`
          SELECT coalesce(sum(${budgetedCostSql}), 0) <= $3::bigint AS within_budget
          FROM ${table("appointment_sms_attempts")}
          WHERE business_key = $1 AND budget_month = $2::date AND status NOT IN ('skipped', 'suppressed')
        `, [policy.businessKey, month, limits.monthlyBudgetEurMicros]);
        if (!usage.within_budget) skipReason = "MONTHLY_BUDGET_LIMIT";
      }
      skipReason ??= unavailable ?? null;
      if (skipReason) {
        await client.query(`
          UPDATE ${table("appointment_sms_attempts")} SET status = 'skipped', reason = $3, updated_at = $2
          WHERE id = $1
        `, [attempt.id, at, skipReason]);
        return { result: undefined };
      }
      await client.query(`
        UPDATE ${table("appointment_sms_attempts")} SET started_at = $2, updated_at = $2 WHERE id = $1
      `, [attempt.id, at]);
      const payload: SmsSubmission = { attemptId: attempt.id, recipient, text: reservation.body, segments: attempt.segments };
      // The durable reservation already prevents a retry if this transaction or the
      // provider response is lost. No external reply is awaited under the lock.
      const unknown: SmsOutcome = { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" };
      let result: Promise<SmsOutcome>;
      try {
        result = provider.submit(payload).catch(() => unknown);
      } catch {
        result = Promise.resolve(unknown);
      }
      return { result };
    });
    if (!submission) return false;
    if (!submission.result) return true;
    const timer = new AbortController();
    const timeout: SmsOutcome = { status: "unknown", reason: "SMS_RESPONSE_TIMEOUT" };
    const result = await Promise.race([
      submission.result,
      sleep(timeoutMs, timeout, { signal: timer.signal }),
    ]).finally(() => timer.abort());
    await recordReceipt({ ...result, attemptId: reservation.attemptId, receiptKey: "submission:result" });
    const { rows: [attempt] } = await pool.query<Attempt>(`
      SELECT status FROM ${table("appointment_sms_attempts")} WHERE id = $1
    `, [reservation.attemptId]);
    return Boolean(attempt && smsAllowsEmail(attempt.status));
  }

  return {
    enabled: policy.enabled === true,
    isEnabledFor(locationId: number, createdAt: Date) {
      return policy.enabled === true && policy.locationIds.includes(locationId) && createdAt >= policy.eligibleFrom;
    },
    // Read-only estimate for the confirmation dialog. Submission always repeats
    // consent, operational and budget checks under the normal transactional locks.
    async canNotifyMove(id: number, locationId: number, start: Date, type: "appointment_rescheduled" | "appointment_updated", newBarberId?: number) {
      if (!policy.enabled || !policy.locationIds.includes(locationId) || now() < policy.eligibleFrom ||
        !(policy.eventTypes ?? appointmentCommunicationEventTypes).includes(type)) return false;
      const { rows: [row] } = await pool.query<{
        phone: string; name: string; timezone: string; service: string | null; new_barber: string | null; consent: boolean | null;
      }>(`SELECT a.customer_phone phone, l.name, l.timezone, coalesce(nullif(a.service_name_snapshot,''),s.name) service,
        CASE WHEN $5::integer IS NOT NULL THEN coalesce(b.name, '') END AS new_barber,
        CASE WHEN c.contact_changed_at IS NOT NULL OR c.location_id<>a.location_id OR c.selected_action='silent'
          THEN false ELSE c.sms_opt_in END AS consent
        FROM ${table("appointments")} a JOIN ${table("locations")} l ON l.id=a.location_id
        LEFT JOIN ${table("services")} s ON s.id=a.service_id
        LEFT JOIN ${table("barber_locations")} bl ON bl.barber_id=$5 AND bl.location_id=a.location_id AND bl.is_active
        LEFT JOIN ${table("barbers")} b ON b.id=bl.barber_id
        LEFT JOIN ${table("appointment_channel_consents")} c ON c.appointment_id=a.id
        WHERE a.id=$1 AND a.location_id=$2 AND EXISTS (
          SELECT 1 FROM ${table("appointment_sms_submission_control")}
          WHERE business_key=$3 AND provider=$4 AND NOT paused)`, [id, locationId, policy.businessKey, providerKey, newBarberId ?? null]);
      const recipient = row && normalizePhoneNumber(row.phone);
      if (!recipient || provider.supportsRecipient?.(recipient) === false) return false;
      const text = formatAppointmentSms(row.name, type, start, row.timezone, row.service, provider.verifiedSenderId, row.new_barber);
      if (!text || measureSmsSegments(text).segments !== 1) return false;
      const { rows: [preference] } = await pool.query<{ opted_in: boolean }>(
        `SELECT opted_in FROM ${table("appointment_sms_preferences")} WHERE location_id=$1 AND contact_key=$2`,
        [locationId, smsContactKey(policy, recipient)]);
      return effectiveSmsConsent(row.consent, preference?.opted_in) === true;
    },
    setPreference,
    recordReceipt,
    recordCharge,
    async reconcileInterrupted() {
      if (!policy.enabled) return;
      // The worker never takes ownership of somebody else's reservation. A
      // restart can leave one unresolved, even if the simulator accepted it.
      await pool.query(`
        UPDATE ${table("appointment_sms_attempts")}
        SET status = 'unknown', reason = 'SMS_RESERVATION_INTERRUPTED', updated_at = $3
        WHERE business_key = $1 AND location_id = ANY($2::int[]) AND status = 'pending'
          AND reserved_at <= $3::timestamptz - interval '1 minute' AND provider = $4
      `, [policy.businessKey, policy.locationIds, now(), providerKey]);
    },
    async canContinueToEmail(eventId: number) {
      if (!policy.enabled) return true;
      const reservation = await reserve(eventId);
      if ("decision" in reservation) return reservation.decision === "email";
      return submit(reservation);
    },
  };
}
