export const appointmentCommunicationRoute = "/api/appointments/:id/communication";

export type AppointmentCommunicationKind =
  | "confirmation"
  | "reschedule"
  | "update"
  | "cancellation"
  | "reminder";

export type AppointmentWhatsAppStatus =
  | "pending"
  | "accepted"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "skipped"
  | "unknown";

export type AppointmentEmailStatus = "sending" | "sent" | "failed" | "missing" | "not_sent";

export type AppointmentCommunication = {
  kind: AppointmentCommunicationKind;
  whatsapp: AppointmentWhatsAppStatus;
  email: AppointmentEmailStatus | null;
  needsAttention: boolean;
};
