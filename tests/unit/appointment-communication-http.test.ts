import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import bcrypt from "bcryptjs";
import express from "express";
import {
  appointmentCommunicationAlertsRoute, appointmentCommunicationRoute, appointmentManualWhatsAppRoute,
  type AppointmentCommunicationAlert, type AppointmentCommunicationDetails,
} from "../../shared/appointment-communication";
import { locationInputSchema } from "../../shared/locations";

test("communication API is scoped and reads actual notification states without sending messages", async (t) => {
  const password = "Communication-Test-Password!";
  Object.assign(process.env, {
    NODE_ENV: "development",
    APP_ENV: "development",
    DATABASE_URL: "",
    USE_MEMORY_STORAGE: "true",
    MULTI_LOCATION_ENABLED: "true",
    MAX_LOCATIONS: "2",
    ADMIN_INITIAL_PASSWORD: password,
    SESSION_SECRET: "communication-http-test",
    APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true",
    NOTIFICATION_OUTBOX_WORKER_ENABLED: "false",
    WHATSAPP_NOTIFICATIONS_ENABLED: "false",
    META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "false",
    META_WHATSAPP_WEBHOOK_ENABLED: "false",
    META_WHATSAPP_WABA_ID: "communication-test-waba",
    META_WHATSAPP_PHONE_NUMBER_ID: "communication-test-sender",
    MESSAGING_PROVIDER: "none",
    RESEND_API_KEY: "",
    RESEND_FROM_EMAIL: "",
  });

  // Assert that no provider can be reached even if a fixture accidentally asks to send.
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL, init?: RequestInit) => {
    assert.equal(new URL(input).hostname, "127.0.0.1");
    return realFetch(input, init);
  });
  const { storage } = await import("../../server/storage");
  const { assignBarberToLocation, createLocation, updateLocation } = await import("../../server/location-store");
  const { recordMetaWebhookStatuses } = await import("../../server/meta-webhook");
  const { defaultDependencies, processMetaLateFailureEmailFallback } = await import("../../server/appointment-notifications");
  const { registerRoutes } = await import("../../server/routes");

  const app = express();
  app.use(express.json());
  const server = createServer(app);
  await registerRoutes(app, server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const [owner, colleague] = await storage.getBarbers();
  assert.ok(owner && colleague);
  const secondLocation = await createLocation(locationInputSchema.parse({
    name: "Second fixture location", address: "Fixture address", isActive: true,
  }), 2);
  await updateLocation(secondLocation.id, { isActive: true });
  await assignBarberToLocation(owner.id, secondLocation.id);
  const ownerEmail = "owner@example.test";
  const colleagueEmail = "colleague@example.test";
  const hashed = await bcrypt.hash(password, 4);
  await storage.updateBarber(owner.id, { email: ownerEmail, password: hashed });
  await storage.updateBarber(colleague.id, { email: colleagueEmail, password: hashed });

  const login = async (username: string) => {
    const response = await fetch(base + "/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie");
    assert.ok(cookie);
    return cookie.split(";")[0];
  };

  const rescheduleStart = new Date(Date.now() + 10 * 86_400_000);
  const fixture = await storage.createAppointment({
    locationId: secondLocation.id,
    barberId: owner.id,
    serviceId: null,
    startTime: new Date(Date.now() + 3 * 86_400_000),
    customerName: "Fixture customer",
    customerPhone: "+447700900123",
    customerEmail: null,
    whatsappOptIn: true,
    durationMinutes: 30,
    cancelToken: "fixture-booking-token",
    notificationEventType: "appointment_confirmation",
  });
  const [event] = await storage.getAppointmentNotificationEvents(fixture.id);
  const wamid = "wamid.fixture-private";
  await storage.updateAppointmentNotificationEvent(event.id, {
    providerMessageId: wamid, whatsappStatus: "accepted", whatsappAcceptedAt: new Date(),
  });
  const path = appointmentCommunicationRoute.replace(":id", String(fixture.id));
  const read = (cookie?: string, location = secondLocation.id) => fetch(base + path, {
    headers: { ...(cookie ? { cookie } : {}), "x-location-id": String(location) },
  });
  const admin = await login("admin");
  const ownSession = await login(ownerEmail);
  const colleagueSession = await login(colleagueEmail);

  const readAlerts = (cookie?: string, location = secondLocation.id) => fetch(base + appointmentCommunicationAlertsRoute, {
    headers: { ...(cookie ? { cookie } : {}), "x-location-id": String(location) },
  });
  assert.equal((await readAlerts()).status, 401);
  assert.equal((await readAlerts(colleagueSession)).status, 403);
  assert.deepEqual(await (await readAlerts(ownSession)).json(), []);
  assert.equal((await read()).status, 401);
  assert.equal((await read(admin, 1)).status, 404);
  assert.equal((await read(ownSession, 1)).status, 404);
  assert.equal((await read(colleagueSession)).status, 403);
  await assignBarberToLocation(colleague.id, secondLocation.id);
  assert.equal((await read(colleagueSession)).status, 404);

  const firstView = await read(ownSession);
  assert.equal(firstView.status, 200);
  assert.equal(firstView.headers.get("cache-control"), "no-store");
  const firstDetails: AppointmentCommunicationDetails = await firstView.json();
  const [{ activity: firstActivity, ...firstStatus }] = firstDetails.current;
  assert.deepEqual(firstStatus, { eventId: event.id, revision: event.eventRevision, kind: "confirmation", whatsapp: "accepted", email: null, needsAttention: false });
  assert.ok(firstActivity?.at);
  assert.deepEqual(firstDetails.history, []);

  const receipt = (status: string, timestamp: string, failed = false) => recordMetaWebhookStatuses({
    object: "whatsapp_business_account",
    entry: [{
      id: process.env.META_WHATSAPP_WABA_ID,
      changes: [{
        field: "messages",
        value: {
          metadata: { phone_number_id: process.env.META_WHATSAPP_PHONE_NUMBER_ID },
          statuses: [{ id: wamid, status, timestamp, ...(failed ? { errors: [{ code: 131026 }] } : {}) }],
        },
      }],
    }],
  }, storage, eventId => processMetaLateFailureEmailFallback(eventId, {
    ...defaultDependencies, processingEnabled: true,
  }));
  await receipt("failed", "200", true);
  await receipt("sent", "100");
  const failed = await read(admin);
  assert.equal(failed.status, 200);
  const failedView: AppointmentCommunicationDetails = await failed.json();
  assert.equal(failedView.current[0]?.whatsapp, "failed");
  assert.equal(failedView.current[0]?.emailOmission, "no_email");
  assert.equal(failedView.current[0]?.needsAttention, true);
  assert.equal(failedView.current[0]?.whatsappOmission, undefined);
  assert.deepEqual(failedView.history, []);
  const draft = failedView.manualWhatsApp?.drafts[0];
  assert.ok(draft);
  assert.equal(draft.eventId, event.id);
  assert.equal(draft.unavailable, null);
  assert.equal(JSON.stringify(failedView).includes(wamid), false);
  assert.equal(JSON.stringify(failedView).includes("447700900123"), false);
  const act = (action: string, cookie?: string, location = secondLocation.id, snapshot = draft.snapshot) =>
    fetch(base + appointmentManualWhatsAppRoute.replace(":id", String(fixture.id)), {
      method: "POST",
      headers: { ...(cookie ? { cookie } : {}), "x-location-id": String(location), "content-type": "application/json" },
      body: JSON.stringify({ action, eventId: event.id, snapshot }),
    });
  assert.equal((await act("open")).status, 401);
  assert.equal((await act("open", admin, 1)).status, 404);
  assert.equal((await act("contacted", colleagueSession)).status, 404);
  assert.equal((await act("open", admin, secondLocation.id, "0".repeat(64))).status, 409);
  assert.deepEqual(await (await act("copy", admin)).json(), { message: draft.message });
  assert.equal((await storage.getManualWhatsAppAudit(fixture.id)).length, 0);
  const open = await act("open", ownSession);
  assert.equal(open.status, 200);
  assert.equal(open.headers.get("cache-control"), "no-store");
  const link = new URL((await open.json()).url);
  assert.equal(link.origin, "https://wa.me");
  assert.equal(link.pathname, "/447700900123");
  assert.equal(link.searchParams.get("text"), draft.message);
  const openedView: AppointmentCommunicationDetails = await (await read(admin)).json();
  assert.deepEqual(openedView.manualWhatsApp?.history.map(({ action }) => action), ["opened"]);
  assert.equal(openedView.current[0]?.whatsapp, "failed");
  assert.equal(openedView.current[0]?.manualContact, undefined);
  const alerts = await readAlerts(ownSession);
  assert.equal(alerts.headers.get("cache-control"), "no-store");
  const [unresolved]: AppointmentCommunicationAlert[] = await alerts.json();
  assert.equal(unresolved.appointmentId, fixture.id);
  assert.equal(unresolved.customerName, fixture.customerName);
  assert.equal(unresolved.startTime, fixture.startTime.toISOString());
  const [listContact] = unresolved.notifications;
  const [detailContact] = openedView.contacts ?? [];
  assert.ok(detailContact);
  assert.deepEqual(listContact, { ...detailContact, email: "missing" });
  assert.equal(JSON.stringify(unresolved).includes(wamid), false);
  assert.equal(JSON.stringify(unresolved).includes("447700900123"), false);
  assert.equal((await act("contacted", colleagueSession, secondLocation.id, listContact.snapshot)).status, 404);
  assert.equal((await act("contacted", admin, 1, listContact.snapshot)).status, 404);
  await storage.updateAppointment(fixture.id, { customerEmail: "updated@example.test" });
  assert.equal((await act("contacted", ownSession, secondLocation.id, listContact.snapshot)).status, 409);
  await storage.updateAppointment(fixture.id, { customerEmail: null });
  const recorded = await Promise.all([
    act("contacted", ownSession, secondLocation.id, listContact.snapshot),
    act("contacted", ownSession, secondLocation.id, detailContact.snapshot),
  ]);
  assert.ok(recorded.every(({ status }) => status === 200));
  const historyView: AppointmentCommunicationDetails = await (await read(admin)).json();
  assert.deepEqual(historyView.manualWhatsApp?.history.map(({ action, actor }) => [action, actor]),
    [["contacted", owner.name], ["opened", owner.name]]);
  assert.equal(historyView.current[0]?.whatsapp, "failed");
  assert.equal(historyView.current[0]?.needsAttention, false);
  assert.deepEqual(historyView.current[0]?.manualContact,
    { actor: owner.name, at: historyView.manualWhatsApp?.history[0]?.at });
  assert.equal(historyView.contacts, undefined);
  assert.deepEqual((await storage.getAppointmentNotificationEvents(fixture.id)).map(({ id }) => id), [event.id]);
  assert.equal(JSON.stringify(await storage.getManualWhatsAppAudit(fixture.id)).includes("447700900123"), false);
  assert.deepEqual(await (await readAlerts(ownSession)).json(), []);
  assert.deepEqual(await (await readAlerts(admin)).json(), []);
  assert.deepEqual(await (await readAlerts(admin, 1)).json(), []);
  assert.deepEqual(await (await readAlerts(colleagueSession)).json(), []);
  assert.equal((await storage.getAppointment(fixture.id))?.status, "booked");

  await receipt("delivered", "300");
  await receipt("failed", "400", true);
  const deliveredView: AppointmentCommunicationDetails = await (await read(admin)).json();
  assert.equal(deliveredView.current[0]?.whatsapp, "delivered");
  assert.equal(deliveredView.current[0]?.activity?.kind, "whatsapp_delivered");
  assert.equal(deliveredView.current[0]?.emailOmission, "no_email");
  assert.equal(deliveredView.current[0]?.needsAttention, false);
  assert.deepEqual(deliveredView.history, []);
  assert.deepEqual(deliveredView.manualWhatsApp?.drafts, []);
  assert.equal(deliveredView.manualWhatsApp?.history.length, 2);
  assert.equal((await act("open", admin)).status, 409);
  assert.deepEqual(await (await readAlerts(admin)).json(), []);

  const updated = await storage.updateAppointmentWithNotification(fixture.id, { startTime: rescheduleStart }, true);
  assert.ok(updated?.notificationEvent);
  const rescheduledView: AppointmentCommunicationDetails = await (await read(admin)).json();
  assert.equal(rescheduledView.current[0]?.kind, "reschedule");
  assert.equal(rescheduledView.current[0]?.whatsapp, "pending");
  assert.equal(rescheduledView.current[0]?.needsAttention, false);
  assert.equal(rescheduledView.history.length, 1);
  assert.equal(rescheduledView.history[0]?.eventId, event.id);
  assert.equal(rescheduledView.history[0]?.whatsapp, "delivered");
  assert.equal(rescheduledView.history[0]?.startTime, fixture.startTime.toISOString());
  assert.notEqual(rescheduledView.history[0]?.activity?.at, fixture.startTime.toISOString());
  assert.deepEqual(rescheduledView.manualWhatsApp?.drafts, []);
  assert.equal((await act("copy", admin)).status, 409);
  const rescheduleEvent = updated.notificationEvent;
  await storage.updateAppointmentNotificationEvent(rescheduleEvent.id, { whatsappStatus: "failed", emailStatus: "skipped", emailErrorCode: "EMAIL_MISSING", processingCompletedAt: new Date() });
  await storage.updateAppointment(fixture.id, { customerPhone: "" });
  const missingView: AppointmentCommunicationDetails = await (await read(admin)).json();
  const missing = missingView.manualWhatsApp?.drafts[0];
  assert.ok(missing);
  assert.equal(missing.unavailable, "no_phone");
  assert.equal(missing.kind, "reschedule");
  const missingResponse = await fetch(base + appointmentManualWhatsAppRoute.replace(":id", String(fixture.id)), {
    method: "POST",
    headers: { cookie: admin, "x-location-id": String(secondLocation.id), "content-type": "application/json" },
    body: JSON.stringify({ action: "open", eventId: rescheduleEvent.id, snapshot: missing.snapshot }),
  });
  assert.equal(missingResponse.status, 422);
  const [newAlert]: AppointmentCommunicationAlert[] = await (await readAlerts(admin)).json();
  assert.equal(newAlert.notifications[0]?.eventId, rescheduleEvent.id);
  assert.equal(newAlert.notifications[0]?.kind, "reschedule");
  const resolvedWithoutPhone = await fetch(base + appointmentManualWhatsAppRoute.replace(":id", String(fixture.id)), {
    method: "POST",
    headers: { cookie: admin, "x-location-id": String(secondLocation.id), "content-type": "application/json" },
    body: JSON.stringify({ action: "contacted", eventId: rescheduleEvent.id, snapshot: newAlert.notifications[0].snapshot }),
  });
  assert.equal(resolvedWithoutPhone.status, 200);
  assert.deepEqual(await (await readAlerts(admin)).json(), []);
  assert.equal((await storage.getAppointmentNotificationEvents(fixture.id)).find(({ id }) => id === rescheduleEvent.id)?.whatsappStatus, "failed");
});
