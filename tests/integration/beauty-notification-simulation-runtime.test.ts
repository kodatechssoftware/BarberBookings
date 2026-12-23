import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import bcrypt from "bcryptjs";
import EmbeddedPostgres from "embedded-postgres";
import ExcelJS from "exceljs";
import { chromium } from "playwright";
import pg from "pg";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import { runDatabaseBootstrap } from "../../server/database-bootstrap";

async function availablePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

const execFileAsync = promisify(execFile);
async function stopChild(child: ChildProcess | undefined) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
  } else child.kill("SIGKILL");
  await exited;
}

async function waitFor<T>(description: string, operation: () => Promise<T | undefined>, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await operation();
    if (result !== undefined) return result;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(description + " timed out");
}

test("the normal entrypoint isolates the Beauty simulator and exercises the booking outbox", { timeout: 240_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "beauty-notification-runtime-"));
  const databaseDir = path.join(dir, "postgres");
  const emptyEnv = path.join(dir, "empty.env");
  const blockedPath = path.join(dir, "blocked-egress.txt");
  const networkGuard = path.join(dir, "network-guard.cjs");
  await writeFile(emptyEnv, "");
  await writeFile(blockedPath, "");
  await writeFile(networkGuard, `
    const net = require("node:net");
    const fs = require("node:fs");
    const connect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function (...args) {
      const [address, second] = Array.isArray(args[0]) ? args[0] : args;
      const host = typeof address === "object" ? address.host || address.hostname : second;
      if (host && typeof host === "string" && !["127.0.0.1", "::1", "localhost"].includes(host)) {
        fs.appendFileSync(process.env.TEST_BLOCKED_EGRESS, "non-loopback connection blocked\\n");
        throw new Error("Non-loopback connection blocked during simulated test");
      }
      return connect.apply(this, args);
    };
  `);
  const [pgPort, httpPort] = await Promise.all([availablePort(), availablePort()]);
  const databaseName = "beauty_notification_sim_" + randomBytes(8).toString("hex");
  const dsn = "postgresql://postgres:" + randomBytes(16).toString("hex") + "@127.0.0.1:" + pgPort;
  const cluster = new EmbeddedPostgres({
    databaseDir, port: pgPort, user: "postgres", password: new URL(dsn).password, persistent: false,
    onLog: () => undefined, onError: () => undefined,
  });
  let started = false;
  let child: ChildProcess | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const pools: pg.Pool[] = [];
  const baseURL = "http://127.0.0.1:" + httpPort;
  const password = "only-for-local-runtime-simulation";
  const eligibleFrom = new Date(Date.now() - 3_600_000).toISOString();
  const safeEnv = Object.fromEntries(
    ["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "HOME", "LOCALAPPDATA"]
      .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]),
  );
  const operatorToken = randomBytes(32).toString("hex");
  const common = {
    ...safeEnv, DOTENV_CONFIG_PATH: emptyEnv, TEST_BLOCKED_EGRESS: blockedPath, TZ: "UTC",
    KODATECHS_NOTIFICATION_DIAGNOSTICS_TOKEN: operatorToken,
    NODE_ENV: "development", APP_ENV: "development", BUSINESS_VERTICAL: "beauty", DATABASE_SCHEMA: "public",
    MULTI_LOCATION_ENABLED: "true", MAX_LOCATIONS: "2", AUTH_RUNTIME_MODE: "canonical", BEAUTY_V2_FEATURES_ENABLED: "true", DEMO_MODE: "false",
    PUBLIC_URL: baseURL, PORT: String(httpPort), PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED: "false",
    SESSION_SECRET: "local-disposable-simulation-new-browser-secret",
    APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true", NOTIFICATION_OUTBOX_WORKER_ENABLED: "true",
    NOTIFICATION_OUTBOX_POLL_INTERVAL_MS: "100", MESSAGING_PROVIDER: "none", WHATSAPP_NOTIFICATIONS_ENABLED: "false",
    MIGRATION_DEFAULT_LOCATION_NAME: "Beauty Simulation", MIGRATION_DEFAULT_LOCATION_ADDRESS: "Rua Simulation",
    MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon",
  };
  const simulation = {
    ...common, DATABASE_URL: dsn + "/" + databaseName, BEAUTY_NOTIFICATION_SIMULATION_ENABLED: "true",
    BEAUTY_NOTIFICATION_SIMULATION_CONTACT_KEY: randomBytes(32).toString("hex"),
    BEAUTY_NOTIFICATION_SIMULATION_POLICY: JSON.stringify({
      locationId: 1, eligibleFrom, submissionTimeoutMs: 30_000,
      smsOptIn: ["+447700900501", "+447700900502", "+447700900504", "+447700900505"],
      limits: { hourlyMessages: 10, spikeMinimumFailures: 20 },
    }),
  };
  let output = "";
  function launch(environment: NodeJS.ProcessEnv) {
    output = "";
    child = spawn(process.execPath, ["--require", networkGuard, "--import", "tsx", "server/index.ts"], {
      env: environment, stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", chunk => { output += chunk; });
    child.stderr?.on("data", chunk => { output += chunk; });
    return child;
  }
  async function expectBlocked(environment: NodeJS.ProcessEnv, message: RegExp) {
    const launched = launch(environment);
    const code = await waitFor("configuration rejection", async () => launched.exitCode ?? undefined, 40_000);
    assert.equal(code, 1);
    assert.match(output, message);
    assert.doesNotMatch(output, /serving on|simulation ready/);
  }
  async function start(environment: NodeJS.ProcessEnv, simulated: boolean) {
    launch(environment);
    await waitFor("runtime health", async () => {
      assert.equal(child?.exitCode, null, output);
      const response = await fetch(baseURL + "/health").catch(() => undefined);
      if (response?.status === 200) return true;
    }, 30_000);
    assert.equal(output.includes("Beauty notification simulation ready"), simulated);
  }

  try {
    await cluster.initialise();
    await cluster.start();
    started = true;
    const root = new pg.Pool({ connectionString: dsn + "/postgres" });
    pools.push(root);
    await root.query("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role");
    for (const name of [databaseName, "beauty_normal_test"]) {
      await root.query(`CREATE DATABASE ${name} ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`);
    }
    const db = new pg.Pool({ connectionString: simulation.DATABASE_URL });
    const normalDb = new pg.Pool({ connectionString: dsn + "/beauty_normal_test" });
    pools.push(db, normalDb);
    await Promise.all([db, normalDb].map(pool => runDatabaseBootstrap(pool, { environment: common })));
    await expectBlocked({ ...simulation, APP_ENV: "production" }, /local canonical Beauty v2 development runtime/);
    await expectBlocked({ ...simulation, RESEND_API_KEY: "synthetic-blocked-key" }, /external provider configuration/);
    assert.doesNotMatch(output, /synthetic-blocked-key/);
    await expectBlocked(simulation, /explicitly marked, isolated PostgreSQL/);
    await root.query(`COMMENT ON DATABASE ${databaseName} IS 'barberbookings:isolated-beauty-notification-simulation:v1'`);

    await db.query("INSERT INTO barbers(name,specialty) VALUES('Ana Simulation','Unhas')");
    await db.query("INSERT INTO services(name,description,price,duration) VALUES('Manicure Simulation','Teste',2000,60)");
    await db.query("INSERT INTO barber_locations(barber_id,location_id,is_active) VALUES(1,1,true)");
    await db.query("INSERT INTO service_locations(service_id,location_id,is_active) VALUES(1,1,true)");
    await db.query("INSERT INTO barber_services(barber_id,service_id,location_id) VALUES(1,1,1)");
    await db.query("INSERT INTO shop_availability(location_id,day_of_week,start_time,end_time,is_open) SELECT 1,d,'08:00','20:00',true FROM generate_series(0,6) d");
    await db.query("INSERT INTO barber_availability(location_id,barber_id,day_of_week,start_time,end_time,is_working) SELECT 1,1,d,'08:00','20:00',true FROM generate_series(0,6) d");
    await db.query(`INSERT INTO business_feature_settings(feature_name,location_id,enabled)
      VALUES ('appointmentRequests',1,true), ('multiServiceAppointments',1,true), ('notificationDeliveryStatus',1,true)`);
    const user = await db.query(`INSERT INTO users(username,email,display_name,password_hash,status)
      VALUES('admin','admin@example.test','Admin Simulation',$1,'active') RETURNING id`, [await bcrypt.hash(password, 4)]);
    await db.query("INSERT INTO user_access_scopes(user_id,location_id,preset_key) VALUES($1,NULL,'administrator')", [user.rows[0].id]);

    await start(simulation, true);
    assert.equal((await fetch(baseURL + "/api/webhooks/whatsapp/meta", { method: "POST" })).status, 404);
    browser = await chromium.launch({ headless: true, args: [
      "--disable-background-networking", "--disable-quic", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ] });
    const newIsolatedContext = async () => {
      const context = await browser!.newContext({ baseURL, serviceWorkers: "block", extraHTTPHeaders: { "x-location-id": "1" }, viewport: { width: 320, height: 900 } });
      await context.route("**/*", route => new URL(route.request().url()).origin === baseURL
        ? route.continue() : route.abort("blockedbyclient"));
      return context;
    };
    const context = await newIsolatedContext();
    const page = await context.newPage();
    await page.goto("/booking");
    await page.getByTestId("beauty-v2-booking").waitFor();
    const login = await context.request.post("/api/admin/login", { data: { username: "admin", password } });
    assert.equal(login.status(), 200, await login.text());

    async function book(suffix: number, request = context.request) {
      const start = new Date();
      start.setUTCDate(start.getUTCDate() + 2 + suffix);
      start.setUTCHours(11, 0, 0, 0);
      const customerName = "QA Simulation " + suffix;
      const input = {
        startTime: start.toISOString(), customerName, customerEmail: suffix === 6 || suffix === 8 ? undefined : "booking" + suffix + "@example.test",
        customerPhone: "+44770090050" + (suffix === 8 ? 1 : suffix), whatsappOptIn: suffix !== 6 && suffix !== 7, smsOptIn: suffix !== 6 && suffix !== 7, notificationChoice: suffix === 6 || suffix === 7 ? "silent" : "notify", idempotencyKey: randomUUID(),
        executionMode: "sequential", services: [{ serviceId: 1, barberId: 1 }],
      };
      const creation = await request.post("/api/appointment-requests", { data: input });
      assert.equal(creation.status(), 201, await creation.text());
      const requestId = (await creation.json()).request.id;
      const approval = await request.post("/api/admin/appointment-requests/" + requestId + "/approve");
      assert.equal(approval.status(), 200, await approval.text());
      const { rows: [linked] } = await db.query("SELECT appointment_id FROM appointment_requests WHERE id=$1", [requestId]);
      return linked.appointment_id as number;
    }

    async function read(id: number) {
      const { rows: [row] } = await db.query(`
        SELECT e.whatsapp_status AS wa, e.email_status AS email, e.email_provider_message_id AS email_id,
          e.provider_message_id AS wa_id, e.id AS event_id, s.status AS sms, s.reason, s.started_at, s.id AS attempt_id,
          a.status AS booking
        FROM public.appointments a JOIN public.appointment_notification_events e ON a.id=e.appointment_id
        LEFT JOIN public.appointment_sms_attempts s ON s.event_id=e.id
        WHERE a.id=$1 AND e.event_type='appointment_confirmation'
      `, [id]);
      return row;
    }
    async function expectOutcome(id: number, wa: string, sms: string | null, email: string) {
      const row = await waitFor("worker outcome", async () => {
        const row = await read(id);
        return row?.wa === wa && row.sms === sms && row.email === email ? row : undefined;
      }, 75_000);
      assert.equal(row.booking, "booked");
      return row;
    }
    const a = await book(0);
    const b = await book(1);
    const c = await book(2);
    const d = await book(3);
    const e = await book(4);
    const delivered = await expectOutcome(a, "delivered", null, "not_needed");
    await expectOutcome(b, "failed", "delivered", "not_needed");
    const email = await expectOutcome(c, "failed", "failed", "sent");
    assert.match(email.email_id, /^email\.simulation-/);
    const unknownWa = await expectOutcome(d, "unknown", null, "not_needed");
    assert.equal(unknownWa.wa_id, null);
    const acceptedSms = await expectOutcome(e, "failed", "accepted", "pending");
    assert.equal(acceptedSms.email_id, null);
    const operationsPath = "/api/appointments/" + a + "/notification-operations";
    assert.ok([401, 403].includes((await fetch(baseURL + operationsPath)).status));
    const operations = await context.request.get(operationsPath);
    assert.equal(operations.status(), 200, await operations.text());
    const state = await operations.json();
    const rawPath = "/api/admin/dev/notifications/appointment/" + a;
    assert.equal((await context.request.get(rawPath)).status(), 404, "global administrator alone must not read provider metadata");
    assert.equal((await context.request.get(rawPath, {
      headers: { "X-KodaTechs-Notification-Operator": operatorToken + "-invalid" },
    })).status(), 404);
    const raw = await context.request.get(rawPath, { headers: { "X-KodaTechs-Notification-Operator": operatorToken } });
    assert.equal(raw.status(), 200, await raw.text());
    assert.equal(raw.headers()["cache-control"], "private, no-store");
    assert.ok((await raw.json()).some(event => event.wamid));

    const { rows: [reportDate] } = await db.query("SELECT start_time::date::text AS day FROM appointments WHERE id=$1", [a]);
    const report = await context.request.get("/api/admin/export", {
      params: { startDate: reportDate.day, endDate: reportDate.day },
    });
    assert.equal(report.status(), 200, (await report.text()).slice(0, 100));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await report.body());
    assert.ok(workbook.worksheets.length);
    workbook.eachSheet(sheet => sheet.eachRow(row => row.eachCell(cell => {
      assert.doesNotMatch(cell.text, /wamid\.|sms\.simulation-|email\.simulation-|monthly_budget_limit|estimated_cost_eur_micros/i);
    })));
    assert.equal(state.preference.whatsappOptIn, true);
    assert.equal(state.preference.smsOptIn, null);
    assert.equal(state.preference.bookingSmsOptIn, true);
    assert.deepEqual((await db.query("SELECT source, selected_action, notice_version, actor_id IS NOT NULL AS identified FROM appointment_channel_consents WHERE appointment_id=$1", [a])).rows,
      [{ source: "public_request", selected_action:"notify", notice_version:"actions_v2", identified:false }]);
    assert.ok(state.events.some(event => event.activity.some(step => step.status === "delivered")));
    assert.doesNotMatch(JSON.stringify(state), /contact_key|estimated_cost|monthly|budget|provider_message_id|wamid\./i);
    for (const method of ["GET","PUT"]) {
      assert.equal((await context.request.fetch("/api/admin/notification-sms/budget", { method })).status(), 404);
    }
    const preferenceRoute = operationsPath + "/sms-preference";
    const preference = { optedIn: true, source: "customer_written", version: state.preference.version };
    assert.equal((await context.request.put(preferenceRoute, { data: { ...preference, monthlyCents: 500 } })).status(), 400);
    const { rows:[otherLocation] } = await db.query("INSERT INTO locations(name,slug) VALUES('QA secondary','qa-secondary') RETURNING id");
    const scopedHeaders = { "x-location-id": String(otherLocation.id) };
    assert.ok([403,404].includes((await context.request.get(operationsPath, { headers: scopedHeaders })).status()));
    assert.ok([403,404].includes((await context.request.put(preferenceRoute, { headers: scopedHeaders, data: preference })).status()));
    const { rows:[viewer] } = await db.query(`INSERT INTO users(username,email,display_name,password_hash,status)
      VALUES('viewer','viewer@example.test','QA Viewer',$1,'active') RETURNING id`, [await bcrypt.hash(password, 4)]);
    await db.query("INSERT INTO user_access_scopes(user_id,location_id,preset_key) VALUES($1,1,'consultation')", [viewer.id]);
    const restricted = await newIsolatedContext();
    const viewerLogin = await restricted.request.post("/api/admin/login", { data: { username: "viewer", password } });
    assert.equal(viewerLogin.status(), 200, await viewerLogin.text());
    assert.equal((await restricted.request.get(operationsPath)).status(), 403);
    assert.equal((await restricted.request.put(preferenceRoute, { data: preference })).status(), 403);
    await restricted.close();
    const writes = await Promise.all([1, 2].map(() => context.request.put(preferenceRoute, { data: preference })));
    assert.deepEqual(writes.map(r => r.status()).sort(), [204, 409], output);
    assert.equal((await (await context.request.get(operationsPath)).json()).preference.smsOptIn, true);
    const audit = await db.query("SELECT opted_in,source,actor_id FROM appointment_sms_preference_audit WHERE appointment_id=$1", [a]);
    assert.deepEqual(audit.rows, [{ opted_in:true, source:"customer_written", actor_id:user.rows[0].id }]);
    const grants = await db.query(`SELECT count(*)::int AS n FROM (VALUES ('anon'),('authenticated'),('service_role')) AS roles(name)
      CROSS JOIN (VALUES ('appointment_sms_attempts'),('appointment_sms_budget_alerts'),('appointment_sms_preference_audit')) AS relations(name)
      WHERE has_table_privilege(roles.name, relations.name, 'SELECT') OR has_table_privilege(roles.name,relations.name,'UPDATE')`);
    assert.equal(grants.rows[0].n,0);
    assert.deepEqual((await db.query(`SELECT status FROM meta_webhook_receipts
      WHERE notification_event_id=$1 ORDER BY id`, [delivered.event_id])).rows.map(row => row.status), ["sent", "delivered"]);
    assert.deepEqual((await db.query(`SELECT status FROM appointment_sms_receipts
      WHERE attempt_id=$1 ORDER BY received_at, receipt_key`, [email.attempt_id])).rows.map(row => row.status), ["failed", "accepted"]);

    const f = await book(5);
    const pending = await waitFor("SMS submission entered simulator", async () => {
      const row = await read(f);
      return row?.started_at && row.sms === "pending" ? row : undefined;
    });
    await context.close();
    await stopChild(child);
    // Simulate elapsed recovery time, without changing the saved attempt or its outcome.
    await db.query("UPDATE appointment_sms_attempts SET reserved_at=reserved_at-interval '2 minutes' WHERE id=$1", [pending.attempt_id]);
    await start(simulation, true);
    const interrupted = await expectOutcome(f, "failed", "unknown", "pending");
    assert.equal(interrupted.reason, "SMS_RESERVATION_INTERRUPTED");
    assert.equal(interrupted.attempt_id, pending.attempt_id);
    assert.equal(interrupted.email_id, null);
    assert.equal((await expectOutcome(e, "failed", "accepted", "pending")).attempt_id, acceptedSms.attempt_id);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM appointment_sms_attempts")).rows[0].n, 4);

    const restartedContext = await newIsolatedContext();
    const restartedLogin = await restartedContext.request.post("/api/admin/login", { data: { username: "admin", password } });
    assert.equal(restartedLogin.status(), 200, await restartedLogin.text());
    const adminPage = await restartedContext.newPage();
    await adminPage.clock.install();
    await adminPage.goto("/admin");
    await adminPage.getByRole("tab", { name: "Marcações", exact: true }).click();
    await adminPage.getByRole("button", { name: "Próximas" }).click();
    const deliveredBooking = adminPage.getByRole("button", { name: /Abrir detalhes.*QA Simulation 0,/ });
    const communicationTitle = adminPage.getByRole("dialog").locator("summary", {
      hasText: "Histórico de comunicações e preferências",
    });
    let preferenceReads = 0;
    let preferenceWrites = 0;
    adminPage.on("request", request => {
      const route = new URL(request.url()).pathname;
      if (request.method() === "GET" && route === operationsPath) preferenceReads++;
      if (request.method() === "PUT" && route === preferenceRoute) preferenceWrites++;
    });
    assert.equal(await deliveredBooking.getByTestId(`appointment-${a}-whatsapp-failure`).count(), 0);
    await deliveredBooking.click();
    const deliveredDialog = adminPage.getByRole("dialog");
    await deliveredDialog.getByText("Entrega confirmada por WhatsApp", { exact: true }).waitFor();
    await deliveredDialog.getByText("Ver canais e tentativas", { exact: true }).first().click();
    await deliveredDialog.getByText("Email alternativo dispensado", { exact: true }).waitFor();
    assert.equal(await deliveredDialog.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth), true);
    assert.equal(await deliveredDialog.getByTestId("appointment-mark-contacted-phone").count(), 0);
    assert.equal(await communicationTitle.count(), 1);
    await communicationTitle.click();
    await deliveredDialog.getByText("Preferência SMS do contacto · Autorizado", { exact: true }).waitFor();
    assert.equal(preferenceReads, 1, "opening the section issues exactly one read");
    const confirmationHistory = deliveredDialog.getByText("Confirmação da marcação · Revisão atual", { exact: true });
    await confirmationHistory.click();
    await deliveredDialog.getByText(/WhatsApp · Enviado$/).waitFor();
    await deliveredDialog.getByText(/WhatsApp · Entregue$/).waitFor();
    await confirmationHistory.click();
    assert.equal(preferenceReads, 1, "opening or closing an event does not reload the section");
    await deliveredDialog.getByLabel("Como é que a cliente indicou a preferência de SMS?").selectOption("customer_phone");
    await deliveredDialog.getByRole("button", { name: "Registar recusa SMS" }).click();
    await deliveredDialog.getByRole("status").getByText("Preferência guardada.").waitFor();
    await deliveredDialog.getByText("Preferência SMS do contacto · Recusado", { exact: true }).waitFor();
    assert.equal(preferenceWrites, 1, "one UI action issues exactly one write");
    assert.equal(preferenceReads, 2, "one read refreshes the preference after the write");
    const updatedAudit = await db.query("SELECT opted_in,source,actor_id FROM appointment_sms_preference_audit WHERE appointment_id=$1 ORDER BY created_at, id", [a]);
    assert.deepEqual(updatedAudit.rows, [
      { opted_in: true, source: "customer_written", actor_id: user.rows[0].id },
      { opted_in: false, source: "customer_phone", actor_id: user.rows[0].id },
    ]);
    await adminPage.keyboard.press("Escape");
    await deliveredDialog.waitFor({ state: "hidden" });
    await deliveredBooking.click();
    assert.equal(await communicationTitle.count(), 1);
    await communicationTitle.click();
    await deliveredDialog.getByText("Preferência SMS do contacto · Recusado", { exact: true }).waitFor();

    await adminPage.reload();
    await adminPage.getByRole("tab", { name: "Marcações", exact: true }).click();
    await adminPage.getByRole("button", { name: "Próximas" }).click();
    await deliveredBooking.click();
    await communicationTitle.waitFor();
    assert.equal(await communicationTitle.count(), 1);
    await communicationTitle.click();
    await deliveredDialog.getByText("Preferência SMS do contacto · Recusado", { exact: true }).waitFor();
    assert.equal(preferenceWrites, 1);
    const capture = process.env.NOTIFICATION_TEST_SCREENSHOTS;
    if (capture) for (const width of [320,390,1366]) {
      await adminPage.setViewportSize({ width, height: 900 });
      await deliveredDialog.screenshot({ path: path.join(capture, "beauty-notificacoes-" + width + ".png"), animations:"disabled" });
    }
    await adminPage.keyboard.press("Escape");
    await deliveredDialog.waitFor({ state: "hidden" });
    // Model an enrolled acceptance that has exceeded the reconciliation window.
    // The test changes only the disposable PostgreSQL fixture.
    const providerId = randomUUID();
    await db.query(`
      UPDATE appointment_notification_events SET email_provider_message_id=$2,
        resend_receipt_token=gen_random_uuid(), email_attempted_at=now() AT TIME ZONE 'UTC' - interval '11 minutes'
      WHERE id=$1
    `, [email.event_id, providerId]);
    await db.query(`
      INSERT INTO appointment_resend_email_receipts (receipt_key,event_id,provider_message_id,status,occurred_at)
      VALUES ('qa-alert-accepted',$1,$2,'accepted',clock_timestamp()-interval '11 minutes')
    `, [email.event_id, providerId]);
    const alertContext = await newIsolatedContext();
    const alertLogin = await alertContext.request.post("/api/admin/login", { data: { username: "admin", password } });
    assert.equal(alertLogin.status(), 200, await alertLogin.text());
    const alertPage = await alertContext.newPage();
    await alertPage.clock.install();
    await alertPage.goto("/admin");
    const upperAlert = alertPage.getByTestId(`communication-alert-${c}`);
    await upperAlert.waitFor({ state: "visible" });
    assert.equal(await alertPage.getByTestId(`communication-alert-${a}`).count(), 0);
    assert.equal(await alertPage.getByTestId(`communication-alert-${b}`).count(), 0);
    const topAlertPage = await alertContext.newPage();
    await topAlertPage.clock.install();
    await topAlertPage.goto("/admin");
    await topAlertPage.getByTestId(`communication-alert-${c}`).waitFor();
    if (capture) for (const width of [320, 390, 1366]) {
      await topAlertPage.setViewportSize({ width, height: 900 });
      await topAlertPage.getByRole("region", { name: "Comunicações a resolver" }).screenshot({ path: path.join(capture, `upper-alert-before-${width}.png`), animations: "disabled" });
    }
    await alertPage.getByRole("tab", { name: "Marcações", exact: true }).click();
    await alertPage.getByRole("button", { name: "Próximas" }).click();
    const alertBooking = alertPage.getByRole("button", { name: /Abrir detalhes.*QA Simulation 2,/ });
    const badge = alertBooking.getByTestId(`appointment-${c}-whatsapp-failure`);
    await badge.waitFor({ state: "visible" });
    if (capture) for (const width of [390, 1366]) {
      await alertPage.setViewportSize({ width, height: 900 });
      await alertBooking.screenshot({ path: path.join(capture, `resend-alert-before-${width}.png`), animations: "disabled" });
    }
    const fallbackBooking = adminPage.getByRole("button", { name: /Abrir detalhes.*QA Simulation 2,/ });
    await fallbackBooking.click();
    const fallbackDialog = adminPage.getByRole("dialog");
    await fallbackDialog.getByText("Email aceite pelo fornecedor", { exact: true }).waitFor();
    await fallbackDialog.getByText("Entrega por confirmar", { exact: true }).waitFor();
    let historyReads = 0;
    const fallbackHistoryPath = "/api/appointments/" + c + "/notification-operations";
    adminPage.on("request", request => {
      if (request.method() === "GET" && new URL(request.url()).pathname === fallbackHistoryPath) historyReads++;
    });
    const section = fallbackDialog.locator("summary", { hasText: "Histórico de comunicações e preferências" });
    await section.click();
    await fallbackDialog.getByText("Confirmação da marcação · Revisão atual", { exact: true }).click();
    await fallbackDialog.getByText(/Email · Aceite pelo fornecedor$/).first().waitFor();
    assert.equal(historyReads, 1);

    // In this disposable database, model the evidence that the authenticated webhook persists.
    await db.query(`
      INSERT INTO appointment_resend_email_receipts (receipt_key,event_id,provider_message_id,status,occurred_at)
      VALUES ('qa-fresh-email-delivery',$1,$2,'delivered',clock_timestamp())
    `, [email.event_id, providerId]);
    const alertRefresh = alertPage.waitForResponse(response => new URL(response.url()).pathname === "/api/appointments" && response.ok());
    await alertPage.clock.fastForward(30_001);
    await alertRefresh;
    await badge.waitFor({ state: "hidden" });
    await topAlertPage.clock.fastForward(30_001);
    await topAlertPage.getByTestId(`communication-alert-${c}`).waitFor({ state: "hidden" });
    if (capture) for (const width of [320, 390, 1366]) {
      await topAlertPage.setViewportSize({ width, height: 900 });
      await topAlertPage.screenshot({ path: path.join(capture, `upper-alert-after-${width}.png`), animations: "disabled" });
    }
    await topAlertPage.close();
    await alertBooking.waitFor({ state: "visible" });
    if (capture) for (const width of [390, 1366]) {
      await alertPage.setViewportSize({ width, height: 900 });
      await alertBooking.screenshot({ path: path.join(capture, `resend-alert-after-${width}.png`), animations: "disabled" });
    }
    await adminPage.clock.fastForward(30_001);
    await fallbackDialog.getByText(/Email · Entregue$/).waitFor();
    assert.equal(historyReads, 2, "a new receipt updates the open history with one read");
    await section.click();
    const agendaRefresh = adminPage.waitForResponse(response => new URL(response.url()).pathname === "/api/appointments");
    await adminPage.clock.fastForward(30_001);
    await agendaRefresh;
    assert.equal(historyReads, 2, "collapsed history makes no periodic request");
    await alertContext.close();

    assert.equal(await fallbackDialog.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth), true);
    await fallbackDialog.getByText("Mais ações", { exact: true }).click();
    await fallbackDialog.getByRole("button", { name: "Histórico", exact: true }).click();
    const customerHistory = adminPage.getByRole("dialog", { name: "Histórico do cliente" });
    await customerHistory.getByText("Ver comunicações da marcação", { exact: true }).click();
    await customerHistory.getByText("Confirmação da marcação · Revisão atual", { exact: true }).click();
    await customerHistory.getByText(/Email · Entregue$/).waitFor();
    if (capture) await customerHistory.screenshot({ path: path.join(capture, "customer-history.png"), animations: "disabled" });
    await adminPage.keyboard.press("Escape");
    await customerHistory.waitFor({ state: "hidden" });
    if (await fallbackDialog.isVisible()) await adminPage.keyboard.press("Escape");
    await fallbackDialog.waitFor({ state: "hidden" });
    await adminPage.getByRole("button", { name: /Abrir detalhes.*QA Simulation 5,/ }).click();
    const dialog = adminPage.getByRole("dialog");
    await dialog.getByText("Entrega por confirmar", { exact: true }).first().waitFor();
    await dialog.getByText("Ver canais e tentativas", { exact: true }).first().click();
    await dialog.getByText("SMS a aguardar confirmação de entrega", { exact: true }).waitFor();
    await dialog.getByText("Email a aguardar resultado do SMS", { exact: true }).waitFor();
    assert.equal(await dialog.getByText("Email alternativo pendente", { exact: true }).count(), 0);
    await adminPage.keyboard.press("Escape");
    await adminPage.getByRole("button", { name: /Abrir detalhes.*QA Simulation 4,/ }).click();
    await dialog.getByText("Ver canais e tentativas", { exact: true }).first().click();
    await dialog.getByText("SMS aceite pelo fornecedor", { exact: true }).waitFor();
    await dialog.getByText("Email a aguardar resultado do SMS", { exact: true }).waitFor();

    await adminPage.keyboard.press("Escape");
    const omittedId = await book(6, restartedContext.request);
    const omitted = await expectOutcome(omittedId, "skipped", "skipped", "skipped");
    assert.equal(omitted.email_id, null);
    assert.equal(omitted.started_at, null);
    await adminPage.reload();
    assert.equal(await adminPage.getByTestId("admin-build-version").count(), 0);
    const runtime = await restartedContext.request.get("/api/admin/runtime-status");
    assert.deepEqual(Object.keys(await runtime.json()), ["externalSendingDisabled"]);
    await adminPage.getByRole("tab", { name: "Agenda", exact: true }).click();
    assert.equal(await adminPage.getByTestId(`communication-alert-${omittedId}`).count(), 0);
    await adminPage.getByRole("tab", { name: "Marcações", exact: true }).click();
    await adminPage.getByRole("button", { name: "Próximas" }).click();
    const omittedBooking = adminPage.getByRole("button", { name: /Abrir detalhes.*QA Simulation 6,/ });
    await omittedBooking.waitFor();
    assert.equal(await omittedBooking.getByTestId(`appointment-${omittedId}-whatsapp-failure`).count(), 0);
    await omittedBooking.click();
    await dialog.getByText("Sem canal de comunicação disponível", { exact: true }).waitFor();
    await dialog.getByText("Assinalar como contactada", { exact: true }).waitFor();
    assert.equal(await dialog.getByTestId("appointment-open-sms").count(), 0);
    // Dismissing the explicit confirmation must not record a contact or send a message.
    let confirmedPrompt = false;
    let contactWrites = 0;
    adminPage.on("request", request => {
      if (request.method() === "POST" && /manual-whatsapp|communication-failures/.test(request.url())) contactWrites++;
    });
    adminPage.once("dialog", async prompt => {
      confirmedPrompt = prompt.type() === "confirm" && prompt.message().includes("não envia mensagens");
      await prompt.dismiss();
    });
    await dialog.getByTestId("appointment-mark-contacted-phone").click();
    assert.ok(confirmedPrompt);
    assert.equal(contactWrites, 0);
    assert.equal(await dialog.getByTestId("appointment-mark-contacted-sms").count(), 0);
    await dialog.getByText("Ver canais e tentativas", { exact: true }).first().click();
    await dialog.getByText("O cliente optou por não receber notificações WhatsApp/SMS nesta marcação.", {exact:true}).first().waitFor();
    if (capture) for (const width of [390, 1366]) {
      await adminPage.setViewportSize({ width, height: 900 });
      await dialog.screenshot({ path: path.join(capture, `sem-canal-${width}.png`), animations: "disabled" });
    }
    const contactRoute = "/api/admin/appointments/" + omittedId + "/communication-failures/" + omitted.event_id + "/contacted";
    const savedContact = await restartedContext.request.post(contactRoute, { data: { contactMethod: "phone" } });
    assert.equal(savedContact.status(), 200, await savedContact.text());
    assert.equal((await db.query("SELECT count(*)::int AS n FROM appointment_communication_followups WHERE appointment_notification_event_id=$1", [omitted.event_id])).rows[0].n, 1);
    assert.equal((await read(omittedId)).email_id, null);
    const onlyEmail = await book(7, restartedContext.request);
    const emailOnlyOutcome = await expectOutcome(onlyEmail,"skipped","skipped","sent");
    assert.equal(emailOnlyOutcome.started_at, null);
    assert.equal(emailOnlyOutcome.reason, "SMS_BOOKING_DECLINED");
    const noEmail = await book(8, restartedContext.request);
    await expectOutcome(noEmail,"failed","delivered","not_needed");
    await stopChild(child);
    await db.query("UPDATE appointment_notification_events SET created_at='2000-01-01' WHERE id=$1", [delivered.event_id]);
    await expectBlocked(simulation, /pre-existing outbox/);
    await start({ ...common, DATABASE_URL: dsn + "/beauty_normal_test", BEAUTY_NOTIFICATION_SIMULATION_ENABLED: "false" }, false);
    assert.equal((await normalDb.query("SELECT count(*)::int AS n FROM appointment_sms_attempts")).rows[0].n, 0);
    assert.equal((await normalDb.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0].n, 49);
    assert.equal(await readFile(blockedPath, "utf8"), "", "the application attempted a non-loopback connection");
  } finally {
    await browser?.close();
    await stopChild(child);
    for (const pool of pools) await pool.end();
    if (started) await stopEmbeddedPostgres(cluster, databaseDir);
    await rm(dir, { recursive: true, force: true });
  }
});
