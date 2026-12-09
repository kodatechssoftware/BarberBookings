import { createHmac } from "node:crypto";
import type { Appointment, AppointmentNotificationEvent, AuditLog } from "@shared/schema";
import { isDigitsOnly, normalizePhoneNumber } from "@shared/phone-countries";
import { appointmentEmailOutcomeTimeoutMs } from "@shared/appointment-email-outcome";
import type {
  AppointmentCommunication,
  AppointmentCommunicationAlert,
  AppointmentCommunicationDetails,
  AppointmentCommunicationKind,
  AppointmentEmailStatus,
  AppointmentManualWhatsAppAudit,
  AppointmentManualWhatsAppDraft,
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

export function currentFailedWhatsApp(appointment: CommunicationAppointment, events: readonly CommunicationNotification[], now: Date) {
  return currentCommunication(appointment, events, now)
    .filter(({ summary }) => summary.needsAttention && summary.whatsapp === "failed");
}

export function isSameManualWhatsAppAppointment(current: Appointment | undefined, expected: Appointment) {
  return Boolean(current
    && current.id === expected.id
    && current.locationId === expected.locationId
    && current.barberId === expected.barberId
    && current.notificationRevision === expected.notificationRevision
    && current.status === expected.status
    && current.startTime.getTime() === expected.startTime.getTime()
    && current.customerName === expected.customerName
    && current.customerPhone === expected.customerPhone
    && current.whatsappOptIn === expected.whatsappOptIn);
}

export const manualWhatsAppAuditActions = {
  opened: "appointment.whatsapp_manual_opened",
  contacted: "appointment.whatsapp_manual_contacted",
} as const;

export const manualWhatsAppAuditScope = (eventId: number, locationId: number) => JSON.stringify({ eventId, locationId });

export function buildManualWhatsAppDraft(
  appointment: Pick<Appointment, "id" | "locationId" | "barberId" | "customerName" | "customerPhone" | "whatsappOptIn" | "startTime" | "notificationRevision">,
  eventId: number,
  kind: AppointmentCommunicationKind,
  shop: { name: string; timezone: string },
  barber: string,
  secret: string,
): { draft: AppointmentManualWhatsAppDraft; number: string } {
  const phone = appointment.customerPhone?.trim() ?? "";
  const number = isDigitsOnly(phone) ? normalizePhoneNumber(phone).slice(1) : "";
  const unavailable = !number ? "no_phone" : !appointment.whatsappOptIn ? "no_opt_in" : null;
  const timeZone = shop.timezone;
  const day = new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeZone }).format(appointment.startTime);
  const hour = new Intl.DateTimeFormat("pt-PT", { timeStyle: "short", timeZone }).format(appointment.startTime);
  const slot = `para ${day} às ${hour} com ${barber}`;
  const sentence: Record<AppointmentCommunicationKind, string> = {
    confirmation: `Confirmamos a sua marcação ${slot}.`,
    reminder: `Lembramos que tem uma marcação ${slot}.`,
    reschedule: `A sua marcação foi reagendada ${slot}.`,
    update: `A sua marcação foi atualizada e está agendada ${slot}.`,
    cancellation: `A sua marcação ${slot} foi cancelada.`,
  };
  const message = `Olá, ${appointment.customerName.trim()}! ${sentence[kind]}\n\n${shop.name}`;
  const snapshot = createHmac("sha256", secret)
    .update(JSON.stringify([appointment.id, appointment.locationId, appointment.barberId, eventId, appointment.notificationRevision, kind, number, unavailable, message]))
    .digest("hex");
  return { draft: { eventId, kind, snapshot, message, unavailable }, number };
}

export function getManualWhatsAppHistory(
  logs: readonly AuditLog[],
  events: readonly CommunicationNotification[],
  locationId: number,
): AppointmentManualWhatsAppAudit[] {
  const eventsById = new Map(events.map((event) => [event.id, event]));
  return logs.flatMap((log) => {
    const action = log.action === manualWhatsAppAuditActions.opened ? "opened"
      : log.action === manualWhatsAppAuditActions.contacted ? "contacted" : null;
    if (!action || !log.metadata) return [];
    // Only the two numeric identifiers written by the manual contact handler are read.
    const scope = /^\{"eventId":(\d+),"locationId":(\d+)\}$/.exec(log.metadata);
    if (!scope || Number(scope[2]) !== locationId) return [];
    const eventId = Number(scope[1]);
    const kind = kinds.get(eventsById.get(eventId)?.eventType ?? "");
    if (!kind) return [];
    return [{ id: log.id, eventId, kind, action, actor: log.actorName || "Utilizador", at: log.createdAt.toISOString() }];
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
