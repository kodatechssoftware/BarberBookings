import assert from "node:assert/strict";
import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import EmbeddedPostgres from "embedded-postgres";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import pg from "pg";
import { bookingAttemptHeader, bookingRecoveryPaths } from "../../shared/public-booking-recovery";
import { runSchemaMigrations } from "../../server/migrations";
import { resolvePublicBookingUrl } from "../../client/src/lib/public-booking-link";

const migration = "0037_public_booking_recovery.sql";
const fenceMigration = "0038_public_booking_write_fence.sql";
const emailOutcomeMigration = "0039_appointment_email_outcome.sql";
const locationHeaders = { "X-Location-Id": "1" };
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => Promise<boolean> | boolean, message: () => string) {
  const end = Date.now() + 45_000;
  do {
    if (await condition()) return;
    await delay(50);
  } while (Date.now() < end);
  throw new Error(message());
}

async function port() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const bound = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return bound;
}

function startTime(weeks: number) {
  const date = new Date();
  const day = (4 - date.getUTCDay() + 7) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + day + weeks * 7);
  date.setUTCHours(10, 0, 0, 0);
  return date.toISOString();
}

function post(url: string, route: string, body: unknown, headers: HeadersInit = locationHeaders) {
  return fetch(url + route, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  });
}

async function stopChild(child: ChildProcess) {
  try {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  } finally {
    // On Windows a terminated child can have descendants holding inherited pipes.
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
}

test("booking attempts survive dropped responses, concurrent instances and process termination", { timeout: 240_000 }, async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), "booking-recovery-"));
  const dbPort = await port();
  const postgres = new EmbeddedPostgres({
    databaseDir: path.join(temp, "pg"), port: dbPort, user: "postgres", password: "booking-recovery-tests",
    persistent: false, onLog: () => undefined, onError: () => undefined,
  });
  const databaseUrl = `postgresql://postgres:booking-recovery-tests@127.0.0.1:${dbPort}/booking_recovery_test`;
  let started = false;
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 5 });
  const children = new Set<ChildProcess>();
  function trackChild<T extends ChildProcess>(child: T) {
    children.add(child);
    child.once("close", () => children.delete(child));
    return child;
  }
  const env = {
    ...Object.fromEntries(["PATH","SystemRoot","WINDIR","ComSpec","PATHEXT","TEMP","TMP","USERPROFILE","LOCALAPPDATA"].filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])),
    TZ: "UTC", NODE_ENV: "development", APP_ENV: "development",
    NOTIFICATION_BULKGATE_ENABLED: "false", RESEND_APPOINTMENT_WEBHOOK_ENABLED: "false", BEAUTY_NOTIFICATION_SIMULATION_ENABLED: "false", META_WHATSAPP_RECURRING_NOTIFICATIONS_ENABLED: "false",
    USE_MEMORY_STORAGE: "false", DATABASE_URL: databaseUrl, DATABASE_SCHEMA: "public", DATABASE_POOL_MAX: "4",
    SESSION_SECRET: "booking-recovery-integration-only", ADMIN_INITIAL_PASSWORD: "Booking-Recovery-Tests-Only-2026!",
    MULTI_LOCATION_ENABLED: "true", MAX_LOCATIONS: "2", PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED: "false",
    BOOKING_SLOT_INTERVAL_MINUTES: "60", APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true",
    NOTIFICATION_OUTBOX_WORKER_ENABLED: "false", APPOINTMENT_REMINDERS_ENABLED: "false",
    WHATSAPP_NOTIFICATIONS_ENABLED: "false", META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "false",
    META_WHATSAPP_WEBHOOK_ENABLED: "true", META_WHATSAPP_APP_SECRET: "booking-recovery-local-webhook-test",
    META_WHATSAPP_WEBHOOK_VERIFY_TOKEN: "local-webhook-verify-token",
    META_WHATSAPP_PHONE_NUMBER_ID: "local-test-sender", META_WHATSAPP_WABA_ID: "local-test-account",
    MESSAGING_PROVIDER: "none", RESEND_API_KEY: "", RESEND_FROM_EMAIL: "",
    RECURRING_EXPENSES_ENABLED: "false", PUBLIC_BOOKING_RECOVERY_MODE: "required",
    SHUTDOWN_GRACE_PERIOD_MS: "10000",
    MIGRATION_DEFAULT_LOCATION_NAME: "Booking recovery test", MIGRATION_DEFAULT_LOCATION_ADDRESS: "Test address",
  };
  async function start(mode: string, checkout = process.cwd(), gracePeriod = env.SHUTDOWN_GRACE_PERIOD_MS) {
    const appPort = await port();
    const base = `http://127.0.0.1:${appPort}`;
    // Windows cannot deliver a POSIX SIGTERM via child.kill(). The same registered
    // application handler is exercised through test IPC on that platform.
    const forwardTerm = 'process.on("message", (value) => { if (value === "terminate") process.emit("SIGTERM", "SIGTERM"); });';
    const child = trackChild(fork(path.resolve(checkout, "server/index.ts"), [], {
      cwd: checkout, env: { ...env, PORT: String(appPort), PUBLIC_URL: base, PUBLIC_BOOKING_RECOVERY_MODE: mode, SHUTDOWN_GRACE_PERIOD_MS: gracePeriod },
      execArgv: ["--import", "tsx", "--import", `data:text/javascript,${encodeURIComponent(forwardTerm)}`],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    }));
    let output = "";
    child.stdout?.on("data", (chunk) => { output += chunk; });
    child.stderr?.on("data", (chunk) => { output += chunk; });
    await until(async () => {
      if (child.exitCode !== null) throw new Error(output);
      return fetch(base + "/health").then((response) => response.ok, () => false);
    }, () => output);
    return { base, child, output: () => output };
  }

  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    const bootstrap = new pg.Pool({ connectionString: databaseUrl.replace(/booking_recovery_test$/, "postgres") });
    try {
      await bootstrap.query("CREATE DATABASE booking_recovery_test ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0");
    } finally {
      await bootstrap.end();
    }
    const push = trackChild(spawn(process.execPath, [path.resolve("node_modules/drizzle-kit/bin.cjs"), "push", "--force"], {
      env, stdio: ["ignore", "pipe", "pipe"],
    }));
    let pushOutput = "";
    push.stdout.on("data", (chunk) => { pushOutput += chunk; });
    push.stderr.on("data", (chunk) => { pushOutput += chunk; });
    const [exit] = await once(push, "close");
    assert.equal(exit, 0, pushOutput);
    const previous = path.join(temp, "previous");
    const migrations = path.resolve("migrations");
    const recoveryMigrations = [migration, fenceMigration, emailOutcomeMigration];
    const manifest = (await readdir(migrations)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort();
    const historicalMigrations = manifest.filter(name => name < migration);
    const productionMigrations = [...historicalMigrations, ...recoveryMigrations];
    const pendingMigrations = manifest.filter(name => name > emailOutcomeMigration);
    assert.equal(historicalMigrations.length, 12);
    assert.equal(productionMigrations.length, 15);
    assert.equal(pendingMigrations.length, 9);
    assert.equal(manifest.length, 24);
    await cp(migrations, previous, { recursive: true, filter: source => !source.endsWith(".sql") || historicalMigrations.includes(path.basename(source)) });
    const originalLedger = await runSchemaMigrations(pool, { environment: env, migrationsDirectory: previous });
    assert.equal(originalLedger.applied.length, 12);
    const off = await start("off");
    assert.equal((await fetch(off.base + bookingRecoveryPaths.status)).status, 200);
    const legacy = process.env.LEGACY_BOOKING_WORKTREE ? await start("off", process.env.LEGACY_BOOKING_WORKTREE) : null;
    const { rows: [previousBarber] } = await pool.query("SELECT id FROM barbers WHERE is_visible ORDER BY id LIMIT 1");
    const { rows: [previousService] } = await pool.query("SELECT id FROM services WHERE is_visible ORDER BY id LIMIT 1");
    let historicalId: number;
    if (legacy) {
      const historicalBooking = await post(legacy.base, "/api/appointments", {
        barberId: previousBarber.id, serviceId: previousService.id, startTime: startTime(30),
        customerName: "Local Pre-Migration Fixture", customerPhone: "+351910000023", whatsappOptIn: true,
      });
      assert.equal(historicalBooking.status, 201, await historicalBooking.clone().text());
      historicalId = (await historicalBooking.json()).id;
    } else {
      const historic = (await pool.query(
        "INSERT INTO appointments(location_id,barber_id,service_id,start_time,customer_name,customer_phone,cancel_token,whatsapp_opt_in) VALUES(1,$1,$2,$3,'Local Pre-Migration Fixture','+351910000023',$4,true) RETURNING id",
        [previousBarber.id,previousService.id,startTime(30),randomUUID()]
      )).rows[0];
      historicalId=historic.id;
      await pool.query("INSERT INTO appointment_notification_events(appointment_id,event_type,event_revision,event_key,appointment_start_time) VALUES($1,'appointment_confirmation',0,$2,$3)",[historicalId,"historical-fixture:"+historicalId,startTime(30)]);
    }
    await stopChild(off.child);

    const historicalEventColumns = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='appointment_notification_events' ORDER BY ordinal_position")).rows.map(row => row.column_name);
    const historicalState = async () => (await pool.query(`
      SELECT
        (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.name) FROM schema_migrations m WHERE name < '0037') AS ledger,
        (SELECT md5(to_jsonb(a)::text) FROM appointments a WHERE id = $1) AS booking,
        (SELECT jsonb_agg(md5((SELECT jsonb_object_agg(k,v) FROM jsonb_each(to_jsonb(e)) AS j(k,v) WHERE k=ANY($2::text[]))::text) ORDER BY e.id)
          FROM appointment_notification_events e WHERE appointment_id = $1) AS events
    `, [historicalId, historicalEventColumns])).rows[0];
    const historicalBefore = await historicalState();
    assert.equal(historicalBefore.ledger.length, 12);
    assert.ok(historicalBefore.booking && historicalBefore.events?.length);

    await pool.query("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role");
    await pool.query("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role");
    const liveMigrations = path.join(temp,"production-15");
    await cp(migrations, liveMigrations, { recursive: true, filter: source => !source.endsWith(".sql") || productionMigrations.includes(path.basename(source)) });
    const recoveryStage = await runSchemaMigrations(pool, { environment: env, migrationsDirectory: liveMigrations });
    assert.deepEqual(recoveryStage.applied, recoveryMigrations);
    assert.equal(recoveryStage.alreadyApplied, 12);
    assert.deepEqual(await historicalState(), historicalBefore);
    const liveBefore = process.env.COMPATIBLE_BOOKING_ROLLBACK_WORKTREE
      ? await start("optional", process.env.COMPATIBLE_BOOKING_ROLLBACK_WORKTREE) : null;
    const ledgerBefore=(await pool.query("SELECT name,checksum FROM schema_migrations ORDER BY name")).rows;
    assert.equal(ledgerBefore.length,15);
    const amended=await runSchemaMigrations(pool,{environment:env});
    assert.deepEqual(amended.applied,pendingMigrations);
    assert.equal(amended.alreadyApplied,15);
    assert.deepEqual(await runSchemaMigrations(pool,{environment:env}),{applied:[],alreadyApplied:24});
    assert.deepEqual((await pool.query("SELECT name,checksum FROM schema_migrations ORDER BY name LIMIT 15")).rows,ledgerBefore);
    assert.deepEqual(await historicalState(),historicalBefore);
    if(liveBefore){
      assert.equal((await fetch(liveBefore.base+"/health")).status,200);
      assert.equal((await fetch(liveBefore.base+bookingRecoveryPaths.status)).status,200);
      assert.equal((await fetch(liveBefore.base+"/api/appointments/public?date="+startTime(30).slice(0,10),{headers:locationHeaders})).status,200);
      await stopChild(liveBefore.child);
    }
    const { rows: [emailIndex] } = await pool.query(`
      SELECT i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition
      FROM pg_index i
      WHERE i.indrelid = 'appointment_notification_events'::regclass
        AND i.indexrelid = 'appointment_notification_events_email_sending_idx'::regclass
    `);
    assert.ok(emailIndex?.indisvalid && emailIndex.indisready);
    assert.match(emailIndex.definition, /\(email_attempted_at, id\).*email_status.*sending.*email_provider_message_id IS NULL/);
    const acl = await pool.query(`
      SELECT c.relrowsecurity, r.rolname,
        has_table_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS access
      FROM pg_class c CROSS JOIN pg_roles r
      WHERE c.oid IN ('public_booking_attempts'::regclass, 'public_booking_maintenance'::regclass, 'public_booking_rollout'::regclass)
        AND r.rolname IN ('anon', 'authenticated', 'service_role')
    `);
    assert.equal(acl.rows.length, 9);
    assert.ok(acl.rows.every((row) => row.relrowsecurity && !row.access));
    const functionAcl = await pool.query(`
      SELECT has_function_privilege(rolname, 'guard_public_booking_writes()', 'EXECUTE') AS access
      FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
    `);
    assert.equal(functionAcl.rows.length, 3);
    assert.ok(functionAcl.rows.every((row) => !row.access));

    const first = await start("optional");
    await assert.rejects(start("required"), /Enable the database write fence/);
    const second = await start("optional");
    const { rows: barbers } = await pool.query("SELECT id FROM barbers WHERE is_visible ORDER BY id");
    const { rows: [service] } = await pool.query("SELECT id FROM services WHERE is_visible ORDER BY id");
    assert.ok(barbers.length >= 2);
    const { rows: [otherLocation] } = await pool.query(`
      INSERT INTO locations(name, slug, address, timezone, is_active, is_default)
      VALUES ('Separate test location', 'separate-test', 'Test address', 'Europe/Lisbon', true, false) RETURNING id
    `);

    const input = (weeks: number, barberId = barbers[0].id) => ({
      barberId, serviceId: service.id, startTime: startTime(weeks), whatsappOptIn: true,
      customerName: "Local Booking Recovery", customerPhone: "+351910000001", customerEmail: "booking-qa@example.test",
    });
    const headersFor = (token: string, location = 1) => ({ [bookingAttemptHeader]: token, "X-Location-Id": String(location) });
    const issue = async (server: string, booking: ReturnType<typeof input>) => {
      const { barberId, serviceId, startTime } = booking;
      const response = await post(server, bookingRecoveryPaths.attempt, { barberId, serviceId, startTime });
      assert.equal(response.status, 201, await response.clone().text());
      assert.equal(response.headers.get("cache-control"), "no-store");
      return (await response.json()).token as string;
    };
    const confirm = (server: string, token: string, booking: ReturnType<typeof input>) =>
      post(server, bookingRecoveryPaths.confirm, booking, headersFor(token));
    const status = (server: string, token: string, location?: number) =>
      fetch(server + bookingRecoveryPaths.result, { headers: headersFor(token, location) });
    const counts = async (stamp: string) => {
      const { rows: [row] } = await pool.query(`
        SELECT count(DISTINCT a.id)::integer AS bookings, count(e.id)::integer AS confirmations,
          count(e.whatsapp_attempted_at)::integer AS whatsapp, count(e.email_attempted_at)::integer AS email
        FROM appointments a LEFT JOIN appointment_notification_events e
          ON a.id=e.appointment_id AND e.event_type='appointment_confirmation'
        WHERE a.start_time = $1::timestamp
      `, [stamp.slice(0, -1)]);
      return row;
    };
    const existing = (n: number) => ({ bookings: n, confirmations: n, whatsapp: 0, email: 0 });

    await t.test("lost 201 and forced termination after COMMIT preserve the original receipt across instances", async () => {
      const booking = input(0, 0);
      const token = await issue(first.base, booking);
      const submitting = await start("optional");
      let committedBody: unknown;
      const proxy = http.createServer((request, socket) => {
        const upstream = http.request(submitting.base + request.url, {
          agent: false,
          method: request.method, headers: { ...request.headers, host: new URL(submitting.base).host },
        }, (response) => {
          const statusCode = response.statusCode;
          let body = "";
          response.setEncoding("utf8").on("data", (chunk) => { body += chunk; });
          response.on("end", () => { committedBody = { statusCode, body: JSON.parse(body) }; socket.destroy(); });
        });
        upstream.once("error", () => socket.destroy());
        request.pipe(upstream);
      }).listen(0, "127.0.0.1");
      await once(proxy, "listening");
      try {
        const base = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
        await assert.rejects(confirm(base, token, booking), /fetch failed/);
      } finally {
        await new Promise<void>((resolve) => proxy.close(() => resolve()));
      }
      assert.equal((committedBody as { statusCode: number } | undefined)?.statusCode, 201, JSON.stringify(committedBody));
      committedBody = (committedBody as { body: unknown }).body;
      await stopChild(submitting.child);
      const recovered = await status(first.base, token);
      assert.equal(recovered.status, 200);
      assert.deepEqual(await recovered.json(), committedBody);
      assert.deepEqual(await (await confirm(first.base, token, booking)).json(), committedBody);
      assert.equal((await confirm(first.base, token, { ...booking, customerName: "Changed input" })).status, 409);
      assert.equal((await status(first.base, token, otherLocation.id)).status, 404);
      assert.equal((await status(first.base, "a".repeat(43))).status, 404);
      assert.equal((await fetch(first.base + bookingRecoveryPaths.result + "?phone=ignored")).status, 404);
      await pool.query("UPDATE public_booking_attempts SET admit_until = now() - interval '1 minute'");
      assert.deepEqual(await (await status(first.base, token)).json(), committedBody);
      assert.deepEqual(await (await confirm(first.base, token, booking)).json(), committedBody);
      assert.deepEqual(await counts(booking.startTime), existing(1));
      t.diagnostic("201 descartado e processo terminado à força após COMMIT. Recibo reproduzido noutra instância. Uma marcação, um evento de confirmação e zero tentativas externas.");
      const { rows: [secrets] } = await pool.query("SELECT to_jsonb(a)::text AS row FROM public_booking_attempts a");
      assert.ok(!secrets.row.includes(token) && !secrets.row.includes(booking.customerEmail)
        && !secrets.row.includes(booking.customerPhone) && !secrets.row.includes(booking.customerName));
      assert.ok(!JSON.stringify(committedBody).includes("cancelToken"));
      assert.ok(!first.output().includes(token) && !submitting.output().includes(token));
    });

    await t.test("same Any Barber attempt and different attempts competing for the last slot", async () => {
      const any = input(1, 0);
      const token = await issue(first.base, any);
      const results = await Promise.all([confirm(first.base, token, any), confirm(second.base, token, any)]);
      assert.deepEqual(results.map((result) => result.status), [201, 201]);
      assert.deepEqual(await results[0].json(), await results[1].json());
      assert.deepEqual(await counts(any.startTime), existing(1));
      const specific = input(2);
      const [a, b] = await Promise.all([issue(first.base, specific), issue(second.base, specific)]);
      const distinct = await Promise.all([confirm(first.base, a, specific), confirm(second.base, b, specific)]);
      assert.deepEqual(distinct.map((result) => result.status).sort(), [201, 409]);
      assert.deepEqual(await counts(specific.startTime), existing(1));
    });

    // Hold an INSERT in PostgreSQL so the interruption is reproducible and is
    // proven to happen before the transaction can reach COMMIT.
    await pool.query(`
      CREATE FUNCTION hold_booking_for_recovery_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock(9223372036850::bigint); RETURN NEW; END $$;
      CREATE TRIGGER hold_booking_for_recovery_test AFTER INSERT ON appointments
      FOR EACH ROW EXECUTE FUNCTION hold_booking_for_recovery_test()
    `);
    const holdBooking = async () => {
      const connection = await pool.connect();
      await connection.query("SELECT pg_advisory_lock(9223372036850::bigint)");
      return async () => {
        await connection.query("SELECT pg_advisory_unlock(9223372036850::bigint)");
        connection.release();
      };
    };
    const waitForInsert = () => until(async () => (await pool.query(
      "SELECT count(*)::integer AS count FROM pg_locks WHERE locktype='advisory' AND classid=2147 AND NOT granted",
    )).rows[0].count > 0, () => "No INSERT blocked before COMMIT");

    await t.test("hard process death before COMMIT leaves pending and allows one exact retry", async () => {
      const interrupted = input(3);
      const token = await issue(first.base, interrupted);
      const release = await holdBooking();
      let write: Promise<Response | Error> | undefined;
      try {
        write = confirm(second.base, token, interrupted).catch((error: Error) => error);
        await waitForInsert();
        assert.deepEqual(await (await status(first.base, token)).json(), { state: "pending" });
        assert.deepEqual(await counts(interrupted.startTime), existing(0));
        await stopChild(second.child);
        assert.ok(await write instanceof Error);
        await assert.rejects(status(second.base, token));
      } finally {
        await release();
      }
      assert.deepEqual(await (await status(first.base, token)).json(), { state: "pending" });
      assert.equal((await confirm(first.base, token, interrupted)).status, 201);
      assert.deepEqual(await counts(interrupted.startTime), existing(1));
    });

    await t.test("SIGTERM drains an HTTP booking before exiting", async () => {
      const draining = await start("optional");
      const booking = input(4);
      const token = await issue(draining.base, booking);
      const key = createHash("sha256").update(token).digest("hex");
      await pool.query("UPDATE public_booking_attempts SET admit_until = now() + interval '2 seconds' WHERE token_hash = $1", [key]);
      const release = await holdBooking();
      const write = confirm(draining.base, token, booking).catch((error: Error) => error);
      const exited = once(draining.child, "exit");
      try {
        await waitForInsert();
        await until(async () => (await pool.query(
          "SELECT admit_until <= clock_timestamp() AS elapsed FROM public_booking_attempts WHERE token_hash = $1", [key],
        )).rows[0].elapsed, () => "Admission deadline not reached");
        assert.deepEqual(await (await status(first.base, token)).json(), { state: "pending" });
        if (process.platform === "win32") draining.child.send("terminate");
        else draining.child.kill("SIGTERM");
        await until(() => draining.output().includes("draining HTTP and workers"), draining.output);
        const healthDuringDrain = await fetch(draining.base + "/health", { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
        assert.ok(!healthDuringDrain || healthDuringDrain.status === 503);
      } finally {
        await release();
      }
      const result = await write;
      assert.ok(result instanceof Response);
      assert.equal(result.status, 201, await result.clone().text());
      assert.equal((await exited)[0], 0, draining.output());
      assert.deepEqual(await (await status(first.base, token)).json(), await result.json());
      assert.deepEqual(await counts(booking.startTime), existing(1));
    });
    await t.test("the shutdown deadline rolls back a blocked HTTP booking and leaves it recoverable", async () => {
      const shuttingDown = await start("optional", process.cwd(), "1000");
      const booking = input(10);
      const token = await issue(shuttingDown.base, booking);
      const release = await holdBooking();
      const write = confirm(shuttingDown.base, token, booking).catch((error: Error) => error);
      const exited = once(shuttingDown.child, "exit");
      try {
        await waitForInsert();
        if (process.platform === "win32") shuttingDown.child.send("terminate");
        else shuttingDown.child.kill("SIGTERM");
        assert.equal((await exited)[0], 1, shuttingDown.output());
        assert.ok(shuttingDown.output().includes("shutdown deadline exceeded"));
        assert.ok(await write instanceof Error);
      } finally {
        await release();
      }
      assert.deepEqual(await counts(booking.startTime), existing(0));
      assert.deepEqual(await (await status(first.base, token)).json(), { state: "pending" });
      assert.equal((await confirm(first.base, token, booking)).status, 201);
      assert.deepEqual(await counts(booking.startTime), existing(1));
    });
    await pool.query("DROP TRIGGER hold_booking_for_recovery_test ON appointments; DROP FUNCTION hold_booking_for_recovery_test()");

    await t.test("database cutover fences a running legacy process and survives rollback to a compatible optional artifact", async () => {
      const booking = input(5);
      const previousBrowser = await post(first.base, "/api/appointments", input(6));
      assert.equal(previousBrowser.status, 201, await previousBrowser.clone().text());
      const previousAppointment = await previousBrowser.json();
      if (legacy) {
        assert.equal((await fetch(legacy.base + bookingRecoveryPaths.status)).status, 404);
        assert.equal((await post(legacy.base, "/api/appointments", input(9))).status, 201);
        assert.deepEqual(await counts(input(9).startTime), existing(1));
      }
      const token = await issue(first.base, booking);
      const laterBooking = input(16);
      const pendingToken = await issue(first.base, laterBooking);
      const login = await post(first.base, "/api/admin/login", { username: "admin", password: env.ADMIN_INITIAL_PASSWORD });
      assert.equal(login.status, 200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      assert.ok(cookie);
      const update = (server: string, body: object, auth?: string) => fetch(server + bookingRecoveryPaths.maintenance, {
        method: "PUT",
        headers: { ...locationHeaders, "Content-Type": "application/json", ...(auth ? { Cookie: auth } : {}) },
        body: JSON.stringify(body),
      });
      function makeSchedule(stamp: number) { return {
        action: "schedule", revision: 0, warnAt: new Date(stamp + 800).toISOString(),
        stopAdmissionAt: new Date(stamp + 2600).toISOString(), closeAt: new Date(stamp + 5500).toISOString(),
        message: "Atualização planeada na localização de teste.",
      }; }
      assert.equal((await update(first.base, makeSchedule(Date.now()), cookie)).status, 409);
      await pool.query("UPDATE public_booking_rollout SET enforced_at=clock_timestamp() WHERE singleton AND enforced_at IS NULL");
      // Simulate pre-existing table grants. A SQL role that can write the old
      // table must still be unable to mark itself as a trusted runtime writer.
      await pool.query(`
        CREATE ROLE legacy_booking_grants NOLOGIN;
        ALTER ROLE service_role BYPASSRLS;
        GRANT legacy_booking_grants TO anon, authenticated, service_role;
        GRANT SELECT, INSERT, UPDATE ON appointments TO legacy_booking_grants;
        GRANT SELECT ON public_booking_rollout TO legacy_booking_grants;
      `);
      const untrusted = await pool.connect();
      try {
        for (const role of ["anon", "authenticated", "service_role"]) {
          await untrusted.query("BEGIN");
          try {
            await untrusted.query(`SET LOCAL ROLE ${role}`);
            await untrusted.query("SELECT set_config('barberbookings.appointment_write', 'admin', true)");
            await assert.rejects(untrusted.query(`
              INSERT INTO appointments (id, location_id, barber_id, service_id, start_time, customer_name, customer_phone, cancel_token)
              VALUES (900001, 1, $1, $2, $3::timestamp, 'SQL test', '', 'local-sql-test')
            `, [barbers[0].id, service.id, input(18).startTime.slice(0, -1)]), (err: any) => ["23P01", "42501"].includes(err.code));
          } finally {
            await untrusted.query("ROLLBACK");
          }
          await untrusted.query("BEGIN");
          try {
            await untrusted.query(`SET LOCAL ROLE ${role}`);
            await untrusted.query("SELECT set_config('barberbookings.appointment_write', 'public-reschedule', true)");
            await assert.rejects(untrusted.query("UPDATE appointments SET start_time=$1::timestamp WHERE id=$2",
              [input(18).startTime.slice(0, -1), previousAppointment.id]), (err: any) => ["23P01", "42501"].includes(err.code));
          } finally {
            await untrusted.query("ROLLBACK");
          }
        }
      } finally {
        untrusted.release();
        await pool.query("DROP OWNED BY legacy_booking_grants; DROP ROLE legacy_booking_grants");
      }
      assert.equal((await post(first.base, "/api/appointments", input(7))).status, 428);
      assert.deepEqual(await counts(input(7).startTime), existing(0));
      await assert.rejects(start("off"), /The database requires booking recovery/);
      const required = await start("required");
      const schedule = makeSchedule(Date.now());
      assert.equal((await update(required.base, schedule)).status, 401);
      const scheduled = await update(required.base, schedule, cookie);
      assert.equal(scheduled.status, 200, await scheduled.text());
      const fetchPolicy = async (locationId: number, server = required.base) => (await fetch(server + bookingRecoveryPaths.status,
        { headers: { "X-Location-Id": String(locationId) } })).json();
      await until(async () => (await fetchPolicy(1)).phase === "warning", () => "Warning did not start");
      assert.equal((await fetchPolicy(otherLocation.id)).phase, "open");

      // Start issuance during the warning and hold its issuer lock until the
      // database clock crosses the boundary. It must not mint a late reference.
      const issuer = (await pool.query("SELECT issuer_hash FROM public_booking_attempts LIMIT 1")).rows[0].issuer_hash;
      const issuerLock = await pool.connect();
      const { barberId, serviceId, startTime } = input(8);
      let queuedIssue: Promise<Response>;
      try {
        await issuerLock.query("SELECT pg_advisory_lock(37702, hashtext($1))", [issuer]);
        queuedIssue = post(required.base, bookingRecoveryPaths.attempt, { barberId, serviceId, startTime });
        await until(async () => (await pool.query("SELECT count(*)::int AS count FROM pg_locks WHERE classid=37702 AND NOT granted")).rows[0].count > 0,
          () => "The concurrent issuance did not reach the lock");
        await until(async () => (await fetchPolicy(1)).phase === "draining", () => "Suspension did not start");
      } finally {
        await issuerLock.query("SELECT pg_advisory_unlock(37702, hashtext($1))", [issuer]);
        issuerLock.release();
      }
      assert.equal((await queuedIssue).status, 503);
      assert.equal((await post(required.base, bookingRecoveryPaths.attempt, { barberId, serviceId, startTime })).status, 503);
      const admitted = await confirm(required.base, token, booking);
      assert.equal(admitted.status, 201, await admitted.clone().text());
      const closeLock = await pool.connect();
      let queuedConfirmation: Promise<Response>;
      try {
        await closeLock.query("SELECT pg_advisory_lock(37701, 1)");
        queuedConfirmation = confirm(required.base, pendingToken, laterBooking);
        await until(async () => (await pool.query("SELECT count(*)::int AS count FROM pg_locks WHERE classid=37701 AND NOT granted")).rows[0].count > 0,
          () => "The concurrent confirmation did not reach the lock");
        await until(async () => (await fetchPolicy(1)).phase === "closed", () => "Closing did not start");
      } finally {
        await closeLock.query("SELECT pg_advisory_unlock(37701, 1)");
        closeLock.release();
      }
      assert.equal((await queuedConfirmation).status, 503);
      const receipt = await admitted.json();
      assert.deepEqual(await (await status(required.base, token)).json(), receipt);
      assert.deepEqual(await (await status(required.base, pendingToken)).json(), { state: "pending" });
      const managementToken = previousAppointment.cancelToken;
      if (legacy) {
        assert.equal((await confirm(legacy.base, token, booking)).status, 404);
        const oldWrite = await post(legacy.base, "/api/appointments", input(7));
        assert.equal(oldWrite.status, 409, await oldWrite.clone().text());
        const oldReschedule = await post(legacy.base, "/api/appointments/reschedule/" + managementToken, { startTime: input(7).startTime });
        assert.equal(oldReschedule.status, 409, await oldReschedule.clone().text());
        assert.ok(!legacy.output().includes(input(7).customerEmail));
        assert.deepEqual(await counts(input(7).startTime), existing(0));
      }
      assert.equal((await fetch(required.base + "/api/appointments/token/" + managementToken)).status, 200);
      assert.equal((await post(required.base, "/api/appointments", { ...input(7), appointmentWrite: "admin" }, {
        ...locationHeaders, "X-Booking-Write": "admin",
      })).status, 428);
      assert.equal((await post(required.base, "/api/appointments/reschedule/" + managementToken, {
        startTime: input(7).startTime,
      })).status, 503);
      const adminBooking = input(17);
      const manualInput = {
        barberId: adminBooking.barberId, serviceId: adminBooking.serviceId, startTime: adminBooking.startTime,
        name: adminBooking.customerName, phone: adminBooking.customerPhone, isManualBooking: true,
      };
      const adminHeaders = { ...locationHeaders, Cookie: cookie };
      assert.equal((await post(required.base, "/api/appointments/block", manualInput)).status, 401);
      const adminCreated = await post(required.base, "/api/appointments/block", manualInput, adminHeaders);
      assert.equal(adminCreated.status, 201, await adminCreated.clone().text());
      const { rows: [manual] } = await pool.query("SELECT id, cancel_token FROM appointments WHERE start_time=$1::timestamp",
        [adminBooking.startTime.slice(0, -1)]);
      assert.ok(manual);
      const adminEdit = await fetch(required.base + "/api/appointments/" + manual.id, {
        method: "PATCH", headers: { ...adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ startTime: input(19).startTime }),
      });
      assert.equal(adminEdit.status, 200, await adminEdit.clone().text());
      assert.equal(new Date((await adminEdit.json()).startTime).toISOString(), input(19).startTime);
      const recurring = await post(required.base, "/api/appointments/block", {
        ...manualInput, startTime: input(24).startTime, isRecurring: true, recurringWeeks: 1, recurringMonths: 1,
      }, adminHeaders);
      assert.equal(recurring.status, 201, await recurring.clone().text());
      const { rows: [series] } = await pool.query(`
        SELECT count(*)::int AS appointments, count(DISTINCT series_id)::int AS series
        FROM appointments WHERE series_id IS NOT NULL
      `);
      assert.ok(series.appointments > 1);
      assert.equal(series.series, 1);
      assert.equal((await pool.query("SELECT count(*)::int AS count FROM appointment_notification_events WHERE event_type='appointment_recurring_confirmation'")).rows[0].count, 1);
      assert.equal((await post(required.base, "/api/appointments/cancel/" + managementToken, {})).status, 200);
      const restore = await fetch(required.base + "/api/appointments/" + previousAppointment.id + "/status", {
        method: "PATCH", headers: { ...adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "booked", expectedStatus: "cancelled" }),
      });
      assert.equal(restore.status, 200, await restore.clone().text());
      const payload = JSON.stringify({ object: "whatsapp_business_account", entry: [{
        id: env.META_WHATSAPP_WABA_ID, changes: [{ field: "messages", value: {
          metadata: { phone_number_id: env.META_WHATSAPP_PHONE_NUMBER_ID },
          statuses: [{ id: "wamid.booking-maintenance.local-test", status: "sent", timestamp: "1893456000" }],
        } }],
      }] });
      const signature = createHmac("sha256", env.META_WHATSAPP_APP_SECRET).update(payload).digest("hex");
      const webhook = await fetch(required.base + "/api/webhooks/whatsapp/meta", {
        method: "POST", body: payload,
        headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + signature },
      });
      assert.equal(webhook.status, 200, await webhook.clone().text());
      assert.equal((await pool.query("SELECT count(*)::int AS count FROM meta_webhook_receipts WHERE provider_message_id = $1",
        ["wamid.booking-maintenance.local-test"])).rows[0].count, 1);

      await stopChild(required.child);
      const rollback = await start("optional",process.env.COMPATIBLE_BOOKING_ROLLBACK_WORKTREE ?? process.cwd());
      assert.equal((await fetchPolicy(1, rollback.base)).mode, "required");
      assert.equal((await fetchPolicy(1, rollback.base)).phase, "closed");
      assert.equal((await post(rollback.base, "/api/appointments", input(7))).status, 428);
      assert.deepEqual(await (await status(rollback.base, token)).json(), receipt);
      assert.deepEqual(await (await status(rollback.base, pendingToken)).json(), { state: "pending" });
      assert.equal((await update(rollback.base, { action: "reopen", revision: 0 }, cookie)).status, 409);
      assert.equal((await update(rollback.base, { action: "reopen", revision: 1 }, cookie)).status, 200);
      assert.equal((await fetchPolicy(1, rollback.base)).phase, "open");
      const move = await post(rollback.base, "/api/appointments/reschedule/" + manual.cancel_token, {
        startTime: input(20).startTime,
      });
      assert.equal(move.status, 200, await move.clone().text());
      assert.ok((await move.json()).notificationEventId);
      assert.equal((await confirm(rollback.base, pendingToken, laterBooking)).status, 201);
      assert.deepEqual(await counts(laterBooking.startTime), existing(1));
      assert.equal((await pool.query("SELECT count(*)::integer AS count FROM audit_logs WHERE action LIKE 'public_booking_maintenance.%'")).rows[0].count, 2);
    });

    await t.test("desktop and mobile recover the original receipt after losing the response and reloading",
      { skip: process.env.RUN_BOOKING_BROWSER_TEST !== "true" }, async () => {
        const { chromium } = await import("@playwright/test");
        const browser = await chromium.launch();
        try {
          for (const [width, week] of [[1440, 11], [390, 12], [320, 41]]) {
            const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: "Europe/Lisbon" });
            try {
              const page = await context.newPage();
              const booking = input(week);
              const notice = page.getByText("A sua marcação está garantida. Se precisar de ajuda, contacte a barbearia.", { exact: true });
              const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon",
                year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(booking.startTime));
              const localTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon",
                hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(booking.startTime));
              let writes = 0;
              let committedId: number | undefined;
              await page.route("**" + bookingRecoveryPaths.confirm, async (route) => {
                writes++;
                const upstream = await route.fetch();
                committedId = (await upstream.json()).receipt?.id;
                await route.abort("connectionreset");
              });
              const loseLookup = (route: import("@playwright/test").Route) => route.abort("internetdisconnected");
              await page.route("**" + bookingRecoveryPaths.result, loseLookup);
              await page.goto(first.base + "/book?barberId=" + booking.barberId + "&serviceId=" + booking.serviceId +
                "&date=" + localDate + "&time=" + localTime);
              await page.getByPlaceholder("O seu nome").fill(booking.customerName);
              await page.getByPlaceholder("912 345 678").fill("912345678");
              await page.getByPlaceholder("exemplo@email.com").fill(booking.customerEmail);
              if (width === 1440) {
                let legacyWrites = 0;
                await page.route("**/api/appointments", async (route) => {
                  if (route.request().method() === "POST") legacyWrites++;
                  await route.continue();
                });
                const legacyResponse = (route: import("@playwright/test").Route) => route.fulfill({ status: 404 });
                await page.route("**" + bookingRecoveryPaths.status, legacyResponse);
                await page.getByRole("button", { name: "Confirmar", exact: true }).click();
                await page.getByText("Não foi possível iniciar a marcação. Verifique a ligação e tente novamente.", { exact: true }).waitFor();
                assert.equal(legacyWrites, 0);
                assert.equal(writes, 0);
                assert.equal(await page.getByPlaceholder("O seu nome").inputValue(), booking.customerName);
                await page.unroute("**" + bookingRecoveryPaths.status, legacyResponse);
              }
              await page.getByRole("button", { name: "Confirmar", exact: true }).click();
              await page.getByRole("heading", { name: "A verificar a sua marcação" }).waitFor();
              await page.getByText("Ainda não foi possível verificar.", { exact: false }).waitFor();
              assert.ok(committedId);
              assert.equal(await notice.count(), 0);
              await page.unroute("**" + bookingRecoveryPaths.result, loseLookup);
              await page.reload();
              await page.getByRole("heading", { name: "Marcação confirmada!", exact: true }).waitFor();
              await notice.waitFor();
              assert.ok(await page.getByText("Referência da marcação " + committedId).isVisible());
              assert.ok(await page.getByText("Estabelecimento", {exact:true}).isVisible());
              assert.ok(await page.getByText("Serviço", {exact:true}).isVisible());
              assert.ok(await page.getByText("Barbeiro", {exact:true}).isVisible());
              assert.ok(await page.getByText("Preço", {exact:true}).isVisible());
              assert.equal(writes, 1);
              assert.deepEqual(await counts(booking.startTime), existing(1));
              assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            } finally {
              await context.close();
            }
          }
        } finally {
          await browser.close();
        }
      });

    await t.test("a Story link stops offering slots during maintenance and resumes without a duplicate",
      { skip: process.env.RUN_BOOKING_BROWSER_TEST !== "true" }, async () => {
      const { chromium, expect } = await import("@playwright/test");
      const browser = await chromium.launch();
      const customer = await browser.newContext({ viewport: { width: 390, height: 900 }, timezoneId: "Europe/Lisbon" });
      const page = await customer.newPage();
      const message = "Janela de manutenção do Story local.";
      const login = await post(first.base, "/api/admin/login", { username: "admin", password: env.ADMIN_INITIAL_PASSWORD });
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      assert.equal(login.status, 200);
      assert.ok(cookie);
      async function change(body: object) {
        return fetch(first.base + bookingRecoveryPaths.maintenance, {
          method: "PUT", headers: { ...locationHeaders, "Content-Type": "application/json", Cookie: cookie! }, body: JSON.stringify(body),
        });
      }
      try {
        await page.goto(resolvePublicBookingUrl(first.base));
        await expect(page.getByRole("heading", { name: "Selecione o barbeiro" })).toBeVisible();
        await page.getByText("Sem preferência", { exact: true }).click();
        await page.getByRole("button", { name: "Seguinte", exact: true }).click();
        const { rows: [serviceName] } = await pool.query("SELECT name FROM services WHERE id = $1", [service.id]);
        await page.getByText(serviceName.name, { exact: true }).first().click();
        await page.getByRole("button", { name: "Seguinte", exact: true }).click();
        const availableSlots = page.getByRole("button", { name: /^\d{2}h\d{2}$/ }).and(page.locator(":enabled"));
        const slot = availableSlots.first();
        await expect(slot).toBeVisible();
        await slot.click();
        const booking = input(21, 0);
        const token = await issue(first.base, booking);
        const before = await (await fetch(first.base + bookingRecoveryPaths.maintenance, { headers: { ...locationHeaders, Cookie: cookie } })).json();
        const edge = Date.now();
        const scheduled = await change({ action: "schedule", revision: before.revision, message,
          warnAt: new Date(edge + 300).toISOString(), stopAdmissionAt: new Date(edge + 650).toISOString(), closeAt: new Date(edge + 1000).toISOString() });
        assert.equal(scheduled.status, 200, await scheduled.clone().text());
        await expect(page.getByRole("heading", { name: "Marcações online temporariamente indisponíveis" })).toBeVisible({ timeout: 22_000 });
        await expect(page.getByText(message, { exact: true })).toBeVisible();
        await expect(slot).toHaveCount(0);
        const closed = await post(first.base, bookingRecoveryPaths.attempt, {
          barberId: booking.barberId, serviceId: booking.serviceId, startTime: booking.startTime,
        });
        assert.equal(closed.status, 503);
        await until(async () => (await (await fetch(first.base + bookingRecoveryPaths.status, { headers: locationHeaders })).json()).phase === "closed",
          () => "Maintenance did not fully close");
        assert.equal((await confirm(first.base, token, booking)).status, 503);
        assert.deepEqual(await counts(booking.startTime), existing(0));
        const reopened = await change({ action: "reopen", revision: before.revision + 1 });
        assert.equal(reopened.status, 200, await reopened.clone().text());
        await expect(slot).toBeVisible({ timeout: 22_000 });
        const response = await confirm(first.base, token, booking);
        assert.equal(response.status, 201, await response.clone().text());
        assert.deepEqual(await (await confirm(first.base, token, booking)).json(), await response.json());
        assert.deepEqual(await counts(booking.startTime), existing(1));
      } finally {
        await customer.close();
        await browser.close();
      }
    });

    await t.test("process death before and after the provider boundary preserves an unknown email without retry", async () => {
      const bookingIds: number[] = [];
      for (const [phase, week] of [["before", 22], ["after", 23]] as const) {
        const booking = { ...input(week), customerName: "Email interrupted QA " + phase };
        const token = await issue(first.base, booking);
        const response = await confirm(first.base, token, booking);
        assert.equal(response.status, 201, await response.clone().text());
        const receipt = (await response.json()).receipt;
        bookingIds.push(receipt.id);
        const { rows: [event] } = await pool.query("SELECT id FROM appointment_notification_events WHERE appointment_id=$1", [receipt.id]);
        const shim = `
          import { defaultDependencies, processAppointmentNotification } from "./server/appointment-notifications.ts";
          const storage = defaultDependencies.storage;
          const mark = storage.claimAppointmentNotificationEmailAttempt.bind(storage);
          const wait = () => new Promise(() => setInterval(() => {}, 1000));
          if (process.env.QA_EMAIL_PHASE === "before") {
            storage.claimAppointmentNotificationEmailAttempt = async (id) => {
              const claim = await mark(id);
              console.log("attempt-marker-persisted");
              await wait();
              return claim;
            };
          }
          await processAppointmentNotification(Number(process.env.QA_EVENT_ID), {
            ...defaultDependencies, processingEnabled: true, whatsappEnabled: true,
            sendWhatsApp: async () => ({ outcome: "failed", provider: "meta", templateName: "fake",
              providerMessageId: null, providerStatus: "META_ERROR_131026", responseStatus: 400, errorCode: "META_ERROR_131026" }),
            sendConfirmationEmail: async () => {
              console.log("fake-provider-accepted");
              await wait();
            },
          });
        `;
        const child = trackChild(spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", shim], {
          env: { ...env, QA_EMAIL_PHASE: phase, QA_EVENT_ID: String(event.id) },
          stdio: ["ignore", "pipe", "pipe"],
        }));
        let output = "";
        child.stdout.on("data", (chunk) => { output += chunk; });
        child.stderr.on("data", (chunk) => { output += chunk; });
        try {
          const marker = phase === "before" ? "attempt-marker-persisted" : "fake-provider-accepted";
          await until(() => output.includes(marker) || child.exitCode !== null, () => output);
          assert.ok(output.includes(marker), output);
        } finally {
          await stopChild(child);
        }
        assert.equal(output.includes("fake-provider-accepted"), phase === "after");
        const { rows: [sending] } = await pool.query("SELECT email_status, email_attempted_at FROM appointment_notification_events WHERE id=$1", [event.id]);
        assert.equal(sending.email_status, "sending");
        assert.ok(sending.email_attempted_at);
        await pool.query("UPDATE appointment_notification_events SET email_attempted_at=now()-interval '11 minutes', processing_completed_at=now() WHERE id=$1", [event.id]);
      }
      const recover = `
        import { defaultDependencies, processPendingAppointmentNotifications, processClaimedAppointmentNotification } from "./server/appointment-notifications.ts";
        import { pool } from "./server/db.ts";
        let providerCalls = 0;
        const simulate = async () => { providerCalls++; throw new Error("Unwanted second call"); };
        const dependencies = {
          ...defaultDependencies, processingEnabled: true,
          sendConfirmationEmail: simulate, sendWhatsApp: simulate,
        };
        let firstCheck = true;
        await processPendingAppointmentNotifications(dependencies, undefined, () => {
          const result = firstCheck;
          firstCheck = false;
          return result;
        });
        for (const id of JSON.parse(process.env.QA_APPOINTMENT_IDS)) {
          const { rows: [event] } = await pool.query("SELECT id FROM appointment_notification_events WHERE appointment_id=$1", [id]);
          const snapshot = await dependencies.storage.getAppointmentNotificationEvent(event.id);
          await processClaimedAppointmentNotification(snapshot, dependencies);
        }
        await pool.end();
        if (providerCalls !== 0) process.exitCode = 1;
      `;
      const worker = trackChild(spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", recover], {
        env: { ...env, QA_APPOINTMENT_IDS: JSON.stringify(bookingIds) }, stdio: "pipe",
      }));
      const [code] = await once(worker, "close");
      assert.equal(code, 0);
      const { rows: outcomes } = await pool.query(
        "SELECT email_status, email_attempted_at, email_provider_message_id FROM appointment_notification_events WHERE appointment_id=ANY($1::integer[])",
        [bookingIds],
      );
      assert.equal(outcomes.length, 2);
      assert.ok(outcomes.every((outcome) => outcome.email_status === "unknown" && outcome.email_attempted_at && !outcome.email_provider_message_id));
      const login = await post(first.base, "/api/admin/login", { username: "admin", password: env.ADMIN_INITIAL_PASSWORD });
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      assert.ok(cookie);
      const headers = { ...locationHeaders, Cookie: cookie };
      for (const id of bookingIds) {
        const result = await fetch(first.base + "/api/appointments/" + id + "/communication", { headers });
        assert.equal(result.status, 200, await result.clone().text());
        const [communication] = (await result.json()).current;
        const { kind, whatsapp, email, needsAttention } = communication;
        assert.deepEqual({ kind, whatsapp, email, needsAttention }, { kind: "confirmation", whatsapp: "failed", email: "unknown", needsAttention: true });
        assert.ok(communication.eventId > 0);
      }
      const alerts = await (await fetch(first.base + "/api/admin/appointment-communication/alerts", { headers })).json();
      for (const id of bookingIds) {
        assert.ok(alerts.some((alert: { appointmentId: number }) => alert.appointmentId === id));
      }
      if (process.env.RUN_BOOKING_BROWSER_TEST === "true") {
        const { chromium, expect } = await import("@playwright/test");
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
          await page.addInitScript(() => localStorage.setItem("barberbookings:location-id", "1"));
          await page.goto(first.base + "/admin");
          await page.getByPlaceholder("Introduza o email ou nome de utilizador").fill("admin");
          await page.locator('input[type="password"]').fill(env.ADMIN_INITIAL_PASSWORD);
          await page.getByRole("button", { name: "Entrar" }).click();
          const panel = page.getByRole("region", { name: "Comunicações a resolver" });
          await panel.getByRole("button", { name: /Ver marcações/ }).click();
          await expect(panel.getByText("Resultado do envio por confirmar.", { exact: false }).first()).toBeVisible();
          await panel.getByRole("button", { name: "Abrir detalhes de Email interrupted QA before" }).click();
          const detail = page.getByRole("dialog", { name: "Detalhes da marcação" });
          await detail.getByText("Ver canais e tentativas", { exact: true }).click();
          await expect(detail.getByText("Resultado do envio por confirmar", { exact: true })).toBeVisible();
          await expect(detail.getByText("Sem entrega confirmada. Verifique se o cliente foi informado.", { exact: true })).toBeVisible();
        } finally {
          await browser.close();
        }
      }
    });

    await t.test("stopping the outbox and reclaiming an active lease never repeat provider calls", async () => {
      const firstBooking = input(14);
      const nextBooking = input(15);
      for (const booking of [firstBooking, nextBooking]) {
        const token = await issue(first.base, booking);
        assert.equal((await confirm(first.base, token, booking)).status, 201);
      }
      const { rows: events } = await pool.query<{ id: number }>(`
        SELECT e.id FROM appointment_notification_events e JOIN appointments a ON a.id=e.appointment_id
        WHERE a.start_time IN ($1::timestamp, $2::timestamp) AND e.event_type='appointment_confirmation' ORDER BY e.id
      `, [firstBooking.startTime.slice(0, -1), nextBooking.startTime.slice(0, -1)]);
      assert.equal(events.length, 2);
      await pool.query("UPDATE appointment_notification_events SET processing_completed_at=now() WHERE id <> ALL($1::integer[])",
        [events.map((event) => event.id)]);
      const previousEnv = { ...process.env };
      Object.assign(process.env, env);
      const { pool: workerPool } = await import("../../server/db");
      try {
        const notifications = await import("../../server/appointment-notifications");
        let whatsapp = 0;
        let email = 0;
        let releaseEmail!: () => void;
        const awaitingProvider = new Promise<void>((resolve) => { releaseEmail = resolve; });
        const fakeProvider = async () => {
          email++;
          await awaitingProvider;
          return { sent: true, providerMessageId: "local-fake-email", errorCode: null };
        };
        const providers = {
          ...notifications.defaultDependencies,
          processingEnabled: true,
          whatsappEnabled: true,
          sendWhatsApp: async () => {
            whatsapp++;
            return { outcome: "failed" as const, provider: "meta" as const, templateName: "local-fake-template",
              providerMessageId: null, providerStatus: "META_ERROR_131026", responseStatus: 400, errorCode: "META_ERROR_131026" };
          },
          sendConfirmationEmail: fakeProvider,
        };
        const stop = notifications.startAppointmentNotificationWorker(30_000, providers, true);
        let stopped: Promise<void> | undefined;
        try {
          await until(() => email === 1, () => "Mock email was not called");
          stopped = stop();
          await pool.query("UPDATE appointment_notification_events SET processing_started_at=now()-interval '2 minutes' WHERE id = $1", [events[0].id]);
          let remaining = 1;
          await notifications.processPendingAppointmentNotifications(providers, undefined, () => remaining-- > 0);
          assert.deepEqual({ whatsapp, email }, { whatsapp: 1, email: 1 });
        } finally {
          releaseEmail();
          await (stopped ?? stop());
        }
        const { rows: eventual } = await pool.query(
          "SELECT email_status, whatsapp_attempted_at, email_attempted_at, processing_started_at FROM appointment_notification_events WHERE id = ANY($1::integer[]) ORDER BY id",
          [events.map((event) => event.id)],
        );
        assert.equal(eventual[0].email_status, "sent");
        assert.ok(eventual[0].whatsapp_attempted_at && eventual[0].email_attempted_at);
        assert.equal(eventual[1].processing_started_at, null, "stopped worker must leave the next event unclaimed");
      } finally {
        await workerPool.end();
        for (const key of Object.keys(env)) {
          if (previousEnv[key] === undefined) delete process.env[key];
          else process.env[key] = previousEnv[key];
        }
      }
    });

    await t.test("unconfirmed expiry, bounded cleanup and admissions rate limit use only attempt rows", async () => {
      const booking = input(13);
      const token = await issue(first.base, booking);
      const key = createHash("sha256").update(token).digest("hex");
      await pool.query("UPDATE public_booking_attempts SET admit_until = now() - interval '1 minute' WHERE token_hash = $1", [key]);
      assert.deepEqual(await (await status(first.base, token)).json(), { state: "expired" });
      assert.equal((await confirm(first.base, token, booking)).status, 410);
      await pool.query("UPDATE public_booking_attempts SET recover_until = now() - interval '30 seconds' WHERE token_hash = $1", [key]);
      assert.equal((await status(first.base, token)).status, 404);
      await issue(first.base, booking);
      assert.equal((await pool.query("SELECT count(*)::integer AS count FROM public_booking_attempts WHERE token_hash = $1", [key])).rows[0].count, 0);
      assert.deepEqual(await counts(booking.startTime), existing(0));
      const { barberId, serviceId, startTime } = booking;
      let capped = false;
      for (let i = 0; i <= 40; i++) {
        const attempt = await post(first.base, bookingRecoveryPaths.attempt, { barberId, serviceId, startTime });
        if (attempt.status === 429) { capped = true; break; }
        assert.equal(attempt.status, 201, await attempt.text());
      }
      assert.ok(capped);
      assert.equal((await post(first.base, bookingRecoveryPaths.attempt, { barberId, serviceId, startTime })).status, 429);
    });
  } finally {
    await Promise.all(Array.from(children, stopChild));
    await pool.end();
    if (started) await stopEmbeddedPostgres(postgres,path.join(temp,"pg"));
    await rm(temp, { recursive: true, force: true, maxRetries:8, retryDelay:200 });
  }
});
