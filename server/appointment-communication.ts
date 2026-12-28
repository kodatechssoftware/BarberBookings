import { omissionText } from "./communication-channel-availability";
import type { AppointmentSmsStatus } from "@shared/appointment-sms";
import { hasNoEligibleCommunicationChannel } from "./communication-channel-availability";
import { createHmac } from "node:crypto";
import type { Appointment, AppointmentNotificationEvent, AuditLog } from "@shared/schema";
import { isDigitsOnly, normalizePhoneNumber, normalizeSupportedPhone } from "@shared/phone-countries";
import { appointmentEmailOutcomeTimeoutMs } from "@shared/appointment-email-outcome";
import { isAppointmentReminderDeliveryWindow } from "./appointment-reminders";
import { isResendDeliveryConfirmed, resendAppointmentNeedsAttention, type ResendAppointmentDelivery } from "@shared/appointment-resend-delivery";
import { manualContactMethods, type AppointmentManualContactMethod } from "@shared/appointment-communication";
import type {
  AppointmentCommunication,
  AppointmentCommunicationAlert,
  AppointmentCommunicationDetails,
  AppointmentCommunicationContact,
  AppointmentCommunicationKind,
  AppointmentCommunicationOmission,
  AppointmentEmailStatus,
  AppointmentManualWhatsAppAudit,
  AppointmentManualWhatsAppDraft,
  AppointmentWhatsAppStatus,
} from "@shared/appointment-communication";

export type CommunicationNotification = { smsStatus?: AppointmentSmsStatus; smsOverdue?: boolean; smsReason?: string | null; resendDelivery?: ResendAppointmentDelivery } & Pick<AppointmentNotificationEvent,
  | "id" | "appointmentId" | "eventType" | "eventRevision" | "appointmentStartTime"
  | "whatsappStatus" | "errorCode" | "sentAt" | "deliveredAt" | "readAt" | "failedAt"
  | "whatsappAcceptedAt" | "emailStatus" | "emailErrorCode"
> & Partial<Pick<AppointmentNotificationEvent,
  "emailAttemptedAt" | "processingCompletedAt" | "webhookFallbackClaimedAt"
  | "whatsappAttemptedAt" | "emailSentAt" | "createdAt" | "responseStatus" | "availableAt" | "processingStartedAt"
  | "emailDeliveredAt"
>>;

const kinds = new Map<string, AppointmentCommunicationKind>([
  ["appointment_confirmation", "confirmation"],
  ["appointment_recurring_confirmation", "confirmation"],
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
  if (event.resendDelivery?.status === "complained") return "complained";
  if (event.emailDeliveredAt) return "delivered";
  if (event.resendDelivery?.status) return event.resendDelivery.status === "accepted" ? "sent" : event.resendDelivery.status;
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
      if (whatsapp !== "failed" && whatsapp !== "skipped" && !event.smsStatus) return null;
      if ((event.processingCompletedAt === null && event.createdAt && event.createdAt.getTime() > cutoff)
        || (event.webhookFallbackClaimedAt && event.webhookFallbackClaimedAt.getTime() > cutoff)) return "pending";
      return "not_sent";
  }
}

export type CommunicationAppointment = Pick<Appointment, "id" | "startTime" | "status" | "notificationRevision">;
export type CommunicationContactAppointment = CommunicationAppointment & Pick<Appointment,
  "locationId" | "barberId" | "serviceId" | "customerName" | "customerPhone" | "customerEmail" | "whatsappOptIn">;

export const communicationAlertStatuses = ["booked", "cancelled", "late_cancelled"] as const;

function requiresFollowUp(event: CommunicationNotification, whatsapp: AppointmentWhatsAppStatus, email: AppointmentEmailStatus | null, now: Date) {
  if (whatsapp === "delivered" || whatsapp === "read" || event.smsStatus === "delivered" || isResendDeliveryConfirmed(email)
    || event.smsStatus === "suppressed") return false;
  if (event.smsStatus && ["pending", "accepted", "sent", "unknown"].includes(event.smsStatus)) return event.smsOverdue === true;
  if (email === "failed" || email === "bounced") return true;
  if (event.resendDelivery) return resendAppointmentNeedsAttention(event.resendDelivery, event.emailAttemptedAt, now);
  if (email === "pending" || email === "sending" || email === "sent") return false;
  const reconciliationMs = 10 * 60_000;
  if (email === "unknown") return !event.emailAttemptedAt || now.getTime() - event.emailAttemptedAt.getTime() >= reconciliationMs;
  if (["pending", "accepted", "sent", "unknown"].includes(whatsapp)) {
    const latest = Math.max(event.whatsappAttemptedAt?.getTime() ?? 0, event.whatsappAcceptedAt?.getTime() ?? 0, event.sentAt?.getTime() ?? 0);
    return latest > 0 && now.getTime() - latest >= reconciliationMs;
  }
  if (whatsapp === "skipped" && event.processingCompletedAt && event.emailStatus === "skipped") {
    return !["STALE_EVENT", "REMINDER_WINDOW_EXPIRED", "REMINDERS_DISABLED"].includes(event.errorCode ?? "");
  }
  return whatsapp === "failed" || Boolean(event.smsStatus);
}

function currentCommunication(
  appointment: CommunicationAppointment,
  events: readonly CommunicationNotification[],
  now: Date,
) {
  const start = new Date(appointment.startTime).getTime();
  const cancelled = appointment.status === "cancelled" || appointment.status === "late_cancelled";
  const actionable = start > now.getTime() && communicationAlertStatuses.some((status) => status === appointment.status);
  const current = new Map<"change" | "reminder", { event: CommunicationNotification; summary: AppointmentCommunication; needsContact: boolean }>();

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
      const channelsUnavailable = !event.resendDelivery && !event.emailDeliveredAt && hasNoEligibleCommunicationChannel({
        whatsappStatus: whatsapp, whatsappError: event.errorCode, emailStatus: event.emailStatus,
        emailError: event.emailErrorCode, smsStatus: event.smsStatus, smsReason: event.smsReason,
        completed: Boolean(event.processingCompletedAt),
      });
      const needsContact = actionable && requiresFollowUp(event, whatsapp, email, now);
      current.set(group, {
        event,
        needsContact,
        summary: { kind, whatsapp, email, ...(event.smsStatus ? { sms: event.smsStatus } : {}),
          ...(channelsUnavailable && { channelsUnavailable: true }),
          needsAttention: needsContact && !channelsUnavailable },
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

export function contactableNotifications(appointment: CommunicationAppointment, events: readonly CommunicationNotification[], now: Date) {
  return currentCommunication(appointment, events, now).filter(({ needsContact }) => needsContact);
}

export function communicationContact(
  appointment: CommunicationContactAppointment, eventId: number, kind: AppointmentCommunicationKind, secret: string,
): AppointmentCommunicationContact {
  const snapshot = createHmac("sha256", secret).update(JSON.stringify([
    "manual-contact", eventId, kind, appointment.id, appointment.locationId, appointment.barberId, appointment.serviceId,
    appointment.startTime, appointment.status, appointment.notificationRevision, appointment.customerName,
    appointment.customerPhone, appointment.customerEmail, appointment.whatsappOptIn,
  ])).digest("hex");
  return { eventId, kind, snapshot };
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
    && current.customerEmail === expected.customerEmail
    && current.serviceId === expected.serviceId
    && current.whatsappOptIn === expected.whatsappOptIn);
}

export const manualWhatsAppAuditActions = {
  opened: "appointment.whatsapp_manual_opened",
  contacted: "appointment.whatsapp_manual_contacted",
} as const;

export const manualWhatsAppAuditScope = (eventId: number, locationId: number) => JSON.stringify({ eventId, locationId });

export function manualContactAuditSummary(method?: AppointmentManualContactMethod) {
  return "Contacto manual registado" + (method ? ` · ${manualContactMethods[method]}` : "");
}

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
  const hour = new Intl.DateTimeFormat("pt-PT", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone })
    .format(appointment.startTime).replace(":", "h");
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
    const method = action === "contacted" ? (Object.keys(manualContactMethods) as AppointmentManualContactMethod[])
      .find((entry) => log.summary === manualContactAuditSummary(entry)) : undefined;
    return [{ id: log.id, eventId, kind, action, actor: log.actorName || "Utilizador", at: log.createdAt.toISOString(),
      ...(method && { method }) }];
  });
}

export function summarizeAppointmentCommunication(
  appointment: CommunicationAppointment,
  events: readonly CommunicationNotification[],
  now = new Date(),
): AppointmentCommunication[] {
  return currentCommunication(appointment, events, now).map(({ summary }) => summary);
}

const recordedOmissions = new Map<string, AppointmentCommunicationOmission>([
  ["EMAIL_MISSING", "no_email"],
  ["EMAIL_INVALID", "invalid_email"],
  ["WHATSAPP_DISABLED", "disabled"],
  ["WHATSAPP_RECURRING_TEMPLATE_DISABLED", "disabled"],
  ["STALE_EVENT", "stale"],
  ["REMINDERS_DISABLED", "disabled"],
  ["REMINDER_WINDOW_EXPIRED", "reminder_expired"],
]);

type CommunicationDisplay = AppointmentCommunicationDetails["current"][number];
type CommunicationActivity = NonNullable<CommunicationDisplay["activity"]>;

function communicationDisplay(
  appointment: CommunicationAppointment & Pick<Appointment, "customerPhone">,
  event: CommunicationNotification,
  whatsapp: AppointmentWhatsAppStatus,
  email: AppointmentEmailStatus | null,
): Omit<CommunicationDisplay, keyof AppointmentCommunication> {
  const noPhoneForRevision = event.eventRevision === appointment.notificationRevision && !appointment.customerPhone?.trim();
  let whatsappOmission: AppointmentCommunicationOmission | undefined;
  if (whatsapp === "skipped") {
    whatsappOmission = event.errorCode === "WHATSAPP_OPT_IN_MISSING"
      ? noPhoneForRevision ? "no_phone" : "no_consent"
      : event.errorCode === "INVALID_RECIPIENT" ? noPhoneForRevision ? "no_phone" : "invalid_phone"
      : recordedOmissions.get(event.errorCode ?? "");
  } else if (whatsapp === "failed" && event.responseStatus === null && !event.failedAt) {
    if (event.errorCode === "INVALID_RECIPIENT") whatsappOmission = noPhoneForRevision ? "no_phone" : "invalid_phone";
    if (event.errorCode === "META_NOT_CONFIGURED" || event.errorCode === "META_TEMPLATE_NOT_CONFIGURED"
      || event.errorCode === "DEV_ALLOWLIST_BLOCKED" || event.errorCode === "META_RECURRING_TEMPLATE_DISABLED") {
      whatsappOmission = "unavailable";
    }
  }
  const emailOmission = email === "missing" || (email === "not_sent" && event.emailStatus === "skipped")
    ? recordedOmissions.get(event.emailErrorCode ?? "") : undefined;

  const whatsappMilestone: Partial<Record<AppointmentWhatsAppStatus, [CommunicationActivity["kind"], Date | null]>> = {
    accepted: ["whatsapp_accepted", event.whatsappAcceptedAt],
    sent: ["whatsapp_sent", event.sentAt],
    delivered: ["whatsapp_delivered", event.deliveredAt],
    read: ["whatsapp_read", event.readAt],
    failed: ["whatsapp_failed", event.failedAt],
  };
  const [whatsappKind, whatsappAt] = whatsappMilestone[whatsapp] ?? [];
  const milestones: Array<[CommunicationActivity["kind"] | undefined, Date | null | undefined]> = [
    [whatsappKind, whatsappAt],
    ["whatsapp_attempted", whatsappOmission ? null : event.whatsappAttemptedAt],
    ["email_accepted", email === "sent" ? event.emailSentAt : null],
    ["email_delivered", event.emailDeliveredAt],
    ["email_attempted", event.emailAttemptedAt],
  ];
  const [kind, at] = milestones.filter(([, date]) => date).sort((a, b) => b[1]!.getTime() - a[1]!.getTime())[0]
    ?? ["registered", event.createdAt];
  return {
    eventId: event.id,
    revision: event.eventRevision,
    ...(whatsappOmission && { whatsappOmission }),
    ...(event.smsStatus === "skipped" && { smsOmission: omissionText("sms", event.smsReason) }),
    ...(emailOmission && { emailOmission }),
    ...(kind && at && { activity: { at: at.toISOString(), kind } }),
  };
}

export function getAppointmentCommunicationDetails(
  appointment: CommunicationAppointment & Pick<Appointment, "customerPhone"> & Partial<Pick<Appointment, "whatsappOptIn">>,
  events: readonly CommunicationNotification[],
  now = new Date(),
  manualHistory: readonly AppointmentManualWhatsAppAudit[] = [],
  reminderTimeZone?: string,
  workerEnabled = true,
): AppointmentCommunicationDetails {
  const current = currentCommunication(appointment, events, now);
  const currentIds = new Set(current.map(({ event }) => event.id));
  const history = [...events].sort((a, b) => b.id - a.id).flatMap((event) => {
    const kind = kinds.get(event.eventType);
    if (!kind || event.appointmentId !== appointment.id || currentIds.has(event.id) || !event.appointmentStartTime) return [];
    const whatsapp = whatsappStatus(event);
    const email = emailStatus(event, whatsapp, now);
    const showOutcome = ["accepted", "sent", "delivered", "read", "failed", "unknown"].includes(whatsapp)
      || (email !== null && ["sent", "delivered", "failed", "unknown", "bounced", "complained", "delayed"].includes(email)) || Boolean(event.smsStatus);
    const display = communicationDisplay(appointment, event, whatsapp, email);
    if (!showOutcome && !display.whatsappOmission && !display.emailOmission) return [];
    const contact = manualHistory.find(({ action, eventId }) => action === "contacted" && eventId === event.id);
    return [{ ...display, kind, whatsapp, email, ...(event.smsStatus ? { sms: event.smsStatus } : {}),
      ...(contact && { manualContact: { at: contact.at, actor: contact.actor, ...(contact.method && { method: contact.method }) } }),
      startTime: event.appointmentStartTime.toISOString() }];
  });
  return {
    current: current.map(({ event, summary }) => {
      const manualContact = manualHistory.find(({ action, eventId }) => action === "contacted" && eventId === event.id);
      const availableAt = event.availableAt;
      const scheduledWhatsApp = reminderTimeZone && summary.kind === "reminder" && summary.whatsapp === "pending"
        && appointment.status === "booked" && appointment.whatsappOptIn && normalizeSupportedPhone(appointment.customerPhone)
        && availableAt && availableAt > now && !event.processingStartedAt && !event.processingCompletedAt
        && !event.whatsappAttemptedAt && !event.emailAttemptedAt && summary.email === null
        && isAppointmentReminderDeliveryWindow(appointment.startTime, availableAt, reminderTimeZone, availableAt)
        ? { at: availableAt.toISOString(), timeZone: reminderTimeZone } : undefined;
      // A pending outbox row is created before eligibility checks, even for silent bookings.
      // Project only the current revision. Never rewrite a provider outcome or the queue.
      const untouched = summary.whatsapp === "pending" && !summary.sms && !summary.email
        && !event.processingStartedAt && !event.processingCompletedAt && !event.whatsappAttemptedAt
        && !event.emailAttemptedAt && !event.errorCode && !scheduledWhatsApp;
      const omission = !untouched ? undefined
        : !appointment.customerPhone?.trim() ? "no_phone" as const
        : appointment.whatsappOptIn === false ? "no_consent" as const
        : !normalizeSupportedPhone(appointment.customerPhone) ? "invalid_phone" as const : undefined;
      return {
        ...summary,
        ...(untouched && (!workerEnabled || omission) && { registeredOnly: true }),
        ...(omission && { whatsappOmission: omission }),
        ...communicationDisplay(appointment, event, summary.whatsapp, summary.email),
        ...(scheduledWhatsApp && { scheduledWhatsApp }),
        ...(manualContact && { needsAttention: false, manualContact: {
          at: manualContact.at, actor: manualContact.actor, ...(manualContact.method && { method: manualContact.method }),
        } }),
      };
    }),
    history,
  };
}

export function summarizeAppointmentCommunicationAlerts(
  rows: ReadonlyArray<{ appointment: CommunicationContactAppointment; notification: CommunicationNotification; contacted: boolean }>,
  now: Date,
  secret: string,
): AppointmentCommunicationAlert[] {
  const candidates = new Map<number, {
    appointment: CommunicationContactAppointment; events: CommunicationNotification[]; contacted: Set<number>;
  }>();
  for (const { appointment, notification, contacted } of rows) {
    const group = candidates.get(appointment.id) ?? { appointment, events: [], contacted: new Set<number>() };
    group.events.push(notification);
    if (contacted) group.contacted.add(notification.id);
    candidates.set(appointment.id, group);
  }

  return Array.from(candidates.values())
    .sort((a, b) => a.appointment.startTime.getTime() - b.appointment.startTime.getTime() || a.appointment.id - b.appointment.id)
    .flatMap(({ appointment, events, contacted }) => {
      const notifications = contactableNotifications(appointment, events, now)
        .filter(({ event, summary }) => summary.needsAttention && !contacted.has(event.id))
        .map(({ event, summary: { kind, email, whatsapp, sms } }) => ({
          ...communicationContact(appointment, event.id, kind, secret), email, ...(sms && { sms }), ...(whatsapp !== "failed" ? { whatsapp } : {}),
        }));
      return notifications.length ? [{
        appointmentId: appointment.id, barberId: appointment.barberId, customerName: appointment.customerName,
        startTime: appointment.startTime.toISOString(), notifications,
      }] : [];
    });
}
