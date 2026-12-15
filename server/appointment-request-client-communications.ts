import type { Pool, PoolClient } from "pg";
import type {
  AppointmentRequestLifecycleEmailParams,
  EmailDeliveryResult,
} from "./email";
import { sendAppointmentRequestLifecycleEmail } from "./email";
import { getReceiptEmailUrl } from "./appointment-receipts";
import { pool } from "./db";
import { isQaRequestSuppressed, qaRequestSuppressedSql } from "./beauty-qa-communications";
import {
  appointmentRequestClientEmailsEnabled,
  appointmentRequestClientEmailWorkerEnabled,
} from "./runtime-environment";

export type AppointmentRequestClientCommunicationType =
  | "request_received"
  | "request_refused"
  | "proposal_expired";

export type AppointmentRequestClientEmailStatus =
  | "disabled"
  | "missing"
  | "pending"
  | "sending"
  | "retry"
  | "sent"
  | "failed"
  | "skipped";

function quoteIdentifier(identifier: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Unsafe database identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

function tableFactory(schema = process.env.DATABASE_SCHEMA?.trim() || "public") {
  return (name: string) => `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
}

function utcTimestamp(value: Date) {
  return value.toISOString().replace("T", " ").replace("Z", "");
}

export async function insertAppointmentRequestClientCommunicationWithClient(
  client: PoolClient,
  input: {
    requestId: number;
    proposalId?: number | null;
    requestRevision: number;
    communicationType: AppointmentRequestClientCommunicationType;
    eventKey: string;
    customerEmail: string | null;
    enabled?: boolean;
    availableAt?: Date;
  },
) {
  const table = tableFactory();
  const enabled = input.enabled ?? appointmentRequestClientEmailsEnabled;
  const emailStatus: AppointmentRequestClientEmailStatus = !enabled
    ? "disabled"
    : input.customerEmail?.trim()
      ? "pending"
      : "missing";
  const availableAt = input.availableAt ?? new Date();
  await client.query(`
    INSERT INTO ${table("appointment_request_client_communications")} (
      request_id, proposal_id, request_revision, communication_type, event_key,
      email_status, available_at, next_email_attempt_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamp, $8::timestamp)
    ON CONFLICT (event_key) DO NOTHING
  `, [
    input.requestId,
    input.proposalId ?? null,
    input.requestRevision,
    input.communicationType,
    input.eventKey,
    emailStatus,
    utcTimestamp(availableAt),
    emailStatus === "pending" ? utcTimestamp(availableAt) : null,
  ]);
}

export async function loadAppointmentRequestClientCommunicationsWithClient(
  client: PoolClient,
  requestId: number,
) {
  const table = tableFactory();
  const result = await client.query<{
    id: number;
    proposal_id: number | null;
    request_revision: number;
    communication_type: AppointmentRequestClientCommunicationType;
    email_status: AppointmentRequestClientEmailStatus;
    email_attempts: number;
    email_error_code: string | null;
    email_last_attempt_at: Date | null;
    email_sent_at: Date | null;
    created_at: Date;
  }>(`
    SELECT id, proposal_id, request_revision, communication_type,
      email_status, email_attempts, email_error_code,
      email_last_attempt_at, email_sent_at, created_at
    FROM ${table("appointment_request_client_communications")}
    WHERE request_id = $1
    ORDER BY created_at, id
  `, [requestId]);
  return result.rows.map((row) => ({
    id: Number(row.id),
    proposalId: row.proposal_id === null ? null : Number(row.proposal_id),
    requestRevision: Number(row.request_revision),
    communicationType: row.communication_type,
    emailStatus: row.email_status,
    emailAttempts: Number(row.email_attempts),
    emailErrorCode: row.email_error_code,
    emailLastAttemptAt: row.email_last_attempt_at ? new Date(row.email_last_attempt_at) : null,
    emailSentAt: row.email_sent_at ? new Date(row.email_sent_at) : null,
    createdAt: new Date(row.created_at),
  }));
}

type LifecycleEmailCandidate = AppointmentRequestLifecycleEmailParams & {
  communicationId: number;
  requestId: number;
  requestRevision: number;
  proposalId: number | null;
  attempts: number;
};

export type AppointmentRequestClientEmailWorkerDependencies = {
  databasePool: Pool;
  processingEnabled: boolean;
  now: () => Date;
  sendEmail: (params: AppointmentRequestLifecycleEmailParams) => Promise<EmailDeliveryResult>;
};

export const defaultAppointmentRequestClientEmailWorkerDependencies: AppointmentRequestClientEmailWorkerDependencies = {
  databasePool: pool,
  processingEnabled: appointmentRequestClientEmailWorkerEnabled,
  now: () => new Date(),
  sendEmail: sendAppointmentRequestLifecycleEmail,
};

const MAX_EMAIL_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000] as const;

async function claimNextLifecycleEmail(
  deps: AppointmentRequestClientEmailWorkerDependencies,
  leaseMs: number,
): Promise<LifecycleEmailCandidate | null> {
  const table = tableFactory();
  const client = await deps.databasePool.connect();
  const now = deps.now();
  try {
    await client.query("BEGIN");
    await client.query(`
      UPDATE ${table("appointment_request_client_communications")} communication
      SET email_status = 'retry', next_email_attempt_at = $1::timestamp,
        email_lease_started_at = NULL, email_error_code = 'LEASE_RECOVERED', updated_at = $1::timestamp
      WHERE email_status = 'sending' AND email_lease_started_at < $2::timestamp
        AND NOT ${qaRequestSuppressedSql(table, "communication.request_id")}
    `, [utcTimestamp(now), utcTimestamp(new Date(now.getTime() - leaseMs))]);
    const result = await client.query<{
      communication_id: number;
      request_id: number;
      proposal_id: number | null;
      request_revision: number;
      communication_type: AppointmentRequestClientCommunicationType;
      email_attempts: number;
      customer_name: string;
      customer_email: string;
      requested_start_time: Date;
      refusal_reason: string | null;
      proposed_start_time: Date | null;
      location_name: string;
      location_timezone: string;
      services: Array<{ name: string; professionalName: string }>;
    }>(`
      SELECT communication.id AS communication_id, request.id AS request_id,
        communication.proposal_id, communication.request_revision,
        communication.communication_type, communication.email_attempts,
        request.customer_name, request.customer_email, request.requested_start_time,
        request.refusal_reason, proposal.proposed_start_time,
        location.name AS location_name, location.timezone AS location_timezone,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'name', segment.service_name_snapshot,
            'professionalName', professional.name
          ) ORDER BY segment.position)
          FROM ${table("appointment_request_segments")} segment
          INNER JOIN ${table("barbers")} professional ON professional.id = segment.barber_id
          WHERE segment.request_id = request.id
        ), '[]'::jsonb) AS services
      FROM ${table("appointment_request_client_communications")} communication
      INNER JOIN ${table("appointment_requests")} request ON request.id = communication.request_id
      INNER JOIN ${table("locations")} location ON location.id = request.location_id
      LEFT JOIN ${table("appointment_request_proposals")} proposal ON proposal.id = communication.proposal_id
      WHERE communication.email_status IN ('pending', 'retry')
        AND NOT ${qaRequestSuppressedSql(table, "communication.request_id")}
        AND communication.next_email_attempt_at <= $1::timestamp
        AND request.customer_email IS NOT NULL
        AND (
          (communication.communication_type = 'request_received'
            AND request.status = 'pending' AND request.revision = communication.request_revision)
          OR (communication.communication_type = 'request_refused'
            AND request.status = 'refused' AND request.revision = communication.request_revision)
          OR (communication.communication_type = 'proposal_expired'
            AND request.status = 'pending' AND request.revision = communication.request_revision
            AND proposal.status = 'expired')
        )
      ORDER BY communication.next_email_attempt_at, communication.id
      FOR UPDATE OF communication SKIP LOCKED
      LIMIT 1
    `, [utcTimestamp(now)]);
    const row = result.rows[0];
    if (!row) {
      await client.query(`
        UPDATE ${table("appointment_request_client_communications")} communication
        SET email_status = 'skipped', email_error_code = 'STALE_EVENT',
          next_email_attempt_at = NULL, email_lease_started_at = NULL, updated_at = $1::timestamp
        FROM ${table("appointment_requests")} request
        WHERE communication.request_id = request.id
          AND NOT ${qaRequestSuppressedSql(table, "communication.request_id")}
          AND communication.email_status IN ('pending', 'retry')
          AND communication.next_email_attempt_at <= $1::timestamp
          AND NOT (
            (communication.communication_type = 'request_received'
              AND request.status = 'pending' AND request.revision = communication.request_revision)
            OR (communication.communication_type = 'request_refused'
              AND request.status = 'refused' AND request.revision = communication.request_revision)
            OR (communication.communication_type = 'proposal_expired'
              AND request.status = 'pending' AND request.revision = communication.request_revision
              AND EXISTS (
                SELECT 1 FROM ${table("appointment_request_proposals")} proposal
                WHERE proposal.id = communication.proposal_id AND proposal.status = 'expired'
              ))
          )
      `, [utcTimestamp(now)]);
      await client.query("COMMIT");
      return null;
    }
    await client.query(`
      UPDATE ${table("appointment_request_client_communications")}
      SET email_status = 'sending', email_attempts = email_attempts + 1,
        email_lease_started_at = $2::timestamp, next_email_attempt_at = NULL,
        email_error_code = NULL, email_last_attempt_at = $2::timestamp, updated_at = $2::timestamp
      WHERE id = $1
    `, [row.communication_id, utcTimestamp(now)]);
    await client.query("COMMIT");
    return {
      communicationId: Number(row.communication_id),
      requestId: Number(row.request_id),
      proposalId: row.proposal_id === null ? null : Number(row.proposal_id),
      requestRevision: Number(row.request_revision),
      attempts: Number(row.email_attempts) + 1,
      communicationType: row.communication_type,
      customerName: row.customer_name,
      customerEmail: row.customer_email,
      locationName: row.location_name,
      locationTimeZone: row.location_timezone || "Europe/Lisbon",
      requestedStartTime: new Date(row.requested_start_time),
      proposedStartTime: row.proposed_start_time ? new Date(row.proposed_start_time) : null,
      refusalReason: row.refusal_reason,
      services: row.services,
      idempotencyKey: `appointment-request:${row.request_id}:${row.communication_type}:${row.request_revision}:email`,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function finishLifecycleEmail(
  deps: AppointmentRequestClientEmailWorkerDependencies,
  candidate: LifecycleEmailCandidate,
  result: EmailDeliveryResult,
) {
  const table = tableFactory();
  const now = deps.now();
  const permanentFailure = result.errorCode === "EMAIL_NOT_CONFIGURED";
  const retry = !result.sent && !permanentFailure && candidate.attempts < MAX_EMAIL_ATTEMPTS;
  const retryAt = retry
    ? new Date(now.getTime() + RETRY_DELAYS_MS[Math.min(candidate.attempts - 1, RETRY_DELAYS_MS.length - 1)])
    : null;
  await deps.databasePool.query(`
    UPDATE ${table("appointment_request_client_communications")}
    SET email_status = $2, next_email_attempt_at = $3::timestamp,
      email_lease_started_at = NULL, email_provider_message_id = $4,
      email_error_code = $5, email_sent_at = $6::timestamp, updated_at = $7::timestamp
    WHERE id = $1 AND email_status = 'sending'
  `, [
    candidate.communicationId,
    result.sent ? "sent" : retry ? "retry" : "failed",
    retryAt ? utcTimestamp(retryAt) : null,
    result.providerMessageId,
    result.errorCode,
    result.sent ? utcTimestamp(now) : null,
    utcTimestamp(now),
  ]);
}

export async function processNextAppointmentRequestClientEmail(
  deps = defaultAppointmentRequestClientEmailWorkerDependencies,
  leaseMs = 60_000,
) {
  if (!deps.processingEnabled) return false;
  const candidate = await claimNextLifecycleEmail(deps, leaseMs);
  if (!candidate) return false;
  if (await isQaRequestSuppressed(deps.databasePool, candidate.requestId)) return true;
  let result: EmailDeliveryResult;
  try {
    const receiptUrl = await getReceiptEmailUrl(deps.databasePool, "request", candidate.requestId, candidate.customerEmail);
    result = await deps.sendEmail(receiptUrl ? { ...candidate, receiptUrl } : candidate);
  } catch {
    result = { sent: false, providerMessageId: null, errorCode: "EMAIL_UNEXPECTED_ERROR" };
  }
  await finishLifecycleEmail(deps, candidate, result);
  return true;
}

export async function processPendingAppointmentRequestClientEmails(
  deps = defaultAppointmentRequestClientEmailWorkerDependencies,
) {
  if (!deps.processingEnabled) return 0;
  let processed = 0;
  for (let count = 0; count < 25; count += 1) {
    if (!await processNextAppointmentRequestClientEmail(deps)) break;
    processed += 1;
  }
  return processed;
}

export function startAppointmentRequestClientEmailWorker(
  intervalMs = Number(process.env.APPOINTMENT_REQUEST_CLIENT_EMAIL_POLL_INTERVAL_MS || 10_000),
  deps = defaultAppointmentRequestClientEmailWorkerDependencies,
  enabled = appointmentRequestClientEmailWorkerEnabled,
) {
  if (!enabled) return () => undefined;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await processPendingAppointmentRequestClientEmails(deps);
    } catch (error) {
      console.error("Appointment request client email worker tick failed:", error instanceof Error ? error.name : "UnknownError");
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
