import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import { runSchemaMigrations } from "../../server/migrations";
import { isPendingAppointmentCommunicationFailure } from "../../shared/appointment-communications";
import { MultiServiceAppointmentValidationError } from "../../shared/multi-service-appointments";

process.env.TZ = "UTC";

async function availablePort() {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function runCommand(command: string, args: string[], environment: NodeJS.ProcessEnv) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd: process.cwd(), env: environment, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}:\n${output}`)));
  });
}

test("appointment request workflow is scoped, idempotent, atomic and concurrency-safe", { timeout: 240_000 }, async (t) => {
  const databaseDir = await mkdtemp(path.join(tmpdir(), "barberbookings-request-pg-"));
  const migrationsDirectory = await mkdtemp(path.join(tmpdir(), "barberbookings-request-migrations-"));
  const port = await availablePort();
  const password = "appointment-request-test";
  const postgres = new EmbeddedPostgres({
    databaseDir,
    port,
    user: "postgres",
    password,
    persistent: false,
    onLog: () => undefined,
    onError: () => undefined,
  });
  let started = false;
  let pool: pg.Pool | undefined;
  let applicationPool: pg.Pool | undefined;
  let timeoutPool: pg.Pool | undefined;

  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    const databaseUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
    const environment = {
      ...process.env,
      DATABASE_URL: databaseUrl,
      DATABASE_SCHEMA: "public",
      NODE_ENV: "test",
      APP_ENV: "development",
      BUSINESS_VERTICAL: "beauty",
      BEAUTY_V2_FEATURES_ENABLED: "true",
      SESSION_SECRET: "appointment-request-test-secret-at-least-32-characters",
      MIGRATION_DEFAULT_LOCATION_NAME: "Beauty Request Test",
      MIGRATION_DEFAULT_LOCATION_ADDRESS: "Test address",
      MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon",
    } satisfies NodeJS.ProcessEnv;
    Object.assign(process.env, environment);

    await runCommand(process.execPath, [path.resolve("node_modules/drizzle-kit/bin.cjs"), "push", "--force"], environment);
    pool = new pg.Pool({ connectionString: databaseUrl, max: 12 });
    // Let the canonical migrations install these objects and their trigger protections.
    await pool.query(`
      DROP TABLE IF EXISTS appointment_request_client_communications;
      ALTER TABLE appointment_requests DROP COLUMN IF EXISTS whatsapp_opt_in_at;
      DROP TABLE IF EXISTS beauty_qa_subjects;
      DROP TABLE IF EXISTS beauty_qa_campaigns;
    `);
    for (const migration of [
      "0003_appointment_notification_outbox.sql",
      "0021_appointment_availability_windows.sql",
      "0023_beauty_v2_feature_settings.sql",
      "0024_multi_service_appointment_engine.sql",
      "0025_appointment_request_approval.sql",
      "0026_parallel_service_scheduling.sql",
      "0027_admin_request_notifications.sql",
      "0028_appointment_request_proposal_communications.sql",
      "0029_appointment_communication_followups.sql",
      "0035_appointment_request_lifecycle_consistency.sql",
      "0036_beauty_qa_communication_suppression.sql",
      "0039_beauty_separated_service_scheduling.sql",
      "0040_beauty_appointment_receipts.sql",
      "0041_beauty_partial_service_overlap.sql",
      "0046_agenda_blocks.sql",
      "0047_agenda_special_hours.sql",
      "0048_beauty_pending_request_reservations.sql",
      "0049_booking_channel_consents.sql",
    ]) {
      await copyFile(path.resolve("migrations", migration), path.join(migrationsDirectory, migration));
    }
    await runSchemaMigrations(pool, { schemaName: "public", migrationsDirectory, environment });
    await pool.query(`
      INSERT INTO locations (id, name, slug, address, timezone, is_active, is_default) VALUES
        (1, 'Beauty Request Test', 'principal', 'Test address', 'Europe/Lisbon', true, true),
        (2, 'Other location', 'other', 'Other address', 'Europe/Lisbon', true, false)
      ON CONFLICT (id) DO UPDATE SET is_active = true, timezone = EXCLUDED.timezone;
      INSERT INTO users (id, display_name, email, password_hash, status) VALUES
        (1, 'Admin QA', 'admin-qa@example.test', 'test-only-password-hash', 'active'),
        (2, 'Admin QA 2', 'admin-qa-2@example.test', 'test-only-password-hash', 'active'),
        (3, 'Sem acesso', 'sem-acesso@example.test', 'test-only-password-hash', 'active')
      ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name;
      INSERT INTO user_access_scopes (user_id, location_id, preset_key)
      SELECT candidate.user_id, NULL, 'administrator'
      FROM (VALUES (1), (2)) AS candidate(user_id)
      WHERE NOT EXISTS (
        SELECT 1 FROM user_access_scopes existing
        WHERE existing.user_id = candidate.user_id AND existing.location_id IS NULL
      );
      INSERT INTO barbers (id, name, specialty, color, is_visible) VALUES
        (1, 'Ana', 'Unhas', '#111111', true),
        (2, 'Beatriz', 'Estética', '#222222', true),
        (3, 'Carla', 'Cabelo', '#333333', true)
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO services (id, name, price, duration, is_visible) VALUES
        (1, 'Manicure', 2000, 30, true),
        (2, 'Nail art', 1000, 45, true),
        (3, 'Penteado', 3000, 60, true)
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO barber_locations (barber_id, location_id, is_active) VALUES
        (1, 1, true), (2, 1, true), (3, 1, true)
      ON CONFLICT (barber_id, location_id) DO UPDATE SET is_active = true;
      INSERT INTO service_locations (
        service_id, location_id, is_active, buffer_before_minutes, buffer_after_minutes
      ) VALUES
        (1, 1, true, 10, 5),
        (2, 1, true, 5, 10),
        (3, 1, true, 15, 5)
      ON CONFLICT (service_id, location_id) DO UPDATE SET
        is_active = true,
        buffer_before_minutes = EXCLUDED.buffer_before_minutes,
        buffer_after_minutes = EXCLUDED.buffer_after_minutes;
      INSERT INTO barber_services (barber_id, service_id, location_id) VALUES
        (1, 1, 1), (2, 2, 1), (3, 3, 1)
      ON CONFLICT (barber_id, service_id, location_id) DO NOTHING;
      INSERT INTO shop_availability (location_id, day_of_week, start_time, end_time, is_open)
      SELECT 1, day, '08:00', '20:00', true FROM generate_series(0, 6) day;
      INSERT INTO business_feature_settings (feature_name, location_id, enabled) VALUES
        ('appointmentRequests', 1, true),
        ('multiServiceAppointments', 1, true),
        ('notificationDeliveryStatus', 1, true)
      ON CONFLICT (feature_name, location_id) WHERE location_id IS NOT NULL
      DO UPDATE SET enabled = true;
    `);

    const engine = await import("../../server/appointment-request-engine");
    const adminNotifications = await import("../../server/admin-request-notifications");
    const adminNotificationWorker = await import("../../server/admin-notification-worker");
    const proposalEmailWorker = await import("../../server/appointment-request-proposal-emails");
    const clientCommunicationWorker = await import("../../server/appointment-request-client-communications");
    const communicationFollowups = await import("../../server/appointment-communication-followups");
    const multiServiceEngine = await import("../../server/multi-service-appointment-engine");
    applicationPool = (await import("../../server/db")).pool;
    const options = {
      masterEnabled: true,
      businessVertical: "beauty",
      responseTokenSecret: environment.SESSION_SECRET,
      appointmentNotificationsEnabled: true,
    } as const;
    const admin = { actorType: "admin" as const, actorId: 1, actorName: "Admin QA", actorUserId: 1 };
    let sequence = 0;
    const input = (startTime: string, multi = false, executionMode: "sequential" | "parallel" = "sequential") => ({
      startTime: new Date(startTime),
      customerName: `Cliente ${++sequence}`,
      customerEmail: `cliente-${sequence}@example.test`,
      customerPhone: "+351910000001",
      whatsappOptIn: true,
      idempotencyKey: `request-key-${sequence}`,
      executionMode,
      services: multi
        ? [{ serviceId: 1, barberId: 1 }, { serviceId: 2, barberId: 2 }]
        : [{ serviceId: 1, barberId: 1 }],
    });

    await pool.query(`UPDATE business_feature_settings SET enabled = false WHERE feature_name = 'appointmentRequests'`);
    await assert.rejects(
      engine.createAppointmentRequestWithPool(pool, 1, input("2035-01-04T09:00:00.000Z"), options),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUESTS_DISABLED"
        && error.status === 404,
    );
    await pool.query(`UPDATE business_feature_settings SET enabled = true WHERE feature_name = 'appointmentRequests'`);

    const availability = await multiServiceEngine.previewSequentialAppointmentAvailabilityWithPool(pool, {
      locationId: 1,
      date: "2035-01-04",
      services: [{ serviceId: 1, barberId: 1 }, { serviceId: 2, barberId: 2 }],
      slotIntervalMinutes: 30,
      now: new Date("2035-01-01T00:00:00.000Z"),
    }, options);
    assert.equal(availability.totalPriceCents, 3000);
    assert.equal(availability.durationMinutes, 75);
    assert.ok(availability.starts.length > 0);
    await assert.rejects(
      engine.createAppointmentRequestWithPool(
        pool,
        1,
        input("2035-01-18T10:00:00.000Z", true, "parallel"),
        options,
      ),
      (error: unknown) => error instanceof multiServiceEngine.MultiServiceFeatureDisabledError,
      "the server refuses a parallel request while the location feature is disabled",
    );

    await assert.rejects(
      engine.createAppointmentRequestWithPool(
        pool,
        1,
        input("2020-01-04T10:00:00.000Z"),
        options,
      ),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_TIME_INVALID",
    );

    const rolledBackInput = input("2035-01-04T09:00:00.000Z");
    await assert.rejects(
      engine.createAppointmentRequestWithPool(pool, 1, rolledBackInput, {
        ...options,
        afterRequestNotificationCreated: async () => { throw new Error("forced request notification rollback"); },
      }),
      /forced request notification rollback/,
    );
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_requests WHERE idempotency_key = $1",
      [rolledBackInput.idempotencyKey],
    )).rows[0].count), 0);
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM admin_notifications",
    )).rows[0].count), 0);

    const simpleInput = { ...input("2035-01-04T10:00:00.000Z"), smsOptIn: true };
    const simple = await engine.createAppointmentRequestWithPool(pool, 1, simpleInput, options);
    assert.equal(simple.request.status, "pending");
    assert.equal(simple.request.segments.length, 1);
    assert.equal(Number((await pool.query("SELECT count(*) AS count FROM appointments")).rows[0].count), 0);
    const pendingRequests = await engine.listAppointmentRequestsWithPool(pool, 1, "pending", options);
    assert.ok(pendingRequests.some((request) => request.id === simple.request.id));
    assert.equal(
      pendingRequests.find((request) => request.id === simple.request.id)?.segments[0].barberName,
      "Ana",
    );
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM admin_notifications WHERE appointment_request_id = $1 AND notification_type = 'new_request'",
      [simple.request.id],
    )).rows[0].count), 1);
    const firstUserFeed = await adminNotifications.getAdminNotificationFeed(pool, 1, 1);
    const secondUserFeed = await adminNotifications.getAdminNotificationFeed(pool, 1, 2);
    assert.equal(firstUserFeed.unreadCount, 1);
    assert.equal(firstUserFeed.pendingDecisionCount, 1);
    assert.equal(secondUserFeed.unreadCount, 1);
    assert.equal(firstUserFeed.items[0].requestId, simple.request.id);
    assert.equal(await adminNotifications.markAdminNotificationRead(
      pool, 1, 1, firstUserFeed.items[0].id,
    ), true);
    assert.equal((await adminNotifications.getAdminNotificationFeed(pool, 1, 1)).unreadCount, 0);
    assert.equal((await adminNotifications.getAdminNotificationFeed(pool, 1, 2)).unreadCount, 1);
    assert.equal(await adminNotifications.markAdminNotificationRead(
      pool, 2, 1, firstUserFeed.items[0].id,
    ), false, "a user cannot mark a notification from another location");
    const simpleRetry = await engine.createAppointmentRequestWithPool(pool, 1, simpleInput, options);
    assert.equal(simpleRetry.reused, true);
    assert.equal(simpleRetry.request.id, simple.request.id);
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM admin_notifications WHERE appointment_request_id = $1 AND notification_type = 'new_request'",
      [simple.request.id],
    )).rows[0].count), 1, "idempotent request retries do not duplicate administrative notifications");
    await assert.rejects(
      engine.createAppointmentRequestWithPool(pool, 1, { ...simpleInput, customerName: "Different" }, options),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_IDEMPOTENCY_CONFLICT",
    );

    await assert.rejects(
      adminNotifications.updateRequestNotificationSettings(pool, 1, {
        emailEnabled: true,
        reminderEnabled: true,
        reminderDelayMinutes: 30,
        respectOpeningHours: true,
        recipients: [{ userId: 3, isActive: true, newRequestEmail: true, pendingReminderEmail: true }],
      }, { userId: 1, displayName: "Admin QA" }),
      /não está ativo ou não pode gerir marcações/i,
      "a user without location permission cannot be configured as a recipient",
    );
    const notificationSettings = await adminNotifications.updateRequestNotificationSettings(pool, 1, {
      emailEnabled: true,
      reminderEnabled: true,
      reminderDelayMinutes: 30,
      respectOpeningHours: true,
      recipients: [
        { userId: 1, isActive: true, newRequestEmail: true, pendingReminderEmail: true },
        { userId: 2, isActive: false, newRequestEmail: true, pendingReminderEmail: true },
      ],
    }, { userId: 1, displayName: "Admin QA" });
    assert.equal(notificationSettings.emailEnabled, true);
    assert.equal(notificationSettings.reminderEnabled, true);
    assert.equal(notificationSettings.recipients.find((recipient) => recipient.userId === 3)?.eligible, false);

    const workerRequestInput = input("2035-01-08T10:00:00.000Z");
    const workerRequest = await engine.createAppointmentRequestWithPool(pool, 1, workerRequestInput, options);
    await pool.query(`
      UPDATE admin_notifications SET email_delivery_enabled = true
      WHERE appointment_request_id = $1
    `, [workerRequest.request.id]);
    const notificationSchedule = await pool.query<{ notification_type: string; available_at: Date }>(`
      SELECT notification_type, available_at FROM admin_notifications
      WHERE appointment_request_id = $1 ORDER BY available_at, id
    `, [workerRequest.request.id]);
    assert.deepEqual(notificationSchedule.rows.map((row) => row.notification_type).sort(), ["new_request", "pending_reminder"]);
    const reminderAvailableAt = notificationSchedule.rows.find((row) => row.notification_type === "pending_reminder")!.available_at;
    const reminderLocalHour = Number(new Intl.DateTimeFormat("pt-PT", {
      timeZone: "Europe/Lisbon", hour: "2-digit", hour12: false,
    }).format(new Date(reminderAvailableAt)));
    assert.ok(reminderLocalHour >= 8 && reminderLocalHour < 20, "the reminder is deferred into an opening period");

    const sentStaffEmails: Array<{ type: string; key: string; recipient: string }> = [];
    let workerNow = new Date(Math.max(Date.now(), new Date(reminderAvailableAt).getTime()) + 1_000);
    let failedOnce = false;
    const workerDependencies: import("../../server/admin-notification-worker").AdminRequestNotificationWorkerDependencies = {
      databasePool: pool,
      processingEnabled: true,
      now: () => workerNow,
      sendEmail: async (email) => {
        sentStaffEmails.push({ type: email.notificationType, key: email.idempotencyKey, recipient: email.recipientEmail });
        if (!failedOnce && email.notificationType === "new_request") {
          failedOnce = true;
          return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
        }
        return { sent: true, providerMessageId: `mock-${sentStaffEmails.length}`, errorCode: null };
      },
    };
    await adminNotificationWorker.processPendingAdminRequestNotificationEmails(workerDependencies);
    assert.equal(sentStaffEmails.filter((email) => email.type === "new_request").length, 1);
    assert.equal(sentStaffEmails.filter((email) => email.type === "pending_reminder").length, 1);
    assert.equal(new Set(sentStaffEmails.map((email) => email.key)).size, sentStaffEmails.length, "every delivery has a deterministic recipient idempotency key");
    assert.deepEqual(new Set(sentStaffEmails.map((email) => email.recipient)), new Set(["admin-qa@example.test"]));
    assert.equal((await pool.query(`
      SELECT email_status FROM admin_notification_user_states state
      JOIN admin_notifications notification ON notification.id = state.notification_id
      WHERE notification.appointment_request_id = $1 AND notification.notification_type = 'new_request'
    `, [workerRequest.request.id])).rows[0].email_status, "retry");
    workerNow = new Date(workerNow.getTime() + 61_000);
    await adminNotificationWorker.processPendingAdminRequestNotificationEmails(workerDependencies);
    assert.equal(sentStaffEmails.filter((email) => email.type === "new_request").length, 2, "a transient failure is retried once it is due");
    assert.equal((await pool.query(`
      SELECT email_status FROM admin_notification_user_states state
      JOIN admin_notifications notification ON notification.id = state.notification_id
      WHERE notification.appointment_request_id = $1 AND notification.notification_type = 'new_request'
    `, [workerRequest.request.id])).rows[0].email_status, "sent");

    const recoveryRequest = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-01-09T10:00:00.000Z"), options,
    );
    await pool.query(`
      UPDATE admin_notifications SET email_delivery_enabled = true
      WHERE appointment_request_id = $1 AND notification_type = 'new_request'
    `, [recoveryRequest.request.id]);
    workerNow = new Date();
    await adminNotificationWorker.prepareDueAdminRequestNotificationEmails(workerDependencies);
    await pool.query(`
      UPDATE admin_notification_user_states
      SET email_status = 'sending', email_lease_started_at = $2, next_email_attempt_at = NULL
      WHERE notification_id = (
        SELECT id FROM admin_notifications WHERE appointment_request_id = $1 AND notification_type = 'new_request'
      )
    `, [recoveryRequest.request.id, new Date(workerNow.getTime() - 120_000)]);
    workerNow = new Date(workerNow.getTime() + 1_000);
    await adminNotificationWorker.processPendingAdminRequestNotificationEmails(workerDependencies);
    assert.equal((await pool.query(`
      SELECT email_status FROM admin_notification_user_states state
      JOIN admin_notifications notification ON notification.id = state.notification_id
      WHERE notification.appointment_request_id = $1 AND notification.notification_type = 'new_request'
    `, [recoveryRequest.request.id])).rows[0].email_status, "sent", "an abandoned lease is recovered after restart");

    const approvalOptions = { ...options, appointmentRemindersEnabled: true,
      now: () => new Date("2035-01-01T00:00:00.000Z") };
    const approved = await engine.approveAppointmentRequestWithPool(pool, simple.request.id, 1, admin, approvalOptions);
    assert.equal(approved.request.status, "approved");
    assert.ok(approved.request.appointmentId);
    const approvedRetry = await engine.approveAppointmentRequestWithPool(pool, simple.request.id, 1, admin, approvalOptions);
    assert.equal(approvedRetry.reused, true);
    assert.deepEqual((await pool.query("SELECT appointment_id,source,whatsapp_opt_in,sms_opt_in FROM appointment_channel_consents WHERE request_id=$1", [simple.request.id])).rows, [
      { appointment_id: approved.request.appointmentId, source: "public_request", whatsapp_opt_in: true, sms_opt_in: true }
    ]);
    assert.equal(approvedRetry.appointment.id, approved.request.appointmentId);
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointments WHERE customer_name = $1",
      [simpleInput.customerName],
    )).rows[0].count), 1);
    const approvedRequests = await engine.listAppointmentRequestsWithPool(pool, 1, "approved", options);
    assert.ok(approvedRequests.some((request) => request.id === simple.request.id));
    const allRequestsAfterApproval = await engine.listAppointmentRequestsWithPool(pool, 1, undefined, options);
    assert.ok(allRequestsAfterApproval.some((request) => request.id === simple.request.id));
    assert.equal(
      (await engine.listAppointmentRequestsWithPool(pool, 1, "pending", options))
        .some((request) => request.id === simple.request.id),
      false,
    );

    const approvedAppointmentId = Number(approved.request.appointmentId);
    assert.deepEqual((await pool.query(`
      SELECT event_revision, available_at AT TIME ZONE 'UTC' AS available_at
      FROM appointment_notification_events WHERE appointment_id = $1 AND event_type = 'appointment_reminder_day_before'
    `, [approvedAppointmentId])).rows, [
      { event_revision: 1, available_at: new Date("2035-01-03T10:00:00.000Z") },
    ]);
    const confirmationEventId = Number((await pool.query(`
      SELECT id FROM appointment_notification_events
      WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
    `, [approvedAppointmentId])).rows[0].id);

    // Cross-connection simulation of a worker restarting after the webhook has persisted a terminal receipt.
    const { DatabaseStorage } = await import("../../server/storage");
    const { recordMetaWebhookStatuses } = await import("../../server/meta-webhook");
    const notifications = await import("../../server/appointment-notifications");
    const workerStorage = new DatabaseStorage();
    const webhookStorage = new DatabaseStorage();
    const wamid = "wamid.local-pg-reconcile";
    process.env.META_WHATSAPP_WABA_ID = "test-waba";
    process.env.META_WHATSAPP_PHONE_NUMBER_ID = "test-phone";
    const receiptTimestamp = String(Math.floor(Date.now() / 1000));
    const payload = (status: string, messageId = wamid, code = 131026) => ({
      object: "whatsapp_business_account",
      entry: [{ id: "test-waba", changes: [{ field: "messages", value: { metadata: { phone_number_id: "test-phone" },
        statuses: [{ id: messageId, status, timestamp: receiptTimestamp,
          ...(status === "failed" ? { errors: [{ code }] } : {}) }] } }] }],
    });
    await workerStorage.updateAppointmentNotificationEvent(confirmationEventId, {
      providerMessageId: wamid, whatsappStatus: "accepted", whatsappAttemptedAt: new Date(Date.now() - 11 * 60_000),
      processingCompletedAt: new Date(), processingStartedAt: new Date(0),
    });
    const unconfirmed = await communicationFollowups.getAppointmentCommunicationFailures(pool, 1, [approvedAppointmentId], options);
    assert.equal(unconfirmed.get(approvedAppointmentId)?.[0].whatsappStatus, "unconfirmed");
    assert.equal((await communicationFollowups.getAppointmentCommunicationFailures(pool, 2, [approvedAppointmentId], options)).size, 0);
    await recordMetaWebhookStatuses(payload("failed"), webhookStorage, async () => {});
    assert.equal((await workerStorage.getAppointmentNotificationEvent(confirmationEventId))?.emailStatus, "pending");
    const submitted: string[] = [];
    const sendMockEmail = async (input: { idempotencyKey?: string }) => {
      submitted.push(input.idempotencyKey ?? "");
      return { sent: true, providerMessageId: "mock-pg-reconciled", errorCode: null };
    };
    const dependencies = {
      ...notifications.defaultDependencies,
      processingEnabled: true,
      whatsappEnabled: true,
      remindersEnabled: true,
      storage: workerStorage,
      sendWhatsApp: async () => { throw new Error("unexpected WhatsApp attempt"); },
      sendConfirmationEmail: sendMockEmail,
      sendCancellationEmail: sendMockEmail,
      sendUpdatedEmail: sendMockEmail,
      sendReminderEmail: sendMockEmail,
      sendRescheduleEmail: sendMockEmail,
      sendRecurringConfirmationEmail: sendMockEmail,
    };
    const workerClaim = await workerStorage.claimNextAppointmentNotificationEvent(new Date(Date.now() - 60_000));
    assert.ok(workerClaim);
    assert.equal(workerClaim.id, confirmationEventId, "restart can claim a confirmed failure after the original lease finished");
    await Promise.all([
      notifications.processClaimedAppointmentNotification(workerClaim, dependencies),
      recordMetaWebhookStatuses(payload("failed"), webhookStorage,
        (id) => notifications.processMetaLateFailureEmailFallback(id, { ...dependencies, storage: webhookStorage })),
    ]);
    assert.deepEqual(submitted, [`appointment:${approvedAppointmentId}:confirmation:1:email`]);
    await recordMetaWebhookStatuses(payload("delivered"), webhookStorage, async () => {});
    await recordMetaWebhookStatuses(payload("failed"), webhookStorage, async () => {});
    const reconciled = await workerStorage.getAppointmentNotificationEvent(confirmationEventId);
    assert.equal(reconciled?.whatsappStatus, "delivered");
    assert.equal(reconciled.emailStatus, "sent");
    assert.equal((await workerStorage.getMetaWebhookReceipts(wamid)).length, 2);
    const confirmedCommunication = (await communicationFollowups.getAppointmentCommunicationFailures(
      pool, 1, [approvedAppointmentId], options,
    )).get(approvedAppointmentId);
    assert.equal(confirmedCommunication?.[0].eventId, confirmationEventId);
    assert.equal(confirmedCommunication?.[0].whatsappStatus, "delivered");
    assert.equal(confirmedCommunication?.some(isPendingAppointmentCommunicationFailure), false);
    await workerStorage.updateAppointmentNotificationEvent(confirmationEventId, {
      providerMessageId: null, whatsappAttemptedAt: null, processingCompletedAt: null, processingStartedAt: null,
    });
    for (const nonFailureStatus of ["pending", "accepted", "sent", "delivered", "read", "unknown", "skipped"]) {
      await pool.query(`
        UPDATE appointment_notification_events
        SET whatsapp_status = $2, failed_at = NULL, updated_at = '2035-01-04 09:00:00'
        WHERE id = $1
      `, [confirmationEventId, nonFailureStatus]);
      const entries = (await communicationFollowups.getAppointmentCommunicationFailures(
        pool, 1, [approvedAppointmentId], options,
      )).get(approvedAppointmentId) ?? [];
      if (nonFailureStatus === "delivered" || nonFailureStatus === "read") {
        assert.deepEqual(entries.map((entry) => entry.whatsappStatus), [nonFailureStatus]);
        assert.equal(entries.some(isPendingAppointmentCommunicationFailure), false);
      } else {
        assert.deepEqual(entries, [], `${nonFailureStatus} without send evidence needs no follow-up`);
      }
    }
    await pool.query(`
      UPDATE appointment_notification_events
      SET whatsapp_status = 'failed', failed_at = '2035-01-04 09:01:00',
        email_status = 'sent', email_sent_at = '2035-01-04 09:02:00', updated_at = '2035-01-04 09:01:00'
      WHERE id = $1
    `, [confirmationEventId]);
    const failedCommunication = await communicationFollowups.getAppointmentCommunicationFailures(
      pool, 1, [approvedAppointmentId], options,
    );
    assert.equal(failedCommunication.get(approvedAppointmentId)?.length, 1);
    assert.equal(failedCommunication.get(approvedAppointmentId)?.[0].emailStatus, "sent");
    assert.equal(
      (await communicationFollowups.getAppointmentCommunicationFailures(pool, 2, [approvedAppointmentId], options)).size,
      0,
      "communication failures are isolated by location",
    );
    await pool.query("UPDATE appointments SET notification_revision = 2 WHERE id = $1", [approvedAppointmentId]);
    assert.equal(
      (await communicationFollowups.getAppointmentCommunicationFailures(pool, 1, [approvedAppointmentId], options)).size,
      0,
      "a failure from an obsolete notification revision is excluded",
    );
    await pool.query("UPDATE appointments SET notification_revision = 1 WHERE id = $1", [approvedAppointmentId]);
    await pool.query(`
      UPDATE business_feature_settings SET enabled = false
      WHERE feature_name = 'notificationDeliveryStatus' AND location_id = 1
    `);
    assert.equal(
      (await communicationFollowups.getAppointmentCommunicationFailures(pool, 1, [approvedAppointmentId], options)).size,
      0,
      "the location feature flag hides communication follow-ups",
    );
    await assert.rejects(
      communicationFollowups.markAppointmentCommunicationContacted(pool, {
        locationId: 1,
        appointmentId: approvedAppointmentId,
        eventId: confirmationEventId,
        contactMethod: "sms",
        actor: { userId: 1, displayName: "Admin QA" },
      }, options),
      (error: unknown) => error instanceof communicationFollowups.AppointmentCommunicationFollowupError
        && error.code === "APPOINTMENT_COMMUNICATION_FOLLOWUPS_DISABLED",
    );
    await pool.query(`
      UPDATE business_feature_settings SET enabled = true
      WHERE feature_name = 'notificationDeliveryStatus' AND location_id = 1
    `);
    const manualContact = await communicationFollowups.markAppointmentCommunicationContacted(pool, {
      locationId: 1,
      appointmentId: approvedAppointmentId,
      eventId: confirmationEventId,
      contactMethod: "sms",
      actor: { userId: 1, displayName: "Admin QA" },
      now: new Date("2035-01-04T09:03:00.000Z"),
    }, options);
    assert.equal(manualContact.created, true);
    const manualContactRetry = await communicationFollowups.markAppointmentCommunicationContacted(pool, {
      locationId: 1,
      appointmentId: approvedAppointmentId,
      eventId: confirmationEventId,
      contactMethod: "phone",
      actor: { userId: 2, displayName: "Admin QA 2" },
      now: new Date("2035-01-04T09:04:00.000Z"),
    }, options);
    assert.equal(manualContactRetry.created, false, "manual contact registration is idempotent per failed event");
    assert.equal(manualContactRetry.contactMethod, "sms", "an idempotent retry preserves the original audit fact");
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM appointment_communication_followups
      WHERE appointment_notification_event_id = $1
    `, [confirmationEventId])).rows[0].count), 1);
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM audit_logs
      WHERE action = 'appointment.communication_manual_contact_recorded'
        AND entity_type = 'appointment_notification_event' AND entity_id = $1
    `, [confirmationEventId])).rows[0].count), 1, "an idempotent retry does not duplicate the audit log");
    const contactedCommunication = await communicationFollowups.getAppointmentCommunicationFailures(
      pool, 1, [approvedAppointmentId], options,
    );
    assert.equal(contactedCommunication.get(approvedAppointmentId)?.[0].contactMethod, "sms");
    assert.equal(contactedCommunication.get(approvedAppointmentId)?.[0].contactedByName, "Admin QA");

    const additionalFailedEvents = await pool.query<{ id: number; event_type: string }>(`
      INSERT INTO appointment_notification_events (
        appointment_id, event_type, event_revision, event_key,
        appointment_start_time, whatsapp_status, failed_at, email_status,
        created_at, updated_at
      )
      SELECT appointment.id, event.event_type, appointment.notification_revision,
        'manual-contact-' || event.event_type || '-' || appointment.id,
        appointment.start_time, 'failed', event.failed_at, event.email_status,
        event.failed_at, event.failed_at
      FROM appointments appointment
      CROSS JOIN (VALUES
        ('appointment_rescheduled', '2035-01-04 09:05:00'::timestamp, 'failed'),
        ('appointment_updated', '2035-01-04 09:06:00'::timestamp, 'pending')
      ) AS event(event_type, failed_at, email_status)
      WHERE appointment.id = $1
      RETURNING id, event_type
    `, [approvedAppointmentId]);
    const phoneEventId = Number(additionalFailedEvents.rows.find(
      (event) => event.event_type === "appointment_rescheduled",
    )?.id);
    const otherEventId = Number(additionalFailedEvents.rows.find(
      (event) => event.event_type === "appointment_updated",
    )?.id);

    await pool.query(`
      INSERT INTO business_feature_settings (feature_name, location_id, enabled)
      VALUES ('notificationDeliveryStatus', 2, true)
      ON CONFLICT (feature_name, location_id) WHERE location_id IS NOT NULL
      DO UPDATE SET enabled = true
    `);
    await assert.rejects(
      communicationFollowups.markAppointmentCommunicationContacted(pool, {
        locationId: 2,
        appointmentId: approvedAppointmentId,
        eventId: phoneEventId,
        contactMethod: "phone",
        actor: { userId: 1, displayName: "Admin QA" },
      }, options),
      (error: unknown) => error instanceof communicationFollowups.AppointmentCommunicationFollowupError
        && error.code === "APPOINTMENT_COMMUNICATION_FAILURE_NOT_FOUND",
      "manual follow-up cannot cross location boundaries",
    );
    const phoneContact = await communicationFollowups.markAppointmentCommunicationContacted(pool, {
      locationId: 1,
      appointmentId: approvedAppointmentId,
      eventId: phoneEventId,
      contactMethod: "phone",
      actor: { userId: 1, displayName: "Admin QA" },
      now: new Date("2035-01-04T09:07:00.000Z"),
    }, options);
    const otherContact = await communicationFollowups.markAppointmentCommunicationContacted(pool, {
      locationId: 1,
      appointmentId: approvedAppointmentId,
      eventId: otherEventId,
      contactMethod: "other",
      actor: { userId: 1, displayName: "Admin QA" },
      now: new Date("2035-01-04T09:08:00.000Z"),
    }, options);
    assert.equal(phoneContact.contactMethod, "phone");
    assert.equal(otherContact.contactMethod, "other");
    const allContactedCommunications = await communicationFollowups.getAppointmentCommunicationFailures(
      pool, 1, [approvedAppointmentId], options,
    );
    const contactedByEvent = new Map(
      allContactedCommunications.get(approvedAppointmentId)?.map((failure) => [failure.eventId, failure]),
    );
    assert.equal(contactedByEvent.get(phoneEventId)?.contactMethod, "phone");
    assert.equal(contactedByEvent.get(phoneEventId)?.emailStatus, "failed");
    assert.equal(contactedByEvent.get(otherEventId)?.contactMethod, "other");
    assert.equal(contactedByEvent.get(otherEventId)?.emailStatus, "skipped");
    const manualContactAudit = await pool.query<{ metadata: Record<string, unknown> | string }>(`
      SELECT metadata FROM audit_logs
      WHERE action = 'appointment.communication_manual_contact_recorded'
        AND entity_type = 'appointment_notification_event'
        AND entity_id = ANY($1::int[])
      ORDER BY entity_id
    `, [[phoneEventId, otherEventId]]);
    assert.equal(manualContactAudit.rowCount, 2);
    for (const audit of manualContactAudit.rows) {
      const metadata = typeof audit.metadata === "string" ? JSON.parse(audit.metadata) : audit.metadata;
      assert.equal("phone" in metadata, false, "audit metadata must not expose the customer phone");
      assert.equal("customerPhone" in metadata, false, "audit metadata must not expose customer PII");
    }

    const multi = await engine.createAppointmentRequestWithPool(pool, 1, input("2035-01-05T10:00:00.000Z", true), options);
    const multiApproved = await engine.approveAppointmentRequestWithPool(pool, multi.request.id, 1, admin, options);
    assert.equal((await pool.query(`
      SELECT id FROM appointment_notification_events
      WHERE appointment_id = $1 AND event_type = 'appointment_reminder_day_before'
    `, [multiApproved.appointment.id])).rowCount, 0, "approval respects the disabled reminder flag");
    assert.equal(multiApproved.request.status, "approved");
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM admin_notifications
      WHERE appointment_request_id = $1 AND notification_type = 'pending_reminder' AND cancelled_at IS NULL
    `, [multi.request.id])).rows[0].count), 0, "approving a request cancels its pending reminder");
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_service_segments WHERE appointment_id = $1",
      [multiApproved.request.appointmentId],
    )).rows[0].count), 2);

    await pool.query(`
      INSERT INTO business_feature_settings (feature_name, location_id, enabled)
      VALUES ('parallelServiceScheduling', 1, true)
      ON CONFLICT (feature_name, location_id) WHERE location_id IS NOT NULL
      DO UPDATE SET enabled = true;
      INSERT INTO parallel_service_compatibilities (location_id, first_service_id, second_service_id)
      VALUES (1, 1, 2)
      ON CONFLICT DO NOTHING
    `);
    const sequentialChoicePreview = await multiServiceEngine.previewSequentialAppointmentAvailabilityWithPool(pool, {
      locationId: 1,
      date: "2035-01-16",
      executionMode: "sequential",
      services: [{ serviceId: 1, barberId: 1 }, { serviceId: 2, barberId: 2 }],
      slotIntervalMinutes: 30,
      now: new Date("2035-01-01T00:00:00.000Z"),
    }, options);
    assert.equal(sequentialChoicePreview.executionMode, "sequential");
    assert.equal(sequentialChoicePreview.parallelEligible, true);
    assert.equal(sequentialChoicePreview.sequentialDurationMinutes, 75);
    assert.equal(sequentialChoicePreview.parallelDurationMinutes, 45);
    assert.equal(sequentialChoicePreview.durationMinutes, 75);
    assert.deepEqual(sequentialChoicePreview.segments.map((segment) => segment.executionStage), [0, 1]);

    const parallelChoicePreview = await multiServiceEngine.previewSequentialAppointmentAvailabilityWithPool(pool, {
      locationId: 1,
      date: "2035-01-16",
      executionMode: "parallel",
      services: [{ serviceId: 1, barberId: 1 }, { serviceId: 2, barberId: 2 }],
      slotIntervalMinutes: 30,
      now: new Date("2035-01-01T00:00:00.000Z"),
    }, options);
    assert.equal(parallelChoicePreview.durationMinutes, 45);
    assert.deepEqual(parallelChoicePreview.segments.map((segment) => segment.executionStage), [0, 0]);

    const explicitlySequentialRequest = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      input("2035-01-16T10:00:00.000Z", true, "sequential"),
      options,
    );
    assert.deepEqual(
      explicitlySequentialRequest.request.segments.map((segment) => segment.executionStage),
      [0, 1],
    );
    const explicitlySequentialApproved = await engine.approveAppointmentRequestWithPool(
      pool, explicitlySequentialRequest.request.id, 1, admin, options,
    );
    assert.equal(explicitlySequentialApproved.appointment.durationMinutes, 75);

    const parallelRequest = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      input("2035-01-14T10:00:00.000Z", true, "parallel"),
      options,
    );
    assert.deepEqual(parallelRequest.request.segments.map((segment) => segment.executionStage), [0, 0]);
    assert.deepEqual(parallelRequest.request.segments.map((segment) => segment.startTime.toISOString()), [
      "2035-01-14T10:00:00.000Z",
      "2035-01-14T10:00:00.000Z",
    ]);

    await pool.query(`DELETE FROM parallel_service_compatibilities WHERE location_id = 1`);
    await assert.rejects(
      engine.createAppointmentRequestWithPool(
        pool,
        1,
        input("2035-01-17T10:00:00.000Z", true, "parallel"),
        options,
      ),
      (error: unknown) => error instanceof MultiServiceAppointmentValidationError
        && error.code === "MULTI_SERVICE_PARALLEL_COMPATIBILITY_INVALID",
      "request creation revalidates compatibility instead of trusting the public interface",
    );
    await assert.rejects(
      engine.approveAppointmentRequestWithPool(pool, parallelRequest.request.id, 1, admin, options),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError,
      "approval revalidates compatibility changed since the request was submitted",
    );
    assert.equal(
      (await pool.query("SELECT status FROM appointment_requests WHERE id = $1", [parallelRequest.request.id])).rows[0].status,
      "pending",
    );
    await pool.query(`
      INSERT INTO parallel_service_compatibilities (location_id, first_service_id, second_service_id)
      VALUES (1, 1, 2)
    `);
    const parallelApproved = await engine.approveAppointmentRequestWithPool(
      pool,
      parallelRequest.request.id,
      1,
      admin,
      options,
    );
    assert.equal(parallelApproved.appointment.durationMinutes, 45);
    assert.deepEqual(
      (await multiServiceEngine.getMultiServiceAppointmentSegmentsWithPool(pool, parallelApproved.appointment.id))
        .map((segment) => segment.executionStage),
      [0, 0],
    );
    for (const selection of [
      { serviceId: 1, barberId: 1 },
      { serviceId: 2, barberId: 2 },
    ]) {
      const professionalAvailability = await multiServiceEngine.previewSequentialAppointmentAvailabilityWithPool(pool, {
        locationId: 1,
        date: "2035-01-14",
        services: [selection],
        slotIntervalMinutes: 30,
        now: new Date("2035-01-01T00:00:00.000Z"),
      }, options);
      assert.equal(
        professionalAvailability.starts.includes("2035-01-14T10:00:00.000Z"),
        false,
        `the public availability hides the occupied slot for professional ${selection.barberId}`,
      );
    }

    const approvedOccupancyCount = Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_occupancy_periods WHERE appointment_id = $1",
      [parallelApproved.appointment.id],
    )).rows[0].count);
    await pool.query(`DELETE FROM parallel_service_compatibilities WHERE location_id = 1`);
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_occupancy_periods WHERE appointment_id = $1",
      [parallelApproved.appointment.id],
    )).rows[0].count), approvedOccupancyCount, "compatibility changes do not rewrite an approved appointment");
    assert.deepEqual(
      (await multiServiceEngine.getMultiServiceAppointmentSegmentsWithPool(pool, parallelApproved.appointment.id))
        .map((segment) => segment.executionStage),
      [0, 0],
      "approved execution stages remain immutable after compatibility changes",
    );
    await pool.query(`
      INSERT INTO parallel_service_compatibilities (location_id, first_service_id, second_service_id)
      VALUES (1, 1, 2)
    `);
    await pool.query(`
      UPDATE business_feature_settings
      SET enabled = false
      WHERE feature_name = 'parallelServiceScheduling' AND location_id = 1
    `);
    await assert.rejects(
      engine.createAppointmentRequestWithPool(
        pool,
        1,
        input("2035-01-22T10:00:00.000Z", true, "parallel"),
        options,
      ),
      (error: unknown) => error instanceof multiServiceEngine.MultiServiceFeatureDisabledError,
      "disabling parallel scheduling rejects new parallel requests",
    );
    const sequentialWhileParallelDisabled = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      input("2035-01-22T12:00:00.000Z", true, "sequential"),
      options,
    );
    assert.deepEqual(
      sequentialWhileParallelDisabled.request.segments.map((segment) => segment.executionStage),
      [0, 1],
      "sequential requests remain available while parallel scheduling is disabled",
    );
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_occupancy_periods WHERE appointment_id = $1",
      [parallelApproved.appointment.id],
    )).rows[0].count), approvedOccupancyCount, "existing approved parallel appointments remain intact");
    await pool.query(`
      UPDATE business_feature_settings
      SET enabled = true
      WHERE feature_name = 'parallelServiceScheduling' AND location_id = 1
    `);
    await pool.query("UPDATE appointments SET status = 'cancelled' WHERE id = $1", [parallelApproved.appointment.id]);
    assert.equal(
      (await pool.query("SELECT status FROM appointments WHERE id = $1", [parallelApproved.appointment.id])).rows[0].status,
      "cancelled",
    );
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_service_segments WHERE appointment_id = $1",
      [parallelApproved.appointment.id],
    )).rows[0].count), 2, "cancellation retains the complete parallel service history");
    for (const selection of [
      { serviceId: 1, barberId: 1 },
      { serviceId: 2, barberId: 2 },
    ]) {
      const releasedAvailability = await multiServiceEngine.previewSequentialAppointmentAvailabilityWithPool(pool, {
        locationId: 1,
        date: "2035-01-14",
        services: [selection],
        slotIntervalMinutes: 30,
        now: new Date("2035-01-01T00:00:00.000Z"),
      }, options);
      assert.equal(
        releasedAvailability.starts.includes("2035-01-14T10:00:00.000Z"),
        true,
        `cancellation restores public availability for professional ${selection.barberId}`,
      );
    }

    const proposedParallel = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      input("2035-01-15T10:00:00.000Z", true, "parallel"),
      options,
    );
    const parallelProposal = await engine.proposeAppointmentRequestTimeWithPool(pool, proposedParallel.request.id, 1, {
      startTime: new Date("2035-01-15T12:00:00.000Z"),
      expiresAt: new Date("2035-01-15T11:00:00.000Z"),
      commandKey: "parallel-proposal-command",
    }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") });
    const acceptedParallelProposal = await engine.respondToAppointmentRequestProposalWithPool(pool, {
      token: parallelProposal.responseToken,
      decision: "accept",
    }, { ...options, now: () => new Date("2035-01-02T00:00:00.000Z") });
    assert.equal(acceptedParallelProposal.appointment.durationMinutes, 45);
    assert.deepEqual(
      (await multiServiceEngine.getMultiServiceAppointmentSegmentsWithPool(pool, acceptedParallelProposal.appointment.id))
        .map((segment) => [segment.executionStage, segment.startTime.toISOString()]),
      [[0, "2035-01-15T12:00:00.000Z"], [0, "2035-01-15T12:00:00.000Z"]],
    );

    const blockedParallelProposalRequest = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-01-21T10:00:00.000Z", true, "parallel"), options,
    );
    const availableParallelProposalTimes = await engine.previewAppointmentRequestProposalAvailabilityWithPool(
      pool,
      blockedParallelProposalRequest.request.id,
      1,
      { date: "2035-01-21", slotIntervalMinutes: 30, now: new Date("2035-01-01T00:00:00.000Z") },
      options,
    );
    assert.equal(availableParallelProposalTimes.durationMinutes, 45);
    assert.deepEqual(availableParallelProposalTimes.segments.map((segment) => segment.executionStage), [0, 0]);
    assert.equal(availableParallelProposalTimes.starts.includes("2035-01-21T12:00:00.000Z"), true);
    await assert.rejects(
      engine.previewAppointmentRequestProposalAvailabilityWithPool(
        pool,
        blockedParallelProposalRequest.request.id,
        2,
        { date: "2035-01-21", slotIntervalMinutes: 30, now: new Date("2035-01-01T00:00:00.000Z") },
        options,
      ),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_NOT_FOUND",
      "proposal availability cannot cross the request location boundary",
    );
    await pool.query(`
      INSERT INTO appointments (
        location_id, barber_id, service_id, start_time, customer_name, customer_phone,
        duration_minutes, status, cancel_token
      ) VALUES (1, 2, 2, '2035-01-21 12:00:00', 'Parallel proposal blocker', '+351910000091', 45, 'booked', 'parallel-proposal-blocker')
    `);
    const blockedParallelProposalTimes = await engine.previewAppointmentRequestProposalAvailabilityWithPool(
      pool,
      blockedParallelProposalRequest.request.id,
      1,
      { date: "2035-01-21", slotIntervalMinutes: 30, now: new Date("2035-01-01T00:00:00.000Z") },
      options,
    );
    assert.equal(
      blockedParallelProposalTimes.starts.includes("2035-01-21T12:00:00.000Z"),
      false,
      "a conflict with one professional is removed from the visual proposal choices",
    );
    await assert.rejects(
      engine.proposeAppointmentRequestTimeWithPool(pool, blockedParallelProposalRequest.request.id, 1, {
        startTime: new Date("2035-01-21T12:00:00.000Z"),
        expiresAt: new Date("2035-01-21T11:00:00.000Z"),
        commandKey: "parallel-proposal-preflight-conflict",
      }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") }),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError
        && error.code === "APPOINTMENT_REQUEST_TIME_UNAVAILABLE"
        && /todos os profissionais/i.test(error.message),
      "a conflict with one professional prevents a parallel proposal from being recorded",
    );
    assert.equal(
      (await pool.query("SELECT status FROM appointment_requests WHERE id = $1", [blockedParallelProposalRequest.request.id])).rows[0].status,
      "pending",
    );
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_request_proposals WHERE request_id = $1",
      [blockedParallelProposalRequest.request.id],
    )).rows[0].count), 0);

    const blockedSequentialProposalRequest = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-01-23T10:00:00.000Z", true, "sequential"), options,
    );
    await pool.query(`
      INSERT INTO appointments (
        location_id, barber_id, service_id, start_time, customer_name, customer_phone,
        duration_minutes, status, cancel_token
      ) VALUES (1, 2, 2, '2035-01-23 12:15:00', 'Sequential proposal blocker', '+351910000092', 12, 'booked', 'sequential-proposal-blocker')
    `);
    const blockedSequentialProposalTimes = await engine.previewAppointmentRequestProposalAvailabilityWithPool(
      pool,
      blockedSequentialProposalRequest.request.id,
      1,
      { date: "2035-01-23", slotIntervalMinutes: 30, now: new Date("2035-01-01T00:00:00.000Z") },
      options,
    );
    assert.equal(blockedSequentialProposalTimes.durationMinutes, 75);
    assert.deepEqual(blockedSequentialProposalTimes.segments.map((segment) => segment.executionStage), [0, 1]);
    assert.equal(blockedSequentialProposalTimes.starts.includes("2035-01-23T12:00:00.000Z"), false);
    await assert.rejects(
      engine.proposeAppointmentRequestTimeWithPool(pool, blockedSequentialProposalRequest.request.id, 1, {
        startTime: new Date("2035-01-23T12:00:00.000Z"),
        expiresAt: new Date("2035-01-23T11:00:00.000Z"),
        commandKey: "sequential-proposal-preflight-conflict",
      }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") }),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError,
      "the proposal preflight validates every sequential offset and its buffers",
    );
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_request_proposals WHERE request_id = $1",
      [blockedSequentialProposalRequest.request.id],
    )).rows[0].count), 0);

    const outsideHoursProposalRequest = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-01-25T10:00:00.000Z", true, "sequential"), options,
    );
    await assert.rejects(
      engine.proposeAppointmentRequestTimeWithPool(pool, outsideHoursProposalRequest.request.id, 1, {
        startTime: new Date("2035-01-25T19:30:00.000Z"),
        expiresAt: new Date("2035-01-25T18:00:00.000Z"),
        commandKey: "sequential-proposal-outside-hours",
      }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") }),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError,
      "proposal preflight respects working periods and complete service duration",
    );

    const activeProposalRequest = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-01-24T09:00:00.000Z", true, "parallel"), options,
    );
    const activeProposal = await engine.proposeAppointmentRequestTimeWithPool(pool, activeProposalRequest.request.id, 1, {
      startTime: new Date("2035-01-24T10:00:00.000Z"),
      expiresAt: new Date("2035-01-24T09:30:00.000Z"),
      commandKey: "active-proposal-before-invalid-replacement",
    }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") });
    await pool.query(`
      INSERT INTO appointments (
        location_id, barber_id, service_id, start_time, customer_name, customer_phone,
        duration_minutes, status, cancel_token
      ) VALUES (1, 1, 1, '2035-01-24 14:00:00', 'Replacement blocker', '+351910000093', 30, 'booked', 'replacement-proposal-blocker')
    `);
    await assert.rejects(
      engine.proposeAppointmentRequestTimeWithPool(pool, activeProposalRequest.request.id, 1, {
        startTime: new Date("2035-01-24T14:00:00.000Z"),
        expiresAt: new Date("2035-01-24T13:00:00.000Z"),
        commandKey: "invalid-replacement-proposal",
      }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") }),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError,
    );
    assert.equal(
      (await pool.query("SELECT status FROM appointment_request_proposals WHERE id = $1", [activeProposal.proposal.id])).rows[0].status,
      "active",
      "a failed replacement leaves the previous valid proposal active",
    );
    assert.equal(
      (await pool.query("SELECT status FROM appointment_requests WHERE id = $1", [activeProposalRequest.request.id])).rows[0].status,
      "proposed",
    );

    const conflictedParallelProposalRequest = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      input("2035-01-19T10:00:00.000Z", true, "parallel"),
      options,
    );
    const conflictedParallelProposal = await engine.proposeAppointmentRequestTimeWithPool(
      pool,
      conflictedParallelProposalRequest.request.id,
      1,
      {
        startTime: new Date("2035-01-19T12:00:00.000Z"),
        expiresAt: new Date("2035-01-19T11:00:00.000Z"),
        commandKey: "parallel-proposal-conflict",
      },
      admin,
      { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") },
    );
    await pool.query(`
      INSERT INTO appointments (
        location_id, barber_id, service_id, start_time, customer_name, customer_phone,
        duration_minutes, status, cancel_token
      ) VALUES (1, 2, 2, '2035-01-19 12:00:00', 'Proposal occupier', '+351910000099', 45, 'booked', 'proposal-occupier')
    `);
    await assert.rejects(
      engine.respondToAppointmentRequestProposalWithPool(pool, {
        token: conflictedParallelProposal.responseToken,
        decision: "accept",
      }, { ...options, now: () => new Date("2035-01-02T00:00:00.000Z") }),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError,
      "proposal acceptance revalidates every professional and fails the complete request",
    );
    assert.equal(
      (await pool.query("SELECT status FROM appointment_requests WHERE id = $1", [conflictedParallelProposalRequest.request.id])).rows[0].status,
      "pending",
    );
    assert.equal(
      (await pool.query("SELECT status FROM appointment_request_proposals WHERE id = $1", [conflictedParallelProposal.proposal.id])).rows[0].status,
      "unavailable",
    );
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM admin_notifications
      WHERE appointment_request_id = $1 AND notification_type = 'proposal_unavailable'
    `, [conflictedParallelProposalRequest.request.id])).rows[0].count), 1, "an unavailable proposal notifies the location once");
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointments WHERE customer_name = $1",
      [conflictedParallelProposalRequest.request.customerName],
    )).rows[0].count), 0);
    assert.deepEqual(
      (await pool.query(
        "SELECT execution_stage FROM appointment_request_segments WHERE request_id = $1 ORDER BY position",
        [conflictedParallelProposalRequest.request.id],
      )).rows.map((row) => row.execution_stage),
      [0, 0],
      "an unavailable proposal preserves the requested parallel execution group",
    );

    const firstConcurrentParallel = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-01-20T10:00:00.000Z", true, "parallel"), options,
    );
    const secondConcurrentParallel = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-01-20T10:00:00.000Z", true, "parallel"), options,
    );
    const distinctConcurrentApprovals = await Promise.allSettled([
      engine.approveAppointmentRequestWithPool(pool, firstConcurrentParallel.request.id, 1, admin, options),
      engine.approveAppointmentRequestWithPool(pool, secondConcurrentParallel.request.id, 1, admin, options),
    ]);
    assert.equal(distinctConcurrentApprovals.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(distinctConcurrentApprovals.filter((result) => result.status === "rejected"
      && result.reason instanceof engine.AppointmentRequestAvailabilityError).length, 1);
    const concurrentParallelAppointments = await pool.query<{ id: number }>(`
      SELECT id FROM appointments WHERE customer_name = ANY($1::text[])
    `, [[firstConcurrentParallel.request.customerName, secondConcurrentParallel.request.customerName]]);
    assert.equal(concurrentParallelAppointments.rowCount, 1);
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_service_segments WHERE appointment_id = $1",
      [concurrentParallelAppointments.rows[0].id],
    )).rows[0].count), 2);
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_occupancy_periods WHERE appointment_id = $1",
      [concurrentParallelAppointments.rows[0].id],
    )).rows[0].count), 2);

    const threeServiceInput = {
      ...input("2035-02-01T10:00:00.000Z", true, "sequential"),
      services: [
        { serviceId: 1, barberId: 1 },
        { serviceId: 2, barberId: 2 },
        { serviceId: 3, barberId: 3 },
      ],
    };
    const threeServiceRequest = await engine.createAppointmentRequestWithPool(pool, 1, threeServiceInput, options);
    const threeServiceApproved = await engine.approveAppointmentRequestWithPool(
      pool, threeServiceRequest.request.id, 1, admin, options,
    );
    assert.equal(threeServiceApproved.appointment.durationMinutes, 135);
    const threeServiceId = threeServiceApproved.appointment.id;
    const threeServicePreview = await multiServiceEngine.previewMultiServiceRescheduleAvailabilityWithPool(pool, {
      appointmentId: threeServiceId,
      locationId: 1,
      expectedRevision: 0,
      date: "2035-02-02",
      slotIntervalMinutes: 30,
      now: new Date("2035-01-01T00:00:00.000Z"),
    }, options);
    assert.ok(threeServicePreview.starts.includes("2035-02-02T12:00:00.000Z"));
    assert.equal(threeServicePreview.durationMinutes, 135);
    assert.equal(threeServicePreview.totalPriceCents, 6000);
    assert.deepEqual(threeServicePreview.segments.map((segment) => segment.startOffsetMinutes), [0, 30, 75]);

    const rescheduledSequential = await multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
      appointmentId: threeServiceId,
      locationId: 1,
      expectedRevision: 0,
      startTime: new Date("2035-02-02T12:00:00.000Z"),
      reminderAvailableAt: new Date("2035-02-01T12:00:00.000Z"),
      actor: admin,
    }, options);
    assert.equal(rescheduledSequential.reused, false);
    assert.equal(rescheduledSequential.rescheduleRevision, 1);
    assert.ok(rescheduledSequential.notificationEventId);
    assert.deepEqual(
      rescheduledSequential.segments.map((segment) => [segment.executionStage, segment.startTime.toISOString()]),
      [
        [0, "2035-02-02T12:00:00.000Z"],
        [1, "2035-02-02T12:30:00.000Z"],
        [2, "2035-02-02T13:15:00.000Z"],
      ],
    );
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM appointment_occupancy_periods
      WHERE appointment_id = $1 AND start_time < '2035-02-02 00:00:00'
    `, [threeServiceId])).rows[0].count), 0, "old occupancy is released atomically");
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM appointment_notification_events
      WHERE appointment_id = $1 AND event_type = 'appointment_rescheduled'
    `, [threeServiceId])).rows[0].count), 1);
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM appointment_notification_events
      WHERE appointment_id = $1 AND event_type = 'appointment_reminder_day_before'
        AND event_revision = 2 AND available_at = '2035-02-01 12:00:00'
    `, [threeServiceId])).rows[0].count), 1, "the replacement reminder is created in the same transaction");
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM audit_logs
      WHERE entity_type = 'appointment' AND entity_id = $1 AND action = 'appointment.rescheduled'
    `, [threeServiceId])).rows[0].count), 1);

    const idempotentSequentialRetry = await multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
      appointmentId: threeServiceId,
      locationId: 1,
      expectedRevision: 0,
      startTime: new Date("2035-02-02T12:00:00.000Z"),
      actor: admin,
    }, options);
    assert.equal(idempotentSequentialRetry.reused, true);
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM appointment_notification_events
      WHERE appointment_id = $1 AND event_type = 'appointment_rescheduled'
    `, [threeServiceId])).rows[0].count), 1, "an identical retry does not duplicate the outbox event");
    await assert.rejects(
      multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
        appointmentId: threeServiceId,
        locationId: 1,
        expectedRevision: 0,
        startTime: new Date("2035-02-03T12:00:00.000Z"),
        actor: admin,
      }, options),
      (error: unknown) => error instanceof multiServiceEngine.MultiServiceRescheduleError
        && error.code === "MULTI_SERVICE_RESCHEDULE_REVISION_CONFLICT",
      "a stale revision cannot reuse the management token for a different change",
    );

    const concurrentReschedules = await Promise.allSettled([
      multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
        appointmentId: threeServiceId,
        locationId: 1,
        expectedRevision: 1,
        startTime: new Date("2035-02-06T10:00:00.000Z"),
        actor: admin,
      }, options),
      multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
        appointmentId: threeServiceId,
        locationId: 1,
        expectedRevision: 1,
        startTime: new Date("2035-02-07T10:00:00.000Z"),
        actor: admin,
      }, options),
    ]);
    assert.equal(concurrentReschedules.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(concurrentReschedules.filter((result) => result.status === "rejected"
      && result.reason instanceof multiServiceEngine.MultiServiceRescheduleError
      && result.reason.code === "MULTI_SERVICE_RESCHEDULE_REVISION_CONFLICT").length, 1);
    const afterConcurrent = await pool.query<{
      start_time: Date;
      reschedule_revision: number;
      notification_revision: number;
    }>(`SELECT start_time, reschedule_revision, notification_revision FROM appointments WHERE id = $1`, [threeServiceId]);
    assert.equal(Number(afterConcurrent.rows[0].reschedule_revision), 2);
    assert.equal(Number(afterConcurrent.rows[0].notification_revision), 3);
    const afterConcurrentSegments = await multiServiceEngine.getMultiServiceAppointmentSegmentsWithPool(pool, threeServiceId);
    assert.deepEqual(afterConcurrentSegments.map((segment) => segment.executionStage), [0, 1, 2]);
    assert.deepEqual(afterConcurrentSegments.map((segment) =>
      Math.round((segment.startTime.getTime() - new Date(afterConcurrent.rows[0].start_time).getTime()) / 60_000)), [0, 30, 75]);

    const beforeForcedRollback = await pool.query<{
      start_time: Date;
      reschedule_revision: number;
      notification_revision: number;
    }>(`SELECT start_time, reschedule_revision, notification_revision FROM appointments WHERE id = $1`, [threeServiceId]);
    const beforeForcedRollbackSegments = await multiServiceEngine.getMultiServiceAppointmentSegmentsWithPool(pool, threeServiceId);
    await assert.rejects(
      multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
        appointmentId: threeServiceId,
        locationId: 1,
        expectedRevision: 2,
        startTime: new Date("2035-02-08T10:00:00.000Z"),
        actor: admin,
      }, {
        ...options,
        afterSegmentsRescheduled: async () => { throw new Error("forced multi-service reschedule rollback"); },
      }),
      /forced multi-service reschedule rollback/,
    );
    const afterForcedRollback = await pool.query<{
      start_time: Date;
      reschedule_revision: number;
      notification_revision: number;
    }>(`SELECT start_time, reschedule_revision, notification_revision FROM appointments WHERE id = $1`, [threeServiceId]);
    assert.deepEqual(afterForcedRollback.rows[0], beforeForcedRollback.rows[0]);
    assert.deepEqual(
      (await multiServiceEngine.getMultiServiceAppointmentSegmentsWithPool(pool, threeServiceId))
        .map((segment) => segment.startTime.toISOString()),
      beforeForcedRollbackSegments.map((segment) => segment.startTime.toISOString()),
      "a failed mutation rolls back every segment",
    );

    const parallelRescheduleRequest = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-02-10T10:00:00.000Z", true, "parallel"), options,
    );
    const parallelRescheduleApproved = await engine.approveAppointmentRequestWithPool(
      pool, parallelRescheduleRequest.request.id, 1, admin, options,
    );
    const parallelRescheduleId = parallelRescheduleApproved.appointment.id;
    const rescheduledParallel = await multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
      appointmentId: parallelRescheduleId,
      locationId: 1,
      expectedRevision: 0,
      startTime: new Date("2035-02-11T12:00:00.000Z"),
      actor: admin,
    }, options);
    assert.deepEqual(
      rescheduledParallel.segments.map((segment) => [segment.executionStage, segment.startTime.toISOString()]),
      [[0, "2035-02-11T12:00:00.000Z"], [0, "2035-02-11T12:00:00.000Z"]],
      "parallel groups remain intact",
    );
    await pool.query(`
      INSERT INTO parallel_service_compatibilities (location_id, first_service_id, second_service_id)
      VALUES (1, 1, 3), (1, 2, 3)
      ON CONFLICT DO NOTHING
    `);
    const threeProfessionalParallelInput = {
      ...input("2035-02-15T10:00:00.000Z", true, "parallel"),
      services: [
        { serviceId: 1, barberId: 1 },
        { serviceId: 2, barberId: 2 },
        { serviceId: 3, barberId: 3 },
      ],
    };
    const threeProfessionalParallelRequest = await engine.createAppointmentRequestWithPool(
      pool, 1, threeProfessionalParallelInput, options,
    );
    const threeProfessionalParallelApproved = await engine.approveAppointmentRequestWithPool(
      pool, threeProfessionalParallelRequest.request.id, 1, admin, options,
    );
    const threeProfessionalParallelRescheduled = await multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
      appointmentId: threeProfessionalParallelApproved.appointment.id,
      locationId: 1,
      expectedRevision: 0,
      startTime: new Date("2035-02-16T10:00:00.000Z"),
      actor: admin,
    }, options);
    assert.equal(threeProfessionalParallelApproved.appointment.durationMinutes, 60);
    assert.deepEqual(
      threeProfessionalParallelRescheduled.segments.map((segment) => [
        segment.barberId,
        segment.executionStage,
        segment.startTime.toISOString(),
      ]),
      [
        [1, 0, "2035-02-16T10:00:00.000Z"],
        [2, 0, "2035-02-16T10:00:00.000Z"],
        [3, 0, "2035-02-16T10:00:00.000Z"],
      ],
      "three different professionals remain in the same parallel execution stage",
    );
    await pool.query(`
      INSERT INTO appointments (
        location_id, barber_id, service_id, start_time, customer_name, customer_phone,
        duration_minutes, status, cancel_token
      ) VALUES (1, 2, 2, '2035-02-12 12:00:00', 'Reschedule blocker', '+351910000094', 45, 'booked', 'reschedule-blocker')
    `);
    const parallelBeforeConflict = await pool.query(`
      SELECT start_time, reschedule_revision, notification_revision
      FROM appointments WHERE id = $1
    `, [parallelRescheduleId]);
    const parallelSegmentsBeforeConflict = await multiServiceEngine.getMultiServiceAppointmentSegmentsWithPool(pool, parallelRescheduleId);
    await assert.rejects(
      multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
        appointmentId: parallelRescheduleId,
        locationId: 1,
        expectedRevision: 1,
        startTime: new Date("2035-02-12T12:00:00.000Z"),
        actor: admin,
      }, options),
      (error: unknown) => error instanceof multiServiceEngine.MultiServiceConflictError,
      "a conflict affecting one professional rejects the complete parallel move",
    );
    assert.deepEqual((await pool.query(`
      SELECT start_time, reschedule_revision, notification_revision
      FROM appointments WHERE id = $1
    `, [parallelRescheduleId])).rows[0], parallelBeforeConflict.rows[0]);
    assert.deepEqual(
      (await multiServiceEngine.getMultiServiceAppointmentSegmentsWithPool(pool, parallelRescheduleId))
        .map((segment) => segment.startTime.toISOString()),
      parallelSegmentsBeforeConflict.map((segment) => segment.startTime.toISOString()),
    );

    const calendar = await import("../../server/calendar-timezone");
    const postDstStart = calendar.calendarDateTimeToInstant({
      year: 2035, month: 3, day: 25, hour: 9, minute: 0, second: 0,
    }, "Europe/Lisbon");
    const dstReschedule = await multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
      appointmentId: parallelRescheduleId,
      locationId: 1,
      expectedRevision: 1,
      startTime: postDstStart,
      actor: admin,
    }, options);
    assert.equal(new Intl.DateTimeFormat("pt-PT", {
      timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(dstReschedule.startTime), "09:00");
    assert.ok(dstReschedule.segments.every((segment) => segment.startTime.getTime() === postDstStart.getTime()));
    const beforeExpiredTokenAttempt = await pool.query(`
      SELECT start_time, reschedule_revision, notification_revision
      FROM appointments WHERE id = $1
    `, [parallelRescheduleId]);
    await assert.rejects(
      multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool, {
        appointmentId: parallelRescheduleId,
        locationId: 1,
        expectedRevision: 2,
        startTime: new Date("2035-03-27T10:00:00.000Z"),
        requireFutureCurrentStart: true,
        actor: { actorType: "client", actorName: "Cliente" },
      }, {
        ...options,
        now: () => new Date("2035-03-26T10:00:00.000Z"),
      }),
      (error: unknown) => error instanceof multiServiceEngine.MultiServiceRescheduleError
        && error.code === "MULTI_SERVICE_RESCHEDULE_TOKEN_EXPIRED",
      "a public reschedule token expires when the current appointment starts",
    );
    assert.deepEqual((await pool.query(`
      SELECT start_time, reschedule_revision, notification_revision
      FROM appointments WHERE id = $1
    `, [parallelRescheduleId])).rows, beforeExpiredTokenAttempt.rows);

    const partiallyOccupied = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      input("2035-01-05T14:00:00.000Z", true),
      options,
    );
    await pool.query(`
      INSERT INTO appointments (
        location_id, barber_id, service_id, start_time, customer_name, customer_phone,
        duration_minutes, status, cancel_token
      ) VALUES (1, 2, 2, '2035-01-05 14:30:00', 'Second segment occupier',
        '+351910000098', 45, 'booked', 'second-segment-occupier-token')
    `);
    await assert.rejects(
      engine.approveAppointmentRequestWithPool(pool, partiallyOccupied.request.id, 1, admin, options),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError,
    );
    assert.equal(
      Number((await pool.query(
        "SELECT count(*) AS count FROM appointments WHERE customer_name = $1",
        [partiallyOccupied.request.customerName],
      )).rows[0].count),
      0,
    );

    const occupied = await engine.createAppointmentRequestWithPool(pool, 1, input("2035-01-06T10:00:00.000Z"), options);
    await pool.query(`
      INSERT INTO appointments (
        location_id, barber_id, service_id, start_time, customer_name, customer_phone,
        duration_minutes, status, cancel_token
      ) VALUES (1, 1, 1, '2035-01-06 10:00:00', 'Occupier', '+351910000099', 30, 'booked', 'occupier-token')
    `);
    const initiallyUnavailable = input("2035-01-06T10:00:00.000Z");
    await assert.rejects(
      engine.createAppointmentRequestWithPool(pool, 1, initiallyUnavailable, options),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError,
      "an impossible initial request is rejected without reserving anything",
    );
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_requests WHERE customer_name = $1",
      [initiallyUnavailable.customerName],
    )).rows[0].count), 0);
    await assert.rejects(
      engine.approveAppointmentRequestWithPool(pool, occupied.request.id, 1, admin, options),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError,
    );
    assert.equal((await pool.query("SELECT status FROM appointment_requests WHERE id = $1", [occupied.request.id])).rows[0].status, "pending");
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointments WHERE customer_name = $1",
      [occupied.request.customerName],
    )).rows[0].count), 0);

    const elapsed = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      input("2035-01-06T12:00:00.000Z"),
      options,
    );
    await assert.rejects(
      engine.approveAppointmentRequestWithPool(pool, elapsed.request.id, 1, admin, {
        ...options,
        now: () => new Date("2035-01-06T12:01:00.000Z"),
      }),
      (error: unknown) => error instanceof engine.AppointmentRequestAvailabilityError,
    );
    assert.equal(
      (await pool.query("SELECT status FROM appointment_requests WHERE id = $1", [elapsed.request.id])).rows[0].status,
      "pending",
    );

    const refused = await engine.createAppointmentRequestWithPool(pool, 1, input("2035-01-07T10:00:00.000Z"), options);
    const refusedResult = await engine.refuseAppointmentRequestWithPool(
      pool,
      refused.request.id,
      1,
      { reason: "Sem disponibilidade" },
      admin,
      { ...options, now: () => new Date(refused.request.createdAt) },
    );
    assert.equal(refusedResult.request.status, "refused");
    assert.ok(
      (await engine.listAppointmentRequestsWithPool(pool, 1, "refused", options))
        .some((request) => request.id === refused.request.id),
    );
    assert.ok(
      (await engine.listAppointmentRequestsWithPool(pool, 1, undefined, options))
        .some((request) => request.id === refused.request.id),
    );
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM admin_notifications
      WHERE appointment_request_id = $1 AND notification_type = 'pending_reminder' AND cancelled_at IS NULL
    `, [refused.request.id])).rows[0].count), 0, "refusing a request cancels its reminder");
    assert.equal((await pool.query(`
      SELECT email_status FROM appointment_request_client_communications
      WHERE request_id = $1 AND communication_type = 'request_refused'
    `, [refused.request.id])).rows[0].email_status, "disabled", "client lifecycle delivery is fail-closed by default");
    await assert.rejects(
      engine.approveAppointmentRequestWithPool(pool, refused.request.id, 1, admin, options),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_TRANSITION_INVALID",
    );

    const emailRequest = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      input("2035-02-01T10:00:00.000Z"),
      options,
    );
    const emailProposal = await engine.proposeAppointmentRequestTimeWithPool(pool, emailRequest.request.id, 1, {
      startTime: new Date("2035-02-01T12:00:00.000Z"),
      expiresAt: new Date("2035-02-03T12:00:00.000Z"),
      commandKey: "proposal-email-command",
    }, admin, {
      ...options,
      proposalEmailsEnabled: true,
      now: () => new Date("2035-01-30T00:00:00.000Z"),
    });
    const emailStateBefore = (await pool.query<{
      email_status: string;
      payload_snapshot: Record<string, unknown>;
    }>(`
      SELECT proposal.email_status, event.payload_snapshot
      FROM appointment_request_proposals proposal
      INNER JOIN appointment_notification_events event
        ON event.appointment_request_id = proposal.request_id AND event.event_type = 'appointment_request_time_proposed'
      WHERE proposal.id = $1
    `, [emailProposal.proposal.id])).rows[0];
    assert.equal(emailStateBefore.email_status, "pending");
    assert.doesNotMatch(
      JSON.stringify(emailStateBefore.payload_snapshot),
      new RegExp(emailProposal.responseToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      "proposal tokens must never be persisted in notification payloads",
    );
    assert.equal("responseToken" in emailStateBefore.payload_snapshot, false);

    let proposalEmailNow = new Date("2035-01-30T00:00:00.000Z");
    let proposalEmailAttempts = 0;
    const sentProposalEmails: import("../../server/email").AppointmentRequestProposalEmailParams[] = [];
    const proposalEmailDependencies: import("../../server/appointment-request-proposal-emails").AppointmentRequestProposalEmailWorkerDependencies = {
      databasePool: pool,
      processingEnabled: true,
      responseTokenSecret: environment.SESSION_SECRET,
      publicBaseUrl: "https://beauty.example.test",
      now: () => proposalEmailNow,
      sendEmail: async (email) => {
        sentProposalEmails.push(email);
        proposalEmailAttempts += 1;
        return proposalEmailAttempts === 1
          ? { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_ERROR" }
          : { sent: true, providerMessageId: `proposal-message-${proposalEmailAttempts}`, errorCode: null };
      },
    };
    assert.equal(await proposalEmailWorker.processNextAppointmentRequestProposalEmail(proposalEmailDependencies), true);
    assert.equal((await pool.query("SELECT email_status FROM appointment_request_proposals WHERE id = $1", [emailProposal.proposal.id])).rows[0].email_status, "retry");
    proposalEmailNow = new Date(proposalEmailNow.getTime() + 61_000);
    assert.equal(await proposalEmailWorker.processNextAppointmentRequestProposalEmail(proposalEmailDependencies), true);
    const sentEmailState = (await pool.query<{
      email_status: string;
      email_attempts: number;
      email_provider_message_id: string;
    }>(`
      SELECT email_status, email_attempts, email_provider_message_id
      FROM appointment_request_proposals WHERE id = $1
    `, [emailProposal.proposal.id])).rows[0];
    assert.equal(sentEmailState.email_status, "sent");
    assert.equal(Number(sentEmailState.email_attempts), 2);
    assert.equal(sentProposalEmails[1].responseUrl, `https://beauty.example.test/appointment-request/proposal#token=${encodeURIComponent(emailProposal.responseToken)}`);
    assert.match(sentProposalEmails[1].idempotencyKey, /:email:1$/);
    assert.equal(sentProposalEmails[1].services[0].name, "Manicure");

    const copiedLink = await proposalEmailWorker.getAppointmentRequestProposalSecureLink(
      pool,
      emailRequest.request.id,
      1,
      admin,
      { responseTokenSecret: environment.SESSION_SECRET, publicBaseUrl: "https://beauty.example.test" },
    );
    assert.equal(copiedLink.url, sentProposalEmails[1].responseUrl, "copy and email actions regenerate the same secure token");
    await assert.rejects(
      proposalEmailWorker.getAppointmentRequestProposalSecureLink(
        pool,
        emailRequest.request.id,
        1,
        admin,
        { responseTokenSecret: "rotated-secret-that-is-at-least-32-characters", publicBaseUrl: "https://beauty.example.test" },
      ),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_PROPOSAL_TOKEN_ROTATED",
      "rotating the token secret fails closed instead of issuing a different link",
    );
    await assert.rejects(
      proposalEmailWorker.getAppointmentRequestProposalSecureLink(
        pool,
        emailRequest.request.id,
        2,
        admin,
        { responseTokenSecret: environment.SESSION_SECRET, publicBaseUrl: "https://beauty.example.test" },
      ),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_PROPOSAL_NOT_FOUND",
      "a proposal link cannot cross the request location boundary",
    );
    const detailOptions = { ...options, now: () => proposalEmailNow };
    assert.equal((await engine.getAppointmentRequestWithPool(
      pool, emailRequest.request.id, 1, { ...detailOptions, proposalEmailsEnabled: false },
    ))?.activeProposal?.communication.canResendEmail, false);
    assert.equal((await engine.getAppointmentRequestWithPool(
      pool, emailRequest.request.id, 1, { ...detailOptions, proposalEmailsEnabled: true },
    ))?.activeProposal?.communication.canResendEmail, true);
    await assert.rejects(proposalEmailWorker.requeueAppointmentRequestProposalEmail(
      pool, emailRequest.request.id, 1, admin, { enabled: false, now: proposalEmailNow },
    ), { code: "APPOINTMENT_REQUEST_PROPOSAL_EMAIL_DISABLED" });
    const operational = await engine.getAppointmentRequestWithPool(
      pool, emailRequest.request.id, 1, { ...detailOptions, proposalEmailsEnabled: true },
    );
    assert.equal(operational?.activeProposal?.communication.emailStatus, "sent");
    assert.doesNotMatch(JSON.stringify(operational?.activeProposal?.communication),
      /emailAttempts|emailErrorCode|emailDeliveryRevision|proposal-message-/);
    assert.doesNotMatch(JSON.stringify(operational?.clientCommunications), /emailAttempts|emailErrorCode|emailProviderMessageId/);
    const concurrentRequeues = await Promise.all([
      proposalEmailWorker.requeueAppointmentRequestProposalEmail(
        pool,
        emailRequest.request.id,
        1,
        admin,
        { enabled: true, now: proposalEmailNow },
      ),
      proposalEmailWorker.requeueAppointmentRequestProposalEmail(
        pool,
        emailRequest.request.id,
        1,
        admin,
        { enabled: true, now: proposalEmailNow },
      ),
    ]);
    assert.deepEqual(concurrentRequeues.map((result) => result.emailDeliveryRevision), [2, 2]);
    assert.equal(concurrentRequeues.filter((result) => result.reused).length, 1, "concurrent resend clicks queue one delivery revision");
    assert.equal((await engine.getAppointmentRequestWithPool(
      pool, emailRequest.request.id, 1, { ...detailOptions, proposalEmailsEnabled: true },
    ))?.activeProposal?.communication.canResendEmail, false, "an email already queued cannot be requeued from the UI");
    assert.equal(await proposalEmailWorker.processNextAppointmentRequestProposalEmail(proposalEmailDependencies), true);
    assert.match(sentProposalEmails.at(-1)!.idempotencyKey, /:email:2$/);
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM audit_logs
      WHERE entity_type = 'appointment_request' AND entity_id = $1
        AND action IN ('appointment_request.proposal_link_copied', 'appointment_request.proposal_email_requeued')
    `, [emailRequest.request.id])).rows[0].count), 2);

    const leaseRequest = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      input("2035-02-02T10:00:00.000Z"),
      options,
    );
    const leaseProposal = await engine.proposeAppointmentRequestTimeWithPool(pool, leaseRequest.request.id, 1, {
      startTime: new Date("2035-02-02T12:00:00.000Z"),
      expiresAt: new Date("2035-02-04T12:00:00.000Z"),
      commandKey: "proposal-email-lease-command",
    }, admin, {
      ...options,
      proposalEmailsEnabled: true,
      now: () => proposalEmailNow,
    });
    await pool.query(`
      UPDATE appointment_request_proposals
      SET email_status = 'sending', email_lease_started_at = $2, next_email_attempt_at = NULL
      WHERE id = $1
    `, [leaseProposal.proposal.id, new Date(proposalEmailNow.getTime() - 120_000)]);
    assert.equal(await proposalEmailWorker.processNextAppointmentRequestProposalEmail(proposalEmailDependencies, 60_000), true);
    assert.equal((await pool.query(
      "SELECT email_status FROM appointment_request_proposals WHERE id = $1",
      [leaseProposal.proposal.id],
    )).rows[0].email_status, "sent", "an expired worker lease is recovered after restart");

    const missingEmailInput = { ...input("2035-02-03T10:00:00.000Z"), customerEmail: null };
    const missingEmailRequest = await engine.createAppointmentRequestWithPool(pool, 1, missingEmailInput, options);
    const missingEmailProposal = await engine.proposeAppointmentRequestTimeWithPool(pool, missingEmailRequest.request.id, 1, {
      startTime: new Date("2035-02-03T12:00:00.000Z"),
      expiresAt: new Date("2035-02-05T12:00:00.000Z"),
      commandKey: "proposal-email-missing-command",
    }, admin, { ...options, proposalEmailsEnabled: true, now: () => proposalEmailNow });
    assert.equal(missingEmailProposal.proposal.communication.emailStatus, "missing");
    await assert.rejects(
      proposalEmailWorker.requeueAppointmentRequestProposalEmail(
        pool,
        missingEmailRequest.request.id,
        1,
        admin,
        { enabled: true, now: proposalEmailNow },
      ),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_PROPOSAL_EMAIL_MISSING",
    );

    const proposed = await engine.createAppointmentRequestWithPool(pool, 1, input("2035-01-08T10:00:00.000Z"), options);
    const proposal = await engine.proposeAppointmentRequestTimeWithPool(pool, proposed.request.id, 1, {
      startTime: new Date("2035-01-08T12:00:00.000Z"),
      expiresAt: new Date("2035-01-08T11:00:00.000Z"),
      commandKey: "proposal-command-accept",
    }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") });
    assert.equal(proposal.proposal.communication.emailStatus, "disabled", "proposal email delivery is fail-closed by default");
    assert.ok(
      (await engine.listAppointmentRequestsWithPool(pool, 1, "proposed", options))
        .some((request) => request.id === proposed.request.id),
    );
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM admin_notifications
      WHERE appointment_request_id = $1 AND notification_type = 'pending_reminder' AND cancelled_at IS NULL
    `, [proposed.request.id])).rows[0].count), 0, "a proposal is not treated as an unanswered pending request");
    const publicProposal = await engine.inspectAppointmentRequestProposalWithPool(
      pool,
      proposal.responseToken,
      { ...options, now: () => new Date("2035-01-02T00:00:00.000Z") },
    );
    assert.equal(publicProposal.status, "active");
    assert.equal(publicProposal.services[0].name, "Manicure");
    assert.equal("customerName" in publicProposal, false);
    const accepted = await engine.respondToAppointmentRequestProposalWithPool(pool, {
      token: proposal.responseToken,
      decision: "accept",
    }, { ...options, appointmentRemindersEnabled: true, now: () => new Date("2035-01-02T00:00:00.000Z") });
    assert.equal(accepted.request.status, "approved");
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM admin_notifications
      WHERE appointment_request_id = $1 AND notification_type = 'pending_reminder' AND cancelled_at IS NULL
    `, [proposed.request.id])).rows[0].count), 0, "accepting a proposal leaves no pending reminder");
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM admin_notifications
      WHERE appointment_request_id = $1 AND notification_type = 'proposal_accepted'
    `, [proposed.request.id])).rows[0].count), 1, "accepting a proposal notifies the location once");
    assert.equal(new Date(accepted.appointment.startTime).toISOString(), "2035-01-08T12:00:00.000Z");
    const acceptedRetry = await engine.respondToAppointmentRequestProposalWithPool(pool, {
      token: proposal.responseToken,
      decision: "accept",
    }, { ...options, appointmentRemindersEnabled: true, now: () => new Date("2035-01-02T00:00:00.000Z") });
    assert.equal(acceptedRetry.reused, true);
    assert.deepEqual((await pool.query(`
      SELECT event_revision, available_at AT TIME ZONE 'UTC' AS available_at
      FROM appointment_notification_events WHERE appointment_id = $1 AND event_type = 'appointment_reminder_day_before'
    `, [accepted.appointment.id])).rows, [
      { event_revision: 1, available_at: new Date("2035-01-07T12:00:00.000Z") },
    ]);
    const acceptedDetail = await engine.getAppointmentRequestWithPool(pool, proposed.request.id, 1, options);
    assert.equal(acceptedDetail?.requestedStartTime.toISOString(), "2035-01-08T10:00:00.000Z");
    assert.equal(acceptedDetail?.confirmedAppointment?.startTime.toISOString(), "2035-01-08T12:00:00.000Z");
    assert.equal(acceptedDetail?.confirmedAppointment?.segments[0].professionalName, "Ana");

    const rejected = await engine.createAppointmentRequestWithPool(pool, 1, input("2035-01-09T10:00:00.000Z"), options);
    const rejectedProposal = await engine.proposeAppointmentRequestTimeWithPool(pool, rejected.request.id, 1, {
      startTime: new Date("2035-01-09T12:00:00.000Z"),
      expiresAt: new Date("2035-01-09T11:00:00.000Z"),
      commandKey: "proposal-command-reject",
    }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") });
    const rejectedResponse = await engine.respondToAppointmentRequestProposalWithPool(pool, {
      token: rejectedProposal.responseToken,
      decision: "reject",
    }, { ...options, now: () => new Date("2035-01-02T00:00:00.000Z") });
    assert.equal(rejectedResponse.request.status, "pending");
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM admin_notifications
      WHERE appointment_request_id = $1 AND notification_type = 'pending_reminder' AND cancelled_at IS NULL
    `, [rejected.request.id])).rows[0].count), 1, "rejecting a proposal schedules one fresh pending reminder");
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM admin_notifications
      WHERE appointment_request_id = $1 AND notification_type = 'proposal_rejected'
    `, [rejected.request.id])).rows[0].count), 1, "rejecting a proposal notifies the location once");

    const replaced = await engine.createAppointmentRequestWithPool(pool, 1, input("2035-01-10T10:00:00.000Z"), options);
    const firstProposal = await engine.proposeAppointmentRequestTimeWithPool(pool, replaced.request.id, 1, {
      startTime: new Date("2035-01-10T12:00:00.000Z"),
      expiresAt: new Date("2035-01-10T11:00:00.000Z"),
      commandKey: "proposal-command-first",
    }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") });
    await engine.proposeAppointmentRequestTimeWithPool(pool, replaced.request.id, 1, {
      startTime: new Date("2035-01-10T14:00:00.000Z"),
      expiresAt: new Date("2035-01-10T13:00:00.000Z"),
      commandKey: "proposal-command-second",
    }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") });
    await assert.rejects(
      engine.respondToAppointmentRequestProposalWithPool(pool, {
        token: firstProposal.responseToken,
        decision: "accept",
      }, { ...options, now: () => new Date("2035-01-02T00:00:00.000Z") }),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_PROPOSAL_STALE",
    );

    const expiring = await engine.createAppointmentRequestWithPool(pool, 1, input("2035-01-11T10:00:00.000Z"), options);
    const expiringProposal = await engine.proposeAppointmentRequestTimeWithPool(pool, expiring.request.id, 1, {
      startTime: new Date("2035-01-11T12:00:00.000Z"),
      expiresAt: new Date("2035-01-03T00:00:00.000Z"),
      commandKey: "proposal-command-expired",
    }, admin, { ...options, now: () => new Date("2035-01-01T00:00:00.000Z") });
    await assert.rejects(
      proposalEmailWorker.getAppointmentRequestProposalSecureLink(
        pool,
        expiring.request.id,
        1,
        admin,
        {
          responseTokenSecret: environment.SESSION_SECRET,
          publicBaseUrl: "https://beauty.example.test",
          now: new Date("2035-01-04T00:00:00.000Z"),
        },
      ),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_PROPOSAL_EXPIRED",
      "expired proposals cannot produce a new copyable link",
    );
    await assert.rejects(
      engine.respondToAppointmentRequestProposalWithPool(pool, {
        token: expiringProposal.responseToken,
        decision: "accept",
      }, { ...options, now: () => new Date("2035-01-04T00:00:00.000Z") }),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_PROPOSAL_EXPIRED",
    );
    assert.equal((await pool.query("SELECT status FROM appointment_requests WHERE id = $1", [expiring.request.id])).rows[0].status, "pending");

    await engine.expireDueAppointmentRequestProposalsWithPool(pool, {
      ...options,
      now: () => new Date("2035-03-01T00:00:00.000Z"),
    });
    const automaticExpiryRequest = await engine.createAppointmentRequestWithPool(
      pool,
      1,
      { ...input("2035-03-03T10:00:00.000Z"), whatsappOptIn: false },
      { ...options, clientLifecycleEmailsEnabled: true },
    );
    assert.equal(automaticExpiryRequest.request.whatsappOptIn, false);
    assert.equal(automaticExpiryRequest.request.whatsappOptInAt, null, "optional WhatsApp consent is never inferred");
    const receivedCommunication = (await pool.query(`
      SELECT email_status FROM appointment_request_client_communications
      WHERE request_id = $1 AND communication_type = 'request_received'
    `, [automaticExpiryRequest.request.id])).rows[0];
    assert.equal(receivedCommunication.email_status, "pending");
    const sentLifecycleEmails: import("../../server/email").AppointmentRequestLifecycleEmailParams[] = [];
    let lifecycleNow = new Date("2035-03-01T00:00:00.000Z");
    let lifecycleAttempts = 0;
    const lifecycleDependencies: import("../../server/appointment-request-client-communications").AppointmentRequestClientEmailWorkerDependencies = {
      databasePool: pool,
      processingEnabled: true,
      now: () => lifecycleNow,
      sendEmail: async (email) => {
        sentLifecycleEmails.push(email);
        lifecycleAttempts += 1;
        return lifecycleAttempts === 1
          ? { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_TIMEOUT" }
          : { sent: true, providerMessageId: "lifecycle-email-2", errorCode: null };
      },
    };
    assert.equal(await clientCommunicationWorker.processNextAppointmentRequestClientEmail(lifecycleDependencies), true);
    assert.equal((await pool.query(`
      SELECT email_status FROM appointment_request_client_communications
      WHERE request_id = $1 AND communication_type = 'request_received'
    `, [automaticExpiryRequest.request.id])).rows[0].email_status, "retry");
    lifecycleNow = new Date(lifecycleNow.getTime() + 61_000);
    assert.equal(await clientCommunicationWorker.processNextAppointmentRequestClientEmail(lifecycleDependencies), true);
    assert.equal(sentLifecycleEmails[0].communicationType, "request_received");
    assert.equal(sentLifecycleEmails[0].idempotencyKey, sentLifecycleEmails[1].idempotencyKey);
    const automaticProposal = await engine.proposeAppointmentRequestTimeWithPool(pool, automaticExpiryRequest.request.id, 1, {
      startTime: new Date("2035-03-03T12:00:00.000Z"),
      expiresAt: new Date("2035-03-02T12:00:00.000Z"),
      commandKey: "automatic-expiry-command",
    }, admin, {
      ...options,
      clientLifecycleEmailsEnabled: true,
      now: () => new Date("2035-03-01T00:00:00.000Z"),
    });
    const expiryRuns = await Promise.all([
      engine.expireNextDueAppointmentRequestProposalWithPool(pool, {
        ...options,
        clientLifecycleEmailsEnabled: true,
        now: () => new Date("2035-03-02T12:01:00.000Z"),
      }),
      engine.expireNextDueAppointmentRequestProposalWithPool(pool, {
        ...options,
        clientLifecycleEmailsEnabled: true,
        now: () => new Date("2035-03-02T12:01:00.000Z"),
      }),
    ]);
    assert.equal(expiryRuns.filter(Boolean).length, 1, "concurrent expiration workers claim the proposal once");
    assert.equal((await pool.query(
      "SELECT status FROM appointment_request_proposals WHERE id = $1",
      [automaticProposal.proposal.id],
    )).rows[0].status, "expired");
    assert.equal((await pool.query(
      "SELECT status FROM appointment_requests WHERE id = $1",
      [automaticExpiryRequest.request.id],
    )).rows[0].status, "pending");
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM appointment_request_events
      WHERE request_id = $1 AND event_type = 'proposal_expired'
    `, [automaticExpiryRequest.request.id])).rows[0].count), 1);
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM admin_notifications
      WHERE appointment_request_id = $1 AND notification_type = 'proposal_expired'
    `, [automaticExpiryRequest.request.id])).rows[0].count), 1);
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM appointment_request_client_communications
      WHERE request_id = $1 AND communication_type = 'proposal_expired'
    `, [automaticExpiryRequest.request.id])).rows[0].count), 1);
    await assert.rejects(
      engine.respondToAppointmentRequestProposalWithPool(pool, {
        token: automaticProposal.responseToken,
        decision: "accept",
      }, { ...options, now: () => new Date("2035-03-02T12:02:00.000Z") }),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUEST_PROPOSAL_EXPIRED",
    );
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count FROM appointments WHERE customer_name = $1
    `, [automaticExpiryRequest.request.customerName])).rows[0].count), 0);

    const rollback = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-01-12T10:00:00.000Z", true, "parallel"), options,
    );
    await assert.rejects(
      engine.approveAppointmentRequestWithPool(pool, rollback.request.id, 1, admin, {
        ...options,
        afterAppointmentCreated: async () => { throw new Error("forced request rollback"); },
      }),
      /forced request rollback/,
    );
    assert.equal((await pool.query("SELECT status FROM appointment_requests WHERE id = $1", [rollback.request.id])).rows[0].status, "pending");
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointments WHERE customer_name = $1",
      [rollback.request.customerName],
    )).rows[0].count), 0);
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count
      FROM appointment_service_segments segment
      JOIN appointments appointment ON appointment.id = segment.appointment_id
      WHERE appointment.customer_name = $1
    `, [rollback.request.customerName])).rows[0].count), 0);
    assert.equal(Number((await pool.query(`
      SELECT count(*) AS count
      FROM appointment_occupancy_periods occupancy
      JOIN appointments appointment ON appointment.id = occupancy.appointment_id
      WHERE appointment.customer_name = $1
    `, [rollback.request.customerName])).rows[0].count), 0);

    const timedOutRequest = await engine.createAppointmentRequestWithPool(
      pool, 1, input("2035-03-03T10:00:00.000Z"), options,
    );
    const blockingClient = await pool.connect();
    await blockingClient.query("BEGIN");
    await blockingClient.query("SELECT id FROM appointment_requests WHERE id = $1 FOR UPDATE", [timedOutRequest.request.id]);
    timeoutPool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    const configuredTimeoutClient = await timeoutPool.connect();
    await configuredTimeoutClient.query("SET statement_timeout = '150ms'");
    configuredTimeoutClient.release();
    try {
      await assert.rejects(
        engine.approveAppointmentRequestWithPool(timeoutPool, timedOutRequest.request.id, 1, admin, options),
        (error: unknown) => (error as { code?: string }).code === "57014",
        "a real PostgreSQL statement timeout must abort approval",
      );
    } finally {
      await blockingClient.query("ROLLBACK");
      blockingClient.release();
    }
    assert.equal(
      (await pool.query("SELECT status FROM appointment_requests WHERE id = $1", [timedOutRequest.request.id])).rows[0].status,
      "pending",
    );
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointments WHERE customer_name = $1",
      [timedOutRequest.request.customerName],
    )).rows[0].count), 0, "a database timeout cannot leave a partial appointment");

    const concurrentRequest = await engine.createAppointmentRequestWithPool(pool, 1, input("2035-01-13T10:00:00.000Z"), options);
    const concurrentApprovals = await Promise.all([
      engine.approveAppointmentRequestWithPool(pool, concurrentRequest.request.id, 1, admin, options),
      engine.approveAppointmentRequestWithPool(pool, concurrentRequest.request.id, 1, admin, options),
    ]);
    assert.equal(new Set(concurrentApprovals.map((result) => result.appointment.id)).size, 1);
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointments WHERE customer_name = $1",
      [concurrentRequest.request.customerName],
    )).rows[0].count), 1);

    await assert.rejects(
      engine.getAppointmentRequestWithPool(pool, concurrentRequest.request.id, 2, options),
      (error: unknown) => error instanceof engine.AppointmentRequestError
        && error.code === "APPOINTMENT_REQUESTS_DISABLED",
    );
    const full = await engine.getAppointmentRequestWithPool(pool, concurrentRequest.request.id, 1, options);
    assert.equal(full?.confirmedAppointment?.id, concurrentApprovals[0].appointment.id);
    assert.ok(full?.history.some((event: { event_type: string }) => event.event_type === "request_approved"));
    assert.equal(
      full?.history.find((event: { event_type: string }) => event.event_type === "request_approved")?.actor_name,
      "Admin QA",
    );
    assert.ok(Number((await pool.query(
      "SELECT count(*) AS count FROM audit_logs WHERE entity_type = 'appointment_request'",
    )).rows[0].count) > 0);
    const requestOutbox = await pool.query(`
      SELECT processing_completed_at, whatsapp_status, email_status
      FROM appointment_notification_events WHERE appointment_request_id IS NOT NULL
    `);
    assert.ok(requestOutbox.rowCount && requestOutbox.rowCount > 0);
    assert.ok(requestOutbox.rows.every((event) => event.processing_completed_at
      && event.whatsapp_status === "skipped" && event.email_status === "skipped"));
    assert.equal(Number((await pool.query(
      "SELECT count(*) AS count FROM appointment_request_segments WHERE request_id = $1",
      [simple.request.id],
    )).rows[0].count), 1, "legacy-compatible single-service requests keep their snapshot without creating a service set");

    await t.test("agreed time confirmation preserves the requested services and commits exactly one decision", async () => {
      const db = pool!;
      const agreedOptions = { ...options, now: () => new Date("2041-01-01T10:00:00Z"), appointmentRemindersEnabled: true };
      const admin2 = { ...admin, actorId: 2, actorName: "Admin QA 2", actorUserId: 2 };
      await db.query(`
        INSERT INTO barber_services (barber_id, service_id, location_id)
        VALUES (2, 1, 1), (3, 1, 1), (3, 2, 1) ON CONFLICT DO NOTHING
      `);
      const create = (day: number, multi = false, mode: "sequential" | "parallel" = "sequential") =>
        engine.createAppointmentRequestWithPool(db, 1, input(`2041-01-${day}T09:00:00Z`, multi, mode), agreedOptions);
      const decision = (req: { revision: number }, day: number, barberIds: number[], time = "11:00") => ({
        revision: req.revision, startTime: new Date(`2041-01-${day}T${time}:00Z`), barberIds,
      });
      const confirm = (id: number, command: ReturnType<typeof decision>, actor = admin) =>
        engine.confirmAgreedAppointmentRequestTimeWithPool(db, id, 1, command, actor, agreedOptions);
      const expectCode = (code: string) => (error: unknown) =>
        error instanceof Error && "code" in error && error.code === code;
      const propose = (id: number, day: number) => engine.proposeAppointmentRequestTimeWithPool(db, id, 1, {
        startTime: new Date(`2041-01-${day}T13:00:00Z`), expiresAt: new Date("2041-01-20T00:00:00Z"),
        commandKey: `agreed-original-proposal-${id}`,
      }, admin, agreedOptions);
      const counts = async (id: number) => (await db.query(`
        SELECT request.appointment_id,
          (SELECT count(*)::int FROM appointments WHERE customer_name = request.customer_name) AS bookings,
          (SELECT count(*)::int FROM appointment_notification_events
            WHERE appointment_id = request.appointment_id AND event_type = 'appointment_confirmation') AS confirmations,
          (SELECT count(*)::int FROM appointment_request_events
            WHERE request_id = request.id AND to_status = 'approved' AND event_type IN ('request_approved', 'proposal_accepted')) AS decisions
        FROM appointment_requests request WHERE id = $1
      `, [id])).rows[0];

      const simpleAgreed = (await create(10)).request;
      const command = decision(simpleAgreed, 10, [2]);
      const professionals = await engine.listAgreedAppointmentRequestProfessionalsWithPool(db, simpleAgreed.id, 1, agreedOptions);
      assert.deepEqual(professionals.map(({ id }) => id), [1, 2, 3]);
      await assert.rejects(engine.listAgreedAppointmentRequestProfessionalsWithPool(db, simpleAgreed.id, 2, agreedOptions),
        expectCode("APPOINTMENT_REQUEST_NOT_FOUND"));
      await assert.rejects(confirm(simpleAgreed.id, { ...command, barberIds: [1, 2] }),
        expectCode("APPOINTMENT_REQUEST_PROFESSIONALS_INVALID"));
      await assert.rejects(confirm(simpleAgreed.id, decision(simpleAgreed, 10, [2], "07:00")),
        expectCode("APPOINTMENT_REQUEST_TIME_UNAVAILABLE"));
      const [first, second] = await Promise.all([confirm(simpleAgreed.id, command), confirm(simpleAgreed.id, command, admin2)]);
      assert.equal(first.appointment.id, second.appointment.id);
      assert.deepEqual([first.reused, second.reused].sort(), [false, true]);
      assert.deepEqual(await counts(simpleAgreed.id), {
        appointment_id: first.appointment.id, bookings: 1, confirmations: 1, decisions: 1,
      });
      // Discard the original response and repeat the same command after commit.
      assert.equal((await confirm(simpleAgreed.id, command)).appointment.id, first.appointment.id);
      await assert.rejects(confirm(simpleAgreed.id, decision(simpleAgreed, 10, [1])),
        expectCode("APPOINTMENT_REQUEST_TRANSITION_INVALID"));
      const simpleDetail = await engine.getAppointmentRequestWithPool(db, simpleAgreed.id, 1, agreedOptions);
      assert.equal(simpleDetail?.segments[0].barberId, 1, "original request is an immutable snapshot");
      assert.equal(simpleDetail?.confirmedAppointment?.startTime.toISOString(), command.startTime.toISOString());
      assert.equal(simpleDetail?.confirmedAppointment?.segments[0].professionalName, "Beatriz");
      const history = simpleDetail?.history.find((event) => event.event_type === "request_approved");
      assert.ok(history?.actor_name && history.created_at);
      assert.deepEqual(history.metadata, { approvalMode: "agreed_time" });
      const audit = await db.query(`
        SELECT actor_user_id, created_at FROM audit_logs WHERE entity_type = 'appointment_request'
          AND entity_id = $1 AND action = 'appointment_request.agreed_time_confirmed'
      `, [simpleAgreed.id]);
      assert.equal(audit.rowCount, 1);
      assert.equal(audit.rows[0].actor_user_id, first.reused ? 2 : 1);
      assert.ok(audit.rows[0].created_at);
      assert.equal(Number((await db.query(`
        SELECT count(*) FROM appointment_notification_events
        WHERE appointment_id = $1 AND event_type = 'appointment_reminder_day_before'
      `, [first.appointment.id])).rows[0].count), 1);

      const sequential = (await create(11, true)).request;
      const proposed = await propose(sequential.id, 11);
      await assert.rejects(confirm(sequential.id, decision(sequential, 11, [3, 2])),
        expectCode("APPOINTMENT_REQUEST_REVISION_STALE"));
      const plan = await engine.previewAppointmentRequestProposalAvailabilityWithPool(db, sequential.id, 1, {
        date: "2041-01-11", slotIntervalMinutes: 30, barberIds: [3, 2], now: agreedOptions.now(),
      }, agreedOptions);
      assert.deepEqual(plan.segments.map((segment) => segment.barberName), ["Carla", "Beatriz"]);
      assert.equal(plan.durationMinutes, 75);
      assert.equal(plan.totalPriceCents, 3000);
      const other = (await create(11)).request;
      await confirm(other.id, decision(other, 11, [2], "12:00"));
      await assert.rejects(confirm(sequential.id, decision(proposed.request, 11, [3, 2])),
        expectCode("APPOINTMENT_REQUEST_TIME_UNAVAILABLE"));
      const stillProposed = await engine.getAppointmentRequestWithPool(db, sequential.id, 1, agreedOptions);
      assert.equal(stillProposed?.revision, proposed.request.revision);
      assert.equal(stillProposed?.activeProposal?.status, "active");
      assert.deepEqual(await counts(sequential.id), { appointment_id: null, bookings: 0, confirmations: 0, decisions: 0 });
      await assert.rejects(engine.confirmAgreedAppointmentRequestTimeWithPool(
        db, sequential.id, 1, decision(proposed.request, 11, [3, 2], "15:00"), admin, {
          ...agreedOptions,
          afterAppointmentCreated: async () => { throw new Error("test: fail before commit"); },
        },
      ), /test: fail before commit/);
      assert.equal((await engine.getAppointmentRequestWithPool(db, sequential.id, 1, agreedOptions))?.activeProposal?.status, "active");
      assert.deepEqual(await counts(sequential.id), { appointment_id: null, bookings: 0, confirmations: 0, decisions: 0 });
      const alternate = await confirm(sequential.id, decision(proposed.request, 11, [3, 2], "15:00"));
      assert.equal((await counts(sequential.id)).confirmations, 1);
      const confirmed = await engine.getAppointmentRequestWithPool(db, sequential.id, 1, agreedOptions);
      assert.equal(confirmed?.activeProposal, null);
      assert.deepEqual(confirmed?.confirmedAppointment?.segments.map(({ professionalName, executionStage }) =>
        [professionalName, executionStage]), [["Carla", 0], ["Beatriz", 1]]);
      assert.ok(confirmed?.history.some((event) => event.event_type === "proposal_replaced"));
      assert.equal((await counts(sequential.id)).appointment_id, alternate.appointment.id);
      await assert.rejects(engine.respondToAppointmentRequestProposalWithPool(db, {
        token: proposed.responseToken, decision: "accept",
      }, agreedOptions), expectCode("APPOINTMENT_REQUEST_PROPOSAL_STALE"));

      await db.query(`
        INSERT INTO business_feature_settings (feature_name, location_id, enabled)
        VALUES ('parallelServiceScheduling', 1, true)
        ON CONFLICT (feature_name, location_id) WHERE location_id IS NOT NULL DO UPDATE SET enabled = true;
        INSERT INTO parallel_service_compatibilities (location_id, first_service_id, second_service_id)
        VALUES (1, 1, 2) ON CONFLICT DO NOTHING;
      `);
      for (const [index, agreementWins] of [true, false].entries()) {
        const day = 12 + index;
        const parallel = (await create(day, true, "parallel")).request;
        const waitableProposal = await propose(parallel.id, day);
        await assert.rejects(confirm(parallel.id, decision(waitableProposal.request, day, [3, 3])),
          expectCode("APPOINTMENT_REQUEST_TIME_UNAVAILABLE"));
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>((resolve) => { enter = resolve; });
        const held = new Promise<void>((resolve) => { release = resolve; });
        const holdCommit = { ...agreedOptions, afterAppointmentCreated: async () => { enter(); await held; } };
        const agree = (opts: typeof agreedOptions) => engine.confirmAgreedAppointmentRequestTimeWithPool(
          db, parallel.id, 1, decision(waitableProposal.request, day, [3, 2]), admin, opts,
        );
        const accept = (opts: typeof agreedOptions) => engine.respondToAppointmentRequestProposalWithPool(
          db, { token: waitableProposal.responseToken, decision: "accept" }, opts,
        );
        const winner = agreementWins ? agree(holdCommit) : accept(holdCommit);
        await Promise.race([entered, winner]);
        const loser = agreementWins ? accept(agreedOptions) : agree(agreedOptions);
        const rejected = assert.rejects(loser, expectCode(agreementWins
          ? "APPOINTMENT_REQUEST_PROPOSAL_STALE" : "APPOINTMENT_REQUEST_TRANSITION_INVALID"));
        let waitedForRequestLock = false;
        const deadline = Date.now() + 3_000;
        try {
          while (!waitedForRequestLock && Date.now() < deadline) {
            const { rows } = await db.query<{ waiting: boolean }>(`
              SELECT EXISTS (
                SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                  AND wait_event_type = 'Lock' AND query LIKE '%"appointment_requests"%FOR UPDATE%'
              ) AS waiting
            `);
            waitedForRequestLock = rows[0].waiting;
            if (!waitedForRequestLock) await new Promise((resolve) => setTimeout(resolve, 20));
          }
        } finally {
          release();
        }
        await Promise.all([winner, rejected]);
        assert.ok(waitedForRequestLock, "the competing flow waited for the request lock");
        const result = await engine.getAppointmentRequestWithPool(db, parallel.id, 1, agreedOptions);
        assert.deepEqual(result?.confirmedAppointment?.segments.map(({ executionStage }) => executionStage), [0, 0]);
        assert.deepEqual(await counts(parallel.id), {
          appointment_id: result?.appointmentId, bookings: 1, confirmations: 1, decisions: 1,
        });
      }
    });

    await t.test("separated plans reserve only service intervals and keep one atomic booking through proposal and reschedule", async () => {
      const db = pool!;
      const now = () => new Date("2042-01-01T10:00:00Z");
      const opts = { ...options, now, appointmentRemindersEnabled: true };
      await db.query(`INSERT INTO barber_services (barber_id, service_id, location_id)
        VALUES (1, 3, 1) ON CONFLICT DO NOTHING`);
      const starts = (day: number, ...hours: number[]) => hours
        .map((hour) => new Date(`2042-01-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`));
      const selected = [{ serviceId: 1, barberId: 1 }, { serviceId: 2, barberId: 2 }, { serviceId: 3, barberId: 1 }];
      const originalStarts = starts(10, 9, 13, 17);
      const draft = { ...input(originalStarts[0].toISOString()), executionMode: "separated" as const,
        services: selected, segmentStarts: originalStarts };
      await assert.rejects(engine.createAppointmentRequestWithPool(db, 1, draft, opts), /horário/i);
      await db.query(`INSERT INTO beauty_separated_service_offers (location_id, service_id)
        VALUES (1, 1), (1, 2), (1, 3)`);
      const preview = await multiServiceEngine.previewSequentialAppointmentAvailabilityWithPool(db, {
        locationId: 1, date: "2042-01-10", services: selected, executionMode: "separated",
        slotIntervalMinutes: 30, now: now(),
      }, opts);
      assert.ok(preview.segmentStarts?.[2].includes(originalStarts[2].toISOString()));
      assert.equal(preview.segmentStarts?.length, 3);
      await assert.rejects(engine.createAppointmentRequestWithPool(db, 1, {
        ...draft, idempotencyKey: "cross-day-separated", segmentStarts: [originalStarts[0], originalStarts[1], starts(11, 9)[0]],
      }, opts), { code: "MULTI_SERVICE_SEPARATED_SCHEDULE_INVALID" });
      const [created, copy] = await Promise.all([
        engine.createAppointmentRequestWithPool(db, 1, draft, opts),
        engine.createAppointmentRequestWithPool(db, 1, draft, opts),
      ]);
      assert.equal(created.request.id, copy.request.id);
      assert.deepEqual([created.reused, copy.reused].sort(), [false, true]);
      assert.equal(created.request.appointmentId, null);
      const originalId = created.request.id;
      const newProposalStarts = starts(10, 10, 14, 17);
      const proposed = await engine.proposeAppointmentRequestTimeWithPool(db, originalId, 1, {
        startTime: newProposalStarts[0], segmentStarts: newProposalStarts,
        expiresAt: starts(9, 12)[0], commandKey: "propose-three-separated",
      }, admin, opts);
      const presentation = await engine.inspectAppointmentRequestProposalWithPool(db, proposed.responseToken, opts);
      assert.equal(presentation.status, "active");
      if (presentation.status !== "active") throw new Error("Expected active proposal");
      assert.deepEqual(presentation.services.map(({ startTime }) => startTime), newProposalStarts);
      assert.deepEqual(presentation.services.map(({ priceCents }) => priceCents), [2000, 1000, 3000]);

      const occupy = (startTime: Date, customerName: string) => multiServiceEngine.createMultiServiceAppointmentWithPool(db, {
        locationId: 1, startTime, customerName, customerPhone: "+351919000003",
        cancelToken: customerName, services: [{ serviceId: 1, barberId: 1 }],
      }, { ...opts, minimumSegments: 1 });
      const { rows: [blocker] } = await db.query<{ id: number }>(`
        INSERT INTO appointments (location_id, barber_id, start_time, customer_name, customer_phone, duration_minutes, cancel_token, status)
        VALUES (1, 1, '2042-01-10 17:00:00', 'AUSÊNCIA QA SEPARADOS', '', 60, 'separated-late-absence', 'booked')
        RETURNING id
      `);
      await assert.rejects(engine.respondToAppointmentRequestProposalWithPool(db, {
        token: proposed.responseToken, decision: "accept",
      }, opts), /horário/i);
      const pending = await engine.getAppointmentRequestWithPool(db, originalId, 1, opts);
      assert.equal(pending?.appointmentId, null);
      assert.equal(pending?.status, "pending");
      assert.equal(Number((await db.query("SELECT count(*) FROM appointments WHERE customer_name = $1", [draft.customerName])).rows[0].count), 0);
      await assert.rejects(db.query(`
        UPDATE appointment_requests SET status = 'approved', decided_at = now(), appointment_id = $2 WHERE id = $1
      `, [originalId, blocker.id]), { code: "23514" });

      const agreedStarts = [...starts(10, 9, 13), new Date("2042-01-10T18:30:00Z")];
      const confirmed = await engine.confirmAgreedAppointmentRequestTimeWithPool(db, originalId, 1, {
        revision: pending!.revision, startTime: agreedStarts[0], segmentStarts: agreedStarts, barberIds: [1, 2, 1],
      }, admin, opts);
      const appointmentId = confirmed.appointment.id;
      const confirmedDetails = await engine.getAppointmentRequestWithPool(db, originalId, 1, opts);
      assert.equal(confirmedDetails?.finalEndTime?.toISOString(), new Date("2042-01-10T19:30:00Z").toISOString());
      assert.equal(confirmedDetails?.finalPriceCents, 6000);
      assert.ok(confirmedDetails?.finalProfessionals);
      const persisted = await db.query(`
        SELECT duration_minutes, service_price_cents_snapshot FROM appointments WHERE id = $1
      `, [appointmentId]);
      assert.deepEqual(persisted.rows, [{ duration_minutes: 135, service_price_cents_snapshot: 6000 }]);
      const { rows: [confirmation] } = await db.query<{ id: number }>(`
        SELECT id FROM appointment_notification_events WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
      `, [appointmentId]);
      const { buildBookingConfirmationEmail, buildAppointmentReminderEmail } = await import("../../server/email");
      const simulatedMeta: string[] = [];
      const simulatedEmails: string[] = [];
      const separatedWorker = {
        ...dependencies,
        now,
        sendWhatsApp: async (message: import("../../server/whatsapp").MetaAppointmentTemplateParams) => {
          simulatedMeta.push(message.serviceName);
          return {
            outcome: "failed" as const, provider: "meta" as const, templateName: "local-separate",
            providerMessageId: null, providerStatus: "failed", responseStatus: 400, errorCode: "131026",
          };
        },
        sendConfirmationEmail: async (message: Parameters<typeof buildBookingConfirmationEmail>[0]) => {
          simulatedEmails.push(buildBookingConfirmationEmail(message).html);
          const reminder = buildAppointmentReminderEmail(message).html;
          assert.match(reminder, /18:30–19:30/);
          return { sent: true, providerMessageId: "mock-separated-confirmation", errorCode: null };
        },
      };
      await notifications.processAppointmentNotification(confirmation.id, separatedWorker);
      await notifications.processAppointmentNotification(confirmation.id, separatedWorker);
      assert.equal(simulatedMeta.length, 1);
      assert.match(simulatedMeta[0], /09:00-09:30, 13:00-13:45, 18:30-19:30/);
      assert.equal(simulatedEmails.length, 1);
      assert.match(simulatedEmails[0], /18:30–19:30/);
      assert.doesNotMatch(simulatedEmails[0], /Adicionar ao Google Calendar/);
      assert.equal(Number((await db.query("SELECT count(*) FROM appointment_occupancy_periods WHERE appointment_id = $1", [appointmentId])).rows[0].count), 3);
      const inTheGap = await occupy(starts(10, 11)[0], "booking-in-free-interval");
      assert.ok(inTheGap.appointment.id);
      await assert.rejects(occupy(agreedStarts[2], "blocked-by-third-segment"), { code: "MULTI_SERVICE_APPOINTMENT_CONFLICT" });
      await assert.rejects(db.query(`
        UPDATE appointment_service_segments SET start_time = CASE position
          WHEN 0 THEN timestamp '2042-01-10 09:00:00' WHEN 1 THEN timestamp '2042-01-10 09:30:00'
          ELSE timestamp '2042-01-10 10:15:00' END WHERE appointment_id = $1
      `, [appointmentId]), { code: "23514" });

      const move = starts(11, 9, 14, 18);
      const reschedule = { appointmentId, locationId: 1, expectedRevision: 0, startTime: move[0], segmentStarts: move };
      const moved = await multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(db, reschedule, opts);
      assert.deepEqual(moved.segments.map(({ startTime, barberId }) => [startTime, barberId]), move.map((time, index) => [time, selected[index].barberId]));
      assert.equal((await multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(db, reschedule, opts)).reused, true);
      await assert.rejects(multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(db, {
        ...reschedule, segmentStarts: starts(11, 9, 15, 18),
      }, opts), { code: "MULTI_SERVICE_RESCHEDULE_REVISION_CONFLICT" });
      const newStartsSameArrival = starts(11, 9, 13, 18);
      const movedAgain = await multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(db, {
        ...reschedule, expectedRevision: 1, segmentStarts: newStartsSameArrival,
      }, { ...opts, appointmentNotificationsEnabled: true });
      assert.equal(movedAgain.rescheduleRevision, 2);
      assert.deepEqual(movedAgain.segments.map(({ startTime }) => startTime), newStartsSameArrival);
      await db.query("UPDATE appointments SET status = 'cancelled' WHERE id = $1", [appointmentId]);
      assert.equal(Number((await db.query("SELECT count(*) FROM appointment_occupancy_periods WHERE appointment_id = $1", [appointmentId])).rows[0].count), 0);
      assert.ok((await occupy(move[2], "released-last-interval")).appointment.id);
      assert.equal(Number((await db.query(`
        SELECT count(*) FROM appointment_notification_events WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
      `, [appointmentId])).rows[0].count), 1);
      await db.query("UPDATE appointments SET status = 'cancelled' WHERE id = $1", [blocker.id]);
      const manualInput = {
        customerName: "Cliente QA Manual Sem Contacto", customerPhone: "", whatsappOptIn: false,
        commandKey: "9b801bd6-9d05-4d60-913a-a7397b59d2d3", services: selected.slice(0, 2),
        segmentStarts: starts(12, 9, 17),
      };
      const [manual, retry] = await Promise.all([
        engine.createManualSeparatedAppointmentWithPool(db, 1, manualInput, admin, opts),
        engine.createManualSeparatedAppointmentWithPool(db, 1, manualInput, admin, opts),
      ]);
      assert.equal(manual.appointment.id, retry.appointment.id);
      assert.deepEqual([manual.reused, retry.reused].sort(), [false, true]);
      const manualEvents = await db.query(`
        SELECT event_type FROM appointment_notification_events WHERE appointment_id = $1 ORDER BY event_type
      `, [manual.appointment.id]);
      assert.deepEqual(manualEvents.rows.map(({ event_type }) => event_type),
        ["appointment_confirmation", "appointment_reminder_day_before"]);
    });

    await t.test("manual contact fences fallback before the provider boundary and only for the current event", async () => {
      submitted.length = 0;
      const noFallback = async () => {};
      const lateFallback = (id: number) => notifications.processMetaLateFailureEmailFallback(
        id, { ...dependencies, storage: webhookStorage },
      );
      const mark = (appointmentId: number, eventId: number, locationId = 1) =>
        communicationFollowups.markAppointmentCommunicationContacted(pool!, {
          appointmentId, eventId, locationId, actor: { userId: 1, displayName: "Admin QA", actorType: "admin" },
          contactMethod: "phone",
        }, options);
      const prepareReceipt = async (eventId: number, messageId: string) => {
        await workerStorage.updateAppointmentNotificationEvent(eventId, {
          whatsappStatus: "accepted", providerMessageId: messageId,
          whatsappAttemptedAt: new Date(Date.now() - 11 * 60_000),
          processingStartedAt: new Date(0), processingCompletedAt: new Date(),
        });
      };
      for (const [index, order] of ["manual-first", "failure-first", "reserved", "in-flight", "email-accepted"].entries()) {
        const request = await engine.createAppointmentRequestWithPool(
          pool!, 1, input(`2040-01-0${index + 2}T10:00:00.000Z`), options,
        );
        const { appointment } = await engine.approveAppointmentRequestWithPool(pool!, request.request.id, 1, admin, options);
        const [event] = await workerStorage.getAppointmentNotificationEvents(appointment.id);
        assert.ok(event);
        const messageId = `wamid.manual-${order}`;
        await prepareReceipt(event.id, messageId);
        const failure = payload("failed", messageId);
        const sentBefore = submitted.length;
        if (order === "manual-first") {
          await assert.rejects(mark(appointment.id, event.id, 2));
          assert.equal(await workerStorage.hasAppointmentNotificationManualContact(event.id), false);
          await mark(appointment.id, event.id);
          await recordMetaWebhookStatuses(failure, webhookStorage, lateFallback);
          assert.equal(await workerStorage.claimAppointmentNotificationEmail(event.id), undefined);
        } else if (order === "failure-first") {
          await recordMetaWebhookStatuses(failure, webhookStorage, noFallback);
          assert.equal((await workerStorage.getAppointmentNotificationEvent(event.id))?.emailStatus, "pending");
          await mark(appointment.id, event.id);
        } else if (order === "reserved") {
          await recordMetaWebhookStatuses(failure, webhookStorage, noFallback);
          const claimed = await workerStorage.getAppointmentNotificationEvent(event.id);
          assert.ok(claimed);
          const markBeforeSubmission = new DatabaseStorage();
          const start = markBeforeSubmission.startReservedAppointmentNotificationEmail.bind(markBeforeSubmission);
          markBeforeSubmission.startReservedAppointmentNotificationEmail = async (id, reason, send) => {
            assert.equal((await workerStorage.getAppointmentNotificationEvent(id))?.emailStatus, "sending");
            const manual = await mark(appointment.id, id);
            assert.ok(manual.created);
            return start(id, reason, send);
          };
          await Promise.all([
            notifications.processClaimedAppointmentNotification(claimed, { ...dependencies, storage: markBeforeSubmission }),
            recordMetaWebhookStatuses(failure, webhookStorage, (id) =>
              notifications.processMetaLateFailureEmailFallback(id, { ...dependencies, storage: markBeforeSubmission })),
          ]);
        } else if (order === "in-flight") {
          let started!: () => void;
          let finish!: () => void;
          const sending = new Promise<void>((resolve) => { started = resolve; });
          const providerResponse = new Promise<void>((resolve) => { finish = resolve; });
          const delivery = recordMetaWebhookStatuses(failure, webhookStorage, (id) =>
            notifications.processMetaLateFailureEmailFallback(id, {
              ...dependencies, storage: webhookStorage,
              sendConfirmationEmail: async (params) => {
                started();
                await providerResponse;
                return sendMockEmail(params);
              },
            }));
          try {
            await Promise.race([sending, delivery.then(() => assert.fail("provider never started"))]);
            const manual = await mark(appointment.id, event.id);
            assert.ok(manual.created);
            assert.equal((await workerStorage.getAppointmentNotificationEvent(event.id))?.emailStatus, "sending");
          } finally {
            finish();
            await delivery;
          }
        } else {
          await recordMetaWebhookStatuses(failure, webhookStorage, lateFallback);
          assert.equal((await workerStorage.getAppointmentNotificationEvent(event.id))?.emailStatus, "sent");
          await mark(appointment.id, event.id);
        }

        const restarted = new DatabaseStorage();
        const afterManualContact = await restarted.getAppointmentNotificationEvent(event.id);
        assert.ok(afterManualContact);
        await Promise.all([
          notifications.processClaimedAppointmentNotification(afterManualContact, { ...dependencies, storage: restarted }),
          recordMetaWebhookStatuses(failure, webhookStorage, lateFallback),
        ]);
        const saved = await restarted.getAppointmentNotificationEvent(event.id);
        assert.equal(saved?.whatsappStatus, "failed");
        const alreadySubmitted = order === "in-flight" || order === "email-accepted";
        assert.equal(saved.emailStatus, alreadySubmitted ? "sent" : "skipped");
        assert.equal(submitted.length, sentBefore + Number(alreadySubmitted));
        assert.equal(saved.emailProviderMessageId, alreadySubmitted ? "mock-pg-reconciled" : null);
        if (!alreadySubmitted) {
          assert.equal(saved.emailErrorCode, "MANUAL_CONTACT_RECORDED");
          assert.equal(saved.emailAttemptedAt, null);
        }
        await recordMetaWebhookStatuses(payload("read", messageId), webhookStorage, lateFallback);
        assert.equal((await restarted.getAppointmentNotificationEvent(event.id))?.whatsappStatus, "read");
        assert.equal((await restarted.getMetaWebhookReceipts(messageId)).length, 2);
        assert.equal(await restarted.hasAppointmentNotificationManualContact(event.id), true);

        if (order === "manual-first") {
          // A separate event in the same revision and a real reschedule with a new revision remain eligible.
          const { rows: [sameRevision] } = await pool!.query<{ id: number }>(`
            INSERT INTO appointment_notification_events (
              appointment_id, event_revision, event_type, event_key, appointment_start_time
            ) SELECT id, notification_revision, 'appointment_updated', $2, start_time FROM appointments WHERE id = $1
            RETURNING id
          `, [appointment.id, `review:independent-event:${appointment.id}`]);
          await prepareReceipt(sameRevision.id, "wamid.manual-independent-event");
          await recordMetaWebhookStatuses(payload("failed", "wamid.manual-independent-event"), webhookStorage, lateFallback);
          assert.equal((await restarted.getAppointmentNotificationEvent(sameRevision.id))?.emailStatus, "sent");

          const moved = await restarted.rescheduleAppointment(appointment.id, 0, new Date("2040-01-02T14:00:00.000Z"));
          assert.ok(moved);
          assert.ok(moved.notificationEvent.eventRevision > event.eventRevision);
          await prepareReceipt(moved.notificationEvent.id, "wamid.manual-new-revision");
          await recordMetaWebhookStatuses(payload("failed", "wamid.manual-new-revision"), webhookStorage, lateFallback);
          assert.equal((await restarted.getAppointmentNotificationEvent(moved.notificationEvent.id))?.emailStatus, "sent");
          assert.deepEqual(submitted.slice(sentBefore), [
            `review:independent-event:${appointment.id}:email`, `${moved.notificationEvent.eventKey}:email`,
          ]);
        }
      }
    });
    await t.test("blocking a contact prevents new requests and preserves idempotent recovery", async () => {
      const first = { ...input("2035-10-10T10:00:00.000Z"), customerPhone: "+447700900511" };
      const previous = await engine.createAppointmentRequestWithPool(pool!, 1, first, options);
      const { rows: [entry] } = await pool!.query<{ id: number }>(
        "INSERT INTO blacklist (location_id, phone, email) VALUES (1,$1,$2) RETURNING id",
        [first.customerPhone, first.customerEmail.toUpperCase()],
      );
      const repeated = await engine.createAppointmentRequestWithPool(pool!, 1, first, options);
      assert.equal(repeated.request.id, previous.request.id);
      assert.equal(repeated.reused, true);
      const samePhone = { ...input("2035-10-10T11:00:00.000Z"), customerPhone: first.customerPhone };
      const sameEmail = { ...input("2035-10-10T12:00:00.000Z"), customerEmail: first.customerEmail };
      for (const blocked of [samePhone, sameEmail]) {
        await assert.rejects(engine.createAppointmentRequestWithPool(pool!, 1, blocked, options),
          { code: "APPOINTMENT_REQUEST_CUSTOMER_BLOCKED", status: 403 });
      }
      const { rows: [counts] } = await pool!.query(
        "SELECT count(*)::int AS requests FROM appointment_requests WHERE idempotency_key = ANY($1)",
        [[samePhone.idempotencyKey, sameEmail.idempotencyKey]],
      );
      assert.equal(counts.requests, 0);
      await pool!.query("DELETE FROM blacklist WHERE id=$1", [entry.id]);
      assert.equal((await engine.createAppointmentRequestWithPool(pool!, 1, samePhone, options)).reused, false);
    });
    await t.test("partial overlap is opt-in and preserves the plan through approval, proposal, receipt, move and cancel", async () => {
      const firstProfessional = { serviceId: 3, barberId: 3 };
      const secondProfessional = { serviceId: 1, barberId: 1 };
      const services = [firstProfessional, secondProfessional];
      const at = (day: number, time: string) => new Date(`2036-01-${String(day).padStart(2, "0")}T${time}:00.000Z`);
      const requestInput = (day: number, secondTime = "10:30", firstTime = "10:00") => ({
        ...input(at(day, firstTime).toISOString()), executionMode: "partial" as const, idempotencyKey: randomUUID(),
        services, segmentStarts: [at(day, firstTime), at(day, secondTime)],
      });
      const partialOptions = { ...options, appointmentRemindersEnabled: true };
      await pool!.query(`
        INSERT INTO parallel_service_compatibilities (location_id, first_service_id, second_service_id, allow_partial_overlap)
        VALUES (1, 1, 3, true)
        ON CONFLICT (location_id, first_service_id, second_service_id) DO UPDATE SET allow_partial_overlap = true
      `);
      const rejectedInput = requestInput(10);
      await assert.rejects(engine.createAppointmentRequestWithPool(pool!, 1, rejectedInput, partialOptions),
        "a pair does not enable partial overlap for the location");
      await pool!.query("UPDATE locations SET partial_service_overlap_enabled = true, appointment_receipts_enabled = true WHERE id = 1");
      await pool!.query("UPDATE parallel_service_compatibilities SET allow_partial_overlap = false WHERE location_id = 1 AND second_service_id = 3");
      await assert.rejects(engine.createAppointmentRequestWithPool(pool!, 1, rejectedInput, partialOptions),
        "same-start compatibility alone does not authorise staggered starts");
      await pool!.query("UPDATE parallel_service_compatibilities SET allow_partial_overlap = true, allow_same_start = false WHERE location_id = 1 AND second_service_id = 3");
      await pool!.query("UPDATE service_locations SET buffer_after_minutes = 7 WHERE location_id = 1 AND service_id = 1");
      await assert.rejects(engine.createAppointmentRequestWithPool(pool!, 1, {
        ...rejectedInput, executionMode: "parallel", segmentStarts: undefined,
      }, partialOptions), "partial approval does not grant same-start permission");
      for (const invalid of [requestInput(10, "10:00"), requestInput(10, "11:00"), requestInput(10, "08:40", "08:00")]) {
        await assert.rejects(engine.createAppointmentRequestWithPool(pool!, 1, invalid, partialOptions));
      }
      await assert.rejects(engine.createAppointmentRequestWithPool(pool!, 1, rejectedInput, { ...partialOptions, businessVertical: "barber" }));
      await assert.rejects(engine.createAppointmentRequestWithPool(pool!, 2, rejectedInput, partialOptions));
      const preview = await multiServiceEngine.previewSequentialAppointmentAvailabilityWithPool(pool!, {
        locationId: 1, date: "2036-01-10", services, slotIntervalMinutes: 15,
        executionMode: "partial", now: at(9, "10:00"),
      }, partialOptions);
      assert.equal(preview.partialOverlap, true);
      assert.ok(preview.segmentStarts?.[0].includes(at(10, "10:00").toISOString()));
      assert.ok(preview.segmentStarts?.[1].includes(at(10, "10:30").toISOString()));
      assert.equal(preview.segmentStarts?.[0].includes(at(10, "08:00").toISOString()), false, "start buffer fits opening hours");

      const first = await engine.createAppointmentRequestWithPool(pool!, 1, rejectedInput, partialOptions);
      const competitor = await engine.createAppointmentRequestWithPool(pool!, 1, requestInput(10, "10:45"), partialOptions);
      assert.equal(first.request.partialOverlap, true);
      assert.ok(first.receipt);
      const decisions = await Promise.allSettled([first, competitor].map(({ request }) =>
        engine.approveAppointmentRequestWithPool(pool!, request.id, 1, admin, partialOptions)));
      assert.equal(decisions.filter(({ status }) => status === "fulfilled").length, 1);
      const winner = decisions.find((decision) => decision.status === "fulfilled");
      assert.ok(winner);
      const id = winner.value.appointment.id;
      const occupied = await pool!.query<{
        barber_id: number; start_time: Date; end_time: Date;
      }>("SELECT barber_id, start_time, end_time FROM appointment_occupancy_periods WHERE appointment_id = $1 ORDER BY barber_id", [id]);
      assert.equal(occupied.rowCount, 2);
      assert.equal(occupied.rows[1].start_time.toISOString(), at(10, "09:45").toISOString());
      assert.equal(occupied.rows[1].end_time.toISOString(), at(10, "11:05").toISOString());
      assert.equal((await pool!.query(`
        SELECT id FROM appointment_notification_events WHERE appointment_id = $1
          AND event_type IN ('appointment_confirmation', 'appointment_reminder_day_before')
      `, [id])).rowCount, 2, "one confirmation and one reminder for the logical booking");
      await assert.rejects(engine.createAppointmentRequestWithPool(pool!, 1, requestInput(10, "11:40", "11:10"), partialOptions),
        "the first professional's before/after buffers cause a conflict without overlap in service times");

      const pending = await engine.createAppointmentRequestWithPool(pool!, 1, requestInput(11), partialOptions);
      const proposed = await engine.proposeAppointmentRequestTimeWithPool(pool!, pending.request.id, 1, {
        startTime: at(12, "10:00"), segmentStarts: [at(12, "10:00"), at(12, "10:45")],
        expiresAt: new Date(Date.now() + 86_400_000), commandKey: "partial-proposal",
        barberIds: [3, 1],
      }, admin, partialOptions);
      assert.deepEqual(proposed.proposal?.services.map(({ executionStage, startTime }) => [executionStage, startTime.toISOString()]), [
        [0, at(12, "10:00").toISOString()], [0, at(12, "10:45").toISOString()],
      ]);
      const accepted = await engine.respondToAppointmentRequestProposalWithPool(pool!, {
        token: proposed.responseToken, decision: "accept",
      }, partialOptions);
      const acceptedId = accepted.request.appointmentId!;
      assert.equal((await pool!.query("SELECT duration_minutes FROM appointments WHERE id = $1", [acceptedId])).rows[0].duration_minutes, 75);

      const moved = await multiServiceEngine.rescheduleMultiServiceAppointmentWithPool(pool!, {
        appointmentId: acceptedId, locationId: 1, expectedRevision: 0,
        startTime: at(13, "10:00"), segmentStarts: [at(13, "10:00"), at(13, "10:30")],
      }, partialOptions);
      assert.equal(moved.segments[1].startTime.toISOString(), at(13, "10:30").toISOString());
      const movedSummary = await pool!.query("SELECT duration_minutes, buffer_after_minutes_snapshot FROM appointments WHERE id = $1", [acceptedId]);
      assert.deepEqual(movedSummary.rows[0], { duration_minutes: 60, buffer_after_minutes_snapshot: 7 });
      await assert.rejects(pool!.query(`
        UPDATE appointment_service_segments SET start_time = '2036-01-13 11:00'
        WHERE appointment_id = $1 AND position = 1
      `, [acceptedId]), { code: "23514" });

      const agreed = await engine.createAppointmentRequestWithPool(pool!, 1, requestInput(15), partialOptions);
      const agreement = await engine.confirmAgreedAppointmentRequestTimeWithPool(pool!, agreed.request.id, 1, {
        startTime: at(16, "10:00"), segmentStarts: [at(16, "10:00"), at(16, "10:45")],
        barberIds: [3, 1], revision: agreed.request.revision,
      }, admin, partialOptions);
      assert.equal((await pool!.query("SELECT duration_minutes FROM appointments WHERE id = $1", [agreement.appointment.id])).rows[0].duration_minutes, 75);
      const manualInput = {
        ...requestInput(17), commandKey: randomUUID(), customerName: "QA manual", customerEmail: null,
      };
      const manual = await Promise.all([0, 1].map(() =>
        engine.createManualSeparatedAppointmentWithPool(pool!, 1, manualInput, admin, partialOptions)));
      assert.equal(manual[0].appointment.id, manual[1].appointment.id);
      assert.equal(manual.filter(({ reused }) => reused).length, 1);

      await pool!.query("UPDATE locations SET partial_service_overlap_enabled = false WHERE id = 1");
      assert.equal((await engine.createAppointmentRequestWithPool(pool!, 1, rejectedInput, partialOptions)).request.id, first.request.id,
        "an existing public request is still recoverable when the switch is off");
      const adminReceiptDetail = await engine.getAppointmentRequestWithPool(pool!, pending.request.id, 1, partialOptions);
      assert.equal(adminReceiptDetail?.reference, pending.receipt!.reference);
      assert.equal(JSON.stringify(adminReceiptDetail).includes(pending.receipt!.token), false);
      const receipt = await engine.inspectAppointmentReceiptWithPool(pool!, pending.receipt!.token);
      assert.deepEqual(receipt?.services.map((service) => new Date(service.startTime).toISOString()), [
        at(13, "10:00").toISOString(), at(13, "10:30").toISOString(),
      ]);
      const { DatabaseStorage } = await import("../../server/storage");
      const cancelled = await new DatabaseStorage().cancelAppointment(acceptedId, "booked", "cancelled");
      assert.equal(cancelled?.appointment.status, "cancelled");
      assert.equal(cancelled?.notificationEvent.eventType, "appointment_cancelled");
      const cancelledReceipt = await engine.inspectAppointmentReceiptWithPool(pool!, pending.receipt!.token);
      assert.equal(cancelledReceipt?.status, "cancelled");
      assert.deepEqual(cancelledReceipt?.services.map((service) => new Date(service.startTime).toISOString()), [
        at(13, "10:00").toISOString(), at(13, "10:30").toISOString(),
      ]);
      assert.equal((await pool!.query("SELECT 1 FROM appointment_occupancy_periods WHERE appointment_id = $1", [acceptedId])).rowCount, 0);
      assert.equal((await multiServiceEngine.getMultiServiceAppointmentSegmentsWithPool(pool!, acceptedId)).length, 2);
    });
    await t.test("temporary reservations protect occupancy and expire, withdraw, transfer and approve atomically", async () => {
      const db=pool!;
      await db.query("UPDATE locations SET request_hold_minutes=120, appointment_receipts_enabled=true WHERE id=1");
      const at=(day:number,time="10:00")=>new Date(`2037-01-${String(day).padStart(2,"0")}T${time}:00Z`);
      const draft=(day:number,phone:string,time="10:00")=>({...input(at(day,time).toISOString()),customerPhone:phone,idempotencyKey:randomUUID()});
      const holdOptions={...options,appointmentRemindersEnabled:true,now:()=>new Date("2037-01-01T08:00:00Z")};
      const historical=(await db.query("SELECT count(*)::int AS n FROM appointment_requests WHERE hold_expires_at IS NOT NULL")).rows[0].n;
      assert.equal(historical,0,"enabling the setting never reserves historical requests");
      const original=draft(5,"+351910000040");
      const [first,replay]=await Promise.all([0,1].map(()=>engine.createAppointmentRequestWithPool(db,1,original,holdOptions)));
      assert.equal(first.request.id,replay.request.id);
      assert.equal(Number(first.reused)+Number(replay.reused),1);
      const heldId=first.request.id;
      assert.equal(first.request.holdExpiresAt?.toISOString(),"2037-01-01T10:00:00.000Z");
      const holds=await db.query("SELECT request_id,barber_id,start_time,end_time FROM appointment_occupancy_periods WHERE request_id=$1",[heldId]);
      assert.equal(holds.rowCount,1);
      const hidden=(await multiServiceEngine.previewSequentialAppointmentAvailabilityWithPool(db,{
        locationId:1,date:"2037-01-05",services:original.services,slotIntervalMinutes:15,now:holdOptions.now(),
      },holdOptions)).starts;
      assert.ok(!hidden.includes(at(5).toISOString()));
      await assert.rejects(engine.createAppointmentRequestWithPool(db,1,draft(5,"+351910000041"),holdOptions));
      await assert.rejects(engine.createAppointmentRequestWithPool(db,1,draft(6,original.customerPhone),holdOptions),/contacto/i);
      await assert.rejects(multiServiceEngine.createMultiServiceAppointmentWithPool(db,{
        locationId:1,startTime:at(5),customerName:"QA direct conflict",customerPhone:"+351910000099",cancelToken:randomUUID(),services:original.services,
      },{...holdOptions,minimumSegments:1}));
      const proposal=await engine.proposeAppointmentRequestTimeWithPool(db,heldId,1,{
        startTime:at(6),expiresAt:new Date("2037-01-01T15:00:00Z"),commandKey:randomUUID(),
      },admin,holdOptions);
      assert.equal(proposal.proposal?.expiresAt.toISOString(),"2037-01-01T10:00:00.000Z");
      const moved=await db.query("SELECT start_time FROM appointment_occupancy_periods WHERE request_id=$1",[heldId]);
      assert.equal(moved.rowCount,1);
      assert.equal(moved.rows[0].start_time.toISOString().slice(0,10),"2037-01-06");
      const expired=await engine.expireDueAppointmentRequestReservationsWithPool(db,{...holdOptions,now:()=>new Date("2037-01-01T10:01:00Z")});
      assert.equal(expired,1);
      assert.equal((await engine.getAppointmentRequestWithPool(db,heldId,1,holdOptions))?.status,"expired");
      assert.equal((await db.query("SELECT 1 FROM appointment_occupancy_periods WHERE request_id=$1",[heldId])).rowCount,0);
      assert.equal(await engine.expireDueAppointmentRequestReservationsWithPool(db,{...holdOptions,now:()=>new Date("2037-01-01T10:01:00Z")}),0);
      const withdrawn=await engine.createAppointmentRequestWithPool(db,1,draft(7,"+351910000042"),holdOptions);
      assert.ok(withdrawn.receipt);
      const closed=await engine.withdrawAppointmentRequestWithPool(db,withdrawn.receipt.token,withdrawn.request.revision,holdOptions);
      assert.equal(closed?.status,"withdrawn");
      assert.equal((await engine.withdrawAppointmentRequestWithPool(db,withdrawn.receipt.token,withdrawn.request.revision,holdOptions))?.reused,true);
      assert.equal((await engine.inspectAppointmentReceiptWithPool(db,withdrawn.receipt.token))?.status,"withdrawn");
      assert.equal((await db.query("SELECT 1 FROM appointment_occupancy_periods WHERE request_id=$1",[withdrawn.request.id])).rowCount,0);
      assert.equal((await db.query("SELECT count(*)::int n FROM appointment_request_events WHERE request_id=$1 AND event_type='request_withdrawn'",[withdrawn.request.id])).rows[0].n,1);
      const competing=await Promise.allSettled(["+351910000043","+351910000044"].map(phone=>engine.createAppointmentRequestWithPool(db,1,draft(8,phone),holdOptions)));
      const winner=competing.find((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof engine.createAppointmentRequestWithPool>>>=>r.status==="fulfilled");
      assert.ok(winner);
      assert.equal(competing.filter(r=>r.status==="fulfilled").length,1);
      const confirmed=await Promise.all([0,1].map(()=>engine.approveAppointmentRequestWithPool(db,winner.value.request.id,1,admin,holdOptions)));
      assert.equal(confirmed[0].appointment.id,confirmed[1].appointment.id);
      assert.equal((await db.query("SELECT 1 FROM appointment_occupancy_periods WHERE request_id=$1",[winner.value.request.id])).rowCount,0);
      assert.equal((await db.query("SELECT count(*)::int n FROM appointment_notification_events WHERE appointment_id=$1 AND event_type='appointment_confirmation'",[confirmed[0].appointment.id])).rows[0].n,1);
      assert.ok(winner.value.receipt);
      await assert.rejects(engine.withdrawAppointmentRequestWithPool(db,winner.value.receipt.token,winner.value.request.revision,holdOptions));
      const stale=await engine.createAppointmentRequestWithPool(db,1,draft(9,"+351910000045"),holdOptions);
      const pendingBeforeExpiry = (await adminNotifications.getAdminNotificationFeed(db,1,1,20,holdOptions.now())).pendingDecisionCount;
      // The scheduler may be stopped. Expired occupancy still cannot obstruct a new booking.
      const expiredClient=await db.connect();
      try{
        await expiredClient.query("BEGIN");
        await expiredClient.query("UPDATE appointment_requests SET hold_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[stale.request.id]);
        await expiredClient.query("UPDATE appointment_occupancy_periods SET hold_expires_at=(SELECT hold_expires_at FROM appointment_requests WHERE id=$1) WHERE request_id=$1",[stale.request.id]);
        await expiredClient.query("COMMIT");
      }finally{expiredClient.release();}
      assert.equal((await adminNotifications.getAdminNotificationFeed(db,1,1,20,holdOptions.now())).pendingDecisionCount,pendingBeforeExpiry-1);
      assert.equal((await db.query("SELECT status FROM appointment_requests WHERE id=$1",[stale.request.id])).rows[0].status,"pending");
      // The inbox and decisions must agree with the counter before the expiration worker wakes.
      let reads = 0;
      const counted = {connect: async () => {
        const c = await db.connect();
        return {
          query: (sql:string, params?:unknown[]) => {reads++;return c.query(sql,params);},
          release: () => c.release(),
        };
      }} as unknown as pg.Pool;
      const total = await engine.listAppointmentRequestsWithPool(counted,1,undefined,holdOptions);
      console.log("Admin list", total.length, "requests,", reads, "SQL incl. feature validation and transaction");
      assert.ok(reads <= 6, "a list refresh must not fetch each request separately");
      const inbox = await engine.listAppointmentRequestsWithPool(db,1,"pending",holdOptions);
      assert.equal(inbox.some(r => r.id === stale.request.id), false, "expired hold must leave the pending inbox immediately");
      const expiredInbox = await engine.listAppointmentRequestsWithPool(db,1,"expired",holdOptions);
      assert.equal(expiredInbox.find(r => r.id === stale.request.id)?.status, "expired");
      assert.equal((await engine.getAppointmentRequestWithPool(db,stale.request.id,1,holdOptions))?.status,"expired");
      assert.equal((await db.query("SELECT status FROM appointment_requests WHERE id=$1",[stale.request.id])).rows[0].status,"pending");
      const afterExpiry=await multiServiceEngine.createMultiServiceAppointmentWithPool(db,{
        locationId:1,startTime:at(9),customerName:"QA after expiry",customerPhone:"+351910000098",cancelToken:randomUUID(),services:original.services,
      },{...holdOptions,minimumSegments:1});
      assert.ok(afterExpiry.appointment.id);
      assert.equal((await db.query("SELECT 1 FROM appointment_occupancy_periods WHERE request_id=$1",[stale.request.id])).rowCount,0);
      assert.equal(await engine.expireDueAppointmentRequestReservationsWithPool(db,holdOptions),1);
      const contested=await engine.createAppointmentRequestWithPool(db,1,draft(10,"+351910000046"),holdOptions);
      const choice=await Promise.allSettled([
        engine.approveAppointmentRequestWithPool(db,contested.request.id,1,admin,holdOptions),
        engine.withdrawAppointmentRequestWithPool(db,contested.receipt!.token,contested.request.revision,holdOptions),
      ]);
      assert.equal(choice.filter(r=>r.status==="fulfilled").length,1);
      const final=(await engine.getAppointmentRequestWithPool(db,contested.request.id,1,holdOptions))!;
      assert.ok(["approved","withdrawn"].includes(final.status));
      assert.equal((await db.query("SELECT count(*)::int n FROM appointment_occupancy_periods WHERE request_id=$1",[contested.request.id])).rows[0].n,0);
      await db.query("UPDATE locations SET request_hold_minutes=NULL WHERE id=1");
    });

    await t.test("flexible selection returns concrete compatible professionals for all scheduling modes", async () => {
      const db=pool!;
      await db.query("UPDATE locations SET request_hold_minutes=NULL WHERE id=1");
      await db.query("INSERT INTO barber_services (barber_id,service_id,location_id) VALUES (2,1,1) ON CONFLICT DO NOTHING");
      await db.query("UPDATE barbers SET is_visible=true WHERE id IN (1,2,3)");
      await db.query("UPDATE parallel_service_compatibilities SET allow_same_start=true,allow_partial_overlap=true WHERE location_id=1 AND first_service_id=1 AND second_service_id=3");
      await db.query("UPDATE locations SET partial_service_overlap_enabled=true WHERE id=1");
      await db.query("INSERT INTO beauty_separated_service_offers (location_id,service_id) VALUES (1,1),(1,3) ON CONFLICT DO NOTHING");
      const day="2037-02-13", at=(time:string)=>new Date(day+"T"+time+":00Z");
      await db.query(`INSERT INTO appointments(location_id,barber_id,service_id,start_time,duration_minutes,customer_name,customer_phone,cancel_token)
        VALUES(1,1,1,$1,30,'QA occupied','', $2)`,[at("10:00"),randomUUID()]);
      const services=[{serviceId:1,barberId:0},{serviceId:3,barberId:3}];
      for(const mode of ["sequential","parallel","separated","partial"] as const){
        const preview=await multiServiceEngine.previewSequentialAppointmentAvailabilityWithPool(db,{locationId:1,date:day,executionMode:mode,
          services,slotIntervalMinutes:15,now:new Date("2037-02-12T08:00:00Z")},options);
        assert.ok("flexiblePlans" in preview&&preview.flexiblePlans&&preview.flexiblePlans.length>0,mode);
        const plan=preview.flexiblePlans.find(p=>p.startTime===at("10:00").toISOString());
        assert.ok(plan,mode);
        assert.equal(plan.segments[0].barberId,2,mode);
        assert.equal(plan.segments[1].barberId,3,mode);
        const exact={...input(plan.startTime),executionMode:mode,idempotencyKey:randomUUID(),customerPhone:"+351910000050",
          services:plan.segments.map(({serviceId,barberId})=>({serviceId,barberId})),
          ...(["separated","partial"].includes(mode)?{segmentStarts:plan.segmentStarts.map(s=>new Date(s))}:{})};
        const request=await engine.createAppointmentRequestWithPool(db,1,exact,options);
        assert.deepEqual(request.request.segments.map(s=>s.barberId),[2,3]);
      }
    });

  } finally {
    if (timeoutPool) await timeoutPool.end().catch(() => undefined);
    if (applicationPool) await applicationPool.end().catch(() => undefined);
    if (pool) await pool.end().catch(() => undefined);
    if (started) await stopEmbeddedPostgres(postgres, databaseDir).catch(() => undefined);
    await rm(databaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await rm(migrationsDirectory, { recursive: true, force: true });
  }
});
