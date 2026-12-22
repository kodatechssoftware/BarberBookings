import type { Pool, PoolClient } from "pg";
import type { MultiServiceAppointmentPlan } from "@shared/multi-service-appointments";

type Tables = (name: string) => string;

export function requestHoldTable(name: string) {
  const schema = process.env.DATABASE_SCHEMA?.trim() || "public";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema)) throw new Error("Invalid database schema");
  return `"${schema}"."${name}"`;
}

export async function requestHoldMinutes(client: Pick<PoolClient, "query">, locationId: number) {
  const { rows } = await client.query<{ minutes: number | null }>(`
    SELECT (to_jsonb(location)->>'request_hold_minutes')::integer AS minutes
    FROM ${requestHoldTable("locations")} location WHERE id=$1 AND is_active
  `, [locationId]);
  return rows[0]?.minutes ?? null;
}

export function reservationDeadline(now: Date, start: Date, minutes: number, proposalExpiry?: Date) {
  return new Date(Math.min(+now + minutes * 60_000, +start, proposalExpiry ? +proposalExpiry : Infinity));
}

export async function canReservePendingRequest(
  client: PoolClient, table: Tables, locationId: number, phone: string, now: Date, excluding?: number,
) {
  // Serialize the per-location quotas across clients and processes. The
  // existing per-origin rate limiter still applies before this transaction.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`beauty-request-hold:${locationId}`]);
  const { rows: [counts] } = await client.query<{ total: number; contact: number }>(`
    SELECT count(*)::int AS total,
      count(*) FILTER(WHERE customer_phone=$2)::int AS contact
    FROM ${table("appointment_requests")}
    WHERE location_id=$1 AND status IN ('pending','proposed') AND hold_expires_at>$3
      AND id IS DISTINCT FROM $4::integer
  `, [locationId, phone, now, excluding ?? null]);
  return counts.total < 50 && counts.contact < 1;
}

export async function replaceRequestOccupancy(
  client: PoolClient, table: Tables, requestId: number, plan: MultiServiceAppointmentPlan, expiresAt: Date,
) {
  await client.query(`UPDATE ${table("appointment_requests")} SET hold_expires_at=$2 WHERE id=$1`, [requestId, expiresAt]);
  await client.query(`DELETE FROM ${table("appointment_occupancy_periods")} WHERE request_id=$1`, [requestId]);
  for (let position=0;position<plan.occupancyPeriods.length;position++) {
    const period=plan.occupancyPeriods[position];
    await client.query(`
      INSERT INTO ${table("appointment_occupancy_periods")}
        (request_id, position, barber_id, start_time, end_time, hold_expires_at)
      VALUES ($1,$2,$3,$4::timestamp,$5::timestamp,$6)
    `, [requestId, position, period.barberId, period.startTime.toISOString().slice(0,-1),
      period.endTime.toISOString().slice(0,-1), expiresAt]);
  }
}

export async function releaseRequestOccupancy(client: PoolClient, table: Tables, requestId: number) {
  await client.query(`DELETE FROM ${table("appointment_occupancy_periods")} WHERE request_id=$1`, [requestId]);
}

export async function listPendingReservationPeriods(pool: Pool, locationId: number) {
  const { rows } = await pool.query<{
    id: number; requestId: number; locationId: number; barberId: number; startTime: string;
    endTime: string; revision: number; expiresAt: Date;
  }>(`
    SELECT -p.id AS id,p.request_id AS "requestId",r.location_id AS "locationId",p.barber_id AS "barberId",
      to_char(p.start_time,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startTime",
      to_char(p.end_time,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endTime",
      r.revision,p.hold_expires_at AS "expiresAt"
    FROM ${requestHoldTable("appointment_occupancy_periods")} p
    JOIN ${requestHoldTable("appointment_requests")} r ON r.id=p.request_id
    WHERE r.location_id=$1 AND r.status IN ('pending','proposed') AND p.hold_expires_at>clock_timestamp()
    ORDER BY p.start_time,p.barber_id,p.id
  `, [locationId]);
  return rows;
}
