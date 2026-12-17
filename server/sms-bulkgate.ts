import { measureSmsText, type SmsOutcome, type SmsProvider } from "./sms-provider";

const api = "https://portal.bulkgate.com/api/2.0/advanced/";
const endpoint = api + "transactional";
const heldStatuses = new Set(["paused_in_outbox", "scheduled_to_next_day", "scheduled"]);
const recipientRejections = new Set(["invalid_number", "invalid_sender", "blacklisted", "disabled_country"]);
const quotaRejections = new Set([
  "an_hourly_transaction_messages_quota_has_been_exhausted",
  "the_maximum_allowed_quota_for_sending_transaction_messages_has_been_exceeded",
]);
const requestRejections = new Set([
  "unknown_identity", "banned", "invalid_input_parameters", "invalid_sender", "empty_message",
  "invalid_phone_number", "disabled_country", "blacklisted_number", "no_recipients",
]);
const unknown: SmsOutcome = { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" };

type BulkGateSmsOptions = {
  applicationId: string;
  applicationToken: string;
  senderId: string;
  senderVerified?: true;
  country?: "pt";
  wallet?: { id: string; minimumCreditsMicros: number };
};

// Callers enforce the durable reservation and the transport is injected explicitly.
export function createBulkGateSmsProvider(options: BulkGateSmsOptions, request: typeof fetch): SmsProvider {
  const { applicationId, applicationToken, senderId, senderVerified, country, wallet } = options;
  if (!/^\d{1,20}$/.test(applicationId) || !/^[^\s]{16,255}$/.test(applicationToken)
    || !/^[A-Za-z0-9 ]{1,11}$/.test(senderId) || !/[A-Za-z]/.test(senderId)) {
    throw new Error("Invalid BulkGate SMS adapter configuration");
  }
  const supportsRecipient = (recipient: string) => country === "pt"
    ? /^\+3519\d{8}$/.test(recipient) : /^\+[1-9]\d{6,14}$/.test(recipient);
  return {
    ...(senderVerified === true && { verifiedSenderId: senderId }),
    supportsRecipient,
    ...(wallet && {
      async checkAvailability() {
        const balance = await readBulkGateWallet(options, request);
        if (!balance || balance.wallet !== wallet.id) return "SMS_PROVIDER_BALANCE_UNVERIFIED";
        return balance.credits < wallet.minimumCreditsMicros / 1_000_000 ? "SMS_PROVIDER_LOW_CREDIT" : null;
      },
    }),
    async submit({ attemptId, recipient, text, segments }) {
      const measured = measureSmsText(text);
      if (!supportsRecipient(recipient)
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(attemptId)
        || measured.segments !== 1 || segments !== 1) {
        return { status: "failed", reason: "SMS_INVALID_SUBMISSION" };
      }
      try {
        const response = await request(endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(4_000),
          headers: { "Content-Type": "application/json", "Idempotency-Key": attemptId },
          body: JSON.stringify({
            application_id: applicationId,
            application_token: applicationToken,
            number: [recipient.slice(1)],
            tag: attemptId,
            text,
            channel: { sms: { text, sender_id: "gText", sender_id_value: senderId, unicode: measured.alphabet === "Unicode" } },
          }),
        });
        return interpretBulkGateSmsResponse(await response.json(), recipient, response.status);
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
export function interpretBulkGateSmsResponse(payload: unknown, recipient: string, httpStatus = 200): SmsOutcome {
  const unknown: SmsOutcome = { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" };
  const envelope = record(payload);
  const data = record(envelope?.data);
  if (httpStatus < 200 || httpStatus >= 300 || envelope?.error || !data) {
    // Match the documented rejection envelope. Gateway errors, idempotency
    // conflicts and unfamiliar replies leave the original attempt unresolved.
    if (!data && !envelope?.message_id && !envelope?.sms_id && !envelope?.part_id
      && httpStatus >= 400 && httpStatus < 500 && envelope?.code === httpStatus
      && typeof envelope.error === "string") {
      const type = typeof envelope.type === "string" ? envelope.type : "";
      if (type === "request_is_in_progress" || type === "idempotency_storage_unavailable") return unknown;
      if (httpStatus === 429 || quotaRejections.has(type)) {
        return { status: "failed", reason: "SMS_PROVIDER_QUOTA_REACHED" };
      }
      if (requestRejections.has(type)) return { status: "failed", reason: "SMS_PROVIDER_REJECTED" };
    }
    return unknown;
  }
  const row = data.response === undefined ? data : Array.isArray(data.response) && data.response.length === 1
    ? record(data.response[0]) : undefined;
  if (!row || (row.channel !== undefined && row.channel !== "sms")) return unknown;

  const responseNumber = typeof row.number === "string" ? row.number
    : typeof row.number === "number" && Number.isSafeInteger(row.number) ? String(row.number) : "";
  if (responseNumber !== recipient && responseNumber !== recipient.slice(1)) return unknown;
  if (typeof row.status !== "string" || (row !== data && data.error)
    || (row.error != null && typeof row.error !== "string")) return unknown;
  if (recipientRejections.has(row.status) || row.status === "discarded") {
    // A rejection accompanied by submission evidence is ambiguous.
    if (row.message_id || row.sms_id || (row.part_id != null && (!Array.isArray(row.part_id) || row.part_id.length))) return unknown;
    return { status: "failed", reason: row.status === "discarded" ? "SMS_PROVIDER_QUOTA_REACHED" : "SMS_PROVIDER_REJECTED" };
  }
  if (row.status === "duplicity_message") return unknown;
  if (row.message_id !== undefined && row.sms_id !== undefined && row.message_id !== row.sms_id) return unknown;
  const messageId = row.message_id ?? row.sms_id;
  if (heldStatuses.has(row.status)) {
    const held = { status: "unknown", reason: row.status === "scheduled" ? "SMS_PROVIDER_DEFERRED" : "SMS_PROVIDER_HELD" } as const;
    return validProviderId(messageId) && Array.isArray(row.part_id) && row.part_id.length === 1 && validProviderId(row.part_id[0])
      ? { ...held, messageId, partId: row.part_id[0] } : held;
  }
  if (row.error || (row.status !== "accepted" && row.status !== "sent")) return unknown;
  if (!validProviderId(messageId)) return unknown;
  if (!Array.isArray(row.part_id) || row.part_id.length !== 1 || !validProviderId(row.part_id[0])) {
    return { status: "unknown", messageId, reason: "SMS_PARTS_UNVERIFIED" };
  }
  return { status: row.status, messageId, partId: row.part_id[0] };
}

function validProviderId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value);
}

export async function readBulkGateWallet(
  { applicationId, applicationToken }: Pick<BulkGateSmsOptions, "applicationId" | "applicationToken">,
  request: typeof fetch,
) {
  try {
    const response = await request(api + "info", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(4_000),
      headers: { "Content-Type": "application/json", "Cache-Control": "no-cache" },
      body: JSON.stringify({ application_id: applicationId, application_token: applicationToken }),
    });
    if (!response.ok) return;
    const envelope = record(await response.json());
    const data = record(envelope?.data);
    if (!data || envelope?.error || data.error || data.currency !== "credits" || typeof data.wallet !== "string"
      || !/^[a-zA-Z0-9_-]{1,60}$/.test(data.wallet) || typeof data.credit !== "number"
      || !Number.isFinite(data.credit) || data.credit < 0) return;
    return { wallet: data.wallet, credits: data.credit,
      freeMessages: typeof data.free_messages === "number" && Number.isSafeInteger(data.free_messages) && data.free_messages >= 0
        ? data.free_messages : undefined };
  } catch {
    return;
  }
}
