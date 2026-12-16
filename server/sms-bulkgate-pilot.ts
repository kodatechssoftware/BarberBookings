import type { Pool } from "pg";
import { measureSmsText, type SmsOutcome, type SmsProvider } from "./sms-provider";

const endpoint = "https://portal.bulkgate.com/api/2.0/advanced/transactional";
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
            text,
            channel: { sms: { text, sender_id: "gText", sender_id_value: plan.sender, unicode: measured.alphabet === "Unicode" } },
          }),
        });
        if (!response.ok) return unknown;
        return interpretBulkGateSmsResponse(await response.json(), recipient);
      } catch {
        return unknown;
      }
    },
  };
}


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

// The API has documented single-recipient and batch response shapes, and its
// documentation uses both message_id and the older sms_id. A response is
// authoritative only when it explicitly identifies this submission.
export function interpretBulkGateSmsResponse(payload: unknown, recipient: string): SmsOutcome {
  const unknown: SmsOutcome = { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" };
  const envelope = record(payload);
  const data = record(envelope?.data);
  if (!data || envelope?.error) return unknown;
  const row = data.response === undefined ? data : Array.isArray(data.response) && data.response.length === 1
    ? record(data.response[0]) : undefined;
  if (!row || (row.channel !== undefined && row.channel !== "sms")) return unknown;

  const responseNumber = typeof row.number === "string" ? row.number
    : typeof row.number === "number" && Number.isSafeInteger(row.number) ? String(row.number) : "";
  if (responseNumber !== recipient && responseNumber !== recipient.slice(1)) return unknown;
  if (row.status === "invalid_number" || row.status === "invalid_sender" || row.status === "blacklisted") {
    return { status: "failed", reason: "SMS_PROVIDER_REJECTED" };
  }
  if (data.error || row.error || (row.status !== "accepted" && row.status !== "sent")) return unknown;
  if (row.message_id !== undefined && row.sms_id !== undefined && row.message_id !== row.sms_id) return unknown;
  const messageId = row.message_id ?? row.sms_id;
  if (!validProviderId(messageId)) return unknown;
  if (!Array.isArray(row.part_id) || row.part_id.length !== 1 || row.part_id[0] !== messageId) {
    return { status: "unknown", messageId, reason: "SMS_PARTS_UNVERIFIED" };
  }
  return { status: row.status, messageId };
}

function validProviderId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value);
}
