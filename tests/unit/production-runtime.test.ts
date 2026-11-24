import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

const baseEnvironment = {
  ...process.env,
  NODE_ENV: "production",
  APP_ENV: "production",
  BUSINESS_VERTICAL: "barber",
  PUBLIC_URL: "https://bookings.example.test",
  SESSION_SECRET: "production-test-secret-with-more-than-32-characters",
  MULTI_LOCATION_ENABLED: "false",
  MAX_LOCATIONS: "1",
  APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "false",
  NOTIFICATION_OUTBOX_WORKER_ENABLED: "false",
  WHATSAPP_NOTIFICATIONS_ENABLED: "false",
  META_WHATSAPP_WEBHOOK_ENABLED: "false",
  META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "false",
  META_WHATSAPP_RECURRING_NOTIFICATIONS_ENABLED: "false",
  APPOINTMENT_REMINDERS_ENABLED: "false",
  STAFF_REQUEST_EMAILS_ENABLED: "false",
  APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED: "false",
  APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED: "false",
  APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED: "false",
};

const productionTemplateEnvironment = {
  META_WHATSAPP_CONFIRMATION_TEMPLATE: "appointment_confirmation_prod_v1",
  META_WHATSAPP_RESCHEDULED_TEMPLATE: "appointment_rescheduled_prod_v2",
  META_WHATSAPP_UPDATED_TEMPLATE: "appointment_updated_prod_v1",
  META_WHATSAPP_CANCELLED_TEMPLATE: "appointment_cancelled_prod_v2",
  META_WHATSAPP_RECURRING_CONFIRMATION_TEMPLATE: "appointment_recurring_confirmation_prod_v1",
};

function evaluate(environment: NodeJS.ProcessEnv, expression: string) {
  return execFileSync(process.execPath, ["--import", "tsx", "--eval",
    `import('./server/runtime-environment.ts').then(m=>{${expression}})`], {
    cwd: process.cwd(), env: environment, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

test("Production runtime starts fail-closed without Meta credentials", () => {
  const output = evaluate(baseEnvironment, `m.validateRuntimeConfiguration(); console.log(JSON.stringify({
    production:m.isProductionDeployment, development:m.isDevelopmentDeployment,
    events:m.appointmentNotificationEventsEnabled, worker:m.appointmentNotificationWorkerEnabled,
    recurring:m.recurringWhatsappNotificationsEnabled,
    reminders:m.appointmentRemindersEnabled,
    authRuntimeMode:m.authRuntimeMode,
    bookingSlotInterval:m.bookingSlotIntervalMinutes
  }))`);
  assert.deepEqual(JSON.parse(output), {
    production: true, development: false, events: false, worker: false, recurring: false, reminders: false,
    authRuntimeMode: "legacy",
    bookingSlotInterval: 30,
  });
});

test("Production preserves legacy auth by default and rejects an unknown explicit runtime mode", () => {
  const legacyEnvironment = { ...baseEnvironment };
  delete legacyEnvironment.AUTH_RUNTIME_MODE;
  assert.equal(evaluate(legacyEnvironment, "console.log(m.authRuntimeMode)"), "legacy");
  assert.throws(() => evaluate(
    { ...baseEnvironment, AUTH_RUNTIME_MODE: "hybrid" },
    "m.validateRuntimeConfiguration()",
  ));
});

test("bootstrap token is optional but fails startup when explicitly configured with weak entropy", () => {
  const withoutBootstrap = { ...baseEnvironment };
  delete withoutBootstrap.BOOTSTRAP_ADMIN_TOKEN;
  evaluate(withoutBootstrap, "m.validateRuntimeConfiguration()");
  assert.throws(() => evaluate(
    { ...baseEnvironment, BOOTSTRAP_ADMIN_TOKEN: "too-short" },
    "m.validateRuntimeConfiguration()",
  ));
  evaluate(
    { ...baseEnvironment, BOOTSTRAP_ADMIN_TOKEN: "a-secure-bootstrap-token-with-32-chars" },
    "m.validateRuntimeConfiguration()",
  );
});

test("booking slot interval accepts 15, 30 and 60 and fails fast for every other configured value", () => {
  for (const value of ["15", "30", "60"]) {
    const output = evaluate(
      { ...baseEnvironment, BOOKING_SLOT_INTERVAL_MINUTES: value },
      "m.validateRuntimeConfiguration(); console.log(m.bookingSlotIntervalMinutes)",
    );
    assert.equal(output, value);
  }

  for (const value of ["abc", "0", "-30", "17", "90"]) {
    assert.throws(() => evaluate(
      { ...baseEnvironment, BOOKING_SLOT_INTERVAL_MINUTES: value },
      "m.validateRuntimeConfiguration()",
    ));
  }
});

test("Production notification capabilities also default to off when activation flags are absent", () => {
  const environment = { ...baseEnvironment };
  delete environment.APPOINTMENT_NOTIFICATION_EVENTS_ENABLED;
  delete environment.NOTIFICATION_OUTBOX_WORKER_ENABLED;
  delete environment.META_WHATSAPP_RECURRING_NOTIFICATIONS_ENABLED;
  delete environment.APPOINTMENT_REMINDERS_ENABLED;
  const output = evaluate(environment, `console.log(JSON.stringify({
    events:m.appointmentNotificationEventsEnabled, worker:m.appointmentNotificationWorkerEnabled,
    recurring:m.recurringWhatsappNotificationsEnabled, reminders:m.appointmentRemindersEnabled
  }))`);
  assert.deepEqual(JSON.parse(output), { events: false, worker: false, recurring: false, reminders: false });
});

test("Production rejects ambiguous APP_ENV, localhost URL and weak session secret", () => {
  assert.throws(() => evaluate({ ...baseEnvironment, APP_ENV: "" }, "m.validateRuntimeConfiguration()"));
  assert.throws(() => evaluate({ ...baseEnvironment, PUBLIC_URL: "http://localhost:5000" }, "m.validateRuntimeConfiguration()"));
  assert.throws(() => evaluate({ ...baseEnvironment, SESSION_SECRET: "short" }, "m.validateRuntimeConfiguration()"));
});

test("Production requires a supported explicit business vertical", () => {
  const missing = { ...baseEnvironment };
  delete missing.BUSINESS_VERTICAL;
  assert.throws(() => evaluate(missing, "m.validateRuntimeConfiguration()"));
  assert.throws(() => evaluate(
    { ...baseEnvironment, BUSINESS_VERTICAL: "beauty2" },
    "m.validateRuntimeConfiguration()",
  ));
});

test("Production refuses partially activated outbox, Meta and webhook capabilities", () => {
  assert.throws(() => evaluate({ ...baseEnvironment, NOTIFICATION_OUTBOX_WORKER_ENABLED: "true" }, "m.validateRuntimeConfiguration()"));
  assert.throws(() => evaluate({ ...baseEnvironment, WHATSAPP_NOTIFICATIONS_ENABLED: "true",
    APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true", NOTIFICATION_OUTBOX_WORKER_ENABLED: "true",
  }, "m.validateRuntimeConfiguration()"));
  assert.throws(() => evaluate({ ...baseEnvironment, META_WHATSAPP_WEBHOOK_ENABLED: "true" }, "m.validateRuntimeConfiguration()"));
  assert.throws(() => evaluate({ ...baseEnvironment, META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "true" }, "m.validateRuntimeConfiguration()"));
  assert.throws(() => evaluate({ ...baseEnvironment, APPOINTMENT_REMINDERS_ENABLED: "true" }, "m.validateRuntimeConfiguration()"));
});

test("staff request email worker is fail-closed and requires explicit Resend configuration", () => {
  const disabled = { ...baseEnvironment };
  delete disabled.STAFF_REQUEST_EMAILS_ENABLED;
  const output = evaluate(disabled, "m.validateRuntimeConfiguration(); console.log(m.staffRequestEmailsEnabled)");
  assert.equal(output, "false");
  assert.throws(() => evaluate(
    { ...baseEnvironment, STAFF_REQUEST_EMAILS_ENABLED: "true", RESEND_API_KEY: "", RESEND_FROM_EMAIL: "" },
    "m.validateRuntimeConfiguration()",
  ));
  evaluate({
    ...baseEnvironment,
    STAFF_REQUEST_EMAILS_ENABLED: "true",
    RESEND_API_KEY: "test-resend-key",
    RESEND_FROM_EMAIL: "notifications@example.test",
  }, "m.validateRuntimeConfiguration()");
});

test("appointment proposal emails have an independent fail-closed switch", () => {
  const disabled = { ...baseEnvironment };
  delete disabled.APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED;
  const output = evaluate(
    disabled,
    "m.validateRuntimeConfiguration(); console.log(m.appointmentRequestProposalEmailsEnabled)",
  );
  assert.equal(output, "false");
  assert.throws(() => evaluate({
    ...baseEnvironment,
    APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED: "true",
    RESEND_API_KEY: "",
    RESEND_FROM_EMAIL: "",
  }, "m.validateRuntimeConfiguration()"));
  evaluate({
    ...baseEnvironment,
    APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED: "true",
    RESEND_API_KEY: "test-resend-key",
    RESEND_FROM_EMAIL: "notifications@example.test",
  }, "m.validateRuntimeConfiguration()");
  assert.throws(() => {
    const missingPublicUrl = {
      ...baseEnvironment,
      APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED: "true",
      RESEND_API_KEY: "test-resend-key",
      RESEND_FROM_EMAIL: "notifications@example.test",
    };
    delete missingPublicUrl.PUBLIC_URL;
    return evaluate(missingPublicUrl, "m.validateRuntimeConfiguration()");
  });
});

test("appointment request lifecycle emails have an independent fail-closed switch", () => {
  const disabled = { ...baseEnvironment };
  delete disabled.APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED;
  const output = evaluate(
    disabled,
    "m.validateRuntimeConfiguration(); console.log(m.appointmentRequestClientEmailsEnabled)",
  );
  assert.equal(output, "false");
  evaluate({
    ...baseEnvironment,
    APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED: "true",
    APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED: "false",
    RESEND_API_KEY: "",
    RESEND_FROM_EMAIL: "",
  }, "m.validateRuntimeConfiguration()");
  assert.throws(() => evaluate({
    ...baseEnvironment,
    APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED: "false",
    APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED: "true",
    RESEND_API_KEY: "",
    RESEND_FROM_EMAIL: "",
  }, "m.validateRuntimeConfiguration()"));
  assert.throws(() => evaluate({
    ...baseEnvironment,
    APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED: "true",
    APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED: "true",
    RESEND_API_KEY: "",
    RESEND_FROM_EMAIL: "",
  }, "m.validateRuntimeConfiguration()"));
  evaluate({
    ...baseEnvironment,
    APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED: "true",
    APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED: "true",
    RESEND_API_KEY: "test-resend-key",
    RESEND_FROM_EMAIL: "notifications@example.test",
  }, "m.validateRuntimeConfiguration()");
});

test("Production requires all five appointment template names before WhatsApp activation", () => {
  const completeEnvironment = {
    ...baseEnvironment,
    ...productionTemplateEnvironment,
    WHATSAPP_NOTIFICATIONS_ENABLED: "true",
    MESSAGING_PROVIDER: "meta",
    APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true",
    NOTIFICATION_OUTBOX_WORKER_ENABLED: "true",
    META_WHATSAPP_GRAPH_API_VERSION: "v25.0",
    META_WHATSAPP_PHONE_NUMBER_ID: "production-test-phone-id",
    META_WHATSAPP_WABA_ID: "production-test-waba-id",
    META_WHATSAPP_ACCESS_TOKEN: "production-test-token",
  };
  evaluate(completeEnvironment, "m.validateRuntimeConfiguration()");
  for (const name of Object.keys(productionTemplateEnvironment)) {
    const incompleteEnvironment: NodeJS.ProcessEnv = { ...completeEnvironment };
    delete incompleteEnvironment[name];
    assert.throws(() => evaluate(incompleteEnvironment, "m.validateRuntimeConfiguration()"));
  }
});

test("Production reminder activation requires its approved template and the complete outbox", () => {
  const completeEnvironment = {
    ...baseEnvironment,
    ...productionTemplateEnvironment,
    WHATSAPP_NOTIFICATIONS_ENABLED: "true",
    MESSAGING_PROVIDER: "meta",
    APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true",
    NOTIFICATION_OUTBOX_WORKER_ENABLED: "true",
    APPOINTMENT_REMINDERS_ENABLED: "true",
    META_WHATSAPP_GRAPH_API_VERSION: "v25.0",
    META_WHATSAPP_PHONE_NUMBER_ID: "production-test-phone-id",
    META_WHATSAPP_WABA_ID: "production-test-waba-id",
    META_WHATSAPP_ACCESS_TOKEN: "production-test-token",
    META_WHATSAPP_REMINDER_DAY_BEFORE_TEMPLATE: "appointment_reminder_day_before",
  };
  evaluate(completeEnvironment, "m.validateRuntimeConfiguration()");
  const missingTemplate = { ...completeEnvironment };
  delete missingTemplate.META_WHATSAPP_REMINDER_DAY_BEFORE_TEMPLATE;
  assert.throws(() => evaluate(missingTemplate, "m.validateRuntimeConfiguration()"));
});

test("disabled multi-location ignores an invalid limit and remains single-location", async () => {
  const { parseMultiLocationConfig } = await import("../../shared/multi-location-config");
  assert.deepEqual(parseMultiLocationConfig({ MULTI_LOCATION_ENABLED: "false", MAX_LOCATIONS: "not-a-number" }), {
    enabled: false, maxLocations: 1,
  });
});

test("Production Meta delivery does not depend on the Development allowlist", () => {
  const output = evaluate({
    ...baseEnvironment,
    USE_MEMORY_STORAGE: "true",
    WHATSAPP_NOTIFICATIONS_ENABLED: "true",
    MESSAGING_PROVIDER: "meta",
    META_WHATSAPP_GRAPH_API_VERSION: "v25.0",
    META_WHATSAPP_PHONE_NUMBER_ID: "production-test-phone-id",
    META_WHATSAPP_WABA_ID: "production-test-waba-id",
    META_WHATSAPP_ACCESS_TOKEN: "production-test-token",
    META_WHATSAPP_DEV_ALLOWLIST: "",
    ...productionTemplateEnvironment,
  }, `return import('./server/whatsapp.ts').then(async w => {
    globalThis.fetch = async () => new Response(JSON.stringify({messages:[{id:'wamid.production-test'}]}), {status:200});
    const result = await w.sendMetaTemplate({recipient:'+351912000009', eventType:'appointment_cancelled',
      customerName:'Cliente', locationName:'Loja', serviceName:'Corte', barberName:'Barbeiro',
      startTime:new Date('2030-01-01T10:00:00Z'), timeZone:'Europe/Lisbon'});
    console.log(JSON.stringify(result));
  })`);
  const result = JSON.parse(output);
  assert.equal(result.outcome, "accepted");
  assert.equal(result.providerMessageId, "wamid.production-test");
});
