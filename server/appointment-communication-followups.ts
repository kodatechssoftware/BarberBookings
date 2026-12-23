import { omissionText } from "./communication-channel-availability";
import type { Pool, PoolClient } from "pg";
import { hasNoEligibleCommunicationChannel } from "./communication-channel-availability";
import {
  appointmentCommunicationEventTypes,
  type AppointmentCommunicationEventType,
  type AppointmentCommunicationFailure,
  type AppointmentManualContactMethod,
} from "@shared/appointment-communications";
import { serializeSafeAuditMetadata } from "./audit-log-security";
import { isBeautyV2FeatureEnabledWithClient } from "./multi-service-appointment-engine";
import { parseBeautyV2MasterSwitch } from "@shared/business/v2-features";
import type { AppointmentSmsStatus } from "@shared/appointment-sms";
import { isResendDeliveryConfirmed, resendAppointmentNeedsAttention, type ResendAppointmentOutcome } from "@shared/appointment-resend-delivery";

type FeatureOptions = {
  masterEnabled?: boolean;
  businessVertical?: string;
};

type ManualContactActor = {
  userId: number;
  displayName: string;
  actorType?: "admin" | "barber";
};

type FailureRow = {
  appointment_id: number;
  event_id: number;
  event_type: AppointmentCommunicationEventType;
  whatsapp_status: AppointmentCommunicationFailure["whatsappStatus"];
  sms_status: AppointmentSmsStatus | null;
  sms_reason: string | null;
  whatsapp_error: string | null;
  email_error: string | null;
  completed: boolean;
  sms_overdue: boolean | null;
  actionable: boolean;
  failed_at: Date | string;
  email_status: string;
  email_sent_at: Date | string | null;
  email_attempted_at?: Date | string | null;
  resend_tracked?: boolean;
  resend_status?: ResendAppointmentOutcome | null;
  resend_last_signal_at?: Date | string | null;
  contacted_at: Date | string | null;
  contacted_by_user_id: number | null;
  contacted_by_name: string | null;
  contact_method: AppointmentManualContactMethod | null;
};

export class AppointmentCommunicationFollowupError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "AppointmentCommunicationFollowupError";
  }
}

function quoteIdentifier(identifier: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Unsafe database identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

function tableFactory(schema = process.env.DATABASE_SCHEMA?.trim() || "public") {
  return (name: string) => `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
}

function canUseCommunicationFollowups(options: FeatureOptions) {
  if (process.env.USE_MEMORY_STORAGE?.trim().toLowerCase() === "true") return false;
  const masterEnabled = options.masterEnabled
    ?? parseBeautyV2MasterSwitch(process.env.BEAUTY_V2_FEATURES_ENABLED);
  const vertical = (options.businessVertical ?? process.env.BUSINESS_VERTICAL ?? "barber")
    .trim()
    .toLowerCase();
  return masterEnabled && vertical === "beauty";
}

function utcTimestamp(value: Date) {
  return value.toISOString().replace("T", " ").replace("Z", "");
}

function toIso(value: Date | string | null) {
  return value === null ? null : new Date(value).toISOString();
}

// A missing receipt is an operational alert after the grace period, not a delivery failure.
const unconfirmedWhatsApp = `(
  event.whatsapp_status IN ('pending', 'accepted', 'sent', 'unknown')
  AND GREATEST(event.whatsapp_attempted_at, event.whatsapp_accepted_at, event.sent_at) <= (statement_timestamp() AT TIME ZONE 'UTC') - interval '10 minutes'
  AND appointment.start_time > (statement_timestamp() AT TIME ZONE 'UTC')
  AND event.email_status <> 'sent'
  AND (
    event.event_type <> 'appointment_reminder_day_before'
    OR timezone(location.timezone, statement_timestamp())::date =
      timezone(location.timezone, event.appointment_start_time AT TIME ZONE 'UTC')::date - 1
  )
)`;

function mapFailureRow(row: FailureRow): AppointmentCommunicationFailure {
  const emailStatus = row.resend_status === "accepted" ? "sent" : row.resend_status ?? row.email_status;
  const channelsUnavailable = !row.resend_tracked && hasNoEligibleCommunicationChannel({
    whatsappStatus: row.whatsapp_status, whatsappError: row.whatsapp_error, emailStatus: row.email_status,
    emailError: row.email_error, smsStatus: row.sms_status, smsReason: row.sms_reason, completed: row.completed,
  });
  return {
    ...(channelsUnavailable && { channelsUnavailable: true }),
    ...(row.whatsapp_status === "skipped" && { whatsappOmission: omissionText("whatsapp", row.whatsapp_error) }),
    ...(["SMS_BOOKING_DECLINED","SMS_OPT_IN_MISSING","SMS_OPT_IN_REVOKED"].includes(row.sms_reason ?? "") && { smsConsentMissing: true }),
    ...(row.sms_status === "skipped" && { smsOmission: omissionText("sms", row.sms_reason) }),
    ...(row.email_status === "skipped" && { emailOmission: omissionText("email", row.email_error) }),
    eventId: Number(row.event_id),
    eventType: row.event_type,
    whatsappStatus: row.whatsapp_status,
    actionable: row.actionable,
    ...(row.sms_status ? { smsStatus: row.sms_status, smsReconciliationOverdue: row.sms_overdue === true } : {}),
    failedAt: new Date(row.failed_at).toISOString(),
    emailStatus,
    ...((row.resend_tracked || emailStatus === "unknown") && { emailReconciliationOverdue: emailStatus === "failed" || resendAppointmentNeedsAttention({
      status: row.resend_status ?? null,
      lastSignalAt: row.resend_last_signal_at ? new Date(row.resend_last_signal_at) : null,
    }, row.email_attempted_at ? new Date(row.email_attempted_at) : null, new Date()) }),
    emailSentAt: toIso(row.email_sent_at),
    contactedAt: toIso(row.contacted_at),
    contactedByUserId: row.contacted_by_user_id === null ? null : Number(row.contacted_by_user_id),
    contactedByName: row.contacted_by_name,
    contactMethod: row.contact_method,
  };
}

async function smsJoin(client: PoolClient, table: ReturnType<typeof tableFactory>) {
  const [relation] = (await client.query<{ sms: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS sms", [table("appointment_sms_attempts")],
  )).rows;
  return relation.sms
    ? `LEFT JOIN ${table("appointment_sms_attempts")} sms ON sms.event_id = event.id`
    : "LEFT JOIN (SELECT NULL::text AS status, NULL::text AS reason, NULL::timestamptz AS reserved_at) sms ON false";
}

async function resendJoin(client: PoolClient, table: ReturnType<typeof tableFactory>) {
  const view = table("appointment_resend_email_outcomes");
  const { rows: [availability] } = await client.query<{ ready: boolean }>("SELECT to_regclass($1) IS NOT NULL AS ready", [view]);
  return availability.ready
    ? `LEFT JOIN ${view} resend ON resend.event_id = event.id`
    : "LEFT JOIN (SELECT NULL::int AS event_id, NULL::text AS status, NULL::timestamptz AS last_signal_at) resend ON false";
}

async function featureEnabled(
  client: PoolClient,
  locationId: number,
  options: FeatureOptions,
  table: (name: string) => string,
) {
  return isBeautyV2FeatureEnabledWithClient(
    client,
    locationId,
    "notificationDeliveryStatus",
    options,
    table,
  );
}

export async function getAppointmentCommunicationFailures(
  databasePool: Pool,
  locationId: number,
  appointmentIds: readonly number[] | undefined,
  options: FeatureOptions = {},
) {
  const ids = appointmentIds === undefined ? null : Array.from(new Set(appointmentIds.filter((id) => Number.isInteger(id) && id > 0)));
  const failures = new Map<number, AppointmentCommunicationFailure[]>();
  if (ids?.length === 0) return failures;
  if (!canUseCommunicationFollowups(options)) return failures;

  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    if (!await featureEnabled(client, locationId, options, table)) return failures;
    const join = await smsJoin(client, table);
    const emailJoin = await resendJoin(client, table);
    const result = await client.query<FailureRow>(`
      SELECT appointment.id AS appointment_id,
        event.id AS event_id,
        event.event_type,
        CASE WHEN event.whatsapp_status IN ('failed', 'skipped', 'delivered', 'read')
          THEN event.whatsapp_status ELSE 'unconfirmed' END AS whatsapp_status,
        sms.status AS sms_status,
        sms.reason AS sms_reason, event.error_code AS whatsapp_error, event.email_error_code AS email_error,
        event.processing_completed_at IS NOT NULL AS completed,
        (appointment.start_time > (statement_timestamp() AT TIME ZONE 'UTC')
          AND appointment.status IN ('booked', 'cancelled', 'late_cancelled')) AS actionable,
        sms.reserved_at <= statement_timestamp() - interval '10 minutes' AS sms_overdue,
        CASE WHEN event.whatsapp_status = 'failed' THEN COALESCE(event.failed_at, event.updated_at, event.created_at)
          ELSE COALESCE(event.whatsapp_attempted_at, event.created_at) END AS failed_at,
        CASE WHEN event.email_status = 'sending' AND event.email_attempted_at <=
          (statement_timestamp() AT TIME ZONE 'UTC') - interval '10 minutes'
          THEN 'unknown' ELSE event.email_status END AS email_status,
        event.email_sent_at,
        event.email_attempted_at AT TIME ZONE 'UTC' AS email_attempted_at, resend.event_id IS NOT NULL AS resend_tracked,
        resend.status AS resend_status, resend.last_signal_at AS resend_last_signal_at,
        followup.contacted_at,
        followup.contacted_by_user_id,
        user_account.display_name AS contacted_by_name,
        followup.contact_method
      FROM ${table("appointment_notification_events")} event
      INNER JOIN ${table("appointments")} appointment
        ON appointment.id = event.appointment_id
      INNER JOIN ${table("locations")} location ON location.id = appointment.location_id
      ${join}
      ${emailJoin}
      LEFT JOIN ${table("appointment_communication_followups")} followup
        ON followup.appointment_notification_event_id = event.id
      LEFT JOIN ${table("users")} user_account
        ON user_account.id = followup.contacted_by_user_id
      WHERE appointment.location_id = $1
        AND ($2::int[] IS NULL OR appointment.id = ANY($2::int[]))
        AND ($2::int[] IS NOT NULL OR (appointment.start_time > (statement_timestamp() AT TIME ZONE 'UTC')
          AND appointment.status IN ('booked', 'cancelled', 'late_cancelled') AND followup.contacted_at IS NULL))
        AND (event.whatsapp_status IN ('failed', 'delivered', 'read') OR ${unconfirmedWhatsApp} OR sms.status IS NOT NULL OR resend.event_id IS NOT NULL
          OR (event.whatsapp_status = 'skipped' AND event.processing_completed_at IS NOT NULL
            AND event.email_status IN ('failed', 'skipped', 'unknown', 'sent')
            AND COALESCE(event.error_code, '') NOT IN ('STALE_EVENT', 'REMINDER_WINDOW_EXPIRED', 'REMINDERS_DISABLED')))
        AND event.event_type = ANY($3::text[])
        AND event.event_revision = appointment.notification_revision
        AND event.appointment_start_time = appointment.start_time
        AND (
          (event.event_type = 'appointment_cancelled' AND appointment.status IN ('cancelled', 'late_cancelled'))
          OR (event.event_type <> 'appointment_cancelled' AND appointment.status NOT IN ('cancelled', 'late_cancelled'))
        )
      ORDER BY appointment.id, COALESCE(event.failed_at, event.updated_at, event.created_at), event.id
    `, [locationId, ids, appointmentCommunicationEventTypes]);
    for (const row of result.rows) {
      const appointmentId = Number(row.appointment_id);
      const current = failures.get(appointmentId) ?? [];
      current.push(mapFailureRow(row));
      failures.set(appointmentId, current);
    }
    return failures;
  } finally {
    client.release();
  }
}

export async function attachAppointmentCommunicationFailures<AppointmentRecord extends { id: number }>(
  databasePool: Pool,
  locationId: number,
  appointments: readonly AppointmentRecord[],
  options: FeatureOptions = {},
) {
  const failures = await getAppointmentCommunicationFailures(
    databasePool,
    locationId,
    appointments.map((appointment) => appointment.id),
    options,
  );
  return appointments.map((appointment) => ({
    ...appointment,
    communicationFailures: failures.get(appointment.id) ?? [],
  }));
}

export async function markAppointmentCommunicationContacted(
  databasePool: Pool,
  input: {
    locationId: number;
    appointmentId: number;
    eventId: number;
    contactMethod: AppointmentManualContactMethod;
    actor: ManualContactActor;
    now?: Date;
  },
  options: FeatureOptions = {},
) {
  if (!canUseCommunicationFollowups(options)) {
    throw new AppointmentCommunicationFollowupError(
      "O acompanhamento de falhas de comunicação não está ativo nesta localização.",
      "APPOINTMENT_COMMUNICATION_FOLLOWUPS_DISABLED",
      404,
    );
  }
  const table = tableFactory();
  const client = await databasePool.connect();
  const now = input.now ?? new Date();
  const timestamp = utcTimestamp(now);
  try {
    await client.query("BEGIN");
    if (!await featureEnabled(client, input.locationId, options, table)) {
      throw new AppointmentCommunicationFollowupError(
        "O acompanhamento de falhas de comunicação não está ativo nesta localização.",
        "APPOINTMENT_COMMUNICATION_FOLLOWUPS_DISABLED",
        404,
      );
    }

    // Keep the booking/event lock order used by notification submissions.
    await client.query(`SELECT id FROM ${table("appointments")} WHERE id = $1 AND location_id = $2 FOR UPDATE`,
      [input.appointmentId, input.locationId]);
    const join = await smsJoin(client, table);
    const emailJoin = await resendJoin(client, table);
    // Take the event lock before reading receipts so a receipt committed while
    // this transaction was waiting is visible to the eligibility query.
    await client.query(`SELECT id FROM ${table("appointment_notification_events")}
      WHERE id = $1 AND appointment_id = $2 FOR UPDATE`, [input.eventId, input.appointmentId]);
    const eligible = await client.query<{
      event_id: number;
      event_type: AppointmentCommunicationEventType;
      whatsapp_status: string;
      resend_status: ResendAppointmentOutcome | null;
      resend_tracked: boolean;
      last_signal_at: Date | null;
      email_status: string;
      email_attempted_at: Date | null;
    }>(`
      SELECT event.id AS event_id, event.event_type, event.whatsapp_status, resend.status AS resend_status,
        resend.event_id IS NOT NULL AS resend_tracked, resend.last_signal_at,
        event.email_status, event.email_attempted_at AT TIME ZONE 'UTC' AS email_attempted_at
      FROM ${table("appointment_notification_events")} event
      INNER JOIN ${table("appointments")} appointment
        ON appointment.id = event.appointment_id
      INNER JOIN ${table("locations")} location ON location.id = appointment.location_id
      ${join}
      ${emailJoin}
      WHERE event.id = $1
        AND appointment.id = $2
        AND appointment.location_id = $3
        AND (event.whatsapp_status = 'failed' OR ${unconfirmedWhatsApp}
          OR (event.whatsapp_status = 'skipped' AND (sms.status IS NOT NULL OR resend.event_id IS NOT NULL
            OR (event.processing_completed_at IS NOT NULL AND event.email_status IN ('failed', 'skipped', 'unknown', 'sent')
              AND COALESCE(event.error_code, '') NOT IN ('STALE_EVENT', 'REMINDER_WINDOW_EXPIRED', 'REMINDERS_DISABLED')))))
        AND sms.status IS DISTINCT FROM 'delivered'
        AND event.event_type = ANY($4::text[])
        AND event.event_revision = appointment.notification_revision
        AND event.appointment_start_time = appointment.start_time
        AND (
          (event.event_type = 'appointment_cancelled' AND appointment.status IN ('cancelled', 'late_cancelled'))
          OR (event.event_type <> 'appointment_cancelled' AND appointment.status NOT IN ('cancelled', 'late_cancelled'))
        )
      FOR UPDATE OF event, appointment
    `, [input.eventId, input.appointmentId, input.locationId, appointmentCommunicationEventTypes]);
    const event = eligible.rows[0];
    if (!event || isResendDeliveryConfirmed(event.resend_status) || (event.resend_tracked && event.email_status !== "failed"
      && !resendAppointmentNeedsAttention({ status: event.resend_status, lastSignalAt: event.last_signal_at }, event.email_attempted_at, now))) {
      throw new AppointmentCommunicationFollowupError(
        "A falha de comunicação não existe, já não é atual ou não pertence a esta localização.",
        "APPOINTMENT_COMMUNICATION_FAILURE_NOT_FOUND",
        404,
      );
    }

    const inserted = await client.query<{ event_id: number }>(`
      INSERT INTO ${table("appointment_communication_followups")} (
        appointment_notification_event_id, contacted_by_user_id, contact_method,
        contacted_at, created_at
      ) VALUES ($1, $2, $3, $4::timestamp, $4::timestamp)
      ON CONFLICT (appointment_notification_event_id) DO NOTHING
      RETURNING appointment_notification_event_id AS event_id
    `, [
      input.eventId,
      input.actor.userId,
      input.contactMethod,
      timestamp,
    ]);

    if (inserted.rowCount) {
      // Reuse the locked event row so a concurrent reservation also sees the suppression.
      // A reservation already in flight is resolved at the provider boundary and keeps its history.
      await client.query(`
        UPDATE ${table("appointment_notification_events")}
        SET email_status = 'skipped', email_error_code = 'MANUAL_CONTACT_RECORDED', updated_at = $2::timestamp
        WHERE id = $1 AND email_status IN ('not_needed', 'pending') AND email_attempted_at IS NULL
      `, [input.eventId, timestamp]);
      await client.query(`
        INSERT INTO ${table("audit_logs")} (
          actor_type, actor_id, actor_name, actor_user_id, location_id,
          action, entity_type, entity_id, summary, metadata, created_at
        ) VALUES ($1, $2, $3, $2, $4,
          'appointment.communication_manual_contact_recorded',
          'appointment_notification_event', $5,
          'Contacto manual sobre a comunicação da marcação registado.', $6, $7::timestamp)
      `, [
        input.actor.actorType ?? "admin",
        input.actor.userId,
        input.actor.displayName,
        input.locationId,
        input.eventId,
        serializeSafeAuditMetadata({
          appointmentId: input.appointmentId,
          notificationEventId: input.eventId,
          eventType: event.event_type,
          whatsappStatus: event.whatsapp_status === "failed" || event.whatsapp_status === "skipped"
            ? event.whatsapp_status : "unconfirmed",
          contactMethod: input.contactMethod,
        }),
        timestamp,
      ]);
    }

    const saved = await client.query<{
      contacted_at: Date | string;
      contacted_by_user_id: number;
      contacted_by_name: string;
      contact_method: AppointmentManualContactMethod;
    }>(`
      SELECT followup.contacted_at, followup.contacted_by_user_id,
        user_account.display_name AS contacted_by_name, followup.contact_method
      FROM ${table("appointment_communication_followups")} followup
      INNER JOIN ${table("users")} user_account
        ON user_account.id = followup.contacted_by_user_id
      WHERE followup.appointment_notification_event_id = $1
    `, [input.eventId]);
    await client.query("COMMIT");
    const followup = saved.rows[0];
    return {
      created: Boolean(inserted.rowCount),
      eventId: input.eventId,
      contactedAt: new Date(followup.contacted_at).toISOString(),
      contactedByUserId: Number(followup.contacted_by_user_id),
      contactedByName: followup.contacted_by_name,
      contactMethod: followup.contact_method,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
