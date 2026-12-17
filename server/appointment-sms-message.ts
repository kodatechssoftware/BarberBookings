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

function minimumLayouts(establishment: string, status: string, details: string) {
  return [
    [establishment, status, details].join("\n\n"),
    [establishment, status].join("\n") + "\n\n" + details,
    [establishment, status, details].join("\n"),
  ];
}

function clock(value: Date, timeZone: string) {
  return new Intl.DateTimeFormat("pt-PT", {
    timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(value).replace(":", "h");
}

export function formatAppointmentSms(
  establishment: string, type: AppointmentCommunicationEventType, start: Date, timeZone: string,
  service?: string | null, verifiedSenderId?: string,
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
  const serviceName = smsField(service ?? "");
  const fullDetails = dateLine + "\n" + timeLine;
  const compactDetails = date + " " + time;
  const dateAndTime = date + ", " + time;
  const [brandedCompact, ...condensedBranded] = serviceName
    ? minimumLayouts(name, compactTitle, serviceName + "\n" + compactDetails)
    : [];
  const senderIdentifiesEstablishment = name === "Baptista Barber Shop" && verifiedSenderId === "Baptista";
  const senderLayouts = senderIdentifiesEstablishment && serviceName
    ? [
      [title, serviceName, dateAndTime].join("\n\n"),
      [compactTitle, serviceName, dateAndTime].join("\n\n"),
      [compactTitle, serviceName, compactDetails].join("\n"),
    ]
    : [];
  return [
    [name, title, serviceName, fullDetails].filter(Boolean).join("\n\n"),
    [name, plainTitle, serviceName, fullDetails].filter(Boolean).join("\n\n"),
    ...(brandedCompact ? [[name, compactTitle, serviceName, dateAndTime].join("\n\n"), brandedCompact] : []),
    ...senderLayouts,
    ...condensedBranded,
    ...minimumLayouts(name, compactTitle, compactDetails),
  ].find(body => measureSmsSegments(body).segments === 1);
}
