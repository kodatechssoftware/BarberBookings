import assert from "node:assert/strict";
import type { Pool } from "pg";

export async function prepareDevMigrationFixture(pool: Pool) {
  const { rows: [target] } = await pool.query<{ local: boolean; empty: boolean }>(`
    SELECT inet_server_addr() = '127.0.0.1'::inet AS local,
      NOT EXISTS (SELECT 1 FROM public.barber_services)
      AND NOT EXISTS (SELECT 1 FROM public.appointments)
      AND NOT EXISTS (SELECT 1 FROM public.barber_compensation_rules) AS empty
  `);
  assert.ok(target.local && target.empty, "This fixture only changes an empty table on disposable local PostgreSQL");
  // Drizzle describes the final table. Migration 0013 requires the original global shape.
  await pool.query(`
    ALTER TABLE public.barber_services DROP COLUMN location_id;
    ALTER TABLE public.barber_services ADD PRIMARY KEY (barber_id, service_id);
    ALTER TABLE public.appointments
      DROP COLUMN compensation_rule_id_snapshot,
      DROP COLUMN compensation_model_snapshot,
      DROP COLUMN commission_percent_snapshot,
      DROP COLUMN chair_rent_cents_snapshot,
      DROP COLUMN chair_rent_period_snapshot;
    ALTER TABLE public.barber_compensation_rules DROP COLUMN location_id;
    ALTER TABLE public.barber_compensation_rules DROP CONSTRAINT IF EXISTS barber_compensation_rules_model_check;
    ALTER TABLE public.barber_compensation_rules DROP CONSTRAINT IF EXISTS barber_compensation_rules_values_check;
  `);
}
