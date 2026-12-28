import { enrollAppointmentResendReceipt } from "./appointment-resend-webhook";
import type { Appointment, AppointmentNotificationEvent, RecurringNotificationSnapshot } from "@shared/schema";
import { z } from "zod";
import type { CommunicationsCopy } from "@shared/business/copy/types";
import { getAppointmentServiceName } from "@shared/appointment-service-terms";
import { normalizePhoneNumber } from "@shared/phone-countries";
import {
  sendBookingCancellationConfirmation,
  sendBookingConfirmation,
  sendBookingRescheduled,
  sendBookingUpdated,
  sendAppointmentReminder,
  sendRecurringBookingConfirmation,
  type EmailDeliveryResult,
} from "./email";
import { getLocation } from "./location-store";
import { pool } from "./db";
import { getReceiptEmailUrl } from "./appointment-receipts";
import { reconcileMetaStatusReceipts } from "./meta-webhook";
import { classifyMetaAppointmentError } from "./meta-appointment-errors";
import {
  appointmentNotificationWorkerEnabled,
  appointmentRemindersEnabled,
  isDevelopmentDeployment,
  recurringWhatsappNotificationsEnabled,
  resolvedBusinessConfig,
} from "./runtime-environment";
import { isAppointmentReminderDeliveryWindow } from "./appointment-reminders";
import type { AppointmentSmsFallback } from "./appointment-sms-fallback";
import { storage, type IStorage } from "./storage";
import { formatSeparatedAppointmentIntervals } from "./separated-appointment-communication";
import {
  areWhatsappNotificationsEnabled,
  buildMetaRecurringTemplateParams,
  getMetaAppointmentTemplateName,
  sendMetaTemplate,
  type MetaAppointmentTemplateParams,
  type MetaTemplateDeliveryResult,
} from "./whatsapp";

type Channel = "whatsapp" | "email" | "none";
type EventType = Exclude<MetaAppointmentTemplateParams["eventType"], "appointment_recurring_confirmation">;
const communicationsCopy = resolvedBusinessConfig.copy.communications;

export function getAppointmentNotificationFallbacks(
  copy: CommunicationsCopy = communicationsCopy,
  environment: NodeJS.ProcessEnv = process.env,
) {
  return {
    professionalName: copy.professionalUnavailable,
    locationName: environment.SHOP_NAME?.trim()
      || (resolvedBusinessConfig.vertical === "beauty"
        ? resolvedBusinessConfig.branding.defaultName
        : copy.establishmentFallback),
    locationAddress: environment.SHOP_ADDRESS?.trim()
      || (resolvedBusinessConfig.vertical === "beauty" ? resolvedBusinessConfig.branding.defaultAddress : ""),
    locationTimeZone: environment.SHOP_TIME_ZONE?.trim() || "Europe/Lisbon",
  };
}

export type AppointmentNotificationDependencies = {
  storage: Pick<IStorage,
    | "getAppointment" | "getAppointmentSeries" | "getAppointmentSeriesAppointments" | "getBarber" | "getService"
    | "getSeparatedAppointmentSchedule"
    | "getAppointmentNotificationEvent" | "claimAppointmentNotificationEvent"
    | "claimNextAppointmentNotificationEvent" | "claimAppointmentNotificationWhatsappAttempt" | "startReservedNotificationWhatsapp"
    | "isAppointmentNotificationSuppressed"
    | "claimAppointmentNotificationEmail" | "applyAppointmentNotificationReceipt"
    | "hasAppointmentNotificationManualContact" | "startReservedAppointmentNotificationEmail"
    | "updateAppointmentNotificationEvent"
    | "reconcileMetaWebhookReceipts" | "getAppointmentNotificationEventByProviderId"
    | "createMetaWebhookReceipt" | "getMetaWebhookReceipts"
  >;
  getLocation: typeof getLocation;
  sendWhatsApp: (params: MetaAppointmentTemplateParams) => Promise<MetaTemplateDeliveryResult>;
  sendConfirmationEmail: typeof sendBookingConfirmation;
  getConfirmationReceiptUrl?: (id: number, recipient: string) => Promise<string | undefined>;
  sendRescheduleEmail: typeof sendBookingRescheduled;
  sendUpdatedEmail: typeof sendBookingUpdated;
  sendCancellationEmail: typeof sendBookingCancellationConfirmation;
  sendReminderEmail: typeof sendAppointmentReminder;
  sendRecurringConfirmationEmail: typeof sendRecurringBookingConfirmation;
  processingEnabled: boolean;
  whatsappEnabled: boolean;
  recurringWhatsappEnabled?: boolean;
  remindersEnabled?: boolean;
  deferWhatsappWhenDisabled?: boolean;
  smsFallback?: AppointmentSmsFallback;
  reconcileSmsProviderReceipts?: () => Promise<void>;
  enrollEmailReceipt?: (eventId: number) => Promise<string | undefined>;
  now?: () => Date;
};

export const defaultDependencies: AppointmentNotificationDependencies = {
  storage,
  getLocation,
  sendWhatsApp: sendMetaTemplate,
  sendConfirmationEmail: sendBookingConfirmation,
  getConfirmationReceiptUrl: resolvedBusinessConfig.vertical === "beauty" && process.env.USE_MEMORY_STORAGE !== "true"
    ? (id, recipient) => getReceiptEmailUrl(pool, "appointment", id, recipient) : undefined,
  sendRescheduleEmail: sendBookingRescheduled,
  sendUpdatedEmail: sendBookingUpdated,
  sendCancellationEmail: sendBookingCancellationConfirmation,
  sendReminderEmail: sendAppointmentReminder,
  sendRecurringConfirmationEmail: sendRecurringBookingConfirmation,
  enrollEmailReceipt: (eventId) => enrollAppointmentResendReceipt(pool, eventId),
  // The real outbox must never claim historical DEV events when credentials are enabled.
  processingEnabled: appointmentNotificationWorkerEnabled && !isDevelopmentDeployment,
  whatsappEnabled: areWhatsappNotificationsEnabled(),
  recurringWhatsappEnabled: recurringWhatsappNotificationsEnabled,
  remindersEnabled: appointmentRemindersEnabled,
  deferWhatsappWhenDisabled: isDevelopmentDeployment,
  now: () => new Date(),
};

function eventType(value: string): EventType | null {
  return ["appointment_confirmation", "appointment_rescheduled", "appointment_updated", "appointment_cancelled", "appointment_reminder_day_before"].includes(value)
    ? value as EventType : null;
}

function isCurrentEvent(appointment: Appointment | undefined, event: AppointmentNotificationEvent) {
  if (!appointment || appointment.notificationRevision !== event.eventRevision) return false;
  if (new Date(appointment.startTime).getTime() !== new Date(event.appointmentStartTime).getTime()) return false;
  if (event.eventType === "appointment_cancelled") {
    return appointment.status === "cancelled" || appointment.status === "late_cancelled";
  }
  return appointment.status === "booked";
}

function recurringSnapshot(event: AppointmentNotificationEvent): RecurringNotificationSnapshot | null {
  const snapshot = event.payloadSnapshot;
  if (!snapshot || snapshot.schemaVersion !== 1 || snapshot.seriesId !== event.seriesId
    || !Array.isArray(snapshot.occurrences) || snapshot.occurrences.length < 2) return null;
  return snapshot;
}

async function isCurrentRecurringEvent(
  event: AppointmentNotificationEvent,
  snapshot: RecurringNotificationSnapshot,
  deps: AppointmentNotificationDependencies,
) {
  if (!event.seriesId) return false;
  const [series, occurrences] = await Promise.all([
    deps.storage.getAppointmentSeries(event.seriesId),
    deps.storage.getAppointmentSeriesAppointments(event.seriesId),
  ]);
  if (!series || series.status !== "active" || series.notificationRevision !== event.eventRevision
    || series.occurrenceCount !== snapshot.recurrence.occurrenceCount
    || occurrences.length !== snapshot.occurrences.length) return false;
  return occurrences.every((appointment, index) => {
    const saved = snapshot.occurrences[index];
    return appointment.id === saved.appointmentId
      && appointment.seriesOccurrenceIndex === saved.occurrenceIndex
      && (!snapshot.whatsappOptIn || (series.whatsappOptIn && appointment.whatsappOptIn && appointment.customerPhone === snapshot.customerPhone))
      && appointment.status === "booked"
      && new Date(appointment.startTime).getTime() === new Date(saved.startTime).getTime();
  });
}

async function updateEvent(deps: AppointmentNotificationDependencies, id: number, patch: Parameters<IStorage["updateAppointmentNotificationEvent"]>[1]) {
  await deps.storage.updateAppointmentNotificationEvent(id, patch);
}

const emailSchema = z.string().email();

function emailAddressError(address: string | null | undefined) {
  const value = address?.trim();
  if (!value) return "EMAIL_MISSING";
  return emailSchema.safeParse(value).success ? undefined : "EMAIL_INVALID";
}

async function submitReservedEmail(
  event: AppointmentNotificationEvent,
  deps: AppointmentNotificationDependencies,
  eligibilityError: () => Promise<string | undefined>,
  submit: () => Promise<EmailDeliveryResult>,
  expectedEmail?: string,
): Promise<Channel> {
  const skipReason = await eligibilityError();
  if (await deps.storage.isAppointmentNotificationSuppressed?.(event.id)) return "none";
  const submission = await deps.storage.startReservedAppointmentNotificationEmail(event.id, skipReason, async () => {
    try {
      return await submit();
    } catch {
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_UNEXPECTED_ERROR" };
    }
  }, expectedEmail);
  if (!submission) return "none";
  const result = await submission.result;
  const unknown = ["EMAIL_NETWORK_ERROR", "EMAIL_UNEXPECTED_ERROR"].includes(result.errorCode ?? "")
    || (result.sent && !result.providerMessageId);
  await updateEvent(deps, event.id, {
    emailStatus: unknown ? "unknown" : result.sent ? "sent" : "failed",
    emailProviderMessageId: result.providerMessageId,
    emailErrorCode: unknown ? result.errorCode ?? "EMAIL_RESPONSE_UNKNOWN" : result.errorCode,
    emailSentAt: result.sent && !unknown ? new Date() : null,
  });
  return result.sent && !unknown ? "email" : "none";
}

async function emailFallback(
  appointment: Appointment,
  event: AppointmentNotificationEvent,
  details: Awaited<ReturnType<typeof getNotificationDetails>>,
  deps: AppointmentNotificationDependencies,
): Promise<Channel> {
  if (event.emailStatus === "sent") return "email";
  const eligibilityError = async () => {
    if (!isCurrentEvent(await deps.storage.getAppointment(appointment.id), event)) return "STALE_EVENT";
    if (event.eventType === "appointment_reminder_day_before") {
      if (!deps.remindersEnabled) return "REMINDERS_DISABLED";
      if (!isAppointmentReminderDeliveryWindow(event.appointmentStartTime, event.availableAt,
        details.locationTimeZone, deps.now?.() ?? new Date())) return "REMINDER_WINDOW_EXPIRED";
    }
    return emailAddressError(appointment.customerEmail);
  };
  const skipReason = await eligibilityError();
  const receiptUrl = !skipReason && event.eventType === "appointment_confirmation"
    ? await deps.getConfirmationReceiptUrl?.(appointment.id, appointment.customerEmail?.trim() ?? "")
    : undefined;
  const reserved = await deps.storage.claimAppointmentNotificationEmail(event.id, skipReason);
  if (!reserved || skipReason) return "none";
  const resendReceiptToken = await deps.enrollEmailReceipt?.(event.id);

  const common = {
    customerName: appointment.customerName,
    customerEmail: appointment.customerEmail?.trim() ?? "",
    barberName: details.barberName,
    serviceName: details.serviceName,
    startTime: new Date(event.appointmentStartTime),
    locationName: details.locationName,
    locationTimeZone: details.locationTimeZone,
    serviceSchedule: details.serviceSchedule,
    idempotencyKey: resendReceiptToken ? "appointment-email:" + resendReceiptToken : `${event.eventKey}:email`,
    ...(resendReceiptToken && { resendReceiptToken }),
  };
  return submitReservedEmail(reserved, deps, eligibilityError, () => {
    switch (event.eventType) {
      case "appointment_confirmation":
        return deps.sendConfirmationEmail({ ...common, cancelToken: appointment.cancelToken,
          ...(receiptUrl && { receiptUrl }),
          durationMinutes: appointment.durationMinutes, locationAddress: details.locationAddress,
          depositRequired: appointment.depositRequired, depositReason: appointment.depositReason });
      case "appointment_rescheduled":
        return deps.sendRescheduleEmail({ ...common, cancelToken: appointment.cancelToken,
          durationMinutes: appointment.durationMinutes, locationAddress: details.locationAddress });
      case "appointment_updated":
        return deps.sendUpdatedEmail({ ...common, cancelToken: appointment.cancelToken,
          durationMinutes: appointment.durationMinutes, locationAddress: details.locationAddress });
      case "appointment_reminder_day_before":
        return deps.sendReminderEmail({ ...common, cancelToken: appointment.cancelToken,
          durationMinutes: appointment.durationMinutes, locationAddress: details.locationAddress });
      default:
        return deps.sendCancellationEmail({ ...common, lateCancellation: appointment.status === "late_cancelled",
          includeLateCancellationNotice: false });
    }
  }, common.customerEmail);
}

async function recurringEmailFallback(
  event: AppointmentNotificationEvent,
  snapshot: RecurringNotificationSnapshot,
  deps: AppointmentNotificationDependencies,
): Promise<Channel> {
  if (event.emailStatus === "sent") return "email";
  const eligibilityError = async () => await isCurrentRecurringEvent(event, snapshot, deps)
    ? emailAddressError(snapshot.customerEmail) : "STALE_EVENT";
  const skipReason = await eligibilityError();
  const reserved = await deps.storage.claimAppointmentNotificationEmail(event.id, skipReason);
  if (!reserved || skipReason) return "none";
  const resendReceiptToken = await deps.enrollEmailReceipt?.(event.id);
  return submitReservedEmail(reserved, deps, eligibilityError, () => deps.sendRecurringConfirmationEmail({
    customerName: snapshot.customerName,
    customerEmail: snapshot.customerEmail?.trim() ?? "",
    locationName: snapshot.location.name,
    locationAddress: snapshot.location.address,
    locationTimeZone: snapshot.location.timezone,
    serviceName: snapshot.service.name,
    barberName: snapshot.barber.name,
    intervalWeeks: snapshot.recurrence.intervalWeeks,
    durationMonths: snapshot.recurrence.durationMonths,
    occurrences: snapshot.occurrences.map((occurrence) => new Date(occurrence.startTime)),
    idempotencyKey: resendReceiptToken ? "appointment-email:" + resendReceiptToken : `${event.eventKey}:email`,
    ...(resendReceiptToken && { resendReceiptToken }),
  }));
}

async function reconcileKnownMessage(providerMessageId: string, deps: AppointmentNotificationDependencies) {
  await reconcileMetaStatusReceipts(providerMessageId, deps.storage,
    (eventId) => processMetaLateFailureEmailFallback(eventId, deps));
}

function skipUnattemptedWhatsapp(
  event: AppointmentNotificationEvent,
  deps: AppointmentNotificationDependencies,
  reason: string,
  emailFallbackType?: MetaAppointmentTemplateParams["eventType"],
) {
  return deps.storage.updateAppointmentNotificationEvent(event.id, {
    whatsappStatus: "skipped",
    errorCode: reason,
    ...(emailFallbackType ? { provider: "meta", templateName: templateName(emailFallbackType) }
      : { emailStatus: "skipped", emailErrorCode: reason }),
  }, { whatsappStatus: "pending", unattempted: true });
}

async function sendAppointmentWhatsApp(
  event: AppointmentNotificationEvent,
  params: MetaAppointmentTemplateParams,
  deps: AppointmentNotificationDependencies,
  appointment?: Appointment,
) {
  if (await deps.storage.isAppointmentNotificationSuppressed?.(event.id)) return "none";
  let result: MetaTemplateDeliveryResult;
  try {
    const submit = () => deps.sendWhatsApp(params);
    const started = appointment && deps.storage.startReservedNotificationWhatsapp
      ? await deps.storage.startReservedNotificationWhatsapp(event.id, appointment, submit)
      : { result: submit() };
    if (!started) return "none";
    result = await started.result;
  } catch {
    result = { outcome: "unknown", provider: "meta", templateName: templateName(params.eventType) || "",
      providerMessageId: null, providerStatus: "META_UNEXPECTED_ERROR", responseStatus: null,
      errorCode: "META_UNEXPECTED_ERROR" };
  }
  await updateEvent(deps, event.id, {
    provider: result.provider, templateName: result.templateName, whatsappStatus: result.outcome,
    providerMessageId: result.providerMessageId, providerStatus: result.providerStatus,
    responseStatus: result.responseStatus, errorCode: result.errorCode,
    whatsappAcceptedAt: result.outcome === "accepted" ? new Date() : null,
  });
  if (result.outcome === "accepted" && result.providerMessageId) {
    await reconcileKnownMessage(result.providerMessageId, deps);
    return "whatsapp";
  }
  if (result.outcome === "unknown") {
    console.warn(`Appointment WhatsApp outcome unconfirmed; event=${event.id}; type=${params.eventType}.`);
  }
  return result.outcome === "failed" ? processEmailFallback(event.id, deps) : "none";
}

async function processRecurringConfirmation(
  event: AppointmentNotificationEvent,
  deps: AppointmentNotificationDependencies,
): Promise<Channel | "in_progress"> {
  const snapshot = recurringSnapshot(event);
  if (!snapshot || !await isCurrentRecurringEvent(event, snapshot, deps)) {
    return await skipUnattemptedWhatsapp(event, deps, "STALE_EVENT") ? "none" : "in_progress";
  }
  if (snapshot.whatsappOptIn && !deps.whatsappEnabled && !event.whatsappAttemptedAt
    && deps.deferWhatsappWhenDisabled !== false) {
    return "none";
  }
  if (snapshot.whatsappOptIn && deps.whatsappEnabled && deps.recurringWhatsappEnabled) {
    const attempt = await deps.storage.claimAppointmentNotificationWhatsappAttempt(event.id);
    if (!attempt) return "in_progress";
    return sendAppointmentWhatsApp(attempt, buildMetaRecurringTemplateParams(snapshot), deps);
  }
  const reason = snapshot.whatsappOptIn && !deps.whatsappEnabled
      ? "WHATSAPP_DISABLED"
      : !deps.recurringWhatsappEnabled
      ? "WHATSAPP_RECURRING_TEMPLATE_DISABLED"
      : "WHATSAPP_OPT_IN_MISSING";
  const skipped = await skipUnattemptedWhatsapp(event, deps, reason, "appointment_recurring_confirmation");
  return skipped ? recurringEmailFallback(skipped, snapshot, deps) : "in_progress";
}

export async function processMetaLateFailureEmailFallback(
  eventId: number,
  deps: AppointmentNotificationDependencies = defaultDependencies,
): Promise<Channel> {
  return processEmailFallback(eventId, deps, true);
}

async function getNotificationDetails(appointment: Appointment, deps: AppointmentNotificationDependencies) {
  const [barber, service, location, serviceSchedule] = await Promise.all([
    deps.storage.getBarber(appointment.barberId, { avatarReferences: true }),
    appointment.serviceId ? deps.storage.getService(appointment.serviceId) : Promise.resolve(undefined),
    deps.getLocation(appointment.locationId, true),
    deps.storage.getSeparatedAppointmentSchedule?.(appointment.id) ?? [],
  ]);
  const fallbacks = getAppointmentNotificationFallbacks();
  return {
    barberName: barber?.name || fallbacks.professionalName,
    serviceName: getAppointmentServiceName(appointment, new Map(service ? [[service.id, service.name]] : [])),
    locationName: location?.name || fallbacks.locationName,
    locationAddress: location?.address || fallbacks.locationAddress,
    locationTimeZone: location?.timezone || fallbacks.locationTimeZone,
    serviceSchedule,
  };
}

async function processEmailFallback(eventId: number, deps: AppointmentNotificationDependencies, webhookOnly = false): Promise<Channel> {
  if (!deps.processingEnabled || await deps.storage.isAppointmentNotificationSuppressed?.(eventId)) return "none";
  const event = await deps.storage.getAppointmentNotificationEvent(eventId);
  if (!event || !["failed", "skipped"].includes(event.whatsappStatus)) return "none";
  if (event.emailStatus === "sent") return "email";
  if (!["not_needed", "pending"].includes(event.emailStatus) || (webhookOnly && event.emailStatus !== "pending")) return "none";
  if (await deps.storage.hasAppointmentNotificationManualContact(eventId)) return "none";
  if (event.whatsappStatus === "failed" && (event.providerStatus === "META_CONFIGURATION"
    || classifyMetaAppointmentError(event.errorCode) !== "definitive")) {
    if (event.emailStatus === "pending") {
      await deps.storage.claimAppointmentNotificationEmail(eventId, "WHATSAPP_FALLBACK_NOT_ELIGIBLE");
    }
    return "none";
  }
  if (event.eventType === "appointment_recurring_confirmation") {
    const snapshot = recurringSnapshot(event);
    if (snapshot) return recurringEmailFallback(event, snapshot, deps);
  } else {
    const appointment = event.appointmentId === null ? undefined : await deps.storage.getAppointment(event.appointmentId);
    if (eventType(event.eventType) && appointment) {
      if (deps.smsFallback && !await deps.smsFallback.canContinueToEmail(event.id)) return "none";
      // Re-read after the SMS boundary so a contact or schedule change cannot
      // cause an email to be built from the earlier appointment snapshot.
      const current = deps.smsFallback?.enabled ? await deps.storage.getAppointment(appointment.id) : appointment;
      if (!current) return "none";
      return emailFallback(current, event, await getNotificationDetails(current, deps), deps);
    }
  }
  await deps.storage.claimAppointmentNotificationEmail(event.id, "STALE_EVENT");
  return "none";
}

async function processClaimedCore(
  event: AppointmentNotificationEvent,
  deps: AppointmentNotificationDependencies = defaultDependencies,
): Promise<Channel | "deferred" | "in_progress"> {
  if (!deps.processingEnabled) return "none";
  if (event.providerMessageId) {
    await reconcileKnownMessage(event.providerMessageId, deps);
    if (deps.smsFallback?.enabled) await processEmailFallback(event.id, deps);
    return "whatsapp";
  }
  if (event.whatsappStatus === "failed" || event.whatsappStatus === "skipped") {
    return processEmailFallback(event.id, deps);
  }
  if (event.whatsappAttemptedAt) {
    // The provider may already have accepted the send before this lease was lost.
    const interrupted = await deps.storage.updateAppointmentNotificationEvent(event.id, {
      whatsappStatus: "unknown", providerStatus: "META_ATTEMPT_INTERRUPTED", errorCode: "META_ATTEMPT_INTERRUPTED",
    }, { whatsappStatus: "pending" });
    if (interrupted) console.warn(`Appointment WhatsApp attempt interrupted; event=${event.id}; type=${event.eventType}.`);
    return "none";
  }
  if (event.whatsappStatus !== "pending") return "none";
  if (event.eventType === "appointment_recurring_confirmation") {
    return processRecurringConfirmation(event, deps);
  }
  const type = eventType(event.eventType);
  const appointment = event.appointmentId === null ? undefined : await deps.storage.getAppointment(event.appointmentId);
  if (!type || !appointment || !isCurrentEvent(appointment, event)) {
    return await skipUnattemptedWhatsapp(event, deps, "STALE_EVENT") ? "none" : "in_progress";
  }
  const details = await getNotificationDetails(appointment, deps);

  if (type === "appointment_reminder_day_before") {
    const now = deps.now?.() ?? new Date();
    if (!deps.remindersEnabled || !isAppointmentReminderDeliveryWindow(
      new Date(event.appointmentStartTime),
      new Date(event.availableAt),
      details.locationTimeZone,
      now,
    )) {
      const reason = deps.remindersEnabled ? "REMINDER_WINDOW_EXPIRED" : "REMINDERS_DISABLED";
      return await skipUnattemptedWhatsapp(event, deps, reason) ? "none" : "in_progress";
    }
  }
  if (appointment.whatsappOptIn && !deps.whatsappEnabled
    && deps.deferWhatsappWhenDisabled !== false) {
    return "deferred";
  }

  const knownInvalidPhone = deps.smsFallback?.isEnabledFor(appointment.locationId, event.createdAt)
    && !normalizePhoneNumber(appointment.customerPhone);
  if (!appointment.whatsappOptIn || !deps.whatsappEnabled || knownInvalidPhone) {
    const reason = !appointment.whatsappOptIn ? "WHATSAPP_OPT_IN_MISSING"
      : knownInvalidPhone ? "INVALID_RECIPIENT" : "WHATSAPP_DISABLED";
    const skipped = await skipUnattemptedWhatsapp(event, deps, reason, type);
    return skipped ? processEmailFallback(skipped.id, deps) : "in_progress";
  }

  const latestBeforeWhatsApp = await deps.storage.getAppointment(appointment.id);
  if (!isCurrentEvent(latestBeforeWhatsApp, event)) {
    return await skipUnattemptedWhatsapp(event, deps, "STALE_EVENT") ? "none" : "in_progress";
  }

  const attempt = await deps.storage.claimAppointmentNotificationWhatsappAttempt(event.id);
  if (!attempt) return "in_progress";
  await updateEvent(deps, event.id, { provider: "meta", templateName: templateName(type) });
  const intervals = formatSeparatedAppointmentIntervals(details.serviceSchedule, details.locationTimeZone);
  const professionals = Array.from(new Set(details.serviceSchedule.map((service) => service.professionalName).filter(Boolean)));
  return sendAppointmentWhatsApp(attempt, { recipient: appointment.customerPhone, eventType: type,
      customerName: appointment.customerName, locationName: details.locationName,
      serviceName: intervals ? `${details.serviceName} (horários: ${intervals})` : details.serviceName,
      barberName: professionals.length > 1 ? "Equipa do estabelecimento" : details.barberName,
      startTime: new Date(event.appointmentStartTime), timeZone: details.locationTimeZone,
      address: details.locationAddress, managementToken: appointment.cancelToken }, deps, appointment);
}

export async function processClaimedAppointmentNotification(
  event: AppointmentNotificationEvent,
  deps: AppointmentNotificationDependencies = defaultDependencies,
): Promise<Channel> {
  if (await deps.storage.isAppointmentNotificationSuppressed?.(event.id)) return "none";
  const channel = await processClaimedCore(event, deps);
  if (channel === "deferred") {
    await updateEvent(deps, event.id, { processingStartedAt: null });
    return "none";
  }
  if (channel === "in_progress") return "none";
  await updateEvent(deps, event.id, { processingCompletedAt: new Date() });
  return channel;
}

function templateName(type: MetaAppointmentTemplateParams["eventType"]) {
  return getMetaAppointmentTemplateName(type);
}

export async function processAppointmentNotification(id: number, deps = defaultDependencies): Promise<Channel> {
  if (!deps.processingEnabled) return "none";
  const event = await deps.storage.claimAppointmentNotificationEvent(
    id,
    deps.now?.() ?? new Date(),
    deps.remindersEnabled === true,
  );
  return event ? processClaimedAppointmentNotification(event, deps) : "none";
}

export async function processPendingAppointmentNotifications(deps = defaultDependencies, leaseMs = 60_000) {
  if (!deps.processingEnabled) return 0;
  await deps.smsFallback?.reconcileInterrupted();
  try {
    await deps.reconcileSmsProviderReceipts?.();
  } catch {
    console.warn("BulkGate receipt reconciliation deferred");
  }
  let processed = 0;
  for (let count = 0; count < 25; count += 1) {
    const now = deps.now?.() ?? new Date();
    const event = await deps.storage.claimNextAppointmentNotificationEvent(
      new Date(now.getTime() - leaseMs),
      deps.whatsappEnabled || deps.deferWhatsappWhenDisabled === false,
      now,
      deps.remindersEnabled === true,
      deps.smsFallback?.enabled === true,
    );
    if (!event) break;
    await processClaimedAppointmentNotification(event, deps);
    processed += 1;
  }
  return processed;
}

export function startAppointmentNotificationWorker(
  intervalMs = Number(process.env.NOTIFICATION_OUTBOX_POLL_INTERVAL_MS || 5000),
  deps: AppointmentNotificationDependencies = defaultDependencies,
  enabled = appointmentNotificationWorkerEnabled,
) {
  if (!enabled) return () => undefined;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await processPendingAppointmentNotifications(deps); }
    catch (error) { console.error("Appointment notification outbox tick failed:", error instanceof Error ? error.name : "UnknownError"); }
    finally { running = false; }
  };
  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
