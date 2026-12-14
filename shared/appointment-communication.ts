import type { AppointmentSmsStatus } from "./appointment-sms";
export const appointmentCommunicationRoute = "/api/appointments/:id/communication";
export const appointmentCommunicationAlertsRoute = "/api/admin/appointment-communication/alerts";
export const appointmentManualWhatsAppRoute = "/api/appointments/:id/communication/manual-whatsapp";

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
  sms?: AppointmentSmsStatus;
  needsAttention: boolean;
};

export type AppointmentCommunicationOmission =
  | "no_phone" | "invalid_phone" | "no_email" | "no_consent"
  | "disabled" | "stale" | "reminder_expired" | "unavailable";

type AppointmentCommunicationActivity = {
  at: string;
  kind: "registered" | "whatsapp_attempted" | "whatsapp_accepted" | "whatsapp_sent"
    | "whatsapp_delivered" | "whatsapp_read" | "whatsapp_failed" | "email_attempted" | "email_accepted";
};

type AppointmentCommunicationDisplay = AppointmentCommunication & {
  eventId?: number;
  whatsappOmission?: AppointmentCommunicationOmission;
  emailOmission?: AppointmentCommunicationOmission;
  activity?: AppointmentCommunicationActivity;
  scheduledWhatsApp?: { at: string; timeZone: string };
  manualContact?: Pick<AppointmentManualWhatsAppAudit, "at" | "actor">;
};

export type AppointmentCommunicationDetails = {
  current: AppointmentCommunicationDisplay[];
  history: Array<Omit<AppointmentCommunicationDisplay, "needsAttention"> & { startTime: string }>;
  contacts?: AppointmentCommunicationContact[];
  manualWhatsApp?: {
    drafts: AppointmentManualWhatsAppDraft[];
    history: AppointmentManualWhatsAppAudit[];
  };
};

export type AppointmentManualWhatsAppDraft = {
  eventId: number;
  kind: AppointmentCommunicationKind;
  snapshot: string;
  message: string;
  unavailable: "no_phone" | "no_opt_in" | null;
};

export type AppointmentManualWhatsAppAudit = {
  id: number;
  eventId: number;
  kind: AppointmentCommunicationKind;
  action: "opened" | "contacted";
  actor: string;
  at: string;
};

export type AppointmentCommunicationContact = {
  eventId: number;
  kind: AppointmentCommunicationKind;
  snapshot: string;
};

export type AppointmentCommunicationAlert = {
  appointmentId: number;
  customerName: string;
  startTime: string;
  notifications: Array<AppointmentCommunicationContact & Pick<AppointmentCommunication, "email"> & { whatsapp?: AppointmentWhatsAppStatus }>;
};
