import type { AppointmentSmsStatus } from "@shared/appointment-sms";

// Absence of an eligible contact is informational. Use only recorded omissions,
// never today's preferences, and never hide an actual attempt or provider failure.
export function hasNoEligibleCommunicationChannel({
  whatsappStatus, whatsappError, emailStatus, emailError, smsStatus, smsReason, completed,
}: {
  whatsappStatus: string;
  whatsappError: string | null;
  emailStatus: string;
  emailError: string | null;
  smsStatus?: AppointmentSmsStatus | null;
  smsReason?: string | null;
  completed: boolean;
}) {
  return completed && whatsappStatus === "skipped"
    && ["WHATSAPP_OPT_IN_MISSING", "INVALID_RECIPIENT", "WHATSAPP_DISABLED", "WHATSAPP_RECURRING_TEMPLATE_DISABLED"].includes(whatsappError ?? "")
    && emailStatus === "skipped" && ["EMAIL_MISSING", "EMAIL_INVALID"].includes(emailError ?? "")
    && (!smsStatus || (smsStatus === "skipped"
      && ["PHONE_INELIGIBLE", "SMS_OPT_IN_MISSING", "SMS_OPT_IN_REVOKED", "EVENT_TYPE_DISABLED"].includes(smsReason ?? "")));
}
