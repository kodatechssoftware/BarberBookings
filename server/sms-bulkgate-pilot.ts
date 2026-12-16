import type { Pool } from "pg";
import { measureSmsText, type SmsOutcome, type SmsProvider } from "./sms-provider";

const endpoint = "https://portal.bulkgate.com/api/2.0/advanced/transactional";
export const bulkGatePilotDatabaseMarker = "barberbookings:isolated-bulkgate-sms-pilot:v1";
const pilotPlans = {
  baptista: { sender: "Baptista", alphabet: "GSM-7", segments: 1 },
  beauty: { sender: "BeautySalon", alphabet: "Unicode", segments: 2 },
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

  return {
    async submit(submission): Promise<SmsOutcome> {
      const { attemptId, recipient, text, segments } = submission;
      const unknown: SmsOutcome = { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" };
      const measured = measureSmsText(text);
      if (recipient !== destination || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(attemptId)
        || measured.alphabet !== plan.alphabet || measured.segments !== plan.segments || measured.segments !== segments) {
        return { status: "failed", reason: "SMS_PILOT_SUBMISSION_BLOCKED" };
      }

      const { rows: [scope] } = await database.query<{ local: boolean }>(
        "SELECT host(inet_server_addr()) = '127.0.0.1' AND current_database() ~ '^sms_bulkgate_pilot_[a-f0-9]{16}$'"
          + " AND shobj_description(oid, 'pg_database') = $1 AS local FROM pg_database WHERE datname=current_database()",
        [bulkGatePilotDatabaseMarker],
      );
      if (!scope?.local) return { status: "failed", reason: "SMS_PILOT_DATABASE_BLOCKED" };

      // This committed claim is never released, including after a timeout.
      // The fixed plan and a unique profile row cap the entire pilot at 3 segments.
      const claim = await database.query(
        "INSERT INTO public.sms_bulkgate_pilot_slots (profile, attempt_id, segments) VALUES ($1,$2,$3)"
          + " ON CONFLICT DO NOTHING RETURNING profile",
        [profile, attemptId, segments],
      );
      if (!claim.rowCount) return { status: "unknown", reason: "SMS_PILOT_SLOT_USED" };

      try {
        const response = await request(endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(4_000),
          headers: { "Content-Type": "application/json", "Idempotency-Key": attemptId },
          body: JSON.stringify({
            application_id: applicationId,
            application_token: applicationToken,
            country: "pt",
            number: [recipient.slice(1)],
            tag: attemptId,
            channel: { sms: { text, sender_id: "gText", sender_id_value: plan.sender, unicode: measured.alphabet === "Unicode" } },
          }),
        });
        if (!response.ok) return unknown;
        const payload = await response.json() as { data?: { response?: unknown } };
        if (!Array.isArray(payload?.data?.response) || payload.data.response.length !== 1) return unknown;
        const row = payload.data.response[0];
        if (!row || row.channel !== "sms" || row.number !== recipient.slice(1)) return unknown;
        if (row.status === "invalid_number" || row.status === "invalid_sender" || row.status === "blacklisted") {
          return { status: "failed", reason: "SMS_PROVIDER_REJECTED" };
        }
        if (row.status !== "accepted" && row.status !== "sent") return unknown;
        if (!validProviderId(row.message_id)) return unknown;
        if (!Array.isArray(row.part_id) || row.part_id.length !== segments
          || !row.part_id.every(validProviderId) || new Set(row.part_id).size !== segments
          || row.part_id.at(-1) !== row.message_id) {
          return { status: "unknown", messageId: row.message_id, reason: "SMS_PARTS_UNVERIFIED" };
        }
        return { status: row.status, messageId: row.message_id };
      } catch {
        return unknown;
      }
    },
  };
}

function validProviderId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value);
}
