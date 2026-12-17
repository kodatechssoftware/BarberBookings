import type { Application } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import type { AppointmentNotificationDependencies } from "./appointment-notifications";
import { createAppointmentSmsFallback } from "./appointment-sms-fallback";
import { createBulkGateSmsProvider } from "./sms-bulkgate";
import { reconcileBulkGateDeliveryReports, registerBulkGateDeliveryWebhook } from "./sms-bulkgate-delivery";
import { notificationTable } from "./notification-sms-profile";

const positiveInteger = z.number().int().positive();
const policySchema = z.strictObject({
  locationIds: z.array(positiveInteger).min(1),
  eligibleFrom: z.iso.datetime({ offset: true }),
  monthlySegments: positiveInteger,
  monthlyBudgetEurMicros: positiveInteger,
  segmentCostEurMicros: positiveInteger,
  hourlyMessages: positiveInteger,
  dailyMessages: positiveInteger,
  dailyPerContact: positiveInteger,
  perAppointment: positiveInteger,
  wallet: z.strictObject({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,60}$/),
    minimumCreditsMicros: positiveInteger,
  }),
});

export function prepareBulkGateSmsRuntime(
  app: Application, pool: Pool, senderId: "Baptista" | "BeautySalon", env = process.env, request: typeof fetch = fetch,
) {
  if (env.NOTIFICATION_BULKGATE_ENABLED !== "true") return undefined;
  const gatewaySecret = env.NOTIFICATION_BULKGATE_GATEWAY_SECRET;
  const businessKey = env.NOTIFICATION_SMS_BUSINESS_KEY ?? "";
  const contactKeySecret = env.NOTIFICATION_SMS_CONTACT_KEY ?? "";
  const applicationId = env.NOTIFICATION_BULKGATE_APPLICATION_ID ?? "";
  const applicationToken = env.NOTIFICATION_BULKGATE_APPLICATION_TOKEN ?? "";
  if (env.USE_MEMORY_STORAGE === "true" || env.BEAUTY_NOTIFICATION_SIMULATION_ENABLED === "true"
    || env.NOTIFICATION_BULKGATE_VERIFIED_SENDER !== senderId
    || !gatewaySecret || !/^[0-9a-f]{64}$/.test(gatewaySecret)) {
    throw new Error("BulkGate requires an isolated account, validated sender and trusted ingress");
  }
  let candidate: unknown;
  try {
    candidate = JSON.parse(env.NOTIFICATION_BULKGATE_POLICY ?? "");
  } catch {
    throw new Error("Invalid BulkGate SMS policy");
  }
  const policy = policySchema.safeParse(candidate);
  if (!policy.success) throw new Error("Invalid BulkGate SMS policy");
  const { locationIds, eligibleFrom, wallet, ...limits } = policy.data;
  const scope = { businessKey, providerKey: "bulkgate-" + applicationId, locationIds };
  const provider = createBulkGateSmsProvider({ applicationId, applicationToken, senderId, senderVerified: true, country: "pt", wallet }, request);
  const engine = createAppointmentSmsFallback(pool, provider, {
    ...scope, enabled: true, eligibleFrom: new Date(eligibleFrom), contactKeySecret, limits,
  });
  registerBulkGateDeliveryWebhook(app, pool, scope, gatewaySecret);
  return {
    dependencies: {
      smsFallback: engine,
      reconcileSmsProviderReceipts: () => reconcileBulkGateDeliveryReports(pool, scope, engine),
    } satisfies Partial<AppointmentNotificationDependencies>,
    async assertReady() {
      const { rows: [state] } = await pool.query<{ ready: boolean }>(
        "SELECT to_regclass($1) IS NOT NULL AND to_regclass($2) IS NOT NULL AS ready",
        [notificationTable("appointment_bulkgate_reports"), notificationTable("appointment_sms_submission_control")],
      );
      if (!state?.ready) throw new Error("BulkGate receipt ledger is not ready");
      const { rows: [binding] } = await pool.query<{ provider: string }>(
        `SELECT provider FROM ${notificationTable("appointment_sms_submission_control")} WHERE business_key=$1`, [businessKey],
      );
      // No automatic create/unpause of real accounts at startup.
      if (binding?.provider !== scope.providerKey) throw new Error("BulkGate billing account binding is missing");
    },
  };
}
