import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";

function runtimeStatus(overrides: Record<string, string> = {}) {
  const system = Object.fromEntries(["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA"]
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const env = {
    ...system, APP_ENV: "development", NODE_ENV: "development", USE_MEMORY_STORAGE: "true", APP_BUILD_SHA: "a".repeat(40),
    APPOINTMENT_NOTIFICATION_EVENTS_ENABLED: "true", NOTIFICATION_OUTBOX_WORKER_ENABLED: "false",
    APPOINTMENT_REMINDERS_ENABLED: "false", WHATSAPP_NOTIFICATIONS_ENABLED: "false", MESSAGING_PROVIDER: "none",
    META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "false", NOTIFICATION_BULKGATE_ENABLED: "false",
    RESEND_API_KEY: "", RESEND_FROM_EMAIL: "", ...overrides,
  };
  const output = execFileSync(process.execPath, ["--import", "tsx", "-e", 'const {getAdminRuntimeStatus}=require("./server/admin-runtime-status.ts"); console.log(JSON.stringify(getAdminRuntimeStatus()));'], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(output.trim());
}

test("Admin runtime status is minimal and the disabled indicator follows the actual guards", () => {
  assert.deepEqual(runtimeStatus(), {buildSha: "a".repeat(40), externalSendingDisabled: true});
  for (const flags of [
    {NOTIFICATION_OUTBOX_WORKER_ENABLED:"true"}, {APPOINTMENT_NOTIFICATION_EVENTS_ENABLED:"false"},
    {WHATSAPP_NOTIFICATIONS_ENABLED:"true"}, {RESEND_API_KEY:"fake",RESEND_FROM_EMAIL:"qa@example.test"},
    {NOTIFICATION_BULKGATE_ENABLED:"true"}, {META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED:"true"},
    {STAFF_REQUEST_EMAILS_ENABLED:"true"}, {APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED:"true"},
    {APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED:"true"}, {APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED:"true"},
  ]) assert.equal(runtimeStatus(flags).externalSendingDisabled,false);
});