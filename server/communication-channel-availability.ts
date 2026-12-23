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
      && ["PHONE_INELIGIBLE", "SMS_BOOKING_DECLINED", "SMS_OPT_IN_MISSING", "SMS_OPT_IN_REVOKED", "EVENT_TYPE_DISABLED",
        "SMS_SUBMISSIONS_PAUSED", "SMS_CONTENT_DOES_NOT_FIT"].includes(smsReason ?? "")));
}

/** Never expose provider diagnostics, balances or budget thresholds through the Admin API. */
export function omissionText(channel: string, reason: string | null | undefined) {
  if (channel === "whatsapp") {
    if (reason === "WHATSAPP_OPT_IN_MISSING") return "Sem autorização WhatsApp.";
    if (reason === "INVALID_RECIPIENT") return "Telemóvel inválido.";
    if (reason === "WHATSAPP_DISABLED" || reason === "WHATSAPP_RECURRING_TEMPLATE_DISABLED") return "WhatsApp indisponível.";
  }
  if (channel === "email") {
    if (reason === "EMAIL_MISSING") return "Email não indicado.";
    if (reason === "EMAIL_INVALID") return "Email inválido.";
    if (reason === "EMAIL_DISABLED" || reason === "EMAIL_NOT_CONFIGURED") return "Email indisponível.";
  }
  if (channel === "sms") {
    if (reason === "SMS_BOOKING_DECLINED") return "O cliente optou por não receber notificações WhatsApp/SMS nesta marcação.";
    if (reason === "SMS_OPT_IN_MISSING" || reason === "SMS_OPT_IN_REVOKED") return "Sem autorização SMS.";
    if (reason === "PHONE_INELIGIBLE") return "Telemóvel não elegível para SMS.";
    if (["APPOINTMENT_LIMIT", "CONTACT_LIMIT", "HOURLY_LIMIT", "DAILY_LIMIT", "MONTHLY_BUDGET_LIMIT"].includes(reason ?? "")) {
      return "Limite de envio atingido.";
    }
    return "SMS indisponível.";
  }
  return undefined;
}
