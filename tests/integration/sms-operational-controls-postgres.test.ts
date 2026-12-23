import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import express from "express";
import pg from "pg";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import { createAppointmentSmsFallback, type SmsPilotPolicy } from "../../server/appointment-sms-fallback";
import { formatAppointmentSms } from "../../server/appointment-sms-message";
import { bulkGatePilotDatabaseMarker, createBulkGatePilotProvider } from "../../server/sms-bulkgate-pilot";
import { createBulkGateSmsProvider, interpretBulkGateSmsResponse } from "../../server/sms-bulkgate";
import { bulkGateDeliveryPath, reconcileBulkGateDeliveryReports, registerBaptistaDevBulkGateProbe } from "../../server/sms-bulkgate-delivery";
import { prepareBulkGateSmsRuntime } from "../../server/sms-bulkgate-runtime";
import { prepareBaptistaDevBulkGateReceiptPilot, receiptPilotBusinessKey } from "../../server/baptista-dev-bulkgate-receipt-pilot";
import { readNotificationTimeline } from "../../server/notification-operations";
import { runSchemaMigrations } from "../../server/migrations";
import { prepareDevMigrationFixture } from "../helpers/dev-migration-fixture";
import { createSimulatedSmsProvider, measureSmsText, type SmsOutcome, type SmsSubmission } from "../../server/sms-provider";

test("Baptista SMS formatter keeps the establishment when the sender is unverified", () => {
  const day = new Date("2026-12-23T10:00:00Z");
  const services = ["Corte de Cabelo (Degradê)", "Corte simples", "Corte Degradê + Barba", "Corte Simples + Barba"];
  const events = {
    appointment_confirmation: "Reserva confirmada!",
    appointment_reminder_day_before: "Lembrete da sua reserva.",
    appointment_rescheduled: "Reserva reagendada.",
    appointment_updated: "Reserva atualizada.",
    appointment_cancelled: "Reserva cancelada.",
  } as const;
  for (const [type, title] of Object.entries(events)) {
    for (const service of services) {
      const body = formatAppointmentSms("Baptista Barber Shop", type as keyof typeof events, day, "Europe/Lisbon", service);
      assert.ok(body && body.startsWith("Baptista Barber Shop\n\n") && body.includes("23/12/2026") && body.includes("10h00"));
      assert.ok(body.includes(title.replace(/[.!]$/, "")) || (type === "appointment_reminder_day_before" && body.includes("Lembrete da reserva")));
      if (service.includes("\u00ea")) assert.ok(!body.includes("Degrad"), "optional service must be omitted whole");
      else assert.ok(body.includes(service), "a service that fits must retain its exact name");
      assert.equal(measureSmsText(body).segments, 1);
    }
  }
  assert.equal(formatAppointmentSms("Baptista Barber Shop", "appointment_confirmation", day, "Europe/Lisbon", "Corte simples"),
    "Baptista Barber Shop\n\nReserva confirmada!\n\nCorte simples\n\nData: 23/12/2026\nHora: 10h00");
  assert.equal(formatAppointmentSms("Baptista Barber Shop", "appointment_confirmation", day, "Europe/Lisbon", services[0]),
    "Baptista Barber Shop\n\nReserva confirmada\n\n23/12/2026 10h00");
  const accent = formatAppointmentSms("Barbearia João", "appointment_confirmation", day, "Europe/Lisbon", "Corte Degradê");
  assert.equal(accent, "Barbearia João\n\nReserva confirmada\n\nCorte Degradê\n\n23/12/2026, 10h00");
  assert.deepEqual(measureSmsText(accent), { alphabet: "Unicode", units: 68, segments: 1 });
  const long = "Corte de edição limitada {especial} € " + "ê".repeat(90);
  const condensed = formatAppointmentSms("Baptista Barber Shop", "appointment_updated", day, "Europe/Lisbon", long);
  assert.equal(condensed, "Baptista Barber Shop\n\nReserva atualizada\n\n23/12/2026 10h00");
  for (const [length, expectedBreaks] of [[32, 2], [33, 1], [34, 0]] as const) {
    const brand = "Á".repeat(length);
    const body = formatAppointmentSms(brand, "appointment_confirmation", day, "Europe/Lisbon", long);
    assert.ok(body);
    assert.deepEqual(body.split("\n").filter(Boolean), [brand, "Reserva confirmada", "23/12/2026 10h00"]);
    assert.equal(body.split("\n\n").length - 1, expectedBreaks);
    assert.deepEqual(measureSmsText(body), { alphabet: "Unicode", units: 70, segments: 1 });
  }
  assert.equal(formatAppointmentSms("Á".repeat(35), "appointment_confirmation", day, "Europe/Lisbon", long), undefined);
  const symbols = formatAppointmentSms("Baptista Barber Shop", "appointment_updated", day, "Europe/Lisbon", "Corte {QA} €")!;
  assert.ok(symbols.includes("Corte {QA} €"));
  assert.equal(measureSmsText(symbols).units, symbols.length + 3);
  assert.equal(formatAppointmentSms("Identificação " + "ã".repeat(200), "appointment_cancelled", day, "Europe/Lisbon"),
    undefined);
  assert.deepEqual(measureSmsText("A\n€".repeat(40)), { alphabet: "GSM-7", units: 160, segments: 1 });
  assert.deepEqual(measureSmsText("€".repeat(81)), { alphabet: "GSM-7", units: 162, segments: 2 });
  assert.deepEqual(measureSmsText("ã".repeat(71)), { alphabet: "Unicode", units: 71, segments: 2 });
});

test("Baptista SMS formatter preserves all original service names with the verified sender", () => {
  const establishment = "Baptista Barber Shop";
  const date = "23/12/2026";
  const zone = "Europe/Lisbon";
  const day = new Date("2026-12-23T10:00:00Z");
  const events = [
    ["appointment_confirmation", "Reserva confirmada!"],
    ["appointment_reminder_day_before", "Lembrete da sua reserva."],
    ["appointment_rescheduled", "Reserva reagendada."],
    ["appointment_updated", "Reserva atualizada."],
    ["appointment_cancelled", "Reserva cancelada."],
  ] as const;
  const services = [
    ["Corte de Cabelo (Degradê)", "Unicode", [65, 70, 65, 65, 64]],
    ["Corte simples", "GSM-7", [86, 91, 96, 86, 85]],
    ["Corte Degradê + Barba", "Unicode", [61, 66, 61, 61, 60]],
    ["Corte Simples + Barba", "GSM-7", [94, 99, 104, 94, 93]],
  ] as const;
  for (const [service, alphabet, units] of services) {
    events.forEach(([event, title], index) => {
      const rescheduled = event === "appointment_rescheduled";
      const start = rescheduled ? new Date("2026-12-23T15:30:00Z") : day;
      const time = rescheduled ? "15h30" : "10h00";
      const body = formatAppointmentSms(establishment, event, start, zone, service, "Baptista");
      const expected = alphabet === "Unicode"
        ? [title, service, date + ", " + time].join("\n\n")
        : [establishment, title, service, rescheduled ? `Nova data: ${date}\nNova hora: ${time}` : `Data: ${date}\nHora: ${time}`].join("\n\n");
      assert.equal(body, expected, `${event} · ${service}`);
      assert.deepEqual(measureSmsText(body), { alphabet, units: units[index], segments: 1 });
    });
  }

  const confirm = "appointment_confirmation";
  const [service] = services[0];
  assert.equal(formatAppointmentSms(establishment, confirm, day, zone, service, "Outro"),
    formatAppointmentSms(establishment, confirm, day, zone, service));
  assert.equal(formatAppointmentSms("Barbearia João", confirm, day, zone, service, "Baptista"),
    formatAppointmentSms("Barbearia João", confirm, day, zone, service));

  const fits = "ê".repeat(34);
  const compact = formatAppointmentSms(establishment, confirm, day, zone, fits, "Baptista");
  assert.equal(compact, `Reserva confirmada\n${fits}\n${date} 10h00`);
  assert.deepEqual(measureSmsText(compact), { alphabet: "Unicode", units: 70, segments: 1 });
  const tooLong = fits + "ê";
  assert.deepEqual(measureSmsText(`Reserva confirmada\n${tooLong}\n${date} 10h00`), { alphabet: "Unicode", units: 71, segments: 2 });
  assert.equal(formatAppointmentSms(establishment, confirm, day, zone, tooLong, "Baptista"),
    `${establishment}\n\nReserva confirmada\n\n${date} 10h00`);
});

test("Baptista DEV ingress probe only accepts an authenticated empty batch during its window", async () => {
  const app = express();
  const secret = "ab".repeat(32);
  const env = {
    APP_ENV: "development", RENDER_SERVICE_ID: "srv-d98c6juq1p3s7386f3fg",
    NOTIFICATION_OUTBOX_WORKER_ENABLED: "false",
    BAPTISTA_DEV_BULKGATE_PROBE_UNTIL: new Date(Date.now() + 60_000).toISOString(),
    NOTIFICATION_BULKGATE_GATEWAY_SECRET: secret,
  };
  assert.throws(() => registerBaptistaDevBulkGateProbe(app, { ...env, RENDER_SERVICE_ID: "other" }), /isolated/);
  assert.throws(() => registerBaptistaDevBulkGateProbe(app, { ...env, NOTIFICATION_BULKGATE_ENABLED: "true" }), /isolated/);
  assert.throws(() => registerBaptistaDevBulkGateProbe(app, { ...env, NOTIFICATION_OUTBOX_WORKER_ENABLED: "true" }), /isolated/);
  registerBaptistaDevBulkGateProbe(app, env);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port + bulkGateDeliveryPath;
  const stamp = String(Math.floor(Date.now() / 1000));
  const signature = (key: string, body: string) => createHmac("sha256", secret)
    .update("bulkgate-dlr:v1:" + key + ":" + stamp + ":" + body).digest("hex");
  const post = (body: string, signatureValue = "") => fetch(url, {
    method: "POST", body,
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "193.179.246.118",
      "X-KodaTechs-DLR-Timestamp": stamp, "X-KodaTechs-DLR-Signature": signatureValue },
  });
  try {
    assert.equal((await post("[]")).status, 401);
    assert.equal((await post("[]", signature("bulkgate-123", "[]"))).status, 401);
    const nonEmpty = '[{"status":"1","smsID":"fake"}]';
    assert.equal((await post(nonEmpty, signature("bulkgate-0", nonEmpty))).status, 400);
    assert.equal((await post("[]", signature("bulkgate-0", "[]"))).status, 200);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("every operational SMS preserves its purpose and timing with extreme dynamic content", () => {
  const day = new Date("2026-12-23T10:00:00Z");
  const events = [
    ["appointment_confirmation", "Reserva confirmada"],
    ["appointment_reminder_day_before", "Lembrete"],
    ["appointment_rescheduled", "Reserva reagendada"],
    ["appointment_updated", "Reserva atualizada"],
    ["appointment_cancelled", "Reserva cancelada"],
  ] as const;
  const long = " Edição {especial} € 𐍈".repeat(12);
  for (const [type, status] of events) {
    const brand = "Baptista Barber Shop";
    const body = formatAppointmentSms(brand, type, day, "Europe/Lisbon", "Corte" + long, "Baptista");
    const oversized = formatAppointmentSms("A" + long, type, day, "Europe/Lisbon", "Corte" + long, "Baptista");
    assert.ok(body?.includes("10h00"));
    assert.ok(body?.includes(status));
    assert.ok(body?.includes("23/12/2026"));
    assert.equal(measureSmsText(body!).segments, 1);
    assert.equal(oversized, undefined);
  }
});

test("BulkGate response requires one correlated recipient and one verified part", () => {
  const phone = "+351911000000";
  const message_id = "sms-qa-pilot";
  const row = { number: phone.slice(1), status: "accepted", channel: "sms", message_id, part_id: [message_id] };
  const accepted = { status: "accepted", messageId: message_id, partId: message_id };
  assert.deepEqual(interpretBulkGateSmsResponse({ data: { response: [row] } }, phone), accepted);
  assert.deepEqual(interpretBulkGateSmsResponse({ data: { ...row, number: phone, channel: undefined } }, phone), accepted);
  assert.deepEqual(interpretBulkGateSmsResponse({
    data: { response: [{ ...row, number: Number(row.number), message_id: undefined, sms_id: message_id }] },
  }, phone), accepted);
  assert.deepEqual(interpretBulkGateSmsResponse({ data: { ...row, status: "sent" } }, phone),
    { status: "sent", messageId: message_id, partId: message_id });
  for (const data of [
    { ...row, number: "351922000000" }, { ...row, channel: "viber" }, { ...row, status: "delivered" },
    { ...row, sms_id: "conflicting-id" }, { response: [row, row] }, { total: { status: { accepted: 1 } } },
  ]) assert.equal(interpretBulkGateSmsResponse({ data }, phone).status, "unknown");
  assert.deepEqual(interpretBulkGateSmsResponse({ data: { ...row, part_id: undefined } }, phone),
    { status: "unknown", messageId: message_id, reason: "SMS_PARTS_UNVERIFIED" });
  assert.deepEqual(interpretBulkGateSmsResponse({ data: { ...row, part_id: ["second", message_id] } }, phone),
    { status: "unknown", messageId: message_id, reason: "SMS_PARTS_UNVERIFIED" });
  assert.deepEqual(interpretBulkGateSmsResponse({ data: { number: row.number, status: "invalid_sender" } }, phone),
    { status: "failed", reason: "SMS_PROVIDER_REJECTED" });
  for (const data of [
    { ...row, status: "invalid_sender" },
    { response: [{ number: row.number, status: "invalid_sender" }], error: "conflicting envelope" },
    { number: row.number, status: "invalid_sender", error: { status: "contradictory rejection" } },
    { ...row, status: "duplicity_message" },
  ]) assert.equal(interpretBulkGateSmsResponse({ data }, phone).status, "unknown");
});

test("the consolidated BulkGate transport sends one SMS segment and holds ambiguous outcomes", async () => {
  const recipient = "+351911000000";
  const attemptId = randomUUID();
  const text = "Reserva confirmada!\n\nCorte de Cabelo (Degradê)\n\n23/12/2026, 10h00";
  const calls: { url: unknown; init?: RequestInit }[] = [];
  const provider = createBulkGateSmsProvider({
    applicationId: "123", applicationToken: "fixture-token-only-local", senderId: "Baptista", senderVerified: true,
  }, async (url, init) => {
    calls.push({ url, init });
    throw new Error("simulated lost response");
  });
  assert.equal(provider.verifiedSenderId, "Baptista");
  assert.deepEqual(await provider.submit({ attemptId, recipient, text, segments: 1 }),
    { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, "https://portal.bulkgate.com/api/2.0/advanced/transactional");
  const body = JSON.parse(String(init?.body));
  assert.equal(new Headers(init?.headers).get("Idempotency-Key"), attemptId);
  assert.equal(body.tag, attemptId);
  assert.deepEqual(body.number, [recipient.slice(1)]);
  assert.deepEqual(body.channel, { sms: { text, sender_id: "gText", sender_id_value: "Baptista", unicode: true } });
  assert.equal((await provider.submit({ attemptId, recipient, text: text + "ê".repeat(10), segments: 1 })).status, "failed");
  assert.equal(calls.length, 1);
});

test("BulkGate separates recipient-level acceptance, rejection and retention from ambiguity", () => {
  const number = "+351919000000";
  const result = (row: Record<string, unknown>, httpStatus = 200) =>
    interpretBulkGateSmsResponse({ data: { response: [{ number, channel: "sms", ...row }] } }, number, httpStatus);
  const parts = { message_id: "fixture-message", part_id: ["fixture-part"] };
  assert.deepEqual(result({ status: "accepted", ...parts }), { status: "accepted", messageId: "fixture-message", partId: "fixture-part" });
  assert.deepEqual(result({ status: "paused_in_outbox" }), { status: "unknown", reason: "SMS_PROVIDER_HELD" });
  assert.deepEqual(result({ status: "scheduled_to_next_day", ...parts }), { status: "unknown", reason: "SMS_PROVIDER_HELD", messageId: "fixture-message", partId: "fixture-part" });
  assert.deepEqual(result({ status: "scheduled" }), { status: "unknown", reason: "SMS_PROVIDER_DEFERRED" });
  assert.deepEqual(result({ status: "discarded", error: "fixture" }), { status: "failed", reason: "SMS_PROVIDER_QUOTA_REACHED" });
  assert.deepEqual(result({ status: "invalid_number", error: "fixture" }), { status: "failed", reason: "SMS_PROVIDER_REJECTED" });
  for (const ambiguous of [
    result({ status: "paused_in_outbox", number: "+351919000001" }),
    result({ status: "discarded", ...parts }), result({ status: "duplicity_message" }),
    result({ status: "error", error: "fixture" }), result({ status: "new_status" }),
    result({ status: "accepted", ...parts }, 429),
    interpretBulkGateSmsResponse({ data: { total: { status: { paused_in_outbox: 1 } } } }, number),
    interpretBulkGateSmsResponse({ code: 409, type: "request_is_in_progress", error: "fixture" }, number, 409),
    interpretBulkGateSmsResponse({ code: 429, type: "future", error: "fixture" }, number, 502),
  ]) assert.deepEqual(ambiguous, { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" });
  assert.deepEqual(interpretBulkGateSmsResponse({ code: 429, error: "fixture" }, number, 429),
    { status: "failed", reason: "SMS_PROVIDER_QUOTA_REACHED" });
});

test("BulkGate balance lookup uses the documented API and verifies the wallet and minimum", async () => {
  let response: unknown = { data: { wallet: "qa-wallet", credit: 0.425, currency: "credits", free_messages: 0 } };
  const provider = createBulkGateSmsProvider({ applicationId: "321", applicationToken: "fixture-token-only-local",
    senderId: "Baptista", wallet: { id: "qa-wallet", minimumCreditsMicros: 425_000 } }, async (url, init) => {
    assert.equal(url, "https://portal.bulkgate.com/api/2.0/advanced/info");
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("idempotency-key"), null);
    return Response.json(response);
  });
  assert.equal(await provider.checkAvailability?.(), null);
  response = { data: { wallet: "qa-wallet", credit: 0.424999, currency: "credits" } };
  assert.equal(await provider.checkAvailability?.(), "SMS_PROVIDER_LOW_CREDIT");
  response = { data: { wallet: "other-wallet", credit: 100, currency: "credits" } };
  assert.equal(await provider.checkAvailability?.(), "SMS_PROVIDER_BALANCE_UNVERIFIED");
  response = { data: { wallet: "qa-wallet", credit: "100", currency: "credits" } };
  assert.equal(await provider.checkAvailability?.(), "SMS_PROVIDER_BALANCE_UNVERIFIED");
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
      ...process.env, TZ: "UTC", NODE_ENV: "test", APP_ENV: "development", BUSINESS_VERTICAL: "barber", USE_MEMORY_STORAGE: "false",
      DATABASE_URL: connectionString, DATABASE_SCHEMA: "public", MIGRATION_DEFAULT_LOCATION_NAME: "Baptista",
      MIGRATION_DEFAULT_LOCATION_ADDRESS: "Rua QA", MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon",
    };
    Object.assign(process.env, env);
    await pool.query("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role");
    await promisify(execFile)(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "push", "--force"], {
      env, timeout: 35_000, windowsHide: true,
    });
    await prepareDevMigrationFixture(pool);
    await runSchemaMigrations(pool, { environment: env });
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
    async function fixture(engine: ReturnType<typeof pilot>, locationId = site.id, whatsapp = "failed",
      phone = "+447700900" + (200 + order), seedPreference = true) {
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
      if (seedPreference) await engine.setPreference(locationId, phone, true);
      return { eventId: event.id, appointmentId: appointment.id, start };
    }
    await t.test("communication timeline includes the recurring confirmation and all scoped historical revisions", async () => {
      const { readNotificationTimeline } = await import("../../server/notification-operations");
      const event = await fixture(pilot());
      const series = randomUUID();
      const { rows: [service] } = await pool.query("INSERT INTO services(name,duration,price) VALUES('QA series',30,1000) RETURNING id");
      await pool.query(`INSERT INTO appointment_series(id,location_id,barber_id,service_id,customer_name,customer_phone,
        interval_weeks,duration_months,occurrence_count,first_start_time) VALUES($1,$2,$3,$4,'QA','',1,1,2,$5)`,
        [series,site.id,barber.id,service.id,event.start]);
      await pool.query("UPDATE appointments SET series_id=$2,series_occurrence_index=0 WHERE id=$1",[event.appointmentId,series]);
      const { rows: [group] } = await pool.query(`INSERT INTO appointment_notification_events(series_id,event_type,event_key,event_revision,
        appointment_start_time,whatsapp_status,email_status,email_sent_at,processing_completed_at)
        VALUES($1,'appointment_recurring_confirmation',$2,1,$3,'failed','sent',$4,$4) RETURNING id`,[series,randomUUID(),event.start,now]);
      await pool.query(`INSERT INTO appointment_notification_events(appointment_id,event_type,event_key,event_revision,appointment_start_time,
        whatsapp_status,email_status,processing_completed_at) SELECT $1,'appointment_updated',$2||n,1,$3,'skipped','skipped',$4
        FROM generate_series(1,51) n`,[event.appointmentId,randomUUID(),event.start,now]);
      // Retain every earlier revision, including the single communication that covers the series.
      const history=await readNotificationTimeline(pool,{id:event.appointmentId,locationId:site.id});
      assert.equal(history.length,53);
      assert.equal(history.find(item=>item.eventId===group.id)?.type,"appointment_recurring_confirmation");
      assert.ok(history.find(item=>item.eventId===group.id)?.activity.some(step=>step.channel==="email"&&step.status==="accepted"));
      assert.equal(history.find(item=>item.eventId===group.id)?.current,false);
      assert.deepEqual(await readNotificationTimeline(pool,{id:event.appointmentId,locationId:otherSite.id}),[]);
      assert.equal(calls.length,0);
    });
    const attempt = async (id: number) => (await pool.query(
      "SELECT * FROM appointment_sms_attempts WHERE event_id=$1", [id],
    )).rows[0];
    const setPause = (business: string, paused: boolean, provider = "simulated") => pool.query(`
      INSERT INTO appointment_sms_submission_control (business_key, provider, paused) VALUES ($1,$2,$3)
      ON CONFLICT (business_key) DO UPDATE SET paused=EXCLUDED.paused
      WHERE appointment_sms_submission_control.provider=EXCLUDED.provider
    `, [business, provider, paused]);

    await t.test("unknown SMS remains held after ten minutes and restart", async () => {
      const current = { ...policy, businessKey: "qa-unknown" };
      let clock = now;
      let submitted = 0;
      const engine = createAppointmentSmsFallback(pool, createSimulatedSmsProvider(() => {
        submitted += 1;
        return { status: "unknown", reason: "SMS_RESPONSE_UNKNOWN" };
      }), current, () => clock);
      const event = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(event.eventId), false);
      clock = new Date(now.getTime() + 11 * 60_000);
      const restarted = createAppointmentSmsFallback(pool, createSimulatedSmsProvider(() => {
        assert.fail("A lost response must not trigger another submission");
      }), current, () => clock);
      await restarted.reconcileInterrupted();
      assert.equal(await restarted.canContinueToEmail(event.eventId), false);
      assert.equal((await attempt(event.eventId)).status, "unknown");
      assert.equal(submitted, 1);
      assert.equal((await pool.query("SELECT email_status FROM appointment_notification_events WHERE id=$1",
        [event.eventId])).rows[0].email_status, "pending");
    });

    await t.test("BulkGate receipt inbox authenticates raw bodies and matches a late HTTP response by part", async () => {
      const scope = { businessKey: "qa-bulk-dlr", providerKey: "bulkgate-321", locationIds: [site.id] };
      const sender = "Baptista";
      const secret = "ab".repeat(32);
      const app = express();
      assert.equal(prepareBulkGateSmsRuntime(app, pool, sender, {}), undefined);
      assert.throws(() => prepareBulkGateSmsRuntime(app, pool, sender, {
        RENDER: "true", NOTIFICATION_BULKGATE_ENABLED: "true",
      }), /trusted ingress/);
      const runtime = prepareBulkGateSmsRuntime(app, pool, sender, {
        RENDER: "true",
        NOTIFICATION_BULKGATE_ENABLED: "true",
        NOTIFICATION_BULKGATE_APPLICATION_ID: "321",
        NOTIFICATION_BULKGATE_APPLICATION_TOKEN: "fixture-token-only-local",
        NOTIFICATION_BULKGATE_GATEWAY_SECRET: secret,
        NOTIFICATION_BULKGATE_VERIFIED_SENDER: sender,
        NOTIFICATION_SMS_BUSINESS_KEY: scope.businessKey,
        NOTIFICATION_SMS_CONTACT_KEY: randomUUID(),
        NOTIFICATION_BULKGATE_POLICY: JSON.stringify({
          locationIds: scope.locationIds, eligibleFrom: policy.eligibleFrom.toISOString(), monthlySegments: 2,
          monthlyBudgetEurMicros: 34_000, segmentCostEurMicros: 17_000, hourlyMessages: 2,
          dailyPerContact: 1, perAppointment: 1,
          dailyMessages: 2, wallet: { id: "qa-wallet", minimumCreditsMicros: 425_000 },
        }),
      }, async (url, init) => {
        if (String(url).endsWith("/info")) return Response.json({ data: { wallet: "qa-wallet", credit: 1, currency: "credits" } });
        const payload = JSON.parse(String(init?.body));
        return Response.json({ data: { number: payload.number[0], channel: "sms", status: "accepted",
          message_id: "fixture-bulk-message", part_id: ["fixture-bulk-part"] } });
      });
      assert.ok(runtime);
      const { smsFallback: engine, reconcileSmsProviderReceipts: reconcile } = runtime.dependencies;
      await assert.rejects(runtime.assertReady(), /billing account binding is missing/);
      await setPause(scope.businessKey, false, scope.providerKey);
      await runtime.assertReady();
      const http = app.listen(0, "127.0.0.1");
      await once(http, "listening");
      try {
        const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + bulkGateDeliveryPath;
        const post = (body: string, signer?: string, {
          timestamp = String(Math.floor(Date.now() / 1000)), signedBody = body, providerKey = scope.providerKey,
        } = {}) => {
          const headers: Record<string, string> = { "Content-Type": "application/json",
            "X-Forwarded-For": "193.179.246.118", "CF-Connecting-IP": "193.179.246.118" };
          if (signer) {
            headers["X-KodaTechs-DLR-Timestamp"] = timestamp;
            headers["X-KodaTechs-DLR-Signature"] = createHmac("sha256", signer)
              .update("bulkgate-dlr:v1:" + providerKey + ":" + timestamp + ":" + signedBody).digest("hex");
          }
          return fetch(url, { method: "POST", headers, body });
        };
        const report = (status: string) => JSON.stringify([{ status, smsID: "fixture-bulk-part", price: "0.425",
          date: "2612171300;2612171301" }, { status: 10, from: "private-fixture", message: "private-bulk-body" }]);
        assert.equal((await post(report("1"))).status, 401);
        assert.equal((await post(report("1"), "ba".repeat(32))).status, 401);
        assert.equal((await post(report("1"), secret, { providerKey: "bulkgate-654" })).status, 401);
        assert.equal((await post(report("1"), secret, { signedBody: report("3") })).status, 401);
        const expired = String(Math.floor(Date.now() / 1000) - 301);
        assert.equal((await post(report("1"), secret, { timestamp: expired })).status, 401);
        assert.equal((await post(report("1"), secret)).status, 200);
        assert.equal((await post(report("1").replace("0.425", "0.4250"), secret)).status, 200);
        await reconcile();
        const inbox = () => pool.query("SELECT * FROM appointment_bulkgate_reports WHERE business_key=$1", [scope.businessKey]);
        const saved = (await inbox()).rows;
        assert.equal(saved.length, 1);
        assert.equal(saved[0].reconciled_at, null);
        assert.equal(saved[0].credits, "0.42500000");
        assert.doesNotMatch(JSON.stringify(saved), /private-fixture|private-bulk-body/);
        const event = await fixture(engine, site.id, "failed", "+351919000000");
        assert.equal(await engine.canContinueToEmail(event.eventId), false);
        assert.equal((await attempt(event.eventId)).status, "accepted");
        assert.equal((await attempt(event.eventId)).provider_message_id, "fixture-bulk-message");
        assert.equal((await attempt(event.eventId)).provider_part_id, "fixture-bulk-part");
        await reconcileBulkGateDeliveryReports(pool, { ...scope, locationIds: [otherSite.id] }, engine);
        assert.equal((await attempt(event.eventId)).status, "accepted");
        await Promise.all([reconcileBulkGateDeliveryReports(pool, scope, engine), reconcileBulkGateDeliveryReports(pool, scope, engine)]);
        assert.equal((await post(report("3").replace("0.425", "unavailable"), secret)).status, 200);
        await reconcile();
        assert.ok((await inbox()).rows.every(row => row.reconciled_at));
        assert.equal((await attempt(event.eventId)).status, "delivered");
        assert.equal((await attempt(event.eventId)).charged_cost_eur_micros, null);
        assert.equal(await engine.canContinueToEmail(event.eventId), false);
        assert.equal((await pool.query("SELECT email_status FROM appointment_notification_events WHERE id=$1",
          [event.eventId])).rows[0].email_status, "not_needed");
        for (const role of ["anon", "authenticated", "service_role"]) {
          assert.equal((await pool.query("SELECT has_table_privilege($1,'appointment_bulkgate_reports','SELECT') AS permitted",
            [role])).rows[0].permitted, false);
        }
      } finally {
        await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
      }
    });

    await t.test("one-event receipt pilot starts without sending credentials and reconciles only the pinned attempt", async () => {
      const secret = "ab".repeat(32);
      const providerKey = "bulkgate-99999";
      let sends = 0;
      const engine = createAppointmentSmsFallback(pool, createSimulatedSmsProvider(submission => {
        sends++;
        return { status: "accepted", messageId: "qa-message-" + submission.attemptId, partId: "qa-part-" + submission.attemptId };
      }), { ...policy, businessKey: receiptPilotBusinessKey, providerKey, limits: {
        monthlySegments: 2, monthlyBudgetEurMicros: 34_000, segmentCostEurMicros: 17_000, dailyPerContact: 1,
      } });
      await setPause(receiptPilotBusinessKey, false, providerKey);
      const first = await fixture(engine, site.id, "failed", "+351919000010");
      const second = await fixture(engine, site.id, "failed", "+351919000011");
      await engine.canContinueToEmail(first.eventId);
      await engine.canContinueToEmail(second.eventId);
      const a = await attempt(first.eventId);
      const b = await attempt(second.eventId);
      assert.equal(a.status, "accepted");
      assert.equal(b.status, "accepted");
      await setPause(receiptPilotBusinessKey, true, providerKey);

      const config = { eventId: first.eventId, attemptId: a.id, locationId: site.id, applicationId: "99999",
        expiresAt: new Date(Date.now() + 60_000).toISOString() };
      const env = {
        APP_ENV: "development", RENDER_SERVICE_ID: "srv-d98c6juq1p3s7386f3fg", USE_MEMORY_STORAGE: "false",
        NOTIFICATION_OUTBOX_WORKER_ENABLED: "false", APPOINTMENT_REMINDERS_ENABLED: "false",
        WHATSAPP_NOTIFICATIONS_ENABLED: "false", META_WHATSAPP_WEBHOOK_ENABLED: "false",
        META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "false", META_WHATSAPP_RECURRING_NOTIFICATIONS_ENABLED: "false",
        NOTIFICATION_BULKGATE_ENABLED: "false", RESEND_APPOINTMENT_WEBHOOK_ENABLED: "false",
        BEAUTY_NOTIFICATION_SIMULATION_ENABLED: "false", NOTIFICATION_BULKGATE_GATEWAY_SECRET: secret,
        NOTIFICATION_SMS_CONTACT_KEY: policy.contactKeySecret,
        BAPTISTA_DEV_BULKGATE_RECEIPT_PILOT: JSON.stringify(config),
      };
      assert.equal(prepareBaptistaDevBulkGateReceiptPilot(express(), pool, {}), undefined);
      assert.throws(() => prepareBaptistaDevBulkGateReceiptPilot(express(), pool, { ...env,
        BAPTISTA_DEV_BULKGATE_RECEIPT_PILOT: JSON.stringify({ ...config, applicationId: "41506" }) }));
      for (const unsafe of [{ APP_ENV: "production" }, { RENDER_SERVICE_ID: "srv-db7ln8qd0e5s73eauv60" },
        { NOTIFICATION_OUTBOX_WORKER_ENABLED: "true" }, { NOTIFICATION_BULKGATE_ENABLED: "true" },
        { NOTIFICATION_BULKGATE_APPLICATION_TOKEN: "unexpected" }, { RESEND_API_KEY: "unexpected" },
        { META_WHATSAPP_WEBHOOK_ENABLED: "true" }, { APPOINTMENT_REMINDERS_ENABLED: "true" },
        { BEAUTY_NOTIFICATION_SIMULATION_ENABLED: "true" }]) {
        assert.throws(() => prepareBaptistaDevBulkGateReceiptPilot(express(), pool, { ...env, ...unsafe }), /isolated/);
      }
      const app = express();
      const start = prepareBaptistaDevBulkGateReceiptPilot(app, pool, env);
      assert.ok(start);
      const stop = start();
      const http = app.listen(0, "127.0.0.1");
      await once(http, "listening");
      try {
        const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + bulkGateDeliveryPath;
        const body = JSON.stringify([a, b].map(row => ({ status: "1", smsID: row.provider_part_id, price: "0.425", date: null })));
        const stamp = String(Math.floor(Date.now() / 1000));
        const signature = createHmac("sha256", secret).update("bulkgate-dlr:v1:" + providerKey + ":" + stamp + ":" + body).digest("hex");
        const post = (sig: string) => fetch(url, { method: "POST", body, headers: {
          "Content-Type": "application/json", "X-KodaTechs-DLR-Timestamp": stamp, "X-KodaTechs-DLR-Signature": sig,
        } });
        assert.equal((await post("")).status, 401);
        assert.equal((await post(signature)).status, 200);
        assert.equal((await post(signature)).status, 200);
        for (let i = 0; i < 50 && (await attempt(first.eventId)).status !== "delivered"; i++) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.equal((await attempt(first.eventId)).status, "delivered");
        assert.equal((await attempt(second.eventId)).status, "accepted");
        const { rows } = await pool.query("SELECT provider_part_id,reconciled_at FROM appointment_bulkgate_reports WHERE business_key=$1", [receiptPilotBusinessKey]);
        assert.equal(rows.length, 2);
        assert.ok(rows.find(row => row.provider_part_id === a.provider_part_id)?.reconciled_at);
        assert.equal(rows.find(row => row.provider_part_id === b.provider_part_id)?.reconciled_at, null);
        assert.equal(sends, 2);
      } finally {
        await stop();
        await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
      }
    });
    async function readInternalAlertConditions(businessKey: string) {
      const sql = await readFile("script/notification-sms-internal-usage.sql", "utf8");
      const alerts = sql.match(/SELECT business_key, provider, reason AS condition,[\s\S]+?ORDER BY provider, reason;/)?.[0];
      assert.ok(alerts);
      const { rows } = await pool.query(alerts.replace(':"schema"', '"public"').replace(":'business_key'", "$1"), [businessKey]);
      return rows.map((row) => row.condition).sort();
    }
    await t.test("concurrent BulkGate attempts share the daily reservation and do not resend held messages", async () => {
      const current = { ...policy, locationIds: [site.id], businessKey: "qa-bulk-held", providerKey: "bulkgate-321",
        limits: { ...policy.limits, dailyMessages: 1 } };
      let calls = 0;
      const engine = createAppointmentSmsFallback(pool, createBulkGateSmsProvider({
        applicationId: "321", applicationToken: "fixture-token-only-local", senderId: "Baptista",
      }, async (_url, init) => {
        calls++;
        const { number } = JSON.parse(String(init?.body));
        return Response.json({ data: { response: [{ number: number[0], channel: "sms", status: "paused_in_outbox" }] } });
      }), current, () => now);
      await setPause(current.businessKey, false, current.providerKey);
      const first = await fixture(engine, site.id, "failed", "+351919000001");
      const second = await fixture(engine, site.id, "failed", "+351919000002");
      await Promise.all([engine.canContinueToEmail(first.eventId), engine.canContinueToEmail(first.eventId), engine.canContinueToEmail(second.eventId)]);
      const rows = await Promise.all([attempt(first.eventId), attempt(second.eventId)]);
      const held = rows.find(row => row.status === "unknown");
      const skipped = rows.find(row => row.status === "skipped");
      assert.equal(held.reason, "SMS_PROVIDER_HELD");
      assert.equal(skipped.reason, "DAILY_LIMIT");
      assert.deepEqual(await readInternalAlertConditions(current.businessKey), ["DAILY_LIMIT", "SMS_PROVIDER_HELD"]);
      assert.equal(await engine.canContinueToEmail(held.event_id), false);
      assert.equal(calls, 1);
      const timeline = await readNotificationTimeline(pool, { id: held.appointment_id, locationId: site.id });
      assert.match(JSON.stringify(timeline), /"unknown"/);
      assert.doesNotMatch(JSON.stringify(timeline), /SMS_PROVIDER_HELD|DAILY_LIMIT|estimated_cost|bulkgate/);
    });

    await t.test("insufficient credit prevents submission and allows the existing email policy", async () => {
      const current = { ...policy, locationIds: [site.id], businessKey: "qa-bulk-low", providerKey: "bulkgate-321" };
      let reads = 0;
      const provider = createBulkGateSmsProvider({ applicationId: "321", applicationToken: "fixture-token-only-local",
        senderId: "Baptista", wallet: { id: "qa-wallet", minimumCreditsMicros: 425_000 } }, async (url) => {
        assert.match(String(url), /\/info$/);
        reads++;
        return Response.json({ data: { wallet: "qa-wallet", credit: 0.1, currency: "credits" } });
      });
      const engine = createAppointmentSmsFallback(pool, provider, current, () => now);
      await setPause(current.businessKey, false, current.providerKey);
      const event = await fixture(engine, site.id, "failed", "+351919000003");
      const outcomes = await Promise.all(Array.from({ length: 5 }, () => engine.canContinueToEmail(event.eventId)));
      assert.ok(outcomes.includes(true));
      const saved = await attempt(event.eventId);
      assert.equal(saved.status, "skipped");
      assert.equal(saved.reason, "SMS_PROVIDER_LOW_CREDIT");
      assert.equal(saved.started_at, null);
      assert.equal(reads, 1);
      assert.deepEqual(await readInternalAlertConditions(current.businessKey), ["SMS_PROVIDER_LOW_CREDIT"]);
    });

    await t.test("the activation cutoff uses event creation, including reminders due later", async () => {
      const engine = pilot({ businessKey: "qa-activation-cutoff", eligibleFrom: now });
      const historical = await fixture(engine);
      await pool.query(`UPDATE appointment_notification_events SET created_at=available_at - interval '1 day',
        event_type='appointment_reminder_day_before' WHERE id=$1`, [historical.eventId]);
      const before = calls.length;
      assert.equal(await engine.canContinueToEmail(historical.eventId), true);
      assert.equal(await attempt(historical.eventId), undefined);
      assert.equal(calls.length, before);
    });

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

    await t.test("an existing multipart reservation keeps its historic cost while new sends reserve one segment", async () => {
      const engine = pilot({ businessKey: "qa-legacy", limits: {
        segmentCostEurMicros: 17_000, monthlyBudgetEurMicros: 36_000,
      } });
      const old = await fixture(engine);
      await pool.query(`INSERT INTO appointment_sms_attempts(id,event_id,event_revision,appointment_id,location_id,
        business_key,status,segments,estimated_cost_cents,budget_month,reserved_at,updated_at)
        VALUES($1,$2,1,$3,$4,'qa-legacy','unknown',2,2,date_trunc('month',$5::timestamptz),$5,$5)`,
      [randomUUID(), old.eventId, old.appointmentId, site.id, now]);
      const long = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(long.eventId), true);
      assert.equal((await attempt(long.eventId)).reason, "MONTHLY_BUDGET_LIMIT");
      const separateBudget = pilot({ businessKey: "qa-single" });
      const multi = await fixture(separateBudget);
      assert.equal(await separateBudget.canContinueToEmail(multi.eventId), false);
      assert.equal(calls.at(-1)?.segments, 1);
      assert.equal((await attempt(multi.eventId)).estimated_cost_eur_micros, "17000");
    });

    await t.test("BulkGate quota is isolated and survives a restart and an ambiguous response", async () => {
      const probe = "+351911000000"; // Synthetic destination. Every request is intercepted by the test.
      const options = { enabled: true as const, destination: probe, applicationId: "123", applicationToken: "fixture-token-never-usable" };
      async function openQuota() {
        const name = "sms_bulkgate_pilot_" + randomUUID().replaceAll("-", "").slice(0, 16);
        await pool.query("CREATE DATABASE " + name);
        await pool.query("COMMENT ON DATABASE " + name + " IS '" + bulkGatePilotDatabaseMarker + "'");
        const quota = new pg.Pool({ connectionString: connectionString.replace(/\/postgres$/, "/" + name) });
        await quota.query(await readFile("script/sms-bulkgate-pilot-quota.sql", "utf8"));
        return quota;
      }
      const quota = await openQuota();
      const spare = await openQuota();
      try {
        const baptistaText = formatAppointmentSms("Baptista Barber Shop", "appointment_confirmation", now, "Europe/Lisbon")!;
        const beautyText = "BeautySalon\n\nReserva confirmada!\n\nJo\u00e3o";
        const payloads: { text: string; id: string; segments: number; sender: string }[] = [];
        const request: typeof fetch = async (url, init) => {
          assert.equal(url, "https://portal.bulkgate.com/api/2.0/advanced/transactional");
          assert.equal(init?.method, "POST");
          assert.equal(init?.redirect, "error");
          const body = JSON.parse(String(init?.body));
          assert.deepEqual(body.number, [probe.slice(1)]);
          assert.equal(body.application_token, options.applicationToken);
          assert.deepEqual(Object.keys(body.channel), ["sms"]);
          assert.equal(body.text, body.channel.sms.text);
          const sms = body.channel.sms;
          const headers = new Headers(init?.headers);
          assert.equal(headers.get("Idempotency-Key"), body.tag);
          const measurement = measureSmsText(sms.text);
          assert.equal(sms.unicode, measurement.alphabet === "Unicode");
          payloads.push({ id: body.tag, text: sms.text, segments: measurement.segments, sender: sms.sender_id_value });
          const partId = ["qa-message"];
          return Response.json({ data: { response: [{ channel: "sms", status: "accepted", number: probe.slice(1),
            message_id: "qa-message", part_id: partId }] } });
        };
        const direct = (profile: "beauty" | "baptista", attemptId = randomUUID()) => ({
          attemptId, recipient: probe, text: profile === "baptista" ? baptistaText : beautyText, segments: 1,
        });
        const baptista = createBulkGatePilotProvider(quota, { ...options, profile: "baptista" }, request);
        assert.equal((await baptista.submit({ ...direct("baptista"), recipient: "+351922000000" })).status, "failed");
        assert.equal((await baptista.submit({ ...direct("baptista"), segments: 2 })).status, "failed");
        const unmarked = createBulkGatePilotProvider(pool, { ...options, profile: "baptista" }, request);
        assert.equal((await unmarked.submit(direct("baptista"))).status, "failed");
        assert.equal(payloads.length, 0);
        const first = direct("baptista");
        const claims = await Promise.all([baptista.submit(first), baptista.submit(first)]);
        assert.deepEqual(claims.map(result => result.status).sort(), ["accepted", "unknown"]);
        assert.deepEqual(payloads[0], { text: baptistaText, id: first.attemptId, segments: 1, sender: "Baptista" });
        const restarted = createBulkGatePilotProvider(quota, { ...options, profile: "baptista" }, request);
        assert.equal((await restarted.submit(direct("baptista"))).status, "unknown");
        const beauty = createBulkGatePilotProvider(quota, { ...options, profile: "beauty" }, request);
        assert.equal((await beauty.submit({ ...direct("beauty"), text: "A".repeat(161), segments: 2 })).status, "failed");
        assert.equal((await beauty.submit({ ...direct("beauty"), text: "A".repeat(161), segments: 1 })).status, "failed");
        assert.equal((await beauty.submit(direct("beauty"))).status, "accepted");
        assert.deepEqual(payloads.map(p => [p.sender, p.segments]), [["Baptista", 1], ["BeautySalon", 1]]);
        assert.equal(payloads[1].text, beautyText);
        assert.equal((await quota.query("SELECT sum(segments)::int AS total FROM public.sms_bulkgate_pilot_slots")).rows[0].total, 2);

        let failures = 0;
        const timeout = createBulkGatePilotProvider(spare, { ...options, profile: "baptista" }, async () => {
          failures += 1;
          throw new DOMException("fixture response lost", "TimeoutError");
        });
        assert.equal((await timeout.submit(direct("baptista"))).status, "unknown");
        assert.equal((await timeout.submit(direct("baptista"))).status, "unknown");
        assert.equal(failures, 1);
        const mismatched = createBulkGatePilotProvider(spare, { ...options, profile: "beauty" }, async () =>
          Response.json({ data: { response: [{ channel: "sms", status: "accepted", number: probe.slice(1),
            message_id: "qa-mismatch", part_id: ["wrong", "qa-mismatch"] }] } }));
        assert.deepEqual(await mismatched.submit(direct("beauty")), {
          status: "unknown", messageId: "qa-mismatch", reason: "SMS_PARTS_UNVERIFIED",
        });

        const savedEnv = process.env.APP_ENV;
        try {
          process.env.APP_ENV = "production";
          assert.throws(() => createBulkGatePilotProvider(spare, { ...options, profile: "beauty" }, request), /explicit local pilot/);
        } finally {
          process.env.APP_ENV = savedEnv;
        }

        const profile = env.BUSINESS_VERTICAL === "beauty" ? "beauty" : "baptista";
        const engineQuota = await openQuota();
        try {
          const provider = createBulkGatePilotProvider(engineQuota, { ...options, profile }, request);
          const providerKey = "bulkgate-pilot";
          const businessKey = "local-bulkgate-pilot";
          const engine = createAppointmentSmsFallback(pool, provider, {
            ...policy, providerKey, businessKey, limits: { monthlyBudgetEurMicros: 51_000, segmentCostEurMicros: 17_000 },
          }, () => now);
          const qa = await fixture(engine);
          const originalName = (await pool.query("SELECT name FROM locations WHERE id=$1", [site.id])).rows[0].name;
          await pool.query("UPDATE locations SET name=$2 WHERE id=$1",
            [site.id, profile === "beauty" ? "BeautySalon, Estúdio de Estética São João" : "Baptista Barber Shop"]);
          try {
            await pool.query("UPDATE appointments SET customer_phone=$2 WHERE id=$1", [qa.appointmentId, probe]);
            await engine.setPreference(site.id, probe, true);
            await setPause(businessKey, false, providerKey);
            const results = await Promise.all([engine.canContinueToEmail(qa.eventId), engine.canContinueToEmail(qa.eventId)]);
            assert.deepEqual(results, [false, false]);
            const saved = await attempt(qa.eventId);
            assert.equal(saved.status, "accepted");
            const sent = payloads.at(-1)!;
            assert.equal(sent.id, saved.id);
            assert.equal(saved.segments, sent.segments);
            assert.equal(Number(saved.estimated_cost_eur_micros), sent.segments * 17_000);
            const timeline = await readNotificationTimeline(pool, { id: qa.appointmentId, locationId: site.id });
            assert.ok(timeline[0].activity.some(record => record.channel === "sms" && record.status === "accepted"));
            assert.doesNotMatch(JSON.stringify(timeline), /qa-message|bulkgate|credit|cost|segment/i);
            assert.equal(payloads.length, 3);
          } finally {
            await pool.query("UPDATE locations SET name=$2 WHERE id=$1", [site.id, originalName]);
          }
        } finally {
          await engineQuota.end();
        }
      } finally {
        await Promise.all([quota.end(), spare.end()]);
      }
    });

    await t.test("a text change after reservation cannot reuse the original segment reservation", async () => {
      const baselineCalls = calls.length;
      const engine = pilot({ businessKey: "qa-copy-race" }, afterReservation(async () => {
        await pool.query("UPDATE locations SET name='QA Other' WHERE id=$1", [site.id]);
      }));
      const row = await fixture(engine);
      const originalName = (await pool.query("SELECT name FROM locations WHERE id=$1", [site.id])).rows[0].name;
      try {
        await pool.query("UPDATE locations SET name='QA First' WHERE id=$1", [site.id]);
        assert.equal(await engine.canContinueToEmail(row.eventId), false);
        assert.equal((await attempt(row.eventId)).status, "suppressed");
        assert.equal(calls.length, baselineCalls);
      } finally {
        await pool.query("UPDATE locations SET name=$2 WHERE id=$1", [site.id, originalName]);
      }
    });


    await t.test("the persisted service snapshot is preferred to a renamed catalog entry", async () => {
      const engine = pilot({ businessKey: "qa-sms-service-snapshot" });
      const row = await fixture(engine);
      const { rows: [created] } = await pool.query(
        "INSERT INTO public.services(name,description,price,duration) VALUES('Catalog QA recente','QA',2000,30) RETURNING id",
      );
      await pool.query("UPDATE public.appointments SET service_id=$2,service_name_snapshot='Servi\u00e7o QA original',service_price_cents_snapshot=2000 WHERE id=$1",
        [row.appointmentId, created.id]);
      assert.equal(await engine.canContinueToEmail(row.eventId), false);
      assert.ok(calls.at(-1)?.text.includes("Servi\u00e7o QA original"));
      assert.ok(!calls.at(-1)?.text.includes("Catalog QA recente"));
    });

    await t.test("content that cannot fit releases the SMS path for email before or after reservation", async () => {
      const { rows: [location] } = await pool.query("SELECT name FROM public.locations WHERE id=$1", [site.id]);
      const overLimitName = "Estúdio " + "ã".repeat(90);
      const baselineCalls = calls.length;
      const engine = pilot({ businessKey: "qa-sms-too-long" });
      const early = await fixture(engine);
      const late = await fixture(engine);
      try {
        await pool.query("UPDATE public.locations SET name=$2 WHERE id=$1", [site.id, overLimitName]);
        assert.equal(await engine.canContinueToEmail(early.eventId), true);
        assert.equal((await attempt(early.eventId)).reason, "SMS_CONTENT_DOES_NOT_FIT");
        assert.equal((await attempt(early.eventId)).estimated_cost_eur_micros, "0");

        await pool.query("UPDATE public.locations SET name='QA Salon' WHERE id=$1", [site.id]);
        const rechecked = pilot({ businessKey: "qa-sms-too-long" }, afterReservation(async () => {
          await pool.query("UPDATE public.locations SET name=$2 WHERE id=$1", [site.id, overLimitName]);
        }));
        assert.equal(await rechecked.canContinueToEmail(late.eventId), true);
        assert.equal((await attempt(late.eventId)).status, "skipped");
        assert.equal((await attempt(late.eventId)).reason, "SMS_CONTENT_DOES_NOT_FIT");
        assert.equal((await attempt(late.eventId)).started_at, null);
        assert.equal(calls.length, baselineCalls);
      } finally {
        await pool.query("UPDATE public.locations SET name=$2 WHERE id=$1", [site.id, location.name]);
      }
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

    await t.test("contact, appointment, hourly and monthly limits remain independent", async () => {
      const firstPhone = "+447700900991";
      const otherPhone = "+447700900992";
      const limits = {
        monthlySegments: 20, monthlyBudgetEurMicros: 340_000, segmentCostEurMicros: 17_000,
        hourlyMessages: 20, dailyMessages: 20, dailyPerContact: 20, perAppointment: 20,
      };
      for (const [label, overrides, reason] of [
        ["contact", { dailyPerContact: 1 }, "CONTACT_LIMIT"],
        ["appointment", { perAppointment: 1 }, "APPOINTMENT_LIMIT"],
        ["hourly", { hourlyMessages: 1 }, "HOURLY_LIMIT"],
        ["monthly", { monthlySegments: 1 }, "MONTHLY_BUDGET_LIMIT"],
      ] as const) {
        const businessKey = "qa-independent-" + label;
        const engine = pilot({ businessKey, limits: { ...limits, ...overrides } });
        const first = await fixture(engine, site.id, "failed", firstPhone);
        assert.equal(await engine.canContinueToEmail(first.eventId), false);
        const duplicates = await Promise.all([0, 1].map(async () => {
          if (label !== "appointment") return (await fixture(engine, site.id, "failed", label === "contact" ? firstPhone : otherPhone)).eventId;
          const { rows: [event] } = await pool.query(`
            INSERT INTO appointment_notification_events(appointment_id,event_type,event_key,event_revision,
              appointment_start_time,available_at,created_at,whatsapp_status,email_status,error_code)
            VALUES($1,'appointment_updated',$2,1,$3,$4,$4,'failed','pending','META_ERROR_131026') RETURNING id
          `, [first.appointmentId, randomUUID(), first.start, now]);
          return event.id;
        }));
        assert.deepEqual(await Promise.all(duplicates.map(id => engine.canContinueToEmail(id))), [true, true]);
        for (const id of duplicates) {
          const saved = await attempt(id);
          assert.equal(saved.reason, reason);
          assert.equal(saved.started_at, null);
        }
        if (label === "monthly") {
          const { rows } = await pool.query(`
            SELECT threshold_pct FROM appointment_sms_budget_alerts WHERE business_key=$1 ORDER BY threshold_pct
          `, [businessKey]);
          assert.deepEqual(rows.map(row => row.threshold_pct), [70, 90, 100]);
        }
      }
    });

    await t.test("the local day cannot change between a reservation and SMS submission", async () => {
      let clock = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), Math.max(1, now.getUTCDate() - 1), 23, 59, 59));
      const engine = createAppointmentSmsFallback(afterReservation(async () => {
        clock = new Date(+clock + 2_000);
      }), createSimulatedSmsProvider(() => assert.fail("A reservation from yesterday must not submit")), {
        ...policy, eligibleFrom: new Date(Math.min(+clock, +now) - 86_400_000),
        businessKey: "qa-midnight", businessTimeZone: "UTC",
      }, () => clock);
      const row = await fixture(engine);
      assert.equal(await engine.canContinueToEmail(row.eventId), true);
      const saved = await attempt(row.eventId);
      assert.equal(saved.reason, "BUDGET_DAY_CHANGED");
      assert.equal(saved.started_at, null);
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

    await t.test("only one WhatsApp start can win, and a stale or manually contacted event cannot start", async () => {
      const { DatabaseStorage } = await import("../../server/storage");
      const storage = new DatabaseStorage();
      const engine = pilot({ businessKey: "qa-wa-submission-fence" });
      let submissions = 0;
      const submit = async () => ++submissions;
      async function prepare() {
        const row = await fixture(engine, site.id, "pending");
        const { rows: [snapshot] } = await pool.query(`
          UPDATE appointments SET whatsapp_opt_in=true WHERE id=$1
          RETURNING customer_phone AS "customerPhone", customer_name AS "customerName", cancel_token AS "cancelToken"
        `, [row.appointmentId]);
        assert.ok(await storage.claimAppointmentNotificationWhatsappAttempt(row.eventId));
        return { ...row, snapshot };
      }
      const current = await prepare();
      const started = await Promise.all([
        storage.startReservedNotificationWhatsapp(current.eventId, current.snapshot, submit),
        storage.startReservedNotificationWhatsapp(current.eventId, current.snapshot, submit),
      ]);
      assert.equal(started.filter(Boolean).length, 1);
      assert.equal(await started.find(Boolean)?.result, 1);
      assert.equal(await new DatabaseStorage().startReservedNotificationWhatsapp(current.eventId, current.snapshot, submit), undefined);
      const changed = await prepare();
      await pool.query("UPDATE appointments SET customer_phone='+447700900991' WHERE id=$1", [changed.appointmentId]);
      assert.equal(await storage.startReservedNotificationWhatsapp(changed.eventId, changed.snapshot, submit), undefined);
      const cancelled = await prepare();
      await pool.query("UPDATE appointments SET status='cancelled', notification_revision=2 WHERE id=$1", [cancelled.appointmentId]);
      assert.equal(await storage.startReservedNotificationWhatsapp(cancelled.eventId, cancelled.snapshot, submit), undefined);
      const handled = await prepare();
      await pool.query(`
        INSERT INTO audit_logs(actor_type, location_id, action, entity_type, entity_id, summary, metadata)
        VALUES ('admin',$1,'appointment.whatsapp_manual_contacted','appointment',$2,'QA manual contact',$3)
      `, [site.id, handled.appointmentId, JSON.stringify({ eventId: handled.eventId, locationId: site.id })]);
      assert.equal(await storage.startReservedNotificationWhatsapp(handled.eventId, handled.snapshot, submit), undefined);
      assert.equal(submissions, 1);
      const { rows } = await pool.query(`
        SELECT id, whatsapp_status, email_status FROM appointment_notification_events WHERE id=ANY($1) ORDER BY id
      `, [[changed.eventId, cancelled.eventId, handled.eventId]]);
      assert.equal(rows.length, 3);
      assert.ok(rows.every(row => row.whatsapp_status === "skipped" && row.email_status === "skipped"));
    });

    await t.test("email storage protects unresolved SMS even when the SMS adapter is absent", async () => {
      const { pool: appPool } = await import("../../server/db");
      try {
        const { DatabaseStorage } = await import("../../server/storage");
        const engine = pilot({ businessKey: "qa-email-fence" });
        const row = await fixture(engine);
        assert.equal(await engine.canContinueToEmail(row.eventId), false);
        await pool.query("UPDATE appointment_notification_events SET email_status='sending' WHERE id=$1", [row.eventId]);
        const reservation = await new DatabaseStorage().startReservedNotificationEmail(
          row.eventId, "sms@example.test", false, async () => assert.fail("Unresolved SMS must hold email"),
        );
        assert.equal(reservation, undefined);
        assert.equal((await pool.query("SELECT email_status FROM appointment_notification_events WHERE id=$1",
          [row.eventId])).rows[0].email_status, "pending");
      } finally {
        await appPool.end();
      }
    });

    await t.test("booking evidence is scoped, a refusal overrides contact opt-in and revocation wins at submission", async () => {
      const initial = calls.length;
      for (const suffix of [0,1,2,3]) {
        const phone = "+44770090086" + suffix;
        const businessKey = "qa-consent-" + suffix;
        const control = pilot({ businessKey });
        const engine = suffix === 3 ? pilot({ businessKey }, afterReservation(async () => {
          await control.setPreference(site.id, phone, false);
        })) : control;
        const row = await fixture(engine, site.id, "failed", phone, suffix !== 0);
        await pool.query("INSERT INTO appointment_channel_consents(location_id,appointment_id,source,notice_version,whatsapp_opt_in,sms_opt_in) VALUES($1,$2,'public_booking',$3,$4,$5)",
          [site.id, row.appointmentId, suffix === 2 ? 'whatsapp_v1' : 'booking_v1', suffix !== 1, suffix === 0 || suffix === 3]);
        await engine.canContinueToEmail(row.eventId);
        assert.equal(calls.length, initial + 1, "only new consent without refusal may send SMS: " + suffix);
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
