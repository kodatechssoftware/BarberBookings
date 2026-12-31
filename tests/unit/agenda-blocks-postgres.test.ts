import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import test from "node:test";
import bcrypt from "bcryptjs";
import { exerciseAgendaMoves } from "../helpers/agenda-moves";
import { chromium } from "playwright";
import EmbeddedPostgres from "embedded-postgres";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import pg from "pg";
import { runDatabaseBootstrap } from "../../server/database-bootstrap";
import { createSpecialHours, changeSpecialHours, listSpecialHours } from "../../server/special-hours";
import { createAgendaBlock, getAgendaBusyPeriods, listAgendaBlocks, removeAgendaBlock, updateAgendaBlock } from "../../server/agenda-blocks";

test("calendar blocks preserve appointments and serialize closure, absence, and concurrent booking", { timeout: process.env.AGENDA_GESTURES ? 540_000 : 180_000 }, async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "agenda-blocks-pg-"));
  const listener = net.createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = (listener.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const instance = new EmbeddedPostgres({ databaseDir: path.join(temp, "pg"), port,
    user: "postgres", password: "calendar-blocks-test", persistent: false, onLog: () => undefined, onError: () => undefined });
  let pool: pg.Pool | undefined;
  let started = false;
  const previousMemory = process.env.USE_MEMORY_STORAGE;
  const previousSchema = process.env.DATABASE_SCHEMA;
  try {
    await instance.initialise();
    await instance.start();
    started = true;
    const dsn = `postgresql://postgres:calendar-blocks-test@127.0.0.1:${port}/postgres`;
    const bootstrap = new pg.Pool({ connectionString: dsn });
    await bootstrap.query("CREATE DATABASE agenda_blocks_test ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0");
    await bootstrap.end();
    const databaseUrl = dsn.replace(/postgres$/, "agenda_blocks_test");
    const environment = { ...process.env, TZ: "UTC", DATABASE_URL: databaseUrl, DATABASE_SCHEMA: "public",
      USE_MEMORY_STORAGE: "false", NODE_ENV: "test", APP_ENV: "development", MULTI_LOCATION_ENABLED: "true",
      MIGRATION_DEFAULT_LOCATION_NAME: "Loja A", MIGRATION_DEFAULT_LOCATION_ADDRESS: "Morada A",
      WHATSAPP_NOTIFICATIONS_ENABLED: "false", MESSAGING_PROVIDER: "none", RESEND_API_KEY: "", RESEND_FROM_EMAIL: "" };
    pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
    await pool.query("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role");
    await pool.query("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role");
    await runDatabaseBootstrap(pool, { environment });
    console.log("Local ledger", (await pool.query("SELECT count(*)::int n FROM schema_migrations")).rows[0].n);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM schema_migrations WHERE name LIKE '%agenda_blocks.sql'")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT has_table_privilege('anon','public.agenda_blocks','SELECT') AS exposed")).rows[0].exposed, false);

    process.env.USE_MEMORY_STORAGE = "false";
    process.env.DATABASE_SCHEMA = "public";
    const db = pool;
    const main = (await db.query("SELECT id FROM locations WHERE is_default")).rows[0].id;
    const other = (await db.query("INSERT INTO locations(name,slug,address,timezone,is_active,is_default) VALUES ('Loja B','loja-b','Morada B','Europe/Lisbon',true,false) RETURNING id")).rows[0].id;
    const professional = (await db.query("INSERT INTO barbers(name,specialty,is_visible) VALUES ('QA Professional','QA',true) RETURNING id")).rows[0].id;
    await db.query("INSERT INTO barber_locations(barber_id,location_id,is_active) VALUES ($1,$2,true),($1,$3,true)", [professional, main, other]);

    const booking = (locationId: number, when: string) => db.query(
      "INSERT INTO appointments(location_id,barber_id,start_time,duration_minutes,customer_name,customer_phone,cancel_token) VALUES ($1,$2,$3,30,'QA CLIENT','', $4) RETURNING id",
      [locationId, professional, when, randomUUID()],
    );
    const interval = (barberId: number | null, start: string, end: string) => ({
      barberId, startTime: start, endTime: end, reason: "QA block",
    });
    const first = await createAgendaBlock(db, main, interval(professional, "2031-02-10T09:00:00Z", "2031-02-12T10:00:00Z"));
    assert.equal((await db.query("SELECT count(*)::int n FROM appointments")).rows[0].n, 0);
    const busy = await getAgendaBusyPeriods(db, other, [professional], new Date("2031-02-11T00:00:00Z"), new Date("2031-02-12T00:00:00Z"));
    assert.equal(busy.length, 1);
    assert.equal(busy[0].duration, 2940);
    await assert.rejects(booking(other, "2031-02-11T12:00:00"), { code: "23P01", constraint: "agenda_block_appointment_conflict" });
    assert.equal((await listAgendaBlocks(db, other)).length, 0);
    const updated = await updateAgendaBlock(db, main, first.id, first.revision,
      interval(professional, "2031-02-10T09:00:00Z", "2031-02-11T10:00:00Z"));
    assert.equal(updated?.revision, 2);
    assert.equal(await removeAgendaBlock(db, main, first.id, first.revision), false);
    assert.equal(await removeAgendaBlock(db, main, first.id, updated!.revision), true);
    await booking(main, "2031-02-11T12:00:00");

    await assert.rejects(createAgendaBlock(db, main, interval(null, "2031-02-11T00:00:00Z", "2031-02-12T00:00:00Z")),
      { code: "23P01", constraint: "agenda_block_existing_appointments" });
    const closure = await createAgendaBlock(db, main, interval(null, "2031-02-13T00:00:00Z", "2031-02-14T00:00:00Z"));
    await assert.rejects(booking(main, "2031-02-13T12:00:00"), { code: "23P01", constraint: "agenda_block_appointment_conflict" });
    await booking(other, "2031-02-13T12:00:00");
    assert.equal(await removeAgendaBlock(db, main, closure.id, closure.revision), true);
    await booking(main, "2031-02-13T13:00:00");

    const concurrent = await Promise.allSettled([
      booking(main, "2031-02-15T10:00:00"),
      createAgendaBlock(db, main, interval(professional, "2031-02-15T09:00:00Z", "2031-02-15T12:00:00Z")),
    ]);
    assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(concurrent.filter((result) => result.status === "rejected").length, 1);
    assert.equal((await db.query("SELECT count(*)::int n FROM appointment_notification_events")).rows[0].n, 0);

    const specialDate = "2031-02-16";
    const shopHours = await createSpecialHours(db, main, { barberId: null, date: specialDate,
      periods: [{ startTime: "10:00", endTime: "16:00" }] });
    const professionalHours = await createSpecialHours(db, main, { barberId: professional, date: specialDate,
      periods: [{ startTime: "11:00", endTime: "14:00" }] });
    assert.ok(shopHours && professionalHours);
    assert.equal((await listSpecialHours(db, main, specialDate)).length, 2);
    assert.equal((await listSpecialHours(db, other, specialDate)).length, 0);
    assert.equal((await db.query("SELECT has_table_privilege('authenticated','public.agenda_special_hours','SELECT') AS exposed")).rows[0].exposed, false);
    await assert.rejects(booking(main, specialDate + "T10:30:00"), { code: "23P01", constraint: "agenda_special_hours_booking_conflict" });
    const sunday = (await booking(main, specialDate + "T11:00:00")).rows[0].id;
    await assert.rejects(changeSpecialHours(db, main, shopHours.id, shopHours.revision, null),
      { code: "23P01", constraint: "agenda_special_hours_existing" });
    await db.query("UPDATE appointments SET status='cancelled' WHERE id=$1", [sunday]);
    assert.ok(await changeSpecialHours(db, main, professionalHours.id, professionalHours.revision, null));
    assert.ok(await changeSpecialHours(db, main, shopHours.id, shopHours.revision, null));
    assert.equal((await listSpecialHours(db, main, specialDate)).length, 0);
    await assert.rejects(booking(main, specialDate + "T11:00:00"), { code: "23P01", constraint: "agenda_special_hours_booking_conflict" });


    // The parent of a separated booking temporarily spans its free interval.
    // The deferred database protections must evaluate only the final segment periods.
    const gapDay = "2031-02-19";
    const gapHours = await createSpecialHours(db, main, { barberId: null, date: gapDay,
      periods: [{ startTime: "09:00", endTime: "11:00" }, { startTime: "14:00", endTime: "17:00" }] });
    assert.ok(gapHours);
    const gapBlock = await createAgendaBlock(db, main, interval(professional, gapDay + "T12:00:00Z", gapDay + "T13:00:00Z"));
    const services = (await db.query("INSERT INTO services(name,description,price,duration,is_visible) VALUES('QA Primeiro','QA',1500,30,true),('QA Segundo','QA',2000,30,true) RETURNING id,name,price,duration")).rows;
    for (const service of services) {
      await db.query("INSERT INTO service_locations(service_id,location_id,is_active) VALUES($1,$2,true)", [service.id, main]);
      await db.query("INSERT INTO barber_services(barber_id,service_id,location_id) VALUES($1,$2,$3)", [professional, service.id, main]);
      await db.query("INSERT INTO beauty_separated_service_offers(location_id,service_id) VALUES($1,$2)", [main, service.id]);
    }
    await db.query("INSERT INTO business_feature_settings(feature_name,location_id,enabled) VALUES('multiServiceAppointments',$1,true) ON CONFLICT (feature_name,location_id) WHERE location_id IS NOT NULL DO UPDATE SET enabled=true", [main]);
    const previousSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = randomUUID();
    const oldDsn = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databaseUrl;
    const engine = await import("../../server/multi-service-appointment-engine");
    const appPool = (await import("../../server/db")).pool;
    try {
      const plan = await engine.createMultiServiceAppointmentWithPool(db, {
        locationId: main, startTime: gapDay + "T10:00:00Z", customerName: "QA Plano separado",
        customerPhone: "+447700900501", cancelToken: randomUUID(), services: services.map((service) => ({ serviceId: service.id, barberId: professional })),
        manualCommand: { key: randomUUID(), fingerprint: "a".repeat(64) },
      }, { masterEnabled: true, businessVertical: "beauty", termsSnapshot: services.map((service, index) => ({
        serviceId: service.id, barberId: professional, serviceName: service.name, priceCents: service.price,
        durationMinutes: service.duration, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, executionStage: index,
        startOffsetMinutes: index === 0 ? 0 : 300,
      })) });
      assert.equal(plan.segments.length, 2);
      assert.equal((await db.query("SELECT count(*)::int n FROM appointment_occupancy_periods WHERE appointment_id=$1", [plan.appointment.id])).rows[0].n, 2);
      assert.equal((await db.query("SELECT count(*)::int n FROM appointment_occupancy_periods WHERE appointment_id=$1 AND start_time < $2 AND end_time > $3", [plan.appointment.id, gapDay + "T13:00:00", gapDay + "T12:00:00"])).rows[0].n, 0);
      // A late conflict on the other service must invalidate the whole proposed move.
      const options = { masterEnabled: true, businessVertical: "beauty" as const, appointmentNotificationsEnabled: true };
      const replacement = (await db.query("INSERT INTO barbers(name,specialty,is_visible) VALUES('Sofia','Estética',true) RETURNING id")).rows[0].id;
      await db.query("INSERT INTO barber_locations(barber_id,location_id,is_active) VALUES ($1,$2,true)", [replacement,main]);
      await db.query("INSERT INTO barber_services(barber_id,service_id,location_id) VALUES($1,$2,$3)", [replacement,services[1].id,main]);
      const move = { appointmentId: plan.appointment.id, locationId: main, expectedRevision: 0, expectedEditRevision: 0,
        startTime: new Date(gapDay+"T09:30:00Z"), segmentBarberIds: [professional, replacement],
        reminderAvailableAt: new Date("2031-02-18T10:00:00Z") };
      // The available replacement can only perform the second service, even on a direct API write.
      await assert.rejects(engine.rescheduleMultiServiceAppointmentWithPool(db, {
        ...move, segmentBarberIds:[replacement,professional],
      }, options), engine.MultiServiceScopeError);
      const obstacle = await createAgendaBlock(db, main, interval(professional, gapDay+"T09:30:00Z", gapDay+"T10:00:00Z"));
      await assert.rejects(engine.rescheduleMultiServiceAppointmentWithPool(db,move,options), engine.MultiServiceConflictError);
      await removeAgendaBlock(db,main,obstacle.id,obstacle.revision);
      // Pending approval for the second professional also blocks the first one moving.
      const requests = await import("../../server/appointment-request-engine");
      const { listHiddenMovePeriods } = await import("../../server/agenda-blocks");
      const holdOptions = { ...options, appointmentNotificationsEnabled: false,
        responseTokenSecret:process.env.SESSION_SECRET, now: () => new Date("2031-02-18T08:00:00Z") };
      await db.query("INSERT INTO business_feature_settings(feature_name,location_id,enabled) VALUES('appointmentRequests',$1,true) ON CONFLICT (feature_name,location_id) WHERE location_id IS NOT NULL DO UPDATE SET enabled=true",[main]);
      await db.query("UPDATE locations SET request_hold_minutes=120, appointment_receipts_enabled=true WHERE id=$1",[main]);
      const hold = await requests.createAppointmentRequestWithPool(db, main, {
        customerName:"QA reserva", customerPhone:"+351910000040", whatsappOptIn:false, idempotencyKey:randomUUID(),
        startTime:new Date(gapDay+"T14:30:00Z"), executionMode:"sequential",
        services:[{serviceId:services[1].id,barberId:replacement}],
      }, holdOptions);
      assert.ok(hold.receipt);
      const hidden = () => listHiddenMovePeriods(db,main,[replacement],new Date(gapDay+"T00:00:00Z"),new Date(gapDay+"T23:59:59Z"));
      assert.deepEqual(await hidden(),[{barberId:replacement,startTime:gapDay+"T14:30:00.000Z",endTime:gapDay+"T15:00:00.000Z"}]);
      await assert.rejects(engine.rescheduleMultiServiceAppointmentWithPool(db,move,options), engine.MultiServiceConflictError);
      await requests.withdrawAppointmentRequestWithPool(db,hold.receipt.token,hold.request.revision,holdOptions);
      assert.deepEqual(await hidden(),[]);
      await db.query("UPDATE locations SET request_hold_minutes=NULL, appointment_receipts_enabled=false WHERE id=$1",[main]);
      console.log("PASS hidden approval hold blocks whole plan until withdrawal");
      const competing = await Promise.allSettled([1,2].map(() => engine.rescheduleMultiServiceAppointmentWithPool(db,move,options)));
      const winner = competing.find(result => result.status === "fulfilled");
      if (!winner || winner.status !== "fulfilled") throw (competing[0] as PromiseRejectedResult).reason;
      assert.equal(competing.filter(result => result.status === "rejected").length, 1);
      const moved = winner.value.segments;
      assert.equal(+moved[1].startTime - +moved[0].startTime, 300 * 60000);
      assert.deepEqual(moved.map(s => s.barberId), [professional,replacement]);
      assert.deepEqual(moved.map(s => s.servicePriceCentsSnapshot), [1500,2000]);
      const changed = await engine.rescheduleMultiServiceAppointmentWithPool(db, {
        ...move, expectedRevision: 1, expectedEditRevision: 1, segmentBarberIds: [professional,professional],
      }, options);
      assert.equal(changed.notificationRevision,2);
      const events = await db.query("SELECT event_type,event_revision FROM appointment_notification_events WHERE appointment_id=$1 ORDER BY id", [move.appointmentId]);
      assert.deepEqual(events.rows.map(r => [r.event_type,r.event_revision]), [
        ["appointment_rescheduled",1],["appointment_reminder_day_before",1],
        ["appointment_updated",2],["appointment_reminder_day_before",2],
      ]);
      console.log("PASS multi-professional separated plan, blocked sibling, stale write, reminder revisions");
      // Same-start, partial and consecutive retain the original professional of the other service.
      await db.query("INSERT INTO barber_services(barber_id,service_id,location_id) VALUES($1,$2,$3)", [replacement,services[0].id,main]);
      await db.query("INSERT INTO business_feature_settings(feature_name,location_id,enabled) VALUES('parallelServiceScheduling',$1,true) ON CONFLICT (feature_name,location_id) WHERE location_id IS NOT NULL DO UPDATE SET enabled=true",[main]);
      await db.query("UPDATE locations SET partial_service_overlap_enabled=true WHERE id=$1",[main]);
      await db.query("INSERT INTO parallel_service_compatibilities(location_id,first_service_id,second_service_id,allow_partial_overlap) VALUES($1,$2,$3,true)", [main,services[0].id,services[1].id]);
      for (const [mode,day] of [["parallel","2031-02-20"],["partial","2031-02-21"],["sequential","2031-02-25"]] as const) {
        const original = await engine.createMultiServiceAppointmentWithPool(db, {
          locationId:main, startTime:day+"T10:00:00Z", customerName:"QA "+mode,
          customerPhone:"+447700900501",cancelToken:randomUUID(),
          services:services.map((s,i)=>({serviceId:s.id,barberId:i?replacement:professional})),
          manualCommand:{key:randomUUID(),fingerprint:"a".repeat(64)},
        },{...options,termsSnapshot:services.map((s,i)=>({
          serviceId:s.id, serviceName:s.name, barberId:i?replacement:professional, priceCents:s.price,
          durationMinutes:i?30:60, bufferBeforeMinutes:i?0:15, bufferAfterMinutes:i?15:0,
          executionStage:mode==="sequential"?i:0,
          ...(mode==="partial"?{partialOverlap:true as const,startOffsetMinutes:i*45}:{}),
        }))});
        const data = {appointmentId:original.appointment.id, locationId:main, expectedRevision:0,expectedEditRevision:0,
          startTime:new Date(day+"T11:00:00Z"), segmentBarberIds:[replacement,professional]};
        if(mode!=="sequential") await assert.rejects(engine.rescheduleMultiServiceAppointmentWithPool(db,{
          ...data,segmentBarberIds:[professional,professional],
        },options));
        const result = await engine.rescheduleMultiServiceAppointmentWithPool(db,data,options);
        assert.equal(result.segments[0].barberId,replacement);
        assert.equal(result.segments[0].bufferBeforeMinutesSnapshot,15);
        assert.equal(result.segments[1].bufferAfterMinutesSnapshot,15);
        assert.equal(+result.segments[1].startTime - +result.segments[0].startTime,
          (mode==="parallel"?0:mode==="partial"?45:60)*60000);
        const parent = (await db.query("SELECT barber_id,edit_revision,duration_minutes FROM appointments WHERE id=$1",[data.appointmentId])).rows[0];
        assert.equal(parent.barber_id,replacement);
        assert.equal(parent.edit_revision,1);
        assert.equal(parent.duration_minutes,original.appointment.durationMinutes);
      }
      console.log("PASS concurrent, partial and consecutive plans with preparation and cleanup");
    } finally {
      if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
      await appPool.end();
      if (oldDsn === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldDsn;
    }
    assert.equal(await removeAgendaBlock(db, main, gapBlock.id, gapBlock.revision), true);

    if (process.env.RUN_AGENDA_BROWSER_TEST === "true") {
      const httpListener = net.createServer().listen(0, "127.0.0.1");
      await once(httpListener, "listening");
      const httpPort = (httpListener.address() as net.AddressInfo).port;
      await new Promise<void>((resolve) => httpListener.close(() => resolve()));
      const base = `http://127.0.0.1:${httpPort}`;
      const password = "Local-Agenda-Test-Only-2026!";
      const admin = (await db.query("INSERT INTO users(username,email,display_name,password_hash,status) VALUES('qa-agenda','qa-agenda@example.test','QA Admin',$1,'active') RETURNING id", [await bcrypt.hash(password, 4)])).rows[0].id;
      await db.query("INSERT INTO user_access_scopes(user_id,location_id,preset_key) VALUES($1,NULL,'administrator')", [admin]);
      const service = (await db.query("INSERT INTO services(name,description,price,duration,is_visible) VALUES('QA Serviço','QA',1500,30,true) RETURNING id")).rows[0].id;
      await db.query("INSERT INTO service_locations(service_id,location_id,is_active) VALUES($1,$2,true)", [service, main]);
      await db.query("INSERT INTO barber_services(barber_id,service_id,location_id) VALUES($1,$2,$3)", [professional, service, main]);
      const safeEnv = Object.fromEntries(["PATH","SystemRoot","WINDIR","ComSpec","PATHEXT","TEMP","TMP","USERPROFILE","LOCALAPPDATA"]
        .filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
      const app = spawn(process.execPath, ["--import","tsx","server/index.ts"], {
        env: { ...safeEnv, ...(process.env.AGENDA_GESTURES ? { BOOKING_SLOT_INTERVAL_MINUTES:"30", DOTENV_CONFIG_PATH:"NUL", NODE_OPTIONS:process.env.NODE_OPTIONS } : {}), DATABASE_URL: databaseUrl, DATABASE_SCHEMA: "public", TZ: "UTC", NODE_ENV: "development", APP_ENV: "development",
          BUSINESS_VERTICAL: "beauty", BUSINESS_THEME: "beauty-clean", AUTH_RUNTIME_MODE: "canonical", BEAUTY_V2_FEATURES_ENABLED: "true",
          MULTI_LOCATION_ENABLED: "true", MAX_LOCATIONS: "2", USE_MEMORY_STORAGE: "false",
          PORT: String(httpPort), PUBLIC_URL: base, PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED: "false",
          PUBLIC_BOOKING_RECOVERY_MODE: "optional", SESSION_SECRET: "local-agenda-isolation-test-secret-only",
          ADMIN_INITIAL_PASSWORD: password, APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true",
          NOTIFICATION_OUTBOX_WORKER_ENABLED: "false", APPOINTMENT_REMINDERS_ENABLED: "false",
          WHATSAPP_NOTIFICATIONS_ENABLED: "false", META_WHATSAPP_WEBHOOK_ENABLED: "false",
          MESSAGING_PROVIDER: "none", RESEND_API_KEY: "", RESEND_FROM_EMAIL: "",
          NOTIFICATION_BULKGATE_ENABLED: "false", RESEND_APPOINTMENT_WEBHOOK_ENABLED: "false",
          BEAUTY_NOTIFICATION_SIMULATION_ENABLED: "false", MIGRATION_DEFAULT_LOCATION_NAME: "Loja A",
          MIGRATION_DEFAULT_LOCATION_ADDRESS: "Morada A", MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon" },
        stdio: ["ignore","pipe","pipe"],
      });
      let output = "";
      app.stdout?.on("data", (chunk) => { output += chunk; });
      app.stderr?.on("data", (chunk) => { output += chunk; });
      let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
      try {
        const deadline = Date.now() + 40_000;
        let healthy = false;
        while (Date.now() < deadline) {
          if (app.exitCode !== null) throw new Error(output);
          if (await fetch(base + "/health").then((response) => response.ok, () => false)) { healthy = true; break; }
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        assert.ok(healthy, output);
        browser = await chromium.launch({ headless: true, args: ["--disable-background-networking","--disable-quic","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
        const context = await browser.newContext({ baseURL: base, viewport: { width: 320, height: 780 }, timezoneId: "Europe/Lisbon", serviceWorkers: "block" });
        await context.route("**/*", (route) => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        const page = await context.newPage();
        const auth = await page.request.post("/api/admin/login", { data: { username: "qa-agenda", password } });
        assert.ok(auth.ok(), await auth.text());
        if (process.env.AGENDA_GESTURES) {
          const { exerciseGestures } = await import("../helpers/gesture-matrix");
          await exerciseGestures({ page, db, main, professional, service, base });
          return;
        }
        if (process.env.RUN_MOVE_TEST === "true") {
          await exerciseAgendaMoves({ page, db, main, other, professional, service, base, password });
          return;
        }
        await page.goto("/admin");
        const createBlock = page.getByRole("button", { name: "Bloquear período", exact: true });
        await createBlock.waitFor({ state: "visible" });
        assert.equal(await createBlock.count(), 1);
        assert.equal(await page.getByRole("button", { name: /^(Novo bloqueio|Ausência)$/ }).count(), 0);
        await createBlock.click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("A quem se aplica o bloqueio?").selectOption("shop");
        const closureDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
        const startDay = dialog.getByLabel("Data de início", { exact: true });
        const startHour = dialog.getByLabel("Hora de início", { exact: true });
        for (const [trigger, name] of [["Abrir calendário · Data de início", "Abrir calendário"], ["Escolher hora · Hora de início", "Escolher hora"]]) {
          await dialog.getByRole("button", { name: trigger }).click();
          const panel = page.getByRole("dialog", { name, exact: true });
          await panel.waitFor();
          await panel.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
          assert.ok(await panel.evaluate(el => {
            const rect = el.getBoundingClientRect();
            return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1
              && el.scrollWidth <= el.clientWidth + 1;
          }));
          if (name === "Escolher hora") {
            await panel.getByLabel("Horas", { exact: true }).fill("09");
            await panel.getByLabel("Minutos", { exact: true }).fill("16");
            await panel.getByLabel("Minutos", { exact: true }).press("ArrowUp");
            await panel.getByRole("button", { name: "Aplicar hora" }).click();
          } else {
            await page.keyboard.press("Escape");
          }
          await panel.waitFor({state:"hidden"});
        }
        assert.equal(await startHour.inputValue(), "09:17");
        await startHour.fill("08:43");
        await startHour.blur();
        assert.equal(await startHour.inputValue(), "08:43");
        await startDay.fill(closureDate.split("-").reverse().join("/"));
        await dialog.getByRole("button", { name: "Dia inteiro" }).click();
        await dialog.getByLabel("Motivo").fill("Encerramento QA");
        const bounds = await dialog.boundingBox();
        assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= 321 && bounds.y >= -1 && bounds.y + bounds.height <= 781);
        await dialog.getByRole("button", { name: "Guardar bloqueio" }).click();
        await page.getByText("Estabelecimento encerrado · Encerramento QA", { exact: true }).waitFor();
        const block = (await listAgendaBlocks(db, main)).find((candidate) => candidate.reason === "Encerramento QA")!;
        assert.ok(block);
        const publicBusy = await fetch(base + "/api/appointments/public?date=" + closureDate, { headers: { "X-Location-Id": String(main) } });
        assert.equal(publicBusy.status, 200);
        const busyRows = await publicBusy.json();
        assert.ok(busyRows.some((row: { id: number; barberId: number }) => row.id === -block.id && row.barberId === professional));
        assert.ok(busyRows.every((row: Record<string,unknown>) => !("reason" in row)));
        const blockRow = page.getByRole("listitem").filter({ hasText: "Encerramento QA" });
        await blockRow.getByRole("button", { name: "Editar", exact: true }).click();
        await dialog.getByLabel("Motivo").fill("Encerramento QA revisto");
        await dialog.getByRole("button", { name: "Guardar bloqueio" }).click();
        await page.getByText("Estabelecimento encerrado · Encerramento QA revisto", { exact: true }).waitFor();
        await page.getByRole("listitem").filter({ hasText: "Encerramento QA revisto" }).getByRole("button", { name: "Remover", exact: true }).click();
        await page.getByRole("alertdialog").getByRole("button",{name:"Remover bloqueio"}).click();
        await page.getByText("Estabelecimento encerrado · Encerramento QA revisto", { exact: true }).waitFor({ state: "detached" });

        await page.getByRole("button", { name: "Gerir horários", exact: true }).click();
        await page.getByRole("button", { name: "Adicionar horário especial", exact: true }).click();
        const sundayDate = new Date();
        sundayDate.setUTCDate(sundayDate.getUTCDate() + ((7 - sundayDate.getUTCDay()) % 7 || 7));
        const day = sundayDate.toISOString().slice(0, 10);
        await dialog.getByLabel("Data", { exact: true }).fill(day);
        await dialog.getByRole("button", { name: "Guardar horário" }).click();
        await page.getByText(day.split("-").reverse().join("/") + " · Estabelecimento", { exact: true }).waitFor();
        const publicHours = await fetch(base + "/api/shop/availability?includeSpecialHours=true", { headers: { "X-Location-Id": String(main) } });
        assert.equal(publicHours.status, 200);
        assert.ok((await publicHours.json()).some((row: { dateKey?: string; startTime: string }) => row.dateKey === day && row.startTime === "09:00"));
        // Verify that a legacy absence continues to occupy the schedule, can be removed
        // without communication events, and releases a slot.
        const legacy=(await db.query("INSERT INTO appointments(location_id,barber_id,start_time,duration_minutes,customer_name,customer_phone,cancel_token) VALUES($1,$2,$3,30,'Reunião QA antiga','',$4) RETURNING id",[main,professional,day+"T10:00:00",randomUUID()])).rows[0].id;
        const eventsBefore=(await db.query("SELECT count(*)::int n FROM appointment_notification_events")).rows[0].n;
        const legacyBusy=await page.request.get("/api/appointments/public?date="+day,{headers:{"X-Location-Id":String(main)}});
        assert.ok((await legacyBusy.json()).some((row:{id:number})=>row.id===legacy));
        const invalidLegacy=await page.request.patch("/api/appointments/"+legacy+"/status",{headers:{"X-Location-Id":String(main)},data:{status:"no_show",expectedStatus:"booked"}});
        assert.equal(invalidLegacy.status(),400);
        const removeLegacy=await page.request.patch("/api/appointments/"+legacy+"/status",{headers:{"X-Location-Id":String(main)},data:{status:"cancelled",expectedStatus:"booked"}});
        assert.equal(removeLegacy.status(),200,await removeLegacy.text());
        assert.equal((await db.query("SELECT count(*)::int n FROM appointment_notification_events")).rows[0].n,eventsBefore);
        assert.equal((await db.query("SELECT status FROM appointments WHERE id=$1",[legacy])).rows[0].status,"cancelled");
        const released=await page.request.get("/api/appointments/public?date="+day,{headers:{"X-Location-Id":String(main)}});
        assert.ok(!(await released.json()).some((row:{id:number})=>row.id===legacy));
        // Hold the real booking detail open while a different session blocks the selected time.
        const bookingPage=await context.newPage();
        const slug=(await db.query("SELECT slug FROM locations WHERE id=$1",[main])).rows[0].slug;
        await bookingPage.goto("/booking?location="+slug+"&barberId="+professional+"&serviceId="+service+"&date="+day+"&time=11:00");
        const notify = bookingPage.getByRole("button",{name:"Confirmar e receber notificações",exact:true});
        const silent = bookingPage.getByRole("button",{name:"Confirmar sem WhatsApp/SMS",exact:true});
        await notify.waitFor();
        assert.equal(await bookingPage.getByRole("checkbox",{name:/WhatsApp/}).count(),0);
        const policies = bookingPage.getByRole("region",{ name:"Condições da marcação" });
        await policies.waitFor();
        for (const width of [320,390,1366]) {
          await bookingPage.setViewportSize({ width, height: 900 });
          await notify.focus();
          await bookingPage.keyboard.press("Tab");
          assert.ok(await silent.evaluate(el=>document.activeElement===el));
          for (const item of [notify,silent,policies]) {
            assert.ok(await item.evaluate(el => el.getBoundingClientRect().left >= 0 &&
              el.getBoundingClientRect().right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1));
          }
          if (process.env.AUDIT_EVIDENCE_DIR) {
            await silent.evaluate(el=>{el.scrollIntoView({block:"end",behavior:"instant"});window.scrollBy({top:24,behavior:"instant"});});
            await bookingPage.waitForFunction(()=>window.scrollY+innerHeight>=document.documentElement.scrollHeight-200);
            await bookingPage.screenshot({path:path.join(process.env.AUDIT_EVIDENCE_DIR,"booking-"+width+".png")});
          }
        }
        const liveBlock=await createAgendaBlock(db,main,interval(professional,day+"T11:00:00Z",day+"T11:30:00Z"));
        await bookingPage.getByText(/deixou de estar disponível/).first().waitFor({timeout:25_000});
        assert.ok(await bookingPage.getByRole("region",{name:"Alternativas próximas"}).count() || await bookingPage.getByLabel("Alternativas próximas").count());
        await removeAgendaBlock(db,main,liveBlock.id,liveBlock.revision);
        await bookingPage.close();
        const booked = await fetch(base + "/api/appointments", { method: "POST",
          headers: { "Content-Type": "application/json", "X-Location-Id": String(main), Origin: base },
          body: JSON.stringify({ barberId: professional, serviceId: service, startTime: day + "T12:00:00Z",
            customerName: "QA Calendar", customerPhone: "+447700900501" }) });
        assert.equal(booked.status, 201, await booked.clone().text());
        const bookingResponse = await booked.json();
        assert.ok(bookingResponse.id);
        assert.equal(bookingResponse.whatsappOptIn, false);
        assert.equal(bookingResponse.whatsappOptInAt, null);
        const evidence = async (id:number) => (await db.query("SELECT source,notice_version,whatsapp_opt_in,sms_opt_in, recorded_at IS NOT NULL AS stamped FROM appointment_channel_consents WHERE appointment_id=$1 AND location_id=$2",[id,main])).rows;
        assert.deepEqual(await evidence(bookingResponse.id), [{source:"public_booking",notice_version:"whatsapp_v1",whatsapp_opt_in:false,sms_opt_in:false,stamped:true}]);
        const restore = await page.request.patch(`/api/admin/special-hours/${(await listSpecialHours(db, main, day))[0].id}`, {
          headers: { "X-Location-Id": String(main) },
          data: { revision: 1, periods: null },
        });
        assert.equal(restore.status(), 409);
        await db.query("UPDATE appointments SET status='cancelled' WHERE id=$1", [bookingResponse.id]);
        const submitChoice = (whatsappOptIn:boolean,smsOptIn:boolean, email:boolean) => fetch(base + "/api/appointments", { method:"POST",
          headers:{"Content-Type":"application/json","X-Location-Id":String(main),Origin:base},
          body:JSON.stringify({barberId:professional,serviceId:service,startTime:day+"T12:00:00Z",customerName:"QA Consent",
            customerPhone:"+447700900845",customerEmail:email ? "qa@example.test" : undefined,whatsappOptIn,smsOptIn,notificationChoice:whatsappOptIn ? "notify" : "silent"}) });
        assert.equal((await submitChoice(false,true,true)).status,400);
        for (const selected of [false,true]) for (const email of [false,true]) {
          const response=await submitChoice(selected,selected,email);
          assert.equal(response.status,201,await response.clone().text());
          const created=await response.json();
          assert.deepEqual(await evidence(created.id), [{source:"public_booking",notice_version:"actions_v2",whatsapp_opt_in:selected,sms_opt_in:selected,stamped:true}]);
          assert.equal(created.whatsappOptIn,selected);
          await db.query("UPDATE appointments SET status='cancelled' WHERE id=$1",[created.id]);
        }
        // The new Beauty Stories editor must validate against the real request engine.
        await db.query("UPDATE locations SET logo_url='/images/beauty-logo.svg' WHERE id=$1",[main]);
        await db.query("INSERT INTO business_feature_settings(feature_name,location_id,enabled) VALUES('appointmentRequests',$1,true) ON CONFLICT (feature_name,location_id) WHERE location_id IS NOT NULL DO UPDATE SET enabled=true",[main]);
        await page.setViewportSize({width:1366,height:900});
        await page.reload();
        const browserErrors:string[]=[]; page.on("pageerror",error=>browserErrors.push(error.message));
        await page.getByRole("tab",{name:"Divulgar vagas"}).click();
        try { await page.getByRole("button",{name:"Escolher data"}).click({timeout:12_000}); } catch(error) { throw new Error(JSON.stringify({errors:browserErrors,body:(await page.locator("body").innerText()).slice(0,3500),server:output.slice(-1200)}),{cause:error}); }
        const calendar=page.locator(".rdp").last();
        if (new Date(day+"T12:00:00Z").getUTCMonth()!==new Date().getUTCMonth()) await calendar.getByRole("button",{name:"Mês seguinte"}).click();
        await calendar.locator('button[role="gridcell"]:not(.day-outside):not([disabled])').filter({hasText:new RegExp("^"+Number(day.slice(-2))+"$")}).click();
        const slots=page.getByLabel("Vagas disponíveis").getByRole("checkbox");
        await slots.first().waitFor();
        if(!(await slots.first().isChecked())) await slots.first().click();
        for(let i=1;i<await slots.count();i++) if(await slots.nth(i).isChecked()) await slots.nth(i).click();
        const validation=page.waitForResponse(response=>response.url().endsWith("/api/appointment-requests/availability") && response.request().method()==="POST");
        const downloadPromise=page.waitForEvent("download",{timeout:20_000});
        await page.getByRole("button",{name:"Descarregar PNG"}).click();
        assert.equal((await validation).status(),200);
        const download=await downloadPromise;
        assert.equal(await download.failure(),null);
        const png=await (await import("node:fs/promises")).readFile((await download.path())!);
        assert.equal(png.readUInt32BE(16),1080);assert.equal(png.readUInt32BE(20),1920);
        if(process.env.STORY_QA_PNG) await download.saveAs(process.env.STORY_QA_PNG);
        await page.setViewportSize({width:320,height:780});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
        await page.setViewportSize({width:1366,height:900});
        // Exercise the new booking path through the real application and disposable database.
        await db.query("UPDATE locations SET appointment_receipts_enabled=true WHERE id=$1",[main]);
        const policy=await page.request.patch("/api/admin/appointment-request-reservation-policy",{
          headers:{"X-Location-Id":String(main)},data:{minutes:120,expectedMinutes:null},
        });
        assert.equal(policy.status(),200,await policy.text());
        for (const minutes of [14,1441]) {
          const invalid = await page.request.patch("/api/admin/appointment-request-reservation-policy",{headers:{"X-Location-Id":String(main)},data:{minutes,expectedMinutes:120}});
          assert.equal(invalid.status(),400);
        }
        const guest=await browser!.newContext({baseURL:base,viewport:{width:390,height:844},timezoneId:"Europe/Lisbon",serviceWorkers:"block"});
        await guest.route("**/*",route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        try{
          const publicPage=await guest.newPage();
          await publicPage.goto("/booking?location="+slug);
          await publicPage.getByRole("button",{name:/QA Serviço/}).click();
          await publicPage.getByRole("combobox",{name:/Profissional para QA Serviço/}).click();
          await publicPage.getByRole("option",{name:"Sem preferência",exact:true}).click();
          const publicCalendar=publicPage.locator(".rdp").first();
          if(new Date(day+"T12:00:00Z").getUTCMonth()!==new Date().getUTCMonth())await publicCalendar.getByRole("button",{name:"Mês seguinte"}).click();
          await publicCalendar.locator('button[role="gridcell"]:not(.day-outside):not([disabled])').filter({hasText:new RegExp("^"+Number(day.slice(-2))+"$")}).click();
          const plans=publicPage.getByRole("region",{name:"Horários com profissionais atribuídos"});
          await plans.getByRole("button").first().click();
          await publicPage.getByLabel("Nome *").fill("QA BEAUTY Reserva");
          await publicPage.getByLabel("Telemóvel *").fill("912345678");
          const permission=publicPage.getByRole("button",{name:"Enviar pedido e receber notificações"});
          await publicPage.getByText(/^Após a confirmação, os cancelamentos/).waitFor();
          if (process.env.AUDIT_EVIDENCE_DIR) {
            await permission.evaluate(el=>el.scrollIntoView({block:"center"}));
            await publicPage.screenshot({path:path.join(process.env.AUDIT_EVIDENCE_DIR,"pedido-390.png")});
          }
          const creation=publicPage.waitForResponse(response=>response.url().endsWith("/api/appointment-requests")&&response.request().method()==="POST");
          await permission.click();
          const response=await creation;assert.equal(response.status(),201,await response.text());
          const created=await response.json();assert.equal(created.request.segments[0].barberId,professional);
          assert.deepEqual((await db.query("SELECT whatsapp_opt_in,sms_opt_in FROM appointment_channel_consents WHERE request_id=$1",[created.request.id])).rows,[{whatsapp_opt_in:true,sms_opt_in:true}]);
          await publicPage.getByRole("heading",{name:"Pedido enviado com sucesso!"}).waitFor();
          assert.ok(await publicPage.getByText(/Reserva temporária até/).isVisible());
          assert.equal((await db.query("SELECT count(*)::int n FROM appointment_occupancy_periods WHERE request_id=$1",[created.request.id])).rows[0].n,1);
          await page.getByRole("tab",{name:"Agenda",exact:true}).click();
          await page.reload();
          // The next Sunday may fall outside the week displayed on reopening the Agenda.
          const nextWeek = page.getByRole("button", { name: "Semana seguinte" });
          await nextWeek.waitFor();
          const targetDay = page.getByTestId(`weekly-agenda-day-${day}`).filter({visible:true}).first();
          if (!await targetDay.isVisible()) await nextWeek.click();
          await targetDay.click();
          const pendingBand=page.getByTestId("agenda-pending-request-band").filter({visible:true}).first();
          await pendingBand.waitFor({timeout:15000});
          assert.match(await pendingBand.innerText(),/\d{2}:\d{2}–\d{2}:\d{2}/);
          assert.equal(await pendingBand.locator("..").getByText("Sem marcações",{exact:true}).count(),0);
          assert.equal(await pendingBand.evaluate(el=>getComputedStyle(el).color),"rgb(23, 78, 114)");
          if(process.env.AUDIT_EVIDENCE_DIR) await page.screenshot({path:path.join(process.env.AUDIT_EVIDENCE_DIR,"beauty-reserva-desktop.png"),fullPage:true});
          await page.setViewportSize({width:390,height:844});
          const mobileHold=page.getByTestId("agenda-pending-request-mobile").filter({visible:true}).first();
          await mobileHold.waitFor();
          assert.match(await mobileHold.innerText(),/\d{2}:\d{2}–\d{2}:\d{2} · Pendente de aprovação/);
          assert.equal(await mobileHold.locator("../..").getByText("Sem marcações neste dia.",{exact:true}).count(),0);
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
          if(process.env.AUDIT_EVIDENCE_DIR) await mobileHold.screenshot({path:path.join(process.env.AUDIT_EVIDENCE_DIR,"beauty-reserva-mobile.png")});
          await page.setViewportSize({width:1440,height:1000});
          const reservations=await page.request.get("/api/admin/appointment-request-reservations",{headers:{"X-Location-Id":String(main)}});
          assert.ok((await reservations.json()).some((row:{requestId:number})=>row.requestId===created.request.id));
          const busy=await guest.request.get("/api/appointments/public?date="+day,{headers:{"X-Location-Id":String(main)}});
          assert.ok((await busy.json()).some((row:{id:number;barberId:number})=>row.id < -1000000000&&row.barberId===professional));
          await publicPage.getByRole("link",{name:"Consultar pedido",exact:true}).click();
          await publicPage.getByRole("button",{name:"Desistir do pedido",exact:true}).click();
          await publicPage.getByRole("alertdialog").getByRole("button",{name:"Confirmar desistência"}).click();
          await publicPage.getByText("Desistência registada",{exact:true}).first().waitFor();
          assert.equal((await db.query("SELECT status FROM appointment_requests WHERE id=$1",[created.request.id])).rows[0].status,"withdrawn");
          assert.equal((await db.query("SELECT count(*)::int n FROM appointment_occupancy_periods WHERE request_id=$1",[created.request.id])).rows[0].n,0);
          assert.equal((await db.query("SELECT count(*)::int n FROM appointments WHERE customer_name='QA BEAUTY Reserva'")).rows[0].n,0);
        }finally{await guest.close();}
        const disabledPolicy=await page.request.patch("/api/admin/appointment-request-reservation-policy",{headers:{"X-Location-Id":String(main)},data:{minutes:null,expectedMinutes:120}});
        assert.equal(disabledPolicy.status(),200);
        await page.getByRole("tab",{name:"Agenda",exact:true}).click();
        await page.getByRole("button",{name:"Gerir horários",exact:true}).click();
        await page.getByRole("listitem").filter({ hasText: day.split("-").reverse().join("/") + " · Estabelecimento" }).getByRole("button", { name: "Repor semanal" }).click();
        await page.getByRole("alertdialog").getByRole("button",{name:"Repor horário semanal"}).click();
        await page.getByText(day.split("-").reverse().join("/") + " · Estabelecimento", { exact: true }).waitFor({ state: "detached" });
        assert.equal((await db.query("SELECT count(*)::int n FROM appointment_notification_events WHERE whatsapp_attempted_at IS NOT NULL OR email_attempted_at IS NOT NULL")).rows[0].n, 0);
        await context.close();
      } finally {
        await browser?.close();
        if (app.exitCode === null) {
          const stopped = once(app, "exit");
          if (process.platform === "win32" && app.pid) {
            execFileSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
          } else app.kill("SIGKILL");
          await stopped;
        }
      }
    }


  } finally {
    if (previousMemory === undefined) delete process.env.USE_MEMORY_STORAGE; else process.env.USE_MEMORY_STORAGE = previousMemory;
    if (previousSchema === undefined) delete process.env.DATABASE_SCHEMA; else process.env.DATABASE_SCHEMA = previousSchema;
    await pool?.end();
    if (started) await stopEmbeddedPostgres(instance, path.join(temp, "pg"));
    await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
