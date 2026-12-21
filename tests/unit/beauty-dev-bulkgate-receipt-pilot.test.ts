import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import test from "node:test";
import type { Pool } from "pg";
import { prepareBeautyDevBulkGateReceiptPilot } from "../../server/beauty-dev-bulkgate-receipt-pilot";

const config = () => ({ attemptId: randomUUID(), eventId: 1, locationId: 1,
  applicationId: "999999999", expiresAt: new Date(Date.now() + 60_000).toISOString() });
const env = () => ({
  RENDER_SERVICE_ID: "srv-db7ln8qd0e5s73eauv60", APP_ENV: "development", DATABASE_SCHEMA: "public",
  MESSAGING_PROVIDER: "none", NOTIFICATION_BULKGATE_GATEWAY_SECRET: "a".repeat(64),
  NOTIFICATION_SMS_CONTACT_KEY: "b".repeat(64),
  NOTIFICATION_OUTBOX_WORKER_ENABLED: "false", APPOINTMENT_REMINDERS_ENABLED: "false",
  WHATSAPP_NOTIFICATIONS_ENABLED: "false", META_WHATSAPP_WEBHOOK_ENABLED: "false",
  META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "false", META_WHATSAPP_RECURRING_NOTIFICATIONS_ENABLED: "false",
  STAFF_REQUEST_EMAILS_ENABLED: "false", APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED: "false",
  APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED: "false", APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED: "false",
  BEAUTY_DEV_BULKGATE_RECEIPT_PILOT: JSON.stringify(config()),
});

test("Beauty receipt pilot is disabled by default and rejects unsafe runtime or application", () => {
  const pool = {} as Pool;
  assert.equal(prepareBeautyDevBulkGateReceiptPilot(express(), pool, {}), undefined);
  for (const applicationId of ["41506", "41618"]) {
    assert.throws(() => prepareBeautyDevBulkGateReceiptPilot(express(), pool, {
      ...env(), BEAUTY_DEV_BULKGATE_RECEIPT_PILOT: JSON.stringify({ ...config(), applicationId }),
    }));
  }
  for (const override of [{ APP_ENV: "production" }, { RENDER_SERVICE_ID: "srv-d98c6juq1p3s7386f3fg" },
    { NOTIFICATION_OUTBOX_WORKER_ENABLED: "true" }, { NOTIFICATION_BULKGATE_APPLICATION_TOKEN: "local-test" },
    { RESEND_API_KEY: "local-test" }, { STAFF_REQUEST_EMAILS_ENABLED: "true" }]) {
    assert.throws(() => prepareBeautyDevBulkGateReceiptPilot(express(), pool, { ...env(), ...override }), /isolated Beauty DEV/);
  }
});

test("Beauty pilot refuses startup until actual database and pinned event are proven", async () => {
  const fake = { query: async () => ({ rows: [{ valid: false }] }) } as unknown as Pool;
  const start = prepareBeautyDevBulkGateReceiptPilot(express(), fake, env());
  assert.ok(start);
  await assert.rejects(start(), /database identity or scope mismatch/);
});
