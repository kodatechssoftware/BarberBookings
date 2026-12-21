import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import EmbeddedPostgres from "embedded-postgres";
import express from "express";
import pg from "pg";
import { Resend } from "resend";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import { isResendDeliveryConfirmed, resendAppointmentNeedsAttention } from "../../shared/appointment-resend-delivery";
import { appointmentResendTags, enrollAppointmentResendReceipt, registerAppointmentResendWebhook, resendAppointmentWebhookPath } from "../../server/appointment-resend-webhook";

test("tracked production requires an explicit Gateway installation independently of SMS", () => {
  const token = randomUUID();
  const active = { APP_ENV: "production", RESEND_APPOINTMENT_WEBHOOK_ENABLED: "true",
    RESEND_APPOINTMENT_WEBHOOK_SECRET: "whsec_" + randomBytes(32).toString("base64"),
    NOTIFICATION_BULKGATE_ENABLED: "false" };
  const pool = { query: async () => { throw new Error("unexpected database access"); } } as unknown as pg.Pool;
  assert.throws(() => registerAppointmentResendWebhook(express(), pool, active), /installation configuration/);
  assert.throws(() => appointmentResendTags(token, { ...active, RESEND_APPOINTMENT_INSTALLATION: "wrong project" }), /installation configuration/);
  const configured = { ...active, RESEND_APPOINTMENT_INSTALLATION: "qa-prod" };
  registerAppointmentResendWebhook(express(), pool, configured);
  assert.deepEqual(appointmentResendTags(token, configured), [
    { name: "appointment_receipt", value: token }, { name: "appointment_installation", value: "qa-prod" },
  ]);
  assert.deepEqual(appointmentResendTags(token, { ...active, APP_ENV: "development" }), [
    { name: "appointment_receipt", value: token },
  ]);
  registerAppointmentResendWebhook(express(), pool, { ...active, RESEND_APPOINTMENT_WEBHOOK_ENABLED: "false", NOTIFICATION_BULKGATE_ENABLED: "true" });
});

test("Resend authenticates raw receipts and reconciles only the enrolled appointment email", { timeout: 60_000 }, async () => {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = (listener.address() as { port: number }).port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const directory = await mkdtemp(join(tmpdir(), "appointment-resend-pg-"));
  const password = randomUUID();
  const cluster = new EmbeddedPostgres({
    databaseDir: directory, user: "postgres", password, port, persistent: false,
    onLog: () => undefined, onError: () => undefined,
  });
  const pool = new pg.Pool({ host: "127.0.0.1", port, user: "postgres", password, database: "postgres" });
  const key = randomBytes(32);
  const env = {
    RESEND_APPOINTMENT_WEBHOOK_ENABLED: "true", RESEND_APPOINTMENT_INSTALLATION: "qa-dev",
    RESEND_APPOINTMENT_WEBHOOK_SECRET: "whsec_" + key.toString("base64"),
  };
  const server = express();
  assert.throws(() => registerAppointmentResendWebhook(server, pool, { RESEND_APPOINTMENT_WEBHOOK_ENABLED: "true" }), /Invalid appointment email webhook configuration/);
  registerAppointmentResendWebhook(server, pool, env);
  const http = server.listen(0, "127.0.0.1");
  await once(http, "listening");
  const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + resendAppointmentWebhookPath;
  let started = false;
  const now = new Date();
  const created = new Date(now.getTime() - 3_000).toISOString();
  const payload = (type: string, token: string | undefined, id: string, at = created) => JSON.stringify({
    type: "email." + type, created_at: at, data: {
      email_id: id, tags: token ? { appointment_receipt: token } : undefined,
      to: ["fixture@example.test"], subject: "synthetic payload",
      failed: { reason: "synthetic-financial-provider-diagnostic" },
    },
  }, null, 2);
  function post(body: string, options: { id?: string; stamp?: number; secret?: Buffer; transmitted?: string } = {}) {
    const id = options.id ?? "msg_" + randomUUID();
    const stamp = options.stamp ?? Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", options.secret ?? key).update(`${id}.${stamp}.${body}`).digest("base64");
    return fetch(url, { method: "POST", headers: {
      "Content-Type": "application/json", "svix-id": id, "svix-timestamp": String(stamp), "svix-signature": "v1," + signature,
    }, body: options.transmitted ?? body }).then(response => response.status);
  }

  try {
    await cluster.initialise();
    await cluster.start();
    started = true;
    await pool.query(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON TABLES TO anon, authenticated, service_role;
      CREATE TABLE appointment_notification_events (
        id int PRIMARY KEY, appointment_id int, event_revision int NOT NULL,
        email_status text NOT NULL, email_provider_message_id text,
        email_attempted_at timestamp, email_sent_at timestamp
      );
      INSERT INTO appointment_notification_events VALUES
        (1,101,2,'sending',NULL,now() AT TIME ZONE 'UTC',NULL),
        (2,101,1,'sent',NULL,now() AT TIME ZONE 'UTC' - interval '60 days',now() AT TIME ZONE 'UTC' - interval '60 days'),
        (3,102,1,'sending',NULL,now() AT TIME ZONE 'UTC',NULL),
        (4,NULL,3,'sending',NULL,now() AT TIME ZONE 'UTC',NULL)
    `);
    const filename = (await readdir("migrations")).find(name => name.endsWith("_appointment_resend_email_receipts.sql"));
    assert.ok(filename);
    await pool.query((await readFile(join("migrations", filename), "utf8")).replaceAll("{{schema}}", '"public"'));
    const access = await pool.query(`
      SELECT count(*)::int AS exposed
      FROM unnest(ARRAY['anon','authenticated','service_role']) role_name,
        unnest(ARRAY['appointment_resend_email_receipts','appointment_resend_email_outcomes']) relation
      WHERE has_table_privilege(role_name, relation, 'SELECT,INSERT,UPDATE,DELETE')
    `);
    assert.equal(access.rows[0].exposed, 0);
    assert.equal(await enrollAppointmentResendReceipt(pool, 2, {}), undefined);
    await assert.rejects(enrollAppointmentResendReceipt(pool, 2, env), /no committed submission claim/);
    const token = await enrollAppointmentResendReceipt(pool, 1, env);
    assert.ok(token);
    assert.equal(await enrollAppointmentResendReceipt(pool, 1, env), token);
    const emailId = randomUUID();
    const early = payload("delivered", token, emailId);
    assert.equal(await post(early, { transmitted: JSON.stringify(JSON.parse(early)) }), 401);
    assert.equal(await post(early, { secret: randomBytes(32) }), 401);
    assert.equal(await post(early, { stamp: Math.floor(Date.now() / 1000) - 601 }), 401);
    assert.equal(await post(payload("delivered", randomUUID(), emailId)), 200);
    assert.equal(await post(payload("delivered", undefined, emailId)), 200);
    assert.equal(await post(payload("opened", token, emailId)), 200);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM appointment_resend_email_receipts")).rows[0].n, 0);

    const receiptId = "msg_" + randomUUID();
    assert.deepEqual(await Promise.all([post(early, { id: receiptId }), post(early, { id: receiptId }), post(early)]), [200, 200, 200]);
    const status = async (id: number) => (await pool.query("SELECT status FROM appointment_resend_email_outcomes WHERE event_id=$1", [id])).rows[0]?.status;
    assert.equal(await status(1), "delivered");
    assert.equal(await status(2), undefined);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM appointment_resend_email_receipts")).rows[0].n, 1);
    // Delayed and failure receipts arriving after positive evidence stay in the audit.
    for (const type of ["sent", "delivery_delayed", "bounced", "failed"]) {
      assert.equal(await post(payload(type, token, emailId)), 200);
      assert.equal(await status(1), "delivered");
    }
    await pool.query("UPDATE appointment_notification_events SET email_status='sent',email_provider_message_id=$1,email_sent_at=now() WHERE id=1", [emailId]);
    assert.equal(await post(payload("bounced", token, randomUUID())), 200);
    assert.equal(await post(payload("complained", token, emailId)), 200);
    assert.equal(await status(1), "complained");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM appointment_resend_email_receipts")).rows[0].n, 6);
    assert.deepEqual((await pool.query("SELECT id,appointment_id,event_revision,email_status FROM appointment_notification_events WHERE id <= 2 ORDER BY id")).rows,
      [{ id: 1, appointment_id: 101, event_revision: 2, email_status: "sent" },
       { id: 2, appointment_id: 101, event_revision: 1, email_status: "sent" }]);
    const persisted = await pool.query("SELECT jsonb_agg(r) AS audit FROM appointment_resend_email_receipts r");
    assert.doesNotMatch(JSON.stringify(persisted.rows), /synthetic|fixture@example|subject|whsec/);

    const unbound = await enrollAppointmentResendReceipt(pool, 3, env);
    const first = randomUUID();
    const other = randomUUID();
    assert.equal(await post(payload("delivery_delayed", unbound, first)), 200);
    assert.equal(await status(3), "delayed");
    assert.equal(await post(payload("failed", unbound, first)), 200);
    assert.equal(await status(3), "failed");
    assert.equal(await post(payload("delivered", unbound, other)), 200);
    assert.equal(await status(3), "unknown");
    await pool.query("UPDATE appointment_notification_events SET email_status='sent',email_provider_message_id=$1,email_sent_at=now() WHERE id=3", [first]);
    assert.equal(await status(3), "failed");

    const recurring = await enrollAppointmentResendReceipt(pool, 4, env);
    assert.equal(await post(payload("bounced", recurring, randomUUID())), 200);
    assert.equal(await status(4), "bounced");
    assert.equal((await pool.query("SELECT email_status FROM appointment_notification_events WHERE id=4")).rows[0].email_status, "sending");
  } finally {
    await new Promise<void>(resolve => http.close(() => resolve()));
    await pool.end();
    if (started) await stopEmbeddedPostgres(cluster, directory);
  }
});

test("email reconciliation windows separate absence of proof from a definitive failure", () => {
  const now = new Date("2026-12-17T10:00:00Z");
  const at = (age: number) => new Date(now.getTime() - age);
  assert.equal(isResendDeliveryConfirmed("complained"), true);
  assert.equal(isResendDeliveryConfirmed("accepted"), false);
  assert.equal(resendAppointmentNeedsAttention({ status: "accepted", lastSignalAt: at(599_999) }, at(700_000), now), false);
  assert.equal(resendAppointmentNeedsAttention({ status: "delayed", lastSignalAt: at(600_000) }, at(700_000), now), true);
  assert.equal(resendAppointmentNeedsAttention({ status: "bounced", lastSignalAt: null }, at(100), now), true);
  assert.equal(resendAppointmentNeedsAttention({ status: "delivered", lastSignalAt: null }, at(700_000), now), false);
});

test("the appointment send keeps its idempotency key and adds scoped tags only when enrolled", async (t) => {
  const token = randomUUID();
  const emailId = randomUUID();
  t.mock.method(Resend.prototype, "post", async (path: string, body: unknown, options: unknown) => {
    assert.equal(path, "/emails");
    const submission = body as { tags?: unknown };
    const expected = (options as { idempotencyKey: string }).idempotencyKey;
    assert.deepEqual(submission.tags, expected === "appointment:12:confirmation:1:email"
      ? [{ name: "appointment_receipt", value: token }, { name: "appointment_installation", value: "qa-prod" }] : undefined);
    return { data: { id: emailId }, error: null, headers: null };
  });
  const previousKey = process.env.RESEND_API_KEY;
  const previousFrom = process.env.RESEND_FROM_EMAIL;
  const previousInstallation = process.env.RESEND_APPOINTMENT_INSTALLATION;
  process.env.RESEND_API_KEY = "local-resend-sdk-mock";
  process.env.RESEND_FROM_EMAIL = "qa@example.test";
  process.env.RESEND_APPOINTMENT_INSTALLATION = "qa-prod";
  try {
    const { sendBookingConfirmation } = await import("../../server/email");
    const common = {
      customerName: "QA", customerEmail: "fixture@example.test", barberName: "QA",
      serviceName: "QA", startTime: new Date("2031-06-03T08:00:00Z"), cancelToken: "qa-fixture",
    };
    const tracked = await sendBookingConfirmation({ ...common, resendReceiptToken: token, idempotencyKey: "appointment:12:confirmation:1:email" });
    const legacy = await sendBookingConfirmation({ ...common, idempotencyKey: "appointment:11:confirmation:1:email" });
    for (const result of [tracked, legacy]) assert.deepEqual(result, { sent: true, providerMessageId: emailId, errorCode: null });
  } finally {
    if (previousKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousKey;
    if (previousInstallation === undefined) delete process.env.RESEND_APPOINTMENT_INSTALLATION;
    else process.env.RESEND_APPOINTMENT_INSTALLATION = previousInstallation;
    if (previousFrom === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = previousFrom;
  }
});
