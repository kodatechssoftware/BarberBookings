import { getSafeBuildSha } from "./build-identity";
import { areWhatsappNotificationsEnabled } from "./whatsapp";
import {
  appointmentNotificationEventsEnabled, appointmentNotificationWorkerEnabled,
  appointmentRemindersEnabled, recurringWhatsappNotificationsEnabled,
  staffRequestEmailsEnabled, appointmentRequestProposalEmailsEnabled, appointmentRequestClientEmailsEnabled, appointmentRequestClientEmailWorkerEnabled,
} from "./runtime-environment";

// This status describes operational availability only. It never contains
// provider names, credentials, quotas, costs or other internal diagnostics.
export function getAdminRuntimeStatus() {
  const enabled = (name: string) => ["true", "1"].includes(process.env[name]?.trim().toLowerCase() || "");
  const externalSendingDisabled = appointmentNotificationEventsEnabled
    && !appointmentNotificationWorkerEnabled && !appointmentRemindersEnabled
    && !recurringWhatsappNotificationsEnabled && !areWhatsappNotificationsEnabled()
    && !(process.env.RESEND_API_KEY?.trim() && process.env.RESEND_FROM_EMAIL?.trim())
    && !enabled("NOTIFICATION_BULKGATE_ENABLED") && !enabled("META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED")
    && !staffRequestEmailsEnabled && !appointmentRequestProposalEmailsEnabled
    && !appointmentRequestClientEmailsEnabled && !appointmentRequestClientEmailWorkerEnabled;
  return { buildSha: getSafeBuildSha(), externalSendingDisabled };
}