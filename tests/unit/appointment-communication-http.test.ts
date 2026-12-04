import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import bcrypt from "bcryptjs";
import express from "express";
import { appointmentCommunicationAlertsRoute, appointmentCommunicationRoute } from "../../shared/appointment-communication";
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
  assert.deepEqual(await firstView.json(), {
    current: [{ kind: "confirmation", whatsapp: "accepted", email: null, needsAttention: false }],
    history: [],
  });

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
  });
  await receipt("failed", "200", true);
  await receipt("sent", "100");
  const failed = await read(admin);
  assert.equal(failed.status, 200);
  assert.deepEqual(await failed.json(), {
    current: [{ kind: "confirmation", whatsapp: "failed", email: "missing", needsAttention: true }],
    history: [],
  });
  const alerts = await readAlerts(ownSession);
  assert.equal(alerts.headers.get("cache-control"), "no-store");
  assert.deepEqual(await alerts.json(), [
    { appointmentId: fixture.id, notifications: [{ kind: "confirmation", email: "missing" }] },
  ]);
  assert.deepEqual(await (await readAlerts(admin)).json(), [
    { appointmentId: fixture.id, notifications: [{ kind: "confirmation", email: "missing" }] },
  ]);
  assert.deepEqual(await (await readAlerts(admin, 1)).json(), []);
  assert.deepEqual(await (await readAlerts(colleagueSession)).json(), []);
  assert.equal((await storage.getAppointment(fixture.id))?.status, "booked");

  await receipt("delivered", "300");
  await receipt("failed", "400", true);
  assert.deepEqual(await (await read(admin)).json(), {
    current: [{ kind: "confirmation", whatsapp: "delivered", email: "missing", needsAttention: false }],
    history: [],
  });
  assert.deepEqual(await (await readAlerts(admin)).json(), []);

  const updated = await storage.updateAppointmentWithNotification(fixture.id, { startTime: rescheduleStart }, true);
  assert.ok(updated?.notificationEvent);
  assert.deepEqual(await (await read(admin)).json(), {
    current: [{ kind: "reschedule", whatsapp: "pending", email: null, needsAttention: false }],
    history: [{ kind: "confirmation", whatsapp: "delivered", email: "missing", startTime: fixture.startTime.toISOString() }],
  });
  assert.deepEqual(await (await readAlerts(ownSession)).json(), []);
});
