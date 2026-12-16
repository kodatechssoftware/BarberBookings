import type { Pool, PoolClient } from "pg";
import {
  formatServiceScheduleClock, type AppointmentServiceScheduleEntry,
} from "@shared/appointment-service-schedule";
import { notificationTable as table } from "./notification-sms-profile";

type ScheduledService = AppointmentServiceScheduleEntry<Date> & { startTime: Date };

export async function getAppointmentServiceSchedule(
  database: Pool | PoolClient, appointmentId: number, mode: "separated" | "all",
) {
  if (process.env.BUSINESS_VERTICAL?.trim().toLowerCase() !== "beauty") return [];
  const { rows: [schema] } = await database.query<{ installed: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS installed",
    [table(mode === "separated" ? "beauty_separated_service_offers" : "appointment_service_sets")],
  );
  if (!schema.installed) return [];
  const { rows } = await database.query<ScheduledService>(`
    SELECT segment.service_name_snapshot AS name, professional.name AS "professionalName",
      segment.start_time AT TIME ZONE 'UTC' AS "startTime", segment.duration_minutes AS "durationMinutes",
      segment.service_price_cents_snapshot AS "priceCents", segment.execution_stage AS "executionStage"
    FROM ${table("appointment_service_sets")} service_set
    JOIN ${table("appointment_service_segments")} segment USING (appointment_id)
    JOIN ${table("barbers")} professional ON professional.id = segment.barber_id
    WHERE service_set.appointment_id = $1 ${mode === "separated" ? "AND service_set.separated_schedule" : ""}
    ORDER BY segment.position
  `, [appointmentId]);
  return rows;
}

export function getSeparatedAppointmentSchedule(database: Pool | PoolClient, appointmentId: number) {
  return getAppointmentServiceSchedule(database, appointmentId, "separated");
}

export function formatSeparatedAppointmentIntervals(schedule: ScheduledService[], timeZone: string) {
  return schedule.map(({ startTime, durationMinutes }) => {
    const end = new Date(startTime.getTime() + durationMinutes * 60_000);
    return `${formatServiceScheduleClock(startTime, timeZone)}-${formatServiceScheduleClock(end, timeZone)}`;
  }).join(", ");
}
