import type { Pool, PoolClient } from "pg";
import type { SpecialHours, SpecialHoursInput } from "@shared/special-hours";
export { specialHoursInput } from "@shared/special-hours";

export function specialHoursTable() {
  const schema = process.env.DATABASE_SCHEMA?.trim() || "public";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) throw new Error("Invalid database schema");
  return `"${schema}".agenda_special_hours`;
}

const columns = 'id, barber_id AS "barberId", day::text AS date, periods, revision';

export async function listSpecialHours(pool: Pool | PoolClient, locationId: number, date?: string) {
  if (process.env.USE_MEMORY_STORAGE === "true") return [];
  return (await pool.query<SpecialHours>(`
    SELECT ${columns} FROM ${specialHoursTable()}
    WHERE location_id = $1 AND active AND ($2::date IS NULL OR day = $2::date)
    ORDER BY day, barber_id NULLS FIRST, id
  `, [locationId, date ?? null])).rows;
}

export async function getSpecialHours(pool: Pool, locationId: number, id: number) {
  return (await pool.query<SpecialHours>(`SELECT ${columns} FROM ${specialHoursTable()} WHERE location_id=$1 AND id=$2 AND active`,
    [locationId, id])).rows[0];
}

export async function createSpecialHours(pool: Pool, locationId: number, input: SpecialHoursInput) {
  return (await pool.query<SpecialHours>(`
    INSERT INTO ${specialHoursTable()} AS h(location_id, barber_id, day, periods)
      VALUES ($1,$2,$3::date,$4::jsonb)
    ON CONFLICT (location_id, (coalesce(barber_id,0)), day)
      DO UPDATE SET active=true, periods=excluded.periods, revision=h.revision+1, updated_at=now()
      WHERE NOT h.active
    RETURNING ${columns}
  `, [locationId, input.barberId, input.date, JSON.stringify(input.periods)])).rows[0];
}

// Date and scope are immutable. Removing a special schedule restores the
// weekly hours while retaining a marker for in-flight booking validation.
export async function changeSpecialHours(pool: Pool, locationId: number, id: number, revision: number, periods: SpecialHoursInput["periods"] | null) {
  return (await pool.query<SpecialHours>(`
    UPDATE ${specialHoursTable()} SET periods=coalesce($4::jsonb, '[]'::jsonb), active=$4::jsonb IS NOT NULL,
      revision=revision+1, updated_at=now()
    WHERE location_id=$1 AND id=$2 AND revision=$3 AND active RETURNING ${columns}
  `, [locationId, id, revision, periods === null ? null : JSON.stringify(periods)])).rows[0];
}
