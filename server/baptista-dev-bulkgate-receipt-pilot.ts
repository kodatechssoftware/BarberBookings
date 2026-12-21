import type { Application } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { createAppointmentSmsFallback } from "./appointment-sms-fallback";
import { reconcileBulkGateDeliveryReports, registerBulkGateDeliveryWebhook } from "./sms-bulkgate-delivery";

export const receiptPilotBusinessKey = "baptista-dev-receipt-pilot-v2";
const configSchema = z.strictObject({
  attemptId: z.uuid(),
  eventId: z.number().int().positive(),
  locationId: z.number().int().positive(),
  applicationId: z.string().regex(/^\d{1,20}$/).refine(id => id !== "41506", "The earlier BulkGate application is excluded"),
  expiresAt: z.iso.datetime(),
});

export function prepareBaptistaDevBulkGateReceiptPilot(app: Application, pool: Pool, env = process.env) {
  const value = env.BAPTISTA_DEV_BULKGATE_RECEIPT_PILOT;
  if (!value) return;
  const config = configSchema.parse(JSON.parse(value));
  const secret = env.NOTIFICATION_BULKGATE_GATEWAY_SECRET;
  const expiry = Date.parse(config.expiresAt);
  const disabled = ["NOTIFICATION_OUTBOX_WORKER_ENABLED", "APPOINTMENT_REMINDERS_ENABLED",
    "WHATSAPP_NOTIFICATIONS_ENABLED", "META_WHATSAPP_WEBHOOK_ENABLED", "META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED",
    "META_WHATSAPP_RECURRING_NOTIFICATIONS_ENABLED"];
  if (env.RENDER_SERVICE_ID !== "srv-d98c6juq1p3s7386f3fg" || env.APP_ENV !== "development"
    || disabled.some(key => env[key] !== "false")
    || ["NOTIFICATION_BULKGATE_ENABLED", "RESEND_APPOINTMENT_WEBHOOK_ENABLED", "BEAUTY_NOTIFICATION_SIMULATION_ENABLED"]
      .some(key => env[key] !== undefined && env[key] !== "" && env[key] !== "false")
    || env.RESEND_API_KEY || env.RESEND_FROM_EMAIL || env.RESEND_APPOINTMENT_WEBHOOK_SECRET
    || env.USE_MEMORY_STORAGE !== "false"
    || env.NOTIFICATION_BULKGATE_APPLICATION_ID || env.NOTIFICATION_BULKGATE_APPLICATION_TOKEN
    || env.BAPTISTA_DEV_BULKGATE_PROBE_UNTIL || !secret || !/^[a-f0-9]{64}$/.test(secret)
    || expiry - Date.now() > 60 * 60_000 || !env.NOTIFICATION_SMS_CONTACT_KEY) {
    throw new Error("BulkGate receipt pilot requires isolated Baptista DEV");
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
  const active = () => Date.now() < expiry;
  registerBulkGateDeliveryWebhook(app, pool, scope, secret, active);

  return function startReceiptReconciliation() {
    let running: Promise<void> | undefined;
    const interval = setInterval(() => {
      if (!active()) {
        clearInterval(interval);
        return;
      }
      if (running) return;
      running = reconcileBulkGateDeliveryReports(pool, scope, engine)
        .catch(() => { console.error("Could not reconcile Baptista DEV pilot receipts"); })
        .finally(() => { running = undefined; });
    }, 3_000);
    interval.unref();
    return async () => {
      clearInterval(interval);
      await running;
    };
  };
}
