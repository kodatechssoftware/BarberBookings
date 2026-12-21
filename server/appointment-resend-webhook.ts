import type { Application, Request } from "express";
import express from "express";
import type { Pool } from "pg";
import { Resend } from "resend";
import { z } from "zod";
import { notificationTable } from "./notification-sms-profile";

export const resendAppointmentWebhookPath = "/api/webhooks/email/resend";
export const resendAppointmentReceiptTag = "appointment_receipt";
export const resendAppointmentInstallationTag = "appointment_installation";

function appointmentInstallation(env: NodeJS.ProcessEnv) {
  const installation = env.RESEND_APPOINTMENT_INSTALLATION?.trim();
  if ((installation && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(installation))
    || (env.RESEND_APPOINTMENT_WEBHOOK_ENABLED === "true" && env.APP_ENV !== "development" && !installation)) {
    throw new Error("Invalid appointment email installation configuration");
  }
  return installation;
}

export function appointmentResendTags(token: string, env = process.env) {
  const installation = appointmentInstallation(env);
  return [
    { name: resendAppointmentReceiptTag, value: token },
    ...(installation ? [{ name: resendAppointmentInstallationTag, value: installation }] : []),
  ];
}
const receiptStatus = {
  "email.sent": "accepted",
  "email.delivered": "delivered",
  "email.delivery_delayed": "delayed",
  "email.bounced": "bounced",
  "email.failed": "failed",
  "email.complained": "complained",
} as const;

const signedPayload = z.object({
  type: z.string(),
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({ email_id: z.uuid(), tags: z.object({ [resendAppointmentReceiptTag]: z.uuid().optional() }).optional() }),
});

// The SDK needs a constructor argument. Signature verification makes no API call.
const verifier = new Resend("local-signature-verification").webhooks;
function settings(env: NodeJS.ProcessEnv) {
  if (env.RESEND_APPOINTMENT_WEBHOOK_ENABLED !== "true") return undefined;
  const secret = env.RESEND_APPOINTMENT_WEBHOOK_SECRET?.trim();
  const encoded = secret?.slice(6) ?? "";
  if (!secret?.startsWith("whsec_") || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
    || Buffer.from(encoded, "base64").length < 24 || env.USE_MEMORY_STORAGE === "true") {
    throw new Error("Invalid appointment email webhook configuration");
  }
  appointmentInstallation(env);
  return secret;
}

export async function enrollAppointmentResendReceipt(pool: Pick<Pool, "query">, eventId: number, env = process.env) {
  if (!settings(env)) return undefined;
  const { rows: [event] } = await pool.query<{ resend_receipt_token: string }>(
    `UPDATE ${notificationTable("appointment_notification_events")}
       SET resend_receipt_token = coalesce(resend_receipt_token, gen_random_uuid())
     WHERE id = $1 AND email_status = 'sending' AND email_attempted_at IS NOT NULL
     RETURNING resend_receipt_token`, [eventId],
  );
  if (!event) throw new Error("Appointment email has no committed submission claim");
  return event.resend_receipt_token;
}

function readVerifiedPayload(req: Request, secret: string) {
  const id = req.get("svix-id");
  const timestamp = req.get("svix-timestamp");
  const signature = req.get("svix-signature");
  if (!Buffer.isBuffer(req.body) || !id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)
    || !timestamp || !/^\d{1,12}$/.test(timestamp) || !signature) throw new Error("Invalid signature headers");
  return { id, payload: verifier.verify({
    payload: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(req.body),
    headers: { id, timestamp, signature }, webhookSecret: secret,
  }) };
}

export function registerAppointmentResendWebhook(app: Application, pool: Pick<Pool, "query">, env = process.env) {
  const secret = settings(env);
  if (!secret) return;
  app.post(resendAppointmentWebhookPath, express.raw({ type: "application/json", limit: "64kb", inflate: false }), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    let verified;
    try {
      verified = readVerifiedPayload(req, secret);
    } catch {
      return res.sendStatus(401);
    }
    const payload = signedPayload.safeParse(verified.payload);
    if (!payload.success || !Object.hasOwn(receiptStatus, payload.data.type)) return res.sendStatus(200);
    const { type, data, created_at: occurredAt } = payload.data;
    const token = data.tags?.[resendAppointmentReceiptTag];
    if (!token || Date.parse(occurredAt) > Date.now() + 300_000) return res.sendStatus(200);
    try {
      // The token is enrolled on the committed local claim before the provider call.
      // Receipts can arrive before the send response or outlive a worker restart.
      await pool.query(`
        WITH enrolled AS (
          SELECT id FROM ${notificationTable("appointment_notification_events")}
          WHERE resend_receipt_token = $1 AND email_attempted_at IS NOT NULL
            AND (email_provider_message_id IS NULL OR lower(email_provider_message_id) = lower($3))
          FOR UPDATE
        )
        INSERT INTO ${notificationTable("appointment_resend_email_receipts")}
          (receipt_key, event_id, provider_message_id, status, occurred_at)
        SELECT $2, id, $3::uuid, $4, $5 FROM enrolled ON CONFLICT DO NOTHING
      `, [token, verified.id, data.email_id, receiptStatus[type as keyof typeof receiptStatus], occurredAt]);
      return res.sendStatus(200);
    } catch {
      console.error("Could not persist appointment email receipt");
      return res.sendStatus(503);
    }
  });
}
