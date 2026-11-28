import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import EmbeddedPostgres from "embedded-postgres";
import { chromium, type Browser } from "playwright";
import pg from "pg";
import type { PublicAppointmentRequestProposal } from "../../shared/appointment-requests";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import { runDatabaseBootstrap } from "../../server/database-bootstrap";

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

// pg-pool removes clients from its count before their sockets have closed, so
// pool.end() can resolve before its "remove" events. PostgreSQL fast shutdown
// must wait for those events or it can terminate a still-closing client.
function trackPool(pool: pg.Pool) {
  const clients = new Set<pg.PoolClient>();
  let onDrained: (() => void) | undefined;
  pool.on("connect", (client) => clients.add(client));
  pool.on("remove", (client) => {
    clients.delete(client);
    if (clients.size === 0) onDrained?.();
  });
  return async () => {
    await pool.end();
    if (clients.size > 0) await new Promise<void>((resolve) => { onDrained = resolve; });
  };
}

async function stopServer(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    let terminationError: unknown;
    const cleanup = () => {
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
    };
    const onExit = () => { cleanup(); resolve(); };
    const onError = (error: Error) => { cleanup(); reject(error); };
    // This bounds real OS process termination; the success path waits for exit.
    const timer = setTimeout(() => onError(new Error(
      `Timed out stopping server process ${child.pid}`, { cause: terminationError },
    )), 10_000);
    child.once("exit", onExit);
    child.once("error", onError);
    if (child.exitCode !== null || child.signalCode !== null) {
      onExit();
    } else if (process.platform === "win32" && child.pid) {
      void runCommand("taskkill", ["/PID", String(child.pid), "/T", "/F"], process.env).catch((error) => {
        if (child.exitCode !== null || child.signalCode !== null) onExit();
        else terminationError = error;
      });
    } else {
      child.kill("SIGKILL");
    }
  });
}

async function waitForServer(baseUrl: string, output: () => string) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // The isolated runtime has not opened its port yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  process.stderr.write(`Lifecycle integration server startup output:\n${output()}\n`);
  throw new Error(`Timed out waiting for lifecycle integration server:\n${output()}`);
}

function utcStart(daysAhead: number, hour: number) {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + daysAhead);
  value.setUTCHours(hour, 0, 0, 0);
  return value.toISOString();
}

test("public browser, real API, PostgreSQL, admin decision and client response remain consistent", { timeout: 300_000 }, async () => {
  const databaseDirectory = await mkdtemp(path.join(tmpdir(), "beauty-request-browser-pg-"));
  const postgresPort = await availablePort();
  const applicationPort = await availablePort();
  const password = "beauty-request-browser-test";
  const postgres = new EmbeddedPostgres({
    databaseDir: databaseDirectory,
    port: postgresPort,
    user: "postgres",
    password,
    persistent: false,
    onLog: () => undefined,
    onError: () => undefined,
  });
  let postgresStarted = false;
  let databasePool: pg.Pool | undefined;
  let closeDatabasePool: (() => Promise<void>) | undefined;
  let closeApplicationPool: (() => Promise<void>) | undefined;
  let serverProcess: ReturnType<typeof spawn> | undefined;
  let serverOutput = "";
  let browser: Browser | undefined;

  try {
    await postgres.initialise();
    await postgres.start();
    postgresStarted = true;
    const postgresServerUrl = `postgresql://postgres:${password}@127.0.0.1:${postgresPort}/`;
    const bootstrapPool = new pg.Pool({ connectionString: `${postgresServerUrl}postgres` });
    const closeBootstrapPool = trackPool(bootstrapPool);
    try {
      await bootstrapPool.query(
        "CREATE DATABASE beauty_request_browser_test ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0",
      );
    } finally {
      await closeBootstrapPool();
    }
    const databaseUrl = `${postgresServerUrl}beauty_request_browser_test`;
    const baseUrl = `http://127.0.0.1:${applicationPort}`;
    const environment = {
      ...process.env,
      DATABASE_URL: databaseUrl,
      DATABASE_SCHEMA: "public",
      DATABASE_POOL_MAX: "8",
      NODE_ENV: "development",
      APP_ENV: "development",
      BUSINESS_VERTICAL: "beauty",
      BUSINESS_THEME: "beauty-clean",
      AUTH_RUNTIME_MODE: "canonical",
      PORT: String(applicationPort),
      PUBLIC_URL: baseUrl,
      SESSION_SECRET: "beauty-request-browser-secret-at-least-32-characters",
      ADMIN_INITIAL_PASSWORD: "Beauty-Request-Browser-Admin-2026!",
      DEMO_MODE: "false",
      MULTI_LOCATION_ENABLED: "false",
      MAX_LOCATIONS: "1",
      PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED: "false",
      BEAUTY_V2_FEATURES_ENABLED: "true",
      BEAUTY_QA_LOCATION_ID: "1",
      APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true",
      NOTIFICATION_OUTBOX_WORKER_ENABLED: "false",
      APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED: "true",
      APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED: "false",
      APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED: "false",
      STAFF_REQUEST_EMAILS_ENABLED: "false",
      WHATSAPP_NOTIFICATIONS_ENABLED: "false",
      META_WHATSAPP_WEBHOOK_ENABLED: "false",
      META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "false",
      MESSAGING_PROVIDER: "none",
      RESEND_API_KEY: "",
      RESEND_FROM_EMAIL: "",
      PERFORMANCE_TIMINGS_ENABLED: "false",
      MIGRATION_DEFAULT_LOCATION_NAME: "Beauty lifecycle browser QA",
      MIGRATION_DEFAULT_LOCATION_ADDRESS: "Rua QA",
      MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon",
    } satisfies NodeJS.ProcessEnv;
    Object.assign(process.env, environment);
    // The application pool reads DATABASE_URL at module load.
    const applicationPool = (await import("../../server/db")).pool;
    closeApplicationPool = trackPool(applicationPool);

    databasePool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
    closeDatabasePool = trackPool(databasePool);
    await runDatabaseBootstrap(databasePool, { schemaName: "public", environment });
    const location = await databasePool.query<{ id: number }>("SELECT id FROM locations WHERE is_default");
    const locationId = Number(location.rows[0].id);
    const professionals = await databasePool.query<{ id: number }>(`
      INSERT INTO barbers (name, specialty, color, is_visible) VALUES
        ('Ana Lifecycle QA', 'Unhas', '#9f7080', true),
        ('Beatriz Lifecycle QA', 'Estética', '#8f8098', true)
      RETURNING id
    `);
    const services = await databasePool.query<{ id: number }>(`
      INSERT INTO services (name, description, price, duration, is_visible) VALUES
        ('Manicure Lifecycle QA', 'Serviço de teste', 2800, 60, true),
        ('Pele Lifecycle QA', 'Serviço de teste', 4000, 60, true)
      RETURNING id
    `);
    const firstProfessionalId = Number(professionals.rows[0].id);
    const secondProfessionalId = Number(professionals.rows[1].id);
    const firstServiceId = Number(services.rows[0].id);
    const secondServiceId = Number(services.rows[1].id);
    await databasePool.query(`INSERT INTO barber_locations (barber_id, location_id, is_active)
      VALUES ($1, $3, true), ($2, $3, true)`, [firstProfessionalId, secondProfessionalId, locationId]);
    await databasePool.query(`INSERT INTO service_locations (
      service_id, location_id, is_active, buffer_before_minutes, buffer_after_minutes
    ) VALUES ($1, $3, true, 0, 0), ($2, $3, true, 0, 0)`, [firstServiceId, secondServiceId, locationId]);
    await databasePool.query(`INSERT INTO barber_services (barber_id, service_id, location_id)
      VALUES ($1, $3, $5), ($2, $4, $5)`, [
      firstProfessionalId, secondProfessionalId, firstServiceId, secondServiceId, locationId,
    ]);
    await databasePool.query(`INSERT INTO shop_availability (location_id, day_of_week, start_time, end_time, is_open)
      SELECT $1, day, '08:00', '20:00', true FROM generate_series(0, 6) day`, [locationId]);
    await databasePool.query(`INSERT INTO barber_availability (
      location_id, barber_id, day_of_week, start_time, end_time, is_working
    ) SELECT $3, professional_id, day, '08:00', '20:00', true
      FROM unnest(ARRAY[$1::int, $2::int]) professional_id
      CROSS JOIN generate_series(0, 6) day`, [firstProfessionalId, secondProfessionalId, locationId]);
    await databasePool.query(`INSERT INTO business_feature_settings (feature_name, location_id, enabled) VALUES
      ('appointmentRequests', $1, true),
      ('multiServiceAppointments', $1, true),
      ('parallelServiceScheduling', $1, true)`, [locationId]);
    await databasePool.query(`INSERT INTO parallel_service_compatibilities (
      location_id, first_service_id, second_service_id
    ) VALUES ($1, LEAST($2::int, $3::int), GREATEST($2::int, $3::int))`, [locationId, firstServiceId, secondServiceId]);
    const professionalPassword = "Beauty-Browser-Professional-QA!";
    const users = await databasePool.query<{ id: number }>(`
      INSERT INTO users (username, email, display_name, password_hash, status)
      VALUES ('admin', 'admin-browser@example.test', 'Admin QA', $1, 'active'),
             ('professional-qa', 'professional-browser@example.test', 'Profissional QA', $2, 'active')
      RETURNING id
    `, [
      await bcrypt.hash(environment.ADMIN_INITIAL_PASSWORD, 4),
      await bcrypt.hash(professionalPassword, 4),
    ]);
    const [adminUser, professionalUser] = users.rows;
    await databasePool.query(`INSERT INTO user_access_scopes (user_id, location_id, preset_key)
      VALUES ($1, NULL, 'administrator'), ($2, $3, 'professional')`, [
      adminUser.id, professionalUser.id, locationId,
    ]);
    await databasePool.query("UPDATE barbers SET user_id = $1 WHERE id = $2", [professionalUser.id, secondProfessionalId]);

    serverProcess = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
      cwd: process.cwd(), env: environment, stdio: ["ignore", "pipe", "pipe"],
    });
    serverProcess.stdout.on("data", (chunk) => { serverOutput += chunk; });
    serverProcess.stderr.on("data", (chunk) => { serverOutput += chunk; });
    await waitForServer(baseUrl, () => serverOutput);

    browser = await chromium.launch({ headless: true });
    const publicContext = await browser.newContext({ baseURL: baseUrl, timezoneId: "Europe/Lisbon" });
    const publicPage = await publicContext.newPage();
    await publicPage.goto("/booking");
    await publicPage.getByTestId("beauty-v2-booking").waitFor();

    const adminContext = await browser.newContext({ baseURL: baseUrl, timezoneId: "Europe/Lisbon" });
    const adminLogin = await adminContext.request.post("/api/admin/login", {
      data: { username: "admin", password: environment.ADMIN_INITIAL_PASSWORD },
    });
    assert.equal(adminLogin.status(), 200, await adminLogin.text());
    const professionalContext = await browser.newContext({ baseURL: baseUrl, timezoneId: "Europe/Lisbon" });
    const professionalLogin = await professionalContext.request.post("/api/admin/login", {
      data: { username: "professional-qa", password: professionalPassword },
    });
    assert.equal(professionalLogin.status(), 200, await professionalLogin.text());

    // Repeat the complete public request -> admin approval -> persisted calendar path three times.
    const approvedRequestIds: number[] = [];
    for (let iteration = 0; iteration < 3; iteration += 1) {
      const startTime = utcStart(14 + iteration, 10);
      const created = await publicPage.evaluate(async (input) => {
        const response = await fetch("/api/appointment-requests", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        });
        return { status: response.status, body: await response.json() };
      }, {
        startTime,
        customerName: `Cliente Browser QA ${iteration + 1}`,
        customerEmail: `browser-${iteration + 1}@example.test`,
        customerPhone: `+35191000${String(iteration + 1).padStart(4, "0")}`,
        whatsappOptIn: iteration === 0,
        idempotencyKey: `browser-request-cycle-${iteration + 1}`,
        executionMode: "sequential",
        services: [{ serviceId: firstServiceId, barberId: firstProfessionalId }],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const requestId = Number((created.body as { request: { id: number } }).request.id);
      approvedRequestIds.push(requestId);
      if (iteration === 0) {
        const duplicate = await publicPage.evaluate(async (input) => {
          const response = await fetch("/api/appointment-requests", {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
          });
          return { status: response.status, body: await response.json() };
        }, {
          startTime,
          customerName: `Cliente Browser QA ${iteration + 1}`,
          customerEmail: `browser-${iteration + 1}@example.test`,
          customerPhone: `+35191000${String(iteration + 1).padStart(4, "0")}`,
          whatsappOptIn: iteration === 0,
          idempotencyKey: `browser-request-cycle-${iteration + 1}`,
          executionMode: "sequential",
          services: [{ serviceId: firstServiceId, barberId: firstProfessionalId }],
        });
        assert.equal(duplicate.status, 200);
        assert.equal(Number((duplicate.body as { request: { id: number } }).request.id), requestId);
      }

      const approval = await adminContext.request.post(`/api/admin/appointment-requests/${requestId}/approve`);
      assert.equal(approval.status(), 200, await approval.text());
      const detail = await adminContext.request.get(`/api/admin/appointment-requests/${requestId}`);
      assert.equal(detail.status(), 200, await detail.text());
      const body = await detail.json() as {
        status: string;
        confirmedAppointment?: { startTime: string; segments: Array<{ professionalName: string; serviceName: string }> };
      };
      assert.equal(body.status, "approved");
      assert.equal(body.confirmedAppointment?.segments[0]?.professionalName, "Ana Lifecycle QA");
      assert.equal(body.confirmedAppointment?.segments[0]?.serviceName, "Manicure Lifecycle QA");
    }

    assert.equal(Number((await databasePool.query(
      "SELECT count(*) AS count FROM appointment_requests WHERE id = ANY($1::int[]) AND appointment_id IS NOT NULL",
      [approvedRequestIds],
    )).rows[0].count), 3);
    assert.equal(Number((await databasePool.query(
      "SELECT count(*) AS count FROM appointment_request_client_communications WHERE request_id = ANY($1::int[]) AND communication_type = 'request_received'",
      [approvedRequestIds],
    )).rows[0].count), 3);
    const consent = await databasePool.query<{ whatsapp_opt_in: boolean; whatsapp_opt_in_at: Date | null }>(`
      SELECT whatsapp_opt_in, whatsapp_opt_in_at FROM appointment_requests
      WHERE id = ANY($1::int[]) ORDER BY id
    `, [approvedRequestIds]);
    assert.equal(consent.rows[0].whatsapp_opt_in, true);
    assert.ok(consent.rows[0].whatsapp_opt_in_at);
    assert.equal(consent.rows[1].whatsapp_opt_in, false);
    assert.equal(consent.rows[1].whatsapp_opt_in_at, null);

    // A real proposal is created by the authenticated admin and accepted through the public browser page.
    const proposalRequestStart = utcStart(21, 9);
    const proposalRequest = await publicContext.request.post("/api/appointment-requests", { data: {
      startTime: proposalRequestStart,
      customerName: "Cliente Proposta Browser QA",
      customerEmail: "proposal-browser@example.test",
      customerPhone: "+351910009991",
      whatsappOptIn: false,
      idempotencyKey: "browser-proposal-request-1",
      executionMode: "parallel",
      services: [
        { serviceId: firstServiceId, barberId: firstProfessionalId },
        { serviceId: secondServiceId, barberId: secondProfessionalId },
      ],
    } });
    assert.equal(proposalRequest.status(), 201, await proposalRequest.text());
    const proposalRequestId = Number(((await proposalRequest.json()) as { request: { id: number } }).request.id);
    const proposedStartTime = utcStart(22, 11);
    const proposed = await adminContext.request.post(`/api/admin/appointment-requests/${proposalRequestId}/propose`, { data: {
      startTime: proposedStartTime,
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      commandKey: "browser-proposal-command-1",
    } });
    assert.equal(proposed.status(), 200, await proposed.text());
    const linkResponse = await adminContext.request.post(`/api/admin/appointment-requests/${proposalRequestId}/proposal-link`);
    assert.equal(linkResponse.status(), 200, await linkResponse.text());
    const proposalUrl = String(((await linkResponse.json()) as { url: string }).url).replace(/^https?:\/\/[^/]+/, baseUrl);
    await publicPage.goto(proposalUrl);
    await publicPage.getByRole("button", { name: /Aceitar novo hor/i }).click();
    await publicPage.getByRole("heading", { name: /confirmada/i }).waitFor();
    assert.equal(await publicPage.getByRole("button", { name: /Aceitar novo hor/i }).count(), 0);
    const proposalDetail = await adminContext.request.get(`/api/admin/appointment-requests/${proposalRequestId}`);
    const proposalBody = await proposalDetail.json() as {
      status: string;
      confirmedAppointment?: { segments: Array<{ executionStage: number; professionalName: string }> };
    };
    assert.equal(proposalBody.status, "approved");
    assert.equal(proposalBody.confirmedAppointment?.segments.length, 2);
    assert.deepEqual(proposalBody.confirmedAppointment?.segments.map((segment) => segment.executionStage), [0, 0]);
    assert.deepEqual(
      new Set(proposalBody.confirmedAppointment?.segments.map((segment) => segment.professionalName)),
      new Set(["Ana Lifecycle QA", "Beatriz Lifecycle QA"]),
    );

    const duplicateResponse = await publicContext.request.post("/api/appointment-request-proposals/respond", {
      data: { token: new URL(proposalUrl).hash.replace(/^#token=/, ""), decision: "accept" },
    });
    assert.equal(duplicateResponse.status(), 200);
    assert.deepEqual(await duplicateResponse.json(), {
      decision: "accepted",
      reused: true,
      request: { status: "approved" },
    });
    assert.equal(Number((await databasePool.query(
      "SELECT count(*) AS count FROM appointment_requests WHERE id = $1 AND appointment_id IS NOT NULL",
      [proposalRequestId],
    )).rows[0].count), 1);

    const createSimpleRequest = async (key: string, startTime: string, customerName: string) => {
      const response = await publicContext.request.post("/api/appointment-requests", { data: {
        startTime,
        customerName,
        customerEmail: `${key}@example.test`,
        customerPhone: "+351919000001",
        whatsappOptIn: false,
        idempotencyKey: key,
        executionMode: "sequential",
        services: [{ serviceId: firstServiceId, barberId: firstProfessionalId }],
      } });
      assert.equal(response.status(), 201, await response.text());
      return Number(((await response.json()) as { request: { id: number } }).request.id);
    };
    const proposeAndLink = async (requestId: number, startTime: string, commandKey: string, expiresAt: Date) => {
      const response = await adminContext.request.post(`/api/admin/appointment-requests/${requestId}/propose`, { data: {
        startTime, expiresAt: expiresAt.toISOString(), commandKey,
      } });
      assert.equal(response.status(), 200, await response.text());
      const link = await adminContext.request.post(`/api/admin/appointment-requests/${requestId}/proposal-link`);
      assert.equal(link.status(), 200, await link.text());
      return String(((await link.json()) as { url: string }).url).replace(/^https?:\/\/[^/]+/, baseUrl);
    };

    const refusedId = await createSimpleRequest("browser-refusal-request-1", utcStart(25, 9), "Cliente Recusa Browser QA");
    const refused = await adminContext.request.post(`/api/admin/appointment-requests/${refusedId}/refuse`, {
      data: { reason: "Sem disponibilidade para este pedido QA." },
    });
    assert.equal(refused.status(), 200, await refused.text());
    assert.equal(((await refused.json()) as { request: { status: string } }).request.status, "refused");

    const rejectedId = await createSimpleRequest("browser-rejected-proposal-1", utcStart(26, 9), "Cliente Proposta Recusada QA");
    const rejectedUrl = await proposeAndLink(
      rejectedId, utcStart(27, 12), "browser-rejected-command-1", new Date(Date.now() + 7 * 86_400_000),
    );
    const rejectedToken = new URL(rejectedUrl).hash.replace(/^#token=/, "");
    const rejectedResponse = await publicContext.request.post("/api/appointment-request-proposals/respond", {
      data: { token: rejectedToken, decision: "reject" },
    });
    assert.equal(rejectedResponse.status(), 200, await rejectedResponse.text());
    const rejectedInspection = await publicContext.request.post("/api/appointment-request-proposals/inspect", {
      data: { token: rejectedToken },
    });
    assert.equal(rejectedInspection.status(), 200, await rejectedInspection.text());
    assert.equal(((await rejectedInspection.json()) as { status: string }).status, "rejected");
    const rejectedDetail = await adminContext.request.get(`/api/admin/appointment-requests/${rejectedId}`);
    assert.equal(((await rejectedDetail.json()) as { status: string }).status, "pending");

    const expirationId = await createSimpleRequest("browser-expiration-request-1", utcStart(28, 9), "Cliente Expiração QA");
    const expirationUrl = await proposeAndLink(
      expirationId, utcStart(29, 12), "browser-expiration-command-1", new Date(Date.now() + 60_000),
    );
    const requestEngine = await import("../../server/appointment-request-engine");
    const expiredCount = await requestEngine.expireDueAppointmentRequestProposalsWithPool(databasePool, {
      masterEnabled: true,
      businessVertical: "beauty",
      appointmentNotificationsEnabled: true,
      clientLifecycleEmailsEnabled: true,
      now: () => new Date(Date.now() + 120_000),
    });
    assert.equal(expiredCount, 1);
    assert.equal(await requestEngine.expireDueAppointmentRequestProposalsWithPool(databasePool, {
      masterEnabled: true, businessVertical: "beauty", now: () => new Date(Date.now() + 120_000),
    }), 0);
    await publicPage.goto(expirationUrl);
    await publicPage.waitForTimeout(500);
    const expirationPageText = await publicPage.locator("body").innerText();
    assert.match(expirationPageText, /expirou/i, expirationPageText);
    assert.equal(await publicPage.getByRole("button", { name: /Aceitar novo hor/i }).isDisabled(), true);

    const unavailableId = await createSimpleRequest("browser-unavailable-request-1", utcStart(30, 9), "Cliente Indisponível QA");
    const unavailableStart = utcStart(31, 12);
    const unavailableUrl = await proposeAndLink(
      unavailableId, unavailableStart, "browser-unavailable-command-1", new Date(Date.now() + 7 * 86_400_000),
    );
    const blocker = await adminContext.request.post("/api/appointments/block", { data: {
      barberId: firstProfessionalId,
      serviceId: firstServiceId,
      serviceMode: "existing",
      startTime: unavailableStart,
      name: "Bloqueio proposta QA",
      phone: "+351919000099",
      customerEmail: "blocker@example.test",
      isManualBooking: true,
      isRecurring: false,
      allowOutsideHours: false,
    } });
    assert.equal(blocker.status(), 201, await blocker.text());
    await publicPage.goto(unavailableUrl);
    await publicPage.getByRole("button", { name: /Aceitar novo hor/i }).click();
    await publicPage.getByRole("status").filter({ hasText: /deixou de estar dispon/i }).waitFor();
    assert.equal(await publicPage.getByRole("heading", { name: /confirmada/i }).count(), 0);
    assert.equal(Number((await databasePool.query(
      "SELECT count(*) AS count FROM appointment_requests WHERE id = $1 AND appointment_id IS NOT NULL",
      [unavailableId],
    )).rows[0].count), 0);

    // Reagendamento and cancellation use the public management token of a
    // confirmed request and keep the persisted calendar in sync.
    const management = await databasePool.query<{
      id: number; cancel_token: string; reschedule_revision: number;
    }>(`
      SELECT appointment.id, appointment.cancel_token, appointment.reschedule_revision
      FROM appointment_requests request
      INNER JOIN appointments appointment ON appointment.id = request.appointment_id
      WHERE request.id = $1
    `, [approvedRequestIds[0]]);
    const managedAppointment = management.rows[0];
    const rescheduledStart = utcStart(35, 15);
    const rescheduled = await publicContext.request.post(`/api/appointments/reschedule/${managedAppointment.cancel_token}`, {
      data: { startTime: rescheduledStart, expectedRevision: Number(managedAppointment.reschedule_revision) },
    });
    assert.equal(rescheduled.status(), 200, await rescheduled.text());
    const cancelled = await publicContext.request.post(`/api/appointments/cancel/${managedAppointment.cancel_token}`);
    assert.equal(cancelled.status(), 200, await cancelled.text());
    assert.match(String(((await cancelled.json()) as { status: string }).status), /cancelled/);

    const linkedAppointmentId = async (requestId: number) => Number((await databasePool!.query(
      "SELECT appointment_id FROM appointment_requests WHERE id = $1", [requestId],
    )).rows[0].appointment_id);
    const changeStatus = (context: typeof adminContext, appointmentId: number, status: "cancelled" | "no_show") =>
      context.request.patch(`/api/appointments/${appointmentId}/status`, {
        data: { status, expectedStatus: "booked" },
      });
    // The agenda writes its audit entries asynchronously. Read the baseline
    // for the link only after the preceding agenda operation has been audited.
    const waitForAppointmentAudit = async (appointmentId: number, action: string) => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const audit = await databasePool!.query(`
          SELECT actor_user_id, actor_professional_id FROM audit_logs
          WHERE entity_type = 'appointment' AND entity_id = $1 AND action = $2
        `, [appointmentId, action]);
        if (audit.rows[0]) return audit.rows[0];
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error(`Audit entry did not appear for ${action}`);
    };
    const bookingFingerprint = async () => (await databasePool!.query(`
      SELECT md5(jsonb_build_object(
        'bookings', (SELECT jsonb_agg(a ORDER BY a.id) FROM appointments a),
        'segments', (SELECT jsonb_agg(s ORDER BY s.id) FROM appointment_service_segments s),
        'occupancies', (SELECT jsonb_agg(p ORDER BY p.appointment_id, p.position) FROM appointment_occupancy_periods p),
        'requests', (SELECT jsonb_agg(r ORDER BY r.id) FROM appointment_requests r),
        'proposals', (SELECT jsonb_agg(p ORDER BY p.id) FROM appointment_request_proposals p),
        'request_events', (SELECT jsonb_agg(e ORDER BY e.id) FROM appointment_request_events e),
        'notifications', (SELECT jsonb_agg(e ORDER BY e.id) FROM appointment_notification_events e),
        'admin_notifications', (SELECT jsonb_agg(n ORDER BY n.id) FROM admin_notifications n),
        'client_communications', (SELECT jsonb_agg(c ORDER BY c.id) FROM appointment_request_client_communications c),
        'audit', (SELECT jsonb_agg(a ORDER BY a.id) FROM audit_logs a)
      )::text) AS snapshot
    `)).rows[0].snapshot;
    const secondPublicContext = await browser.newContext({
      baseURL: baseUrl, timezoneId: "America/New_York", viewport: { width: 390, height: 780 },
    });
    const secondPublicPage = await secondPublicContext.newPage();
    const openCurrentBooking = async (
      page: typeof publicPage, url: string, heading: string, reload = false,
    ) => {
      const beforeRead = await bookingFingerprint();
      const inspection = page.waitForResponse(response => response.url().endsWith("/api/appointment-request-proposals/inspect")
        && response.request().method() === "POST" && response.status() === 200);
      await (reload ? page.reload() : page.goto(url));
      const response = await inspection;
      assert.match(response.headers()["cache-control"], /no-store/);
      const preview = (await response.json()) as PublicAppointmentRequestProposal;
      assert.equal(preview.status, "accepted");
      assert.deepEqual(Object.keys(preview).sort(), ["appointment", "status"]);
      const booking = preview.appointment;
      assert.ok(booking);
      assert.deepEqual(Object.keys(booking).sort(), ["detailsChanged", "scheduleChanged", "services", "startTime", "status", "timeZone"]);
      for (const service of booking.services) {
        assert.deepEqual(Object.keys(service).sort(), ["durationMinutes", "executionStage", "name", "professionalName", "startTime"]);
      }
      await page.getByRole("heading", { name: heading, exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: /Aceitar novo hor|Não aceitar este hor/i }).count(), 0);
      assert.equal(await page.getByTestId("proposal-current-appointment").locator("time").first().getAttribute("datetime"), booking.startTime);
      assert.match(await page.getByTestId("proposal-current-appointment").locator("time").first().innerText(),
        new RegExp(new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit" })
          .format(new Date(booking.startTime))));
      assert.deepEqual(await bookingFingerprint(), beforeRead, "inspecting or reloading the link must not change booking, agenda, audit or delivery state");
      return booking;
    };
    const confirmed = await openCurrentBooking(publicPage, proposalUrl, "Marcação confirmada");
    assert.equal(confirmed.startTime, proposedStartTime);
    assert.deepEqual(confirmed.services.map(service => service.startTime), [proposedStartTime, proposedStartTime]);

    const parallelAppointmentId = await linkedAppointmentId(proposalRequestId);
    const parallelMovedTime = utcStart(36, 15);
    const parallelMoved = await adminContext.request.patch(`/api/appointments/${parallelAppointmentId}`, {
      data: { startTime: parallelMovedTime, expectedRevision: 0 },
    });
    assert.equal(parallelMoved.status(), 200, await parallelMoved.text());
    const movedPreview = await openCurrentBooking(secondPublicPage, proposalUrl, "Marcação reagendada");
    assert.equal(movedPreview.startTime, parallelMovedTime);
    assert.equal(movedPreview.scheduleChanged, true);
    assert.equal(movedPreview.detailsChanged, false);
    assert.deepEqual(movedPreview.services.map(service => [service.startTime, service.executionStage]),
      [[parallelMovedTime, 0], [parallelMovedTime, 0]]);

    const parallelCancelled = await changeStatus(adminContext, parallelAppointmentId, "cancelled");
    assert.equal(parallelCancelled.status(), 200, await parallelCancelled.text());
    const cancellationAudit = await waitForAppointmentAudit(parallelAppointmentId, "appointment.status_changed");
    assert.equal(cancellationAudit.actor_user_id, adminUser.id);
    const cancelledPreview = await openCurrentBooking(secondPublicPage, proposalUrl, "Marcação cancelada", true);
    assert.equal(cancelledPreview.status, "cancelled");
    assert.equal(await secondPublicPage.getByRole("heading", { name: /confirmada|reagendada/i }).count(), 0);
    assert.equal(Number((await databasePool.query(
      "SELECT count(*) AS count FROM appointment_occupancy_periods WHERE appointment_id = $1", [parallelAppointmentId],
    )).rows[0].count), 0);
    const beforeReplay = await bookingFingerprint();
    const proposalToken = (url: string) => new URL(url).hash.replace(/^#token=/, "");
    const respond = (url: string, decision: "accept" | "reject") =>
      publicContext.request.post("/api/appointment-request-proposals/respond", { data: { token: proposalToken(url), decision } });
    assert.equal((await respond(proposalUrl, "reject")).status(), 404);
    const repeatAccepted = await respond(proposalUrl, "accept");
    assert.equal(repeatAccepted.status(), 200);
    assert.equal((await repeatAccepted.json()).reused, true);
    assert.deepEqual(await bookingFingerprint(), beforeReplay);

    const replacedUrl = await proposeAndLink(
      rejectedId, utcStart(37, 11), "browser-replaced-command", new Date(Date.now() + 7 * 86_400_000),
    );
    const editableUrl = await proposeAndLink(
      rejectedId, utcStart(37, 12), "browser-editable-command", new Date(Date.now() + 7 * 86_400_000),
    );
    const beforeInactiveReads = await bookingFingerprint();
    await publicPage.goto(replacedUrl);
    await publicPage.getByRole("status").filter({ hasText: /foi substitu/i }).waitFor();
    assert.equal(await publicPage.getByRole("button", { name: /Aceitar novo hor/i }).isDisabled(), true);
    assert.equal((await respond(replacedUrl, "accept")).status(), 404);
    await publicPage.goto(rejectedUrl);
    await publicPage.getByRole("status").filter({ hasText: /foi recusada/i }).waitFor();
    assert.equal(await publicPage.getByRole("button", { name: /Aceitar novo hor/i }).isDisabled(), true);
    assert.equal((await respond(rejectedUrl, "accept")).status(), 404);
    assert.equal((await respond(expirationUrl, "accept")).status(), 410);
    await publicPage.goto("/appointment-request/proposal#token=" + "a".repeat(43));
    await publicPage.getByRole("heading", { name: "Ligação indisponível" }).waitFor();
    assert.deepEqual(await bookingFingerprint(), beforeInactiveReads);

    assert.equal((await respond(editableUrl, "accept")).status(), 200);
    const editableAppointmentId = await linkedAppointmentId(rejectedId);
    const edited = await adminContext.request.patch(`/api/appointments/${editableAppointmentId}`, {
      data: { barberId: secondProfessionalId, serviceId: secondServiceId },
    });
    assert.equal(edited.status(), 200, await edited.text());
    await waitForAppointmentAudit(editableAppointmentId, "appointment.updated");
    const editedPreview = await openCurrentBooking(publicPage, editableUrl, "Marcação atualizada");
    assert.equal(editedPreview.scheduleChanged, false);
    assert.equal(editedPreview.detailsChanged, true);
    assert.deepEqual(editedPreview.services.map(service => [service.name, service.professionalName]),
      [["Pele Lifecycle QA", "Beatriz Lifecycle QA"]]);
    assert.match(await publicPage.getByRole("list", { name: "Serviços da marcação" }).innerText(), /Pele Lifecycle QA.*Beatriz Lifecycle QA/s);
    assert.doesNotMatch(await publicPage.getByTestId("proposal-current-appointment").innerText(), /Manicure Lifecycle QA|Ana Lifecycle QA/);

    // Set fixture times in the past so the real status routes can enforce their timing guards.
    await databasePool.query("UPDATE appointments SET start_time = (now() AT TIME ZONE 'UTC') - interval '3 days' WHERE id = $1", [editableAppointmentId]);
    const completed = await adminContext.request.post(`/api/appointments/${editableAppointmentId}/complete`, {
      data: {
        expectedRevision: Number((await edited.json()).notificationRevision), paymentMethod: "cash", extras: [],
      },
    });
    assert.equal(completed.status(), 200, await completed.text());
    await waitForAppointmentAudit(editableAppointmentId, "appointment.completed");
    assert.equal((await openCurrentBooking(publicPage, editableUrl, "Marcação concluída", true)).status, "completed");

    const noShowUrl = await proposeAndLink(
      expirationId, utcStart(38, 12), "browser-no-show-command", new Date(Date.now() + 7 * 86_400_000),
    );
    assert.equal((await respond(noShowUrl, "accept")).status(), 200);
    const noShowAppointmentId = await linkedAppointmentId(expirationId);
    await databasePool.query("UPDATE appointments SET start_time = (now() AT TIME ZONE 'UTC') - interval '2 days' WHERE id = $1", [noShowAppointmentId]);
    const noShow = await changeStatus(professionalContext, noShowAppointmentId, "no_show");
    assert.equal(noShow.status(), 200, await noShow.text());
    const noShowAudit = await waitForAppointmentAudit(noShowAppointmentId, "appointment.status_changed");
    assert.equal(noShowAudit.actor_user_id, professionalUser.id);
    assert.equal(noShowAudit.actor_professional_id, secondProfessionalId);
    assert.equal((await openCurrentBooking(secondPublicPage, noShowUrl, "Falta registada")).status, "no_show");
    await secondPublicContext.close();

    // Exercise the real outbox with a provider mock. No external transport is
    // configured or contacted; retry and stable idempotency are covered by the
    // PostgreSQL engine regression suite.
    const lifecycleEmails = await import("../../server/appointment-request-client-communications");
    const deliveredKeys = new Set<string>();
    const processedEmails = await lifecycleEmails.processPendingAppointmentRequestClientEmails({
      databasePool,
      processingEnabled: true,
      now: () => new Date(Date.now() + 180_000),
      sendEmail: async (params) => {
        assert.equal(deliveredKeys.has(params.idempotencyKey), false);
        deliveredKeys.add(params.idempotencyKey);
        return { sent: true, providerMessageId: `mock-${deliveredKeys.size}`, errorCode: null };
      },
    });
    assert.ok(processedEmails >= 1, `expected mocked lifecycle email processing, received ${processedEmails}`);
    assert.equal(deliveredKeys.size, processedEmails);
    assert.equal(Number((await databasePool.query(`
      SELECT count(*) AS count FROM appointment_request_client_communications
      WHERE email_status IN ('pending', 'retry', 'sending')
    `)).rows[0].count), 0);

    const campaignEndpoint = "/api/admin/beauty-v2/qa/campaigns";
    const campaignInput = { data: { reference: "QA-UAT-0036" } };
    for (const context of [publicContext, professionalContext]) {
      assert.ok([401, 403].includes((await context.request.post(campaignEndpoint, campaignInput)).status()));
    }
    const otherLocationId = Number((await databasePool.query(`
      INSERT INTO locations (name,slug,address,timezone,is_active)
      VALUES ('Other QA location','other-qa-location','Rua QA','Europe/Lisbon',true) RETURNING id
    `)).rows[0].id);
    assert.equal((await adminContext.request.post(campaignEndpoint, {
      ...campaignInput, headers: { "X-Location-Id": String(otherLocationId) },
    })).status(), 403);
    const campaignResponse = await adminContext.request.post(campaignEndpoint, campaignInput);
    assert.equal(campaignResponse.status(), 201, await campaignResponse.text());
    const campaign = await campaignResponse.json() as { id: string; locationId: number };
    assert.equal(campaign.locationId, locationId);
    const payload = (key: string, day: number) => ({
      startTime: utcStart(day, 11), customerName: `QA 0036 ${key}`,
      customerEmail: `${key}@example.test`, customerPhone: "+351919000001",
      whatsappOptIn: true, idempotencyKey: key, executionMode: "sequential",
      services: [{ serviceId: firstServiceId, barberId: firstProfessionalId }],
    });
    const qaEndpoint = `${campaignEndpoint}/${campaign.id}/requests`;
    const createQaRequest = async (key: string, day: number) => {
      const response = await adminContext.request.post(qaEndpoint, { data: payload(key, day) });
      assert.equal(response.status(), 201, await response.text());
      return Number((await response.json()).request.id);
    };
    const qaRequest = await createQaRequest("campaign-approved", 45);
    const { createBeautyQaCampaign } = await import("../../server/beauty-qa-communications");
    const otherCampaign = await createBeautyQaCampaign(databasePool, otherLocationId, adminUser.id, "QA-OTHER-LOCATION");
    assert.ok(otherCampaign);
    const wrongCampaign = await adminContext.request.post(`${campaignEndpoint}/${otherCampaign.id}/requests`, {
      data: payload("campaign-from-another-location", 45),
    });
    assert.equal(wrongCampaign.status(), 404, await wrongCampaign.text());
    assert.equal((await databasePool.query("SELECT id FROM appointment_requests WHERE idempotency_key='campaign-from-another-location'")).rowCount, 0);
    await assert.rejects(databasePool.query(`
      INSERT INTO beauty_qa_subjects(campaign_id,location_id,actor_user_id,request_id)
      VALUES ($1,$2,$3,$4)
    `, [otherCampaign.id, otherLocationId, adminUser.id, qaRequest]), { code: "23514" });
    const publicUnclassified = await publicContext.request.post("/api/appointment-requests", {
      data: { ...payload("ordinary-booking", 46), qaCampaignId: campaign.id },
    });
    assert.equal(publicUnclassified.status(), 201, await publicUnclassified.text());
    const ordinaryRequest = Number((await publicUnclassified.json()).request.id);
    assert.equal((await databasePool.query("SELECT id FROM appointment_requests WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM beauty_qa_subjects WHERE request_id=$1)", [ordinaryRequest])).rowCount, 1);
    const qaPending = await createQaRequest("campaign-pending", 47);
    const qaProposal = await createQaRequest("campaign-proposal", 48);
    const qaExpiry = await createQaRequest("campaign-expiry", 50);
    const qaCancellation = await createQaRequest("campaign-cancellation", 51);
    const qaApproval = await adminContext.request.post(`/api/admin/appointment-requests/${qaCancellation}/approve`);
    assert.equal(qaApproval.status(), 200, await qaApproval.text());
    const qaBooked = await linkedAppointmentId(qaCancellation);
    await databasePool.query(`
      INSERT INTO appointment_notification_events (appointment_id,event_type,event_revision,event_key,appointment_start_time)
      SELECT id,'appointment_reminder_day_before',notification_revision,'qa-0036-reminder',start_time FROM appointments WHERE id=$1
    `, [qaBooked]);
    const qaReschedule = await adminContext.request.patch(`/api/appointments/${qaBooked}`, {
      data: { startTime: utcStart(52, 14) },
    });
    assert.equal(qaReschedule.status(), 200, await qaReschedule.text());
    assert.equal((await changeStatus(adminContext, qaBooked, "cancelled")).status(), 200);
    const qaCompletion = await createQaRequest("campaign-completion", 53);
    const completionApproval = await adminContext.request.post(`/api/admin/appointment-requests/${qaCompletion}/approve`);
    assert.equal(completionApproval.status(), 200, await completionApproval.text());
    const qaCompletionAppointment = await linkedAppointmentId(qaCompletion);
    const revisionBeforeCompletion = (await databasePool.query(`
      UPDATE appointments SET start_time = (now() AT TIME ZONE 'UTC') - interval '1 day'
      WHERE id = $1 RETURNING notification_revision
    `, [qaCompletionAppointment])).rows[0].notification_revision;
    const qaCompletionResponse = await adminContext.request.post(`/api/appointments/${qaCompletionAppointment}/complete`, {
      data: { expectedRevision: revisionBeforeCompletion, paymentMethod: "cash", extras: [] },
    });
    assert.equal(qaCompletionResponse.status(), 200, await qaCompletionResponse.text());
    const approvedQaUrl = await proposeAndLink(qaRequest, utcStart(45, 13), "campaign-approved-command", new Date(Date.now() + 7 * 86_400_000));
    assert.equal((await respond(approvedQaUrl, "accept")).status(), 200);
    const qaAppointment = await linkedAppointmentId(qaRequest);
    await proposeAndLink(qaProposal, utcStart(48, 13), "campaign-pending-command", new Date(Date.now() + 7 * 86_400_000));
    await proposeAndLink(qaExpiry, utcStart(50, 13), "campaign-expiry-command", new Date(Date.now() + 60_000));
    assert.equal(await requestEngine.expireDueAppointmentRequestProposalsWithPool(databasePool, {
      masterEnabled: true, businessVertical: "beauty", clientLifecycleEmailsEnabled: true,
      now: () => new Date(Date.now() + 120_000),
    }), 1);
    assert.equal((await databasePool.query(`
      SELECT count(*)::int AS count FROM beauty_qa_subjects
      WHERE campaign_id = $1 AND location_id = $2 AND actor_user_id = $3
    `, [campaign.id, locationId, adminUser.id])).rows[0].count, 9);
    assert.equal((await databasePool.query(`
      SELECT count(*)::int AS count FROM audit_logs WHERE action = 'appointment_request.qa_classified'
        AND actor_user_id = $1 AND location_id = $2
    `, [adminUser.id, locationId])).rows[0].count, 6);
    const legacyBefore = (await databasePool.query("SELECT md5(to_jsonb(e)::text) AS digest FROM appointment_notification_events e WHERE appointment_id=$1 AND event_type='appointment_confirmation'", [qaAppointment])).rows[0].digest;
    const qaEvents = (await databasePool.query(`
      SELECT id, event_type, whatsapp_status, email_status, error_code, processing_completed_at
      FROM appointment_notification_events WHERE appointment_id = ANY($1::int[])
        OR appointment_request_id = ANY($2::int[])
    `, [[qaAppointment, qaBooked, qaCompletionAppointment], [qaRequest, qaPending, qaProposal, qaExpiry, qaCancellation, qaCompletion]])).rows;
    assert.ok(qaEvents.length >= 8);
    assert.ok(qaEvents.every(e => e.whatsapp_status === "skipped" && e.email_status === "skipped"
      && e.error_code === "QA_SUPPRESSED" && e.processing_completed_at));
    for (const eventType of ["appointment_confirmation", "appointment_rescheduled", "appointment_cancelled", "appointment_reminder_day_before"]) {
      assert.ok(qaEvents.some(e => e.event_type === eventType), eventType);
    }
    const qaEventId = Number((await databasePool.query("SELECT id FROM appointment_notification_events WHERE appointment_id=$1 AND event_type='appointment_confirmation'", [qaAppointment])).rows[0].id);
    const qaLegacy = await import("../../server/appointment-notifications");
    const qaStaff = await import("../../server/admin-notification-worker");
    const qaProposals = await import("../../server/appointment-request-proposal-emails");
    const { DatabaseStorage } = await import("../../server/storage");
    const dbStorage = new DatabaseStorage();
    assert.ok(await dbStorage.isAppointmentNotificationSuppressed(qaEventId));
    assert.equal(await dbStorage.claimAppointmentNotificationEvent(qaEventId), undefined);
    assert.equal(await dbStorage.claimAppointmentNotificationWhatsappAttempt(qaEventId), undefined);
    assert.equal(await dbStorage.claimAppointmentNotificationWebhookFallback(qaEventId), undefined);
    assert.equal((await databasePool.query("SELECT md5(to_jsonb(e)::text) AS digest FROM appointment_notification_events e WHERE id=$1", [qaEventId])).rows[0].digest, legacyBefore);
    await assert.rejects(qaProposals.requeueAppointmentRequestProposalEmail(databasePool, qaProposal, locationId,
      { actorType: "admin", actorUserId: adminUser.id }, { enabled: true }), { code: "QA_SUPPRESSED" });
    const historicalQaEvent = (await databasePool.query(`
      SELECT e.id, md5(to_jsonb(e)::text) AS fingerprint FROM appointment_notification_events e
      WHERE appointment_id = $1 AND event_type = 'appointment_cancelled'
    `, [parallelAppointmentId])).rows[0];
    assert.ok(historicalQaEvent);
    await databasePool.query(`
      INSERT INTO beauty_qa_subjects (campaign_id,location_id,actor_user_id,legacy_event_id,evidence_reference)
      VALUES ($1,$2,$3,$4,'QA-0036/LOCAL-HISTORICAL-EVIDENCE')
    `, [campaign.id, locationId, adminUser.id, historicalQaEvent.id]);
    assert.equal(await dbStorage.claimAppointmentNotificationEvent(historicalQaEvent.id), undefined);
    await assert.rejects(databasePool.query("DELETE FROM beauty_qa_subjects WHERE legacy_event_id=$1", [historicalQaEvent.id]), { code: "23514" });

    for (const [query, params] of [
      ["SELECT 1 FROM admin_notifications WHERE appointment_request_id=$1 AND email_delivery_enabled", [qaPending]],
      ["SELECT 1 FROM appointment_request_client_communications WHERE request_id IN ($1,$2) AND (email_status<>'disabled' OR email_error_code IS DISTINCT FROM 'QA_SUPPRESSED')", [qaPending, qaExpiry]],
      ["SELECT 1 FROM appointment_request_proposals WHERE request_id=$1 AND (email_status<>'disabled' OR email_error_code IS DISTINCT FROM 'QA_SUPPRESSED')", [qaProposal]],
    ] as const) {
      assert.equal((await databasePool.query(query, [...params])).rowCount, 0);
    }
    // Fabricate abandoned claims only in the disposable database to prove that
    // reclaims and a restarted worker cannot turn QA states into deliveries.
    await databasePool.query(`
      UPDATE appointment_request_client_communications SET email_status='sending', email_lease_started_at=now()-interval '2 hours'
      WHERE request_id=$1
    `, [qaPending]);
    await databasePool.query(`
      UPDATE appointment_request_proposals SET email_status='sending', email_lease_started_at=now()-interval '2 hours'
      WHERE request_id=$1
    `, [qaProposal]);
    await databasePool.query(`
      INSERT INTO admin_notification_user_states (notification_id,user_id,email_status,email_lease_started_at)
      SELECT id,$2,'sending',now()-interval '2 hours' FROM admin_notifications
      WHERE appointment_request_id=$1 AND notification_type='new_request'
    `, [qaPending, adminUser.id]);
    await databasePool.query(`
      INSERT INTO location_request_notification_recipients(location_id,user_id) VALUES ($1,$2)
    `, [locationId, adminUser.id]);
    await databasePool.query(`
      UPDATE admin_notifications SET email_delivery_enabled = true
      WHERE appointment_request_id IN ($1,$2) AND notification_type = 'new_request'
    `, [qaPending, ordinaryRequest]);
    const { createAppointmentRequestSchema } = await import("../../shared/appointment-requests");
    const ordinaryProposal = await requestEngine.createAppointmentRequestWithPool(databasePool, locationId,
      createAppointmentRequestSchema.parse(payload("ordinary-proposal", 54)), { masterEnabled: true, businessVertical: "beauty" });
    await proposeAndLink(ordinaryProposal.request.id, utcStart(54, 14), "ordinary-proposal-command", new Date(Date.now() + 7 * 86_400_000));
    await qaProposals.requeueAppointmentRequestProposalEmail(databasePool, ordinaryProposal.request.id, locationId,
      { actorType: "admin", actorUserId: adminUser.id }, { enabled: true });
    const externalCalls: string[] = [];
    const deliveredChannels = new Set<string>();
    const sendMockEmail = async (params: { customerName: string }) => {
      externalCalls.push(params.customerName);
      return { sent: true, providerMessageId: `mock-${externalCalls.length}`, errorCode: null };
    };
    const channelMock = (channel: string) => async (params: { customerName: string }) => {
      deliveredChannels.add(channel);
      return sendMockEmail(params);
    };
    const mockDependencies = () => ({
      ...qaLegacy.defaultDependencies, storage: new DatabaseStorage(), processingEnabled: true, whatsappEnabled: true,
      remindersEnabled: true, recurringWhatsappEnabled: true, deferWhatsappWhenDisabled: false,
      sendWhatsApp: async (params: { customerName: string }) => {
        externalCalls.push(params.customerName);
        return { outcome: "accepted" as const, provider: "meta" as const, templateName: "mock",
          providerMessageId: `wamid.mock-${externalCalls.length}`, providerStatus: null, responseStatus: null, errorCode: null };
      },
      sendConfirmationEmail: sendMockEmail, sendRescheduleEmail: sendMockEmail, sendUpdatedEmail: sendMockEmail,
      sendCancellationEmail: sendMockEmail, sendReminderEmail: sendMockEmail, sendRecurringConfirmationEmail: sendMockEmail,
    });
    await databasePool.query(`
      UPDATE appointment_notification_events
      SET whatsapp_status='accepted', email_status='not_needed', provider_message_id='wamid.qa-0036',
          processing_started_at=now()-interval '2 hours', processing_completed_at=NULL
      WHERE id=$1
    `, [qaEventId]);
    process.env.META_WHATSAPP_WABA_ID = "qa-0036-waba";
    process.env.META_WHATSAPP_PHONE_NUMBER_ID = "qa-0036-phone";
    const { recordMetaWebhookStatuses } = await import("../../server/meta-webhook");
    await recordMetaWebhookStatuses({ object: "whatsapp_business_account", entry: [{
      id: "qa-0036-waba", changes: [{ field: "messages", value: { metadata: { phone_number_id: "qa-0036-phone" },
        statuses: [{ id: "wamid.qa-0036", status: "failed", timestamp: String(Math.floor(Date.now() / 1_000)) }] } }],
    }] }, dbStorage, (id) => qaLegacy.processMetaLateFailureEmailFallback(id, mockDependencies()));
    assert.equal((await databasePool.query("SELECT count(*)::int AS count FROM meta_webhook_receipts WHERE notification_event_id=$1", [qaEventId])).rows[0].count, 1);
    assert.equal(await qaLegacy.processMetaLateFailureEmailFallback(qaEventId, mockDependencies()), "none");
    const event = await dbStorage.getAppointmentNotificationEvent(qaEventId);
    assert.ok(event);
    assert.equal(await qaLegacy.processClaimedAppointmentNotification(event, mockDependencies()), "none");
    for (let run = 0; run < 2; run += 1) {
      await Promise.all([
        qaLegacy.processPendingAppointmentNotifications(mockDependencies()),
        qaLegacy.processPendingAppointmentNotifications(mockDependencies()),
        qaProposals.processPendingAppointmentRequestProposalEmails({
          ...qaProposals.defaultAppointmentRequestProposalEmailWorkerDependencies,
          databasePool, processingEnabled: true, sendEmail: channelMock("proposal"),
        }),
        qaStaff.processPendingAdminRequestNotificationEmails({
          databasePool, processingEnabled: true, now: () => new Date(), sendEmail: channelMock("staff"),
        }),
        lifecycleEmails.processPendingAppointmentRequestClientEmails({
          databasePool, processingEnabled: true, now: () => new Date(), sendEmail: channelMock("lifecycle"),
        }),
      ]);
    }
    assert.ok(externalCalls.includes("QA 0036 ordinary-booking"), "a public booking without QA classification still delivers to the mock");
    for (const channel of ["proposal", "staff", "lifecycle"]) assert.ok(deliveredChannels.has(channel), channel);
    assert.ok(externalCalls.every(name => !name.startsWith("QA 0036 campaign-")));
    assert.equal((await databasePool.query("SELECT md5(to_jsonb(e)::text) AS fingerprint FROM appointment_notification_events e WHERE id=$1", [historicalQaEvent.id])).rows[0].fingerprint,
      historicalQaEvent.fingerprint, "historical suppression preserves the complete original event");
    assert.equal((await databasePool.query(`
      SELECT count(*)::int AS count FROM appointment_request_client_communications WHERE request_id=$1 AND email_attempts=0 AND email_status='sending'
    `, [qaPending])).rows[0].count, 1, "the recovered lease cannot requeue a classified record");

    const legitimateApproval = await adminContext.request.post(`/api/admin/appointment-requests/${ordinaryRequest}/approve`);
    assert.equal(legitimateApproval.status(), 200, await legitimateApproval.text());
    const ordinaryAppointment = await linkedAppointmentId(ordinaryRequest);
    const directDeliveries: string[] = [];
    const resendMock = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body: { to: string | string[] } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      directDeliveries.push(...[body.to].flat());
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: `local-mail-mock-${directDeliveries.length}` }));
    });
    await new Promise<void>(resolve => resendMock.listen(0, "127.0.0.1", resolve));
    const resendAddress = resendMock.address();
    assert.ok(resendAddress && typeof resendAddress !== "string");
    const directPort = await availablePort();
    const directBaseUrl = `http://127.0.0.1:${directPort}`;
    const directProcess = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
      cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], env: {
        ...environment,
        PORT: String(directPort), PUBLIC_URL: directBaseUrl,
        APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "false",
        BEAUTY_V2_FEATURES_ENABLED: "false",
        BEAUTY_QA_LOCATION_ID: "",
        RESEND_BASE_URL: `http://127.0.0.1:${resendAddress.port}`,
        RESEND_API_KEY: "local-mock-key",
        RESEND_FROM_EMAIL: "qa@example.test",
      },
    });
    let directOutput = "";
    directProcess.stdout.on("data", chunk => { directOutput += chunk; });
    directProcess.stderr.on("data", chunk => { directOutput += chunk; });
    try {
      await waitForServer(directBaseUrl, () => directOutput);
      assert.equal((await fetch(`${directBaseUrl}${campaignEndpoint}`, { method: "POST" })).status, 404);
      const cancelThroughLegacy = async (appointmentId: number) => {
        const { cancel_token: token } = (await databasePool!.query("SELECT cancel_token FROM appointments WHERE id=$1", [appointmentId])).rows[0];
        const response = await fetch(`${directBaseUrl}/api/appointments/cancel/${token}`, { method: "POST" });
        assert.equal(response.status, 200, await response.text());
      };
      await cancelThroughLegacy(qaAppointment);
      for (let attempt = 0; attempt < 40 && !directOutput.includes("Booking cancellation notification finished via none"); attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.match(directOutput, /Booking cancellation notification finished via none/);
      assert.deepEqual(directDeliveries, []);
      await cancelThroughLegacy(ordinaryAppointment);
      for (let attempt = 0; attempt < 40 && !directOutput.includes("Booking cancellation notification finished via email"); attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.match(directOutput, /Booking cancellation notification finished via email/);
      assert.deepEqual(directDeliveries, ["ordinary-booking@example.test"]);
      assert.equal((await databasePool.query("SELECT count(*)::int AS count FROM beauty_qa_subjects WHERE appointment_id=$1", [qaAppointment])).rows[0].count, 1);
    } finally {
      try {
        await stopServer(directProcess);
      } finally {
        await new Promise<void>(resolve => resendMock.close(() => resolve()));
      }
    }

    console.log(`QA external deliveries: 0. Legitimate mock deliveries through workers: ${externalCalls.length}. Legitimate direct legacy deliveries: ${directDeliveries.length}.`);
    assert.doesNotMatch(serverOutput, /Unhandled|uncaught|HTTP 500/i);
    await publicContext.close();
    await adminContext.close();
    await professionalContext.close();
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (serverProcess) await stopServer(serverProcess);
    if (closeApplicationPool) await closeApplicationPool();
    if (closeDatabasePool) await closeDatabasePool();
    if (postgresStarted) await stopEmbeddedPostgres(postgres, databaseDirectory);
    await rm(databaseDirectory, { recursive: true, force: true });
  }
});
