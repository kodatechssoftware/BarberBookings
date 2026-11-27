import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query"> | Pick<Pool, "query">;
type Table = (name: string) => string;

export function beautyQaTable(name: string) {
  const schema = process.env.DATABASE_SCHEMA?.trim() || "public";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) throw new Error("Invalid QA schema");
  return `"${schema}"."${name}"`;
}

export function qaRequestSuppressedSql(table: Table, requestId: string) {
  return `EXISTS (SELECT 1 FROM ${table("beauty_qa_subjects")} qa WHERE qa.request_id = ${requestId})`;
}

export function qaLegacyEventSuppressedSql(table: Table, event: string) {
  return `EXISTS (SELECT 1 FROM ${table("beauty_qa_subjects")} qa
    WHERE qa.legacy_event_id = ${event}.id OR qa.request_id = ${event}.appointment_request_id
      OR qa.appointment_id = ${event}.appointment_id
      OR qa.request_id IN (
        SELECT r.id FROM ${table("appointment_requests")} r WHERE r.appointment_id = ${event}.appointment_id
      )
      OR qa.appointment_id IN (
        SELECT a.id FROM ${table("appointments")} a WHERE a.series_id = ${event}.series_id
      ))`;
}

export async function isQaRequestSuppressed(connection: Queryable, requestId: number, table = beautyQaTable) {
  const result = await connection.query<{ suppressed: boolean }>(
    `SELECT ${qaRequestSuppressedSql(table, "$1")} AS suppressed`, [requestId],
  );
  return result.rows[0].suppressed;
}

export async function isQaAppointmentSuppressed(connection: Queryable, appointmentId: number) {
  const result = await connection.query<{ suppressed: boolean }>(`
    SELECT EXISTS (SELECT 1 FROM ${beautyQaTable("beauty_qa_subjects")} q
      WHERE q.appointment_id = $1 OR q.request_id IN (
        SELECT r.id FROM ${beautyQaTable("appointment_requests")} r WHERE r.appointment_id = $1
      )) AS suppressed
  `, [appointmentId]);
  return result.rows[0].suppressed;
}

export async function createBeautyQaCampaign(
  connection: Queryable, locationId: number, actorUserId: number, reference: string,
) {
  const result = await connection.query<{ id: string; reference: string }>(`
    INSERT INTO ${beautyQaTable("beauty_qa_campaigns")} (id, location_id, created_by_user_id, reference)
    VALUES ($1, $2, $3, $4) ON CONFLICT (location_id, reference) DO NOTHING
    RETURNING id, reference
  `, [randomUUID(), locationId, actorUserId, reference]);
  return result.rows[0] ?? null;
}

export async function classifyBeautyQaRequest(
  connection: Queryable, input: { campaignId: string; locationId: number; actorUserId: number; requestId: number },
) {
  const result = await connection.query(`
    INSERT INTO ${beautyQaTable("beauty_qa_subjects")} (campaign_id, location_id, actor_user_id, request_id)
    SELECT id, location_id, $3, $4 FROM ${beautyQaTable("beauty_qa_campaigns")}
    WHERE id = $1 AND location_id = $2
  `, [input.campaignId, input.locationId, input.actorUserId, input.requestId]);
  return result.rowCount === 1;
}

export async function inheritBeautyQaAppointment(
  connection: Queryable, requestId: number, appointmentId: number,
) {
  await connection.query(`
    INSERT INTO ${beautyQaTable("beauty_qa_subjects")} (campaign_id, location_id, actor_user_id, appointment_id)
    SELECT campaign_id, location_id, actor_user_id, $2
    FROM ${beautyQaTable("beauty_qa_subjects")} WHERE request_id = $1
  `, [requestId, appointmentId]);
}
