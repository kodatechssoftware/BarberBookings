import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { enrollAppointmentResendReceipt } from "../../server/appointment-resend-webhook";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import EmbeddedPostgres from "embedded-postgres";
import { runSchemaMigrations } from "../../server/migrations";

test("PostgreSQL scopes and deduplicates active communication alerts with a large notification history", { timeout: 120_000 }, async (t) => {
  const reservation = createServer();
  await new Promise<void>((ready, reject) => reservation.listen(0, "127.0.0.1", ready).once("error", reject));
  const address = reservation.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done) => reservation.close(() => done()));

  const password = "alert-postgres-fixture";
  const databaseDir = await mkdtemp(join(tmpdir(), "appointment-alerts-pg-"));
  const pg = new EmbeddedPostgres({
    databaseDir,
    port: address.port,
    user: "postgres",
    password,
    persistent: true,
    onLog: () => undefined,
  });
  await pg.initialise();
  await pg.start();
  try {
    Object.assign(process.env, {
      DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${address.port}/postgres`,
      DATABASE_SCHEMA: "public",
      USE_MEMORY_STORAGE: "false",
      NODE_ENV: "test",
      APP_ENV: "development",
      NOTIFICATION_OUTBOX_WORKER_ENABLED: "false",
      WHATSAPP_NOTIFICATIONS_ENABLED: "false",
      META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "false",
      MESSAGING_PROVIDER: "none",
      RESEND_API_KEY: "",
      RESEND_FROM_EMAIL: "",
      MIGRATION_DEFAULT_LOCATION_NAME: "Communication fixture",
      MIGRATION_DEFAULT_LOCATION_ADDRESS: "Local test",
      MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon",
      META_WHATSAPP_WABA_ID: "alerts-pg-waba",
      META_WHATSAPP_PHONE_NUMBER_ID: "alerts-pg-phone",
    });
    const { pool } = await import("../../server/db");
    assert.ok(pool);
    try {
      await promisify(execFile)(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "push", "--force"]);
      await runSchemaMigrations(pool, { schemaName: "public", environment: process.env });
      await pool.query(`
        INSERT INTO locations (id, name, slug) VALUES (100, 'QA location A', 'qa-a'), (101, 'QA location B', 'qa-b');
        INSERT INTO barbers (id, name, specialty) VALUES (100, 'QA barber A', 'Fixture'), (101, 'QA barber B', 'Fixture');
        INSERT INTO appointments (id, location_id, barber_id, start_time, status, customer_name, customer_phone, cancel_token, notification_revision)
        SELECT n, 100, 100, TIMESTAMP '2020-01-01' + n * INTERVAL '30 minutes', 'booked', 'QA customer', '', 'fixture-' || n, 1
        FROM generate_series(1000,25999) n;
        INSERT INTO appointments (id, location_id, barber_id, start_time, status, customer_name, customer_phone, cancel_token, notification_revision)
        VALUES (11,100,100,'2031-06-03 14:00','booked','QA','', 'fixture-11',2),
               (12,100,101,'2031-06-03 14:00','cancelled','QA','','fixture-12',2),
               (13,101,100,'2031-06-03 15:00','booked','QA','','fixture-13',2),
               (14,100,100,'2031-06-03 16:00','booked','QA','','fixture-14',2),
               (15,100,100,'2031-06-03 17:00','completed','QA','','fixture-15',2);
        INSERT INTO appointment_notification_events (appointment_id,event_type,event_key,event_revision,appointment_start_time,whatsapp_status)
        SELECT id,'appointment_confirmation','fixture-historical-'||id,1,start_time,'failed' FROM appointments WHERE id >= 1000;
        INSERT INTO appointment_notification_events (appointment_id,event_type,event_key,event_revision,appointment_start_time,whatsapp_status,email_status,provider_message_id)
        SELECT a.id, e.kind, e.key, e.rev, a.start_time, e.wa, e.email, e.wamid
        FROM (VALUES
          (11,'appointment_confirmation','old-failure',1,'failed','not_needed',NULL),
          (11,'appointment_confirmation','current-failure',2,'failed','not_needed','wamid.qa-delivery'),
          (11,'appointment_reminder_day_before','current-reminder',2,'failed','failed',NULL),
          (12,'appointment_cancelled','current-cancellation',2,'failed','sent',NULL),
          (13,'appointment_confirmation','other-location',2,'failed','not_needed',NULL),
          (14,'appointment_confirmation','superseded-failure',2,'failed','failed',NULL),
          (14,'appointment_updated','later-success',2,'delivered','not_needed',NULL),
          (15,'appointment_confirmation','ignored-completed',2,'failed','failed',NULL)
        ) e(appointment_id,kind,key,rev,wa,email,wamid)
        JOIN appointments a ON a.id=e.appointment_id ORDER BY e.key = 'later-success';
        UPDATE appointment_notification_events SET processing_completed_at = created_at
        WHERE event_key IN ('current-failure', 'other-location');
        ANALYZE appointments;
        ANALYZE appointment_notification_events;
      `);
      const { storage } = await import("../../server/storage");
      const { recordMetaWebhookStatuses } = await import("../../server/meta-webhook");
      const now = new Date("2031-06-03T08:00:00Z");
      const [historical] = (await pool.query("SELECT id, processing_started_at FROM appointment_notification_events WHERE event_key='current-failure'")).rows;
      assert.equal(historical.processing_started_at, null);
      assert.equal(await storage.claimAppointmentNotificationEvent(historical.id, now), undefined);
      assert.equal((await storage.getAppointmentNotificationEvent(historical.id))?.processingStartedAt, null);
      async function listAlerts(locationId: number, time: Date, barberId?: number) {
        const alerts = await storage.getAppointmentCommunicationAlerts(locationId, time, "postgres-test-key", barberId);
        return alerts.map(({ appointmentId, notifications }) => ({
          appointmentId,
          notifications: notifications.map(({ kind, email, whatsapp, eventId, snapshot }) => {
            assert.ok(eventId > 0);
            assert.match(snapshot, /^[a-f0-9]{64}$/);
            return { kind, email, ...(whatsapp ? { whatsapp } : {}) };
          }),
        }));
      }
      const confirmation = { kind: "confirmation", email: "not_sent" };
      const reminder = { kind: "reminder", email: "failed" };
      const timings: number[] = [];
      for (let i = 0; i < 10; i += 1) {
        const start = performance.now();
        const alerts = await listAlerts(100, now);
        timings.push(performance.now() - start);
        assert.deepEqual(alerts, [
          { appointmentId: 11, notifications: [confirmation, reminder] },
        ]);
      }
      timings.sort((a, b) => a - b);
      t.diagnostic(`25,008 event rows, 10 isolated reads: median ${timings[5].toFixed(1)} ms, max ${timings[9].toFixed(1)} ms`);
      assert.deepEqual(await listAlerts(100, now, 100), [
        { appointmentId: 11, notifications: [confirmation, reminder] },
      ]);
      assert.deepEqual(await listAlerts(101, now, 100), [
        { appointmentId: 13, notifications: [confirmation] },
      ]);
      assert.deepEqual(await listAlerts(101, now, 101), []);
      // A future booking without consent or email was never submitted. Keep the event and manual contact option.
      await pool.query(`
        INSERT INTO appointments (id, location_id, barber_id, start_time, status, customer_name, customer_phone, cancel_token, notification_revision)
        VALUES (99,100,100,'2031-06-03 18:00','booked','QA no channel','','fixture-99',2);
        INSERT INTO appointment_notification_events (appointment_id,event_type,event_key,event_revision,appointment_start_time,whatsapp_status,error_code,email_status,email_error_code,processing_completed_at)
        VALUES (99,'appointment_confirmation','no-channel-fixture',2,'2031-06-03 18:00','skipped','WHATSAPP_OPT_IN_MISSING','skipped','EMAIL_MISSING',now());
      `);
      assert.equal((await listAlerts(100, now)).some(alert => alert.appointmentId === 99), false);
      assert.equal((await storage.getAppointmentNotificationEvents(99))[0].errorCode, "WHATSAPP_OPT_IN_MISSING");
      // A standalone accepted notification must enter the SQL candidate set after ten minutes.
      await pool.query(`UPDATE appointment_notification_events SET whatsapp_status='accepted',
        whatsapp_attempted_at='2031-06-03 07:51:00', whatsapp_accepted_at='2031-06-03 07:51:00'
        WHERE event_key='current-cancellation'`);
      await pool.query(`UPDATE appointment_notification_events SET email_status='not_needed' WHERE event_key='current-cancellation'`);
      assert.equal((await listAlerts(100, now)).some(alert => alert.appointmentId === 12), false);
      assert.equal((await listAlerts(100, new Date(now.getTime()+60_000))).some(alert => alert.appointmentId === 12), true);
      await pool.query(`UPDATE appointment_notification_events SET whatsapp_status='failed', email_status='sent',
        whatsapp_attempted_at=NULL, whatsapp_accepted_at=NULL WHERE event_key='current-cancellation'`);
      const markFixture = await storage.getAppointment(11);
      const currentFailed = (await storage.getAppointmentNotificationEvents(11)).find((event) => event.eventKey === "current-failure");
      assert.ok(markFixture && currentFailed);
      const { manualWhatsAppAuditActions, manualWhatsAppAuditScope } = await import("../../server/appointment-communication");
      const audit = {
        action: manualWhatsAppAuditActions.contacted, entityType: "appointment", entityId: 11,
        actorType: "admin", actorId: 1, actorName: "Administrador", summary: "Contacto manual registado",
        metadata: manualWhatsAppAuditScope(currentFailed.id, 100),
      };
      assert.deepEqual(await Promise.all(
        Array.from({ length: 10 }, () => storage.recordManualWhatsAppAudit(markFixture, currentFailed.id, audit)),
      ), Array(10).fill(true));
      assert.equal((await storage.getManualWhatsAppAudit(11)).length, 1);
      assert.equal((await storage.getAppointmentNotificationEvents(11)).length, 3);
      assert.deepEqual(await listAlerts(100, now, 100), [{ appointmentId: 11, notifications: [reminder] }]);

      const providerId = "wamid.qa-delivery";
      const receipt = (status: string, timestamp: string) => ({
        id: providerId, status, timestamp,
        ...(status === "failed" ? { errors: [{ code: 131026 }] } : {}),
      });
      const reconcile = (statuses: ReturnType<typeof receipt>[]) => recordMetaWebhookStatuses({
        object: "whatsapp_business_account",
        entry: [{
          id: "alerts-pg-waba",
          changes: [{
            field: "messages",
            value: { metadata: { phone_number_id: "alerts-pg-phone" }, statuses },
          }],
        }],
      }, storage, async () => {});
      await Promise.all([
        reconcile([receipt("delivered", "300"), receipt("sent", "100")]),
        reconcile([receipt("failed", "200"), receipt("read", "400")]),
        reconcile([receipt("read", "400"), receipt("failed", "200")]),
      ]);
      const saved = await storage.getAppointmentNotificationEventByProviderId(providerId);
      assert.equal(saved?.whatsappStatus, "read");
      assert.equal(await storage.recordManualWhatsAppAudit(markFixture, currentFailed.id, audit), false);
      assert.equal((await storage.getManualWhatsAppAudit(11)).length, 1);
      assert.deepEqual(await listAlerts(100, now, 100), [
        { appointmentId: 11, notifications: [reminder] },
      ]);
      assert.ok(saved);
      const { defaultDependencies, processMetaLateFailureEmailFallback } = await import("../../server/appointment-notifications");
      let fallbackCalls = 0;
      const forbidden = async () => { throw new Error("Unexpected provider call"); };
      const deps = {
        ...defaultDependencies,
        processingEnabled: true,
        sendWhatsApp: forbidden,
        sendRescheduleEmail: forbidden,
        sendUpdatedEmail: forbidden,
        sendCancellationEmail: forbidden,
        sendReminderEmail: forbidden,
        sendRecurringConfirmationEmail: forbidden,
        sendConfirmationEmail: async () => {
          fallbackCalls += 1;
          return { sent: true, providerMessageId: "synthetic-email", errorCode: null };
        },
      };
      assert.equal(await processMetaLateFailureEmailFallback(saved.id, deps), "none");
      assert.equal(fallbackCalls, 0);

      await pool.query(`
        INSERT INTO appointments
          (id, location_id, barber_id, start_time, customer_name, customer_email, customer_phone, cancel_token, notification_revision)
        VALUES (16,100,100,'2031-06-03 14:30','QA customer','notification@example.test','','fixture-16',2);
        INSERT INTO appointment_notification_events
          (appointment_id,event_type,event_key,event_revision,appointment_start_time,whatsapp_status,provider_message_id,error_code)
        VALUES (16,'appointment_confirmation','fixture-fallback',2,'2031-06-03 14:30','failed','wamid.qa-fallback','META_ERROR_131026');
      `);
      const fallbackEvent = await storage.getAppointmentNotificationEventByProviderId("wamid.qa-fallback");
      assert.ok(fallbackEvent);
      const emailId = randomUUID();
      const enrolledDeps = {
        ...deps,
        enrollEmailReceipt: (id: number) => enrollAppointmentResendReceipt(pool, id, {
          RESEND_APPOINTMENT_WEBHOOK_ENABLED: "true", RESEND_APPOINTMENT_INSTALLATION: "qa-dev",
          RESEND_APPOINTMENT_WEBHOOK_SECRET: "whsec_" + randomBytes(32).toString("base64"),
        }),
        sendConfirmationEmail: async ({ resendReceiptToken }: { resendReceiptToken?: string }) => {
          fallbackCalls += 1;
          assert.ok(resendReceiptToken);
          await pool.query(`
            INSERT INTO appointment_resend_email_receipts (receipt_key,event_id,provider_message_id,status,occurred_at)
            SELECT 'fixture-resend-delivery',id,$2,'delivered',clock_timestamp()
            FROM appointment_notification_events WHERE resend_receipt_token=$1
          `, [resendReceiptToken, emailId]);
          return { sent: true, providerMessageId: emailId, errorCode: null };
        },
      };
      await Promise.all(Array.from({ length: 10 }, () => processMetaLateFailureEmailFallback(fallbackEvent.id, enrolledDeps)));
      assert.equal(fallbackCalls, 1);
      assert.equal((await storage.getAppointmentNotificationEvent(fallbackEvent.id))?.emailStatus, "sent");
      assert.deepEqual(await listAlerts(100, now, 100), [
        { appointmentId: 11, notifications: [reminder] },
      ]);
      const { readNotificationTimeline } = await import("../../server/notification-operations");
      const [visible] = await readNotificationTimeline(pool, { id: 16, locationId: 100 });
      assert.ok(visible?.activity.some(step => step.channel === "email" && step.status === "delivered"));
      assert.doesNotMatch(JSON.stringify(visible), new RegExp(emailId));
      const booking = await storage.getAppointment(16);
      assert.ok(booking);
      assert.equal(await storage.recordManualWhatsAppAudit(booking, fallbackEvent.id, {
        ...audit, entityId: booking.id, metadata: manualWhatsAppAuditScope(fallbackEvent.id, 100),
      }), false);
    } finally {
      await pool.end();
    }
  } finally {
    await stopEmbeddedPostgres(pg, databaseDir);
    await rm(databaseDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
