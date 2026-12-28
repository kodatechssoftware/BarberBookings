import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import test from "node:test";
import type { AppointmentNotificationEvent } from "../../shared/schema";
import { barberBusinessCopy } from "../../shared/business/copy/barber.pt";
import { beautyBusinessCopy } from "../../shared/business/copy/beauty.pt";
import {
  processAppointmentNotification,
  processClaimedAppointmentNotification,
  processMetaLateFailureEmailFallback,
  processPendingAppointmentNotifications,
  startAppointmentNotificationWorker,
  getAppointmentNotificationFallbacks,
  type AppointmentNotificationDependencies,
} from "../../server/appointment-notifications";
import { isMetaInboundAutoReplyEnabled, recordMetaWebhookStatuses, verifyMetaWebhookChallenge, verifyMetaWebhookSignature } from "../../server/meta-webhook";
import { MemoryStorage } from "../../server/storage";
import {
  buildBookingCancellationEmail,
  buildBookingConfirmationEmail,
  buildBookingRescheduledEmail,
  buildBookingUpdatedEmail,
  buildRecurringBookingEmail,
  buildAppointmentRequestProposalEmail,
  buildStaffRequestNotificationEmail,
} from "../../server/email";
import {
  buildMetaAppointmentTemplateComponents,
  buildMetaRecurringTemplateParams,
  buildBookingCancellationMessage,
  buildBookingConfirmationMessage,
  formatMetaTemplateDate,
  getMetaAppointmentTemplateName,
  buildMetaInboundAutoReplyMessage,
  sendMetaInboundAutoReply,
  sendMetaTemplate,
  type MetaTemplateDeliveryResult,
} from "../../server/whatsapp";

const starts = [new Date("2030-06-03T09:00:00Z"), new Date("2030-06-04T10:00:00Z"), new Date("2030-06-05T11:00:00Z")];
const token = "11111111-2222-4333-8444-555555555555";
const accepted = (id = "wamid.accepted"): MetaTemplateDeliveryResult => ({ outcome: "accepted", provider: "meta",
  templateName: "appointment_confirmation_v1", providerMessageId: id, providerStatus: "META_ACCEPTED", responseStatus: 200, errorCode: null });
const failed: MetaTemplateDeliveryResult = { outcome: "failed", provider: "meta", templateName: "template",
  providerMessageId: null, providerStatus: "META_ERROR_131026", responseStatus: 400, errorCode: "META_ERROR_131026" };
const unknown: MetaTemplateDeliveryResult = { ...failed, outcome: "unknown", providerStatus: "META_TIMEOUT", responseStatus: null, errorCode: "META_TIMEOUT" };

test("staff request email links to the authenticated Admin without public response tokens", () => {
  const content = buildStaffRequestNotificationEmail({
    recipientEmail: "responsavel@example.test",
    recipientName: "Responsável",
    locationName: "Beauty QA",
    locationTimeZone: "Europe/Lisbon",
    requestId: 42,
    locationId: 7,
    customerName: "Cliente QA",
    serviceNames: ["Manicure", "Pedicure"],
    requestedStartTime: new Date("2030-06-02T09:00:00.000Z"),
    notificationType: "new_request",
    idempotencyKey: "notification:42:user:3:email",
  });
  assert.match(content.subject, /Novo pedido de marcação/);
  assert.match(content.html, /\/admin\?tab=appointment-requests&amp;locationId=7&amp;requestId=42/);
  assert.doesNotMatch(content.html, /responseToken|cancelToken|token=/i);
});

test("proposal email explains the change and keeps the response token in the URL fragment", () => {
  const content = buildAppointmentRequestProposalEmail({
    customerName: "Joaquina",
    customerEmail: "joaquina@example.test",
    locationName: "Beauty QA",
    locationTimeZone: "Europe/Lisbon",
    requestedStartTime: new Date("2030-06-02T09:00:00.000Z"),
    proposedStartTime: new Date("2030-06-02T10:30:00.000Z"),
    expiresAt: new Date("2030-06-05T10:30:00.000Z"),
    services: [
      { name: "Manicure", professionalName: "Ana", durationMinutes: 60, priceCents: 3200,
        startTime: new Date("2030-06-02T10:30:00Z"), executionStage: 0 },
      { name: "Pedicure", professionalName: "Beatriz", durationMinutes: 45, priceCents: 2300,
        startTime: new Date("2030-06-02T11:30:00Z"), executionStage: 1 },
    ],
    responseUrl: "https://beauty.example.test/appointment-request/proposal#token=safe-response-token",
    idempotencyKey: "proposal:1:email:1",
  });
  assert.match(content.subject, /novo horário/i);
  assert.match(content.html, /Manicure/);
  assert.match(content.html, /Pedicure/);
  assert.match(content.html, /10:00/);
  assert.match(content.html, /11:30/);
  assert.match(content.html, /Ana · 11:30–12:30 · 60 min · 32,00/);
  assert.match(content.html, /Beatriz · 12:30–13:15 · 45 min · 23,00/);
  assert.match(content.html, /Serviços consecutivos · 105 min de serviços/);
  assert.match(content.html, /Total dos serviços:<\/strong> 55,00/);
  assert.match(content.html, /#token=safe-response-token/);
  assert.doesNotMatch(content.html, /\?token=/);
});

async function fixture(optIn = true, email: string | null = "client@example.com", event = true, phone = "+351910000000") {
  const storage = new MemoryStorage();
  await storage.createBarber({ name: "Barber", specialty: "Cuts", isVisible: true });
  await storage.createService({ name: "Cut", price: 1500, duration: 30, isVisible: true });
  const appointment = await storage.createAppointment({ locationId: 1, barberId: 1, serviceId: 1, startTime: starts[0],
    customerName: "Client", customerEmail: email, customerPhone: phone, whatsappOptIn: optIn,
    durationMinutes: 30, cancelToken: token, notificationEventType: event ? "appointment_confirmation" : undefined });
  return { storage, appointment };
}

function deps(storage: MemoryStorage, whatsapp: MetaTemplateDeliveryResult, counters = { wa: 0, email: 0 }, emailSent = true): AppointmentNotificationDependencies {
  const sendEmail = async () => { counters.email += 1; return { sent: emailSent, providerMessageId: emailSent ? "email.id" : null, errorCode: emailSent ? null : "EMAIL_FAIL" }; };
  return { storage, processingEnabled: true, whatsappEnabled: true, getLocation: async () => ({ id: 1, name: "Shop", slug: "shop", address: "Street 1",
    mapUrl: null, mapEmbedUrl: null, phone: null, email: null, timezone: "Europe/Lisbon", isActive: true, isDefault: true,
    sortOrder: 0, createdAt: new Date(), updatedAt: new Date() }),
    sendWhatsApp: async () => { counters.wa += 1; return whatsapp; },
    sendConfirmationEmail: sendEmail, sendRescheduleEmail: sendEmail, sendUpdatedEmail: sendEmail,
    sendCancellationEmail: sendEmail,
    sendRecurringConfirmationEmail: sendEmail };
}

test("notification worker continues polling after a failed iteration", async () => {
  const storage = new MemoryStorage();
  let attempts = 0;
  storage.claimNextAppointmentNotificationEvent = async () => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error("read ECONNABORTED"), { code: "ECONNABORTED" });
    return undefined;
  };
  const workerDependencies = deps(storage, accepted());
  const originalConsoleError = console.error;
  console.error = () => undefined;
  let stop = () => undefined;

  try {
    stop = startAppointmentNotificationWorker(5, workerDependencies, true);
    const deadline = Date.now() + 1_000;
    while (attempts < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.ok(attempts >= 2, "the worker must run another iteration after a rejected database operation");
  } finally {
    stop();
    console.error = originalConsoleError;
  }
});

async function recurringFixture(optIn = false) {
  const storage = new MemoryStorage();
  await storage.createBarber({ name: "Barber", specialty: "Cuts", isVisible: true });
  await storage.createService({ name: "Cut", price: 1500, duration: 30, isVisible: true });
  const result = await storage.createRecurringAppointmentSeries({
    series: { id: "series-test", locationId: 1, barberId: 1, serviceId: 1,
      customerName: "Client", customerEmail: "client@example.com", customerPhone: "+351910000000",
      whatsappOptIn: optIn, whatsappOptInAt: optIn ? new Date() : null, intervalWeeks: 1, durationMonths: 1,
      occurrenceCount: 3, firstStartTime: starts[0] },
    appointments: starts.map((startTime, index) => ({ locationId: 1, barberId: 1, serviceId: 1, startTime,
      customerName: "Client", customerEmail: "client@example.com", customerPhone: "+351910000000",
      whatsappOptIn: optIn, durationMinutes: 30, cancelToken: `${token}-${index}` })),
    notificationSnapshot: { schemaVersion: 1, customerName: "Client", customerEmail: "client@example.com",
      customerPhone: "+351910000000", whatsappOptIn: optIn,
      location: { id: 1, name: "Shop", address: "Street 1", timezone: "Europe/Lisbon" },
      service: { id: 1, name: "Cut" }, barber: { id: 1, name: "Barber" },
      recurrence: { intervalWeeks: 1, durationMonths: 1, occurrenceCount: 3 } },
  });
  return { storage, ...result };
}

test("administrative visible changes classify into exactly one atomic notification event", async () => {
  const cases = [
    { name: "time", patch: { startTime: starts[1] }, expected: "appointment_rescheduled" },
    { name: "date and time", patch: { startTime: starts[2] }, expected: "appointment_rescheduled" },
    { name: "barber", patch: { barberId: 2 }, expected: "appointment_updated" },
    { name: "service", patch: { serviceId: 2, durationMinutes: 45 }, expected: "appointment_updated" },
    { name: "barber and service", patch: { barberId: 2, serviceId: 2, durationMinutes: 45 }, expected: "appointment_updated" },
    { name: "time and barber", patch: { startTime: starts[1], barberId: 2 }, expected: "appointment_rescheduled" },
  ] as const;
  for (const scenario of cases) {
    const { storage, appointment } = await fixture(true, "old@example.com", false);
    await storage.createBarber({ name: "Second barber", specialty: "Cuts", isVisible: true });
    await storage.createService({ name: "Second service", price: 2000, duration: 45, isVisible: true });
    const result = await storage.updateAppointmentWithNotification(appointment.id, scenario.patch, true);
    assert.ok(result, scenario.name);
    assert.equal(result.notificationEvent?.eventType, scenario.expected, scenario.name);
    assert.equal((await storage.getAppointmentNotificationEvents(appointment.id)).length, 1, scenario.name);
  }
});

test("administrative no-op and internal-only changes create no notification event", async () => {
  const { storage, appointment } = await fixture(true, "client@example.com", false);
  const noOp = await storage.updateAppointmentWithNotification(appointment.id, {
    startTime: new Date(appointment.startTime), barberId: appointment.barberId, serviceId: appointment.serviceId,
  }, true);
  assert.ok(noOp);
  assert.equal(noOp.notificationEvent, null);
  for (const patch of [
    { paymentMethod: "cash" as const },
    { status: "completed" as const, paymentMethod: "cash" as const },
    { status: "no_show" as const },
  ]) {
    const fresh = await fixture(true, "client@example.com", false);
    const result = await fresh.storage.updateAppointmentWithNotification(fresh.appointment.id, patch, true);
    assert.ok(result);
    assert.equal(result.notificationEvent, null);
    assert.equal((await fresh.storage.getAppointmentNotificationEvents(fresh.appointment.id)).length, 0);
  }
  assert.equal((await storage.getAppointmentNotificationEvents(appointment.id)).length, 0);
});

test("administrative cancellation is atomic and repeated or concurrent requests create one event", async () => {
  const { storage, appointment } = await fixture(true, "client@example.com", false);
  const [first, second] = await Promise.all([
    storage.cancelAppointment(appointment.id, "booked", "cancelled"),
    storage.cancelAppointment(appointment.id, "booked", "cancelled"),
  ]);
  assert.equal([first, second].filter(Boolean).length, 1);
  assert.equal((await storage.getAppointmentNotificationEvents(appointment.id)).length, 1);
  assert.equal((await storage.getAppointmentNotificationEvents(appointment.id))[0].eventType, "appointment_cancelled");
  assert.equal(await storage.cancelAppointment(appointment.id, "booked", "cancelled"), undefined);
});

test("contact changes do not transfer WhatsApp consent, while a visible change uses the updated email", async () => {
  const onlyContact = await fixture(true, "old@example.com", false);
  const contactResult = await onlyContact.storage.updateAppointmentWithNotification(onlyContact.appointment.id, {
    customerName: "New name", customerEmail: "new@example.com", customerPhone: "+351920000000",
  }, true);
  assert.ok(contactResult);
  assert.equal(contactResult.notificationEvent, null);

  const visible = await fixture(true, "old@example.com", false);
  await visible.storage.createBarber({ name: "New barber", specialty: "Cuts", isVisible: true });
  const result = await visible.storage.updateAppointmentWithNotification(visible.appointment.id, {
    barberId: 2, customerName: "New name", customerEmail: "new@example.com", customerPhone: "+351920000000",
  }, true);
  assert.ok(result?.notificationEvent);
  let whatsappParams: any;
  let emailParams: any;
  const dependencies = deps(visible.storage, failed);
  dependencies.sendWhatsApp = async (params) => { whatsappParams = params; return failed; };
  dependencies.sendUpdatedEmail = async (params) => {
    emailParams = params;
    return { sent: true, providerMessageId: "email.updated", errorCode: null };
  };
  assert.equal(await processAppointmentNotification(result.notificationEvent.id, dependencies), "email");
  assert.equal(whatsappParams, undefined, "a replacement phone has no WhatsApp consent");
  assert.equal((await visible.storage.getAppointment(visible.appointment.id))?.whatsappOptIn, false);
  assert.equal(emailParams.customerEmail, "new@example.com");
  assert.equal(emailParams.customerName, "New name");
});

test("appointment_updated uses its own Meta template and email fallback wording", async () => {
  const { storage, appointment } = await fixture(true, "client@example.com", false);
  await storage.createBarber({ name: "Updated barber", specialty: "Cuts", isVisible: true });
  const result = await storage.updateAppointmentWithNotification(appointment.id, { barberId: 2 }, true);
  assert.ok(result?.notificationEvent);
  let eventType = "";
  let updatedEmailCalls = 0;
  const dependencies = deps(storage, failed);
  dependencies.sendWhatsApp = async (params) => { eventType = params.eventType; return failed; };
  dependencies.sendUpdatedEmail = async () => {
    updatedEmailCalls += 1;
    return { sent: true, providerMessageId: "email.updated", errorCode: null };
  };
  assert.equal(await processAppointmentNotification(result.notificationEvent.id, dependencies), "email");
  assert.equal(eventType, "appointment_updated");
  assert.equal(updatedEmailCalls, 1);
  assert.equal((await storage.getAppointmentNotificationEvent(result.notificationEvent.id))?.emailStatus, "sent");
  assert.equal((await storage.getAppointment(appointment.id))?.barberId, 2);

  const content = buildBookingUpdatedEmail({ customerName: "Cliente", barberName: "Barbeiro novo",
    serviceName: "Corte", startTime: starts[0], cancelToken: token, locationName: "Loja",
    locationAddress: "Rua 1", locationTimeZone: "Europe/Lisbon" });
  assert.match(content.subject, /Marcação atualizada/);
  assert.match(content.html, /A sua marcação foi atualizada/);
  assert.doesNotMatch(content.html, /foi reagendada/);
  for (const value of ["Corte", "Barbeiro novo", "Loja", "Rua 1", "/reschedule/", "/cancel/"]) {
    assert.match(content.html, new RegExp(value));
  }
});

test("appointment notifications keep the service name agreed when the catalogue changes", async () => {
  const storage = new MemoryStorage();
  await storage.createBarber({ name: "Barber", specialty: "Cuts", isVisible: true });
  await storage.createService({ name: "Current catalogue name", price: 2500, duration: 45, isVisible: true });
  const appointment = await storage.createAppointment({
    locationId: 1,
    barberId: 1,
    serviceId: 1,
    startTime: starts[0],
    customerName: "Client",
    customerEmail: "client@example.com",
    customerPhone: "+351910000000",
    whatsappOptIn: true,
    durationMinutes: 30,
    serviceNameSnapshot: "Agreed one-off service",
    servicePriceCentsSnapshot: 1900,
    cancelToken: token,
    notificationEventType: "appointment_confirmation",
  });
  await storage.updateService(1, { name: "Renamed after booking" });
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  let whatsappServiceName = "";
  let emailServiceName = "";
  const dependencies = deps(storage, failed);
  dependencies.sendWhatsApp = async (params) => {
    whatsappServiceName = params.serviceName;
    return failed;
  };
  dependencies.sendConfirmationEmail = async (params) => {
    emailServiceName = params.serviceName;
    return { sent: true, providerMessageId: "email.snapshot", errorCode: null };
  };

  assert.equal(await processAppointmentNotification(event.id, dependencies), "email");
  assert.equal(whatsappServiceName, "Agreed one-off service");
  assert.equal(emailServiceName, "Agreed one-off service");
});

test("custom appointment notifications use the snapshot without a catalogue service", async () => {
  const storage = new MemoryStorage();
  await storage.createBarber({ name: "Barber", specialty: "Cuts", isVisible: true });
  const appointment = await storage.createAppointment({
    locationId: 1,
    barberId: 1,
    serviceId: null,
    startTime: starts[0],
    customerName: "Client",
    customerEmail: "client@example.com",
    customerPhone: "+351910000000",
    whatsappOptIn: true,
    durationMinutes: 45,
    serviceNameSnapshot: "Lavar e pentear – casamento",
    servicePriceCentsSnapshot: 3000,
    manualOutsideHours: true,
    cancelToken: token,
    notificationEventType: "appointment_confirmation",
  });
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  let whatsappServiceName = "";
  let emailServiceName = "";
  const dependencies = deps(storage, failed);
  dependencies.sendWhatsApp = async (params) => {
    whatsappServiceName = params.serviceName;
    return failed;
  };
  dependencies.sendConfirmationEmail = async (params) => {
    emailServiceName = params.serviceName;
    return { sent: true, providerMessageId: "email.custom", errorCode: null };
  };

  assert.equal(await processAppointmentNotification(event.id, dependencies), "email");
  assert.equal(whatsappServiceName, "Lavar e pentear – casamento");
  assert.equal(emailServiceName, "Lavar e pentear – casamento");
});

test("accepted appointment_updated is idempotent and does not send email", async () => {
  const { storage, appointment } = await fixture(true, "client@example.com", false);
  await storage.createService({ name: "Updated service", price: 2000, duration: 45, isVisible: true });
  const result = await storage.updateAppointmentWithNotification(appointment.id, {
    serviceId: 2, durationMinutes: 45,
  }, true);
  assert.ok(result?.notificationEvent);
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, { ...accepted("wamid.updated"), templateName: "appointment_updated_v1" }, counters);
  assert.equal(await processAppointmentNotification(result.notificationEvent.id, dependencies), "whatsapp");
  assert.equal(await processAppointmentNotification(result.notificationEvent.id, dependencies), "none");
  assert.deepEqual(counters, { wa: 1, email: 0 });
  assert.equal((await storage.getAppointmentNotificationEvent(result.notificationEvent.id))?.providerMessageId, "wamid.updated");
});

test("confirmation accepted stores wamid, sends no email, and retry is idempotent", async () => {
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, accepted(), counters);
  assert.equal(await processAppointmentNotification(event.id, dependencies), "whatsapp");
  assert.equal(await processAppointmentNotification(event.id, dependencies), "none");
  assert.deepEqual(counters, { wa: 1, email: 0 });
  const saved = await storage.getAppointmentNotificationEvent(event.id);
  assert.equal(saved?.providerMessageId, "wamid.accepted"); assert.equal(saved?.emailStatus, "not_needed");
});

for (const result of [failed, unknown]) test(`confirmation distinguishes ${result.outcome} and never retries WhatsApp`, async () => {
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, result, counters);
  assert.equal(await processAppointmentNotification(event.id, dependencies), result.outcome === "failed" ? "email" : "none");
  assert.equal(await processAppointmentNotification(event.id, dependencies), "none");
  assert.deepEqual(counters, { wa: 1, email: result.outcome === "failed" ? 1 : 0 });
  assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.whatsappStatus, result.outcome);
});

test("confirmation without phone opt-in never attempts WhatsApp and uses email", async () => {
  const { storage, appointment } = await fixture(false);
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const counters = { wa: 0, email: 0 };
  assert.equal(await processAppointmentNotification(event.id, deps(storage, accepted(), counters)), "email");
  assert.deepEqual(counters, { wa: 0, email: 1 });
});

test("WhatsApp failure without fallback email never reverts the booked appointment", async () => {
  const { storage, appointment } = await fixture(true, null);
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const counters = { wa: 0, email: 0 };
  assert.equal(await processAppointmentNotification(event.id, deps(storage, failed, counters)), "none");
  assert.deepEqual(counters, { wa: 1, email: 0 });
  assert.equal((await storage.getAppointment(appointment.id))?.status, "booked");
  const saved = await storage.getAppointmentNotificationEvent(event.id);
  assert.equal(saved?.whatsappStatus, "failed");
  assert.equal(saved?.emailStatus, "skipped");
  assert.equal(saved?.emailErrorCode, "EMAIL_MISSING");
  assert.ok(saved?.processingCompletedAt);
});

test("a definitive rejection does not submit email to an invalid stored address", async () => {
  const { storage, appointment } = await fixture(true, "invalid-address");
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const counters = { wa: 0, email: 0 };
  await processAppointmentNotification(event.id, deps(storage, failed, counters));
  assert.deepEqual(counters, { wa: 1, email: 0 });
  const saved = await storage.getAppointmentNotificationEvent(event.id);
  assert.equal(saved?.emailStatus, "skipped");
  assert.equal(saved?.emailErrorCode, "EMAIL_INVALID");
  assert.equal(saved?.emailAttemptedAt, null);
});

test("confirmation becomes stale after reschedule or cancellation", async () => {
  for (const action of ["reschedule", "cancel"] as const) {
    const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
    if (action === "reschedule") await storage.rescheduleAppointment(appointment.id, 0, starts[1]);
    else await storage.cancelAppointment(appointment.id, "booked", "cancelled");
    const counters = { wa: 0, email: 0 };
    assert.equal(await processAppointmentNotification(event.id, deps(storage, failed, counters)), "none");
    assert.deepEqual(counters, { wa: 0, email: 0 });
  }
});

test("disabled WhatsApp sends exactly one series email and no individual confirmation", async () => {
  const { storage, series, appointments, notificationEvent } = await recurringFixture();
  assert.equal(notificationEvent.eventKey, `series:${series.id}:recurring_confirmation:1`);
  assert.equal(notificationEvent.appointmentId, null);
  assert.equal(notificationEvent.seriesId, series.id);
  assert.equal(new Set(appointments.map((appointment) => appointment.cancelToken)).size, 3);
  assert.deepEqual(appointments.map((appointment) => appointment.seriesOccurrenceIndex), [0, 1, 2]);
  for (const appointment of appointments) {
    assert.equal((await storage.getAppointmentNotificationEvents(appointment.id)).length, 0);
  }
  assert.equal(JSON.stringify(notificationEvent.payloadSnapshot).includes("cancelToken"), false);

  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, accepted(), counters);
  let recurringEmail: any;
  dependencies.sendRecurringConfirmationEmail = async (params) => {
    recurringEmail = params; counters.email += 1;
    return { sent: true, providerMessageId: "email.series", errorCode: null };
  };
  dependencies.whatsappEnabled = false;
  assert.equal(await processPendingAppointmentNotifications(dependencies), 1);
  assert.deepEqual(counters, { wa: 0, email: 1 });
  const saved = await storage.getAppointmentNotificationEvent(notificationEvent.id);
  assert.equal(saved?.whatsappStatus, "skipped");
  assert.equal(saved?.errorCode, "WHATSAPP_RECURRING_TEMPLATE_DISABLED");
  assert.equal(saved?.emailStatus, "sent");
  assert.equal(recurringEmail.locationTimeZone, "Europe/Lisbon");
  assert.deepEqual(recurringEmail.occurrences.map((date: Date) => date.toISOString()), starts.map((date) => date.toISOString()));
  assert.equal(recurringEmail.idempotencyKey, `${notificationEvent.eventKey}:email`);
});

test("series creation is atomic and rejects one occurrence", async () => {
  const { storage } = await recurringFixture();
  await assert.rejects(storage.createRecurringAppointmentSeries({
    series: { id: "series-one", locationId: 1, barberId: 1, serviceId: 1, customerName: "One",
      customerEmail: null, customerPhone: "+351910000001", whatsappOptIn: false, whatsappOptInAt: null,
      intervalWeeks: 52, durationMonths: 1, occurrenceCount: 1, firstStartTime: new Date("2031-01-01T10:00:00Z") },
    appointments: [{ locationId: 1, barberId: 1, serviceId: 1, startTime: new Date("2031-01-01T10:00:00Z"),
      customerName: "One", customerEmail: null, customerPhone: "+351910000001", durationMinutes: 30, cancelToken: "one" }],
    notificationSnapshot: { schemaVersion: 1, customerName: "One", customerEmail: null,
      customerPhone: "+351910000001", whatsappOptIn: false,
      location: { id: 1, name: "Shop", address: "Street", timezone: "Europe/Lisbon" },
      service: { id: 1, name: "Cut" }, barber: { id: 1, name: "Barber" },
      recurrence: { intervalWeeks: 52, durationMonths: 1, occurrenceCount: 1 } },
  }), /at least two/);
  assert.equal(await storage.getAppointmentSeries("series-one"), undefined);

  const base = { locationId: 1, barberId: 1, serviceId: 1, customerName: "Rollback",
    customerEmail: "rollback@example.com", customerPhone: "+351910000002", durationMinutes: 30 };
  await assert.rejects(storage.createRecurringAppointmentSeries({
    series: { id: "series-rollback", locationId: 1, barberId: 1, serviceId: 1, customerName: "Rollback",
      customerEmail: "rollback@example.com", customerPhone: "+351910000002", whatsappOptIn: false,
      whatsappOptInAt: null, intervalWeeks: 1, durationMonths: 1, occurrenceCount: 2,
      firstStartTime: new Date("2030-06-02T10:00:00Z") },
    appointments: [
      { ...base, startTime: new Date("2030-06-02T10:00:00Z"), cancelToken: "rollback-1" },
      { ...base, startTime: starts[0], cancelToken: "rollback-2" },
    ],
    notificationSnapshot: { schemaVersion: 1, customerName: "Rollback", customerEmail: "rollback@example.com",
      customerPhone: "+351910000002", whatsappOptIn: false,
      location: { id: 1, name: "Shop", address: "Street", timezone: "Europe/Lisbon" },
      service: { id: 1, name: "Cut" }, barber: { id: 1, name: "Barber" },
      recurrence: { intervalWeeks: 1, durationMonths: 1, occurrenceCount: 2 } },
  }));
  assert.equal(await storage.getAppointmentSeries("series-rollback"), undefined);
  assert.equal((await storage.getAppointments()).some((appointment) => appointment.customerName === "Rollback"), false);
});

test("a relevant occurrence change makes the pending series confirmation stale", async () => {
  const { storage, series, appointments, notificationEvent } = await recurringFixture();
  await storage.updateAppointment(appointments[1].id, { startTime: new Date("2030-06-04T12:00:00Z") });
  assert.equal((await storage.getAppointmentSeries(series.id))?.notificationRevision, 2);
  const counters = { wa: 0, email: 0 };
  assert.equal(await processAppointmentNotification(notificationEvent.id, deps(storage, accepted(), counters)), "none");
  assert.deepEqual(counters, { wa: 0, email: 0 });
  assert.equal((await storage.getAppointmentNotificationEvent(notificationEvent.id))?.emailErrorCode, "STALE_EVENT");
});

test("legacy and ordinary appointments remain ungrouped", async () => {
  const { storage, appointment } = await fixture(false);
  assert.equal(appointment.seriesId, null);
  assert.equal(appointment.seriesOccurrenceIndex, null);
  assert.equal((await storage.getAppointments()).filter((item) => item.seriesId !== null).length, 0);
});

test("two outbox workers send a recurring confirmation once", async () => {
  const { storage } = await recurringFixture();
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, accepted(), counters); dependencies.whatsappEnabled = false;
  const [first, second] = await Promise.all([
    processPendingAppointmentNotifications(dependencies), processPendingAppointmentNotifications(dependencies),
  ]);
  assert.equal(first + second, 1);
  assert.deepEqual(counters, { wa: 0, email: 1 });
});

test("recurring confirmation recovers an abandoned outbox lease without duplication", async () => {
  const { storage, notificationEvent } = await recurringFixture();
  assert.ok(await storage.claimAppointmentNotificationEvent(notificationEvent.id));
  await storage.updateAppointmentNotificationEvent(notificationEvent.id, { processingStartedAt: new Date(0) });
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, accepted(), counters); dependencies.whatsappEnabled = false;
  assert.equal(await processPendingAppointmentNotifications(dependencies, 1), 1);
  assert.equal(await processPendingAppointmentNotifications(dependencies, 1), 0);
  assert.deepEqual(counters, { wa: 0, email: 1 });
});

test("normal and late cancellation use the same template; concurrent cancellation creates one event", async () => {
  for (const status of ["cancelled", "late_cancelled"] as const) {
    const { storage, appointment } = await fixture(true, "c@e.pt", false);
    const [one, two] = await Promise.all([storage.cancelAppointment(appointment.id, "booked", status), storage.cancelAppointment(appointment.id, "booked", status)]);
    assert.equal([one, two].filter(Boolean).length, 1); const result = one || two; assert.ok(result);
    let template = ""; const dependencies = deps(storage, accepted(`wamid.${status}`));
    dependencies.sendWhatsApp = async (params) => { template = params.eventType; return { ...accepted(), templateName: "appointment_cancelled_v1" }; };
    assert.equal(await processAppointmentNotification(result.notificationEvent.id, dependencies), "whatsapp");
    assert.equal(template, "appointment_cancelled");
  }
});

for (const result of [failed, unknown]) test(`cancellation distinguishes ${result.outcome} and never retries WhatsApp`, async () => {
  const { storage, appointment } = await fixture(true, "c@e.pt", false);
  const cancellation = await storage.cancelAppointment(appointment.id, "booked", "cancelled"); assert.ok(cancellation);
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, result, counters);
  assert.equal(await processAppointmentNotification(cancellation.notificationEvent.id, dependencies), result.outcome === "failed" ? "email" : "none");
  assert.equal(await processAppointmentNotification(cancellation.notificationEvent.id, dependencies), "none");
  assert.deepEqual(counters, { wa: 1, email: result.outcome === "failed" ? 1 : 0 });
});

test("successive reschedules create distinct revisions and only the latest event is delivered", async () => {
  const { storage, appointment } = await fixture(true, "c@e.pt", false);
  const first = await storage.rescheduleAppointment(appointment.id, 0, starts[1]); assert.ok(first);
  const second = await storage.rescheduleAppointment(appointment.id, 1, starts[2]); assert.ok(second);
  assert.equal(first.notificationEvent.eventKey, `appointment:${appointment.id}:rescheduled:1`);
  assert.equal(second.notificationEvent.eventKey, `appointment:${appointment.id}:rescheduled:2`);
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, accepted("wamid.rescheduled"), counters);
  assert.equal(await processAppointmentNotification(first.notificationEvent.id, dependencies), "none");
  assert.equal(await processAppointmentNotification(second.notificationEvent.id, dependencies), "whatsapp");
  assert.deepEqual(counters, { wa: 1, email: 0 });
});

test("administrative modification or reopening makes pending events stale", async () => {
  for (const eventKind of ["rescheduled", "cancelled"] as const) {
    const { storage, appointment } = await fixture(true, "c@e.pt", false);
    const operation = eventKind === "rescheduled"
      ? await storage.rescheduleAppointment(appointment.id, 0, starts[1])
      : await storage.cancelAppointment(appointment.id, "booked", "cancelled");
    assert.ok(operation);
    const current = await storage.getAppointment(appointment.id); assert.ok(current);
    await storage.updateAppointment(appointment.id, {
      status: "booked",
      notificationRevision: current.notificationRevision + 1,
    });
    const counters = { wa: 0, email: 0 };
    assert.equal(await processAppointmentNotification(operation.notificationEvent.id, deps(storage, accepted(), counters)), "none");
    assert.deepEqual(counters, { wa: 0, email: 0 });
  }
});

test("both channel failures never revert cancellation", async () => {
  const { storage, appointment } = await fixture(true, "c@e.pt", false);
  const result = await storage.cancelAppointment(appointment.id, "booked", "cancelled"); assert.ok(result);
  assert.equal(await processAppointmentNotification(result.notificationEvent.id, deps(storage, failed, { wa: 0, email: 0 }, false)), "none");
  assert.equal((await storage.getAppointment(appointment.id))?.status, "cancelled");
});

test("outbox recovers an abandoned pre-send claim and two workers do not duplicate", async () => {
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  assert.ok(await storage.claimAppointmentNotificationEvent(event.id));
  await storage.updateAppointmentNotificationEvent(event.id, { processingStartedAt: new Date(0) });
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, accepted(), counters);
  const [a, b] = await Promise.all([processPendingAppointmentNotifications(dependencies, 1), processPendingAppointmentNotifications(dependencies, 1)]);
  assert.equal(a + b, 1); assert.deepEqual(counters, { wa: 1, email: 0 });
});

test("an expired lease cannot let two processors send the same WhatsApp", async () => {
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, accepted(), counters);
  const [first, second] = await Promise.all([
    processClaimedAppointmentNotification({ ...event }, dependencies),
    processClaimedAppointmentNotification({ ...event }, dependencies),
  ]);
  assert.deepEqual([first, second].sort(), ["none", "whatsapp"]);
  assert.deepEqual(counters, { wa: 1, email: 0 });
  assert.ok((await storage.getAppointmentNotificationEvent(event.id))?.processingCompletedAt);
});

test("interrupted external attempt becomes unknown and is never retried", async () => {
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  await storage.updateAppointmentNotificationEvent(event.id, { whatsappAttemptedAt: new Date(), processingStartedAt: new Date(0) });
  const counters = { wa: 0, email: 0 };
  await processPendingAppointmentNotifications(deps(storage, accepted(), counters), 1);
  assert.deepEqual(counters, { wa: 0, email: 0 });
  assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.whatsappStatus, "unknown");
});

test("a stale pre-send worker cannot replace delivery evidence after another worker has attempted the event", async () => {
  const { storage, appointment } = await fixture();
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const staleLease = { ...event };
  assert.ok(await storage.claimAppointmentNotificationWhatsappAttempt(event.id));
  await storage.updateAppointmentNotificationEvent(event.id, {
    whatsappStatus: "delivered", providerMessageId: "wamid.delivered-by-another-worker",
  });
  assert.ok(await storage.rescheduleAppointment(appointment.id, appointment.rescheduleRevision, starts[1]));
  const counters = { wa: 0, email: 0 };
  await processClaimedAppointmentNotification(staleLease, deps(storage, accepted(), counters));
  assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.whatsappStatus, "delivered");
  assert.deepEqual(counters, { wa: 0, email: 0 });
});

test("disabled WhatsApp defers unattempted opt-in events until activation", async () => {
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, accepted(), counters);
  dependencies.whatsappEnabled = false;
  assert.equal(await processPendingAppointmentNotifications(dependencies), 0);
  let saved = await storage.getAppointmentNotificationEvent(event.id);
  assert.equal(saved?.processingStartedAt, null); assert.equal(saved?.processingCompletedAt, null);
  assert.equal(saved?.whatsappAttemptedAt, null); assert.deepEqual(counters, { wa: 0, email: 0 });

  dependencies.whatsappEnabled = true;
  assert.equal(await processPendingAppointmentNotifications(dependencies), 1);
  saved = await storage.getAppointmentNotificationEvent(event.id);
  assert.equal(saved?.whatsappStatus, "accepted"); assert.ok(saved?.processingCompletedAt);
  assert.deepEqual(counters, { wa: 1, email: 0 });
});

test("disabled WhatsApp processes email-only events and preserves ambiguous attempts", async () => {
  const emailOnly = await fixture(false); const emailCounters = { wa: 0, email: 0 };
  const emailDeps = deps(emailOnly.storage, accepted(), emailCounters); emailDeps.whatsappEnabled = false;
  assert.equal(await processPendingAppointmentNotifications(emailDeps), 1);
  assert.deepEqual(emailCounters, { wa: 0, email: 1 });

  const interrupted = await fixture(); const [event] = await interrupted.storage.getAppointmentNotificationEvents(interrupted.appointment.id);
  await interrupted.storage.updateAppointmentNotificationEvent(event.id, { whatsappAttemptedAt: new Date(), processingStartedAt: new Date(0) });
  const interruptedCounters = { wa: 0, email: 0 }; const interruptedDeps = deps(interrupted.storage, accepted(), interruptedCounters);
  interruptedDeps.whatsappEnabled = false;
  assert.equal(await processPendingAppointmentNotifications(interruptedDeps, 1), 1);
  assert.deepEqual(interruptedCounters, { wa: 0, email: 0 });
  assert.equal((await interrupted.storage.getAppointmentNotificationEvent(event.id))?.whatsappStatus, "unknown");
});

test("Production policy sends email immediately when WhatsApp is disabled", async () => {
  const { storage, appointment } = await fixture(true);
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, accepted(), counters);
  dependencies.whatsappEnabled = false;
  dependencies.deferWhatsappWhenDisabled = false;
  assert.equal(await processPendingAppointmentNotifications(dependencies), 1);
  assert.deepEqual(counters, { wa: 0, email: 1 });
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  assert.equal(event.emailStatus, "sent");
});

test("a series snapshot cannot reinstate WhatsApp after withdrawal", async () => {
  const { storage, notificationEvent, series } = await recurringFixture(true);
  const [first] = await storage.getAppointmentSeriesAppointments(series.id);
  await storage.updateAppointmentWithNotification(first.id, { whatsappOptIn: false, whatsappOptInAt: null }, false);
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, accepted("wamid.must-not-send"), counters);
  dependencies.recurringWhatsappEnabled = true;
  assert.equal(await processAppointmentNotification(notificationEvent.id, dependencies), "none");
  assert.deepEqual(counters, { wa: 0, email: 0 });
  assert.equal((await storage.getAppointmentNotificationEvent(notificationEvent.id))?.errorCode, "STALE_EVENT");
});

test("recurring WhatsApp remains separately gated and can use Meta only after explicit activation", async () => {
  const gated = await recurringFixture(true);
  const gatedCounters = { wa: 0, email: 0 };
  const gatedDependencies = deps(gated.storage, accepted("wamid.must-not-send"), gatedCounters);
  gatedDependencies.recurringWhatsappEnabled = false;
  assert.equal(await processAppointmentNotification(gated.notificationEvent.id, gatedDependencies), "email");
  assert.deepEqual(gatedCounters, { wa: 0, email: 1 });
  assert.equal((await gated.storage.getAppointmentNotificationEvent(gated.notificationEvent.id))?.errorCode,
    "WHATSAPP_RECURRING_TEMPLATE_DISABLED");

  const { storage, notificationEvent } = await recurringFixture(true);
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, { ...accepted("wamid.recurring"), templateName: "appointment_recurring_confirmation_v1" }, counters);
  dependencies.recurringWhatsappEnabled = true;
  assert.equal(await processAppointmentNotification(notificationEvent.id, dependencies), "whatsapp");
  assert.deepEqual(counters, { wa: 1, email: 0 });
  const saved = await storage.getAppointmentNotificationEvent(notificationEvent.id);
  assert.equal(saved?.providerMessageId, "wamid.recurring");
  assert.equal(saved?.emailStatus, "not_needed");
});

test("an opt-in event deferred while disabled is discarded if it becomes stale before activation", async () => {
  const { storage, appointment } = await fixture(); const [confirmation] = await storage.getAppointmentNotificationEvents(appointment.id);
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, accepted("wamid.latest"), counters);
  dependencies.whatsappEnabled = false;
  assert.equal(await processPendingAppointmentNotifications(dependencies), 0);
  const rescheduled = await storage.rescheduleAppointment(appointment.id, 0, starts[1]); assert.ok(rescheduled);

  dependencies.whatsappEnabled = true;
  assert.equal(await processPendingAppointmentNotifications(dependencies), 2);
  assert.equal((await storage.getAppointmentNotificationEvent(confirmation.id))?.errorCode, "STALE_EVENT");
  assert.equal((await storage.getAppointmentNotificationEvent(rescheduled.notificationEvent.id))?.whatsappStatus, "accepted");
  assert.deepEqual(counters, { wa: 1, email: 0 });
});

test("all four appointment Meta payloads preserve exact body and button order", async () => {
  const previousFetch = globalThis.fetch; process.env.WHATSAPP_NOTIFICATIONS_ENABLED = "true"; process.env.MESSAGING_PROVIDER = "meta";
  const previousUpdatedTemplate = process.env.META_WHATSAPP_UPDATED_TEMPLATE;
  process.env.META_WHATSAPP_GRAPH_API_VERSION = "v25.0"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_ACCESS_TOKEN = "fake"; process.env.META_WHATSAPP_DEV_ALLOWLIST = "+351910000000";
  process.env.META_WHATSAPP_UPDATED_TEMPLATE = "appointment_updated_prod_v1";
  const bodies: any[] = []; globalThis.fetch = async (_url, init) => { bodies.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ messages: [{ id: `wamid.${bodies.length}` }] }), { status: 200 }); };
  try {
    for (const eventType of ["appointment_confirmation", "appointment_rescheduled", "appointment_updated", "appointment_cancelled"] as const) await sendMetaTemplate({
      recipient: "+351910000000", eventType, customerName: "1", locationName: "2", serviceName: "3", barberName: "4",
      startTime: new Date("2026-09-15T13:30:00.000Z"), timeZone: "Europe/Lisbon", address: "7", managementToken: token });
  } finally {
    globalThis.fetch = previousFetch;
    if (previousUpdatedTemplate === undefined) delete process.env.META_WHATSAPP_UPDATED_TEMPLATE;
    else process.env.META_WHATSAPP_UPDATED_TEMPLATE = previousUpdatedTemplate;
  }
  assert.deepEqual(bodies.map((body) => body.template.name), ["appointment_confirmation_v1", "appointment_rescheduled_v1", "appointment_updated_prod_v1", "appointment_cancelled_v1"]);
  assert.deepEqual(bodies.map((body) => body.template.language.code), ["pt_PT", "pt_PT", "pt_PT", "pt_PT"]);
  assert.deepEqual(bodies[0].template.components[0].parameters.map((p: any) => p.text),
    ["1", "2", "3", "4", "15 de setembro de 2026", "14:30h", "7"]);
  assert.deepEqual(bodies[1].template.components.slice(1).map((c: any) => [c.index, c.parameters[0].text]), [["0", token], ["1", token]]);
  assert.deepEqual(bodies[2].template.components[0].parameters.map((p: any) => p.text),
    ["1", "2", "3", "4", "15 de setembro de 2026", "14:30h", "7"]);
  assert.deepEqual(bodies[2].template.components.slice(1).map((c: any) => [c.index, c.parameters[0].text]), [["0", token], ["1", token]]);
  assert.deepEqual(bodies[3].template.components[0].parameters.map((p: any) => p.text),
    ["1", "2", "3", "15 de setembro de 2026", "14:30h"]);
  assert.equal(bodies[3].template.components.length, 1);
});

test("the Meta adapter separates explicit rejection from network and unreadable responses", async (t) => {
  const config = {
    WHATSAPP_NOTIFICATIONS_ENABLED: "true",
    MESSAGING_PROVIDER: "meta",
    META_WHATSAPP_GRAPH_API_VERSION: "v25.0",
    META_WHATSAPP_WABA_ID: "waba",
    META_WHATSAPP_PHONE_NUMBER_ID: "phone",
    META_WHATSAPP_ACCESS_TOKEN: "fake",
    META_WHATSAPP_DEV_ALLOWLIST: "+351910000000",
    META_WHATSAPP_CONFIRMATION_TEMPLATE: "appointment_confirmation_v1",
  };
  const previous = Object.entries(config).map(([name]) => [name, process.env[name]] as const);
  Object.assign(process.env, config);
  t.after(() => previous.forEach(([name, value]) => {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }));
  const send = () => sendMetaTemplate({
    recipient: "+351910000000", eventType: "appointment_confirmation", customerName: "Cliente QA",
    locationName: "Local QA", serviceName: "Serviço QA", barberName: "Profissional QA",
    startTime: starts[0], timeZone: "Europe/Lisbon", address: "Morada QA", managementToken: token,
  });
  let respond: () => Promise<Response> = async () => { throw new TypeError("fetch failed"); };
  t.mock.method(globalThis, "fetch", () => respond());
  assert.equal((await send()).outcome, "unknown");
  for (const [status, response, expected, providerStatus] of [
    [200, "{}", "unknown", "META_AMBIGUOUS"], [502, '{"error":{"code":2}}', "unknown", "META_AMBIGUOUS"],
    [429, '{"error":{"code":4}}', "unknown", "META_TRANSIENT"], [400, "unreadable", "unknown", "META_AMBIGUOUS"],
    [408, '{"error":{"code":131026}}', "unknown", "META_AMBIGUOUS"],
    [400, '{"error":{"code":131056}}', "unknown", "META_TRANSIENT"],
    [400, '{"error":{"code":131026,"is_transient":true}}', "unknown", "META_TRANSIENT"],
    [400, '{"error":{"code":132001}}', "failed", "META_CONFIGURATION"],
    [403, '{"error":{"code":131026}}', "failed", "META_CONFIGURATION"],
    [400, '{"error":{"code":131026}}', "failed", "META_DEFINITIVE"],
    [400, '{"error":{"code":999999}}', "unknown", "META_AMBIGUOUS"],
  ] as const) {
    respond = async (): Promise<Response> => new Response(response, { status });
    const result = await send();
    assert.equal(result.outcome, expected);
    assert.equal(result.responseStatus, status);
    assert.equal(result.providerStatus, providerStatus);
  }
});

test("Meta payloads preserve international country calling codes and reject invalid recipients", async () => {
  const recipients = [
    "+351912345678",
    "+34612345678",
    "+33612345678",
    "+447700900123",
    "+4915123456789",
    "+5511912345678",
  ];
  const previousFetch = globalThis.fetch;
  const previousAllowlist = process.env.META_WHATSAPP_DEV_ALLOWLIST;
  process.env.WHATSAPP_NOTIFICATIONS_ENABLED = "true";
  process.env.MESSAGING_PROVIDER = "meta";
  process.env.META_WHATSAPP_GRAPH_API_VERSION = "v25.0";
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  process.env.META_WHATSAPP_WABA_ID = "waba";
  process.env.META_WHATSAPP_ACCESS_TOKEN = "fake";
  process.env.META_WHATSAPP_DEV_ALLOWLIST = recipients.join(",");
  const bodies: any[] = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.international.${bodies.length}` }] }), { status: 200 });
  };

  try {
    for (const recipient of recipients) {
      const delivery = await sendMetaTemplate({
        recipient,
        eventType: "appointment_confirmation",
        customerName: "Cliente",
        locationName: "Estabelecimento",
        serviceName: "Serviço",
        barberName: "Profissional",
        startTime: new Date("2026-11-10T10:00:00.000Z"),
        timeZone: "Europe/Lisbon",
        address: "Morada",
        managementToken: token,
      });
      assert.equal(delivery.outcome, "accepted");
    }
    const invalid = await sendMetaTemplate({
      recipient: "+35191",
      eventType: "appointment_confirmation",
      customerName: "Cliente",
      locationName: "Estabelecimento",
      serviceName: "Serviço",
      barberName: "Profissional",
      startTime: new Date("2026-11-10T10:00:00.000Z"),
      timeZone: "Europe/Lisbon",
      address: "Morada",
      managementToken: token,
    });
    assert.equal(invalid.errorCode, "INVALID_RECIPIENT");
  } finally {
    globalThis.fetch = previousFetch;
    if (previousAllowlist === undefined) delete process.env.META_WHATSAPP_DEV_ALLOWLIST;
    else process.env.META_WHATSAPP_DEV_ALLOWLIST = previousAllowlist;
  }

  assert.deepEqual(bodies.map((body) => body.to), recipients.map((recipient) => recipient.slice(1)));
});

test("Development keeps existing defaults and appointment_updated requires explicit configuration", () => {
  const eventTypes = ["appointment_confirmation", "appointment_rescheduled", "appointment_updated", "appointment_cancelled",
    "appointment_recurring_confirmation"] as const;
  assert.deepEqual(eventTypes.map((eventType) => getMetaAppointmentTemplateName(eventType, {
    NODE_ENV: "production", APP_ENV: "development",
  })), ["appointment_confirmation_v1", "appointment_rescheduled_v1", null, "appointment_cancelled_v1",
    "appointment_recurring_confirmation_v1"]);

  const productionEnvironment = {
    NODE_ENV: "production", APP_ENV: "production",
    META_WHATSAPP_CONFIRMATION_TEMPLATE: "appointment_confirmation_prod_v1",
    META_WHATSAPP_RESCHEDULED_TEMPLATE: "appointment_rescheduled_prod_v2",
    META_WHATSAPP_UPDATED_TEMPLATE: "appointment_updated_prod_v1",
    META_WHATSAPP_CANCELLED_TEMPLATE: "appointment_cancelled_prod_v2",
    META_WHATSAPP_RECURRING_CONFIRMATION_TEMPLATE: "appointment_recurring_confirmation_prod_v1",
  };
  assert.deepEqual(eventTypes.map((eventType) => getMetaAppointmentTemplateName(eventType, productionEnvironment)),
    ["appointment_confirmation_prod_v1", "appointment_rescheduled_prod_v2", "appointment_updated_prod_v1", "appointment_cancelled_prod_v2",
      "appointment_recurring_confirmation_prod_v1"]);
  assert.equal(getMetaAppointmentTemplateName("appointment_confirmation", {
    NODE_ENV: "production", APP_ENV: "production",
  }), null);
});

test("disabled WhatsApp or messaging provider none never calls Meta with configured template names", async () => {
  const environmentNames = ["WHATSAPP_NOTIFICATIONS_ENABLED", "MESSAGING_PROVIDER",
    "META_WHATSAPP_CONFIRMATION_TEMPLATE"] as const;
  const previousEnvironment = Object.fromEntries(environmentNames.map((name) => [name, process.env[name]]));
  const previousFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response(null, { status: 500 }); };
  const params = { recipient: "+351910000000", eventType: "appointment_confirmation" as const,
    customerName: "Cliente", locationName: "Loja", serviceName: "Corte", barberName: "Barbeiro",
    startTime: new Date("2026-09-15T13:30:00.000Z"), timeZone: "Europe/Lisbon", managementToken: token };
  try {
    process.env.META_WHATSAPP_CONFIRMATION_TEMPLATE = "configured_template";
    process.env.WHATSAPP_NOTIFICATIONS_ENABLED = "false";
    process.env.MESSAGING_PROVIDER = "meta";
    assert.equal((await sendMetaTemplate(params)).errorCode, "META_NOT_CONFIGURED");
    process.env.WHATSAPP_NOTIFICATIONS_ENABLED = "true";
    process.env.MESSAGING_PROVIDER = "none";
    assert.equal((await sendMetaTemplate(params)).errorCode, "META_NOT_CONFIGURED");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = previousFetch;
    for (const name of environmentNames) {
      const value = previousEnvironment[name];
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("future recurring Meta payload uses ordered first/last PT-PT dates, eleven parameters, and no buttons", async () => {
  const params = buildMetaRecurringTemplateParams({ schemaVersion: 1, seriesId: "series-meta",
    customerName: "Cliente", customerEmail: "c@example.com", customerPhone: "+351910000000", whatsappOptIn: false,
    location: { id: 1, name: "Lisboa", address: "Rua 1", timezone: "Europe/Lisbon" },
    service: { id: 1, name: "Corte" }, barber: { id: 1, name: "João" },
    recurrence: { intervalWeeks: 1, durationMonths: 1, occurrenceCount: 4 },
    occurrences: [3, 1, 0, 2].map((occurrenceIndex) => ({ appointmentId: occurrenceIndex + 1, occurrenceIndex,
      startTime: new Date(Date.UTC(2026, 8, 15 + occurrenceIndex * 7, 13, 30)).toISOString() })) });
  const components = buildMetaAppointmentTemplateComponents(params);
  assert.deepEqual(components[0].parameters.map((parameter) => parameter.text), [
    "Cliente", "Lisboa", "Corte", "João", "Semanal",
    "15 de setembro de 2026", "14:30h", "6 de outubro de 2026", "14:30h", "4", "Rua 1",
  ]);
  assert.equal(components.length, 1);
  assert.equal(formatMetaTemplateDate(params.startTime, params.timeZone), "15 de setembro de 2026");
  assert.equal(formatMetaTemplateDate(params.lastStartTime!, params.timeZone), "6 de outubro de 2026");
  const delivery = await sendMetaTemplate(params);
  assert.equal(delivery.errorCode, "META_RECURRING_TEMPLATE_DISABLED");
});

test("legacy WhatsApp messages also append h to PT-PT times", () => {
  const common = { customerName: "Cliente", barberName: "João", serviceName: "Corte",
    startTime: new Date("2026-09-15T08:30:00.000Z"), cancelUrl: "https://example.com/cancel" };
  assert.match(buildBookingConfirmationMessage(common), /09:30h/);
  assert.match(buildBookingCancellationMessage(common), /09:30h/);
});

test("email and legacy WhatsApp builders resolve Barber and Beauty communication copy", () => {
  const commonEmail = {
    customerName: "Cliente",
    barberName: "Ana",
    serviceName: "Tratamento",
    startTime: new Date("2026-09-15T08:30:00.000Z"),
    cancelToken: token,
    durationMinutes: 45,
    locationName: "Espaço Aurora",
    locationAddress: "Rua Central 1",
    locationTimeZone: "Europe/Lisbon",
  };
  const recurring = {
    ...commonEmail,
    customerEmail: "cliente@example.test",
    intervalWeeks: 2,
    durationMonths: 2,
    occurrences: starts,
  };

  const barberEmails = [
    buildBookingConfirmationEmail(commonEmail, barberBusinessCopy.communications),
    buildBookingRescheduledEmail(commonEmail, barberBusinessCopy.communications),
    buildBookingUpdatedEmail(commonEmail, barberBusinessCopy.communications),
    buildRecurringBookingEmail(recurring, barberBusinessCopy.communications),
  ];
  const beautyEmails = [
    buildBookingConfirmationEmail(commonEmail, beautyBusinessCopy.communications),
    buildBookingRescheduledEmail(commonEmail, beautyBusinessCopy.communications),
    buildBookingUpdatedEmail(commonEmail, beautyBusinessCopy.communications),
    buildRecurringBookingEmail(recurring, beautyBusinessCopy.communications),
    buildBookingCancellationEmail({ ...commonEmail, lateCancellation: true }),
  ];

  for (const content of barberEmails) assert.match(content.html, /<strong>Barbeiro:<\/strong> Ana/);
  for (const content of beautyEmails.slice(0, 4)) assert.match(content.html, /<strong>Profissional:<\/strong> Ana/);
  assert.match(barberEmails[3].html, /contacte a barbearia/);
  assert.match(beautyEmails[3].html, /contacte o estabelecimento/);
  assert.doesNotMatch(
    beautyEmails.map((content) => `${content.subject}\n${content.html}`).join("\n"),
    /Baptista|Powerhouse|barbeiro|barbeiros|barbearia/i,
  );

  const legacyParams = { customerName: "Cliente", barberName: "Ana", serviceName: "Tratamento",
    startTime: commonEmail.startTime, cancelUrl: "https://example.test/cancel" };
  const barberWhatsApp = buildBookingConfirmationMessage(
    legacyParams,
    barberBusinessCopy.communications,
    "Barber Studio",
  );
  const beautyWhatsApp = buildBookingConfirmationMessage(
    legacyParams,
    beautyBusinessCopy.communications,
    "Espaço Aurora",
  );
  const beautyCancellation = buildBookingCancellationMessage(
    legacyParams,
    beautyBusinessCopy.communications,
    "Espaço Aurora",
  );
  const barberInbound = buildMetaInboundAutoReplyMessage(
    barberBusinessCopy.communications,
    "Barber Studio",
  );
  const beautyInbound = buildMetaInboundAutoReplyMessage(
    beautyBusinessCopy.communications,
    "Espaço Aurora",
  );

  assert.match(barberWhatsApp, /Barbeiro: Ana/);
  assert.match(barberInbound, /contacte diretamente a barbearia/);
  assert.match(beautyWhatsApp, /Profissional: Ana/);
  assert.match(beautyInbound, /contacte diretamente o estabelecimento/);
  assert.doesNotMatch(
    [beautyWhatsApp, beautyCancellation, beautyInbound].join("\n"),
    /Baptista|Powerhouse|barbeiro|barbeiros|barbearia/i,
  );

  assert.deepEqual(
    getAppointmentNotificationFallbacks(barberBusinessCopy.communications, {}),
    { professionalName: "Barbeiro indisponível", locationName: "Barbearia",
      locationAddress: "", locationTimeZone: "Europe/Lisbon" },
  );
  assert.deepEqual(
    getAppointmentNotificationFallbacks(beautyBusinessCopy.communications, {}),
    { professionalName: "Profissional indisponível", locationName: "Estabelecimento",
      locationAddress: "", locationTimeZone: "Europe/Lisbon" },
  );
});

test("recurring email keeps the established layout and complete ordered occurrence list", () => {
  const content = buildRecurringBookingEmail({ customerName: "Cliente", customerEmail: "c@example.com",
    locationName: "Loja", locationAddress: "Rua 1", locationTimeZone: "Europe/Lisbon",
    serviceName: "Corte", barberName: "João", intervalWeeks: 2, durationMonths: 3,
    occurrences: [starts[2], starts[0], starts[1]] });
  assert.match(content.subject, /Confirmação de marcações recorrentes - Loja/);
  for (const label of ["Cliente:", "Localização:", "Serviço:", "Barbeiro:", "Periodicidade:",
    "Duração configurada:", "Primeira marcação:", "Total:", "Morada:", "Datas da série"]) assert.match(content.html, new RegExp(label));
  assert.match(content.html, /Cada marcação desta série é gerida individualmente/);
  assert.match(content.html, /10:00h/);
  assert.ok(content.html.indexOf("segunda-feira") < content.html.indexOf("terça-feira"));
  assert.doesNotMatch(content.html, /Reagendar|Cancelar/);
});

test("webhook challenge and signatures validate without exposing secrets", () => {
  process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = "verify-secret"; process.env.META_WHATSAPP_APP_SECRET = "app-secret";
  assert.equal(verifyMetaWebhookChallenge({ "hub.mode": "subscribe", "hub.verify_token": "verify-secret", "hub.challenge": "123" }), "123");
  assert.equal(verifyMetaWebhookChallenge({ "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "123" }), null);
  const raw = Buffer.from('{"test":true}'); const signature = `sha256=${createHmac("sha256", "app-secret").update(raw).digest("hex")}`;
  assert.equal(verifyMetaWebhookSignature(raw, signature), true); assert.equal(verifyMetaWebhookSignature(raw, undefined), false);
  assert.equal(verifyMetaWebhookSignature(raw, "sha256=bad"), false);
});

function webhook(wamid: string, statuses: Array<{ status: string; timestamp: string; errors?: unknown[] }>, waba = "waba", phone = "phone") {
  return { object: "whatsapp_business_account", entry: [{ id: waba, changes: [{ field: "messages", value: {
    metadata: { phone_number_id: phone }, statuses: statuses.map((status) => ({ id: wamid, recipient_id: "351", ...status })) } }] }] };
}

function inboundWebhook(
  id: string,
  type: string,
  from = "351910000000",
  waba = "waba",
  phone = "phone",
  displayPhone = "+351 210 000 000",
) {
  return { object: "whatsapp_business_account", entry: [{ id: waba, changes: [{ field: "messages", value: {
    metadata: { phone_number_id: phone, display_phone_number: displayPhone },
    messages: [{ id, from, timestamp: "1893456000", type, text: { body: "conteudo que nao deve ser guardado" } }],
  } }] }] };
}

const acceptedTextReply = async () => ({ outcome: "accepted" as const, provider: "meta" as const,
  providerMessageId: "wamid.auto.reply", providerStatus: "META_ACCEPTED", responseStatus: 200, errorCode: null });

test("inbound user message types trigger one auto-reply while reactions and technical events are ignored", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  process.env.META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED = "true";
  for (const type of ["text", "image", "audio", "video", "document", "sticker", "contacts", "location"] as const) {
    const storage = new MemoryStorage(); let replies = 0;
    await recordMetaWebhookStatuses(inboundWebhook(`wamid.inbound.${type}`, type), storage, undefined,
      async () => { replies += 1; return acceptedTextReply(); });
    assert.equal(replies, 1, type);
    const [receipt] = await storage.getMetaWebhookReceipts(`wamid.inbound.${type}`);
    assert.equal(receipt.status, `inbound_auto_reply_sent:${type}`);
    assert.doesNotMatch(receipt.payloadSummary || "", /conteudo/);
    assert.doesNotMatch(receipt.payloadSummary || "", /351910000000/);
  }

  for (const type of ["reaction", "system", "unsupported"] as const) {
    const storage = new MemoryStorage(); let replies = 0;
    await recordMetaWebhookStatuses(inboundWebhook(`wamid.ignored.${type}`, type), storage, undefined,
      async () => { replies += 1; return acceptedTextReply(); });
    assert.equal(replies, 0, type);
  }
});

test("duplicate, concurrent and repeated inbound messages are limited to one auto-reply per number in 24 hours", async (context) => {
  const initialNow = new Date("2035-01-15T12:00:00.000Z");
  context.mock.timers.enable({ apis: ["Date"], now: initialNow });
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  process.env.META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED = "true";
  const storage = new MemoryStorage(); let replies = 0;
  const sender = async () => { replies += 1; return acceptedTextReply(); };
  const now = new Date();
  const first = inboundWebhook("wamid.inbound.first", "text");
  await Promise.all([
    recordMetaWebhookStatuses(first, storage, undefined, sender, now),
    recordMetaWebhookStatuses(first, storage, undefined, sender, now),
  ]);
  await recordMetaWebhookStatuses(inboundWebhook("wamid.inbound.second", "image"), storage, undefined, sender, now);
  assert.equal(replies, 1);

  context.mock.timers.setTime(now.getTime() + 24 * 60 * 60 * 1000 + 1);
  await recordMetaWebhookStatuses(inboundWebhook("wamid.inbound.after-window", "audio"), storage, undefined,
    sender, new Date());
  assert.equal(replies, 2);

  const concurrentStorage = new MemoryStorage(); let concurrentReplies = 0;
  const concurrentSender = async () => { concurrentReplies += 1; return acceptedTextReply(); };
  await Promise.all([
    recordMetaWebhookStatuses(inboundWebhook("wamid.concurrent.one", "text"), concurrentStorage, undefined, concurrentSender, now),
    recordMetaWebhookStatuses(inboundWebhook("wamid.concurrent.two", "image"), concurrentStorage, undefined, concurrentSender, now),
  ]);
  assert.equal(concurrentReplies, 1);
});

test("an unknown Meta outcome is not retried by a later inbound message inside the 24-hour window", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  process.env.META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED = "true";
  const storage = new MemoryStorage(); let replies = 0;
  const unknownReply = async () => { replies += 1; return { outcome: "unknown" as const, provider: "meta" as const,
    providerMessageId: null, providerStatus: "META_TIMEOUT", responseStatus: null, errorCode: "META_TIMEOUT" }; };
  await recordMetaWebhookStatuses(inboundWebhook("wamid.unknown.first", "text"), storage, undefined, unknownReply);
  await recordMetaWebhookStatuses(inboundWebhook("wamid.unknown.second", "text"), storage, undefined, unknownReply);
  assert.equal(replies, 1);
  assert.equal((await storage.getMetaWebhookReceipts("wamid.unknown.first"))[0].status,
    "inbound_auto_reply_unknown:text");
});

test("status webhooks, own-number messages and a disabled inbound flag never auto-reply", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  let replies = 0; const storage = new MemoryStorage();
  const sender = async () => { replies += 1; return acceptedTextReply(); };
  process.env.META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED = "true";
  for (const status of ["sent", "delivered", "read", "failed"] as const) {
    await recordMetaWebhookStatuses(webhook(`wamid.status.${status}`, [{ status, timestamp: "400" }]), storage,
      async () => undefined, sender);
  }
  await recordMetaWebhookStatuses(inboundWebhook("wamid.own", "text", "351210000000"), storage, undefined, sender);
  process.env.META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED = "false";
  assert.equal(isMetaInboundAutoReplyEnabled(), false);
  await recordMetaWebhookStatuses(inboundWebhook("wamid.disabled", "text"), storage, undefined, sender);
  assert.equal(replies, 0);
});

test("inbound account/phone mismatches are rejected and send failure never breaks webhook handling", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  process.env.META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED = "true";
  await assert.rejects(recordMetaWebhookStatuses(inboundWebhook("x", "text", undefined, "wrong"), new MemoryStorage()), /ACCOUNT_MISMATCH/);
  await assert.rejects(recordMetaWebhookStatuses(inboundWebhook("x", "text", undefined, "waba", "wrong"), new MemoryStorage()), /PHONE_MISMATCH/);
  const storage = new MemoryStorage();
  await assert.doesNotReject(recordMetaWebhookStatuses(inboundWebhook("wamid.send.failure", "document"), storage,
    undefined, async () => { throw new Error("simulated provider failure"); }));
  const [receipt] = await storage.getMetaWebhookReceipts("wamid.send.failure");
  assert.equal(receipt.status, "inbound_auto_reply_failed:document");
  assert.equal(receipt.errorCode, "META_UNEXPECTED_ERROR");
});

test("Meta inbound sender uses a free-form text payload, obeys DEV allowlist and stores no inbound content", async () => {
  const names = ["WHATSAPP_NOTIFICATIONS_ENABLED", "MESSAGING_PROVIDER", "META_WHATSAPP_GRAPH_API_VERSION",
    "META_WHATSAPP_PHONE_NUMBER_ID", "META_WHATSAPP_WABA_ID", "META_WHATSAPP_ACCESS_TOKEN",
    "META_WHATSAPP_DEV_ALLOWLIST", "META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED"] as const;
  const previousEnvironment = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const previousFetch = globalThis.fetch; const bodies: any[] = [];
  Object.assign(process.env, { WHATSAPP_NOTIFICATIONS_ENABLED: "true", MESSAGING_PROVIDER: "meta",
    META_WHATSAPP_GRAPH_API_VERSION: "v25.0", META_WHATSAPP_PHONE_NUMBER_ID: "phone",
    META_WHATSAPP_WABA_ID: "waba", META_WHATSAPP_ACCESS_TOKEN: "fake",
    META_WHATSAPP_DEV_ALLOWLIST: "+351910000000", META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "true" });
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ messages: [{ id: "wamid.freeform" }] }), { status: 200 });
  };
  try {
    assert.equal((await sendMetaInboundAutoReply("+351910000000")).outcome, "accepted");
    assert.equal((await sendMetaInboundAutoReply("+351919999999")).errorCode, "DEV_ALLOWLIST_BLOCKED");
    process.env.WHATSAPP_NOTIFICATIONS_ENABLED = "false";
    assert.equal((await sendMetaInboundAutoReply("+351910000000")).errorCode, "META_NOT_CONFIGURED");
    process.env.WHATSAPP_NOTIFICATIONS_ENABLED = "true";
    process.env.MESSAGING_PROVIDER = "none";
    assert.equal((await sendMetaInboundAutoReply("+351910000000")).errorCode, "META_NOT_CONFIGURED");
    process.env.MESSAGING_PROVIDER = "meta";
    process.env.META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED = "false";
    assert.equal((await sendMetaInboundAutoReply("+351910000000")).errorCode, "META_INBOUND_AUTO_REPLY_DISABLED");
  } finally {
    globalThis.fetch = previousFetch;
    for (const name of names) {
      const value = previousEnvironment[name];
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].type, "text");
  assert.equal(bodies[0].text.preview_url, false);
  assert.equal(bodies[0].text.body, buildMetaInboundAutoReplyMessage());
  assert.equal(bodies[0].template, undefined);
});

function lateFallbackHandler(dependencies: AppointmentNotificationDependencies) {
  return (eventId: number) => processMetaLateFailureEmailFallback(eventId, dependencies);
}

test("transient, unclassified and configuration failures never start a fallback", async () => {
  for (const [providerStatus, errorCode, outcome] of [
    ["META_TRANSIENT", "META_ERROR_131056", "unknown"],
    ["META_AMBIGUOUS", "META_RESPONSE_UNKNOWN", "unknown"],
    ["META_CONFIGURATION", "META_ERROR_131026", "failed"],
    ["META_CONFIGURATION", "META_ERROR_132001", "failed"],
    ["META_ERROR_131016", "META_ERROR_131016", "failed"], // Pre-upgrade state.
  ] as const) {
    const { storage, appointment } = await fixture();
    const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
    const counters = { wa: 0, email: 0 };
    const dependencies = deps(storage, { ...failed, providerStatus, errorCode, outcome }, counters);
    assert.equal(await processAppointmentNotification(event.id, dependencies), "none");
    const saved = await storage.getAppointmentNotificationEvent(event.id);
    assert.equal(saved?.whatsappStatus, outcome);
    assert.equal(saved?.errorCode, errorCode);
    assert.deepEqual(counters, { wa: 1, email: 0 });
  }
});

test("failed Meta receipts preserve transient evidence and wait for an explicitly definitive receipt", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const wamid = "wamid.transient-then-definitive";
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, accepted(wamid), counters);
  await processAppointmentNotification(event.id, dependencies);
  for (const [timestamp, errors] of [["100", []], ["200", [{ code: 131016 }]], ["300", [{ code: 132001 }]]] as const) {
    await recordMetaWebhookStatuses(webhook(wamid, [{ status: "failed", timestamp, errors: [...errors] }]),
      storage, lateFallbackHandler(dependencies));
  }
  assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.whatsappStatus, "failed");
  assert.deepEqual(counters, { wa: 1, email: 0 });
  const last = webhook(wamid, [{ status: "failed", timestamp: "400", errors: [{ code: 131026 }] }]);
  await recordMetaWebhookStatuses(last, storage, lateFallbackHandler(dependencies));
  await recordMetaWebhookStatuses(last, storage, lateFallbackHandler(dependencies));
  assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.errorCode, "META_ERROR_131026");
  assert.equal((await storage.getMetaWebhookReceipts(wamid)).length, 4);
  assert.deepEqual(counters, { wa: 1, email: 1 });
});

test("an early webhook batch with both failure and delivery is reconciled after the send response", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, appointment } = await fixture();
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, accepted("wamid.early"), counters);
  const send = dependencies.sendWhatsApp;
  dependencies.sendWhatsApp = async (params) => {
    const receiptBatch = webhook("wamid.early", [
      { status: "failed", timestamp: "100", errors: [{ code: 131026 }] },
      { status: "delivered", timestamp: "200" },
    ]);
    assert.deepEqual(await recordMetaWebhookStatuses(receiptBatch, storage, lateFallbackHandler(dependencies)),
      { recorded: 2, duplicates: 0, orphans: 2 });
    return send(params);
  };
  assert.equal(await processAppointmentNotification(event.id, dependencies), "whatsapp");
  assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.whatsappStatus, "delivered");
  assert.ok((await storage.getMetaWebhookReceipts("wamid.early")).every((receipt) => receipt.notificationEventId === event.id));
  assert.deepEqual(counters, { wa: 1, email: 0 });
});

for (const action of ["reschedule", "cancel", "contact"] as const) {
  test(`late definitive failure remains auditable after ${action} without contacting the obsolete revision`, async () => {
    process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
    const { storage, appointment } = await fixture();
    const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
    const counters = { wa: 0, email: 0 };
    const wamid = `wamid.updated-while-waiting.${action}`;
    const dependencies = deps(storage, accepted(wamid), counters);
    await processAppointmentNotification(event.id, dependencies);
    if (action === "reschedule") assert.ok(await storage.rescheduleAppointment(appointment.id, appointment.rescheduleRevision, starts[1]));
    if (action === "cancel") assert.ok(await storage.cancelAppointment(appointment.id, "booked", "cancelled"));
    if (action === "contact") assert.ok(await storage.updateAppointmentWithNotification(appointment.id, {
      customerEmail: "new@example.test", customerPhone: "+351910000001",
    }, true));
    await recordMetaWebhookStatuses(webhook(wamid, [{ status: "failed", timestamp: "100", errors: [{ code: 131026 }] }]),
      storage, lateFallbackHandler(dependencies));
    const saved = await storage.getAppointmentNotificationEvent(event.id);
    assert.equal(saved?.whatsappStatus, "failed");
    assert.equal(saved.emailErrorCode, "STALE_EVENT");
    assert.deepEqual(counters, { wa: 1, email: 0 });
  });
}

test("a positive receipt saved after the email reservation cancels the unsent fallback", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, appointment } = await fixture();
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const wamid = "wamid.late-positive";
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, accepted(wamid), counters);
  await processAppointmentNotification(event.id, dependencies);
  const claim = storage.claimAppointmentNotificationEmail.bind(storage);
  storage.claimAppointmentNotificationEmail = async (id, skipReason) => {
    const reserved = await claim(id, skipReason);
    await recordMetaWebhookStatuses(webhook(wamid, [{ status: "delivered", timestamp: "300" }]),
      storage, lateFallbackHandler(dependencies));
    return reserved;
  };
  await recordMetaWebhookStatuses(webhook(wamid, [{ status: "failed", timestamp: "100", errors: [{ code: 131026 }] }]),
    storage, lateFallbackHandler(dependencies));
  const saved = await storage.getAppointmentNotificationEvent(event.id);
  assert.equal(saved?.whatsappStatus, "delivered");
  assert.equal(saved.emailErrorCode, "WHATSAPP_DELIVERED");
  assert.deepEqual(counters, { wa: 1, email: 0 });
});

test("an interrupted email reservation is never resubmitted by a restarted worker or webhook", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, appointment } = await fixture();
  const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const wamid = "wamid.interrupted-email";
  const counters = { wa: 0, email: 0 };
  const dependencies = deps(storage, accepted(wamid), counters);
  await processAppointmentNotification(event.id, dependencies);
  const payload = webhook(wamid, [{ status: "failed", timestamp: "100", errors: [{ code: 131026 }] }]);
  await recordMetaWebhookStatuses(payload, storage, async () => {
    assert.ok(await storage.claimAppointmentNotificationEmail(event.id));
  });
  await storage.updateAppointmentNotificationEvent(event.id, { processingStartedAt: new Date(0), processingCompletedAt: null });
  await Promise.all([processPendingAppointmentNotifications(dependencies),
    recordMetaWebhookStatuses(payload, storage, lateFallbackHandler(dependencies))]);
  assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.emailStatus, "sending");
  assert.deepEqual(counters, { wa: 1, email: 0 });
});

test("definitive failed webhook sends one email and a later read corrects the WhatsApp state", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  await storage.updateAppointmentNotificationEvent(event.id, { providerMessageId: "wamid.late", whatsappStatus: "accepted" });
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, accepted(), counters);
  const payload = webhook("wamid.late", [{ status: "failed", timestamp: "400", errors: [{ code: 131026 }] }]);
  await recordMetaWebhookStatuses(payload, storage, lateFallbackHandler(dependencies));
  await recordMetaWebhookStatuses(webhook("wamid.late", [{ status: "read", timestamp: "500" }]), storage,
    lateFallbackHandler(dependencies));
  const saved = await storage.getAppointmentNotificationEvent(event.id);
  assert.equal(counters.email, 1); assert.equal(saved?.emailStatus, "sent"); assert.equal(saved?.whatsappStatus, "read");
  assert.equal(saved.errorCode, null);
  assert.ok(saved.failedAt, "the failed receipt remains auditable after delivery");
  assert.ok(saved?.webhookFallbackClaimedAt);
  assert.equal((await storage.getAppointment(appointment.id))?.status, "booked");
});

test("accepted appointment_updated followed by failed webhook uses the updated email once", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, appointment } = await fixture(true, "client@example.com", false);
  await storage.createBarber({ name: "Updated barber", specialty: "Cuts", isVisible: true });
  const result = await storage.updateAppointmentWithNotification(appointment.id, { barberId: 2 }, true);
  assert.ok(result?.notificationEvent);
  await storage.updateAppointmentNotificationEvent(result.notificationEvent.id, {
    providerMessageId: "wamid.updated.late", whatsappStatus: "accepted",
  });
  let updatedEmails = 0;
  const dependencies = deps(storage, accepted());
  dependencies.sendUpdatedEmail = async () => {
    updatedEmails += 1;
    return { sent: true, providerMessageId: "email.updated.late", errorCode: null };
  };
  const payload = webhook("wamid.updated.late", [{ status: "failed", timestamp: "400", errors: [{ code: 131026 }] }]);
  await recordMetaWebhookStatuses(payload, storage, lateFallbackHandler(dependencies));
  await recordMetaWebhookStatuses(payload, storage, lateFallbackHandler(dependencies));
  assert.equal(updatedEmails, 1);
  assert.equal((await storage.getAppointmentNotificationEvent(result.notificationEvent.id))?.emailStatus, "sent");
});

test("duplicate and concurrent failed webhooks claim and send only one late fallback email", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  for (const concurrent of [false, true]) {
    const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
    const wamid = `wamid.duplicate.${concurrent}`;
    await storage.updateAppointmentNotificationEvent(event.id, { providerMessageId: wamid, whatsappStatus: "accepted" });
    const counters = { wa: 0, email: 0 }; const handler = lateFallbackHandler(deps(storage, accepted(), counters));
    const payload = webhook(wamid, [{ status: "failed", timestamp: "400", errors: [{ code: 131026 }] }]);
    if (concurrent) await Promise.all([recordMetaWebhookStatuses(payload, storage, handler), recordMetaWebhookStatuses(payload, storage, handler)]);
    else { await recordMetaWebhookStatuses(payload, storage, handler); await recordMetaWebhookStatuses(payload, storage, handler); }
    assert.equal(counters.email, 1);
  }
});

test("delivered and read webhooks never send late fallback email", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  for (const status of ["delivered", "read"] as const) {
    const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
    const wamid = `wamid.${status}`;
    await storage.updateAppointmentNotificationEvent(event.id, { providerMessageId: wamid, whatsappStatus: "accepted" });
    const counters = { wa: 0, email: 0 };
    await recordMetaWebhookStatuses(webhook(wamid, [{ status, timestamp: "400" }]), storage,
      lateFallbackHandler(deps(storage, accepted(), counters)));
    assert.equal(counters.email, 0); assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.whatsappStatus, status);
  }
});

test("late failed webhook safely skips missing, already-sent and stale email fallbacks", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  for (const scenario of ["missing", "sent", "stale"] as const) {
    const { storage, appointment } = await fixture(true, scenario === "missing" ? null : "client@example.com");
    const [event] = await storage.getAppointmentNotificationEvents(appointment.id); const wamid = `wamid.skip.${scenario}`;
    await storage.updateAppointmentNotificationEvent(event.id, {
      providerMessageId: wamid, whatsappStatus: "accepted", ...(scenario === "sent" ? { emailStatus: "sent", emailSentAt: new Date() } : {}),
    });
    if (scenario === "stale") await storage.rescheduleAppointment(appointment.id, 0, starts[1]);
    const counters = { wa: 0, email: 0 };
    const payload = webhook(wamid, [{ status: "failed", timestamp: "400", errors: [{ code: 131026 }] }]);
    const handler = lateFallbackHandler(deps(storage, accepted(), counters));
    await recordMetaWebhookStatuses(payload, storage, handler); await recordMetaWebhookStatuses(payload, storage, handler);
    assert.equal(counters.email, 0);
    const saved = await storage.getAppointmentNotificationEvent(event.id);
    assert.equal(saved?.emailStatus, scenario === "sent" ? "sent" : "skipped");
    if (scenario === "missing") assert.equal(saved?.emailErrorCode, "EMAIL_MISSING");
    if (scenario === "stale") assert.equal(saved?.emailErrorCode, "STALE_EVENT");
  }
});

test("accepted recurring Meta message uses one late fallback email and remains idempotent", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, notificationEvent } = await recurringFixture(true);
  await storage.updateAppointmentNotificationEvent(notificationEvent.id, { providerMessageId: "wamid.recurring.late", whatsappStatus: "accepted" });
  const counters = { wa: 0, email: 0 }; const dependencies = deps(storage, accepted(), counters);
  const payload = webhook("wamid.recurring.late", [{ status: "failed", timestamp: "400", errors: [{ code: 131026 }] }]);
  await recordMetaWebhookStatuses(payload, storage, lateFallbackHandler(dependencies));
  await recordMetaWebhookStatuses(payload, storage, lateFallbackHandler(dependencies));
  assert.equal(counters.email, 1); assert.equal((await storage.getAppointmentNotificationEvent(notificationEvent.id))?.emailStatus, "sent");
});

test("webhook preserves read when an out-of-order failed receipt arrives", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  await storage.updateAppointmentNotificationEvent(event.id, { providerMessageId: "wamid.webhook", whatsappStatus: "accepted" });
  const batch = webhook("wamid.webhook", [{ status: "delivered", timestamp: "200" }, { status: "sent", timestamp: "100" }, { status: "read", timestamp: "300" }]);
  assert.deepEqual(await recordMetaWebhookStatuses(batch, storage), { recorded: 3, duplicates: 0, orphans: 0 });
  assert.deepEqual(await recordMetaWebhookStatuses(batch, storage), { recorded: 0, duplicates: 3, orphans: 0 });
  await recordMetaWebhookStatuses(webhook("wamid.webhook", [{ status: "failed", timestamp: "400", errors: [{ code: 131000 }] }]), storage);
  const saved = await storage.getAppointmentNotificationEvent(event.id);
  assert.equal(saved?.whatsappStatus, "read"); assert.equal(saved?.emailStatus, "not_needed"); assert.equal(saved?.webhookFallbackClaimedAt, null);
});

test("webhook persists sent, delivered and read progression individually", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  await storage.updateAppointmentNotificationEvent(event.id, { providerMessageId: "wamid.progress", whatsappStatus: "accepted" });
  for (const [status, timestamp] of [["sent", "100"], ["delivered", "200"], ["read", "300"]] as const) {
    await recordMetaWebhookStatuses(webhook("wamid.progress", [{ status, timestamp }]), storage);
    assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.whatsappStatus, status);
  }
});

test("failed webhook is persisted and orphan receipt can later be reconciled", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone";
  const { storage, appointment } = await fixture(); const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
  const payload = webhook("wamid.orphan", [{ status: "failed", timestamp: "500", errors: [{ code: 131014 }] }]);
  assert.deepEqual(await recordMetaWebhookStatuses(payload, storage), { recorded: 1, duplicates: 0, orphans: 1 });
  await storage.updateAppointmentNotificationEvent(event.id, { providerMessageId: "wamid.orphan", whatsappStatus: "accepted" });
  // A redelivery (which Meta may perform) reconciles even though the receipt is duplicate.
  assert.deepEqual(await recordMetaWebhookStatuses(payload, storage), { recorded: 0, duplicates: 1, orphans: 0 });
  assert.equal((await storage.getAppointmentNotificationEvent(event.id))?.whatsappStatus, "failed");
  assert.equal((await storage.getMetaWebhookReceipts("wamid.orphan"))[0].notificationEventId, event.id);
});

test("webhook rejects unexpected WABA and Phone Number ID", async () => {
  process.env.META_WHATSAPP_WABA_ID = "waba"; process.env.META_WHATSAPP_PHONE_NUMBER_ID = "phone"; const storage = new MemoryStorage();
  await assert.rejects(recordMetaWebhookStatuses(webhook("x", [], "wrong", "phone"), storage), /ACCOUNT_MISMATCH/);
  await assert.rejects(recordMetaWebhookStatuses(webhook("x", [], "waba", "wrong"), storage), /PHONE_MISMATCH/);
});

test("runtime vertical selects neutral email and inbound fallbacks without client hardcodes", () => {
  const script = `Promise.all([import('./server/email.ts'),import('./server/whatsapp.ts')]).then(([email, whatsapp]) => {
    const content = email.buildBookingConfirmationEmail({ customerName:'Cliente', barberName:'Ana',
      serviceName:'Serviço', startTime:new Date('2030-01-01T10:00:00Z'), cancelToken:'${token}' });
    console.log(JSON.stringify({ subject: content.subject, html: content.html,
      inbound: whatsapp.buildMetaInboundAutoReplyMessage() }));
  })`;
  const evaluateVertical = (vertical: "barber" | "beauty") => JSON.parse(execFileSync(
    process.execPath,
    ["--import", "tsx", "--eval", script],
    { cwd: process.cwd(), env: { ...process.env, NODE_ENV: "test", APP_ENV: "development",
      USE_MEMORY_STORAGE: "true", BUSINESS_VERTICAL: vertical, SHOP_NAME: "", SHOP_ADDRESS: "" }, encoding: "utf8" },
  ).trim()) as { subject: string; html: string; inbound: string };

  const barber = evaluateVertical("barber");
  const beauty = evaluateVertical("beauty");
  assert.match(barber.subject, /Barbearia/);
  assert.match(barber.html, /Barbeiro:/);
  assert.match(barber.inbound, /mensagem automática da Barbearia/);
  assert.match(beauty.subject, /Beauty Studio/);
  assert.match(beauty.html, /Profissional:/);
  assert.match(beauty.inbound, /mensagem automática de Beauty Studio/);
  assert.doesNotMatch(
    `${beauty.subject}\n${beauty.html}\n${beauty.inbound}`,
    /Baptista|Powerhouse|barbeiro|barbeiros|barbearia|Comandante Agatão/i,
  );
});

test("production environment does not activate Development deployment", () => {
  const output = execFileSync(process.execPath, ["--import", "tsx", "--eval", "import('./server/runtime-environment.ts').then(m=>console.log(m.isDevelopmentDeployment))"],
    { cwd: process.cwd(), env: { ...process.env, NODE_ENV: "production", APP_ENV: "production", BUSINESS_VERTICAL: "barber" }, encoding: "utf8" }).trim();
  assert.equal(output, "false");
});

test("tracked emails use the durable globally unique receipt token for idempotency", async () => {
  const keys: string[] = [];
  for (const receiptToken of ["11111111-2222-4333-8444-555555555555", "22222222-3333-4444-8555-666666666666", undefined]) {
    const { storage, appointment } = await fixture();
    const [event] = await storage.getAppointmentNotificationEvents(appointment.id);
    const dependencies = deps(storage, failed);
    dependencies.enrollEmailReceipt = async (id) => {
      assert.equal(id, event.id);
      return receiptToken;
    };
    dependencies.sendConfirmationEmail = async (params) => {
      assert.equal(params.resendReceiptToken, receiptToken);
      const expected = receiptToken ? "appointment-email:" + receiptToken : event.eventKey + ":email";
      assert.equal(params.idempotencyKey, expected);
      keys.push(params.idempotencyKey!);
      return { sent: true, providerMessageId: "email.qa", errorCode: null };
    };
    assert.equal(await processAppointmentNotification(event.id, dependencies), "email");
    assert.equal(await processAppointmentNotification(event.id, dependencies), "none");
  }
  assert.equal(new Set(keys).size, 3);
});

test("tracked recurring confirmations also use the committed receipt token", async () => {
  const { storage, notificationEvent } = await recurringFixture();
  const dependencies = deps(storage, accepted());
  dependencies.whatsappEnabled = false;
  dependencies.enrollEmailReceipt = async (id) => {
    assert.equal(id, notificationEvent.id);
    return token;
  };
  dependencies.sendRecurringConfirmationEmail = async (params) => {
    assert.equal(params.resendReceiptToken, token);
    assert.equal(params.idempotencyKey, "appointment-email:" + token);
    return { sent: true, providerMessageId: "email.qa-series", errorCode: null };
  };
  assert.equal(await processAppointmentNotification(notificationEvent.id, dependencies), "email");
  assert.equal(await processAppointmentNotification(notificationEvent.id, dependencies), "none");
});

test("silent appointments never submit WhatsApp across changes, cancellation or worker replay", async () => {
  for (const phone of ["", "+351910000000"]) {
    for (const email of [null, "client@example.com"]) {
      for (const action of ["confirm", "time", "professional", "both", "cancel"]) {
        const { storage, appointment } = await fixture(false, email, action === "confirm", phone);
        await storage.createBarber({ name: "Second", specialty: "Cuts", isVisible: true });
        if (action === "cancel") await storage.cancelAppointment(appointment.id, "booked", "cancelled");
        else if (action !== "confirm") await storage.updateAppointmentWithNotification(appointment.id, {
          ...(action !== "professional" && { startTime: starts[1] }),
          ...(action !== "time" && { barberId: 2 }),
        }, true);
        const events = await storage.getAppointmentNotificationEvents(appointment.id);
        assert.equal(events.length, 1, action);
        const counters = { wa: 0, email: 0 };
        const dependencies = deps(storage, accepted(), counters);
        for (let i = 0; i < 2; i++) await processAppointmentNotification(events[0].id, dependencies);
        assert.deepEqual(counters, { wa: 0, email: email ? 1 : 0 }, action);
        const saved = await storage.getAppointmentNotificationEvent(events[0].id);
        assert.equal(saved?.whatsappStatus, "skipped");
        assert.ok(!saved?.whatsappAttemptedAt);
      }
    }
  }
});

test("enabling the worker and channels in DEV cannot claim historical events via real adapters", () => {
  execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { defaultDependencies as deps, processPendingAppointmentNotifications,
      processAppointmentNotification } from "./server/appointment-notifications.ts";
    import { appointmentNotificationWorkerEnabled } from "./server/runtime-environment.ts";
    assert.equal(appointmentNotificationWorkerEnabled, true);
    assert.equal(deps.processingEnabled, false);
    let claims = 0;
    deps.storage.claimNextAppointmentNotificationEvent = async () => { claims++; };
    assert.equal(await processPendingAppointmentNotifications(), 0);
    assert.equal(await processAppointmentNotification(123), "none");
    assert.equal(claims, 0);
  `], { env: {
    ...process.env, APP_ENV: "development", NODE_ENV: "test", USE_MEMORY_STORAGE: "true",
    NOTIFICATION_OUTBOX_WORKER_ENABLED: "true", WHATSAPP_NOTIFICATIONS_ENABLED: "true",
    MESSAGING_PROVIDER: "none", RESEND_API_KEY: "", DATABASE_URL: "",
  } });
});
