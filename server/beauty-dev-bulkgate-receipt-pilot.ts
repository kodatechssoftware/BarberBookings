import type { Application } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { createAppointmentSmsFallback } from "./appointment-sms-fallback";
import { reconcileBulkGateDeliveryReports, registerBulkGateDeliveryWebhook } from "./sms-bulkgate-delivery";

export const receiptPilotBusinessKey = "beauty-dev-receipt-pilot-v1";
const configSchema = z.strictObject({
  attemptId: z.uuid(),
  eventId: z.number().int().positive(),
  locationId: z.number().int().positive(),
  applicationId: z.string().regex(/^\d{1,20}$/).refine(id => !["41506", "41618"].includes(id)),
  expiresAt: z.iso.datetime(),
});

export function prepareBeautyDevBulkGateReceiptPilot(app: Application, pool: Pool, env = process.env) {
  const value = env.BEAUTY_DEV_BULKGATE_RECEIPT_PILOT;
  if (!value) return;
  const config = configSchema.parse(JSON.parse(value));
  const secret = env.NOTIFICATION_BULKGATE_GATEWAY_SECRET;
  const expiry = Date.parse(config.expiresAt);
  const disabled = ["NOTIFICATION_OUTBOX_WORKER_ENABLED", "APPOINTMENT_REMINDERS_ENABLED",
    "WHATSAPP_NOTIFICATIONS_ENABLED", "META_WHATSAPP_WEBHOOK_ENABLED", "META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED",
    "META_WHATSAPP_RECURRING_NOTIFICATIONS_ENABLED", "STAFF_REQUEST_EMAILS_ENABLED",
    "APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED", "APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED",
    "APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED"];
  if (env.RENDER_SERVICE_ID !== "srv-db7ln8qd0e5s73eauv60" || env.APP_ENV !== "development"
    || env.DATABASE_SCHEMA !== "public" || env.MESSAGING_PROVIDER !== "none"
    || disabled.some(key => env[key] !== "false")
    || ["NOTIFICATION_BULKGATE_ENABLED", "RESEND_APPOINTMENT_WEBHOOK_ENABLED", "BEAUTY_NOTIFICATION_SIMULATION_ENABLED"]
      .some(key => env[key] !== undefined && env[key] !== "" && env[key] !== "false")
    || env.META_WHATSAPP_ACCESS_TOKEN || env.RESEND_API_KEY || env.RESEND_FROM_EMAIL || env.RESEND_APPOINTMENT_WEBHOOK_SECRET
    || env.USE_MEMORY_STORAGE === "true" || env.NOTIFICATION_BULKGATE_APPLICATION_ID || env.NOTIFICATION_BULKGATE_APPLICATION_TOKEN
    || !secret || !/^[a-f0-9]{64}$/.test(secret) || expiry - Date.now() > 60 * 60_000 || !env.NOTIFICATION_SMS_CONTACT_KEY) {
    throw new Error("BulkGate receipt pilot requires isolated Beauty DEV");
  }
  if (expiry <= Date.now()) return;

  const scope = {
    businessKey: receiptPilotBusinessKey, providerKey: "bulkgate-" + config.applicationId,
    locationIds: [config.locationId], eventId: config.eventId, attemptId: config.attemptId,
  };
  const engine = createAppointmentSmsFallback(pool, {
    submit: async () => ({ status: "failed", reason: "SMS_SUBMISSIONS_PAUSED" }),
  }, {
    ...scope, enabled: true, eligibleFrom: new Date(0), contactKeySecret: env.NOTIFICATION_SMS_CONTACT_KEY,
    limits: { monthlySegments: 1, monthlyBudgetEurMicros: 17_000, segmentCostEurMicros: 17_000 },
  });
  let verified = false;
  const active = () => verified && Date.now() < expiry;
  registerBulkGateDeliveryWebhook(app, pool, scope, secret, active);

  return async function startReceiptReconciliation() {
    const { rows: [proof] } = await pool.query<{ valid: boolean }>(`SELECT
      current_database()='postgres' AND current_schema()='public' AND current_user='postgres'
      AND (SELECT system_identifier::text FROM pg_control_system())='7692130048193495360'
      AND (SELECT count(*) FROM public.schema_migrations)=47
      AND EXISTS (SELECT FROM public.appointment_sms_attempts s
        JOIN public.appointment_notification_events e ON e.id=s.event_id AND e.appointment_id=s.appointment_id
        JOIN public.appointments a ON a.id=e.appointment_id
        JOIN public.locations l ON l.id=a.location_id
        WHERE s.id=$1 AND s.event_id=$2 AND s.location_id=$3 AND a.location_id=$3
        AND l.slug='teste-marcelo' AND a.customer_name LIKE 'QA BEAUTY DLR %'
        AND e.event_type='appointment_confirmation' AND s.event_revision=e.event_revision
        AND s.business_key=$4 AND s.provider=$5 AND s.segments=1) AS valid`,
      [config.attemptId, config.eventId, config.locationId, scope.businessKey, scope.providerKey]);
    if (!proof?.valid) throw new Error("BulkGate Beauty DEV receipt pilot database identity or scope mismatch");
    verified = true;
    let running: Promise<void> | undefined;
    const interval = setInterval(() => {
      if (!active()) {
        clearInterval(interval);
        return;
      }
      if (running) return;
      running = reconcileBulkGateDeliveryReports(pool, scope, engine)
        .catch(() => { console.error("Could not reconcile Beauty DEV pilot receipts"); })
        .finally(() => { running = undefined; });
    }, 3_000);
    interval.unref();
  };
}
