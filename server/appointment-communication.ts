import type { Appointment, AppointmentNotificationEvent } from "@shared/schema";
import type {
  AppointmentCommunication,
  AppointmentCommunicationKind,
  AppointmentEmailStatus,
  AppointmentWhatsAppStatus,
} from "@shared/appointment-communication";

type Notification = Pick<AppointmentNotificationEvent,
  | "id" | "appointmentId" | "eventType" | "eventRevision" | "appointmentStartTime"
  | "whatsappStatus" | "errorCode" | "sentAt" | "deliveredAt" | "readAt" | "failedAt"
  | "whatsappAcceptedAt" | "emailStatus" | "emailErrorCode"
>;

const kinds = new Map<string, AppointmentCommunicationKind>([
  ["appointment_confirmation", "confirmation"],
  ["appointment_rescheduled", "reschedule"],
  ["appointment_updated", "update"],
  ["appointment_cancelled", "cancellation"],
  ["appointment_reminder_day_before", "reminder"],
]);

function whatsappStatus(event: Notification): AppointmentWhatsAppStatus {
  // Keep recorded delivery evidence visible even for rows written before receipt reconciliation.
  if (event.readAt || event.whatsappStatus === "read") return "read";
  if (event.deliveredAt || event.whatsappStatus === "delivered") return "delivered";
  if (event.failedAt || event.whatsappStatus === "failed") return "failed";
  if (event.sentAt || event.whatsappStatus === "sent") return "sent";
  if (event.whatsappAcceptedAt || event.whatsappStatus === "accepted") return "accepted";
  if (event.whatsappStatus === "pending" || event.whatsappStatus === "skipped") return event.whatsappStatus;
  return "unknown";
}

function emailStatus(event: Notification, whatsapp: AppointmentWhatsAppStatus): AppointmentEmailStatus | null {
  switch (event.emailStatus) {
    case "sending":
    case "sent":
    case "failed":
      return event.emailStatus;
    case "skipped":
      return event.emailErrorCode === "EMAIL_MISSING" ? "missing" : "not_sent";
    default:
      return whatsapp === "failed" ? "not_sent" : null;
  }
}

export function summarizeAppointmentCommunication(
  appointment: Pick<Appointment, "id" | "startTime" | "status" | "notificationRevision">,
  events: readonly Notification[],
  now = new Date(),
): AppointmentCommunication[] {
  const start = new Date(appointment.startTime).getTime();
  const cancelled = appointment.status === "cancelled" || appointment.status === "late_cancelled";
  const actionable = start > now.getTime() && (appointment.status === "booked" || cancelled);
  const current = new Map<"change" | "reminder", { event: Notification; summary: AppointmentCommunication }>();

  for (const event of events) {
    const kind = kinds.get(event.eventType);
    if (!kind || event.appointmentId !== appointment.id
      || event.eventRevision !== appointment.notificationRevision
      || new Date(event.appointmentStartTime).getTime() !== start
      || (kind === "cancellation") !== cancelled
      || (event.whatsappStatus === "skipped" && event.errorCode === "STALE_EVENT")) continue;

    const whatsapp = whatsappStatus(event);
    const email = emailStatus(event, whatsapp);
    if (!actionable && whatsapp === "pending" && email === null) continue;

    const group = kind === "reminder" ? "reminder" : "change";
    const previous = current.get(group);
    if (!previous || previous.event.id < event.id) {
      current.set(group, {
        event,
        summary: { kind, whatsapp, email, needsAttention: actionable && whatsapp === "failed" },
      });
    }
  }

  return (["change", "reminder"] as const).flatMap((group) => {
    const entry = current.get(group);
    return entry ? [entry.summary] : [];
  });
}
