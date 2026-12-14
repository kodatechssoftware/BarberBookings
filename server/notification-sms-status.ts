import type { Pool } from "pg";
import type { AppointmentSmsStatus } from "@shared/appointment-sms";
import { notificationTable } from "./notification-sms-profile";

export async function withSmsStatuses<T extends { id: number }>(connection: Pick<Pool, "query">, events: readonly T[], appointmentIds: number[]) {
  if (!events.length || process.env.USE_MEMORY_STORAGE === "true") {
    return events.map(event => ({ ...event, smsStatus: undefined, smsOverdue: false }));
  }
  const table = notificationTable("appointment_sms_attempts");
  const { rows:[relation] } = await connection.query("SELECT to_regclass($1) IS NOT NULL AS ready", [table]);
  if (!relation.ready) return events.map(event => ({ ...event, smsStatus: undefined, smsOverdue: false }));
  const { rows } = await connection.query(
    "SELECT event_id,status,reserved_at <= statement_timestamp() - interval '10 minutes' AS overdue FROM "
      + table + " WHERE appointment_id = ANY($1::int[])", [appointmentIds],
  );
  const byId = new Map(rows.map(row => [Number(row.event_id), row]));
  return events.map(event => {
    const row = byId.get(event.id);
    return { ...event, smsStatus: row?.status as AppointmentSmsStatus | undefined, smsOverdue: row?.overdue === true };
  });
}