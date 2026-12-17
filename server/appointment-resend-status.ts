import type { Pool } from "pg";
import type { ResendAppointmentDelivery, ResendAppointmentOutcome } from "@shared/appointment-resend-delivery";
import { notificationTable } from "./notification-sms-profile";

export async function withAppointmentResendStatuses<T extends { id: number }>(
  pool: Pick<Pool, "query">, events: readonly T[],
) {
  const outcomes = new Map<number, ResendAppointmentDelivery>();
  const view = notificationTable("appointment_resend_email_outcomes");
  if (events.length && process.env.USE_MEMORY_STORAGE !== "true") {
    const { rows: [schema] } = await pool.query<{ ready: boolean }>("SELECT to_regclass($1) IS NOT NULL AS ready", [view]);
    if (schema.ready) {
      const { rows } = await pool.query<{ event_id: number; status: ResendAppointmentOutcome | null; last_signal_at: Date | null }>(
        `SELECT event_id,status,last_signal_at FROM ${view} WHERE event_id = ANY($1::int[])`,
        [events.map(({ id }) => id)],
      );
      for (const row of rows) outcomes.set(row.event_id, { status: row.status, lastSignalAt: row.last_signal_at });
    }
  }
  return events.map(event => ({ ...event, resendDelivery: outcomes.get(event.id) }));
}
