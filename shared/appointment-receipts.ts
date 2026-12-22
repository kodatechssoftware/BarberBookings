import type { AppointmentServiceScheduleEntry } from "./appointment-service-schedule";

export const appointmentReceiptPath = "/consultar-marcacao";
export const appointmentReceiptTokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function appointmentReceiptHref(token: string) {
  return `${appointmentReceiptPath}#ref=${encodeURIComponent(token)}`;
}

export type AppointmentReceiptLink = { token: string; expiresAt: string; reference: string };

export type PublicAppointmentReceipt = {
  reference: string;
  status: "pending" | "proposed" | "refused" | "withdrawn" | "expired" | "booked" | "completed" | "cancelled" | "late_cancelled" | "no_show";
  location: { name: string; address: string; timeZone: string };
  startTime: string;
  services: AppointmentServiceScheduleEntry<string>[];
  proposalExpiresAt: string | null;
  requestRevision?: number;
  holdExpiresAt?: string | null;
};
