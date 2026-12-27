import { manualActor } from "./booking-consent";
import { validBookingChoice } from "@shared/booking-choice";
import { getAdminRuntimeStatus } from "./admin-runtime-status";
import { isLegacyAgendaBlock } from "@shared/legacy-agenda-block";
import { withSmsStatuses } from "./notification-sms-status";
import { withAppointmentResendStatuses } from "./appointment-resend-status";
import { beautyNotificationSimulation } from "./beauty-notification-simulation-config";
import { notificationOperationsRoute, notificationPreferenceInput, notificationPreferenceRoute } from "@shared/notification-operations";
import { requireNotificationOperator } from "./notification-diagnostics";
import { changeNotificationPreference, getNotificationPreferencePolicy, notificationPreference, readNotificationTimeline } from "./notification-operations";
import type { Express } from "express";
import type { Server } from "http";
import type { NextFunction, Request, Response } from "express";
import {
  AppointmentExtrasError,
  DatabaseStorage,
  type CreateAppointmentStorageRequest,
  CustomerNoteIdentityConflictError,
  customerNoteIdentityConflictCode,
  appointmentBarberLocationUnavailableCode,
  appointmentExtraAmountInvalidCode,
  appointmentExtraIdsInvalidCode,
  appointmentExtrasNotAllowedForRecurringCode,
  appointmentExtrasNotEditableCode,
  appointmentLocationInactiveCode,
  getShopDateBounds,
  isAppointmentConflictError,
  isAppointmentLocationIntegrityError,
  storage,
  type AppointmentExtraInput,
} from "./storage";
import { loadBarberAvatar, publicAvatarVariant, referencedBarberId } from "./barber-avatars";
import {
  api,
  serviceCategoryCreateInputSchema,
  serviceCategoryOrderInputSchema,
  serviceCategoryUpdateInputSchema,
} from "@shared/routes";
import { z } from "zod";
import { randomUUID } from "crypto";
import {
  sendBookingCancellationConfirmation,
  sendBookingConfirmation,
} from "./email";
import { areWhatsappNotificationsEnabled, MetaWhatsAppTestError, sendMetaWhatsAppTestMessage } from "./whatsapp";
import {
  appointmentNotificationEventsEnabled,
  appointmentNotificationWorkerEnabled,
  appointmentRemindersEnabled,
  bookingSlotIntervalMinutes,
  isDevelopmentDeployment,
  recurringExpensesEnabled,
} from "./runtime-environment";
import { getAppointmentReminderAvailableAt } from "./appointment-reminders";
import {
  appointmentCommunicationAlertsRoute,
  appointmentCommunicationRoute,
  appointmentManualWhatsAppRoute,
} from "@shared/appointment-communication";
import {
  buildManualWhatsAppDraft,
  currentFailedWhatsApp,
  getAppointmentCommunicationDetails,
  getManualWhatsAppHistory,
  isSameManualWhatsAppAppointment,
  manualWhatsAppAuditActions,
  communicationContact,
  contactableNotifications,
  manualContactAuditSummary,
  manualWhatsAppAuditScope,
} from "./appointment-communication";
import {
  calculateAppointmentsFinancials,
  createDefaultCompensationRule as defaultCompensationRule,
  loadAppointmentsFinancials,
  type AppointmentFinancialResult,
} from "./appointment-finance";
import {
  bookingSlotIntervalMessage,
  isMinuteOfDayAligned,
} from "@shared/booking-slot-interval";
import { getAppointmentCompletionTimingError } from "@shared/appointment-completion";
import {
  DEFAULT_APPOINTMENT_DURATION_MINUTES,
  hasAppointmentServiceTermsSnapshot,
  getAppointmentServiceName as resolveAppointmentServiceName,
  getEffectiveAppointmentDurationMinutes as resolveAppointmentDurationMinutes,
  getAppointmentPriceCents as resolveAppointmentPriceCents,
  MAX_APPOINTMENT_DURATION_MINUTES,
  MAX_APPOINTMENT_SERVICE_NAME_LENGTH,
  MAX_APPOINTMENT_SERVICE_PRICE_CENTS,
  type AppointmentServiceTermsLike,
} from "@shared/appointment-service-terms";
import {
  isMetaWebhookEnabled,
  recordMetaWebhookStatuses,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
} from "./meta-webhook";
import { pool } from "./db";
import { specialHoursInput, listSpecialHours, getSpecialHours, createSpecialHours, changeSpecialHours } from "./special-hours";
import { getCalendarDateBounds } from "./calendar-timezone";
import { agendaBlockInput, listAgendaBlocks, getAgendaBlock, createAgendaBlock, updateAgendaBlock, removeAgendaBlock, getAgendaBusyPeriods, getShopClosureRows } from "./agenda-blocks";
import { auditLogs } from "@shared/schema";
import { bookingAttemptHeader, bookingRecoveryPaths, type BookingOutcome } from "@shared/public-booking-recovery";
import {
  bindBookingAttempt, bookingAttemptKey, bookingReceipt, bookingRequestHash, bookingWriteFenceEnabled,
  bookingSelectionSchema, BookingRecoveryError, finishBookingAttempt,
  getBookingMaintenance, issueBookingAttempt, maintenanceUpdateSchema,
  publicBookingPolicy, recoverBooking, recoveryMode, updateBookingMaintenance,
  type BookingAttemptContext,
} from "./public-booking-recovery";
import bcrypt from "bcryptjs";
import session from "express-session";
import connectPg from "connect-pg-simple";
import ExcelJS from 'exceljs';
import {
  appointmentStatuses,
  appointmentPaymentMethods,
  businessExpenseCategories,
  businessExpenseRecurrences,
  insertExtraDefinitionSchema,
  insertServiceSchema,
  updateExtraDefinitionSchema,
  type ExtraDefinition,
  type ServiceCatalogueItem,
  type Appointment,
  type AppointmentExtra,
  type AppointmentPaymentMethod,
  type BarberCompensationRule,
  type BarberCompensationModel,
  type ChairRentPeriod,
  type BusinessExpenseCategory,
  type BusinessExpenseRecurrence,
} from "@shared/schema";
import {
  emailValidationMessage,
  isValidOptionalEmail,
  normalizeEmail,
} from "@shared/customer-validation";
import {
  normalizeSupportedPhone,
  supportedPhoneValidationMessage,
  supportedPhonesMatch,
} from "@shared/phone-countries";
import {
  getOpenPublicBookingWindow,
  getPublicBookingWindow,
  isDateWithinPublicBookingWindow,
  PUBLIC_BOOKING_WINDOW_CLOSED_CODE,
} from "@shared/public-booking-window";
import { parseMultiLocationConfig } from "@shared/multi-location-config";
import { locationInputSchema, locationUpdateSchema } from "@shared/locations";
import {
  assignBarberToLocation,
  assignServiceToLocation,
  createLocation,
  listBookableLocations,
  getBarberIdsForLocation,
  getBarberLocationSummaries,
  getDefaultLocation,
  getLocation,
  getLocationIdsForBarber,
  getServiceIdsForLocation,
  listLocations,
  removeBarberFromLocation,
  updateLocation,
} from "./location-store";
import { getPublicBaseUrl } from "./public-url";
import {
  createRecurringExpenseSeries,
  createRecurringExpenseVersion,
  deleteRecurringExpenseSeries,
  listRecurringExpenseSeries,
  setRecurringExpenseSeriesState,
  updateRecurringExpenseSeries,
  updateRecurringExpenseOccurrence,
} from "./recurring-expenses";

const PostgresSessionStore = connectPg(session);

const SHOP_TIME_ZONE = process.env.SHOP_TIME_ZONE || "Europe/Lisbon";
const PUBLIC_BOOKING_NEXT_MONTH_OPEN_DAY = process.env.PUBLIC_BOOKING_NEXT_MONTH_OPEN_DAY;
const PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED = process.env.PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED === "true";
const MULTI_LOCATION_CONFIG = parseMultiLocationConfig(process.env);
const SINGLE_LOCATION_ADMIN_ENABLED = !MULTI_LOCATION_CONFIG.enabled;
const CANCELLATION_POLICY_HOURS = Number(process.env.CANCELLATION_POLICY_HOURS || 4);
const DEPOSIT_LONG_SERVICE_MINUTES = Number(process.env.DEPOSIT_LONG_SERVICE_MINUTES || 45);
const DEPOSIT_RISK_THRESHOLD = Number(process.env.DEPOSIT_RISK_THRESHOLD || 2);
const BARBER_INVITE_EXPIRY_DAYS = Number(process.env.BARBER_INVITE_EXPIRY_DAYS || 7);
const isProduction = process.env.NODE_ENV === "production";
const useMemoryStorage = process.env.USE_MEMORY_STORAGE === "true";
const databaseSchema = process.env.DATABASE_SCHEMA?.trim();
const sessionSchemaName =
  databaseSchema && databaseSchema !== "public" ? databaseSchema : undefined;
const metaWhatsappTestInputSchema = z.object({
  recipient: z.string().trim().min(7).max(32),
}).strict();

function maskWhatsappRecipient(phone: string) {
  if (phone.length <= 5) return phone;
  return `${phone.slice(0, 3)}***${phone.slice(-3)}`;
}

function quoteSqlIdentifier(identifier: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Unsafe database identifier: ${identifier}`);
  }

  return `"${identifier.replace(/"/g, '""')}"`;
}

async function ensureSessionStoreTable() {
  if (useMemoryStorage) return;

  const schemaName = sessionSchemaName || "public";
  const qualifiedTableName = `${quoteSqlIdentifier(schemaName)}.${quoteSqlIdentifier("session")}`;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${qualifiedTableName} (
      sid varchar NOT NULL COLLATE "default",
      sess json NOT NULL,
      expire timestamp(6) NOT NULL,
      CONSTRAINT session_pkey PRIMARY KEY (sid)
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS "IDX_session_expire"
    ON ${qualifiedTableName} (expire)
  `);
}

const shopDateFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: SHOP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const shopDateTimeFormatter = new Intl.DateTimeFormat("pt-PT", {
  timeZone: SHOP_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const weekdays: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function formatShopDateTime(date: Date) {
  return shopDateTimeFormatter.format(date).replace(",", "");
}

const appointmentStatusSet = new Set<string>(appointmentStatuses);
const appointmentPaymentMethodSet = new Set<string>(appointmentPaymentMethods);
const appointmentStatusLabels: Record<Appointment["status"], string> = {
  booked: "Marcada",
  completed: "Concluída",
  cancelled: "Cancelada",
  late_cancelled: "Cancelamento tardio",
  no_show: "Falta",
};
const appointmentPaymentMethodLabels: Record<AppointmentPaymentMethod, string> = {
  pending: "Por confirmar",
  cash: "Dinheiro",
  card: "Multibanco",
  voucher: "Vale/Cupão",
  gift: "Oferta",
};

type AppSession = session.Session & Partial<session.SessionData> & {
  adminId?: number;
  barberId?: number;
  role?: "admin" | "barber";
};

const customerNotesInputSchema = z.object({
  customerName: z.string().trim().max(120, "O nome não pode ter mais de 120 caracteres.").optional(),
  email: z.string().email().or(z.literal("")).optional(),
  notes: z.string().max(1200, "As notas não podem ter mais de 1200 caracteres."),
});
const customerNotesByAppointmentInputSchema = z.object({
  appointmentId: z.number().int().positive("Indique uma marcação válida."),
  notes: z.string().max(1200, "As notas não podem ter mais de 1200 caracteres."),
});

const barberUpdateInputSchema = api.barbers.create.input.partial();
const businessExpenseInputSchema = z.object({
  category: z.enum(businessExpenseCategories),
  description: z.string().trim().min(1, "Indique a descrição da despesa.").max(160, "A descrição não pode ter mais de 160 caracteres."),
  amountCents: z.number().int().min(0, "O valor não pode ser negativo.").max(10_000_000, "O valor indicado é demasiado elevado."),
  expenseDate: z.string().trim().refine(isCalendarDate, "Data inválida."),
  recurrence: z.enum(businessExpenseRecurrences).default("once"),
  notes: z.string().trim().max(500, "As notas não podem ter mais de 500 caracteres.").optional().nullable(),
});
const businessExpenseUpdateInputSchema = businessExpenseInputSchema
  .omit({ recurrence: true })
  .partial()
  .extend({ recurrence: z.enum(businessExpenseRecurrences).optional() });
const recurringExpenseTermsInputSchema = businessExpenseInputSchema.omit({ expenseDate: true }).extend({
  recurrence: z.enum(["weekly", "monthly"]),
});
const recurringExpenseSeriesInputSchema = recurringExpenseTermsInputSchema.extend({
  startDate: z.string().trim().refine(isCalendarDate, "Data inválida."),
  idempotencyKey: z.string().uuid("Identificador de pedido inválido."),
});
const recurringExpenseSeriesUpdateInputSchema = recurringExpenseTermsInputSchema.extend({
  startDate: z.string().trim().refine(isCalendarDate, "Data inválida."),
});
const recurringExpenseVersionInputSchema = recurringExpenseTermsInputSchema.extend({
  effectiveFrom: z.string().trim().refine(isCalendarDate, "Data inválida."),
});
const recurringExpenseStateInputSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("pause"),
    effectiveFrom: z.string().trim().refine(isCalendarDate, "Data de início inválida."),
    resumeOn: z.string().trim().refine(isCalendarDate, "Data de retoma inválida.").optional().nullable(),
  }),
  z.object({
    action: z.literal("resume"),
    effectiveFrom: z.string().trim().refine(isCalendarDate, "Data de retoma inválida."),
  }),
  z.object({
    action: z.literal("end"),
    effectiveFrom: z.string().trim().refine(isCalendarDate, "Data de término inválida."),
  }),
]);
const recurringExpenseOccurrenceInputSchema = businessExpenseInputSchema.pick({
  category: true,
  description: true,
  amountCents: true,
  notes: true,
});

type BarberCompensationInput = {
  compensationModel?: BarberCompensationModel;
  commissionPercent?: number | null;
  chairRentCents?: number | null;
  chairRentPeriod?: ChairRentPeriod | null;
};

const blacklistInputSchema = z.object({
  phone: z
    .string()
    .trim()
    .refine((value) => Boolean(normalizeSupportedPhone(value)), supportedPhoneValidationMessage)
    .transform((value) => normalizeSupportedPhone(value)),
  email: z
    .string()
    .nullish()
    .transform((value) => normalizeEmail(value))
    .refine(isValidOptionalEmail, emailValidationMessage),
  reason: z.string().trim().max(500).optional(),
  cancelFutureAppointments: z.boolean().optional(),
});
const shopWeekdayFormatter = new Intl.DateTimeFormat("pt-PT", {
  timeZone: SHOP_TIME_ZONE,
  weekday: "long",
});

const loginInputSchema = z.object({
  username: z.string().trim().min(1).max(120),
  password: z.string().min(1).max(200),
});

const adminCreateInputSchema = z.object({
  username: z.string().trim().min(3, "O utilizador deve ter pelo menos 3 caracteres.").max(80),
  password: z.string().min(8, "A palavra-passe deve ter pelo menos 8 caracteres.").max(200),
  email: z.string().trim().max(120).refine(
    (value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
    "Indique um email válido.",
  ).optional().nullable(),
});

const barberInvitePasswordSchema = z.object({
  password: z.string().min(8, "A palavra-passe deve ter pelo menos 8 caracteres.").max(200),
});

let blacklistMutationQueue: Promise<void> = Promise.resolve();

async function withBlacklistMutationLock<T>(callback: () => Promise<T>): Promise<T> {
  const previousMutation = blacklistMutationQueue;
  let releaseMutation!: () => void;
  blacklistMutationQueue = new Promise<void>((resolve) => {
    releaseMutation = resolve;
  });

  await previousMutation;
  try {
    return await callback();
  } finally {
    releaseMutation();
  }
}

function getAppSession(req: Request) {
  return req.session as AppSession;
}

type AuditLogInput = {
  actorType?: string;
  actorId?: number | null;
  actorName?: string | null;
  action: string;
  entityType: string;
  entityId?: number | null;
  summary: string;
  metadata?: Record<string, unknown> | string | null;
};

async function getAuditActor(req: Request) {
  const appSession = getAppSession(req);

  if (appSession.role === "barber" && appSession.barberId) {
    const barber = await storage.getBarber(appSession.barberId, { avatarReferences: true });
    return {
      actorType: "barber",
      actorId: appSession.barberId,
      actorName: barber?.name || "Barbeiro",
    };
  }

  if (appSession.role === "admin" && appSession.adminId) {
    return {
      actorType: "admin",
      actorId: appSession.adminId,
      actorName: "Administrador",
    };
  }

  return {
    actorType: "system",
    actorId: null,
    actorName: "Sistema",
  };
}

function recordAuditLog(req: Request, input: AuditLogInput) {
  void (async () => {
    try {
      const actor = input.actorType
        ? {
            actorType: input.actorType,
            actorId: input.actorId ?? null,
            actorName: input.actorName ?? null,
          }
        : await getAuditActor(req);

      const metadata = input.metadata
        ? typeof input.metadata === "string"
          ? input.metadata
          : JSON.stringify(input.metadata)
        : null;

      await storage.createAuditLog({
        ...actor,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        summary: input.summary,
        metadata,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("Audit log skipped:", message);
    }
  })();
}

function getSessionSameSite(): "lax" | "strict" | "none" {
  const value = (process.env.SESSION_SAME_SITE || (isProduction ? "none" : "lax")).toLowerCase();

  if (value === "strict" || value === "none") {
    return value;
  }

  return "lax";
}

function saveSession(req: Request) {
  return new Promise<void>((resolve, reject) => {
    req.session.save((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function getShopDateParts(date: Date) {
  const parts = Object.fromEntries(
    shopDateFormatter
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );

  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: weekdays[parts.weekday] ?? -1,
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

function isBeforeShopToday(date: Date) {
  return getShopDateParts(date).dateKey < getShopDateParts(new Date()).dateKey;
}

function isBeforeNow(date: Date) {
  return date.getTime() < Date.now();
}

function getBookingSlotValidationError(date: Date, timeZone: string) {
  if (Number.isNaN(date.getTime())) return "Data ou hora inválida.";

  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);

  return isMinuteOfDayAligned(hour, minute, bookingSlotIntervalMinutes)
    ? null
    : bookingSlotIntervalMessage(bookingSlotIntervalMinutes);
}

function requestLocationTimeZone(res: Response) {
  const locationTimeZone = res.locals.location?.timezone;
  return typeof locationTimeZone === "string" && locationTimeZone.trim()
    ? locationTimeZone
    : SHOP_TIME_ZONE;
}

function currentPublicBookingWindow(now = new Date()) {
  return PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED
    ? getPublicBookingWindow(now, SHOP_TIME_ZONE, PUBLIC_BOOKING_NEXT_MONTH_OPEN_DAY)
    : getOpenPublicBookingWindow(now, SHOP_TIME_ZONE, PUBLIC_BOOKING_NEXT_MONTH_OPEN_DAY);
}

function sendPublicBookingWindowClosed(res: Response) {
  const bookingWindow = currentPublicBookingWindow();
  return res.status(400).json({
    code: PUBLIC_BOOKING_WINDOW_CLOSED_CODE,
    message: `Esta data ainda não está disponível. O próximo mês abre para marcações no dia ${bookingWindow.openDay}.`,
    bookingWindow,
  });
}

function addDaysToShopCalendarDate(year: number, month: number, day: number, days: number) {
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function getShopTimeZoneOffsetMs(date: Date) {
  const parts = getShopDateParts(date);
  const shopTimeAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
  );

  return shopTimeAsUtc - date.getTime();
}

function createShopDateTime(year: number, month: number, day: number, hour: number, minute: number) {
  const shopTimeAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  let result = new Date(shopTimeAsUtc - getShopTimeZoneOffsetMs(new Date(shopTimeAsUtc)));
  const adjustedResult = new Date(shopTimeAsUtc - getShopTimeZoneOffsetMs(result));

  if (adjustedResult.getTime() !== result.getTime()) {
    result = adjustedResult;
  }

  return result;
}

function addWeeksPreservingShopTime(startTime: Date, weeks: number) {
  const start = getShopDateParts(startTime);
  const targetDate = addDaysToShopCalendarDate(start.year, start.month, start.day, weeks * 7);

  return createShopDateTime(
    targetDate.year,
    targetDate.month,
    targetDate.day,
    start.hour,
    start.minute,
  );
}

type MinutePeriod = { start: number; end: number };

function getDefaultShopWorkingPeriods(weekday: number): MinutePeriod[] {
  if (weekday === 1) {
    return [{ start: 14 * 60, end: 20 * 60 }];
  }

  if (weekday >= 2 && weekday <= 5) {
    return [
      { start: 9 * 60, end: 13 * 60 },
      { start: 14 * 60, end: 20 * 60 },
    ];
  }

  if (weekday === 6) {
    return [
      { start: 9 * 60, end: 13 * 60 },
      { start: 14 * 60, end: 19 * 60 },
    ];
  }

  return [];
}

function getDefaultShopAvailabilityRows() {
  return [
    { dayOfWeek: 0, startTime: "09:00", endTime: "13:00", isOpen: false },
    { dayOfWeek: 1, startTime: "14:00", endTime: "20:00", isOpen: true },
    { dayOfWeek: 2, startTime: "09:00", endTime: "13:00", isOpen: true },
    { dayOfWeek: 2, startTime: "14:00", endTime: "20:00", isOpen: true },
    { dayOfWeek: 3, startTime: "09:00", endTime: "13:00", isOpen: true },
    { dayOfWeek: 3, startTime: "14:00", endTime: "20:00", isOpen: true },
    { dayOfWeek: 4, startTime: "09:00", endTime: "13:00", isOpen: true },
    { dayOfWeek: 4, startTime: "14:00", endTime: "20:00", isOpen: true },
    { dayOfWeek: 5, startTime: "09:00", endTime: "13:00", isOpen: true },
    { dayOfWeek: 5, startTime: "14:00", endTime: "20:00", isOpen: true },
    { dayOfWeek: 6, startTime: "09:00", endTime: "13:00", isOpen: true },
    { dayOfWeek: 6, startTime: "14:00", endTime: "19:00", isOpen: true },
  ];
}

async function ensureDefaultShopAvailability() {
  const defaultLocation = await getDefaultLocation();
  const locationId = defaultLocation?.id ?? 1;
  const availability = await storage.getShopAvailability(locationId);
  if (availability.length === 0) {
    await storage.replaceShopAvailability(getDefaultShopAvailabilityRows(), locationId);
  }
}

function parseTimeToMinutes(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;

  return hours * 60 + minutes;
}

function parsePositiveInteger(value: unknown) {
  const parsed = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function hasOverlappingAvailabilityPeriods(
  rows: Array<{ dayOfWeek: number; startTime: string; endTime: string }>,
) {
  const periodsByDay = new Map<number, Array<{ start: number; end: number }>>();

  for (const row of rows) {
    const start = parseTimeToMinutes(row.startTime);
    const end = parseTimeToMinutes(row.endTime);
    if (start === null || end === null) continue;
    const periods = periodsByDay.get(row.dayOfWeek) || [];
    periods.push({ start, end });
    periodsByDay.set(row.dayOfWeek, periods);
  }

  return Array.from(periodsByDay.values()).some((periods) => {
    const ordered = [...periods].sort((first, second) => first.start - second.start || first.end - second.end);
    return ordered.some((period, index) => index > 0 && period.start < ordered[index - 1].end);
  });
}

function normalizePhone(value?: string | null) {
  return normalizeSupportedPhone(value);
}

function normalizeCustomerPhoneForStorage(value?: string | null) {
  return normalizeSupportedPhone(value);
}

function normalizeCustomerName(value?: string | null) {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function customerContactMatches(appointment: Appointment, phone?: string, email?: string) {
  const samePhone = phone && normalizePhone(appointment.customerPhone) === phone;
  const sameEmail = email && appointment.customerEmail?.toLowerCase() === email;
  return Boolean(samePhone || sameEmail);
}

function customerNameMatches(appointment: Appointment, customerNameKey?: string) {
  return !customerNameKey || normalizeCustomerName(appointment.customerName) === customerNameKey;
}

function customerIdentityMatches(
  appointment: Appointment,
  phone?: string,
  email?: string,
  customerNameKey?: string,
) {
  return customerContactMatches(appointment, phone, email) && customerNameMatches(appointment, customerNameKey);
}

function isKnownAppointmentStatus(status: unknown): status is Appointment["status"] {
  return typeof status === "string" && appointmentStatusSet.has(status);
}

function isKnownAppointmentPaymentMethod(paymentMethod: unknown): paymentMethod is AppointmentPaymentMethod {
  return typeof paymentMethod === "string" && appointmentPaymentMethodSet.has(paymentMethod);
}

function getCompletedAppointmentPaymentMethodError(paymentMethod: unknown) {
  if (paymentMethod !== undefined && !isKnownAppointmentPaymentMethod(paymentMethod)) {
    return "Método de pagamento inválido.";
  }
  if (!paymentMethod || paymentMethod === "pending") {
    return "Indique como o cliente pagou antes de concluir a marcação.";
  }
  return null;
}

function getStatusPatch(status: Appointment["status"]) {
  const patch: { status: Appointment["status"]; cancelledAt?: Date | null } = { status };

  if (status === "cancelled" || status === "late_cancelled") {
    patch.cancelledAt = new Date();
  }

  if (status === "booked" || status === "completed") {
    patch.cancelledAt = null;
  }

  return patch;
}

async function getFutureBookedCustomerAppointments(phone: string, email?: string) {
  const now = new Date();
  return (await storage.getAppointmentsForContact(phone, email ?? ""))
    .filter((appointment) =>
      appointment.status === "booked" &&
      new Date(appointment.startTime).getTime() >= now.getTime() &&
      customerContactMatches(appointment, phone, email)
    )
    .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
}

async function getBlacklistAppointmentSummaries(appointments: Appointment[]) {
  const [barbers, services] = await Promise.all([
    storage.getBarbers({ avatarReferences: true }),
    storage.getServices(),
  ]);
  const barbersById = new Map(barbers.map((barber) => [barber.id, barber]));
  const serviceNamesById = new Map(services.map((service) => [service.id, service.name]));

  return appointments.map((appointment) => ({
    id: appointment.id,
    barberId: appointment.barberId,
    barberName: barbersById.get(appointment.barberId)?.name || "Barbeiro desconhecido",
    serviceId: appointment.serviceId,
    serviceName: resolveAppointmentServiceName(
      appointment,
      serviceNamesById,
      appointment.serviceId === null ? "Sem serviço" : "Serviço indisponível",
    ),
    startTime: appointment.startTime,
    durationMinutes: appointment.durationMinutes,
    customerName: appointment.customerName,
    customerPhone: appointment.customerPhone,
  }));
}

function buildBarberServiceMap(rows: Array<{ barberId: number; serviceId: number }>) {
  const map = new Map<number, number[]>();
  rows.forEach((row) => {
    const current = map.get(row.barberId) || [];
    current.push(row.serviceId);
    map.set(row.barberId, current);
  });
  return map;
}

function barberCanPerformService(
  barberServiceMap: Map<number, number[]>,
  barberId: number,
  serviceId?: number | null,
) {
  if (!serviceId) return true;
  const serviceIds = barberServiceMap.get(barberId) || [];
  return serviceIds.length === 0 || serviceIds.includes(serviceId);
}

async function normalizeBarberServiceIds(serviceIds: number[] | undefined, allowedServiceIds?: number[]) {
  if (serviceIds === undefined) return undefined;

  const allServices = await storage.getServices();
  const validServiceIds = allowedServiceIds ?? allServices.map((service) => service.id);
  const existingServiceIds = new Set(validServiceIds);
  const uniqueServiceIds = Array.from(new Set(serviceIds));
  const invalidServiceId = uniqueServiceIds.find((serviceId) => !existingServiceIds.has(serviceId));

  if (invalidServiceId) {
    throw new Error("Serviço inválido para este barbeiro.");
  }

  if (MULTI_LOCATION_CONFIG.enabled && allowedServiceIds !== undefined) {
    return uniqueServiceIds.length === 0 ? validServiceIds : uniqueServiceIds;
  }
  return uniqueServiceIds.length >= validServiceIds.length ? [] : uniqueServiceIds;
}

function normalizeBarberEmail<T extends { email?: string | null }>(barberInput: T) {
  if (!("email" in barberInput)) return barberInput;

  const email = typeof barberInput.email === "string" ? barberInput.email.trim().toLowerCase() : barberInput.email;
  return {
    ...barberInput,
    email: email || null,
  };
}

async function findBarberByEmail(email: string, excludedBarberId?: number) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return undefined;
  return (await storage.getBarbers({ avatarReferences: true })).find((barber) =>
    barber.id !== excludedBarberId && barber.email?.trim().toLowerCase() === normalizedEmail,
  );
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function getErrorCode(error: unknown) {
  if (!error || typeof error !== "object") return undefined;
  const directCode = (error as { code?: unknown }).code;
  if (typeof directCode === "string") return directCode;
  const cause = (error as { cause?: unknown }).cause;
  return cause && typeof cause === "object" && typeof (cause as { code?: unknown }).code === "string"
    ? (cause as { code: string }).code
    : undefined;
}

function hasDatabaseErrorCode(error: unknown, expectedCode: string) {
  const visited = new Set<object>();
  let current = error;
  while (current && typeof current === "object") {
    if (visited.has(current)) return false;
    visited.add(current);
    const candidate = current as { code?: unknown; cause?: unknown };
    if (candidate.code === expectedCode) return true;
    current = candidate.cause;
  }
  return false;
}

function serializeServiceCatalogueItem(item: ServiceCatalogueItem, includeInactiveAssignment: boolean) {
  const { categoryId, category, ...legacyService } = item;
  if (category) return { ...legacyService, categoryId, category };
  if (includeInactiveAssignment && categoryId !== null) return { ...legacyService, categoryId };
  return legacyService;
}

async function validateServiceCategoryAssignment(categoryId: number | null | undefined, currentCategoryId?: number | null) {
  if (categoryId === null || categoryId === undefined) return;
  const category = await storage.getServiceCategory(categoryId);
  if (!category) throw new Error("SERVICE_CATEGORY_NOT_FOUND");
  if (!category.isActive && category.id !== currentCategoryId) throw new Error("SERVICE_CATEGORY_INACTIVE");
}

function validateAppointmentFilters(query: Request["query"]) {
  if (query.scope !== undefined && query.scope !== "team" && query.scope !== "busy") {
    return "Âmbito de agenda inválido.";
  }

  if (query.appointmentId !== undefined && (typeof query.appointmentId !== "string" || parsePositiveInteger(query.appointmentId) === null)) {
    return "Identificador de marcação inválido.";
  }
  if (query.appointmentId !== undefined && query.scope === "busy") return "Âmbito de agenda inválido.";

  const barberIdValue = query.barberId;
  if (barberIdValue !== undefined) {
    const barberId = Number(barberIdValue);
    if (!Number.isInteger(barberId) || barberId < 0) {
      return "Barbeiro inválido.";
    }
  }

  for (const field of ["date", "startDate", "endDate"] as const) {
    const value = query[field];
    if (value !== undefined && !isCalendarDate(value)) {
      return "Data inválida.";
    }
  }

  if (
    typeof query.startDate === "string" &&
    typeof query.endDate === "string" &&
    query.startDate > query.endDate
  ) {
    return "Intervalo de datas inválido.";
  }

  return null;
}

function isLocationSensitiveMutation(req: Request) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return false;

  return [
    /^\/admin\/extras(?:\/\d+)?$/,
    /^\/admin\/expenses(?:\/\d+)?$/,
    /^\/admin\/expense-series(?:\/\d+(?:\/(?:versions|state))?)?$/,
    /^\/admin\/expenses\/\d+\/occurrence$/,
    /^\/admin\/location-barbers$/,
    /^\/barbers(?:\/\d+(?:\/(?:services|availability|reset-password|invite))?)?$/,
    /^\/services(?:\/\d+)?$/,
    /^\/shop\/availability$/,
    /^\/appointments$/,
    /^\/appointments\/block$/,
    /^\/admin\/agenda-blocks(?:\/\d+)?$/,
    /^\/admin\/special-hours(?:\/\d+)?$/,
    /^\/public-booking\/(attempts|confirm)$/,
    /^\/admin\/public-booking\/maintenance$/,
    /^\/appointments\/\d+(?:\/status)?$/,
    /^\/admin\/customers\/notes$/,
    /^\/admin\/customers\/[^/]+\/notes$/,
  ].some((pattern) => pattern.test(req.path));
}

function sendAppointmentLocationIntegrityError(res: Response, error: unknown) {
  if (!isAppointmentLocationIntegrityError(error)) return false;
  const message = error.code === appointmentLocationInactiveCode
    ? "Esta localização não aceita novas marcações."
    : error.code === appointmentBarberLocationUnavailableCode
      ? "Este barbeiro já não está disponível nesta localização."
      : error.message;
  res.status(409).json({ code: error.code, message });
  return true;
}

function sendAppointmentExtrasError(res: Response, error: unknown) {
  if (!(error instanceof AppointmentExtrasError)) return false;
  const status = error.code === appointmentExtraIdsInvalidCode
    || error.code === appointmentExtraAmountInvalidCode
    || error.code === appointmentExtrasNotAllowedForRecurringCode
    ? 400
    : error.status;
  res.status(status).json({ code: error.code, message: error.message });
  return true;
}

async function attachAppointmentExtras<T extends Appointment>(appointments: T[]) {
  const extras = await storage.getAppointmentExtras(appointments.map((appointment) => appointment.id));
  const extrasByAppointment = new Map<number, Array<{
    extraDefinitionId: number;
    nameSnapshot: string;
    amountCentsSnapshot: number;
    financialRuleSnapshot: string;
    position: number;
  }>>();
  for (const extra of extras) {
    const appointmentExtras = extrasByAppointment.get(extra.appointmentId) ?? [];
    appointmentExtras.push({
      extraDefinitionId: extra.extraDefinitionId,
      nameSnapshot: extra.nameSnapshot,
      amountCentsSnapshot: extra.amountCentsSnapshot,
      financialRuleSnapshot: extra.financialRuleSnapshot,
      position: extra.position,
    });
    extrasByAppointment.set(extra.appointmentId, appointmentExtras);
  }
  return appointments.map((appointment) => ({
    ...appointment,
    extras: extrasByAppointment.get(appointment.id) ?? [],
  }));
}

function commercialAppointmentExtra(extra: AppointmentExtra) {
  return {
    extraDefinitionId: extra.extraDefinitionId,
    nameSnapshot: extra.nameSnapshot,
    amountCentsSnapshot: extra.amountCentsSnapshot,
    position: extra.position,
  };
}

function sumAppointmentExtras(extras: Array<Pick<AppointmentExtra, "amountCentsSnapshot">>) {
  return extras.reduce((total, extra) => total + extra.amountCentsSnapshot, 0);
}

async function attachCommercialAppointmentExtras<T extends Appointment>(appointments: T[]) {
  const extras = await storage.getAppointmentExtras(appointments.map((appointment) => appointment.id));
  const extrasByAppointment = new Map<number, ReturnType<typeof commercialAppointmentExtra>[]>();
  for (const extra of extras) {
    const values = extrasByAppointment.get(extra.appointmentId) ?? [];
    values.push(commercialAppointmentExtra(extra));
    extrasByAppointment.set(extra.appointmentId, values);
  }
  return appointments.map((appointment) => ({
    ...appointment,
    extras: extrasByAppointment.get(appointment.id) ?? [],
  }));
}

function normalizeBarberCompensationInput(input: BarberCompensationInput) {
  const model = input.compensationModel || "none";

  if (model === "commission") {
    return {
      model,
      commissionPercent: Math.round(input.commissionPercent ?? 0),
      chairRentCents: null,
      chairRentPeriod: null,
    };
  }

  if (model === "chair_rent") {
    return {
      model,
      commissionPercent: null,
      chairRentCents: input.chairRentCents ?? 0,
      chairRentPeriod: input.chairRentPeriod || "month",
    };
  }

  return {
    model: "none" as const,
    commissionPercent: null,
    chairRentCents: null,
    chairRentPeriod: null,
  };
}

function compensationRulesMatch(
  currentRule: BarberCompensationRule,
  nextRule: ReturnType<typeof normalizeBarberCompensationInput>,
) {
  return currentRule.model === nextRule.model &&
    (currentRule.commissionPercent ?? null) === nextRule.commissionPercent &&
    (currentRule.chairRentCents ?? null) === nextRule.chairRentCents &&
    (currentRule.chairRentPeriod ?? null) === nextRule.chairRentPeriod;
}

function attachCompensationRule<T extends { id: number }>(
  barber: T,
  rule?: BarberCompensationRule,
) {
  const activeRule = rule || defaultCompensationRule(barber.id);
  return {
    ...barber,
    compensationModel: activeRule.model,
    commissionPercent: activeRule.commissionPercent,
    chairRentCents: activeRule.chairRentCents,
    chairRentPeriod: activeRule.chairRentPeriod,
  };
}

async function saveBarberCompensationRuleIfNeeded(
  barberId: number,
  input: BarberCompensationInput,
  effectiveFrom = new Date(),
) {
  const nextRule = normalizeBarberCompensationInput(input);
  const [currentRule] = await storage.getBarberCompensationRules(barberId);
  if (currentRule && compensationRulesMatch(currentRule, nextRule)) {
    return currentRule;
  }

  return storage.createBarberCompensationRule({
    barberId,
    ...nextRule,
    effectiveFrom,
  });
}

async function getBarbersWithServiceIds(
  locationId?: number,
  avatarReferences = false,
  includeCompensationRules = true,
) {
  const [barbers, serviceRows, compensationRows, locationServiceIds, locationSummaries] = await Promise.all([
    storage.getBarbers({ avatarReferences }),
    storage.getAllBarberServices(),
    includeCompensationRules
      ? storage.getBarberCompensationRules()
      : Promise.resolve([]),
    locationId === undefined ? Promise.resolve(undefined) : getServiceIdsForLocation(locationId),
    locationId === undefined ? Promise.resolve(undefined) : getBarberLocationSummaries(locationId),
  ]);
  const activeBarberIds = locationSummaries === undefined
    ? undefined
    : new Set(locationSummaries
      .filter((summary) => summary.isActive)
      .map((summary) => summary.barberId));
  const allowedBarbers = locationSummaries === undefined
    ? null
    : new Set(locationSummaries.map((summary) => summary.barberId));
  const allowedServices = locationServiceIds === undefined ? null : new Set(locationServiceIds);
  const scopedBarbers = barbers.filter((barber) => !allowedBarbers || allowedBarbers.has(barber.id));
  const locationCounts = locationSummaries === undefined
    ? undefined
    : new Map(locationSummaries
      .map((summary) => [summary.barberId, summary.locationCount] as const));
  const barberServiceMap = buildBarberServiceMap(serviceRows);
  const currentCompensationByBarberId = new Map<number, BarberCompensationRule>();
  compensationRows.forEach((rule) => {
    if (!currentCompensationByBarberId.has(rule.barberId)) {
      currentCompensationByBarberId.set(rule.barberId, rule);
    }
  });

  return scopedBarbers.map((barber) => ({
    ...attachCompensationRule(barber, currentCompensationByBarberId.get(barber.id)),
    isVisible: barber.isVisible !== false && (!activeBarberIds || activeBarberIds.has(barber.id)),
    locationCount: locationCounts === undefined ? 1 : locationCounts.get(barber.id) ?? 0,
    serviceIds: (barberServiceMap.get(barber.id) || []).filter((id) => !allowedServices || allowedServices.has(id)),
    allServicesAllowed: (barberServiceMap.get(barber.id) || []).length === 0,
  }));
}

async function freezeUniversalBarberServiceAssignments(existingServiceIds: number[], locationId?: number) {
  if (existingServiceIds.length === 0) return;

  const [barbers, serviceRows, locationBarberIds] = await Promise.all([
    storage.getBarbers({ avatarReferences: true }),
    storage.getAllBarberServices(),
    locationId === undefined ? Promise.resolve(undefined) : getBarberIdsForLocation(locationId),
  ]);
  const barberServiceMap = buildBarberServiceMap(serviceRows);
  const allowedBarbers = locationBarberIds === undefined ? null : new Set(locationBarberIds);

  await Promise.all(
    barbers
      .filter((barber) => !allowedBarbers || allowedBarbers.has(barber.id))
      .filter((barber) => (barberServiceMap.get(barber.id) || []).length === 0)
      .map(async (barber) => {
        if (!MULTI_LOCATION_CONFIG.enabled) return storage.replaceBarberServices(barber.id, existingServiceIds);
        const locationIds = await getLocationIdsForBarber(barber.id);
        const assignedServices = await Promise.all(locationIds.map(getServiceIdsForLocation));
        return storage.replaceBarberServices(barber.id, Array.from(new Set(assignedServices.flat())));
      }),
  );
}

async function isBarberAssignedToLocation(barberId: number, locationId: number, includeInactive = false) {
  const barberIds = await getBarberIdsForLocation(locationId, includeInactive);
  return barberIds === undefined || barberIds.includes(barberId);
}

async function isServiceAssignedToLocation(serviceId: number, locationId: number) {
  const serviceIds = await getServiceIdsForLocation(locationId);
  return serviceIds === undefined || serviceIds.includes(serviceId);
}

async function replaceBarberServicesForLocation(
  barberId: number,
  selectedServiceIds: number[],
  locationId: number,
  isNewBarber = false,
) {
  if (!MULTI_LOCATION_CONFIG.enabled) {
    await storage.replaceBarberServices(barberId, selectedServiceIds);
    return selectedServiceIds;
  }

  const [allServices, currentServiceIds, locationServiceIds] = await Promise.all([
    storage.getServices(),
    storage.getBarberServiceIds(barberId),
    getServiceIdsForLocation(locationId),
  ]);
  const validLocationServiceIds = locationServiceIds ?? allServices.map((service) => service.id);
  const locationServiceSet = new Set(validLocationServiceIds);
  const materializedSelection = selectedServiceIds.length === 0
    ? validLocationServiceIds
    : selectedServiceIds;
  const effectiveCurrentIds = isNewBarber
    ? []
    : currentServiceIds.length === 0
      ? allServices.map((service) => service.id)
      : currentServiceIds;
  const preservedIds = effectiveCurrentIds.filter((serviceId) => !locationServiceSet.has(serviceId));
  await storage.replaceBarberServices(
    barberId,
    Array.from(new Set([...preservedIds, ...materializedSelection])),
  );
  return materializedSelection;
}

function sanitizeBarberForResponse<T extends {
  email?: unknown;
  password?: unknown;
  compensationModel?: unknown;
  commissionPercent?: unknown;
  chairRentCents?: unknown;
  chairRentPeriod?: unknown;
}>(
  barber: T,
  includePrivateFields = false,
  includeFinancialFields = false,
) {
  const {
    email,
    password: _password,
    compensationModel,
    commissionPercent,
    chairRentCents,
    chairRentPeriod,
    ...publicBarber
  } = barber;
  if (!includePrivateFields) return publicBarber;

  return includeFinancialFields
    ? { ...publicBarber, email, compensationModel, commissionPercent, chairRentCents, chairRentPeriod }
    : { ...publicBarber, email };
}

function isLateCancellation(startTime: Date | string) {
  const appointmentDate = toDate(startTime);
  const millisecondsUntilAppointment = appointmentDate.getTime() - Date.now();
  return millisecondsUntilAppointment < CANCELLATION_POLICY_HOURS * 60 * 60 * 1000;
}

function summarizeCustomerAppointments(appointments: Appointment[]) {
  const sortedDesc = [...appointments].sort(
    (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime(),
  );

  return {
    total: appointments.length,
    booked: appointments.filter((appointment) => appointment.status === "booked").length,
    completed: appointments.filter((appointment) => appointment.status === "completed").length,
    cancelled: appointments.filter((appointment) => appointment.status === "cancelled").length,
    lateCancelled: appointments.filter((appointment) => appointment.status === "late_cancelled").length,
    noShows: appointments.filter((appointment) => appointment.status === "no_show").length,
    lastPresence:
      sortedDesc.find((appointment) => appointment.status === "completed")?.startTime || null,
  };
}

function getCustomerMetrics(
  appointments: Appointment[],
  phone?: string | null,
  email?: string | null,
) {
  const normalizedPhone = normalizePhone(phone);
  const normalizedEmail = (email || "").trim().toLowerCase();
  const matches = appointments.filter((appointment) => {
    const samePhone = normalizedPhone && normalizePhone(appointment.customerPhone) === normalizedPhone;
    const sameEmail = normalizedEmail && appointment.customerEmail?.toLowerCase() === normalizedEmail;
    return samePhone || sameEmail;
  });
  return summarizeCustomerAppointments(matches);
}

function getDepositRecommendation(params: {
  previousAppointments: Appointment[];
  customerPhone?: string | null;
  customerEmail?: string | null;
  serviceDurationMinutes: number;
}) {
  const metrics = getCustomerMetrics(
    params.previousAppointments,
    params.customerPhone,
    params.customerEmail,
  );
  const riskCount = metrics.noShows + metrics.lateCancelled;
  const reasons: string[] = [];

  if (metrics.total === 0) reasons.push("cliente novo");
  if (params.serviceDurationMinutes >= DEPOSIT_LONG_SERVICE_MINUTES) {
    reasons.push(`serviço longo (${params.serviceDurationMinutes} min)`);
  }
  if (riskCount >= DEPOSIT_RISK_THRESHOLD) {
    reasons.push(`${riskCount} faltas/cancelamentos tardios`);
  }

  return {
    required: reasons.length > 0,
    reason: reasons.join(", ") || null,
    metrics,
  };
}

function buildPublicUrl(path: string) {
  return `${getPublicBaseUrl()}${path}`;
}

type BookingCreatedNotificationParams = {
  customerName: string;
  customerEmail?: string | null;
  barberName?: string;
  serviceName: string;
  startTime: Date;
  cancelToken: string;
  durationMinutes: number;
  depositRequired: boolean;
  depositReason?: string | null;
  locationId?: number;
};

type NotificationChannel = "whatsapp" | "email" | "none";

function runNotificationJob(
  label: string,
  task: () => Promise<NotificationChannel>,
) {
  void task()
    .then((channel) => {
      console.log(`${label} notification finished via ${channel}.`);
    })
    .catch((error) => {
      console.error(`${label} notification failed:`, error);
    });
}

async function sendBookingCreatedNotification(params: BookingCreatedNotificationParams) {
  if (!params.customerEmail) return "none";
  const location = params.locationId ? await getLocation(params.locationId, true) : undefined;

  const emailSent = await sendBookingConfirmation({
    customerName: params.customerName,
    customerEmail: params.customerEmail,
    barberName: params.barberName || "Barbeiro indisponível",
    serviceName: params.serviceName,
    startTime: params.startTime,
    cancelToken: params.cancelToken,
    durationMinutes: params.durationMinutes,
    depositRequired: params.depositRequired,
    depositReason: params.depositReason,
    cancellationPolicyHours: CANCELLATION_POLICY_HOURS,
    locationName: location?.name,
    locationAddress: location?.address || undefined,
    locationTimeZone: location?.timezone,
  });

  return emailSent.sent ? "email" : "none";
}

type BookingCancelledNotificationParams = {
  customerName: string;
  customerEmail?: string | null;
  barberName?: string;
  serviceName: string;
  startTime: Date;
  lateCancellation: boolean;
  locationId?: number;
};

async function sendBookingCancelledNotification(params: BookingCancelledNotificationParams) {
  if (!params.customerEmail) return "none";
  const location = params.locationId ? await getLocation(params.locationId, true) : undefined;

  const emailSent = await sendBookingCancellationConfirmation({
    customerName: params.customerName,
    customerEmail: params.customerEmail,
    barberName: params.barberName || "Barbeiro indisponível",
    serviceName: params.serviceName,
    startTime: params.startTime,
    lateCancellation: params.lateCancellation,
    cancellationPolicyHours: CANCELLATION_POLICY_HOURS,
    locationName: location?.name,
    locationTimeZone: location?.timezone,
  });

  return emailSent.sent ? "email" : "none";
}

async function getBarberWorkingPeriods(barberId: number, weekday: number, locationId?: number, dateKey?: string) {
  const [shopAvailability, barberAvailability, specialHours] = await Promise.all([
    storage.getShopAvailability(locationId),
    storage.getBarberAvailability(barberId, locationId),
    locationId && dateKey ? listSpecialHours(pool, locationId, dateKey) : [],
  ]);
  const shopOverride = specialHours.find((row) => row.barberId === null);
  const barberOverride = specialHours.find((row) => row.barberId === barberId);

  const shopPeriods = shopOverride ? availabilityRowsToPeriods(shopOverride.periods) : shopAvailability.length === 0
    ? getDefaultShopWorkingPeriods(weekday)
    : availabilityRowsToPeriods(
        shopAvailability.filter((period) => period.dayOfWeek === weekday && period.isOpen),
      );

  if (shopPeriods.length === 0 || (!barberOverride && barberAvailability.length === 0)) {
    return shopPeriods;
  }

  const barberPeriods = availabilityRowsToPeriods(barberOverride?.periods ??
    barberAvailability.filter((period) => period.dayOfWeek === weekday && period.isWorking),
  );

  return intersectWorkingPeriods(shopPeriods, barberPeriods);
}

function availabilityRowsToPeriods(rows: Array<{ startTime: string; endTime: string }>): MinutePeriod[] {
  return rows
    .map((period) => ({
      start: parseTimeToMinutes(period.startTime),
      end: parseTimeToMinutes(period.endTime),
    }))
    .filter((period): period is MinutePeriod =>
      period.start !== null && period.end !== null && period.end > period.start,
    );
}

function intersectWorkingPeriods(primaryPeriods: MinutePeriod[], overridePeriods: MinutePeriod[]) {
  const intersections: MinutePeriod[] = [];

  for (const primary of primaryPeriods) {
    for (const override of overridePeriods) {
      const start = Math.max(primary.start, override.start);
      const end = Math.min(primary.end, override.end);
      if (end > start) {
        intersections.push({ start, end });
      }
    }
  }

  return intersections;
}

function getScheduleValidationError(
  startTime: Date,
  durationMinutes: number,
  workingPeriods?: { start: number; end: number }[],
) {
  if (Number.isNaN(startTime.getTime())) {
    return "Data ou hora inválida.";
  }

  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    return "Duração inválida.";
  }

  const start = getShopDateParts(startTime);
  const end = getShopDateParts(new Date(startTime.getTime() + durationMinutes * 60000));

  if (start.weekday < 0 || Number.isNaN(start.hour) || Number.isNaN(start.minute)) {
    return "Data ou hora inválida.";
  }

  const periods = workingPeriods ?? getDefaultShopWorkingPeriods(start.weekday);
  if (periods.length === 0) {
    return "A barbearia está encerrada neste dia.";
  }

  if (start.dateKey !== end.dateKey) {
    return "A marcação não cabe dentro do horário de funcionamento da barbearia.";
  }

  const startMinutes = start.hour * 60 + start.minute;
  const endMinutes = end.hour * 60 + end.minute;
  const fitsWorkingPeriod = periods.some(
    (period) => startMinutes >= period.start && endMinutes <= period.end,
  );

  if (!fitsWorkingPeriod) {
    return "A marcação não cabe dentro do horário de funcionamento da barbearia.";
  }

  return null;
}

function crossesShopCalendarDay(startTime: Date, durationMinutes: number) {
  const start = getShopDateParts(startTime);
  const end = getShopDateParts(new Date(startTime.getTime() + durationMinutes * 60000));
  return start.dateKey !== end.dateKey;
}

function parseAppointmentPriceCents(value: unknown) {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= 0
    && value <= MAX_APPOINTMENT_SERVICE_PRICE_CENTS
    ? value
    : null;
}

function parseCustomAppointmentDuration(value: unknown) {
  return typeof value === "number"
    && Number.isInteger(value)
    && value > 0
    && value <= MAX_APPOINTMENT_DURATION_MINUTES
    ? value
    : null;
}

function resolveEffectiveServiceTerms(
  _locationId: number,
  service: { id: number; name: string; duration: number; price: number },
) {
  return {
    serviceId: service.id,
    name: service.name,
    durationMinutes: service.duration,
    priceCents: service.price,
  };
}

type AppointmentLike = AppointmentServiceTermsLike & {
  id?: number;
  barberId: number;
  serviceId?: number | null;
  startTime: Date | string;
  durationMinutes?: number;
  status?: string;
};

const activeAppointmentConflictStatuses: ReadonlySet<string> = new Set(["booked"]);
const historicalAppointmentConflictStatuses: ReadonlySet<string> = new Set(["booked", "completed"]);

function toDate(value: Date | string) {
  return value instanceof Date ? value : new Date(value);
}

function getAppointmentDurationMinutes(
  serviceId: number | null | undefined,
  serviceDurations: Map<number, number>,
) {
  if (!serviceId) return DEFAULT_APPOINTMENT_DURATION_MINUTES;
  return serviceDurations.get(serviceId) ?? DEFAULT_APPOINTMENT_DURATION_MINUTES;
}

function getEffectiveAppointmentDurationMinutes(
  appointment: Pick<AppointmentLike,
    "serviceId" | "durationMinutes" | "serviceNameSnapshot" | "servicePriceCentsSnapshot">,
  serviceDurations: Map<number, number>,
) {
  return resolveAppointmentDurationMinutes(appointment, serviceDurations);
}

function getAppointmentEndTime(
  appointment: AppointmentLike,
  serviceDurations: Map<number, number>,
) {
  const startTime = toDate(appointment.startTime);
  const durationMinutes = getEffectiveAppointmentDurationMinutes(appointment, serviceDurations);
  return new Date(startTime.getTime() + durationMinutes * 60000);
}

function getAppointmentStatusTimingError(
  appointment: AppointmentLike,
  status: Appointment["status"],
  serviceDurations: Map<number, number>,
  now = new Date(),
) {
  const startTime = toDate(appointment.startTime);

  if (status === "completed") {
    return getAppointmentCompletionTimingError({
      startTime,
      durationMinutes: getEffectiveAppointmentDurationMinutes(appointment, serviceDurations),
    }, now);
  }

  if (status === "no_show" && startTime.getTime() > now.getTime()) {
    return "Só pode marcar falta depois da hora da marcação.";
  }

  return null;
}

function hasAppointmentConflict(
  appointments: AppointmentLike[],
  barberId: number,
  startTime: Date,
  endTime: Date,
  serviceDurations: Map<number, number>,
  ignoreAppointmentId?: number,
  conflictStatuses: ReadonlySet<string> = activeAppointmentConflictStatuses,
) {
  return appointments.some((appointment) => {
    if (appointment.barberId !== barberId) return false;
    if (!conflictStatuses.has(appointment.status || "booked")) return false;
    if (ignoreAppointmentId !== undefined && appointment.id === ignoreAppointmentId) return false;

    const appointmentStart = toDate(appointment.startTime);
    const appointmentEnd = getAppointmentEndTime(appointment, serviceDurations);

    return startTime < appointmentEnd && endTime > appointmentStart;
  });
}

function isOperationalAppointment(appointment: Appointment) {
  return !isLegacyAgendaBlock(appointment);
}

function getOverlappingBookedAppointments(
  appointments: Appointment[],
  barberId: number,
  startTime: Date,
  endTime: Date,
  serviceDurations: Map<number, number>,
) {
  return appointments.filter((appointment) => {
    if (appointment.barberId !== barberId) return false;
    if (appointment.status !== "booked") return false;

    const appointmentStart = toDate(appointment.startTime);
    const appointmentEnd = getAppointmentEndTime(appointment, serviceDurations);
    return startTime < appointmentEnd && endTime > appointmentStart;
  });
}

function getAppointmentStatusLabel(status: Appointment["status"]) {
  return appointmentStatusLabels[status] || status;
}

function getAppointmentPaymentMethodLabel(paymentMethod?: AppointmentPaymentMethod | null) {
  return appointmentPaymentMethodLabels[paymentMethod || "pending"] || "Por confirmar";
}

function centsToEuros(cents: number) {
  return cents / 100;
}

function getCompensationModelLabel(model: BarberCompensationModel) {
  if (model === "commission") return "Comissão percentual";
  if (model === "chair_rent") return "Aluguer fixo de cadeira";
  return "Sem cálculo financeiro";
}

function getChairRentPeriodLabel(period?: ChairRentPeriod | null) {
  if (period === "day") return "Por dia trabalhado";
  if (period === "week") return "Por semana trabalhada";
  if (period === "month") return "Por mês trabalhado";
  return "";
}

function getBusinessExpenseCategoryLabel(category: BusinessExpenseCategory) {
  const labels: Record<BusinessExpenseCategory, string> = {
    rent: "Renda",
    utilities: "Água / luz",
    internet: "Internet / telefone",
    materials: "Material e produtos",
    equipment: "Equipamentos",
    marketing: "Marketing",
    accounting: "Contabilidade",
    staff: "Pagamentos de equipa",
    other: "Outros",
  };
  return labels[category] || category;
}

function getBusinessExpenseRecurrenceLabel(recurrence: BusinessExpenseRecurrence) {
  if (recurrence === "weekly") return "Semanal";
  if (recurrence === "monthly") return "Mensal";
  return "Única";
}

function addCalendarDays(date: Date, amount: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
}

function addDaysToCalendarDateKey(dateKey: string, amount: number) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + amount));
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function formatCalendarDateKey(dateKey: string, separator = "/") {
  const [year, month, day] = dateKey.split("-");
  return [day, month, year].join(separator);
}

function calendarDateKeyToExcelDate(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function toExcelShopDateTime(date: Date) {
  const parts = getShopDateParts(date);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute));
}

function formatShopTime(date: Date) {
  const parts = getShopDateParts(date);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

function createDashboardDays(startDateKey: string, endDateKey: string) {
  const days: Array<{ key: string; label: string }> = [];
  let cursor = startDateKey;

  while (cursor <= endDateKey) {
    days.push({
      key: cursor,
      label: formatCalendarDateKey(cursor).slice(0, 5),
    });
    cursor = addDaysToCalendarDateKey(cursor, 1);
  }

  return days;
}

function getCustomerIdentity(appointment: Appointment) {
  const phone = normalizePhone(appointment.customerPhone);
  const email = appointment.customerEmail?.trim().toLowerCase() || "";
  const contact = phone || email;
  const name = normalizeCustomerName(appointment.customerName);
  if (!contact) return "";
  return name ? `${contact}:${name}` : contact;
}

export async function registerRoutes(
  app: Express,
  httpServer: Server
): Promise<Server> {
  // Session middleware
  const sessionSecret = process.env.SESSION_SECRET || "baptista-barber-shop-secret";
  const sessionConfig: session.SessionOptions = {
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    proxy: isProduction,
    cookie: {
      httpOnly: true,
      secure: isProduction,
      sameSite: getSessionSameSite(),
      maxAge: 1000 * 60 * 60 * 24 * 7,
    },
  };

  if (!useMemoryStorage) {
    await ensureSessionStoreTable();
    sessionConfig.store = new PostgresSessionStore({
      pool,
      schemaName: sessionSchemaName,
      createTableIfMissing: false,
    });
  }

  app.use(session(sessionConfig));

  app.get("/api/multi-location/config", (_req, res) => {
    res.json({
      ...MULTI_LOCATION_CONFIG,
      publicUrl: getPublicBaseUrl(),
      bookingSlotIntervalMinutes,
      cancellationPolicyHours: CANCELLATION_POLICY_HOURS,
      lateArrivalPolicy: process.env.BOOKING_LATE_ARRIVAL_POLICY?.trim().slice(0, 500) || null,
      privacyPolicyUrl: (() => {
        try { const url = new URL(process.env.BOOKING_PRIVACY_POLICY_URL || ""); return url.protocol === "https:" && !url.username && !url.password ? url.href : null; }
        catch { return null; }
      })(),
      recurringExpensesEnabled,
      ...(SINGLE_LOCATION_ADMIN_ENABLED ? { singleLocationManagementEnabled: true } : {}),
    });
  });

  app.get("/api/locations", async (req, res) => {
    const forBooking = req.query.purpose === "booking";
    const locations = forBooking && !useMemoryStorage ? await listBookableLocations() : await listLocations(false);
    const visibleLocations = MULTI_LOCATION_CONFIG.enabled
      ? locations
      : locations.filter((location) => location.isDefault);

    if (!forBooking || !useMemoryStorage) {
      return res.json(visibleLocations);
    }

    const [barbers, services, assignments] = await Promise.all([storage.getBarbers({ avatarReferences: true }), storage.getServices(), storage.getAllBarberServices()]);
    const barberServices = buildBarberServiceMap(assignments);
    const visibleBarberIds = new Set(barbers.filter((barber) => barber.isVisible).map((barber) => barber.id));
    const visibleServiceIds = new Set(services.filter((service) => service.isVisible).map((service) => service.id));
    const bookableLocations = [];
    for (const location of visibleLocations) {
      const [barberIds, serviceIds] = await Promise.all([
        getBarberIdsForLocation(location.id),
        getServiceIdsForLocation(location.id),
      ]);
      const usableServices = serviceIds.filter((id) => visibleServiceIds.has(id));
      const hasCompatiblePair = barberIds.some((id) => visibleBarberIds.has(id)
        && usableServices.some((serviceId) => barberCanPerformService(barberServices, id, serviceId)));
      if (hasCompatiblePair) bookableLocations.push(location);
    }
    return res.json(bookableLocations);
  });

  app.use("/api", async (req, res, next) => {
    try {
      // Reuse this request's location snapshot; no shared cache or stale data
      // across requests. The default and selected shop used to read it twice.
      const locations = await listLocations(true);
      const defaultLocation = locations.find((location) => location.isDefault) ?? locations[0];
      if (!defaultLocation) return res.status(503).json({ message: "Localização principal indisponível." });
      if (!MULTI_LOCATION_CONFIG.enabled) {
        const requestedLocation = req.header("x-location-id");
        if ((req.path.startsWith("/public-booking/") || req.path === "/admin/public-booking/maintenance")
          && requestedLocation !== undefined && requestedLocation !== String(defaultLocation.id)) {
          return res.status(404).json({ message: "Localização não encontrada ou indisponível." });
        }
        res.locals.locationId = defaultLocation.id;
        return next();
      }

      const ignoresSelectedLocation = ["/account/locations", "/admin/login", "/admin/logout", "/admin/me"].includes(req.path)
        || /^\/appointments\/(token|reschedule|cancel)\//.test(req.path)
        || req.path.startsWith("/barber-invites/");
      // <img> cannot supply X-Location-Id. Only this read-only image route accepts
      // the equivalent URL parameter, through the SAME location access checks.
      const imageLocation = req.method === "GET" && /^\/barbers\/\d+\/avatar$/.test(req.path)
        ? req.query.locationId : undefined;
      if (imageLocation !== undefined && typeof imageLocation !== "string") {
        return res.status(400).json({ message: "Localização inválida." });
      }
      const rawLocationId = ignoresSelectedLocation ? undefined : imageLocation ?? req.header("x-location-id")?.trim();
      if (!ignoresSelectedLocation && isLocationSensitiveMutation(req) && !rawLocationId) {
        return res.status(400).json({
          code: "LOCATION_REQUIRED",
          message: "Indique explicitamente a localização para concluir esta operação.",
        });
      }
      const locationId = rawLocationId ? Number(rawLocationId) : defaultLocation.id;
      if (!Number.isInteger(locationId) || locationId <= 0) {
        return res.status(400).json({ message: "Localização inválida." });
      }
      const appSession = getAppSession(req);
      const isPublicBookingRequest = req.path.startsWith("/public-booking/")
        || (req.path === "/appointments" && req.method === "POST");
      const canUseInactive = appSession.role === "admin" && Boolean(appSession.adminId) && !isPublicBookingRequest;
      const location = locations.find((location) => location.id === locationId && (canUseInactive || location.isActive));
      if (!location) return res.status(404).json({ message: "Localização não encontrada ou indisponível." });
      if (appSession.role === "barber" && appSession.barberId && !ignoresSelectedLocation) {
        const allowedLocationIds = await getLocationIdsForBarber(Number(appSession.barberId));
        if (!allowedLocationIds.includes(location.id)) {
          return res.status(403).json({ message: "Não tem acesso a esta localização." });
        }
      }
      res.locals.locationId = location.id;
      res.locals.location = location;
      return next();
    } catch (error) {
      return next(error);
    }
  });

  // === AUTH ===
  app.post("/api/admin/login", async (req, res) => {
    try {
      const parsedLogin = loginInputSchema.safeParse(req.body);
      if (!parsedLogin.success) {
        return res.status(400).json({ message: "Indique um utilizador e uma palavra-passe válidos." });
      }
      const { username, password } = parsedLogin.data;
      const normalizedUsername = username.toLowerCase();
      
      // Try admin login first
      const admin = await storage.getAdminByUsername(normalizedUsername);
      if (admin && (await bcrypt.compare(password, admin.password))) {
        const appSession = getAppSession(req);
        appSession.adminId = admin.id;
        delete appSession.barberId;
        appSession.role = "admin";
        await saveSession(req);
        return res.json({
          message: "Login efetuado com sucesso",
          authorized: true,
          role: "admin",
          id: admin.id,
        });
      }

      // Try barber login if admin fails
        const barber = await findBarberByEmail(normalizedUsername);
      if (barber && barber.isVisible !== false) {
        if (!barber.password) {
          return res.status(403).json({
            message: "A palavra-passe ainda não foi definida. Peça ao administrador um convite de acesso.",
          });
        }
        
        if (await bcrypt.compare(password, barber.password)) {
          const appSession = getAppSession(req);
          appSession.barberId = barber.id;
          delete appSession.adminId;
          appSession.role = "barber";
          await saveSession(req);
          return res.json({
            message: "Login efetuado com sucesso",
            authorized: true,
            role: "barber",
            id: barber.id,
            name: barber.name,
            email: barber.email,
          });
        }
      }

      return res.status(401).json({ message: "Utilizador ou palavra-passe incorretos" });
    } catch (error) {
      console.error("Login error:", error);
      return res.status(500).json({ message: "Erro interno do servidor" });
    }
  });

  app.post("/api/admin/logout", (req, res) => {
    req.session.destroy((err) => {
      if (err) {
        console.error("Logout error:", err);
        return res.status(500).json({ message: "Erro ao sair" });
      }
      return res.json({ message: "Logout efetuado" });
    });
  });

  app.get("/api/admin/me", async (req, res) => {
    const appSession = getAppSession(req);
    if (
      (appSession.role !== "admin" || !appSession.adminId)
      && (appSession.role !== "barber" || !appSession.barberId)
    ) {
      return res.json({ authorized: false, role: "" });
    }
    const role = appSession.role;
    const id = appSession.adminId || appSession.barberId;
    
    let userDetails = {};
    if (role === "barber") {
      const barber = appSession.barberId ? await storage.getBarber(appSession.barberId, { avatarReferences: true }) : undefined;
      if (!barber || barber.isVisible === false || !barber.password) {
        return req.session.destroy((error) => {
          if (error) console.warn("Could not clear invalid barber session:", error);
          return res.json({ authorized: false, role: "" });
        });
      }
      userDetails = { name: barber?.name, email: barber?.email };
    }
    
    return res.json({ authorized: true, role, id, ...userDetails });
  });

  // Auth Middleware for admin routes
  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    const appSession = getAppSession(req);
    if (appSession.role !== "admin" || !appSession.adminId) {
      return res.status(401).json({ message: "Não autorizado" });
    }
    next();
  };

  const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
    const appSession = getAppSession(req);
    if (appSession.role === "admin" && appSession.adminId) return next();
    if (appSession.role !== "barber" || !appSession.barberId) {
      return res.status(401).json({ message: "Não autorizado" });
    }

    const barber = await storage.getBarber(appSession.barberId, { avatarReferences: true });
    if (barber && barber.isVisible !== false && barber.password) return next();

    return req.session.destroy((error) => {
      if (error) console.warn("Could not clear invalid barber session:", error);
      return res.status(401).json({ message: "Não autorizado" });
    });
  };

  app.get("/api/admin/runtime-status", requireAuth, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(getAdminRuntimeStatus());
  });

  if (isMetaWebhookEnabled()) {
    app.get("/api/webhooks/whatsapp/meta", (req, res) => {
      const challenge = verifyMetaWebhookChallenge(req.query as Record<string, unknown>);
      return challenge ? res.type("text/plain").status(200).send(challenge) : res.sendStatus(403);
    });

    app.post("/api/webhooks/whatsapp/meta", async (req, res) => {
      const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from("");
      if (!verifyMetaWebhookSignature(rawBody, req.header("x-hub-signature-256"))) return res.sendStatus(401);
      try {
        const result = await recordMetaWebhookStatuses(req.body);
        return res.status(200).json({ received: true, ...result });
      } catch (error) {
        const code = error instanceof Error ? error.message : "META_WEBHOOK_INVALID";
        if (["META_WEBHOOK_ACCOUNT_MISMATCH", "META_WEBHOOK_PHONE_MISMATCH"].includes(code)) return res.sendStatus(403);
        if (code === "META_WEBHOOK_PAYLOAD_INVALID") return res.sendStatus(400);
        throw error;
      }
    });
  }

  if (isDevelopmentDeployment) {
    const requireCommunicationOperator = requireNotificationOperator();

    app.post("/api/admin/dev/whatsapp/meta/test", requireAdmin, requireCommunicationOperator, async (req, res) => {
      const parsed = metaWhatsappTestInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Indique um destinatario WhatsApp valido." });
      }

      try {
        return res.json(await sendMetaWhatsAppTestMessage(parsed.data.recipient));
      } catch (error) {
        if (error instanceof MetaWhatsAppTestError) {
          return res.status(error.statusCode).json({
            message: error.message,
            ...(error.recordId ? { recordId: error.recordId } : {}),
          });
        }
        throw error;
      }
    });

    app.get("/api/admin/dev/whatsapp/meta/test/:id", requireAdmin, requireCommunicationOperator, async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ message: "Identificador de teste invalido." });
      }

      const message = await storage.getWhatsappMessage(id);
      if (!message || message.messageType !== "provider_test") {
        return res.status(404).json({ message: "Teste Meta WhatsApp nao encontrado." });
      }

      return res.json({
        recordId: message.id,
        wamid: message.providerMessageId,
        status: message.status,
        providerStatus: message.providerStatus,
        responseStatus: message.responseStatus,
        recipient: maskWhatsappRecipient(message.phone),
        createdAt: message.createdAt,
        updatedAt: message.updatedAt,
      });
    });

    app.get("/api/admin/dev/notifications/reschedule/:id", requireAdmin, requireCommunicationOperator, async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ message: "Identificador de notificacao invalido." });
      }

      const event = await storage.getAppointmentNotificationEvent(id);
      if (!event || event.eventType !== "appointment_rescheduled") {
        return res.status(404).json({ message: "Notificacao de reagendamento nao encontrada." });
      }

      return res.json({
        id: event.id,
        appointmentId: event.appointmentId,
        revision: event.eventRevision,
        eventKey: event.eventKey,
        provider: event.provider,
        template: event.templateName,
        whatsappStatus: event.whatsappStatus,
        wamid: event.providerMessageId,
        providerStatus: event.providerStatus,
        responseStatus: event.responseStatus,
        errorCode: event.errorCode,
        emailStatus: event.emailStatus,
        emailProviderMessageId: event.emailProviderMessageId,
        emailErrorCode: event.emailErrorCode,
        createdAt: event.createdAt,
        updatedAt: event.updatedAt,
      });
    });

    app.get("/api/admin/dev/notifications/appointment/:appointmentId", requireAdmin, requireCommunicationOperator, async (req, res) => {
      const appointmentId = Number(req.params.appointmentId);
      if (!Number.isInteger(appointmentId) || appointmentId <= 0) return res.status(400).json({ message: "Identificador invalido." });
      const events = await storage.getAppointmentNotificationEvents(appointmentId);
      return res.json(events.map((event) => ({
        id: event.id, appointmentId: event.appointmentId, eventType: event.eventType,
        revision: event.eventRevision, eventKey: event.eventKey, provider: event.provider,
        template: event.templateName, whatsappStatus: event.whatsappStatus, wamid: event.providerMessageId,
        providerStatus: event.providerStatus, responseStatus: event.responseStatus, errorCode: event.errorCode,
        emailStatus: event.emailStatus, emailProviderMessageId: event.emailProviderMessageId,
        sentAt: event.sentAt, deliveredAt: event.deliveredAt, readAt: event.readAt,
        failedAt: event.failedAt, createdAt: event.createdAt, updatedAt: event.updatedAt,
      })));
    });

    app.get("/api/admin/dev/webhooks/meta/receipts/:wamid", requireAdmin, requireCommunicationOperator, async (req, res) => {
      const wamid = req.params.wamid.trim();
      if (!wamid || wamid.length > 500) return res.status(400).json({ message: "wamid invalido." });
      const receipts = await storage.getMetaWebhookReceipts(wamid);
      return res.json(receipts.map((receipt) => ({
        id: receipt.id, wamid: receipt.providerMessageId, status: receipt.status,
        providerTimestamp: receipt.providerTimestamp, errorCode: receipt.errorCode,
        notificationEventId: receipt.notificationEventId, createdAt: receipt.createdAt,
      })));
    });
  }

  app.get("/api/account/locations", requireAuth, async (req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) {
      const defaultLocation = await getDefaultLocation();
      return res.json(defaultLocation ? [defaultLocation] : []);
    }
    const appSession = getAppSession(req);
    if (appSession.role === "admin") return res.json(await listLocations(true));
    const locationIds = await getLocationIdsForBarber(Number(appSession.barberId));
    const locations = await listLocations(false);
    return res.json(locations.filter((location) => locationIds.includes(location.id)));
  });

  app.get("/api/admin/locations", requireAdmin, async (_req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled && !SINGLE_LOCATION_ADMIN_ENABLED) {
      return res.status(404).json({ message: "Gestão de localizações não disponível." });
    }
    const locations = await listLocations(true);
    res.json(MULTI_LOCATION_CONFIG.enabled
      ? locations
      : locations.filter((location) => location.isDefault).slice(0, 1));
  });

  app.post("/api/admin/locations", requireAdmin, async (req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) {
      return res.status(404).json({ message: "Gestão de localizações não disponível." });
    }
    const parsed = locationInputSchema.safeParse({ ...req.body, timezone: req.body?.timezone ?? SHOP_TIME_ZONE });
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message || "Localização inválida." });
    }
    if (parsed.data.timezone !== SHOP_TIME_ZONE) {
      return res.status(400).json({ message: `As lojas desta instalação utilizam o fuso horário ${SHOP_TIME_ZONE}.` });
    }
    try {
      const created = await createLocation(parsed.data, MULTI_LOCATION_CONFIG.maxLocations);
      res.status(201).json(created);
    } catch (error) {
      if (error instanceof Error && error.message === "LOCATION_LIMIT_REACHED") {
        return res.status(409).json({ message: `O plano permite até ${MULTI_LOCATION_CONFIG.maxLocations} localizações.` });
      }
      throw error;
    }
  });

  app.patch("/api/admin/locations/:id", requireAdmin, async (req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled && !SINGLE_LOCATION_ADMIN_ENABLED) {
      return res.status(404).json({ message: "Gestão de localizações não disponível." });
    }
    const locationId = parsePositiveInteger(req.params.id);
    if (locationId === null) return res.status(400).json({ message: "Localização inválida." });
    if (SINGLE_LOCATION_ADMIN_ENABLED) {
      const location = await getLocation(locationId, true);
      if (!location?.isDefault) {
        return res.status(404).json({ message: "Localização principal não encontrada." });
      }
    }
    const parsed = locationUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message || "Localização inválida." });
    }
    if (parsed.data.timezone !== undefined && parsed.data.timezone !== SHOP_TIME_ZONE) {
      return res.status(400).json({ message: `As lojas desta instalação utilizam o fuso horário ${SHOP_TIME_ZONE}.` });
    }
    if (parsed.data.isActive === false && (await storage.getAppointments(undefined, undefined, locationId))
      .some((appointment) => appointment.status === "booked" && new Date(appointment.startTime).getTime() >= Date.now())) {
      return res.status(409).json({ message: "Existem marcações futuras nesta loja. Resolva essas marcações antes de desativar a localização." });
    }
    try {
      const updated = await updateLocation(locationId, parsed.data);
      if (!updated) return res.status(404).json({ message: "Localização não encontrada." });
      if (SINGLE_LOCATION_ADMIN_ENABLED) {
        recordAuditLog(req, {
          action: "location.updated",
          entityType: "location",
          entityId: updated.id,
          summary: `Estabelecimento atualizado: ${updated.name}`,
          metadata: { fields: Object.keys(parsed.data).sort() },
        });
      }
      res.json(updated);
    } catch (error) {
      if (error instanceof Error && error.message === "DEFAULT_LOCATION_CANNOT_BE_DEACTIVATED") {
        return res.status(409).json({ message: "A localização principal não pode ser desativada." });
      }
      if (error instanceof Error && error.message === "LOCATION_HAS_FUTURE_APPOINTMENTS") {
        return res.status(409).json({ message: "Existem marcações futuras nesta loja. Resolva essas marcações antes de desativar a localização." });
      }
      throw error;
    }
  });

  app.get("/api/admin/audit-logs", requireAdmin, async (req, res) => {
    try {
      const requestedLimit = Number(req.query.limit || 30);
      const limit = Number.isFinite(requestedLimit)
        ? Math.min(Math.max(Math.floor(requestedLimit), 1), 100)
        : 30;
      const logs = await storage.getAuditLogs(limit);
      res.json(logs);
    } catch (error) {
      console.warn("Could not load audit logs:", error instanceof Error ? error.message : error);
      res.json([]);
    }
  });

  // === EXTRAS CATALOGUE ===
  app.get("/api/admin/extras", requireAdmin, async (_req, res) => {
    const extras = await storage.getExtraDefinitions(Number(res.locals.locationId), {
      includeInactive: true,
    });
    res.json(extras);
  });

  app.post("/api/admin/extras", requireAdmin, async (req, res) => {
    try {
      const locationId = Number(res.locals.locationId);
      const input = insertExtraDefinitionSchema.parse({
        ...req.body,
        locationId,
      });
      const extra = await storage.createExtraDefinition(input);
      recordAuditLog(req, {
        action: "extra.created",
        entityType: "extra",
        entityId: extra.id,
        summary: `Extra criado: ${extra.name}`,
        metadata: {
          extraId: extra.id,
          locationId: extra.locationId,
          name: extra.name,
          pricingMode: extra.pricingMode,
          amountCents: extra.amountCents,
          financialRule: extra.financialRule,
          sortOrder: extra.sortOrder,
          isActive: extra.isActive,
        },
      });
      res.status(201).json(extra);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      if (hasDatabaseErrorCode(error, "23505")) {
        return res.status(409).json({ message: "Já existe um Extra com este nome nesta localização." });
      }
      console.error("Create Extra error:", error);
      res.status(500).json({ message: "Erro ao criar Extra" });
    }
  });

  app.patch("/api/admin/extras/:id", requireAdmin, async (req, res) => {
    try {
      const extraId = parsePositiveInteger(req.params.id);
      if (extraId === null) return res.status(400).json({ message: "Extra inválido." });

      const locationId = Number(res.locals.locationId);
      const existing = await storage.getExtraDefinition(extraId, locationId);
      if (!existing) return res.status(404).json({ message: "Extra não encontrado." });

      const patch = updateExtraDefinitionSchema.parse(req.body);
      if (Object.keys(patch).length === 0) {
        return res.status(400).json({ message: "Indique uma alteração." });
      }
      const input = insertExtraDefinitionSchema.parse({
        ...existing,
        ...patch,
        locationId,
      });
      const updated = await storage.updateExtraDefinition(extraId, locationId, input);
      if (!updated) return res.status(404).json({ message: "Extra não encontrado." });

      const comparableFields: Array<keyof Pick<ExtraDefinition,
        "name" | "pricingMode" | "amountCents" | "financialRule" | "isActive" | "sortOrder">> = [
        "name",
        "pricingMode",
        "amountCents",
        "financialRule",
        "isActive",
        "sortOrder",
      ];
      const changedFields = comparableFields.filter((field) => existing[field] !== updated[field]);
      const changes = Object.fromEntries(changedFields.map((field) => [field, {
        previous: existing[field],
        next: updated[field],
      }]));
      const action = existing.isActive !== updated.isActive
        ? updated.isActive ? "extra.activated" : "extra.deactivated"
        : "extra.updated";
      const actionLabel = action === "extra.activated"
        ? "ativado"
        : action === "extra.deactivated"
          ? "desativado"
          : "atualizado";
      recordAuditLog(req, {
        action,
        entityType: "extra",
        entityId: updated.id,
        summary: `Extra ${actionLabel}: ${updated.name}`,
        metadata: {
          extraId: updated.id,
          locationId: updated.locationId,
          name: updated.name,
          changedFields,
          changes,
        },
      });
      res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      if (hasDatabaseErrorCode(error, "23505")) {
        return res.status(409).json({ message: "Já existe um Extra com este nome nesta localização." });
      }
      console.error("Update Extra error:", error);
      res.status(500).json({ message: "Erro ao atualizar Extra" });
    }
  });

  const requireRecurringExpenses = (_req: Request, res: Response, next: NextFunction) => {
    if (!recurringExpensesEnabled) {
      return res.status(404).json({ message: "Gestão de despesas recorrentes não disponível." });
    }
    next();
  };

  const sendRecurringExpenseError = (res: Response, error: unknown) => {
    const code = error instanceof Error ? error.message : "";
    const messages: Record<string, string> = {
      PAST_EFFECTIVE_DATE: "A alteração só pode produzir efeitos hoje ou numa data futura.",
      SERIES_ENDED: "Esta série já terminou.",
      SERIES_NOT_ACTIVE: "Apenas uma série ativa pode ser pausada.",
      SERIES_NOT_PAUSED: "Apenas uma série pausada pode ser retomada.",
      OPEN_PAUSE_NOT_FOUND: "Não foi encontrada uma pausa ativa para esta série.",
      VERSION_OUT_OF_ORDER: "Já existe uma alteração futura posterior. Escolha uma data igual ou posterior.",
      IDEMPOTENCY_KEY_REUSED: "Este pedido já foi utilizado com dados diferentes.",
      SERIES_HAS_OCCURRENCES: "Esta despesa já possui ocorrências registadas e não pode ser apagada. Termine a recorrência para impedir novas ocorrências.",
      SERIES_WITHOUT_HISTORY_EDIT_INSTEAD: "Esta série ainda não tem ocorrências. Pode editá-la ou apagá-la diretamente.",
      SERIES_WITHOUT_HISTORY_DELETE_INSTEAD: "Esta série ainda não tem ocorrências. Apague-a em vez de alterar o estado.",
      FUTURE_EFFECTIVE_DATE_REQUIRED: "Escolha uma data futura para não alterar despesas anteriores.",
      EFFECTIVE_DATE_AFTER_END: "A data tem de ser anterior ao término da série.",
      END_DATE_BEFORE_HISTORY: "A data de término não pode eliminar ocorrências já registadas.",
      FUTURE_OCCURRENCE_OVERRIDE_REQUIRES_REVIEW: "Existe uma correção futura nesta série que exige revisão antes de alterar o estado.",
      PAUSE_RANGE_INVALID: "A data de retoma tem de ser posterior ao início da pausa.",
      PAUSE_OVERLAP: "Já existe uma pausa da série nesse período.",
    };
    if (!messages[code]) return false;
    res.status(409).json({ code, message: messages[code] });
    return true;
  };

  app.get("/api/admin/expense-series", requireAdmin, requireRecurringExpenses, async (_req, res) => {
    try {
      res.json(await listRecurringExpenseSeries(Number(res.locals.locationId)));
    } catch (error) {
      console.error("List recurring expense series error:", error);
      res.status(500).json({ message: "Erro ao carregar despesas recorrentes" });
    }
  });

  app.post("/api/admin/expense-series", requireAdmin, requireRecurringExpenses, async (req, res) => {
    try {
      const parsed = recurringExpenseSeriesInputSchema.parse(req.body);
      const created = await createRecurringExpenseSeries({
        locationId: Number(res.locals.locationId),
        startDate: parsed.startDate,
        idempotencyKey: parsed.idempotencyKey,
        terms: {
          category: parsed.category,
          description: parsed.description,
          amountCents: parsed.amountCents,
          recurrence: parsed.recurrence,
          notes: parsed.notes,
        },
      });
      if (!created.reused) await recordAuditLog(req, {
        action: "business_expense_series.created",
        entityType: "business_expense_series",
        entityId: created.series.id,
        summary: `Despesa recorrente criada: ${parsed.description}`,
        metadata: {
          locationId: Number(res.locals.locationId),
          recurrence: parsed.recurrence,
          startDate: parsed.startDate,
          amountCents: parsed.amountCents,
        },
      });
      res.status(created.reused ? 200 : 201).json(created);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      if (sendRecurringExpenseError(res, error)) return;
      console.error("Create recurring expense series error:", error);
      res.status(500).json({ message: "Erro ao criar despesa recorrente" });
    }
  });

  app.patch("/api/admin/expense-series/:id", requireAdmin, requireRecurringExpenses, async (req, res) => {
    try {
      const seriesId = parsePositiveInteger(req.params.id);
      if (seriesId === null) return res.status(400).json({ message: "Série inválida." });
      const parsed = recurringExpenseSeriesUpdateInputSchema.parse(req.body);
      const updated = await updateRecurringExpenseSeries({
        seriesId,
        locationId: Number(res.locals.locationId),
        startDate: parsed.startDate,
        terms: {
          category: parsed.category,
          description: parsed.description,
          amountCents: parsed.amountCents,
          recurrence: parsed.recurrence,
          notes: parsed.notes,
        },
      });
      if (!updated) return res.status(404).json({ message: "Série não encontrada." });
      await recordAuditLog(req, {
        action: "business_expense_series.updated",
        entityType: "business_expense_series",
        entityId: seriesId,
        summary: `Despesa recorrente sem histórico atualizada: ${parsed.description}`,
        metadata: { startDate: parsed.startDate, recurrence: parsed.recurrence, amountCents: parsed.amountCents },
      });
      res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      if (sendRecurringExpenseError(res, error)) return;
      console.error("Update recurring expense series error:", error);
      res.status(500).json({ message: "Erro ao atualizar despesa recorrente" });
    }
  });

  app.delete("/api/admin/expense-series/:id", requireAdmin, requireRecurringExpenses, async (req, res) => {
    try {
      const seriesId = parsePositiveInteger(req.params.id);
      if (seriesId === null) return res.status(400).json({ message: "Série inválida." });
      const deleted = await deleteRecurringExpenseSeries({
        seriesId,
        locationId: Number(res.locals.locationId),
      });
      if (!deleted) return res.status(404).json({ message: "Série não encontrada." });
      await recordAuditLog(req, {
        action: "business_expense_series.deleted",
        entityType: "business_expense_series",
        entityId: seriesId,
        summary: "Despesa recorrente sem histórico apagada",
        metadata: { locationId: Number(res.locals.locationId) },
      });
      res.status(204).send();
    } catch (error) {
      if (sendRecurringExpenseError(res, error)) return;
      console.error("Delete recurring expense series error:", error);
      res.status(500).json({ message: "Erro ao apagar despesa recorrente" });
    }
  });

  app.post("/api/admin/expense-series/:id/versions", requireAdmin, requireRecurringExpenses, async (req, res) => {
    try {
      const seriesId = parsePositiveInteger(req.params.id);
      if (seriesId === null) return res.status(400).json({ message: "Série inválida." });
      const parsed = recurringExpenseVersionInputSchema.parse(req.body);
      const version = await createRecurringExpenseVersion({
        seriesId,
        locationId: Number(res.locals.locationId),
        effectiveFrom: parsed.effectiveFrom,
        terms: {
          category: parsed.category,
          description: parsed.description,
          amountCents: parsed.amountCents,
          recurrence: parsed.recurrence,
          notes: parsed.notes,
        },
      });
      if (!version) return res.status(404).json({ message: "Série não encontrada." });
      await recordAuditLog(req, {
        action: "business_expense_series.versioned",
        entityType: "business_expense_series",
        entityId: seriesId,
        summary: `Condições futuras alteradas: ${parsed.description}`,
        metadata: { effectiveFrom: parsed.effectiveFrom, recurrence: parsed.recurrence, amountCents: parsed.amountCents },
      });
      res.status(201).json(version);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      if (sendRecurringExpenseError(res, error)) return;
      console.error("Version recurring expense series error:", error);
      res.status(500).json({ message: "Erro ao alterar despesa recorrente" });
    }
  });

  app.post("/api/admin/expense-series/:id/state", requireAdmin, requireRecurringExpenses, async (req, res) => {
    try {
      const seriesId = parsePositiveInteger(req.params.id);
      if (seriesId === null) return res.status(400).json({ message: "Série inválida." });
      const parsed = recurringExpenseStateInputSchema.parse(req.body);
      const updated = await setRecurringExpenseSeriesState({
        seriesId,
        locationId: Number(res.locals.locationId),
        ...parsed,
      });
      if (!updated) return res.status(404).json({ message: "Série não encontrada." });
      await recordAuditLog(req, {
        action: `business_expense_series.${parsed.action}`,
        entityType: "business_expense_series",
        entityId: seriesId,
        summary: `Estado da despesa recorrente alterado: ${parsed.action}`,
        metadata: {
          action: parsed.action,
          effectiveFrom: updated.effectiveOn,
          resumeOn: parsed.action === "pause" ? parsed.resumeOn ?? null : null,
        },
      });
      res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      if (sendRecurringExpenseError(res, error)) return;
      console.error("Update recurring expense state error:", error);
      res.status(500).json({ message: "Erro ao alterar estado da despesa recorrente" });
    }
  });

  app.patch("/api/admin/expenses/:id/occurrence", requireAdmin, requireRecurringExpenses, async (req, res) => {
    try {
      const expenseId = parsePositiveInteger(req.params.id);
      if (expenseId === null) return res.status(400).json({ message: "Despesa inválida." });
      const parsed = recurringExpenseOccurrenceInputSchema.parse(req.body);
      const updated = await updateRecurringExpenseOccurrence({
        expenseId,
        locationId: Number(res.locals.locationId),
        terms: parsed,
      });
      if (!updated) return res.status(404).json({ message: "Ocorrência recorrente não encontrada." });
      await recordAuditLog(req, {
        action: "business_expense_occurrence.updated",
        entityType: "business_expense",
        entityId: expenseId,
        summary: `Ocorrência alterada: ${parsed.description}`,
        metadata: { recurringSeriesId: updated.recurringSeriesId, scheduledDate: updated.scheduledDate },
      });
      res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      console.error("Update recurring expense occurrence error:", error);
      res.status(500).json({ message: "Erro ao alterar ocorrência" });
    }
  });

  app.get("/api/admin/expenses", requireAdmin, async (req, res) => {
    try {
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const category = req.query.category ? String(req.query.category) : undefined;

      if (startDate && !isCalendarDate(startDate)) {
        return res.status(400).json({ message: "Data de início inválida." });
      }
      if (endDate && !isCalendarDate(endDate)) {
        return res.status(400).json({ message: "Data de fim inválida." });
      }
      if (startDate && endDate && startDate > endDate) {
        return res.status(400).json({ message: "A data de início não pode ser posterior à data de fim." });
      }
      if (category && category !== "all" && !businessExpenseCategories.includes(category as BusinessExpenseCategory)) {
        return res.status(400).json({ message: "Categoria inválida." });
      }

      const expenses = await storage.getBusinessExpenses({
        startDate,
        endDate,
        category,
        locationId: Number(res.locals.locationId),
        timeZone: res.locals.location?.timezone,
      });
      res.json(expenses);
    } catch (error) {
      console.error("List expenses error:", error);
      res.status(500).json({ message: "Erro ao carregar despesas" });
    }
  });

  app.post("/api/admin/expenses", requireAdmin, async (req, res) => {
    try {
      const parsed = businessExpenseInputSchema.parse(req.body);
      if (recurringExpensesEnabled && parsed.recurrence !== "once") {
        return res.status(400).json({
          code: "RECURRING_EXPENSE_REQUIRES_SERIES",
          message: "Crie uma série para registar uma despesa semanal ou mensal.",
        });
      }
      const { start } = getShopDateBounds(parsed.expenseDate);
      const expense = await storage.createBusinessExpense({
        locationId: Number(res.locals.locationId),
        category: parsed.category,
        description: parsed.description,
        amountCents: parsed.amountCents,
        expenseDate: start,
        recurrence: parsed.recurrence,
        notes: parsed.notes || null,
      });
      await recordAuditLog(req, {
        action: "business_expense.created",
        entityType: "business_expense",
        entityId: expense.id,
        summary: `Despesa criada: ${expense.description}`,
        metadata: {
          category: expense.category,
          amountCents: expense.amountCents,
          expenseDate: parsed.expenseDate,
        },
      });
      res.status(201).json(expense);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      console.error("Create expense error:", error);
      res.status(500).json({ message: "Erro ao criar despesa" });
    }
  });

  app.patch("/api/admin/expenses/:id", requireAdmin, async (req, res) => {
    try {
      const expenseId = parsePositiveInteger(req.params.id);
      if (expenseId === null) return res.status(400).json({ message: "Despesa inválida." });

      const existing = (await storage.getBusinessExpenses({ locationId: Number(res.locals.locationId) })).find((expense) => expense.id === expenseId);
      if (!existing) return res.status(404).json({ message: "Despesa não encontrada" });
      if (existing.recurringSeriesId) {
        return res.status(409).json({
          code: "RECURRING_OCCURRENCE_REQUIRES_SCOPED_EDIT",
          message: "Escolha alterar apenas esta ocorrência ou esta e as seguintes.",
        });
      }
      const parsed = businessExpenseUpdateInputSchema.parse(req.body);
      const patch = {
        ...parsed,
        expenseDate: parsed.expenseDate ? getShopDateBounds(parsed.expenseDate).start : undefined,
        notes: parsed.notes === undefined ? undefined : parsed.notes || null,
      };
      const updated = await storage.updateBusinessExpense(expenseId, patch);
      if (!updated) return res.status(404).json({ message: "Despesa não encontrada" });

      await recordAuditLog(req, {
        action: "business_expense.updated",
        entityType: "business_expense",
        entityId: updated.id,
        summary: `Despesa atualizada: ${updated.description}`,
        metadata: { fields: Object.keys(parsed) },
      });
      res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      console.error("Update expense error:", error);
      res.status(500).json({ message: "Erro ao atualizar despesa" });
    }
  });

  app.delete("/api/admin/expenses/:id", requireAdmin, async (req, res) => {
    try {
      const expenseId = parsePositiveInteger(req.params.id);
      if (expenseId === null) return res.status(400).json({ message: "Despesa inválida." });

      const existing = (await storage.getBusinessExpenses({ locationId: Number(res.locals.locationId) })).find((expense) => expense.id === expenseId);
      if (!existing) return res.status(404).json({ message: "Despesa não encontrada" });
      if (existing.recurringSeriesId) {
        return res.status(409).json({
          code: "RECURRING_OCCURRENCE_DELETE_NOT_ALLOWED",
          message: "Pause ou termine a série em vez de remover uma ocorrência recorrente.",
        });
      }
      await storage.deleteBusinessExpense(expenseId);
      await recordAuditLog(req, {
        action: "business_expense.deleted",
        entityType: "business_expense",
        entityId: expenseId,
        summary: `Despesa removida: ${existing.description}`,
        metadata: { amountCents: existing.amountCents, category: existing.category },
      });
      res.json({ message: "Despesa removida." });
    } catch (error) {
      console.error("Delete expense error:", error);
      res.status(500).json({ message: "Erro ao remover despesa" });
    }
  });

  // === BARBERS MGMT ===
  app.get("/api/admin/available-barbers", requireAdmin, async (_req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) return res.status(404).json({ message: "Funcionalidade indisponível." });
    const assignedIds = new Set(await getBarberIdsForLocation(Number(res.locals.locationId)));
    const barbers = await storage.getBarbers({ avatarReferences: true });
    res.json(barbers.filter((barber) => barber.isVisible !== false && !assignedIds.has(barber.id))
      .map((barber) => ({ id: barber.id, name: barber.name, specialty: barber.specialty })));
  });

  app.post("/api/admin/location-barbers", requireAdmin, async (req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) return res.status(404).json({ message: "Funcionalidade indisponível." });
    const barberId = parsePositiveInteger(req.body?.barberId);
    if (barberId === null) return res.status(400).json({ message: "Barbeiro inválido." });
    const locationId = Number(res.locals.locationId);
    const barber = await storage.getBarber(barberId, { avatarReferences: true });
    if (!barber || barber.isVisible === false) return res.status(404).json({ message: "Barbeiro indisponível." });
    const assignedLocations = await getLocationIdsForBarber(barberId);
    const [compensation] = await storage.getBarberCompensationRules(barberId);
    if (assignedLocations.some((id) => id !== locationId) && compensation?.model === "chair_rent") {
      return res.status(409).json({ message: "O aluguer de cadeira ainda não permite partilha entre lojas. Defina outro modelo de remuneração antes de associar o barbeiro." });
    }
    const serviceIds = await getServiceIdsForLocation(locationId);
    if (!serviceIds.length) return res.status(400).json({ message: "Crie primeiro os serviços desta loja." });
    await replaceBarberServicesForLocation(barberId, serviceIds, locationId);
    await assignBarberToLocation(barberId, locationId);
    await recordAuditLog(req, {
      action: "barber.location_assigned", entityType: "barber", entityId: barberId,
      summary: `${barber.name} associado à localização`, metadata: { locationId },
    });
    res.status(201).json({ message: "Barbeiro associado. Configure os serviços e horários nesta loja." });
  });

  app.post("/api/barbers", requireAdmin, async (req, res) => {
    try {
      const input = api.barbers.create.input.parse(req.body);
      const {
        serviceIds,
        compensationModel,
        commissionPercent,
        chairRentCents,
        chairRentPeriod,
        ...barberInput
      } = input;
      const normalizedBarberInput = normalizeBarberEmail(barberInput);
      const locationId = Number(res.locals.locationId);
      const locationServiceIds = await getServiceIdsForLocation(locationId);
      const normalizedServiceIds = await normalizeBarberServiceIds(serviceIds, locationServiceIds);
      if (normalizedServiceIds && locationServiceIds !== undefined && normalizedServiceIds.some((id) => !locationServiceIds.includes(id))) {
        return res.status(400).json({ message: "Serviço inválido para esta localização." });
      }
      if (normalizedBarberInput.email && await findBarberByEmail(normalizedBarberInput.email)) {
        return res.status(409).json({ message: "Já existe um barbeiro com este email." });
      }
      const barber = await storage.createBarber(normalizedBarberInput);
      const selectedServiceIds = normalizedServiceIds ?? (await storage.getServices()).filter(service => service.isVisible && (locationServiceIds === undefined || locationServiceIds.includes(service.id))).map(service => service.id);
      await assignBarberToLocation(barber.id, locationId);
      const compensationRule = await saveBarberCompensationRuleIfNeeded(barber.id, {
        compensationModel,
        commissionPercent,
        chairRentCents,
        chairRentPeriod,
      });
      await replaceBarberServicesForLocation(barber.id, selectedServiceIds, locationId, true);
      await recordAuditLog(req, {
        action: "barber.created",
        entityType: "barber",
        entityId: barber.id,
        summary: `Barbeiro criado: ${barber.name}`,
        metadata: { serviceIds: selectedServiceIds, compensationModel: compensationRule.model },
      });
      res.status(201).json({
        ...attachCompensationRule(barber, compensationRule),
        serviceIds: selectedServiceIds,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      if (error instanceof Error && error.message === "Serviço inválido para este barbeiro.") {
        return res.status(400).json({ message: error.message });
      }
      if (getErrorCode(error) === "23505") {
        return res.status(409).json({ message: "Já existe um barbeiro com este email." });
      }
      console.error("Create barber error:", error);
      res.status(500).json({ message: "Erro ao criar barbeiro" });
    }
  });

  app.patch("/api/barbers/:id", requireAdmin, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) return res.status(400).json({ message: "Barbeiro inválido." });
      const input = barberUpdateInputSchema.parse(req.body);
      const {
        serviceIds,
        compensationModel,
        commissionPercent,
        chairRentCents,
        chairRentPeriod,
        ...barberPatch
      } = input;
      const existing = await storage.getBarber(barberId);
      const locationId = Number(res.locals.locationId);
      const locationBarberIds = await getBarberIdsForLocation(locationId, true);
      if (!existing || (locationBarberIds !== undefined && !locationBarberIds.includes(barberId))) return res.status(404).json({ message: "Barbeiro não encontrado" });

      // Read references must never overwrite the stored upload, including when a
      // client sends a whole catalogue record back while editing another field.
      const avatarReferenceId = referencedBarberId(barberPatch.avatar);
      if (avatarReferenceId !== undefined) {
        if (avatarReferenceId !== barberId) return res.status(400).json({ message: "Fotografia inválida." });
        delete barberPatch.avatar;
      }
      const normalizedBarberPatch = normalizeBarberEmail(barberPatch);
      const emailWasProvided = Object.prototype.hasOwnProperty.call(normalizedBarberPatch, "email");
      const currentEmail = existing.email?.trim().toLowerCase() || null;
      const nextEmail = emailWasProvided
        ? (normalizedBarberPatch.email?.trim().toLowerCase() || null)
        : currentEmail;
      const emailChanged = emailWasProvided && nextEmail !== currentEmail;
      if (MULTI_LOCATION_CONFIG.enabled && compensationModel === "chair_rent"
        && (await getLocationIdsForBarber(barberId)).length > 1) {
        return res.status(400).json({ message: "O aluguer de cadeira ainda não está disponível para barbeiros partilhados entre lojas." });
      }
      const locationServiceIds = await getServiceIdsForLocation(locationId);
      const normalizedServiceIds = await normalizeBarberServiceIds(serviceIds, locationServiceIds);
      if (normalizedServiceIds && locationServiceIds !== undefined && normalizedServiceIds.some((id) => !locationServiceIds.includes(id))) {
        return res.status(400).json({ message: "Serviço inválido para esta localização." });
      }
      if (normalizedBarberPatch.email && await findBarberByEmail(normalizedBarberPatch.email, barberId)) {
        return res.status(409).json({ message: "Já existe um barbeiro com este email." });
      }
      if (normalizedBarberPatch.isVisible === false) {
        const hasFutureAppointments = (await storage.getAppointments(barberId, undefined, locationId)).some((appointment) =>
          appointment.status === "booked" && new Date(appointment.startTime).getTime() >= Date.now(),
        );
        if (hasFutureAppointments) {
          return res.status(409).json({
            message: "Este barbeiro tem marcações futuras. Reatribua ou cancele essas marcações antes de o arquivar.",
          });
        }
      }

      // Visibility belongs to the selected shop; identity and login remain shared.
      if (MULTI_LOCATION_CONFIG.enabled && normalizedBarberPatch.isVisible !== undefined) {
        if (normalizedBarberPatch.isVisible) await assignBarberToLocation(barberId, locationId);
        else await removeBarberFromLocation(barberId, locationId);
        if (existing.isVisible !== false || !normalizedBarberPatch.isVisible) delete normalizedBarberPatch.isVisible;
      }
      const hasBarberPatch = Object.keys(normalizedBarberPatch).length > 0;
      const barber = hasBarberPatch
        ? emailChanged
          ? await storage.updateBarberAndRevokeAccess(barberId, normalizedBarberPatch)
          : await storage.updateBarber(barberId, normalizedBarberPatch)
        : existing;
      const hasCompensationPatch = [
        compensationModel,
        commissionPercent,
        chairRentCents,
        chairRentPeriod,
      ].some((value) => value !== undefined);
      const compensationRule = hasCompensationPatch
        ? await saveBarberCompensationRuleIfNeeded(barberId, {
          compensationModel,
          commissionPercent,
          chairRentCents,
          chairRentPeriod,
        })
        : (await storage.getBarberCompensationRules(barberId))[0] || defaultCompensationRule(barberId);

      if (normalizedServiceIds !== undefined) {
        await replaceBarberServicesForLocation(barberId, normalizedServiceIds, locationId);
      }

      const storedServiceIds = normalizedServiceIds ?? await storage.getBarberServiceIds(barberId);
      const allowedCurrentServices = locationServiceIds === undefined ? null : new Set(locationServiceIds);
      const currentServiceIds = storedServiceIds.filter((serviceId) =>
        !allowedCurrentServices || allowedCurrentServices.has(serviceId),
      );
      const updatedBarber = barber || existing;
      await recordAuditLog(req, {
        action: "barber.updated",
        entityType: "barber",
        entityId: barberId,
        summary: `Barbeiro atualizado: ${updatedBarber.name}`,
        metadata: {
          fields: [
            ...Object.keys(barberPatch),
            ...(normalizedServiceIds !== undefined ? ["serviceIds"] : []),
            ...(hasCompensationPatch ? ["compensation"] : []),
          ],
          previousColor: existing.color,
          newColor: updatedBarber.color,
          serviceIds: currentServiceIds,
          compensationModel: compensationRule.model,
          accessRevokedAfterEmailChange: emailChanged,
        },
      });
      const currentVisible = updatedBarber.isVisible !== false && await isBarberAssignedToLocation(barberId, locationId);
      res.json({
        ...sanitizeBarberForResponse(attachCompensationRule(updatedBarber, compensationRule), true, true),
        isVisible: currentVisible,
        serviceIds: currentServiceIds,
        accessReset: emailChanged,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      if (error instanceof Error && error.message === "Serviço inválido para este barbeiro.") {
        return res.status(400).json({ message: error.message });
      }
      if (error instanceof Error && error.message === "BARBER_LOCATION_HAS_FUTURE_APPOINTMENTS") {
        return res.status(409).json({ message: "Reatribua ou cancele as marcações futuras desta loja antes de retirar o barbeiro." });
      }
      if (getErrorCode(error) === "23505") {
        return res.status(409).json({ message: "Já existe um barbeiro com este email." });
      }
      console.error("Update barber error:", error);
      res.status(500).json({ message: "Erro ao atualizar barbeiro" });
    }
  });

  app.patch("/api/barbers/:id/services", requireAdmin, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) return res.status(400).json({ message: "Barbeiro inválido." });
      const barber = await storage.getBarber(barberId, { avatarReferences: true });
      const locationId = Number(res.locals.locationId);
      if (!barber || !await isBarberAssignedToLocation(barberId, locationId)) {
        return res.status(404).json({ message: "Barbeiro não encontrado" });
      }

      const parsed = z.object({
        serviceIds: z.array(z.number().int().positive()),
      }).parse(req.body);
      const locationServiceIds = await getServiceIdsForLocation(locationId);
      const normalizedServiceIds = await normalizeBarberServiceIds(parsed.serviceIds, locationServiceIds);
      const savedServiceIds = await replaceBarberServicesForLocation(
        barberId,
        normalizedServiceIds || [],
        locationId,
      );
      await recordAuditLog(req, {
        action: "barber.services_updated",
        entityType: "barber",
        entityId: barberId,
        summary: `Serviços do barbeiro atualizados: ${barber.name}`,
        metadata: { serviceIds: savedServiceIds },
      });
      res.json({ ...barber, serviceIds: savedServiceIds });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      if (error instanceof Error && error.message === "Serviço inválido para este barbeiro.") {
        return res.status(400).json({ message: error.message });
      }
      res.status(500).json({ message: "Erro ao atualizar barbeiro" });
    }
  });

  app.get("/api/barbers/:id/future-appointments", requireAdmin, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) {
        return res.status(400).json({ message: "Barbeiro inválido." });
      }

      const barber = await storage.getBarber(barberId, { avatarReferences: true });
      const locationId = Number(res.locals.locationId);
      if (!barber || !await isBarberAssignedToLocation(barberId, locationId, true)) {
        return res.status(404).json({ message: "Barbeiro não encontrado" });
      }

      const now = new Date();
      const futureAppointments = (await storage.getAppointments(barberId, undefined, locationId))
        .filter((appointment) =>
          appointment.status === "booked" &&
          new Date(appointment.startTime).getTime() >= now.getTime()
        )
        .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

      res.json(futureAppointments);
    } catch (error) {
      console.error("Future barber appointments error:", error);
      res.status(500).json({ message: "Erro ao carregar marcações futuras do barbeiro" });
    }
  });

  app.delete("/api/barbers/:id", requireAdmin, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) {
        return res.status(400).json({ message: "Barbeiro inválido." });
      }
      const barber = await storage.getBarber(barberId, { avatarReferences: true });
      const locationId = Number(res.locals.locationId);
      if (!barber || !await isBarberAssignedToLocation(barberId, locationId, true)) {
        return res.status(404).json({ message: "Barbeiro não encontrado" });
      }
      if (MULTI_LOCATION_CONFIG.enabled) {
        const future = (await storage.getAppointments(barberId, undefined, locationId)).some((appointment) =>
          appointment.status === "booked" && new Date(appointment.startTime).getTime() >= Date.now());
        if (future) return res.status(409).json({ message: "Reatribua ou cancele as marcações futuras desta loja antes de retirar o barbeiro." });
        await removeBarberFromLocation(barberId, locationId);
        await recordAuditLog(req, {
          action: "barber.location_removed", entityType: "barber", entityId: barberId,
          summary: `${barber.name} retirado da localização`, metadata: { locationId },
        });
        return res.json({ message: "Barbeiro retirado desta loja. O histórico e o acesso às restantes lojas foram preservados." });
      }
      const result = await storage.deleteBarber(barberId);
      const wasHidden = result === "hidden";
      await recordAuditLog(req, {
        action: wasHidden ? "barber.hidden" : "barber.deleted",
        entityType: "barber",
        entityId: barberId,
        summary: wasHidden
          ? `Barbeiro ocultado por ter histórico: ${barber?.name || barberId}`
          : `Barbeiro removido: ${barber?.name || barberId}`,
      });
      res.json({
        message: wasHidden
          ? "O barbeiro foi ocultado porque tem histórico de marcações. Não aparece no site nem pode receber novas reservas."
          : "Barbeiro removido.",
      });
    } catch (error: any) {
      if (error instanceof Error && error.message === "BARBER_LOCATION_HAS_FUTURE_APPOINTMENTS") {
        return res.status(409).json({ message: "Reatribua ou cancele as marcações futuras desta loja antes de retirar o barbeiro." });
      }
      if (error?.code === "BARBER_HAS_FUTURE_APPOINTMENTS") {
        return res.status(409).json({
          message: "Este barbeiro tem marcações futuras. Reatribua ou cancele essas marcações antes de o remover.",
        });
      }
      if (error?.code === "23503") {
        return res.status(409).json({ message: "Não é possível remover este barbeiro porque existem dados associados." });
      }
      res.status(500).json({ message: "Erro ao remover barbeiro" });
    }
  });

  app.patch("/api/barbers/:id/reset-password", requireAdmin, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) return res.status(400).json({ message: "Barbeiro inválido." });
      if (!await isBarberAssignedToLocation(barberId, Number(res.locals.locationId))) {
        return res.status(404).json({ message: "Barbeiro não encontrado" });
      }
      const updated = await storage.updateBarber(barberId, { password: null });
      if (!updated) return res.status(404).json({ message: "Barbeiro não encontrado" });
      await recordAuditLog(req, {
        action: "barber.password_reset",
        entityType: "barber",
        entityId: updated.id,
        summary: `Palavra-passe removida: ${updated.name}`,
      });
      res.json({ message: "Palavra-passe removida" });
    } catch (error) {
      res.status(500).json({ message: "Erro ao repor palavra-passe" });
    }
  });

  app.post("/api/barbers/:id/invite", requireAdmin, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) return res.status(400).json({ message: "Barbeiro inválido." });
      const barber = await storage.getBarber(barberId, { avatarReferences: true });
      if (!barber || !await isBarberAssignedToLocation(barberId, Number(res.locals.locationId))) {
        return res.status(404).json({ message: "Barbeiro não encontrado" });
      }
      if (barber.isVisible === false) {
        return res.status(409).json({ message: "Reative o barbeiro antes de criar um convite de acesso." });
      }
      if (!barber.email) {
        return res.status(400).json({ message: "Adicione um email ao barbeiro antes de criar o convite." });
      }

      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + BARBER_INVITE_EXPIRY_DAYS);
      const token = randomUUID();

      const invite = await storage.createBarberInviteReplacingActive({ barberId, token, expiresAt, usedAt: null });
      const inviteUrl = buildPublicUrl(`/barber-invite/${invite.token}`);
      await recordAuditLog(req, {
        action: "barber.invite_created",
        entityType: "barber",
        entityId: barberId,
        summary: `Convite criado para ${barber.name}`,
        metadata: { expiresAt },
      });

      res.status(201).json({
        message: "Convite criado. Envie este link ao barbeiro para definir a palavra-passe.",
        inviteUrl,
        expiresAt: invite.expiresAt,
      });
    } catch (error) {
      console.error("Create barber invite error:", error);
      res.status(500).json({ message: "Erro ao criar convite de acesso" });
    }
  });

  app.get("/api/barber-invites/:token", async (req, res) => {
    const invite = await storage.getBarberInviteByToken(req.params.token);
    if (!invite || invite.usedAt || invite.expiresAt < new Date()) {
      return res.status(404).json({ message: "Convite inválido ou expirado." });
    }

    const barber = await storage.getBarber(invite.barberId, { avatarReferences: true });
    if (!barber || barber.isVisible === false) {
      return res.status(404).json({ message: "Convite inválido ou expirado." });
    }

    res.json({
      barberName: barber.name,
      barberEmail: barber.email,
      expiresAt: invite.expiresAt,
    });
  });

  app.post("/api/barber-invites/:token/accept", async (req, res) => {
    try {
      const invite = await storage.getBarberInviteByToken(req.params.token);
      if (!invite || invite.usedAt || invite.expiresAt < new Date()) {
        return res.status(404).json({ message: "Convite inválido ou expirado." });
      }

      const parsedPassword = barberInvitePasswordSchema.safeParse(req.body);
      if (!parsedPassword.success) {
        return res.status(400).json({
          message: parsedPassword.error.issues[0]?.message || "Palavra-passe inválida.",
        });
      }
      const { password } = parsedPassword.data;

      const barber = await storage.getBarber(invite.barberId, { avatarReferences: true });
      if (!barber || barber.isVisible === false) {
        return res.status(404).json({ message: "Convite inválido ou expirado." });
      }

      const hashedPassword = await bcrypt.hash(password, 10);
      const updatedBarber = await storage.acceptBarberInvite(invite.id, barber.id, hashedPassword);
      if (!updatedBarber) {
        return res.status(409).json({ message: "Este convite já foi utilizado ou substituído." });
      }

      const appSession = getAppSession(req);
      appSession.barberId = barber.id;
      delete appSession.adminId;
      appSession.role = "barber";
      await saveSession(req);

      res.json({ message: "Palavra-passe definida com sucesso.", role: "barber" });
    } catch (error) {
      console.error("Accept barber invite error:", error);
      res.status(500).json({ message: "Erro ao aceitar convite" });
    }
  });

  // === SERVICE CATEGORIES MGMT ===
  app.get(api.serviceCategories.list.path, requireAuth, async (_req, res) => {
    const [categories, services] = await Promise.all([
      storage.getServiceCategories({ includeInactive: true }),
      storage.getServices(),
    ]);
    const counts = new Map<number, number>();
    services.forEach((service) => {
      if (service.categoryId) counts.set(service.categoryId, (counts.get(service.categoryId) || 0) + 1);
    });
    res.json(categories.map((category) => ({ ...category, serviceCount: counts.get(category.id) || 0 })));
  });

  app.post(api.serviceCategories.create.path, requireAdmin, async (req, res) => {
    try {
      const input = serviceCategoryCreateInputSchema.parse(req.body);
      const category = await storage.createServiceCategory(input);
      await recordAuditLog(req, {
        action: "service_category.created",
        entityType: "service_category",
        entityId: category.id,
        summary: `Categoria de serviços criada: ${category.name}`,
      });
      res.status(201).json(category);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      if (hasDatabaseErrorCode(error, "23505")) {
        return res.status(409).json({ message: "Já existe uma categoria com este nome." });
      }
      console.error("Create service category error:", error);
      res.status(500).json({ message: "Erro ao criar categoria" });
    }
  });

  app.put(api.serviceCategories.reorder.path, requireAdmin, async (req, res) => {
    try {
      const { categoryIds } = serviceCategoryOrderInputSchema.parse(req.body);
      const categories = await storage.reorderServiceCategories(categoryIds);
      await recordAuditLog(req, {
        action: "service_category.reordered",
        entityType: "service_category",
        summary: "Ordem das categorias de serviços atualizada",
        metadata: { categoryIds },
      });
      res.json(categories);
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0].message });
      if (getErrorCode(error) === "SERVICE_CATEGORY_ORDER_MISMATCH") {
        return res.status(409).json({ message: "A lista de categorias mudou. Atualize a página e tente novamente." });
      }
      console.error("Reorder service categories error:", error);
      res.status(500).json({ message: "Erro ao ordenar categorias" });
    }
  });

  app.patch(api.serviceCategories.update.path, requireAdmin, async (req, res) => {
    try {
      const categoryId = parsePositiveInteger(req.params.id);
      if (categoryId === null) return res.status(400).json({ message: "Categoria inválida." });
      const input = serviceCategoryUpdateInputSchema.parse(req.body);
      if (Object.keys(input).length === 0) return res.status(400).json({ message: "Indique uma alteração." });
      const category = await storage.updateServiceCategory(categoryId, input);
      if (!category) return res.status(404).json({ message: "Categoria não encontrada." });
      await recordAuditLog(req, {
        action: "service_category.updated",
        entityType: "service_category",
        entityId: category.id,
        summary: `Categoria de serviços atualizada: ${category.name}`,
        metadata: { fields: Object.keys(input) },
      });
      res.json(category);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      if (hasDatabaseErrorCode(error, "23505")) {
        return res.status(409).json({ message: "Já existe uma categoria com este nome." });
      }
      console.error("Update service category error:", error);
      res.status(500).json({ message: "Erro ao atualizar categoria" });
    }
  });

  app.delete(api.serviceCategories.remove.path, requireAdmin, async (req, res) => {
    try {
      const categoryId = parsePositiveInteger(req.params.id);
      if (categoryId === null) return res.status(400).json({ message: "Categoria inválida." });
      const category = await storage.getServiceCategory(categoryId);
      if (!category) return res.status(404).json({ message: "Categoria não encontrada." });
      await storage.deleteServiceCategory(categoryId);
      await recordAuditLog(req, {
        action: "service_category.deleted",
        entityType: "service_category",
        entityId: categoryId,
        summary: `Categoria de serviços removida: ${category.name}`,
      });
      res.json({ message: "Categoria removida. Os serviços associados ficaram sem categoria." });
    } catch (error) {
      console.error("Delete service category error:", error);
      res.status(500).json({ message: "Erro ao remover categoria" });
    }
  });

  // === SERVICES MGMT ===
  app.post("/api/services", requireAdmin, async (req, res) => {
    try {
      const input = insertServiceSchema.parse(req.body);
      await validateServiceCategoryAssignment(input.categoryId);
      const locationId = Number(res.locals.locationId);
      const locationServiceIds = await getServiceIdsForLocation(locationId);
      const existingServiceIds = locationServiceIds ?? (await storage.getServices()).map((service) => service.id);
      await freezeUniversalBarberServiceAssignments(existingServiceIds, locationId);
      const service = await storage.createService(input);
      await assignServiceToLocation(service.id, locationId);
      await recordAuditLog(req, {
        action: "service.created",
        entityType: "service",
        entityId: service.id,
        summary: `Serviço criado: ${service.name}`,
        metadata: { duration: service.duration, price: service.price },
      });
      res.status(201).json(service);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      if (error instanceof Error && error.message === "SERVICE_CATEGORY_NOT_FOUND") {
        return res.status(400).json({ message: "Categoria não encontrada.", field: "categoryId" });
      }
      if (error instanceof Error && error.message === "SERVICE_CATEGORY_INACTIVE") {
        return res.status(400).json({ message: "A categoria selecionada está inativa.", field: "categoryId" });
      }
      res.status(500).json({ message: "Erro ao criar serviço" });
    }
  });

  app.patch("/api/services/:id", requireAdmin, async (req, res) => {
    try {
      const input = insertServiceSchema.partial().parse(req.body);
      const serviceId = parsePositiveInteger(req.params.id);
      if (serviceId === null) return res.status(400).json({ message: "Serviço inválido." });
      const locationServiceIds = await getServiceIdsForLocation(Number(res.locals.locationId));
      if (locationServiceIds !== undefined && !locationServiceIds.includes(serviceId)) return res.status(404).json({ message: "Serviço não encontrado" });
      const currentService = await storage.getService(serviceId);
      if (!currentService) return res.status(404).json({ message: "Serviço não encontrado" });
      if (Object.prototype.hasOwnProperty.call(input, "categoryId")) {
        await validateServiceCategoryAssignment(input.categoryId, currentService.categoryId);
      }
      const service = await storage.updateService(serviceId, input);
      if (!service) return res.status(404).json({ message: "Serviço não encontrado" });
      await recordAuditLog(req, {
        action: "service.updated",
        entityType: "service",
        entityId: service.id,
        summary: `Serviço atualizado: ${service.name}`,
        metadata: { fields: Object.keys(req.body || {}) },
      });
      res.json(service);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      if (error instanceof Error && error.message === "SERVICE_CATEGORY_NOT_FOUND") {
        return res.status(400).json({ message: "Categoria não encontrada.", field: "categoryId" });
      }
      if (error instanceof Error && error.message === "SERVICE_CATEGORY_INACTIVE") {
        return res.status(400).json({ message: "A categoria selecionada está inativa.", field: "categoryId" });
      }
      res.status(500).json({ message: "Erro ao atualizar serviço" });
    }
  });

  app.delete("/api/services/:id", requireAdmin, async (req, res) => {
    try {
      const serviceId = parsePositiveInteger(req.params.id);
      if (serviceId === null) {
        return res.status(400).json({ message: "Serviço inválido." });
      }
      const locationServiceIds = await getServiceIdsForLocation(Number(res.locals.locationId));
      if (locationServiceIds !== undefined && !locationServiceIds.includes(serviceId)) {
        return res.status(404).json({ message: "Serviço não encontrado" });
      }
      const service = await storage.getService(serviceId);
      if (!service) return res.status(404).json({ message: "Serviço não encontrado" });
      await storage.deleteService(serviceId);
      await recordAuditLog(req, {
        action: "service.deleted",
        entityType: "service",
        entityId: serviceId,
        summary: `Serviço removido: ${service?.name || serviceId}`,
      });
      res.json({ message: "Serviço removido" });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "SERVICE_HAS_FUTURE_APPOINTMENTS") {
        return res.status(409).json({
          message: "Este serviço tem marcações futuras. Cancele ou altere essas marcações antes de o remover.",
        });
      }
      res.status(500).json({ message: "Erro ao remover serviço" });
    }
  });

  // === ADMIN MGMT ===
  app.post("/api/admin/create", requireAdmin, async (req, res) => {
    try {
      const input = adminCreateInputSchema.parse(req.body);
      const username = input.username.toLowerCase();
      const email = normalizeEmail(input.email) || null;
      if (await storage.getAdminByUsername(username)) {
        return res.status(409).json({ message: "Já existe um administrador com este utilizador." });
      }
      const { password } = input;
      const hashedPassword = await bcrypt.hash(password, 10);
      const newAdmin = await storage.createAdmin({ username, password: hashedPassword, email });
      res.status(201).json({ id: newAdmin.id, username: newAdmin.username });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0]?.message || "Dados de administrador inválidos.",
          field: error.issues[0]?.path.join("."),
        });
      }
      if (getErrorCode(error) === "23505") {
        return res.status(409).json({ message: "Já existe um administrador com este utilizador ou email." });
      }
      res.status(500).json({ message: "Erro ao criar administrador" });
    }
  });

  // === BARBERS ===
  app.get(api.barbers.list.path, async (req, res) => {
    const locationId = Number(res.locals.locationId);
    // Opt-in preserves the API contract for older clients still using inline photos.
    const avatarReferences = req.query.avatarMode === "reference";
    const appSession = getAppSession(req);
    const isAdminSession = appSession.role === "admin" && Boolean(appSession.adminId);
    const ownBarberId = appSession.role === "barber" ? Number(appSession.barberId) : undefined;
    const includeHidden = req.query.includeHidden === "true" && isAdminSession;
    const barbers = await getBarbersWithServiceIds(
      MULTI_LOCATION_CONFIG.enabled ? locationId : undefined,
      avatarReferences,
      isAdminSession,
    );
    const visibleBarbers = includeHidden
      ? barbers
      : barbers.filter((barber) => barber.isVisible || barber.id === ownBarberId);

    res.json(
      visibleBarbers.map((barber) =>
        sanitizeBarberForResponse(
          avatarReferences && referencedBarberId(barber.avatar) === barber.id
            ? { ...barber, avatar: `${barber.avatar}&locationId=${locationId}` }
            : barber,
          isAdminSession || barber.id === ownBarberId,
          isAdminSession,
        ),
      ),
    );
  });

  app.get("/api/barbers/:id/avatar", async (req, res) => {
    const barberId = parsePositiveInteger(req.params.id);
    if (barberId === null) return res.status(400).end();
    const barber = await storage.getBarberAvatarMetadata(barberId);
    const appSession = getAppSession(req);
    const isAdmin = appSession.role === "admin" && Boolean(appSession.adminId);
    const isOwnBarber = appSession.role === "barber" && Number(appSession.barberId) === barberId;
    const locationId = Number(res.locals.locationId);
    if (!barber) return res.status(404).end();
    const publicVisibility = barber.isVisible === true
      && await isBarberAssignedToLocation(barberId, locationId);
    if (!publicVisibility
      && (!(isAdmin || isOwnBarber)
        || !await isBarberAssignedToLocation(barberId, locationId, true))) {
      return res.status(404).end();
    }
    const currentVersion = barber.version;
    if (!currentVersion) return res.status(404).end();
    let image = await loadBarberAvatar(barberId, currentVersion, publicVisibility,
      () => storage.getBarberAvatarData(barberId, currentVersion));
    if (!image) return res.status(404).end();
    const requestedVersion = typeof req.query.v === "string" ? req.query.v : undefined;
    if (publicVisibility && requestedVersion && requestedVersion === currentVersion) {
      if (req.query.webp !== undefined) {
        res.vary("Accept");
        if (req.get("Accept")?.includes("image/webp") && req.accepts("image/webp")) {
          image = await publicAvatarVariant(barberId, image, req.query.webp);
        }
      }
      // The URL is content-addressed. Keep it in this browser only: hidden
      // profiles and authenticated reads must never enter shared caches.
      res.setHeader("Cache-Control", "private, max-age=86400, immutable");
      res.vary("Cookie");
      res.removeHeader("Pragma");
      res.removeHeader("Expires");
    } else {
      // Preserve the existing behaviour for unversioned/invalid legacy URLs.
      res.setHeader("Cache-Control", "no-store");
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.type(image.contentType).send(image.bytes);
  });

  app.get("/api/shop/availability", async (req, res) => {
    const locationId = Number(res.locals.locationId);
    const availability = await storage.getShopAvailability(locationId);
    const weekly = availability.length > 0 ? availability : getDefaultShopAvailabilityRows();
    if (req.query.includeSpecialHours !== "true") return res.json(weekly);
    const special = (await listSpecialHours(pool, locationId)).filter((row) => row.barberId === null);
    const closures = await getShopClosureRows(pool, locationId, requestLocationTimeZone(res));
    return res.json([...weekly, ...special.flatMap((row) => row.periods.map((period) => ({
      ...period, dateKey: row.date, dayOfWeek: new Date(row.date + "T12:00:00Z").getUTCDay(), isOpen: true,
    }))), ...closures]);
  });

  app.patch("/api/shop/availability", requireAdmin, async (req, res) => {
    const inputSchema = z.array(z.object({
      dayOfWeek: z.number().int().min(0).max(6),
      startTime: z.string().regex(/^\d{2}:\d{2}$/),
      endTime: z.string().regex(/^\d{2}:\d{2}$/),
      isOpen: z.boolean().optional(),
    }));

    const parsed = inputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message || "Disponibilidade inválida." });
    }

    const rows = parsed.data.map((row) => {
      const start = parseTimeToMinutes(row.startTime);
      const end = parseTimeToMinutes(row.endTime);
      if (start === null || end === null || end <= start) {
        return null;
      }

      return {
        ...row,
        isOpen: row.isOpen ?? true,
      };
    });

    if (rows.some((row) => row === null)) {
      return res.status(400).json({ message: "Horário inválido." });
    }

    const validRows = rows.filter((row) => row !== null);
    if (hasOverlappingAvailabilityPeriods(validRows)) {
      return res.status(400).json({ message: "Existem períodos de horário sobrepostos no mesmo dia." });
    }

    const availability = await storage.replaceShopAvailability(validRows, Number(res.locals.locationId));
    await recordAuditLog(req, {
      action: "shop_availability.updated",
      entityType: "shop_availability",
      summary: "Horário base da barbearia atualizado",
      metadata: { rows: availability.length },
    });
    res.json(availability);
  });

  app.get("/api/barbers/availability", async (req, res) => {
    const locationId = Number(res.locals.locationId);
    const availability = await storage.getAllBarberAvailability(locationId);
    if (req.query.includeSpecialHours !== "true") return res.json(availability);
    const special = (await listSpecialHours(pool, locationId)).filter((row) => row.barberId !== null);
    return res.json([...availability, ...special.flatMap((row) => row.periods.map((period) => ({
      ...period, barberId: row.barberId, dateKey: row.date, dayOfWeek: new Date(row.date + "T12:00:00Z").getUTCDay(), isWorking: true,
    })))]);
  });

  app.get("/api/barbers/:id/availability", async (req, res) => {
    const barberId = parsePositiveInteger(req.params.id);
    if (barberId === null) return res.status(400).json({ message: "Barbeiro inválido." });
    const locationId = Number(res.locals.locationId);
    const barber = await storage.getBarber(barberId, { avatarReferences: true });
    if (!barber || !await isBarberAssignedToLocation(barberId, locationId)) {
      return res.status(404).json({ message: "Barbeiro não encontrado" });
    }

    const availability = await storage.getBarberAvailability(barber.id, locationId);
    res.json(availability);
  });

  app.patch("/api/barbers/:id/availability", requireAdmin, async (req, res) => {
    const inputSchema = z.array(z.object({
      dayOfWeek: z.number().int().min(0).max(6),
      startTime: z.string().regex(/^\d{2}:\d{2}$/),
      endTime: z.string().regex(/^\d{2}:\d{2}$/),
      isWorking: z.boolean().optional(),
    }));

    const barberId = parsePositiveInteger(req.params.id);
    if (barberId === null) return res.status(400).json({ message: "Barbeiro inválido." });
    const locationId = Number(res.locals.locationId);
    const barber = await storage.getBarber(barberId, { avatarReferences: true });
    if (!barber || !await isBarberAssignedToLocation(barberId, locationId)) {
      return res.status(404).json({ message: "Barbeiro não encontrado" });
    }

    const parsed = inputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message || "Disponibilidade inválida." });
    }

    const rows = parsed.data.map((row) => {
      const start = parseTimeToMinutes(row.startTime);
      const end = parseTimeToMinutes(row.endTime);
      if (start === null || end === null || end <= start) {
        return null;
      }

      return {
        ...row,
        isWorking: row.isWorking ?? true,
      };
    });

    if (rows.some((row) => row === null)) {
      return res.status(400).json({ message: "Horário inválido." });
    }

    const validRows = rows.filter((row) => row !== null);
    if (hasOverlappingAvailabilityPeriods(validRows)) {
      return res.status(400).json({ message: "Existem períodos de horário sobrepostos no mesmo dia." });
    }

    const availability = await storage.replaceBarberAvailability(barberId, validRows, locationId);
    await recordAuditLog(req, {
      action: "barber_availability.updated",
      entityType: "barber",
      entityId: barberId,
      summary: `Horário do barbeiro atualizado: ${barber.name}`,
      metadata: { rows: availability.length },
    });
    res.json(availability);
  });

  app.get(api.barbers.get.path, async (req, res) => {
    const barberId = parsePositiveInteger(req.params.id);
    if (barberId === null) return res.status(400).json({ message: "Barbeiro inválido." });
    const locationId = Number(res.locals.locationId);
    const barber = await storage.getBarber(barberId);
    if (!barber || !await isBarberAssignedToLocation(barberId, locationId)) {
      return res.status(404).json({ message: "Barbeiro não encontrado" });
    }
    const appSession = getAppSession(req);
    const isAdminSession = appSession.role === "admin" && Boolean(appSession.adminId);
    const isOwnBarber = appSession.role === "barber" && Number(appSession.barberId) === barber.id;
    const includePrivateFields = isAdminSession || isOwnBarber;
    if (!barber.isVisible && !isAdminSession && !isOwnBarber) {
      return res.status(404).json({ message: "Barbeiro não encontrado" });
    }

    const locationServiceIds = await getServiceIdsForLocation(locationId);
    const allowedServices = locationServiceIds === undefined ? null : new Set(locationServiceIds);
    const allServiceIds = await storage.getBarberServiceIds(barber.id);
    const serviceIds = allServiceIds
      .filter((serviceId) => !allowedServices || allowedServices.has(serviceId));
    const [compensationRule] = await storage.getBarberCompensationRules(barber.id);
    res.json(sanitizeBarberForResponse({
      ...attachCompensationRule(barber, compensationRule),
      serviceIds,
      allServicesAllowed: allServiceIds.length === 0,
    }, includePrivateFields, isAdminSession));
  });

  // === SERVICES ===
  app.get(api.services.list.path, async (req, res) => {
    const allServices = await storage.getServicesWithCategories();
    const locationServiceIds = MULTI_LOCATION_CONFIG.enabled
      ? await getServiceIdsForLocation(Number(res.locals.locationId))
      : undefined;
    const allowedServices = locationServiceIds === undefined ? null : new Set(locationServiceIds);
    const services = allServices.filter((service) => !allowedServices || allowedServices.has(service.id));
    const appSession = getAppSession(req);
    const includeHidden = req.query.includeHidden === "true" &&
      Boolean(appSession.adminId || appSession.barberId);

    const visibleServices = includeHidden ? services : services.filter((service) => service.isVisible);
    res.json(visibleServices.map((service) => serializeServiceCatalogueItem(service, includeHidden)));
  });

  // === APPOINTMENTS ===
  app.get("/api/public-booking-window", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(currentPublicBookingWindow());
  });


  function canManageAgendaBlock(req: Request, res: Response, _barberId: number | null, _locationId: number) {
    const session = getAppSession(req);
    if (session.role === "admin" && session.adminId) return true;
    res.status(403).json({ message: "Não autorizado." });
    return false;
  }

  function sendAgendaBlockConflict(res: Response, error: unknown) {
    if (!error || typeof error !== "object") return false;
    const dbError = error as { code?: string; constraint?: string; detail?: string };
    if (dbError.code !== "23P01") return false;
    if (dbError.constraint === "agenda_block_existing_appointments") {
      res.status(409).json({
        code: "AGENDA_BLOCK_HAS_APPOINTMENTS",
        affectedCount: Number(dbError.detail) || 0,
        message: "Existem marcações neste período. Reagende ou cancele essas marcações antes de criar o bloqueio.",
      });
      return true;
    }
    if (dbError.constraint === "agenda_block_overlap") {
      res.status(409).json({ message: "Já existe um bloqueio sobreposto neste período." });
      return true;
    }
    return false;
  }

  app.get("/api/admin/agenda-blocks", requireAuth, async (req, res) => {
    const locationId = Number(res.locals.locationId);
    const session = getAppSession(req);
    const ownBarberId = session.role === "barber" ? Number(session.barberId) : undefined;
    res.setHeader("Cache-Control", "no-store");
    return res.json(await listAgendaBlocks(pool, locationId, ownBarberId));
  });

  app.post("/api/admin/agenda-blocks", requireAuth, async (req, res, next) => {
    const locationId = Number(res.locals.locationId);
    const input = agendaBlockInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: "Indique um período e motivo válidos." });
    if (!canManageAgendaBlock(req, res, input.data.barberId, locationId)) return;
    if (process.env.USE_MEMORY_STORAGE === "true") return res.status(503).json({ message: "Os bloqueios requerem a base de dados." });
    if (res.locals.location?.isActive === false || (input.data.barberId !== null
      && !await isBarberAssignedToLocation(input.data.barberId, locationId))) {
      return res.status(400).json({ message: "Profissional ou localização indisponível." });
    }
    try {
      const block = await createAgendaBlock(pool, locationId, input.data);
      recordAuditLog(req, { action: "agenda_block.created", entityType: "agenda_block",
        entityId: block.id, metadata: { locationId }, summary: "Bloqueio da agenda criado." });
      return res.status(201).json(block);
    } catch (error) {
      if (!sendAgendaBlockConflict(res, error)) return next(error);
    }
  });

  app.patch("/api/admin/agenda-blocks/:id", requireAuth, async (req, res, next) => {
    const id = parsePositiveInteger(req.params.id);
    const locationId = Number(res.locals.locationId);
    const input = z.object({ revision: z.number().int().positive(), block: agendaBlockInput }).strict().safeParse(req.body);
    if (id === null || !input.success) return res.status(400).json({ message: "Bloqueio inválido." });
    if (process.env.USE_MEMORY_STORAGE === "true") return res.status(503).json({ message: "Os bloqueios requerem a base de dados." });
    const existing = await getAgendaBlock(pool, locationId, id);
    if (!existing) return res.status(404).json({ message: "Bloqueio não encontrado." });
    if (!canManageAgendaBlock(req, res, existing.barberId, locationId)
      || !canManageAgendaBlock(req, res, input.data.block.barberId, locationId)) return;
    if (input.data.block.barberId !== null && !await isBarberAssignedToLocation(input.data.block.barberId, locationId)) {
      return res.status(400).json({ message: "Profissional indisponível nesta localização." });
    }
    try {
      const block = await updateAgendaBlock(pool, locationId, id, input.data.revision, input.data.block);
      if (!block) return res.status(409).json({ message: "O bloqueio foi alterado. Atualize a agenda." });
      recordAuditLog(req, { action: "agenda_block.updated", entityType: "agenda_block",
        entityId: block.id, metadata: { locationId }, summary: "Bloqueio da agenda atualizado." });
      return res.json(block);
    } catch (error) {
      if (!sendAgendaBlockConflict(res, error)) return next(error);
    }
  });

  app.delete("/api/admin/agenda-blocks/:id", requireAuth, async (req, res) => {
    const id = parsePositiveInteger(req.params.id);
    const revision = parsePositiveInteger(String(req.query.revision ?? ""));
    if (id === null || revision === null) return res.status(400).json({ message: "Bloqueio inválido." });
    if (process.env.USE_MEMORY_STORAGE === "true") return res.status(503).json({ message: "Os bloqueios requerem a base de dados." });
    const locationId = Number(res.locals.locationId);
    const existing = await getAgendaBlock(pool, locationId, id);
    if (!existing) return res.status(404).json({ message: "Bloqueio não encontrado." });
    if (!canManageAgendaBlock(req, res, existing.barberId, locationId)) return;
    if (!await removeAgendaBlock(pool, locationId, id, revision)) {
      return res.status(409).json({ message: "O bloqueio foi alterado. Atualize a agenda." });
    }
    recordAuditLog(req, { action: "agenda_block.removed", entityType: "agenda_block",
      entityId: id, metadata: { locationId }, summary: "Bloqueio da agenda removido." });
    return res.status(204).end();
  });


  function canManageSpecialHours(req: Request, res: Response, _barberId: number | null, _locationId: number) {
    return canManageAgendaBlock(req, res, _barberId, _locationId);
  }

  function sendSpecialHoursError(res: Response, error: unknown) {
    if (error && typeof error === "object" && (error as { constraint?: string }).constraint === "agenda_special_hours_existing") {
      res.status(409).json({ message: "O novo horário deixa marcações fora do período de atendimento. Resolva essas marcações antes de guardar." });
      return true;
    }
    return false;
  }

  app.get("/api/admin/special-hours", requireAuth, async (req, res) => {
    const locationId = Number(res.locals.locationId);
    if (getAppSession(req).role !== "admin") return res.status(403).json({ message: "Não autorizado." });
    return res.json(await listSpecialHours(pool, locationId));
  });

  app.post("/api/admin/special-hours", requireAuth, async (req, res, next) => {
    const locationId = Number(res.locals.locationId);
    const parsed = specialHoursInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Indique horários válidos e sem sobreposição." });
    if (!canManageSpecialHours(req, res, parsed.data.barberId, locationId)) return;
    if (process.env.USE_MEMORY_STORAGE === "true") return res.status(503).json({ message: "Os horários especiais requerem a base de dados." });
    if (parsed.data.barberId !== null && !await isBarberAssignedToLocation(parsed.data.barberId, locationId)) {
      return res.status(400).json({ message: "Profissional indisponível nesta localização." });
    }
    try {
      const row = await createSpecialHours(pool, locationId, parsed.data);
      if (!row) return res.status(409).json({ message: "Já existe um horário especial nesta data. Edite o horário existente." });
      recordAuditLog(req, { action: "special_hours.created", entityType: "special_hours", entityId: row.id,
        metadata: { locationId }, summary: "Horário especial criado." });
      return res.status(201).json(row);
    } catch (error) {
      if (!sendSpecialHoursError(res, error)) return next(error);
    }
  });

  app.patch("/api/admin/special-hours/:id", requireAuth, async (req, res, next) => {
    const id = parsePositiveInteger(req.params.id);
    const locationId = Number(res.locals.locationId);
    const revision = z.number().int().positive().safeParse(req.body?.revision);
    if (id === null || !revision.success) return res.status(400).json({ message: "Horário inválido." });
    if (process.env.USE_MEMORY_STORAGE === "true") return res.status(503).json({ message: "Os horários especiais requerem a base de dados." });
    const row = await getSpecialHours(pool, locationId, id);
    if (!row) return res.status(404).json({ message: "Horário não encontrado." });
    if (!canManageSpecialHours(req, res, row.barberId, locationId)) return;
    const parsed = req.body?.periods === null ? null : specialHoursInput.safeParse({ date: row.date, barberId: row.barberId, periods: req.body?.periods });
    if (parsed && !parsed.success) return res.status(400).json({ message: "Indique horários válidos e sem sobreposição." });
    try {
      const updated = await changeSpecialHours(pool, locationId, id, revision.data, parsed ? parsed.data.periods : null);
      if (!updated) return res.status(409).json({ message: "O horário foi alterado. Atualize os dados." });
      recordAuditLog(req, { action: parsed ? "special_hours.updated" : "special_hours.removed", entityType: "special_hours",
        entityId: id, metadata: { locationId }, summary: parsed ? "Horário especial atualizado." : "Horário semanal reposto." });
      return res.json(updated);
    } catch (error) {
      if (!sendSpecialHoursError(res, error)) return next(error);
    }
  });

  app.get(api.appointments.list.path, requireAuth, async (req, res) => {
    const filterError = validateAppointmentFilters(req.query);
    if (filterError) return res.status(400).json({ message: filterError });
    const appSession = getAppSession(req);
    const isBarberTeamAgenda = appSession.role === "barber" && req.query.scope === "team";
    const barberId = appSession.role === "barber"
      ? (isBarberTeamAgenda ? undefined : Number(appSession.barberId))
      : (req.query.barberId ? Number(req.query.barberId) : undefined);
    const date = req.query.date as string | undefined;
    // If barberId is 0 (Any), we fetch for all barbers to find combined busy slots
    const effectiveBarberId = barberId === 0 ? undefined : barberId;
    const locationId = Number(res.locals.locationId);
    if (req.query.scope === "busy") {
      if (req.query.barberId === undefined || !effectiveBarberId) {
        return res.status(400).json({
          code: "BARBER_ID_REQUIRED",
          message: "Indique um barbeiro para consultar os horários ocupados.",
        });
      }
      if (!await isBarberAssignedToLocation(effectiveBarberId, locationId)) {
        return res.status(404).json({ message: "Barbeiro não encontrado." });
      }
      const busyAppointments = await storage.getAppointments(effectiveBarberId, date);
      const blockPeriods = await getAgendaBusyPeriods(pool, locationId, [effectiveBarberId],
        date ? getCalendarDateBounds(date, requestLocationTimeZone(res)).start : undefined,
        date ? getCalendarDateBounds(date, requestLocationTimeZone(res)).endExclusive : undefined);
      return res.json([...busyAppointments
        .filter((appointment) => appointment.status === "booked")
        .map((appointment) => ({
          barberId: appointment.barberId,
          startTime: appointment.startTime,
          durationMinutes: appointment.durationMinutes,
          status: "booked" as const,
        })), ...blockPeriods.map((block) => ({ barberId: block.barberId, startTime: block.startTime, durationMinutes: block.duration, status: "booked" as const }))]);
    }
    const appointmentId = typeof req.query.appointmentId === "string" ? Number(req.query.appointmentId) : undefined;
    const startDate = req.query.startDate as string | undefined;
    const endDate = req.query.endDate as string | undefined;
    const requestedAppointment = appointmentId === undefined ? undefined : await storage.getAppointment(appointmentId);
    const appointments = appointmentId !== undefined
      ? (requestedAppointment?.locationId === locationId && (effectiveBarberId === undefined || requestedAppointment.barberId === effectiveBarberId) ? [requestedAppointment] : [])
      : date ? await storage.getAppointments(effectiveBarberId, date, locationId)
      : await storage.getAppointmentsRange(effectiveBarberId, startDate, endDate, locationId);

    if (appSession.role !== "barber") {
      const appointmentsWithExtras = await attachAppointmentExtras(appointments);
      return res.json(appointmentsWithExtras.map((appointment) => ({ ...appointment, canManage: true })));
    }

    const ownBarberId = Number(appSession.barberId);
    const ownAppointments = await attachCommercialAppointmentExtras(
      appointments.filter((appointment) => appointment.barberId === ownBarberId),
    );
    const ownAppointmentsById = new Map(ownAppointments.map((appointment) => [appointment.id, appointment]));
    return res.json(appointments.map((appointment) => {
      const canManage = appointment.barberId === ownBarberId;
      if (canManage) return { ...ownAppointmentsById.get(appointment.id)!, canManage: true };

      return {
        ...appointment,
        customerEmail: null,
        customerPhone: "",
        cancelToken: "",
        paymentMethod: "pending",
        depositRequired: false,
        depositReason: null,
        createdAt: null,
        canManage: false,
      };
    }));
  });

  const sendBookingOutcome = (res: Response, outcome: BookingOutcome) =>
    res.status(outcome.state === "confirmed" ? 201 : outcome.status).json(outcome);

  function recoveryRoute(handler: (req: Request, res: Response) => Promise<unknown>) {
    return async (req: Request, res: Response) => {
      res.set("Cache-Control", "no-store");
      try {
        return await handler(req, res);
      } catch (error) {
        if (error instanceof BookingRecoveryError) {
          return res.status(error.status).json({ code: error.code, message: error.message });
        }
        throw error;
      }
    };
  }

  const requireRecovery = () => {
    if (recoveryMode === "off") {
      throw new BookingRecoveryError(404, "RECOVERY_UNAVAILABLE", "A recuperação de marcações está indisponível.");
    }
  };

  app.get(bookingRecoveryPaths.status, recoveryRoute(async (_req, res) =>
    res.json(await publicBookingPolicy(Number(res.locals.locationId)))));

  app.post(bookingRecoveryPaths.attempt, recoveryRoute(async (req, res) => {
    requireRecovery();
    const selection = bookingSelectionSchema.safeParse(req.body);
    if (!selection.success) return res.status(400).json({ message: "Seleção de marcação inválida." });
    return res.status(201).json(await issueBookingAttempt(Number(res.locals.locationId), selection.data, req.ip ?? req.socket.remoteAddress ?? "unknown"));
  }));

  app.get(bookingRecoveryPaths.result, recoveryRoute(async (req, res) => {
    requireRecovery();
    return res.json(await recoverBooking(Number(res.locals.locationId), bookingAttemptKey(req.header(bookingAttemptHeader))));
  }));

  app.get(bookingRecoveryPaths.maintenance, requireAdmin, recoveryRoute(async (_req, res) => {
    if (recoveryMode === "off" || !await bookingWriteFenceEnabled()) return res.sendStatus(404);
    return res.json(await getBookingMaintenance(Number(res.locals.locationId)));
  }));

  app.put(bookingRecoveryPaths.maintenance, requireAdmin, recoveryRoute(async (req, res) => {
    if (recoveryMode === "off") return res.sendStatus(404);
    if (!req.is("application/json")) return res.sendStatus(415);
    const update = maintenanceUpdateSchema.safeParse(req.body);
    if (!update.success) return res.status(400).json({ message: "Configuração inválida." });
    const actorId = getAppSession(req).adminId!;
    return res.json(await updateBookingMaintenance(Number(res.locals.locationId), actorId, update.data));
  }));

  async function createPublicBooking(req: Request, res: Response, protectedAttempt: boolean) {
    let context: BookingAttemptContext | undefined;
    const reject = async (status: 400 | 403 | 409, body: { message: string; [key: string]: unknown }) => {
      if (!context) return res.status(status).json(body);
      const outcome = await finishBookingAttempt(context, () => ({ state: "rejected", status, message: body.message }));
      return sendBookingOutcome(res, outcome);
    };

    try {
      const locationId = Number(res.locals.locationId);
      // Coerce startTime to Date object if string
      const body = { ...req.body };
      if (typeof body.startTime === 'string') {
          body.startTime = new Date(body.startTime);
      }
      
      const input = api.appointments.create.input.parse(body);
      if (!validBookingChoice(input)) {
        return res.status(400).json({ message: "Confirme a autorização de comunicações." });
      }
      const normalizedCustomerEmail = normalizeEmail(input.customerEmail);
      const normalizedCustomerPhone = normalizeCustomerPhoneForStorage(input.customerPhone);
      if (protectedAttempt) {
        const token = req.header(bookingAttemptHeader);
        const key = bookingAttemptKey(token);
        if (!input.serviceId) {
          return res.status(400).json({ message: "Escolha um serviço válido." });
        }
        const selection = { serviceId: input.serviceId, barberId: input.barberId, startTime: input.startTime.toISOString() };
        const attempt = {
          key, locationId, requestHash: bookingRequestHash(token!, selection, {
            name: input.customerName, phone: normalizedCustomerPhone,
            email: normalizedCustomerEmail || null, whatsappOptIn: input.whatsappOptIn, smsOptIn: input.smsOptIn,
          }),
        };
        const existing = await bindBookingAttempt(attempt, selection);
        if (existing) return sendBookingOutcome(res, existing);
        context = attempt;
      }

      const slotValidationError = getBookingSlotValidationError(
        input.startTime,
        requestLocationTimeZone(res),
      );
      if (slotValidationError) {
        return reject(400, { message: slotValidationError, field: "startTime" });
      }

      if (isBeforeNow(input.startTime)) {
        return reject(400, { message: "Escolha uma data e hora futuras." });
      }
      if (PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED && !isDateWithinPublicBookingWindow(input.startTime, currentPublicBookingWindow(), SHOP_TIME_ZONE)) {
        if (!protectedAttempt) return sendPublicBookingWindowClosed(res);
        return reject(400, { message: "Esta data ainda não está disponível para marcação online." });
      }

      if (!isValidOptionalEmail(input.customerEmail)) {
        return reject(400, { message: emailValidationMessage, field: "customerEmail" });
      }
      const locationServiceIds = await getServiceIdsForLocation(locationId);
      const allowedServiceIds = locationServiceIds === undefined ? null : new Set(locationServiceIds);
      const services = (await storage.getServices()).filter((service) => !allowedServiceIds || allowedServiceIds.has(service.id));
      const requestedService = services.find((service) => service.id === input.serviceId && service.isVisible);
      if (!requestedService) {
        return reject(400, { message: "Serviço indisponível para marcação online." });
      }
      const requestedServiceTerms = resolveEffectiveServiceTerms(locationId, requestedService);
      const serviceDurations = new Map(services.map((service) => [service.id, service.duration]));
      const requestedDuration = requestedServiceTerms.durationMinutes;
      const requestedEndTime = new Date(input.startTime.getTime() + requestedDuration * 60000);
      const dateStr = getShopDateParts(input.startTime).dateKey;
      const barberServiceMap = buildBarberServiceMap(await storage.getAllBarberServices());
      // Check for blacklist
      const isBlacklisted = await storage.isBlacklisted(normalizedCustomerEmail || undefined, normalizedCustomerPhone);
      if (isBlacklisted) {
        return reject(403, { message: "Não é possível realizar a marcação online. Contacte a barbearia." });
      }



      const cancelToken = randomUUID();
      
      // Handle "Any Barber" selection
      let finalBarberId = input.barberId;
      if (finalBarberId === 0) {
        const locationBarberIds = await getBarberIdsForLocation(locationId);
        const allowedBarberIds = locationBarberIds === undefined ? null : new Set(locationBarberIds);
        const barbers = (await storage.getBarbers({ avatarReferences: true })).filter((barber) => !allowedBarberIds || allowedBarberIds.has(barber.id));
        const existingAppointments = await storage.getAppointments(undefined, dateStr);
        
        const visibleBarbers = barbers.filter((barber) =>
          barber.isVisible && barberCanPerformService(barberServiceMap, barber.id, input.serviceId),
        );
        const appointmentCountsByBarber = new Map<number, number>();
        existingAppointments
          .filter((appointment) => appointment.status === "booked" && isOperationalAppointment(appointment))
          .forEach((appointment) => {
            appointmentCountsByBarber.set(
              appointment.barberId,
              (appointmentCountsByBarber.get(appointment.barberId) || 0) + 1,
            );
          });
        const blockedProfessionals = new Set((await getAgendaBusyPeriods(pool, locationId, visibleBarbers.map((barber) => barber.id), input.startTime, requestedEndTime)).map((block) => block.barberId));
        const availableBarbers: typeof visibleBarbers = [];

        for (const barber of visibleBarbers) {
          if (blockedProfessionals.has(barber.id)) continue;
          const workingPeriods = await getBarberWorkingPeriods(barber.id, getShopDateParts(input.startTime).weekday, locationId, getShopDateParts(input.startTime).dateKey);
          const scheduleError = getScheduleValidationError(input.startTime, requestedDuration, workingPeriods);
          if (scheduleError) continue;

          const hasConflict = hasAppointmentConflict(
            existingAppointments,
            barber.id,
            input.startTime,
            requestedEndTime,
            serviceDurations,
          );
          if (!hasConflict) {
            availableBarbers.push(barber);
          }
        }

        if (availableBarbers.length === 0) {
          return reject(409, { message: "Nenhum barbeiro disponível para este horário." });
        }
        const availableBarber = availableBarbers.sort((a, b) => {
          const countDifference =
            (appointmentCountsByBarber.get(a.id) || 0) - (appointmentCountsByBarber.get(b.id) || 0);
          return countDifference || a.id - b.id;
        })[0];
        finalBarberId = availableBarber.id;
      } else {
        const selectedBarber = await storage.getBarber(finalBarberId, { avatarReferences: true });
        const locationBarberIds = await getBarberIdsForLocation(locationId);
        if (!selectedBarber?.isVisible || (locationBarberIds !== undefined && !locationBarberIds.includes(finalBarberId))) {
          return reject(400, { message: "Barbeiro indisponível para marcação online." });
        }
        if (!barberCanPerformService(barberServiceMap, finalBarberId, input.serviceId)) {
          return reject(400, { message: "Este barbeiro não executa o serviço escolhido." });
        }

        const workingPeriods = await getBarberWorkingPeriods(finalBarberId, getShopDateParts(input.startTime).weekday, locationId, getShopDateParts(input.startTime).dateKey);
        const scheduleError = getScheduleValidationError(input.startTime, requestedDuration, workingPeriods);
        if (scheduleError) {
          return reject(400, { message: scheduleError });
        }

        const existingAppointments = await storage.getAppointments(finalBarberId, dateStr);
        if (
          hasAppointmentConflict(
            existingAppointments,
            finalBarberId,
            input.startTime,
            requestedEndTime,
            serviceDurations,
          )
        ) {
          return reject(409, { message: "Este horário já está reservado." });
        }
      }

      const booking: CreateAppointmentStorageRequest = {
        ...(context ? { startTime: input.startTime, customerName: input.customerName, serviceId: input.serviceId } : input),
        locationId,
        barberId: finalBarberId,
        customerPhone: normalizedCustomerPhone,
        customerEmail: normalizedCustomerEmail || null,
        whatsappOptIn: input.whatsappOptIn ?? false,
        bookingConsent: { source: "public_booking", notice: input.notificationChoice ? "actions_v2" : input.smsOptIn === undefined ? "whatsapp_v1" : "booking_v1", sms: input.smsOptIn === true },
        cancelToken,
        durationMinutes: requestedDuration,
        serviceNameSnapshot: requestedServiceTerms.name,
        servicePriceCentsSnapshot: requestedServiceTerms.priceCents,
        manualOutsideHours: false,
        depositRequired: false,
        depositReason: null,
        notificationEventType: appointmentNotificationEventsEnabled ? "appointment_confirmation" : undefined,
        reminderAvailableAt: appointmentRemindersEnabled
          ? getAppointmentReminderAvailableAt(input.startTime, requestLocationTimeZone(res))
          : null,
      };
      if (context) {
        const databaseStorage = storage;
        if (!(databaseStorage instanceof DatabaseStorage)) throw new Error("Booking recovery requires PostgreSQL");
        const [receiptBarber, receiptLocation] = await Promise.all([storage.getBarber(finalBarberId, { avatarReferences: true }), getLocation(locationId, true)]);
        const outcome = await finishBookingAttempt(context, async (tx) => {
          const [appointment] = await databaseStorage.createAppointmentsInTransaction(tx, [booking], "public-recovery");
          await tx.insert(auditLogs).values({
            actorType: "client", action: "appointment.created_online", entityType: "appointment",
            entityId: appointment.id, summary: "Marcação online criada",
            metadata: JSON.stringify({ locationId, barberId: finalBarberId, serviceId: input.serviceId,
              startTime: appointment.startTime, whatsappOptInSource: input.whatsappOptIn ? "public_booking" : null }),
          });
          return { state: "confirmed", receipt: { ...bookingReceipt(appointment), details: {
            serviceName: requestedServiceTerms.name, durationMinutes: requestedDuration, priceCents: requestedServiceTerms.priceCents,
            professionalName: receiptBarber?.name, locationName: receiptLocation?.name, locationAddress: receiptLocation?.address ?? undefined,
            timeZone: requestLocationTimeZone(res),
          } } };
        });
        return sendBookingOutcome(res, outcome);
      }

      const appointment = await storage.createAppointment(booking);
      await recordAuditLog(req, {
        actorType: "client",
        actorId: null,
        actorName: input.customerName,
        action: "appointment.created_online",
        entityType: "appointment",
        entityId: appointment.id,
        summary: `Marcação online criada: ${input.customerName}`,
        metadata: {
          barberId: finalBarberId,
          serviceId: input.serviceId,
          startTime: appointment.startTime,
          whatsappOptInSource: input.whatsappOptIn ? "public_booking" : null,
        },
      });

      const service = services.find(s => s.id === input.serviceId);

      if (!appointmentNotificationEventsEnabled) runNotificationJob("Booking confirmation", async () => {
        const barber = await storage.getBarber(finalBarberId, { avatarReferences: true });

        return sendBookingCreatedNotification({
          customerName: input.customerName,
          customerEmail: normalizedCustomerEmail || null,
          barberName: barber?.name,
          serviceName: resolveAppointmentServiceName(
            appointment,
            new Map(service ? [[service.id, service.name]] : []),
          ),
          startTime: input.startTime,
          cancelToken,
          durationMinutes: appointment.durationMinutes,
          depositRequired: appointment.depositRequired,
          depositReason: appointment.depositReason,
          locationId: appointment.locationId,
        });
      });

      res.status(201).json(appointment);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.issues[0].message,
          field: err.issues[0].path.join('.'),
        });
      }
      if (isAppointmentConflictError(err)) {
        return reject(409, { message: "Este horário já está reservado." });
      }
      if (context && isAppointmentLocationIntegrityError(err)) {
        return reject(409, { message: "A localização ou o barbeiro já não está disponível." });
      }
      if (sendAppointmentLocationIntegrityError(res, err)) return;
      throw err;
    }
  }

  app.post(bookingRecoveryPaths.confirm, recoveryRoute(async (req, res) => {
    requireRecovery();
    return createPublicBooking(req, res, true);
  }));

  app.post(api.appointments.create.path, async (req, res) => {
    if (req.header(bookingAttemptHeader) !== undefined || (recoveryMode !== "off" && await bookingWriteFenceEnabled())) {
      res.set("Cache-Control", "no-store");
      return res.status(428).json({
        code: "BOOKING_ATTEMPT_REQUIRED",
        message: "Atualize a página para confirmar a sua marcação em segurança.",
      });
    }
    return createPublicBooking(req, res, false);
  });

  app.post("/api/appointments/block", requireAdmin, async (req, res) => {
    try {
      const locationId = Number(res.locals.locationId);
      if (MULTI_LOCATION_CONFIG.enabled && res.locals.location?.isActive === false) {
        return res.status(409).json({
          code: appointmentLocationInactiveCode,
          message: "Esta localização não aceita novas marcações.",
        });
      }
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({ message: "Pedido de marcação inválido." });
      }
      const {
        barberId,
        startTime,
        startTimes,
        name,
        phone,
        customerEmail,
        serviceId,
        serviceMode,
        customServiceName,
        customDurationMinutes,
        servicePriceCents,
        isManualBooking,
        allowOutsideHours,
        hasSpecialTerms,
        isAlreadyCompleted,
        paymentMethod: requestedPaymentMethod,
        extras,
        isRecurring,
        recurringWeeks,
        recurringMonths,
      } = req.body;
      if (isManualBooking !== true && process.env.USE_MEMORY_STORAGE !== "true") {
        return res.status(409).json({ message: "Utilize a opção de bloqueios da agenda para registar uma ausência." });
      }
      if (
        (isManualBooking !== undefined && typeof isManualBooking !== "boolean") ||
        (allowOutsideHours !== undefined && typeof allowOutsideHours !== "boolean") ||
        (hasSpecialTerms !== undefined && typeof hasSpecialTerms !== "boolean") ||
        (isAlreadyCompleted !== undefined && typeof isAlreadyCompleted !== "boolean") ||
        (extras !== undefined && !Array.isArray(extras)) ||
        Object.prototype.hasOwnProperty.call(req.body, "extraIds") ||
        (isRecurring !== undefined && typeof isRecurring !== "boolean") ||
        (startTimes !== undefined && (!Array.isArray(startTimes) || startTimes.length === 0 || startTimes.length > 500)) ||
        (isRecurring && startTimes !== undefined) ||
        (serviceMode !== undefined && serviceMode !== "existing" && serviceMode !== "custom")
      ) {
        return res.status(400).json({ message: "Pedido de marcação inválido." });
      }
      const shouldCreateAsCompleted = isAlreadyCompleted === true;
      if (requestedPaymentMethod !== undefined && !isKnownAppointmentPaymentMethod(requestedPaymentMethod)) {
        return res.status(400).json({ message: "Método de pagamento inválido." });
      }
      if (shouldCreateAsCompleted && (!isManualBooking || isRecurring)) {
        return res.status(400).json({
          message: "A conclusão direta só está disponível para uma marcação manual não recorrente.",
        });
      }
      if (shouldCreateAsCompleted) {
        const paymentError = getCompletedAppointmentPaymentMethodError(requestedPaymentMethod);
        if (paymentError) return res.status(400).json({ message: paymentError });
      } else if (requestedPaymentMethod !== undefined && requestedPaymentMethod !== "pending") {
        return res.status(400).json({
          message: "O meio de pagamento só pode ser indicado ao concluir a marcação.",
        });
      }

      const barberIdNumber = Number(barberId);
      const selectedBarber = Number.isInteger(barberIdNumber) && barberIdNumber > 0
        ? await storage.getBarber(barberIdNumber, { avatarReferences: true })
        : undefined;
      const locationBarberIds = await getBarberIdsForLocation(locationId);
      if (!selectedBarber || (locationBarberIds !== undefined && !locationBarberIds.includes(barberIdNumber))) {
        return res.status(400).json({ message: "Barbeiro inválido." });
      }
      if (selectedBarber.isVisible === false) {
        return res.status(400).json({ message: "Barbeiro indisponível para novas marcações." });
      }

      const rawRequestedStarts: unknown[] = startTimes === undefined ? [startTime] : startTimes;
      if (rawRequestedStarts.some((value) => typeof value !== "string" || !value.trim())) {
        return res.status(400).json({ message: "Data ou hora inválida." });
      }
      const requestedStarts = rawRequestedStarts.map((value) => new Date(value as string));
      if (requestedStarts.some((value: Date) => Number.isNaN(value.getTime()))) {
        return res.status(400).json({ message: "Data ou hora inválida." });
      }
      const start = requestedStarts[0];

      if (isManualBooking) {
        const locationTimeZone = requestLocationTimeZone(res);
        const slotValidationError = requestedStarts
          .map((value) => getBookingSlotValidationError(value, locationTimeZone))
          .find((message): message is string => Boolean(message));
        if (slotValidationError) {
          return res.status(400).json({ message: slotValidationError, field: "startTime" });
        }
      }

      const serviceIdNumber = serviceId === null || serviceId === undefined || serviceId === ""
        ? null
        : Number(serviceId);
      const isCustomService = serviceMode === "custom";
      const hasManualPrice = servicePriceCents !== undefined;
      const hasCustomName = Object.prototype.hasOwnProperty.call(req.body, "customServiceName");
      const hasCustomDuration = Object.prototype.hasOwnProperty.call(req.body, "customDurationMinutes");
      const usesSpecialTerms = Boolean(isManualBooking && hasSpecialTerms);
      if (serviceIdNumber !== null && (!Number.isInteger(serviceIdNumber) || serviceIdNumber <= 0)) {
        return res.status(400).json({ message: "Serviço inválido." });
      }
      if (isCustomService && serviceIdNumber !== null) {
        return res.status(400).json({ message: "Um serviço personalizado não pode referenciar o catálogo." });
      }
      if (isManualBooking && serviceIdNumber === null && !isCustomService) {
        return res.status(400).json({ message: "Selecione um serviço para a marcação manual." });
      }
      if (!isManualBooking && (serviceIdNumber !== null || isCustomService || hasManualPrice)) {
        return res.status(400).json({ message: "Uma ausência não pode ter um serviço associado." });
      }
      if (hasSpecialTerms && !isManualBooking) {
        return res.status(400).json({ message: "As condições especiais só estão disponíveis para marcações manuais." });
      }
      if (!usesSpecialTerms && (isCustomService || hasManualPrice || hasCustomName || hasCustomDuration)) {
        return res.status(400).json({ message: "Ative as condições especiais para personalizar o serviço ou o preço desta marcação." });
      }
      if (usesSpecialTerms && !isCustomService && !hasManualPrice) {
        return res.status(400).json({ message: "Indique o preço específico desta marcação." });
      }

      const normalizedName = typeof name === "string" ? name.trim() : "";
      if (isManualBooking && !normalizedName) {
        return res.status(400).json({ message: "Indique o nome do cliente." });
      }
      if (normalizedName.length > 80) {
        return res.status(400).json({ message: "O nome não pode ter mais de 80 caracteres." });
      }
      if (isManualBooking && String(phone || "").trim() && !normalizeSupportedPhone(phone)) {
        return res.status(400).json({ message: supportedPhoneValidationMessage });
      }
      if (
        isManualBooking &&
        customerEmail !== undefined &&
        customerEmail !== null &&
        typeof customerEmail !== "string"
      ) {
        return res.status(400).json({ message: emailValidationMessage, field: "customerEmail" });
      }
      if (
        isManualBooking &&
        (normalizeEmail(customerEmail).length > 120 || !isValidOptionalEmail(customerEmail))
      ) {
        return res.status(400).json({ message: emailValidationMessage, field: "customerEmail" });
      }
      if (!isManualBooking && customerEmail !== undefined && normalizeEmail(customerEmail)) {
        return res.status(400).json({ message: "Uma ausência não pode ter um email de cliente associado." });
      }
      if (isRecurring && !isManualBooking) {
        return res.status(400).json({ message: "A repetição só está disponível para marcações manuais." });
      }
      const requestedExtras: AppointmentExtraInput[] = extras ?? [];
      if (!isManualBooking && requestedExtras.length > 0) {
        return res.status(400).json({
          code: appointmentExtraIdsInvalidCode,
          message: "Os Extras só estão disponíveis para marcações manuais.",
        });
      }
      if (isRecurring && requestedExtras.length > 0) {
        return res.status(400).json({
          code: appointmentExtrasNotAllowedForRecurringCode,
          message: "As marcações recorrentes não suportam Extras.",
        });
      }
      if (isRecurring && (isCustomService || hasManualPrice || hasSpecialTerms)) {
        return res.status(400).json({ message: "Condições especiais não podem ser recorrentes." });
      }
      if (allowOutsideHours && !isManualBooking) {
        return res.status(400).json({ message: "A exceção de horário só está disponível para marcações manuais." });
      }

      const normalizedCustomerPhone = isManualBooking
        ? normalizeSupportedPhone(phone)
        : normalizeCustomerPhoneForStorage(phone);
      const normalizedCustomerEmail = isManualBooking ? normalizeEmail(customerEmail) : "";
      const action = req.body.notificationChoice;
      if (action !== undefined && (!isManualBooking || !["notify", "silent"].includes(action)
        || ["communicationOptIn", "whatsappOptIn", "smsOptIn"].some(field => field in req.body))) {
        return res.status(400).json({ message: "Escolha uma opção de comunicação válida." });
      }
      const actor = isManualBooking ? manualActor(await getAuditActor(req)) : undefined;
      if (isManualBooking && !actor) return res.sendStatus(403);
      const choice = action === undefined ? req.body.communicationOptIn : action === "notify";
      if ((choice !== undefined && typeof choice !== "boolean") || (choice && (!isManualBooking || !normalizedCustomerPhone))) {
        return res.status(400).json({ message: "Verifique o telemóvel e a autorização de comunicações." });
      }
      const manualWhatsappOptIn = choice === true;
      const manualWhatsappOptInAt = manualWhatsappOptIn ? new Date() : null;
      const appointments: Array<Parameters<typeof storage.createAppointment>[0]> = [];
      const conflicts = [];
      const locationServiceIds = await getServiceIdsForLocation(locationId);
      const allowedServiceIds = locationServiceIds === undefined ? null : new Set(locationServiceIds);
      const services = (await storage.getServices()).filter((service) => !allowedServiceIds || allowedServiceIds.has(service.id));
      const serviceDurations = new Map(services.map((service) => [service.id, service.duration]));
      const selectedService = serviceIdNumber === null
        ? undefined
        : services.find((service) => service.id === serviceIdNumber);
      if (serviceIdNumber !== null && !selectedService) {
        return res.status(400).json({ message: "Serviço não encontrado." });
      }
      if (isManualBooking && selectedService?.isVisible === false) {
        return res.status(400).json({ message: "Serviço indisponível para novas marcações." });
      }
      const customName = typeof customServiceName === "string" ? customServiceName.trim() : "";
      const customDuration = parseCustomAppointmentDuration(customDurationMinutes);
      const parsedManualPrice = parseAppointmentPriceCents(servicePriceCents);
      if (isCustomService) {
        if (!customName || customName.length > MAX_APPOINTMENT_SERVICE_NAME_LENGTH) {
          return res.status(400).json({ message: "O nome do serviço personalizado deve ter entre 1 e 100 caracteres." });
        }
        if (customDuration === null) {
          return res.status(400).json({ message: "A duração do serviço personalizado deve ser um número inteiro entre 1 e 720 minutos." });
        }
        if (parsedManualPrice === null) {
          return res.status(400).json({ message: "O preço do serviço personalizado é inválido." });
        }
      } else if (hasManualPrice && parsedManualPrice === null) {
        return res.status(400).json({ message: "O preço desta marcação é inválido." });
      }
      const selectedServiceTerms = selectedService
        ? resolveEffectiveServiceTerms(locationId, selectedService)
        : null;
      const duration = isCustomService
        ? customDuration!
        : selectedServiceTerms?.durationMinutes ?? DEFAULT_APPOINTMENT_DURATION_MINUTES;
      const serviceNameSnapshot = isManualBooking
        ? isCustomService ? customName : selectedServiceTerms?.name ?? null
        : null;
      const servicePriceCentsSnapshot = isManualBooking
        ? isCustomService ? parsedManualPrice : hasManualPrice ? parsedManualPrice : selectedServiceTerms?.priceCents ?? null
        : null;
      if (isManualBooking && serviceIdNumber) {
        const barberServiceMap = buildBarberServiceMap(await storage.getAllBarberServices());
        if (!barberCanPerformService(barberServiceMap, barberIdNumber, serviceIdNumber)) {
          return res.status(400).json({ message: "Este barbeiro não executa o serviço escolhido." });
        }
      }
      // Determine how many occurrences
      const recurringWeeksNumber = Number(recurringWeeks);
      const recurringMonthsNumber = Number(recurringMonths);
      if (
        isRecurring &&
        (!Number.isFinite(recurringWeeksNumber) ||
          !Number.isInteger(recurringWeeksNumber) ||
          recurringWeeksNumber <= 0 ||
          recurringWeeksNumber > 52 ||
          !Number.isFinite(recurringMonthsNumber) ||
          !Number.isInteger(recurringMonthsNumber) ||
          recurringMonthsNumber <= 0 ||
          recurringMonthsNumber > 24)
      ) {
        return res.status(400).json({ message: "Repetição inválida." });
      }
      if (isRecurring && isBeforeShopToday(start)) {
        return res.status(400).json({ message: "A recorrência deve começar hoje ou numa data futura." });
      }
      if (isRecurring && isBeforeNow(start)) {
        return res.status(400).json({ message: "A recorrência deve começar numa data e hora futuras." });
      }
      if (!isRecurring && !isManualBooking && requestedStarts.some((value: Date) => isBeforeNow(value))) {
        return res.status(400).json({ message: "Escolha uma data e hora futuras." });
      }

      const occurrences = (isRecurring && recurringWeeks && recurringMonths)
        ? Math.max(1, Math.floor((recurringMonthsNumber * 4.33) / recurringWeeksNumber))
        : requestedStarts.length;
      const occurrenceStarts = isRecurring
        ? Array.from({ length: occurrences }, (_, index) => addWeeksPreservingShopTime(start, index * recurringWeeksNumber))
        : requestedStarts;
      const requestTimestamp = Date.now();
      const workingPeriodsByDate = new Map<string, MinutePeriod[]>();
      const existingAppointmentsByDate = new Map<string, Appointment[]>();
      const outsideHoursByOccurrence: boolean[] = [];

      for (let occurrenceIndex = 0; occurrenceIndex < occurrenceStarts.length; occurrenceIndex += 1) {
        const currentStart = occurrenceStarts[occurrenceIndex];
        const currentEnd = new Date(currentStart.getTime() + duration * 60000);
        const hasEndedManualBooking = Boolean(
          isManualBooking && !isRecurring && currentEnd.getTime() <= requestTimestamp,
        );
        if (shouldCreateAsCompleted) {
          const timingError = getAppointmentStatusTimingError({
            barberId: barberIdNumber,
            serviceId: serviceIdNumber,
            startTime: currentStart,
            durationMinutes: duration,
            serviceNameSnapshot,
            servicePriceCentsSnapshot,
          }, "completed", serviceDurations, new Date(requestTimestamp));
          if (timingError) return res.status(400).json({ message: timingError });
        }
        const shopDateParts = getShopDateParts(currentStart);
        let workingPeriods = workingPeriodsByDate.get(shopDateParts.dateKey);
        if (!workingPeriods) {
          workingPeriods = await getBarberWorkingPeriods(barberIdNumber, shopDateParts.weekday, locationId, shopDateParts.dateKey);
          workingPeriodsByDate.set(shopDateParts.dateKey, workingPeriods);
        }
        if (crossesShopCalendarDay(currentStart, duration)) {
          return res.status(400).json({
            message: `A marcação não pode atravessar a meia-noite (${formatShopDateTime(currentStart)}, ${duration} min).`,
          });
        }
        const scheduleError = getScheduleValidationError(currentStart, duration, workingPeriods);
        const isActuallyOutsideHours = Boolean(scheduleError);
        outsideHoursByOccurrence.push(isActuallyOutsideHours);
        if (isActuallyOutsideHours && !(isManualBooking && allowOutsideHours)) {
          return res.status(400).json({
            message: `${scheduleError} (${formatShopDateTime(currentStart)}, ${duration} min).`,
          });
        }
        let existingAppointments = existingAppointmentsByDate.get(shopDateParts.dateKey);
        if (!existingAppointments) {
          existingAppointments = await storage.getAppointments(barberIdNumber, shopDateParts.dateKey);
          existingAppointmentsByDate.set(shopDateParts.dateKey, existingAppointments);
        }

        if (!isManualBooking) {
          const affectedAppointments = getOverlappingBookedAppointments(
            existingAppointments,
            barberIdNumber,
            currentStart,
            currentEnd,
            serviceDurations,
          );
          if (affectedAppointments.length > 0) {
            return res.status(409).json({
              code: "ABSENCE_HAS_EXISTING_APPOINTMENTS",
              message: "Este barbeiro já tem marcações ou bloqueios neste período. Reatribua, cancele ou remova esses registos antes de criar a ausência.",
              affectedAppointments: affectedAppointments.map((appointment) => ({
                id: appointment.id,
                barberId: appointment.barberId,
                serviceId: appointment.serviceId,
                startTime: appointment.startTime,
                durationMinutes: appointment.durationMinutes,
                status: appointment.status,
                customerName: appointment.customerName,
                customerPhone: appointment.customerPhone,
                customerEmail: appointment.customerEmail,
              })),
            });
          }
        }

        if (
          hasAppointmentConflict(
            [...existingAppointments, ...appointments],
            barberIdNumber,
            currentStart,
            currentEnd,
            serviceDurations,
            undefined,
            hasEndedManualBooking
              ? historicalAppointmentConflictStatuses
              : activeAppointmentConflictStatuses,
          )
        ) {
          conflicts.push(formatShopDateTime(currentStart));
          continue;
        }

        appointments.push({
          locationId,
          barberId: barberIdNumber,
          serviceId: serviceIdNumber,
          startTime: currentStart,
          customerName: isManualBooking ? normalizedName : (occurrences > 1 ? `RECORRENTE: ${normalizedName}` : (normalizedName || "BLOQUEIO MANUAL")),
          customerPhone: isManualBooking ? normalizedCustomerPhone : "",
          customerEmail: normalizedCustomerEmail || null,
          bookingConsent: isManualBooking ? {
            source: "admin_manual", actor, notice: action ? "actions_v2" : choice === undefined ? "whatsapp_v1" : "booking_v1", sms: choice === true,
          } : undefined,
          whatsappOptIn: manualWhatsappOptIn,
          whatsappOptInAt: manualWhatsappOptInAt,
          durationMinutes: duration,
          serviceNameSnapshot,
          servicePriceCentsSnapshot,
          manualOutsideHours: Boolean(isManualBooking && outsideHoursByOccurrence[occurrenceIndex]),
          status: shouldCreateAsCompleted ? "completed" : "booked",
          paymentMethod: shouldCreateAsCompleted ? requestedPaymentMethod : "pending",
          cancelToken: randomUUID(),
          depositRequired: false,
          depositReason: null,
          notificationEventType: appointmentNotificationEventsEnabled && isManualBooking && !hasEndedManualBooking && (!isRecurring || occurrences === 1)
            ? "appointment_confirmation"
            : undefined,
          reminderAvailableAt: appointmentRemindersEnabled && isManualBooking && !hasEndedManualBooking
            ? getAppointmentReminderAvailableAt(currentStart, requestLocationTimeZone(res))
            : null,
          extras: isManualBooking && !isRecurring ? requestedExtras : undefined,
        });
      }

      if (conflicts.length > 0 && occurrenceStarts.length > 1) {
        return res.status(400).json({ 
          message: "Conflitos detetados em algumas datas", 
          conflicts 
        });
      } else if (conflicts.length > 0) {
        return res.status(409).json({ message: "Horário indisponível para este barbeiro." });
      }

      const shouldCreateSeries = Boolean(
        appointmentNotificationEventsEnabled && isManualBooking && isRecurring && appointments.length > 1,
      );
      let createdAppointments: Appointment[];
      let recurringSeriesId: string | null = null;
      let recurringNotificationEventId: number | null = null;
      if (shouldCreateSeries) {
        const selectedLocation = await getLocation(locationId, true);
        if (!selectedLocation || !selectedService) {
          return res.status(400).json({ message: "Localização ou serviço inválido para a recorrência." });
        }
        recurringSeriesId = randomUUID();
        const recurringResult = await storage.createRecurringAppointmentSeries({
          series: {
            id: recurringSeriesId,
            locationId,
            barberId: barberIdNumber,
            serviceId: selectedService.id,
            customerName: normalizedName,
            customerEmail: normalizedCustomerEmail || null,
            customerPhone: normalizedCustomerPhone,
            whatsappOptIn: manualWhatsappOptIn,
            whatsappOptInAt: manualWhatsappOptInAt,
            intervalWeeks: recurringWeeksNumber,
            durationMonths: recurringMonthsNumber,
            occurrenceCount: appointments.length,
            firstStartTime: occurrenceStarts[0],
          },
          appointments: appointments.map((appointment) => ({ ...appointment, notificationEventType: undefined })),
          notificationSnapshot: {
            schemaVersion: 1,
            customerName: normalizedName,
            customerEmail: normalizedCustomerEmail || null,
            customerPhone: normalizedCustomerPhone,
            whatsappOptIn: manualWhatsappOptIn,
            location: {
              id: selectedLocation.id,
              name: selectedLocation.name,
              address: selectedLocation.address,
              timezone: selectedLocation.timezone,
            },
            service: { id: selectedService.id, name: selectedService.name },
            barber: { id: selectedBarber.id, name: selectedBarber.name },
            recurrence: {
              intervalWeeks: recurringWeeksNumber,
              durationMonths: recurringMonthsNumber,
              occurrenceCount: appointments.length,
            },
          },
        });
        createdAppointments = recurringResult.appointments;
        recurringNotificationEventId = recurringResult.notificationEvent.id;
      } else {
        createdAppointments = await storage.createAppointments(appointments);
      }

      await recordAuditLog(req, {
        action: isManualBooking ? "appointment.created_manual" : "appointment.absence_created",
        entityType: "appointment",
        entityId: createdAppointments[0]?.id ?? null,
        summary: isManualBooking
          ? `${createdAppointments.length} marcação manual criada`
          : `${createdAppointments.length} ausência criada`,
        metadata: {
          count: createdAppointments.length,
          barberId: barberIdNumber,
          serviceId: serviceIdNumber,
          recurring: Boolean(isRecurring),
          createdStatus: shouldCreateAsCompleted ? "completed" : "booked",
          paymentMethod: shouldCreateAsCompleted ? requestedPaymentMethod : "pending",
          extraIds: requestedExtras.map((extra) => extra.extraId),
          seriesId: recurringSeriesId,
          whatsappOptInSource: manualWhatsappOptIn ? "admin_manual" : null,
        },
      });

      if (!appointmentNotificationEventsEnabled && isManualBooking && normalizedCustomerEmail) {
        const appointmentsToNotify = isRecurring
          ? createdAppointments.slice(0, 1)
          : createdAppointments;
        for (const appointment of appointmentsToNotify) {
          if (appointment.status !== "booked") continue;
          runNotificationJob("Manual booking confirmation", () => sendBookingCreatedNotification({
            customerName: appointment.customerName,
            customerEmail: appointment.customerEmail,
            barberName: selectedBarber.name,
            serviceName: isRecurring && selectedService
              ? `${selectedService.name} (marcação recorrente)`
              : resolveAppointmentServiceName(
                  appointment,
                  new Map(selectedService ? [[selectedService.id, selectedService.name]] : []),
                ),
            startTime: new Date(appointment.startTime),
            cancelToken: appointment.cancelToken,
            durationMinutes: appointment.durationMinutes,
            depositRequired: appointment.depositRequired,
            depositReason: appointment.depositReason,
            locationId: appointment.locationId,
          }));
        }
      }

      const appointmentsWithExtras = await attachAppointmentExtras(createdAppointments);
      res.status(201).json({
        message: `${appointments.length} marcações criadas.`,
        appointments: appointmentsWithExtras,
        ...(recurringSeriesId ? { seriesId: recurringSeriesId } : {}),
        ...(recurringNotificationEventId ? { notificationEventId: recurringNotificationEventId } : {}),
      });
    } catch (error) {
      if (isAppointmentConflictError(error)) {
        return res.status(409).json({ message: "Horário indisponível para este barbeiro." });
      }
      if (sendAppointmentExtrasError(res, error)) return;
      if (sendAppointmentLocationIntegrityError(res, error)) return;
      console.error("Block error:", error);
      res.status(500).json({ message: "Erro ao bloquear horário" });
    }
  });

  app.get(appointmentCommunicationAlertsRoute, requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!appointmentNotificationEventsEnabled) return res.json(null);

    const session = getAppSession(req);
    const barberId = session.role === "barber" ? Number(session.barberId) : undefined;
    const alerts = await storage.getAppointmentCommunicationAlerts(Number(res.locals.locationId), new Date(), sessionSecret, barberId);
    return res.json(alerts);
  });

  async function getScopedCommunicationAppointment(req: Request, res: Response) {
    res.setHeader("Cache-Control", "no-store");
    const id = parsePositiveInteger(req.params.id);
    if (id === null) {
      res.status(400).json({ message: "Identificador de marcação inválido." });
      return null;
    }
    const appointment = await storage.getAppointment(id);
    const session = getAppSession(req);
    if (!appointment || appointment.locationId !== Number(res.locals.locationId)
      || (session.role === "barber" && appointment.barberId !== Number(session.barberId))) {
      res.status(404).json({ message: "Marcação não encontrada." });
      return null;
    }
    return appointment;
  }

  async function getManualWhatsAppDrafts(appointment: Appointment, events: Awaited<ReturnType<typeof storage.getAppointmentNotificationEvents>>) {
    const failures = currentFailedWhatsApp(appointment, events, new Date());
    if (!failures.length) return [];
    const [barber, shop] = await Promise.all([
      storage.getBarber(appointment.barberId, { avatarReferences: true }),
      getLocation(appointment.locationId, true),
    ]);
    if (!barber || !shop) return [];
    return failures.map(({ event, summary }) =>
      buildManualWhatsAppDraft(appointment, event.id, summary.kind, shop, barber.name, sessionSecret));
  }

  app.get(notificationOperationsRoute, requireAuth, async (req, res) => {
    const appointment = await getScopedCommunicationAppointment(req, res);
    if (!appointment) return;
    const policy = beautyNotificationSimulation?.policy ?? getNotificationPreferencePolicy();
    const [events, preference] = await Promise.all([
      req.query.view === "preferences" || process.env.USE_MEMORY_STORAGE === "true" ? [] : readNotificationTimeline(pool, appointment),
      notificationPreference(pool, appointment, process.env.USE_MEMORY_STORAGE === "true" ? undefined : policy),
    ]);
    return res.json({ events, preference });
  });

  app.put(notificationPreferenceRoute, requireAuth, async (req, res) => {
    const appointment = await getScopedCommunicationAppointment(req, res);
    if (!appointment) return;
    const actor = await getAuditActor(req);
    if ((actor.actorType !== "admin" && actor.actorType !== "barber") || !actor.actorId) return res.sendStatus(403);
    const input = notificationPreferenceInput.safeParse(req.body);
    if (!req.is("application/json") || !input.success) return res.sendStatus(400);
    const policy = beautyNotificationSimulation?.policy ?? getNotificationPreferencePolicy();
    if (!policy || !(await notificationPreference(pool, appointment, policy)).version) return res.sendStatus(409);
    if (!await changeNotificationPreference(pool, appointment, policy, input.data, { type: actor.actorType, id: actor.actorId })) return res.sendStatus(409);
    return res.sendStatus(204);
  });

  app.get(appointmentCommunicationRoute, requireAuth, async (req, res) => {
    const appointment = await getScopedCommunicationAppointment(req, res);
    if (!appointment) return;
    if (!appointmentNotificationEventsEnabled) return res.json(null);

    const [events, logs, timeline] = await Promise.all([
      storage.getAppointmentNotificationEvents(appointment.id).then(events => withSmsStatuses(pool, events, [appointment.id]))
        .then(events => withAppointmentResendStatuses(pool, events)),
      storage.getManualWhatsAppAudit(appointment.id),
      process.env.USE_MEMORY_STORAGE === "true" ? [] : readNotificationTimeline(pool, appointment),
    ]);
    const now = new Date();
    const history = getManualWhatsAppHistory(logs, events, appointment.locationId);
    const contacted = new Set(history.filter(({ action }) => action === "contacted").map(({ eventId }) => eventId));
    const reminderTimeZone = appointmentRemindersEnabled && appointmentNotificationWorkerEnabled && areWhatsappNotificationsEnabled()
      ? requestLocationTimeZone(res) : undefined;
    const details = getAppointmentCommunicationDetails(appointment, events, now, history, reminderTimeZone);
    const seriesHistory = timeline.filter(item => item.type === "appointment_recurring_confirmation");
    if (seriesHistory.length) details.seriesHistory = seriesHistory;
    const activityByEvent = new Map(timeline.map(({ eventId, activity }) => [eventId, activity]));
    for (const item of [...details.current, ...details.history]) {
      if (item.eventId) item.steps = activityByEvent.get(item.eventId);
    }
    const drafts = (await getManualWhatsAppDrafts(appointment, events)).map(({ draft }) => draft);
    const contacts = contactableNotifications(appointment, events, now)
      .filter(({ event }) => !contacted.has(event.id))
      .map(({ event, summary }) => communicationContact(appointment, event.id, summary.kind, sessionSecret));
    if (contacts.length) details.contacts = contacts;
    if (drafts.length || history.length) details.manualWhatsApp = { drafts, history };
    return res.json(details);
  });

  const manualWhatsAppInput = z.object({
    eventId: z.number().int().positive(),
    snapshot: z.string().regex(/^[a-f0-9]{64}$/),
    action: z.enum(["open", "copy", "contacted"]),
    method: z.enum(["whatsapp", "phone", "email", "in_person", "other"]).optional(),
  }).strict().refine(({ action, method }) => !method || action === "contacted");

  app.post(appointmentManualWhatsAppRoute, requireAuth, async (req, res) => {
    const appointment = await getScopedCommunicationAppointment(req, res);
    if (!appointment) return;
    if (!appointmentNotificationEventsEnabled) return res.sendStatus(404);
    const input = manualWhatsAppInput.safeParse(req.body);
    if (!req.is("application/json") || !input.success) {
      return res.status(400).json({ message: "Pedido de contacto inválido." });
    }

    const { eventId, snapshot, action } = input.data;
    const stale = () => res.status(409).json({ message: "A marcação ou a comunicação foi atualizada. Reveja a informação atual." });
    const events = await withAppointmentResendStatuses(pool,
      await withSmsStatuses(pool, await storage.getAppointmentNotificationEvents(appointment.id), [appointment.id]));
    const validated = action === "contacted" ? null : (await getManualWhatsAppDrafts(appointment, events))
      .find(({ draft }) => draft.eventId === eventId && draft.snapshot === snapshot);
    if (action === "contacted") {
      const contact = contactableNotifications(appointment, events, new Date()).find(({ event }) => event.id === eventId);
      if (!contact) return stale();
      if (communicationContact(appointment, eventId, contact.summary.kind, sessionSecret).snapshot !== snapshot
        && !(await getManualWhatsAppDrafts(appointment, events)).some(({ draft }) => draft.eventId === eventId && draft.snapshot === snapshot)) return stale();
    } else if (!validated) return stale();
    if (action === "copy" && validated) {
      const current = await storage.getAppointment(appointment.id);
      if (!current || !isSameManualWhatsAppAppointment(current, appointment) || current.startTime.getTime() <= Date.now()) return stale();
      return res.json({ message: validated.draft.message });
    }
    if (action === "open" && validated?.draft.unavailable) {
      return res.status(422).json({ message: "O contacto por WhatsApp não está disponível. Pode copiar a mensagem e usar outro canal." });
    }

    const auditAction = action === "open" ? "opened" : "contacted";
    const actor = await getAuditActor(req);
    const recorded = await storage.recordManualWhatsAppAudit(appointment, eventId, {
      ...actor,
      action: manualWhatsAppAuditActions[auditAction],
      entityType: "appointment",
      entityId: appointment.id,
      summary: action === "open" ? "Abertura manual do WhatsApp iniciada" : manualContactAuditSummary(input.data.method),
      metadata: manualWhatsAppAuditScope(eventId, appointment.locationId),
    });
    if (!recorded) return stale();
    if (action === "contacted") return res.json({ recorded: true });

    if (!validated) return stale();
    const url = `https://wa.me/${validated.number}?text=${encodeURIComponent(validated.draft.message)}`;
    return res.json({ url });
  });

  app.get("/api/appointments/public", async (req, res) => {
    const locationId = Number(res.locals.locationId);
    const filterError = validateAppointmentFilters(req.query);
    if (filterError) return res.status(400).json({ message: filterError });
    const barberId = req.query.barberId ? Number(req.query.barberId) : undefined;
    const date = req.query.date as string | undefined;
    const startDate = req.query.startDate as string | undefined;
    let endDate = req.query.endDate as string | undefined;
    const bookingWindow = currentPublicBookingWindow();
    if ((date && date > bookingWindow.maxDate) || (startDate && startDate > bookingWindow.maxDate)) {
      return res.json([]);
    }
    if (endDate && endDate > bookingWindow.maxDate) {
      endDate = bookingWindow.maxDate;
    }
    const effectiveBarberId = barberId === 0 ? undefined : barberId;
    const appointments = await storage.getBookedAppointmentOccupancy(
      effectiveBarberId, date ?? startDate, date ?? endDate,
    );
    const locationBarberIds = await getBarberIdsForLocation(locationId);
    const allowedBarberIds = locationBarberIds === undefined ? null : new Set(locationBarberIds);
    const visibleBarberIds = new Set(
      (await storage.getBarbers({ avatarReferences: true }))
        .filter((barber) => barber.isVisible && (!allowedBarberIds || allowedBarberIds.has(barber.id)))
        .map((barber) => barber.id),
    );
    const serviceDurations = new Map(
      (await storage.getServices()).map((service) => [service.id, service.duration]),
    );
    const publicAppointments = appointments
      .filter((app) => app.status === "booked" && visibleBarberIds.has(app.barberId))
      .map((app) => ({
        id: app.id,
        startTime: app.startTime,
        barberId: app.barberId,
        serviceId: app.locationId === locationId ? app.serviceId : null,
        duration: getEffectiveAppointmentDurationMinutes(app, serviceDurations),
      }));
    const busyBlocks = await getAgendaBusyPeriods(pool, locationId,
      Array.from(visibleBarberIds).filter((id) => !effectiveBarberId || id === effectiveBarberId),
      (date || startDate) ? getCalendarDateBounds(date || startDate!, requestLocationTimeZone(res)).start : undefined,
      (date || endDate) ? getCalendarDateBounds(date || endDate!, requestLocationTimeZone(res)).endExclusive : undefined);
    res.json([...publicAppointments, ...busyBlocks]);
  });
  
  app.patch("/api/appointments/:id", requireAdmin, async (req, res) => {
    try {
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({ message: "Pedido de marcação inválido." });
      }
      const {
        startTime,
        barberId,
        status,
        serviceMode,
        customServiceName,
        customDurationMinutes,
        servicePriceCents,
        allowOutsideHours,
        paymentMethod: requestedPaymentMethod,
        extras,
      } = req.body;
      const hasStartTimePatch = Object.prototype.hasOwnProperty.call(req.body, "startTime");
      const hasBarberPatch = Object.prototype.hasOwnProperty.call(req.body, "barberId");
      const hasStatusPatch = Object.prototype.hasOwnProperty.call(req.body, "status");
      const hasServicePatch = Object.prototype.hasOwnProperty.call(req.body, "serviceId");
      const hasServiceModePatch = Object.prototype.hasOwnProperty.call(req.body, "serviceMode");
      const hasCustomNamePatch = Object.prototype.hasOwnProperty.call(req.body, "customServiceName");
      const hasCustomDurationPatch = Object.prototype.hasOwnProperty.call(req.body, "customDurationMinutes");
      const hasServicePricePatch = Object.prototype.hasOwnProperty.call(req.body, "servicePriceCents");
      const hasAllowOutsideHoursPatch = Object.prototype.hasOwnProperty.call(req.body, "allowOutsideHours");
      const hasPaymentMethodPatch = Object.prototype.hasOwnProperty.call(req.body, "paymentMethod");
      const hasExtrasPatch = Object.prototype.hasOwnProperty.call(req.body, "extras");
      if (
        (hasServiceModePatch && serviceMode !== "existing" && serviceMode !== "custom")
        || (hasAllowOutsideHoursPatch && typeof allowOutsideHours !== "boolean")
        || (hasPaymentMethodPatch && !isKnownAppointmentPaymentMethod(requestedPaymentMethod))
        || (hasExtrasPatch && !Array.isArray(extras))
      ) {
        return res.status(400).json({ message: "Pedido de marcação inválido." });
      }
      const appointmentId = parsePositiveInteger(req.params.id);
      if (appointmentId === null) return res.status(400).json({ message: "Marcação inválida." });
      const currentApp = await storage.getAppointment(appointmentId);

      const locationId = Number(res.locals.locationId);
      if (!currentApp || currentApp.locationId !== locationId) return res.status(404).json({ message: "Marcação não encontrada" });
      if (hasExtrasPatch && (currentApp.status !== "booked" || currentApp.seriesId)) {
        throw new AppointmentExtrasError(appointmentExtrasNotEditableCode);
      }
      const hasAppointmentDetailsPatch = hasStartTimePatch || hasBarberPatch || hasServicePatch
        || hasServiceModePatch || hasCustomNamePatch || hasCustomDurationPatch
        || hasServicePricePatch || hasAllowOutsideHoursPatch || hasExtrasPatch;
      if (currentApp.status !== "booked" && hasAppointmentDetailsPatch) {
        return res.status(409).json({
          message: "Apenas marcações ativas podem ser editadas.",
        });
      }
      const previousExtras = hasExtrasPatch
        ? await storage.getAppointmentExtras([appointmentId])
        : [];

      const newStartTime = hasStartTimePatch ? new Date(startTime) : new Date(currentApp.startTime);
      const startTimeChanged = hasStartTimePatch
        && newStartTime.getTime() !== new Date(currentApp.startTime).getTime();
      const newBarberId = hasBarberPatch ? Number(barberId) : currentApp.barberId;
      const locationServiceIds = await getServiceIdsForLocation(locationId);
      const allowedServiceIds = locationServiceIds === undefined ? null : new Set(locationServiceIds);
      const services = (await storage.getServices()).filter((service) => !allowedServiceIds || allowedServiceIds.has(service.id));
      const serviceDurations = new Map(services.map((service) => [service.id, service.duration]));
      const serviceNames = new Map(services.map((service) => [service.id, service.name]));
      const servicePrices = new Map(services.map((service) => [service.id, service.price]));
      const newServiceId = hasServicePatch
        ? req.body.serviceId === null || req.body.serviceId === "" ? null : Number(req.body.serviceId)
        : currentApp.serviceId;
      const currentIsCustomService = currentApp.serviceId === null
        && hasAppointmentServiceTermsSnapshot(currentApp);
      const requestedServiceMode = hasServiceModePatch
        ? serviceMode as "existing" | "custom"
        : currentIsCustomService ? "custom" : "existing";
      const hasAppointmentTermsPatch = hasServicePatch || hasServiceModePatch || hasCustomNamePatch
        || hasCustomDurationPatch || hasServicePricePatch;
      const hasScheduleOrTermsPatch = hasStartTimePatch || hasBarberPatch || hasAppointmentTermsPatch
        || hasAllowOutsideHoursPatch;

      if (Number.isNaN(newStartTime.getTime())) {
        return res.status(400).json({ message: "Data ou hora inválida." });
      }

      if (startTimeChanged) {
        const slotValidationError = getBookingSlotValidationError(
          newStartTime,
          requestLocationTimeZone(res),
        );
        if (slotValidationError) {
          return res.status(400).json({ message: slotValidationError, field: "startTime" });
        }
      }

      if (startTimeChanged && isBeforeNow(newStartTime)) {
        return res.status(400).json({ message: "Escolha uma data e hora futuras." });
      }

      if (!Number.isFinite(newBarberId) || newBarberId <= 0) {
        return res.status(400).json({ message: "Barbeiro inválido." });
      }

      if (hasBarberPatch) {
        const selectedBarber = await storage.getBarber(newBarberId, { avatarReferences: true });
        const locationBarberIds = await getBarberIdsForLocation(locationId);
        if (!selectedBarber || (locationBarberIds !== undefined && !locationBarberIds.includes(newBarberId))) {
          return res.status(400).json({ message: "Barbeiro não encontrado." });
        }
        if (selectedBarber.isVisible === false && newBarberId !== currentApp.barberId) {
          return res.status(400).json({ message: "Barbeiro indisponível para novas marcações." });
        }
      }

      if (hasServicePatch && newServiceId !== null && (!Number.isFinite(newServiceId) || newServiceId <= 0)) {
        return res.status(400).json({ message: "Serviço inválido." });
      }

      if (requestedServiceMode === "custom" && newServiceId !== null) {
        return res.status(400).json({ message: "Um serviço personalizado não pode referenciar o catálogo." });
      }
      if (requestedServiceMode === "existing" && (hasCustomNamePatch || hasCustomDurationPatch)) {
        return res.status(400).json({ message: "Os campos personalizados só podem ser usados num serviço personalizado." });
      }
      if (currentApp.seriesId && (requestedServiceMode === "custom" || hasServicePricePatch)) {
        return res.status(400).json({ message: "Condições especiais não podem ser recorrentes." });
      }

      if (newServiceId !== null && !services.some((service) => service.id === newServiceId)) {
        return res.status(400).json({ message: "Serviço não encontrado." });
      }
      if (
        hasServicePatch
        && newServiceId !== null
        && newServiceId !== currentApp.serviceId
        && services.find((service) => service.id === newServiceId)?.isVisible === false
      ) {
        return res.status(400).json({ message: "Serviço indisponível para novas marcações." });
      }

      const selectedService = newServiceId === null
        ? null
        : services.find((service) => service.id === newServiceId) || null;
      if (selectedService) {
        const barberServiceMap = buildBarberServiceMap(await storage.getAllBarberServices());
        if (!barberCanPerformService(barberServiceMap, newBarberId, selectedService.id)) {
          return res.status(400).json({ message: "Este barbeiro não executa o serviço desta marcação." });
        }
      }

      const updateData: any = {};
      if (hasStartTimePatch) updateData.startTime = newStartTime;
      if (hasBarberPatch) updateData.barberId = newBarberId;
      if (hasScheduleOrTermsPatch) {
        const switchingCatalogueService = requestedServiceMode === "existing"
          && newServiceId !== null
          && (currentIsCustomService || newServiceId !== currentApp.serviceId);
        let finalServiceId = newServiceId;
        let finalServiceName = currentApp.serviceNameSnapshot;
        let finalServicePrice = currentApp.servicePriceCentsSnapshot;
        let finalDuration = getEffectiveAppointmentDurationMinutes(currentApp, serviceDurations);

        if (requestedServiceMode === "custom") {
          const customName = hasCustomNamePatch
            ? typeof customServiceName === "string" ? customServiceName.trim() : ""
            : currentApp.serviceNameSnapshot?.trim() || "";
          const customDuration = hasCustomDurationPatch
            ? parseCustomAppointmentDuration(customDurationMinutes)
            : parseCustomAppointmentDuration(currentApp.durationMinutes);
          const customPrice = hasServicePricePatch
            ? parseAppointmentPriceCents(servicePriceCents)
            : parseAppointmentPriceCents(currentApp.servicePriceCentsSnapshot);
          if (!customName || customName.length > MAX_APPOINTMENT_SERVICE_NAME_LENGTH) {
            return res.status(400).json({ message: "O nome do serviço personalizado deve ter entre 1 e 100 caracteres." });
          }
          if (customDuration === null) {
            return res.status(400).json({ message: "A duração do serviço personalizado deve ser um número inteiro entre 1 e 720 minutos." });
          }
          if (customPrice === null) {
            return res.status(400).json({ message: "O preço do serviço personalizado é inválido." });
          }
          finalServiceId = null;
          finalServiceName = customName;
          finalServicePrice = customPrice;
          finalDuration = customDuration;
        } else if (selectedService) {
          const terms = resolveEffectiveServiceTerms(locationId, selectedService);
          if (switchingCatalogueService || !hasAppointmentServiceTermsSnapshot(currentApp)) {
            finalServiceName = terms.name;
            finalServicePrice = terms.priceCents;
            finalDuration = terms.durationMinutes;
          } else {
            finalServiceName = resolveAppointmentServiceName(currentApp, serviceNames);
            finalServicePrice = resolveAppointmentPriceCents(currentApp, servicePrices);
            finalDuration = getEffectiveAppointmentDurationMinutes(currentApp, serviceDurations);
          }
          if (hasServicePricePatch) {
            const parsedPrice = parseAppointmentPriceCents(servicePriceCents);
            if (parsedPrice === null) {
              return res.status(400).json({ message: "O preço desta marcação é inválido." });
            }
            finalServicePrice = parsedPrice;
          }
        } else if (currentIsCustomService || hasAppointmentTermsPatch) {
          return res.status(400).json({ message: "Selecione um serviço do catálogo ou mantenha o serviço personalizado." });
        }

        if (crossesShopCalendarDay(newStartTime, finalDuration)) {
          return res.status(400).json({ message: "A marcação não pode atravessar a meia-noite." });
        }
        const workingPeriods = await getBarberWorkingPeriods(
          newBarberId,
          getShopDateParts(newStartTime).weekday,
          locationId,
          getShopDateParts(newStartTime).dateKey,
        );
        let scheduleError = getScheduleValidationError(newStartTime, finalDuration, workingPeriods);
        let isOutsideHours = Boolean(scheduleError);

        if (crossesShopCalendarDay(newStartTime, finalDuration)) {
          return res.status(400).json({ message: "A marcação não pode atravessar a meia-noite." });
        }

        if (isOutsideHours && !currentApp.manualOutsideHours && allowOutsideHours !== true) {
          return res.status(400).json({ message: scheduleError || "A marcação está fora do horário." });
        }
        const shouldPersistCatalogueTerms = requestedServiceMode === "existing"
          && finalServiceId !== null
          && (
            switchingCatalogueService
            || hasAppointmentServiceTermsSnapshot(currentApp)
            || currentApp.manualOutsideHours
            || isOutsideHours
            || hasServicePricePatch
          );
        if (requestedServiceMode === "custom" || shouldPersistCatalogueTerms) {
          updateData.serviceId = finalServiceId;
          updateData.serviceNameSnapshot = finalServiceName;
          updateData.servicePriceCentsSnapshot = finalServicePrice;
          updateData.durationMinutes = finalDuration;
          updateData.manualOutsideHours = isOutsideHours;
        }

        const dateStr = getShopDateParts(newStartTime).dateKey;
        const existingAppointments = await storage.getAppointments(newBarberId, dateStr);
        const newEndTime = new Date(newStartTime.getTime() + finalDuration * 60000);
        if (hasAppointmentConflict(
          existingAppointments,
          newBarberId,
          newStartTime,
          newEndTime,
          serviceDurations,
          appointmentId,
        )) {
          return res.status(409).json({ message: "Este barbeiro já tem uma marcação para este horário." });
        }
      }
      if (hasStatusPatch) {
        if (!isKnownAppointmentStatus(status)) {
          return res.status(400).json({ message: "Estado de marcação inválido." });
        }
        Object.assign(updateData, getStatusPatch(status));
        if (status === "completed") {
          const paymentError = getCompletedAppointmentPaymentMethodError(requestedPaymentMethod);
          if (paymentError) return res.status(400).json({ message: paymentError });
          const timingError = getAppointmentStatusTimingError(
            { ...currentApp, ...updateData },
            status,
            serviceDurations,
          );
          if (timingError) return res.status(400).json({ message: timingError });
          updateData.paymentMethod = requestedPaymentMethod;
        } else {
          updateData.paymentMethod = "pending";
        }
      } else if (hasPaymentMethodPatch) {
        return res.status(400).json({
          message: "O meio de pagamento só pode ser indicado ao concluir a marcação.",
        });
      }
      const updateResult = await storage.updateAppointmentWithNotification(
        appointmentId,
        updateData,
        appointmentNotificationEventsEnabled,
        undefined,
        hasExtrasPatch ? extras : undefined,
        appointmentRemindersEnabled && (updateData.status ?? currentApp.status) === "booked"
          ? getAppointmentReminderAvailableAt(
              new Date(updateData.startTime ?? currentApp.startTime),
              requestLocationTimeZone(res),
            )
          : null,
      );
      const updated = updateResult?.appointment;
      if (updated) {
        const updatedExtras = hasExtrasPatch
          ? await storage.getAppointmentExtras([appointmentId])
          : [];
        const extrasAuditMetadata = hasExtrasPatch ? {
          previousExtras: previousExtras.map(commercialAppointmentExtra),
          newExtras: updatedExtras.map(commercialAppointmentExtra),
          previousTotalCents: resolveAppointmentPriceCents(currentApp, servicePrices)
            + sumAppointmentExtras(previousExtras),
          newTotalCents: resolveAppointmentPriceCents(updated, servicePrices)
            + sumAppointmentExtras(updatedExtras),
        } : {};
        await recordAuditLog(req, {
          action: status ? "appointment.status_changed" : "appointment.updated",
          entityType: "appointment",
          entityId: appointmentId,
          summary: status
            ? `Estado da marcação alterado: ${currentApp.customerName}`
            : `Marcação atualizada: ${currentApp.customerName}`,
          metadata: {
            fields: [...Object.keys(updateData), ...(hasExtrasPatch ? ["extras"] : [])],
            previousStartTime: currentApp.startTime,
            newStartTime: updated.startTime,
            previousBarberId: currentApp.barberId,
            newBarberId: updated.barberId,
            previousServiceId: currentApp.serviceId,
            newServiceId: updated.serviceId,
            previousStatus: currentApp.status,
            newStatus: updated.status,
            ...extrasAuditMetadata,
          },
        });
      }

      const responseAppointment = updated
        ? (await attachAppointmentExtras([updated]))[0]
        : updated;
      res.json(responseAppointment);
    } catch (error) {
      if (isAppointmentConflictError(error)) {
        return res.status(409).json({ message: "Este barbeiro já tem uma marcação para este horário." });
      }
      if (sendAppointmentExtrasError(res, error)) return;
      if (sendAppointmentLocationIntegrityError(res, error)) return;
      console.error("Update appointment error:", error);
      res.status(500).json({ message: "Erro ao atualizar marcação" });
    }
  });

  app.patch(api.appointments.updateStatus.path, requireAuth, async (req, res) => {
    try {
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({ message: "Pedido de marcação inválido." });
      }
      const status = req.body.status;
      if (!isKnownAppointmentStatus(status)) {
        return res.status(400).json({ message: "Estado de marcação inválido." });
      }
      const expectedStatus = req.body.expectedStatus;
      if (expectedStatus !== undefined && !isKnownAppointmentStatus(expectedStatus)) {
        return res.status(400).json({ message: "Estado anterior de marcação inválido." });
      }
      const requestedPaymentMethod = req.body.paymentMethod;
      const paymentMethod = status === "completed" ? requestedPaymentMethod : "pending";
      if (status === "completed") {
        const paymentError = getCompletedAppointmentPaymentMethodError(paymentMethod);
        if (paymentError) return res.status(400).json({ message: paymentError });
      } else if (requestedPaymentMethod !== undefined && !isKnownAppointmentPaymentMethod(requestedPaymentMethod)) {
        return res.status(400).json({ message: "Método de pagamento inválido." });
      }

      const appointmentId = parsePositiveInteger(req.params.id);
      if (appointmentId === null) return res.status(400).json({ message: "Marcação inválida." });
      const currentApp = await storage.getAppointment(appointmentId);
      if (!currentApp || currentApp.locationId !== Number(res.locals.locationId)) return res.status(404).json({ message: "Marcação não encontrada" });

      const legacyBlock = isLegacyAgendaBlock(currentApp);
      if (legacyBlock && (status !== "cancelled" || currentApp.status !== "booked")) {
        return res.status(400).json({ message: "Um bloqueio antigo apenas pode ser removido da agenda." });
      }
      if (status === "completed" || status === "no_show") {
        const serviceDurations = new Map((await storage.getServices()).map((service) => [service.id, service.duration]));
        const timingError = getAppointmentStatusTimingError(currentApp, status, serviceDurations);
        if (timingError) {
          return res.status(400).json({ message: timingError });
        }
      }

      const appSession = getAppSession(req);
      if (appSession.role === "barber" && currentApp.barberId !== Number(appSession.barberId)) {
        return res.status(403).json({ message: "Não autorizado" });
      }

      const isCancellation = status === "cancelled" || status === "late_cancelled";
      const cancellationResult = appointmentNotificationEventsEnabled && isCancellation && !legacyBlock
        ? await storage.cancelAppointment(appointmentId, "booked", status)
        : null;
      const updated = cancellationResult?.appointment || (
        !appointmentNotificationEventsEnabled || !isCancellation || legacyBlock
          ? legacyBlock
            ? await storage.updateAppointmentStatusIfCurrent(appointmentId, "booked", "cancelled", "pending")
            : expectedStatus === undefined
            ? await storage.updateAppointmentStatus(appointmentId, status, paymentMethod)
            : await storage.updateAppointmentStatusIfCurrent(appointmentId, expectedStatus, status, paymentMethod)
          : undefined
      );
      if (!updated) {
        const latestAppointment = await storage.getAppointment(appointmentId);
        if (!latestAppointment) return res.status(404).json({ message: "Marcação não encontrada" });
        return res.status(409).json({
          message: "A marcação foi alterada entretanto. Atualize a agenda e tente novamente.",
          status: latestAppointment.status,
        });
      }
      await recordAuditLog(req, {
        action: "appointment.status_changed",
        entityType: "appointment",
        entityId: appointmentId,
        summary: `Estado da marcação alterado: ${currentApp.customerName}`,
        metadata: {
          previousStatus: currentApp.status,
          newStatus: status,
          previousPaymentMethod: currentApp.paymentMethod,
          newPaymentMethod: paymentMethod,
        },
      });
      res.json(updated);
    } catch (error) {
      if (isAppointmentConflictError(error)) {
        return res.status(409).json({ message: "Este horário já está reservado." });
      }
      if (sendAppointmentLocationIntegrityError(res, error)) return;
      throw error;
    }
  });

  app.get("/api/appointments/token/:token", async (req, res) => {
    const appointment = await storage.getAppointmentByToken(req.params.token);
    if (!appointment) {
      return res.status(404).json({ message: "Marcação não encontrada" });
    }

    const [barber, service, location, appointmentExtras] = await Promise.all([
      storage.getBarber(appointment.barberId, { avatarReferences: true }),
      appointment.serviceId ? storage.getService(appointment.serviceId) : Promise.resolve(undefined),
      getLocation(appointment.locationId, true),
      storage.getAppointmentExtras([appointment.id]),
    ]);
    const price = resolveAppointmentPriceCents(
      appointment,
      new Map(service ? [[service.id, service.price]] : []),
    );

    res.json({
      id: appointment.id,
      locationId: appointment.locationId,
      locationName: location?.name || "",
      locationAddress: location?.address || "",
      locationTimeZone: location?.timezone || SHOP_TIME_ZONE,
      barberId: appointment.barberId,
      serviceId: appointment.serviceId,
      startTime: appointment.startTime,
      status: appointment.status,
      customerName: appointment.customerName,
      depositRequired: appointment.depositRequired,
      depositReason: appointment.depositReason,
      cancellationPolicyHours: CANCELLATION_POLICY_HOURS,
      isLateCancellation: isLateCancellation(appointment.startTime),
      barberName: barber?.name || "Desconhecido",
      serviceName: resolveAppointmentServiceName(
        appointment,
        new Map(service ? [[service.id, service.name]] : []),
      ),
      duration: getEffectiveAppointmentDurationMinutes(
        appointment,
        new Map(service ? [[service.id, service.duration]] : []),
      ),
      price,
      extras: appointmentExtras.map((extra) => ({
        nameSnapshot: extra.nameSnapshot,
        amountCentsSnapshot: extra.amountCentsSnapshot,
        position: extra.position,
      })),
      totalPrice: price + sumAppointmentExtras(appointmentExtras),
      manualOutsideHours: appointment.manualOutsideHours,
    });
  });

  app.post("/api/appointments/reschedule/:token", async (req, res) => {
    try {
      const appointment = await storage.getAppointmentByToken(req.params.token);
      if (!appointment) {
        return res.status(404).json({ message: "Marcação não encontrada" });
      }

      if (appointment.status !== "booked") {
        return res.status(409).json({ message: "Esta marcação já não pode ser reagendada." });
      }
      if (appointment.manualOutsideHours) {
        return res.status(409).json({
          code: "MANUAL_OUTSIDE_HOURS_RESCHEDULE_UNAVAILABLE",
          message: "Para reagendar esta marcação, contacte a barbearia.",
        });
      }
      const location = await getLocation(appointment.locationId);
      if (!location || !await isBarberAssignedToLocation(appointment.barberId, appointment.locationId)) {
        return res.status(409).json({ message: "Contacte a barbearia para reagendar esta marcação." });
      }

      const policy = await publicBookingPolicy(appointment.locationId);
      if (policy.phase === "draining" || policy.phase === "closed") {
        return res.status(503).json({
          code: "BOOKING_MAINTENANCE", message: policy.message ?? "O reagendamento está temporariamente indisponível.",
        });
      }

      const startTime = new Date(req.body?.startTime);
      if (Number.isNaN(startTime.getTime())) {
        return res.status(400).json({ message: "Data ou hora inválida." });
      }
      const startTimeChanged = startTime.getTime() !== new Date(appointment.startTime).getTime();
      if (startTimeChanged) {
        const slotValidationError = getBookingSlotValidationError(startTime, location.timezone || SHOP_TIME_ZONE);
        if (slotValidationError) {
          return res.status(400).json({ message: slotValidationError, field: "startTime" });
        }
      }
      if (isBeforeNow(startTime)) {
        return res.status(400).json({ message: "Escolha uma data e hora futuras." });
      }
      if (PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED && !isDateWithinPublicBookingWindow(startTime, currentPublicBookingWindow(), SHOP_TIME_ZONE)) {
        return sendPublicBookingWindowClosed(res);
      }

      const services = await storage.getServices();
      const serviceDurations = new Map(services.map((service) => [service.id, service.duration]));
      const duration = getEffectiveAppointmentDurationMinutes(appointment, serviceDurations);
      if (appointment.serviceId) {
        const barberServiceMap = buildBarberServiceMap(await storage.getAllBarberServices());
        if (!barberCanPerformService(barberServiceMap, appointment.barberId, appointment.serviceId)) {
          return res.status(400).json({ message: "Este barbeiro já não executa o serviço desta marcação." });
        }
      }

      const workingPeriods = await getBarberWorkingPeriods(appointment.barberId, getShopDateParts(startTime).weekday, appointment.locationId, getShopDateParts(startTime).dateKey);
      const scheduleError = getScheduleValidationError(startTime, duration, workingPeriods);
      if (scheduleError) {
        return res.status(400).json({ message: scheduleError });
      }

      const dateStr = getShopDateParts(startTime).dateKey;
      const existingAppointments = await storage.getAppointments(appointment.barberId, dateStr);
      const endTime = new Date(startTime.getTime() + duration * 60000);
      if (
        hasAppointmentConflict(
          existingAppointments,
          appointment.barberId,
          startTime,
          endTime,
          serviceDurations,
          appointment.id,
        )
      ) {
        return res.status(409).json({ message: "Este horário já está reservado." });
      }

      const result = appointmentNotificationEventsEnabled
        ? await storage.rescheduleAppointment(
            appointment.id,
            appointment.rescheduleRevision,
            startTime,
            appointmentRemindersEnabled
              ? getAppointmentReminderAvailableAt(startTime, location.timezone || SHOP_TIME_ZONE)
              : null,
          )
        : null;
      const updated = appointmentNotificationEventsEnabled
        ? result?.appointment
        : await storage.updateAppointment(appointment.id, { startTime }, "booked", "public-reschedule");
      if (!updated) {
        return res.status(409).json({ message: "Esta marcação já não pode ser reagendada." });
      }

      res.json({
        ...updated,
        ...(result ? { notificationEventId: result.notificationEvent.id } : {}),
      });
    } catch (error) {
      if (isAppointmentConflictError(error)) {
        return res.status(409).json({ message: "Este horário já está reservado." });
      }
      if (sendAppointmentLocationIntegrityError(res, error)) return;
      throw error;
    }
  });

  app.post('/api/appointments/cancel/:token', async (req, res) => {
    const appointment = await storage.getAppointmentByToken(req.params.token);
    if (!appointment) {
      return res.status(404).json({ message: "Marcação não encontrada" });
    }
    
    if (appointment.status === "cancelled" || appointment.status === "late_cancelled") {
      return res.json({
        message: "Esta marcação já estava cancelada.",
        status: appointment.status,
        alreadyCancelled: true,
        notificationChannel: "none" satisfies NotificationChannel,
        notificationSent: false,
      });
    }

    if (appointment.status !== 'booked') {
      return res.status(409).json({ message: "Esta marcação já não pode ser cancelada." });
    }

    const lateCancellation = isLateCancellation(appointment.startTime);
    const status = lateCancellation ? "late_cancelled" : "cancelled";
    const cancellationResult = appointmentNotificationEventsEnabled
      ? await storage.cancelAppointment(appointment.id, "booked", status)
      : null;
    const cancelledAppointment = appointmentNotificationEventsEnabled
      ? cancellationResult?.appointment
      : await storage.updateAppointmentStatusIfCurrent(appointment.id, "booked", status);
    if (!cancelledAppointment) {
      const latestAppointment = await storage.getAppointment(appointment.id);
      if (latestAppointment?.status === "cancelled" || latestAppointment?.status === "late_cancelled") {
        return res.json({
          message: "Esta marcação já estava cancelada.",
          status: latestAppointment.status,
          alreadyCancelled: true,
          notificationChannel: "none" satisfies NotificationChannel,
          notificationSent: false,
        });
      }
      return res.status(409).json({ message: "Esta marcação já não pode ser cancelada." });
    }

    if (!appointmentNotificationEventsEnabled) runNotificationJob("Booking cancellation", async () => {
      const [barber, service] = await Promise.all([
        storage.getBarber(appointment.barberId, { avatarReferences: true }),
        appointment.serviceId ? storage.getService(appointment.serviceId) : Promise.resolve(undefined),
      ]);

      return sendBookingCancelledNotification({
        customerName: appointment.customerName,
        customerEmail: appointment.customerEmail,
        barberName: barber?.name,
        serviceName: resolveAppointmentServiceName(
          appointment,
          new Map(service ? [[service.id, service.name]] : []),
        ),
        startTime: toDate(appointment.startTime),
        lateCancellation,
        locationId: appointment.locationId,
      });
    });

    res.json({
      message: lateCancellation
        ? `Cancelamento registado como tardio por estar a menos de ${CANCELLATION_POLICY_HOURS} horas da marcação.`
        : "Marcação cancelada com sucesso.",
      status,
      lateCancellation,
      policyHours: CANCELLATION_POLICY_HOURS,
      ...(cancellationResult ? { notificationEventId: cancellationResult.notificationEvent.id } : {}),
    });
  });

  app.get("/api/admin/dashboard", requireAdmin, async (req, res) => {
    const locationId = Number(res.locals.locationId);
    const appSession = getAppSession(req);
    const requestedDays = Number(req.query.days || 30);
    const rangeDays = Number.isFinite(requestedDays)
      ? Math.min(Math.max(Math.round(requestedDays), 7), 180)
      : 30;

    const endDateKey = req.query.endDate
      ? String(req.query.endDate)
      : getShopDateParts(new Date()).dateKey;
    const startDateKey = req.query.startDate
      ? String(req.query.startDate)
      : addDaysToCalendarDateKey(endDateKey, -(rangeDays - 1));

    if (!isCalendarDate(startDateKey) || !isCalendarDate(endDateKey) || startDateKey > endDateKey) {
      return res.status(400).json({ message: "Intervalo de datas inválido." });
    }
    const { start } = getShopDateBounds(startDateKey);
    const { endExclusive } = getShopDateBounds(endDateKey);

    const hasRequestedBarber = Boolean(req.query.barberId && req.query.barberId !== "all");
    const requestedBarberId = hasRequestedBarber
      ? parsePositiveInteger(req.query.barberId)
      : undefined;
    if (hasRequestedBarber && requestedBarberId === null) {
      return res.status(400).json({ message: "Barbeiro inválido." });
    }
    const barberId = appSession.role === "barber"
      ? Number(appSession.barberId)
      : requestedBarberId ?? undefined;

    const [allAppointments, rawBarbers, rawServices, locationBarberIds, locationServiceIds] = await Promise.all([
      storage.getAppointments(barberId, undefined, locationId),
      storage.getBarbers({ avatarReferences: true }),
      storage.getServices(),
      getBarberIdsForLocation(locationId, true),
      getServiceIdsForLocation(locationId),
    ]);
    const allowedBarbers = locationBarberIds === undefined ? null : new Set(locationBarberIds);
    const allowedServices = locationServiceIds === undefined ? null : new Set(locationServiceIds);
    const allBarbers = rawBarbers.filter((barber) => !allowedBarbers || allowedBarbers.has(barber.id));
    const allServices = rawServices.filter((service) => !allowedServices || allowedServices.has(service.id));

    const visibleBarbers = appSession.role === "barber"
      ? allBarbers.filter((barber) => barber.id === barberId)
      : allBarbers;
    const servicePrices = new Map(allServices.map((service) => [service.id, service.price]));
    const serviceNames = new Map(allServices.map((service) => [service.id, service.name]));
    const barbersById = new Map(visibleBarbers.map((barber) => [barber.id, barber]));
    const now = new Date();

    const businessAppointments = allAppointments.filter(isOperationalAppointment);
    const rangeAppointments = businessAppointments.filter((appointment) => {
      const date = new Date(appointment.startTime);
      return date >= start && date < endExclusive;
    });

    const completedAppointments = rangeAppointments.filter((appointment) => appointment.status === "completed");
    const bookedAppointments = rangeAppointments.filter((appointment) => appointment.status === "booked");
    const cancelledAppointments = rangeAppointments.filter((appointment) => appointment.status === "cancelled");
    const lateCancelledAppointments = rangeAppointments.filter((appointment) => appointment.status === "late_cancelled");
    const noShowAppointments = rangeAppointments.filter((appointment) => appointment.status === "no_show");

    const dashboardFinancials = await loadAppointmentsFinancials(storage, rangeAppointments, servicePrices);
    const revenueCents = dashboardFinancials.realizedAmountCents;
    const projectedRevenueCents = dashboardFinancials.projectedAmountCents;
    const riskCount = noShowAppointments.length + lateCancelledAppointments.length;
    const completedOrMissed = completedAppointments.length + noShowAppointments.length + lateCancelledAppointments.length;

    const dailyMap = new Map(
      createDashboardDays(startDateKey, endDateKey).map((day) => [
        day.key,
        {
          date: day.key,
          label: day.label,
          appointments: 0,
          completed: 0,
          booked: 0,
          cancelled: 0,
          noShows: 0,
          revenueCents: 0,
        },
      ]),
    );

    const barberMap = new Map(
      visibleBarbers.map((barber) => [
        barber.id,
        {
          id: barber.id,
          name: barber.name,
          appointments: 0,
          completed: 0,
          booked: 0,
          noShows: 0,
          revenueCents: 0,
        },
      ]),
    );
    const serviceMap = new Map<string, {
      key: string;
      id: number | null;
      name: string;
      count: number;
      revenueCents: number;
    }>();
    const hourMap = new Map<string, number>();

    rangeAppointments.forEach((appointment) => {
      const date = new Date(appointment.startTime);
      const shopDateParts = getShopDateParts(date);
      const day = dailyMap.get(shopDateParts.dateKey);
      const financial = dashboardFinancials.byAppointmentId.get(appointment.id)!;

      if (day) {
        day.appointments += 1;
        if (appointment.status === "completed") {
          day.completed += 1;
          day.revenueCents += financial.realizedAmountCents;
        }
        if (appointment.status === "booked") day.booked += 1;
        if (appointment.status === "cancelled" || appointment.status === "late_cancelled") day.cancelled += 1;
        if (appointment.status === "no_show") day.noShows += 1;
      }

      const barber = barberMap.get(appointment.barberId);
      if (barber) {
        barber.appointments += 1;
        if (appointment.status === "completed") {
          barber.completed += 1;
          barber.revenueCents += financial.realizedAmountCents;
        }
        if (appointment.status === "booked") barber.booked += 1;
        if (appointment.status === "no_show" || appointment.status === "late_cancelled") barber.noShows += 1;
      }

      if (appointment.serviceId || hasAppointmentServiceTermsSnapshot(appointment)) {
        const serviceName = resolveAppointmentServiceName(appointment, serviceNames);
        const serviceKey = JSON.stringify([appointment.serviceId, serviceName]);
        const serviceSummary = serviceMap.get(serviceKey) || {
          key: serviceKey,
          id: appointment.serviceId,
          name: serviceName,
          count: 0,
          revenueCents: 0,
        };
        serviceSummary.count += 1;
        if (appointment.status === "completed") {
          const serviceLine = financial.lines.find((line) => line.kind === "service");
          serviceSummary.revenueCents += serviceLine?.realizedAmountCents ?? 0;
        }
        serviceMap.set(serviceKey, serviceSummary);
      }

      if (appointment.status === "completed" || appointment.status === "booked") {
        const hour = `${String(shopDateParts.hour).padStart(2, "0")}:00`;
        hourMap.set(hour, (hourMap.get(hour) || 0) + 1);
      }
    });

    const inactiveCutoff = addCalendarDays(now, -45);
    const futureBookedIdentities = new Set(
      businessAppointments
        .filter((appointment) => appointment.status === "booked" && new Date(appointment.startTime) >= now)
        .map(getCustomerIdentity)
        .filter(Boolean),
    );
    const inactiveCustomerMap = new Map<string, {
      name: string;
      phone: string;
      email: string;
      lastVisit: Date;
      totalVisits: number;
    }>();

    businessAppointments
      .filter((appointment) => appointment.status === "completed")
      .forEach((appointment) => {
        const identity = getCustomerIdentity(appointment);
        if (!identity || futureBookedIdentities.has(identity)) return;
        const lastVisit = new Date(appointment.startTime);
        const current = inactiveCustomerMap.get(identity);
        inactiveCustomerMap.set(identity, {
          name: appointment.customerName,
          phone: appointment.customerPhone,
          email: appointment.customerEmail || "",
          lastVisit: current && current.lastVisit > lastVisit ? current.lastVisit : lastVisit,
          totalVisits: (current?.totalVisits || 0) + 1,
        });
      });

    const inactiveCustomers = Array.from(inactiveCustomerMap.values())
      .filter((customer) => customer.lastVisit < inactiveCutoff)
      .sort((a, b) => b.lastVisit.getTime() - a.lastVisit.getTime())
      .slice(0, 6)
      .map((customer) => ({
        ...customer,
        lastVisit: customer.lastVisit,
        daysSinceLastVisit: Math.floor((now.getTime() - customer.lastVisit.getTime()) / 86400000),
      }));

    const busiestHour = Array.from(hourMap.entries()).sort((a, b) => b[1] - a[1])[0] || null;

    res.json({
      range: {
        startDate: startDateKey,
        endDate: endDateKey,
        days: rangeDays,
        barberId: barberId || "all",
      },
      summary: {
        appointments: rangeAppointments.length,
        completed: completedAppointments.length,
        booked: bookedAppointments.length,
        cancellations: cancelledAppointments.length + lateCancelledAppointments.length,
        noShows: noShowAppointments.length,
        revenueCents,
        nominalCompletedCents: completedAppointments.reduce(
          (total, appointment) => total + dashboardFinancials.byAppointmentId.get(appointment.id)!.totalAmountCents,
          0,
        ),
        receivedCents: dashboardFinancials.receivedAmountCents,
        cashCents: dashboardFinancials.cashAmountCents,
        cardCents: dashboardFinancials.cardAmountCents,
        voucherCents: dashboardFinancials.voucherAmountCents,
        giftCents: dashboardFinancials.giftAmountCents,
        pendingPaymentCents: dashboardFinancials.pendingPaymentAmountCents,
        projectedRevenueCents,
        extrasRevenueCents: dashboardFinancials.appointments.reduce(
          (total, financial) => total + financial.lines
            .filter((line) => line.kind === "extra")
            .reduce((lineTotal, line) => lineTotal + line.realizedAmountCents, 0),
          0,
        ),
        barberRevenueCents: dashboardFinancials.barberAmountCents,
        establishmentRevenueCents: dashboardFinancials.establishmentAmountCents,
        commissionCents: dashboardFinancials.commissionAmountCents,
        chairRentCents: dashboardFinancials.chairRentAmountCents,
        averageTicketCents: completedAppointments.length ? Math.round(revenueCents / completedAppointments.length) : 0,
        completionRate: rangeAppointments.length ? Math.round((completedAppointments.length / rangeAppointments.length) * 100) : 0,
        noShowRate: completedOrMissed ? Math.round((riskCount / completedOrMissed) * 100) : 0,
        upcomingWeek: businessAppointments.filter((appointment) => {
          const date = new Date(appointment.startTime);
          return appointment.status === "booked" && date >= now && date <= addCalendarDays(now, 7);
        }).length,
        inactiveCustomers: inactiveCustomers.length,
        busiestHour: busiestHour ? busiestHour[0] : null,
      },
      daily: Array.from(dailyMap.values()),
      barbers: Array.from(barberMap.values()).sort((a, b) => b.revenueCents - a.revenueCents),
      services: Array.from(serviceMap.values()).sort((a, b) => b.count - a.count).slice(0, 6),
      inactiveCustomers,
    });
  });

  // === BLACKLIST ===
  app.get("/api/admin/blacklist", requireAdmin, async (req, res) => {
    const list = await storage.getBlacklist();
    res.json(list);
  });

  app.post("/api/admin/blacklist", requireAdmin, async (req, res) => {
    try {
      const input = blacklistInputSchema.parse(req.body);
      await withBlacklistMutationLock(async () => {
        const existingEntry = (await storage.getBlacklist()).find((entry) =>
          supportedPhonesMatch(entry.phone, input.phone),
        );
        if (existingEntry) {
          return res.status(200).json({
            ...existingEntry,
            alreadyBlacklisted: true,
            futureAppointments: [],
            cancelledAppointments: [],
          });
        }

        const futureAppointments = await getFutureBookedCustomerAppointments(input.phone, input.email || undefined);

        if (futureAppointments.length > 0 && input.cancelFutureAppointments === undefined) {
          return res.status(409).json({
            code: "CUSTOMER_HAS_FUTURE_APPOINTMENTS",
            message: "Este cliente tem marcações futuras.",
            futureAppointments: await getBlacklistAppointmentSummaries(futureAppointments),
          });
        }

        const entry = await storage.addToBlacklist({
          phone: input.phone,
          email: input.email || null,
          reason: input.reason || undefined,
        });
        const cancelledAppointments: Appointment[] = [];

        if (input.cancelFutureAppointments === true && futureAppointments.length > 0) {
          for (const appointment of futureAppointments) {
            const cancellationResult = appointmentNotificationEventsEnabled
              ? await storage.cancelAppointment(appointment.id, "booked", "cancelled")
              : null;
            const updated = cancellationResult?.appointment || (!appointmentNotificationEventsEnabled
              ? await storage.updateAppointment(appointment.id, {
                ...getStatusPatch("cancelled"),
                notificationRevision: appointment.notificationRevision + 1,
              })
              : undefined);
            if (updated) cancelledAppointments.push(updated);
          }
        }

        await recordAuditLog(req, {
          action: "customer.blocked",
          entityType: "blacklist",
          entityId: entry.id,
          summary: cancelledAppointments.length > 0
            ? `Cliente bloqueado e ${cancelledAppointments.length} marcação(ões) futura(s) cancelada(s): ${entry.phone}`
            : `Cliente bloqueado: ${entry.phone}`,
          metadata: {
            email: entry.email,
            reason: entry.reason,
            futureAppointmentIds: futureAppointments.map((appointment) => appointment.id),
            cancelledAppointmentIds: cancelledAppointments.map((appointment) => appointment.id),
          },
        });
        return res.status(201).json({
          ...entry,
          alreadyBlacklisted: false,
          futureAppointments: await getBlacklistAppointmentSummaries(futureAppointments),
          cancelledAppointments: await getBlacklistAppointmentSummaries(cancelledAppointments),
        });
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: error.issues[0].message,
          field: error.issues[0].path.join("."),
        });
      }
      res.status(500).json({ message: "Erro ao adicionar à lista de bloqueio" });
    }
  });

  const removeBlacklistEntry = async (req: Request, res: Response) => {
    const entryId = Number(req.params.id);
    if (!Number.isInteger(entryId) || entryId <= 0) {
      return res.status(400).json({ message: "Entrada da lista de bloqueio inválida." });
    }
    const entry = (await storage.getBlacklist()).find((item) => item.id === entryId);
    if (!entry) {
      return res.status(404).json({ message: "Cliente não encontrado na lista de bloqueio." });
    }
    await storage.removeFromBlacklist(entryId);
    await recordAuditLog(req, {
      action: "customer.unblocked",
      entityType: "blacklist",
      entityId: entryId,
      summary: `Cliente desbloqueado: ${entry?.phone || entryId}`,
      metadata: { email: entry?.email || null },
    });
    res.json({ message: "Removido da lista de bloqueio" });
  };

  app.post("/api/admin/blacklist/:id", requireAdmin, removeBlacklistEntry);
  app.delete("/api/admin/blacklist/:id", requireAdmin, removeBlacklistEntry);

  const canManageCustomer = async (
    req: Request,
    phone: string,
    email?: string,
    customerNameKey?: string,
    locationId?: number,
  ) => {
    const appSession = getAppSession(req);
    if (appSession.role === "admin") return true;
    if (appSession.role !== "barber" || !appSession.barberId) return false;

    const barberAppointments = await storage.getAppointmentsForContact(phone, email ?? "", Number(appSession.barberId), locationId);
    return barberAppointments.some((appointment) =>
      customerIdentityMatches(appointment, phone, email, customerNameKey),
    );
  };

  const resolveCustomerNoteIdentity = async (
    locationId: number,
    phone: string,
    email: string,
    customerNameKey: string,
  ) => {
    const exactNote = await storage.getCustomerNoteByIdentity({
      locationId,
      phone,
      email,
      customerNameKey,
    });
    if (!customerNameKey) return { note: exactNote, customerNameKey };

    const legacyNote = await storage.getCustomerNoteByIdentity({
      locationId,
      phone,
      email,
      customerNameKey: "",
    });
    if (exactNote && legacyNote && exactNote.id !== legacyNote.id) {
      throw new CustomerNoteIdentityConflictError();
    }
    return {
      note: exactNote ?? legacyNote,
      customerNameKey: legacyNote ? "" : customerNameKey,
    };
  };

  const sendCustomerHistory = async (req: Request, res: Response, options: {
    phone?: string;
    email?: string;
    customerName?: string;
    appointmentId?: number;
  }) => {
    const appSession = getAppSession(req);
    const barberId = appSession.role === "barber" ? Number(appSession.barberId) : undefined;
    const locationId = Number(res.locals.locationId);
    const [locationBarberIds, locationServiceIds] = await Promise.all([
      getBarberIdsForLocation(locationId, true),
      getServiceIdsForLocation(locationId),
    ]);
    const allowedBarbers = locationBarberIds === undefined ? null : new Set(locationBarberIds);
    const allowedServices = locationServiceIds === undefined ? null : new Set(locationServiceIds);
    const [allBarbers, allServices, requestedAppointment] = await Promise.all([
      storage.getBarbers({ avatarReferences: true }),
      storage.getServices(),
      options.appointmentId === undefined ? Promise.resolve(undefined) : storage.getAppointment(options.appointmentId),
    ]);
    const anchorAppointment = requestedAppointment?.locationId === locationId
      && (barberId === undefined || requestedAppointment.barberId === barberId) ? requestedAppointment : undefined;
    if (options.appointmentId !== undefined && !anchorAppointment) {
      return res.status(404).json({ message: "Marcação não encontrada." });
    }

    const phone = normalizePhone(options.phone || anchorAppointment?.customerPhone);
    const email = (options.email || anchorAppointment?.customerEmail || "").trim().toLowerCase();
    const requestedCustomerName = (options.customerName || anchorAppointment?.customerName || "").trim();
    const customerNameKey = normalizeCustomerName(requestedCustomerName);
    if (!phone && !email && !anchorAppointment) {
      return res.status(400).json({ message: "Indique um telemóvel ou email." });
    }
    const locationBarbers = allBarbers.filter((barber) => !allowedBarbers || allowedBarbers.has(barber.id));
    const locationServices = allServices.filter((service) => !allowedServices || allowedServices.has(service.id));
    const locationServiceNames = new Map(locationServices.map((service) => [service.id, service.name]));
    const locationServicePrices = new Map(locationServices.map((service) => [service.id, service.price]));

    const matchingAppointments = (phone || email
      ? (await storage.getAppointmentsForContact(phone, email, barberId, locationId)).filter((appointment) => customerIdentityMatches(appointment, phone, email, customerNameKey))
      : [anchorAppointment!])
      .sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime());

    const matchingExtras = await storage.getAppointmentExtras(
      matchingAppointments.map((appointment) => appointment.id),
    );
    const extrasByAppointment = new Map<number, AppointmentExtra[]>();
    for (const extra of matchingExtras) {
      const values = extrasByAppointment.get(extra.appointmentId) ?? [];
      values.push(extra);
      extrasByAppointment.set(extra.appointmentId, values);
    }

    const appointmentsWithDetails = matchingAppointments.map((appointment) => {
      const barber = locationBarbers.find((item) => item.id === appointment.barberId);
      const servicePrice = resolveAppointmentPriceCents(appointment, locationServicePrices);
      const extras = extrasByAppointment.get(appointment.id) ?? [];

      return {
        ...appointment,
        barberName: barber?.name || "Desconhecido",
        serviceName: resolveAppointmentServiceName(appointment, locationServiceNames),
        servicePrice,
        extras: extras.map(commercialAppointmentExtra),
        totalPrice: servicePrice + sumAppointmentExtras(extras),
      };
    });
    const metrics = summarizeCustomerAppointments(matchingAppointments);
    let customerNote;
    if ((phone || email) && (appSession.role === "admin" || matchingAppointments.length > 0)) {
      try {
        customerNote = (await resolveCustomerNoteIdentity(
          locationId,
          phone,
          email,
          customerNameKey,
        )).note;
      } catch (error) {
        if (error instanceof CustomerNoteIdentityConflictError) {
          return res.status(409).json({ message: error.message, code: customerNoteIdentityConflictCode });
        }
        throw error;
      }
    }

    res.json({
      customer: {
        name: matchingAppointments[0]?.customerName || requestedCustomerName,
        phone: matchingAppointments[0]?.customerPhone || options.phone || "",
        email: matchingAppointments.find((appointment) => appointment.customerEmail)?.customerEmail || email,
      },
      notes: customerNote
        ? {
            notes: customerNote.notes,
            updatedAt: customerNote.updatedAt,
          }
        : {
            notes: "",
            updatedAt: null,
          },
      stats: {
        total: metrics.total,
        booked: metrics.booked,
        completed: metrics.completed,
        cancelled: metrics.cancelled,
        lateCancelled: metrics.lateCancelled,
        noShows: metrics.noShows,
        lastPresence: metrics.lastPresence,
        lastVisit: metrics.lastPresence,
        depositRecommended: false,
      },
      appointments: appointmentsWithDetails,
    });
  };

  app.get("/api/admin/customers/history", requireAuth, async (req, res) => {
    const appointmentId = Number(req.query.appointmentId);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      return res.status(400).json({ message: "Indique uma marcação válida." });
    }
    return sendCustomerHistory(req, res, { appointmentId });
  });

  app.get("/api/admin/customers/:phone/history", requireAuth, async (req, res) => {
    return sendCustomerHistory(req, res, {
      phone: req.params.phone,
      email: String(req.query.email || ""),
      customerName: String(req.query.name || ""),
    });
  });

  app.patch("/api/admin/customers/notes", requireAuth, async (req, res) => {
    const parsed = customerNotesByAppointmentInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message || "Notas inválidas." });
    }

    const locationId = Number(res.locals.locationId);
    const appointment = await storage.getAppointment(parsed.data.appointmentId);
    if (!appointment || appointment.locationId !== locationId) {
      return res.status(404).json({ message: "Marcação não encontrada." });
    }

    const phone = normalizePhone(appointment.customerPhone);
    const email = normalizeEmail(appointment.customerEmail);
    const customerNameKey = normalizeCustomerName(appointment.customerName);
    if (!phone && !email) {
      return res.status(400).json({ message: "Adicione um telemóvel ou email à marcação para utilizar notas internas." });
    }
    if (!(await canManageCustomer(req, phone, email, customerNameKey, locationId))) {
      return res.status(403).json({ message: "Não autorizado" });
    }

    try {
      const resolvedIdentity = await resolveCustomerNoteIdentity(locationId, phone, email, customerNameKey);
      const note = await storage.upsertCustomerNote({
        locationId,
        phone,
        email,
        customerNameKey: resolvedIdentity.customerNameKey,
        notes: parsed.data.notes.trim(),
      });
      await recordAuditLog(req, {
        action: "customer_note.updated",
        entityType: "customer_note",
        entityId: note.id,
        summary: `Notas do cliente atualizadas: ${appointment.customerName}`,
        metadata: {
          appointmentId: appointment.id,
          locationId,
          identityContacts: [phone ? "phone" : null, email ? "email" : null].filter(Boolean),
        },
      });
      return res.json(note);
    } catch (error) {
      if (error instanceof CustomerNoteIdentityConflictError) {
        return res.status(409).json({ message: error.message, code: customerNoteIdentityConflictCode });
      }
      throw error;
    }
  });

  app.patch("/api/admin/customers/:phone/notes", requireAuth, async (req, res) => {
    const phone = normalizePhone(req.params.phone);
    if (!phone) {
      return res.status(400).json({ message: "Indique um telemóvel válido." });
    }

    const parsed = customerNotesInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message || "Notas inválidas." });
    }

    const email = normalizeEmail(parsed.data.email);
    const customerNameKey = normalizeCustomerName(parsed.data.customerName);
    if (!(await canManageCustomer(req, phone, email, customerNameKey, Number(res.locals.locationId)))) {
      return res.status(403).json({ message: "Não autorizado" });
    }

    let note;
    try {
      const resolvedIdentity = await resolveCustomerNoteIdentity(
        Number(res.locals.locationId),
        phone,
        email,
        customerNameKey,
      );
      note = await storage.upsertCustomerNote({
        locationId: Number(res.locals.locationId),
        phone,
        customerNameKey: resolvedIdentity.customerNameKey,
        email: email || undefined,
        notes: parsed.data.notes.trim(),
      });
    } catch (error) {
      if (error instanceof CustomerNoteIdentityConflictError) {
        return res.status(409).json({ message: error.message, code: customerNoteIdentityConflictCode });
      }
      throw error;
    }
    await recordAuditLog(req, {
      action: "customer_note.updated",
      entityType: "customer_note",
      entityId: note.id,
      summary: `Notas do cliente atualizadas: ${parsed.data.customerName || phone}`,
      metadata: {
        locationId: Number(res.locals.locationId),
        identityContacts: ["phone", email ? "email" : null].filter(Boolean),
      },
    });

    res.json(note);
  });

  // === EXPORT RELATÓRIOS ===
  app.get("/api/admin/export/barbers", requireAdmin, async (req, res) => {
    const startDateKey = String(req.query.startDate || "");
    const endDateKey = String(req.query.endDate || "");
    if (!isCalendarDate(startDateKey) || !isCalendarDate(endDateKey) || startDateKey > endDateKey) {
      return res.status(400).json({ message: "Intervalo de datas inválido." });
    }

    const locationId = Number(res.locals.locationId);
    const { start } = getShopDateBounds(startDateKey);
    const { endExclusive } = getShopDateBounds(endDateKey);
    const [barbers, appointments, activeLocationBarberIds] = await Promise.all([
      storage.getBarbers({ avatarReferences: true }),
      storage.getAppointmentsRange(undefined, startDateKey, endDateKey, locationId),
      getBarberIdsForLocation(locationId),
    ]);
    const activeLocationIds = new Set(activeLocationBarberIds);
    const barbersById = new Map(barbers.map((barber) => [barber.id, barber]));
    const active = barbers
      .filter((barber) => barber.isVisible !== false && activeLocationIds.has(barber.id))
      .map(({ id, name }) => ({ id, name }))
      .sort((left, right) => left.name.localeCompare(right.name, "pt"));
    const activeIds = new Set(active.map((barber) => barber.id));
    const historicalIds = new Set(
      appointments
        .filter(isOperationalAppointment)
        .filter((appointment) => {
          const appointmentDate = new Date(appointment.startTime);
          return appointmentDate >= start && appointmentDate < endExclusive;
        })
        .map((appointment) => appointment.barberId)
        .filter((barberId) => !activeIds.has(barberId)),
    );
    const historical = Array.from(historicalIds)
      .map((barberId) => {
        const barber = barbersById.get(barberId);
        return { id: barberId, name: barber?.name || `Barbeiro #${barberId}` };
      })
      .sort((left, right) => left.name.localeCompare(right.name, "pt"));

    res.json({ active, historical });
  });

  app.get("/api/admin/export", requireAuth, async (req, res) => {
    const { startDate, endDate, barberId } = req.query;
    const appSession = getAppSession(req);
    const isBarberSession = appSession.role === "barber";

    if (!startDate || !endDate) {
      return res.status(400).json({ message: "Datas de início e fim são obrigatórias" });
    }

    const startDateKey = String(startDate);
    const endDateKey = String(endDate);
    if (!isCalendarDate(startDateKey) || !isCalendarDate(endDateKey)) {
      return res.status(400).json({ message: "Datas inválidas" });
    }

    if (startDateKey > endDateKey) {
      return res.status(400).json({ message: "A data de início não pode ser posterior à data de fim" });
    }
    const { start } = getShopDateBounds(startDateKey);
    const { endExclusive } = getShopDateBounds(endDateKey);

    const hasSelectedBarber = Boolean(barberId && barberId !== "all");
    const parsedSelectedBarberId = hasSelectedBarber ? parsePositiveInteger(barberId) : undefined;
    if (hasSelectedBarber && parsedSelectedBarberId === null) {
      return res.status(400).json({ message: "Barbeiro inválido" });
    }
    if (isBarberSession && !appSession.barberId) {
      return res.status(401).json({ message: "Não autorizado" });
    }
    if (isBarberSession && parsedSelectedBarberId && parsedSelectedBarberId !== appSession.barberId) {
      return res.status(403).json({ message: "Não autorizado" });
    }
    const selectedBarberId = isBarberSession
      ? Number(appSession.barberId)
      : parsedSelectedBarberId ?? undefined;

    try {
      const locationId = Number(res.locals.locationId);
      const location = await getLocation(locationId, true);
      const [rawBarbers, rawServices, allAppointments, compensationRules, businessExpenses, activeLocationBarberIds] = await Promise.all([
        storage.getBarbers({ avatarReferences: true }),
        storage.getServices(),
        storage.getAppointmentsRange(selectedBarberId, startDateKey, endDateKey, locationId),
        storage.getBarberCompensationRules(selectedBarberId),
        storage.getBusinessExpenses({
          startDate: startDateKey,
          endDate: endDateKey,
          locationId,
          timeZone: location?.timezone,
        }),
        getBarberIdsForLocation(locationId),
      ]);
      const activeLocationBarberIdSet = new Set(activeLocationBarberIds);
      const barbersById = new Map(rawBarbers.map((barber) => [barber.id, barber]));
      const serviceNames = new Map(rawServices.map((service) => [service.id, service.name]));
      const servicePrices = new Map(rawServices.map((service) => [service.id, service.price]));
      const selectedBarber = selectedBarberId ? barbersById.get(selectedBarberId) : undefined;

      type ExportSummaryRow = {
        name: string;
        appointments: number;
        completed: number;
        booked: number;
        cancelled: number;
        lateCancelled: number;
        noShows: number;
        earnedCents: number;
        confirmedPaymentCents: number;
        realizedCents: number;
        cashCents: number;
        cardCents: number;
        voucherCents: number;
        giftCents: number;
        pendingPaymentCents: number;
        projectedCents: number;
      };

      type ExportDailyRow = ExportSummaryRow & {
        date: Date;
        key: string;
      };

      const createSummaryRow = (name: string): ExportSummaryRow => ({
        name,
        appointments: 0,
        completed: 0,
        booked: 0,
        cancelled: 0,
        lateCancelled: 0,
        noShows: 0,
        earnedCents: 0,
        confirmedPaymentCents: 0,
        realizedCents: 0,
        cashCents: 0,
        cardCents: 0,
        voucherCents: 0,
        giftCents: 0,
        pendingPaymentCents: 0,
        projectedCents: 0,
      });

      const addAppointmentToSummary = (
        summary: ExportSummaryRow,
        appointment: Appointment,
        financial: AppointmentFinancialResult,
        scope: "appointment" | "service" = "appointment",
      ) => {
        const serviceLine = financial.lines.find((line) => line.kind === "service");
        const amountCents = scope === "service"
          ? financial.serviceAmountCents
          : financial.totalAmountCents;
        const realizedCents = scope === "service"
          ? serviceLine?.realizedAmountCents ?? 0
          : financial.realizedAmountCents;
        const projectedCents = appointment.status === "booked" ? amountCents : 0;
        summary.appointments += 1;
        if (appointment.status === "completed") {
          const paymentMethod = appointment.paymentMethod || "pending";
          summary.completed += 1;
          summary.earnedCents += amountCents;
          summary.realizedCents += realizedCents;
          if (paymentMethod === "cash") {
            summary.cashCents += amountCents;
            summary.confirmedPaymentCents += amountCents;
          } else if (paymentMethod === "card") {
            summary.cardCents += amountCents;
            summary.confirmedPaymentCents += amountCents;
          } else if (paymentMethod === "voucher") summary.voucherCents += amountCents;
          else if (paymentMethod === "gift") summary.giftCents += amountCents;
          else summary.pendingPaymentCents += amountCents;
        }
        if (appointment.status === "booked") {
          summary.booked += 1;
          summary.projectedCents += projectedCents;
        }
        if (appointment.status === "cancelled") summary.cancelled += 1;
        if (appointment.status === "late_cancelled") summary.lateCancelled += 1;
        if (appointment.status === "no_show") summary.noShows += 1;
      };

      const rangeAppointments = allAppointments
        .filter(isOperationalAppointment)
        .filter((appointment) => {
          const appointmentDate = new Date(appointment.startTime);
          return appointmentDate >= start && appointmentDate < endExclusive;
        })
        .sort((left, right) => new Date(left.startTime).getTime() - new Date(right.startTime).getTime());

      if (!isBarberSession && selectedBarberId) {
        const isActiveAtLocation = activeLocationBarberIdSet.has(selectedBarberId)
          && selectedBarber?.isVisible !== false;
        if (!isActiveAtLocation && rangeAppointments.length === 0) {
          return res.status(400).json({
            message: "Este barbeiro não está ativo nesta loja nem tem movimentos no período selecionado.",
          });
        }
      }

      const appointmentExtras = await storage.getAppointmentExtras(
        rangeAppointments.map((appointment) => appointment.id),
      );
      const reportFinancials = calculateAppointmentsFinancials({
        appointments: rangeAppointments,
        appointmentExtras,
        servicePrices,
        compensationRules,
      });
      const formatExtraAmount = (amountCents: number) =>
        `${(amountCents / 100).toFixed(2).replace(".", ",")} €`;
      const describeExtras = (financial: AppointmentFinancialResult) => {
        const labels = financial.lines
          .filter((line) => line.kind === "extra")
          .map((line) => `${line.nameSnapshot || "Extra"} (${formatExtraAmount(line.amountCents)})`);
        return labels.length > 0 ? labels.join("; ") : null;
      };
      const appointmentsById = new Map(rangeAppointments.map((appointment) => [appointment.id, appointment]));
      const compensationRulesById = new Map(compensationRules.map((rule) => [rule.id, rule]));
      const completedServiceAmountCents = reportFinancials.appointments.reduce(
        (total, financial) => total + (appointmentsById.get(financial.appointmentId)?.status === "completed"
          ? financial.serviceAmountCents
          : 0),
        0,
      );
      const completedExtrasAmountCents = reportFinancials.appointments.reduce(
        (total, financial) => total + (appointmentsById.get(financial.appointmentId)?.status === "completed"
          ? financial.extrasAmountCents
          : 0),
        0,
      );
      const giftServiceAmountCents = reportFinancials.appointments.reduce(
        (total, financial) => total + (appointmentsById.get(financial.appointmentId)?.status === "completed"
          && appointmentsById.get(financial.appointmentId)?.paymentMethod === "gift"
          ? financial.serviceAmountCents
          : 0),
        0,
      );
      const giftExtrasAmountCents = reportFinancials.appointments.reduce(
        (total, financial) => total + (appointmentsById.get(financial.appointmentId)?.status === "completed"
          && appointmentsById.get(financial.appointmentId)?.paymentMethod === "gift"
          ? financial.extrasAmountCents
          : 0),
        0,
      );

      const totalSummary = createSummaryRow("Total geral");
      const barberSummaryMap = new Map<number, ExportSummaryRow>();
      const serviceSummaryMap = new Map<string, ExportSummaryRow>();
      const dailySummaryMap = new Map<string, ExportDailyRow>();
      const compensationSummaryMap = new Map<number, {
        barberName: string;
        completed: number;
        realizedCents: number;
        commissionCents: number;
        chairRentCents: number;
        barberEstimatedCents: number;
        shopEstimatedCents: number;
        models: Set<string>;
      }>();

      createDashboardDays(startDateKey, endDateKey).forEach((day) => {
        dailySummaryMap.set(day.key, {
          ...createSummaryRow(day.label),
          date: calendarDateKeyToExcelDate(day.key),
          key: day.key,
        });
      });

      rangeAppointments.forEach((appointment) => {
        const financial = reportFinancials.byAppointmentId.get(appointment.id)!;
        const barber = barbersById.get(appointment.barberId);
        const serviceName = resolveAppointmentServiceName(appointment, serviceNames, "Serviço desconhecido");
        const serviceKey = JSON.stringify([appointment.serviceId, serviceName]);
        const dateKey = getShopDateParts(new Date(appointment.startTime)).dateKey;
        const barberSummary = barberSummaryMap.get(appointment.barberId) || createSummaryRow(barber?.name || "Barbeiro desconhecido");
        const serviceSummary = serviceSummaryMap.get(serviceKey) || createSummaryRow(serviceName);
        const dailySummary = dailySummaryMap.get(dateKey);

        addAppointmentToSummary(totalSummary, appointment, financial);
        addAppointmentToSummary(barberSummary, appointment, financial);
        addAppointmentToSummary(serviceSummary, appointment, financial, "service");
        if (dailySummary) addAppointmentToSummary(dailySummary, appointment, financial);

        if (appointment.status === "completed") {
          const compensationSummary = compensationSummaryMap.get(appointment.barberId) || {
            barberName: barber?.name || "Barbeiro desconhecido",
            completed: 0,
            realizedCents: 0,
            commissionCents: 0,
            chairRentCents: 0,
            barberEstimatedCents: 0,
            shopEstimatedCents: 0,
            models: new Set<string>(),
          };

          compensationSummary.completed += 1;
          compensationSummary.realizedCents += financial.realizedAmountCents;
          compensationSummary.commissionCents += financial.commissionAmountCents;
          compensationSummary.chairRentCents += financial.chairRentAmountCents;
          compensationSummary.barberEstimatedCents += financial.barberAmountCents;
          compensationSummary.shopEstimatedCents += financial.establishmentAmountCents;
          compensationSummary.models.add(getCompensationModelLabel(financial.compensationModel));

          compensationSummaryMap.set(appointment.barberId, compensationSummary);
        }

        barberSummaryMap.set(appointment.barberId, barberSummary);
        serviceSummaryMap.set(serviceKey, serviceSummary);
      });

      const averageTicketEuros = totalSummary.completed
        ? centsToEuros(Math.round(totalSummary.realizedCents / totalSummary.completed))
        : 0;
      const barberPayoutCents = Array.from(compensationSummaryMap.values())
        .reduce((total, item) => total + item.barberEstimatedCents, 0);
      const shopCompensationCents = Array.from(compensationSummaryMap.values())
        .reduce((total, item) => total + item.shopEstimatedCents, 0);
      const chairRentIncomeCents = Array.from(compensationSummaryMap.values())
        .reduce((total, item) => total + item.chairRentCents, 0);
      const businessExpensesCents = businessExpenses
        .reduce((total, expense) => total + expense.amountCents, 0);
      const estimatedResultCents = totalSummary.realizedCents - barberPayoutCents - businessExpensesCents;
      const getCompensationSummaryForBarber = (barberId: number) => compensationSummaryMap.get(barberId);
      const getCompensationModelsForBarber = (barberId: number) => {
        const compensationSummary = getCompensationSummaryForBarber(barberId);
        return compensationSummary ? Array.from(compensationSummary.models).join(" + ") : "Sem serviços concluídos";
      };
      const completionRate = totalSummary.appointments
        ? totalSummary.completed / totalSummary.appointments
        : 0;
      const riskRate = totalSummary.appointments
        ? (totalSummary.noShows + totalSummary.lateCancelled) / totalSummary.appointments
        : 0;

      const workbook = new ExcelJS.Workbook();
      workbook.creator = process.env.SHOP_NAME?.trim() || "Baptista Barber Shop";
      workbook.created = new Date();
      workbook.modified = new Date();

      const currencyFormat = '€ #,##0.00;[Red]-€ #,##0.00';
      const percentFormat = "0.0%";
      const dateFormat = "dd/mm/yyyy";
      const dateTimeFormat = "dd/mm/yyyy hh:mm";
      const headerFill: ExcelJS.Fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF111827" },
      };

      const styleHeaderRow = (sheet: ExcelJS.Worksheet, rowNumber = 1) => {
        const row = sheet.getRow(rowNumber);
        row.font = { bold: true, color: { argb: "FFFFFFFF" } };
        row.fill = headerFill;
        row.alignment = { vertical: "middle" };
        row.height = 22;
      };

      const finishTableSheet = (
        sheet: ExcelJS.Worksheet,
        widths: number[],
        numberFormats: Record<number, string> = {},
      ) => {
        sheet.views = [{ state: "frozen", ySplit: 1 }];
        styleHeaderRow(sheet);
        widths.forEach((width, index) => {
          sheet.getColumn(index + 1).width = width;
        });
        Object.entries(numberFormats).forEach(([columnIndex, numberFormat]) => {
          sheet.getColumn(Number(columnIndex)).numFmt = numberFormat;
        });
        sheet.eachRow((row) => {
          row.eachCell((cell) => {
            cell.border = {
              top: { style: "thin", color: { argb: "FFE5E7EB" } },
              left: { style: "thin", color: { argb: "FFE5E7EB" } },
              bottom: { style: "thin", color: { argb: "FFE5E7EB" } },
              right: { style: "thin", color: { argb: "FFE5E7EB" } },
            };
            cell.alignment = { vertical: "middle" };
          });
        });
      };

      const addTable = (
        sheet: ExcelJS.Worksheet,
        name: string,
        headers: string[],
        rows: Array<Array<string | number | Date | null>>,
      ) => {
        sheet.addTable({
          name,
          ref: "A1",
          headerRow: true,
          totalsRow: false,
          style: {
            theme: "TableStyleMedium2",
            showRowStripes: true,
          },
          columns: headers.map((header) => ({ name: header, filterButton: true })),
          rows,
        });
      };

      if (isBarberSession) {
        const barberName = selectedBarber?.name || "Barbeiro";
        const barberWorkbook = workbook;

        const ownSummarySheet = barberWorkbook.addWorksheet("Resumo");
        ownSummarySheet.mergeCells("A1:B1");
        ownSummarySheet.getCell("A1").value = "Resumo do barbeiro";
        ownSummarySheet.getCell("A1").font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } };
        ownSummarySheet.getCell("A1").fill = headerFill;
        ownSummarySheet.getRow(1).height = 28;
        ownSummarySheet.addRows([
          ["Período", `${formatCalendarDateKey(startDateKey)} a ${formatCalendarDateKey(endDateKey)}`],
          ["Barbeiro", barberName],
          ["", ""],
          ["Marcações no período", totalSummary.appointments],
          ["Concluídas", totalSummary.completed],
          ["Marcadas", totalSummary.booked],
          ["Canceladas", totalSummary.cancelled],
          ["Cancelamentos tardios", totalSummary.lateCancelled],
          ["Faltas", totalSummary.noShows],
          ["", ""],
          ["Receita realizada", centsToEuros(totalSummary.realizedCents)],
          ["Receita prevista em agenda", centsToEuros(totalSummary.projectedCents)],
          ["Ticket médio realizado", averageTicketEuros],
          ["Taxa de conclusão", completionRate],
          ["Taxa de risco", riskRate],
        ]);
        ownSummarySheet.getColumn(1).width = 34;
        ownSummarySheet.getColumn(2).width = 42;
        ownSummarySheet.eachRow((row, rowNumber) => {
          if (rowNumber > 1) {
            const label = String(row.getCell(1).value || "");
            row.getCell(1).font = { bold: true };
            if (["Receita realizada", "Receita prevista em agenda", "Ticket médio realizado"].includes(label)) {
              row.getCell(2).numFmt = currencyFormat;
            }
            if (["Taxa de conclusão", "Taxa de risco"].includes(label)) {
              row.getCell(2).numFmt = percentFormat;
            }
            row.eachCell((cell) => {
              cell.border = {
                top: { style: "thin", color: { argb: "FFE5E7EB" } },
                left: { style: "thin", color: { argb: "FFE5E7EB" } },
                bottom: { style: "thin", color: { argb: "FFE5E7EB" } },
                right: { style: "thin", color: { argb: "FFE5E7EB" } },
              };
              cell.alignment = { vertical: "middle" };
            });
          }
        });

        const ownDailySheet = barberWorkbook.addWorksheet("Resumo diário");
        addTable(
          ownDailySheet,
          "ResumoDiarioBarbeiro",
          ["Data", "Total marcações", "Concluídas", "Marcadas", "Canceladas", "Cancelamentos tardios", "Faltas", "Receita realizada (€)", "Receita prevista (€)", "Ticket médio (€)", "Taxa conclusão"],
          Array.from(dailySummaryMap.values()).map((item) => [
            item.date,
            item.appointments,
            item.completed,
            item.booked,
            item.cancelled,
            item.lateCancelled,
            item.noShows,
            centsToEuros(item.realizedCents),
            centsToEuros(item.projectedCents),
            item.completed ? centsToEuros(Math.round(item.realizedCents / item.completed)) : 0,
            item.appointments ? item.completed / item.appointments : 0,
          ]),
        );
        finishTableSheet(ownDailySheet, [14, 17, 13, 12, 12, 22, 10, 20, 20, 16, 16], {
          1: dateFormat,
          8: currencyFormat,
          9: currencyFormat,
          10: currencyFormat,
          11: percentFormat,
        });

        const ownServiceSheet = barberWorkbook.addWorksheet("Resumo por Serviço");
        addTable(
          ownServiceSheet,
          "ResumoPorServicoBarbeiro",
          ["Serviço", "Total marcações", "Concluídas", "Marcadas", "Canceladas", "Cancelamentos tardios", "Faltas", "Receita realizada (€)", "Receita prevista (€)", "Ticket médio (€)", "Taxa conclusão"],
          Array.from(serviceSummaryMap.values())
            .sort((left, right) => right.realizedCents - left.realizedCents || right.appointments - left.appointments)
            .map((item) => [
              item.name,
              item.appointments,
              item.completed,
              item.booked,
              item.cancelled,
              item.lateCancelled,
              item.noShows,
              centsToEuros(item.realizedCents),
              centsToEuros(item.projectedCents),
              item.completed ? centsToEuros(Math.round(item.realizedCents / item.completed)) : 0,
              item.appointments ? item.completed / item.appointments : 0,
            ]),
        );
        finishTableSheet(ownServiceSheet, [28, 17, 13, 12, 12, 22, 10, 20, 20, 16, 16], {
          8: currencyFormat,
          9: currencyFormat,
          10: currencyFormat,
          11: percentFormat,
        });

        const ownDetailSheet = barberWorkbook.addWorksheet("Detalhe");
        addTable(
          ownDetailSheet,
          "DetalheBarbeiro",
          [
            "Data",
            "Dia da semana",
            "Hora",
            "Fim",
            "Cliente",
            "Serviço",
            "Duração (min)",
            "Estado",
            "Método de pagamento",
            "Valor serviço (€)",
            "Extras",
            "Valor extras (€)",
            "Total cobrado (€)",
            "Valor realizado (€)",
            "Receita prevista (€)",
            "Criada em",
          ],
          rangeAppointments.map((appointment) => {
            const startTime = new Date(appointment.startTime);
            const endTime = new Date(startTime.getTime() + appointment.durationMinutes * 60000);
            const financial = reportFinancials.byAppointmentId.get(appointment.id)!;

            return [
              toExcelShopDateTime(startTime),
              shopWeekdayFormatter.format(startTime),
              formatShopTime(startTime),
              formatShopTime(endTime),
              appointment.customerName,
              resolveAppointmentServiceName(appointment, serviceNames, "Serviço desconhecido"),
              appointment.durationMinutes,
              getAppointmentStatusLabel(appointment.status),
              getAppointmentPaymentMethodLabel(appointment.paymentMethod),
              centsToEuros(financial.serviceAmountCents),
              describeExtras(financial),
              centsToEuros(financial.extrasAmountCents),
              centsToEuros(financial.totalAmountCents),
              centsToEuros(financial.realizedAmountCents),
              centsToEuros(financial.projectedAmountCents),
              appointment.createdAt ? toExcelShopDateTime(new Date(appointment.createdAt)) : null,
            ];
          }),
        );
        finishTableSheet(ownDetailSheet, [14, 18, 10, 10, 26, 28, 14, 22, 22, 18, 48, 18, 18, 20, 20, 18], {
          1: dateFormat,
          10: currencyFormat,
          12: currencyFormat,
          13: currencyFormat,
          14: currencyFormat,
          15: currencyFormat,
          16: dateTimeFormat,
        });

        const fileName = `Relatório_${barberName.replace(/\s+/g, "_")}_${formatCalendarDateKey(startDateKey, "-")}_a_${formatCalendarDateKey(endDateKey, "-")}.xlsx`;
        const fallbackFileName = fileName.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.setHeader("Content-Disposition", `attachment; filename="${fallbackFileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);

        await barberWorkbook.xlsx.write(res);
        res.end();
        return;
      }

      const summarySheet = workbook.addWorksheet("Resumo Geral");
      summarySheet.mergeCells("A1:B1");
      summarySheet.getCell("A1").value = "Relatório de gestão";
      summarySheet.getCell("A1").font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } };
      summarySheet.getCell("A1").fill = headerFill;
      summarySheet.getCell("A1").alignment = { vertical: "middle" };
      summarySheet.getRow(1).height = 28;
      summarySheet.addRows([
        ["Período", `${formatCalendarDateKey(startDateKey)} a ${formatCalendarDateKey(endDateKey)}`],
        ["Barbeiro", selectedBarber?.name || "Todos os barbeiros"],
        ["", ""],
        ["Atividade", ""],
        ["Marcações no período", totalSummary.appointments],
        ["Concluídas", totalSummary.completed],
        ["Marcadas", totalSummary.booked],
        ["Canceladas", totalSummary.cancelled],
        ["Cancelamentos tardios", totalSummary.lateCancelled],
        ["Faltas", totalSummary.noShows],
        ["", ""],
        ["Receita recebida", ""],
        ["Receita realizada", centsToEuros(totalSummary.realizedCents)],
        ["Receita em dinheiro", centsToEuros(totalSummary.cashCents)],
        ["Receita em multibanco", centsToEuros(totalSummary.cardCents)],
        ["Valor coberto por Vale/Cupão", centsToEuros(totalSummary.voucherCents)],
        ["Ofertas (valor de tabela)", centsToEuros(totalSummary.giftCents)],
        ["Pagamentos por confirmar", centsToEuros(totalSummary.pendingPaymentCents)],
        ["Receita prevista em agenda", centsToEuros(totalSummary.projectedCents)],
        ["", ""],
        ["Acertos com barbeiros", ""],
        ["Aluguer de cadeira recebido pela barbearia", centsToEuros(chairRentIncomeCents)],
        ["Valor líquido estimado dos barbeiros", centsToEuros(barberPayoutCents)],
        ["Valor estimado da barbearia antes de despesas", centsToEuros(shopCompensationCents)],
        ["", ""],
        ["Despesas e resultado", ""],
        ["Despesas operacionais", centsToEuros(businessExpensesCents)],
        ["Resultado estimado", centsToEuros(estimatedResultCents)],
        ["", ""],
        ["Indicadores", ""],
        ["Ticket médio realizado", averageTicketEuros],
        ["Taxa de conclusão", completionRate],
        ["Taxa de risco", riskRate],
        ["Nota", "No modelo de aluguer de cadeira, a renda é uma receita fixa da barbearia e um acerto/custo do barbeiro. As despesas operacionais são apenas custos registados do salão."],
      ]);
      summarySheet.getColumn(1).width = 42;
      summarySheet.getColumn(2).width = 58;
      summarySheet.eachRow((row, rowNumber) => {
        if (rowNumber > 1) {
          const label = String(row.getCell(1).value || "");
          const isSection = Boolean(label) && !row.getCell(2).value && rowNumber > 3;
          row.getCell(1).font = { bold: true, color: isSection ? { argb: "FF111827" } : undefined };
          if (isSection) {
            row.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
            row.getCell(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
          }
          if ([
            "Receita realizada",
            "Receita em dinheiro",
            "Receita em multibanco",
            "Valor coberto por Vale/Cupão",
            "Ofertas (valor de tabela)",
            "Pagamentos por confirmar",
            "Receita prevista em agenda",
            "Aluguer de cadeira recebido pela barbearia",
            "Valor líquido estimado dos barbeiros",
            "Valor estimado da barbearia antes de despesas",
            "Despesas operacionais",
            "Resultado estimado",
            "Ticket médio realizado",
          ].includes(label)) {
            row.getCell(2).numFmt = currencyFormat;
          }
          if (["Taxa de conclusão", "Taxa de risco"].includes(label)) {
            row.getCell(2).numFmt = percentFormat;
          }
          row.eachCell((cell) => {
            cell.border = {
              top: { style: "thin", color: { argb: "FFE5E7EB" } },
              left: { style: "thin", color: { argb: "FFE5E7EB" } },
              bottom: { style: "thin", color: { argb: "FFE5E7EB" } },
              right: { style: "thin", color: { argb: "FFE5E7EB" } },
            };
            cell.alignment = { vertical: "middle", wrapText: label === "Nota" };
          });
        }
      });

      const summaryHeaders = [
        "Nome",
        "Total marcações",
        "Concluídas",
        "Marcadas",
        "Canceladas",
        "Cancelamentos tardios",
        "Faltas",
        "Receita realizada (€)",
        "Dinheiro (€)",
        "Multibanco (€)",
        "Vale/Cupão (€)",
        "Ofertas (€)",
        "Por confirmar (€)",
        "Receita prevista (€)",
        "Ticket médio (€)",
        "Taxa conclusão",
      ];
      const summaryToRow = (item: ExportSummaryRow) => [
        item.name,
        item.appointments,
        item.completed,
        item.booked,
        item.cancelled,
        item.lateCancelled,
        item.noShows,
        centsToEuros(item.realizedCents),
        centsToEuros(item.cashCents),
        centsToEuros(item.cardCents),
        centsToEuros(item.voucherCents),
        centsToEuros(item.giftCents),
        centsToEuros(item.pendingPaymentCents),
        centsToEuros(item.projectedCents),
        item.completed ? centsToEuros(Math.round(item.realizedCents / item.completed)) : 0,
        item.appointments ? item.completed / item.appointments : 0,
      ];

      const barberSheet = workbook.addWorksheet("Resumo por Barbeiro");
      addTable(
        barberSheet,
        "ResumoPorBarbeiro",
        [
          "Barbeiro",
          "Modelo financeiro",
          "Total marcações",
          "Concluídas",
          "Receita realizada (€)",
          "Dinheiro (€)",
          "Multibanco (€)",
          "Vale/Cupão (€)",
          "Ofertas (€)",
          "Por confirmar (€)",
          "Receita prevista (€)",
          "Valor líquido estimado do barbeiro (€)",
          "Aluguer de cadeira - receita da barbearia (€)",
          "Valor estimado da barbearia antes de despesas (€)",
          "Ticket médio (€)",
          "Taxa conclusão",
        ],
        Array.from(barberSummaryMap.values())
          .sort((left, right) => right.realizedCents - left.realizedCents || right.appointments - left.appointments)
          .map((item) => {
            const barberEntry = Array.from(barberSummaryMap.entries()).find(([, summary]) => summary === item);
            const barberId = barberEntry?.[0] || 0;
            const compensationSummary = getCompensationSummaryForBarber(barberId);
            return [
              item.name,
              getCompensationModelsForBarber(barberId),
              item.appointments,
              item.completed,
              centsToEuros(item.realizedCents),
              centsToEuros(item.cashCents),
              centsToEuros(item.cardCents),
              centsToEuros(item.voucherCents),
              centsToEuros(item.giftCents),
              centsToEuros(item.pendingPaymentCents),
              centsToEuros(item.projectedCents),
              centsToEuros(compensationSummary?.barberEstimatedCents || 0),
              centsToEuros(compensationSummary?.chairRentCents || 0),
              centsToEuros(compensationSummary?.shopEstimatedCents || 0),
              item.completed ? centsToEuros(Math.round(item.realizedCents / item.completed)) : 0,
              item.appointments ? item.completed / item.appointments : 0,
            ];
          }),
      );
      finishTableSheet(barberSheet, [26, 26, 17, 13, 20, 16, 18, 18, 16, 18, 20, 28, 30, 32, 16, 16], {
        5: currencyFormat,
        6: currencyFormat,
        7: currencyFormat,
        8: currencyFormat,
        9: currencyFormat,
        10: currencyFormat,
        11: currencyFormat,
        12: currencyFormat,
        13: currencyFormat,
        14: currencyFormat,
        15: currencyFormat,
        16: percentFormat,
      });

      const serviceSheet = workbook.addWorksheet("Resumo por Serviço");
      addTable(
        serviceSheet,
        "ResumoPorServico",
        summaryHeaders,
        Array.from(serviceSummaryMap.values())
          .sort((left, right) => right.realizedCents - left.realizedCents || right.appointments - left.appointments)
          .map(summaryToRow),
      );
      finishTableSheet(serviceSheet, [28, 17, 13, 12, 12, 22, 10, 20, 16, 18, 18, 16, 18, 20, 16, 16], {
        8: currencyFormat,
        9: currencyFormat,
        10: currencyFormat,
        11: currencyFormat,
        12: currencyFormat,
        13: currencyFormat,
        14: currencyFormat,
        15: currencyFormat,
        16: percentFormat,
      });

      const dailySheet = workbook.addWorksheet("Resumo diário");
      addTable(
        dailySheet,
        "ResumoDiario",
        ["Data", ...summaryHeaders.slice(1)],
        Array.from(dailySummaryMap.values()).map((item) => [
          item.date,
          item.appointments,
          item.completed,
          item.booked,
          item.cancelled,
          item.lateCancelled,
          item.noShows,
          centsToEuros(item.realizedCents),
          centsToEuros(item.cashCents),
          centsToEuros(item.cardCents),
          centsToEuros(item.voucherCents),
          centsToEuros(item.giftCents),
          centsToEuros(item.pendingPaymentCents),
          centsToEuros(item.projectedCents),
          item.completed ? centsToEuros(Math.round(item.realizedCents / item.completed)) : 0,
          item.appointments ? item.completed / item.appointments : 0,
        ]),
      );
      finishTableSheet(dailySheet, [14, 17, 13, 12, 12, 22, 10, 20, 16, 18, 18, 16, 18, 20, 16, 16], {
        1: dateFormat,
        8: currencyFormat,
        9: currencyFormat,
        10: currencyFormat,
        11: currencyFormat,
        12: currencyFormat,
        13: currencyFormat,
        14: currencyFormat,
        15: currencyFormat,
        16: percentFormat,
      });

      const compensationSheet = workbook.addWorksheet("Acertos Barbeiros");
      addTable(
        compensationSheet,
        "AcertosBarbeiros",
        [
          "Barbeiro",
          "Modelo aplicado",
          "Serviços concluídos",
          "Receita concluída (€)",
          "Comissões do barbeiro (€)",
          "Aluguer de cadeira - receita da barbearia (€)",
          "Valor líquido estimado do barbeiro (€)",
          "Valor estimado da barbearia antes de despesas (€)",
          "Nota",
        ],
        Array.from(compensationSummaryMap.values())
          .sort((left, right) => right.realizedCents - left.realizedCents || left.barberName.localeCompare(right.barberName))
          .map((item) => [
            item.barberName,
            Array.from(item.models).join(" + "),
            item.completed,
            centsToEuros(item.realizedCents),
            centsToEuros(item.commissionCents),
            centsToEuros(item.chairRentCents),
            centsToEuros(item.barberEstimatedCents),
            centsToEuros(item.shopEstimatedCents),
            "Aluguer de cadeira entra como receita da barbearia e reduz o valor líquido do barbeiro. É contado uma vez por período trabalhado no intervalo exportado.",
          ]),
      );
      finishTableSheet(compensationSheet, [24, 30, 20, 22, 26, 24, 28, 30, 72], {
        4: currencyFormat,
        5: currencyFormat,
        6: currencyFormat,
        7: currencyFormat,
        8: currencyFormat,
      });

      const expensesSheet = workbook.addWorksheet("Despesas");
      addTable(
        expensesSheet,
        "Despesas",
        [
          "Data",
          "Categoria",
          "Descrição",
          "Valor (€)",
          "Recorrência",
          "Notas",
        ],
        businessExpenses
          .sort((left, right) => new Date(left.expenseDate).getTime() - new Date(right.expenseDate).getTime())
          .map((expense) => [
            toExcelShopDateTime(new Date(expense.expenseDate)),
            getBusinessExpenseCategoryLabel(expense.category),
            expense.description,
            centsToEuros(expense.amountCents),
            getBusinessExpenseRecurrenceLabel(expense.recurrence),
            expense.notes || "",
          ]),
      );
      finishTableSheet(expensesSheet, [14, 24, 34, 16, 16, 48], {
        1: dateFormat,
        4: currencyFormat,
      });

      const financialSheet = workbook.addWorksheet("Resumo Financeiro");
      financialSheet.mergeCells("A1:B1");
      financialSheet.getCell("A1").value = "Resumo financeiro";
      financialSheet.getCell("A1").font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } };
      financialSheet.getCell("A1").fill = headerFill;
      financialSheet.getRow(1).height = 28;
      financialSheet.addRows([
        ["Período", `${formatCalendarDateKey(startDateKey)} a ${formatCalendarDateKey(endDateKey)}`],
        ["", ""],
        ["Receita recebida", ""],
        ["Receita concluída", centsToEuros(totalSummary.realizedCents)],
        ["Receita em dinheiro", centsToEuros(totalSummary.cashCents)],
        ["Receita em multibanco", centsToEuros(totalSummary.cardCents)],
        ["Valor coberto por Vale/Cupão", centsToEuros(totalSummary.voucherCents)],
        ["Ofertas (valor de tabela)", centsToEuros(totalSummary.giftCents)],
        ["Pagamentos por confirmar", centsToEuros(totalSummary.pendingPaymentCents)],
        ["Receita prevista em agenda", centsToEuros(totalSummary.projectedCents)],
        ["", ""],
        ["Acertos com barbeiros", ""],
        ["Aluguer de cadeira recebido pela barbearia", centsToEuros(chairRentIncomeCents)],
        ["Valor líquido estimado dos barbeiros", centsToEuros(barberPayoutCents)],
        ["Valor estimado da barbearia antes de despesas", centsToEuros(shopCompensationCents)],
        ["", ""],
        ["Despesas e resultado", ""],
        ["Despesas registadas", centsToEuros(businessExpensesCents)],
        ["Resultado estimado após despesas", centsToEuros(estimatedResultCents)],
        ["", ""],
        ["Nota", "No modelo de comissão, o barbeiro recebe a percentagem definida. No modelo de aluguer de cadeira, o barbeiro fica com a receita dos serviços e paga a renda ao salão; essa renda aparece como receita da barbearia, não como despesa operacional."],
      ]);
      financialSheet.getColumn(1).width = 42;
      financialSheet.getColumn(2).width = 64;
      financialSheet.eachRow((row, rowNumber) => {
        if (rowNumber > 1) {
          const label = String(row.getCell(1).value || "");
          const isSection = Boolean(label) && !row.getCell(2).value && rowNumber > 3;
          row.getCell(1).font = { bold: true, color: isSection ? { argb: "FF111827" } : undefined };
          if (isSection) {
            row.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
            row.getCell(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
          }
          if ([
            "Receita concluída",
            "Receita em dinheiro",
            "Receita em multibanco",
            "Valor coberto por Vale/Cupão",
            "Ofertas (valor de tabela)",
            "Pagamentos por confirmar",
            "Receita prevista em agenda",
            "Aluguer de cadeira recebido pela barbearia",
            "Valor líquido estimado dos barbeiros",
            "Valor estimado da barbearia antes de despesas",
            "Despesas registadas",
            "Resultado estimado após despesas",
          ].includes(label)) {
            row.getCell(2).numFmt = currencyFormat;
          }
          row.eachCell((cell) => {
            cell.border = {
              top: { style: "thin", color: { argb: "FFE5E7EB" } },
              left: { style: "thin", color: { argb: "FFE5E7EB" } },
              bottom: { style: "thin", color: { argb: "FFE5E7EB" } },
              right: { style: "thin", color: { argb: "FFE5E7EB" } },
            };
            cell.alignment = { vertical: "middle", wrapText: label === "Nota" };
          });
        }
      });

      const detailSheet = workbook.addWorksheet("Detalhe Completo");
      const detailHeaders = [
        "Data",
        "Dia da semana",
        "Hora",
        "Fim",
        "Barbeiro",
        "Cliente",
        "Serviço",
        "Duração (min)",
        "Estado",
        "Método de pagamento",
        "Valor serviço (€)",
        "Valor recebido (€)",
        "Receita prevista (€)",
        "Modelo financeiro",
        "Comissão (%)",
        "Valor barbeiro (€)",
        "Valor barbearia (€)",
        "Criada em",
      ];
      addTable(
        detailSheet,
        "DetalheCompleto",
        detailHeaders,
        rangeAppointments.map((appointment) => {
          const startTime = new Date(appointment.startTime);
          const endTime = new Date(startTime.getTime() + appointment.durationMinutes * 60000);
          const barber = barbersById.get(appointment.barberId);
          const financial = reportFinancials.byAppointmentId.get(appointment.id)!;
          const compensationRule = compensationRulesById.get(financial.compensationRuleId)
            || defaultCompensationRule(appointment.barberId);
          const commissionRate = financial.compensationModel === "commission"
            ? (compensationRule.commissionPercent || 0) / 100
            : null;

          return [
            toExcelShopDateTime(startTime),
            shopWeekdayFormatter.format(startTime),
            formatShopTime(startTime),
            formatShopTime(endTime),
            barber?.name || "Barbeiro desconhecido",
            appointment.customerName,
            resolveAppointmentServiceName(appointment, serviceNames, "Serviço desconhecido"),
            appointment.durationMinutes,
            getAppointmentStatusLabel(appointment.status),
            getAppointmentPaymentMethodLabel(appointment.paymentMethod),
            centsToEuros(financial.serviceAmountCents),
            centsToEuros(financial.receivedAmountCents),
            centsToEuros(financial.projectedAmountCents),
            getCompensationModelLabel(financial.compensationModel),
            commissionRate,
            centsToEuros(financial.barberAmountCents),
            centsToEuros(financial.establishmentAmountCents),
            appointment.createdAt ? toExcelShopDateTime(new Date(appointment.createdAt)) : null,
          ];
        }),
      );
      finishTableSheet(detailSheet, [14, 18, 10, 10, 24, 26, 28, 14, 22, 22, 18, 20, 20, 26, 14, 20, 22, 18], {
        1: dateFormat,
        11: currencyFormat,
        12: currencyFormat,
        13: currencyFormat,
        15: percentFormat,
        16: currencyFormat,
        17: currencyFormat,
        18: dateTimeFormat,
      });

      // The accounting export deliberately replaces the former multi-sheet
      // management workbook with three traceable views. Clearing the draft
      // sheets also prevents empty strings from being serialized as shared
      // string indexes (the source of the stray numeric values in some readers).
      [...workbook.worksheets].forEach((sheet) => workbook.removeWorksheet(sheet.id));

      const shopName = process.env.SHOP_NAME?.trim() || "Baptista Barber Shop";
      const reportPeriod = `${formatCalendarDateKey(startDateKey)} a ${formatCalendarDateKey(endDateKey)}`;
      const reportFilter = selectedBarber?.name
        || (selectedBarberId ? `Barbeiro #${selectedBarberId}` : "Todos os barbeiros");
      const includesShopExpenses = selectedBarberId === undefined;
      const cashBalanceAfterExpensesCents = totalSummary.confirmedPaymentCents - businessExpensesCents;
      const styleReportTitle = (sheet: ExcelJS.Worksheet, range: string, title: string) => {
        sheet.mergeCells(range);
        const titleCell = sheet.getCell(range.split(":")[0]);
        titleCell.value = title;
        titleCell.font = { bold: true, size: 16, color: { argb: "FF111827" } };
        titleCell.alignment = { vertical: "middle" };
        titleCell.border = { bottom: { style: "medium", color: { argb: "FFC8A34E" } } };
        titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFFFF" } };
        sheet.getRow(Number(titleCell.row)).height = 28;
      };
      const styleSection = (sheet: ExcelJS.Worksheet, rowNumber: number, lastColumn: number) => {
        const row = sheet.getRow(rowNumber);
        row.font = { bold: true, color: { argb: "FF111827" } };
        row.height = 22;
        for (let column = 1; column <= lastColumn; column += 1) {
          row.getCell(column).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
          row.getCell(column).border = { bottom: { style: "thin", color: { argb: "FFD1D5DB" } } };
        }
      };
      const styleReportTable = (
        sheet: ExcelJS.Worksheet,
        headerRow: number,
        widths: number[],
        numberFormats: Record<number, string> = {},
      ) => {
        sheet.views = [{ state: "frozen", ySplit: headerRow, showGridLines: false }];
        styleHeaderRow(sheet, headerRow);
        widths.forEach((width, index) => {
          sheet.getColumn(index + 1).width = width;
        });
        Object.entries(numberFormats).forEach(([columnIndex, numberFormat]) => {
          sheet.getColumn(Number(columnIndex)).numFmt = numberFormat;
        });
        sheet.eachRow((row, rowNumber) => {
          if (rowNumber < headerRow) return;
          row.eachCell((cell) => {
            cell.alignment = { vertical: "middle", wrapText: rowNumber === headerRow };
            cell.border = {
              bottom: { style: "thin", color: { argb: "FFE5E7EB" } },
            };
          });
        });
      };

      const accountingSummarySheet = workbook.addWorksheet("Resumo Financeiro", {
        views: [{ showGridLines: false }],
        pageSetup: { orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });
      styleReportTitle(accountingSummarySheet, "A1:D1", "Resumo financeiro");
      const summaryMetadata: Array<[string, string]> = [
        ["Barbearia", shopName],
        ...(MULTI_LOCATION_CONFIG.enabled && location ? [["Localização", location.name] as [string, string]] : []),
        ["Período", reportPeriod],
        ["Barbeiro", reportFilter],
      ];
      summaryMetadata.forEach(([label, value], index) => {
        const row = accountingSummarySheet.getRow(3 + index);
        row.getCell(1).value = label;
        row.getCell(2).value = value;
        row.getCell(1).font = { bold: true, color: { argb: "FF374151" } };
      });
      const summarySectionRow = 4 + summaryMetadata.length;
      accountingSummarySheet.getCell(summarySectionRow, 1).value = "Receitas e recebimentos";
      styleSection(accountingSummarySheet, summarySectionRow, 2);
      const financialRows: Array<[string, number]> = [
        ["Receita de serviços concluídos", centsToEuros(completedServiceAmountCents)],
        ["Receita de Extras concluídos", centsToEuros(completedExtrasAmountCents)],
        ["Receita total concluída", centsToEuros(totalSummary.earnedCents)],
        ["Receita realizada", centsToEuros(totalSummary.realizedCents)],
        ["Receita prevista em agenda", centsToEuros(totalSummary.projectedCents)],
        ["Recebimentos confirmados", centsToEuros(totalSummary.confirmedPaymentCents)],
        ["Recebimentos em dinheiro", centsToEuros(totalSummary.cashCents)],
        ["Recebimentos em multibanco", centsToEuros(totalSummary.cardCents)],
        ["Valor coberto por Vale/Cupão", centsToEuros(totalSummary.voucherCents)],
        ["Pagamentos por confirmar", centsToEuros(totalSummary.pendingPaymentCents)],
        ["Ofertas (valor dos serviços, sem recebimento)", centsToEuros(giftServiceAmountCents)],
        ["Ofertas (valor dos Extras, sem recebimento)", centsToEuros(giftExtrasAmountCents)],
        ["Ofertas (valor total, sem recebimento)", centsToEuros(totalSummary.giftCents)],
        ["Total atribuído aos barbeiros", centsToEuros(barberPayoutCents)],
        ["Total atribuído ao estabelecimento", centsToEuros(shopCompensationCents)],
        ["Aluguer de cadeira incluído nos acertos", centsToEuros(chairRentIncomeCents)],
        ...(includesShopExpenses ? [
          ["Despesas registadas", centsToEuros(businessExpensesCents)] as [string, number],
          ["Saldo de recebimentos após despesas registadas", centsToEuros(cashBalanceAfterExpensesCents)] as [string, number],
          ["Resultado líquido estimado", centsToEuros(estimatedResultCents)] as [string, number],
        ] : []),
      ];
      financialRows.forEach(([label, value], index) => {
        const row = accountingSummarySheet.getRow(summarySectionRow + index + 1);
        row.getCell(1).value = label;
        row.getCell(2).value = value;
        row.getCell(2).numFmt = currencyFormat;
        row.getCell(2).alignment = { horizontal: "right", vertical: "middle" };
        if ([
          "Receita total concluída",
          "Receita realizada",
          "Total atribuído aos barbeiros",
          "Total atribuído ao estabelecimento",
          "Resultado líquido estimado",
        ].includes(label)) {
          row.font = { bold: true };
        }
        row.eachCell((cell) => {
          cell.border = { bottom: { style: "thin", color: { argb: "FFE5E7EB" } } };
        });
      });
      const accountingNoteRow = summarySectionRow + financialRows.length + 2;
      accountingSummarySheet.mergeCells(accountingNoteRow, 1, accountingNoteRow, 4);
      accountingSummarySheet.getCell(accountingNoteRow, 1).value =
        "Os totais financeiros incluem o valor efetivo do serviço e os Extras. Os recebimentos confirmados incluem apenas dinheiro e Multibanco; Vale/Cupão, oferta e pagamentos por confirmar aparecem em separado.";
      accountingSummarySheet.getCell(accountingNoteRow, 1).font = { italic: true, color: { argb: "FF4B5563" } };
      accountingSummarySheet.getCell(accountingNoteRow, 1).alignment = { wrapText: true, vertical: "top" };
      accountingSummarySheet.getRow(accountingNoteRow).height = 34;
      accountingSummarySheet.getColumn(1).width = 52;
      accountingSummarySheet.getColumn(2).width = 28;
      accountingSummarySheet.getColumn(3).width = 34;
      accountingSummarySheet.getColumn(4).width = 20;

      if (includesShopExpenses && businessExpenses.length > 0) {
        const expenseTitleRow = accountingNoteRow + 2;
        accountingSummarySheet.getCell(expenseTitleRow, 1).value = "Despesas incluídas no período";
        styleSection(accountingSummarySheet, expenseTitleRow, 4);
        const expenseHeaderRow = expenseTitleRow + 1;
        accountingSummarySheet.addTable({
          name: "DespesasDoPeriodo",
          ref: `A${expenseHeaderRow}`,
          headerRow: true,
          totalsRow: false,
          style: { theme: "TableStyleMedium2", showRowStripes: true },
          columns: ["Data", "Categoria", "Descrição", "Valor (€)"].map((name) => ({ name, filterButton: true })),
          rows: [...businessExpenses]
            .sort((left, right) => new Date(left.expenseDate).getTime() - new Date(right.expenseDate).getTime())
            .map((expense) => [
              toExcelShopDateTime(new Date(expense.expenseDate)),
              getBusinessExpenseCategoryLabel(expense.category),
              expense.description,
              centsToEuros(expense.amountCents),
            ]),
        });
        styleHeaderRow(accountingSummarySheet, expenseHeaderRow);
        accountingSummarySheet.getColumn(1).numFmt = dateFormat;
        accountingSummarySheet.getColumn(4).numFmt = currencyFormat;
        for (let rowNumber = expenseHeaderRow + 1; rowNumber <= accountingSummarySheet.rowCount; rowNumber += 1) {
          accountingSummarySheet.getCell(rowNumber, 1).alignment = { horizontal: "center", vertical: "middle" };
        }
      }

      const movementsSheet = workbook.addWorksheet("Detalhe dos Movimentos", {
        views: [{ showGridLines: false }],
        pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });
      styleReportTitle(movementsSheet, "A1:Q1", "Detalhe dos movimentos");
      movementsSheet.getCell("A3").value = "Período";
      movementsSheet.getCell("B3").value = reportPeriod;
      movementsSheet.getCell("D3").value = "Barbeiro";
      movementsSheet.getCell("E3").value = reportFilter;
      movementsSheet.getCell("A3").font = { bold: true };
      movementsSheet.getCell("D3").font = { bold: true };
      const movementHeaderRow = 5;
      movementsSheet.addTable({
        name: "MovimentosDoPeriodo",
        ref: `A${movementHeaderRow}`,
        headerRow: true,
        totalsRow: false,
        style: { theme: "TableStyleMedium2", showRowStripes: true },
        columns: [
          "Data do serviço",
          "ID da marcação",
          "Barbeiro",
          "Serviço efetivo",
          "Valor serviço (€)",
          "Extras",
          "Valor extras (€)",
          "Duração (min)",
          "Valor final (€)",
          "Estado",
          "Método de pagamento",
          "Confirmação do pagamento",
          "Valor recebido (€)",
          "Valor coberto por Vale/Cupão (€)",
          "Valor realizado (€)",
          "Parte barbeiro (€)",
          "Parte estabelecimento (€)",
        ].map((name) => ({ name, filterButton: true })),
        rows: rangeAppointments.map((appointment) => {
          const financial = reportFinancials.byAppointmentId.get(appointment.id)!;
          const paymentMethod = appointment.paymentMethod || "pending";
          const receivedCents = financial.receivedAmountCents;
          const paymentConfirmation = appointment.status !== "completed"
            ? "Não aplicável"
            : paymentMethod === "gift"
              ? "Oferta (sem recebimento)"
              : paymentMethod === "voucher"
                ? "Vale/Cupão (sem recebimento no momento)"
                : paymentMethod === "cash" || paymentMethod === "card"
                  ? "Confirmado"
                  : "Por confirmar";
          return [
            toExcelShopDateTime(new Date(appointment.startTime)),
            appointment.id,
            barbersById.get(appointment.barberId)?.name || `Barbeiro #${appointment.barberId}`,
            resolveAppointmentServiceName(appointment, serviceNames, "Serviço desconhecido"),
            centsToEuros(financial.serviceAmountCents),
            describeExtras(financial),
            centsToEuros(financial.extrasAmountCents),
            appointment.durationMinutes,
            centsToEuros(financial.totalAmountCents),
            getAppointmentStatusLabel(appointment.status),
            paymentMethod === "pending" ? null : getAppointmentPaymentMethodLabel(paymentMethod),
            paymentConfirmation,
            centsToEuros(receivedCents),
            centsToEuros(financial.voucherAmountCents),
            centsToEuros(financial.realizedAmountCents),
            centsToEuros(financial.barberAmountCents),
            centsToEuros(financial.establishmentAmountCents),
          ];
        }),
      });
      styleReportTable(movementsSheet, movementHeaderRow, [20, 17, 40, 36, 19, 52, 18, 16, 18, 22, 26, 38, 20, 31, 20, 21, 27], {
        1: dateTimeFormat,
        5: currencyFormat,
        7: currencyFormat,
        9: currencyFormat,
        13: currencyFormat,
        14: currencyFormat,
        15: currencyFormat,
        16: currencyFormat,
        17: currencyFormat,
      });
      if (rangeAppointments.length === 0) {
        const emptyMessageRow = movementHeaderRow + 1;
        movementsSheet.mergeCells(emptyMessageRow, 1, emptyMessageRow, 17);
        const emptyMessageCell = movementsSheet.getCell(emptyMessageRow, 1);
        emptyMessageCell.value = "Sem movimentos no período para o filtro selecionado.";
        emptyMessageCell.font = { italic: true, color: { argb: "FF4B5563" } };
        emptyMessageCell.alignment = { vertical: "middle" };
        movementsSheet.getRow(emptyMessageRow).height = 24;
      }

      const compensationRows = Array.from(compensationSummaryMap.values())
        .filter((item) => item.models.size > 0 && (
          !item.models.has(getCompensationModelLabel("none"))
          || item.commissionCents !== 0
          || item.chairRentCents !== 0
          || item.barberEstimatedCents !== 0
        ))
        .sort((left, right) => left.barberName.localeCompare(right.barberName, "pt"));
      if (compensationRows.length > 0) {
        const settlementsSheet = workbook.addWorksheet("Acertos com Barbeiros", {
          views: [{ showGridLines: false }],
          pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
        });
        styleReportTitle(settlementsSheet, "A1:H1", "Acertos com barbeiros");
        settlementsSheet.getCell("A3").value = "Período";
        settlementsSheet.getCell("B3").value = reportPeriod;
        settlementsSheet.getCell("D3").value = "Barbeiro";
        settlementsSheet.getCell("E3").value = reportFilter;
        settlementsSheet.getCell("A3").font = { bold: true };
        settlementsSheet.getCell("D3").font = { bold: true };
        const settlementHeaderRow = 5;
        settlementsSheet.addTable({
          name: "AcertosDoPeriodo",
          ref: `A${settlementHeaderRow}`,
          headerRow: true,
          totalsRow: false,
          style: { theme: "TableStyleMedium2", showRowStripes: true },
          columns: [
            "Barbeiro",
            "Modelo aplicado",
            "Serviços concluídos",
            "Base de acerto (€)",
            "Comissões do barbeiro (€)",
            "Aluguer de cadeira (€)",
            "Valor do barbeiro (€)",
            "Valor da barbearia (€)",
          ].map((name) => ({ name, filterButton: true })),
          rows: compensationRows.map((item) => [
            item.barberName,
            Array.from(item.models).join(" + "),
            item.completed,
            centsToEuros(item.realizedCents),
            centsToEuros(item.commissionCents),
            centsToEuros(item.chairRentCents),
            centsToEuros(item.barberEstimatedCents),
            centsToEuros(item.shopEstimatedCents),
          ]),
        });
        styleReportTable(settlementsSheet, settlementHeaderRow, [46, 30, 22, 20, 26, 23, 22, 24], {
          4: currencyFormat,
          5: currencyFormat,
          6: currencyFormat,
          7: currencyFormat,
          8: currencyFormat,
        });
      }

      const fileName = `Relatório_de_${formatCalendarDateKey(startDateKey, "-")}_a_${formatCalendarDateKey(endDateKey, "-")}.xlsx`;
      const fallbackFileName = fileName.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fallbackFileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);

      await workbook.xlsx.write(res);
      res.end();
    } catch (error) {
      console.error("Export error:", error);
      res.status(500).json({ message: "Erro ao gerar relatório" });
    }
  });

  // === SEED DATA ===
  await seedDatabase();

  return httpServer;
}

async function seedDatabase() {
  const configuredAdminPassword = process.env.ADMIN_INITIAL_PASSWORD?.trim();

  if (await storage.hasData()) {
    // Check if admin exists, if not create one
    const admin = await storage.getAdminByUsername("admin");
    if (!admin) {
      if (!configuredAdminPassword) {
        throw new Error("ADMIN_INITIAL_PASSWORD é obrigatória para criar o administrador inicial.");
      }
      const hashedPassword = await bcrypt.hash(configuredAdminPassword, 10);
      await storage.createAdmin({ username: "admin", password: hashedPassword });
    }
    await ensureDefaultShopAvailability();
    return;
  }

  console.log("Seeding database...");
  const defaultLocation = await getDefaultLocation();
  if (!defaultLocation) throw new Error("Localização principal indisponível durante a inicialização.");

  const seedBarbers = [
    {
      name: "Fábio Baptista",
      specialty: "Cortes Clássicos e Barba",
      bio: "Especialista em cortes tradicionais na Barbearia Baptista.",
      color: "#38BDF8",
    },
    {
      name: "Bruno Santos",
      specialty: "Degradê e Freestyle",
      bio: "Mestre em designs modernos e cortes urbanos.",
      color: "#22C55E",
    },
  ];

  for (const barber of seedBarbers) {
    const createdBarber = await storage.createBarber({ ...barber, isVisible: true });
    await assignBarberToLocation(createdBarber.id, defaultLocation.id);
  }

  const seededServices = [];
  seededServices.push(await storage.createService({
    name: "Corte de Cabelo (Degradê)",
    description: "Corte moderno com acabamento preciso e estilo personalizado.",
    price: 1200,
    duration: 60,
    isVisible: true
  }));

  seededServices.push(await storage.createService({
    name: "Corte simples",
    description: "Corte clássico e prático para o dia a dia.",
    price: 1000,
    duration: 60,
    isVisible: true
  }));

  seededServices.push(await storage.createService({
    name: "Barba",
    description: "Desenho, alinhamento e acabamento profissional da barba.",
    price: 500,
    duration: 30,
    isVisible: true
  }));

  seededServices.push(await storage.createService({
    name: "Corte Degradê + Barba",
    description: "Corte degradê com desenho e acabamento profissional da barba.",
    price: 1500,
    duration: 60,
    isVisible: true
  }));

  seededServices.push(await storage.createService({
    name: "Corte Simples + Barba",
    description: "Corte simples com desenho e acabamento profissional da barba.",
    price: 1200,
    duration: 60,
    isVisible: true
  }));
  for (const service of seededServices) {
    await assignServiceToLocation(service.id, defaultLocation.id);
  }

  if (!configuredAdminPassword) {
    throw new Error("ADMIN_INITIAL_PASSWORD é obrigatória para criar o administrador inicial.");
  }
  const hashedPassword = await bcrypt.hash(configuredAdminPassword, 10);
  await storage.createAdmin({ username: "admin", password: hashedPassword });
  await ensureDefaultShopAvailability();

  console.log("Database seeded!");
}
