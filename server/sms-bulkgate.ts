import { measureSmsText, type SmsOutcome, type SmsProvider } from "./sms-provider";

const endpoint = "https://portal.bulkgate.com/api/2.0/advanced/transactional";
const unknown: SmsOutcome = { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" };

type BulkGateSmsOptions = {
  applicationId: string;
  applicationToken: string;
  senderId: string;
  senderVerified?: true;
  country?: "pt";
};

// Callers enforce the durable reservation and the transport is injected explicitly.
export function createBulkGateSmsProvider(options: BulkGateSmsOptions, request: typeof fetch): SmsProvider {
  const { applicationId, applicationToken, senderId, senderVerified, country } = options;
  if (!/^\d{1,20}$/.test(applicationId) || !/^[^\s]{16,255}$/.test(applicationToken)
    || !/^[A-Za-z0-9 ]{1,11}$/.test(senderId) || !/[A-Za-z]/.test(senderId)) {
    throw new Error("Invalid BulkGate SMS adapter configuration");
  }
  const supportsRecipient = (recipient: string) => country === "pt"
    ? /^\+3519\d{8}$/.test(recipient) : /^\+[1-9]\d{6,14}$/.test(recipient);
  return {
    ...(senderVerified === true && { verifiedSenderId: senderId }),
    supportsRecipient,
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
  if (data.error || row.error) return unknown;
  if (row.status === "invalid_number" || row.status === "invalid_sender" || row.status === "blacklisted") {
    // A rejection accompanied by submission evidence is ambiguous.
    if (row.message_id || row.sms_id || (Array.isArray(row.part_id) && row.part_id.length)) return unknown;
    return { status: "failed", reason: "SMS_PROVIDER_REJECTED" };
  }
  if (row.status !== "accepted" && row.status !== "sent") return unknown;
  if (row.message_id !== undefined && row.sms_id !== undefined && row.message_id !== row.sms_id) return unknown;
  const messageId = row.message_id ?? row.sms_id;
  if (!validProviderId(messageId)) return unknown;
  if (!Array.isArray(row.part_id) || row.part_id.length !== 1 || !validProviderId(row.part_id[0])) {
    return { status: "unknown", messageId, reason: "SMS_PARTS_UNVERIFIED" };
  }
  return { status: row.status, messageId, partId: row.part_id[0] };
}

function validProviderId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value);
}
