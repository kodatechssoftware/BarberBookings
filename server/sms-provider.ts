export type SmsOutcome = (
  | { status: "accepted" | "sent" | "delivered"; messageId: string }
  | { status: "failed" | "temporary" | "unknown"; messageId?: string; reason: string }
) & { partId?: string };

export type SmsSubmission = {
  attemptId: string;
  recipient: string;
  text: string;
  segments: number;
};

export type SmsReceipt = SmsOutcome & {
  attemptId: string;
  receiptKey: string;
};

export interface SmsProvider {
  // Only an adapter that guarantees this verified sender on every submission may set it.
  readonly verifiedSenderId?: string;
  supportsRecipient?(recipient: string): boolean;
  checkAvailability?(): Promise<"SMS_PROVIDER_LOW_CREDIT" | "SMS_PROVIDER_BALANCE_UNVERIFIED" | null>;
  submit(submission: SmsSubmission): Promise<SmsOutcome>;
}

// Each simulation receives the logical attempt ID. It can publish any ordered
// sequence of simulated receipts, including before resolving or rejecting submit().
export function createSimulatedSmsProvider(
  simulate: (submission: SmsSubmission) => Promise<SmsOutcome> | SmsOutcome,
): SmsProvider {
  return { submit: async (submission) => simulate(submission) };
}

const gsmBasic = new Set(Array.from(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
));
const gsmExtended = new Set(Array.from("\f^{}\\[~]|€"));

export function measureSmsText(text: string) {
  const characters = Array.from(text);
  const gsm = characters.every(character => gsmBasic.has(character) || gsmExtended.has(character));
  const units = characters.map(character => gsm ? (gsmExtended.has(character) ? 2 : 1) : character.length);
  const total = units.reduce((sum, size) => sum + size, 0);
  const alphabet = gsm ? "GSM-7" : "Unicode";
  if (total <= (gsm ? 160 : 70)) return { alphabet, units: total, segments: total ? 1 : 0 };
  const limit = gsm ? 153 : 67;
  let segments = 1;
  let used = 0;
  for (const size of units) {
    if (used + size > limit) {
      segments += 1;
      used = 0;
    }
    used += size;
  }
  return { alphabet, units: total, segments };
}

export function measureSmsSegments(text: string) {
  const { alphabet, segments } = measureSmsText(text);
  return { alphabet, segments };
}
