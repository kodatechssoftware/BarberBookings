import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import { createAppointmentSmsFallback, type SmsPilotPolicy } from "../../server/appointment-sms-fallback";
import { formatAppointmentSms } from "../../server/appointment-sms-message";
import { readNotificationTimeline } from "../../server/notification-operations";
import { runDatabaseBootstrap } from "../../server/database-bootstrap";
import { createSimulatedSmsProvider, measureSmsSegments, type SmsOutcome, type SmsSubmission } from "../../server/sms-provider";

test("SMS copy preserves the date, arrival time and full service schedule", () => {
  const start = new Date("2026-07-18T09:00:00Z");
  const examples = {
    appointment_confirmation: "Marcação confirmada para",
    appointment_reminder_day_before: "Lembrete: tem marcação em",
    appointment_rescheduled: "Marcação reagendada para",
    appointment_updated: "Marcação atualizada para",
    appointment_cancelled: "Cancelámos a marcação de",
  } as const;
  for (const [type, wording] of Object.entries(examples)) {
    for (const name of ["Baptista Barber Shop", "BeautySalon"]) {
      const text = formatAppointmentSms(name, type as keyof typeof examples, start, "Europe/Lisbon");
      assert.equal(text, `${name}: ${wording} 18/07/2026 às 10h00.`);
      assert.deepEqual(measureSmsSegments(text), { alphabet: "Unicode", segments: 1 });
    }
  }
  const separated = formatAppointmentSms("BeautySalon", "appointment_confirmation", start, "Europe/Lisbon",
    "Cabelo 10h00-11h00, Manicure 16h00-16h30");
  assert.equal(separated, "BeautySalon: Marcação confirmada para 18/07/2026. Cabelo 10h00-11h00, Manicure 16h00-16h30.");
  assert.deepEqual(measureSmsSegments(separated), { alphabet: "Unicode", segments: 2 });
  assert.deepEqual(measureSmsSegments("€".repeat(80)), { alphabet: "GSM-7", segments: 1 });
  assert.deepEqual(measureSmsSegments("€".repeat(81)), { alphabet: "GSM-7", segments: 2 });
  assert.deepEqual(measureSmsSegments("ã".repeat(71)), { alphabet: "Unicode", segments: 2 });
});

test("SMS pause, budget and reconciliation on disposable PostgreSQL", { timeout: 120_000 }, async t => {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = (listener.address() as { port: number }).port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const directory = await mkdtemp(path.join(tmpdir(), "sms-operation-pg-"));
  const password = randomUUID();
  const cluster = new EmbeddedPostgres({
    databaseDir: directory, user: "postgres", password, port, persistent: false,
    onLog: () => undefined, onError: () => undefined,
  });
  let started = false;
  const connectionString = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  const pool = new pg.Pool({ connectionString });
  try {
    await cluster.initialise();
    await cluster.start();
    started = true;
    const env = {
      ...process.env, TZ: "UTC", NODE_ENV: "test", APP_ENV: "development", BUSINESS_VERTICAL: "beauty",
      DATABASE_URL: connectionString, DATABASE_SCHEMA: "public", MIGRATION_DEFAULT_LOCATION_NAME: "BeautySalon",
      MIGRATION_DEFAULT_LOCATION_ADDRESS: "Rua QA", MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon",
    };
    Object.assign(process.env, env);
    await pool.query("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role");
    await runDatabaseBootstrap(pool, { environment: env });
    const { rows: [site] } = await pool.query("SELECT id FROM locations WHERE is_default");
    const { rows: [otherSite] } = await pool.query(
      "INSERT INTO locations(name, slug, address, timezone) VALUES('QA 2','sms-ops-qa-2','Rua QA','Europe/Lisbon') RETURNING id",
    );
    const { rows: [barber] } = await pool.query("INSERT INTO barbers(name,specialty) VALUES('QA','QA') RETURNING id");
    const now = new Date();
    const policy: SmsPilotPolicy = {
      enabled: true, businessKey: "qa-budget", locationIds: [site.id, otherSite.id],
      eligibleFrom: new Date(now.getTime() - 3_600_000), contactKeySecret: randomUUID(),
      limits: { monthlyBudgetEurMicros: 36_000, segmentCostEurMicros: 17_000, dailyPerContact: 3 },
    };
    let order = 0;
    const calls: SmsSubmission[] = [];
    function pilot(overrides: Partial<SmsPilotPolicy> = {}, database = pool, outcome?: SmsOutcome) {
      return createAppointmentSmsFallback(database, createSimulatedSmsProvider(payload => {
        calls.push(payload);
        return outcome ?? { status: "accepted", messageId: "qa-" + payload.attemptId };
      }), { ...policy, ...overrides }, () => now);
    }
    async function fixture(engine: ReturnType<typeof pilot>, locationId = site.id, whatsapp = "failed") {
      const phone = "+447700900" + (200 + order);
      const start = new Date(now.getTime() + 86_400_000 * (2 + order++));
      const { rows: [appointment] } = await pool.query(`
        INSERT INTO appointments(location_id, barber_id, start_time, customer_name, customer_email, customer_phone,
          cancel_token, status, notification_revision)
        VALUES ($1,$2,$3,'QA SMS','sms@example.test',$4,$5,'booked',1) RETURNING id
      `, [locationId, barber.id, start, phone, randomUUID()]);
      const { rows: [event] } = await pool.query(`
        INSERT INTO appointment_notification_events(appointment_id,event_type,event_key,event_revision,
          appointment_start_time,available_at,created_at,whatsapp_status,email_status,error_code)
        VALUES($1,'appointment_confirmation',$2,1,$3,$4,$4,$5,'pending','META_ERROR_131026') RETURNING id
      `, [appointment.id, randomUUID(), start, now, whatsapp]);
      await engine.setPreference(locationId, phone, true);
      return { eventId: event.id, appointmentId: appointment.id, start };
    }
    const attempt = async (id: number) => (await pool.query(
      "SELECT * FROM appointment_sms_attempts WHERE event_id=$1", [id],
    )).rows[0];
    const setPause = (business: string, paused: boolean, provider = "simulated") => pool.query(`
      INSERT INTO appointment_sms_submission_control (business_key, provider, paused) VALUES ($1,$2,$3)
      ON CONFLICT (business_key) DO UPDATE SET paused=EXCLUDED.paused
      WHERE appointment_sms_submission_control.provider=EXCLUDED.provider
    `, [business, provider, paused]);

    function afterReservation(action: () => Promise<unknown>) {
      return new Proxy(pool, {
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

    await t.test("concurrent reservations use exact micros, isolate usage and reconcile a verified debit once", async () => {
      const engine = pilot();
      const first = await fixture(engine);
      const second = await fixture(engine, otherSite.id);
      assert.deepEqual(await Promise.all([engine.canContinueToEmail(first.eventId),
        engine.canContinueToEmail(second.eventId), engine.canContinueToEmail(first.eventId)]), [false, false, false]);
      assert.equal(calls.length, 2);
      const [a, b] = await Promise.all([attempt(first.eventId), attempt(second.eventId)]);
      assert.equal(a.estimated_cost_eur_micros, "17000");
      assert.equal(b.estimated_cost_eur_micros, "17000");
      const third = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(third.eventId), true);
      assert.equal((await attempt(third.eventId)).reason, "MONTHLY_BUDGET_LIMIT");
      await pool.query(`
        UPDATE appointment_notification_events SET email_status='skipped',
          provider_message_id='private-whatsapp-provider-id', email_provider_message_id='private-email-provider-id',
          email_error_code='PRIVATE_EMAIL_CREDITS_LIMIT' WHERE id=$1
      `, [third.eventId]);
      const timeline = await readNotificationTimeline(pool, { id: third.appointmentId, locationId: site.id });
      assert.ok(timeline[0].activity.some(record => record.channel === "sms" && record.status === "skipped"));
      assert.ok(timeline[0].activity.some(record => record.channel === "email" && record.status === "skipped"));
      assert.doesNotMatch(JSON.stringify(timeline), /budget|credit|cost|private-.*-provider-id/i);

      const differentBusiness = pilot({ businessKey: "qa-other", locationIds: [otherSite.id] });
      assert.equal(await differentBusiness.recordCharge(b.id, b.provider_message_id, 0), false);
      assert.equal(await pilot({ locationIds: [site.id] }).recordCharge(b.id, b.provider_message_id, 0), false);
      assert.equal(await engine.recordCharge(a.id, "wrong-id", 19_000), false);
      assert.equal(await engine.recordCharge(a.id, a.provider_message_id, -1), false);
      assert.equal(await engine.recordCharge(a.id, a.provider_message_id, 19_000), true);
      assert.equal(await engine.recordCharge(a.id, a.provider_message_id, 19_000), true);
      assert.equal(await engine.recordCharge(a.id, a.provider_message_id, 18_000), false);
      assert.equal(await engine.recordCharge(b.id, b.provider_message_id, 0), true);
      const fourth = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(fourth.eventId), false);
      assert.equal((await attempt(first.eventId)).charged_cost_eur_micros, "19000");
      assert.equal((await attempt(second.eventId)).charged_cost_eur_micros, "0");
      const isolated = await fixture(differentBusiness, otherSite.id);
      assert.equal(await differentBusiness.canContinueToEmail(isolated.eventId), false);
      assert.equal(calls.length, 4);
    });

    await t.test("an existing reservation is counted at its historic price and multipart bills reserve all parts", async () => {
      const engine = pilot({ businessKey: "qa-legacy", limits: {
        segmentCostEurMicros: 17_000, monthlyBudgetEurMicros: 50_000,
      } });
      const old = await fixture(engine);
      await pool.query(`INSERT INTO appointment_sms_attempts(id,event_id,event_revision,appointment_id,location_id,
        business_key,status,segments,estimated_cost_cents,budget_month,reserved_at,updated_at)
        VALUES($1,$2,1,$3,$4,'qa-legacy','unknown',1,2,date_trunc('month',$5::timestamptz),$5,$5)`,
      [randomUUID(), old.eventId, old.appointmentId, site.id, now]);
      await pool.query("UPDATE locations SET name=$2 WHERE id=$1", [site.id, "Salão QA " + "ã".repeat(36)]);
      const long = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(long.eventId), true);
      assert.equal((await attempt(long.eventId)).reason, "MONTHLY_BUDGET_LIMIT");
      const separateBudget = pilot({ businessKey: "qa-multipart" });
      const multi = await fixture(separateBudget);
      assert.equal(await separateBudget.canContinueToEmail(multi.eventId), false);
      assert.equal(calls.at(-1)?.segments, 2);
      assert.equal((await attempt(multi.eventId)).estimated_cost_eur_micros, "34000");
      await pool.query("UPDATE locations SET name='QA Salão' WHERE id=$1", [site.id]);
    });

    await t.test("pausing skips only new sends; late receipts and billing still work", async () => {
      const engine = pilot({ businessKey: "qa-pause" }, pool, { status: "unknown", reason: "SIMULATED_TIMEOUT" });
      const inFlight = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(inFlight.eventId), false);
      const saved = await attempt(inFlight.eventId);
      await setPause("qa-pause", true);
      const submitted = calls.length;
      assert.equal(await engine.canContinueToEmail(inFlight.eventId), false);
      const newEvent = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(newEvent.eventId), true);
      assert.equal((await attempt(newEvent.eventId)).reason, "SMS_SUBMISSIONS_PAUSED");
      const whatsappAccepted = await fixture(engine, site.id, "accepted");
      assert.equal(await engine.canContinueToEmail(whatsappAccepted.eventId), false);
      assert.equal(await attempt(whatsappAccepted.eventId), undefined);
      assert.equal(calls.length, submitted);

      const receipt = { attemptId: saved.id, receiptKey: "late-delivery", messageId: "qa-late", status: "delivered" as const };
      assert.equal(await engine.recordReceipt(receipt), true);
      assert.equal(await engine.recordReceipt(receipt), false);
      assert.equal(await engine.recordReceipt({ ...receipt, receiptKey: "late-failure", status: "failed", reason: "QA" }), true);
      assert.equal((await attempt(inFlight.eventId)).status, "delivered");
      assert.equal(await engine.recordCharge(saved.id, receipt.messageId, 17_000), true);
      assert.equal((await pool.query("SELECT email_status FROM appointment_notification_events WHERE id=$1",
        [inFlight.eventId])).rows[0].email_status, "not_needed");
      await setPause("qa-pause", false);
      assert.equal(await engine.canContinueToEmail(newEvent.eventId), true);
      assert.equal(await engine.canContinueToEmail((await fixture(engine)).eventId), false);
      assert.equal(calls.length, submitted + 1);
    });

    await t.test("provider binding is explicit and private", async () => {
      const engine = pilot({ businessKey: "qa-binding", providerKey: "mock-account" });
      await setPause("qa-binding", false, "other-account");
      const wrongBinding = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(wrongBinding.eventId), true);
      assert.equal((await attempt(wrongBinding.eventId)).reason, "SMS_SUBMISSIONS_PAUSED");
      await pool.query("UPDATE appointment_sms_submission_control SET provider='mock-account' WHERE business_key='qa-binding'");
      const allowed = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(allowed.eventId), false);
      const saved = await attempt(allowed.eventId);
      assert.equal(saved.provider, "mock-account");
      assert.equal(await pilot({ businessKey: "qa-binding" }).recordCharge(saved.id, saved.provider_message_id, 0), false);
      const tables = ["appointment_sms_submission_control", "appointment_sms_attempts", "appointment_sms_budget_alerts"];
      const { rows } = await pool.query(`
        SELECT bool_or(has_table_privilege(r, t, 'SELECT') OR has_table_privilege(r, t, 'UPDATE')) AS exposed
        FROM unnest($1::text[]) r CROSS JOIN unnest($2::text[]) t
      `, [["anon", "authenticated", "service_role"], tables]);
      assert.equal(rows[0].exposed, false);
    });

    await t.test("the communication migration removes legacy Data API grants without blocking the runtime", async () => {
      await pool.query(`
        GRANT SELECT ON appointment_notification_events, meta_webhook_receipts, whatsapp_messages TO anon;
        GRANT SELECT ON appointment_sms_attempts, appointment_sms_budget_alerts TO authenticated;
        GRANT SELECT (email_provider_message_id) ON appointment_notification_events TO PUBLIC;
        GRANT SELECT (provider_message_id) ON meta_webhook_receipts TO authenticated;
        GRANT USAGE ON SEQUENCE appointment_notification_events_id_seq TO service_role;
      `);
      const migration = await readFile("migrations/0043_private_communication_records.sql", "utf8");
      await pool.query(migration.replaceAll("{{schema}}", '"public"'));
      const { rows } = await pool.query(`
        SELECT c.relname, c.relrowsecurity AS rls,
          EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) role_name
            WHERE has_any_column_privilege(role_name, c.oid, 'SELECT')) AS exposed
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname=ANY($1::text[])
      `, [["appointment_notification_events", "meta_webhook_receipts", "whatsapp_messages",
        "appointment_sms_attempts", "appointment_sms_budget_alerts"]]);
      assert.equal(rows.length, 5);
      assert.ok(rows.every(row => row.rls && !row.exposed));
      const { rows: [acl] } = await pool.query(`
        SELECT has_sequence_privilege('service_role','appointment_notification_events_id_seq','USAGE') AS sequence_exposed
      `);
      assert.equal(acl.sequence_exposed, false);
      const engine = pilot({ businessKey: "qa-private-relations" });
      assert.equal(await engine.canContinueToEmail((await fixture(engine)).eventId), false);
    });

    await t.test("checks pause and increased charges again after the reservation commits", async () => {
      const paused = pilot({ businessKey: "qa-pause-race" }, afterReservation(() => setPause("qa-pause-race", true)));
      const before = calls.length;
      const row = await fixture(paused);
      assert.equal(await paused.canContinueToEmail(row.eventId), true);
      assert.equal((await attempt(row.eventId)).reason, "SMS_SUBMISSIONS_PAUSED");
      assert.equal((await attempt(row.eventId)).started_at, null);
      assert.equal(calls.length, before);

      const accounting = { businessKey: "qa-charge-race" };
      const engine = pilot(accounting);
      const initial = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(initial.eventId), false);
      const saved = await attempt(initial.eventId);
      const delayed = pilot(accounting, afterReservation(async () => {
        assert.equal(await engine.recordCharge(saved.id, saved.provider_message_id, 23_000), true);
      }));
      const next = await fixture(delayed);
      assert.equal(await delayed.canContinueToEmail(next.eventId), true);
      assert.equal((await attempt(next.eventId)).reason, "MONTHLY_BUDGET_LIMIT");
      assert.equal((await attempt(next.eventId)).started_at, null);
      assert.equal(calls.length, before + 1);
    });

    await t.test("Beauty sends the persisted individual hours for separated and consecutive services", async () => {
      await pool.query("UPDATE locations SET name='BeautySalon' WHERE id=$1", [site.id]);
      const { rows: [hair, nails] } = await pool.query(`
        INSERT INTO services(name,description,price,duration)
        VALUES('Cabelo','QA',2000,60),('Manicure','QA',1000,30) RETURNING id
      `);
      for (const separated of [true, false]) {
        const engine = pilot({ businessKey: separated ? "qa-services-separated" : "qa-services-consecutive" });
        const row = await fixture(engine);
        const start = new Date(row.start);
        start.setUTCHours(9, 0, 0, 0);
        const later = new Date(start.getTime() + (separated ? 6 : 1) * 3_600_000);
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(`
            UPDATE appointments SET start_time=$2, service_id=$3, duration_minutes=90,
              service_name_snapshot='Cabelo e Manicure', service_price_cents_snapshot=3000
            WHERE id=$1
          `, [row.appointmentId, start, hair.id]);
          await client.query("UPDATE appointment_notification_events SET appointment_start_time=$2 WHERE id=$1", [row.eventId, start]);
          await client.query("INSERT INTO appointment_service_sets(appointment_id,separated_schedule) VALUES($1,$2)",
            [row.appointmentId, separated]);
          await client.query(`
            INSERT INTO appointment_service_segments(appointment_id,position,execution_stage,service_id,barber_id,
              start_time,duration_minutes,service_name_snapshot,service_price_cents_snapshot)
            VALUES($1,0,0,$2,$3,$4,60,'Cabelo',2000),($1,1,1,$5,$3,$6,30,'Manicure',1000)
          `, [row.appointmentId, hair.id, barber.id, start, nails.id, later]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
        assert.equal(await engine.canContinueToEmail(row.eventId), false);
        const clock = new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit" });
        assert.ok(calls.at(-1)?.text.includes("Cabelo " + clock.format(start).replace(":", "h")));
        assert.ok(calls.at(-1)?.text.includes("Manicure " + clock.format(later).replace(":", "h")));
        assert.equal(calls.at(-1)?.segments, 2);
        assert.equal((await attempt(row.eventId)).estimated_cost_eur_micros, "34000");
      }
    });

    if (process.env.SMS_TEST_PSQL_PATH) {
      const { stdout } = await promisify(execFile)(process.env.SMS_TEST_PSQL_PATH, [
        "-X", "-w", "-A", "-t", "-d", connectionString,
        "-v", "schema=public", "-v", "business_key=qa-budget",
        "-v", "budget_month=" + now.toISOString().slice(0, 7) + "-01",
        "-v", "monthly_eur_micros_limit=36000", "-f", "script/notification-sms-internal-usage.sql",
      ], { windowsHide: true });
      assert.match(stdout, /\|19000\|17000\|36000\|\|100\.00/);
      assert.doesNotMatch(stdout, /example\.test|qa-other/);
    }
  } finally {
    await pool.end();
    if (started) await stopEmbeddedPostgres(cluster, directory);
    await rm(directory, { recursive: true, force: true });
  }
});
