import type { AppointmentCommunicationEventType } from "@shared/appointment-communications";

const appointmentSmsCopy: Record<AppointmentCommunicationEventType, string> = {
  appointment_confirmation: "Reserva confirmada.",
  appointment_reminder_day_before: "Lembrete da sua reserva.",
  appointment_rescheduled: "Reserva reagendada.",
  appointment_updated: "Reserva atualizada.",
  appointment_cancelled: "Reserva cancelada.",
};

export function appointmentSmsDate(value: Date, timeZone: string) {
  return new Intl.DateTimeFormat("pt-PT", {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric",
  }).format(value);
}

export function formatAppointmentSms(
  establishment: string, type: AppointmentCommunicationEventType, start: Date, timeZone: string,
  schedule: readonly string[] = [],
) {
  const date = appointmentSmsDate(start, timeZone);
  const time = new Intl.DateTimeFormat("pt-PT", {
    timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(start).replace(":", "h");
  const rescheduled = type === "appointment_rescheduled";
  const dateLine = (rescheduled ? "Nova data: " : "Data: ") + date;
  const timeLine = (rescheduled ? "Nova hora: " : "Hora: ") + time;
  // Normalize input fields individually to keep the layout and count its line breaks.
  const line = (value: string) => value.normalize("NFC").replace(/\s+/g, " ").trim();
  return [
    line(establishment),
    appointmentSmsCopy[type],
    [dateLine, ...(schedule.length ? schedule.map(line) : [timeLine])].join("\n"),
  ].join("\n\n");
}
