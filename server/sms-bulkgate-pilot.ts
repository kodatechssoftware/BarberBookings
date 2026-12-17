import type { Pool } from "pg";
import { measureSmsText, type SmsOutcome, type SmsProvider } from "./sms-provider";
import { createBulkGateSmsProvider } from "./sms-bulkgate";

export { interpretBulkGateSmsResponse } from "./sms-bulkgate";

export const bulkGatePilotDatabaseMarker = "barberbookings:isolated-bulkgate-sms-pilot:v1";
const pilotPlans = {
  baptista: { sender: "Baptista", gsmOnly: true },
  beauty: { sender: "BeautySalon", gsmOnly: false },
} as const;

type PilotOptions = {
  profile: keyof typeof pilotPlans;
  enabled: true;
  destination: string;
  applicationId: string;
  applicationToken: string;
};

// This provider is deliberately absent from normal application startup. Both
// the direct API probe and the outbox must use the same persistent pilot quota.
export function createBulkGatePilotProvider(
  database: Pool, options: PilotOptions, request: typeof fetch = fetch,
): SmsProvider {
  const { profile, destination, applicationId, applicationToken } = options;
  const plan = Object.hasOwn(pilotPlans, profile) ? pilotPlans[profile] : undefined;
  if (options.enabled !== true || !plan || !/^\+3519\d{8}$/.test(destination)
    || !/^\d{1,20}$/.test(applicationId) || !/^[^\s]{16,255}$/.test(applicationToken)
    || process.env.APP_ENV !== "development" || !["test", "development"].includes(process.env.NODE_ENV ?? "")
    || process.env.RENDER || process.env.RENDER_SERVICE_ID) {
    throw new Error("BulkGate requires explicit local pilot configuration");
  }

  const provider = createBulkGateSmsProvider({ applicationId, applicationToken, senderId: plan.sender, country: "pt" }, request);
  return {
    async submit(submission): Promise<SmsOutcome> {
      const { attemptId, recipient, text, segments } = submission;
      const unknown: SmsOutcome = { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" };
      const measured = measureSmsText(text);
      if (recipient !== destination || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(attemptId)
        || (plan.gsmOnly && measured.alphabet !== "GSM-7") || measured.segments !== 1 || segments !== 1) {
        return { status: "failed", reason: "SMS_PILOT_SUBMISSION_BLOCKED" };
      }

      const { rows: [scope] } = await database.query<{ local: boolean }>(
        "SELECT host(inet_server_addr()) = '127.0.0.1' AND current_database() ~ '^sms_bulkgate_pilot_[a-f0-9]{16}$'"
          + " AND shobj_description(oid, 'pg_database') = $1 AS local FROM pg_database WHERE datname=current_database()",
        [bulkGatePilotDatabaseMarker],
      );
      if (!scope?.local) return { status: "failed", reason: "SMS_PILOT_DATABASE_BLOCKED" };

      // This committed claim is never released, including after a timeout.
      // The fixed plan and a unique profile row cap the entire pilot at 2 segments.
      const claim = await database.query(
        "INSERT INTO public.sms_bulkgate_pilot_slots (profile, attempt_id, segments) VALUES ($1,$2,$3)"
          + " ON CONFLICT DO NOTHING RETURNING profile",
        [profile, attemptId, segments],
      );
      if (!claim.rowCount) return { status: "unknown", reason: "SMS_PILOT_SLOT_USED" };

      return provider.submit(submission);
    },
  };
}
