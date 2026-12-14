import assert from "node:assert/strict";
import test from "node:test";
import { readBeautyNotificationSimulation } from "../../server/beauty-notification-simulation-config";

const policy = JSON.stringify({ locationId: 1, eligibleFrom: "2025-01-01T00:00:00Z",
  smsOptIn: ["+447700900501"], limits: { monthlySegments: 10 } });
const base: NodeJS.ProcessEnv = {
  APP_ENV: "development", NODE_ENV: "development", BUSINESS_VERTICAL: "beauty",
  AUTH_RUNTIME_MODE: "canonical", BEAUTY_V2_FEATURES_ENABLED: "true",
  DATABASE_URL: "postgresql://test:test@127.0.0.1:5532/beauty_notification_sim_0123456789abcdef",
  APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true", NOTIFICATION_OUTBOX_WORKER_ENABLED: "true",
  MESSAGING_PROVIDER: "none", PORT: "5000", PUBLIC_URL: "http://127.0.0.1:5000",
  BEAUTY_NOTIFICATION_SIMULATION_ENABLED: "true", BEAUTY_NOTIFICATION_SIMULATION_POLICY: policy,
  BEAUTY_NOTIFICATION_SIMULATION_CONTACT_KEY: "local-simulation-only-random-key-example",
};

test("the simulation is opt-in and does not change standard Beauty or Barber configuration", () => {
  for (const profile of ["beauty", "barber"]) {
    assert.equal(readBeautyNotificationSimulation({
      APP_ENV: "production", NODE_ENV: "production", BUSINESS_VERTICAL: profile, MESSAGING_PROVIDER: "meta",
      DATABASE_URL: "postgresql://test:test@localhost:5432/regular_database", BEAUTY_NOTIFICATION_SIMULATION_ENABLED: "false",
    }), undefined);
  }
  assert.throws(() => readBeautyNotificationSimulation({ DATABASE_URL: base.DATABASE_URL }), /explicit activation/);
  assert.throws(() => readBeautyNotificationSimulation({ BEAUTY_NOTIFICATION_SIMULATION_POLICY: policy }), /explicit activation/);
});

test("the configuration loads the policy and accepts only reserved synthetic numbers", () => {
  const resolved = readBeautyNotificationSimulation(base);
  assert.ok(resolved);
  assert.equal(resolved.databaseName, "beauty_notification_sim_0123456789abcdef");
  assert.deepEqual(resolved.policy.locationIds, [1]);
  assert.equal(resolved.policy.limits?.monthlySegments, 10);
  assert.deepEqual([...resolved.smsOptIn], ["+447700900501"]);
});

test("unsafe activation fails without reporting supplied values", () => {
  const rejected: Array<[string, string | undefined]> = [
    ["BEAUTY_NOTIFICATION_SIMULATION_ENABLED", "yes"],
    ["BEAUTY_NOTIFICATION_SIMULATION_ENABLED", "false"],
    ["BEAUTY_NOTIFICATION_SIMULATION_POLICY", undefined],
    ["BEAUTY_NOTIFICATION_SIMULATION_POLICY", "invalid"],
    ["BEAUTY_NOTIFICATION_SIMULATION_POLICY", JSON.stringify({ locationId: 0, eligibleFrom: "2025-01-01T00:00:00Z" })],
    ["BEAUTY_NOTIFICATION_SIMULATION_POLICY", JSON.stringify({ locationId: 1, eligibleFrom: "2025-01-01T00:00:00Z", limits: { unknown: 5 } })],
    ["BEAUTY_NOTIFICATION_SIMULATION_POLICY", JSON.stringify({ locationId: 1, eligibleFrom: "2038-01-01T00:00:00Z", smsOptIn: ["+447700900501"] })],
    ["BEAUTY_NOTIFICATION_SIMULATION_POLICY", JSON.stringify({ locationId: 1, eligibleFrom: "2025-01-01T00:00:00Z", smsOptIn: ["+447700900999"] })],
    ["BEAUTY_NOTIFICATION_SIMULATION_EXTRA", "enabled"],
    ["BEAUTY_NOTIFICATION_SIMULATION_CONTACT_KEY", "short"],
    ["NODE_ENV", "production"],
    ["APP_ENV", "production"],
    ["BUSINESS_VERTICAL", "barber"],
    ["RENDER", "true"],
    ["DATABASE_URL", "postgresql://test:test@db.example.test:5432/beauty_notification_sim_0123456789abcdef"],
    ["DATABASE_URL", base.DATABASE_URL + "?host=db.example.test"],
    ["DATABASE_URL", "postgresql://test:test@127.0.0.1:5532/postgres"],
    ["DATABASE_SCHEMA", "other"],
    ["PGHOST", "non-loopback.example.test"],
    ["USE_MEMORY_STORAGE", "true"],
    ["PUBLIC_URL", "https://example.test"],
    ["ALLOWED_ORIGINS", "http://127.0.0.1:5000,https://example.test"],
    ["MESSAGING_PROVIDER", "twilio"],
    ["NOTIFICATION_OUTBOX_WORKER_ENABLED", "false"],
    ["APPOINTMENT_NOTIFICATION_EVENTS_ENABLED", undefined],
    ["META_WHATSAPP_WEBHOOK_ENABLED", "true"],
    ["APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED", "true"],
    ["RESEND_API_KEY", "synthetic-should-not-be-printed"],
    ["SUPABASE_SERVICE_ROLE_KEY", "synthetic-should-not-be-printed"],
  ];
  for (const [name, value] of rejected) {
    assert.throws(() => readBeautyNotificationSimulation({ ...base, [name]: value }), error => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /synthetic-should-not-be-printed/);
      return true;
    }, name);
  }
});
