import type { AppointmentCommunicationEventType } from "@shared/appointment-communications";

const appointmentSmsCopy: Record<AppointmentCommunicationEventType, string> = {
  appointment_confirmation: "Marcação confirmada para",
  appointment_reminder_day_before: "Lembrete: tem marcação em",
  appointment_rescheduled: "Marcação reagendada para",
  appointment_updated: "Marcação atualizada para",
  appointment_cancelled: "Cancelámos a marcação de",
};

export function formatAppointmentSms(
  establishment: string, type: AppointmentCommunicationEventType, start: Date, timeZone: string, schedule?: string,
) {
  const date = new Intl.DateTimeFormat("pt-PT", {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric",
  }).format(start);
  const time = new Intl.DateTimeFormat("pt-PT", {
    timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(start).replace(":", "h");
  const details = schedule ? `. ${schedule}` : ` às ${time}`;
  return `${establishment}: ${appointmentSmsCopy[type]} ${date}${details}.`.normalize("NFC").replace(/\s+/g, " ").trim();
}
