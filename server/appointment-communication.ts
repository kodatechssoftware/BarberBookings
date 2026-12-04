import type { Appointment, AppointmentNotificationEvent } from "@shared/schema";
import { appointmentEmailOutcomeTimeoutMs } from "@shared/appointment-email-outcome";
import type {
  AppointmentCommunication,
  AppointmentCommunicationAlert,
  AppointmentCommunicationDetails,
  AppointmentCommunicationKind,
  AppointmentEmailStatus,
  AppointmentWhatsAppStatus,
} from "@shared/appointment-communication";

export type CommunicationNotification = Pick<AppointmentNotificationEvent,
  | "id" | "appointmentId" | "eventType" | "eventRevision" | "appointmentStartTime"
  | "whatsappStatus" | "errorCode" | "sentAt" | "deliveredAt" | "readAt" | "failedAt"
  | "whatsappAcceptedAt" | "emailStatus" | "emailErrorCode"
> & Partial<Pick<AppointmentNotificationEvent, "emailAttemptedAt" | "processingCompletedAt" | "webhookFallbackClaimedAt">>;

const kinds = new Map<string, AppointmentCommunicationKind>([
  ["appointment_confirmation", "confirmation"],
  ["appointment_rescheduled", "reschedule"],
  ["appointment_updated", "update"],
  ["appointment_cancelled", "cancellation"],
  ["appointment_reminder_day_before", "reminder"],
]);

function whatsappStatus(event: CommunicationNotification): AppointmentWhatsAppStatus {
  // Keep recorded delivery evidence visible even for rows written before receipt reconciliation.
  if (event.readAt || event.whatsappStatus === "read") return "read";
  if (event.deliveredAt || event.whatsappStatus === "delivered") return "delivered";
  if (event.failedAt || event.whatsappStatus === "failed") return "failed";
  if (event.sentAt || event.whatsappStatus === "sent") return "sent";
  if (event.whatsappAcceptedAt || event.whatsappStatus === "accepted") return "accepted";
  if (event.whatsappStatus === "pending" || event.whatsappStatus === "skipped") return event.whatsappStatus;
  return "unknown";
}

function emailStatus(event: CommunicationNotification, whatsapp: AppointmentWhatsAppStatus, now: Date): AppointmentEmailStatus | null {
  const cutoff = now.getTime() - appointmentEmailOutcomeTimeoutMs;
  switch (event.emailStatus) {
    case "sending":
      return event.emailAttemptedAt && event.emailAttemptedAt.getTime() <= cutoff ? "unknown" : "sending";
    case "unknown":
    case "sent":
    case "failed":
      return event.emailStatus;
    case "skipped":
      return event.emailErrorCode === "EMAIL_MISSING" ? "missing" : "not_sent";
    default:
      if (whatsapp === "failed" && (event.processingCompletedAt === null
        || (event.webhookFallbackClaimedAt && event.webhookFallbackClaimedAt.getTime() > cutoff))) return "pending";
      return whatsapp === "failed" ? "not_sent" : null;
  }
}

export type CommunicationAppointment = Pick<Appointment, "id" | "startTime" | "status" | "notificationRevision">;
export const communicationAlertStatuses = ["booked", "cancelled", "late_cancelled"] as const;

function currentCommunication(
  appointment: CommunicationAppointment,
  events: readonly CommunicationNotification[],
  now: Date,
) {
  const start = new Date(appointment.startTime).getTime();
  const cancelled = appointment.status === "cancelled" || appointment.status === "late_cancelled";
  const actionable = start > now.getTime() && communicationAlertStatuses.some((status) => status === appointment.status);
  const current = new Map<"change" | "reminder", { event: CommunicationNotification; summary: AppointmentCommunication }>();

  for (const event of events) {
    const kind = kinds.get(event.eventType);
    if (!kind || event.appointmentId !== appointment.id
      || event.eventRevision !== appointment.notificationRevision
      || new Date(event.appointmentStartTime).getTime() !== start
      || (kind === "cancellation") !== cancelled
      || (event.whatsappStatus === "skipped" && event.errorCode === "STALE_EVENT")) continue;

    const whatsapp = whatsappStatus(event);
    const email = emailStatus(event, whatsapp, now);
    if (!actionable && whatsapp === "pending" && email === null) continue;

    const group = kind === "reminder" ? "reminder" : "change";
    const previous = current.get(group);
    if (!previous || previous.event.id < event.id) {
      current.set(group, {
        event,
        summary: { kind, whatsapp, email, needsAttention: actionable && (whatsapp === "failed"
          || (email === "unknown" && whatsapp !== "delivered" && whatsapp !== "read")) },
      });
    }
  }

  return (["change", "reminder"] as const).flatMap((group) => {
    const entry = current.get(group);
    return entry ? [entry] : [];
  });
}

export function summarizeAppointmentCommunication(
  appointment: CommunicationAppointment,
  events: readonly CommunicationNotification[],
  now = new Date(),
): AppointmentCommunication[] {
  return currentCommunication(appointment, events, now).map(({ summary }) => summary);
}

export function getAppointmentCommunicationDetails(
  appointment: CommunicationAppointment,
  events: readonly CommunicationNotification[],
  now = new Date(),
): AppointmentCommunicationDetails {
  const current = currentCommunication(appointment, events, now);
  const currentIds = new Set(current.map(({ event }) => event.id));
  const history = [...events].sort((a, b) => b.id - a.id).flatMap((event) => {
    const kind = kinds.get(event.eventType);
    if (!kind || event.appointmentId !== appointment.id || currentIds.has(event.id) || !event.appointmentStartTime) return [];
    const whatsapp = whatsappStatus(event);
    const email = emailStatus(event, whatsapp, now);
    if (!["accepted", "sent", "delivered", "read", "failed"].includes(whatsapp)
      && email !== "sent" && email !== "failed" && email !== "unknown") return [];
    return [{ kind, whatsapp, email, startTime: event.appointmentStartTime.toISOString() }];
  }).slice(0, 10);
  return { current: current.map(({ summary }) => summary), history };
}

export function summarizeAppointmentCommunicationAlerts(
  rows: ReadonlyArray<{ appointment: CommunicationAppointment; notification: CommunicationNotification }>,
  now: Date,
): AppointmentCommunicationAlert[] {
  const candidates = new Map<number, { appointment: CommunicationAppointment; events: CommunicationNotification[] }>();
  for (const { appointment, notification } of rows) {
    const group = candidates.get(appointment.id);
    if (group) group.events.push(notification);
    else candidates.set(appointment.id, { appointment, events: [notification] });
  }

  return Array.from(candidates.values())
    .sort((a, b) => a.appointment.startTime.getTime() - b.appointment.startTime.getTime() || a.appointment.id - b.appointment.id)
    .flatMap(({ appointment, events }) => {
      const notifications = summarizeAppointmentCommunication(appointment, events, now)
        .filter(({ needsAttention }) => needsAttention)
      .map(({ kind, email, whatsapp }) => ({ kind, email, ...(whatsapp !== "failed" ? { whatsapp } : {}) }));
      return notifications.length > 0 ? [{ appointmentId: appointment.id, notifications }] : [];
    });
}
