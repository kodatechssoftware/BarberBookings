import { z } from "zod";

export const notificationOperationsRoute = "/api/appointments/:id/notification-operations";
export const notificationPreferenceRoute = notificationOperationsRoute + "/sms-preference";

export const notificationPreferenceInput = z.strictObject({
  optedIn: z.boolean(),
  source: z.enum(["customer_in_person", "customer_phone", "customer_written"]),
  version: z.string().regex(/^[a-f0-9]{64}$/),
});

export type NotificationPreference = {
  phoneEligible: boolean;
  emailEligible: boolean;
  whatsappOptIn: boolean;
  smsOptIn: boolean | null;
  bookingSmsOptIn?: boolean | null;
  silentBooking?: boolean;
  version: string | null;
};

export const notificationLabels = {
  appointment_confirmation: "Confirmação da marcação",
  appointment_recurring_confirmation: "Confirmação de marcação recorrente",
  appointment_reminder_day_before: "Lembrete da marcação",
  appointment_rescheduled: "Reagendamento da marcação",
  appointment_updated: "Atualização da marcação",
  appointment_cancelled: "Cancelamento da marcação",
} as const;

export type NotificationOperation = {
  eventId: number;
  type: keyof typeof notificationLabels;
  revision: number;
  current: boolean;
  startAt: string;
  reminderScheduledAt: string | null;
  activity: { channel: "whatsapp" | "sms" | "email" | "manual"; status: string; at: string; omission?: string; actor?: string }[];
};
