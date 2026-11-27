import { authRuntimeMode } from "./auth-runtime";
import { validateBootstrapTokenConfiguration } from "./auth-bootstrap";
import { resolveBusinessRuntimeConfig } from "./business-runtime-config";

export { authRuntimeMode };

const appEnvironment = process.env.APP_ENV?.trim().toLowerCase();

export const isDevelopmentDeployment =
  process.env.NODE_ENV !== "production" || appEnvironment === "development";

export const isProductionDeployment =
  process.env.NODE_ENV === "production" && appEnvironment === "production";

const businessRuntimeResolution = resolveBusinessRuntimeConfig(process.env, {
  productionDeployment: isProductionDeployment,
});

export const resolvedBusinessConfig = businessRuntimeResolution.config;
let businessRuntimeWarningsLogged = false;

function explicitBoolean(name: string) {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) return undefined;
  if (["true", "1"].includes(value)) return true;
  if (["false", "0"].includes(value)) return false;
  throw new Error(`${name} must be true or false.`);
}

// Development keeps its existing defaults. Production capabilities are always
// fail-closed and require an explicit opt-in.
export const appointmentNotificationEventsEnabled =
  explicitBoolean("APPOINTMENT_NOTIFICATION_EVENTS_ENABLED") ?? isDevelopmentDeployment;

export const appointmentNotificationWorkerEnabled =
  explicitBoolean("NOTIFICATION_OUTBOX_WORKER_ENABLED") ?? isDevelopmentDeployment;

// Staff-facing request emails are separately gated and always fail closed.
// In-app notifications do not depend on this switch.
export const staffRequestEmailsEnabled =
  explicitBoolean("STAFF_REQUEST_EMAILS_ENABLED") ?? false;

// Client-facing proposal emails are independent from staff alerts and from
// confirmed-appointment notifications. They remain fail-closed everywhere.
export const appointmentRequestProposalEmailsEnabled =
  explicitBoolean("APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED") ?? false;

// Client-facing lifecycle emails (request received, refused and expired) are
// independent from proposal links and remain fail-closed in every environment.
export const appointmentRequestClientEmailsEnabled =
  explicitBoolean("APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED") ?? false;

// Delivery can be paused independently while events continue to be recorded.
// This is useful for controlled rollouts and keeps external providers off in QA.
export const appointmentRequestClientEmailWorkerEnabled =
  explicitBoolean("APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED") ?? false;

export const recurringWhatsappNotificationsEnabled =
  explicitBoolean("META_WHATSAPP_RECURRING_NOTIFICATIONS_ENABLED") ?? false;

// Reminders require the scheduled outbox column introduced by migration 0022.
// Existing installations remain fail-closed until the migration and template
// have been validated for that environment.
export const appointmentRemindersEnabled =
  explicitBoolean("APPOINTMENT_REMINDERS_ENABLED") ?? false;

export const bookingSlotIntervalMinutes =
  resolvedBusinessConfig.runtime.bookingSlotIntervalMinutes;

export function validateRuntimeConfiguration() {
  validateBootstrapTokenConfiguration();
  if (process.env.NODE_ENV === "production" && !["development", "production"].includes(appEnvironment || "")) {
    throw new Error("APP_ENV must be explicitly set to development or production when NODE_ENV=production.");
  }

  if (!businessRuntimeWarningsLogged) {
    businessRuntimeResolution.warnings.forEach((warning) => {
      console.warn(`[runtime-config] ${warning}`);
    });
    businessRuntimeWarningsLogged = true;
  }

  if (staffRequestEmailsEnabled
    && (!process.env.RESEND_API_KEY?.trim() || !process.env.RESEND_FROM_EMAIL?.trim())) {
    throw new Error("STAFF_REQUEST_EMAILS_ENABLED requires RESEND_API_KEY and RESEND_FROM_EMAIL.");
  }
  if (appointmentRequestProposalEmailsEnabled
    && (!process.env.RESEND_API_KEY?.trim() || !process.env.RESEND_FROM_EMAIL?.trim())) {
    throw new Error("APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED requires RESEND_API_KEY and RESEND_FROM_EMAIL.");
  }
  if (appointmentRequestClientEmailWorkerEnabled && !appointmentRequestClientEmailsEnabled) {
    throw new Error("APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED requires APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED.");
  }
  if (appointmentRequestClientEmailWorkerEnabled
    && (!process.env.RESEND_API_KEY?.trim() || !process.env.RESEND_FROM_EMAIL?.trim())) {
    throw new Error("APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED requires RESEND_API_KEY and RESEND_FROM_EMAIL.");
  }
  if (appointmentRequestProposalEmailsEnabled
    && !(process.env.PUBLIC_URL?.trim() || process.env.APP_BASE_URL?.trim())) {
    throw new Error("APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED requires PUBLIC_URL (or APP_BASE_URL).");
  }

  if (!isProductionDeployment) return;

  const publicUrl = (process.env.PUBLIC_URL || process.env.APP_BASE_URL || "").trim();
  if (!publicUrl) {
    throw new Error("PUBLIC_URL (or APP_BASE_URL) is required in Production.");
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(publicUrl);
  } catch {
    throw new Error("PUBLIC_URL (or APP_BASE_URL) must be a valid absolute URL in Production.");
  }
  if (parsedUrl.protocol !== "https:") {
    throw new Error("PUBLIC_URL (or APP_BASE_URL) must use HTTPS in Production.");
  }

  const sessionSecret = process.env.SESSION_SECRET?.trim() || "";
  if (sessionSecret.length < 32 || sessionSecret === "baptista-barber-shop-secret") {
    throw new Error("SESSION_SECRET must be explicitly configured with at least 32 characters in Production.");
  }

  if (appointmentNotificationWorkerEnabled && !appointmentNotificationEventsEnabled) {
    throw new Error("NOTIFICATION_OUTBOX_WORKER_ENABLED requires APPOINTMENT_NOTIFICATION_EVENTS_ENABLED.");
  }

  if (appointmentRemindersEnabled && (!appointmentNotificationEventsEnabled || !appointmentNotificationWorkerEnabled)) {
    throw new Error("APPOINTMENT_REMINDERS_ENABLED requires notification events and the outbox worker.");
  }

  const whatsappEnabled = ["true", "1"].includes(
    process.env.WHATSAPP_NOTIFICATIONS_ENABLED?.trim().toLowerCase() || "",
  );
  if (whatsappEnabled) {
    if (!appointmentNotificationEventsEnabled || !appointmentNotificationWorkerEnabled) {
      throw new Error("Production WhatsApp requires notification events and the outbox worker to be enabled.");
    }
    if (process.env.MESSAGING_PROVIDER?.trim().toLowerCase() !== "meta") {
      throw new Error("MESSAGING_PROVIDER must be meta when Production WhatsApp is enabled.");
    }
    const graphVersion = process.env.META_WHATSAPP_GRAPH_API_VERSION?.trim() || "";
    if (!/^v\d+\.\d+$/.test(graphVersion)
      || !process.env.META_WHATSAPP_PHONE_NUMBER_ID?.trim()
      || !process.env.META_WHATSAPP_WABA_ID?.trim()
      || !process.env.META_WHATSAPP_ACCESS_TOKEN?.trim()) {
      throw new Error("Meta WhatsApp configuration is incomplete while Production WhatsApp is enabled.");
    }
    const templateEnvironmentNames = [
      "META_WHATSAPP_CONFIRMATION_TEMPLATE",
      "META_WHATSAPP_RESCHEDULED_TEMPLATE",
      "META_WHATSAPP_UPDATED_TEMPLATE",
      "META_WHATSAPP_CANCELLED_TEMPLATE",
      "META_WHATSAPP_RECURRING_CONFIRMATION_TEMPLATE",
      ...(appointmentRemindersEnabled ? ["META_WHATSAPP_REMINDER_DAY_BEFORE_TEMPLATE"] : []),
    ];
    if (templateEnvironmentNames.some((name) => !process.env[name]?.trim())) {
      throw new Error("All Meta WhatsApp appointment templates must be explicitly configured when Production WhatsApp is enabled.");
    }
  }

  const webhookEnabled = ["true", "1"].includes(
    process.env.META_WHATSAPP_WEBHOOK_ENABLED?.trim().toLowerCase() || "",
  );
  if (webhookEnabled && (
    !process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim()
    || !process.env.META_WHATSAPP_APP_SECRET?.trim()
    || !process.env.META_WHATSAPP_WABA_ID?.trim()
    || !process.env.META_WHATSAPP_PHONE_NUMBER_ID?.trim()
  )) {
    throw new Error("Meta webhook configuration is incomplete while the Production webhook is enabled.");
  }

  const inboundAutoReplyEnabled = explicitBoolean("META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED") ?? false;
  if (inboundAutoReplyEnabled && (!webhookEnabled || !whatsappEnabled)) {
    throw new Error("Meta inbound auto-reply requires both the Meta webhook and WhatsApp notifications to be enabled.");
  }

  if (recurringWhatsappNotificationsEnabled && !whatsappEnabled) {
    throw new Error("Recurring WhatsApp notifications require WhatsApp notifications to be enabled.");
  }
}
