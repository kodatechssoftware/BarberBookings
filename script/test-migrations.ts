import assert from "node:assert/strict";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { boolean, integer, pgSchema, text, timestamp } from "drizzle-orm/pg-core";
import { asc } from "drizzle-orm";
import { getMigrationLocationConfig, migrationChecksum, runSchemaMigrations } from "../server/migrations";
import { calculateAppointmentsFinancials } from "../server/appointment-finance";
import { stopEmbeddedPostgres } from "./embedded-postgres-lifecycle";

async function availablePort() {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

assert.throws(() => getMigrationLocationConfig({ NODE_ENV: "production", APP_ENV: "production" }), /name and address/);
assert.throws(() => getMigrationLocationConfig({ NODE_ENV: "production", APP_ENV: "production",
  MIGRATION_DEFAULT_LOCATION_NAME: "Loja", MIGRATION_DEFAULT_LOCATION_ADDRESS: "Morada",
  MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Invalid/Timezone" }), /TIME_ZONE is invalid/);
assert.equal(migrationChecksum("SELECT 1;\nSELECT 2;\n"), migrationChecksum("SELECT 1;\r\nSELECT 2;\r\n"));

const databaseDir = await mkdtemp(path.join(tmpdir(), "barberbookings-pg-"));
const preCategoriesMigrationsDirectory = await mkdtemp(path.join(tmpdir(), "barberbookings-migrations-before-categories-"));
const preCustomerNotesMigrationsDirectory = await mkdtemp(path.join(tmpdir(), "barberbookings-migrations-before-customer-notes-"));
const preServiceTermsMigrationsDirectory = await mkdtemp(path.join(tmpdir(), "barberbookings-migrations-before-service-terms-"));
const preExtrasMigrationsDirectory = await mkdtemp(path.join(tmpdir(), "barberbookings-migrations-before-extras-"));
const preCustomerNoteIdentityMigrationsDirectory = await mkdtemp(path.join(tmpdir(), "barberbookings-migrations-before-customer-note-identity-"));
const preVoucherPaymentMigrationsDirectory = await mkdtemp(path.join(tmpdir(), "barberbookings-migrations-before-voucher-payment-"));
const recurringOnlyMigrationsDirectory = await mkdtemp(path.join(tmpdir(), "barberbookings-migrations-recurring-only-"));
const reminderOnlyMigrationsDirectory = await mkdtemp(path.join(tmpdir(), "barberbookings-migrations-reminder-only-"));
const productionBaselineDirectory = await mkdtemp(path.join(tmpdir(), "baptista-production-ledger-"));
const migrationsDirectory = path.resolve(process.cwd(), "migrations");
for (const file of [
  "0001_multi_location_foundation.sql",
  "0002_whatsapp_messages.sql",
  "0003_appointment_notification_outbox.sql",
  "0004_appointment_series.sql",
]) {
  await copyFile(path.join(migrationsDirectory, file), path.join(preCategoriesMigrationsDirectory, file));
  await copyFile(path.join(migrationsDirectory, file), path.join(preCustomerNotesMigrationsDirectory, file));
  await copyFile(path.join(migrationsDirectory, file), path.join(preServiceTermsMigrationsDirectory, file));
}
await copyFile(
  path.join(migrationsDirectory, "0005_service_categories.sql"),
  path.join(preCustomerNotesMigrationsDirectory, "0005_service_categories.sql"),
);
for (const file of ["0005_service_categories.sql", "0006_customer_notes_location.sql"]) {
  await copyFile(path.join(migrationsDirectory, file), path.join(preServiceTermsMigrationsDirectory, file));
}
for (const file of [
  "0001_multi_location_foundation.sql",
  "0002_whatsapp_messages.sql",
  "0003_appointment_notification_outbox.sql",
  "0004_appointment_series.sql",
  "0005_service_categories.sql",
  "0006_customer_notes_location.sql",
  "0007_appointment_service_snapshots.sql",
]) {
  await copyFile(path.join(migrationsDirectory, file), path.join(preExtrasMigrationsDirectory, file));
}
for (const file of [
  "0001_multi_location_foundation.sql",
  "0002_whatsapp_messages.sql",
  "0003_appointment_notification_outbox.sql",
  "0004_appointment_series.sql",
  "0005_service_categories.sql",
  "0006_customer_notes_location.sql",
  "0007_appointment_service_snapshots.sql",
  "0008_appointment_extras.sql",
]) {
  await copyFile(path.join(migrationsDirectory, file), path.join(preCustomerNoteIdentityMigrationsDirectory, file));
}
for (const file of [
  "0001_multi_location_foundation.sql",
  "0002_whatsapp_messages.sql",
  "0003_appointment_notification_outbox.sql",
  "0004_appointment_series.sql",
  "0005_service_categories.sql",
  "0006_customer_notes_location.sql",
  "0007_appointment_service_snapshots.sql",
  "0008_appointment_extras.sql",
  "0009_customer_notes_contact_identity.sql",
]) {
  await copyFile(path.join(migrationsDirectory, file), path.join(preVoucherPaymentMigrationsDirectory, file));
}
await copyFile(
  path.join(migrationsDirectory, "0018_recurring_expense_management.sql"),
  path.join(recurringOnlyMigrationsDirectory, "0018_recurring_expense_management.sql"),
);
await copyFile(
  path.join(migrationsDirectory, "0019_appointment_reminder_schedule.sql"),
  path.join(reminderOnlyMigrationsDirectory, "0019_appointment_reminder_schedule.sql"),
);
const port = await availablePort();
const embedded = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "migration-test", persistent: false,
  onLog: () => undefined, onError: () => undefined });
let pool: pg.Pool | undefined;
let applicationPool: pg.Pool | undefined;
try {
  await embedded.initialise();
  await embedded.start();
  const serverUrl = `postgresql://postgres:migration-test@127.0.0.1:${port}/`;
  const bootstrapPool = new pg.Pool({ connectionString: `${serverUrl}postgres` });
  await bootstrapPool.query(
    "CREATE DATABASE migration_test ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0",
  );
  await bootstrapPool.end();
  const databaseUrl = `${serverUrl}migration_test`;
  pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  const schema = "main_fixture";
  const table = (name: string) => `"${schema}"."${name}"`;
  await pool.query(`CREATE SCHEMA "${schema}"`);
  await pool.query(`
    CREATE TABLE ${table("barbers")} (
      id serial PRIMARY KEY, name text NOT NULL, specialty text NOT NULL, bio text, avatar text,
      email text, password text, color text NOT NULL DEFAULT '#D4AF37', is_visible boolean DEFAULT true
    );
    CREATE TABLE ${table("services")} (
      id serial PRIMARY KEY, name text NOT NULL, description text, agenda_label text,
      price integer NOT NULL, duration integer NOT NULL, is_visible boolean DEFAULT true
    );
    CREATE TABLE ${table("appointments")} (
      id serial PRIMARY KEY, barber_id integer NOT NULL REFERENCES ${table("barbers")}(id),
      service_id integer REFERENCES ${table("services")}(id), start_time timestamp NOT NULL,
      customer_name text NOT NULL, customer_email text, customer_phone text NOT NULL,
      duration_minutes integer NOT NULL DEFAULT 30, status text NOT NULL DEFAULT 'booked',
      cancel_token text NOT NULL, cancelled_at timestamp, payment_method text NOT NULL DEFAULT 'pending',
      deposit_required boolean NOT NULL DEFAULT false, deposit_reason text, created_at timestamp DEFAULT now(),
      CONSTRAINT appointments_payment_method_check
        CHECK (payment_method IN ('pending', 'cash', 'card', 'gift'))
    );
    CREATE TABLE ${table("shop_availability")} (
      id serial PRIMARY KEY, day_of_week integer NOT NULL, start_time text NOT NULL,
      end_time text NOT NULL, is_open boolean NOT NULL DEFAULT true
    );
    CREATE TABLE ${table("barber_availability")} (
      id serial PRIMARY KEY, barber_id integer NOT NULL REFERENCES ${table("barbers")}(id),
      day_of_week integer NOT NULL, start_time text NOT NULL, end_time text NOT NULL,
      is_working boolean NOT NULL DEFAULT true
    );
    CREATE TABLE ${table("barber_services")} (
      barber_id integer NOT NULL REFERENCES ${table("barbers")}(id),
      service_id integer NOT NULL REFERENCES ${table("services")}(id), PRIMARY KEY (barber_id, service_id)
    );
    CREATE TABLE ${table("customer_notes")} (
      id serial PRIMARY KEY, phone text NOT NULL, customer_name_key text NOT NULL DEFAULT '', email text,
      notes text NOT NULL DEFAULT '', created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE ${table("audit_logs")} (
      id serial PRIMARY KEY, actor_type text NOT NULL, actor_id integer, actor_name text,
      action text NOT NULL, entity_type text NOT NULL, entity_id integer,
      summary text NOT NULL, metadata text, created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX customer_notes_phone_name_idx
      ON ${table("customer_notes")} (phone, customer_name_key);
    CREATE TABLE ${table("blacklist")} (id serial PRIMARY KEY, email text, phone text NOT NULL, reason text, created_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE ${table("business_expenses")} (
      id serial PRIMARY KEY, category text NOT NULL, description text NOT NULL, amount_cents integer NOT NULL,
      expense_date timestamp NOT NULL, recurrence text NOT NULL DEFAULT 'once', notes text,
      created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    INSERT INTO ${table("barbers")} (name, specialty) VALUES ('Barbeiro original', 'Corte');
    INSERT INTO ${table("services")} (name, description, agenda_label, price, duration, is_visible) VALUES
      ('Serviço original', 'Descrição original', 'Original', 1500, 30, true),
      ('Serviço oculto', 'Mantém todos os campos', NULL, 2750, 75, false);
    INSERT INTO ${table("appointments")} (barber_id, service_id, start_time, customer_name, customer_email, customer_phone, cancel_token)
      VALUES (1, 1, '2030-09-09 13:30:00', 'Cliente original', 'cliente@example.test', '910000000', 'token-fixture');
    INSERT INTO ${table("appointments")} (barber_id, start_time, customer_name, customer_phone, cancel_token)
      VALUES (1, '2030-09-09 15:00:00', 'BLOQUEIO MANUAL', '', 'block-fixture');
    INSERT INTO ${table("shop_availability")} (day_of_week, start_time, end_time) VALUES (1, '09:00', '19:00');
    INSERT INTO ${table("barber_availability")} (barber_id, day_of_week, start_time, end_time) VALUES (1, 1, '09:00', '18:00');
    INSERT INTO ${table("barber_services")} VALUES (1, 1);
    INSERT INTO ${table("customer_notes")} (phone, customer_name_key, email, notes) VALUES ('910000000', 'cliente original', 'cliente@example.test', 'Nota existente');
    INSERT INTO ${table("audit_logs")} (actor_type, actor_name, action, entity_type, entity_id, summary, metadata)
      VALUES ('admin', 'Administrador', 'appointment.created', 'appointment', 1, 'Marcação existente', '{"fixture":true}');
    INSERT INTO ${table("blacklist")} (phone, reason) VALUES ('919999999', 'Teste existente');
    INSERT INTO ${table("business_expenses")} (category, description, amount_cents, expense_date) VALUES ('rent', 'Renda existente', 50000, '2030-09-01');
  `);

  const preservedTables = ["barbers", "services", "appointments", "shop_availability", "barber_availability",
    "barber_services", "customer_notes", "audit_logs", "blacklist", "business_expenses"];
  const legacyServicesBefore = (await pool.query(`
    SELECT id, name, description, agenda_label, price, duration, is_visible
    FROM ${table("services")} ORDER BY id
  `)).rows;
  const legacyCustomerNoteBefore = (await pool.query(`
    SELECT id, phone, customer_name_key, email, notes, created_at, updated_at
    FROM ${table("customer_notes")} WHERE phone = '910000000'
  `)).rows[0];
  const countsBeforeFoundationMigrations = new Map<string, number>();
  for (const name of preservedTables) {
    countsBeforeFoundationMigrations.set(name, Number((await pool.query(`SELECT count(*) AS count FROM ${table(name)}`)).rows[0].count));
  }

  const environment = {
    NODE_ENV: "production", APP_ENV: "production",
    MIGRATION_DEFAULT_LOCATION_NAME: "Baptista Barber Shop",
    MIGRATION_DEFAULT_LOCATION_ADDRESS: "Rua validada, Lisboa",
    MIGRATION_DEFAULT_LOCATION_TIME_ZONE: "Europe/Lisbon",
    MIGRATION_DEFAULT_LOCATION_MAP_URL: "https://maps.example.test/shop",
  };
  const freshSchema = "fresh_fixture";
  const freshTable = (name: string) => `"${freshSchema}"."${name}"`;
  await pool.query(`CREATE SCHEMA "${freshSchema}"`);
  for (const name of preservedTables) {
    await pool.query(`CREATE TABLE ${freshTable(name)} (LIKE ${table(name)} INCLUDING ALL)`);
  }
  const freshRun = await runSchemaMigrations(pool, {
    schemaName: freshSchema,
    environment,
    migrationsDirectory,
  });
  assert.equal(freshRun.applied.length, 22);
  assert.ok(freshRun.applied.includes("0037_public_booking_recovery.sql"));
  assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM ${freshTable("appointments")}`)).rows[0].count), 0);
  assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM ${freshTable("extra_definitions")}`)).rows[0].count), 0);
  assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM ${freshTable("appointment_extras")}`)).rows[0].count), 0);
  const freshExtrasColumns = (await pool.query(`
    SELECT column_name, is_nullable
    FROM information_schema.columns
    WHERE table_schema = $1 AND table_name = 'extra_definitions'
  `, [freshSchema])).rows;
  assert.ok(freshExtrasColumns.some((column) => column.column_name === "pricing_mode" && column.is_nullable === "NO"));
  assert.ok(freshExtrasColumns.some((column) => column.column_name === "amount_cents" && column.is_nullable === "YES"));
  const freshReminderColumn = (await pool.query(`
    SELECT is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = $1 AND table_name = 'appointment_notification_events' AND column_name = 'available_at'
  `, [freshSchema])).rows[0];
  assert.equal(freshReminderColumn?.is_nullable, "NO");
  assert.match(freshReminderColumn?.column_default || "", /now\(\)/);
  const secondFreshRun = await runSchemaMigrations(pool, {
    schemaName: freshSchema,
    environment,
    migrationsDirectory,
  });
  assert.equal(secondFreshRun.applied.length, 0);
  assert.equal(secondFreshRun.alreadyApplied, 22);

  const recurringRollbackSchema = "recurring_expense_rollback_fixture";
  await pool.query(`
    CREATE SCHEMA "${recurringRollbackSchema}";
    CREATE TABLE "${recurringRollbackSchema}".locations (id integer PRIMARY KEY);
    CREATE TABLE "${recurringRollbackSchema}".business_expense_recurring_series (id integer PRIMARY KEY);
  `);
  await assert.rejects(
    runSchemaMigrations(pool, {
      schemaName: recurringRollbackSchema,
      environment,
      migrationsDirectory: recurringOnlyMigrationsDirectory,
    }),
    /location_id/,
    "migration 0018 must fail transactionally when the target schema has an incompatible partial table",
  );
  assert.equal(Number((await pool.query(`
    SELECT count(*) AS count
    FROM "${recurringRollbackSchema}".schema_migrations
    WHERE name = '0018_recurring_expense_management.sql'
  `)).rows[0].count), 0, "a failed 0018 migration must not be recorded");

  const reminderRollbackSchema = "appointment_reminder_rollback_fixture";
  await pool.query(`
    CREATE SCHEMA "${reminderRollbackSchema}";
    CREATE TABLE "${reminderRollbackSchema}".appointment_notification_events (
      id integer PRIMARY KEY,
      created_at timestamp,
      processing_completed_at timestamp,
      available_at integer
    );
  `);
  await assert.rejects(
    runSchemaMigrations(pool, {
      schemaName: reminderRollbackSchema,
      environment,
      migrationsDirectory: reminderOnlyMigrationsDirectory,
    }),
    /available_at|COALESCE|timestamp/i,
    "migration 0019 must fail transactionally when available_at has an incompatible legacy type",
  );
  assert.equal((await pool.query(`
    SELECT data_type
    FROM information_schema.columns
    WHERE table_schema = $1 AND table_name = 'appointment_notification_events' AND column_name = 'available_at'
  `, [reminderRollbackSchema])).rows[0]?.data_type, "integer");
  assert.equal(Number((await pool.query(`
    SELECT count(*) AS count
    FROM "${reminderRollbackSchema}".schema_migrations
    WHERE name = '0019_appointment_reminder_schedule.sql'
  `)).rows[0].count), 0, "a failed 0019 migration must not be recorded");
  assert.equal(Number((await pool.query(`
    SELECT count(*) AS count
    FROM information_schema.tables
    WHERE table_schema = $1 AND table_name = 'business_expense_recurring_versions'
  `, [recurringRollbackSchema])).rows[0].count), 0,
  "a failed 0018 migration must roll back every object created after the incompatible table");

  const foundationRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preCategoriesMigrationsDirectory,
  });
  assert.deepEqual(foundationRun.applied, [
    "0001_multi_location_foundation.sql", "0002_whatsapp_messages.sql",
    "0003_appointment_notification_outbox.sql", "0004_appointment_series.sql",
  ]);

  for (const name of preservedTables) {
    assert.equal(
      Number((await pool.query(`SELECT count(*) AS count FROM ${table(name)}`)).rows[0].count),
      countsBeforeFoundationMigrations.get(name),
      `${name} row count after migrations 0001-0004`,
    );
  }
  const defaultLocation = (await pool.query(`SELECT * FROM ${table("locations")} WHERE is_default = true`)).rows[0];
  assert.equal(defaultLocation.name, environment.MIGRATION_DEFAULT_LOCATION_NAME);
  assert.equal(defaultLocation.address, environment.MIGRATION_DEFAULT_LOCATION_ADDRESS);
  assert.equal(defaultLocation.timezone, environment.MIGRATION_DEFAULT_LOCATION_TIME_ZONE);
  for (const name of ["appointments", "shop_availability", "barber_availability", "business_expenses"]) {
    const result = await pool.query(`SELECT count(*) AS total, count(*) FILTER (WHERE location_id = $1) AS assigned FROM ${table(name)}`, [defaultLocation.id]);
    assert.equal(result.rows[0].assigned, result.rows[0].total, `${name} default location backfill`);
  }
  assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM ${table("barber_locations")} WHERE location_id = $1`, [defaultLocation.id])).rows[0].count), 1);
  assert.equal(
    Number((await pool.query(`SELECT count(*) AS count FROM ${table("service_locations")} WHERE location_id = $1`, [defaultLocation.id])).rows[0].count),
    legacyServicesBefore.length,
  );

  // Reproduce the actual release boundary: Production already has migrations
  // 0001-0004 and representative operational data when 0005 is applied.
  await pool.query(`
    INSERT INTO ${table("appointment_series")} (
      id, location_id, barber_id, service_id, customer_name, customer_email, customer_phone,
      whatsapp_opt_in, interval_weeks, duration_months, occurrence_count, first_start_time
    ) VALUES (
      'series-fixture', ${Number(defaultLocation.id)}, 1, 1, 'Cliente série',
      'serie@example.test', '910000000', true, 1, 1, 2, '2031-01-02 10:00:00'
    );
    INSERT INTO ${table("appointments")} (
      barber_id, service_id, start_time, customer_name, customer_email, customer_phone,
      cancel_token, location_id, series_id, series_occurrence_index, payment_method,
      deposit_required, reschedule_revision, notification_revision, whatsapp_opt_in
    ) VALUES
      (1, 1, '2031-01-02 10:00:00', 'Cliente série', 'serie@example.test', '910000000',
        'series-token-1', ${Number(defaultLocation.id)}, 'series-fixture', 0, 'cash', true, 2, 3, true),
      (1, 1, '2031-01-09 10:00:00', 'Cliente série', 'serie@example.test', '910000000',
        'series-token-2', ${Number(defaultLocation.id)}, 'series-fixture', 1, 'card', false, 1, 2, true);
    INSERT INTO ${table("appointment_notification_events")} (
      series_id, event_type, event_revision, event_key, appointment_start_time, payload_snapshot
    ) VALUES ('series-fixture', 'appointment_recurring_confirmation', 1,
      'series:series-fixture:recurring_confirmation:1', '2031-01-02 10:00:00', '{"schemaVersion":1}'::jsonb);
    INSERT INTO ${table("whatsapp_messages")} (
      appointment_id, message_type, phone, provider_message_id, status, provider_status
    ) VALUES (1, 'appointment_confirmation', '910000000', 'wamid.migration-fixture', 'sent', 'delivered');
    INSERT INTO ${table("meta_webhook_receipts")} (
      receipt_key, provider_message_id, status, waba_id, phone_number_id, payload_summary
    ) VALUES ('migration-fixture-receipt', 'wamid.migration-fixture', 'delivered', 'waba', 'phone', '{"fixture":true}');
  `);

  const releaseDataQueries = {
    locations: `SELECT * FROM ${table("locations")} ORDER BY id`,
    barbers: `SELECT * FROM ${table("barbers")} ORDER BY id`,
    services: `SELECT id, name, description, agenda_label, price, duration, is_visible FROM ${table("services")} ORDER BY id`,
    appointments: `SELECT * FROM ${table("appointments")} ORDER BY id`,
    appointmentSeries: `SELECT * FROM ${table("appointment_series")} ORDER BY id`,
    shopAvailability: `SELECT * FROM ${table("shop_availability")} ORDER BY id`,
    barberAvailability: `SELECT * FROM ${table("barber_availability")} ORDER BY id`,
    barberServices: `SELECT * FROM ${table("barber_services")} ORDER BY barber_id, service_id`,
    barberLocations: `SELECT * FROM ${table("barber_locations")} ORDER BY barber_id, location_id`,
    serviceLocations: `SELECT * FROM ${table("service_locations")} ORDER BY service_id, location_id`,
    customerNotes: `SELECT * FROM ${table("customer_notes")} ORDER BY id`,
    auditLogs: `SELECT * FROM ${table("audit_logs")} ORDER BY id`,
    blacklist: `SELECT * FROM ${table("blacklist")} ORDER BY id`,
    businessExpenses: `SELECT * FROM ${table("business_expenses")} ORDER BY id`,
    whatsappMessages: `SELECT * FROM ${table("whatsapp_messages")} ORDER BY id`,
    notificationEvents: `SELECT * FROM ${table("appointment_notification_events")} ORDER BY id`,
    webhookReceipts: `SELECT * FROM ${table("meta_webhook_receipts")} ORDER BY id`,
  } as const;
  async function captureReleaseData() {
    return Object.fromEntries(await Promise.all(Object.entries(releaseDataQueries).map(async ([name, sql]) => [
      name,
      (await pool!.query(sql)).rows,
    ]))) as Record<keyof typeof releaseDataQueries, Record<string, unknown>[]>;
  }
  function withoutRecurringExpenseColumns(data: Awaited<ReturnType<typeof captureReleaseData>>) {
    return {
      ...data,
      businessExpenses: data.businessExpenses.map(({
        recurring_series_id: _seriesId,
        recurring_version_id: _versionId,
        scheduled_date: _scheduledDate,
        is_occurrence_override: _isOverride,
        ...expense
      }) => expense),
    };
  }
  function withoutReminderScheduleColumn(data: Awaited<ReturnType<typeof captureReleaseData>>) {
    return {
      ...data,
      notificationEvents: data.notificationEvents.map(({
        available_at: _availableAt,
        ...event
      }) => event),
    };
  }
  const releaseDataBeforeCategoryMigration = await captureReleaseData();
  const rollbackSchema = pgSchema(schema);
  const rollbackAppointmentsTable = rollbackSchema.table("appointments", {
    id: integer("id").notNull(),
    locationId: integer("location_id").notNull(),
    barberId: integer("barber_id").notNull(),
    serviceId: integer("service_id"),
    startTime: timestamp("start_time").notNull(),
    durationMinutes: integer("duration_minutes").notNull(),
    status: text("status").notNull(),
    paymentMethod: text("payment_method").notNull(),
    cancelToken: text("cancel_token").notNull(),
    depositRequired: boolean("deposit_required").notNull(),
    rescheduleRevision: integer("reschedule_revision").notNull(),
    notificationRevision: integer("notification_revision").notNull(),
    whatsappOptIn: boolean("whatsapp_opt_in").notNull(),
  });
  const rollbackAppointmentsBeforeCategoryMigration = await drizzle(pool).select()
    .from(rollbackAppointmentsTable).orderBy(asc(rollbackAppointmentsTable.id));

  const categoryRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preCustomerNotesMigrationsDirectory,
  });
  assert.deepEqual(categoryRun.applied, ["0005_service_categories.sql"]);
  assert.equal(categoryRun.alreadyApplied, 4);
  const releaseDataAfterCategoryMigration = await captureReleaseData();
  assert.deepEqual(
    releaseDataAfterCategoryMigration,
    releaseDataBeforeCategoryMigration,
    "migration 0005 must preserve every representative operational value byte-for-byte",
  );

  const secondCategoryRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preCustomerNotesMigrationsDirectory,
  });
  assert.equal(secondCategoryRun.applied.length, 0);
  assert.equal(secondCategoryRun.alreadyApplied, 5);
  assert.deepEqual(
    await captureReleaseData(),
    releaseDataAfterCategoryMigration,
    "controlled migration re-execution must not mutate operational data",
  );

  const migratedServices = (await pool.query(`
    SELECT id, name, description, agenda_label, price, duration, is_visible, category_id
    FROM ${table("services")} ORDER BY id
  `)).rows;
  assert.deepEqual(
    migratedServices.map(({ category_id: _categoryId, ...service }) => service),
    legacyServicesBefore,
    "service values and legacy ordering must remain unchanged",
  );
  assert.ok(migratedServices.every((service) => service.category_id === null),
    "pre-category services must remain uncategorized");
  assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM ${table("service_categories")}`)).rows[0].count), 0,
    "the migration must not create or infer categories");
  // This is the exact projection used by pre-category code. It must remain readable
  // after the additive migration and return the same shape and values.
  const legacyProjectionAfter = (await pool.query(`
    SELECT id, name, description, agenda_label, price, duration, is_visible
    FROM ${table("services")} ORDER BY id
  `)).rows;
  assert.deepEqual(legacyProjectionAfter, legacyServicesBefore, "pre-category code projection must remain compatible");
  const legacySchema = pgSchema(schema);
  const legacyServicesTable = legacySchema.table("services", {
    id: integer("id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    agendaLabel: text("agenda_label"),
    price: integer("price").notNull(),
    duration: integer("duration").notNull(),
    isVisible: boolean("is_visible"),
  });
  const legacyDrizzleRead = await drizzle(pool).select().from(legacyServicesTable).orderBy(asc(legacyServicesTable.id));
  assert.deepEqual(legacyDrizzleRead.map((service) => ({
    id: service.id,
    name: service.name,
    description: service.description,
    agenda_label: service.agendaLabel,
    price: service.price,
    duration: service.duration,
    is_visible: service.isVisible,
  })), legacyServicesBefore, "the pre-category Drizzle model must read the migrated services table unchanged");
  const legacyAppointmentsTable = legacySchema.table("appointments", {
    id: integer("id").notNull(),
    locationId: integer("location_id").notNull(),
    barberId: integer("barber_id").notNull(),
    serviceId: integer("service_id"),
    startTime: timestamp("start_time").notNull(),
    durationMinutes: integer("duration_minutes").notNull(),
    status: text("status").notNull(),
    paymentMethod: text("payment_method").notNull(),
    cancelToken: text("cancel_token").notNull(),
    depositRequired: boolean("deposit_required").notNull(),
    rescheduleRevision: integer("reschedule_revision").notNull(),
    notificationRevision: integer("notification_revision").notNull(),
    whatsappOptIn: boolean("whatsapp_opt_in").notNull(),
  });
  const legacyAppointmentsRead = await drizzle(pool).select().from(legacyAppointmentsTable)
    .orderBy(asc(legacyAppointmentsTable.id));
  assert.deepEqual(
    legacyAppointmentsRead,
    rollbackAppointmentsBeforeCategoryMigration,
    "the pre-category appointment model must read every critical field unchanged after migration 0005",
  );

  await pool.query(`
    INSERT INTO ${table("customer_notes")} (
      phone, customer_name_key, email, notes, created_at, updated_at
    ) VALUES (
      '920000000', 'cliente release', 'release@example.test', 'Nota criada após 0005',
      '2030-08-01 10:15:00', '2030-08-02 11:30:00'
    )
  `);
  const releaseDataBeforeCustomerNotesMigration = await captureReleaseData();
  const customerNotesRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preServiceTermsMigrationsDirectory,
  });
  assert.deepEqual(customerNotesRun.applied, ["0006_customer_notes_location.sql"]);
  assert.equal(customerNotesRun.alreadyApplied, 5);
  const releaseDataAfterCustomerNotesMigration = await captureReleaseData();
  const { customerNotes: customerNotesBefore, ...unrelatedDataBeforeCustomerNotesMigration } = releaseDataBeforeCustomerNotesMigration;
  const { customerNotes: customerNotesAfter, ...unrelatedDataAfterCustomerNotesMigration } = releaseDataAfterCustomerNotesMigration;
  assert.deepEqual(
    unrelatedDataAfterCustomerNotesMigration,
    unrelatedDataBeforeCustomerNotesMigration,
    "migration 0006 must not alter unrelated operational entities",
  );
  assert.deepEqual(
    customerNotesAfter.map(({ location_id: _locationId, ...note }) => note),
    customerNotesBefore,
    "migration 0006 must preserve customer note contents and timestamps byte-for-byte",
  );
  const secondCustomerNotesRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preServiceTermsMigrationsDirectory,
  });
  assert.equal(secondCustomerNotesRun.applied.length, 0);
  assert.equal(secondCustomerNotesRun.alreadyApplied, 6);
  assert.deepEqual(
    await captureReleaseData(),
    releaseDataAfterCustomerNotesMigration,
    "controlled migration re-execution must not mutate operational data",
  );

  assert.equal((await pool.query(`SELECT customer_name FROM ${table("appointments")} WHERE cancel_token = 'token-fixture'`)).rows[0].customer_name, "Cliente original");
  assert.equal((await pool.query(`SELECT notes FROM ${table("customer_notes")} WHERE phone = '910000000'`)).rows[0].notes, "Nota existente");
  const migratedCustomerNote = (await pool.query(`
    SELECT id, location_id, phone, customer_name_key, email, notes, created_at, updated_at
    FROM ${table("customer_notes")} WHERE phone = '910000000'
  `)).rows[0];
  assert.equal(migratedCustomerNote.location_id, defaultLocation.id);
  const { location_id: _noteLocationId, ...legacyCustomerNoteFields } = migratedCustomerNote;
  assert.deepEqual(legacyCustomerNoteFields, legacyCustomerNoteBefore,
    "customer note contents and timestamps must remain byte-for-byte unchanged");
  const noteLocationCounts = (await pool.query(`
    SELECT count(*) AS total,
      count(*) FILTER (WHERE location_id = $1) AS assigned,
      count(*) FILTER (WHERE location_id IS NULL) AS orphaned
    FROM ${table("customer_notes")}
  `, [defaultLocation.id])).rows[0];
  assert.equal(noteLocationCounts.assigned, noteLocationCounts.total,
    "all legacy customer notes must be assigned deterministically to the default location");
  assert.equal(Number(noteLocationCounts.orphaned), 0, "migration 0006 must not leave orphaned customer notes");
  assert.equal((await pool.query(`
    SELECT is_nullable FROM information_schema.columns
    WHERE table_schema = $1 AND table_name = 'customer_notes' AND column_name = 'location_id'
  `, [schema])).rows[0].is_nullable, "NO", "customer_notes.location_id must be NOT NULL");
  assert.equal(Number((await pool.query(`
    SELECT count(*) AS count
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = $1 AND t.relname = 'customer_notes'
      AND c.conname = 'customer_notes_location_id_fkey' AND c.contype = 'f'
  `, [schema])).rows[0].count), 1, "customer_notes.location_id must keep its foreign key");
  assert.equal((await pool.query(`SELECT description FROM ${table("business_expenses")} WHERE amount_cents = 50000`)).rows[0].description, "Renda existente");
  const migratedAppointment = (await pool.query(`
    SELECT reschedule_revision, notification_revision, whatsapp_opt_in, whatsapp_opt_in_at,
      series_id, series_occurrence_index
    FROM ${table("appointments")} WHERE cancel_token = 'token-fixture'
  `)).rows[0];
  assert.deepEqual(migratedAppointment, {
    reschedule_revision: 0, notification_revision: 0, whatsapp_opt_in: false,
    whatsapp_opt_in_at: null, series_id: null, series_occurrence_index: null,
  });

  const releaseDataBeforeServiceTermsMigration = await captureReleaseData();
  const serviceTermsRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preExtrasMigrationsDirectory,
  });
  assert.deepEqual(serviceTermsRun.applied, ["0007_appointment_service_snapshots.sql"]);
  assert.equal(serviceTermsRun.alreadyApplied, 6);
  const releaseDataAfterServiceTermsMigration = await captureReleaseData();
  const {
    appointments: appointmentsBeforeServiceTermsMigration,
    ...unrelatedDataBeforeServiceTermsMigration
  } = releaseDataBeforeServiceTermsMigration;
  const {
    appointments: appointmentsAfterServiceTermsMigration,
    ...unrelatedDataAfterServiceTermsMigration
  } = releaseDataAfterServiceTermsMigration;
  assert.deepEqual(
    unrelatedDataAfterServiceTermsMigration,
    unrelatedDataBeforeServiceTermsMigration,
    "migration 0007 must not alter any unrelated operational entity",
  );
  assert.deepEqual(
    appointmentsAfterServiceTermsMigration.map((appointment) => {
      const {
        service_name_snapshot: _serviceNameSnapshot,
        service_price_cents_snapshot: _servicePriceSnapshot,
        manual_outside_hours: _manualOutsideHours,
        ...legacyFields
      } = appointment;
      return legacyFields;
    }),
    appointmentsBeforeServiceTermsMigration,
    "migration 0007 must preserve every legacy appointment value byte-for-byte",
  );
  for (const appointment of appointmentsAfterServiceTermsMigration) {
    assert.equal(appointment.service_name_snapshot, null);
    assert.equal(appointment.service_price_cents_snapshot, null);
    assert.equal(appointment.manual_outside_hours, false);
  }
  const legacyAppointmentsReadAfterServiceTerms = await drizzle(pool).select()
    .from(rollbackAppointmentsTable).orderBy(asc(rollbackAppointmentsTable.id));
  assert.deepEqual(
    legacyAppointmentsReadAfterServiceTerms,
    rollbackAppointmentsBeforeCategoryMigration,
    "the previous appointment model must remain readable after migration 0007",
  );
  await assert.rejects(pool.query(`
    INSERT INTO ${table("appointments")} (
      barber_id, service_id, start_time, customer_name, customer_phone, cancel_token, location_id,
      service_name_snapshot, service_price_cents_snapshot
    ) VALUES (1, 1, '2032-01-01 10:00:00', 'Par inválido', '910000001', 'invalid-pair', $1, 'Corte', NULL)
  `, [defaultLocation.id]), (error: any) => error?.code === "23514");
  await assert.rejects(pool.query(`
    INSERT INTO ${table("appointments")} (
      barber_id, service_id, start_time, customer_name, customer_phone, cancel_token, location_id,
      service_name_snapshot, service_price_cents_snapshot
    ) VALUES (1, 1, '2032-01-01 11:00:00', 'Nome inválido', '910000002', 'invalid-name', $1, '   ', 1000)
  `, [defaultLocation.id]), (error: any) => error?.code === "23514");
  await assert.rejects(pool.query(`
    INSERT INTO ${table("appointments")} (
      barber_id, service_id, start_time, customer_name, customer_phone, cancel_token, location_id,
      service_name_snapshot, service_price_cents_snapshot
    ) VALUES (1, 1, '2032-01-01 12:00:00', 'Preço inválido', '910000003', 'invalid-price', $1, 'Corte', -1)
  `, [defaultLocation.id]), (error: any) => error?.code === "23514");
  await pool.query(`
    INSERT INTO ${table("appointments")} (
      barber_id, service_id, start_time, customer_name, customer_phone, cancel_token, location_id,
      service_name_snapshot, service_price_cents_snapshot, manual_outside_hours
    ) VALUES (1, 1, '2032-01-01 13:00:00', 'Preço zero', '910000004', 'valid-zero-price', $1, 'Corte oferta', 0, true)
  `, [defaultLocation.id]);
  const zeroPriceSnapshot = (await pool.query(`
    SELECT service_name_snapshot, service_price_cents_snapshot, manual_outside_hours
    FROM ${table("appointments")} WHERE cancel_token = 'valid-zero-price'
  `)).rows[0];
  assert.deepEqual(zeroPriceSnapshot, {
    service_name_snapshot: "Corte oferta",
    service_price_cents_snapshot: 0,
    manual_outside_hours: true,
  });
  await pool.query(`DELETE FROM ${table("appointments")} WHERE cancel_token = 'valid-zero-price'`);
  const releaseDataAfterConstraintChecks = await captureReleaseData();
  assert.deepEqual(releaseDataAfterConstraintChecks, releaseDataAfterServiceTermsMigration);
  const secondServiceTermsRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preExtrasMigrationsDirectory,
  });
  assert.equal(secondServiceTermsRun.applied.length, 0);
  assert.equal(secondServiceTermsRun.alreadyApplied, 7);
  assert.deepEqual(
    await captureReleaseData(),
    releaseDataAfterServiceTermsMigration,
    "controlled migration 0007 re-execution must not mutate operational data",
  );
  const releaseDataBeforeExtrasMigration = await captureReleaseData();
  const extrasRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preCustomerNoteIdentityMigrationsDirectory,
  });
  assert.deepEqual(extrasRun.applied, ["0008_appointment_extras.sql"]);
  assert.equal(extrasRun.alreadyApplied, 7);
  assert.deepEqual(
    await captureReleaseData(),
    releaseDataBeforeExtrasMigration,
    "migration 0008 must not mutate any legacy operational data",
  );
  assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM ${table("extra_definitions")}`)).rows[0].count), 0);
  assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM ${table("appointment_extras")}`)).rows[0].count), 0,
    "legacy appointments must receive no artificial Extra rows");
  const secondExtrasRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preCustomerNoteIdentityMigrationsDirectory,
  });
  assert.equal(secondExtrasRun.applied.length, 0);
  assert.equal(secondExtrasRun.alreadyApplied, 8);
  assert.deepEqual(
    await captureReleaseData(),
    releaseDataBeforeExtrasMigration,
    "controlled migration 0008 re-execution must not mutate operational data",
  );

  await pool.query(`
    INSERT INTO ${table("customer_notes")} (location_id, phone, customer_name_key, email, notes)
    VALUES
      ($1, '920000001', 'identidade ambigua', 'Shared@Example.Test', 'Nota A'),
      ($1, '920000002', 'identidade ambigua', 'shared@example.test', 'Nota B')
  `, [defaultLocation.id]);
  await assert.rejects(
    runSchemaMigrations(pool, { schemaName: schema, environment, migrationsDirectory: preVoucherPaymentMigrationsDirectory }),
    (error: any) => error?.code === "23505" && /Ambiguous legacy customer-note email identities/.test(error.message),
    "migration 0009 must stop on ambiguous legacy email identities instead of merging them",
  );
  assert.equal(Number((await pool.query(`
    SELECT count(*) AS count FROM ${table("schema_migrations")}
    WHERE name = '0009_customer_notes_contact_identity.sql'
  `)).rows[0].count), 0, "a rejected migration 0009 must not be recorded");
  assert.equal(Number((await pool.query(`
    SELECT count(*) AS count FROM information_schema.columns
    WHERE table_schema = $1 AND table_name = 'customer_notes' AND column_name = 'email_key'
  `, [schema])).rows[0].count), 0, "a rejected migration 0009 must roll back its schema changes");
  await pool.query(`DELETE FROM ${table("customer_notes")} WHERE phone IN ('920000001', '920000002')`);

  const releaseDataBeforeCustomerNoteIdentityMigration = await captureReleaseData();
  const customerNoteIdentityRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preVoucherPaymentMigrationsDirectory,
  });
  assert.deepEqual(customerNoteIdentityRun.applied, ["0009_customer_notes_contact_identity.sql"]);
  assert.equal(customerNoteIdentityRun.alreadyApplied, 8);
  const releaseDataAfterCustomerNoteIdentityMigration = await captureReleaseData();
  assert.deepEqual(
    releaseDataAfterCustomerNoteIdentityMigration.customerNotes.map(({ email_key: _emailKey, ...note }) => note),
    releaseDataBeforeCustomerNoteIdentityMigration.customerNotes,
    "migration 0009 must preserve every legacy customer-note value byte-for-byte",
  );
  assert.deepEqual(
    releaseDataAfterCustomerNoteIdentityMigration.customerNotes.map((note) => note.email_key),
    releaseDataBeforeCustomerNoteIdentityMigration.customerNotes.map((note) => (
      typeof note.email === "string" && note.email.trim()
        ? note.email.trim().toLowerCase()
        : null
    )),
    "migration 0009 must derive only the normalized email identity key",
  );
  const {
    customerNotes: _customerNotesBeforeIdentityMigration,
    ...unrelatedDataBeforeCustomerNoteIdentityMigration
  } = releaseDataBeforeCustomerNoteIdentityMigration;
  const {
    customerNotes: _customerNotesAfterIdentityMigration,
    ...unrelatedDataAfterCustomerNoteIdentityMigration
  } = releaseDataAfterCustomerNoteIdentityMigration;
  assert.deepEqual(
    unrelatedDataAfterCustomerNoteIdentityMigration,
    unrelatedDataBeforeCustomerNoteIdentityMigration,
    "migration 0009 must not alter unrelated operational data",
  );
  const secondCustomerNoteIdentityRun = await runSchemaMigrations(pool, {
    schemaName: schema,
    environment,
    migrationsDirectory: preVoucherPaymentMigrationsDirectory,
  });
  assert.equal(secondCustomerNoteIdentityRun.applied.length, 0);
  assert.equal(secondCustomerNoteIdentityRun.alreadyApplied, 9);

  const releaseDataBeforeVoucherMigration = await captureReleaseData();
  for (const migration of await readdir(migrationsDirectory)) {
    if (/^\d{4}_.*\.sql$/.test(migration) && migration.slice(0, 4) <= "0039") {
      await copyFile(path.join(migrationsDirectory, migration), path.join(productionBaselineDirectory, migration));
    }
  }
  const voucherMigrationRun = await runSchemaMigrations(pool, { schemaName: schema, environment, migrationsDirectory: productionBaselineDirectory });
  assert.deepEqual(voucherMigrationRun.applied, [
    "0011_appointment_voucher_payment.sql",
    "0018_recurring_expense_management.sql",
    "0019_appointment_reminder_schedule.sql",
    "0037_public_booking_recovery.sql",
    "0038_public_booking_write_fence.sql",
    "0039_appointment_email_outcome.sql",
  ]);
  assert.equal(voucherMigrationRun.alreadyApplied, 9);
  const releaseDataAfterReleaseMigrations = await captureReleaseData();
  assert.deepEqual(
    withoutReminderScheduleColumn(withoutRecurringExpenseColumns(releaseDataAfterReleaseMigrations)),
    withoutReminderScheduleColumn(withoutRecurringExpenseColumns(releaseDataBeforeVoucherMigration)),
    "migrations 0011, 0018 and 0019 must preserve every legacy operational value",
  );
  assert.equal(Number((await pool.query(`
    SELECT count(*) AS count
    FROM ${table("appointment_notification_events")}
    WHERE available_at IS NULL OR available_at <> created_at
  `)).rows[0].count), 0, "migration 0019 must backfill legacy events from created_at without creating events");
  const paymentConstraintDefinition = String((await pool.query(`
    SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE connamespace = $1::regnamespace AND conrelid = $2::regclass
      AND conname = 'appointments_payment_method_check'
  `, [schema, `${schema}.appointments`])).rows[0]?.definition || "");
  assert.match(paymentConstraintDefinition, /voucher/, "migration 0011 must allow voucher payments");
  await pool.query(`UPDATE ${table("appointments")} SET payment_method = 'voucher' WHERE id = 1`);
  await assert.rejects(
    pool.query(`UPDATE ${table("appointments")} SET payment_method = 'unsupported' WHERE id = 1`),
    /appointments_payment_method_check/,
  );
  await pool.query(`UPDATE ${table("appointments")} SET payment_method = 'pending' WHERE id = 1`);
  const beforeSmsPreparation = await captureReleaseData();
  const secondVoucherMigrationRun = await runSchemaMigrations(pool, { schemaName: schema, environment, migrationsDirectory });
  assert.deepEqual(secondVoucherMigrationRun.applied, [
    "0040_simulated_sms_fallback.sql",
    "0041_baptista_sms_preference_audit.sql",
    "0042_sms_operational_controls.sql",
    "0043_private_communication_records.sql",
    "0044_appointment_email_delivery_evidence.sql",
    "0045_appointment_resend_email_receipts.sql",
    "0046_appointment_bulkgate_reports.sql",
  ]);
  assert.equal(secondVoucherMigrationRun.alreadyApplied, 15);
  const afterSmsPreparation = await captureReleaseData();
  assert.deepEqual({
    ...afterSmsPreparation,
    notificationEvents: afterSmsPreparation.notificationEvents.map(({ email_delivered_at, resend_receipt_token, ...event }) => {
      assert.equal(email_delivered_at, null, "legacy acceptance cannot become verified delivery");
      assert.equal(resend_receipt_token, null, "legacy events must not acquire receipt tracking");
      return event;
    }),
  }, beforeSmsPreparation);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM ${table("appointment_sms_attempts")}`)).rows[0].count, 0);
  assert.equal((await runSchemaMigrations(pool, { schemaName: schema, environment, migrationsDirectory })).alreadyApplied, 22);

  process.env.DATABASE_URL = databaseUrl;
  process.env.DATABASE_SCHEMA = schema;
  process.env.DATABASE_POOL_MAX = "4";
  process.env.USE_MEMORY_STORAGE = "false";
  const [{ CustomerNoteIdentityConflictError, DatabaseStorage }, databaseModule] = await Promise.all([
    import("../server/storage"),
    import("../server/db"),
  ]);
  applicationPool = databaseModule.pool;
  await databaseModule.ensureServiceAgendaLabelColumn();
  await databaseModule.ensureAppointmentPaymentMethodColumn();
  await databaseModule.ensureBarberServicesTable();
  await databaseModule.ensureBarberCompensationRulesTable();
  await databaseModule.ensureBusinessExpensesTable();
  await databaseModule.ensureAppointmentOverlapProtection();
  assert.equal(await databaseModule.repairKnownTextEncodingArtifacts(), 0,
    "startup must not rewrite already-correct representative text");
  const databaseStorage = new DatabaseStorage();
  await Promise.all([
    databaseStorage.getAppointments(),
    databaseStorage.getAppointmentSeries("series-fixture"),
    databaseStorage.getBarbers({ avatarReferences: true }),
    databaseStorage.getServicesWithCategories(),
    databaseStorage.getShopAvailability(Number(defaultLocation.id)),
  ]);
  assert.deepEqual(
    await captureReleaseData(),
    afterSmsPreparation,
    "startup database guards and representative application reads must not mutate operational data",
  );
  const reminderDue = new Date("2034-05-09T10:00:00.000Z");
  const reminderAppointment = await databaseStorage.createAppointment({
    locationId: Number(defaultLocation.id),
    barberId: 1,
    serviceId: 1,
    startTime: new Date("2034-05-10T10:00:00.000Z"),
    customerName: "Reminder claim fixture",
    customerEmail: "reminder@example.test",
    customerPhone: "+351910000099",
    whatsappOptIn: true,
    cancelToken: "reminder-claim-fixture",
    durationMinutes: 30,
    reminderAvailableAt: reminderDue,
  });
  const reminderEventId = Number((await pool.query(`
    SELECT id FROM ${table("appointment_notification_events")}
    WHERE appointment_id = $1 AND event_type = 'appointment_reminder_day_before'
  `, [reminderAppointment.id])).rows[0].id);
  assert.equal(await databaseStorage.claimAppointmentNotificationEvent(
    reminderEventId,
    new Date(reminderDue.getTime() - 1),
    true,
  ), undefined, "a PostgreSQL reminder must not be claimable before available_at");
  const concurrentReminderClaims = await Promise.all([
    databaseStorage.claimAppointmentNotificationEvent(reminderEventId, reminderDue, true),
    databaseStorage.claimAppointmentNotificationEvent(reminderEventId, reminderDue, true),
  ]);
  assert.equal(concurrentReminderClaims.filter(Boolean).length, 1,
    "two PostgreSQL workers must have exactly one reminder claim winner");
  await pool.query(`DELETE FROM ${table("appointments")} WHERE id = $1`, [reminderAppointment.id]);
  await pool.query(`
    UPDATE ${table("appointment_notification_events")}
    SET processing_completed_at = COALESCE(processing_completed_at, now())
    WHERE processing_completed_at IS NULL
  `);

  const workerReminderAppointment = await databaseStorage.createAppointment({
    locationId: Number(defaultLocation.id),
    barberId: 1,
    serviceId: 1,
    startTime: new Date("2034-05-17T10:00:00.000Z"),
    customerName: "Reminder worker fixture",
    customerEmail: "reminder-worker@example.test",
    customerPhone: "+351910000098",
    whatsappOptIn: true,
    cancelToken: "reminder-worker-fixture",
    durationMinutes: 30,
    reminderAvailableAt: new Date("2034-05-16T10:00:00.000Z"),
  });
  assert.equal(await databaseStorage.claimNextAppointmentNotificationEvent(
    new Date("2034-05-01T00:00:00.000Z"),
    true,
    new Date("2034-05-16T10:00:00.000Z"),
    false,
  ), undefined, "a disabled reminder feature must leave scheduled reminder events unclaimed");
  const concurrentWorkerClaims = await Promise.all([
    databaseStorage.claimNextAppointmentNotificationEvent(
      new Date("2034-05-01T00:00:00.000Z"), true, new Date("2034-05-16T10:00:00.000Z"), true,
    ),
    databaseStorage.claimNextAppointmentNotificationEvent(
      new Date("2034-05-01T00:00:00.000Z"), true, new Date("2034-05-16T10:00:00.000Z"), true,
    ),
  ]);
  assert.equal(concurrentWorkerClaims.filter(Boolean).length, 1,
    "two PostgreSQL outbox workers must have exactly one scheduled reminder winner");
  await pool.query(`DELETE FROM ${table("appointments")} WHERE id = $1`, [workerReminderAppointment.id]);

  const indexes = new Set((await pool.query(`SELECT indexname FROM pg_indexes WHERE schemaname = $1`, [schema])).rows.map((row) => row.indexname));
  for (const index of [
    "locations_single_default_idx", "appointments_location_id_idx", "barber_locations_location_idx",
    "service_locations_location_idx", "whatsapp_messages_provider_message_id_idx",
    "appointment_notification_events_event_key_idx", "appointment_notification_events_pending_idx",
    "appointment_notification_events_due_pending_idx",
    "meta_webhook_receipts_receipt_key_idx", "meta_webhook_receipts_provider_message_id_idx",
    "appointments_series_occurrence_idx", "appointment_notification_events_series_idx",
    "service_categories_name_ci_idx", "service_categories_active_order_idx", "services_category_id_idx",
    "customer_notes_location_id_idx", "customer_notes_location_phone_name_idx",
    "customer_notes_location_email_name_idx",
    "extra_definitions_location_name_ci_idx", "extra_definitions_location_active_order_idx",
    "appointment_extras_pkey", "appointment_extras_appointment_position_unique",
    "appointment_extras_extra_definition_id_idx",
  ]) assert.ok(indexes.has(index), `missing index ${index}`);
  assert.equal(indexes.has("customer_notes_phone_name_idx"), false,
    "the legacy global customer-note identity index must be removed");

  const secondLocationId = Number((await pool.query(`
    INSERT INTO ${table("locations")} (name, slug, address, timezone, is_active, is_default, sort_order)
    VALUES ('Loja secundária', 'secundaria', 'Morada B', 'Europe/Lisbon', true, false, 1)
    RETURNING id
  `)).rows[0].id);
  await pool.query(`
    INSERT INTO ${table("customer_notes")} (location_id, phone, customer_name_key, email, email_key, notes)
    VALUES ($1, '910000000', 'cliente original', 'cliente@example.test', 'cliente@example.test', 'Nota independente B')
  `, [secondLocationId]);
  assert.equal(Number((await pool.query(`
    SELECT count(*) AS count FROM ${table("customer_notes")}
    WHERE phone = '910000000' AND customer_name_key = 'cliente original'
  `)).rows[0].count), 2, "the same customer identity must support one independent note per location");
  await assert.rejects(pool.query(`
    INSERT INTO ${table("customer_notes")} (location_id, phone, customer_name_key, notes)
    VALUES ($1, '910000000', 'cliente original', 'Duplicada A')
  `, [defaultLocation.id]), (error: any) => error?.code === "23505");
  await pool.query(`
    INSERT INTO ${table("customer_notes")} (location_id, phone, customer_name_key, email, email_key, notes)
    VALUES ($1, NULL, 'cliente email', ' Email.Only@Example.Test ', 'email.only@example.test', 'Nota por email')
  `, [defaultLocation.id]);
  await assert.rejects(pool.query(`
    INSERT INTO ${table("customer_notes")} (location_id, phone, customer_name_key, email, email_key, notes)
    VALUES ($1, NULL, 'cliente email', 'email.only@example.test', 'email.only@example.test', 'Duplicada por email')
  `, [defaultLocation.id]), (error: any) => error?.code === "23505");
  await assert.rejects(pool.query(`
    INSERT INTO ${table("customer_notes")} (location_id, phone, customer_name_key, email, email_key, notes)
    VALUES ($1, NULL, 'sem contacto', NULL, NULL, 'Inválida')
  `, [defaultLocation.id]), (error: any) => error?.code === "23514");
  await assert.rejects(pool.query(`
    INSERT INTO ${table("customer_notes")} (location_id, phone, customer_name_key, email, email_key, notes)
    VALUES ($1, '', 'telefone vazio', NULL, NULL, 'Inválida')
  `, [defaultLocation.id]), (error: any) => error?.code === "23514");

  await assert.rejects(
    pool.query(`INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule)
      VALUES ($1, '   ', 'fixed', 1000, 'barber')`, [defaultLocation.id]),
    (error: any) => error?.code === "23514",
  );
  await assert.rejects(
    pool.query(`INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule)
      VALUES ($1, 'Fixo sem valor', 'fixed', NULL, 'barber')`, [defaultLocation.id]),
    (error: any) => error?.code === "23514",
  );
  await assert.rejects(
    pool.query(`INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule)
      VALUES ($1, 'Valor zero', 'fixed', 0, 'barber')`, [defaultLocation.id]),
    (error: any) => error?.code === "23514",
  );
  await assert.rejects(
    pool.query(`INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule)
      VALUES ($1, 'Variável residual', 'variable', 1000, 'barber')`, [defaultLocation.id]),
    (error: any) => error?.code === "23514",
  );
  await assert.rejects(
    pool.query(`INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule)
      VALUES ($1, 'Modo inválido', 'distance', NULL, 'barber')`, [defaultLocation.id]),
    (error: any) => error?.code === "23514",
  );
  await assert.rejects(
    pool.query(`INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule)
      VALUES ($1, 'Regra inválida', 'fixed', 1000, 'custom')`, [defaultLocation.id]),
    (error: any) => error?.code === "23514",
  );
  const directExtraId = Number((await pool.query(`
    INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule)
    VALUES ($1, 'Deslocação direta', 'variable', NULL, 'barber') RETURNING id
  `, [defaultLocation.id])).rows[0].id);
  const directSecondExtraId = Number((await pool.query(`
    INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule, sort_order)
    VALUES ($1, 'Produto direto', 'fixed', 750, 'establishment', 1) RETURNING id
  `, [defaultLocation.id])).rows[0].id);
  await assert.rejects(
    pool.query(`INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule)
      VALUES ($1, '  deslocação DIRETA  ', 'fixed', 1200, 'follow_compensation')`, [defaultLocation.id]),
    (error: any) => error?.code === "23505",
  );
  const secondaryDirectExtraId = Number((await pool.query(`
    INSERT INTO ${table("extra_definitions")} (location_id, name, pricing_mode, amount_cents, financial_rule)
    VALUES ($1, 'Deslocação direta', 'fixed', 1500, 'follow_compensation') RETURNING id
  `, [secondLocationId])).rows[0].id);
  const directAppointmentId = Number((await pool.query(`
    INSERT INTO ${table("appointments")} (
      location_id, barber_id, service_id, start_time, customer_name, customer_phone, cancel_token
    ) VALUES ($1, 1, 1, '2034-01-02 10:00:00', 'Teste Extra direto', '910000010', 'extra-direct')
    RETURNING id
  `, [defaultLocation.id])).rows[0].id);
  await assert.rejects(pool.query(`
    INSERT INTO ${table("appointment_extras")} (
      appointment_id, extra_definition_id, name_snapshot, amount_cents_snapshot,
      financial_rule_snapshot, position
    ) VALUES ($1, $2, 'Deslocação direta', 0, 'barber', 0)
  `, [directAppointmentId, directExtraId]), (error: any) => error?.code === "23514");
  await pool.query(`
    INSERT INTO ${table("appointment_extras")} (
      appointment_id, extra_definition_id, name_snapshot, amount_cents_snapshot,
      financial_rule_snapshot, position
    ) VALUES ($1, $2, 'Deslocação direta', 1000, 'barber', 0)
  `, [directAppointmentId, directExtraId]);
  await assert.rejects(pool.query(`
    INSERT INTO ${table("appointment_extras")} (
      appointment_id, extra_definition_id, name_snapshot, amount_cents_snapshot,
      financial_rule_snapshot, position
    ) VALUES ($1, $2, 'Produto direto', 750, 'establishment', 0)
  `, [directAppointmentId, directSecondExtraId]), (error: any) => error?.code === "23505");
  await pool.query(`UPDATE ${table("extra_definitions")}
    SET name = 'Deslocação direta atualizada', financial_rule = 'follow_compensation'
    WHERE id = $1`, [directExtraId]);
  assert.deepEqual((await pool.query(`SELECT name_snapshot, amount_cents_snapshot, financial_rule_snapshot
    FROM ${table("appointment_extras")} WHERE appointment_id = $1`, [directAppointmentId])).rows[0], {
    name_snapshot: "Deslocação direta",
    amount_cents_snapshot: 1000,
    financial_rule_snapshot: "barber",
  }, "definition changes must never rewrite historical Extra snapshots");
  await assert.rejects(
    pool.query(`DELETE FROM ${table("extra_definitions")} WHERE id = $1`, [directExtraId]),
    (error: any) => error?.code === "23001" || error?.code === "23503",
  );
  await pool.query(`DELETE FROM ${table("appointments")} WHERE id = $1`, [directAppointmentId]);
  assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM ${table("appointment_extras")}
    WHERE appointment_id = $1`, [directAppointmentId])).rows[0].count), 0,
    "deleting an appointment must cascade only its Extra snapshots");
  await pool.query(`DELETE FROM ${table("extra_definitions")} WHERE id = ANY($1::integer[])`, [
    [directExtraId, directSecondExtraId, secondaryDirectExtraId],
  ]);

  await assert.rejects(
    pool.query(`INSERT INTO ${table("service_categories")} (name, sort_order) VALUES ('   ', 0)`),
    (error: any) => error?.code === "23514",
  );
  await assert.rejects(
    pool.query(`INSERT INTO ${table("service_categories")} (name, sort_order) VALUES ('Inválida', -1)`),
    (error: any) => error?.code === "23514",
  );
  const categoryId = Number((await pool.query(`
    INSERT INTO ${table("service_categories")} (name, sort_order)
    VALUES ('Cortes', 0) RETURNING id
  `)).rows[0].id);
  await assert.rejects(
    pool.query(`INSERT INTO ${table("service_categories")} (name, sort_order) VALUES ('  cortes  ', 1)`),
    (error: any) => error?.code === "23505",
  );
  await pool.query(`UPDATE ${table("services")} SET category_id = $1 WHERE id = 1`, [categoryId]);
  await pool.query(`UPDATE ${table("service_categories")} SET is_active = false WHERE id = $1`, [categoryId]);
  assert.equal((await pool.query(`SELECT category_id FROM ${table("services")} WHERE id = 1`)).rows[0].category_id, categoryId,
    "deactivating a category must preserve service associations");
  const serviceCountBeforeCategoryDelete = Number((await pool.query(`SELECT count(*) AS count FROM ${table("services")}`)).rows[0].count);
  await pool.query(`DELETE FROM ${table("service_categories")} WHERE id = $1`, [categoryId]);
  assert.equal((await pool.query(`SELECT category_id FROM ${table("services")} WHERE id = 1`)).rows[0].category_id, null,
    "deleting a category must set services.category_id to null");
  assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM ${table("services")}`)).rows[0].count), serviceCountBeforeCategoryDelete,
    "deleting a category must not delete services");

  const postgresPhoneNote = await databaseStorage.upsertCustomerNote({
    locationId: Number(defaultLocation.id),
    phone: "+351930000001",
    customerNameKey: "postgres telefone",
    notes: "Nota PostgreSQL telefone",
  });
  const postgresEmailNote = await databaseStorage.upsertCustomerNote({
    locationId: Number(defaultLocation.id),
    email: " Postgres.Email@Example.Test ",
    customerNameKey: "postgres email",
    notes: "Nota PostgreSQL email",
  });
  assert.equal(postgresEmailNote.phone, null);
  assert.equal(postgresEmailNote.emailKey, "postgres.email@example.test");
  const enrichedPostgresPhoneNote = await databaseStorage.upsertCustomerNote({
    locationId: Number(defaultLocation.id),
    phone: "+351930000001",
    email: "postgres-phone@example.test",
    customerNameKey: "postgres telefone",
    notes: "Nota PostgreSQL enriquecida",
  });
  assert.equal(enrichedPostgresPhoneNote.id, postgresPhoneNote.id);
  assert.equal((await databaseStorage.getCustomerNoteByIdentity({
    locationId: Number(defaultLocation.id),
    email: "POSTGRES-PHONE@example.test",
    customerNameKey: "postgres telefone",
  }))?.notes, "Nota PostgreSQL enriquecida");
  const isolatedPostgresNote = await databaseStorage.upsertCustomerNote({
    locationId: secondLocationId,
    email: "postgres.email@example.test",
    customerNameKey: "postgres email",
    notes: "Nota PostgreSQL loja B",
  });
  assert.notEqual(isolatedPostgresNote.id, postgresEmailNote.id);
  await databaseStorage.upsertCustomerNote({
    locationId: Number(defaultLocation.id),
    phone: "+351930000002",
    customerNameKey: "postgres conflito",
    notes: "Conflito telefone",
  });
  await databaseStorage.upsertCustomerNote({
    locationId: Number(defaultLocation.id),
    email: "postgres-conflict@example.test",
    customerNameKey: "postgres conflito",
    notes: "Conflito email",
  });
  await assert.rejects(databaseStorage.upsertCustomerNote({
    locationId: Number(defaultLocation.id),
    phone: "+351930000002",
    email: "postgres-conflict@example.test",
    customerNameKey: "postgres conflito",
    notes: "Não deve fundir",
  }), (error: unknown) => error instanceof CustomerNoteIdentityConflictError);
  assert.deepEqual(await databaseStorage.getAppointmentExtras([1]), [],
    "legacy appointments must be exposed with an empty Extra collection");
  const travelExtra = await databaseStorage.createExtraDefinition({
    locationId: Number(defaultLocation.id),
    name: "Deslocação storage",
    pricingMode: "variable",
    amountCents: null,
    financialRule: "barber",
  });
  const productExtra = await databaseStorage.createExtraDefinition({
    locationId: Number(defaultLocation.id),
    name: "Produto storage",
    pricingMode: "fixed",
    amountCents: 750,
    financialRule: "establishment",
  });
  const secondaryExtra = await databaseStorage.createExtraDefinition({
    locationId: secondLocationId,
    name: "Extra secundário storage",
    pricingMode: "fixed",
    amountCents: 500,
    financialRule: "follow_compensation",
  });
  assert.equal(travelExtra.amountCents, null);
  const productAsVariable = await databaseStorage.updateExtraDefinition(
    productExtra.id,
    Number(defaultLocation.id),
    { pricingMode: "variable", amountCents: 999 },
  );
  assert.deepEqual(
    { pricingMode: productAsVariable?.pricingMode, amountCents: productAsVariable?.amountCents },
    { pricingMode: "variable", amountCents: null },
    "fixed-to-variable must discard every residual catalogue amount",
  );
  await assert.rejects(
    databaseStorage.updateExtraDefinition(productExtra.id, Number(defaultLocation.id), { pricingMode: "fixed" }),
    /valor deve ser superior a zero/i,
  );
  const productRestoredFixed = await databaseStorage.updateExtraDefinition(
    productExtra.id,
    Number(defaultLocation.id),
    { pricingMode: "fixed", amountCents: 750 },
  );
  assert.deepEqual(
    { pricingMode: productRestoredFixed?.pricingMode, amountCents: productRestoredFixed?.amountCents },
    { pricingMode: "fixed", amountCents: 750 },
  );
  assert.deepEqual(
    (await databaseStorage.getExtraDefinitions(Number(defaultLocation.id))).map((extra) => extra.id),
    [travelExtra.id, productExtra.id],
    "Extra catalogues must be isolated and ordered per location",
  );
  const recurringFirstStart = new Date("2035-02-01T10:00:00.000Z");
  await assert.rejects(databaseStorage.createRecurringAppointmentSeries({
    series: {
      id: "extras-recurring-rejected",
      locationId: Number(defaultLocation.id),
      barberId: 1,
      serviceId: 1,
      customerName: "Cliente recorrente Extra",
      customerEmail: null,
      customerPhone: "910000019",
      whatsappOptIn: false,
      whatsappOptInAt: null,
      intervalWeeks: 1,
      durationMonths: 1,
      occurrenceCount: 2,
      firstStartTime: recurringFirstStart,
    },
    appointments: [recurringFirstStart, new Date("2035-02-08T10:00:00.000Z")].map((startTime, index) => ({
      locationId: Number(defaultLocation.id),
      barberId: 1,
      serviceId: 1,
      startTime,
      customerName: "Cliente recorrente Extra",
      customerEmail: null,
      customerPhone: "910000019",
      whatsappOptIn: false,
      durationMinutes: 30,
      cancelToken: `extras-recurring-rejected-${index}`,
      extras: [{ extraId: travelExtra.id, amountCents: 1000 }],
    })),
    notificationSnapshot: {
      schemaVersion: 1,
      customerName: "Cliente recorrente Extra",
      customerEmail: null,
      customerPhone: "910000019",
      whatsappOptIn: false,
      location: {
        id: Number(defaultLocation.id),
        name: defaultLocation.name,
        address: defaultLocation.address,
        timezone: defaultLocation.timezone,
      },
      service: { id: 1, name: "Serviço original" },
      barber: { id: 1, name: "Barbeiro original" },
      recurrence: { intervalWeeks: 1, durationMonths: 1, occurrenceCount: 2 },
    },
  }), (error: any) => error?.code === "APPOINTMENT_EXTRAS_NOT_ALLOWED_FOR_RECURRING");
  assert.equal(await databaseStorage.getAppointmentSeries("extras-recurring-rejected"), undefined,
    "a recurring request with Extras must not persist a partial series");
  const appointmentWithExtra = await databaseStorage.createAppointment({
    locationId: Number(defaultLocation.id),
    barberId: 1,
    serviceId: 1,
    startTime: new Date("2035-01-02T10:00:00.000Z"),
    customerName: "Cliente Extra storage",
    customerEmail: null,
    customerPhone: "910000020",
    durationMinutes: 30,
    cancelToken: "extra-storage-one",
    extras: [{ extraId: travelExtra.id, amountCents: 1000 }],
  });
  const originalTravelSnapshot = (await databaseStorage.getAppointmentExtras([appointmentWithExtra.id]))[0];
  assert.deepEqual({
    name: originalTravelSnapshot.nameSnapshot,
    amount: originalTravelSnapshot.amountCentsSnapshot,
    rule: originalTravelSnapshot.financialRuleSnapshot,
    position: originalTravelSnapshot.position,
  }, {
    name: "Deslocação storage",
    amount: 1000,
    rule: "barber",
    position: 0,
  });
  await databaseStorage.updateExtraDefinition(travelExtra.id, Number(defaultLocation.id), {
    name: "Deslocação storage atualizada",
    financialRule: "follow_compensation",
  });
  assert.deepEqual(await databaseStorage.getAppointmentExtras([appointmentWithExtra.id]), [originalTravelSnapshot],
    "catalogue updates must preserve stored appointment snapshots");
  await assert.rejects(databaseStorage.createAppointment({
    locationId: Number(defaultLocation.id), barberId: 1, serviceId: 1,
    startTime: new Date("2035-01-02T08:00:00.000Z"), customerName: "Variable missing",
    customerEmail: null, customerPhone: "910000026", durationMinutes: 30,
    cancelToken: "extra-storage-variable-missing", extras: [{ extraId: travelExtra.id }],
  }), (error: any) => error?.code === "APPOINTMENT_EXTRA_AMOUNT_INVALID");
  await assert.rejects(databaseStorage.createAppointment({
    locationId: Number(defaultLocation.id), barberId: 1, serviceId: 1,
    startTime: new Date("2035-01-02T08:30:00.000Z"), customerName: "Variable zero",
    customerEmail: null, customerPhone: "910000027", durationMinutes: 30,
    cancelToken: "extra-storage-variable-zero", extras: [{ extraId: travelExtra.id, amountCents: 0 }],
  }), (error: any) => error?.code === "APPOINTMENT_EXTRA_AMOUNT_INVALID");
  const fixedAuthoritativeAppointment = await databaseStorage.createAppointment({
    locationId: Number(defaultLocation.id), barberId: 1, serviceId: 1,
    startTime: new Date("2035-01-02T09:00:00.000Z"), customerName: "Fixed authoritative",
    customerEmail: null, customerPhone: "910000028", durationMinutes: 30,
    cancelToken: "extra-storage-fixed-authoritative",
    extras: [{ extraId: productExtra.id, amountCents: 9999 }],
  });
  assert.equal(
    (await databaseStorage.getAppointmentExtras([fixedAuthoritativeAppointment.id]))[0].amountCentsSnapshot,
    750,
    "fixed Extra input must never override the authoritative catalogue amount",
  );
  const extrasOnlyUpdate = await databaseStorage.updateAppointmentWithNotification(
    appointmentWithExtra.id,
    {},
    true,
    "booked",
    [{ extraId: travelExtra.id }, { extraId: productExtra.id }],
  );
  assert.equal(extrasOnlyUpdate?.appointment.notificationRevision, appointmentWithExtra.notificationRevision,
    "Extra-only changes must not create customer notification revisions in V1");
  assert.deepEqual(
    (await databaseStorage.getAppointmentExtras([appointmentWithExtra.id])).map((extra) => ({
      definitionId: extra.extraDefinitionId,
      name: extra.nameSnapshot,
      amount: extra.amountCentsSnapshot,
      rule: extra.financialRuleSnapshot,
      position: extra.position,
    })),
    [
      { definitionId: travelExtra.id, name: "Deslocação storage", amount: 1000, rule: "barber", position: 0 },
      { definitionId: productExtra.id, name: "Produto storage", amount: 750, rule: "establishment", position: 1 },
    ],
    "existing snapshots must be preserved while newly selected Extras are frozen",
  );
  const successfulExtrasBatch = await databaseStorage.createAppointments([
    {
      locationId: Number(defaultLocation.id), barberId: 1, serviceId: 1,
      startTime: new Date("2035-01-02T11:00:00.000Z"), customerName: "Batch Extra A",
      customerEmail: null, customerPhone: "910000024", durationMinutes: 30,
      cancelToken: "extra-storage-batch-a", extras: [
        { extraId: travelExtra.id, amountCents: 1250 },
        { extraId: productExtra.id },
      ],
    },
    {
      locationId: Number(defaultLocation.id), barberId: 1, serviceId: 1,
      startTime: new Date("2035-01-02T12:00:00.000Z"), customerName: "Batch Extra B",
      customerEmail: null, customerPhone: "910000025", durationMinutes: 30,
      cancelToken: "extra-storage-batch-b", extras: [
        { extraId: travelExtra.id, amountCents: 1250 },
        { extraId: productExtra.id },
      ],
    },
  ]);
  assert.equal(successfulExtrasBatch.length, 2);
  const successfulBatchSnapshots = await databaseStorage.getAppointmentExtras(
    successfulExtrasBatch.map((appointment) => appointment.id),
  );
  for (const appointment of successfulExtrasBatch) {
    assert.deepEqual(
      successfulBatchSnapshots
        .filter((extra) => extra.appointmentId === appointment.id)
        .map((extra) => ({
          definitionId: extra.extraDefinitionId,
          amount: extra.amountCentsSnapshot,
          position: extra.position,
        })),
      [
        { definitionId: travelExtra.id, amount: 1250, position: 0 },
        { definitionId: productExtra.id, amount: 750, position: 1 },
      ],
      "every appointment in a successful batch must own independent ordered Extra snapshots",
    );
  }
  await databaseStorage.updateExtraDefinition(productExtra.id, Number(defaultLocation.id), { isActive: false });
  await databaseStorage.updateAppointmentWithNotification(
    appointmentWithExtra.id, {}, false, "booked", [{ extraId: travelExtra.id }, { extraId: productExtra.id }],
  );
  assert.equal((await databaseStorage.getAppointmentExtras([appointmentWithExtra.id])).length, 2,
    "an inactive Extra already attached to an appointment must remain readable");

  const batchCountBeforeRollback = (await databaseStorage.getAppointments(undefined, undefined, Number(defaultLocation.id))).length;
  await assert.rejects(databaseStorage.createAppointments([
    {
      locationId: Number(defaultLocation.id), barberId: 1, serviceId: 1,
      startTime: new Date("2035-01-03T10:00:00.000Z"), customerName: "Batch rollback A",
      customerEmail: null, customerPhone: "910000021", durationMinutes: 30,
      cancelToken: "extra-storage-rollback-a", extras: [{ extraId: travelExtra.id, amountCents: 1250 }],
    },
    {
      locationId: Number(defaultLocation.id), barberId: 1, serviceId: 1,
      startTime: new Date("2035-01-03T11:00:00.000Z"), customerName: "Batch rollback B",
      customerEmail: null, customerPhone: "910000022", durationMinutes: 30,
      cancelToken: "extra-storage-rollback-b", extras: [{ extraId: secondaryExtra.id }],
    },
  ]), (error: any) => error?.code === "APPOINTMENT_EXTRA_UNAVAILABLE");
  assert.equal(
    (await databaseStorage.getAppointments(undefined, undefined, Number(defaultLocation.id))).length,
    batchCountBeforeRollback,
    "an invalid Extra in a batch must roll back every appointment and snapshot",
  );
  await assert.rejects(databaseStorage.createAppointment({
    locationId: Number(defaultLocation.id), barberId: 1, serviceId: 1,
    startTime: new Date("2035-01-04T10:00:00.000Z"), customerName: "Extra duplicado",
    customerEmail: null, customerPhone: "910000023", durationMinutes: 30,
    cancelToken: "extra-storage-duplicate", extras: [
      { extraId: travelExtra.id, amountCents: 1000 },
      { extraId: travelExtra.id, amountCents: 1000 },
    ],
  }), (error: any) => error?.code === "APPOINTMENT_EXTRA_IDS_INVALID");
  await databaseStorage.updateAppointmentStatus(appointmentWithExtra.id, "completed", "cash");
  const completedAppointmentWithExtra = await databaseStorage.getAppointment(appointmentWithExtra.id);
  assert.ok(completedAppointmentWithExtra);
  const postgresFinancials = calculateAppointmentsFinancials({
    appointments: [completedAppointmentWithExtra],
    appointmentExtras: await databaseStorage.getAppointmentExtras([completedAppointmentWithExtra.id]),
    servicePrices: new Map([[1, 1500]]),
    compensationRules: [],
  });
  assert.deepEqual({
    service: postgresFinancials.serviceAmountCents,
    extras: postgresFinancials.extrasAmountCents,
    total: postgresFinancials.totalAmountCents,
    realized: postgresFinancials.realizedAmountCents,
    barber: postgresFinancials.barberAmountCents,
    establishment: postgresFinancials.establishmentAmountCents,
  }, {
    service: 1500,
    extras: 1750,
    total: 3250,
    realized: 3250,
    barber: 1000,
    establishment: 2250,
  }, "PostgreSQL must feed the same snapshot-only financial engine as MemoryStorage");
  await assert.rejects(
    databaseStorage.updateAppointmentWithNotification(
      appointmentWithExtra.id, {}, false, "completed", [{ extraId: travelExtra.id }],
    ),
    (error: any) => error?.code === "APPOINTMENT_EXTRAS_NOT_EDITABLE",
  );

  const cuts = await databaseStorage.createServiceCategory({ name: "Cortes storage" });
  const treatments = await databaseStorage.createServiceCategory({ name: "Tratamentos storage" });
  assert.deepEqual((await databaseStorage.getServiceCategories({ includeInactive: true })).map((category) => category.id), [cuts.id, treatments.id]);
  assert.deepEqual((await databaseStorage.reorderServiceCategories([treatments.id, cuts.id])).map((category) => category.id), [treatments.id, cuts.id]);
  await assert.rejects(
    databaseStorage.reorderServiceCategories([cuts.id]),
    (error: any) => error?.code === "SERVICE_CATEGORY_ORDER_MISMATCH",
  );
  assert.deepEqual((await databaseStorage.getServiceCategories({ includeInactive: true })).map((category) => category.id), [treatments.id, cuts.id],
    "a rejected reorder must leave the previous deterministic order intact");
  await databaseStorage.updateService(1, { categoryId: cuts.id });
  assert.equal((await databaseStorage.getServicesWithCategories()).find((service) => service.id === 1)?.category?.id, cuts.id);
  await databaseStorage.updateServiceCategory(cuts.id, { isActive: false });
  assert.equal((await databaseStorage.getService(1))?.categoryId, cuts.id, "storage deactivation must preserve the association");
  assert.equal((await databaseStorage.getServicesWithCategories()).find((service) => service.id === 1)?.category, null,
    "inactive category metadata must not be exposed publicly");
  await databaseStorage.updateServiceCategory(cuts.id, { isActive: true });
  assert.equal((await databaseStorage.getServicesWithCategories()).find((service) => service.id === 1)?.category?.id, cuts.id,
    "reactivation must restore grouping without reassigning the service");
  await databaseStorage.deleteServiceCategory(cuts.id);
  assert.equal((await databaseStorage.getService(1))?.categoryId, null);
  await databaseStorage.deleteServiceCategory(treatments.id);

  await assert.rejects(pool.query(`
    INSERT INTO ${table("appointment_notification_events")} (
      appointment_id, series_id, event_type, event_revision, event_key, appointment_start_time
    ) VALUES (1, 'series-fixture', 'invalid', 1, 'invalid-subject', now())
  `), (error: any) => error?.code === "23514");
  await assert.rejects(pool.query(`
    INSERT INTO ${table("appointments")} (
      barber_id, service_id, start_time, customer_name, customer_phone, cancel_token, location_id,
      series_id, series_occurrence_index
    ) VALUES (1, 1, '2031-01-16 10:00:00', 'Duplicado', '910000000', 'series-token-3', ${Number(defaultLocation.id)}, 'series-fixture', 1)
  `), (error: any) => error?.code === "23505");
  assert.equal(Number((await pool.query(`
    SELECT count(*) AS count FROM ${table("appointments")}
    WHERE cancel_token IN ('token-fixture', 'block-fixture') AND series_id IS NULL
  `)).rows[0].count),
    2,
    "legacy appointments must not be retroactively grouped");

  const lateFallbackEvent = (await pool.query(`
    INSERT INTO ${table("appointment_notification_events")} (
      appointment_id, event_type, event_revision, event_key, appointment_start_time,
      whatsapp_status, provider_message_id
    ) VALUES (1, 'appointment_confirmation', 1, 'appointment:1:confirmation:1',
      '2030-06-03 09:00:00', 'failed', 'wamid.concurrent-claim')
    RETURNING id
  `)).rows[0];
  const claimSql = `
    UPDATE ${table("appointment_notification_events")}
    SET webhook_fallback_claimed_at = now(), updated_at = now()
    WHERE id = $1 AND whatsapp_status = 'failed'
      AND webhook_fallback_claimed_at IS NULL AND email_status <> 'sent'
    RETURNING id
  `;
  const claims = await Promise.all([
    pool.query(claimSql, [lateFallbackEvent.id]),
    pool.query(claimSql, [lateFallbackEvent.id]),
  ]);
  assert.equal(claims.reduce((total, claim) => total + claim.rowCount!, 0), 1,
    "concurrent late-email fallback claims must have exactly one winner");

  const inboundSenderKey = "test-sender-key";
  const inboundSummary = JSON.stringify({ senderKey: inboundSenderKey });
  async function claimInbound(receiptKey: string, inboundMessageId: string) {
    const client = await pool!.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('meta_inbound_auto_reply'), hashtext($1))", [inboundSenderKey]);
      const recent = await client.query(`
        SELECT id FROM ${table("meta_webhook_receipts")}
        WHERE payload_summary = $1 AND created_at >= $2
          AND (status LIKE 'inbound_auto_reply_claimed:%' OR status LIKE 'inbound_auto_reply_sent:%'
            OR status LIKE 'inbound_auto_reply_unknown:%')
        LIMIT 1
      `, [inboundSummary, new Date(Date.now() - 24 * 60 * 60 * 1000)]);
      if (recent.rowCount) {
        await client.query("COMMIT");
        return false;
      }
      const inserted = await client.query(`
        INSERT INTO ${table("meta_webhook_receipts")} (
          receipt_key, provider_message_id, status, waba_id, phone_number_id, payload_summary
        ) VALUES ($1, $2, 'inbound_auto_reply_claimed:text', 'waba', 'phone', $3)
        ON CONFLICT (receipt_key) DO NOTHING RETURNING id
      `, [receiptKey, inboundMessageId, inboundSummary]);
      await client.query("COMMIT");
      return inserted.rowCount === 1;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const inboundClaims = await Promise.all([
    claimInbound("inbound-receipt-one", "wamid.inbound-one"),
    claimInbound("inbound-receipt-two", "wamid.inbound-two"),
  ]);
  assert.equal(inboundClaims.filter(Boolean).length, 1,
    "concurrent inbound messages from one sender must have exactly one auto-reply claim");

  console.log("PASS: legacy data was preserved; migrations 0007/0008/0009/0011/0018/0019 without 0010 or 0012-0017, recurring-expense schema, scheduled notification outbox, voucher payments, customer-note identities, Extra constraints, snapshots, financial engine, transactional rollback and controlled re-execution passed on real PostgreSQL.");
} finally {
  if (applicationPool) await applicationPool.end();
  if (pool) await pool.end();
  await stopEmbeddedPostgres(embedded, databaseDir);
  await rm(databaseDir, { recursive: true, force: true });
  await rm(preCategoriesMigrationsDirectory, { recursive: true, force: true });
  await rm(preCustomerNotesMigrationsDirectory, { recursive: true, force: true });
  await rm(preServiceTermsMigrationsDirectory, { recursive: true, force: true });
  await rm(preExtrasMigrationsDirectory, { recursive: true, force: true });
  await rm(preCustomerNoteIdentityMigrationsDirectory, { recursive: true, force: true });
  await rm(preVoucherPaymentMigrationsDirectory, { recursive: true, force: true });
  await rm(recurringOnlyMigrationsDirectory, { recursive: true, force: true });
  await rm(reminderOnlyMigrationsDirectory, { recursive: true, force: true });
  await rm(productionBaselineDirectory, { recursive: true, force: true });
}
