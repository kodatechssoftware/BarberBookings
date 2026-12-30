import { manualActor } from "./booking-consent";
import { validBookingChoice } from "@shared/booking-choice";
import { isPendingAppointmentCommunicationFailure } from "@shared/appointment-communications";
import { getAdminRuntimeStatus } from "./admin-runtime-status";
import { isLegacyAgendaBlock } from "@shared/legacy-agenda-block";
import { beautyNotificationSimulation } from "./beauty-notification-simulation-config";
import { notificationOperationsRoute, notificationPreferenceInput, notificationPreferenceRoute } from "@shared/notification-operations";
import { requireNotificationOperator } from "./notification-diagnostics";
import { changeNotificationPreference, getNotificationPreferencePolicy, notificationPreference, readNotificationTimeline } from "./notification-operations";
import type { Express } from "express";
import type { Server } from "http";
import { raw as expressRaw, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import {
  AppointmentExtrasError,
  AppointmentAvailabilityWindowsError,
  AppointmentInternalCostsError,
  CustomerNoteIdentityConflictError,
  customerNoteIdentityConflictCode,
  appointmentBarberLocationUnavailableCode,
  appointmentExtraAmountInvalidCode,
  appointmentExtraIdsInvalidCode,
  appointmentExtrasNotAllowedForRecurringCode,
  appointmentExtrasNotEditableCode,
  appointmentLocationInactiveCode,
  getShopDateBounds,
  AppointmentConflictError, type AppointmentWriteGuard,
  isAppointmentConflictError,
  isAppointmentLocationIntegrityError,
  storage,
  type AppointmentExtraInput,
  type AppointmentInternalCostInput,
  type AppointmentAvailabilityWindowInput,
} from "./storage";
import { loadBarberAvatar, publicAvatarVariant, referencedBarberId } from "./barber-avatars";
import { teamProfileUpdateSchema } from "@shared/team-profiles";
import {
  getAdminTeamProfile,
  listPublicTeamProfiles,
  saveAdminTeamProfile,
  TeamProfileError,
} from "./team-profiles";
import { processCertificateImage, CertificateImageError } from "./team-profile-certificate-image";
import {
  CertificateStorageError,
  createTeamProfileCertificateStorageFromEnvironment,
} from "./team-profile-certificate-storage";
import {
  cleanupTeamProfileCertificateOrphans,
  getAdminTeamProfileCertificateSignedUrl,
  getPublicTeamProfileCertificateSignedUrl,
  removeTeamProfileCertificate,
  TeamProfileCertificateError,
  updateTeamProfileCertificatePublication,
  uploadTeamProfileCertificate,
} from "./team-profile-certificates";
import { googleReviewSettingsUpdateSchema } from "@shared/google-reviews";
import {
  getAdminGoogleReviewSettings,
  getPublicGoogleReviewsPresentation,
  GoogleReviewSettingsError,
  saveAdminGoogleReviewSettings,
} from "./google-reviews";
import {
  api,
  serviceCategoryCreateInputSchema,
  serviceCategoryOrderInputSchema,
  serviceCategoryUpdateInputSchema,
  serviceLocationOfferInputSchema,
  serviceLocationOfferUpdateSchema,
  serviceUpdateInputSchema,
} from "@shared/routes";
import { z } from "zod";
import {
  appointmentRequestAgreedTimeSchema,
  appointmentRequestListQuerySchema,
  appointmentRequestAvailabilitySchema,
  appointmentRequestProposalAvailabilitySchema,
  appointmentRequestProposalResponseSchema,
  appointmentRequestProposalTokenSchema,
  appointmentRequestProposalSchema,
  appointmentRequestRefusalSchema,
  createAppointmentRequestSchema,
  manualSeparatedAppointmentSchema,
  separatedServiceStartsSchema,
} from "@shared/appointment-requests";
import { appointmentManualContactMethodSchema } from "@shared/appointment-communications";
import {
  adminNotificationListQuerySchema,
  requestNotificationSettingsSchema,
} from "@shared/admin-notifications";
import { createHash, randomUUID } from "crypto";
import { performance } from "node:perf_hooks";
import {
  sendBookingCancellationConfirmation,
  sendBookingConfirmation,
} from "./email";
import { normalizePhoneNumber } from "@shared/phone-countries";
import { defaultDependencies as delivery } from "./appointment-notifications";
import { getMetaAppointmentTemplateName, MetaWhatsAppTestError, sendMetaWhatsAppTestMessage } from "./whatsapp";
import {
  appointmentNotificationEventsEnabled, appointmentNotificationWorkerEnabled,
  appointmentRemindersEnabled,
  appointmentRequestClientEmailsEnabled,
  appointmentRequestProposalEmailsEnabled,
  bookingSlotIntervalMinutes,
  isDevelopmentDeployment,
  resolvedBusinessConfig,
} from "./runtime-environment";
import { getAppointmentReminderAvailableAt } from "./appointment-reminders";
import {
  createDefaultCompensationRule as defaultCompensationRule,
  loadAppointmentsFinancials,
  summarizeCompletedServicesAnalytics,
  type AppointmentFinancialResult,
} from "./appointment-finance";
import {
  bookingSlotIntervalMessage,
  isMinuteOfDayAligned,
} from "@shared/booking-slot-interval";
import { getAppointmentCompletionTimingError } from "@shared/appointment-completion";
import { getServiceScheduleSpanMinutes } from "@shared/appointment-service-schedule";
import { appointmentStatusTransitionError } from "@shared/appointment-status-transitions";
import { appointmentIncludesProfessional } from "@shared/appointment-participants";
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
import { and, eq, sql } from "drizzle-orm";
import * as schedule from "@shared/schema";
import { specialHoursTable, specialHoursInput, listSpecialHours, getSpecialHours, createSpecialHours, changeSpecialHours } from "./special-hours";
import { listPendingReservationPeriods, requestHoldMinutes } from "./appointment-request-reservations";
import { listHiddenMovePeriods, agendaBlockInput, listAgendaBlocks, getAgendaBlock, createAgendaBlock, updateAgendaBlock, removeAgendaBlock, getAgendaBusyPeriods, getShopClosureRows } from "./agenda-blocks";
import {
  AppointmentRequestError,
  approveAppointmentRequestWithPool,
  confirmAgreedAppointmentRequestTimeWithPool,
  createAppointmentRequestWithPool,
  createManualSeparatedAppointmentWithPool,
  getAppointmentRequestWithPool,
  inspectAppointmentReceiptWithPool,
  withdrawAppointmentRequestWithPool,
  inspectAppointmentRequestProposalWithPool,
  listAgreedAppointmentRequestProfessionalsWithPool,
  listSeparatedServiceOffersWithPool,
  listAppointmentRequestsWithPool,
  previewAppointmentRequestProposalAvailabilityWithPool,
  proposeAppointmentRequestTimeWithPool,
  refuseAppointmentRequestWithPool,
  respondToAppointmentRequestProposalWithPool,
  type AppointmentRequestActor,
} from "./appointment-request-engine";
import { appointmentReceiptsEnabled, issueAdminAppointmentReceipt } from "./appointment-receipts";
import {
  getAppointmentRequestProposalSecureLink,
  requeueAppointmentRequestProposalEmail,
} from "./appointment-request-proposal-emails";
import {
  getAdminNotificationFeed,
  getRequestNotificationSettings,
  markAdminNotificationRead,
  markAllAdminNotificationsRead,
  updateRequestNotificationSettings,
} from "./admin-request-notifications";
import {
  AppointmentCommunicationFollowupError,
  attachAppointmentCommunicationFailures,
  getAppointmentCommunicationFailures,
  markAppointmentCommunicationContacted,
} from "./appointment-communication-followups";
import {
  MultiServiceAppointmentValidationError,
  serviceCompatibilityKey,
} from "@shared/multi-service-appointments";
import {
  canRescheduleMultiServiceAppointmentWithPool,
  MultiServiceConflictError,
  MultiServiceFeatureDisabledError,
  MultiServiceRescheduleError,
  MultiServiceScopeError,
  previewMultiServiceRescheduleAvailabilityWithPool,
  previewSequentialAppointmentAvailabilityWithPool,
  rescheduleMultiServiceAppointmentWithPool,
} from "./multi-service-appointment-engine";
import { startupTimings } from "./startup-timings";
import {
  performanceTimingsEnabled,
  recordPhase,
  requestTimings,
} from "./performance-timings";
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
  insertInternalCostDefinitionSchema,
  insertServiceSchema,
  updateExtraDefinitionSchema,
  updateInternalCostDefinitionSchema,
  type ExtraDefinition,
  type ServiceCatalogueItem,
  type Appointment,
  type AppointmentExtra,
  type AppointmentInternalCost,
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
import { locationInputSchema, locationUpdateSchema } from "@shared/locations";
import { formatBusinessCopy } from "@shared/business/copy/types";
import {
  assignBarberToLocation,
  assignServiceToLocation,
  deleteServiceLocationOffers,
  createLocation,
  getBarberIdsForLocation,
  getBarberLocationSummaries,
  getDefaultLocation,
  getLocation,
  getLocationIdsForBarber,
  getLocationIdsForService,
  getServiceLocationOffer,
  getServiceLocationOffersForLocation,
  getServiceIdsForLocation,
  listLocations,
  removeBarberFromLocation,
  removeServiceFromLocation,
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
import { resolveServiceLocationTerms } from "@shared/service-location-terms";
import {
  appointmentOccupancyOverlaps,
  getAppointmentOccupancyPeriods,
  getOperationalAppointmentBounds,
} from "@shared/appointment-occupancy";
import { calendarDateTimeToInstant, getCalendarDateBounds } from "./calendar-timezone";
import {
  acceptLegacyProfessionalInviteCanonical,
  authenticateCanonicalUser,
  authRuntimeMode,
  loadCanonicalAuthContext,
  resetCanonicalPasswordForProfessional,
  toCanonicalMeResponse,
  validateCanonicalSession,
} from "./auth-runtime";
import { runtimeAccessPresetProfile } from "./auth-preset-profile";
import { createBeautyQaCampaign, isQaAppointmentSuppressed } from "./beauty-qa-communications";
import { runInitialSeedPolicy } from "./initial-seed-policy";
import {
  clearAuthenticatedSessionIdentity,
  destroyAuthenticatedSession,
  establishCanonicalSession,
  establishLegacySession,
  type RuntimeSession as AppSession,
} from "./auth-session";
import {
  enforceCanonicalAnyCapability,
  enforceCanonicalAnyOwnOrTeamCapability,
  enforceCanonicalAllCapabilities,
  enforceCanonicalCapability,
  enforceCanonicalOwnOrTeamCapability,
  getCanonicalAccessibleLocationIds,
  getCanonicalRequestAuthContext,
  enforceConsultationReadOnly,
  hasAnyCanonicalAccessAtLocation,
  hasCanonicalCapability,
  hasCanonicalOwnCapability,
  hasCanonicalOwnOrTeamCapability,
  redactTeamAgendaAppointment,
  toConsultationAppointment,
  toConsultationAppointmentRequest,
  toConsultationProfessional,
  toOperationalAppointment,
  toAdminOperationalAppointment,
  toOperationalProfessional,
  requireAllGlobalCapabilities,
  requireAnyCapabilityAtLocation,
  requireCapabilityAtLocation,
  requireGlobalCapability,
  setCanonicalRequestAuthContext,
} from "./auth-authorization";
import {
  redactStoredAuditMetadata,
  serializeSafeAuditMetadata,
} from "./audit-log-security";
import {
  canonicalAccessReplaceSchema,
  canonicalInviteAcceptanceSchema,
  canonicalInviteOptionsSchema,
  canonicalInviteTokenSchema,
  canonicalPasswordChangeSchema,
  canonicalProfessionalLinkSchema,
  canonicalUserCreateSchema,
  canonicalUserIdentityUpdateSchema,
  canonicalUserStatusUpdateSchema,
  hasCapability,
  hasCapabilityAtLocation,
} from "@shared/auth";
import {
  acceptCanonicalUserInvite,
  CanonicalUserManagementError,
  changeCanonicalPassword,
  createOrReplaceCanonicalProfessionalInvite,
  createCanonicalInvitedUser,
  getCanonicalUser,
  getCanonicalUserAccess,
  inspectCanonicalUserInvite,
  listCanonicalUsers,
  replaceCanonicalUserAccess,
  replaceCanonicalUserInvite,
  revokeCanonicalUserInvites,
  revokeCanonicalUserSessions,
  setCanonicalProfessionalLink,
  setCanonicalUserStatus,
  updateCanonicalUserIdentity,
} from "./auth-user-management";
import { createFixedWindowRateLimiter } from "./auth-rate-limit";
import {
  bootstrapCanonicalAdministrator,
  CanonicalBootstrapError,
  getCanonicalBootstrapStatus,
} from "./auth-bootstrap";
import {
  beautyV2FeatureNames,
  parseBeautyV2MasterSwitch,
  resolveBeautyV2Features,
} from "@shared/business/v2-features";
import {
  listBeautyV2FeatureSettings,
  setBeautyV2FeatureSetting,
} from "./beauty-v2-feature-store";

const PostgresSessionStore = connectPg(session);

const SHOP_TIME_ZONE = process.env.SHOP_TIME_ZONE || "Europe/Lisbon";
const PUBLIC_BOOKING_NEXT_MONTH_OPEN_DAY = process.env.PUBLIC_BOOKING_NEXT_MONTH_OPEN_DAY;
const PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED = process.env.PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED === "true";
const MULTI_LOCATION_CONFIG = resolvedBusinessConfig.runtime.multiLocation;
const SINGLE_LOCATION_ADMIN_ENABLED = resolvedBusinessConfig.vertical === "beauty";
const canonicalLoginRateLimiter = createFixedWindowRateLimiter({
  maxAttempts: 10,
  windowMs: 15 * 60 * 1_000,
});
const canonicalInviteRateLimiter = createFixedWindowRateLimiter({
  maxAttempts: 8,
  windowMs: 15 * 60 * 1_000,
});
const canonicalPasswordRateLimiter = createFixedWindowRateLimiter({
  maxAttempts: 8,
  windowMs: 15 * 60 * 1_000,
});
const canonicalBootstrapRateLimiter = createFixedWindowRateLimiter({
  maxAttempts: 5,
  windowMs: 15 * 60 * 1_000,
});
const publicAppointmentRequestRateLimiter = createFixedWindowRateLimiter({
  maxAttempts: 10,
  windowMs: 15 * 60 * 1_000,
});
const publicAppointmentProposalRateLimiter = createFixedWindowRateLimiter({
  maxAttempts: 20,
  windowMs: 15 * 60 * 1_000,
});
const publicAppointmentReceiptRateLimiter = createFixedWindowRateLimiter({
  maxAttempts: 30,
  windowMs: 15 * 60 * 1_000,
});
const publicAppointmentAvailabilityRateLimiter = createFixedWindowRateLimiter({
  maxAttempts: 60,
  windowMs: 15 * 60 * 1_000,
});
const adminAppointmentProposalCommunicationRateLimiter = createFixedWindowRateLimiter({
  maxAttempts: 20,
  windowMs: 15 * 60 * 1_000,
});
const ADMIN_PUBLIC_COPY = resolvedBusinessConfig.copy.admin;
const TEAM_PUBLIC_COPY = ADMIN_PUBLIC_COPY.team;
const REPORT_PUBLIC_COPY = ADMIN_PUBLIC_COPY.reports;
const AUDIT_PUBLIC_COPY = ADMIN_PUBLIC_COPY.audit;
const AGENDA_PUBLIC_COPY = resolvedBusinessConfig.copy.agenda;
const PUBLIC_CYCLE_COPY = resolvedBusinessConfig.copy.publicCycle;
const COMMUNICATIONS_COPY = resolvedBusinessConfig.copy.communications;
const INVALID_PROFESSIONAL_SERVICE_CODE = "INVALID_PROFESSIONAL_SERVICE";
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

function qualifiedAppTable(tableName: string) {
  return `${quoteSqlIdentifier(databaseSchema || "public")}.${quoteSqlIdentifier(tableName)}`;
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
  expectedAppointments: z.array(z.object({id:z.number().int().positive(),editRevision:z.number().int().nonnegative()})).optional(),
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

function canonicalAuthRateKey(req: Request, purpose: string, subject = "") {
  return `${purpose}:${req.ip || req.socket.remoteAddress || "unknown"}:${subject}`;
}

function publicRequestRateKey(req: Request, purpose: string, locationId?: number) {
  const address = req.ip || req.socket.remoteAddress || "unknown";
  return createHash("sha256")
    .update(`${purpose}:${locationId ?? "global"}:${address}`)
    .digest("hex");
}

function applyPublicRequestRateLimit(
  req: Request,
  res: Response,
  limiter: ReturnType<typeof createFixedWindowRateLimiter>,
  purpose: string,
  locationId?: number,
) {
  const decision = limiter.consume(publicRequestRateKey(req, purpose, locationId));
  if (decision.allowed) return true;
  res.setHeader("Retry-After", String(decision.retryAfterSeconds));
  res.status(429).json({
    code: "APPOINTMENT_REQUEST_RATE_LIMITED",
    message: "Foram efetuados demasiados pedidos. Aguarde alguns minutos e tente novamente.",
  });
  return false;
}

function applyRateLimit(
  req: Request,
  res: Response,
  limiter: ReturnType<typeof createFixedWindowRateLimiter>,
  purpose: string,
  subject = "",
) {
  const key = canonicalAuthRateKey(req, purpose, subject);
  const decision = limiter.consume(key);
  if (decision.allowed) return key;
  res.setHeader("Retry-After", String(decision.retryAfterSeconds));
  res.status(429).json({ message: "Demasiadas tentativas. Tente novamente mais tarde." });
  return null;
}

function sendCanonicalUserManagementError(res: Response, error: unknown) {
  if (error instanceof CanonicalUserManagementError) {
    return res.status(error.status).json({ code: error.code, message: error.message });
  }
  if (error instanceof z.ZodError) {
    return res.status(400).json({
      code: "VALIDATION_ERROR",
      message: error.issues[0]?.message || "Pedido inválido.",
      field: error.issues[0]?.path.join("."),
    });
  }
  const code = (error as { code?: string } | null)?.code;
  if (code === "23505") {
    return res.status(409).json({ code: "IDENTITY_CONFLICT", message: "O utilizador ou associação já existe." });
  }
  throw error;
}

function sendCanonicalBootstrapError(res: Response, error: unknown) {
  if (error instanceof CanonicalBootstrapError) {
    return res.status(error.status).json({ code: error.code, message: error.message });
  }
  return sendCanonicalUserManagementError(res, error);
}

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
  const rawSession = req.session as AppSession;
  if (authRuntimeMode !== "canonical") return rawSession;
  const context = getCanonicalRequestAuthContext(req);
  if (!context) {
    return { ...rawSession, role: undefined, adminId: undefined, barberId: undefined } as AppSession;
  }
  // Compatibility view only. These derived legacy fields are never written to
  // the canonical session store and are not authorization authority.
  return {
    ...rawSession,
    role: context.isGlobalAdministrator
      ? "admin"
      : context.professionalId && context.hasProfessionalAccessPreset ? "barber" : undefined,
    adminId: context.isGlobalAdministrator ? (context.legacyAdminId ?? context.user.id) : undefined,
    barberId: context.professionalId ?? undefined,
  } as AppSession;
}

function getWritableAppSession(req: Request) {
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
  locationId?: number | null;
};

const requestLocationIds = new WeakMap<Request, number>();

async function getAuditActor(req: Request) {
  const canonicalContext = getCanonicalRequestAuthContext(req);
  if (canonicalContext) {
    return {
      actorType: canonicalContext.isGlobalAdministrator ? "admin" : "barber",
      actorId: canonicalContext.isGlobalAdministrator
        ? (canonicalContext.legacyAdminId ?? canonicalContext.user.id)
        : canonicalContext.professionalId,
      actorName: canonicalContext.user.displayName || canonicalContext.user.email,
      actorUserId: canonicalContext.user.id,
      actorProfessionalId: canonicalContext.professionalId,
    };
  }
  const appSession = getAppSession(req);

  if (appSession.role === "barber" && appSession.barberId) {
    const barber = await storage.getBarber(appSession.barberId, { avatarReferences: true });
    return {
      actorType: "barber",
      actorId: appSession.barberId,
      actorName: barber?.name || AUDIT_PUBLIC_COPY.actorProfessional,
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

async function getAppointmentRequestActor(req: Request): Promise<AppointmentRequestActor> {
  const actor = await getAuditActor(req);
  return {
    ...actor,
    actorType: actor.actorType === "barber" ? "professional" : actor.actorType,
  } as AppointmentRequestActor;
}

async function getAdministrativeNotificationUser(req: Request) {
  const canonicalContext = getCanonicalRequestAuthContext(req);
  if (canonicalContext?.user.isActive) {
    return {
      id: canonicalContext.user.id,
      displayName: canonicalContext.user.displayName || canonicalContext.user.email,
    };
  }
  const appSession = getAppSession(req);
  if (appSession.role !== "admin" || !appSession.adminId) return null;
  const schema = process.env.DATABASE_SCHEMA?.trim() || "public";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) return null;
  const result = await pool.query<{ id: number; display_name: string }>(`
    SELECT user_account.id, user_account.display_name
    FROM "${schema}"."admins" admin_account
    INNER JOIN "${schema}"."users" user_account ON user_account.id = admin_account.user_id
    WHERE admin_account.id = $1 AND user_account.status = 'active'
  `, [appSession.adminId]);
  return result.rows[0]
    ? { id: Number(result.rows[0].id), displayName: result.rows[0].display_name }
    : null;
}

function sendAppointmentRequestError(res: Response, error: unknown, publicResponse = false) {
  if (error instanceof z.ZodError) {
    return res.status(400).json({
      code: "APPOINTMENT_REQUEST_INPUT_INVALID",
      message: error.issues[0]?.message || "Pedido inválido.",
      field: error.issues[0]?.path.join("."),
    });
  }
  if (error instanceof AppointmentRequestError) {
    if (publicResponse && [
      "APPOINTMENT_REQUEST_PROPOSAL_NOT_FOUND",
      "APPOINTMENT_REQUEST_NOT_FOUND",
      "APPOINTMENT_REQUEST_PROPOSAL_STALE",
    ].includes(error.code)) {
      return res.status(error.status === 410 ? 410 : 404).json({
        code: "APPOINTMENT_REQUEST_PROPOSAL_UNAVAILABLE",
        message: "Esta ligação não é válida ou já não está disponível.",
      });
    }
    return res.status(error.status).json({ code: error.code, message: error.message });
  }
  if (error instanceof MultiServiceFeatureDisabledError) {
    return res.status(error.status).json({ code: error.code, message: error.message });
  }
  if (error instanceof MultiServiceScopeError || error instanceof MultiServiceConflictError
    || error instanceof MultiServiceAppointmentValidationError) {
    return res.status(error.status).json({ code: error.code, message: error.message });
  }
  return null;
}

function sendMultiServiceRescheduleError(res: Response, error: unknown) {
  if (error instanceof MultiServiceRescheduleError
    || error instanceof MultiServiceScopeError
    || error instanceof MultiServiceConflictError
    || error instanceof MultiServiceFeatureDisabledError
    || error instanceof MultiServiceAppointmentValidationError) {
    return res.status(error.status).json({ code: error.code, message: error.message });
  }
  return null;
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

      const metadata = serializeSafeAuditMetadata(input.metadata);

      await storage.createAuditLog({
        ...actor,
        locationId: input.locationId ?? requestLocationIds.get(req) ?? null,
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

async function rejectInvalidAppointmentStatusTransition(
  req: Request,
  res: Response,
  appointment: Appointment,
  nextStatus: Appointment["status"],
) {
  const message = appointmentStatusTransitionError(appointment.status, nextStatus);
  if (!message) return false;

  try {
    const actor = await getAuditActor(req);
    await storage.createAuditLog({
      ...actor,
      locationId: appointment.locationId,
      action: "appointment.status_change_rejected",
      entityType: "appointment",
      entityId: appointment.id,
      summary: `Alteração de estado rejeitada: ${appointment.customerName}`,
      metadata: serializeSafeAuditMetadata({
        currentStatus: appointment.status,
        requestedStatus: nextStatus,
        reason: "invalid_transition",
      }),
    });
  } catch (error) {
    console.warn("Rejected appointment status audit skipped:", error instanceof Error ? error.message : String(error));
  }

  res.status(409).json({
    message,
    code: "INVALID_APPOINTMENT_STATUS_TRANSITION",
    currentStatus: appointment.status,
    requestedStatus: nextStatus,
  });
  return true;
}

async function getFutureBookedCustomerAppointments(locationId: number, phone: string, email?: string) {
  const now = new Date();
  return (await storage.getAppointmentsForContact(phone, email ?? "", undefined, locationId))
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
    id: appointment.id, editRevision: appointment.editRevision,
    barberId: appointment.barberId,
    barberName: barbersById.get(appointment.barberId)?.name || AGENDA_PUBLIC_COPY.professional.unknownName,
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
  return serviceIds.includes(serviceId);
}

async function normalizeBarberServiceIds(serviceIds: number[] | undefined, allowedServiceIds?: number[]) {
  if (serviceIds === undefined) return undefined;

  const allServices = await storage.getServices();
  const validServiceIds = allowedServiceIds ?? allServices.map((service) => service.id);
  const existingServiceIds = new Set(validServiceIds);
  const uniqueServiceIds = Array.from(new Set(serviceIds));
  const invalidServiceId = uniqueServiceIds.find((serviceId) => !existingServiceIds.has(serviceId));

  if (invalidServiceId) {
    throw new Error(INVALID_PROFESSIONAL_SERVICE_CODE);
  }

  return uniqueServiceIds;
}

function getTeamValidationMessage(error: z.ZodError) {
  const issue = error.issues[0];
  if (issue?.code === "too_small" && issue.minimum === 1 && issue.path[0] === "name") {
    return TEAM_PUBLIC_COPY.validationNameRequired;
  }
  if (issue?.code === "too_small" && issue.minimum === 1 && issue.path[0] === "specialty") {
    return TEAM_PUBLIC_COPY.validationSpecialtyRequired;
  }
  return issue?.message || TEAM_PUBLIC_COPY.updateServerError;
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

function shiftCalendarDateKey(value: string, days: number) {
  const [year, month, day] = value.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return shifted.toISOString().slice(0, 10);
}

type PublicAppointmentResponseBounds = {
  start: Date | null;
  endExclusive: Date | null;
};

function getPublicAppointmentResponseBounds(
  date: string | undefined,
  startDate: string | undefined,
  endDate: string | undefined,
  timeZone: string,
): PublicAppointmentResponseBounds | null {
  if (date) {
    const bounds = getCalendarDateBounds(date, timeZone);
    return { start: bounds.start, endExclusive: bounds.endExclusive };
  }
  if (!startDate && !endDate) return null;
  return {
    start: startDate ? getCalendarDateBounds(startDate, timeZone).start : null,
    endExclusive: endDate ? getCalendarDateBounds(endDate, timeZone).endExclusive : null,
  };
}

function appointmentIntersectsPublicResponseBounds(
  appointment: AppointmentLike,
  serviceDurations: Map<number, number>,
  bounds: PublicAppointmentResponseBounds | null,
) {
  if (!bounds) return true;
  return getAppointmentOccupancyPeriods({
    startTime: appointment.startTime,
    durationMinutes: getEffectiveAppointmentDurationMinutes(appointment, serviceDurations),
    bufferBeforeMinutes: appointment.bufferBeforeMinutesSnapshot,
    bufferAfterMinutes: appointment.bufferAfterMinutesSnapshot,
    availabilityWindows: appointment.availabilityWindows,
  }).some((period) =>
    (!bounds.start || period.endTime > bounds.start)
      && (!bounds.endExclusive || period.startTime < bounds.endExclusive));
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

function serializeServiceCatalogueItem(item: ServiceCatalogueItem, includeAdminOfferFields: boolean) {
  const {
    categoryId,
    category,
    priceOverride,
    durationOverride,
    bufferBeforeMinutes,
    bufferAfterMinutes,
    basePrice,
    baseDuration,
    baseIsVisible,
    ...effectiveService
  } = item;
  const adminOfferFields = includeAdminOfferFields
    ? { priceOverride, durationOverride, basePrice, baseDuration, baseIsVisible }
    : {};
  const effectiveOfferFields = { bufferBeforeMinutes, bufferAfterMinutes };
  if (category) return { ...effectiveService, ...effectiveOfferFields, ...adminOfferFields, categoryId, category };
  if (includeAdminOfferFields && categoryId !== null) {
    return { ...effectiveService, ...effectiveOfferFields, ...adminOfferFields, categoryId };
  }
  return { ...effectiveService, ...effectiveOfferFields, ...adminOfferFields };
}

async function loadLocationServiceCatalogue(locationId: number, includeInactive = false) {
  const [allServices, offers] = await Promise.all([
    storage.getServicesWithCategories(),
    getServiceLocationOffersForLocation(locationId, includeInactive),
  ]);
  const offersByServiceId = new Map(offers.map((offer) => [offer.serviceId, offer]));

  return allServices.flatMap((service): ServiceCatalogueItem[] => {
    const offer = offersByServiceId.get(service.id);
    const terms = resolveServiceLocationTerms(locationId, service, offer);
    if (!terms || (!includeInactive && !terms.isActive)) return [];
    return [{
      ...service,
      locationId,
      isActive: terms.isActive,
      isVisible: terms.isActive,
      price: terms.priceCents,
      duration: terms.durationMinutes,
      priceOverride: terms.priceOverride,
      durationOverride: terms.durationOverride,
      bufferBeforeMinutes: resolvedBusinessConfig.features.preparationBuffers
        ? terms.bufferBeforeMinutes
        : 0,
      bufferAfterMinutes: resolvedBusinessConfig.features.preparationBuffers
        ? terms.bufferAfterMinutes
        : 0,
      basePrice: terms.basePrice,
      baseDuration: terms.baseDuration,
      baseIsVisible: service.isVisible,
    }];
  });
}

async function loadUnassignedServicesForLocation(locationId: number) {
  const [allServices, assignedServiceIds] = await Promise.all([
    storage.getServicesWithCategories(),
    getServiceIdsForLocation(locationId, true),
  ]);
  const assigned = new Set(assignedServiceIds);
  return allServices.filter((service) => !assigned.has(service.id));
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
  if (query.attentionOnly !== undefined && query.attentionOnly !== "true") return "Filtro de comunicações inválido.";
  if (query.attentionOnly !== undefined && (query.appointmentId !== undefined || query.scope === "busy")) return "Filtro de comunicações inválido.";

  const barberIdValue = query.barberId;
  if (barberIdValue !== undefined) {
    const barberId = Number(barberIdValue);
    if (!Number.isInteger(barberId) || barberId < 0) {
      return TEAM_PUBLIC_COPY.invalidProfessional;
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
    /^\/admin\/internal-costs(?:\/\d+)?$/,
    /^\/admin\/expenses(?:\/\d+)?$/,
    /^\/admin\/expense-series(?:\/\d+(?:\/(?:versions|state))?)?$/,
    /^\/admin\/expenses\/\d+\/occurrence$/,
    /^\/admin\/blacklist(?:\/\d+)?$/,
    /^\/admin\/location-barbers$/,
    /^\/admin\/service-locations(?:\/\d+)?$/,
    /^\/barbers(?:\/\d+(?:\/(?:services|availability|reset-password|invite))?)?$/,
    /^\/services(?:\/\d+)?$/,
    /^\/shop\/availability$/,
    /^\/appointments$/,
    /^\/appointments\/block$/,
    /^\/admin\/agenda-blocks(?:\/(?:\d+|move-busy))?$/,
    /^\/admin\/special-hours(?:\/\d+)?$/,
    /^\/appointments\/\d+(?:\/(?:status|complete|move-preview))?$/,
    /^\/admin\/customers\/notes$/,
    /^\/admin\/customers\/[^/]+\/notes$/,
  ].some((pattern) => pattern.test(req.path));
}

function sendAppointmentLocationIntegrityError(res: Response, error: unknown) {
  if (!isAppointmentLocationIntegrityError(error)) return false;
  const message = error.code === appointmentLocationInactiveCode
    ? "Esta localização não aceita novas marcações."
    : error.code === appointmentBarberLocationUnavailableCode
      ? AGENDA_PUBLIC_COPY.backend.locationUnavailable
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

function sendAppointmentInternalCostsError(res: Response, error: unknown) {
  if (!(error instanceof AppointmentInternalCostsError)) return false;
  res.status(error.code === "APPOINTMENT_INTERNAL_COST_INVALID" ? 400 : error.status)
    .json({ code: error.code, message: error.message });
  return true;
}

function sendAppointmentAvailabilityWindowsError(res: Response, error: unknown) {
  if (!(error instanceof AppointmentAvailabilityWindowsError)) return false;
  res.status(error.code === "APPOINTMENT_AVAILABILITY_WINDOWS_INVALID"
    || error.code === "APPOINTMENT_AVAILABILITY_WINDOWS_RECURRING_UNSUPPORTED" ? 400 : error.status)
    .json({ code: error.code, message: error.message });
  return true;
}

async function attachAppointmentAvailabilityWindows<T extends { id: number }>(
  appointments: T[],
): Promise<Array<T & { availabilityWindows?: Array<{ startTime: Date; endTime: Date }> }>> {
  if (!resolvedBusinessConfig.features.appointmentAvailabilityWindows) return appointments;
  const windows = await storage.getAppointmentAvailabilityWindows(
    appointments.map((appointment) => appointment.id),
  );
  const byAppointment = new Map<number, typeof windows>();
  for (const window of windows) {
    const values = byAppointment.get(window.appointmentId) ?? [];
    values.push(window);
    byAppointment.set(window.appointmentId, values);
  }
  return appointments.map((appointment) => ({
    ...appointment,
    availabilityWindows: (byAppointment.get(appointment.id) ?? []).map((window) => ({
      startTime: window.startTime,
      endTime: window.endTime,
    })),
  }));
}

type AppointmentServiceSegmentView = {
  id: number;
  appointmentId: number;
  position: number;
  executionStage: number;
  serviceId: number;
  barberId: number;
  startTime: Date;
  durationMinutes: number;
  bufferBeforeMinutesSnapshot: number;
  bufferAfterMinutesSnapshot: number;
  serviceNameSnapshot: string;
  servicePriceCentsSnapshot: number;
};

async function loadAppointmentServiceSegments(appointmentIds: number[]) {
  const uniqueIds = Array.from(new Set(appointmentIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (useMemoryStorage || uniqueIds.length === 0) return [] as AppointmentServiceSegmentView[];
  const result = await pool.query<{
    id: number;
    appointment_id: number;
    position: number;
    execution_stage: number | null;
    service_id: number;
    barber_id: number;
    start_time: Date;
    duration_minutes: number;
    buffer_before_minutes_snapshot: number;
    buffer_after_minutes_snapshot: number;
    service_name_snapshot: string;
    service_price_cents_snapshot: number;
  }>(`
    SELECT id, appointment_id, position, execution_stage, service_id, barber_id, start_time,
      duration_minutes, buffer_before_minutes_snapshot, buffer_after_minutes_snapshot,
      service_name_snapshot, service_price_cents_snapshot
    FROM ${qualifiedAppTable("appointment_service_segments")}
    WHERE appointment_id = ANY($1::integer[])
    ORDER BY appointment_id, position
  `, [uniqueIds]);
  return result.rows.map((segment) => ({
    id: segment.id,
    appointmentId: segment.appointment_id,
    position: segment.position,
    executionStage: segment.execution_stage ?? segment.position,
    serviceId: segment.service_id,
    barberId: segment.barber_id,
    startTime: segment.start_time,
    durationMinutes: segment.duration_minutes,
    bufferBeforeMinutesSnapshot: segment.buffer_before_minutes_snapshot,
    bufferAfterMinutesSnapshot: segment.buffer_after_minutes_snapshot,
    serviceNameSnapshot: segment.service_name_snapshot,
    servicePriceCentsSnapshot: segment.service_price_cents_snapshot,
  }));
}

async function attachAppointmentServiceSegments<T extends { id: number }>(appointments: T[]) {
  const segments = await loadAppointmentServiceSegments(appointments.map((appointment) => appointment.id));
  const byAppointment = new Map<number, AppointmentServiceSegmentView[]>();
  for (const segment of segments) {
    const values = byAppointment.get(segment.appointmentId) ?? [];
    values.push(segment);
    byAppointment.set(segment.appointmentId, values);
  }
  return appointments.map((appointment) => ({
    ...appointment,
    serviceSegments: byAppointment.get(appointment.id) ?? [],
  }));
}

async function attachAppointmentExtras<T extends Appointment>(appointments: T[]) {
  const appointmentIds = appointments.map((appointment) => appointment.id);
  const [extras, internalCosts, availabilityWindows] = await Promise.all([
    storage.getAppointmentExtras(appointmentIds),
    storage.getAppointmentInternalCosts(appointmentIds),
    resolvedBusinessConfig.features.appointmentAvailabilityWindows
      ? storage.getAppointmentAvailabilityWindows(appointmentIds)
      : Promise.resolve([]),
  ]);
  const extrasByAppointment = new Map<number, Array<{
    extraDefinitionId: number;
    nameSnapshot: string;
    amountCentsSnapshot: number;
    quantity: number;
    financialRuleSnapshot: string;
    position: number;
  }>>();
  for (const extra of extras) {
    const appointmentExtras = extrasByAppointment.get(extra.appointmentId) ?? [];
    appointmentExtras.push({
      extraDefinitionId: extra.extraDefinitionId,
      nameSnapshot: extra.nameSnapshot,
      amountCentsSnapshot: extra.amountCentsSnapshot,
      quantity: extra.quantity,
      financialRuleSnapshot: extra.financialRuleSnapshot,
      position: extra.position,
    });
    extrasByAppointment.set(extra.appointmentId, appointmentExtras);
  }
  const costsByAppointment = new Map<number, AppointmentInternalCost[]>();
  for (const cost of internalCosts) {
    const values = costsByAppointment.get(cost.appointmentId) ?? [];
    values.push(cost);
    costsByAppointment.set(cost.appointmentId, values);
  }
  const windowsByAppointment = new Map<number, Array<{ startTime: Date; endTime: Date }>>();
  for (const window of availabilityWindows) {
    const values = windowsByAppointment.get(window.appointmentId) ?? [];
    values.push({ startTime: window.startTime, endTime: window.endTime });
    windowsByAppointment.set(window.appointmentId, values);
  }
  return appointments.map((appointment) => ({
    ...appointment,
    extras: extrasByAppointment.get(appointment.id) ?? [],
    internalCosts: costsByAppointment.get(appointment.id) ?? [],
    ...(resolvedBusinessConfig.features.appointmentAvailabilityWindows
      ? { availabilityWindows: windowsByAppointment.get(appointment.id) ?? [] }
      : {}),
  }));
}

function commercialAppointmentExtra(extra: AppointmentExtra) {
  return {
    extraDefinitionId: extra.extraDefinitionId,
    nameSnapshot: extra.nameSnapshot,
    amountCentsSnapshot: extra.amountCentsSnapshot,
    quantity: extra.quantity,
    position: extra.position,
  };
}

function sumAppointmentExtras(extras: Array<Pick<AppointmentExtra, "amountCentsSnapshot" | "quantity">>) {
  return extras.reduce((total, extra) => total + extra.amountCentsSnapshot * (extra.quantity ?? 1), 0);
}

async function attachCommercialAppointmentExtras<T extends Appointment>(appointments: T[]) {
  const appointmentIds = appointments.map((appointment) => appointment.id);
  const [extras, availabilityWindows] = await Promise.all([
    storage.getAppointmentExtras(appointmentIds),
    resolvedBusinessConfig.features.appointmentAvailabilityWindows
      ? storage.getAppointmentAvailabilityWindows(appointmentIds)
      : Promise.resolve([]),
  ]);
  const extrasByAppointment = new Map<number, ReturnType<typeof commercialAppointmentExtra>[]>();
  for (const extra of extras) {
    const values = extrasByAppointment.get(extra.appointmentId) ?? [];
    values.push(commercialAppointmentExtra(extra));
    extrasByAppointment.set(extra.appointmentId, values);
  }
  const windowsByAppointment = new Map<number, Array<{ startTime: Date; endTime: Date }>>();
  for (const window of availabilityWindows) {
    const values = windowsByAppointment.get(window.appointmentId) ?? [];
    values.push({ startTime: window.startTime, endTime: window.endTime });
    windowsByAppointment.set(window.appointmentId, values);
  }
  return appointments.map((appointment) => ({
    ...appointment,
    extras: extrasByAppointment.get(appointment.id) ?? [],
    ...(resolvedBusinessConfig.features.appointmentAvailabilityWindows
      ? { availabilityWindows: windowsByAppointment.get(appointment.id) ?? [] }
      : {}),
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
  locationId: number,
  rule?: BarberCompensationRule,
) {
  const activeRule = rule || defaultCompensationRule(barber.id, locationId);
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
  locationId: number,
  input: BarberCompensationInput,
  effectiveFrom = new Date(),
) {
  const [currentRule] = await storage.getBarberCompensationRules(barberId, locationId);
  const nextRule = normalizeBarberCompensationInput({
    compensationModel: input.compensationModel ?? currentRule?.model ?? "none",
    commissionPercent: input.commissionPercent ?? currentRule?.commissionPercent ?? null,
    chairRentCents: input.chairRentCents ?? currentRule?.chairRentCents ?? null,
    chairRentPeriod: input.chairRentPeriod ?? currentRule?.chairRentPeriod ?? null,
  });
  if (currentRule && compensationRulesMatch(currentRule, nextRule)) {
    return currentRule;
  }

  return storage.createBarberCompensationRule({
    barberId,
    locationId,
    ...nextRule,
    effectiveFrom,
  });
}

async function getBarbersWithServiceIds(
  locationId: number,
  avatarReferences = false,
  includeInactiveServices = false,
  includeCompensationRules = true,
) {
  const [barbers, serviceRows, compensationRows, locationServiceIds, locationSummaries] = await Promise.all([
    storage.getBarbers({ avatarReferences }),
    storage.getAllBarberServices(locationId),
    includeCompensationRules
      ? storage.getBarberCompensationRules(undefined, locationId)
      : Promise.resolve([]),
    getServiceIdsForLocation(locationId, includeInactiveServices),
    getBarberLocationSummaries(locationId),
  ]);
  const activeBarberIds = new Set(locationSummaries
    .filter((summary) => summary.isActive)
    .map((summary) => summary.barberId));
  const allowedBarbers = new Set(locationSummaries.map((summary) => summary.barberId));
  const allowedServices = new Set(locationServiceIds);
  const scopedBarbers = barbers.filter((barber) => allowedBarbers.has(barber.id));
  const locationCounts = new Map(locationSummaries
    .map((summary) => [summary.barberId, summary.locationCount] as const));
  const barberServiceMap = buildBarberServiceMap(serviceRows);
  const currentCompensationByBarberId = new Map<number, BarberCompensationRule>();
  compensationRows.forEach((rule) => {
    if (!currentCompensationByBarberId.has(rule.barberId)) {
      currentCompensationByBarberId.set(rule.barberId, rule);
    }
  });

  return scopedBarbers.map((barber) => {
    const serviceIds = (barberServiceMap.get(barber.id) || [])
      .filter((id) => allowedServices.has(id));
    return {
      ...attachCompensationRule(barber, locationId, currentCompensationByBarberId.get(barber.id)),
      isVisible: barber.isVisible !== false && activeBarberIds.has(barber.id),
      locationCount: locationCounts.get(barber.id) ?? 0,
      serviceIds,
      allServicesAllowed: locationServiceIds.length > 0 && serviceIds.length === locationServiceIds.length,
    };
  });
}

async function isBarberAssignedToLocation(barberId: number, locationId: number, includeInactive = false) {
  const barberIds = await getBarberIdsForLocation(locationId, includeInactive);
  return barberIds.includes(barberId);
}

async function isServiceAssignedToLocation(serviceId: number, locationId: number) {
  const serviceIds = await getServiceIdsForLocation(locationId);
  return serviceIds.includes(serviceId);
}

async function replaceBarberServicesForLocation(
  barberId: number,
  selectedServiceIds: number[],
  locationId: number,
) {
  const validLocationServiceIds = new Set(await getServiceIdsForLocation(locationId, true));
  if (selectedServiceIds.some((serviceId) => !validLocationServiceIds.has(serviceId))) {
    throw new Error(INVALID_PROFESSIONAL_SERVICE_CODE);
  }
  await storage.replaceBarberServices(barberId, locationId, selectedServiceIds);
  return selectedServiceIds;
}

function sanitizeBarberForResponse<T extends {
  email?: unknown;
  password?: unknown;
  userId?: unknown;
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
    userId,
    compensationModel,
    commissionPercent,
    chairRentCents,
    chairRentPeriod,
    ...publicBarber
  } = barber;
  return {
    ...publicBarber,
    ...(includePrivateFields ? { email, userId } : {}),
    ...(includeFinancialFields
      ? { compensationModel, commissionPercent, chairRentCents, chairRentPeriod }
      : {}),
  };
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
  appointmentId: number;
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
  const location = params.locationId && (MULTI_LOCATION_CONFIG.enabled || SINGLE_LOCATION_ADMIN_ENABLED)
    ? await getLocation(params.locationId, true)
    : undefined;

  if (process.env.USE_MEMORY_STORAGE !== "true" && await isQaAppointmentSuppressed(pool, params.appointmentId)) return "none";
  const emailSent = await sendBookingConfirmation({
    customerName: params.customerName,
    customerEmail: params.customerEmail,
    barberName: params.barberName || COMMUNICATIONS_COPY.professionalUnavailable,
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
  appointmentId: number;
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
  const location = params.locationId && (MULTI_LOCATION_CONFIG.enabled || SINGLE_LOCATION_ADMIN_ENABLED)
    ? await getLocation(params.locationId, true)
    : undefined;

  if (process.env.USE_MEMORY_STORAGE !== "true" && await isQaAppointmentSuppressed(pool, params.appointmentId)) return "none";
  const emailSent = await sendBookingCancellationConfirmation({
    customerName: params.customerName,
    customerEmail: params.customerEmail,
    barberName: params.barberName || COMMUNICATIONS_COPY.professionalUnavailable,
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
  return resolveWorkingPeriods(barberId, weekday, shopAvailability, barberAvailability, specialHours);
}

function staleAppointment(res: Response) {
  return res.status(409).json({
    code: "APPOINTMENT_STALE",
    message: "A marcação foi alterada entretanto. Atualize os dados e reveja a alteração.",
  });
}

// Re-read mutable scheduling inputs under the same locks as the occupancy write.
function validateDestination(duration: number): NonNullable<AppointmentWriteGuard["validate"]> {
  return async (tx, target) => {
    const { barberId, locationId, serviceId } = target;
    const start = new Date(target.startTime);
    const buffers = { before: target.bufferBeforeMinutesSnapshot ?? 0, after: target.bufferAfterMinutesSnapshot ?? 0 };
    const { weekday, dateKey } = getShopDateParts(start);
    const [barber] = await tx.select({ visible: schedule.barbers.isVisible }).from(schedule.barbers)
      .where(eq(schedule.barbers.id, barberId)).for("share");
    if (!barber?.visible || isBeforeNow(start) || crossesShopCalendarDay(start, duration, buffers)) {
      throw new AppointmentConflictError("O destino deixou de estar disponível.");
    }
    const { barberServices: skills, serviceLocations: offers } = schedule;
    if (serviceId) {
      const [skill] = await tx.select({ id: skills.serviceId }).from(skills)
        .innerJoin(offers, and(eq(offers.locationId, skills.locationId), eq(offers.serviceId, skills.serviceId)))
        .where(and(eq(skills.barberId, barberId), eq(skills.locationId, locationId),
          eq(skills.serviceId, serviceId), eq(offers.isActive, true))).for("share");
      if (!skill) throw new AppointmentConflictError("O serviço deixou de estar disponível para este profissional.");
    }
    const shop = await tx.select().from(schedule.shopAvailability)
      .where(eq(schedule.shopAvailability.locationId, locationId)).for("share");
    const working = await tx.select().from(schedule.barberAvailability)
      .where(and(eq(schedule.barberAvailability.locationId, locationId),
        eq(schedule.barberAvailability.barberId, barberId))).for("share");
    const overrides = await tx.execute(sql`SELECT barber_id AS "barberId", periods
      FROM ${sql.raw(specialHoursTable())} WHERE active AND location_id=${locationId} AND day=${dateKey}::date FOR SHARE`);
    const periods = resolveWorkingPeriods(barberId, weekday, shop, working,
      overrides.rows as Pick<import("@shared/special-hours").SpecialHours, "barberId" | "periods">[]);
    const error = getScheduleValidationError(start, duration, periods, undefined, buffers);
    if (error) throw new AppointmentConflictError(error);
  };
}

function resolveWorkingPeriods(barberId: number, weekday: number,
  shopAvailability: schedule.ShopAvailability[], barberAvailability: schedule.BarberAvailability[],
  specialHours: Pick<import("@shared/special-hours").SpecialHours, "barberId" | "periods">[]) {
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
  publicCopy?: {
    invalidDate: string;
    establishmentClosed: string;
    outsideEstablishmentHours: string;
  },
  buffers: { before?: number | null; after?: number | null } = {},
) {
  if (Number.isNaN(startTime.getTime())) {
    return publicCopy?.invalidDate ?? "Data ou hora inválida.";
  }

  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    return "Duração inválida.";
  }

  const bounds = getOperationalAppointmentBounds({
    startTime,
    durationMinutes,
    bufferBeforeMinutes: buffers.before,
    bufferAfterMinutes: buffers.after,
  });
  const start = getShopDateParts(bounds.operationalStart);
  const end = getShopDateParts(bounds.operationalEnd);

  if (start.weekday < 0 || Number.isNaN(start.hour) || Number.isNaN(start.minute)) {
    return publicCopy?.invalidDate ?? "Data ou hora inválida.";
  }

  const periods = workingPeriods ?? getDefaultShopWorkingPeriods(start.weekday);
  if (periods.length === 0) {
    return publicCopy?.establishmentClosed ?? AGENDA_PUBLIC_COPY.backend.establishmentClosed;
  }

  if (start.dateKey !== end.dateKey) {
    return publicCopy?.outsideEstablishmentHours ?? AGENDA_PUBLIC_COPY.backend.outsideEstablishmentHours;
  }

  const startMinutes = start.hour * 60 + start.minute;
  const endMinutes = end.hour * 60 + end.minute;
  const fitsWorkingPeriod = periods.some(
    (period) => startMinutes >= period.start && endMinutes <= period.end,
  );

  if (!fitsWorkingPeriod) {
    return publicCopy?.outsideEstablishmentHours ?? AGENDA_PUBLIC_COPY.backend.outsideEstablishmentHours;
  }

  return null;
}

function crossesShopCalendarDay(
  startTime: Date,
  durationMinutes: number,
  buffers: { before?: number | null; after?: number | null } = {},
) {
  const bounds = getOperationalAppointmentBounds({
    startTime,
    durationMinutes,
    bufferBeforeMinutes: buffers.before,
    bufferAfterMinutes: buffers.after,
  });
  const start = getShopDateParts(bounds.operationalStart);
  const end = getShopDateParts(bounds.operationalEnd);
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
  locationId: number,
  service: Pick<ServiceCatalogueItem,
    "id" | "name" | "duration" | "price" | "locationId" | "isActive"
    | "bufferBeforeMinutes" | "bufferAfterMinutes">,
) {
  if (service.locationId !== locationId) return null;
  return {
    serviceId: service.id,
    name: service.name,
    durationMinutes: service.duration,
    priceCents: service.price,
    bufferBeforeMinutes: service.bufferBeforeMinutes ?? 0,
    bufferAfterMinutes: service.bufferAfterMinutes ?? 0,
  };
}

type AppointmentLike = AppointmentServiceTermsLike & {
  id?: number;
  barberId: number;
  serviceId?: number | null;
  startTime: Date | string;
  durationMinutes?: number;
  bufferBeforeMinutesSnapshot?: number;
  bufferAfterMinutesSnapshot?: number;
  status?: string;
  availabilityWindows?: readonly AppointmentAvailabilityWindowInput[];
  serviceSegments?: ReadonlyArray<Pick<AppointmentLike, "barberId" | "startTime" | "bufferBeforeMinutesSnapshot" | "bufferAfterMinutesSnapshot"> & {
    durationMinutes: number; serviceId: number;
  }>;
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
      durationMinutes: getServiceScheduleSpanMinutes(
        startTime, getEffectiveAppointmentDurationMinutes(appointment, serviceDurations), appointment.serviceSegments,
      ),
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
  candidateBuffers: { before?: number | null; after?: number | null } = {},
  candidateAvailabilityWindows?: readonly AppointmentAvailabilityWindowInput[],
) {
  const candidateDuration = Math.max(1, Math.round((endTime.getTime() - startTime.getTime()) / 60_000));
  return appointments.some((appointment) => {
    if (!conflictStatuses.has(appointment.status || "booked")) return false;
    if (ignoreAppointmentId !== undefined && appointment.id === ignoreAppointmentId) return false;

    const subjects = appointment.serviceSegments?.length
      ? appointment.serviceSegments.map((segment) => ({ ...segment, availabilityWindows: undefined }))
      : [appointment];
    return subjects.some((subject) => subject.barberId === barberId && appointmentOccupancyOverlaps({
      startTime,
      durationMinutes: candidateDuration,
      bufferBeforeMinutes: candidateBuffers.before,
      bufferAfterMinutes: candidateBuffers.after,
      availabilityWindows: candidateAvailabilityWindows,
    }, {
      startTime: subject.startTime,
      durationMinutes: getEffectiveAppointmentDurationMinutes(subject, serviceDurations),
      bufferBeforeMinutes: subject.bufferBeforeMinutesSnapshot,
      bufferAfterMinutes: subject.bufferAfterMinutesSnapshot,
      availabilityWindows: subject.availabilityWindows,
    }));
  });
}

function isOperationalAppointment(appointment: Appointment) {
  return !isLegacyAgendaBlock(appointment);
}

function isBlockedTimeAppointment(appointment: Pick<Appointment,
  "serviceId" | "serviceNameSnapshot" | "servicePriceCentsSnapshot"
>) {
  return appointment.serviceId === null
    && appointment.serviceNameSnapshot == null
    && appointment.servicePriceCentsSnapshot == null;
}

function getOverlappingBookedAppointments<T extends AppointmentLike>(
  appointments: T[],
  barberId: number,
  startTime: Date,
  endTime: Date,
  serviceDurations: Map<number, number>,
): T[] {
  return appointments.filter((appointment) => appointment.status === "booked"
    && hasAppointmentConflict([appointment], barberId, startTime, endTime, serviceDurations));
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
  if (model === "commission") return REPORT_PUBLIC_COPY.compensationCommission;
  if (model === "chair_rent") return REPORT_PUBLIC_COPY.compensationWorkspaceRent;
  return REPORT_PUBLIC_COPY.compensationNone;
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
  const sessionMiddleware = await startupTimings.measure("session-store-initialization", async () => {
    const sessionConfig: session.SessionOptions = {
      secret: process.env.SESSION_SECRET || "baptista-barber-shop-secret",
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
      await startupTimings.measure("ensureSessionStoreTable", ensureSessionStoreTable);
      sessionConfig.store = new PostgresSessionStore({
        pool,
        schemaName: sessionSchemaName,
        createTableIfMissing: false,
      });
    }

    return session(sessionConfig);
  });
  app.use((req, res, next) => {
    if (!performanceTimingsEnabled || !requestTimings.getStore()) {
      return sessionMiddleware(req, res, next);
    }
    const startedAt = performance.now();
    return sessionMiddleware(req, res, (error) => {
      recordPhase("session", startedAt);
      next(error);
    });
  });

  if (authRuntimeMode === "canonical") {
    app.use(async (req, _res, next) => {
      try {
        const appSession = getWritableAppSession(req);
        if (!appSession.userId || !appSession.authVersion) return next();
        const context = await validateCanonicalSession(pool, {
          userId: appSession.userId,
          authVersion: appSession.authVersion,
        });
        if (!context) {
          await clearAuthenticatedSessionIdentity(req).catch((error) => {
            console.warn("Could not clear invalid canonical session:", error);
          });
          return next();
        }
        setCanonicalRequestAuthContext(req, context);
        return next();
      } catch (error) {
        return next(error);
      }
    });
    app.use(enforceConsultationReadOnly);
  }

  app.get("/api/multi-location/config", (_req, res) => {
    res.json({
      ...MULTI_LOCATION_CONFIG,
      bookingSlotIntervalMinutes,
      cancellationPolicyHours: CANCELLATION_POLICY_HOURS,
      lateArrivalPolicy: process.env.BOOKING_LATE_ARRIVAL_POLICY?.trim().slice(0, 500) || null,
      privacyPolicyUrl: (() => {
        try { const url = new URL(process.env.BOOKING_PRIVACY_POLICY_URL || ""); return url.protocol === "https:" && !url.username && !url.password ? url.href : null; }
        catch { return null; }
      })(),
    });
  });

  // Bootstrap deliberately runs before location resolution: a fresh canonical
  // installation may not yet have an authenticated actor or selected location.
  app.get("/api/auth/bootstrap/status", async (_req, res) => {
    if (authRuntimeMode !== "canonical") {
      return res.status(404).json({ message: "Endpoint indisponível." });
    }
    res.setHeader("Cache-Control", "no-store");
    return res.json(await getCanonicalBootstrapStatus(pool));
  });

  app.post("/api/auth/bootstrap", async (req, res) => {
    if (authRuntimeMode !== "canonical") {
      return res.status(404).json({ message: "Endpoint indisponível." });
    }
    const rateLimitKey = applyRateLimit(
      req,
      res,
      canonicalBootstrapRateLimiter,
      "canonical-bootstrap",
    );
    if (!rateLimitKey) return;
    try {
      const identity = await bootstrapCanonicalAdministrator(pool, req.body);
      canonicalBootstrapRateLimiter.reset(rateLimitKey);
      await establishCanonicalSession(req, identity);
      const context = await loadCanonicalAuthContext(pool, identity.userId);
      if (!context) throw new Error("Canonical administrator unavailable after bootstrap.");
      setCanonicalRequestAuthContext(req, context);
      res.setHeader("Cache-Control", "no-store");
      return res.status(201).json({
        message: "Primeiro administrador criado com sucesso.",
        ...toCanonicalMeResponse(context),
      });
    } catch (error) {
      return sendCanonicalBootstrapError(res, error);
    }
  });

  app.get("/api/runtime-config", (_req, res) => {
    res.json(resolvedBusinessConfig);
  });

  app.get("/manifest.webmanifest", (_req, res) => {
    const manifest = resolvedBusinessConfig.branding.manifest;
    res
      .type("application/manifest+json")
      .setHeader("Cache-Control", "no-store")
      .send(JSON.stringify({
        name: manifest.name,
        short_name: manifest.shortName,
        description: manifest.description,
        start_url: "/admin",
        scope: "/",
        display: "standalone",
        background_color: manifest.backgroundColor,
        theme_color: manifest.themeColor,
        orientation: "portrait-primary",
        icons: manifest.icons,
      }));
  });

  app.get("/api/locations", async (_req, res) => {
    const locations = await listLocations(false);
    const visibleLocations = MULTI_LOCATION_CONFIG.enabled
      ? locations
      : locations.filter((location) => location.isDefault);

    // The location is the first public-booking context. Keep every active shop
    // visible here and let its own catalogue show a clear empty state instead
    // of silently falling back to another shop or hiding the location.
    return res.json(visibleLocations);
  });

  // The token binds the location. The public lookup does not use a selected
  // shop or a location header to choose which information to disclose.
  app.post("/api/appointment-receipts/inspect", async (req, res) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    if (!applyPublicRequestRateLimit(req, res, publicAppointmentReceiptRateLimiter, "appointment-receipt")) return;
    const body = z.object({ token: z.string().length(43) }).strict().safeParse(req.body);
    const receipt = resolvedBusinessConfig.vertical === "beauty" && process.env.USE_MEMORY_STORAGE !== "true"
      && body.success ? await inspectAppointmentReceiptWithPool(pool, body.data.token) : null;
    if (!receipt) return res.status(404).json({ message: "Ligação de consulta inválida ou indisponível." });
    return res.json(receipt);
  });

  app.post("/api/appointment-receipts/withdraw", async (req, res) => {
    res.set({ "Cache-Control":"no-store", "Referrer-Policy":"no-referrer" });
    if (!applyPublicRequestRateLimit(req,res,publicAppointmentReceiptRateLimiter,"appointment-receipt-withdraw")) return;
    if (resolvedBusinessConfig.vertical !== "beauty" || process.env.USE_MEMORY_STORAGE === "true") return res.sendStatus(404);
    const input = z.object({token:z.string().length(43),revision:z.number().int().positive()}).strict().safeParse(req.body);
    if (!input.success) return res.status(400).json({message:"Pedido inválido."});
    try {
      const result = await withdrawAppointmentRequestWithPool(pool,input.data.token,input.data.revision);
      return result ? res.json(result) : res.status(404).json({message:"Ligação de consulta inválida ou indisponível."});
    } catch (error) {
      const sent = sendAppointmentRequestError(res,error,true);
      if (sent) return sent;
      throw error;
    }
  });

  app.use("/api", async (req, res, next) => {
    const startedAt = performanceTimingsEnabled ? performance.now() : 0;
    try {
      // Reuse this request's location snapshot; no shared cache or stale data
      // across requests. The default and selected shop used to read it twice.
      const locations = await listLocations(true);
      const defaultLocation = locations.find((location) => location.isDefault) ?? locations[0];
      if (!defaultLocation) return res.status(503).json({ message: "Localização principal indisponível." });
      if (!MULTI_LOCATION_CONFIG.enabled) {
        let location = defaultLocation;
        const explicitLocationId = req.header("x-location-id")?.trim();
        const strictBeautyV2LocationHeader = runtimeAccessPresetProfile() === "beauty-v2";
        if (strictBeautyV2LocationHeader && explicitLocationId) {
          const requestedLocationId = Number(explicitLocationId);
          if (!Number.isInteger(requestedLocationId) || requestedLocationId <= 0) {
            return res.status(400).json({ message: "Localização inválida." });
          }
          const canonicalContext = getCanonicalRequestAuthContext(req);
          const canUseInactive = Boolean(canonicalContext
            && hasCanonicalCapability(canonicalContext, "locations.manage"));
          const requestedLocation = locations.find((candidate) => candidate.id === requestedLocationId
            && (candidate.isActive || canUseInactive));
          if (!requestedLocation) {
            return res.status(404).json({ message: "Localização não encontrada ou indisponível." });
          }
          if (canonicalContext && !hasAnyCanonicalAccessAtLocation(canonicalContext, requestedLocation.id)) {
            return res.status(403).json({ message: "Não tem acesso a esta localização." });
          }
          location = requestedLocation;
        }
        res.locals.locationId = location.id;
        res.locals.location = location;
        requestLocationIds.set(req, location.id);
        return next();
      }

      const ignoresSelectedLocation = [
        "/account/locations",
        "/account/password",
        "/admin/login",
        "/admin/logout",
        "/admin/me",
        "/user-invites/validate",
        "/user-invites/accept",
      ].includes(req.path)
        || /^\/appointments\/(token|reschedule|cancel)\//.test(req.path)
        || req.path.startsWith("/barber-invites/");
      // <img> cannot supply X-Location-Id. Only this read-only image route accepts
      // the equivalent URL parameter, through the SAME location access checks.
      const imageLocation = req.method === "GET" && (
        /^\/barbers\/\d+\/avatar$/.test(req.path)
        || /^\/public\/team-profile-certificates\/\d+$/.test(req.path)
        || /^\/admin\/team-profiles\/\d+\/certificates\/\d+\/preview$/.test(req.path)
      )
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
      const canonicalContext = getCanonicalRequestAuthContext(req);
      const isPublicBookingRequest = req.path === "/appointments" && req.method === "POST";
      const canUseInactive = (authRuntimeMode === "canonical"
        ? Boolean(canonicalContext && hasCanonicalCapability(canonicalContext, "locations.manage"))
        : appSession.role === "admin" && Boolean(appSession.adminId))
        && !isPublicBookingRequest;
      const location = locations.find((location) => location.id === locationId && (canUseInactive || location.isActive));
      if (!location) return res.status(404).json({ message: "Localização não encontrada ou indisponível." });
      if (authRuntimeMode === "canonical" && canonicalContext && !ignoresSelectedLocation) {
        if (!hasAnyCanonicalAccessAtLocation(canonicalContext, location.id)) {
          return res.status(403).json({ message: "Não tem acesso a esta localização." });
        }
      } else if (appSession.role === "barber" && appSession.barberId && !ignoresSelectedLocation) {
        const allowedLocationIds = await getLocationIdsForBarber(Number(appSession.barberId));
        if (!allowedLocationIds.includes(location.id)) {
          return res.status(403).json({ message: "Não tem acesso a esta localização." });
        }
      }
      res.locals.locationId = location.id;
      res.locals.location = location;
      requestLocationIds.set(req, location.id);
      return next();
    } catch (error) {
      return next(error);
    } finally {
      if (startedAt) recordPhase("location", startedAt);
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

      if (authRuntimeMode === "canonical") {
        const rateLimitKey = applyRateLimit(
          req,
          res,
          canonicalLoginRateLimiter,
          "login",
          normalizedUsername,
        );
        if (!rateLimitKey) return;
        const authenticated = await authenticateCanonicalUser(pool, normalizedUsername, password);
        if (!authenticated) {
          return res.status(401).json({ message: "Utilizador ou palavra-passe incorretos" });
        }
        canonicalLoginRateLimiter.reset(rateLimitKey);
        await establishCanonicalSession(req, authenticated.identity);
        setCanonicalRequestAuthContext(req, authenticated.context);
        return res.json({
          message: "Login efetuado com sucesso",
          ...toCanonicalMeResponse(authenticated.context),
        });
      }
      
      // Try admin login first
      const admin = await storage.getAdminByUsername(normalizedUsername);
      if (admin && (await bcrypt.compare(password, admin.password))) {
        await establishLegacySession(req, { role: "admin", adminId: admin.id });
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
          await establishLegacySession(req, { role: "barber", barberId: barber.id });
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

  app.post("/api/admin/logout", async (req, res) => {
    try {
      await destroyAuthenticatedSession(req);
      return res.json({ message: "Logout efetuado" });
    } catch (error) {
      console.error("Logout error:", error);
      return res.status(500).json({ message: "Erro ao sair" });
    }
  });

  app.get("/api/admin/me", async (req, res) => {
    if (authRuntimeMode === "canonical") {
      const context = getCanonicalRequestAuthContext(req);
      return res.json(context ? toCanonicalMeResponse(context) : { authorized: false, role: "" });
    }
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
    if (authRuntimeMode === "canonical") {
      const context = getCanonicalRequestAuthContext(req);
      if (!context?.isGlobalAdministrator) {
        return res.status(401).json({ message: "Não autorizado" });
      }
      return next();
    }
    const appSession = getAppSession(req);
    if (appSession.role !== "admin" || !appSession.adminId) {
      return res.status(401).json({ message: "Não autorizado" });
    }
    next();
  };

  const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
    if (authRuntimeMode === "canonical") {
      return getCanonicalRequestAuthContext(req)
        ? next()
        : res.status(401).json({ message: "Não autorizado" });
    }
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

  const requireCatalogView = requireCapabilityAtLocation("catalog.view", requireAuth);
  const requireExtrasRead = requireAnyCapabilityAtLocation(
    ["appointments.create_manual", "extras.manage"],
    requireAdmin,
  );
  const requireDiagnostics = requireGlobalCapability("system.diagnostics", requireAdmin);
  const requireCommunicationOperator = requireNotificationOperator();
  const requireLocationsManage = requireGlobalCapability("locations.manage", requireAdmin);
  const requireAuditView = requireCapabilityAtLocation("audit.view", requireAdmin);
  const requireExtrasManage = requireCapabilityAtLocation("extras.manage", requireAdmin);
  const requireExpensesManage = requireCapabilityAtLocation("finance.manage_expenses", requireAdmin);
  const requireInternalCostsRead = requireAnyCapabilityAtLocation(
    ["finance.manage_expenses"],
    requireAdmin,
  );
  const requireInternalCostsManage = requireExpensesManage;
  const requireTeamLocationAssignment = requireCapabilityAtLocation("team.assign_location", requireAdmin);
  const requireCatalogLocationManage = requireCapabilityAtLocation("catalog.manage_location", requireAdmin);
  const requireCatalogGlobalManage = requireGlobalCapability("catalog.manage_global", requireAdmin);
  const requireUsersManage = requireGlobalCapability("users.manage", requireAdmin);
  const requireSettingsManage = requireGlobalCapability("settings.manage", requireAdmin);
  const requireUsersAndAccessManage = requireAllGlobalCapabilities(
    ["users.manage", "access.manage"],
    requireAdmin,
  );
  const requireShopHoursManage = requireCapabilityAtLocation("hours.manage_establishment", requireAdmin);
  const requireCustomerBlock = requireCapabilityAtLocation("customers.block", requireAdmin);
  const requireTeamGlobalManage = requireGlobalCapability("team.manage_global", requireAdmin);
  const requireCompensationManage = requireCapabilityAtLocation("finance.manage_compensation", requireAdmin);
  const requireTeamAppointmentsManage = requireCapabilityAtLocation("appointments.manage_team", requireAdmin);
  const requireAppointmentRequestsRead = requireAnyCapabilityAtLocation(
    ["appointment_requests.view", "appointments.manage_team"],
    requireAdmin,
  );
  const canManageInternalCosts = (req: Request, locationId: number) => {
    if (authRuntimeMode === "canonical") {
      const context = getCanonicalRequestAuthContext(req);
      return Boolean(context && hasCanonicalCapability(context, "finance.manage_expenses", locationId));
    }
    const session = getAppSession(req);
    return session.role === "admin" && Boolean(session.adminId);
  };
  const canManageAppointmentTerms = (req: Request, locationId: number) => {
    if (authRuntimeMode === "canonical") {
      const context = getCanonicalRequestAuthContext(req);
      return Boolean(context && (
        hasCanonicalCapability(context, "catalog.manage_location", locationId)
        || hasCanonicalCapability(context, "catalog.manage_global")
      ));
    }
    const session = getAppSession(req);
    return session.role === "admin" && Boolean(session.adminId);
  };
  const appointmentResponses = async <T extends Appointment>(
    req: Request,
    locationId: number,
    appointments: T[],
  ) => {
    if (canManageInternalCosts(req, locationId)) return attachAppointmentExtras(appointments);
    return (await attachCommercialAppointmentExtras(appointments)).map(toAdminOperationalAppointment);
  };
  const requireManagementAuth = (req: Request, res: Response, next: NextFunction) => authRuntimeMode === "canonical"
    ? requireAuth(req, res, next)
    : requireAdmin(req, res, next);

  const beautyV2FeatureSettingSchema = z.object({
    enabled: z.boolean(),
    locationId: z.number().int().positive().nullable().optional().default(null),
  });
  const beautyV2MasterEnabled = parseBeautyV2MasterSwitch(process.env.BEAUTY_V2_FEATURES_ENABLED);

  app.get("/api/admin/beauty-v2/features", requireSettingsManage, async (req, res) => {
    const locationId = req.query.locationId === undefined
      ? null
      : Number.parseInt(String(req.query.locationId), 10);
    if (locationId !== null && (!Number.isInteger(locationId) || locationId <= 0)) {
      return res.status(400).json({ message: "Localização inválida." });
    }
    const settings = await listBeautyV2FeatureSettings();
    return res.json({
      masterEnabled: beautyV2MasterEnabled,
      settings,
      effective: resolveBeautyV2Features({
        masterEnabled: beautyV2MasterEnabled,
        settings,
        locationId,
      }),
    });
  });

  app.put("/api/admin/beauty-v2/features/:featureName", requireSettingsManage, async (req, res) => {
    const parsedFeatureName = z.enum(beautyV2FeatureNames).safeParse(req.params.featureName);
    if (!parsedFeatureName.success) {
      return res.status(404).json({ message: "Funcionalidade Beauty v2 desconhecida." });
    }
    const featureName = parsedFeatureName.data;
    const input = beautyV2FeatureSettingSchema.parse(req.body);
    const setting = await setBeautyV2FeatureSetting({ featureName, ...input });
    const effective = resolveBeautyV2Features({
      masterEnabled: beautyV2MasterEnabled,
      settings: await listBeautyV2FeatureSettings(),
      locationId: input.locationId,
    });
    recordAuditLog(req, {
      action: "beauty_v2_feature_updated",
      entityType: "business_feature_setting",
      locationId: input.locationId,
      summary: `Feature Beauty v2 ${featureName} configurada.`,
      metadata: { featureName, enabled: input.enabled },
    });
    return res.json({
      setting,
      effectiveEnabled: effective[featureName],
      masterEnabled: beautyV2MasterEnabled,
    });
  });

  const appointmentRequestOptions = {
    masterEnabled: beautyV2MasterEnabled,
    businessVertical: resolvedBusinessConfig.vertical,
    appointmentNotificationsEnabled: appointmentNotificationEventsEnabled,
    appointmentRemindersEnabled,
    proposalEmailsEnabled: appointmentRequestProposalEmailsEnabled,
    clientLifecycleEmailsEnabled: appointmentRequestClientEmailsEnabled,
  } as const;
  const appointmentCommunicationOptions = {
    masterEnabled: beautyV2MasterEnabled,
    businessVertical: resolvedBusinessConfig.vertical,
  } as const;
  const canIssueBeautyReceipt = beautyV2MasterEnabled && resolvedBusinessConfig.vertical === "beauty"
    && process.env.USE_MEMORY_STORAGE !== "true";
  app.get("/api/appointment-receipts/availability", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const enabled = canIssueBeautyReceipt && await appointmentReceiptsEnabled(pool, Number(res.locals.locationId));
    return res.json({ enabled });
  });
  const receiptAdminRoutes = [
    { path: "/api/admin/appointment-requests/:id/receipt-link", kind: "request" },
    { path: "/api/admin/appointments/:id/receipt-link", kind: "appointment" },
  ] as const;
  const requireReceiptCustomerAccess = requireCapabilityAtLocation("customers.view_team", requireAdmin);
  for (const { path, kind } of receiptAdminRoutes) {
    app.post(path, requireTeamAppointmentsManage, requireReceiptCustomerAccess, async (req, res) => {
      res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      if (!applyRateLimit(req, res, adminAppointmentProposalCommunicationRateLimiter, "appointment-receipt-admin")) return;
      const locationId = Number(res.locals.locationId);
      const id = parsePositiveInteger(req.params.id);
      const body = z.object({ rotate: z.boolean().optional() }).strict().safeParse(req.body);
      if (!body.success) return res.status(400).json({ message: "Pedido de ligação inválido." });
      const { rotate } = body.data;
      const receipt = id !== null && canIssueBeautyReceipt && await appointmentReceiptsEnabled(pool, locationId)
        ? await issueAdminAppointmentReceipt(pool, { kind, id, locationId }, rotate === true)
        : null;
      if (!receipt) return res.status(404).json({ message: "Ligação de consulta indisponível." });
      recordAuditLog(req, {
        action: rotate ? "appointment_receipt.rotated" : "appointment_receipt.shared",
        entityType: kind === "request" ? "appointment_request" : "appointment",
        entityId: id,
        locationId,
        summary: rotate ? "Ligação de consulta substituída." : "Ligação de consulta obtida.",
      });
      return res.json(receipt);
    });
  }
  async function getAppointmentsForConflictChecks(day: string, barberId?: number) {
    const multiService = beautyV2MasterEnabled && resolvedBusinessConfig.vertical === "beauty";
    const records = await attachAppointmentAvailabilityWindows(await storage.getAppointmentsRange(
      multiService ? undefined : barberId, shiftCalendarDateKey(day, -1), shiftCalendarDateKey(day, 1),
    ));
    return multiService ? attachAppointmentServiceSegments(records) : records;
  }

  app.get("/api/beauty-v2/features", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const locationId = Number(res.locals.locationId);
    const settings = await listBeautyV2FeatureSettings();
    const effective = resolveBeautyV2Features({
      masterEnabled: beautyV2MasterEnabled,
      settings,
      locationId,
    });
    return res.json({
      enabled: beautyV2MasterEnabled && resolvedBusinessConfig.vertical === "beauty",
      appointmentRequests: effective.appointmentRequests,
      multiServiceAppointments: effective.multiServiceAppointments,
      parallelServiceScheduling: effective.parallelServiceScheduling,
      notificationDeliveryStatus: effective.notificationDeliveryStatus,
      consultationRole: effective.consultationRole,
      teamProfiles: effective.teamProfiles,
      googleReviews: effective.googleReviews,
      appointmentRequestsAvailable: beautyV2MasterEnabled
        && resolvedBusinessConfig.vertical === "beauty"
        && settings.some((setting) => setting.featureName === "appointmentRequests" && setting.enabled),
    });
  });

  const requireTeamProfilesEnabled = async (_req: Request, res: Response, next: NextFunction) => {
    if (!beautyV2MasterEnabled || resolvedBusinessConfig.vertical !== "beauty") {
      return res.status(404).json({ message: "Funcionalidade indisponível." });
    }
    const effective = resolveBeautyV2Features({
      masterEnabled: beautyV2MasterEnabled,
      settings: await listBeautyV2FeatureSettings(),
      locationId: Number(res.locals.locationId),
    });
    if (!effective.teamProfiles) return res.status(404).json({ message: "Perfil não disponível." });
    next();
  };

  app.get("/api/public/team-profiles", requireTeamProfilesEnabled, async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await listPublicTeamProfiles(pool, Number(res.locals.locationId)));
  });

  app.get("/api/public/team-profiles/:slug", requireTeamProfilesEnabled, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const profiles = await listPublicTeamProfiles(pool, Number(res.locals.locationId), req.params.slug);
    if (!profiles[0]) return res.status(404).json({ message: "Perfil não disponível." });
    res.json(profiles[0]);
  });

  app.get("/api/admin/team-profiles/:barberId", requireTeamGlobalManage, requireTeamProfilesEnabled, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.barberId);
      if (barberId === null) return res.status(400).json({ message: "Profissional inválida." });
      res.json(await getAdminTeamProfile(pool, Number(res.locals.locationId), barberId));
    } catch (error) {
      if (error instanceof TeamProfileError) return res.status(error.status).json({ code: error.code, message: error.message });
      console.error("Load team profile error:", error);
      res.status(500).json({ message: "Não foi possível carregar o perfil público." });
    }
  });

  app.put("/api/admin/team-profiles/:barberId", requireTeamGlobalManage, requireTeamProfilesEnabled, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.barberId);
      if (barberId === null) return res.status(400).json({ message: "Profissional inválida." });
      const profile = teamProfileUpdateSchema.parse(req.body);
      const canonicalContext = getCanonicalRequestAuthContext(req);
      const updated = await saveAdminTeamProfile(pool, {
        locationId: Number(res.locals.locationId),
        barberId,
        actorUserId: canonicalContext?.user.id ?? null,
        profile,
      });
      recordAuditLog(req, {
        action: "team_profile.updated",
        entityType: "barber_public_profile",
        entityId: barberId,
        summary: `Perfil público atualizado: ${updated.name}`,
        metadata: {
          professionalId: barberId,
          published: updated.isPublished,
          qualificationCount: updated.qualifications.length,
          testimonialCount: updated.testimonials.length,
        },
      });
      res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message ?? "Dados inválidos.", field: error.issues[0]?.path.join(".") });
      }
      if (error instanceof TeamProfileError) return res.status(error.status).json({ code: error.code, message: error.message });
      console.error("Save team profile error:", error);
      res.status(500).json({ message: "Não foi possível guardar o perfil público." });
    }
  });

  const certificatePublicationSchema = z.object({
    publicationAuthorized: z.boolean(),
    isPublished: z.boolean(),
  }).strict();
  const certificateRawBody = expressRaw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "10mb",
  });
  const sendCertificateError = (res: Response, error: unknown) => {
    if (error instanceof CertificateImageError || error instanceof TeamProfileCertificateError) {
      return res.status(error.status).json({ code: error.code, message: error.message });
    }
    if (error instanceof CertificateStorageError) {
      return res.status(error.code === "CERTIFICATE_STORAGE_NOT_CONFIGURED" ? 503 : 502)
        .json({ code: error.code, message: error.message });
    }
    return null;
  };

  app.post(
    "/api/admin/team-profiles/:barberId/qualifications/:qualificationId/certificate",
    requireTeamGlobalManage,
    requireTeamProfilesEnabled,
    certificateRawBody,
    async (req, res) => {
      try {
        const barberId = parsePositiveInteger(req.params.barberId);
        const qualificationId = parsePositiveInteger(req.params.qualificationId);
        if (barberId === null || qualificationId === null) return res.status(400).json({ message: "Identificador inválido." });
        if (!Buffer.isBuffer(req.body)) return res.status(400).json({ message: "Envie uma imagem válida." });
        const image = await processCertificateImage(req.body, req.headers["content-type"]?.split(";", 1)[0] ?? "");
        const canonicalContext = getCanonicalRequestAuthContext(req);
        const certificate = await uploadTeamProfileCertificate({
          pool,
          storage: createTeamProfileCertificateStorageFromEnvironment(),
          locationId: Number(res.locals.locationId),
          barberId,
          qualificationId,
          actorUserId: canonicalContext?.user.id ?? null,
          image,
        });
        recordAuditLog(req, {
          action: "team_profile.certificate_uploaded",
          entityType: "barber_qualification_document",
          entityId: certificate.id,
          summary: "Imagem de certificado processada e guardada.",
          metadata: { professionalId: barberId, qualificationId, byteSize: certificate.byteSize },
        });
        return res.status(201).json(certificate);
      } catch (error) {
        const response = sendCertificateError(res, error);
        if (response) return response;
        console.error("Upload team certificate error:", error);
        return res.status(500).json({ message: "Não foi possível processar o certificado." });
      }
    },
  );

  app.patch("/api/admin/team-profiles/:barberId/certificates/:documentId", requireTeamGlobalManage, requireTeamProfilesEnabled, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.barberId);
      const documentId = parsePositiveInteger(req.params.documentId);
      if (barberId === null || documentId === null) return res.status(400).json({ message: "Identificador inválido." });
      const update = certificatePublicationSchema.parse(req.body);
      const canonicalContext = getCanonicalRequestAuthContext(req);
      const certificate = await updateTeamProfileCertificatePublication({
        pool, locationId: Number(res.locals.locationId), barberId, documentId,
        actorUserId: canonicalContext?.user.id ?? null, ...update,
      });
      recordAuditLog(req, {
        action: "team_profile.certificate_publication_updated",
        entityType: "barber_qualification_document",
        entityId: documentId,
        summary: certificate.isPublished ? "Certificado publicado." : "Publicação do certificado revogada.",
        metadata: { professionalId: barberId, qualificationId: certificate.qualificationId, published: certificate.isPublished },
      });
      return res.json(certificate);
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0]?.message ?? "Dados inválidos." });
      const response = sendCertificateError(res, error);
      if (response) return response;
      console.error("Update team certificate error:", error);
      return res.status(500).json({ message: "Não foi possível atualizar o certificado." });
    }
  });

  app.delete("/api/admin/team-profiles/:barberId/certificates/:documentId", requireTeamGlobalManage, requireTeamProfilesEnabled, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.barberId);
      const documentId = parsePositiveInteger(req.params.documentId);
      if (barberId === null || documentId === null) return res.status(400).json({ message: "Identificador inválido." });
      const canonicalContext = getCanonicalRequestAuthContext(req);
      const result = await removeTeamProfileCertificate({
        pool, storage: createTeamProfileCertificateStorageFromEnvironment(),
        locationId: Number(res.locals.locationId), barberId, documentId,
        actorUserId: canonicalContext?.user.id ?? null,
      });
      recordAuditLog(req, {
        action: "team_profile.certificate_removed",
        entityType: "barber_qualification_document",
        entityId: documentId,
        summary: "Certificado removido do perfil público.",
        metadata: { professionalId: barberId, pendingCleanup: result.pendingCleanup },
      });
      return res.json(result);
    } catch (error) {
      const response = sendCertificateError(res, error);
      if (response) return response;
      console.error("Remove team certificate error:", error);
      return res.status(500).json({ message: "Não foi possível remover o certificado." });
    }
  });

  app.get("/api/admin/team-profiles/:barberId/certificates/:documentId/preview", requireTeamGlobalManage, requireTeamProfilesEnabled, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.barberId);
      const documentId = parsePositiveInteger(req.params.documentId);
      if (barberId === null || documentId === null) return res.status(400).json({ message: "Identificador inválido." });
      const signedUrl = await getAdminTeamProfileCertificateSignedUrl({
        pool, storage: createTeamProfileCertificateStorageFromEnvironment(),
        locationId: Number(res.locals.locationId), barberId, documentId,
      });
      res.setHeader("Cache-Control", "private, no-store");
      return res.redirect(302, signedUrl);
    } catch (error) {
      const response = sendCertificateError(res, error);
      if (response) return response;
      return res.status(500).json({ message: "Não foi possível abrir o certificado." });
    }
  });

  app.post("/api/admin/team-profile-certificates/cleanup", requireTeamGlobalManage, requireTeamProfilesEnabled, async (req, res) => {
    try {
      const result = await cleanupTeamProfileCertificateOrphans({
        pool,
        storage: createTeamProfileCertificateStorageFromEnvironment(),
        locationId: Number(res.locals.locationId),
      });
      if (result.removed > 0) recordAuditLog(req, {
        action: "team_profile.certificate_cleanup",
        entityType: "barber_qualification_document",
        summary: "Limpeza de certificados incompletos concluída.",
        metadata: { inspected: result.inspected, removed: result.removed },
      });
      return res.json(result);
    } catch (error) {
      const response = sendCertificateError(res, error);
      if (response) return response;
      return res.status(500).json({ message: "Não foi possível concluir a limpeza." });
    }
  });

  app.get("/api/public/team-profile-certificates/:documentId", requireTeamProfilesEnabled, async (req, res) => {
    try {
      const documentId = parsePositiveInteger(req.params.documentId);
      if (documentId === null) return res.status(404).json({ message: "Certificado não disponível." });
      const signedUrl = await getPublicTeamProfileCertificateSignedUrl({
        pool, storage: createTeamProfileCertificateStorageFromEnvironment(),
        locationId: Number(res.locals.locationId), documentId,
      });
      res.setHeader("Cache-Control", "private, no-store");
      return res.redirect(302, signedUrl);
    } catch (error) {
      const response = sendCertificateError(res, error);
      if (response) return response;
      return res.status(500).json({ message: "Não foi possível abrir o certificado." });
    }
  });

  const requireGoogleReviewsEnabled = async (_req: Request, res: Response, next: NextFunction) => {
    if (!beautyV2MasterEnabled || resolvedBusinessConfig.vertical !== "beauty") {
      return res.status(404).json({ message: "Funcionalidade indisponível." });
    }
    const effective = resolveBeautyV2Features({
      masterEnabled: beautyV2MasterEnabled,
      settings: await listBeautyV2FeatureSettings(),
      locationId: Number(res.locals.locationId),
    });
    if (!effective.googleReviews) return res.status(404).json({ message: "Avaliações Google indisponíveis." });
    next();
  };

  app.get("/api/public/google-reviews", requireGoogleReviewsEnabled, async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const presentation = await getPublicGoogleReviewsPresentation(pool, Number(res.locals.locationId));
    if (!presentation) return res.status(404).json({ message: "Avaliações Google ainda não configuradas." });
    return res.json(presentation);
  });

  app.get("/api/admin/google-reviews", requireLocationsManage, requireGoogleReviewsEnabled, async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      return res.json(await getAdminGoogleReviewSettings(pool, Number(res.locals.locationId)));
    } catch (error) {
      if (error instanceof GoogleReviewSettingsError) return res.status(error.status).json({ code: error.code, message: error.message });
      console.error("Load Google review settings error:", error);
      return res.status(500).json({ message: "Não foi possível carregar a configuração das avaliações Google." });
    }
  });

  app.put("/api/admin/google-reviews", requireLocationsManage, requireGoogleReviewsEnabled, async (req, res) => {
    try {
      const settings = googleReviewSettingsUpdateSchema.parse(req.body);
      const updated = await saveAdminGoogleReviewSettings(pool, {
        locationId: Number(res.locals.locationId),
        settings,
      });
      recordAuditLog(req, {
        action: "google_reviews.settings_updated",
        entityType: "location_google_review_settings",
        entityId: Number(res.locals.locationId),
        locationId: Number(res.locals.locationId),
        summary: "Ligações oficiais das avaliações Google atualizadas.",
        metadata: {
          configured: true,
          placeIdConfigured: Boolean(updated.googlePlaceId),
        },
      });
      return res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message ?? "Configuração inválida.", field: error.issues[0]?.path.join(".") });
      }
      if (error instanceof GoogleReviewSettingsError) return res.status(error.status).json({ code: error.code, message: error.message });
      console.error("Save Google review settings error:", error);
      return res.status(500).json({ message: "Não foi possível guardar a configuração das avaliações Google." });
    }
  });

  const parallelCompatibilityPairSchema = z.object({
    firstServiceId: z.number().int().positive(),
    secondServiceId: z.number().int().positive(),
    allowSameStart: z.boolean().optional(),
    allowPartialOverlap: z.boolean().optional(),
  }).refine((pair) => pair.firstServiceId !== pair.secondServiceId, {
    message: "Selecione dois serviços diferentes.",
  });

  const parallelCompatibilityUpdateSchema = z.object({
    // The appointment limit is 12 services, but the catalogue may contain many more pairs.
    pairs: z.array(parallelCompatibilityPairSchema).max(5000),
    partialOverlapEnabled: z.boolean().optional(),
    revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  });

  type ParallelCompatibilityPair = {
    firstServiceId: number;
    secondServiceId: number;
    allowSameStart: boolean;
    allowPartialOverlap: boolean;
  };

  function parallelCompatibilityRevision(pairs: ParallelCompatibilityPair[], partialOverlapEnabled: boolean | null) {
    const ordered = [...pairs].sort((a, b) => a.firstServiceId - b.firstServiceId || a.secondServiceId - b.secondServiceId);
    return createHash("sha256").update(JSON.stringify([
      partialOverlapEnabled,
      ordered.map(({ firstServiceId, secondServiceId, allowSameStart, allowPartialOverlap }) =>
        [firstServiceId, secondServiceId, allowSameStart, allowPartialOverlap]),
    ])).digest("hex");
  }

  app.get("/api/admin/parallel-service-compatibilities", requireCatalogLocationManage, async (_req, res) => {
    if (!beautyV2MasterEnabled || resolvedBusinessConfig.vertical !== "beauty") {
      return res.status(404).json({ message: "Funcionalidade indisponível." });
    }
    const locationId = Number(res.locals.locationId);
    const { rows } = await pool.query<{
      partialOverlapEnabled: boolean | null;
      pairs: ParallelCompatibilityPair[];
    }>(`
      SELECT (to_jsonb(location)->>'partial_service_overlap_enabled')::boolean AS "partialOverlapEnabled",
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'firstServiceId', first_service_id,
            'secondServiceId', second_service_id,
            'allowSameStart', coalesce((to_jsonb(pair)->>'allow_same_start')::boolean, true),
            'allowPartialOverlap', coalesce((to_jsonb(pair)->>'allow_partial_overlap')::boolean, false)
          ) ORDER BY first_service_id, second_service_id)
          FROM ${qualifiedAppTable("parallel_service_compatibilities")} pair
          WHERE pair.location_id = location.id
        ), '[]'::jsonb) AS pairs
      FROM ${qualifiedAppTable("locations")} location WHERE id = $1
    `, [locationId]);
    const settings = rows[0] ?? { pairs: [], partialOverlapEnabled: null };
    return res.json({ ...settings, revision: parallelCompatibilityRevision(settings.pairs, settings.partialOverlapEnabled) });
  });

  app.put("/api/admin/parallel-service-compatibilities", requireCatalogLocationManage, async (req, res) => {
    if (!beautyV2MasterEnabled || resolvedBusinessConfig.vertical !== "beauty") {
      return res.status(404).json({ message: "Funcionalidade indisponível." });
    }
    const locationId = Number(res.locals.locationId);
    const input = parallelCompatibilityUpdateSchema.parse(req.body);
    const normalized = new Map(input.pairs.map((pair) => {
      const firstServiceId = Math.min(pair.firstServiceId, pair.secondServiceId);
      const secondServiceId = Math.max(pair.firstServiceId, pair.secondServiceId);
      return [serviceCompatibilityKey(firstServiceId, secondServiceId), { ...pair, firstServiceId, secondServiceId }] as const;
    }));
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const setting = await client.query<{ enabled: boolean | null }>(`
        SELECT (to_jsonb(location)->>'partial_service_overlap_enabled')::boolean AS enabled
        FROM ${qualifiedAppTable("locations")} location WHERE id = $1 FOR UPDATE
      `, [locationId]);
      const enabled = setting.rows[0]?.enabled ?? null;
      const supportsPartial = enabled !== null;
      if (!supportsPartial && (input.partialOverlapEnabled !== undefined || Array.from(normalized.values()).some((pair) => pair.allowPartialOverlap || pair.allowSameStart === false))) {
        await client.query("ROLLBACK");
        return res.status(409).json({ message: "A configuração de sobreposição parcial ainda não está disponível." });
      }
      const existing = await client.query<ParallelCompatibilityPair>(`
        SELECT first_service_id AS "firstServiceId", second_service_id AS "secondServiceId",
          coalesce((to_jsonb(pair)->>'allow_same_start')::boolean, true) AS "allowSameStart",
          coalesce((to_jsonb(pair)->>'allow_partial_overlap')::boolean, false) AS "allowPartialOverlap"
        FROM ${qualifiedAppTable("parallel_service_compatibilities")} pair WHERE location_id = $1
      `, [locationId]);
      if (input.revision && input.revision !== parallelCompatibilityRevision(existing.rows, enabled)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ message: "A configuração foi alterada entretanto. Atualize os dados antes de voltar a guardar." });
      }

      const previous = new Map(existing.rows.map((pair) => [serviceCompatibilityKey(pair.firstServiceId, pair.secondServiceId), pair]));
      const candidatePairs = [...existing.rows, ...Array.from(normalized.values())];
      const serviceIds = Array.from(new Set(candidatePairs.flatMap((pair) => [pair.firstServiceId, pair.secondServiceId])));
      const available = await client.query<{ service_id: number }>(`
        SELECT service_id FROM ${qualifiedAppTable("service_locations")}
        WHERE location_id = $1 AND is_active = true AND service_id = ANY($2::int[])
        ORDER BY service_id FOR SHARE
      `, [locationId, serviceIds]);
      const activeIds = new Set(available.rows.map(({ service_id }) => service_id));
      const isActivePair = (pair: ParallelCompatibilityPair) => activeIds.has(pair.firstServiceId) && activeIds.has(pair.secondServiceId);
      const next = new Map<string, ParallelCompatibilityPair>();
      for (const [key, inputPair] of Array.from(normalized)) {
        const saved = previous.get(key);
        const pair = {
          ...inputPair,
          allowSameStart: inputPair.allowSameStart ?? saved?.allowSameStart ?? true,
          allowPartialOverlap: inputPair.allowPartialOverlap ?? saved?.allowPartialOverlap ?? false,
        };
        if (!isActivePair(pair) && (!saved || saved.allowSameStart !== pair.allowSameStart || saved.allowPartialOverlap !== pair.allowPartialOverlap)) {
          await client.query("ROLLBACK");
          return res.status(409).json({ message: "Só é possível alterar autorizações entre serviços ativos neste estabelecimento." });
        }
        if (!pair.allowSameStart && !pair.allowPartialOverlap) {
          await client.query("ROLLBACK");
          return res.status(400).json({ message: "Selecione pelo menos um modo para cada par autorizado." });
        }
        next.set(key, pair);
      }
      for (const [key, saved] of Array.from(previous)) {
        if (next.has(key)) continue;
        if (!isActivePair(saved)) {
          // A legacy client can omit a disabled pair. Keep it until both offers can be edited again.
          next.set(key, saved);
        } else {
          await client.query(`
            DELETE FROM ${qualifiedAppTable("parallel_service_compatibilities")}
            WHERE location_id = $1 AND first_service_id = $2 AND second_service_id = $3
          `, [locationId, saved.firstServiceId, saved.secondServiceId]);
        }
      }
      if (supportsPartial && input.partialOverlapEnabled !== undefined) {
        await client.query(`UPDATE ${qualifiedAppTable("locations")} SET partial_service_overlap_enabled = $2 WHERE id = $1`,
          [locationId, input.partialOverlapEnabled]);
      }
      for (const [key, pair] of Array.from(next)) {
        const saved = previous.get(key);
        if (saved && pair.allowSameStart === saved.allowSameStart && pair.allowPartialOverlap === saved.allowPartialOverlap) continue;
        if (supportsPartial) {
          await client.query(`
            INSERT INTO ${qualifiedAppTable("parallel_service_compatibilities")}
              (location_id, first_service_id, second_service_id, allow_same_start, allow_partial_overlap)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (location_id, first_service_id, second_service_id) DO UPDATE
            SET allow_same_start = EXCLUDED.allow_same_start, allow_partial_overlap = EXCLUDED.allow_partial_overlap
          `, [locationId, pair.firstServiceId, pair.secondServiceId, pair.allowSameStart, pair.allowPartialOverlap]);
        } else {
          await client.query(`
            INSERT INTO ${qualifiedAppTable("parallel_service_compatibilities")}
              (location_id, first_service_id, second_service_id)
            VALUES ($1, $2, $3)
          `, [locationId, pair.firstServiceId, pair.secondServiceId]);
        }
      }
      await client.query("COMMIT");
      const pairs = Array.from(next.values());
      const partialOverlapEnabled = input.partialOverlapEnabled ?? enabled;
      await recordAuditLog(req, {
        action: "parallel_service_compatibilities_updated",
        entityType: "service_compatibility",
        locationId,
        summary: "Compatibilidades de serviços simultâneos atualizadas.",
        metadata: { pairCount: pairs.length, partialPairCount: pairs.filter((pair) => pair.allowPartialOverlap).length, partialOverlapEnabled },
      });
      return res.json({ pairs, partialOverlapEnabled, revision: parallelCompatibilityRevision(pairs, partialOverlapEnabled) });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.post("/api/appointment-requests/availability", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const locationId = Number(res.locals.locationId);
    if (!applyPublicRequestRateLimit(
      req,
      res,
      publicAppointmentAvailabilityRateLimiter,
      "appointment-request-availability",
      locationId,
    )) return;
    try {
      const input = appointmentRequestAvailabilitySchema.parse(req.body);
      const window = currentPublicBookingWindow();
      if (input.date < window.today || input.date > window.maxDate) {
        return sendPublicBookingWindowClosed(res);
      }
      return res.json(await previewSequentialAppointmentAvailabilityWithPool(pool, {
        locationId,
        date: input.date,
        executionMode: input.executionMode,
        services: input.services,
        slotIntervalMinutes: bookingSlotIntervalMinutes,
      }, appointmentRequestOptions));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error, true);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/appointment-requests", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const locationId = Number(res.locals.locationId);
    if (!applyPublicRequestRateLimit(
      req,
      res,
      publicAppointmentRequestRateLimiter,
      "appointment-request-create",
      locationId,
    )) return;
    try {
      const input = createAppointmentRequestSchema.parse(req.body);
      const result = await createAppointmentRequestWithPool(
        pool,
        locationId,
        input,
        { ...appointmentRequestOptions, publicWindow: { window: currentPublicBookingWindow(), timeZone: requestLocationTimeZone(res) } },
      );
      return res.status(result.reused ? 200 : 201).json(result);
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  const qaLocationId = parsePositiveInteger(process.env.BEAUTY_QA_LOCATION_ID);
  if (qaLocationId !== null && process.env.APP_ENV?.trim().toLowerCase() === "development"
    && process.env.USE_MEMORY_STORAGE !== "true" && authRuntimeMode === "canonical"
    && runtimeAccessPresetProfile() === "beauty-v2") {
    const requireQaCampaignAccess: RequestHandler = (req, res, next) => {
      const context = getCanonicalRequestAuthContext(req);
      if (!context?.isGlobalAdministrator || Number(res.locals.locationId) !== qaLocationId) {
        return res.status(403).json({ message: "Acesso à campanha QA não autorizado." });
      }
      next();
    };
    app.post("/api/admin/beauty-v2/qa/campaigns", requireSettingsManage, requireQaCampaignAccess, async (req, res) => {
      const { reference } = z.object({ reference: z.string().regex(/^QA-[A-Z0-9-]{3,60}$/) }).strict().parse(req.body);
      const campaign = await createBeautyQaCampaign(pool, qaLocationId, getCanonicalRequestAuthContext(req)!.user.id, reference);
      if (!campaign) return res.status(409).json({ message: "Já existe uma campanha QA com esta referência." });
      return res.status(201).json({ ...campaign, locationId: qaLocationId });
    });
    app.post("/api/admin/beauty-v2/qa/campaigns/:campaignId/requests", requireSettingsManage, requireQaCampaignAccess, async (req, res) => {
      try {
        const campaignId = z.string().uuid().parse(req.params.campaignId);
        const input = createAppointmentRequestSchema.parse(req.body);
        const result = await createAppointmentRequestWithPool(pool, qaLocationId, input, {
          ...appointmentRequestOptions,
          qaCampaign: { id: campaignId, actorUserId: getCanonicalRequestAuthContext(req)!.user.id },
        });
        return res.status(result.reused ? 200 : 201).json(result);
      } catch (error) {
        const sent = sendAppointmentRequestError(res, error);
        if (sent) return sent;
        throw error;
      }
    });
  }

  app.post("/api/appointment-request-proposals/respond", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!applyPublicRequestRateLimit(
      req,
      res,
      publicAppointmentProposalRateLimiter,
      "appointment-request-proposal-response",
    )) return;
    try {
      const input = appointmentRequestProposalResponseSchema.parse(req.body);
      const result = await respondToAppointmentRequestProposalWithPool(
        pool,
        input,
        appointmentRequestOptions,
      );
      return res.json({ decision: result.decision, reused: result.reused, request: { status: result.request.status } });
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error, true);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/appointment-request-proposals/inspect", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!applyPublicRequestRateLimit(
      req,
      res,
      publicAppointmentProposalRateLimiter,
      "appointment-request-proposal-inspect",
    )) return;
    try {
      const input = appointmentRequestProposalTokenSchema.parse(req.body);
      return res.json(await inspectAppointmentRequestProposalWithPool(pool, input.token, appointmentRequestOptions));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error, true);
      if (sent) return sent;
      throw error;
    }
  });

  app.get("/api/admin/appointment-request-reservations", requireAppointmentRequestsRead, async (req,res) => {
    res.setHeader("Cache-Control","no-store");
    if (resolvedBusinessConfig.vertical !== "beauty" || process.env.USE_MEMORY_STORAGE === "true") return res.json([]);
    return res.json(await listPendingReservationPeriods(pool,Number(res.locals.locationId)));
  });

  app.get("/api/admin/appointment-request-reservation-policy", requireShopHoursManage, async (req,res) => {
    if (resolvedBusinessConfig.vertical !== "beauty" || process.env.USE_MEMORY_STORAGE === "true") return res.sendStatus(404);
    return res.json({minutes:await requestHoldMinutes(pool,Number(res.locals.locationId))});
  });
  app.patch("/api/admin/appointment-request-reservation-policy", requireShopHoursManage, async (req,res) => {
    if (resolvedBusinessConfig.vertical !== "beauty" || process.env.USE_MEMORY_STORAGE === "true") return res.sendStatus(404);
    const parsed = z.object({
      minutes: z.number().int().min(15).max(1440).nullable(),
      expectedMinutes: z.number().int().min(15).max(1440).nullable(),
    }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({message:"Indique um prazo entre 15 e 1 440 minutos, ou deixe em branco."});
    const value = parsed.data;
    const locationId=Number(res.locals.locationId);
    const changed=await pool.query(`
      UPDATE ${qualifiedAppTable("locations")} location SET request_hold_minutes=$2
      WHERE id=$1 AND is_active AND request_hold_minutes IS NOT DISTINCT FROM $3
      AND ($2::int IS NULL OR to_jsonb(location)->>'appointment_receipts_enabled'='true')
      RETURNING request_hold_minutes
    `,[locationId,value.minutes,value.expectedMinutes]);
    if (!changed.rowCount) return res.status(409).json({message:"A configuração foi alterada ou a consulta segura ainda não está ativa. Atualize os dados."});
    await recordAuditLog(req,{action:"appointment_request.reservation_policy_updated",entityType:"location",entityId:locationId,locationId,
      summary:"Prazo de reserva de pedidos atualizado.",metadata:{minutes:value.minutes}});
    return res.json({minutes:value.minutes});
  });

  app.get("/api/admin/appointment-requests", requireAppointmentRequestsRead, async (req, res) => {
    try {
      const query = appointmentRequestListQuerySchema.parse(req.query);
      const requests = await listAppointmentRequestsWithPool(
        pool,
        Number(res.locals.locationId),
        query.status,
        appointmentRequestOptions,
      );
      const context = getCanonicalRequestAuthContext(req);
      const consultation = Boolean(context?.consultationLocationIds.includes(Number(res.locals.locationId)));
      return res.json(consultation ? requests.map(toConsultationAppointmentRequest) : requests);
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.get("/api/admin/request-notifications", requireTeamAppointmentsManage, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = await getAdministrativeNotificationUser(req);
    if (!user) return res.status(403).json({ message: "A sua conta não suporta notificações administrativas." });
    const query = adminNotificationListQuerySchema.parse(req.query);
    return res.json(await getAdminNotificationFeed(
      pool,
      Number(res.locals.locationId),
      user.id,
      query.limit,
    ));
  });

  app.post("/api/admin/request-notifications/read-all", requireTeamAppointmentsManage, async (req, res) => {
    const user = await getAdministrativeNotificationUser(req);
    if (!user) return res.status(403).json({ message: "A sua conta não suporta notificações administrativas." });
    const updated = await markAllAdminNotificationsRead(
      pool,
      Number(res.locals.locationId),
      user.id,
    );
    return res.json({ updated });
  });

  app.post("/api/admin/request-notifications/:id/read", requireTeamAppointmentsManage, async (req, res) => {
    const user = await getAdministrativeNotificationUser(req);
    if (!user) return res.status(403).json({ message: "A sua conta não suporta notificações administrativas." });
    const notificationId = parsePositiveInteger(req.params.id);
    if (notificationId === null) return res.status(400).json({ message: "Notificação inválida." });
    const updated = await markAdminNotificationRead(
      pool,
      Number(res.locals.locationId),
      user.id,
      notificationId,
    );
    return updated
      ? res.json({ read: true })
      : res.status(404).json({ message: "Notificação não encontrada." });
  });

  app.post(
    "/api/admin/appointments/:appointmentId/communication-failures/:eventId/contacted",
    requireTeamAppointmentsManage,
    async (req, res) => {
      const appointmentId = parsePositiveInteger(req.params.appointmentId);
      const eventId = parsePositiveInteger(req.params.eventId);
      const contactMethod = appointmentManualContactMethodSchema.safeParse(req.body?.contactMethod);
      if (appointmentId === null || eventId === null || !contactMethod.success) {
        return res.status(400).json({ message: "Indique uma falha e um método de contacto válidos." });
      }
      const user = await getAdministrativeNotificationUser(req);
      if (!user) return res.status(403).json({ message: "A sua conta não pode registar este contacto." });
      try {
        return res.json(await markAppointmentCommunicationContacted(pool, {
          locationId: Number(res.locals.locationId),
          appointmentId,
          eventId,
          contactMethod: contactMethod.data,
          actor: {
            userId: user.id,
            displayName: user.displayName,
            actorType: getAppSession(req).role === "barber" ? "barber" : "admin",
          },
        }, appointmentCommunicationOptions));
      } catch (error) {
        if (error instanceof AppointmentCommunicationFollowupError) {
          return res.status(error.status).json({ code: error.code, message: error.message });
        }
        throw error;
      }
    },
  );

  app.get("/api/admin/request-notification-settings", requireSettingsManage, async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    return res.json(await getRequestNotificationSettings(pool, Number(res.locals.locationId)));
  });

  app.put("/api/admin/request-notification-settings", requireSettingsManage, async (req, res) => {
    const actor = await getAdministrativeNotificationUser(req);
    if (!actor) return res.status(403).json({ message: "A sua conta não pode alterar esta configuração." });
    const input = requestNotificationSettingsSchema.parse(req.body);
    try {
      return res.json(await updateRequestNotificationSettings(
        pool,
        Number(res.locals.locationId),
        input,
        { userId: actor.id, displayName: actor.displayName },
      ));
    } catch (error) {
      return res.status(400).json({
        message: error instanceof Error ? error.message : "Não foi possível guardar os alertas.",
      });
    }
  });

  app.get("/api/admin/appointment-requests/:id", requireAppointmentRequestsRead, async (req, res) => {
    try {
      const requestId = parsePositiveInteger(req.params.id);
      if (requestId === null) return res.status(400).json({ message: "Pedido inválido." });
      const request = await getAppointmentRequestWithPool(
        pool,
        requestId,
        Number(res.locals.locationId),
        appointmentRequestOptions,
      );
      const context = getCanonicalRequestAuthContext(req);
      const consultation = Boolean(context?.consultationLocationIds.includes(Number(res.locals.locationId)));
      return request
        ? res.json(consultation ? toConsultationAppointmentRequest(request) : request)
        : res.status(404).json({ code: "APPOINTMENT_REQUEST_NOT_FOUND", message: "Pedido não encontrado." });
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/admin/appointment-requests/:id/approve", requireTeamAppointmentsManage, async (req, res) => {
    try {
      const requestId = parsePositiveInteger(req.params.id);
      if (requestId === null) return res.status(400).json({ message: "Pedido inválido." });
      return res.json(await approveAppointmentRequestWithPool(
        pool,
        requestId,
        Number(res.locals.locationId),
        await getAppointmentRequestActor(req),
        appointmentRequestOptions,
      ));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/admin/appointment-requests/:id/refuse", requireTeamAppointmentsManage, async (req, res) => {
    try {
      const requestId = parsePositiveInteger(req.params.id);
      if (requestId === null) return res.status(400).json({ message: "Pedido inválido." });
      const input = appointmentRequestRefusalSchema.parse(req.body ?? {});
      return res.json(await refuseAppointmentRequestWithPool(
        pool,
        requestId,
        Number(res.locals.locationId),
        input,
        await getAppointmentRequestActor(req),
        appointmentRequestOptions,
      ));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/admin/appointment-requests/:id/confirm-agreed", requireTeamAppointmentsManage, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const requestId = parsePositiveInteger(req.params.id);
      if (requestId === null) return res.status(400).json({ message: "Pedido inválido." });
      return res.json(await confirmAgreedAppointmentRequestTimeWithPool(
        pool, requestId, Number(res.locals.locationId), appointmentRequestAgreedTimeSchema.parse(req.body),
        await getAppointmentRequestActor(req), appointmentRequestOptions,
      ));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.get("/api/admin/appointment-requests/:id/agreed-professionals", requireTeamAppointmentsManage, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const requestId = parsePositiveInteger(req.params.id);
      if (requestId === null) return res.status(400).json({ message: "Pedido inválido." });
      return res.json(await listAgreedAppointmentRequestProfessionalsWithPool(
        pool, requestId, Number(res.locals.locationId), appointmentRequestOptions,
      ));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/admin/appointment-requests/:id/proposal-availability", requireTeamAppointmentsManage, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const requestId = parsePositiveInteger(req.params.id);
      if (requestId === null) return res.status(400).json({ message: "Pedido inválido." });
      const input = appointmentRequestProposalAvailabilitySchema.parse(req.body);
      const window = currentPublicBookingWindow();
      if (input.date < window.today || input.date > window.maxDate) {
        return sendPublicBookingWindowClosed(res);
      }
      return res.json(await previewAppointmentRequestProposalAvailabilityWithPool(
        pool,
        requestId,
        Number(res.locals.locationId),
        {
          date: input.date,
          slotIntervalMinutes: bookingSlotIntervalMinutes,
          barberIds: input.barberIds,
          separated: input.separated,
        },
        appointmentRequestOptions,
      ));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.get("/api/admin/separated-appointments/offers", requireTeamAppointmentsManage, async (req, res) => {
    if (!beautyV2MasterEnabled || resolvedBusinessConfig.vertical !== "beauty" || process.env.USE_MEMORY_STORAGE === "true") return res.json([]);
    const locationId = Number(res.locals.locationId);
    if (req.query.mode === "partial") {
      const { rows } = await pool.query<{ service_id: number }>(`
        SELECT DISTINCT unnest(ARRAY[pair.first_service_id, pair.second_service_id]) AS service_id
        FROM ${qualifiedAppTable("parallel_service_compatibilities")} pair
        JOIN ${qualifiedAppTable("locations")} location ON location.id = pair.location_id
        WHERE pair.location_id = $1 AND location.is_active
          AND to_jsonb(location)->>'partial_service_overlap_enabled' = 'true'
          AND to_jsonb(pair)->>'allow_partial_overlap' = 'true'
      `, [locationId]);
      return res.json(rows.map(({ service_id }) => service_id));
    }
    return res.json(await listSeparatedServiceOffersWithPool(pool, locationId));
  });

  app.post("/api/admin/separated-appointments/availability", requireTeamAppointmentsManage, async (req, res) => {
    try {
      const input = appointmentRequestAvailabilitySchema.parse(req.body);
      return res.json(await previewSequentialAppointmentAvailabilityWithPool(pool, {
        ...input, locationId: Number(res.locals.locationId), executionMode: input.executionMode === "partial" ? "partial" : "separated",
        slotIntervalMinutes: bookingSlotIntervalMinutes,
      }, { ...appointmentRequestOptions, requiredFeatures: ["multiServiceAppointments"] }));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/admin/separated-appointments", requireTeamAppointmentsManage, async (req, res) => {
    try {
      const locationId = Number(res.locals.locationId);
      const input = manualSeparatedAppointmentSchema.parse(req.body);
      if (await storage.isBlacklisted(locationId, input.customerEmail ?? undefined, input.customerPhone)) {
        return res.status(403).json({ message: AGENDA_PUBLIC_COPY.backend.bookingBlocked });
      }
      const result = await createManualSeparatedAppointmentWithPool(
        pool, locationId, input, await getAppointmentRequestActor(req), appointmentRequestOptions,
      );
      return res.status(result.reused ? 200 : 201).json(result);
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/admin/appointment-requests/:id/propose", requireTeamAppointmentsManage, async (req, res) => {
    try {
      const requestId = parsePositiveInteger(req.params.id);
      if (requestId === null) return res.status(400).json({ message: "Pedido inválido." });
      const input = appointmentRequestProposalSchema.parse(req.body);
      const result = await proposeAppointmentRequestTimeWithPool(
        pool,
        requestId,
        Number(res.locals.locationId),
        input,
        await getAppointmentRequestActor(req),
        appointmentRequestOptions,
      );
      // The response token is deliberately kept out of ordinary administrative
      // responses. It is only exposed by the explicit, audited copy-link action.
      const { responseToken: _responseToken, ...safeResult } = result;
      return res.json(safeResult);
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/admin/appointment-requests/:id/proposal-link", requireTeamAppointmentsManage, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const requestId = parsePositiveInteger(req.params.id);
    if (requestId === null) return res.status(400).json({ message: "Pedido inválido." });
    const rateLimitKey = applyRateLimit(
      req,
      res,
      adminAppointmentProposalCommunicationRateLimiter,
      "appointment-request-proposal-link",
      String(requestId),
    );
    if (!rateLimitKey) return;
    try {
      return res.json(await getAppointmentRequestProposalSecureLink(
        pool,
        requestId,
        Number(res.locals.locationId),
        await getAppointmentRequestActor(req),
      ));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  app.post("/api/admin/appointment-requests/:id/proposal-email/resend", requireTeamAppointmentsManage, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const requestId = parsePositiveInteger(req.params.id);
    if (requestId === null) return res.status(400).json({ message: "Pedido inválido." });
    const rateLimitKey = applyRateLimit(
      req,
      res,
      adminAppointmentProposalCommunicationRateLimiter,
      "appointment-request-proposal-email-resend",
      String(requestId),
    );
    if (!rateLimitKey) return;
    try {
      return res.json(await requeueAppointmentRequestProposalEmail(
        pool,
        requestId,
        Number(res.locals.locationId),
        await getAppointmentRequestActor(req),
      ));
    } catch (error) {
      const sent = sendAppointmentRequestError(res, error);
      if (sent) return sent;
      throw error;
    }
  });

  const requireCanonicalUsersManage = (req: Request, res: Response, next: NextFunction) => {
    if (authRuntimeMode !== "canonical") {
      return res.status(404).json({ message: "Endpoint indisponível." });
    }
    if (!enforceCanonicalCapability(req, res, "users.manage")) return;
    next();
  };

  app.post("/api/user-invites/accept", async (req, res) => {
    if (authRuntimeMode !== "canonical") {
      return res.status(404).json({ message: "Endpoint indisponível." });
    }
    const rateLimitKey = applyRateLimit(
      req,
      res,
      canonicalInviteRateLimiter,
      "user-invite",
    );
    if (!rateLimitKey) return;
    try {
      const input = canonicalInviteAcceptanceSchema.parse(req.body);
      const identity = await acceptCanonicalUserInvite(pool, input.token, input.password);
      canonicalInviteRateLimiter.reset(rateLimitKey);
      await establishCanonicalSession(req, identity);
      const context = await loadCanonicalAuthContext(pool, identity.userId);
      if (!context) throw new Error("Canonical user unavailable after accepting invite.");
      setCanonicalRequestAuthContext(req, context);
      return res.json({
        message: "Convite aceite e acesso ativado.",
        ...toCanonicalMeResponse(context),
      });
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.post("/api/user-invites/validate", async (req, res) => {
    if (authRuntimeMode !== "canonical") {
      return res.status(404).json({ message: "Endpoint indisponível." });
    }
    const rateLimitKey = applyRateLimit(
      req,
      res,
      canonicalInviteRateLimiter,
      "user-invite-validation",
    );
    if (!rateLimitKey) return;
    try {
      const input = canonicalInviteTokenSchema.parse(req.body);
      return res.json(await inspectCanonicalUserInvite(pool, input.token));
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.post("/api/account/password", requireAuth, async (req, res) => {
    if (authRuntimeMode !== "canonical") {
      return res.status(404).json({ message: "Endpoint indisponível." });
    }
    const context = getCanonicalRequestAuthContext(req)!;
    const rateLimitKey = applyRateLimit(
      req,
      res,
      canonicalPasswordRateLimiter,
      "password-change",
      String(context.user.id),
    );
    if (!rateLimitKey) return;
    try {
      const input = canonicalPasswordChangeSchema.parse(req.body);
      await changeCanonicalPassword(pool, context, input.currentPassword, input.newPassword);
      canonicalPasswordRateLimiter.reset(rateLimitKey);
      await clearAuthenticatedSessionIdentity(req);
      return res.json({ message: "Palavra-passe alterada. Inicie sessão novamente." });
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.get("/api/admin/users", requireCanonicalUsersManage, async (_req, res) => {
    return res.json(await listCanonicalUsers(pool));
  });

  app.get("/api/admin/users/:id", requireCanonicalUsersManage, async (req, res) => {
    try {
      const userId = parsePositiveInteger(req.params.id);
      if (userId === null) return res.status(400).json({ message: "Utilizador inválido." });
      return res.json(await getCanonicalUser(pool, userId));
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.post("/api/admin/users", requireCanonicalUsersManage, async (req, res) => {
    try {
      const actor = getCanonicalRequestAuthContext(req)!;
      const input = canonicalUserCreateSchema.parse(req.body);
      const created = await createCanonicalInvitedUser(pool, actor, input);
      return res.status(201).json({
        user: created.user,
        inviteUrl: `${buildPublicUrl("/user-invite")}#token=${encodeURIComponent(created.invite.token)}`,
        expiresAt: created.invite.expiresAt,
      });
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.patch("/api/admin/users/:id", requireCanonicalUsersManage, async (req, res) => {
    try {
      const userId = parsePositiveInteger(req.params.id);
      if (userId === null) return res.status(400).json({ message: "Utilizador inválido." });
      const actor = getCanonicalRequestAuthContext(req)!;
      const input = canonicalUserIdentityUpdateSchema.parse(req.body);
      return res.json(await updateCanonicalUserIdentity(pool, actor, userId, input));
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.put("/api/admin/users/:id/status", requireCanonicalUsersManage, async (req, res) => {
    try {
      const userId = parsePositiveInteger(req.params.id);
      if (userId === null) return res.status(400).json({ message: "Utilizador inválido." });
      const actor = getCanonicalRequestAuthContext(req)!;
      const input = canonicalUserStatusUpdateSchema.parse(req.body);
      return res.json(await setCanonicalUserStatus(pool, actor, userId, input.status));
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.put("/api/admin/users/:id/professional", requireCanonicalUsersManage, async (req, res) => {
    try {
      const userId = parsePositiveInteger(req.params.id);
      if (userId === null) return res.status(400).json({ message: "Utilizador inválido." });
      const actor = getCanonicalRequestAuthContext(req)!;
      const input = canonicalProfessionalLinkSchema.parse(req.body);
      return res.json(await setCanonicalProfessionalLink(pool, actor, userId, input.professionalId));
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.get("/api/admin/users/:id/access", requireAuth, async (req, res) => {
    if (authRuntimeMode !== "canonical") {
      return res.status(404).json({ message: "Endpoint indisponível." });
    }
    try {
      const userId = parsePositiveInteger(req.params.id);
      if (userId === null) return res.status(400).json({ message: "Utilizador inválido." });
      const actor = getCanonicalRequestAuthContext(req)!;
      const requestedLocationId = req.query.locationId === undefined
        ? undefined
        : parsePositiveInteger(req.query.locationId);
      if (req.query.locationId !== undefined && requestedLocationId === null) {
        return res.status(400).json({ message: "Localização inválida." });
      }
      if (hasCapability(actor.access, "access.manage")) {
        return res.json(await getCanonicalUserAccess(pool, userId, {
          locationId: requestedLocationId ?? undefined,
        }));
      }
      const locationId = requestedLocationId ?? Number(res.locals.locationId);
      if (!Number.isSafeInteger(locationId) || locationId <= 0
        || !hasCapabilityAtLocation(actor.access, "access.manage", locationId)) {
        return res.status(403).json({ message: "Não autorizado" });
      }
      return res.json(await getCanonicalUserAccess(pool, userId, { locationId }));
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.put("/api/admin/users/:id/access", requireAuth, async (req, res) => {
    if (authRuntimeMode !== "canonical") {
      return res.status(404).json({ message: "Endpoint indisponível." });
    }
    try {
      const userId = parsePositiveInteger(req.params.id);
      if (userId === null) return res.status(400).json({ message: "Utilizador inválido." });
      const actor = getCanonicalRequestAuthContext(req)!;
      const input = canonicalAccessReplaceSchema.parse(req.body);
      return res.json(await replaceCanonicalUserAccess(pool, actor, userId, input));
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.post("/api/admin/users/:id/invites", requireCanonicalUsersManage, async (req, res) => {
    try {
      const userId = parsePositiveInteger(req.params.id);
      if (userId === null) return res.status(400).json({ message: "Utilizador inválido." });
      const actor = getCanonicalRequestAuthContext(req)!;
      const input = canonicalInviteOptionsSchema.parse(req.body ?? {});
      const invite = await replaceCanonicalUserInvite(pool, actor, userId, input.expiresInHours);
      return res.status(201).json({
        inviteUrl: `${buildPublicUrl("/user-invite")}#token=${encodeURIComponent(invite.token)}`,
        expiresAt: invite.expiresAt,
      });
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.delete("/api/admin/users/:id/invites", requireCanonicalUsersManage, async (req, res) => {
    try {
      const userId = parsePositiveInteger(req.params.id);
      if (userId === null) return res.status(400).json({ message: "Utilizador inválido." });
      const actor = getCanonicalRequestAuthContext(req)!;
      const revoked = await revokeCanonicalUserInvites(pool, actor, userId);
      return res.json({ revoked });
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
  });

  app.post("/api/admin/users/:id/revoke-sessions", requireCanonicalUsersManage, async (req, res) => {
    try {
      const userId = parsePositiveInteger(req.params.id);
      if (userId === null) return res.status(400).json({ message: "Utilizador inválido." });
      const actor = getCanonicalRequestAuthContext(req)!;
      const authVersion = await revokeCanonicalUserSessions(pool, actor, userId);
      if (userId === actor.user.id) await clearAuthenticatedSessionIdentity(req);
      return res.json({ authVersion });
    } catch (error) {
      return sendCanonicalUserManagementError(res, error);
    }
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

    app.post("/api/admin/dev/whatsapp/meta/test", requireDiagnostics, requireCommunicationOperator, async (req, res) => {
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

    app.get("/api/admin/dev/whatsapp/meta/test/:id", requireDiagnostics, requireCommunicationOperator, async (req, res) => {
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

    app.get("/api/admin/dev/notifications/reschedule/:id", requireDiagnostics, requireCommunicationOperator, async (req, res) => {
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

    app.get("/api/admin/dev/notifications/appointment/:appointmentId", requireDiagnostics, requireCommunicationOperator, async (req, res) => {
      const appointmentId = Number(req.params.appointmentId);
      if (!Number.isInteger(appointmentId) || appointmentId <= 0) return res.status(400).json({ message: "Identificador invalido." });
      const events = await storage.getAppointmentNotificationEvents(appointmentId);
      return res.json(events.map((event) => ({
        id: event.id, appointmentId: event.appointmentId, eventType: event.eventType,
        revision: event.eventRevision, eventKey: event.eventKey, provider: event.provider,
        availableAt: event.availableAt,
        template: event.templateName, whatsappStatus: event.whatsappStatus, wamid: event.providerMessageId,
        providerStatus: event.providerStatus, responseStatus: event.responseStatus, errorCode: event.errorCode,
        emailStatus: event.emailStatus, emailProviderMessageId: event.emailProviderMessageId,
        sentAt: event.sentAt, deliveredAt: event.deliveredAt, readAt: event.readAt,
        failedAt: event.failedAt, createdAt: event.createdAt, updatedAt: event.updatedAt,
      })));
    });

    app.get("/api/admin/dev/webhooks/meta/receipts/:wamid", requireDiagnostics, requireCommunicationOperator, async (req, res) => {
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
    if (authRuntimeMode === "canonical") {
      const context = getCanonicalRequestAuthContext(req)!;
      const allowedLocationIds = getCanonicalAccessibleLocationIds(context);
      const locations = allowedLocationIds === null ? await listLocations(true) : await listLocations(false);
      return res.json(allowedLocationIds === null
        ? locations
        : locations.filter((location) => allowedLocationIds.has(location.id)));
    }
    const appSession = getAppSession(req);
    if (appSession.role === "admin") return res.json(await listLocations(true));
    const locationIds = await getLocationIdsForBarber(Number(appSession.barberId));
    const locations = await listLocations(false);
    return res.json(locations.filter((location) => locationIds.includes(location.id)));
  });

  app.get("/api/admin/locations", requireLocationsManage, async (_req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled && !SINGLE_LOCATION_ADMIN_ENABLED) {
      return res.status(404).json({ message: "Gestão de localizações não disponível." });
    }
    const locations = await listLocations(true);
    res.json(MULTI_LOCATION_CONFIG.enabled
      ? locations
      : locations.filter((location) => location.isDefault).slice(0, 1));
  });

  app.post("/api/admin/locations", requireLocationsManage, async (req, res) => {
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

  app.patch("/api/admin/locations/:id", requireLocationsManage, async (req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled && !SINGLE_LOCATION_ADMIN_ENABLED) {
      return res.status(404).json({ message: "Gestão de localizações não disponível." });
    }
    const locationId = parsePositiveInteger(req.params.id);
    if (locationId === null) return res.status(400).json({ message: "Localização inválida." });
    if (!MULTI_LOCATION_CONFIG.enabled) {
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
          locationId: updated.id,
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

  app.get("/api/admin/audit-logs", requireAuditView, async (req, res) => {
    try {
      const requestedLimit = Number(req.query.limit || 30);
      const limit = Number.isFinite(requestedLimit)
        ? Math.min(Math.max(Math.floor(requestedLimit), 1), 100)
        : 30;
      const canonicalContext = getCanonicalRequestAuthContext(req);
      const locationId = authRuntimeMode === "canonical"
        && canonicalContext
        && !hasCanonicalCapability(canonicalContext, "audit.view")
        ? Number(res.locals.locationId)
        : undefined;
      const logs = await storage.getAuditLogs(limit, locationId);
      res.json(logs.map((log) => ({
        ...log,
        metadata: redactStoredAuditMetadata(log.metadata),
      })));
    } catch (error) {
      console.warn("Could not load audit logs:", error instanceof Error ? error.message : error);
      res.json([]);
    }
  });

  // === EXTRAS CATALOGUE ===
  app.get("/api/admin/extras", requireExtrasRead, async (req, res) => {
    const canonicalContext = getCanonicalRequestAuthContext(req);
    const includeInactive = authRuntimeMode !== "canonical"
      || Boolean(canonicalContext && hasCanonicalCapability(
        canonicalContext,
        "extras.manage",
        Number(res.locals.locationId),
      ));
    const extras = await storage.getExtraDefinitions(Number(res.locals.locationId), {
      includeInactive,
    });
    res.json(extras);
  });

  app.post("/api/admin/extras", requireExtrasManage, async (req, res) => {
    try {
      const locationId = Number(res.locals.locationId);
      const input = insertExtraDefinitionSchema.parse({
        ...req.body,
        locationId,
      });
      const allowedServiceIds = new Set(
        (await loadLocationServiceCatalogue(locationId, true)).map((service) => service.id),
      );
      if ((input.serviceIds ?? []).some((serviceId) => !allowedServiceIds.has(serviceId))) {
        return res.status(400).json({ message: "Um dos serviços selecionados não está disponível nesta localização." });
      }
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

  app.patch("/api/admin/extras/:id", requireExtrasManage, async (req, res) => {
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
      const allowedServiceIds = new Set(
        (await loadLocationServiceCatalogue(locationId, true)).map((service) => service.id),
      );
      if ((input.serviceIds ?? []).some((serviceId) => !allowedServiceIds.has(serviceId))) {
        return res.status(400).json({ message: "Um dos serviços selecionados não está disponível nesta localização." });
      }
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

  // === INTERNAL COSTS / CONSUMPTIONS (never exposed by public routes) ===
  app.get("/api/admin/internal-costs", requireInternalCostsRead, async (_req, res) => {
    const canonicalContext = getCanonicalRequestAuthContext(_req);
    const includeInactive = authRuntimeMode !== "canonical"
      || Boolean(canonicalContext && hasCanonicalCapability(
        canonicalContext,
        "finance.manage_expenses",
        Number(res.locals.locationId),
      ));
    res.json(await storage.getInternalCostDefinitions(Number(res.locals.locationId), { includeInactive }));
  });

  app.post("/api/admin/internal-costs", requireInternalCostsManage, async (req, res) => {
    try {
      const input = insertInternalCostDefinitionSchema.parse({
        ...req.body,
        locationId: Number(res.locals.locationId),
      });
      const created = await storage.createInternalCostDefinition(input);
      recordAuditLog(req, {
        action: "internal_cost.created",
        entityType: "internal_cost_definition",
        entityId: created.id,
        summary: `Custo/consumo criado: ${created.name}`,
        metadata: { internalCostDefinitionId: created.id, locationId: created.locationId },
      });
      res.status(201).json(created);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      if (hasDatabaseErrorCode(error, "23505")) {
        return res.status(409).json({ message: "Já existe um custo ou consumo com este nome nesta localização." });
      }
      console.error("Create internal cost error:", error);
      res.status(500).json({ message: "Erro ao criar custo ou consumo" });
    }
  });

  app.patch("/api/admin/internal-costs/:id", requireInternalCostsManage, async (req, res) => {
    try {
      const id = parsePositiveInteger(req.params.id);
      if (id === null) return res.status(400).json({ message: "Custo ou consumo inválido." });
      const locationId = Number(res.locals.locationId);
      const existing = await storage.getInternalCostDefinition(id, locationId);
      if (!existing) return res.status(404).json({ message: "Custo ou consumo não encontrado." });
      const patch = updateInternalCostDefinitionSchema.parse(req.body);
      if (Object.keys(patch).length === 0) return res.status(400).json({ message: "Indique uma alteração." });
      const updated = await storage.updateInternalCostDefinition(id, locationId, patch);
      if (!updated) return res.status(404).json({ message: "Custo ou consumo não encontrado." });
      recordAuditLog(req, {
        action: existing.isActive !== updated.isActive
          ? updated.isActive ? "internal_cost.activated" : "internal_cost.deactivated"
          : "internal_cost.updated",
        entityType: "internal_cost_definition",
        entityId: updated.id,
        summary: `Custo/consumo atualizado: ${updated.name}`,
        metadata: { internalCostDefinitionId: updated.id, locationId },
      });
      res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      if (hasDatabaseErrorCode(error, "23505")) {
        return res.status(409).json({ message: "Já existe um custo ou consumo com este nome nesta localização." });
      }
      console.error("Update internal cost error:", error);
      res.status(500).json({ message: "Erro ao atualizar custo ou consumo" });
    }
  });

  const requireRecurringExpenses = (_req: Request, res: Response, next: NextFunction) => {
    if (!resolvedBusinessConfig.features.recurringExpenses) {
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

  app.get("/api/admin/expense-series", requireExpensesManage, requireRecurringExpenses, async (_req, res) => {
    try {
      res.json(await listRecurringExpenseSeries(Number(res.locals.locationId)));
    } catch (error) {
      console.error("List recurring expense series error:", error);
      res.status(500).json({ message: "Erro ao carregar despesas recorrentes" });
    }
  });

  app.post("/api/admin/expense-series", requireExpensesManage, requireRecurringExpenses, async (req, res) => {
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

  app.patch("/api/admin/expense-series/:id", requireExpensesManage, requireRecurringExpenses, async (req, res) => {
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

  app.delete("/api/admin/expense-series/:id", requireExpensesManage, requireRecurringExpenses, async (req, res) => {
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

  app.post("/api/admin/expense-series/:id/versions", requireExpensesManage, requireRecurringExpenses, async (req, res) => {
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

  app.post("/api/admin/expense-series/:id/state", requireExpensesManage, requireRecurringExpenses, async (req, res) => {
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

  app.patch("/api/admin/expenses/:id/occurrence", requireExpensesManage, requireRecurringExpenses, async (req, res) => {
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

  app.get("/api/admin/expenses", requireExpensesManage, async (req, res) => {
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

  app.post("/api/admin/expenses", requireExpensesManage, async (req, res) => {
    try {
      const parsed = businessExpenseInputSchema.parse(req.body);
      if (resolvedBusinessConfig.features.recurringExpenses && parsed.recurrence !== "once") {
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

  app.patch("/api/admin/expenses/:id", requireExpensesManage, async (req, res) => {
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

  app.delete("/api/admin/expenses/:id", requireExpensesManage, async (req, res) => {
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
  app.get("/api/admin/available-barbers", requireTeamLocationAssignment, async (_req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) return res.status(404).json({ message: "Funcionalidade indisponível." });
    const assignedIds = new Set(await getBarberIdsForLocation(Number(res.locals.locationId)));
    const barbers = await storage.getBarbers({ avatarReferences: true });
    res.json(barbers.filter((barber) => barber.isVisible !== false && !assignedIds.has(barber.id))
      .map((barber) => ({ id: barber.id, name: barber.name, specialty: barber.specialty })));
  });

  app.post("/api/admin/location-barbers", requireTeamLocationAssignment, async (req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) return res.status(404).json({ message: "Funcionalidade indisponível." });
    const barberId = parsePositiveInteger(req.body?.barberId);
    if (barberId === null) return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidProfessional });
    const locationId = Number(res.locals.locationId);
    const barber = await storage.getBarber(barberId, { avatarReferences: true });
    if (!barber || barber.isVisible === false) return res.status(404).json({ message: TEAM_PUBLIC_COPY.unavailableProfessional });
    const previouslyAssociated = (await getBarberIdsForLocation(locationId, true)).includes(barberId);
    if (previouslyAssociated) {
      // Reactivation keeps the previous local selection.
      await assignBarberToLocation(barberId, locationId);
    } else {
      // Deny by default when sharing an existing barber with a new shop. The
      // administrator explicitly chooses the local services afterwards.
      await storage.assignBarberToLocationWithServices(barberId, locationId, []);
    }
    if ((await storage.getBarberCompensationRules(barberId, locationId)).length === 0) {
      await saveBarberCompensationRuleIfNeeded(
        barberId,
        locationId,
        { compensationModel: "none" },
        new Date(0),
      );
    }
    await recordAuditLog(req, {
      action: "barber.location_assigned", entityType: "barber", entityId: barberId,
      summary: `${barber.name} associado à localização`, metadata: { locationId },
    });
    res.status(201).json({ message: TEAM_PUBLIC_COPY.associatedApiSuccess });
  });

  app.post(
    "/api/barbers",
    requireTeamGlobalManage,
    requireTeamLocationAssignment,
    requireCatalogLocationManage,
    requireCompensationManage,
    async (req, res) => {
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
      const locationServiceIds = await getServiceIdsForLocation(locationId, true);
      const normalizedServiceIds = await normalizeBarberServiceIds(serviceIds, locationServiceIds);
      if (normalizedServiceIds && locationServiceIds !== undefined && normalizedServiceIds.some((id) => !locationServiceIds.includes(id))) {
        return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidServiceForLocation });
      }
      if (normalizedBarberInput.email && await findBarberByEmail(normalizedBarberInput.email)) {
        return res.status(409).json({ message: TEAM_PUBLIC_COPY.duplicateEmail });
      }
      const barber = await storage.createBarber(normalizedBarberInput);
      const selectedServiceIds = normalizedServiceIds ?? (await loadLocationServiceCatalogue(locationId)).filter(service => service.isVisible).map(service => service.id);
      await storage.assignBarberToLocationWithServices(barber.id, locationId, selectedServiceIds);
      const compensationRule = await saveBarberCompensationRuleIfNeeded(barber.id, locationId, {
        compensationModel,
        commissionPercent,
        chairRentCents,
        chairRentPeriod,
      }, new Date(0));
      await recordAuditLog(req, {
        action: "barber.created",
        entityType: "barber",
        entityId: barber.id,
        summary: formatBusinessCopy(AUDIT_PUBLIC_COPY.professionalCreated, { name: barber.name }),
        metadata: { serviceIds: selectedServiceIds, compensationModel: compensationRule.model },
      });
      res.status(201).json({
        ...attachCompensationRule(barber, locationId, compensationRule),
        serviceIds: selectedServiceIds,
        allServicesAllowed: locationServiceIds.length > 0 && selectedServiceIds.length === locationServiceIds.length,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: getTeamValidationMessage(error),
          field: error.issues[0].path.join("."),
        });
      }
      if (error instanceof Error && error.message === INVALID_PROFESSIONAL_SERVICE_CODE) {
        return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidServiceForProfessional });
      }
      if (getErrorCode(error) === "23505") {
        return res.status(409).json({ message: TEAM_PUBLIC_COPY.duplicateEmail });
      }
      console.error("Create barber error:", error);
      res.status(500).json({ message: TEAM_PUBLIC_COPY.createServerError });
    }
    },
  );

  app.patch("/api/barbers/:id", requireManagementAuth, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidProfessional });
      const input = barberUpdateInputSchema.parse(req.body);
      const inputFields = new Set(Object.keys(input));
      const globalIdentityFields = ["name", "specialty", "bio", "avatar", "email", "color"];
      if (authRuntimeMode === "canonical") {
        if (globalIdentityFields.some((field) => inputFields.has(field))
          && !enforceCanonicalCapability(req, res, "team.manage_global")) return;
        if (inputFields.has("email")
          && !enforceCanonicalCapability(req, res, "users.manage")) return;
        if (inputFields.has("isVisible")) {
          const allowed = MULTI_LOCATION_CONFIG.enabled
            ? enforceCanonicalCapability(req, res, "team.assign_location", Number(res.locals.locationId))
            : enforceCanonicalCapability(req, res, "team.manage_global");
          if (!allowed) return;
        }
        if (inputFields.has("serviceIds")
          && !enforceCanonicalCapability(req, res, "catalog.manage_location", Number(res.locals.locationId))) return;
        if (["compensationModel", "commissionPercent", "chairRentCents", "chairRentPeriod"]
          .some((field) => inputFields.has(field))
          && !enforceCanonicalCapability(req, res, "finance.manage_compensation", Number(res.locals.locationId))) return;
      }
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
      if (!existing || (locationBarberIds !== undefined && !locationBarberIds.includes(barberId))) return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });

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
      const locationServiceIds = await getServiceIdsForLocation(locationId, true);
      const normalizedServiceIds = await normalizeBarberServiceIds(serviceIds, locationServiceIds);
      if (normalizedServiceIds && locationServiceIds !== undefined && normalizedServiceIds.some((id) => !locationServiceIds.includes(id))) {
        return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidServiceForLocation });
      }
      if (normalizedBarberPatch.email && await findBarberByEmail(normalizedBarberPatch.email, barberId)) {
        return res.status(409).json({ message: TEAM_PUBLIC_COPY.duplicateEmail });
      }
      if (normalizedBarberPatch.isVisible === false) {
        const hasFutureAppointments = (await storage.getAppointments(barberId, undefined, locationId)).some((appointment) =>
          appointment.status === "booked" && new Date(appointment.startTime).getTime() >= Date.now(),
        );
        if (hasFutureAppointments) {
          return res.status(409).json({
            message: TEAM_PUBLIC_COPY.futureAppointmentsArchive,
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
        ? await saveBarberCompensationRuleIfNeeded(barberId, locationId, {
          compensationModel,
          commissionPercent,
          chairRentCents,
          chairRentPeriod,
        })
        : (await storage.getBarberCompensationRules(barberId, locationId))[0]
          || defaultCompensationRule(barberId, locationId);

      if (normalizedServiceIds !== undefined) {
        await replaceBarberServicesForLocation(barberId, normalizedServiceIds, locationId);
      }

      const storedServiceIds = normalizedServiceIds ?? await storage.getBarberServiceIds(barberId, locationId);
      const allowedCurrentServices = locationServiceIds === undefined ? null : new Set(locationServiceIds);
      const currentServiceIds = storedServiceIds.filter((serviceId) =>
        !allowedCurrentServices || allowedCurrentServices.has(serviceId),
      );
      const updatedBarber = barber || existing;
      await recordAuditLog(req, {
        action: "barber.updated",
        entityType: "barber",
        entityId: barberId,
        summary: formatBusinessCopy(AUDIT_PUBLIC_COPY.professionalUpdated, { name: updatedBarber.name }),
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
      const canonicalContext = getCanonicalRequestAuthContext(req);
      const includePrivateFields = authRuntimeMode !== "canonical" || Boolean(canonicalContext && (
        hasCanonicalCapability(canonicalContext, "team.manage_global")
        || hasCanonicalCapability(canonicalContext, "team.view", locationId)
      ));
      const includeFinancialFields = authRuntimeMode !== "canonical" || Boolean(canonicalContext && (
        hasCanonicalCapability(canonicalContext, "finance.view_team", locationId)
        || hasCanonicalCapability(canonicalContext, "finance.manage_compensation", locationId)
      ));
      res.json({
        ...sanitizeBarberForResponse(
          attachCompensationRule(updatedBarber, locationId, compensationRule),
          includePrivateFields,
          includeFinancialFields,
        ),
        isVisible: currentVisible,
        serviceIds: currentServiceIds,
        accessReset: emailChanged,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: getTeamValidationMessage(error),
          field: error.issues[0].path.join("."),
        });
      }
      if (error instanceof Error && error.message === INVALID_PROFESSIONAL_SERVICE_CODE) {
        return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidServiceForProfessional });
      }
      if (error instanceof Error && error.message === "BARBER_LOCATION_HAS_FUTURE_APPOINTMENTS") {
        return res.status(409).json({ message: TEAM_PUBLIC_COPY.futureAppointmentsLocation });
      }
      if (getErrorCode(error) === "23505") {
        return res.status(409).json({ message: TEAM_PUBLIC_COPY.duplicateEmail });
      }
      console.error("Update barber error:", error);
      res.status(500).json({ message: TEAM_PUBLIC_COPY.updateServerError });
    }
  });

  app.patch("/api/barbers/:id/services", requireCatalogLocationManage, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidProfessional });
      const barber = await storage.getBarber(barberId, { avatarReferences: true });
      const locationId = Number(res.locals.locationId);
      if (!barber || !await isBarberAssignedToLocation(barberId, locationId)) {
        return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });
      }

      const parsed = z.object({
        serviceIds: z.array(z.number().int().positive()),
      }).parse(req.body);
      const locationServiceIds = await getServiceIdsForLocation(locationId, true);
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
        summary: formatBusinessCopy(AUDIT_PUBLIC_COPY.professionalServicesUpdated, { name: barber.name }),
        metadata: { serviceIds: savedServiceIds },
      });
      res.json({ ...barber, serviceIds: savedServiceIds });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          message: getTeamValidationMessage(error),
          field: error.issues[0].path.join("."),
        });
      }
      if (error instanceof Error && error.message === INVALID_PROFESSIONAL_SERVICE_CODE) {
        return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidServiceForProfessional });
      }
      res.status(500).json({ message: TEAM_PUBLIC_COPY.updateServerError });
    }
  });

  app.get("/api/barbers/:id/future-appointments", requireTeamAppointmentsManage, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) {
        return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidProfessional });
      }

      const barber = await storage.getBarber(barberId, { avatarReferences: true });
      const locationId = Number(res.locals.locationId);
      if (!barber || !await isBarberAssignedToLocation(barberId, locationId, true)) {
        return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });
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
      res.status(500).json({ message: TEAM_PUBLIC_COPY.futureAppointmentsLoadError });
    }
  });

  app.delete("/api/barbers/:id", requireManagementAuth, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) {
        return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidProfessional });
      }
      const barber = await storage.getBarber(barberId, { avatarReferences: true });
      const locationId = Number(res.locals.locationId);
      if (authRuntimeMode === "canonical") {
        const capability = MULTI_LOCATION_CONFIG.enabled ? "team.assign_location" : "team.manage_global";
        const allowed = MULTI_LOCATION_CONFIG.enabled
          ? enforceCanonicalCapability(req, res, capability, locationId)
          : enforceCanonicalCapability(req, res, capability);
        if (!allowed) return;
      }
      if (!barber || !await isBarberAssignedToLocation(barberId, locationId, true)) {
        return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });
      }
      if (MULTI_LOCATION_CONFIG.enabled) {
        const future = (await storage.getAppointments(barberId, undefined, locationId)).some((appointment) =>
          appointment.status === "booked" && new Date(appointment.startTime).getTime() >= Date.now());
        if (future) return res.status(409).json({ message: TEAM_PUBLIC_COPY.futureAppointmentsLocation });
        await removeBarberFromLocation(barberId, locationId);
        await recordAuditLog(req, {
          action: "barber.location_removed", entityType: "barber", entityId: barberId,
          summary: `${barber.name} retirado da localização`, metadata: { locationId },
        });
        return res.json({ message: TEAM_PUBLIC_COPY.removedFromLocation });
      }
      const result = await storage.deleteBarber(barberId);
      const wasHidden = result === "hidden";
      await recordAuditLog(req, {
        action: wasHidden ? "barber.hidden" : "barber.deleted",
        entityType: "barber",
        entityId: barberId,
        summary: wasHidden
          ? formatBusinessCopy(AUDIT_PUBLIC_COPY.professionalHiddenForHistory, { name: barber?.name || barberId })
          : formatBusinessCopy(AUDIT_PUBLIC_COPY.professionalRemoved, { name: barber?.name || barberId }),
      });
      res.json({
        message: wasHidden
          ? TEAM_PUBLIC_COPY.archivedForHistory
          : TEAM_PUBLIC_COPY.removedApiSuccess,
      });
    } catch (error: any) {
      if (error instanceof Error && error.message === "BARBER_LOCATION_HAS_FUTURE_APPOINTMENTS") {
        return res.status(409).json({ message: TEAM_PUBLIC_COPY.futureAppointmentsLocation });
      }
      if (error?.code === "BARBER_HAS_FUTURE_APPOINTMENTS") {
        return res.status(409).json({
          message: TEAM_PUBLIC_COPY.futureAppointmentsRemove,
        });
      }
      if (error?.code === "23503") {
        return res.status(409).json({ message: TEAM_PUBLIC_COPY.removeAssociatedData });
      }
      res.status(500).json({ message: TEAM_PUBLIC_COPY.removeServerError });
    }
  });

  app.patch("/api/barbers/:id/reset-password", requireUsersManage, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidProfessional });
      if (!await isBarberAssignedToLocation(barberId, Number(res.locals.locationId))) {
        return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });
      }
      if (authRuntimeMode === "canonical") {
        const reset = await resetCanonicalPasswordForProfessional(pool, barberId);
        if (!reset) {
          return res.status(409).json({
            message: "Este profissional ainda não está associado a uma identidade de acesso canónica.",
          });
        }
        await storage.invalidateBarberInvites(barberId);
        await recordAuditLog(req, {
          action: "barber.password_reset",
          entityType: "barber",
          entityId: barberId,
          summary: "Acesso canónico reposto; sessões anteriores invalidadas.",
        });
        return res.json({ message: "Palavra-passe removida" });
      }
      const updated = await storage.updateBarber(barberId, { password: null });
      if (!updated) return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });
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

  app.post("/api/barbers/:id/invite", requireUsersManage, async (req, res) => {
    try {
      const barberId = parsePositiveInteger(req.params.id);
      if (barberId === null) return res.status(400).json({ message: PUBLIC_CYCLE_COPY.invite.backend.invalidProfessional });
      const barber = await storage.getBarber(barberId, { avatarReferences: true });
      if (!barber || !await isBarberAssignedToLocation(barberId, Number(res.locals.locationId))) {
        return res.status(404).json({ message: PUBLIC_CYCLE_COPY.invite.backend.professionalNotFound });
      }
      if (barber.isVisible === false) {
        return res.status(409).json({ message: PUBLIC_CYCLE_COPY.invite.backend.reactivateFirst });
      }
      if (!barber.email) {
        return res.status(400).json({ message: PUBLIC_CYCLE_COPY.invite.backend.addEmailFirst });
      }

      if (authRuntimeMode === "canonical") {
        const actor = getCanonicalRequestAuthContext(req)!;
        const created = await createOrReplaceCanonicalProfessionalInvite(
          pool,
          actor,
          barberId,
          Number(res.locals.locationId),
          BARBER_INVITE_EXPIRY_DAYS * 24,
        );
        return res.status(201).json({
          message: created.createdUser
            ? "Utilizador criado e convite canónico emitido."
            : "Convite canónico substituído.",
          userId: created.user.id,
          createdUser: created.createdUser,
          inviteUrl: `${buildPublicUrl("/user-invite")}#token=${encodeURIComponent(created.invite.token)}`,
          expiresAt: created.invite.expiresAt,
        });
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
        message: PUBLIC_CYCLE_COPY.invite.backend.created,
        inviteUrl,
        expiresAt: invite.expiresAt,
      });
    } catch (error) {
      if (authRuntimeMode === "canonical") {
        return sendCanonicalUserManagementError(res, error);
      }
      console.error("Create barber invite error:", error);
      res.status(500).json({ message: PUBLIC_CYCLE_COPY.invite.backend.createError });
    }
  });

  app.get("/api/barber-invites/:token", async (req, res) => {
    const invite = await storage.getBarberInviteByToken(req.params.token);
    if (!invite || invite.usedAt || invite.expiresAt < new Date()) {
      return res.status(404).json({ message: PUBLIC_CYCLE_COPY.invite.backend.invalidOrExpired });
    }

    const barber = await storage.getBarber(invite.barberId, { avatarReferences: true });
    if (!barber || barber.isVisible === false) {
      return res.status(404).json({ message: PUBLIC_CYCLE_COPY.invite.backend.invalidOrExpired });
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
        return res.status(404).json({ message: PUBLIC_CYCLE_COPY.invite.backend.invalidOrExpired });
      }

      const parsedPassword = barberInvitePasswordSchema.safeParse(req.body);
      if (!parsedPassword.success) {
        return res.status(400).json({
          message: parsedPassword.error.issues[0]?.message || PUBLIC_CYCLE_COPY.invite.backend.invalidPassword,
        });
      }
      const { password } = parsedPassword.data;

      const barber = await storage.getBarber(invite.barberId, { avatarReferences: true });
      if (!barber || barber.isVisible === false) {
        return res.status(404).json({ message: PUBLIC_CYCLE_COPY.invite.backend.invalidOrExpired });
      }

      if (authRuntimeMode === "canonical" && !barber.userId) {
        return res.status(409).json({
          code: "CANONICAL_IDENTITY_REQUIRED",
          message: "Este profissional ainda não tem uma identidade canónica associada. Peça um novo convite ao administrador.",
        });
      }

      const hashedPassword = await bcrypt.hash(password, 10);
      if (authRuntimeMode === "canonical") {
        const identity = await acceptLegacyProfessionalInviteCanonical(
          pool,
          invite.id,
          barber.id,
          hashedPassword,
        );
        if (!identity) {
          return res.status(409).json({ message: "Este convite já foi utilizado ou substituído." });
        }
        await establishCanonicalSession(req, identity);
        const context = await loadCanonicalAuthContext(pool, identity.userId);
        if (!context) throw new Error("Canonical user unavailable after accepting invite.");
        setCanonicalRequestAuthContext(req, context);
        return res.json({
          message: "Palavra-passe definida com sucesso.",
          ...toCanonicalMeResponse(context),
        });
      }
      const updatedBarber = await storage.acceptBarberInvite(invite.id, barber.id, hashedPassword);
      if (!updatedBarber) {
        return res.status(409).json({ message: PUBLIC_CYCLE_COPY.invite.backend.alreadyUsed });
      }

      await establishLegacySession(req, { role: "barber", barberId: barber.id });

      res.json({ message: PUBLIC_CYCLE_COPY.invite.backend.passwordDefined, role: "barber" });
    } catch (error) {
      console.error("Accept barber invite error:", error);
      res.status(500).json({ message: PUBLIC_CYCLE_COPY.invite.backend.acceptError });
    }
  });

  // === SERVICE CATEGORIES MGMT ===
  app.get(api.serviceCategories.list.path, requireCatalogView, async (_req, res) => {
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

  app.post(api.serviceCategories.create.path, requireCatalogGlobalManage, async (req, res) => {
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

  app.put(api.serviceCategories.reorder.path, requireCatalogGlobalManage, async (req, res) => {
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

  app.patch(api.serviceCategories.update.path, requireCatalogGlobalManage, async (req, res) => {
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

  app.delete(api.serviceCategories.remove.path, requireCatalogGlobalManage, async (req, res) => {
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
  app.post(
    "/api/services",
    requireCatalogGlobalManage,
    requireCatalogLocationManage,
    async (req, res) => {
    try {
      const input = api.services.create.input.parse(req.body);
      await validateServiceCategoryAssignment(input.categoryId);
      const locationId = Number(res.locals.locationId);
      const { isVisible, bufferBeforeMinutes, bufferAfterMinutes, ...serviceInput } = input;
      const service = await storage.createService({ ...serviceInput, isVisible: true });
      await assignServiceToLocation(service.id, locationId, {
        isActive: isVisible ?? true,
        bufferBeforeMinutes: bufferBeforeMinutes ?? 0,
        bufferAfterMinutes: bufferAfterMinutes ?? 0,
      });
      const effectiveService = (await loadLocationServiceCatalogue(locationId, true))
        .find((item) => item.id === service.id)!;
      await recordAuditLog(req, {
        action: "service.created",
        entityType: "service",
        entityId: service.id,
        summary: `Serviço criado: ${service.name}`,
        metadata: { locationId, duration: effectiveService.duration, price: effectiveService.price },
      });
      res.status(201).json(effectiveService);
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
    },
  );

  app.patch("/api/services/:id", requireManagementAuth, async (req, res) => {
    try {
      const input = serviceUpdateInputSchema.parse(req.body);
      const serviceId = parsePositiveInteger(req.params.id);
      if (serviceId === null) return res.status(400).json({ message: "Serviço inválido." });
      const locationId = Number(res.locals.locationId);
      if (authRuntimeMode === "canonical") {
        const inputFields = new Set(Object.keys(input));
        if (["name", "description", "agendaLabel", "categoryId"]
          .some((field) => inputFields.has(field))
          && !enforceCanonicalCapability(req, res, "catalog.manage_global")) return;
        if (["priceOverride", "durationOverride", "bufferBeforeMinutes", "bufferAfterMinutes", "isActive", "isVisible", "price", "duration"]
          .some((field) => inputFields.has(field))
          && !enforceCanonicalCapability(req, res, "catalog.manage_location", locationId)) return;
      }
      const currentOffer = await getServiceLocationOffer(serviceId, locationId);
      if (!currentOffer) return res.status(404).json({ message: "Serviço não encontrado" });
      const currentService = await storage.getService(serviceId);
      if (!currentService) return res.status(404).json({ message: "Serviço não encontrado" });
      if (Object.prototype.hasOwnProperty.call(input, "categoryId")) {
        await validateServiceCategoryAssignment(input.categoryId, currentService.categoryId);
      }
      const {
        priceOverride,
        durationOverride,
        bufferBeforeMinutes,
        bufferAfterMinutes,
        isActive,
        isVisible,
        price,
        duration,
        ...identityPatch
      } = input;
      const globalPatch: Partial<typeof input> = { ...identityPatch };
      if (!MULTI_LOCATION_CONFIG.enabled) {
        if (price !== undefined) globalPatch.price = price;
        if (duration !== undefined) globalPatch.duration = duration;
      }
      const hasGlobalPatch = Object.keys(globalPatch).length > 0;
      const service = hasGlobalPatch
        ? await storage.updateService(serviceId, globalPatch)
        : currentService;
      if (!service) return res.status(404).json({ message: "Serviço não encontrado" });

      const localPriceOverride = MULTI_LOCATION_CONFIG.enabled
        ? priceOverride !== undefined ? priceOverride : price
        : undefined;
      const localDurationOverride = MULTI_LOCATION_CONFIG.enabled
        ? durationOverride !== undefined ? durationOverride : duration
        : undefined;
      const localActive = isActive !== undefined
        ? isActive
        : isVisible === null || isVisible === undefined ? undefined : isVisible;
      if (localPriceOverride !== undefined || localDurationOverride !== undefined || localActive !== undefined
        || bufferBeforeMinutes !== undefined || bufferAfterMinutes !== undefined) {
        await assignServiceToLocation(serviceId, locationId, {
          ...(localPriceOverride !== undefined ? { priceOverride: localPriceOverride } : {}),
          ...(localDurationOverride !== undefined ? { durationOverride: localDurationOverride } : {}),
          ...(localActive !== undefined ? { isActive: localActive } : {}),
          ...(bufferBeforeMinutes !== undefined ? { bufferBeforeMinutes } : {}),
          ...(bufferAfterMinutes !== undefined ? { bufferAfterMinutes } : {}),
        });
      }
      const effectiveService = (await loadLocationServiceCatalogue(locationId, true))
        .find((item) => item.id === serviceId)!;
      await recordAuditLog(req, {
        action: "service.updated",
        entityType: "service",
        entityId: service.id,
        summary: `Serviço atualizado: ${service.name}`,
        metadata: { locationId, fields: Object.keys(req.body || {}) },
      });
      res.json(effectiveService);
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

  app.delete("/api/services/:id", requireManagementAuth, async (req, res) => {
    try {
      const serviceId = parsePositiveInteger(req.params.id);
      if (serviceId === null) {
        return res.status(400).json({ message: "Serviço inválido." });
      }
      const locationId = Number(res.locals.locationId);
      const currentOffer = await getServiceLocationOffer(serviceId, locationId);
      if (!currentOffer) return res.status(404).json({ message: "Serviço não encontrado" });
      const service = await storage.getService(serviceId);
      if (!service) return res.status(404).json({ message: "Serviço não encontrado" });

      const [locationIds, appointments] = await Promise.all([
        getLocationIdsForService(serviceId, true),
        storage.getAppointments(),
      ]);
      const hasOtherAssignments = locationIds.some((id) => id !== locationId);
      const hasHistory = appointments.some((appointment) => appointment.serviceId === serviceId);
      if (hasOtherAssignments || hasHistory) {
        if (!enforceCanonicalCapability(req, res, "catalog.manage_location", locationId)) return;
        await removeServiceFromLocation(serviceId, locationId);
        await recordAuditLog(req, {
          action: "service.unassigned",
          entityType: "service",
          entityId: serviceId,
          summary: MULTI_LOCATION_CONFIG.enabled
            ? `Serviço retirado desta loja: ${service.name}`
            : `Serviço arquivado: ${service.name}`,
          metadata: { locationId, hasOtherAssignments, hasHistory },
        });
        return res.json({
          message: MULTI_LOCATION_CONFIG.enabled
            ? "Serviço desativado apenas nesta localização."
            : "Serviço arquivado para preservar o histórico.",
          mode: "deactivated",
        });
      }

      if (!enforceCanonicalAllCapabilities(
        req,
        res,
        ["catalog.manage_global", "catalog.manage_location"],
        locationId,
      )) return;
      await storage.deleteService(serviceId);
      await deleteServiceLocationOffers(serviceId);
      await recordAuditLog(req, {
        action: "service.deleted",
        entityType: "service",
        entityId: serviceId,
        summary: `Serviço removido: ${service?.name || serviceId}`,
      });
      res.json({ message: "Serviço removido", mode: "deleted" });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "SERVICE_HAS_FUTURE_APPOINTMENTS") {
        return res.status(409).json({
          message: "Este serviço tem marcações futuras. Cancele ou altere essas marcações antes de o remover.",
        });
      }
      res.status(500).json({ message: "Erro ao remover serviço" });
    }
  });

  app.get("/api/admin/services/available", requireCatalogLocationManage, async (_req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) {
      return res.status(404).json({ message: "Associação de serviços não disponível." });
    }
    const locationId = Number(res.locals.locationId);
    const services = await loadUnassignedServicesForLocation(locationId);
    return res.json(services.map((service) => ({
      ...serializeServiceCatalogueItem(service, true),
      basePrice: service.price,
      baseDuration: service.duration,
      baseIsVisible: service.isVisible,
    })));
  });

  app.post("/api/admin/service-locations", requireCatalogLocationManage, async (req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) {
      return res.status(404).json({ message: "Associação de serviços não disponível." });
    }
    try {
      const input = serviceLocationOfferInputSchema.parse(req.body);
      const locationId = Number(res.locals.locationId);
      const service = await storage.getService(input.serviceId);
      if (!service) return res.status(404).json({ message: "Serviço não encontrado." });
      if (await getServiceLocationOffer(input.serviceId, locationId)) {
        return res.status(409).json({ message: "O serviço já está associado a esta localização." });
      }
      await assignServiceToLocation(input.serviceId, locationId, input);
      const effectiveService = (await loadLocationServiceCatalogue(locationId, true))
        .find((item) => item.id === input.serviceId)!;
      await recordAuditLog(req, {
        action: "service.assigned",
        entityType: "service",
        entityId: input.serviceId,
        summary: `Serviço associado a esta loja: ${service.name}`,
        metadata: {
          locationId,
          priceOverride: input.priceOverride ?? null,
          durationOverride: input.durationOverride ?? null,
          bufferBeforeMinutes: input.bufferBeforeMinutes ?? 0,
          bufferAfterMinutes: input.bufferAfterMinutes ?? 0,
        },
      });
      return res.status(201).json(effectiveService);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      throw error;
    }
  });

  app.patch("/api/admin/service-locations/:serviceId", requireCatalogLocationManage, async (req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) {
      return res.status(404).json({ message: "Associação de serviços não disponível." });
    }
    try {
      const serviceId = parsePositiveInteger(req.params.serviceId);
      if (serviceId === null) return res.status(400).json({ message: "Serviço inválido." });
      const input = serviceLocationOfferUpdateSchema.parse(req.body);
      if (Object.keys(input).length === 0) return res.status(400).json({ message: "Indique uma alteração." });
      const locationId = Number(res.locals.locationId);
      if (!await getServiceLocationOffer(serviceId, locationId)) {
        return res.status(404).json({ message: "Serviço não encontrado nesta localização." });
      }
      await assignServiceToLocation(serviceId, locationId, input);
      const effectiveService = (await loadLocationServiceCatalogue(locationId, true))
        .find((item) => item.id === serviceId)!;
      await recordAuditLog(req, {
        action: input.isActive === true
          ? "service.activated"
          : input.isActive === false ? "service.deactivated" : "service.offer_updated",
        entityType: "service",
        entityId: serviceId,
        summary: `Oferta do serviço atualizada nesta loja: ${effectiveService.name}`,
        metadata: { locationId, fields: Object.keys(input) },
      });
      return res.json(effectiveService);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      throw error;
    }
  });

  app.delete("/api/admin/service-locations/:serviceId", requireCatalogLocationManage, async (req, res) => {
    if (!MULTI_LOCATION_CONFIG.enabled) {
      return res.status(404).json({ message: "Associação de serviços não disponível." });
    }
    const serviceId = parsePositiveInteger(req.params.serviceId);
    if (serviceId === null) return res.status(400).json({ message: "Serviço inválido." });
    const locationId = Number(res.locals.locationId);
    const service = await storage.getService(serviceId);
    if (!service || !await getServiceLocationOffer(serviceId, locationId)) {
      return res.status(404).json({ message: "Serviço não encontrado nesta localização." });
    }
    await removeServiceFromLocation(serviceId, locationId);
    await recordAuditLog(req, {
      action: "service.deactivated",
      entityType: "service",
      entityId: serviceId,
      summary: `Serviço desativado nesta loja: ${service.name}`,
      metadata: { locationId },
    });
    return res.json({ message: "Serviço desativado nesta localização." });
  });

  // === ADMIN MGMT ===
  app.post("/api/admin/create", requireUsersAndAccessManage, async (req, res) => {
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
    const canonicalContext = getCanonicalRequestAuthContext(req);
    const canViewTeam = authRuntimeMode === "canonical"
      ? Boolean(canonicalContext && (
        hasCanonicalCapability(canonicalContext, "team.manage_global")
        || hasCanonicalCapability(canonicalContext, "team.view", locationId)
      ))
      : appSession.role === "admin" && Boolean(appSession.adminId);
    const canViewTeamFinance = authRuntimeMode === "canonical"
      ? Boolean(canonicalContext && (
        hasCanonicalCapability(canonicalContext, "finance.view_team", locationId)
        || hasCanonicalCapability(canonicalContext, "finance.manage_compensation", locationId)
      ))
      : appSession.role === "admin" && Boolean(appSession.adminId);
    const ownBarberId = authRuntimeMode === "canonical"
      ? canonicalContext?.professionalId
        && hasCanonicalCapability(canonicalContext, "agenda.view_own", locationId)
        ? canonicalContext.professionalId
        : undefined
      : appSession.role === "barber"
        ? Number(appSession.barberId)
        : undefined;
    const includeHidden = req.query.includeHidden === "true" && canViewTeam;
    const barbers = await getBarbersWithServiceIds(
      locationId,
      avatarReferences,
      includeHidden,
      canViewTeamFinance,
    );
    const visibleBarbers = includeHidden
      ? barbers
      : barbers.filter((barber) => barber.isVisible || barber.id === ownBarberId);

    const isConsultationView = Boolean(
      canonicalContext
      && canonicalContext.consultationLocationIds.includes(locationId),
    );
    const isOperationalTeamView = Boolean(
      canonicalContext
      && hasCanonicalCapability(canonicalContext, "team.view", locationId)
      && !hasCanonicalCapability(canonicalContext, "team.manage_global"),
    );

    res.json(
      visibleBarbers.map((barber) =>
        isConsultationView
          ? toConsultationProfessional(barber)
          : isOperationalTeamView
            ? toOperationalProfessional(barber)
          : sanitizeBarberForResponse(
          avatarReferences && referencedBarberId(barber.avatar) === barber.id
            ? { ...barber, avatar: `${barber.avatar}&locationId=${locationId}` }
            : barber,
          canViewTeam || barber.id === ownBarberId,
          canViewTeamFinance,
        ),
      ),
    );
  });

  app.get("/api/barbers/:id/avatar", async (req, res) => {
    const barberId = parsePositiveInteger(req.params.id);
    if (barberId === null) return res.status(400).end();
    const barber = await storage.getBarberAvatarMetadata(barberId);
    const appSession = getAppSession(req);
    const locationId = Number(res.locals.locationId);
    const canonicalContext = getCanonicalRequestAuthContext(req);
    const canViewTeam = authRuntimeMode === "canonical"
      ? Boolean(canonicalContext && (
        hasCanonicalCapability(canonicalContext, "team.manage_global")
        || hasCanonicalCapability(canonicalContext, "team.view", locationId)
      ))
      : appSession.role === "admin" && Boolean(appSession.adminId);
    const isOwnBarber = authRuntimeMode === "canonical"
      ? Boolean(
        canonicalContext
        && canonicalContext.professionalId === barberId
        && hasCanonicalCapability(canonicalContext, "agenda.view_own", locationId),
      )
      : appSession.role === "barber" && Number(appSession.barberId) === barberId;
    if (!barber) return res.status(404).end();
    const publicVisibility = barber.isVisible === true
      && await isBarberAssignedToLocation(barberId, locationId);
    if (!publicVisibility
      && (!(canViewTeam || isOwnBarber)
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

  app.patch("/api/shop/availability", requireShopHoursManage, async (req, res) => {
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
      summary: AUDIT_PUBLIC_COPY.establishmentScheduleUpdated,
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
    if (barberId === null) return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidProfessional });
    const locationId = Number(res.locals.locationId);
    const barber = await storage.getBarber(barberId, { avatarReferences: true });
    if (!barber || !await isBarberAssignedToLocation(barberId, locationId)) {
      return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });
    }

    const availability = await storage.getBarberAvailability(barber.id, locationId);
    res.json(availability);
  });

  app.patch("/api/barbers/:id/availability", requireManagementAuth, async (req, res) => {
    const inputSchema = z.array(z.object({
      dayOfWeek: z.number().int().min(0).max(6),
      startTime: z.string().regex(/^\d{2}:\d{2}$/),
      endTime: z.string().regex(/^\d{2}:\d{2}$/),
      isWorking: z.boolean().optional(),
    }));

    const barberId = parsePositiveInteger(req.params.id);
    if (barberId === null) return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidProfessional });
    const locationId = Number(res.locals.locationId);
    if (!enforceCanonicalOwnOrTeamCapability(req, res, {
      ownCapability: "hours.manage_own",
      teamCapability: "hours.manage_team",
      ownerProfessionalId: barberId,
      locationId,
    })) return;
    const barber = await storage.getBarber(barberId, { avatarReferences: true });
    if (!barber || !await isBarberAssignedToLocation(barberId, locationId)) {
      return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });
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
      summary: formatBusinessCopy(AUDIT_PUBLIC_COPY.professionalScheduleUpdated, { name: barber.name }),
      metadata: { rows: availability.length },
    });
    res.json(availability);
  });

  app.get(api.barbers.get.path, async (req, res) => {
    const barberId = parsePositiveInteger(req.params.id);
    if (barberId === null) return res.status(400).json({ message: TEAM_PUBLIC_COPY.invalidProfessional });
    const locationId = Number(res.locals.locationId);
    const barber = await storage.getBarber(barberId);
    if (!barber || !await isBarberAssignedToLocation(barberId, locationId)) {
      return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });
    }
    const appSession = getAppSession(req);
    const canonicalContext = getCanonicalRequestAuthContext(req);
    const canViewTeam = authRuntimeMode === "canonical"
      ? Boolean(canonicalContext && (
        hasCanonicalCapability(canonicalContext, "team.manage_global")
        || hasCanonicalCapability(canonicalContext, "team.view", locationId)
      ))
      : appSession.role === "admin" && Boolean(appSession.adminId);
    const canViewTeamFinance = authRuntimeMode === "canonical"
      ? Boolean(canonicalContext && (
        hasCanonicalCapability(canonicalContext, "finance.view_team", locationId)
        || hasCanonicalCapability(canonicalContext, "finance.manage_compensation", locationId)
      ))
      : appSession.role === "admin" && Boolean(appSession.adminId);
    const isOwnBarber = authRuntimeMode === "canonical"
      ? Boolean(
        canonicalContext
        && canonicalContext.professionalId === barber.id
        && hasCanonicalCapability(canonicalContext, "agenda.view_own", locationId),
      )
      : appSession.role === "barber" && Number(appSession.barberId) === barber.id;
    const includePrivateFields = canViewTeam || isOwnBarber;
    if (!barber.isVisible && !canViewTeam && !isOwnBarber) {
      return res.status(404).json({ message: TEAM_PUBLIC_COPY.professionalNotFound });
    }

    const locationServiceIds = await getServiceIdsForLocation(locationId, canViewTeam);
    const allowedServices = locationServiceIds === undefined ? null : new Set(locationServiceIds);
    const allServiceIds = await storage.getBarberServiceIds(barber.id, locationId);
    const serviceIds = allServiceIds
      .filter((serviceId) => !allowedServices || allowedServices.has(serviceId));
    const [compensationRule] = await storage.getBarberCompensationRules(barber.id, locationId);
    const responseBarber = {
      ...attachCompensationRule(barber, locationId, compensationRule),
      serviceIds,
      allServicesAllowed: locationServiceIds.length > 0 && serviceIds.length === locationServiceIds.length,
    };
    if (canonicalContext?.consultationLocationIds.includes(locationId)) {
      return res.json(toConsultationProfessional(responseBarber));
    }
    if (canonicalContext
      && hasCanonicalCapability(canonicalContext, "team.view", locationId)
      && !hasCanonicalCapability(canonicalContext, "team.manage_global")) {
      return res.json(toOperationalProfessional(responseBarber));
    }
    res.json(sanitizeBarberForResponse(responseBarber, includePrivateFields, canViewTeamFinance));
  });

  // === SERVICES ===
  app.get(api.services.list.path, async (req, res) => {
    const appSession = getAppSession(req);
    const canonicalContext = getCanonicalRequestAuthContext(req);
    const canReadHidden = authRuntimeMode === "canonical"
      ? Boolean(canonicalContext && (
        hasCanonicalCapability(canonicalContext, "catalog.manage_global")
        || hasCanonicalCapability(
          canonicalContext,
          "catalog.manage_location",
          Number(res.locals.locationId),
        )
      ))
      : Boolean(appSession.adminId || appSession.barberId);
    const includeHidden = req.query.includeHidden === "true" && canReadHidden;
    const services = await loadLocationServiceCatalogue(Number(res.locals.locationId), includeHidden);
    res.json(services.map((service) => serializeServiceCatalogueItem(service, includeHidden)));
  });

  // === APPOINTMENTS ===
  app.get("/api/public-booking-window", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(currentPublicBookingWindow());
  });


  function canManageAgendaBlock(req: Request, res: Response, barberId: number | null, locationId: number) {
    if (authRuntimeMode !== "canonical") {
      const session = getAppSession(req);
      if (session.role === "admin" && session.adminId) return true;
      res.status(403).json({ message: "Não autorizado." });
      return false;
    }
    return barberId === null
      ? enforceCanonicalCapability(req, res, "hours.manage_establishment", locationId)
      : enforceCanonicalOwnOrTeamCapability(req, res, {
          ownCapability: "appointments.block_time_own",
          teamCapability: "appointments.block_time",
          ownerProfessionalId: barberId,
          locationId,
        });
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

  // A location's agenda intentionally omits activity in other shops.
  // Return only anonymous occupied intervals for the requested day and active team.
  app.post("/api/admin/agenda-blocks/move-busy", requireAuth, async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const locationId = Number(res.locals.locationId);
      const input = z.object({ date: z.string().date(), barberIds: z.array(z.number().int().positive()).min(1).max(64) }).safeParse(req.body);
      if (!input.success) return res.sendStatus(400);
      const { date, barberIds } = input.data;
      if (authRuntimeMode === "canonical") {
        const context = getCanonicalRequestAuthContext(req);
        if (!context || !barberIds.every(id => hasCanonicalCapability(context, "appointments.manage_team", locationId) ||
            hasCanonicalOwnCapability(context, "appointments.manage_own", id, locationId))) return res.sendStatus(403);
      } else if (getAppSession(req).role !== "admin" || !getAppSession(req).adminId) return res.sendStatus(403);
      const { start, endExclusive } = getCalendarDateBounds(date, requestLocationTimeZone(res));
      return res.json(await listHiddenMovePeriods(pool, locationId, barberIds, start, endExclusive));
    } catch (error) { next(error); }
  });

  app.get("/api/admin/agenda-blocks", requireAuth, async (req, res) => {
    const locationId = Number(res.locals.locationId);
    const canonical = getCanonicalRequestAuthContext(req);
    let ownBarberId: number | undefined;
    if (authRuntimeMode === "canonical") {
      const canViewTeam = Boolean(canonical && hasCanonicalCapability(canonical, "agenda.view_team", locationId));
      if (!canViewTeam) {
        if (!canonical?.professionalId || !hasCanonicalOwnCapability(canonical,
          "agenda.view_own", canonical.professionalId, locationId)) {
          return res.status(403).json({ message: "Não autorizado." });
        }
        ownBarberId = canonical.professionalId;
      }
    } else {
      const session = getAppSession(req);
      if (session.role === "barber") ownBarberId = Number(session.barberId);
    }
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
        entityId: block.id, locationId, summary: "Bloqueio da agenda criado." });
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
        entityId: block.id, locationId, summary: "Bloqueio da agenda atualizado." });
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
      entityId: id, locationId, summary: "Bloqueio da agenda removido." });
    return res.status(204).end();
  });


  function canManageSpecialHours(req: Request, res: Response, barberId: number | null, locationId: number) {
    if (authRuntimeMode !== "canonical") {
      const session = getAppSession(req);
      if (session.role === "admin" && session.adminId) return true;
      res.status(403).json({ message: "Não autorizado." });
      return false;
    }
    return barberId === null
      ? enforceCanonicalCapability(req, res, "hours.manage_establishment", locationId)
      : enforceCanonicalOwnOrTeamCapability(req, res, {
          ownCapability: "hours.manage_own",
          teamCapability: "hours.manage_team",
          ownerProfessionalId: barberId,
          locationId,
        });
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
    const canonical = getCanonicalRequestAuthContext(req);
    const rows = await listSpecialHours(pool, locationId);
    if (authRuntimeMode === "canonical") {
      if (!canonical) return res.status(403).json({ message: "Não autorizado." });
      const manageable = rows.filter((row) => row.barberId === null
        ? hasCanonicalCapability(canonical, "hours.manage_establishment", locationId)
        : hasCanonicalCapability(canonical, "hours.manage_team", locationId)
          || hasCanonicalOwnCapability(canonical, "hours.manage_own", row.barberId, locationId));
      return res.json(manageable);
    }
    if (getAppSession(req).role !== "admin") return res.status(403).json({ message: "Não autorizado." });
    return res.json(rows);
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
        locationId, summary: "Horário especial criado." });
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
        entityId: id, locationId, summary: parsed ? "Horário especial atualizado." : "Horário semanal reposto." });
      return res.json(updated);
    } catch (error) {
      if (!sendSpecialHoursError(res, error)) return next(error);
    }
  });

  app.get(api.appointments.list.path, requireAuth, async (req, res) => {
    const filterError = validateAppointmentFilters(req.query);
    if (filterError) return res.status(400).json({ message: filterError });
    const appSession = getAppSession(req);
    const canonicalContext = getCanonicalRequestAuthContext(req);
    const locationId = Number(res.locals.locationId);
    const isBarberTeamAgenda = appSession.role === "barber" && req.query.scope === "team";
    let barberId: number | undefined;
    if (authRuntimeMode === "canonical") {
      const requestedBarberId = req.query.barberId ? Number(req.query.barberId) : undefined;
      const canViewTeam = Boolean(canonicalContext && hasCanonicalCapability(
        canonicalContext,
        "agenda.view_team",
        locationId,
      ));
      const canViewOwn = Boolean(canonicalContext?.professionalId && hasCanonicalOwnCapability(
        canonicalContext,
        "agenda.view_own",
        canonicalContext.professionalId,
        locationId,
      ));
      if (req.query.scope === "busy") {
        if (!enforceCanonicalCapability(req, res, "appointments.create_manual", locationId)) return;
        barberId = requestedBarberId;
      } else if (req.query.scope === "team") {
        if (!canViewTeam) return res.status(403).json({ message: "Não autorizado" });
        barberId = requestedBarberId;
      } else if (requestedBarberId !== undefined && requestedBarberId !== 0) {
        const requestsOwnProfessional = requestedBarberId === canonicalContext?.professionalId;
        if (!canViewTeam && !(canViewOwn && requestsOwnProfessional)) {
          return res.status(403).json({ message: "Não autorizado" });
        }
        barberId = requestedBarberId;
      } else if (canViewOwn && !canViewTeam) {
        barberId = canonicalContext!.professionalId!;
      } else if (canViewTeam) {
        barberId = undefined;
      } else {
        return res.status(403).json({ message: "Não autorizado" });
      }
    } else {
      barberId = appSession.role === "barber"
        ? (isBarberTeamAgenda ? undefined : Number(appSession.barberId))
        : (req.query.barberId ? Number(req.query.barberId) : undefined);
    }
    const date = req.query.date as string | undefined;
    // If barberId is 0 (Any), we fetch for all barbers to find combined busy slots
    const effectiveBarberId = barberId === 0 ? undefined : barberId;
    if (req.query.scope === "busy") {
      if (req.query.barberId === undefined || !effectiveBarberId) {
        return res.status(400).json({
          code: "BARBER_ID_REQUIRED",
          message: AGENDA_PUBLIC_COPY.backend.professionalRequiredForBusy,
        });
      }
      if (!await isBarberAssignedToLocation(effectiveBarberId, locationId)) {
        return res.status(404).json({ message: AGENDA_PUBLIC_COPY.backend.professionalNotFound });
      }
      const busyParents = await attachAppointmentServiceSegments(
        await attachAppointmentAvailabilityWindows(date
          ? await storage.getAppointmentsRange(
              undefined,
              shiftCalendarDateKey(date, -1),
              shiftCalendarDateKey(date, 1),
            )
          : await storage.getAppointments(undefined, undefined, locationId)),
      );
      const blockPeriods = await getAgendaBusyPeriods(pool, locationId, [effectiveBarberId],
        date ? getCalendarDateBounds(date, requestLocationTimeZone(res)).start : undefined,
        date ? getCalendarDateBounds(date, requestLocationTimeZone(res)).endExclusive : undefined);
      return res.json([...busyParents
        .filter((appointment) => appointment.status === "booked"
          && appointmentIncludesProfessional(appointment, effectiveBarberId))
        .flatMap((appointment) => {
          const professionalSegments = appointment.serviceSegments
            .filter((segment) => segment.barberId === effectiveBarberId);
          if (professionalSegments.length > 0) {
            return professionalSegments.map((segment) => ({
              barberId: segment.barberId,
              startTime: segment.startTime,
              durationMinutes: segment.durationMinutes,
              bufferBeforeMinutesSnapshot: segment.bufferBeforeMinutesSnapshot,
              bufferAfterMinutesSnapshot: segment.bufferAfterMinutesSnapshot,
              status: "booked" as const,
            }));
          }
          return [{
            barberId: appointment.barberId,
            startTime: appointment.startTime,
            durationMinutes: appointment.durationMinutes,
            bufferBeforeMinutesSnapshot: appointment.bufferBeforeMinutesSnapshot,
            bufferAfterMinutesSnapshot: appointment.bufferAfterMinutesSnapshot,
            ...(resolvedBusinessConfig.features.appointmentAvailabilityWindows
              ? { availabilityWindows: appointment.availabilityWindows ?? [] }
              : {}),
            status: "booked" as const,
          }];
        }), ...blockPeriods.map((block) => ({ barberId: block.barberId, startTime: block.startTime, durationMinutes: block.duration, status: "booked" as const }))]);
    }
    // Multi-service appointments belong to every professional represented by a
    // segment, not only to the legacy primary professional stored on the parent.
    // Load the location view first and apply the professional filter after the
    // immutable segment snapshots have been attached.
    const appointmentId = typeof req.query.appointmentId === "string" ? Number(req.query.appointmentId) : undefined;
    const startDate = req.query.startDate as string | undefined;
    const endDate = req.query.endDate as string | undefined;
    const requestedAppointment = appointmentId === undefined ? undefined : await storage.getAppointment(appointmentId);
    const attentionOnly = req.query.attentionOnly === "true";
    if (attentionOnly && (authRuntimeMode === "canonical"
      ? !(canonicalContext && hasCanonicalCapability(canonicalContext, "customers.view_team", locationId)
        && hasCanonicalCapability(canonicalContext, "agenda.view_team", locationId))
      : appSession.role !== "admin")) {
      return res.status(403).json({ message: "Não autorizado" });
    }
    const attentionFailures = attentionOnly
      ? await getAppointmentCommunicationFailures(pool, locationId, undefined, appointmentCommunicationOptions)
      : undefined;
    const attentionIds = attentionFailures && Array.from(attentionFailures.entries())
      .filter(([, failures]) => failures.some(isPendingAppointmentCommunicationFailure))
      .map(([id]) => id);
    const locationAppointments = await attachAppointmentServiceSegments(
      attentionIds ? await storage.getAppointmentsByIds(attentionIds, locationId)
        : appointmentId !== undefined ? (requestedAppointment?.locationId === locationId ? [requestedAppointment] : [])
        : date ? await storage.getAppointments(undefined, date, locationId)
        : await storage.getAppointmentsRange(undefined, startDate, endDate, locationId),
    );
    const appointments = effectiveBarberId
      ? locationAppointments.filter((appointment) => appointmentIncludesProfessional(appointment, effectiveBarberId))
      : locationAppointments;
    const appointmentsWithCommunicationFailures = attentionFailures
      ? appointments.map((appointment) => ({ ...appointment, communicationFailures: attentionFailures.get(appointment.id) ?? [] }))
      : await attachAppointmentCommunicationFailures(
      pool,
      locationId,
      appointments,
      appointmentCommunicationOptions,
    );

    const canonicalProfessionalId = canonicalContext?.professionalId ?? undefined;
    const usesBeautyV2OperationalProfile = runtimeAccessPresetProfile() === "beauty-v2";
    const canManageCanonicalAppointment = (appointment: Appointment) => {
      if (!canonicalContext) return false;
      if (usesBeautyV2OperationalProfile && isBlockedTimeAppointment(appointment)) {
        return hasCanonicalCapability(canonicalContext, "appointments.block_time", locationId)
          || Boolean(canonicalProfessionalId && appointment.barberId === canonicalProfessionalId
            && hasCanonicalOwnCapability(
              canonicalContext,
              "appointments.block_time_own",
              canonicalProfessionalId,
              locationId,
            ));
      }
      return hasCanonicalCapability(canonicalContext, "appointments.manage_team", locationId)
        || Boolean(canonicalProfessionalId && hasCanonicalOwnCapability(
          canonicalContext,
          "appointments.manage_own",
          appointment.barberId,
          locationId,
        ));
    };
    const isConsultationView = Boolean(
      canonicalContext
      && canonicalContext.consultationLocationIds.includes(locationId),
    );
    if (isConsultationView) {
      return res.json(appointmentsWithCommunicationFailures.map(toConsultationAppointment));
    }
    const canViewAllCustomerData = Boolean(canonicalContext && hasCanonicalCapability(
      canonicalContext,
      "customers.view_team",
      locationId,
    ));
    if (authRuntimeMode === "canonical" && canViewAllCustomerData) {
      if (canManageInternalCosts(req, locationId)) {
        const appointmentsWithExtras = await attachAppointmentExtras(appointmentsWithCommunicationFailures);
        return res.json(appointmentsWithExtras.map((appointment) => ({
          ...appointment,
          canManage: canManageCanonicalAppointment(appointment),
        })));
      }
      const appointmentsWithExtras = await attachCommercialAppointmentExtras(appointmentsWithCommunicationFailures);
      return res.json(appointmentsWithExtras.map((appointment) => {
        const responseAppointment = {
          ...appointment,
          canManage: canManageCanonicalAppointment(appointment),
        };
        return usesBeautyV2OperationalProfile
          ? toAdminOperationalAppointment(responseAppointment)
          : responseAppointment;
      }));
    }
    if (authRuntimeMode !== "canonical" && appSession.role !== "barber") {
      const appointmentsWithExtras = await attachAppointmentExtras(appointmentsWithCommunicationFailures);
      return res.json(appointmentsWithExtras.map((appointment) => ({ ...appointment, canManage: true })));
    }

    const ownBarberId = authRuntimeMode === "canonical"
      ? Number(canonicalProfessionalId)
      : Number(appSession.barberId);
    const ownAppointments = await attachCommercialAppointmentExtras(
      appointmentsWithCommunicationFailures.filter((appointment) => appointmentIncludesProfessional(appointment, ownBarberId)),
    );
    const ownAppointmentsById = new Map(ownAppointments.map((appointment) => [appointment.id, appointment]));
    return res.json(appointmentsWithCommunicationFailures.map((appointment) => {
      const isOwnAppointment = appointmentIncludesProfessional(appointment, ownBarberId);
      const canViewCustomer = authRuntimeMode === "canonical"
        ? Boolean(canonicalContext && hasCanonicalOwnCapability(
          canonicalContext,
          "customers.view_own",
          ownBarberId,
          locationId,
        ))
        : isOwnAppointment;
      const canManage = authRuntimeMode === "canonical"
        ? canManageCanonicalAppointment(appointment)
        : isOwnAppointment;
      if (canViewCustomer) {
        const responseAppointment = { ...ownAppointmentsById.get(appointment.id)!, canManage };
        return usesBeautyV2OperationalProfile
          ? toAdminOperationalAppointment(responseAppointment)
          : responseAppointment;
      }

      return { ...redactTeamAgendaAppointment(appointment), canManage };
    }));
  });

  app.post(api.appointments.create.path, async (req, res) => {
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

      const slotValidationError = getBookingSlotValidationError(
        input.startTime,
        requestLocationTimeZone(res),
      );
      if (slotValidationError) {
        return res.status(400).json({ message: slotValidationError, field: "startTime" });
      }

      if (isBeforeNow(input.startTime)) {
        return res.status(400).json({ message: "Escolha uma data e hora futuras." });
      }
      if (PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED && !isDateWithinPublicBookingWindow(input.startTime, currentPublicBookingWindow(), SHOP_TIME_ZONE)) {
        return sendPublicBookingWindowClosed(res);
      }

      if (!isValidOptionalEmail(input.customerEmail)) {
        return res.status(400).json({ message: emailValidationMessage, field: "customerEmail" });
      }
      const services = await loadLocationServiceCatalogue(locationId);
      const requestedService = services.find((service) => service.id === input.serviceId && service.isActive);
      if (!requestedService) {
        return res.status(400).json({ message: "Serviço indisponível para marcação online." });
      }
      const requestedServiceTerms = resolveEffectiveServiceTerms(locationId, requestedService);
      if (!requestedServiceTerms) {
        return res.status(400).json({ message: "Serviço indisponível para marcação online." });
      }
      const serviceDurations = new Map(services.map((service) => [service.id, service.duration]));
      const requestedDuration = requestedServiceTerms.durationMinutes;
      const requestedEndTime = new Date(input.startTime.getTime() + requestedDuration * 60000);
      const dateStr = getShopDateParts(input.startTime).dateKey;
      const normalizedCustomerPhone = normalizeCustomerPhoneForStorage(input.customerPhone);
      const barberServiceMap = buildBarberServiceMap(await storage.getAllBarberServices(locationId));
      // Check for blacklist
      const isBlacklisted = await storage.isBlacklisted(
        Number(res.locals.locationId),
        normalizedCustomerEmail || undefined,
        normalizedCustomerPhone,
      );
      if (isBlacklisted) {
        return res.status(403).json({ message: AGENDA_PUBLIC_COPY.backend.bookingBlocked });
      }



      const cancelToken = randomUUID();
      
      // Handle "Any Barber" selection
      let finalBarberId = input.barberId;
      if (finalBarberId === 0) {
        const locationBarberIds = await getBarberIdsForLocation(locationId);
        const allowedBarberIds = locationBarberIds === undefined ? null : new Set(locationBarberIds);
        const barbers = (await storage.getBarbers({ avatarReferences: true })).filter((barber) => !allowedBarberIds || allowedBarberIds.has(barber.id));
        const existingAppointments = await getAppointmentsForConflictChecks(dateStr);
        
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
        const blockedProfessionals = new Set((await getAgendaBusyPeriods(pool, locationId, visibleBarbers.map((barber) => barber.id), new Date(input.startTime.getTime() - requestedServiceTerms.bufferBeforeMinutes * 60_000), new Date(requestedEndTime.getTime() + requestedServiceTerms.bufferAfterMinutes * 60_000))).map((block) => block.barberId));
        const availableBarbers: typeof visibleBarbers = [];

        for (const barber of visibleBarbers) {
          if (blockedProfessionals.has(barber.id)) continue;
          const workingPeriods = await getBarberWorkingPeriods(barber.id, getShopDateParts(input.startTime).weekday, locationId, getShopDateParts(input.startTime).dateKey);
          const scheduleError = getScheduleValidationError(input.startTime, requestedDuration, workingPeriods, undefined, {
            before: requestedServiceTerms.bufferBeforeMinutes,
            after: requestedServiceTerms.bufferAfterMinutes,
          });
          if (scheduleError) continue;

          const hasConflict = hasAppointmentConflict(
            existingAppointments,
            barber.id,
            input.startTime,
            requestedEndTime,
            serviceDurations,
            undefined,
            activeAppointmentConflictStatuses,
            { before: requestedServiceTerms.bufferBeforeMinutes, after: requestedServiceTerms.bufferAfterMinutes },
          );
          if (!hasConflict) {
            availableBarbers.push(barber);
          }
        }

        if (availableBarbers.length === 0) {
          return res.status(409).json({ message: AGENDA_PUBLIC_COPY.backend.noProfessionalAvailable });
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
          return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.professionalUnavailableOnline });
        }
        if (!barberCanPerformService(barberServiceMap, finalBarberId, input.serviceId)) {
          return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.selectedServiceUnsupported });
        }

        const workingPeriods = await getBarberWorkingPeriods(finalBarberId, getShopDateParts(input.startTime).weekday, locationId, getShopDateParts(input.startTime).dateKey);
        const scheduleError = getScheduleValidationError(input.startTime, requestedDuration, workingPeriods, undefined, {
          before: requestedServiceTerms.bufferBeforeMinutes,
          after: requestedServiceTerms.bufferAfterMinutes,
        });
        if (scheduleError) {
          return res.status(400).json({ message: scheduleError });
        }

        const existingAppointments = await getAppointmentsForConflictChecks(dateStr, finalBarberId);
        if (
          hasAppointmentConflict(
            existingAppointments,
            finalBarberId,
            input.startTime,
            requestedEndTime,
            serviceDurations,
            undefined,
            activeAppointmentConflictStatuses,
            { before: requestedServiceTerms.bufferBeforeMinutes, after: requestedServiceTerms.bufferAfterMinutes },
          )
        ) {
          return res.status(409).json({ message: "Este horário já está reservado." });
        }
      }

      const appointment = await storage.createAppointment({
        ...input,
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
        bufferBeforeMinutesSnapshot: requestedServiceTerms.bufferBeforeMinutes,
        bufferAfterMinutesSnapshot: requestedServiceTerms.bufferAfterMinutes,
        manualOutsideHours: false,
        depositRequired: false,
        depositReason: null,
        notificationEventType: appointmentNotificationEventsEnabled ? "appointment_confirmation" : undefined,
        reminderAvailableAt: appointmentRemindersEnabled
          ? getAppointmentReminderAvailableAt(input.startTime, requestLocationTimeZone(res))
          : null,
      });
      await recordAuditLog(req, {
        actorType: "client",
        actorId: null,
        actorName: input.customerName,
        action: "appointment.created_online",
        entityType: "appointment",
        entityId: appointment.id,
        locationId: appointment.locationId,
        summary: `Marcação online criada: ${input.customerName}`,
        metadata: {
          barberId: finalBarberId,
          appointmentProfessionalIds: [finalBarberId],
          serviceId: input.serviceId,
          startTime: appointment.startTime,
          whatsappOptInSource: input.whatsappOptIn ? "public_booking" : null,
        },
      });

      const service = services.find(s => s.id === input.serviceId);

      if (!appointmentNotificationEventsEnabled) runNotificationJob("Booking confirmation", async () => {
        const barber = await storage.getBarber(finalBarberId, { avatarReferences: true });

        return sendBookingCreatedNotification({
          appointmentId: appointment.id,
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
        return res.status(409).json({ message: "Este horário já está reservado." });
      }
      if (sendAppointmentLocationIntegrityError(res, err)) return;
      throw err;
    }
  });

  app.post("/api/appointments/block", requireAuth, async (req, res) => {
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
        internalCosts,
        availabilityWindows,
        isRecurring,
        recurringWeeks,
        recurringMonths,
      } = req.body;
      if (isManualBooking !== true && process.env.USE_MEMORY_STORAGE !== "true") {
        return res.status(409).json({ message: "Utilize a opção de bloqueios da agenda para registar uma ausência." });
      }
      if (authRuntimeMode === "canonical") {
        // This legacy endpoint multiplexes two different operations. A customer
        // appointment uses create_manual; a calendar absence/block uses the
        // deliberately separate block_time grant. The payload is validated
        // below before either path can mutate data.
        if (isManualBooking === true) {
          if (!enforceCanonicalCapability(req, res, "appointments.create_manual", locationId)) return;
        } else {
          const ownerProfessionalId = Number(barberId);
          if (!Number.isInteger(ownerProfessionalId) || ownerProfessionalId <= 0) {
            return res.status(400).json({ message: "Profissional inválida." });
          }
          if (!enforceCanonicalOwnOrTeamCapability(req, res, {
            ownCapability: "appointments.block_time_own",
            teamCapability: "appointments.block_time",
            ownerProfessionalId,
            locationId,
          })) return;
        }
      } else {
        const appSession = getAppSession(req);
        if (appSession.role !== "admin" || !appSession.adminId) {
          return res.status(401).json({ message: "Não autorizado" });
        }
      }
      if (Object.prototype.hasOwnProperty.call(req.body, "internalCosts")
        && !canManageInternalCosts(req, locationId)) {
        return res.status(403).json({
          code: "FINANCIAL_FIELDS_FORBIDDEN",
          message: "Não tem permissão para alterar custos internos.",
        });
      }
      if (
        (isManualBooking !== undefined && typeof isManualBooking !== "boolean") ||
        (allowOutsideHours !== undefined && typeof allowOutsideHours !== "boolean") ||
        (hasSpecialTerms !== undefined && typeof hasSpecialTerms !== "boolean") ||
        (isAlreadyCompleted !== undefined && typeof isAlreadyCompleted !== "boolean") ||
        (extras !== undefined && !Array.isArray(extras)) ||
        (availabilityWindows !== undefined && !Array.isArray(availabilityWindows)) ||
        Object.prototype.hasOwnProperty.call(req.body, "extraIds") ||
        (isRecurring !== undefined && typeof isRecurring !== "boolean") ||
        (startTimes !== undefined && (!Array.isArray(startTimes) || startTimes.length === 0 || startTimes.length > 500)) ||
        (isRecurring && startTimes !== undefined) ||
        (serviceMode !== undefined && serviceMode !== "existing" && serviceMode !== "custom")
      ) {
        return res.status(400).json({ message: "Pedido de marcação inválido." });
      }
      const shouldCreateAsCompleted = isAlreadyCompleted === true;
      const parsedAvailabilityWindows: AppointmentAvailabilityWindowInput[] = availabilityWindows === undefined
        ? []
        : availabilityWindows.map((window: unknown) => {
            if (!window || typeof window !== "object" || Array.isArray(window)) {
              throw new AppointmentAvailabilityWindowsError("APPOINTMENT_AVAILABILITY_WINDOWS_INVALID");
            }
            const value = window as { startTime?: unknown; endTime?: unknown };
            return {
              startTime: new Date(String(value.startTime ?? "")),
              endTime: new Date(String(value.endTime ?? "")),
            };
          });
      if (parsedAvailabilityWindows.length > 0
        && (!resolvedBusinessConfig.features.appointmentAvailabilityWindows || !isManualBooking || shouldCreateAsCompleted)) {
        return res.status(400).json({ message: "As janelas de disponibilidade não estão disponíveis neste fluxo." });
      }
      if (isRecurring && parsedAvailabilityWindows.length > 0) {
        throw new AppointmentAvailabilityWindowsError("APPOINTMENT_AVAILABILITY_WINDOWS_RECURRING_UNSUPPORTED");
      }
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
        return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.invalidProfessional });
      }
      if (selectedBarber.isVisible === false) {
        return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.unavailableProfessional });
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
      if (usesSpecialTerms && !canManageAppointmentTerms(req, locationId)) {
        return res.status(403).json({
          code: "APPOINTMENT_TERMS_FORBIDDEN",
          message: "Não tem permissão para definir preços ou condições especiais.",
        });
      }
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
      const services = await loadLocationServiceCatalogue(locationId);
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
      const bufferBeforeMinutesSnapshot = isCustomService ? 0 : selectedServiceTerms?.bufferBeforeMinutes ?? 0;
      const bufferAfterMinutesSnapshot = isCustomService ? 0 : selectedServiceTerms?.bufferAfterMinutes ?? 0;
      if (isManualBooking && serviceIdNumber) {
        const barberServiceMap = buildBarberServiceMap(await storage.getAllBarberServices(locationId));
        if (!barberCanPerformService(barberServiceMap, barberIdNumber, serviceIdNumber)) {
          return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.selectedServiceUnsupported });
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
      const existingAppointmentsByDate = new Map<string, Awaited<ReturnType<typeof getAppointmentsForConflictChecks>>>();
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
        if (crossesShopCalendarDay(currentStart, duration, {
          before: bufferBeforeMinutesSnapshot,
          after: bufferAfterMinutesSnapshot,
        })) {
          return res.status(400).json({
            message: `A marcação não pode atravessar a meia-noite (${formatShopDateTime(currentStart)}, ${duration} min).`,
          });
        }
        const scheduleError = getScheduleValidationError(currentStart, duration, workingPeriods, undefined, {
          before: bufferBeforeMinutesSnapshot,
          after: bufferAfterMinutesSnapshot,
        });
        const isActuallyOutsideHours = Boolean(scheduleError);
        outsideHoursByOccurrence.push(isActuallyOutsideHours);
        if (isActuallyOutsideHours && !(isManualBooking && allowOutsideHours)) {
          return res.status(400).json({
            message: `${scheduleError} (${formatShopDateTime(currentStart)}, ${duration} min).`,
          });
        }
        let existingAppointments = existingAppointmentsByDate.get(shopDateParts.dateKey);
        if (!existingAppointments) {
          existingAppointments = await getAppointmentsForConflictChecks(shopDateParts.dateKey, barberIdNumber);
          existingAppointmentsByDate.set(shopDateParts.dateKey, existingAppointments);
        }

        if (!isManualBooking) {
          const affectedAppointments = getOverlappingBookedAppointments(
            existingAppointments.filter((appointment) => appointment.locationId === locationId),
            barberIdNumber,
            currentStart,
            currentEnd,
            serviceDurations,
          );
          if (affectedAppointments.length > 0) {
            return res.status(409).json({
              code: "ABSENCE_HAS_EXISTING_APPOINTMENTS",
              message: AGENDA_PUBLIC_COPY.backend.absenceHasExistingAppointments,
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
            { before: bufferBeforeMinutesSnapshot, after: bufferAfterMinutesSnapshot },
            parsedAvailabilityWindows,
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
          bufferBeforeMinutesSnapshot,
          bufferAfterMinutesSnapshot,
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
          availabilityWindows: isManualBooking && !isRecurring ? parsedAvailabilityWindows : undefined,
        });
      }

      if (conflicts.length > 0 && occurrenceStarts.length > 1) {
        return res.status(400).json({ 
          message: "Conflitos detetados em algumas datas", 
          conflicts 
        });
      } else if (conflicts.length > 0) {
        return res.status(409).json({ message: AGENDA_PUBLIC_COPY.backend.unavailableForProfessional });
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
        locationId,
        summary: isManualBooking
          ? `${createdAppointments.length} marcação manual criada`
          : `${createdAppointments.length} ausência criada`,
        metadata: {
          count: createdAppointments.length,
          barberId: barberIdNumber,
          appointmentProfessionalIds: [barberIdNumber],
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
            appointmentId: appointment.id,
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

      const appointmentsWithExtras = await appointmentResponses(req, locationId, createdAppointments);
      res.status(201).json({
        message: `${appointments.length} marcações criadas.`,
        appointments: appointmentsWithExtras,
        ...(recurringSeriesId ? { seriesId: recurringSeriesId } : {}),
        ...(recurringNotificationEventId ? { notificationEventId: recurringNotificationEventId } : {}),
      });
    } catch (error) {
      if (isAppointmentConflictError(error)) {
        return res.status(409).json({ message: AGENDA_PUBLIC_COPY.backend.unavailableForProfessional });
      }
      if (sendAppointmentExtrasError(res, error)) return;
      if (sendAppointmentAvailabilityWindowsError(res, error)) return;
      if (sendAppointmentLocationIntegrityError(res, error)) return;
      console.error("Block error:", error);
      res.status(500).json({ message: "Erro ao bloquear horário" });
    }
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
    const appointments = await attachAppointmentServiceSegments(await attachAppointmentAvailabilityWindows(date
      ? await storage.getBookedAppointmentOccupancy(
          undefined,
          shiftCalendarDateKey(date, -1),
          shiftCalendarDateKey(date, 1),
        )
      : await storage.getBookedAppointmentOccupancy(
          undefined,
          startDate ? shiftCalendarDateKey(startDate, -1) : startDate,
          endDate ? shiftCalendarDateKey(endDate, 1) : endDate,
        )));
    const locationBarberIds = await getBarberIdsForLocation(locationId);
    const allowedBarberIds = locationBarberIds === undefined ? null : new Set(locationBarberIds);
    const visibleBarberIds = new Set(
      (await storage.getBarbers({ avatarReferences: true }))
        .filter((barber) => barber.isVisible && (!allowedBarberIds || allowedBarberIds.has(barber.id)))
        .map((barber) => barber.id),
    );
    const serviceDurations = new Map(
      (await loadLocationServiceCatalogue(locationId, true)).map((service) => [service.id, service.duration]),
    );
    const responseBounds = getPublicAppointmentResponseBounds(
      date,
      startDate,
      endDate,
      requestLocationTimeZone(res),
    );
    const publicAppointments = appointments
      // A professional may work in more than one location. Busy periods must
      // remain global for that professional, while cross-location catalogue
      // details stay hidden exactly as in the legacy response.
      .filter((app) => app.status === "booked")
      .flatMap<{
        id: number;
        startTime: Date;
        barberId: number;
        serviceId: number | null;
        duration: number;
        bufferBeforeMinutes: number;
        bufferAfterMinutes: number;
        availabilityWindows?: Array<{ startTime: Date; endTime: Date }>;
      }>((app) => {
        if (app.serviceSegments.length > 0) {
          return app.serviceSegments
            .filter((segment) => visibleBarberIds.has(segment.barberId)
              && (!effectiveBarberId || segment.barberId === effectiveBarberId))
            .filter((segment) => appointmentIntersectsPublicResponseBounds({
              ...app,
              barberId: segment.barberId,
              serviceId: segment.serviceId as number | null,
              startTime: segment.startTime,
              durationMinutes: segment.durationMinutes,
              bufferBeforeMinutesSnapshot: segment.bufferBeforeMinutesSnapshot,
              bufferAfterMinutesSnapshot: segment.bufferAfterMinutesSnapshot,
            }, serviceDurations, responseBounds))
            .map((segment) => ({
              id: app.id,
              startTime: segment.startTime,
              barberId: segment.barberId,
              serviceId: app.locationId === locationId ? segment.serviceId : null,
              duration: segment.durationMinutes,
              bufferBeforeMinutes: segment.bufferBeforeMinutesSnapshot,
              bufferAfterMinutes: segment.bufferAfterMinutesSnapshot,
            }));
        }
        if (!visibleBarberIds.has(app.barberId)
          || (effectiveBarberId && app.barberId !== effectiveBarberId)
          || !appointmentIntersectsPublicResponseBounds(app, serviceDurations, responseBounds)) return [];
        return [{
          id: app.id,
          startTime: app.startTime,
          barberId: app.barberId,
          serviceId: app.serviceId,
          duration: getEffectiveAppointmentDurationMinutes(app, serviceDurations),
          bufferBeforeMinutes: app.bufferBeforeMinutesSnapshot,
          bufferAfterMinutes: app.bufferAfterMinutesSnapshot,
          ...(resolvedBusinessConfig.features.appointmentAvailabilityWindows
            ? { availabilityWindows: app.availabilityWindows ?? [] }
            : {}),
        }];
      });
    const busyBlocks = await getAgendaBusyPeriods(pool, locationId,
      Array.from(visibleBarberIds).filter((id) => !effectiveBarberId || id === effectiveBarberId),
      (date || startDate) ? getCalendarDateBounds(date || startDate!, requestLocationTimeZone(res)).start : undefined,
      (date || endDate) ? getCalendarDateBounds(date || endDate!, requestLocationTimeZone(res)).endExclusive : undefined);
    res.json([...publicAppointments, ...busyBlocks]);
  });

  app.post("/api/appointments/:id/reschedule-availability", requireAuth, async (req, res) => {
    try {
      const appointmentId = parsePositiveInteger(req.params.id);
      if (appointmentId === null) return res.status(400).json({ message: "Marcação inválida." });
      const locationId = Number(res.locals.locationId);
      const appointment = await storage.getAppointment(appointmentId);
      if (!appointment || appointment.locationId !== locationId) {
        return res.status(404).json({ message: "Marcação não encontrada." });
      }
      const segments = await loadAppointmentServiceSegments([appointmentId]);
      if (segments.length < 2) {
        return res.status(400).json({ message: "Esta marcação não tem vários serviços." });
      }
      const professionalIds = Array.from(new Set(segments.map((segment) => segment.barberId)));
      if (authRuntimeMode === "canonical") {
        if (professionalIds.length > 1) {
          if (!enforceCanonicalCapability(req, res, "appointments.manage_team", locationId)) return;
        } else if (!enforceCanonicalOwnOrTeamCapability(req, res, {
          ownCapability: "appointments.manage_own",
          teamCapability: "appointments.manage_team",
          ownerProfessionalId: professionalIds[0],
          locationId,
        })) return;
      } else {
        const appSession = getAppSession(req);
        if (appSession.role !== "admin" || !appSession.adminId) {
          return res.status(401).json({ message: "Não autorizado" });
        }
      }
      const input = z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        expectedRevision: z.number().int().min(0),
      }).parse(req.body);
      return res.json(await previewMultiServiceRescheduleAvailabilityWithPool(pool, {
        appointmentId,
        locationId,
        expectedRevision: input.expectedRevision,
        date: input.date,
        slotIntervalMinutes: bookingSlotIntervalMinutes,
      }, {
        masterEnabled: beautyV2MasterEnabled,
        businessVertical: resolvedBusinessConfig.vertical,
      }));
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Escolha uma data válida." });
      }
      if (sendMultiServiceRescheduleError(res, error)) return;
      throw error;
    }
  });
  
  app.post("/api/appointments/:id/move-preview", requireAuth, async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const locationId = Number(res.locals.locationId);
      const id = parsePositiveInteger(req.params.id);
      if (!id) return res.sendStatus(400);
      const row = await storage.getAppointment(id);
      if (!row || row.locationId !== locationId) return res.sendStatus(404);
      const ids = z.array(z.number().int().positive()).min(1).max(64).safeParse(req.body?.segmentBarberIds ?? [req.body?.barberId]);
      if (!ids.success) return res.sendStatus(400);
      const barberIds = ids.data;
      if (authRuntimeMode === "canonical") {
        if (!enforceCanonicalOwnOrTeamCapability(req, res, {
          ownCapability: "appointments.manage_own", teamCapability: "appointments.manage_team",
          ownerProfessionalId: row.barberId, locationId,
        })) return;
      } else if (getAppSession(req).role !== "admin" || !getAppSession(req).adminId) return res.sendStatus(403);
      const segments = await loadAppointmentServiceSegments([id]);
      if (authRuntimeMode === "canonical" && (barberIds.some(b => b !== row.barberId) ||
          segments.some(s => s.barberId !== row.barberId)) &&
          !enforceCanonicalCapability(req, res, "appointments.manage_team", locationId)) return;
      if (row.status !== "booked" || isLegacyAgendaBlock(row) || req.body?.expectedEditRevision !== row.editRevision) return staleAppointment(res);
      const start = new Date(req.body.startTime);
      if (!Number.isFinite(+start)) return res.status(400).json({ message: "Data inválida." });
      const type = +start === +new Date(row.startTime) ? "appointment_updated" : "appointment_rescheduled";
      const suspended = !appointmentNotificationEventsEnabled || !appointmentNotificationWorkerEnabled ||
        (row.whatsappOptIn && !delivery.whatsappEnabled && isDevelopmentDeployment);
      const wantsWhatsApp = row.whatsappOptIn && delivery.whatsappEnabled && !!normalizePhoneNumber(row.customerPhone);
      const missingTemplate = wantsWhatsApp && !getMetaAppointmentTemplateName(type);
      const channel = suspended || (missingTemplate && delivery.smsFallback?.isEnabledFor(locationId, new Date())) ? null
        : wantsWhatsApp && !missingTemplate ? "WhatsApp"
        : await delivery.smsFallback?.canNotifyMove(row.id, locationId, start, type) ? "SMS"
        : process.env.RESEND_API_KEY?.trim() && process.env.RESEND_FROM_EMAIL?.trim() &&
          z.string().email().safeParse(row.customerEmail?.trim()).success ? "email" : null;
      const reminder = appointmentRemindersEnabled && !!getAppointmentReminderAvailableAt(start, requestLocationTimeZone(res));
      return res.json({ channel, suspended, reminder });
    } catch (error) {
      if (error instanceof MultiServiceRescheduleError || error instanceof MultiServiceAppointmentValidationError ||
          error instanceof MultiServiceScopeError || error instanceof MultiServiceFeatureDisabledError) {
        return res.status(409).json({ message: "Não foi possível validar o plano de serviços. Atualize a agenda." });
      }
      next(error);
    }
  });

  app.patch("/api/appointments/:id", requireAuth, async (req, res) => {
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
        internalCosts,
        availabilityWindows,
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
      const hasInternalCostsPatch = Object.prototype.hasOwnProperty.call(req.body, "internalCosts");
      const hasAvailabilityWindowsPatch = Object.prototype.hasOwnProperty.call(req.body, "availabilityWindows");
      if (
        (hasServiceModePatch && serviceMode !== "existing" && serviceMode !== "custom")
        || (hasAllowOutsideHoursPatch && typeof allowOutsideHours !== "boolean")
        || (hasPaymentMethodPatch && !isKnownAppointmentPaymentMethod(requestedPaymentMethod))
        || (hasExtrasPatch && !Array.isArray(extras))
        || (hasInternalCostsPatch && !Array.isArray(internalCosts))
        || (hasAvailabilityWindowsPatch && !Array.isArray(availabilityWindows))
      ) {
        return res.status(400).json({ message: "Pedido de marcação inválido." });
      }
      const appointmentId = parsePositiveInteger(req.params.id);
      if (appointmentId === null) return res.status(400).json({ message: "Marcação inválida." });
      const currentApp = await storage.getAppointment(appointmentId);

      const locationId = Number(res.locals.locationId);
      if (!currentApp || currentApp.locationId !== locationId) return res.status(404).json({ message: "Marcação não encontrada" });
      if (hasInternalCostsPatch && !canManageInternalCosts(req, locationId)) {
        return res.status(403).json({
          code: "FINANCIAL_FIELDS_FORBIDDEN",
          message: "Não tem permissão para alterar custos internos.",
        });
      }
      if ((hasCustomNamePatch || hasCustomDurationPatch || hasServicePricePatch
        || (hasAllowOutsideHoursPatch && allowOutsideHours === true))
        && !canManageAppointmentTerms(req, locationId)) {
        return res.status(403).json({
          code: "APPOINTMENT_TERMS_FORBIDDEN",
          message: "Não tem permissão para definir preços ou condições especiais.",
        });
      }
      const multiServiceSegments = await loadAppointmentServiceSegments([appointmentId]);
      const appointmentProfessionalIds = multiServiceSegments.length > 0
        ? Array.from(new Set(multiServiceSegments.map((segment) => segment.barberId)))
        : [currentApp.barberId];
      if (hasExtrasPatch && (currentApp.status !== "booked" || currentApp.seriesId)) {
        throw new AppointmentExtrasError(appointmentExtrasNotEditableCode);
      }
      if (hasInternalCostsPatch && (currentApp.status !== "booked" || currentApp.seriesId)) {
        throw new AppointmentInternalCostsError("APPOINTMENT_INTERNAL_COSTS_NOT_EDITABLE");
      }
      if (hasAvailabilityWindowsPatch
        && (!resolvedBusinessConfig.features.appointmentAvailabilityWindows
          || currentApp.status !== "booked" || currentApp.seriesId)) {
        throw new AppointmentAvailabilityWindowsError("APPOINTMENT_AVAILABILITY_WINDOWS_NOT_EDITABLE");
      }
      const parsedAvailabilityWindows: AppointmentAvailabilityWindowInput[] | undefined = hasAvailabilityWindowsPatch
        ? availabilityWindows.map((window: unknown) => {
            if (!window || typeof window !== "object" || Array.isArray(window)) {
              throw new AppointmentAvailabilityWindowsError("APPOINTMENT_AVAILABILITY_WINDOWS_INVALID");
            }
            const value = window as { startTime?: unknown; endTime?: unknown };
            return {
              startTime: new Date(String(value.startTime ?? "")),
              endTime: new Date(String(value.endTime ?? "")),
            };
          })
        : undefined;
      const hasAppointmentDetailsPatch = hasStartTimePatch || hasBarberPatch || hasServicePatch
        || hasServiceModePatch || hasCustomNamePatch || hasCustomDurationPatch
        || hasServicePricePatch || hasAllowOutsideHoursPatch || hasExtrasPatch || hasInternalCostsPatch
        || hasAvailabilityWindowsPatch;
      if (authRuntimeMode === "canonical") {
        const isMultiServiceReschedule = multiServiceSegments.length > 0 && hasStartTimePatch;
        const requiresBeautyV2AbsenceOwnership = runtimeAccessPresetProfile() === "beauty-v2"
          && isBlockedTimeAppointment(currentApp);
        if (requiresBeautyV2AbsenceOwnership) {
          if (!enforceCanonicalOwnOrTeamCapability(req, res, {
            ownCapability: "appointments.block_time_own",
            teamCapability: "appointments.block_time",
            ownerProfessionalId: currentApp.barberId,
            locationId,
          })) return;
        } else if (isMultiServiceReschedule && appointmentProfessionalIds.length > 1) {
          if (!enforceCanonicalCapability(req, res, "appointments.manage_team", locationId)) return;
        } else if ((hasAppointmentDetailsPatch || !hasStatusPatch) && !enforceCanonicalOwnOrTeamCapability(req, res, {
          ownCapability: "appointments.manage_own",
          teamCapability: "appointments.manage_team",
          ownerProfessionalId: currentApp.barberId,
          locationId,
        })) return;
        if (!requiresBeautyV2AbsenceOwnership && hasStatusPatch && !enforceCanonicalAnyOwnOrTeamCapability(req, res, [
          {
            ownCapability: "appointments.change_status_own",
            teamCapability: "appointments.change_status_team",
            ownerProfessionalId: currentApp.barberId,
            locationId,
          },
          ...(status === "cancelled" || status === "late_cancelled" ? [{
            ownCapability: "appointments.manage_own" as const,
            teamCapability: "appointments.manage_team" as const,
            ownerProfessionalId: currentApp.barberId,
            locationId,
          }] : []),
        ])) return;
      } else {
        const appSession = getAppSession(req);
        if (appSession.role !== "admin" || !appSession.adminId) {
          return res.status(401).json({ message: "Não autorizado" });
        }
      }
      if (req.body.expectedEditRevision !== currentApp.editRevision) return staleAppointment(res);
      const isMove = req.body.intent === "move";
      const assignments = req.body.segmentBarberIds;
      if (isMove) {
        const multi = multiServiceSegments.length > 0;
        const allowed = ["intent", "expectedEditRevision", "startTime", ...(multi ? ["segmentBarberIds", "expectedRevision"] : ["barberId"])];
        if (currentApp.status !== "booked" || isLegacyAgendaBlock(currentApp) || !hasStartTimePatch ||
            Object.keys(req.body).some(key => !allowed.includes(key)) ||
            (multi ? !z.array(z.number().int().positive()).length(multiServiceSegments.length).safeParse(assignments).success
              : !z.number().int().positive().safeParse(barberId).success)) {
          return res.status(400).json({ message: "Destino de marcação inválido." });
        }
        if (multi && assignments.some((id: number) => id !== currentApp.barberId) && authRuntimeMode === "canonical"
          && !enforceCanonicalCapability(req, res, "appointments.manage_team", locationId)) return;
      } else if (assignments !== undefined) return res.sendStatus(400);
      if (hasStatusPatch && !isKnownAppointmentStatus(status)) {
        return res.status(400).json({ message: "Estado de marcação inválido." });
      }
      if (hasStatusPatch && await rejectInvalidAppointmentStatusTransition(req, res, currentApp, status)) {
        return;
      }
      if (currentApp.status !== "booked" && hasAppointmentDetailsPatch) {
        return res.status(409).json({
          message: "Apenas marcações ativas podem ser editadas.",
        });
      }

      if (multiServiceSegments.length > 0 && (hasStartTimePatch || hasBarberPatch
        || hasServicePatch || hasServiceModePatch || hasCustomNamePatch || hasCustomDurationPatch
        || hasServicePricePatch || hasAllowOutsideHoursPatch)) {
        if (!hasStartTimePatch || hasBarberPatch || hasServicePatch || hasServiceModePatch
          || hasCustomNamePatch || hasCustomDurationPatch || hasServicePricePatch || hasAllowOutsideHoursPatch
          || hasStatusPatch || hasExtrasPatch || hasInternalCostsPatch || hasAvailabilityWindowsPatch) {
          return res.status(409).json({
            code: "MULTI_SERVICE_TERMS_IMMUTABLE",
            message: "Para preservar todos os serviços e profissionais, reagende apenas a data e a hora da marcação completa.",
          });
        }
        const newStartTime = new Date(startTime);
        if (Number.isNaN(newStartTime.getTime())) {
          return res.status(400).json({ message: "Data ou hora inválida." });
        }
        const slotValidationError = getBookingSlotValidationError(newStartTime, requestLocationTimeZone(res));
        if (slotValidationError) {
          return res.status(400).json({ message: slotValidationError, field: "startTime" });
        }
        if (isBeforeNow(newStartTime)) {
          return res.status(400).json({ message: "Escolha uma data e hora futuras." });
        }
        const expectedRevision = Number(req.body.expectedRevision);
        if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
          return res.status(400).json({
            code: "MULTI_SERVICE_RESCHEDULE_REVISION_REQUIRED",
            message: "Atualize a marcação antes de a reagendar.",
          });
        }
        const actor = await getAuditActor(req);
        const segmentStarts = separatedServiceStartsSchema.optional().safeParse(req.body.segmentStarts);
        if (!segmentStarts.success) return res.status(400).json({ message: "Horários dos serviços inválidos." });
        const result = await rescheduleMultiServiceAppointmentWithPool(pool, {
          appointmentId,
          locationId,
          expectedRevision, expectedEditRevision: currentApp.editRevision, segmentBarberIds: assignments,
          startTime: newStartTime,
          segmentStarts: segmentStarts.data,
          reminderAvailableAt: appointmentRemindersEnabled
            ? getAppointmentReminderAvailableAt(newStartTime, requestLocationTimeZone(res))
            : null,
          actor: {
            actorType: actor.actorType === "barber" ? "barber"
              : actor.actorType === "admin" ? "admin" : "system",
            actorId: actor.actorId,
            actorName: actor.actorName,
            actorUserId: "actorUserId" in actor ? actor.actorUserId : null,
            actorProfessionalId: "actorProfessionalId" in actor ? actor.actorProfessionalId : null,
          },
        }, {
          masterEnabled: beautyV2MasterEnabled,
          businessVertical: resolvedBusinessConfig.vertical,
          appointmentNotificationsEnabled: appointmentNotificationEventsEnabled,
        });
        const updated = await storage.getAppointment(appointmentId);
        if (!updated) return res.status(409).json({ message: "A marcação foi alterada entretanto." });
        const [withExtras] = await appointmentResponses(req, locationId, [updated]);
        return res.json({
          ...withExtras,
          serviceSegments: result.segments,
          notificationEventId: result.notificationEventId ?? undefined,
          reused: result.reused,
        });
      }
      const previousExtras = hasExtrasPatch
        ? await storage.getAppointmentExtras([appointmentId])
        : [];
      const previousInternalCosts = hasInternalCostsPatch
        ? await storage.getAppointmentInternalCosts([appointmentId])
        : [];
      const currentAvailabilityWindows = resolvedBusinessConfig.features.appointmentAvailabilityWindows
        ? await storage.getAppointmentAvailabilityWindows([appointmentId])
        : [];

      const newStartTime = hasStartTimePatch ? new Date(startTime) : new Date(currentApp.startTime);
      const startTimeChanged = hasStartTimePatch
        && newStartTime.getTime() !== new Date(currentApp.startTime).getTime();
      const availabilityWindowShift = newStartTime.getTime() - new Date(currentApp.startTime).getTime();
      const effectiveAvailabilityWindows = parsedAvailabilityWindows ?? currentAvailabilityWindows.map((window) => ({
        startTime: new Date(new Date(window.startTime).getTime() + availabilityWindowShift),
        endTime: new Date(new Date(window.endTime).getTime() + availabilityWindowShift),
      }));
      const newBarberId = hasBarberPatch ? Number(barberId) : currentApp.barberId;
      if (authRuntimeMode === "canonical"
        && hasBarberPatch
        && newBarberId !== currentApp.barberId
        && !enforceCanonicalCapability(req, res, "appointments.manage_team", locationId)) return;
      const services = await loadLocationServiceCatalogue(locationId, true);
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

      if (isMove && !currentApp.serviceId && newBarberId !== currentApp.barberId) {
        return res.status(400).json({ message: "Não existe um serviço associado para validar a mudança de profissional." });
      }
      if (isMove && !startTimeChanged && newBarberId === currentApp.barberId) return res.json({ reused: true });
      if ((isMove || startTimeChanged) && isBeforeNow(newStartTime)) {
        return res.status(400).json({ message: "Escolha uma data e hora futuras." });
      }

      if (!Number.isFinite(newBarberId) || newBarberId <= 0) {
        return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.invalidProfessional });
      }

      if (hasBarberPatch) {
        const selectedBarber = await storage.getBarber(newBarberId, { avatarReferences: true });
        const locationBarberIds = await getBarberIdsForLocation(locationId);
        if (!selectedBarber || (locationBarberIds !== undefined && !locationBarberIds.includes(newBarberId))) {
          return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.professionalNotFound });
        }
        if (selectedBarber.isVisible === false && newBarberId !== currentApp.barberId) {
          return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.unavailableProfessional });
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
        if (hasScheduleOrTermsPatch && selectedService.isActive === false) {
          return res.status(400).json({ message: "Serviço indisponível para novas marcações." });
        }
        const barberServiceMap = buildBarberServiceMap(await storage.getAllBarberServices(locationId));
        if (!barberCanPerformService(barberServiceMap, newBarberId, selectedService.id)) {
          return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.appointmentServiceUnsupported });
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
        let finalBufferBefore = currentApp.bufferBeforeMinutesSnapshot ?? 0;
        let finalBufferAfter = currentApp.bufferAfterMinutesSnapshot ?? 0;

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
          finalBufferBefore = 0;
          finalBufferAfter = 0;
        } else if (selectedService) {
          const terms = resolveEffectiveServiceTerms(locationId, selectedService);
          if (!terms) {
            return res.status(400).json({ message: "Serviço indisponível nesta localização." });
          }
          if (switchingCatalogueService || !hasAppointmentServiceTermsSnapshot(currentApp)) {
            finalServiceName = terms.name;
            finalServicePrice = terms.priceCents;
            finalDuration = terms.durationMinutes;
            finalBufferBefore = terms.bufferBeforeMinutes;
            finalBufferAfter = terms.bufferAfterMinutes;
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

        if (isMove) {
          finalDuration = getEffectiveAppointmentDurationMinutes(currentApp, serviceDurations);
          finalBufferBefore = currentApp.bufferBeforeMinutesSnapshot ?? 0;
          finalBufferAfter = currentApp.bufferAfterMinutesSnapshot ?? 0;
        }
        if (crossesShopCalendarDay(newStartTime, finalDuration, { before: finalBufferBefore, after: finalBufferAfter })) {
          return res.status(400).json({ message: "A marcação não pode atravessar a meia-noite." });
        }
        const workingPeriods = await getBarberWorkingPeriods(
          newBarberId,
          getShopDateParts(newStartTime).weekday,
          locationId,
          getShopDateParts(newStartTime).dateKey,
        );
        let scheduleError = getScheduleValidationError(newStartTime, finalDuration, workingPeriods, undefined, {
          before: finalBufferBefore,
          after: finalBufferAfter,
        });
        let isOutsideHours = Boolean(scheduleError);

        if (crossesShopCalendarDay(newStartTime, finalDuration, { before: finalBufferBefore, after: finalBufferAfter })) {
          return res.status(400).json({ message: "A marcação não pode atravessar a meia-noite." });
        }

        if (isOutsideHours && (isMove || (!currentApp.manualOutsideHours && allowOutsideHours !== true))) {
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
        if (isMove) updateData.manualOutsideHours = false;
        else if (requestedServiceMode === "custom" || shouldPersistCatalogueTerms) {
          updateData.serviceId = finalServiceId;
          updateData.serviceNameSnapshot = finalServiceName;
          updateData.servicePriceCentsSnapshot = finalServicePrice;
          updateData.durationMinutes = finalDuration;
          updateData.bufferBeforeMinutesSnapshot = finalBufferBefore;
          updateData.bufferAfterMinutesSnapshot = finalBufferAfter;
          updateData.manualOutsideHours = isOutsideHours;
        }

        const dateStr = getShopDateParts(newStartTime).dateKey;
        const existingAppointments = await getAppointmentsForConflictChecks(dateStr, newBarberId);
        const newEndTime = new Date(newStartTime.getTime() + finalDuration * 60000);
        if (hasAppointmentConflict(
          existingAppointments,
          newBarberId,
          newStartTime,
          newEndTime,
          serviceDurations,
          appointmentId,
          activeAppointmentConflictStatuses,
          { before: finalBufferBefore, after: finalBufferAfter },
          effectiveAvailabilityWindows,
        )) {
          return res.status(409).json({ message: AGENDA_PUBLIC_COPY.backend.appointmentConflict });
        }
      }
      if (hasStatusPatch) {
        Object.assign(updateData, getStatusPatch(status));
        if (status === "completed") {
          const paymentError = getCompletedAppointmentPaymentMethodError(requestedPaymentMethod);
          if (paymentError) return res.status(400).json({ message: paymentError });
          const timingError = getAppointmentStatusTimingError(
            { ...currentApp, ...updateData, serviceSegments: multiServiceSegments },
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
      if (status === "completed") {
        if (hasScheduleOrTermsPatch) {
          return res.status(400).json({
            message: "Guarde primeiro as alterações de horário ou serviço e conclua depois a marcação.",
          });
        }
        const [currentExtras, currentInternalCosts, actor] = await Promise.all([
          hasExtrasPatch ? Promise.resolve(previousExtras) : storage.getAppointmentExtras([appointmentId]),
          hasInternalCostsPatch
            ? Promise.resolve(previousInternalCosts)
            : storage.getAppointmentInternalCosts([appointmentId]),
          getAuditActor(req),
        ]);
        const finalExtras = hasExtrasPatch ? extras : currentExtras.map((extra) => ({
          extraId: extra.extraDefinitionId,
          amountCents: extra.amountCentsSnapshot,
          quantity: extra.quantity,
        }));
        const finalInternalCosts = hasInternalCostsPatch ? internalCosts : currentInternalCosts.map((cost) => ({
          internalCostId: cost.internalCostDefinitionId,
          unitCostCents: cost.unitCostCentsSnapshot,
          quantity: cost.quantity,
        }));
        const completed = await storage.completeAppointment({
          appointmentId,
          expectedRevision: currentApp.notificationRevision, expectedEditRevision: currentApp.editRevision,
          paymentMethod: requestedPaymentMethod,
          extras: finalExtras,
          internalCosts: finalInternalCosts,
          auditLog: {
            ...actor,
            locationId,
            action: "appointment.status_changed",
            entityType: "appointment",
            entityId: appointmentId,
            summary: `Estado da marcação alterado: ${currentApp.customerName}`,
            metadata: serializeSafeAuditMetadata({
              previousStatus: currentApp.status,
              newStatus: "completed",
              previousPaymentMethod: currentApp.paymentMethod,
              newPaymentMethod: requestedPaymentMethod,
              commercialExtraCount: finalExtras.length,
              internalCostCount: finalInternalCosts.length,
              appointmentProfessionalIds: multiServiceSegments.length > 0
                ? appointmentProfessionalIds
                : [currentApp.barberId],
            }),
          },
        });
        if (!completed) {
          const latestAppointment = await storage.getAppointment(appointmentId);
          return res.status(409).json({
            message: "A marcação foi alterada entretanto. Atualize a agenda e tente novamente.",
            status: latestAppointment?.status,
          });
        }
        const [responseAppointment] = await appointmentResponses(req, locationId, [completed.appointment]);
        return res.json(responseAppointment);
      }
      const guard: AppointmentWriteGuard = { revision: currentApp.editRevision };
      if (isMove) guard.validate = validateDestination(getEffectiveAppointmentDurationMinutes(currentApp, serviceDurations));
      if (isMove) {
        guard.audit = {
          ...await getAuditActor(req), locationId, action: "appointment.updated",
          entityType: "appointment", entityId: appointmentId, summary: "Marcação movida na agenda",
          metadata: serializeSafeAuditMetadata({
            previousStartTime: currentApp.startTime, newStartTime,
            previousBarberId: currentApp.barberId, newBarberId, previousEditRevision: currentApp.editRevision,
          }),
        };
      }
      const updateResult = await storage.updateAppointmentWithNotification(
        appointmentId,
        updateData,
        appointmentNotificationEventsEnabled,
        hasStatusPatch ? currentApp.status : undefined,
        hasExtrasPatch ? extras : undefined,
        hasInternalCostsPatch ? internalCosts : undefined,
        parsedAvailabilityWindows,
        appointmentRemindersEnabled && (updateData.status ?? currentApp.status) === "booked"
          ? getAppointmentReminderAvailableAt(
              new Date(updateData.startTime ?? currentApp.startTime),
              requestLocationTimeZone(res),
            )
          : null,
        guard,
      );
      const updated = updateResult?.appointment;
      if (!updated) return staleAppointment(res);
      if (!isMove) {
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
        const internalCostsAuditMetadata = hasInternalCostsPatch ? {
          previousInternalCosts: previousInternalCosts.map((cost) => ({
            internalCostDefinitionId: cost.internalCostDefinitionId,
            unitCostCentsSnapshot: cost.unitCostCentsSnapshot,
            quantity: cost.quantity,
          })),
          newInternalCosts: (await storage.getAppointmentInternalCosts([appointmentId])).map((cost) => ({
            internalCostDefinitionId: cost.internalCostDefinitionId,
            unitCostCentsSnapshot: cost.unitCostCentsSnapshot,
            quantity: cost.quantity,
          })),
        } : {};
        await recordAuditLog(req, {
          action: status ? "appointment.status_changed" : "appointment.updated",
          entityType: "appointment",
          entityId: appointmentId,
          locationId: currentApp.locationId,
          summary: status
            ? `Estado da marcação alterado: ${currentApp.customerName}`
            : `Marcação atualizada: ${currentApp.customerName}`,
          metadata: {
            fields: [
              ...Object.keys(updateData),
              ...(hasExtrasPatch ? ["extras"] : []),
              ...(hasInternalCostsPatch ? ["internalCosts"] : []),
              ...(hasAvailabilityWindowsPatch ? ["availabilityWindows"] : []),
            ],
            previousStartTime: currentApp.startTime,
            newStartTime: updated.startTime,
            previousBarberId: currentApp.barberId,
            newBarberId: updated.barberId,
            previousServiceId: currentApp.serviceId,
            newServiceId: updated.serviceId,
            previousStatus: currentApp.status,
            newStatus: updated.status,
            appointmentProfessionalIds: multiServiceSegments.length > 0
              ? appointmentProfessionalIds
              : [updated.barberId],
            ...extrasAuditMetadata,
            ...internalCostsAuditMetadata,
          },
        });
      }

      const responseAppointment = updated
        ? (await appointmentResponses(req, locationId, [updated]))[0]
        : updated;
      res.json(responseAppointment);
    } catch (error) {
      if (sendMultiServiceRescheduleError(res, error)) return;
      if (isAppointmentConflictError(error)) {
        return res.status(409).json({ message: AGENDA_PUBLIC_COPY.backend.appointmentConflict });
      }
      if (sendAppointmentExtrasError(res, error)) return;
      if (sendAppointmentInternalCostsError(res, error)) return;
      if (sendAppointmentAvailabilityWindowsError(res, error)) return;
      if (sendAppointmentLocationIntegrityError(res, error)) return;
      console.error("Update appointment error:", error);
      res.status(500).json({ message: "Erro ao atualizar marcação" });
    }
  });

  app.post("/api/appointments/:id/complete", requireAuth, async (req, res) => {
    try {
      const appointmentId = parsePositiveInteger(req.params.id);
      if (appointmentId === null) return res.status(400).json({ message: "Marcação inválida." });
      const parsed = z.object({
        expectedRevision: z.number().int().min(0),
        expectedEditRevision: z.number().int().min(0),
        paymentMethod: z.enum(appointmentPaymentMethods).refine((value) => value !== "pending", {
          message: "Selecione o meio de pagamento.",
        }),
        extras: z.array(z.object({
          extraId: z.number().int().positive(),
          amountCents: z.number().int().positive().max(1_000_000).optional(),
          quantity: z.number().int().min(1).max(99).optional(),
        })),
        internalCosts: z.array(z.object({
          internalCostId: z.number().int().positive(),
          unitCostCents: z.number().int().min(0).max(1_000_000).optional(),
          quantity: z.number().int().min(1).max(9999).optional(),
        })).optional(),
      }).parse(req.body);
      const current = await storage.getAppointment(appointmentId);
      const locationId = Number(res.locals.locationId);
      if (!current || current.locationId !== locationId) {
        return res.status(404).json({ message: "Marcação não encontrada." });
      }
      if (parsed.internalCosts !== undefined && !canManageInternalCosts(req, locationId)) {
        return res.status(403).json({
          code: "FINANCIAL_FIELDS_FORBIDDEN",
          message: "Não tem permissão para alterar custos internos.",
        });
      }
      if (!enforceCanonicalAnyOwnOrTeamCapability(req, res, [{
        ownCapability: "appointments.change_status_own",
        teamCapability: "appointments.change_status_team",
        ownerProfessionalId: current.barberId,
        locationId,
      }])) return;
      const appSession = getAppSession(req);
      if (authRuntimeMode !== "canonical" && appSession.role === "barber"
        && current.barberId !== Number(appSession.barberId)) {
        return res.status(403).json({ message: "Não autorizado" });
      }
      if (await rejectInvalidAppointmentStatusTransition(req, res, current, "completed")) {
        return;
      }
      const serviceDurations = new Map(
        (await loadLocationServiceCatalogue(locationId, true)).map((service) => [service.id, service.duration]),
      );
      const [actor, currentInternalCosts, serviceSegments] = await Promise.all([
        getAuditActor(req),
        parsed.internalCosts === undefined ? storage.getAppointmentInternalCosts([appointmentId]) : Promise.resolve([]),
        loadAppointmentServiceSegments([appointmentId]),
      ]);
      const timingError = getAppointmentStatusTimingError({ ...current, serviceSegments }, "completed", serviceDurations);
      if (timingError) return res.status(400).json({ message: timingError });
      const preservedInternalCosts = parsed.internalCosts ?? currentInternalCosts.map((cost) => ({
        internalCostId: cost.internalCostDefinitionId,
        unitCostCents: cost.unitCostCentsSnapshot,
        quantity: cost.quantity,
      }));
      const result = await storage.completeAppointment({
        appointmentId,
        expectedRevision: parsed.expectedRevision, expectedEditRevision: parsed.expectedEditRevision,
        paymentMethod: parsed.paymentMethod,
        extras: parsed.extras,
        internalCosts: preservedInternalCosts,
        auditLog: {
          ...actor,
          locationId,
          action: "appointment.completed",
          entityType: "appointment",
          entityId: appointmentId,
          summary: `Marcação concluída: ${current.customerName}`,
          metadata: serializeSafeAuditMetadata({
            previousStatus: current.status,
            newStatus: "completed",
            paymentMethod: parsed.paymentMethod,
            commercialExtraCount: parsed.extras.length,
            internalCostCount: preservedInternalCosts.length,
            appointmentProfessionalIds: serviceSegments.length > 0
              ? Array.from(new Set(serviceSegments.map((segment) => segment.barberId)))
              : [current.barberId],
          }),
        },
      });
      if (!result) {
        const latest = await storage.getAppointment(appointmentId);
        return res.status(409).json({
          message: "A marcação foi alterada entretanto. Atualize a agenda e tente novamente.",
          status: latest?.status,
          notificationRevision: latest?.notificationRevision,
        });
      }
      const [responseAppointment] = await appointmentResponses(req, locationId, [result.appointment]);
      res.json(responseAppointment);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message, field: error.issues[0].path.join(".") });
      }
      if (sendAppointmentExtrasError(res, error)) return;
      if (sendAppointmentInternalCostsError(res, error)) return;
      throw error;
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

      const locationId = Number(res.locals.locationId);
      const statusServiceSegments = await loadAppointmentServiceSegments([appointmentId]);
      const appointmentProfessionalIds = statusServiceSegments.length > 0
        ? Array.from(new Set(statusServiceSegments.map((segment) => segment.barberId)))
        : [currentApp.barberId];
      const requiresBeautyV2AbsenceOwnership = authRuntimeMode === "canonical"
        && runtimeAccessPresetProfile() === "beauty-v2"
        && isBlockedTimeAppointment(currentApp);
      if (requiresBeautyV2AbsenceOwnership) {
        if (!enforceCanonicalOwnOrTeamCapability(req, res, {
          ownCapability: "appointments.block_time_own",
          teamCapability: "appointments.block_time",
          ownerProfessionalId: currentApp.barberId,
          locationId,
        })) return;
      } else if (!enforceCanonicalAnyOwnOrTeamCapability(req, res, [
        {
          ownCapability: "appointments.change_status_own",
          teamCapability: "appointments.change_status_team",
          ownerProfessionalId: currentApp.barberId,
          locationId,
        },
        ...(status === "cancelled" || status === "late_cancelled" ? [{
          ownCapability: "appointments.manage_own" as const,
          teamCapability: "appointments.manage_team" as const,
          ownerProfessionalId: currentApp.barberId,
          locationId,
        }] : []),
      ])) return;

      const appSession = getAppSession(req);
      if (authRuntimeMode !== "canonical"
        && appSession.role === "barber"
        && currentApp.barberId !== Number(appSession.barberId)) {
        return res.status(403).json({ message: "Não autorizado" });
      }
      if (req.body?.expectedEditRevision !== currentApp.editRevision) return staleAppointment(res);
      if (expectedStatus !== undefined && expectedStatus !== currentApp.status) {
        return res.status(409).json({
          message: "A marcação foi alterada entretanto. Atualize a agenda e tente novamente.",
          status: currentApp.status,
        });
      }
      if (await rejectInvalidAppointmentStatusTransition(req, res, currentApp, status)) {
        return;
      }
      const legacyBlock = isLegacyAgendaBlock(currentApp);
      if (legacyBlock && (status !== "cancelled" || currentApp.status !== "booked")) {
        return res.status(400).json({ message: "Um bloqueio antigo apenas pode ser removido da agenda." });
      }
      if (status === "completed" || status === "no_show") {
        const serviceDurations = new Map(
          (await loadLocationServiceCatalogue(currentApp.locationId, true))
            .map((service) => [service.id, service.duration]),
        );
        const serviceSegments = status === "completed" ? await loadAppointmentServiceSegments([appointmentId]) : undefined;
        const timingError = getAppointmentStatusTimingError({ ...currentApp, serviceSegments }, status, serviceDurations);
        if (timingError) {
          return res.status(400).json({ message: timingError });
        }
      }

      if (status === "completed") {
        const [existingExtras, existingInternalCosts, actor] = await Promise.all([
          storage.getAppointmentExtras([appointmentId]),
          storage.getAppointmentInternalCosts([appointmentId]),
          getAuditActor(req),
        ]);
        const completed = await storage.completeAppointment({
          appointmentId,
          expectedRevision: currentApp.notificationRevision, expectedEditRevision: currentApp.editRevision,
          paymentMethod,
          extras: existingExtras.map((extra) => ({
            extraId: extra.extraDefinitionId,
            amountCents: extra.amountCentsSnapshot,
            quantity: extra.quantity,
          })),
          internalCosts: existingInternalCosts.map((cost) => ({
            internalCostId: cost.internalCostDefinitionId,
            unitCostCents: cost.unitCostCentsSnapshot,
            quantity: cost.quantity,
          })),
          auditLog: {
            ...actor,
            locationId,
            action: "appointment.status_changed",
            entityType: "appointment",
            entityId: appointmentId,
            summary: `Marcação concluída: ${currentApp.customerName}`,
            metadata: serializeSafeAuditMetadata({
              previousStatus: currentApp.status,
              newStatus: status,
              previousPaymentMethod: currentApp.paymentMethod,
              newPaymentMethod: paymentMethod,
              commercialExtraCount: existingExtras.length,
              internalCostCount: existingInternalCosts.length,
              appointmentProfessionalIds,
            }),
          },
        });
        if (!completed) {
          const latestAppointment = await storage.getAppointment(appointmentId);
          return res.status(409).json({
            message: "A marcação foi alterada entretanto. Atualize a agenda e tente novamente.",
            status: latestAppointment?.status,
          });
        }
        const [responseAppointment] = await appointmentResponses(req, locationId, [completed.appointment]);
        return res.json(responseAppointment);
      }

      const isCancellation = status === "cancelled" || status === "late_cancelled";
      const cancellationResult = appointmentNotificationEventsEnabled && isCancellation && !legacyBlock
        ? await storage.cancelAppointment(appointmentId, "booked", status, { revision: currentApp.editRevision })
        : null;
      const updated = cancellationResult?.appointment || (
        !appointmentNotificationEventsEnabled || !isCancellation || legacyBlock
          ? await storage.updateAppointmentStatusIfCurrent(
              appointmentId,
              currentApp.status,
              status,
              paymentMethod, { revision: currentApp.editRevision },
            )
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
        locationId,
        summary: `Estado da marcação alterado: ${currentApp.customerName}`,
        metadata: {
          previousStatus: currentApp.status,
          newStatus: status,
          previousPaymentMethod: currentApp.paymentMethod,
          newPaymentMethod: paymentMethod,
          appointmentProfessionalIds,
        },
      });
      const [responseAppointment] = await appointmentResponses(req, locationId, [updated]);
      res.json(responseAppointment);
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

    const [barber, service, location, appointmentExtras, serviceSegments] = await Promise.all([
      storage.getBarber(appointment.barberId, { avatarReferences: true }),
      appointment.serviceId ? storage.getService(appointment.serviceId) : Promise.resolve(undefined),
      getLocation(appointment.locationId, true),
      storage.getAppointmentExtras([appointment.id]),
      loadAppointmentServiceSegments([appointment.id]),
    ]);
    const [multiServiceRescheduleSupported, segmentProfessionals] = await Promise.all([
      serviceSegments.length > 0
        ? canRescheduleMultiServiceAppointmentWithPool(pool, {
            appointmentId: appointment.id,
            locationId: appointment.locationId,
          }, {
            masterEnabled: beautyV2MasterEnabled,
            businessVertical: resolvedBusinessConfig.vertical,
          })
        : Promise.resolve(false),
      Promise.all(Array.from(new Set(serviceSegments.map((segment) => segment.barberId)))
        .map(async (professionalId) => [professionalId, (await storage.getBarber(professionalId, { avatarReferences: true }))?.name || "Profissional"] as const)),
    ]);
    const segmentProfessionalNames = new Map(segmentProfessionals);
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
      bufferBeforeMinutes: appointment.bufferBeforeMinutesSnapshot,
      bufferAfterMinutes: appointment.bufferAfterMinutesSnapshot,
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
        quantity: extra.quantity,
        position: extra.position,
      })),
      totalPrice: price + sumAppointmentExtras(appointmentExtras),
      manualOutsideHours: appointment.manualOutsideHours,
      editRevision: appointment.editRevision,
      rescheduleRevision: appointment.rescheduleRevision,
      requiresAssistedReschedule: appointment.manualOutsideHours
        || (serviceSegments.length > 0 && !multiServiceRescheduleSupported),
      supportsMultiServiceReschedule: serviceSegments.length > 0 && multiServiceRescheduleSupported,
      serviceSegments: serviceSegments.map((segment) => ({
        ...segment,
        barberName: segmentProfessionalNames.get(segment.barberId) || "Profissional",
      })),
    });
  });

  app.post("/api/appointments/reschedule/:token/availability", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const appointment = await storage.getAppointmentByToken(req.params.token);
    if (!appointment) {
      return res.status(404).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.notFound });
    }
    if (!applyPublicRequestRateLimit(
      req,
      res,
      publicAppointmentAvailabilityRateLimiter,
      "multi-service-reschedule-availability",
      appointment.locationId,
    )) return;
    try {
      const input = z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        expectedRevision: z.number().int().min(0),
      }).parse(req.body);
      if (appointment.status !== "booked" || appointment.manualOutsideHours) {
        return res.status(409).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.unavailable });
      }
      if (new Date(appointment.startTime) <= new Date()) {
        return res.status(410).json({
          code: "MULTI_SERVICE_RESCHEDULE_TOKEN_EXPIRED",
          message: "A ligação de reagendamento já não está disponível.",
        });
      }
      const location = await getLocation(appointment.locationId);
      if (!location) {
        return res.status(409).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.locationUnavailable });
      }
      const window = currentPublicBookingWindow();
      const [year, month, day] = input.date.split("-").map(Number);
      const requestedDate = calendarDateTimeToInstant({
        year,
        month,
        day,
        hour: 12,
        minute: 0,
        second: 0,
      }, location.timezone || SHOP_TIME_ZONE);
      if (PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED
        && !isDateWithinPublicBookingWindow(requestedDate, window, location.timezone || SHOP_TIME_ZONE)) {
        return sendPublicBookingWindowClosed(res);
      }
      return res.json(await previewMultiServiceRescheduleAvailabilityWithPool(pool, {
        appointmentId: appointment.id,
        locationId: appointment.locationId,
        expectedRevision: input.expectedRevision,
        date: input.date,
        slotIntervalMinutes: bookingSlotIntervalMinutes,
      }, {
        masterEnabled: beautyV2MasterEnabled,
        businessVertical: resolvedBusinessConfig.vertical,
      }));
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Escolha uma data válida." });
      }
      if (sendMultiServiceRescheduleError(res, error)) return;
      throw error;
    }
  });

  app.post("/api/appointments/reschedule/:token", async (req, res) => {
    try {
      const appointment = await storage.getAppointmentByToken(req.params.token);
      if (!appointment) {
        return res.status(404).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.notFound });
      }

      if (appointment.status !== "booked") {
        return res.status(409).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.unavailable });
      }
      if (req.body?.expectedEditRevision !== appointment.editRevision) return staleAppointment(res);
      const multiServiceSegments = await loadAppointmentServiceSegments([appointment.id]);
      if (appointment.manualOutsideHours) {
        return res.status(409).json({
          code: "MANUAL_OUTSIDE_HOURS_RESCHEDULE_UNAVAILABLE",
          message: PUBLIC_CYCLE_COPY.reschedule.backend.assistedContact,
        });
      }
      const location = await getLocation(appointment.locationId);
      if (!location || !await isBarberAssignedToLocation(appointment.barberId, appointment.locationId)) {
        return res.status(409).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.locationUnavailable });
      }

      const startTime = new Date(req.body?.startTime);
      if (Number.isNaN(startTime.getTime())) {
        return res.status(400).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.invalidDate });
      }
      const startTimeChanged = startTime.getTime() !== new Date(appointment.startTime).getTime();
      if (startTimeChanged) {
        const slotValidationError = getBookingSlotValidationError(startTime, location.timezone || SHOP_TIME_ZONE);
        if (slotValidationError) {
          return res.status(400).json({ message: slotValidationError, field: "startTime" });
        }
      }
      if (isBeforeNow(startTime)) {
        return res.status(400).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.futureDate });
      }
      if (PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED && !isDateWithinPublicBookingWindow(
        startTime,
        currentPublicBookingWindow(),
        location.timezone || SHOP_TIME_ZONE,
      )) {
        return sendPublicBookingWindowClosed(res);
      }

      if (multiServiceSegments.length > 0) {
        const segmentStarts = separatedServiceStartsSchema.optional().safeParse(req.body?.segmentStarts);
        if (!segmentStarts.success) return res.status(400).json({ message: "Horários dos serviços inválidos." });
        const expectedRevision = Number(req.body?.expectedRevision);
        if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
          return res.status(400).json({
            code: "MULTI_SERVICE_RESCHEDULE_REVISION_REQUIRED",
            message: "Atualize a página antes de confirmar o reagendamento.",
          });
        }
        const result = await rescheduleMultiServiceAppointmentWithPool(pool, {
          appointmentId: appointment.id,
          locationId: appointment.locationId,
          expectedRevision, expectedEditRevision: appointment.editRevision,
          startTime,
          segmentStarts: segmentStarts.data,
          requireFutureCurrentStart: true,
          reminderAvailableAt: appointmentRemindersEnabled
            ? getAppointmentReminderAvailableAt(startTime, location.timezone || SHOP_TIME_ZONE)
            : null,
          actor: { actorType: "client", actorName: "Cliente" },
        }, {
          masterEnabled: beautyV2MasterEnabled,
          businessVertical: resolvedBusinessConfig.vertical,
          appointmentNotificationsEnabled: appointmentNotificationEventsEnabled,
        });
        const updated = await storage.getAppointment(appointment.id);
        if (!updated) {
          return res.status(409).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.unavailable });
        }
        const updatedWithExtras = toOperationalAppointment((await attachCommercialAppointmentExtras([updated]))[0]);
        return res.json({
          ...updatedWithExtras,
          serviceSegments: result.segments,
          notificationEventId: result.notificationEventId ?? undefined,
          reused: result.reused,
        });
      }

      if (+startTime === +new Date(appointment.startTime)) {
        return res.status(400).json({ message: "Escolha um horário diferente do atual." });
      }
      const services = await loadLocationServiceCatalogue(appointment.locationId, true);
      const serviceDurations = new Map(services.map((service) => [service.id, service.duration]));
      const duration = getEffectiveAppointmentDurationMinutes(appointment, serviceDurations);
      if (appointment.serviceId) {
        const selectedService = services.find((service) => service.id === appointment.serviceId);
        if (!selectedService || selectedService.isActive === false) {
          return res.status(400).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.serviceUnavailable });
        }
        const barberServiceMap = buildBarberServiceMap(await storage.getAllBarberServices(appointment.locationId));
        if (!barberCanPerformService(barberServiceMap, appointment.barberId, appointment.serviceId)) {
          return res.status(400).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.professionalUnavailable });
        }
      }

      const workingPeriods = await getBarberWorkingPeriods(appointment.barberId, getShopDateParts(startTime).weekday, appointment.locationId, getShopDateParts(startTime).dateKey);
      const scheduleError = getScheduleValidationError(
        startTime,
        duration,
        workingPeriods,
        PUBLIC_CYCLE_COPY.reschedule.backend,
        {
          before: appointment.bufferBeforeMinutesSnapshot,
          after: appointment.bufferAfterMinutesSnapshot,
        },
      );
      if (scheduleError) {
        return res.status(400).json({ message: scheduleError });
      }

      const dateStr = getShopDateParts(startTime).dateKey;
      const currentAvailabilityWindows = resolvedBusinessConfig.features.appointmentAvailabilityWindows
        ? await storage.getAppointmentAvailabilityWindows([appointment.id])
        : [];
      const availabilityWindowShift = startTime.getTime() - new Date(appointment.startTime).getTime();
      const shiftedAvailabilityWindows = currentAvailabilityWindows.map((window) => ({
        startTime: new Date(new Date(window.startTime).getTime() + availabilityWindowShift),
        endTime: new Date(new Date(window.endTime).getTime() + availabilityWindowShift),
      }));
      const existingAppointments = await getAppointmentsForConflictChecks(dateStr, appointment.barberId);
      const endTime = new Date(startTime.getTime() + duration * 60000);
      if (
        hasAppointmentConflict(
          existingAppointments,
          appointment.barberId,
          startTime,
          endTime,
          serviceDurations,
          appointment.id,
          activeAppointmentConflictStatuses,
          {
            before: appointment.bufferBeforeMinutesSnapshot,
            after: appointment.bufferAfterMinutesSnapshot,
          },
          shiftedAvailabilityWindows,
        )
      ) {
        return res.status(409).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.slotReserved });
      }

      const guard = { revision: appointment.editRevision, validate: validateDestination(duration) };
      const result = appointmentNotificationEventsEnabled
        ? await storage.rescheduleAppointment(
            appointment.id,
            appointment.rescheduleRevision,
            startTime,
            appointmentRemindersEnabled
              ? getAppointmentReminderAvailableAt(startTime, location.timezone || SHOP_TIME_ZONE)
              : null, guard,
          )
        : null;
      const updated = appointmentNotificationEventsEnabled
        ? result?.appointment
        : await storage.updateAppointment(appointment.id, { startTime }, "booked", undefined, guard);
      if (!updated) {
        return res.status(409).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.unavailable });
      }

      const updatedWithWindows = (await attachAppointmentAvailabilityWindows([updated]))[0];
      res.json({
        ...updatedWithWindows,
        ...(result ? { notificationEventId: result.notificationEvent.id } : {}),
      });
    } catch (error) {
      if (sendMultiServiceRescheduleError(res, error)) return;
      if (isAppointmentConflictError(error)) {
        return res.status(409).json({ message: PUBLIC_CYCLE_COPY.reschedule.backend.slotReserved });
      }
      if (sendAppointmentLocationIntegrityError(res, error)) return;
      throw error;
    }
  });

  app.post('/api/appointments/cancel/:token', async (req, res) => {
    const appointment = await storage.getAppointmentByToken(req.params.token);
    if (!appointment) {
      return res.status(404).json({ message: PUBLIC_CYCLE_COPY.cancellation.backend.notFound });
    }
    
    if (appointment.status === "cancelled" || appointment.status === "late_cancelled") {
      return res.json({
        message: PUBLIC_CYCLE_COPY.cancellation.backend.alreadyCancelled,
        status: appointment.status,
        alreadyCancelled: true,
        notificationChannel: "none" satisfies NotificationChannel,
        notificationSent: false,
      });
    }

    if (appointment.status !== 'booked') {
      return res.status(409).json({ message: PUBLIC_CYCLE_COPY.cancellation.backend.unavailable });
    }

    if (req.body?.expectedEditRevision !== appointment.editRevision) return staleAppointment(res);
    const lateCancellation = isLateCancellation(appointment.startTime);
    const status = lateCancellation ? "late_cancelled" : "cancelled";
    const cancellationResult = appointmentNotificationEventsEnabled
      ? await storage.cancelAppointment(appointment.id, "booked", status, { revision: appointment.editRevision })
      : null;
    const cancelledAppointment = appointmentNotificationEventsEnabled
      ? cancellationResult?.appointment
      : await storage.updateAppointmentStatusIfCurrent(appointment.id, "booked", status, undefined, { revision: appointment.editRevision });
    if (!cancelledAppointment) {
      const latestAppointment = await storage.getAppointment(appointment.id);
      if (latestAppointment?.status === "cancelled" || latestAppointment?.status === "late_cancelled") {
        return res.json({
          message: PUBLIC_CYCLE_COPY.cancellation.backend.alreadyCancelled,
          status: latestAppointment.status,
          alreadyCancelled: true,
          notificationChannel: "none" satisfies NotificationChannel,
          notificationSent: false,
        });
      }
      return res.status(409).json({ message: PUBLIC_CYCLE_COPY.cancellation.backend.unavailable });
    }

    if (!appointmentNotificationEventsEnabled) runNotificationJob("Booking cancellation", async () => {
      const [barber, service] = await Promise.all([
        storage.getBarber(appointment.barberId, { avatarReferences: true }),
        appointment.serviceId ? storage.getService(appointment.serviceId) : Promise.resolve(undefined),
      ]);

      return sendBookingCancelledNotification({
        appointmentId: appointment.id,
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
        ? formatBusinessCopy(PUBLIC_CYCLE_COPY.cancellation.backend.lateSuccess, {
            hours: CANCELLATION_POLICY_HOURS,
          })
        : PUBLIC_CYCLE_COPY.cancellation.backend.success,
      status,
      lateCancellation,
      policyHours: CANCELLATION_POLICY_HOURS,
      ...(cancellationResult ? { notificationEventId: cancellationResult.notificationEvent.id } : {}),
    });
  });

  app.get("/api/admin/dashboard", requireAuth, async (req, res) => {
    const locationId = Number(res.locals.locationId);
    const appSession = getAppSession(req);
    const canonicalContext = getCanonicalRequestAuthContext(req);
    if (authRuntimeMode === "canonical") {
      if (!enforceCanonicalAnyCapability(
        req,
        res,
        ["finance.view_own", "finance.view_team"],
        locationId,
      )) return;
    } else if (appSession.role !== "admin" || !appSession.adminId) {
      return res.status(401).json({ message: "Não autorizado" });
    }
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
      return res.status(400).json({ message: AGENDA_PUBLIC_COPY.backend.invalidProfessional });
    }
    const canonicalCanViewTeam = Boolean(canonicalContext && hasCanonicalCapability(
      canonicalContext,
      "finance.view_team",
      locationId,
    ));
    if (authRuntimeMode === "canonical" && requestedBarberId !== undefined
      && !canonicalCanViewTeam && requestedBarberId !== canonicalContext?.professionalId) {
      return res.status(403).json({ message: "Não autorizado" });
    }
    const barberId = authRuntimeMode === "canonical"
      ? canonicalCanViewTeam
        ? requestedBarberId ?? undefined
        : canonicalContext!.professionalId ?? undefined
      : appSession.role === "barber"
        ? Number(appSession.barberId)
        : requestedBarberId ?? undefined;
    if (authRuntimeMode === "canonical" && !canonicalCanViewTeam && !barberId) {
      return res.status(403).json({ message: "Não autorizado" });
    }

    const includesBusinessExpenses = resolvedBusinessConfig.vertical === "beauty" && barberId === undefined;
    const location = await getLocation(locationId, true);
    const [allAppointments, rawBarbers, allServices, locationBarberIds, businessExpenses] = await Promise.all([
      storage.getAppointments(barberId, undefined, locationId),
      storage.getBarbers({ avatarReferences: true }),
      loadLocationServiceCatalogue(locationId, true),
      getBarberIdsForLocation(locationId, true),
      includesBusinessExpenses
        ? storage.getBusinessExpenses({
            startDate: startDateKey,
            endDate: endDateKey,
            locationId,
            timeZone: location?.timezone,
          })
        : Promise.resolve([]),
    ]);
    const allowedBarbers = locationBarberIds === undefined ? null : new Set(locationBarberIds);
    const allBarbers = rawBarbers.filter((barber) => !allowedBarbers || allowedBarbers.has(barber.id));

    const visibleBarbers = (authRuntimeMode === "canonical" ? !canonicalCanViewTeam : appSession.role === "barber")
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
    const completedAnalytics = summarizeCompletedServicesAnalytics(
      rangeAppointments,
      dashboardFinancials,
    );
    const revenueCents = dashboardFinancials.realizedAmountCents;
    const projectedRevenueCents = dashboardFinancials.projectedAmountCents;
    const businessExpensesCents = businessExpenses.reduce(
      (total, expense) => total + expense.amountCents,
      0,
    );
    const establishmentResultCents = includesBusinessExpenses
      ? revenueCents - dashboardFinancials.barberAmountCents - businessExpensesCents
      : null;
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
    const canViewDashboardCustomers = authRuntimeMode !== "canonical"
      || Boolean(canonicalContext && (
        hasCanonicalCapability(canonicalContext, "customers.view_team", locationId)
        || (barberId && hasCanonicalOwnCapability(
          canonicalContext,
          "customers.view_own",
          barberId,
          locationId,
        ))
      ));
    const visibleInactiveCustomers = canViewDashboardCustomers ? inactiveCustomers : [];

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
        nominalCompletedCents: completedAnalytics.nominalRevenueCents,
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
        businessExpensesIncluded: includesBusinessExpenses,
        businessExpensesCents,
        establishmentResultCents,
        nominalServiceRevenueCents: completedAnalytics.serviceRevenueCents,
        nominalExtrasRevenueCents: completedAnalytics.extrasRevenueCents,
        directCostCents: completedAnalytics.directCostCents,
        directMarginCents: completedAnalytics.directMarginCents,
        averageTicketCents: completedAppointments.length ? Math.round(revenueCents / completedAppointments.length) : 0,
        completionRate: rangeAppointments.length ? Math.round((completedAppointments.length / rangeAppointments.length) * 100) : 0,
        noShowRate: completedOrMissed ? Math.round((riskCount / completedOrMissed) * 100) : 0,
        upcomingWeek: businessAppointments.filter((appointment) => {
          const date = new Date(appointment.startTime);
          return appointment.status === "booked" && date >= now && date <= addCalendarDays(now, 7);
        }).length,
        inactiveCustomers: visibleInactiveCustomers.length,
        busiestHour: busiestHour ? busiestHour[0] : null,
      },
      daily: Array.from(dailyMap.values()),
      barbers: Array.from(barberMap.values()).sort((a, b) => b.revenueCents - a.revenueCents),
      services: Array.from(serviceMap.values()).sort((a, b) => b.count - a.count).slice(0, 6),
      inactiveCustomers: visibleInactiveCustomers,
    });
  });

  // === BLACKLIST ===
  app.get("/api/admin/blacklist", requireCustomerBlock, async (_req, res) => {
    const list = await storage.getBlacklist(Number(res.locals.locationId));
    res.json(list);
  });

  app.post("/api/admin/blacklist", requireCustomerBlock, async (req, res) => {
    try {
      const input = blacklistInputSchema.parse(req.body);
      const locationId = Number(res.locals.locationId);
      await withBlacklistMutationLock(async () => {
        const existingEntry = (await storage.getBlacklist(locationId)).find((entry) =>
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

        const futureAppointments = await getFutureBookedCustomerAppointments(
          locationId,
          input.phone,
          input.email || undefined,
        );

        if (futureAppointments.length > 0 && input.cancelFutureAppointments === undefined) {
          return res.status(409).json({
            code: "CUSTOMER_HAS_FUTURE_APPOINTMENTS",
            message: "Este cliente tem marcações futuras.",
            futureAppointments: await getBlacklistAppointmentSummaries(futureAppointments),
          });
        }

        if (input.cancelFutureAppointments && (input.expectedAppointments?.length !== futureAppointments.length ||
          futureAppointments.some(row => !input.expectedAppointments?.some(item =>
            item.id === row.id && item.editRevision === row.editRevision)))) return staleAppointment(res);
        const entry = await storage.addToBlacklist({
          locationId,
          phone: input.phone,
          email: input.email || null,
          reason: input.reason || undefined,
        });
        const cancelledAppointments: Appointment[] = [];

        if (input.cancelFutureAppointments === true && futureAppointments.length > 0) {
          for (const appointment of futureAppointments) {
            const cancellationResult = appointmentNotificationEventsEnabled
              ? await storage.cancelAppointment(appointment.id, "booked", "cancelled", { revision: appointment.editRevision })
              : null;
            const updated = cancellationResult?.appointment || (!appointmentNotificationEventsEnabled
              ? await storage.updateAppointment(appointment.id, {
                ...getStatusPatch("cancelled"),
                notificationRevision: appointment.notificationRevision + 1,
              }, "booked", undefined, { revision: appointment.editRevision })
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
    const locationId = Number(res.locals.locationId);
    const entry = (await storage.getBlacklist(locationId)).find((item) => item.id === entryId);
    if (!entry) {
      return res.status(404).json({ message: "Cliente não encontrado na lista de bloqueio." });
    }
    await storage.removeFromBlacklist(entryId, locationId);
    await recordAuditLog(req, {
      action: "customer.unblocked",
      entityType: "blacklist",
      entityId: entryId,
      summary: `Cliente desbloqueado: ${entry?.phone || entryId}`,
      metadata: { email: entry?.email || null },
    });
    res.json({ message: "Removido da lista de bloqueio" });
  };

  app.post("/api/admin/blacklist/:id", requireCustomerBlock, removeBlacklistEntry);
  app.delete("/api/admin/blacklist/:id", requireCustomerBlock, removeBlacklistEntry);

  const canAccessCustomer = async (
    req: Request,
    phone: string,
    email?: string,
    customerNameKey?: string,
    locationId?: number,
    accessKind: "view" | "notes" = "view",
  ) => {
    if (authRuntimeMode === "canonical") {
      const context = getCanonicalRequestAuthContext(req);
      if (!context || locationId === undefined) return false;
      const teamCapability = accessKind === "notes" ? "customers.notes_team" : "customers.view_team";
      const ownCapability = accessKind === "notes" ? "customers.notes_own" : "customers.view_own";
      if (hasCanonicalCapability(context, teamCapability, locationId)) return true;
      if (!context.professionalId || !hasCanonicalOwnCapability(
        context,
        ownCapability,
        context.professionalId,
        locationId,
      )) return false;
      const professionalAppointments = await storage.getAppointmentsForContact(phone, email ?? "", context.professionalId, locationId);
      return professionalAppointments.some((appointment) =>
        customerIdentityMatches(appointment, phone, email, customerNameKey),
      );
    }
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
    const locationId = Number(res.locals.locationId);
    const canonicalContext = getCanonicalRequestAuthContext(req);
    if (!enforceCanonicalAnyCapability(
      req,
      res,
      ["customers.view_own", "customers.view_team"],
      locationId,
    )) return;
    const canonicalCanViewTeam = Boolean(canonicalContext && hasCanonicalCapability(
      canonicalContext,
      "customers.view_team",
      locationId,
    ));
    const barberId = authRuntimeMode === "canonical"
      ? canonicalCanViewTeam ? undefined : canonicalContext?.professionalId ?? undefined
      : appSession.role === "barber" ? Number(appSession.barberId) : undefined;
    if (authRuntimeMode === "canonical" && !canonicalCanViewTeam && !barberId) {
      return res.status(403).json({ message: "Não autorizado" });
    }
    const locationBarberIds = await getBarberIdsForLocation(locationId, true);
    const allowedBarbers = locationBarberIds === undefined ? null : new Set(locationBarberIds);
    const [allBarbers, allServices, requestedAppointment] = await Promise.all([
      storage.getBarbers({ avatarReferences: true }),
      loadLocationServiceCatalogue(locationId, true),
      options.appointmentId === undefined
        ? Promise.resolve(undefined)
        : storage.getAppointment(options.appointmentId),
    ]);
    if (options.appointmentId !== undefined
      && (!requestedAppointment || requestedAppointment.locationId !== locationId)) {
      return res.status(404).json({ message: "Marcação não encontrada." });
    }
    if (requestedAppointment && authRuntimeMode === "canonical"
      && !enforceCanonicalOwnOrTeamCapability(req, res, {
        ownCapability: "customers.view_own",
        teamCapability: "customers.view_team",
        ownerProfessionalId: requestedAppointment.barberId,
        locationId,
      })) return;
    const anchorAppointment = requestedAppointment;
    if (options.appointmentId !== undefined && !anchorAppointment) {
      return res.status(403).json({ message: "Não autorizado" });
    }

    const phone = normalizePhone(options.phone || anchorAppointment?.customerPhone);
    const email = (options.email || anchorAppointment?.customerEmail || "").trim().toLowerCase();
    const requestedCustomerName = (options.customerName || anchorAppointment?.customerName || "").trim();
    const customerNameKey = normalizeCustomerName(requestedCustomerName);
    if (!phone && !email && !anchorAppointment) {
      return res.status(400).json({ message: "Indique um telemóvel ou email." });
    }
    const locationBarbers = allBarbers.filter((barber) => !allowedBarbers || allowedBarbers.has(barber.id));
    const locationServiceNames = new Map(allServices.map((service) => [service.id, service.name]));
    const locationServicePrices = new Map(allServices.map((service) => [service.id, service.price]));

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

      return toOperationalAppointment({
        ...appointment,
        barberName: barber?.name || "Desconhecido",
        serviceName: resolveAppointmentServiceName(appointment, locationServiceNames),
        servicePrice,
        extras: extras.map(commercialAppointmentExtra),
        totalPrice: servicePrice + sumAppointmentExtras(extras),
      });
    });
    const metrics = summarizeCustomerAppointments(matchingAppointments);
    let customerNote;
    if ((phone || email) && (
      authRuntimeMode === "canonical"
        ? await canAccessCustomer(req, phone, email, customerNameKey, locationId, "notes")
        : appSession.role === "admin" || matchingAppointments.length > 0
    )) {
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

  async function scopedNotificationOperation(req: Request, res: Response, write: boolean) {
    const id = parsePositiveInteger(req.params.id);
    const locationId = Number(res.locals.locationId);
    const appointment = id ? await storage.getAppointment(id) : undefined;
    if (!appointment || appointment.locationId !== locationId) {
      res.sendStatus(404);
      return;
    }
    if (authRuntimeMode !== "canonical") {
      res.sendStatus(403);
      return;
    }
    if (!enforceCanonicalOwnOrTeamCapability(req, res, {
      ownCapability: write ? "appointments.manage_own" : "customers.view_own",
      teamCapability: write ? "appointments.manage_team" : "customers.view_team",
      ownerProfessionalId: appointment.barberId, locationId,
    })) return;
    if (write && !enforceCanonicalOwnOrTeamCapability(req, res, {
      ownCapability: "customers.view_own", teamCapability: "customers.view_team",
      ownerProfessionalId: appointment.barberId, locationId,
    })) return;
    return appointment;
  }

  app.get(notificationOperationsRoute, requireAuth, async (req, res) => {
    const appointment = await scopedNotificationOperation(req, res, false);
    if (!appointment) return;
    const policy = beautyNotificationSimulation?.policy ?? getNotificationPreferencePolicy();
    const [events, preference] = await Promise.all([readNotificationTimeline(pool, appointment), notificationPreference(pool, appointment, policy)]);
    res.setHeader("Cache-Control", "no-store");
    return res.json({ events, preference });
  });

  app.put(notificationPreferenceRoute, requireAuth, async (req, res) => {
    const appointment = await scopedNotificationOperation(req, res, true);
    if (!appointment) return;
    const input = notificationPreferenceInput.safeParse(req.body);
    if (!req.is("application/json") || !input.success) return res.sendStatus(400);
    const policy = beautyNotificationSimulation?.policy ?? getNotificationPreferencePolicy();
    const actor = getCanonicalRequestAuthContext(req)?.user;
    if (!policy || !actor || !(await notificationPreference(pool, appointment, policy)).version) return res.sendStatus(409);
    if (!await changeNotificationPreference(pool, appointment, policy, input.data, actor.id)) return res.sendStatus(409);
    return res.sendStatus(204);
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
    if (!enforceCanonicalOwnOrTeamCapability(req, res, {
      ownCapability: "customers.notes_own",
      teamCapability: "customers.notes_team",
      ownerProfessionalId: appointment.barberId,
      locationId,
    })) return;
    if (!(await canAccessCustomer(req, phone, email, customerNameKey, locationId, "notes"))) {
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
    if (!(await canAccessCustomer(
      req,
      phone,
      email,
      customerNameKey,
      Number(res.locals.locationId),
      "notes",
    ))) {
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
  app.get("/api/admin/export/barbers", requireCapabilityAtLocation("reports.export_team", requireAdmin), async (req, res) => {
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
        return {
          id: barberId,
          name: barber?.name || formatBusinessCopy(REPORT_PUBLIC_COPY.professionalNumber, { id: barberId }),
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name, "pt"));

    res.json({ active, historical });
  });

  app.get("/api/admin/export", requireAuth, async (req, res) => {
    const { startDate, endDate, barberId } = req.query;
    const appSession = getAppSession(req);
    const locationId = Number(res.locals.locationId);
    const canonicalContext = getCanonicalRequestAuthContext(req);
    if (!enforceCanonicalAnyCapability(
      req,
      res,
      ["reports.export_own", "reports.export_team"],
      locationId,
    )) return;
    const canonicalCanExportTeam = Boolean(canonicalContext && hasCanonicalCapability(
      canonicalContext,
      "reports.export_team",
      locationId,
    ));
    const isBarberSession = authRuntimeMode === "canonical"
      ? !canonicalCanExportTeam
      : appSession.role === "barber";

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
      return res.status(400).json({ message: REPORT_PUBLIC_COPY.invalidProfessional });
    }
    const ownProfessionalId = authRuntimeMode === "canonical"
      ? canonicalContext?.professionalId
      : appSession.barberId;
    if (isBarberSession && !ownProfessionalId) {
      return res.status(401).json({ message: "Não autorizado" });
    }
    if (authRuntimeMode === "canonical" && isBarberSession
      && (!parsedSelectedBarberId || parsedSelectedBarberId !== ownProfessionalId)) {
      return res.status(403).json({ message: "Não autorizado" });
    }
    if (authRuntimeMode !== "canonical" && isBarberSession
      && parsedSelectedBarberId && parsedSelectedBarberId !== ownProfessionalId) {
      return res.status(403).json({ message: "Não autorizado" });
    }
    const selectedBarberId = isBarberSession
      ? Number(ownProfessionalId)
      : parsedSelectedBarberId ?? undefined;

    try {
      const location = await getLocation(locationId, true);
      const [rawBarbers, effectiveServices, allAppointments, businessExpenses, activeLocationBarberIds] = await Promise.all([
        storage.getBarbers({ avatarReferences: true }),
        loadLocationServiceCatalogue(locationId, true),
        storage.getAppointmentsRange(selectedBarberId, startDateKey, endDateKey, locationId),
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
      const serviceNames = new Map(effectiveServices.map((service) => [service.id, service.name]));
      const servicePrices = new Map(effectiveServices.map((service) => [service.id, service.price]));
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
            message: REPORT_PUBLIC_COPY.inactiveProfessional,
          });
        }
      }

      const reportFinancials = await loadAppointmentsFinancials(storage, rangeAppointments, servicePrices);
      const completedAnalytics = summarizeCompletedServicesAnalytics(
        rangeAppointments,
        reportFinancials,
      );
      const formatExtraAmount = (amountCents: number) =>
        `${(amountCents / 100).toFixed(2).replace(".", ",")} €`;
      const describeExtras = (financial: AppointmentFinancialResult) => {
        const labels = financial.lines
          .filter((line) => line.kind === "extra")
          .map((line) => `${line.nameSnapshot || "Extra"} (${formatExtraAmount(line.amountCents)})`);
        return labels.length > 0 ? labels.join("; ") : null;
      };
      const appointmentsById = new Map(rangeAppointments.map((appointment) => [appointment.id, appointment]));
      const completedServiceAmountCents = completedAnalytics.serviceRevenueCents;
      const completedExtrasAmountCents = completedAnalytics.extrasRevenueCents;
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
      const includesDirectMarginAnalysis = resolvedBusinessConfig.vertical === "beauty";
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
        const barberSummary = barberSummaryMap.get(appointment.barberId)
          || createSummaryRow(barber?.name || REPORT_PUBLIC_COPY.unknownProfessional);
        const serviceSummary = serviceSummaryMap.get(serviceKey) || createSummaryRow(serviceName);
        const dailySummary = dailySummaryMap.get(dateKey);

        addAppointmentToSummary(totalSummary, appointment, financial);
        addAppointmentToSummary(barberSummary, appointment, financial);
        addAppointmentToSummary(serviceSummary, appointment, financial, "service");
        if (dailySummary) addAppointmentToSummary(dailySummary, appointment, financial);

        if (appointment.status === "completed") {
          const compensationSummary = compensationSummaryMap.get(appointment.barberId) || {
            barberName: barber?.name || REPORT_PUBLIC_COPY.unknownProfessional,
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
      workbook.creator = process.env.SHOP_NAME?.trim() || REPORT_PUBLIC_COPY.workbook.defaultEstablishmentName;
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
        const barberName = selectedBarber?.name || REPORT_PUBLIC_COPY.professionalFallback;
        const barberWorkbook = workbook;

        const ownSummarySheet = barberWorkbook.addWorksheet("Resumo");
        ownSummarySheet.mergeCells("A1:B1");
        ownSummarySheet.getCell("A1").value = REPORT_PUBLIC_COPY.workbook.professionalSummaryTitle;
        ownSummarySheet.getCell("A1").font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } };
        ownSummarySheet.getCell("A1").fill = headerFill;
        ownSummarySheet.getRow(1).height = 28;
        ownSummarySheet.addRows([
          ["Período", `${formatCalendarDateKey(startDateKey)} a ${formatCalendarDateKey(endDateKey)}`],
          [REPORT_PUBLIC_COPY.workbook.professionalLabel, barberName],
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

      const workbookEstablishmentResultLabel = resolvedBusinessConfig.vertical === "beauty"
        ? REPORT_PUBLIC_COPY.workbook.establishmentResult
        : "Resultado estimado após despesas";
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
        [workbookEstablishmentResultLabel, centsToEuros(estimatedResultCents)],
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
            workbookEstablishmentResultLabel,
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
          const commissionRate = financial.compensationModel === "commission"
            ? (financial.commissionPercent || 0) / 100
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

      const shopName = process.env.SHOP_NAME?.trim() || REPORT_PUBLIC_COPY.workbook.defaultEstablishmentName;
      const reportPeriod = `${formatCalendarDateKey(startDateKey)} a ${formatCalendarDateKey(endDateKey)}`;
      const reportFilter = selectedBarber?.name
        || (selectedBarberId
          ? formatBusinessCopy(REPORT_PUBLIC_COPY.workbook.professionalNumber, { id: selectedBarberId })
          : REPORT_PUBLIC_COPY.workbook.allProfessionals);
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
        [REPORT_PUBLIC_COPY.workbook.establishmentLabel, shopName],
        ...(MULTI_LOCATION_CONFIG.enabled && location ? [["Localização", location.name] as [string, string]] : []),
        ["Período", reportPeriod],
        [REPORT_PUBLIC_COPY.workbook.professionalLabel, reportFilter],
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
        [REPORT_PUBLIC_COPY.workbook.nominalServiceRevenue, centsToEuros(completedServiceAmountCents)],
        [REPORT_PUBLIC_COPY.workbook.commercialExtrasRevenue, centsToEuros(completedExtrasAmountCents)],
        [REPORT_PUBLIC_COPY.workbook.nominalTotalRevenue, centsToEuros(totalSummary.earnedCents)],
        ...(includesDirectMarginAnalysis ? [
          [REPORT_PUBLIC_COPY.workbook.directCosts, centsToEuros(completedAnalytics.directCostCents)] as [string, number],
          [REPORT_PUBLIC_COPY.workbook.directMargin, centsToEuros(completedAnalytics.directMarginCents)] as [string, number],
        ] : []),
        ["Receita realizada", centsToEuros(totalSummary.realizedCents)],
        ["Receita prevista em agenda", centsToEuros(totalSummary.projectedCents)],
        ["Recebimentos confirmados", centsToEuros(totalSummary.confirmedPaymentCents)],
        ["Recebimentos em dinheiro", centsToEuros(totalSummary.cashCents)],
        ["Recebimentos em multibanco", centsToEuros(totalSummary.cardCents)],
        ["Valor coberto por Vale/Cupão", centsToEuros(totalSummary.voucherCents)],
        ["Pagamentos por confirmar", centsToEuros(totalSummary.pendingPaymentCents)],
        ["Ofertas (valor dos serviços, sem recebimento)", centsToEuros(giftServiceAmountCents)],
        [`Ofertas (valor dos ${REPORT_PUBLIC_COPY.workbook.commercialExtras}, sem recebimento)`, centsToEuros(giftExtrasAmountCents)],
        ["Ofertas (valor total, sem recebimento)", centsToEuros(totalSummary.giftCents)],
        [REPORT_PUBLIC_COPY.workbook.totalForProfessionals, centsToEuros(barberPayoutCents)],
        ["Total atribuído ao estabelecimento", centsToEuros(shopCompensationCents)],
        [REPORT_PUBLIC_COPY.workbook.workspaceRentIncluded, centsToEuros(chairRentIncomeCents)],
        ...(includesShopExpenses ? [
          ["Despesas registadas", centsToEuros(businessExpensesCents)] as [string, number],
          ["Saldo de recebimentos após despesas registadas", centsToEuros(cashBalanceAfterExpensesCents)] as [string, number],
          [workbookEstablishmentResultLabel, centsToEuros(estimatedResultCents)] as [string, number],
        ] : []),
      ];
      financialRows.forEach(([label, value], index) => {
        const row = accountingSummarySheet.getRow(summarySectionRow + index + 1);
        row.getCell(1).value = label;
        row.getCell(2).value = value;
        row.getCell(2).numFmt = currencyFormat;
        row.getCell(2).alignment = { horizontal: "right", vertical: "middle" };
        if ([
          REPORT_PUBLIC_COPY.workbook.nominalTotalRevenue,
          "Receita realizada",
          REPORT_PUBLIC_COPY.workbook.directMargin,
          REPORT_PUBLIC_COPY.workbook.totalForProfessionals,
          "Total atribuído ao estabelecimento",
          workbookEstablishmentResultLabel,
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
        `Os totais financeiros incluem o valor efetivo do serviço e os ${REPORT_PUBLIC_COPY.workbook.commercialExtras}. Os recebimentos confirmados incluem apenas dinheiro e Multibanco; Vale/Cupão, oferta e pagamentos por confirmar aparecem em separado. ${REPORT_PUBLIC_COPY.workbook.directMarginNote}`;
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
      const movementLastColumn = includesDirectMarginAnalysis ? 19 : 17;
      styleReportTitle(movementsSheet, `A1:${includesDirectMarginAnalysis ? "S" : "Q"}1`, "Detalhe dos movimentos");
      movementsSheet.getCell("A3").value = "Período";
      movementsSheet.getCell("B3").value = reportPeriod;
      movementsSheet.getCell("D3").value = REPORT_PUBLIC_COPY.workbook.professionalLabel;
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
          REPORT_PUBLIC_COPY.workbook.professionalLabel,
          "Serviço efetivo",
          "Valor serviço (€)",
          REPORT_PUBLIC_COPY.workbook.commercialExtras,
          "Valor extras (€)",
          "Duração (min)",
          "Valor final (€)",
          "Estado",
          "Método de pagamento",
          "Confirmação do pagamento",
          "Valor recebido (€)",
          "Valor coberto por Vale/Cupão (€)",
          "Valor realizado (€)",
          REPORT_PUBLIC_COPY.workbook.professionalShare,
          REPORT_PUBLIC_COPY.workbook.establishmentShare,
          ...(includesDirectMarginAnalysis ? [
            REPORT_PUBLIC_COPY.workbook.directCosts,
            REPORT_PUBLIC_COPY.workbook.directMargin,
          ] : []),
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
            barbersById.get(appointment.barberId)?.name
              || formatBusinessCopy(REPORT_PUBLIC_COPY.workbook.professionalNumber, { id: appointment.barberId }),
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
            ...(includesDirectMarginAnalysis ? [
              appointment.status === "completed" ? centsToEuros(financial.directCostAmountCents) : null,
              appointment.status === "completed" ? centsToEuros(financial.grossMarginCents) : null,
            ] : []),
          ];
        }),
      });
      const movementNumberFormats: Record<number, string> = {
        1: dateTimeFormat,
        5: currencyFormat,
        7: currencyFormat,
        9: currencyFormat,
        13: currencyFormat,
        14: currencyFormat,
        15: currencyFormat,
        16: currencyFormat,
        17: currencyFormat,
      };
      if (includesDirectMarginAnalysis) {
        movementNumberFormats[18] = currencyFormat;
        movementNumberFormats[19] = currencyFormat;
      }
      styleReportTable(movementsSheet, movementHeaderRow, [
        20, 17, 40, 36, 19, 52, 18, 16, 18, 22, 26, 38, 20, 31, 20, 21, 27,
        ...(includesDirectMarginAnalysis ? [24, 24] : []),
      ], movementNumberFormats);
      if (rangeAppointments.length === 0) {
        const emptyMessageRow = movementHeaderRow + 1;
        movementsSheet.mergeCells(emptyMessageRow, 1, emptyMessageRow, movementLastColumn);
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
        const settlementsSheet = workbook.addWorksheet(REPORT_PUBLIC_COPY.workbook.settlementsSheet, {
          views: [{ showGridLines: false }],
          pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
        });
        styleReportTitle(settlementsSheet, "A1:H1", REPORT_PUBLIC_COPY.workbook.settlementsTitle);
        settlementsSheet.getCell("A3").value = "Período";
        settlementsSheet.getCell("B3").value = reportPeriod;
        settlementsSheet.getCell("D3").value = REPORT_PUBLIC_COPY.workbook.professionalLabel;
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
            REPORT_PUBLIC_COPY.workbook.professionalLabel,
            "Modelo aplicado",
            "Serviços concluídos",
            "Base de acerto (€)",
            REPORT_PUBLIC_COPY.workbook.professionalCommissions,
            REPORT_PUBLIC_COPY.workbook.workspaceRent,
            REPORT_PUBLIC_COPY.workbook.professionalValue,
            REPORT_PUBLIC_COPY.workbook.establishmentValue,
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
  await startupTimings.measure("seedDatabase", seedDatabase);

  return httpServer;
}

const POWERHOUSE_DEMO_NAME = "Powerhouse barbershop";
const POWERHOUSE_DEMO_ADDRESS = "Rua Adelino de Oliveira 85, 4470-025 Maia";
const POWERHOUSE_DEMO_MAP_URL =
  "https://www.google.com/maps/search/?api=1&query=Rua%20Adelino%20de%20Oliveira%2085%2C%204470-025%20Maia";
const POWERHOUSE_DEMO_CATEGORIES = [
  { key: "services", name: "Serviços", sortOrder: 0 },
  { key: "treatments", name: "Tratamentos", sortOrder: 1 },
  { key: "students", name: "Só à quarta-feira · Estudantes", sortOrder: 2 },
] as const;
const POWERHOUSE_DEMO_SERVICES = [
  {
    categoryKey: "services",
    name: "Corte + Barba (Barboterapia)",
    description: "Corte personalizado com ritual completo de barboterapia.",
    price: 2200,
    duration: 60,
  },
  {
    categoryKey: "services",
    name: "Corte",
    description: "Corte masculino personalizado com acabamento cuidado.",
    price: 1500,
    duration: 45,
  },
  {
    categoryKey: "services",
    name: "Corte 1 pente por todo + Barba (Barboterapia)",
    description: "Corte uniforme à máquina com ritual completo de barboterapia.",
    price: 1900,
    duration: 45,
  },
  {
    categoryKey: "services",
    name: "Corte 1 pente por todo",
    description: "Corte uniforme à máquina, prático e preciso.",
    price: 1200,
    duration: 30,
  },
  {
    categoryKey: "services",
    name: "Barba (Barboterapia)",
    description: "Ritual de barboterapia, desenho e acabamento da barba.",
    price: 1200,
    duration: 30,
  },
  {
    categoryKey: "services",
    name: "Design Sobrancelha (pinça, linha)",
    description: "Design e definição de sobrancelha com pinça e linha.",
    price: 1000,
    duration: 20,
  },
  {
    categoryKey: "services",
    name: "Sobrancelhas cera ou navalhado",
    description: "Definição de sobrancelhas com cera ou navalha.",
    price: 400,
    duration: 15,
  },
  {
    categoryKey: "services",
    name: "Corte, barba (barboterapia) e sobrancelhas",
    description: "Experiência completa de corte, barboterapia e sobrancelhas.",
    price: 2600,
    duration: 75,
  },
  {
    categoryKey: "treatments",
    name: "Platinar cabelo curto",
    description: "Tratamento para cabelo curto com acabamento platinado.",
    price: 3500,
    duration: 120,
  },
  {
    categoryKey: "treatments",
    name: "Madeixas/Luzes cabelo curto",
    description: "Madeixas ou luzes em cabelo curto.",
    price: 2500,
    duration: 90,
  },
  {
    categoryKey: "treatments",
    name: "Alisamento",
    description: "Tratamento de alisamento para um acabamento uniforme.",
    price: 1000,
    duration: 45,
  },
  {
    categoryKey: "students",
    name: "Corte estudante",
    description: "Preço especial para estudantes, disponível apenas à quarta-feira.",
    price: 1200,
    duration: 45,
  },
] as const;

const LEGACY_DEMO_SERVICE_NAMES = [
  "Corte de Cabelo (Degradê)",
  "Corte simples",
  "Barba",
  "Corte Degradê + Barba",
  "Corte Simples + Barba",
];

async function ensurePowerhouseDemoCategories() {
  const existingCategories = await storage.getServiceCategories({ includeInactive: true });
  const categoryIds = new Map<(typeof POWERHOUSE_DEMO_CATEGORIES)[number]["key"], number>();

  for (const desired of POWERHOUSE_DEMO_CATEGORIES) {
    const existing = existingCategories.find((category) =>
      category.name.trim().toLocaleLowerCase("pt-PT") === desired.name.toLocaleLowerCase("pt-PT"));
    const category = existing
      ? await storage.updateServiceCategory(existing.id, {
          name: desired.name,
          sortOrder: desired.sortOrder,
          isActive: true,
        })
      : await storage.createServiceCategory({
          name: desired.name,
          sortOrder: desired.sortOrder,
          isActive: true,
        });
    if (!category) throw new Error(`Não foi possível sincronizar a categoria demo: ${desired.name}`);
    categoryIds.set(desired.key, category.id);
  }

  return categoryIds;
}

async function synchronizePowerhouseDemoData() {
  const defaultLocation = await getDefaultLocation();
  if (!defaultLocation) throw new Error("Localização principal indisponível durante a sincronização demo.");

  await updateLocation(defaultLocation.id, {
    name: POWERHOUSE_DEMO_NAME,
    address: POWERHOUSE_DEMO_ADDRESS,
    mapUrl: POWERHOUSE_DEMO_MAP_URL,
    mapEmbedUrl: "",
    timezone: "Europe/Lisbon",
    isActive: true,
  });

  const existingBarbers = await storage.getBarbers({ avatarReferences: true });
  const legacyPrimaryBarber = existingBarbers.find((barber) => barber.name === "Tiago Martins");
  const currentPrimaryBarber = existingBarbers.find((barber) => barber.name === "André");
  const primaryBarber = currentPrimaryBarber
    ? await storage.updateBarber(currentPrimaryBarber.id, {
        specialty: "Corte, barba e estilo masculino",
        bio: "Barbeiro da Powerhouse, focado em precisão, detalhe e atendimento personalizado.",
        avatar: "/images/demo-barbers/tiago-martins.jpg",
        color: "#9F2638",
        isVisible: true,
      })
    : legacyPrimaryBarber
      ? await storage.updateBarber(legacyPrimaryBarber.id, {
          name: "André",
          specialty: "Corte, barba e estilo masculino",
          bio: "Barbeiro da Powerhouse, focado em precisão, detalhe e atendimento personalizado.",
          avatar: "/images/demo-barbers/tiago-martins.jpg",
          color: "#9F2638",
          isVisible: true,
        })
      : await storage.createBarber({
          name: "André",
          specialty: "Corte, barba e estilo masculino",
          bio: "Barbeiro da Powerhouse, focado em precisão, detalhe e atendimento personalizado.",
          avatar: "/images/demo-barbers/tiago-martins.jpg",
          color: "#9F2638",
          isVisible: true,
        });
  if (!primaryBarber) throw new Error("Não foi possível sincronizar o barbeiro principal da demo.");
  await assignBarberToLocation(primaryBarber.id, defaultLocation.id);

  await Promise.all(
    existingBarbers
      .filter((barber) => ["Miguel Rocha", "Luís Carvalho", "Rafael Mendes"].includes(barber.name))
      .map((barber) => storage.updateBarber(barber.id, { isVisible: false })),
  );

  const demoCategoryIds = await ensurePowerhouseDemoCategories();
  const existingServices = await storage.getServices();
  const claimedServiceIds = new Set<number>();
  const desiredServiceIds: number[] = [];
  for (let index = 0; index < POWERHOUSE_DEMO_SERVICES.length; index += 1) {
    const desired = POWERHOUSE_DEMO_SERVICES[index];
    const { categoryKey, ...serviceData } = desired;
    const categoryId = demoCategoryIds.get(categoryKey);
    if (!categoryId) throw new Error(`Categoria demo indisponível: ${categoryKey}`);
    const exact = existingServices.find(
      (service) => service.name === desired.name && !claimedServiceIds.has(service.id),
    );
    const legacy = existingServices.find(
      (service) => service.name === LEGACY_DEMO_SERVICE_NAMES[index] && !claimedServiceIds.has(service.id),
    );
    const synchronized = exact
      ? await storage.updateService(exact.id, { ...serviceData, categoryId, isVisible: true })
      : legacy
        ? await storage.updateService(legacy.id, { ...serviceData, categoryId, isVisible: true })
        : await storage.createService({ ...serviceData, categoryId, isVisible: true });
    if (!synchronized) throw new Error(`Não foi possível sincronizar o serviço demo: ${desired.name}`);
    claimedServiceIds.add(synchronized.id);
    desiredServiceIds.push(synchronized.id);
    await assignServiceToLocation(synchronized.id, defaultLocation.id);
  }

  await Promise.all(
    existingServices
      .filter((service) => LEGACY_DEMO_SERVICE_NAMES.includes(service.name) && !claimedServiceIds.has(service.id))
      .map((service) => removeServiceFromLocation(service.id, defaultLocation.id)),
  );
  await replaceBarberServicesForLocation(primaryBarber.id, desiredServiceIds, defaultLocation.id);
}

async function hasCanonicalUsers() {
  if (authRuntimeMode !== "canonical" || useMemoryStorage) return false;
  const schemaName = databaseSchema || "public";
  const usersTable = `${quoteSqlIdentifier(schemaName)}.${quoteSqlIdentifier("users")}`;
  const result = await pool.query(`SELECT 1 FROM ${usersTable} LIMIT 1`);
  return result.rows.length > 0;
}

async function seedDatabase() {
  const hasLegacyProfessionalData = await startupTimings.measure("seed.hasData", () => storage.hasData());
  const canonicalUsersPresent = hasLegacyProfessionalData
    ? await hasCanonicalUsers()
    : false;

  await runInitialSeedPolicy({
    authRuntimeMode,
    hasLegacyProfessionalData,
    hasCanonicalUsers: canonicalUsersPresent,
    prepareCanonicalInstallation: () => startupTimings.measure(
      "ensureDefaultShopAvailability",
      ensureDefaultShopAvailability,
    ),
    runLegacySeed: () => seedLegacyDatabase(hasLegacyProfessionalData),
  });
}

async function seedLegacyDatabase(hasExistingData: boolean) {
  const isDemoEnvironment = process.env.DEMO_MODE === "true";
  const configuredAdminPassword = (
    isDemoEnvironment ? process.env.DEMO_ADMIN_PASSWORD : process.env.ADMIN_INITIAL_PASSWORD
  )?.trim();
  if (isDemoEnvironment && (!configuredAdminPassword || configuredAdminPassword.length < 4)) {
    throw new Error("DEMO_ADMIN_PASSWORD é obrigatória em modo demo e deve ter pelo menos 4 caracteres.");
  }

  if (hasExistingData) {
    // Check if admin exists, if not create one
    const admin = await startupTimings.measure("seed.admin-read", () => storage.getAdminByUsername("admin"));
    if (!admin) {
      if (!configuredAdminPassword) {
        throw new Error("ADMIN_INITIAL_PASSWORD é obrigatória para criar o administrador inicial.");
      }
      const hashedPassword = await bcrypt.hash(configuredAdminPassword, 10);
      await storage.createAdmin({ username: "admin", password: hashedPassword });
    } else if (isDemoEnvironment && configuredAdminPassword) {
      const matchesConfiguredPassword = await bcrypt.compare(configuredAdminPassword, admin.password);
      if (!matchesConfiguredPassword) {
        await storage.updateAdminPassword(admin.id, await bcrypt.hash(configuredAdminPassword, 10));
        console.log("Demo administrator password synchronized from DEMO_ADMIN_PASSWORD.");
      }
    }
    if (isDemoEnvironment) await startupTimings.measure("seed.demo-sync", synchronizePowerhouseDemoData);
    await startupTimings.measure("ensureDefaultShopAvailability", ensureDefaultShopAvailability);
    return;
  }

  console.log("Seeding database...");
  const defaultLocation = await getDefaultLocation();
  if (!defaultLocation) throw new Error("Localização principal indisponível durante a inicialização.");
  if (isDemoEnvironment) {
    await updateLocation(defaultLocation.id, {
      name: POWERHOUSE_DEMO_NAME,
      address: POWERHOUSE_DEMO_ADDRESS,
      mapUrl: POWERHOUSE_DEMO_MAP_URL,
      mapEmbedUrl: "",
      timezone: "Europe/Lisbon",
      isActive: true,
    });
  }

  const seedBarbers = isDemoEnvironment
    ? [
        {
          name: "André",
          specialty: "Corte, barba e estilo masculino",
          bio: "Barbeiro da Powerhouse, focado em precisão, detalhe e atendimento personalizado.",
          avatar: "/images/demo-barbers/tiago-martins.jpg",
          color: "#9F2638",
        },
      ]
    : [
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

  const serviceSeeds = isDemoEnvironment
    ? POWERHOUSE_DEMO_SERVICES
    : [
        {
          name: "Corte de Cabelo (Degradê)",
          description: "Corte moderno com acabamento preciso e estilo personalizado.",
          price: 1200,
          duration: 60,
        },
        {
          name: "Corte simples",
          description: "Corte clássico e prático para o dia a dia.",
          price: 1000,
          duration: 60,
        },
        {
          name: "Barba",
          description: "Desenho, alinhamento e acabamento profissional da barba.",
          price: 500,
          duration: 30,
        },
        {
          name: "Corte Degradê + Barba",
          description: "Corte degradê com desenho e acabamento profissional da barba.",
          price: 1500,
          duration: 60,
        },
        {
          name: "Corte Simples + Barba",
          description: "Corte simples com desenho e acabamento profissional da barba.",
          price: 1200,
          duration: 60,
        },
      ];
  const seededServices = [];
  const demoCategoryIds = isDemoEnvironment ? await ensurePowerhouseDemoCategories() : null;
  for (const service of serviceSeeds) {
    const categoryKey = "categoryKey" in service ? service.categoryKey : null;
    const categoryId = categoryKey ? demoCategoryIds?.get(categoryKey) : undefined;
    if (categoryKey && !categoryId) throw new Error(`Categoria demo indisponível: ${categoryKey}`);
    const serviceInput = {
      name: service.name,
      description: service.description,
      price: service.price,
      duration: service.duration,
      isVisible: true,
      ...(categoryId ? { categoryId } : {}),
    };
    seededServices.push(await storage.createService(serviceInput));
  }
  for (const service of seededServices) {
    await assignServiceToLocation(service.id, defaultLocation.id);
  }
  const seededServiceIds = seededServices.map((service) => service.id);
  for (const barber of await storage.getBarbers()) {
    await replaceBarberServicesForLocation(barber.id, seededServiceIds, defaultLocation.id);
  }

  if (!configuredAdminPassword) {
    throw new Error("ADMIN_INITIAL_PASSWORD é obrigatória para criar o administrador inicial.");
  }
  const hashedPassword = await bcrypt.hash(configuredAdminPassword, 10);
  await storage.createAdmin({ username: "admin", password: hashedPassword });
  await startupTimings.measure("ensureDefaultShopAvailability", ensureDefaultShopAvailability);

  console.log("Database seeded!");
}
