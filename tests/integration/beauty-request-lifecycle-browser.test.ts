import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import EmbeddedPostgres from "embedded-postgres";
import { chromium, type Browser } from "playwright";
import pg from "pg";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import { runSchemaMigrations } from "../../server/migrations";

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
  const migrationDirectory = await mkdtemp(path.join(tmpdir(), "beauty-request-browser-migrations-"));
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
  let serverProcess: ReturnType<typeof spawn> | undefined;
  let serverOutput = "";
  let browser: Browser | undefined;

  try {
    await postgres.initialise();
    await postgres.start();
    postgresStarted = true;
    const postgresServerUrl = `postgresql://postgres:${password}@127.0.0.1:${postgresPort}/`;
    const bootstrapPool = new pg.Pool({ connectionString: `${postgresServerUrl}postgres` });
    await bootstrapPool.query(
      "CREATE DATABASE beauty_request_browser_test ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0",
    );
    await bootstrapPool.end();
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
      PORT: String(applicationPort),
      PUBLIC_URL: baseUrl,
      SESSION_SECRET: "beauty-request-browser-secret-at-least-32-characters",
      ADMIN_INITIAL_PASSWORD: "Beauty-Request-Browser-Admin-2026!",
      DEMO_MODE: "false",
      MULTI_LOCATION_ENABLED: "false",
      MAX_LOCATIONS: "1",
      PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED: "false",
      BEAUTY_V2_FEATURES_ENABLED: "true",
      APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true",
      NOTIFICATION_OUTBOX_WORKER_ENABLED: "false",
      APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED: "true",
      APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED: "false",
      APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED: "false",
      STAFF_REQUEST_EMAILS_ENABLED: "false",
      WHATSAPP_NOTIFICATIONS_ENABLED: "false",
      MESSAGING_PROVIDER: "none",
      RESEND_API_KEY: "",
      RESEND_FROM_EMAIL: "",
      PERFORMANCE_TIMINGS_ENABLED: "false",
      MIGRATION_DEFAULT_LOCATION_NAME: "Beauty lifecycle browser QA",
      MIGRATION_DEFAULT_LOCATION_ADDRESS: "Rua QA",
      MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon",
    } satisfies NodeJS.ProcessEnv;
    Object.assign(process.env, environment);

    await runCommand(process.execPath, [path.resolve("node_modules/drizzle-kit/bin.cjs"), "push", "--force"], environment);
    databasePool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
    // drizzle-kit reflects the current TypeScript schema. Remove only the new
    // 0035 artifacts so this integration run exercises the canonical SQL file.
    await databasePool.query(`
      DROP TABLE IF EXISTS appointment_request_client_communications;
      ALTER TABLE appointment_requests DROP COLUMN IF EXISTS whatsapp_opt_in_at;
    `);
    for (const migration of [
      "0021_appointment_availability_windows.sql",
      "0024_multi_service_appointment_engine.sql",
      "0025_appointment_request_approval.sql",
      "0026_parallel_service_scheduling.sql",
      "0027_admin_request_notifications.sql",
      "0035_appointment_request_lifecycle_consistency.sql",
    ]) {
      await copyFile(path.resolve("migrations", migration), path.join(migrationDirectory, migration));
    }
    await runSchemaMigrations(databasePool, { schemaName: "public", migrationsDirectory: migrationDirectory, environment });
    const location = await databasePool.query<{ id: number }>(`
      INSERT INTO locations (name, slug, address, timezone, is_active, is_default)
      VALUES ('Beauty lifecycle browser QA', 'beauty-lifecycle-browser-qa', 'Rua QA', 'Europe/Lisbon', true, true)
      RETURNING id
    `);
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
    assert.equal(((await duplicateResponse.json()) as { request: { status: string } }).request.status, "approved");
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

    assert.doesNotMatch(serverOutput, /Unhandled|uncaught|HTTP 500/i);
    await publicContext.close();
    await adminContext.close();
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (serverProcess) {
      if (process.platform === "win32" && serverProcess.pid && serverProcess.exitCode === null) {
        await runCommand("taskkill", ["/PID", String(serverProcess.pid), "/T", "/F"], process.env).catch(() => undefined);
      } else {
        serverProcess.kill("SIGKILL");
      }
      await Promise.race([
        new Promise<void>((resolve) => serverProcess?.once("exit", () => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
      ]);
    }
    if (databasePool) await databasePool.end().catch(() => undefined);
    if (postgresStarted) await stopEmbeddedPostgres(postgres, databaseDirectory);
    await rm(databaseDirectory, { recursive: true, force: true });
    await rm(migrationDirectory, { recursive: true, force: true });
  }
});
