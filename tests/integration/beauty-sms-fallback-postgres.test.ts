import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import { runDatabaseBootstrap } from "../../server/database-bootstrap";
import type { SmsPilotPolicy } from "../../server/appointment-sms-fallback";
import { createSimulatedSmsProvider, measureSmsSegments, type SmsOutcome, type SmsSubmission } from "../../server/sms-provider";
import { isPendingAppointmentCommunicationFailure } from "../../shared/appointment-communications";
import { enrollAppointmentResendReceipt } from "../../server/appointment-resend-webhook";

test("SMS segments account for GSM extension characters and Unicode pairs", () => {
  assert.deepEqual(measureSmsSegments("A".repeat(160)), { alphabet: "GSM-7", segments: 1 });
  assert.deepEqual(measureSmsSegments("€".repeat(80)), { alphabet: "GSM-7", segments: 1 });
  assert.deepEqual(measureSmsSegments("€".repeat(153)), { alphabet: "GSM-7", segments: 3 });
  assert.deepEqual(measureSmsSegments("🙂".repeat(67)), { alphabet: "Unicode", segments: 3 });
  assert.deepEqual(measureSmsSegments("ã".repeat(70)), { alphabet: "Unicode", segments: 1 });
  assert.deepEqual(measureSmsSegments("ã".repeat(71)), { alphabet: "Unicode", segments: 2 });
  assert.equal(measureSmsSegments("").segments, 0);
});

test("Beauty SMS pilot uses PostgreSQL, fake providers and the existing outbox", { timeout: 120_000 }, async t => {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => listener.listen(0, "127.0.0.1", resolve).once("error", reject));
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const directory = await mkdtemp(path.join(tmpdir(), "beauty-sms-pg-"));
  const password = "local-beauty-sms-integration";
  const postgres = new EmbeddedPostgres({
    databaseDir: directory, user: "postgres", password, port: address.port, persistent: false,
    onLog: () => undefined, onError: () => undefined,
  });
  let pool: pg.Pool | undefined;
  let appPool: pg.Pool | undefined;
  let started = false;
  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    const connectionString = `postgresql://postgres:${password}@127.0.0.1:${address.port}/postgres`;
    Object.assign(process.env, {
      TZ: "UTC", DATABASE_URL: connectionString, DATABASE_SCHEMA: "public", NODE_ENV: "test",
      APP_ENV: "development", BUSINESS_VERTICAL: "beauty", USE_MEMORY_STORAGE: "false",
      BEAUTY_V2_FEATURES_ENABLED: "true", MESSAGING_PROVIDER: "none", WHATSAPP_NOTIFICATIONS_ENABLED: "false",
      RESEND_API_KEY: "", RESEND_FROM_EMAIL: "", META_WHATSAPP_ACCESS_TOKEN: "", NOTIFICATION_OUTBOX_WORKER_ENABLED: "false",
      MIGRATION_DEFAULT_LOCATION_NAME: "Beauty SMS QA", MIGRATION_DEFAULT_LOCATION_ADDRESS: "Rua QA",
      MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon",
    });
    const database = pool = new pg.Pool({ connectionString, max: 12 });
    await runDatabaseBootstrap(database, { schemaName: "public", environment: process.env });
    const { pool: runtimePool } = await import("../../server/db");
    appPool = runtimePool;
    const { DatabaseStorage } = await import("../../server/storage");
    const storage = new DatabaseStorage();
    const { defaultDependencies, processClaimedAppointmentNotification, processMetaLateFailureEmailFallback,
      processPendingAppointmentNotifications } = await import("../../server/appointment-notifications");
    const { createAppointmentSmsFallback } = await import("../../server/appointment-sms-fallback");
    const { getAppointmentCommunicationFailures, markAppointmentCommunicationContacted } =
      await import("../../server/appointment-communication-followups");
    const { rows: [main] } = await database.query<{ id: number }>("SELECT id FROM locations WHERE is_default");
    const { rows: [other] } = await database.query<{ id: number }>(`
      INSERT INTO locations(name, slug, address, timezone) VALUES('Beauty SMS QA 2', 'sms-qa-2', 'Rua QA', 'Europe/Lisbon') RETURNING id
    `);
    const { rows: [professional] } = await database.query<{ id: number }>(
      "INSERT INTO barbers(name,specialty) VALUES('QA', 'Unhas') RETURNING id",
    );
    const { rows: [actor] } = await database.query<{ id: number }>(`
      INSERT INTO users(display_name,email,password_hash,status) VALUES('QA','qa@example.test','qa-only','active') RETURNING id
    `);
    for (const locationId of [main.id, other.id]) {
      await database.query(`INSERT INTO business_feature_settings(feature_name, location_id, enabled)
        VALUES ('notificationDeliveryStatus', $1, true)`, [locationId]);
    }

    const now = new Date();
    const minute = 60_000;
    const basePolicy: SmsPilotPolicy = {
      enabled: true, businessKey: "beauty-test", locationIds: [main.id],
      eligibleFrom: new Date(now.getTime() - minute), contactKeySecret: "only-for-local-tests-not-a-runtime-secret",
      limits: { monthlySegments: 400, monthlyCents: 3200, hourlyMessages: 100, dailyPerContact: 100, spikeMinimumFailures: 200 },
    };
    let order = 0;
    let smsCalls: SmsSubmission[] = [];
    let emailCalls: string[] = [];
    let whatsappCalls = 0;
    const sms = (simulate: (payload: SmsSubmission) => Promise<SmsOutcome> | SmsOutcome,
      policy: Partial<SmsPilotPolicy> = {}, pilotPool = database) =>
      createAppointmentSmsFallback(pilotPool, createSimulatedSmsProvider(payload => {
        smsCalls.push(payload);
        return simulate(payload);
      }), { ...basePolicy, ...policy }, () => now);
    const deps = (pilot: ReturnType<typeof sms>) => {
      const email = async (input: { customerEmail: string; idempotencyKey?: string }) => {
        emailCalls.push(input.customerEmail);
        return { sent: true, providerMessageId: "fake-email-" + emailCalls.length, errorCode: null };
      };
      return {
        ...defaultDependencies, storage, processingEnabled: true, whatsappEnabled: true, now: () => now,
        smsFallback: pilot, sendWhatsApp: async () => {
          whatsappCalls += 1;
          return { outcome: "unknown" as const, provider: "meta" as const, templateName: "test",
            providerMessageId: null, providerStatus: "META_TIMEOUT", responseStatus: null, errorCode: "META_TIMEOUT" };
        },
        sendConfirmationEmail: email, sendRescheduleEmail: email, sendUpdatedEmail: email,
        sendCancellationEmail: email, sendReminderEmail: email, sendRecurringConfirmationEmail: email,
      };
    };
    const created = new Date(now.getTime() - 10_000);
    async function fixture(options: {
      email?: string | null; phone?: string; location?: number; whatsapp?: string;
      type?: string; registration?: Date; whatsappError?: string; attempted?: boolean;
    } = {}) {
      const phone = options.phone ?? "+447700900" + String(100 + ++order);
      const starts = new Date(now.getTime() + (2_880 + 90 * ++order) * minute);
      const wa = options.whatsapp ?? "failed";
      const eventType = options.type ?? "appointment_confirmation";
      const locationId = options.location ?? main.id;
      const { rows: [appointment] } = await database.query<{ id: number }>(`
        INSERT INTO appointments(location_id,barber_id,start_time,customer_name,customer_email,customer_phone,cancel_token,status,notification_revision)
        VALUES($1,$2,$3,'QA SMS',$4,$5,$6,$7,1) RETURNING id
      `, [locationId, professional.id, starts, options.email === undefined ? "client@example.test" : options.email, phone, randomUUID(),
        eventType === "appointment_cancelled" ? "cancelled" : "booked"]);
      const { rows: [event] } = await database.query<{ id: number }>(`
        INSERT INTO appointment_notification_events(appointment_id,event_type,event_key,event_revision,appointment_start_time,
          available_at,whatsapp_status,provider_message_id,email_status,error_code,created_at,whatsapp_attempted_at,processing_completed_at)
        VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,$11,$5) RETURNING id
      `, [appointment.id, eventType, randomUUID(), starts, created, wa,
        wa === "failed" ? "wamid." + randomUUID() : null, wa === "failed" ? "pending" : "not_needed",
        options.whatsappError ?? (wa === "failed" ? "META_ERROR_131026" : null),
        options.registration ?? created, options.attempted ? created : null]);
      return { eventId: event.id, appointmentId: appointment.id, locationId, phone, starts };
    }
    const state = async (eventId: number) => (await database.query(`
      SELECT id,status,segments,estimated_cost_cents,reason FROM appointment_sms_attempts WHERE event_id=$1
    `, [eventId])).rows[0];
    const followup = (row: Awaited<ReturnType<typeof fixture>>) => markAppointmentCommunicationContacted(database, {
      ...row, contactMethod: "phone", actor: { userId: actor.id, displayName: "QA" },
    }, { businessVertical: "beauty", masterEnabled: true });
    const accept = (payload: SmsSubmission): SmsOutcome => ({ status: "accepted", messageId: "simulated-" + payload.attemptId });
    const fail = (): SmsOutcome => ({ status: "failed", reason: "SIMULATED_REJECTED" });
    const deliver = (payload: SmsSubmission): SmsOutcome => ({ status: "delivered", messageId: "simulated-" + payload.attemptId });
    const resetCounters = () => { smsCalls = []; emailCalls = []; whatsappCalls = 0; };
    function afterReservation(action: () => Promise<unknown>) {
      return new Proxy(database, {
        get(target, key) {
          if (key !== "connect") {
            const value = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async () => {
            const client = await target.connect();
            let reserved = false;
            return new Proxy(client, {
              get(connection, property) {
                if (property === "query") return async (query: string, values?: unknown[]) => {
                  const result = await connection.query(query, values);
                  if (query.includes('INSERT INTO "public"."appointment_sms_attempts"')) reserved = true;
                  if (query === "COMMIT" && reserved) await action();
                  return result;
                };
                const value = Reflect.get(connection, property);
                return typeof value === "function" ? value.bind(connection) : value;
              },
            });
          };
        },
      });
    }
    const eventFor = async (id: number) => {
      const row = await storage.getAppointmentNotificationEvent(id);
      assert.ok(row);
      return row;
    };

    await t.test("verified email delivery resolves the scoped Beauty intervention and preserves the earlier failures", async () => {
      resetCounters();
      const pilot = sms(fail);
      const row = await fixture();
      const emailId = randomUUID();
      await pilot.setPreference(row.locationId, row.phone, true);
      const env = {
        RESEND_APPOINTMENT_WEBHOOK_ENABLED: "true", RESEND_APPOINTMENT_INSTALLATION: "qa-dev",
        RESEND_APPOINTMENT_WEBHOOK_SECRET: "whsec_" + randomBytes(32).toString("base64"),
      };
      await processMetaLateFailureEmailFallback(row.eventId, {
        ...deps(pilot), enrollEmailReceipt: (id) => enrollAppointmentResendReceipt(database, id, env),
        sendConfirmationEmail: async ({ customerEmail, resendReceiptToken }) => {
          assert.ok(resendReceiptToken);
          emailCalls.push(customerEmail);
          await database.query(`
            INSERT INTO appointment_resend_email_receipts (receipt_key,event_id,provider_message_id,status,occurred_at)
            SELECT 'fixture-beauty-delivery',id,$2,'delivered',clock_timestamp()
            FROM appointment_notification_events WHERE resend_receipt_token=$1
          `, [resendReceiptToken, emailId]);
          return { sent: true, providerMessageId: emailId, errorCode: null };
        },
      });
      assert.deepEqual([smsCalls.length,emailCalls.length], [1,1]);
      assert.equal((await eventFor(row.eventId)).emailStatus, "sent");
      const options = { businessVertical: "beauty", masterEnabled: true };
      const result = await getAppointmentCommunicationFailures(database, row.locationId, [row.appointmentId], options);
      const [event] = result.get(row.appointmentId) ?? [];
      assert.ok(event);
      assert.equal(event.emailStatus, "delivered");
      assert.equal(event.whatsappStatus, "failed");
      assert.equal(event.smsStatus, "failed");
      assert.equal(isPendingAppointmentCommunicationFailure(event), false);
      const locationFailures = await getAppointmentCommunicationFailures(database, row.locationId, undefined, options);
      assert.equal(locationFailures.get(row.appointmentId)?.some(isPendingAppointmentCommunicationFailure), false);
      assert.doesNotMatch(JSON.stringify(event), new RegExp(emailId));
      assert.equal((await getAppointmentCommunicationFailures(database, other.id, [row.appointmentId], options)).size, 0);
      await assert.rejects(followup(row), /já não é atual/);
    });

    await t.test("confirmed, unknown, transient and configuration WhatsApp outcomes do not submit SMS or email", async () => {
      resetCounters();
      const pilot = sms(deliver);
      for (const status of ["delivered", "read", "unknown", "accepted", "sent"]) {
        const row = await fixture({ whatsapp: status });
        await pilot.setPreference(row.locationId, row.phone, true);
        await processClaimedAppointmentNotification(await eventFor(row.eventId), deps(pilot));
        assert.equal(await state(row.eventId), undefined);
      }
      for (const code of ["META_ERROR_131056", "META_NOT_CONFIGURED", "META_FAILED"]) {
        const row = await fixture({ whatsappError: code });
        await pilot.setPreference(row.locationId, row.phone, true);
        await processMetaLateFailureEmailFallback(row.eventId, deps(pilot));
        assert.equal(await state(row.eventId), undefined);
      }
      assert.equal(smsCalls.length + emailCalls.length + whatsappCalls, 0);
    });

    await t.test("missing consent and email stay informational and preserve manual contact and history", async () => {
      resetCounters();
      const row = await fixture({ whatsapp: "skipped", whatsappError: "WHATSAPP_OPT_IN_MISSING", email: null });
      await database.query("UPDATE appointment_notification_events SET email_status='skipped',email_error_code='EMAIL_MISSING' WHERE id=$1", [row.eventId]);
      const options = { masterEnabled: true, businessVertical: "beauty" };
      const current = (await getAppointmentCommunicationFailures(database, row.locationId, [row.appointmentId], options)).get(row.appointmentId)![0];
      assert.equal(current.channelsUnavailable, true);
      assert.equal(isPendingAppointmentCommunicationFailure(current), false);
      const location = await getAppointmentCommunicationFailures(database, row.locationId, undefined, options);
      assert.equal(location.get(row.appointmentId)?.some(isPendingAppointmentCommunicationFailure), false);
      assert.equal(Object.keys(current).some(key => /reason|error|cost|budget/i.test(key)), false);
      assert.equal(smsCalls.length + emailCalls.length + whatsappCalls, 0);
    });
    await t.test("a new WhatsApp rejection advances to SMS while an invalid phone skips both", async () => {
      resetCounters();
      const pilot = sms(deliver);
      const optedIn = await fixture({ whatsapp: "pending" });
      await database.query("UPDATE appointments SET whatsapp_opt_in=true WHERE id=$1", [optedIn.appointmentId]);
      await pilot.setPreference(optedIn.locationId, optedIn.phone, true);
      await processClaimedAppointmentNotification(await eventFor(optedIn.eventId), {
        ...deps(pilot), sendWhatsApp: async () => {
          whatsappCalls += 1;
          return { outcome: "failed", provider: "meta", templateName: "test", providerMessageId: null,
            providerStatus: "META_REJECTED", responseStatus: 400, errorCode: "META_ERROR_131026" };
        },
      });
      assert.equal((await state(optedIn.eventId)).status, "delivered");
      const invalid = await fixture({ phone: "invalid", whatsapp: "pending" });
      await database.query("UPDATE appointments SET whatsapp_opt_in=true WHERE id=$1", [invalid.appointmentId]);
      await processClaimedAppointmentNotification(await eventFor(invalid.eventId), deps(pilot));
      assert.equal((await state(invalid.eventId)).reason, "PHONE_INELIGIBLE");
      assert.equal((await eventFor(invalid.eventId)).emailStatus, "sent");
      assert.equal(whatsappCalls, 1);
      assert.equal(smsCalls.length, 1);
      assert.equal(emailCalls.length, 1);
    });

    await t.test("confirmed SMS defeats later failure; accepted alone holds email; duplicates retain one receipt", async () => {
      resetCounters();
      const row = await fixture();
      const pilot = sms(accept);
      await pilot.setPreference(row.locationId, row.phone, true);
      await Promise.all(Array.from({ length: 5 }, () => processMetaLateFailureEmailFallback(row.eventId, deps(pilot))));
      const attempt = await state(row.eventId);
      assert.equal(attempt.status, "accepted");
      assert.equal(smsCalls.length, 1);
      assert.equal(emailCalls.length, 0);
      const receipt = { ...deliver(smsCalls[0]), attemptId: attempt.id, receiptKey: "delivered" };
      const duplicates = await Promise.all([pilot.recordReceipt(receipt), pilot.recordReceipt(receipt)]);
      assert.equal(duplicates.filter(Boolean).length, 1);
      await pilot.recordReceipt({ ...fail(), attemptId: attempt.id, receiptKey: "older-failure" });
      assert.equal((await state(row.eventId)).status, "delivered");
      assert.equal((await eventFor(row.eventId)).emailStatus, "not_needed");
      const alerts = await getAppointmentCommunicationFailures(database, row.locationId, [row.appointmentId]);
      assert.equal(alerts.get(row.appointmentId)?.[0].smsStatus, "delivered");
      assert.equal(isPendingAppointmentCommunicationFailure(alerts.get(row.appointmentId)![0]), false);
      assert.equal(emailCalls.length, 0);
    });

    await t.test("failure then positive SMS receipt before HTTP response wins without email", async () => {
      resetCounters();
      const row = await fixture();
      const pilot = sms(async payload => {
        await pilot.recordReceipt({ ...fail(), attemptId: payload.attemptId, receiptKey: "failure-first" });
        await pilot.recordReceipt({ ...deliver(payload), attemptId: payload.attemptId, receiptKey: "delivery-second" });
        return accept(payload);
      });
      await pilot.setPreference(row.locationId, row.phone, true);
      await processMetaLateFailureEmailFallback(row.eventId, deps(pilot));
      assert.equal((await state(row.eventId)).status, "delivered");
      assert.equal(smsCalls.length, 1);
      assert.equal(emailCalls.length, 0);
    });

    await t.test("definitive SMS failure restarts on the real worker and reserves only one email", async () => {
      resetCounters();
      const row = await fixture();
      const pilot = sms(accept);
      await pilot.setPreference(row.locationId, row.phone, true);
      await processMetaLateFailureEmailFallback(row.eventId, deps(pilot));
      await pilot.recordReceipt({ ...fail(), attemptId: smsCalls[0].attemptId, receiptKey: "definitive" });
      const restarted = sms(accept);
      await Promise.all([processPendingAppointmentNotifications(deps(restarted)), processPendingAppointmentNotifications(deps(restarted)),
        processMetaLateFailureEmailFallback(row.eventId, deps(restarted))]);
      assert.equal((await eventFor(row.eventId)).emailStatus, "sent");
      assert.equal(smsCalls.length, 1);
      assert.deepEqual(emailCalls, ["client@example.test"]);
      await restarted.recordReceipt({ ...deliver(smsCalls[0]), attemptId: smsCalls[0].attemptId, receiptKey: "late-delivery" });
      assert.equal((await state(row.eventId)).status, "delivered");
      assert.equal((await eventFor(row.eventId)).emailStatus, "sent");
    });

    await t.test("invalid contact or separate opt-in goes straight to email; unavailable channels surface an Admin alert", async () => {
      resetCounters();
      const pilot = sms(deliver);
      for (const row of [await fixture({ phone: "invalid" }), await fixture(), await fixture({ whatsapp: "skipped" })]) {
        await processClaimedAppointmentNotification(await eventFor(row.eventId), deps(pilot));
        assert.equal((await eventFor(row.eventId)).emailStatus, "sent");
        assert.equal((await state(row.eventId)).status, "skipped");
      }
      const row = await fixture({ phone: "", email: null, whatsapp: "skipped" });
      await processClaimedAppointmentNotification(await eventFor(row.eventId), deps(pilot));
      assert.equal((await eventFor(row.eventId)).emailErrorCode, "EMAIL_MISSING");
      const alerts = await getAppointmentCommunicationFailures(database, main.id, [row.appointmentId]);
      assert.equal(isPendingAppointmentCommunicationFailure(alerts.get(row.appointmentId)![0]), true);
      const allLocationFailures = await getAppointmentCommunicationFailures(database, main.id, undefined);
      assert.equal(allLocationFailures.get(row.appointmentId)?.some(isPendingAppointmentCommunicationFailure), true);
      assert.equal((await getAppointmentCommunicationFailures(database, other.id, undefined)).has(row.appointmentId), false);
      assert.equal((await getAppointmentCommunicationFailures(database, other.id, [row.appointmentId])).size, 0);
      assert.equal(smsCalls.length, 0);
      assert.equal(emailCalls.length, 3);
    });

    await t.test("temporary SMS and response lost after provider acceptance never trigger email or retry", async () => {
      resetCounters();
      const temporary = await fixture();
      const pilot = sms(() => ({ status: "temporary", reason: "SIMULATED_THROTTLE" }));
      await pilot.setPreference(temporary.locationId, temporary.phone, true);
      await processMetaLateFailureEmailFallback(temporary.eventId, deps(pilot));
      assert.equal((await state(temporary.eventId)).status, "unknown");
      const lost = await fixture();
      const lostPilot = sms(async payload => {
        await lostPilot.recordReceipt({ ...accept(payload), attemptId: payload.attemptId, receiptKey: "accepted-before-loss" });
        throw new Error("simulated lost response");
      });
      await lostPilot.setPreference(lost.locationId, lost.phone, true);
      await processMetaLateFailureEmailFallback(lost.eventId, deps(lostPilot));
      await processMetaLateFailureEmailFallback(lost.eventId, deps(sms(accept)));
      assert.equal((await state(lost.eventId)).status, "accepted");
      assert.equal(smsCalls.length, 2);
      assert.equal(emailCalls.length, 0);
    });

    await t.test("a hung provider times out and a restarted worker never takes over its reservation", async () => {
      resetCounters();
      const row = await fixture();
      const pilot = sms(() => new Promise<SmsOutcome>(() => undefined), { submissionTimeoutMs: 15 });
      await pilot.setPreference(row.locationId, row.phone, true);
      await processMetaLateFailureEmailFallback(row.eventId, deps(pilot));
      assert.equal((await state(row.eventId)).reason, "SMS_RESPONSE_TIMEOUT");
      await database.query(`UPDATE appointment_sms_attempts SET status='pending',started_at=NULL,
        reserved_at=reserved_at-interval '2 minutes' WHERE event_id=$1`, [row.eventId]);
      await processPendingAppointmentNotifications(deps(sms(fail)));
      assert.equal((await state(row.eventId)).reason, "SMS_RESERVATION_INTERRUPTED");
      assert.equal(smsCalls.length, 1);
      assert.equal(emailCalls.length, 0);
    });

    await t.test("manual action before submission blocks it; action during submission preserves the existing attempt", async () => {
      resetCounters();
      const before = await fixture();
      const pilot = sms(fail);
      await pilot.setPreference(before.locationId, before.phone, true);
      assert.equal((await followup(before)).created, true);
      assert.equal((await getAppointmentCommunicationFailures(database, before.locationId, undefined)).has(before.appointmentId), false);
      await processMetaLateFailureEmailFallback(before.eventId, deps(pilot));
      assert.equal(smsCalls.length, 0);
      const during = await fixture();
      const duringPilot = sms(async () => {
        assert.equal((await followup(during)).created, true);
        return fail();
      });
      await duringPilot.setPreference(during.locationId, during.phone, true);
      await processMetaLateFailureEmailFallback(during.eventId, deps(duringPilot));
      assert.equal((await state(during.eventId)).status, "failed");
      assert.equal(smsCalls.length, 1);
      assert.equal(emailCalls.length, 0);
      assert.equal((await eventFor(during.eventId)).emailErrorCode, "MANUAL_CONTACT_RECORDED");
    });

    await t.test("late WhatsApp, manual contact and contact changes between reservation and submission fence SMS", async () => {
      resetCounters();
      for (const race of ["whatsapp", "manual", "recipient"] as const) {
        const row = await fixture();
        const pilot = sms(deliver, {}, afterReservation(async () => {
          if (race === "manual") return followup(row);
          if (race === "recipient") return database.query(
            "UPDATE appointments SET customer_phone='+447700900452' WHERE id=$1", [row.appointmentId],
          );
          await storage.createMetaWebhookReceipt({
            receiptKey: "late-before-sms", providerMessageId: (await eventFor(row.eventId)).providerMessageId!,
            status: "read", errorCode: null, providerTimestamp: now, wabaId: "qa", phoneNumberId: "qa",
            payloadSummary: "{}",
          });
        }));
        await pilot.setPreference(row.locationId, row.phone, true);
        await processMetaLateFailureEmailFallback(row.eventId, deps(pilot));
        assert.equal((await state(row.eventId)).status, "suppressed");
      }
      assert.equal(smsCalls.length + emailCalls.length, 0);
    });

    await t.test("SMS delivery between email reservation and submission prevents the provider call", async () => {
      resetCounters();
      const row = await fixture();
      const pilot = sms(accept);
      await pilot.setPreference(row.locationId, row.phone, true);
      await processMetaLateFailureEmailFallback(row.eventId, deps(pilot));
      const attemptId = smsCalls[0].attemptId;
      await pilot.recordReceipt({ ...fail(), attemptId, receiptKey: "confirmed-failed" });
      const instrumented = new Proxy(storage, {
        get(target, key) {
          if (key === "claimAppointmentNotificationEmail") return async (id: number, reason?: string) => {
            const reserved = await target.claimAppointmentNotificationEmail(id, reason);
            if (reserved) await pilot.recordReceipt({ ...deliver(smsCalls[0]), attemptId, receiptKey: "late-before-email" });
            return reserved;
          };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await processMetaLateFailureEmailFallback(row.eventId, { ...deps(pilot), storage: instrumented });
      assert.equal((await state(row.eventId)).status, "delivered");
      assert.equal((await eventFor(row.eventId)).emailStatus, "not_needed");
      assert.equal(emailCalls.length, 0);
    });

    await t.test("late WhatsApp delivery after SMS submission preserves SMS history and prevents email", async () => {
      resetCounters();
      const row = await fixture();
      const pilot = sms(accept);
      await pilot.setPreference(row.locationId, row.phone, true);
      await processMetaLateFailureEmailFallback(row.eventId, deps(pilot));
      const attemptId = smsCalls[0].attemptId;
      const { receipt } = await storage.createMetaWebhookReceipt({
        receiptKey: "late-after-sms", providerMessageId: (await eventFor(row.eventId)).providerMessageId!,
        status: "delivered", errorCode: null, providerTimestamp: now, wabaId: "qa", phoneNumberId: "qa",
        payloadSummary: "{}",
      });
      await storage.applyAppointmentNotificationReceipt(row.eventId, "delivered", receipt);
      assert.equal((await state(row.eventId)).status, "accepted");
      await pilot.recordReceipt({ ...fail(), attemptId, receiptKey: "failure-after-whatsapp-delivery" });
      await processMetaLateFailureEmailFallback(row.eventId, deps(pilot));
      assert.equal((await state(row.eventId)).status, "failed");
      assert.equal((await eventFor(row.eventId)).whatsappStatus, "delivered");
      assert.equal(smsCalls.length, 1);
      assert.equal(emailCalls.length, 0);
    });

    await t.test("late WhatsApp evidence, stale revisions, QA and opt-in isolation protect the next channel", async () => {
      resetCounters();
      const pilot = sms(deliver);
      const positive = await fixture();
      await pilot.setPreference(positive.locationId, positive.phone, true);
      await storage.createMetaWebhookReceipt({
        receiptKey: "late-positive", providerMessageId: (await eventFor(positive.eventId)).providerMessageId!,
        status: "delivered", errorCode: null, providerTimestamp: now, wabaId: "qa", phoneNumberId: "qa",
        payloadSummary: "{}",
      });
      await processMetaLateFailureEmailFallback(positive.eventId, deps(pilot));
      const stale = await fixture();
      await pilot.setPreference(stale.locationId, stale.phone, true);
      await database.query("UPDATE appointments SET notification_revision=2,customer_phone='+447700900451' WHERE id=$1", [stale.appointmentId]);
      await processMetaLateFailureEmailFallback(stale.eventId, deps(pilot));
      const { rows: [newEvent] } = await database.query<{ id: number }>(`
        INSERT INTO appointment_notification_events(appointment_id,event_type,event_key,event_revision,
          appointment_start_time,whatsapp_status,email_status,error_code)
        VALUES($1,'appointment_updated',$2,2,$3,'failed','pending','META_ERROR_131026') RETURNING id
      `, [stale.appointmentId, randomUUID(), stale.starts]);
      await pilot.setPreference(stale.locationId, "+447700900451", true);
      await processMetaLateFailureEmailFallback(newEvent.id, deps(pilot));
      assert.equal((await state(newEvent.id)).status, "delivered");
      const cancelled = await fixture({ type: "appointment_cancelled" });
      await pilot.setPreference(cancelled.locationId, cancelled.phone, true);
      await processMetaLateFailureEmailFallback(cancelled.eventId, deps(pilot));
      assert.equal((await state(cancelled.eventId)).status, "delivered");
      const outside = await fixture({ phone: positive.phone, location: other.id });
      await processMetaLateFailureEmailFallback(outside.eventId, deps(pilot));
      assert.equal(await state(outside.eventId), undefined);
      const qa = await fixture();
      const campaign = randomUUID();
      await database.query("INSERT INTO beauty_qa_campaigns(id,location_id,reference,created_by_user_id) VALUES($1,$2,'QA-SMS-PILOT',$3)",
        [campaign, qa.locationId, actor.id]);
      await database.query("INSERT INTO beauty_qa_subjects(campaign_id,location_id,actor_user_id,appointment_id) VALUES($1,$2,$3,$4)",
        [campaign, qa.locationId, actor.id, qa.appointmentId]);
      await pilot.setPreference(qa.locationId, qa.phone, true);
      await processMetaLateFailureEmailFallback(qa.eventId, deps(pilot));
      assert.equal(await state(qa.eventId), undefined);
      assert.equal(smsCalls.length, 2);
      assert.equal(smsCalls[0].recipient, "+447700900451");
      assert.equal(emailCalls.length, 1);
    });

    await t.test("disabled or pre-cutover pilot preserves the existing WhatsApp to email behavior", async () => {
      resetCounters();
      const old = await fixture({ registration: new Date(now.getTime() - 3 * minute) });
      await processMetaLateFailureEmailFallback(old.eventId, deps(sms(deliver)));
      const disabled = await fixture();
      await processMetaLateFailureEmailFallback(disabled.eventId, deps(sms(deliver, { enabled: undefined })));
      assert.equal(await state(old.eventId), undefined);
      assert.equal(await state(disabled.eventId), undefined);
      assert.equal(smsCalls.length, 0);
      assert.equal(emailCalls.length, 2);
    });

    await t.test("concurrent business budget reservation applies segment, cost and contact limits", async () => {
      resetCounters();
      const pilot = sms(accept, { businessKey: "budget-test", locationIds: [main.id, other.id],
        limits: { monthlySegments: 100, monthlyCents: 8, segmentCostCents: 8 } });
      const rows = [await fixture(), await fixture({ location: other.id })];
      await Promise.all(rows.map(row => pilot.setPreference(row.locationId, row.phone, true)));
      await Promise.all(rows.map(row => processMetaLateFailureEmailFallback(row.eventId, deps(pilot))));
      const attempts = await Promise.all(rows.map(row => state(row.eventId)));
      assert.equal(smsCalls.length, 1);
      assert.equal(attempts.filter(row => row.reason === "MONTHLY_BUDGET_LIMIT").length, 1);
      assert.equal(attempts.reduce((sum, row) => sum + row.estimated_cost_cents, 0), 8);
      assert.deepEqual((await database.query(`
        SELECT threshold_pct FROM appointment_sms_budget_alerts WHERE business_key='budget-test' ORDER BY threshold_pct
      `)).rows.map(row => row.threshold_pct), [70, 90, 100]);

      const contactLimited = sms(accept, { businessKey: "contact-test", locationIds: [main.id, other.id],
        limits: { dailyPerContact: 2 } });
      const contact = "+447700900450";
      const contacts = [await fixture({ phone: contact }), await fixture({ phone: contact, location: other.id }),
        await fixture({ phone: contact })];
      await Promise.all(contacts.map(row => contactLimited.setPreference(row.locationId, row.phone, true)));
      await Promise.all(contacts.map(row => processMetaLateFailureEmailFallback(row.eventId, deps(contactLimited))));
      assert.equal((await Promise.all(contacts.map(row => state(row.eventId)))).filter(row => row.reason === "CONTACT_LIMIT").length, 1);
      assert.equal(smsCalls.length, 3);
    });
    await t.test("hourly, per-appointment, segment and WhatsApp-spike limits are enforced", async () => {
      resetCounters();
      const hourly = sms(deliver, { businessKey: "hourly-test", limits: { hourlyMessages: 1 } });
      const hour = [await fixture(), await fixture()];
      for (const row of hour) {
        await hourly.setPreference(row.locationId, row.phone, true);
        await processMetaLateFailureEmailFallback(row.eventId, deps(hourly));
      }
      assert.equal((await state(hour[1].eventId)).reason, "HOURLY_LIMIT");

      const appointmentLimited = sms(deliver, { businessKey: "appointment-test",
        limits: { perAppointment: 3, dailyPerContact: 4 } });
      const first = await fixture();
      await appointmentLimited.setPreference(first.locationId, first.phone, true);
      await processMetaLateFailureEmailFallback(first.eventId, deps(appointmentLimited));
      for (let revision = 2; revision <= 4; revision++) {
        await database.query("UPDATE appointments SET notification_revision=$2 WHERE id=$1", [first.appointmentId, revision]);
        const { rows: [event] } = await database.query<{ id: number }>(`
          INSERT INTO appointment_notification_events(appointment_id,event_type,event_key,event_revision,
            appointment_start_time,whatsapp_status,email_status,error_code)
          VALUES($1,'appointment_rescheduled',$2,$3,$4,'failed','pending','META_ERROR_131026') RETURNING id
        `, [first.appointmentId, randomUUID(), revision, first.starts]);
        await processMetaLateFailureEmailFallback(event.id, deps(appointmentLimited));
        assert.equal((await state(event.id)).reason, revision === 4 ? "APPOINTMENT_LIMIT" : null);
      }
      const segmentLimited = sms(deliver, { businessKey: "segment-test", limits: { monthlySegments: 1 } });
      const monthly = [await fixture(), await fixture()];
      for (const row of monthly) {
        await segmentLimited.setPreference(row.locationId, row.phone, true);
        await processMetaLateFailureEmailFallback(row.eventId, deps(segmentLimited));
      }
      assert.equal((await state(monthly[0].eventId)).segments, 1);
      assert.equal((await state(monthly[1].eventId)).reason, "MONTHLY_BUDGET_LIMIT");

      const spiking = sms(deliver, { businessKey: "spike-test", limits: { spikeMinimumFailures: 1, spikeFailurePercent: 50 } });
      const failed = await fixture({ attempted: true });
      await spiking.setPreference(failed.locationId, failed.phone, true);
      await processMetaLateFailureEmailFallback(failed.eventId, deps(spiking));
      assert.equal((await state(failed.eventId)).reason, "WHATSAPP_FAILURE_SPIKE");
      assert.equal(smsCalls.length, 5);
    });
    await t.test("an oversized SMS reaches the email fallback exactly once", async () => {
      resetCounters();
      const { rows: [site] } = await database.query("SELECT name FROM locations WHERE id=$1", [main.id]);
      const pilot = sms(deliver, { businessKey: "single-segment-email-fallback" });
      try {
        await database.query("UPDATE locations SET name=$2 WHERE id=$1", [main.id, "\u00e3".repeat(75)]);
        const row = await fixture();
        await pilot.setPreference(row.locationId, row.phone, true);
        await Promise.all([processMetaLateFailureEmailFallback(row.eventId, deps(pilot)),
          processMetaLateFailureEmailFallback(row.eventId, deps(pilot))]);
        assert.equal((await state(row.eventId)).reason, "SMS_CONTENT_DOES_NOT_FIT");
        assert.equal(smsCalls.length, 0);
        assert.deepEqual(emailCalls, ["client@example.test"]);
      } finally {
        await database.query("UPDATE locations SET name=$2 WHERE id=$1", [main.id, site.name]);
      }
    });
  } finally {
    await appPool?.end();
    await pool?.end();
    if (started) await stopEmbeddedPostgres(postgres, directory);
    await rm(directory, { recursive: true, force: true });
  }
});
