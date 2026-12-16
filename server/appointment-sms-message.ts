import type { AppointmentCommunicationEventType } from "@shared/appointment-communications";
import { measureSmsSegments } from "./sms-provider";

const appointmentSmsCopy: Record<AppointmentCommunicationEventType, string> = {
  appointment_confirmation: "Reserva confirmada!",
  appointment_reminder_day_before: "Lembrete da sua reserva.",
  appointment_rescheduled: "Reserva reagendada.",
  appointment_updated: "Reserva atualizada.",
  appointment_cancelled: "Reserva cancelada.",
};

function smsDate(value: Date, timeZone: string) {
  return new Intl.DateTimeFormat("pt-PT", {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric",
  }).format(value);
}

function smsField(value: string) {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

function clock(value: Date, timeZone: string) {
  return new Intl.DateTimeFormat("pt-PT", {
    timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(value).replace(":", "h");
}

export function formatAppointmentSms(
  establishment: string, type: AppointmentCommunicationEventType, start: Date, timeZone: string, service?: string | null,
) {
  const name = smsField(establishment);
  if (!name) return undefined;
  const shortName = name === "Baptista Barber Shop" ? "Baptista" : name;
  const title = appointmentSmsCopy[type];
  const date = smsDate(start, timeZone);
  const time = clock(start, timeZone);
  const rescheduled = type === "appointment_rescheduled";
  const dateLine = (rescheduled ? "Nova data: " : "Data: ") + date;
  const timeLine = (rescheduled ? "Nova hora: " : "Hora: ") + time;
  const serviceName = smsField(service ?? "");
  const full = [name, title, serviceName, dateLine + "\n" + timeLine].filter(Boolean).join("\n\n");
  const compactTitle = type === "appointment_reminder_day_before" ? "Lembrete da visita" : title.replace(/[.!]$/, "");
  const compact = [shortName, compactTitle, serviceName, date + " " + time].filter(Boolean).join("\n");
  const essential = [shortName, title, date + " " + time].join("\n");
  return [full, compact, essential].find(body => measureSmsSegments(body).segments === 1);
}
