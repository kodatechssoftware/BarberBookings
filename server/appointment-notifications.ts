import { pool } from "./db";
import { enrollAppointmentResendReceipt } from "./appointment-resend-webhook";
import { z } from "zod";
import { normalizePhoneNumber } from "@shared/phone-countries";
import { classifyMetaAppointmentError } from "./meta-appointment-errors";
import type { AppointmentSmsFallback } from "./appointment-sms-fallback";
import type { Appointment, AppointmentNotificationEvent, RecurringNotificationSnapshot } from "@shared/schema";
import { getAppointmentServiceName } from "@shared/appointment-service-terms";
import { appointmentEmailOutcomeTimeoutMs, isAmbiguousAppointmentEmailError } from "@shared/appointment-email-outcome";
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
import { reconcileMetaStatusReceipts } from "./meta-webhook";
import {
  appointmentNotificationWorkerEnabled,
  appointmentRemindersEnabled,
  isDevelopmentDeployment,
  recurringWhatsappNotificationsEnabled,
} from "./runtime-environment";
import { isAppointmentReminderDeliveryWindow } from "./appointment-reminders";
import { storage, type IStorage } from "./storage";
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

export type AppointmentNotificationDependencies = {
  storage: Pick<IStorage,
    | "getAppointment" | "getAppointmentSeries" | "getAppointmentSeriesAppointments" | "getBarber" | "getService"
    | "getAppointmentNotificationEvent" | "claimAppointmentNotificationEvent"
    | "claimNextAppointmentNotificationEvent" | "claimAppointmentNotificationWhatsappAttempt" | "startReservedNotificationWhatsapp"
    | "claimAppointmentNotificationEmailAttempt" | "startReservedNotificationEmail"
    | "markInterruptedAppointmentEmailsUnknown"
    | "claimAppointmentNotificationWebhookFallback" | "startAppointmentNotificationWebhookFallback"
    | "updateAppointmentNotificationEvent"
    | "reconcileMetaWebhookReceipts" | "getAppointmentNotificationEventByProviderId"
    | "createMetaWebhookReceipts" | "getMetaWebhookReceipts"
  >;
  getLocation: typeof getLocation;
  sendWhatsApp: (params: MetaAppointmentTemplateParams) => Promise<MetaTemplateDeliveryResult>;
  sendConfirmationEmail: typeof sendBookingConfirmation;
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
  if (!snapshot || !("schemaVersion" in snapshot) || snapshot.schemaVersion !== 1 || snapshot.seriesId !== event.seriesId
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

async function beginEmailFallback(deps: AppointmentNotificationDependencies, eventId: number, lateMetaFailure: boolean) {
  if (lateMetaFailure) {
    const started = await deps.storage.startAppointmentNotificationWebhookFallback(eventId);
    return started !== undefined;
  }
  return (await deps.storage.claimAppointmentNotificationEmailAttempt(eventId)) !== undefined;
}

const emailSchema = z.string().email();

function permitsSmsFallback(event: AppointmentNotificationEvent) {
  return event.whatsappStatus === "skipped" || (event.whatsappStatus === "failed"
    && event.providerStatus !== "META_CONFIGURATION" && classifyMetaAppointmentError(event.errorCode) === "definitive");
}

function permitsFallback(event: AppointmentNotificationEvent) {
  // An explicit Meta configuration rejection can still use the existing email
  // path. Never enqueue SMS for a configuration incident or an ambiguous send.
  return permitsSmsFallback(event) || (event.whatsappStatus === "failed"
    && (event.providerStatus === "META_CONFIGURATION" || classifyMetaAppointmentError(event.errorCode) === "configuration"));
}

function emailResultStatus(result: EmailDeliveryResult) {
  if (result.sent) return result.providerMessageId ? "sent" : "unknown";
  return isAmbiguousAppointmentEmailError(result.errorCode) ? "unknown" : "failed";
}

async function emailFallback(
  appointment: Appointment,
  event: AppointmentNotificationEvent,
  details: { barberName: string; serviceName: string; locationName: string; locationAddress: string; locationTimeZone: string },
  deps: AppointmentNotificationDependencies,
  lateMetaFailure = false,
): Promise<Channel> {
  if (event.emailStatus === "sent") return "email";
  if (!permitsFallback(event)) return "none";
  // Preserve the established email path outside the new SMS policy. Inside it,
  // configuration incidents require intervention instead of cascading to other providers.
  if (!permitsSmsFallback(event) && deps.smsFallback?.isEnabledFor(appointment.locationId, event.createdAt)) return "none";
  if (!lateMetaFailure && deps.smsFallback && permitsSmsFallback(event) && !await deps.smsFallback.canContinueToEmail(event.id)) return "none";
  const updatedAppointment = await deps.storage.getAppointment(appointment.id);
  if (!isCurrentEvent(updatedAppointment, event)) {
    await updateEvent(deps, event.id, { emailStatus: "skipped", emailErrorCode: "STALE_EVENT" });
    return "none";
  }
  appointment = updatedAppointment!;
  if (appointment.customerEmail?.trim() && !emailSchema.safeParse(appointment.customerEmail.trim()).success) {
    await updateEvent(deps, event.id, { emailStatus: "skipped", emailErrorCode: "EMAIL_INVALID" });
    return "none";
  }
  if (!appointment.customerEmail?.trim()) {
    await updateEvent(deps, event.id, { emailStatus: "skipped", emailErrorCode: "EMAIL_MISSING" });
    return "none";
  }
  const latest = await deps.storage.getAppointment(appointment.id);
  if (!isCurrentEvent(latest, event)) {
    await updateEvent(deps, event.id, { emailStatus: "skipped", emailErrorCode: "STALE_EVENT" });
    return "none";
  }
  if (event.eventType === "appointment_reminder_day_before") {
    const reminderError = !deps.remindersEnabled
      ? "REMINDERS_DISABLED"
      : !isAppointmentReminderDeliveryWindow(
          new Date(event.appointmentStartTime),
          new Date(event.availableAt),
          details.locationTimeZone,
          deps.now?.() ?? new Date(),
        )
        ? "REMINDER_WINDOW_EXPIRED"
        : null;
    if (reminderError) {
      await updateEvent(deps, event.id, { emailStatus: "skipped", emailErrorCode: reminderError });
      return "none";
    }
  }

  if (!await beginEmailFallback(deps, event.id, lateMetaFailure)) return "none";
  const resendReceiptToken = await deps.enrollEmailReceipt?.(event.id);
  const common = {
    customerName: appointment.customerName,
    customerEmail: appointment.customerEmail?.trim() ?? "",
    barberName: details.barberName,
    serviceName: details.serviceName,
    startTime: new Date(event.appointmentStartTime),
    locationName: details.locationName,
    locationTimeZone: details.locationTimeZone,
    idempotencyKey: resendReceiptToken ? "appointment-email:" + resendReceiptToken : `${event.eventKey}:email`,
    ...(resendReceiptToken && { resendReceiptToken }),
  };
  const barberChanged = !!event.payloadSnapshot && "barberChanged" in event.payloadSnapshot && event.payloadSnapshot.barberChanged;
  const submit = async (): Promise<EmailDeliveryResult> => {
    try {
      if (event.eventType === "appointment_confirmation") {
        return await deps.sendConfirmationEmail({ ...common, cancelToken: appointment.cancelToken,
          durationMinutes: appointment.durationMinutes, locationAddress: details.locationAddress,
          depositRequired: appointment.depositRequired, depositReason: appointment.depositReason });
      } else if (event.eventType === "appointment_rescheduled") {
        return await deps.sendRescheduleEmail({ ...common, barberChanged, cancelToken: appointment.cancelToken,
          durationMinutes: appointment.durationMinutes, locationAddress: details.locationAddress });
      } else if (event.eventType === "appointment_updated") {
        return await deps.sendUpdatedEmail({ ...common, barberChanged, cancelToken: appointment.cancelToken,
          durationMinutes: appointment.durationMinutes, locationAddress: details.locationAddress });
      } else if (event.eventType === "appointment_reminder_day_before") {
        return await deps.sendReminderEmail({ ...common, cancelToken: appointment.cancelToken,
          durationMinutes: appointment.durationMinutes, locationAddress: details.locationAddress });
      } else {
        return await deps.sendCancellationEmail({ ...common, lateCancellation: appointment.status === "late_cancelled",
          includeLateCancellationNotice: false });
      }
    } catch {
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_UNEXPECTED_ERROR" };
    }
  };
  const submission = deps.storage.startReservedNotificationEmail
    ? await deps.storage.startReservedNotificationEmail(event.id, common.customerEmail, Boolean(deps.smsFallback), submit)
    : { result: submit() };
  if (!submission) return "none";
  const result = await submission.result;
  await updateEvent(deps, event.id, {
    emailStatus: emailResultStatus(result),
    emailProviderMessageId: result.providerMessageId,
    emailErrorCode: result.errorCode,
    emailSentAt: result.sent && result.providerMessageId ? new Date() : null,
  });
  return result.sent && result.providerMessageId ? "email" : "none";
}

async function recurringEmailFallback(
  event: AppointmentNotificationEvent,
  snapshot: RecurringNotificationSnapshot,
  deps: AppointmentNotificationDependencies,
  lateMetaFailure = false,
): Promise<Channel> {
  if (event.emailStatus === "sent") return "email";
  if (!permitsFallback(event)) return "none";
  if (snapshot.customerEmail?.trim() && !emailSchema.safeParse(snapshot.customerEmail.trim()).success) {
    await updateEvent(deps, event.id, { emailStatus: "skipped", emailErrorCode: "EMAIL_INVALID" });
    return "none";
  }
  if (!snapshot.customerEmail?.trim()) {
    await updateEvent(deps, event.id, { emailStatus: "skipped", emailErrorCode: "EMAIL_MISSING" });
    return "none";
  }
  if (!await isCurrentRecurringEvent(event, snapshot, deps)) {
    await updateEvent(deps, event.id, { emailStatus: "skipped", emailErrorCode: "STALE_EVENT" });
    return "none";
  }
  if (!await beginEmailFallback(deps, event.id, lateMetaFailure)) return "none";
  const resendReceiptToken = await deps.enrollEmailReceipt?.(event.id);
  const submit = async (): Promise<EmailDeliveryResult> => {
    try {
      return await deps.sendRecurringConfirmationEmail({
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
      });
    } catch {
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_UNEXPECTED_ERROR" };
    }
  };
  const submission = deps.storage.startReservedNotificationEmail
    ? await deps.storage.startReservedNotificationEmail(event.id, undefined, Boolean(deps.smsFallback), submit)
    : { result: submit() };
  if (!submission) return "none";
  const result = await submission.result;
  await updateEvent(deps, event.id, {
    emailStatus: emailResultStatus(result),
    emailProviderMessageId: result.providerMessageId,
    emailErrorCode: result.errorCode,
    emailSentAt: result.sent && result.providerMessageId ? new Date() : null,
  });
  return result.sent && result.providerMessageId ? "email" : "none";
}

async function processRecurringConfirmation(
  event: AppointmentNotificationEvent,
  deps: AppointmentNotificationDependencies,
): Promise<Channel> {
  const snapshot = recurringSnapshot(event);
  if (!snapshot || !await isCurrentRecurringEvent(event, snapshot, deps)) {
    await updateEvent(deps, event.id, { whatsappStatus: "skipped", errorCode: "STALE_EVENT",
      emailStatus: "skipped", emailErrorCode: "STALE_EVENT" });
    return "none";
  }
  if (snapshot.whatsappOptIn && !deps.whatsappEnabled && !event.whatsappAttemptedAt
    && deps.deferWhatsappWhenDisabled !== false) {
    return "none";
  }
  if (snapshot.whatsappOptIn && deps.whatsappEnabled && deps.recurringWhatsappEnabled) {
    if (["accepted", "sent", "delivered", "read"].includes(event.whatsappStatus)) return "whatsapp";
    if (!event.whatsappAttemptedAt && await isCurrentRecurringEvent(event, snapshot, deps)) {
      const attempt = await deps.storage.claimAppointmentNotificationWhatsappAttempt(event.id);
      if (!attempt) return "none";
      const params = buildMetaRecurringTemplateParams(snapshot);
      let whatsappResult: MetaTemplateDeliveryResult;
      try {
        whatsappResult = await deps.sendWhatsApp(params);
      } catch {
        whatsappResult = {
          outcome: "unknown", provider: "meta", templateName: templateName("appointment_recurring_confirmation") || "",
          providerMessageId: null, providerStatus: "META_UNEXPECTED_ERROR", responseStatus: null,
          errorCode: "META_UNEXPECTED_ERROR",
        };
      }
      await updateEvent(deps, event.id, {
        provider: whatsappResult.provider,
        templateName: whatsappResult.templateName,
        whatsappStatus: whatsappResult.outcome,
        providerMessageId: whatsappResult.providerMessageId,
        providerStatus: whatsappResult.providerStatus,
        responseStatus: whatsappResult.responseStatus,
        errorCode: whatsappResult.errorCode,
        whatsappAcceptedAt: whatsappResult.outcome === "accepted" ? new Date() : null,
      });
      if (whatsappResult.outcome === "accepted" && whatsappResult.providerMessageId) {
        await deps.storage.reconcileMetaWebhookReceipts(whatsappResult.providerMessageId, event.id);
        await reconcileMetaStatusReceipts(whatsappResult.providerMessageId, deps.storage,
          (eventId) => processMetaLateFailureEmailFallback(eventId, deps));
        return "whatsapp";
      }
      const saved = await deps.storage.getAppointmentNotificationEvent(event.id);
      return saved ? recurringEmailFallback(saved, snapshot, deps) : "none";
    }
    return "none";
  }
  const skipped = await deps.storage.updateAppointmentNotificationEvent(event.id, {
    provider: "meta", templateName: templateName("appointment_recurring_confirmation"),
    whatsappStatus: "skipped",
    errorCode: snapshot.whatsappOptIn && !deps.whatsappEnabled
      ? "WHATSAPP_DISABLED"
      : !deps.recurringWhatsappEnabled
      ? "WHATSAPP_RECURRING_TEMPLATE_DISABLED"
      : "WHATSAPP_OPT_IN_MISSING",
  });
  return skipped ? recurringEmailFallback(skipped, snapshot, deps) : "none";
}

export async function processMetaLateFailureEmailFallback(
  eventId: number,
  deps: AppointmentNotificationDependencies = defaultDependencies,
): Promise<Channel> {
  if (!deps.processingEnabled) return "none";
  const candidate = await deps.storage.getAppointmentNotificationEvent(eventId);
  if (!candidate || !permitsFallback(candidate)) return "none";
  if (candidate.appointmentId !== null && !permitsSmsFallback(candidate) && deps.smsFallback?.enabled) {
    const appointment = await deps.storage.getAppointment(candidate.appointmentId);
    if (appointment && deps.smsFallback.isEnabledFor(appointment.locationId, candidate.createdAt)) return "none";
  }
  if (candidate.eventType !== "appointment_recurring_confirmation" && deps.smsFallback && permitsSmsFallback(candidate)
    && !await deps.smsFallback.canContinueToEmail(eventId)) return "none";
  const claimed = await deps.storage.claimAppointmentNotificationWebhookFallback(eventId);
  if (!claimed) {
    const existing = await deps.storage.getAppointmentNotificationEvent(eventId);
    if (existing?.emailStatus === "sent") {
      console.log(`Meta late fallback skipped; event=${eventId}; reason=email_already_sent.`);
    } else {
      console.log(`Meta late fallback skipped; event=${eventId}; reason=already_claimed_or_ineligible.`);
    }
    return existing?.emailStatus === "sent" ? "email" : "none";
  }

  console.log(`Meta late fallback email claimed; event=${eventId}; type=${claimed.eventType}.`);
  let channel: Channel = "none";
  if (claimed.eventType === "appointment_recurring_confirmation") {
    const snapshot = recurringSnapshot(claimed);
    if (snapshot) channel = await recurringEmailFallback(claimed, snapshot, deps, true);
    else await updateEvent(deps, claimed.id, { emailStatus: "skipped", emailErrorCode: "STALE_EVENT" });
  } else {
    const type = eventType(claimed.eventType);
    const appointment = claimed.appointmentId === null ? undefined : await deps.storage.getAppointment(claimed.appointmentId);
    if (type && appointment) {
      const [barber, service, location] = await Promise.all([
        deps.storage.getBarber(appointment.barberId, { avatarReferences: true }),
        appointment.serviceId ? deps.storage.getService(appointment.serviceId) : Promise.resolve(undefined),
        deps.getLocation(appointment.locationId, true),
      ]);
      channel = await emailFallback(appointment, claimed, {
        barberName: barber?.name || "Barbeiro indisponível",
        serviceName: getAppointmentServiceName(
          appointment,
          new Map(service ? [[service.id, service.name]] : []),
        ),
        locationName: location?.name || process.env.SHOP_NAME || "Barbearia",
        locationAddress: location?.address || process.env.SHOP_ADDRESS || "",
        locationTimeZone: location?.timezone || process.env.SHOP_TIME_ZONE || "Europe/Lisbon",
      }, deps, true);
    } else {
      await updateEvent(deps, claimed.id, { emailStatus: "skipped", emailErrorCode: "STALE_EVENT" });
    }
  }

  const saved = await deps.storage.getAppointmentNotificationEvent(eventId);
  if (channel === "email") {
    console.log(`Meta late fallback email sent; event=${eventId}; type=${claimed.eventType}.`);
  } else if (saved?.emailErrorCode === "EMAIL_MISSING") {
    console.log(`Meta late fallback skipped; event=${eventId}; reason=email_missing.`);
  } else {
    console.log(`Meta late fallback email not sent; event=${eventId}; reason=${saved?.emailErrorCode || "ineligible"}.`);
  }
  return channel;
}

async function processClaimedCore(
  event: AppointmentNotificationEvent,
  deps: AppointmentNotificationDependencies = defaultDependencies,
): Promise<Channel | "deferred" | "in_progress"> {
  if (!deps.processingEnabled) return "none";
  if (event.providerMessageId) {
    await reconcileMetaStatusReceipts(event.providerMessageId, deps.storage,
      (eventId) => processMetaLateFailureEmailFallback(eventId, deps));
    const saved = await deps.storage.getAppointmentNotificationEvent(event.id);
    if (saved?.whatsappStatus === "failed") return saved.emailStatus === "sent" ? "email" : "none";
    return "whatsapp";
  }
  if (event.eventType === "appointment_recurring_confirmation") {
    return processRecurringConfirmation(event, deps);
  }
  const type = eventType(event.eventType);
  const appointment = event.appointmentId === null ? undefined : await deps.storage.getAppointment(event.appointmentId);
  if (!type || !isCurrentEvent(appointment, event)) {
    await updateEvent(deps, event.id, { whatsappStatus: "skipped", errorCode: "STALE_EVENT",
      emailStatus: "skipped", emailErrorCode: "STALE_EVENT" });
    return "none";
  }
  const [barber, service, location] = await Promise.all([
    deps.storage.getBarber(appointment!.barberId, { avatarReferences: true }),
    appointment!.serviceId ? deps.storage.getService(appointment!.serviceId) : Promise.resolve(undefined),
    deps.getLocation(appointment!.locationId, true),
  ]);
  const details = {
    barberName: barber?.name || "Barbeiro indisponível",
    serviceName: getAppointmentServiceName(
      appointment!,
      new Map(service ? [[service.id, service.name]] : []),
    ),
    locationName: location?.name || process.env.SHOP_NAME || "Barbearia",
    locationAddress: location?.address || process.env.SHOP_ADDRESS || "",
    locationTimeZone: location?.timezone || process.env.SHOP_TIME_ZONE || "Europe/Lisbon",
  };

  if (type === "appointment_reminder_day_before") {
    const now = deps.now?.() ?? new Date();
    if (!deps.remindersEnabled || !isAppointmentReminderDeliveryWindow(
      new Date(event.appointmentStartTime),
      new Date(event.availableAt),
      details.locationTimeZone,
      now,
    )) {
      const reason = deps.remindersEnabled ? "REMINDER_WINDOW_EXPIRED" : "REMINDERS_DISABLED";
      await updateEvent(deps, event.id, { whatsappStatus: "skipped", errorCode: reason,
        emailStatus: "skipped", emailErrorCode: reason });
      return "none";
    }
  }
  if (appointment!.whatsappOptIn && !deps.whatsappEnabled && !event.whatsappAttemptedAt
    && deps.deferWhatsappWhenDisabled !== false) {
    return "deferred";
  }

  // A reclaimed event with an external attempt has an ambiguous outcome. Never repeat WhatsApp.
  if (["accepted", "sent", "delivered", "read"].includes(event.whatsappStatus)) return "whatsapp";
  if (event.whatsappAttemptedAt && event.whatsappStatus !== "failed" && event.whatsappStatus !== "skipped") {
    if (event.whatsappStatus === "pending") {
      await updateEvent(deps, event.id, { whatsappStatus: "unknown", providerStatus: "META_ATTEMPT_INTERRUPTED",
        errorCode: "META_ATTEMPT_INTERRUPTED" });
    }
    return "none";
  }
  if (event.whatsappStatus === "failed" || event.whatsappStatus === "skipped") {
    return emailFallback(appointment!, event, details, deps);
  }
  if (appointment!.whatsappOptIn && !deps.whatsappEnabled) {
    const skipped = await deps.storage.updateAppointmentNotificationEvent(event.id, {
      provider: "meta", templateName: templateName(type),
      whatsappStatus: "skipped", errorCode: "WHATSAPP_DISABLED",
    });
    return skipped ? emailFallback(appointment!, skipped, details, deps) : "none";
  }
  if (!appointment!.whatsappOptIn || (deps.smsFallback?.isEnabledFor(appointment!.locationId, event.createdAt)
    && !normalizePhoneNumber(appointment!.customerPhone))) {
    const skipped = await deps.storage.updateAppointmentNotificationEvent(event.id, { provider: "meta", templateName: templateName(type),
      whatsappStatus: "skipped", errorCode: appointment!.whatsappOptIn ? "INVALID_RECIPIENT" : "WHATSAPP_OPT_IN_MISSING" });
    return skipped ? emailFallback(appointment!, skipped, details, deps) : "none";
  }

  const latestBeforeWhatsApp = await deps.storage.getAppointment(appointment!.id);
  if (!isCurrentEvent(latestBeforeWhatsApp, event)) {
    await updateEvent(deps, event.id, { whatsappStatus: "skipped", errorCode: "STALE_EVENT",
      emailStatus: "skipped", emailErrorCode: "STALE_EVENT" });
    return "none";
  }

  const attempt = await deps.storage.claimAppointmentNotificationWhatsappAttempt(event.id);
  if (!attempt) return "in_progress";
  await updateEvent(deps, event.id, { provider: "meta", templateName: templateName(type) });
  let result: MetaTemplateDeliveryResult;
  try {
    const submit = () => deps.sendWhatsApp({ recipient: appointment!.customerPhone, eventType: type,
      customerName: appointment!.customerName, locationName: details.locationName,
      serviceName: details.serviceName, barberName: details.barberName,
      startTime: new Date(event.appointmentStartTime), timeZone: details.locationTimeZone,
      address: details.locationAddress, managementToken: appointment!.cancelToken });
    const started = deps.storage.startReservedNotificationWhatsapp
      ? await deps.storage.startReservedNotificationWhatsapp(event.id, appointment!, submit)
      : { result: submit() };
    if (!started) return "none";
    result = await started.result;
  } catch {
    result = { outcome: "unknown", provider: "meta", templateName: templateName(type) || "", providerMessageId: null,
      providerStatus: "META_UNEXPECTED_ERROR", responseStatus: null, errorCode: "META_UNEXPECTED_ERROR" };
  }
  await updateEvent(deps, event.id, { provider: result.provider, templateName: result.templateName,
    whatsappStatus: result.outcome, providerMessageId: result.providerMessageId,
    providerStatus: result.providerStatus, responseStatus: result.responseStatus, errorCode: result.errorCode,
    whatsappAcceptedAt: result.outcome === "accepted" ? new Date() : null });
  if (result.outcome === "accepted" && result.providerMessageId) {
    await deps.storage.reconcileMetaWebhookReceipts(result.providerMessageId, event.id);
    await reconcileMetaStatusReceipts(result.providerMessageId, deps.storage,
      (eventId) => processMetaLateFailureEmailFallback(eventId, deps));
    console.log(`Appointment WhatsApp accepted; event=${event.id}; type=${type}; wamid=${result.providerMessageId}.`);
    return "whatsapp";
  }
  const saved = await deps.storage.getAppointmentNotificationEvent(event.id);
  return saved ? emailFallback(appointment!, saved, details, deps) : "none";
}

export async function processClaimedAppointmentNotification(
  event: AppointmentNotificationEvent,
  deps: AppointmentNotificationDependencies = defaultDependencies,
): Promise<Channel> {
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

export async function processPendingAppointmentNotifications(deps = defaultDependencies, leaseMs = 60_000, shouldClaim = () => true) {
  if (!deps.processingEnabled) return 0;
  await deps.smsFallback?.reconcileInterrupted();
  try {
    await deps.reconcileSmsProviderReceipts?.();
  } catch {
    console.warn("BulkGate receipt reconciliation deferred");
  }
  if (shouldClaim()) {
    const now = deps.now?.() ?? new Date();
    await deps.storage.markInterruptedAppointmentEmailsUnknown(new Date(now.getTime() - appointmentEmailOutcomeTimeoutMs));
  }
  let processed = 0;
  for (let count = 0; count < 25 && shouldClaim(); count += 1) {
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
  if (!enabled) return async () => {};
  let stopping = false;
  let running: Promise<unknown> | undefined;
  const tick = () => {
    if (running || stopping) return;
    running = processPendingAppointmentNotifications(deps, undefined, () => !stopping)
      .catch((error) => console.error("Appointment notification outbox tick failed:", error instanceof Error ? error.name : "UnknownError"))
      .finally(() => { running = undefined; });
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return async () => {
    stopping = true;
    clearInterval(timer);
    await running;
  };
}
