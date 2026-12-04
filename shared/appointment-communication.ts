export const appointmentCommunicationRoute = "/api/appointments/:id/communication";
export const appointmentCommunicationAlertsRoute = "/api/admin/appointment-communication/alerts";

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

export type AppointmentEmailStatus = "pending" | "sending" | "sent" | "failed" | "unknown" | "missing" | "not_sent";

export type AppointmentCommunication = {
  kind: AppointmentCommunicationKind;
  whatsapp: AppointmentWhatsAppStatus;
  email: AppointmentEmailStatus | null;
  needsAttention: boolean;
};

export type AppointmentCommunicationDetails = {
  current: AppointmentCommunication[];
  history: Array<Omit<AppointmentCommunication, "needsAttention"> & { startTime: string }>;
};

export type AppointmentCommunicationAlert = {
  appointmentId: number;
  notifications: Array<Pick<AppointmentCommunication, "kind" | "email"> & { whatsapp?: AppointmentWhatsAppStatus }>;
};
