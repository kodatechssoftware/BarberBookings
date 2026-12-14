import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { normalizePhoneNumber } from "@shared/phone-countries";
import { createAppointmentSmsFallback } from "./appointment-sms-fallback";
import { simulationDatabaseMarker, simulationPhones, type BeautyNotificationSimulation } from "./beauty-notification-simulation-config";
import { createSimulatedSmsProvider } from "./sms-provider";
import type { AppointmentNotificationDependencies } from "./appointment-notifications";

export async function assertSimulationDatabase(pool: Pool, config: BeautyNotificationSimulation) {
  const { rows: [identity] } = await pool.query<{
    name: string;
    loopback: boolean;
    listen: string;
    marker: string | null;
    external_jobs: boolean;
  }>(`
    SELECT current_database() AS name,
      (inet_server_addr() = '127.0.0.1'::inet AND inet_client_addr() = '127.0.0.1'::inet) AS loopback,
      current_setting('listen_addresses') AS listen,
      pg_catalog.shobj_description(oid, 'pg_database') AS marker,
      EXISTS (SELECT FROM pg_catalog.pg_extension WHERE extname IN ('pg_cron', 'pg_net')) AS external_jobs
    FROM pg_catalog.pg_database WHERE datname = current_database()
  `);
  if (!identity || identity.name !== config.databaseName || !identity.loopback
    || !identity.listen.split(",").every(host => ["127.0.0.1", "::1", "localhost"].includes(host.trim()))
    || identity.marker !== simulationDatabaseMarker || identity.external_jobs) {
    throw new Error("Beauty notification simulation requires an explicitly marked, isolated PostgreSQL database.");
  }
  const { rows: [foundation] } = await pool.query<{ ready: boolean }>(`
    SELECT to_regclass('public.schema_migrations') IS NOT NULL
      AND to_regclass('public.appointment_sms_preferences') IS NOT NULL
      AND to_regclass('public.appointment_sms_attempts') IS NOT NULL
      AND to_regclass('public.appointment_sms_receipts') IS NOT NULL
      AND to_regclass('public.appointment_sms_budget_alerts') IS NOT NULL AS ready
  `);
  if (!foundation.ready) throw new Error("Beauty notification simulation requires migration 0037.");
  const { rows: [state] } = await pool.query<{ ready: boolean; previous_events: boolean }>(`
    SELECT (EXISTS (SELECT FROM public.schema_migrations WHERE name = '0037_beauty_simulated_sms_fallback.sql')
        AND EXISTS (SELECT FROM public.locations WHERE id = $1 AND is_active)) AS ready,
      EXISTS (
        SELECT FROM public.appointment_notification_events
        WHERE created_at < $2::timestamptz AT TIME ZONE 'UTC'
          OR provider_message_id NOT LIKE 'wamid.simulation-%'
      ) AS previous_events
  `, [config.policy.locationIds[0], config.policy.eligibleFrom]);
  if (!state.ready || state.previous_events) {
    throw new Error("Beauty notification simulation found an invalid policy location, ledger, or pre-existing outbox.");
  }
}

function scenarioFor(recipient: string) {
  const phone = normalizePhoneNumber(recipient);
  return phone && Object.hasOwn(simulationPhones, phone) ? simulationPhones[phone as keyof typeof simulationPhones] : undefined;
}

export async function createSimulatedNotificationDependencies(
  pool: Pool,
  config: BeautyNotificationSimulation,
  dependencies: AppointmentNotificationDependencies,
): Promise<AppointmentNotificationDependencies> {
  const provider = createSimulatedSmsProvider(async ({ recipient, attemptId }) => {
    const scenario = scenarioFor(recipient);
    const messageId = "sms.simulation-" + attemptId;
    if (scenario === "sms-timeout") return new Promise(() => {});
    if (scenario === "sms-accepted") return { status: "accepted", messageId };
    if (scenario === "sms-delivered" || scenario === "sms-failed") {
      const receipt = scenario === "sms-delivered"
        ? { status: "delivered" as const }
        : { status: "failed" as const, reason: "SMS_SIMULATED_REJECTION" };
      await fallback.recordReceipt({ ...receipt, attemptId, messageId, receiptKey: "simulation:receipt" });
      return { status: "accepted", messageId };
    }
    return { status: "failed", reason: "SMS_SIMULATION_CONTACT_NOT_ALLOWED" };
  });
  const fallback = createAppointmentSmsFallback(pool, provider, config.policy);
  // Only the reserved scenario numbers can acquire an opt-in in this mode.
  for (const phone of Object.keys(simulationPhones)) {
    if (config.smsOptIn.has(phone)) await fallback.setPreference(config.policy.locationIds[0], phone, true, true);
  }

  const sendEmail = async ({ customerEmail }: { customerEmail: string }) =>
    /^[a-z0-9._+-]+@example\.test$/i.test(customerEmail.trim())
      ? { sent: true, providerMessageId: "email.simulation-" + randomUUID(), errorCode: null }
      : { sent: false, providerMessageId: null, errorCode: "EMAIL_SIMULATION_CONTACT_NOT_ALLOWED" };

  return {
    ...dependencies,
    whatsappEnabled: true,
    deferWhatsappWhenDisabled: false,
    smsFallback: fallback,
    async sendWhatsApp({ recipient, eventType }) {
      const scenario = scenarioFor(recipient);
      const base = { provider: "meta" as const, templateName: "simulation_" + eventType };
      if (!scenario || scenario === "whatsapp-unknown") {
        const code = scenario ? "META_SIMULATED_TIMEOUT" : "META_SIMULATION_CONTACT_NOT_ALLOWED";
        return { ...base, outcome: "unknown", providerMessageId: null, providerStatus: code, responseStatus: null, errorCode: code };
      }

      const messageId = "wamid.simulation-" + randomUUID();
      const finalStatus = scenario === "whatsapp-delivered" ? "delivered" : "failed";
      // Exercise the same early-receipt association and precedence as the worker
      // uses for Meta. These receipts are written locally, without an HTTP route.
      for (const status of ["sent", finalStatus]) {
        await dependencies.storage.createMetaWebhookReceipt({
          receiptKey: messageId + ":" + status, providerMessageId: messageId, status,
          providerTimestamp: new Date(), errorCode: status === "failed" ? "131026" : null,
          wabaId: "simulation", phoneNumberId: "simulation",
          notificationEventId: null, payloadSummary: null,
        });
      }
      return { ...base, outcome: "accepted", providerMessageId: messageId, providerStatus: "accepted",
        responseStatus: 200, errorCode: null };
    },
    sendConfirmationEmail: sendEmail,
    sendRescheduleEmail: sendEmail,
    sendUpdatedEmail: sendEmail,
    sendCancellationEmail: sendEmail,
    sendReminderEmail: sendEmail,
    sendRecurringConfirmationEmail: sendEmail,
  };
}
