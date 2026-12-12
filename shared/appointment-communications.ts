import { z } from "zod";
import type { AppointmentSmsStatus } from "./appointment-sms";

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
  smsReconciliationOverdue?: boolean;
  failedAt: string;
  emailStatus: string;
  emailSentAt: string | null;
  contactedAt: string | null;
  contactedByUserId: number | null;
  contactedByName: string | null;
  contactMethod: AppointmentManualContactMethod | null;
};

export function isPendingAppointmentCommunicationFailure(
  failure: AppointmentCommunicationFailure,
) {
  if (failure.contactedAt || failure.whatsappStatus === "delivered" || failure.whatsappStatus === "read"
    || failure.smsStatus === "delivered" || failure.smsStatus === "suppressed") return false;
  if (!failure.smsStatus) return true;
  if (failure.emailStatus === "sent") return false;
  if (["pending", "accepted", "sent"].includes(failure.smsStatus)) return failure.smsReconciliationOverdue === true;
  return true;
}
