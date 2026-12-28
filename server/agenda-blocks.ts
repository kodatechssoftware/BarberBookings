import type { Pool } from "pg";
import type { AgendaBlock, AgendaBlockInput } from "@shared/agenda-blocks";
export { agendaBlockInput } from "@shared/agenda-blocks";

function table() {
  const schema = process.env.DATABASE_SCHEMA?.trim() || "public";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) throw new Error("Invalid database schema");
  return `"${schema}".agenda_blocks`;
}

const columns = `id, location_id AS "locationId", barber_id AS "barberId",
  to_char(start_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startTime",
  to_char(end_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endTime",
  reason, revision`;

const utc = (value: string | Date) => new Date(value).toISOString().slice(0, -1);

export async function listAgendaBlocks(pool: Pool, locationId: number, ownBarberId?: number) {
  if (process.env.USE_MEMORY_STORAGE === "true") return [];
  const result = await pool.query<AgendaBlock>(`
    SELECT ${columns} FROM ${table()}
    WHERE location_id = $1 AND ($2::integer IS NULL OR barber_id = $2 OR barber_id IS NULL)
    ORDER BY start_time, id
  `, [locationId, ownBarberId ?? null]);
  return result.rows;
}

export async function getAgendaBlock(pool: Pool, locationId: number, id: number) {
  const result = await pool.query<AgendaBlock>(`SELECT ${columns} FROM ${table()} WHERE location_id = $1 AND id = $2`, [locationId, id]);
  return result.rows[0];
}

export async function createAgendaBlock(pool: Pool, locationId: number, input: AgendaBlockInput) {
  const result = await pool.query<AgendaBlock>(`
    INSERT INTO ${table()} (location_id, barber_id, start_time, end_time, reason)
    VALUES ($1, $2, $3::timestamp, $4::timestamp, $5) RETURNING ${columns}
  `, [locationId, input.barberId, utc(input.startTime), utc(input.endTime), input.reason]);
  return result.rows[0];
}

export async function updateAgendaBlock(pool: Pool, locationId: number, id: number, revision: number, input: AgendaBlockInput) {
  const result = await pool.query<AgendaBlock>(`
    UPDATE ${table()} SET barber_id = $4, start_time = $5::timestamp, end_time = $6::timestamp,
      reason = $7, revision = revision + 1, updated_at = now()
    WHERE location_id = $1 AND id = $2 AND revision = $3 RETURNING ${columns}
  `, [locationId, id, revision, input.barberId, utc(input.startTime), utc(input.endTime), input.reason]);
  return result.rows[0];
}

export async function removeAgendaBlock(pool: Pool, locationId: number, id: number, revision: number) {
  const result = await pool.query(`
    DELETE FROM ${table()} WHERE location_id = $1 AND id = $2 AND revision = $3 RETURNING id
  `, [locationId, id, revision]);
  return result.rowCount === 1;
}

// Only occupancy is exposed to public booking. The reason and the owning
// location of a professional absence remain private.
export async function getAgendaBusyPeriods(
  pool: Pool, locationId: number, barberIds: number[], start?: Date, end?: Date,
) {
  if (process.env.USE_MEMORY_STORAGE === "true" || barberIds.length === 0) return [];
  const result = await pool.query<{ id: number; barberId: number; startTime: string; endTime: string; held: boolean }>(`
    SELECT b.id, p.barber_id AS "barberId", false AS held,
      to_char(b.start_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startTime",
      to_char(b.end_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endTime"
    FROM ${table()} b CROSS JOIN unnest($2::integer[]) AS p(barber_id)
    WHERE (b.barber_id = p.barber_id OR (b.barber_id IS NULL AND b.location_id = $1))
      AND ($3::timestamp IS NULL OR b.end_time > $3)
      AND ($4::timestamp IS NULL OR b.start_time < $4)
    UNION ALL
    SELECT p.id,p.barber_id,true,
      to_char(p.start_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      to_char(p.end_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    FROM ${table().replace('agenda_blocks','appointment_occupancy_periods')} p
    WHERE p.request_id IS NOT NULL AND p.barber_id=ANY($2::integer[]) AND p.hold_expires_at>clock_timestamp()
      AND ($3::timestamp IS NULL OR p.end_time>$3) AND ($4::timestamp IS NULL OR p.start_time<$4)
  `, [locationId, barberIds, start ? utc(start) : null, end ? utc(end) : null]);
  return result.rows.map((row) => ({
    id: row.held ? -1_000_000_000-row.id : -row.id,
    barberId: row.barberId,
    startTime: new Date(row.startTime),
    duration: (Date.parse(row.endTime) - Date.parse(row.startTime)) / 60_000,
    serviceId: null,
  }));
}


// A shop closure is also reflected in the public opening-hours information.
// Individual absences never close the establishment.
export async function getShopClosureRows(pool: Pool, locationId: number, timeZone: string) {
  if (process.env.USE_MEMORY_STORAGE === "true") return [];
  const result = await pool.query<{ startTime: string; endTime: string }>(`
    SELECT to_char(start_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startTime",
      to_char(end_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endTime"
    FROM ${table()} WHERE location_id=$1 AND barber_id IS NULL AND end_time > now() AT TIME ZONE 'UTC' - interval '1 day'
  `, [locationId]);
  const parts = (instant: string) => {
    const values = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
    return { day: `${values.year}-${values.month}-${values.day}`, time: `${values.hour}:${values.minute}` };
  };
  return result.rows.flatMap((row) => {
    const first = parts(row.startTime);
    const last = parts(row.endTime);
    const dates = [];
    for (let cursor = new Date(first.day + "T12:00:00Z");
      cursor.toISOString().slice(0, 10) <= last.day; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
      const dateKey = cursor.toISOString().slice(0, 10);
      const startTime = dateKey === first.day ? first.time : "00:00";
      const endTime = dateKey === last.day ? last.time : "24:00";
      if (startTime < endTime) dates.push({ dateKey, dayOfWeek: cursor.getUTCDay(), startTime, endTime, isOpen: false, closure: true });
    }
    return dates;
  });
}

// Only intervals hidden from the normal scoped agenda. Never expose a customer,
// appointment, request, reason or another location's identity in a drag response.
export async function listHiddenMovePeriods(pool: Pool, locationId: number, ids: number[], start: Date, end: Date) {
  const schema = table().split(".")[0];
  const result = await pool.query(`
    WITH team AS (
      SELECT bl.barber_id FROM ${schema}.barber_locations bl
      JOIN ${schema}.barbers b ON b.id=bl.barber_id AND b.is_visible
      WHERE bl.location_id=$1 AND bl.is_active AND bl.barber_id=ANY($2::int[])
    ), occupied AS (
      SELECT b.barber_id, b.start_time, b.end_time
      FROM ${table()} b JOIN team t USING (barber_id)
      WHERE b.location_id<>$1 AND b.end_time>$3 AND b.start_time<$4
      UNION ALL
      SELECT p.barber_id, p.start_time, p.end_time
      FROM ${schema}.appointment_occupancy_periods p JOIN team t USING (barber_id)
      LEFT JOIN ${schema}.appointments a ON a.id=p.appointment_id
      WHERE p.end_time>$3 AND p.start_time<$4 AND
        (a.location_id<>$1 OR (p.request_id IS NOT NULL AND p.hold_expires_at>clock_timestamp()))
    )
    SELECT barber_id AS "barberId",
      to_char(greatest(start_time,$3), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startTime",
      to_char(least(end_time,$4), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endTime"
    FROM occupied
  `, [locationId, ids, utc(start), utc(end)]);
  return result.rows;
}
