import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import express, { type Application, type Request } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import type { AppointmentSmsFallback } from "./appointment-sms-fallback";
import { notificationTable } from "./notification-sms-profile";

export const bulkGateDeliveryPath = "/api/webhooks/sms/bulkgate";

type Scope = { businessKey: string; providerKey: string; locationIds: readonly number[]; eventId?: number; attemptId?: string };
const outcomes = { "1": "delivered", "2": "sent", "3": "failed" } as const;
const dlr = z.object({
  status: z.union([z.number(), z.string()]).transform(String).pipe(z.enum(["1", "2", "3"])),
  smsID: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
  price: z.unknown(),
  date: z.unknown(),
  channel: z.literal("sms").optional(),
});

function verifiedSource(req: Request, providerKey: string, gatewaySecret: string) {
  if (!Buffer.isBuffer(req.body)) return false;
  const timestamp = req.get("X-KodaTechs-DLR-Timestamp") ?? "";
  const signature = req.get("X-KodaTechs-DLR-Signature") ?? "";
  if (!/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)
    || Math.abs(Date.now() - Number(timestamp) * 1000) > 5 * 60_000) return false;
  // This is the KodaTechs ingress signature, not a feature of BulkGate.
  const expected = createHmac("sha256", gatewaySecret)
    .update(`bulkgate-dlr:v1:${providerKey}:${timestamp}:`).update(req.body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

export function registerBaptistaDevBulkGateProbe(app: Application, env = process.env) {
  const expiry = env.BAPTISTA_DEV_BULKGATE_PROBE_UNTIL;
  if (!expiry) return;
  const deadline = Date.parse(expiry);
  const secret = env.NOTIFICATION_BULKGATE_GATEWAY_SECRET;
  const remaining = deadline - Date.now();
  if (env.RENDER_SERVICE_ID !== "srv-d98c6juq1p3s7386f3fg" || env.APP_ENV !== "development"
    || env.NOTIFICATION_BULKGATE_ENABLED === "true" || env.NOTIFICATION_OUTBOX_WORKER_ENABLED !== "false"
    || !secret || !/^[0-9a-f]{64}$/.test(secret)
    || !Number.isFinite(remaining) || remaining > 30 * 60_000) {
    throw new Error("BulkGate ingress probe requires an isolated Baptista DEV window");
  }
  if (remaining <= 0) return;
  app.post(bulkGateDeliveryPath, express.raw({ type: "application/json", limit: "64b", inflate: false }), (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (Date.now() >= deadline) return res.sendStatus(404);
    if (!verifiedSource(req, "bulkgate-0", secret)) return res.sendStatus(401);
    if (!req.body.equals(Buffer.from("[]"))) return res.sendStatus(400);
    console.info("BARBER_DEV_BULKGATE_PROBE_OK");
    return res.sendStatus(200);
  });
}

export function registerBulkGateDeliveryWebhook(app: Application, pool: Pick<Pool, "query">, scope: Scope, gatewaySecret: string, active = () => true) {
  const reports = notificationTable("appointment_bulkgate_reports");
  app.post(bulkGateDeliveryPath, express.raw({ type: "application/json", limit: "64kb", inflate: false }), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!active()) return res.sendStatus(404);
    if (!verifiedSource(req, scope.providerKey, gatewaySecret)) return res.sendStatus(401);
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(400);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(req.body));
    } catch {
      return res.sendStatus(400);
    }
    if (!Array.isArray(parsed) || parsed.length > 500) return res.sendStatus(400);
    const valid = parsed.flatMap((row) => {
      const result = dlr.safeParse(row);
      if (!result.success) return [];
      const value = result.data;
      // Preserve provider credits separately from the account's verified EUR charge.
      const price = typeof value.price === "number" || typeof value.price === "string" ? String(value.price) : "";
      const credits = /^\d{1,12}(?:\.\d{1,8})?$/.test(price) ? price.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : null;
      const date = typeof value.date === "string" && /^\d{10}(?:;\d{10})?$/.test(value.date) ? value.date : null;
      const key = createHash("sha256").update(JSON.stringify([value.smsID, value.status, date, credits])).digest("hex");
      return [{ report_key: key, provider_part_id: value.smsID, outcome: outcomes[value.status], credits }];
    });
    try {
      if (valid.length) await pool.query(`
        INSERT INTO ${reports} (business_key,provider,report_key,provider_part_id,outcome,credits)
        SELECT $1,$2,r.report_key,r.provider_part_id,r.outcome,r.credits
        FROM jsonb_to_recordset($3::jsonb) AS r(report_key text,provider_part_id text,outcome text,credits numeric)
        ON CONFLICT DO NOTHING
      `, [scope.businessKey, scope.providerKey, JSON.stringify(valid)]);
      return res.sendStatus(200);
    } catch {
      console.error("Could not persist BulkGate delivery report");
      return res.sendStatus(503);
    }
  });
}

export async function reconcileBulkGateDeliveryReports(
  pool: Pick<Pool, "query">, scope: Scope, engine: Pick<AppointmentSmsFallback, "recordReceipt">,
) {
  const reports = notificationTable("appointment_bulkgate_reports");
  const attempts = notificationTable("appointment_sms_attempts");
  const receipts = notificationTable("appointment_sms_receipts");
  const { rows } = await pool.query<{
    report_key: string; attempt_id: string; message_id: string; part_id: string; outcome: "sent" | "delivered" | "failed";
  }>(`
    SELECT r.report_key, a.id AS attempt_id, a.provider_message_id AS message_id, r.provider_part_id AS part_id, r.outcome
    FROM ${reports} r JOIN ${attempts} a USING(business_key,provider,provider_part_id)
    WHERE r.business_key=$1 AND r.provider=$2 AND a.location_id=ANY($3::int[]) AND a.started_at IS NOT NULL
      AND ($4::integer IS NULL OR a.event_id=$4) AND ($5::uuid IS NULL OR a.id=$5)
      AND r.reconciled_at IS NULL ORDER BY r.received_at LIMIT 100
  `, [scope.businessKey, scope.providerKey, scope.locationIds, scope.eventId ?? null, scope.attemptId ?? null]);
  for (const row of rows) {
    const receiptKey = "bulkgate:" + row.report_key;
    const common = { attemptId: row.attempt_id, receiptKey, messageId: row.message_id, partId: row.part_id };
    await engine.recordReceipt(row.outcome === "failed"
      ? { ...common, status: "failed", reason: "SMS_NOT_DELIVERED" }
      : { ...common, status: row.outcome });
    await pool.query(`
      UPDATE ${reports} r SET reconciled_at=clock_timestamp()
      WHERE r.business_key=$1 AND r.provider=$2 AND r.report_key=$3 AND r.reconciled_at IS NULL
        AND EXISTS (SELECT 1 FROM ${receipts} WHERE attempt_id=$4 AND receipt_key=$5)
    `, [scope.businessKey, scope.providerKey, row.report_key, row.attempt_id, receiptKey]);
  }
}
