import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import EmbeddedPostgres from "embedded-postgres";
import { chromium, webkit, type Browser, type Page } from "playwright";
import pg from "pg";
import type { PublicAppointmentRequestProposal } from "../../shared/appointment-requests";
import { appointmentReceiptHref, appointmentReceiptPath, type AppointmentReceiptLink, type PublicAppointmentReceipt } from "../../shared/appointment-receipts";
import { formatServiceScheduleClock } from "../../shared/appointment-service-schedule";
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

async function assertReceiptPrintIsPrivate(page: Page) {
  await page.evaluate(() => {
    window.print = () => {
      const count = Number(document.body.dataset.testPrintCount ?? 0);
      document.body.dataset.testPrintCount = String(count + 1);
      document.body.dataset.testPrintUrlClean = String(!window.location.search && !window.location.hash);
    };
  });
  const button = page.getByRole("button", { name: "Imprimir ou guardar em PDF" });
  await button.click();
  await button.click();
  assert.equal(await page.locator("body").getAttribute("data-test-print-count"), "2");
  assert.equal(await page.locator("body").getAttribute("data-test-print-url-clean"), "true");
}

async function exportAndCheckReceiptPdfs(page: Page, name: string, token: string, labels: string[]) {
  const output = process.env.BEAUTY_RECEIPT_PRINT_PDFS;
  const python = process.env.BEAUTY_RECEIPT_PDF_PYTHON;
  if (!output && !python) return;
  assert.ok(output && python, "Configure both PDF output and the Python interpreter with pypdf.");
  await mkdir(output, { recursive: true });
  await page.emulateMedia({ media: "print" });
  try {
    for (const headers of [true, false]) {
      const filename = path.join(output, `${name}-${headers ? "com" : "sem"}-rodape.pdf`);
      await page.pdf({
        path: filename, format: "A4", displayHeaderFooter: headers, printBackground: true,
        margin: { top: "16mm", right: "12mm", bottom: "16mm", left: "12mm" },
      });
      const result = spawnSync(python, ["tests/integration/verify-beauty-receipt-pdf.py", filename], {
        input: JSON.stringify({ token, labels, headers }),
        encoding: "utf8", windowsHide: true, timeout: 15_000,
      });
      assert.equal(result.status, 0, result.stderr || "PDF privacy check did not run");
    }
  } finally {
    await page.emulateMedia({ media: null });
  }
}

test("public browser, real API, PostgreSQL, admin decision and client response remain consistent", { timeout: 300_000 }, async (t) => {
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
  let applicationPool: pg.Pool | undefined;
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

    databasePool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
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
      ('parallelServiceScheduling', $1, true),
      ('consultationRole', $1, true)`, [locationId]);
    await databasePool.query(`INSERT INTO parallel_service_compatibilities (
      location_id, first_service_id, second_service_id
    ) VALUES ($1, LEAST($2::int, $3::int), GREATEST($2::int, $3::int))`, [locationId, firstServiceId, secondServiceId]);
    const professionalPassword = "Beauty-Browser-Professional-QA!";
    const consultationPassword = "Beauty-Browser-Consultation-QA!";
    const users = await databasePool.query<{ id: number }>(`
      INSERT INTO users (username, email, display_name, password_hash, status)
      VALUES ('admin', 'admin-browser@example.test', 'Admin QA', $1, 'active'),
             ('professional-qa', 'professional-browser@example.test', 'Profissional QA', $2, 'active'),
             ('consultation-qa', 'consultation-browser@example.test', 'Consulta QA', $3, 'active')
      RETURNING id
    `, [
      await bcrypt.hash(environment.ADMIN_INITIAL_PASSWORD, 4),
      await bcrypt.hash(professionalPassword, 4),
      await bcrypt.hash(consultationPassword, 4),
    ]);
    const [adminUser, professionalUser, consultationUser] = users.rows;
    await databasePool.query(`INSERT INTO user_access_scopes (user_id, location_id, preset_key)
      VALUES ($1, NULL, 'administrator'), ($2, $3, 'professional'), ($4, $3, 'consultation')`, [
      adminUser.id, professionalUser.id, locationId, consultationUser.id,
    ]);
    await databasePool.query("UPDATE barbers SET user_id = $1 WHERE id = $2", [professionalUser.id, secondProfessionalId]);

    const previousCheckout = process.env.BEAUTY_RECEIPT_COMPATIBILITY_CHECKOUT;
    if (previousCheckout) {
      const port = await availablePort();
      const previousUrl = `http://127.0.0.1:${port}`;
      const previous = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
        cwd: previousCheckout,
        env: { ...environment, PORT: String(port), PUBLIC_URL: previousUrl },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      previous.stdout.on("data", (chunk) => { output += chunk; });
      previous.stderr.on("data", (chunk) => { output += chunk; });
      try {
        await waitForServer(previousUrl, () => output);
        const availability = await fetch(`${previousUrl}/api/appointment-requests/availability`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            date: utcStart(10, 10).slice(0, 10),
            services: [{ serviceId: firstServiceId, barberId: firstProfessionalId }],
          }),
        });
        assert.equal(availability.status, 200);
        assert.ok((await availability.json()).starts.length > 0);
        assert.equal(Number((await databasePool.query("SELECT count(*) FROM beauty_appointment_receipts")).rows[0].count), 0);
        console.log("The previous runtime starts and serves existing availability with migrations 0039 and 0040 before opt-in.");
      } finally {
        if (process.platform === "win32" && previous.pid && previous.exitCode === null) {
          await runCommand("taskkill", ["/PID", String(previous.pid), "/T", "/F"], process.env).catch(() => undefined);
        } else {
          previous.kill();
        }
      }
    }

    await databasePool.query("UPDATE locations SET appointment_receipts_enabled = true WHERE id = $1", [locationId]);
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
    const consultationContext = await browser.newContext({ baseURL: baseUrl, timezoneId: "Europe/Lisbon" });
    const consultationLogin = await consultationContext.request.post("/api/admin/login", {
      data: { username: "consultation-qa", password: consultationPassword },
    });
    assert.equal(consultationLogin.status(), 200, await consultationLogin.text());


    await t.test("compatibility updates preserve disabled offers, reject stale writes and respect the booking catalogue", async () => {
      const endpoint = "/api/admin/parallel-service-compatibilities";
      const request = adminContext.request;
      const initial = await request.get(endpoint);
      assert.equal(initial.status(), 200, await initial.text());
      const initialSettings = await initial.json();
      const savedPair = initialSettings.pairs[0];
      assert.deepEqual(savedPair, { firstServiceId, secondServiceId, allowSameStart: true, allowPartialOverlap: false });
      assert.match(initialSettings.revision, /^[a-f0-9]{64}$/);

      async function changeVisibility(id: number, isVisible: boolean) {
        const response = await request.patch(`/api/services/${id}`, { data: { isVisible } });
        assert.equal(response.status(), 200, await response.text());
      }

      const third = await databasePool!.query<{ id: number }>(`
        INSERT INTO services (name, description, price, duration, is_visible)
        VALUES ('Massagem Compatibility QA', 'Teste local', 3000, 30, true) RETURNING id
      `);
      const thirdServiceId = third.rows[0].id;
      await databasePool!.query("INSERT INTO service_locations (service_id, location_id, is_active) VALUES ($1, $2, true)", [thirdServiceId, locationId]);
      const activePair = { firstServiceId: thirdServiceId, secondServiceId: firstServiceId,
        allowSameStart: false, allowPartialOverlap: true };
      const publicAvailability = () => publicContext.request.post("/api/appointment-requests/availability", {
        data: { date: utcStart(10, 10).slice(0, 10), services: [{ serviceId: secondServiceId, barberId: secondProfessionalId }] },
      });

      try {
        await changeVisibility(secondServiceId, false);
        const publicCatalogue = await publicContext.request.get("/api/services");
        assert.equal(publicCatalogue.status(), 200, await publicCatalogue.text());
        assert.equal((await publicCatalogue.json()).some((service: { id: number }) => service.id === secondServiceId), false);
        const disabledAvailability = await publicAvailability();
        assert.ok(disabledAvailability.status() === 400 || disabledAvailability.status() === 409
          || (disabledAvailability.ok() && (await disabledAvailability.json()).starts.length === 0),
        "a disabled offer never has public booking availability");
        const rejected = await publicContext.request.post("/api/appointment-requests", { data: {
          startTime: utcStart(10, 10), customerName: "QA serviço desativado", customerPhone: "+12025550123",
          idempotencyKey: "disabled-compatibility-booking", services: [{ serviceId: secondServiceId, barberId: secondProfessionalId }],
        } });
        assert.ok([400, 409].includes(rejected.status()), await rejected.text());
        assert.equal((await databasePool!.query("SELECT id FROM appointment_requests WHERE idempotency_key = $1",
          ["disabled-compatibility-booking"])).rowCount, 0);

        assert.equal((await consultationContext.request.put(endpoint, { data: { pairs: [] } })).status(), 403);
        const consultationPage = await consultationContext.newPage();
        await consultationPage.setViewportSize({ width: 390, height: 844 });
        await consultationPage.goto("/admin");
        await consultationPage.getByRole("button", { name: "Menu", exact: true }).click();
        const consultationNav = consultationPage.getByRole("tablist", { name: "Áreas da administração" });
        assert.equal(await consultationNav.getByRole("tab", { name: "Utilizadores", exact: true }).count(), 0);
        await consultationNav.getByRole("tab", { name: "Serviços", exact: true }).click();
        await consultationPage.getByRole("heading", { name: "Catálogo de serviços", exact: true }).waitFor();
        assert.equal(await consultationPage.getByRole("tab", { name: "Compatibilidades", exact: true }).count(), 0);
        assert.equal(await consultationPage.getByRole("button", { name: "Adicionar Serviço", exact: true }).count(), 0);
        await consultationPage.close();
        const update = await request.put(endpoint, { data: {
          revision: initialSettings.revision, partialOverlapEnabled: false, pairs: [activePair],
        } });
        assert.equal(update.status(), 200, await update.text());
        const updated = await update.json();
        assert.ok(updated.pairs.some((pair: typeof savedPair) =>
          pair.firstServiceId === firstServiceId && pair.secondServiceId === secondServiceId
          && pair.allowSameStart && !pair.allowPartialOverlap), "omitting a disabled pair preserves its previous permissions");

        const settingsPage = await adminContext.newPage();
        await settingsPage.goto("/admin");
        await settingsPage.getByRole("tablist", { name: "Áreas da administração" }).getByRole("tab", { name: "Serviços", exact: true }).click();
        await settingsPage.getByRole("tab", { name: "Compatibilidades", exact: true }).click();
        await settingsPage.getByText("Autorizações com serviços desativados (1)", { exact: true }).click();
        await settingsPage.getByText("Manicure Lifecycle QA · Pele Lifecycle QA (desativado)", { exact: true }).waitFor();
        await settingsPage.close();

        for (const invalidPair of [
          { ...savedPair, allowPartialOverlap: true },
          { ...activePair, secondServiceId },
        ]) {
          const denied = await request.put(endpoint, { data: { revision: updated.revision, pairs: [activePair, invalidPair] } });
          assert.equal(denied.status(), 409, await denied.text());
        }

        const competing = await Promise.all([
          request.put(endpoint, { data: { revision: updated.revision, pairs: [activePair], partialOverlapEnabled: true } }),
          request.put(endpoint, { data: { revision: updated.revision, pairs: [{ ...activePair, allowSameStart: true }] } }),
        ]);
        assert.deepEqual(competing.map((response) => response.status()).sort(), [200, 409]);

        await changeVisibility(secondServiceId, true);
        const restoredAvailability = await publicAvailability();
        assert.equal(restoredAvailability.status(), 200, await restoredAvailability.text());
        assert.ok((await restoredAvailability.json()).starts.length > 0);
        const restored = await request.get(endpoint);
        const restoredSettings = await restored.json();
        assert.deepEqual(restoredSettings.pairs.find((pair: typeof savedPair) =>
          pair.firstServiceId === firstServiceId && pair.secondServiceId === secondServiceId), savedPair);

        const off = await request.put(endpoint, { data: {
          pairs: restoredSettings.pairs, partialOverlapEnabled: false, revision: restoredSettings.revision,
        } });
        assert.equal(off.status(), 200, await off.text());
        const last = await off.json();
        assert.equal(last.partialOverlapEnabled, false);
        assert.deepEqual(last.pairs, restoredSettings.pairs);
      } finally {
        await changeVisibility(secondServiceId, true);
        const cleanup = await request.put(endpoint, { data: {
          pairs: initialSettings.pairs, partialOverlapEnabled: initialSettings.partialOverlapEnabled,
        } });
        assert.equal(cleanup.status(), 200, await cleanup.text());
        await databasePool!.query("DELETE FROM service_locations WHERE service_id = $1 AND location_id = $2", [thirdServiceId, locationId]);
        await databasePool!.query("DELETE FROM services WHERE id = $1", [thirdServiceId]);
      }
    });
    if (process.env.BEAUTY_COMPATIBILITY_ONLY === "true") return;
    const inspectReceipt = (token: string) => publicContext.request.post("/api/appointment-receipts/inspect", { data: { token } });
    const receiptEvidence = process.env.BEAUTY_RECEIPT_SCREENSHOTS;
    if (receiptEvidence) await mkdir(receiptEvidence, { recursive: true });

    // Repeat the complete public request -> admin approval -> persisted calendar path three times.
    const approvedRequestIds: number[] = [];
    for (let iteration = 0; iteration < 3; iteration += 1) {
      const startTime = utcStart(14 + iteration, 10);
      const idempotencyKey = randomUUID();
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
        idempotencyKey,
        executionMode: "sequential",
        services: [{ serviceId: firstServiceId, barberId: firstProfessionalId }],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const { request, receipt } = created.body as { request: { id: number }; receipt: AppointmentReceiptLink };
      const requestId = request.id;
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
          idempotencyKey,
          executionMode: "sequential",
          services: [{ serviceId: firstServiceId, barberId: firstProfessionalId }],
        });
        assert.equal(duplicate.status, 200);
        assert.equal(Number((duplicate.body as { request: { id: number } }).request.id), requestId);
        assert.equal((duplicate.body as { receipt: AppointmentReceiptLink }).receipt.token, receipt.token);
        const pending = await inspectReceipt(receipt.token);
        assert.equal(pending.status(), 200);
        assert.equal(pending.headers()["cache-control"], "no-store");
        const snapshot = await pending.json() as PublicAppointmentReceipt;
        assert.equal(snapshot.status, "pending");
        assert.equal(snapshot.services[0].professionalName, "Ana Lifecycle QA");
        assert.equal(snapshot.startTime, startTime);
        assert.doesNotMatch(JSON.stringify(snapshot), /customer|@example|cancelToken|barberId|serviceId|requestId/);
        assert.equal((await consultationContext.request.post(
          `/api/admin/appointment-requests/${requestId}/receipt-link`, { data: { rotate: true } },
        )).status(), 403);
        assert.equal((await publicContext.request.post(
          `/api/appointments/cancel/${receipt.token}`,
        )).ok(), false);
        assert.equal((await publicContext.request.post(
          "/api/appointment-request-proposals/respond", { data: { token: receipt.token, decision: "accept" } },
        )).status(), 404);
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
      const confirmed = await inspectReceipt(receipt.token);
      assert.equal(confirmed.status(), 200);
      assert.equal((await confirmed.json() as PublicAppointmentReceipt).status, "booked");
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
    const { request: proposedRequest, receipt: parallelReceipt } = await proposalRequest.json() as {
      request: { id: number }; receipt: AppointmentReceiptLink;
    };
    const proposalRequestId = proposedRequest.id;
    const proposedStartTime = utcStart(22, 11);
    const proposed = await adminContext.request.post(`/api/admin/appointment-requests/${proposalRequestId}/propose`, { data: {
      startTime: proposedStartTime,
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      commandKey: "browser-proposal-command-1",
    } });
    assert.equal(proposed.status(), 200, await proposed.text());
    const activeReceipt = await (await inspectReceipt(parallelReceipt.token)).json() as PublicAppointmentReceipt;
    assert.equal(activeReceipt.status, "proposed");
    assert.equal(activeReceipt.startTime, proposedStartTime);
    assert.equal(activeReceipt.services.length, 2);
    assert.equal(activeReceipt.services[0].startTime, activeReceipt.services[1].startTime);
    const linkResponse = await adminContext.request.post(`/api/admin/appointment-requests/${proposalRequestId}/proposal-link`);
    assert.equal(linkResponse.status(), 200, await linkResponse.text());
    const proposalUrl = String(((await linkResponse.json()) as { url: string }).url).replace(/^https?:\/\/[^/]+/, baseUrl);
    await publicPage.goto(proposalUrl);
    const activeSchedule = publicPage.getByTestId("appointment-service-schedule");
    await activeSchedule.getByText("Ana Lifecycle QA", { exact: true }).waitFor();
    assert.match(await activeSchedule.innerText(), /Duração da marcação: 1h/);
    assert.doesNotMatch(await activeSchedule.innerText(), /Duração da marcação: 2h/);
    assert.match(await activeSchedule.innerText(), /Beatriz Lifecycle QA/);
    assert.match(await activeSchedule.innerText(), /68,00/);
    assert.equal(await activeSchedule.locator("time").first().getAttribute("datetime"), proposedStartTime);
    if (process.env.BEAUTY_AGREED_TIME_SCREENSHOTS) {
      await mkdir(process.env.BEAUTY_AGREED_TIME_SCREENSHOTS, { recursive: true });
      await publicPage.screenshot({ path: path.join(process.env.BEAUTY_AGREED_TIME_SCREENSHOTS, "proposta-servicos.png") });
    }
    await publicPage.getByRole("button", { name: /Aceitar novo hor/i }).click();
    await publicPage.getByRole("heading", { name: /confirmada/i }).waitFor();
    assert.match(await publicPage.getByTestId("appointment-service-schedule").innerText(), /Duração da marcação: 1h/);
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
        assert.deepEqual(Object.keys(service).sort(), ["durationMinutes", "executionStage", "name", "priceCents", "professionalName", "startTime"]);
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
    const receiptEmailTokens: string[] = [];
    const processedEmails = await lifecycleEmails.processPendingAppointmentRequestClientEmails({
      databasePool,
      processingEnabled: true,
      now: () => new Date(Date.now() + 180_000),
      sendEmail: async (params) => {
        assert.equal(deliveredKeys.has(params.idempotencyKey), false);
        deliveredKeys.add(params.idempotencyKey);
        if (params.receiptUrl) receiptEmailTokens.push(new URLSearchParams(new URL(params.receiptUrl).hash.slice(1)).get("ref") ?? "");
        return { sent: true, providerMessageId: `mock-${deliveredKeys.size}`, errorCode: null };
      },
    });
    assert.ok(processedEmails >= 1, `expected mocked lifecycle email processing, received ${processedEmails}`);
    assert.equal(deliveredKeys.size, processedEmails);
    assert.ok(receiptEmailTokens.length > 0);
    assert.equal((await inspectReceipt(receiptEmailTokens[0])).status(), 200);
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
    await databasePool.query("UPDATE locations SET appointment_receipts_enabled = true WHERE id = $1", [otherLocationId]);
    const wrongLocationReceipt = await adminContext.request.post(
      `/api/admin/appointment-requests/${proposalRequestId}/receipt-link`, {
        headers: { "X-Location-Id": String(otherLocationId) }, data: { rotate: true },
      },
    );
    assert.equal(wrongLocationReceipt.status(), 404);
    const scopedReceipt = await publicContext.request.post("/api/appointment-receipts/inspect", {
      headers: { "X-Location-Id": String(otherLocationId) }, data: { token: parallelReceipt.token },
    });
    assert.equal(scopedReceipt.status(), 200);
    assert.equal((await scopedReceipt.json() as PublicAppointmentReceipt).location.name, activeReceipt.location.name);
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
    applicationPool = (await import("../../server/db")).pool;
    const dbStorage = new DatabaseStorage();
    assert.ok(await dbStorage.isAppointmentNotificationSuppressed(qaEventId));
    assert.equal(await dbStorage.claimAppointmentNotificationEvent(qaEventId), undefined);
    assert.equal(await dbStorage.claimAppointmentNotificationWhatsappAttempt(qaEventId), undefined);
    assert.equal(await dbStorage.claimAppointmentNotificationEmail(qaEventId), undefined);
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
        statuses: [{ id: "wamid.qa-0036", status: "failed", errors: [{ code: 131026 }],
          timestamp: String(Math.floor(Date.now() / 1_000)) }] } }],
    }] }, dbStorage, (id) => qaLegacy.processMetaLateFailureEmailFallback(id, mockDependencies()));
    assert.equal((await databasePool.query("SELECT count(*)::int AS count FROM meta_webhook_receipts WHERE notification_event_id=$1", [qaEventId])).rows[0].count, 1);
    assert.equal(await qaLegacy.processMetaLateFailureEmailFallback(qaEventId, mockDependencies()), "none");
    // Even an abandoned reservation manufactured in this disposable database
    // cannot cross the new provider boundary for a classified event.
    await databasePool.query("UPDATE appointment_notification_events SET email_status='sending' WHERE id=$1", [qaEventId]);
    assert.equal(await dbStorage.startReservedAppointmentNotificationEmail(qaEventId, undefined,
      async () => assert.fail("a classified event reached the provider")), undefined);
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
      if (process.platform === "win32" && directProcess.pid && directProcess.exitCode === null) {
        await runCommand("taskkill", ["/PID", String(directProcess.pid), "/T", "/F"], process.env).catch(() => undefined);
      } else {
        directProcess.kill();
      }
      await new Promise<void>(resolve => resendMock.close(() => resolve()));
    }

    console.log(`QA external deliveries: 0. Legitimate mock deliveries through workers: ${externalCalls.length}. Legitimate direct legacy deliveries: ${directDeliveries.length}.`);

    // The administrative decision runs through the actual browser and API. Drop
    // the first successful HTTP response after PostgreSQL commits.
    const agreedCustomer = "Cliente Indisponível QA";
    const day = utcStart(5, 9);
    const targetTime = utcStart(5, 11);
    await databasePool.query(`
      INSERT INTO barber_services (barber_id, service_id, location_id) VALUES ($1, $2, $3)
    `, [secondProfessionalId, firstServiceId, locationId]);
    const agreedId = unavailableId;
    const agreedProposalUrl = await proposeAndLink(
      agreedId, utcStart(5, 13), "browser-agreed-original-proposal-1", new Date(Date.now() + 7 * 86_400_000),
    );
    const getChoices = `/api/admin/appointment-requests/${agreedId}/agreed-professionals`;
    const confirmAgreed = `/api/admin/appointment-requests/${agreedId}/confirm-agreed`;
    const { request: agreedRequest } = await (await adminContext.request.post(
      `/api/admin/appointment-requests/${agreedId}/propose`, {
        data: {
          startTime: utcStart(5, 14), expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          commandKey: "browser-agreed-latest-proposal-1",
        },
      },
    )).json();
    const agreedCommand = { revision: agreedRequest.revision, startTime: targetTime, barberIds: [secondProfessionalId] };
    const activeAgreedLink = (await (await adminContext.request.post(
      `/api/admin/appointment-requests/${agreedId}/proposal-link`,
    )).json()).url;
    assert.equal((await publicContext.request.post(confirmAgreed, { data: agreedCommand })).status(), 401);
    assert.equal((await professionalContext.request.get(getChoices)).status(), 200);
    const consultationDetail = await consultationContext.request.get(`/api/admin/appointment-requests/${agreedId}`);
    assert.equal(consultationDetail.status(), 200, await consultationDetail.text());
    const visibleToConsultation = await consultationDetail.json();
    assert.equal(visibleToConsultation.customerPhone, undefined);
    assert.equal(visibleToConsultation.customerEmail, undefined);
    assert.equal((await consultationContext.request.get(getChoices)).status(), 403);
    assert.equal((await consultationContext.request.post(confirmAgreed, { data: agreedCommand })).status(), 403);

    const adminPage = await adminContext.newPage();
    await adminPage.setViewportSize({ width: 1440, height: 1000 });
    await adminPage.goto("/admin");
    await adminPage.getByRole("tab", { name: "Pedidos" }).click();
    await adminPage.getByRole("button", { name: "Proposta registada", exact: true }).click();
    await adminPage.getByRole("row").filter({ hasText: agreedCustomer })
      .getByRole("button", { name: "Ver e decidir" }).click();
    const requestDialog = adminPage.getByRole("dialog", { name: "Pedido de marcação" });
    await requestDialog.getByRole("heading", { name: "Proposta ativa" }).waitFor();
    await requestDialog.getByRole("button", { name: "Confirmar horário acordado" }).click();
    const agreedDialog = adminPage.getByRole("dialog", { name: "Confirmar horário acordado" });
    const professionalSelect = agreedDialog.getByLabel("Manicure Lifecycle QA", { exact: true });
    await professionalSelect.selectOption(String(secondProfessionalId));
    const timeLabel = new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit" })
      .format(new Date(targetTime));
    await agreedDialog.getByRole("button", { name: `Escolher ${timeLabel}`, exact: true }).click();
    const summary = agreedDialog.getByTestId("proposal-summary");
    await summary.getByText("Beatriz Lifecycle QA", { exact: true }).waitFor();
    assert.match(await summary.innerText(), /Beatriz Lifecycle QA · 1h ·/);
    assert.match(await summary.innerText(), /28,00/);
    assert.match(await summary.innerText(), new RegExp(timeLabel));

    const evidence = process.env.BEAUTY_AGREED_TIME_SCREENSHOTS;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await summary.scrollIntoViewIfNeeded();
      await adminPage.screenshot({ path: path.join(evidence, "confirmar-horario-desktop.png") });
    }
    await adminPage.setViewportSize({ width: 390, height: 844 });
    assert.equal(await agreedDialog.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
    if (evidence) {
      await agreedDialog.evaluate((element) => { element.scrollTop = 0; });
      await adminPage.screenshot({ path: path.join(evidence, "escolher-profissional-mobile.png") });
    }
    await summary.scrollIntoViewIfNeeded();
    if (evidence) await adminPage.screenshot({ path: path.join(evidence, "confirmar-horario-mobile.png") });

    let firstResponse: { appointment?: { id: number }; reused?: boolean } = {};
    let replay: typeof firstResponse = {};
    await adminPage.route(`**${confirmAgreed}`, async (route) => {
      const response = await route.fetch();
      if (!firstResponse.appointment) {
        firstResponse = await response.json();
        await route.abort("connectionreset");
      } else {
        replay = await response.json();
        await route.fulfill({ response });
      }
    });
    await agreedDialog.getByRole("button", { name: "Confirmar marcação" }).click();
    await agreedDialog.getByRole("alert").filter({ hasText: "Não foi possível receber a resposta." }).waitFor();
    assert.equal(firstResponse.reused, false);
    await agreedDialog.getByRole("button", { name: "Confirmar marcação" }).click();
    await agreedDialog.waitFor({ state: "hidden" });
    assert.equal(replay.reused, true);
    assert.equal(replay.appointment?.id, firstResponse.appointment?.id);
    const professionalReplay = await professionalContext.request.post(confirmAgreed, { data: agreedCommand });
    assert.equal(professionalReplay.status(), 200, await professionalReplay.text());
    assert.equal((await professionalReplay.json()).reused, true);
    await requestDialog.getByTestId("confirmed-appointment-summary").getByText(/Beatriz Lifecycle QA/).waitFor();
    await requestDialog.getByText("Histórico e auditoria", { exact: true }).click();
    await requestDialog.getByRole("list", { name: "Histórico do pedido" }).getByText("Horário acordado confirmado", { exact: true }).first().waitFor();
    await requestDialog.getByText("Proposta encerrada pela confirmação do horário acordado", { exact: true }).waitFor();
    assert.equal((await respond(activeAgreedLink, "accept")).status(), 404);
    assert.equal((await respond(agreedProposalUrl, "accept")).status(), 404);
    const agreedCounts = (await databasePool.query(`
      SELECT (SELECT count(*)::int FROM appointments WHERE customer_name = $1) AS appointments,
        (SELECT count(*)::int FROM appointment_notification_events
          WHERE appointment_id = $2 AND event_type = 'appointment_confirmation') AS confirmations,
        (SELECT count(*)::int FROM appointment_request_proposals
          WHERE request_id = $3 AND status = 'replaced') AS closed
    `, [agreedCustomer, firstResponse.appointment?.id, agreedId])).rows[0];
    assert.deepEqual(agreedCounts, { appointments: 1, confirmations: 1, closed: 2 });
    const agreedReceiptResponse = await adminContext.request.post(
      `/api/admin/appointment-requests/${agreedId}/receipt-link`, { data: {} },
    );
    assert.equal(agreedReceiptResponse.status(), 200);
    const agreedReceipt: AppointmentReceiptLink = await agreedReceiptResponse.json();
    const agreedReceiptPage = await publicContext.newPage();
    await agreedReceiptPage.setViewportSize({ width: 1440, height: 900 });
    const printLeaks: string[] = [];
    let receiptPosts = 0;
    await agreedReceiptPage.route("**/*", async (route) => {
      const request = route.request();
      const target = new URL(request.url());
      const headers = await request.allHeaders();
      if ((target.pathname + target.search).includes(agreedReceipt.token)) printLeaks.push("URL");
      if (Object.values(headers).some((value) => value.includes(agreedReceipt.token))) printLeaks.push("HTTP headers");
      if (request.postData()?.includes(agreedReceipt.token)) {
        if (target.origin === baseUrl && target.pathname === "/api/appointment-receipts/inspect") receiptPosts++;
        else printLeaks.push("unexpected request body");
      }
      if (target.origin !== baseUrl) await route.abort();
      else await route.continue();
    });
    await agreedReceiptPage.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("Test denial"); } } });
    });
    const receiptDocument = await agreedReceiptPage.goto(appointmentReceiptHref(agreedReceipt.token));
    assert.equal(receiptDocument?.headers()["referrer-policy"], "no-referrer");
    assert.equal(receiptDocument?.headers()["cache-control"], "no-store");
    await agreedReceiptPage.getByRole("heading", { name: "Comprovativo de marcação" }).waitFor();
    assert.equal(agreedReceiptPage.url(), baseUrl + appointmentReceiptPath);
    assert.ok((await agreedReceiptPage.getByTestId("appointment-service-schedule").innerText()).includes(timeLabel));
    if (receiptEvidence) await agreedReceiptPage.screenshot({ path: path.join(receiptEvidence, "comprovativo-desktop.png") });
    await agreedReceiptPage.getByRole("button", { name: "Copiar ligação" }).click();
    const manualCopy = agreedReceiptPage.getByRole("textbox", { name: "Copiar ligação de consulta" });
    await manualCopy.waitFor();
    assert.ok((await manualCopy.inputValue()).endsWith(appointmentReceiptHref(agreedReceipt.token)));
    await assertReceiptPrintIsPrivate(agreedReceiptPage);
    await exportAndCheckReceiptPdfs(agreedReceiptPage, "marcacao-confirmada", agreedReceipt.token,
      ["Comprovativo de marcação", "Marcação confirmada", "Manicure Lifecycle QA", timeLabel]);
    await agreedReceiptPage.emulateMedia({ media: "print" });
    assert.equal(await agreedReceiptPage.getByRole("button", { name: "Copiar ligação" }).count(), 0);
    assert.equal(await manualCopy.isVisible(), false);
    await agreedReceiptPage.emulateMedia({ media: "screen" });
    await agreedReceiptPage.getByRole("button", { name: "Atualizar estado" }).click();
    await agreedReceiptPage.getByRole("heading", { name: "Comprovativo de marcação" }).waitFor();
    await agreedReceiptPage.reload();
    await agreedReceiptPage.getByRole("heading", { name: "Comprovativo de marcação" }).waitFor();
    assert.equal(agreedReceiptPage.url(), baseUrl + appointmentReceiptPath);
    assert.equal(await agreedReceiptPage.evaluate((token) => JSON.stringify(window.history.state).includes(token),
      agreedReceipt.token), false);
    assert.deepEqual(printLeaks, []);
    assert.ok(receiptPosts >= 3);
    assert.ok(!serverOutput.includes(agreedReceipt.token));
    await agreedReceiptPage.close();

    const blankTab = await publicContext.newPage();
    await blankTab.goto(appointmentReceiptPath);
    await blankTab.getByLabel("Ligação ou código de consulta").waitFor();
    await blankTab.getByLabel("Ligação ou código de consulta").fill(baseUrl + appointmentReceiptHref(agreedReceipt.token));
    await blankTab.getByRole("button", { name: "Consultar" }).click();
    await blankTab.getByRole("heading", { name: "Comprovativo de marcação" }).waitFor();
    assert.equal(blankTab.url(), baseUrl + appointmentReceiptPath);
    await blankTab.close();

    if (process.env.BEAUTY_RECEIPT_PRINT_WEBKIT === "true") {
      const webkitBrowser = await webkit.launch({ headless: true });
      try {
        const mobile = await webkitBrowser.newPage({
          baseURL: baseUrl, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
        });
        await mobile.goto(appointmentReceiptHref(agreedReceipt.token));
        await mobile.getByRole("heading", { name: "Comprovativo de marcação" }).waitFor();
        assert.equal(mobile.url(), baseUrl + appointmentReceiptPath);
        await assertReceiptPrintIsPrivate(mobile);
        await mobile.emulateMedia({ media: "print" });
        assert.equal(await mobile.getByRole("button", { name: "Imprimir ou guardar em PDF" }).count(), 0);
        await mobile.emulateMedia({ media: "screen" });
        await mobile.reload();
        await mobile.getByText("Marcação confirmada", { exact: true }).waitFor();
        if (receiptEvidence) await mobile.screenshot({ path: path.join(receiptEvidence, "comprovativo-webkit-mobile.png") });
        console.log("WebKit mobile retained the receipt after repeated print calls and a reload.");
      } finally {
        await webkitBrowser.close();
      }
    }
    await requestDialog.getByRole("button", { name: "Close" }).click();
    await adminPage.setViewportSize({ width: 1440, height: 1000 });
    await adminPage.getByRole("tab", { name: "Agenda" }).click();
    const agenda = adminPage.getByTestId("weekly-agenda");
    const agendaDay = agenda.getByTestId(`weekly-agenda-day-${day.slice(0, 10)}`);
    await agenda.waitFor();
    for (let week = 0; week < 2 && await agendaDay.count() === 0; week += 1) {
      await agenda.getByRole("button", { name: "Semana seguinte" }).click();
    }
    await agendaDay.click();
    const bookingOnAgenda = agenda.getByRole("button", { name: new RegExp(`Abrir detalhes da marcação de ${agreedCustomer}`) }).first();
    await bookingOnAgenda.waitFor();
    await bookingOnAgenda.scrollIntoViewIfNeeded();
    if (evidence) await adminPage.screenshot({ path: path.join(evidence, "marcacao-na-agenda.png") });

    assert.doesNotMatch(serverOutput, /Unhandled|uncaught|HTTP 500/i);

    // Use a fresh loopback runtime for this browser scenario so earlier public
    // requests do not consume its production rate-limit allowance.
    const separatedPort = await availablePort();
    const separatedBaseUrl = `http://127.0.0.1:${separatedPort}`;
    const separatedProcess = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
      cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"],
      env: { ...environment, PORT: String(separatedPort), PUBLIC_URL: separatedBaseUrl },
    });
    let separatedOutput = "";
    separatedProcess.stdout.on("data", (chunk) => { separatedOutput += chunk; });
    separatedProcess.stderr.on("data", (chunk) => { separatedOutput += chunk; });
    try {
      await waitForServer(separatedBaseUrl, () => separatedOutput);
      await databasePool.query(`
        INSERT INTO beauty_separated_service_offers (location_id, service_id) VALUES ($1, $2), ($1, $3)
      `, [locationId, firstServiceId, secondServiceId]);
      const separatedPublic = await browser.newContext({
        baseURL: separatedBaseUrl, timezoneId: "Europe/Lisbon", viewport: { width: 390, height: 844 },
      });
      const separatedAdmin = await browser.newContext({ baseURL: separatedBaseUrl, timezoneId: "Europe/Lisbon" });
      assert.equal((await separatedAdmin.request.post("/api/admin/login", {
        data: { username: "admin", password: environment.ADMIN_INITIAL_PASSWORD },
      })).status(), 200);
      const customer = "Cliente QA Serviços Separados";
      const targetDate = utcStart(3, 12).slice(0, 10);
      const booking = await separatedPublic.newPage();
      booking.setDefaultTimeout(12_000);
      await booking.goto("/booking");
      for (const [service, professional] of [
        ["Manicure Lifecycle QA", "Ana Lifecycle QA"], ["Pele Lifecycle QA", "Beatriz Lifecycle QA"],
      ]) {
        await booking.getByRole("button", { name: new RegExp(service) }).click();
        await booking.getByRole("combobox", { name: `Profissional para ${service}` }).click();
        await booking.getByRole("option", { name: professional, exact: true }).click();
      }
      const calendarDay = booking.locator("button.booking-calendar-day:not(.booking-calendar-day-outside)")
        .filter({ hasText: new RegExp(`^${Number(targetDate.slice(-2))}$`) });
      if (targetDate.slice(0, 7) !== new Date().toISOString().slice(0, 7)) {
        await booking.getByRole("button", { name: /next month|mês seguinte/i }).click();
      }
      await calendarDay.click();
      await booking.getByRole("radio", { name: /Em horários separados/ }).click();
      const pick = async (container: typeof booking | ReturnType<typeof booking.getByRole>, first: string, last: string) => {
        const picker = container.getByTestId("separated-service-times");
        await picker.getByRole("combobox", { name: /Manicure Lifecycle QA/ }).selectOption({ label: first });
        await picker.getByRole("combobox", { name: /Pele Lifecycle QA/ }).selectOption({ label: last });
        await picker.getByText("Serviços em horários separados", { exact: true }).waitFor();
        return picker;
      };
      const bookingPicker = await pick(booking, "09:00", "17:00");
      assert.match(await bookingPicker.innerText(), /Tempo de atendimento: 2h/);
      assert.match(await bookingPicker.innerText(), /Do primeiro ao último serviço: 09:00–18:00 \(9h\)/);
      assert.match(await bookingPicker.innerText(), /Intervalo livre: 10:00–17:00 \(7h\)/);
      assert.match(await bookingPicker.innerText(), /Pode sair do estabelecimento durante os intervalos livres/);
      const timedRows = await bookingPicker.getByTestId("appointment-service-schedule").getByRole("listitem").allTextContents();
      assert.match(timedRows[0], /Manicure Lifecycle QA/);
      assert.match(timedRows[1], /Intervalo livre/);
      assert.match(timedRows[2], /Pele Lifecycle QA/);
      if (evidence) await bookingPicker.screenshot({ path: path.join(evidence, "booking-separado-mobile.png") });
      await booking.getByLabel("Nome *").fill(customer);
      await booking.getByLabel("Telemóvel *").fill("919000033");
      const createResponse = booking.waitForResponse((response) =>
        response.url().endsWith("/api/appointment-requests") && response.request().method() === "POST");
      await booking.getByRole("button", { name: "Enviar pedido de marcação" }).click();
      const drafted = await createResponse;
      assert.equal(drafted.status(), 201, await drafted.text());
      const { request: draft, receipt: separatedReceipt } = await drafted.json();
      assert.equal(draft.separatedSchedule, true);
      await booking.emulateMedia({ media: "print" });
      assert.equal(await booking.getByRole("link", { name: "Consultar pedido" }).count(), 0);
      await booking.emulateMedia({ media: "screen" });
      await booking.getByRole("link", { name: "Consultar pedido" }).click();
      await booking.getByText("Pedido a aguardar confirmação", { exact: true }).waitFor();
      assert.match(await booking.getByTestId("appointment-service-schedule").innerText(), /10:00–17:00/);
      if (receiptEvidence) await booking.screenshot({ path: path.join(receiptEvidence, "pedido-pendente-mobile.png") });

      const manager = await separatedAdmin.newPage();
      manager.setDefaultTimeout(12_000);
      await manager.setViewportSize({ width: 1440, height: 1000 });
      await manager.goto("/admin");
      await manager.getByRole("tab", { name: "Pedidos" }).click();
      await manager.getByRole("row").filter({ hasText: customer }).getByRole("button", { name: "Ver e decidir" }).click();
      await manager.getByRole("button", { name: "Enviar proposta" }).click();
      const proposalDialog = manager.getByRole("dialog", { name: "Enviar proposta" });
      await pick(proposalDialog, "10:00", "16:00");
      if (evidence) await proposalDialog.screenshot({ path: path.join(evidence, "admin-proposta-separada.png") });
      await proposalDialog.getByRole("button", { name: "Registar proposta" }).click();
      await manager.getByRole("heading", { name: "Proposta ativa" }).waitFor();
      const link = await separatedAdmin.request.post(`/api/admin/appointment-requests/${draft.id}/proposal-link`);
      assert.equal(link.status(), 200, await link.text());
      await booking.goto((await link.json()).url);
      const activePlan = booking.getByTestId("appointment-service-schedule");
      await activePlan.getByText("Serviços em horários separados", { exact: true }).waitFor();
      assert.match(await activePlan.innerText(), /Do primeiro ao último serviço: 10:00–17:00 \(7h\)/);
      assert.match(await activePlan.innerText(), /Intervalo livre: 11:00–16:00 \(5h\)/);
      assert.match(await activePlan.innerText(), /10:00–11:00/);
      assert.match(await activePlan.innerText(), /16:00–17:00/);
      assert.match(await activePlan.innerText(), /68,00/);
      if (evidence) await booking.screenshot({ path: path.join(evidence, "proposta-separada-mobile.png") });
      await booking.getByRole("button", { name: /Aceitar novo hor/i }).click();
      await booking.getByRole("heading", { name: "Marcação confirmada" }).waitFor();
      const { rows: [separatedAppointment] } = await databasePool.query(`
        SELECT a.id, a.cancel_token FROM appointment_requests r JOIN appointments a ON a.id = r.appointment_id WHERE r.id = $1
      `, [draft.id]);
      assert.ok(separatedAppointment?.id);
      await booking.goto(appointmentReceiptHref(separatedReceipt.token));
      await booking.getByRole("heading", { name: "Comprovativo de marcação" }).waitFor();
      assert.match(await booking.getByTestId("appointment-service-schedule").innerText(), /16:00–17:00/);
      const gap = await separatedPublic.request.post("/api/appointment-requests/availability", { data: {
        date: targetDate, services: [{ serviceId: firstServiceId, barberId: firstProfessionalId }],
      } });
      assert.equal(gap.status(), 200, await gap.text());
      const availableHours = (await gap.json()).starts;
      const clock = new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit" });
      assert.ok(availableHours.some((value: string) => clock.format(new Date(value)) === "12:00"));
      assert.ok(!availableHours.some((value: string) => clock.format(new Date(value)) === "10:00"));
      const gapStart = availableHours.find((value: string) => clock.format(new Date(value)) === "12:00");
      const gapBooking = await separatedAdmin.request.post("/api/appointments", { data: {
        startTime: gapStart, barberId: firstProfessionalId, serviceId: firstServiceId,
        customerName: "Cliente QA Intervalo Livre", customerPhone: "919000035",
        isManualBooking: true, isRecurring: false, allowOutsideHours: false,
      } });
      assert.equal(gapBooking.status(), 201, await gapBooking.text());

      await booking.goto(`/reschedule/${separatedAppointment.cancel_token}`);
      await pick(booking, "11:00", "18:00");
      await booking.getByRole("button", { name: "Confirmar nova data" }).click();
      await booking.getByRole("heading", { name: /reagendada/i }).waitFor();
      if (evidence) await booking.screenshot({ path: path.join(evidence, "reagendamento-separado-mobile.png") });
      await booking.setViewportSize({ width: 320, height: 820 });
      await booking.goto(appointmentReceiptHref(separatedReceipt.token));
      await booking.getByRole("heading", { name: "Comprovativo de marcação" }).waitFor();
      const movedSchedule = await booking.getByTestId("appointment-service-schedule").innerText();
      assert.match(movedSchedule, /11:00–12:00/);
      assert.match(movedSchedule, /18:00–19:00/);
      assert.match(movedSchedule, /Tempo de atendimento: 2h/);
      assert.match(movedSchedule, /Do primeiro ao último serviço: 11:00–19:00 \(8h\)/);
      assert.match(movedSchedule, /Intervalo livre: 12:00–18:00 \(6h\)/);
      assert.match(movedSchedule, /68,00/);
      assert.equal(await booking.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      if (receiptEvidence) await booking.screenshot({ path: path.join(receiptEvidence, "comprovativo-reagendado-320px.png"), fullPage: true });
      assert.equal(booking.url(), separatedBaseUrl + appointmentReceiptPath);
      await assertReceiptPrintIsPrivate(booking);
      await exportAndCheckReceiptPdfs(booking, "reagendada-servicos-separados", separatedReceipt.token,
        ["Comprovativo de marcação", "Tempo de atendimento: 2h", "Do primeiro ao último serviço: 11:00–19:00 (8h)",
          "Intervalo livre: 12:00–18:00 (6h)", "68,00"]);
      await manager.reload();
      await manager.getByRole("tab", { name: "Agenda" }).click();
      const agenda = manager.getByTestId("weekly-agenda");
      const targetDayButton = agenda.getByTestId(`weekly-agenda-day-${targetDate}`);
      await agenda.waitFor();
      if (!await targetDayButton.count()) await agenda.getByRole("button", { name: "Semana seguinte" }).click();
      await targetDayButton.click();
      const entries = agenda.getByRole("button", { name: new RegExp(`Abrir detalhes da marcação de ${customer}`) });
      await entries.first().waitFor();
      assert.equal(await entries.count(), 2);
      assert.equal(await targetDayButton.getByTestId(`weekly-agenda-day-count-${targetDate}`).innerText(), "2",
        "the separate booking and the booking in its gap count as two appointments");
      await entries.first().scrollIntoViewIfNeeded();
      if (evidence) await manager.screenshot({ path: path.join(evidence, "agenda-servicos-separados.png") });
      await entries.first().click();
      const details = manager.getByRole("dialog", { name: "Detalhes da marcação" });
      const detailsSchedule = details.getByTestId("appointment-service-schedule");
      assert.match(await detailsSchedule.innerText(), /Tempo de atendimento: 2h/);
      assert.match(await detailsSchedule.innerText(), /Do primeiro ao último serviço: 11:00–19:00 \(8h\)/);
      assert.match(await detailsSchedule.innerText(), /Intervalo livre: 12:00–18:00 \(6h\)/);
      await details.getByRole("button", { name: "Close" }).click();
      await agenda.getByRole("button", { name: "Marcação em horários separados" }).click();
      const manual = manager.getByRole("dialog", { name: "Marcação em horários separados" });
      await manual.getByLabel("Serviço 1", { exact: true }).selectOption(String(firstServiceId));
      await manual.getByLabel("Profissional do serviço 1").selectOption(String(firstProfessionalId));
      await manual.getByLabel("Serviço 2", { exact: true }).selectOption(String(secondServiceId));
      await manual.getByLabel("Profissional do serviço 2").selectOption(String(secondProfessionalId));
      await pick(manual, "13:00", "15:00");
      await manual.getByLabel("Nome da cliente").fill("Cliente QA Marcação Manual Separada");
      await manual.getByLabel("Telemóvel").fill("919000034");
      if (evidence) {
        await manual.getByTestId("separated-service-times").scrollIntoViewIfNeeded();
        await manual.screenshot({ path: path.join(evidence, "marcacao-manual-separada.png") });
      }
      const invalid = await manual.locator("form").evaluate((form) =>
        Array.from(form.querySelectorAll("input:invalid")).map((input) => (input as HTMLInputElement).validationMessage));
      assert.deepEqual(invalid, [], "the manual form must allow normal browser submission");
      await manual.getByRole("button", { name: "Criar marcação" }).click({ timeout: 12_000 });
      await manager.getByText("Marcação criada", { exact: true }).waitFor({ timeout: 12_000 });
      const manualRows = await databasePool.query(`
        SELECT appointment.id FROM appointments appointment
        JOIN appointment_service_sets plan ON plan.appointment_id = appointment.id AND plan.separated_schedule
        WHERE appointment.customer_name = 'Cliente QA Marcação Manual Separada'
      `);
      assert.equal(manualRows.rowCount, 1);
      await manual.waitFor({ state: "hidden" });
      await agenda.getByRole("button", { name: /Abrir detalhes da marcação de Cliente QA Marcação Manual Separada/ }).first().click();
      const manualDetails = manager.getByRole("dialog", { name: "Detalhes da marcação" });
      await manualDetails.getByRole("button", { name: "Copiar ligação" }).click();
      const manualLink = manualDetails.getByRole("textbox", { name: "Ligação de consulta da cliente" });
      await manualLink.waitFor();
      const manualToken = new URLSearchParams(new URL(await manualLink.inputValue()).hash.slice(1)).get("ref");
      assert.ok(manualToken);
      await manager.emulateMedia({ media: "print" });
      assert.equal(await manualLink.isVisible(), false);
      await manager.emulateMedia({ media: "screen" });
      const manualReceipt = await separatedPublic.request.post("/api/appointment-receipts/inspect", { data: { token: manualToken } });
      assert.equal((await manualReceipt.json() as PublicAppointmentReceipt).services.length, 2);
      const gapLink = await separatedAdmin.request.post(
        `/api/admin/appointments/${(await gapBooking.json()).id}/receipt-link`, { data: {} },
      );
      assert.equal(gapLink.status(), 200);
      const gapToken = (await gapLink.json() as AppointmentReceiptLink).token;
      const gapReceipt = await separatedPublic.request.post("/api/appointment-receipts/inspect", { data: { token: gapToken } });
      assert.equal((await gapReceipt.json() as PublicAppointmentReceipt).services.length, 1);
      console.log("Separated appointment created in Admin; booking inside the free interval also persisted.");
      const cancellation = await separatedPublic.request.post(`/api/appointments/cancel/${separatedAppointment.cancel_token}`, { timeout: 12_000 });
      assert.equal(cancellation.status(), 200, await cancellation.text());
      assert.equal(Number((await databasePool.query(`
        SELECT count(*) FROM appointment_occupancy_periods WHERE appointment_id = $1
      `, [separatedAppointment.id])).rows[0].count), 0);
      await booking.getByRole("button", { name: "Atualizar estado" }).click();
      await booking.getByText("Marcação cancelada", { exact: true }).waitFor();
      assert.equal(await booking.getByRole("button", { name: "Imprimir ou guardar em PDF" }).count(), 0);
      if (receiptEvidence) await booking.screenshot({ path: path.join(receiptEvidence, "marcacao-cancelada-mobile.png") });
      await exportAndCheckReceiptPdfs(booking, "marcacao-cancelada", separatedReceipt.token,
        ["Consulta de pedido ou marcação", "Marcação cancelada"]);

      await databasePool.query("UPDATE appointments SET customer_email = 'updated@example.test' WHERE id = $1", [separatedAppointment.id]);
      const revoked = await separatedPublic.request.post("/api/appointment-receipts/inspect", { data: { token: separatedReceipt.token } });
      assert.equal(revoked.status(), 404);
      const replacement = await separatedAdmin.request.post(
        `/api/admin/appointment-requests/${draft.id}/receipt-link`, { data: { rotate: true } },
      );
      assert.equal(replacement.status(), 200);
      const { token: newToken, reference: newReference }: AppointmentReceiptLink = await replacement.json();
      assert.notEqual(newToken, separatedReceipt.token);
      assert.equal(newReference, separatedReceipt.reference);
      assert.equal((await separatedPublic.request.post("/api/appointment-receipts/inspect", { data: { token: newToken } })).status(), 200);
      await databasePool.query("UPDATE locations SET appointment_receipts_enabled = false WHERE id = $1", [locationId]);
      assert.equal((await separatedPublic.request.post("/api/appointment-receipts/inspect", { data: { token: newToken } })).status(), 200);
      assert.equal((await separatedAdmin.request.post(
        `/api/admin/appointment-requests/${draft.id}/receipt-link`, { data: { rotate: true } },
      )).status(), 404);
      assert.equal(Number((await databasePool.query(`
        SELECT count(*) FROM appointment_service_segments WHERE appointment_id = $1
      `, [separatedAppointment.id])).rows[0].count), 2);
      const backupBin = process.env.BEAUTY_RECEIPT_PG_BIN;
      if (backupBin) {
        const program = (name: string) => path.join(backupBin, process.platform === "win32" ? `${name}.exe` : name);
        const source = path.join(databaseDirectory, "receipts.dump");
        const copy = path.join(databaseDirectory, "receipts-restore.dump");
        const pgTarget = ["--host=127.0.0.1", `--port=${postgresPort}`, "--username=postgres", "--no-password"];
        const backupEnv = { ...environment, PGPASSWORD: password };
        await runCommand(program("pg_dump"), [...pgTarget, "--dbname=beauty_request_browser_test", "--format=custom", "--file", source], backupEnv);
        await copyFile(source, copy);
        const checksum = (file: Buffer) => createHash("sha256").update(file).digest("hex");
        assert.equal(checksum(await readFile(source)), checksum(await readFile(copy)));
        await databasePool.query("CREATE DATABASE beauty_receipt_restore_test TEMPLATE template0");
        await runCommand(program("pg_restore"), [
          ...pgTarget, "--dbname=beauty_receipt_restore_test", "--exit-on-error", "--single-transaction", copy,
        ], backupEnv);
        const restoredPool = new pg.Pool({ connectionString: `${postgresServerUrl}beauty_receipt_restore_test` });
        try {
          const ledger = "SELECT name, checksum FROM schema_migrations ORDER BY name";
          assert.deepEqual((await restoredPool.query(ledger)).rows, (await databasePool.query(ledger)).rows);
          const restored = await requestEngine.inspectAppointmentReceiptWithPool(restoredPool, newToken);
          assert.equal(restored?.status, "cancelled");
          assert.equal(restored?.reference, newReference);
          assert.deepEqual(restored?.services.map((segment) =>
            formatServiceScheduleClock(segment.startTime!, restored.location.timeZone)), ["11:00", "18:00"]);
        } finally {
          await restoredPool.end();
        }
        console.log("The disposable backup checksum, ledger and receipt for the separated plan survived restore into an empty database.");
      }
      await databasePool.query("UPDATE beauty_appointment_receipts SET expires_at = now() WHERE request_id = $1", [draft.id]);
      const expired = await separatedPublic.request.post("/api/appointment-receipts/inspect", { data: { token: newToken } });
      const invalidReceipt = await separatedPublic.request.post("/api/appointment-receipts/inspect", { data: { token: "A".repeat(43) } });
      assert.equal(expired.status(), 404);
      assert.equal(invalidReceipt.status(), 404);
      assert.deepEqual(await expired.json(), await invalidReceipt.json());
      assert.equal((await separatedPublic.request.post("/api/appointment-receipts/inspect", { data: { id: draft.id } })).status(), 404);
      let limited = false;
      for (let attempt = 0; attempt < 31 && !limited; attempt += 1) {
        const guess = await separatedPublic.request.post("/api/appointment-receipts/inspect", { data: { token: "B".repeat(43) } });
        limited = guess.status() === 429;
      }
      assert.equal(limited, true);
      assert.ok(!separatedOutput.includes(separatedReceipt.token));
      assert.ok(!separatedOutput.includes(newToken));
      assert.doesNotMatch(separatedOutput, /Unhandled|uncaught|HTTP 500/i);
      console.log("Beauty receipts verified through browser and API, including scope, expiry, contact revocation and enumeration limits.");
      console.log("Both separated occupancy intervals were released by cancelling the logical booking.");
      await separatedPublic.close();
      await separatedAdmin.close();
    } finally {
      if (process.platform === "win32" && separatedProcess.pid && separatedProcess.exitCode === null) {
        await runCommand("taskkill", ["/PID", String(separatedProcess.pid), "/T", "/F"], process.env).catch(() => undefined);
      } else {
        separatedProcess.kill("SIGKILL");
      }
    }

    await publicContext.close();
    await adminContext.close();
    await professionalContext.close();
    await consultationContext.close();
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
    if (applicationPool) await applicationPool.end().catch(() => undefined);
    if (databasePool) await databasePool.end().catch(() => undefined);
    if (postgresStarted) await stopEmbeddedPostgres(postgres, databaseDirectory);
    await rm(databaseDirectory, { recursive: true, force: true });
  }
});
