import "dotenv/config";
import { z } from "zod";
import type { SmsPilotPolicy } from "./appointment-sms-fallback";

const prefix = "BEAUTY_NOTIFICATION_SIMULATION_";
const databaseNamePattern = /^beauty_notification_sim_[a-f0-9]{16}$/;
const modeKey = prefix + "ENABLED";
const policyKey = prefix + "POLICY";
const secretKey = prefix + "CONTACT_KEY";

export const simulationDatabaseMarker = "barberbookings:isolated-beauty-notification-simulation:v1";
export const simulationPhones = {
  "+447700900500": "whatsapp-delivered",
  "+447700900501": "sms-delivered",
  "+447700900502": "sms-failed",
  "+447700900503": "whatsapp-unknown",
  "+447700900504": "sms-accepted",
  "+447700900505": "sms-timeout",
} as const;

const positiveInt = z.number().int().min(1).max(1_000_000);
const policySchema = z.strictObject({
  locationId: positiveInt,
  eligibleFrom: z.iso.datetime(),
  smsOptIn: z.array(z.string().refine(phone => Object.hasOwn(simulationPhones, phone))).optional(),
  submissionTimeoutMs: z.number().int().min(100).max(30_000).optional(),
  limits: z.strictObject({
    monthlySegments: positiveInt.optional(),
    monthlyCents: positiveInt.optional(),
    segmentCostCents: positiveInt.max(10_000).optional(),
    monthlyBudgetEurMicros: z.number().int().positive().max(10_000_000_000).optional(),
    segmentCostEurMicros: z.number().int().positive().max(100_000_000).optional(),
    hourlyMessages: positiveInt.optional(),
    dailyPerContact: positiveInt.optional(),
    perAppointment: positiveInt.optional(),
    spikeWindowMinutes: positiveInt.max(1_440).optional(),
    spikeMinimumFailures: positiveInt.optional(),
    spikeFailurePercent: positiveInt.max(100).optional(),
  }).refine(limits => !(limits.monthlyCents !== undefined && limits.monthlyBudgetEurMicros !== undefined)
    && !(limits.segmentCostCents !== undefined && limits.segmentCostEurMicros !== undefined)).optional(),
});

export type BeautyNotificationSimulation = {
  databaseName: string;
  policy: SmsPilotPolicy;
  smsOptIn: ReadonlySet<string>;
};

const realDeliveryFlags = new Set([
  "WHATSAPP_NOTIFICATIONS_ENABLED",
  "META_WHATSAPP_WEBHOOK_ENABLED",
  "META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED",
  "META_WHATSAPP_RECURRING_NOTIFICATIONS_ENABLED",
  "STAFF_REQUEST_EMAILS_ENABLED",
  "APPOINTMENT_REQUEST_PROPOSAL_EMAILS_ENABLED",
  "APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED",
  "APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED",
]);

function assertLoopbackOrigin(value: string, setting: string, expectedPort: number) {
  try {
    const origin = new URL(value);
    if (origin.protocol === "http:" && origin.hostname === "127.0.0.1"
      && !origin.username && !origin.password && !origin.search && !origin.hash
      && origin.pathname === "/" && Number(origin.port || 80) === expectedPort) return;
  } catch {
    // Keep malformed URLs and their possible credentials out of startup logs.
  }
  throw new Error(`Beauty notification simulation requires ${setting} to use the local HTTP listener.`);
}

export function readBeautyNotificationSimulation(env: NodeJS.ProcessEnv): BeautyNotificationSimulation | undefined {
  const mode = env[modeKey]?.trim();
  if (mode && mode !== "true" && mode !== "false") throw new Error(`${modeKey} must be true or false.`);
  const settings = Object.keys(env).filter(key => key.startsWith(prefix) && env[key]?.trim());
  if (settings.some(key => ![modeKey, policyKey, secretKey].includes(key))) {
    throw new Error("Unrecognized Beauty notification simulation setting.");
  }

  let url: URL | undefined;
  try {
    url = new URL(env.DATABASE_URL || "");
  } catch {
    // Standard database validation remains responsible when simulation is off.
  }
  const databaseName = url?.pathname.slice(1) ?? "";
  if (mode !== "true") {
    if (settings.some(key => key !== modeKey) || databaseNamePattern.test(databaseName)) {
      throw new Error("Beauty notification simulation settings or database require explicit activation.");
    }
    return undefined;
  }

  if (env.APP_ENV !== "development" || !["development", "test"].includes(env.NODE_ENV ?? "")
    || env.BUSINESS_VERTICAL !== "beauty" || env.BEAUTY_V2_FEATURES_ENABLED !== "true"
    || env.AUTH_RUNTIME_MODE !== "canonical" || env.RENDER || env.RENDER_SERVICE_ID) {
    throw new Error("Beauty notification simulation requires a local canonical Beauty v2 development runtime.");
  }
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== "127.0.0.1"
    || !url.port || !url.username || !url.password || url.search || url.hash
    || !databaseNamePattern.test(databaseName) || (env.DATABASE_SCHEMA ?? "public") !== "public"
    || env.USE_MEMORY_STORAGE === "true" || Object.keys(env).some(key => /^PG[A-Z_]/i.test(key) && env[key]?.trim())) {
    throw new Error("Beauty notification simulation requires its dedicated loopback PostgreSQL database and public schema.");
  }
  if (env.APPOINTMENT_NOTIFICATION_EVENTS_ENABLED !== "true" || env.NOTIFICATION_OUTBOX_WORKER_ENABLED !== "true"
    || env.MESSAGING_PROVIDER !== "none") {
    throw new Error("Beauty notification simulation requires explicit outbox activation and MESSAGING_PROVIDER=none.");
  }
  for (const [name, value] of Object.entries(env)) {
    if (!value?.trim()) continue;
    const key = name.toUpperCase();
    if (realDeliveryFlags.has(key)) {
      if (!["false", "0"].includes(value.trim().toLowerCase())) {
        throw new Error(`Beauty notification simulation requires ${key} to be disabled.`);
      }
    } else if (/^(RESEND_|TWILIO_|EVOLUTION_|META_WHATSAPP_|SUPABASE_|SMTP_)/i.test(key)) {
      throw new Error("Beauty notification simulation cannot start with external provider configuration.");
    }
  }

  const rawPort = env.PORT ?? "5000";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65_535 || !env.PUBLIC_URL) {
    throw new Error("Beauty notification simulation requires a valid PORT and PUBLIC_URL.");
  }
  assertLoopbackOrigin(env.PUBLIC_URL, "PUBLIC_URL", port);
  for (const name of ["APP_BASE_URL", "VITE_API_URL", "ALLOWED_ORIGINS"]) {
    for (const origin of (env[name] ?? "").split(",").map(value => value.trim()).filter(Boolean)) {
      assertLoopbackOrigin(origin, name, port);
    }
  }

  let rawPolicy: unknown;
  try {
    rawPolicy = JSON.parse(env[policyKey] ?? "");
  } catch {
    throw new Error("Beauty notification simulation requires a valid JSON policy.");
  }
  const parsed = policySchema.safeParse(rawPolicy);
  const contactKeySecret = env[secretKey]?.trim() ?? "";
  if (!parsed.success || contactKeySecret.length < 32) {
    throw new Error("Invalid Beauty notification simulation policy or contact key.");
  }
  const { locationId, eligibleFrom, smsOptIn, limits, submissionTimeoutMs } = parsed.data;
  const start = new Date(eligibleFrom);
  if (!Number.isFinite(start.getTime()) || start > new Date()) {
    throw new Error("Beauty notification simulation policy requires an elapsed ISO UTC start time.");
  }
  return {
    databaseName,
    smsOptIn: new Set(smsOptIn),
    policy: { enabled: true, businessKey: databaseName, locationIds: [locationId], eligibleFrom: start,
      contactKeySecret, limits, submissionTimeoutMs },
  };
}

export const beautyNotificationSimulation = readBeautyNotificationSimulation(process.env);
