import { omissionText } from "./communication-channel-availability";
import { effectiveSmsConsent } from "./booking-consent";
import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { normalizePhoneNumber } from "@shared/phone-countries";
import { notificationLabels, notificationPreferenceInput, type NotificationOperation, type NotificationPreference } from "@shared/notification-operations";
import type { Appointment } from "@shared/schema";
import { appointmentRemindersEnabled } from "./runtime-environment";
import { smsContactKey } from "./appointment-sms-fallback";

function table(name: string) {
  const schema = process.env.DATABASE_SCHEMA?.trim() || "public";
  if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) throw new Error("Invalid notification schema");
  return `"${schema}"."${name}"`;
}

type Contact = Pick<Appointment, "id" | "locationId" | "customerPhone" | "customerEmail" | "barberId" | "notificationRevision" | "whatsappOptIn">;
type Policy = { businessKey: string; contactKeySecret: string };
const emailSchema = z.string().email();
const safeStates = new Set(["pending", "accepted", "sent", "delivered", "read", "failed", "temporary", "unknown", "skipped", "suppressed",
  "delayed", "bounced", "complained"]);

export function getNotificationPreferencePolicy() {
  const contactKeySecret = process.env.NOTIFICATION_SMS_CONTACT_KEY?.trim() ?? "";
  const businessKey = process.env.NOTIFICATION_SMS_BUSINESS_KEY?.trim() ?? "";
  return contactKeySecret.length >= 32 && /^[a-z0-9._-]{1,80}$/i.test(businessKey)
    ? { businessKey, contactKeySecret } : undefined;
}

function versionFor(policy: Policy, appointment: Contact, recipient: string, preference: { opted_in: boolean; updated_at: Date } | undefined) {
  return createHmac("sha256", policy.contactKeySecret).update(JSON.stringify([
    policy.businessKey, appointment.locationId, appointment.id, appointment.barberId, appointment.notificationRevision,
    recipient, preference?.opted_in ?? null, preference?.updated_at?.toISOString() ?? null,
  ])).digest("hex");
}

export async function notificationPreference(pool: Pool, appointment: Contact, policy: Policy | undefined): Promise<NotificationPreference> {
  const phone = normalizePhoneNumber(appointment.customerPhone);
  const result = {
    phoneEligible: Boolean(phone), emailEligible: emailSchema.safeParse(appointment.customerEmail?.trim()).success,
    whatsappOptIn: appointment.whatsappOptIn === true, smsOptIn: null, version: null,
  };
  const { rows:[relation] } = await pool.query<{ ready:boolean }>("SELECT to_regclass($1) IS NOT NULL AS ready", [table("appointment_sms_preference_audit")]);
  if (!relation.ready) return result;
  const { rows:[row] } = await pool.query<{
    opted_in: boolean | null; updated_at: Date | null; booking_sms: boolean | null; silent_booking: boolean | null;
  }>(`
    SELECT p.opted_in,p.updated_at,
      c.location_id=$1 AND c.selected_action='silent' AND c.contact_changed_at IS NULL AS silent_booking,
      CASE WHEN c.contact_changed_at IS NOT NULL OR c.location_id<>$1 THEN false ELSE c.sms_opt_in END AS booking_sms
    FROM (SELECT 1) anchor
    LEFT JOIN ${table("appointment_sms_preferences")} p ON p.location_id=$1 AND p.contact_key=$2
    LEFT JOIN ${table("appointment_channel_consents")} c ON c.appointment_id=$3
  `, [appointment.locationId, policy && phone ? smsContactKey(policy, phone) : null, appointment.id]);
  const preference = row.opted_in !== null && row.updated_at ? { opted_in: row.opted_in, updated_at: row.updated_at } : undefined;
  return { ...result, smsOptIn: preference?.opted_in ?? null,
    silentBooking: row.silent_booking === true,
    bookingSmsOptIn: effectiveSmsConsent(row.booking_sms, preference?.opted_in),
    version: policy && phone ? versionFor(policy, appointment, phone, preference) : null };
}

export async function changeNotificationPreference(
  pool: Pool, appointment: Contact, policy: Policy, input: z.infer<typeof notificationPreferenceInput>,
  actor: { type: "admin" | "barber"; id: number },
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows:[current] } = await client.query<{
      customer_phone: string; barber_id: number; notification_revision: number;
    }>(`SELECT customer_phone,barber_id,notification_revision FROM ${table("appointments")}
      WHERE id=$1 AND location_id=$2 FOR UPDATE`, [appointment.id, appointment.locationId]);
    const phone = normalizePhoneNumber(appointment.customerPhone);
    if (!phone || !current || normalizePhoneNumber(current.customer_phone) !== phone
      || current.barber_id !== appointment.barberId || current.notification_revision !== appointment.notificationRevision) return false;
    const key = smsContactKey(policy, phone);
    await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [appointment.locationId, key]);
    const params = [appointment.locationId, key];
    const { rows:[previous] } = await client.query<{ opted_in: boolean; updated_at: Date }>(`
      SELECT opted_in, updated_at FROM ${table("appointment_sms_preferences")} WHERE location_id=$1 AND contact_key=$2 FOR UPDATE
    `, params);
    if (versionFor(policy, appointment, phone, previous) !== input.version) return false;
    if (previous?.opted_in !== input.optedIn) {
      await client.query(`
        INSERT INTO ${table("appointment_sms_preferences")}(location_id,contact_key,opted_in,updated_at)
        VALUES($1,$2,$3,clock_timestamp()) ON CONFLICT(location_id,contact_key)
        DO UPDATE SET opted_in=EXCLUDED.opted_in, updated_at=EXCLUDED.updated_at
      `, [...params, input.optedIn]);
      await client.query(`
        INSERT INTO ${table("appointment_sms_preference_audit")}
          (location_id,contact_key,appointment_id,actor_type,actor_id,previous_opt_in,opted_in,source)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      `, [...params, appointment.id, actor.type, actor.id, previous?.opted_in ?? null, input.optedIn, input.source]);
    }
    await client.query("COMMIT");
    return true;
  } finally {
    await client.query("ROLLBACK").finally(() => client.release());
  }
}

export async function readNotificationTimeline(pool: Pool, appointment: Pick<Appointment, "id" | "locationId">): Promise<NotificationOperation[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [resend] } = await client.query<{ ready: boolean }>(
      "SELECT to_regclass($1) IS NOT NULL AS ready", [table("appointment_resend_email_outcomes")],
    );
    const { rows:[relations] } = await client.query<{ sms: boolean; followups: boolean }>(
      "SELECT to_regclass($1) IS NOT NULL AS sms,to_regclass($2) IS NOT NULL AS followups",
      [table("appointment_sms_receipts"), table("appointment_communication_followups")]);
    const { rows } = await client.query<{
      reason: string | null; id: number; event_type: string; event_revision: number; current: boolean; start_at: Date; reminder_at: Date | null;
      channel: NotificationOperation["activity"][number]["channel"] | null; status: string | null; at: Date | null; actor: string | null;
    }>(`
      WITH events AS (
        SELECT e.*, (e.appointment_id IS NOT NULL AND e.event_revision=a.notification_revision AND e.appointment_start_time=a.start_time
          AND CASE WHEN e.event_type='appointment_cancelled' THEN a.status IN ('cancelled','late_cancelled')
              ELSE a.status NOT IN ('cancelled','late_cancelled') END) AS current,
          CASE WHEN $3 AND a.status='booked' AND e.event_revision=a.notification_revision
            AND e.appointment_start_time=a.start_time AND e.event_type='appointment_reminder_day_before'
            AND e.processing_completed_at IS NULL AND e.available_at > now() AT TIME ZONE 'UTC'
            THEN e.available_at AT TIME ZONE 'UTC' END AS reminder_at
        FROM ${table("appointments")} a JOIN ${table("appointment_notification_events")} e ON a.id=e.appointment_id
          OR (e.appointment_id IS NULL AND e.series_id=a.series_id AND e.event_type='appointment_recurring_confirmation'
            AND EXISTS (SELECT 1 FROM ${table("appointment_series")} s WHERE s.id=a.series_id AND s.location_id=a.location_id))
        WHERE a.id=$1 AND a.location_id=$2
        ORDER BY e.id DESC
      )
      SELECT event.id,event.event_type,event.event_revision,event.current,
        event.appointment_start_time AT TIME ZONE 'UTC' AS start_at,event.reminder_at,activity.*,
        CASE WHEN activity.status='skipped' THEN CASE activity.channel
          WHEN 'whatsapp' THEN event.error_code
          WHEN 'email' THEN event.email_error_code
          ${relations.sms ? `WHEN 'sms' THEN (SELECT reason FROM ${table("appointment_sms_attempts")} WHERE event_id=event.id)` : ""}
        END END AS reason
      FROM events event
      LEFT JOIN LATERAL (
        SELECT 'whatsapp' AS channel,receipt.status,
          coalesce(receipt.provider_timestamp,receipt.created_at) AT TIME ZONE 'UTC' AS at,NULL::text AS actor
        FROM ${table("meta_webhook_receipts")} receipt
        WHERE receipt.notification_event_id=event.id OR receipt.provider_message_id=event.provider_message_id
        UNION ALL
        SELECT step.channel,step.status,step.at AT TIME ZONE 'UTC',NULL
        FROM (VALUES
          ('whatsapp','attempted',event.whatsapp_attempted_at),
          ('whatsapp','accepted',event.whatsapp_accepted_at),
          ('whatsapp','unknown',CASE WHEN event.whatsapp_status='unknown' THEN event.whatsapp_attempted_at END),
          ('whatsapp','failed',CASE WHEN event.whatsapp_status='failed' THEN coalesce(event.failed_at,event.whatsapp_attempted_at,event.updated_at) END),
          ('whatsapp','skipped',CASE WHEN event.whatsapp_status='skipped' THEN event.updated_at END),
          ('email','attempted',event.email_attempted_at),
          ('email','accepted',event.email_sent_at),
          ('email','delivered',event.email_delivered_at),
          ('email',event.email_status,CASE WHEN event.email_status IN ('unknown','failed','skipped') THEN event.updated_at END)
        ) step(channel,status,at) WHERE step.at IS NOT NULL
        ${resend.ready ? `UNION ALL
          SELECT 'email',receipt.status,receipt.occurred_at,NULL
          FROM ${table("appointment_resend_email_receipts")} receipt
          JOIN ${table("appointment_resend_email_outcomes")} outcome ON outcome.event_id=receipt.event_id
            AND outcome.provider_message_id=receipt.provider_message_id::text
          WHERE receipt.event_id=event.id` : ""}
        ${relations.sms ? `UNION ALL
          SELECT 'sms',receipt.status,receipt.received_at,NULL
          FROM ${table("appointment_sms_attempts")} attempt JOIN ${table("appointment_sms_receipts")} receipt ON receipt.attempt_id=attempt.id
          WHERE attempt.event_id=event.id
          UNION ALL
          SELECT 'sms','attempted',attempt.started_at,NULL
          FROM ${table("appointment_sms_attempts")} attempt
          WHERE attempt.event_id=event.id AND attempt.started_at IS NOT NULL
          UNION ALL
          SELECT 'sms',attempt.status,attempt.updated_at,NULL
          FROM ${table("appointment_sms_attempts")} attempt
          WHERE attempt.event_id=event.id AND NOT EXISTS (
            SELECT 1 FROM ${table("appointment_sms_receipts")} r WHERE r.attempt_id=attempt.id AND r.status=attempt.status
          )` : ""}
        UNION ALL
        SELECT 'manual',CASE WHEN audit.action='appointment.whatsapp_manual_contacted' THEN 'contacted' ELSE 'opened' END,
          audit.created_at AT TIME ZONE 'UTC',audit.actor_name
        FROM ${table("audit_logs")} audit
        WHERE audit.entity_type='appointment' AND audit.entity_id=event.appointment_id
          AND audit.action IN ('appointment.whatsapp_manual_contacted','appointment.whatsapp_manual_opened')
          AND audit.metadata=concat('{"eventId":',event.id,',"locationId":',$2::int,'}')
        ORDER BY at DESC
      ) activity ON true ORDER BY event.id DESC,activity.at DESC
    `, [appointment.id, appointment.locationId, appointmentRemindersEnabled]);
    const result = new Map<number, NotificationOperation>();
    for (const row of rows) {
      if (!Object.hasOwn(notificationLabels, row.event_type)) continue;
      let item = result.get(row.id);
      if (!item) {
        item = { eventId: row.id, type: row.event_type as NotificationOperation["type"], current: row.current,
          revision: row.event_revision, startAt: row.start_at.toISOString(), reminderScheduledAt: row.reminder_at?.toISOString() ?? null, activity: [] };
        result.set(row.id, item);
      }
      if (row.at && row.channel && row.status && (safeStates.has(row.status) || ["attempted", "contacted", "opened"].includes(row.status))) {
        const at = row.at.toISOString();
        if (!item.activity.some(step => step.channel === row.channel && step.status === row.status && step.at === at)) {
          const omission = row.status === "skipped" ? omissionText(row.channel, row.reason) : undefined;
          item.activity.push({ channel: row.channel, status: row.status, at, ...(omission && { omission }), ...(row.actor ? { actor: row.actor } : {}) });
        }
      }
    }
    return Array.from(result.values());
  } finally {
    await client.query("ROLLBACK").finally(() => client.release());
  }
}
