import type { AppointmentCommunicationEventType } from "@shared/appointment-communications";
import { formatServiceScheduleClock, type AppointmentServiceScheduleEntry } from "@shared/appointment-service-schedule";
import { measureSmsSegments } from "./sms-provider";

const appointmentSmsCopy: Record<AppointmentCommunicationEventType, string> = {
  appointment_confirmation: "Reserva confirmada!",
  appointment_reminder_day_before: "Lembrete da sua reserva.",
  appointment_rescheduled: "Reserva reagendada.",
  appointment_updated: "Reserva atualizada.",
  appointment_cancelled: "Reserva cancelada.",
};

type SmsDetails = {
  serviceName?: string | null;
  schedule?: readonly (AppointmentServiceScheduleEntry<Date> & { startTime: Date })[];
  receiptUrl?: string;
};

function smsDate(value: Date, timeZone: string) {
  return new Intl.DateTimeFormat("pt-PT", {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric",
  }).format(value);
}

function smsField(value: string) {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

function minimumLayouts(establishment: string, status: string, details: string) {
  return [
    [establishment, status, details].join("\n\n"),
    [establishment, status].join("\n") + "\n\n" + details,
    [establishment, status, details].join("\n"),
  ];
}

function clock(value: Date, timeZone: string) {
  return formatServiceScheduleClock(value, timeZone).replace(":", "h");
}

function firstSingleSegment(variants: string[], receiptUrl?: string) {
  for (const body of variants) {
    if (measureSmsSegments(body).segments !== 1) continue;
    if (receiptUrl) {
      const withReceipt = body + "\n\n" + receiptUrl;
      if (measureSmsSegments(withReceipt).segments === 1) return withReceipt;
    }
    return body;
  }
  return undefined;
}

export function formatAppointmentSms(
  establishment: string, type: AppointmentCommunicationEventType, start: Date, timeZone: string, details: SmsDetails = {},
) {
  const name = smsField(establishment);
  if (!name) return undefined;
  const title = appointmentSmsCopy[type];
  const plainTitle = title.replace(/[.!]$/, "");
  const compactTitle = type === "appointment_reminder_day_before" ? "Lembrete da reserva" : plainTitle;
  const date = smsDate(start, timeZone);
  const time = clock(start, timeZone);
  const rescheduled = type === "appointment_rescheduled";
  const dateLine = (rescheduled ? "Nova data: " : "Data: ") + date;
  const timeLine = (rescheduled ? "Nova hora: " : "Hora: ") + time;
  const schedule = details.schedule ?? [];

  if (schedule.length > 1) {
    const intervals = schedule.map(service => {
      const end = new Date(service.startTime.getTime() + service.durationMinutes * 60_000);
      const startDay = smsDate(service.startTime, timeZone);
      const endDay = smsDate(end, timeZone);
      const from = (startDay === date ? "" : startDay + " ") + clock(service.startTime, timeZone);
      const to = (endDay === startDay ? "" : endDay + " ") + clock(end, timeZone);
      const interval = from + "-" + to;
      const labelled = smsField(service.name) + ": " + interval;
      return { interval, labelled, professional: smsField(service.professionalName ?? "") };
    });
    const full = intervals.map(({ labelled, professional }) => professional ? labelled + " (" + professional + ")" : labelled);
    const labelled = intervals.map(line => line.labelled);
    // Keep every distinct service interval, including appointments with gaps or overlap.
    // If even the timetable is too long, the caller must use an alternative channel.
    const windows = Array.from(new Set(intervals.map(line => line.interval)));
    const fullDetails = [dateLine, ...full].join("\n");
    return firstSingleSegment([
      [name, title, fullDetails].join("\n\n"),
      [name, plainTitle, fullDetails].join("\n\n"),
      [name, compactTitle, [date, ...labelled].join("\n")].join("\n\n"),
      ...minimumLayouts(name, compactTitle, [date, ...windows].join("\n")),
    ], details.receiptUrl);
  }

  const serviceName = smsField(schedule[0]?.name ?? details.serviceName ?? "");
  const fullDetails = dateLine + "\n" + timeLine;
  const compactDetails = date + " " + time;
  return firstSingleSegment([
    [name, title, serviceName, fullDetails].filter(Boolean).join("\n\n"),
    [name, plainTitle, serviceName, fullDetails].filter(Boolean).join("\n\n"),
    [name, compactTitle, [serviceName, compactDetails].filter(Boolean).join("\n")].join("\n\n"),
    ...minimumLayouts(name, compactTitle, compactDetails),
  ], details.receiptUrl);
}
