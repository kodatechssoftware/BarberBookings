export const appointmentSmsStatuses = [
  "pending", "accepted", "sent", "delivered", "failed", "unknown", "skipped", "suppressed",
] as const;

export type AppointmentSmsStatus = (typeof appointmentSmsStatuses)[number];

export function smsAllowsEmail(status: AppointmentSmsStatus) {
  return status === "failed" || status === "skipped";
}
