import { z } from "zod";
import type { AppointmentSmsStatus } from "./appointment-sms";
import { isResendDeliveryConfirmed } from "./appointment-resend-delivery";

export const appointmentManualContactMethodSchema = z.enum(["sms", "phone", "other"]);

export type AppointmentManualContactMethod = z.infer<typeof appointmentManualContactMethodSchema>;

export const appointmentCommunicationEventTypes = [
  "appointment_confirmation",
  "appointment_rescheduled",
  "appointment_updated",
  "appointment_cancelled",
  "appointment_reminder_day_before",
] as const;

export type AppointmentCommunicationEventType = (typeof appointmentCommunicationEventTypes)[number];

export type AppointmentCommunicationFailure = {
  eventId: number;
  eventType: AppointmentCommunicationEventType;
  whatsappStatus: "failed" | "unconfirmed" | "skipped" | "delivered" | "read";
  smsStatus?: AppointmentSmsStatus;
  whatsappOmission?: string;
  smsOmission?: string;
  smsConsentMissing?: boolean;
  emailOmission?: string;
  smsReconciliationOverdue?: boolean;
  failedAt: string;
  emailStatus: string;
  emailSentAt: string | null;
  emailReconciliationOverdue?: boolean;
  actionable?: boolean;
  channelsUnavailable?: boolean;
  contactedAt: string | null;
  contactedByUserId: number | null;
  contactedByName: string | null;
  contactMethod: AppointmentManualContactMethod | null;
};

export function isPendingAppointmentCommunicationFailure(
  failure: AppointmentCommunicationFailure,
) {
  if (failure.channelsUnavailable || failure.actionable === false || failure.contactedAt || failure.whatsappStatus === "delivered" || failure.whatsappStatus === "read"
    || failure.smsStatus === "delivered" || failure.smsStatus === "suppressed" || isResendDeliveryConfirmed(failure.emailStatus)) return false;
  if (failure.emailReconciliationOverdue !== undefined) {
    if (failure.smsStatus && ["pending", "accepted", "sent", "unknown"].includes(failure.smsStatus)
      && !failure.smsReconciliationOverdue) return false;
    return failure.emailReconciliationOverdue;
  }
  if (failure.smsStatus && ["pending", "accepted", "sent", "unknown"].includes(failure.smsStatus)) return failure.smsReconciliationOverdue === true;
  if (["sent", "pending", "sending"].includes(failure.emailStatus)) return false;
  return true;
}
