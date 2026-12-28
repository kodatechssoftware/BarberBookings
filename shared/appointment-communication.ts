import type { AppointmentSmsStatus } from "./appointment-sms";
import type { NotificationOperation } from "./notification-operations";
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

export type AppointmentEmailStatus = "pending" | "sending" | "sent" | "delivered" | "failed" | "unknown" | "missing" | "not_sent"
  | "delayed" | "bounced" | "complained";

export type AppointmentCommunication = {
  kind: AppointmentCommunicationKind;
  whatsapp: AppointmentWhatsAppStatus;
  email: AppointmentEmailStatus | null;
  sms?: AppointmentSmsStatus;
  needsAttention: boolean;
  channelsUnavailable?: boolean;
};

export type AppointmentCommunicationOmission =
  | "no_phone" | "invalid_phone" | "no_email" | "invalid_email" | "no_consent"
  | "disabled" | "stale" | "reminder_expired" | "unavailable";

type AppointmentCommunicationActivity = {
  at: string;
  kind: "registered" | "whatsapp_attempted" | "whatsapp_accepted" | "whatsapp_sent"
    | "whatsapp_delivered" | "whatsapp_read" | "whatsapp_failed" | "email_attempted" | "email_accepted" | "email_delivered";
};

type AppointmentCommunicationDisplay = AppointmentCommunication & {
  eventId?: number;
  revision?: number;
  whatsappOmission?: AppointmentCommunicationOmission;
  emailOmission?: AppointmentCommunicationOmission;
  smsOmission?: string;
  activity?: AppointmentCommunicationActivity;
  steps?: NotificationOperation["activity"];
  registeredOnly?: boolean;
  scheduledWhatsApp?: { at: string; timeZone: string };
  manualContact?: Pick<AppointmentManualWhatsAppAudit, "at" | "actor" | "method">;
};

export type AppointmentCommunicationDetails = {
  current: AppointmentCommunicationDisplay[];
  history: Array<Omit<AppointmentCommunicationDisplay, "needsAttention"> & { startTime: string }>;
  contacts?: AppointmentCommunicationContact[];
  seriesHistory?: NotificationOperation[];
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
  method?: AppointmentManualContactMethod;
};

export const manualContactMethods = { whatsapp: "WhatsApp", phone: "Telefone", email: "Email", in_person: "Presencial", other: "Outro" } as const;
export type AppointmentManualContactMethod = keyof typeof manualContactMethods;

export type AppointmentCommunicationContact = {
  eventId: number;
  kind: AppointmentCommunicationKind;
  snapshot: string;
};

export type AppointmentCommunicationAlert = {
  appointmentId: number;
  barberId?: number;
  customerName: string;
  startTime: string;
  notifications: Array<AppointmentCommunicationContact & Pick<AppointmentCommunication, "email" | "sms"> & { whatsapp?: AppointmentWhatsAppStatus }>;
};

export function communicationOutcome({ whatsapp, sms, email }: Pick<AppointmentCommunication, "whatsapp" | "sms" | "email">) {
  if (whatsapp === "read" || whatsapp === "delivered") return "WhatsApp entregue";
  if (sms === "delivered") return "SMS entregue";
  if (email === "delivered") return "Email entregue";
  if (email === "complained") return "Email entregue · assinalado como spam";
  if (email === "sent") return "Email aceite pelo fornecedor";
  if (sms === "accepted") return "SMS aceite pelo fornecedor";
  if (whatsapp === "accepted") return "WhatsApp aceite para envio";
  if (sms === "sent" || whatsapp === "sent" || sms === "unknown" || whatsapp === "unknown" || email === "unknown" || email === "delayed") {
    return "Entrega por confirmar";
  }
  if (sms === "pending" || whatsapp === "pending" || email === "sending" || email === "pending") return "Em processamento";
  return "Sem entrega confirmada";
}
