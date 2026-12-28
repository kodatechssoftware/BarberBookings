import { recordBookingConsent, type BookingConsent } from "./booking-consent";
import { notificationTable } from "./notification-sms-profile";
import { notificationManualContactSql, notificationSuppressedSql } from "./notification-sms-profile";
import { db, pool } from "./db";
import { getSeparatedAppointmentSchedule } from "./separated-appointment-communication";
import { receiptPrecedence, type AppointmentReceiptStatus } from "./appointment-notification-receipts";
import { classifyMetaAppointmentError, persistedDefinitiveMetaErrors } from "./meta-appointment-errors";
import {
  barbers,
  services,
  serviceCategories,
  appointments,
  appointmentAvailabilityWindows,
  appointmentOccupancyPeriods,
  extraDefinitions,
  appointmentExtras,
  extraDefinitionServices,
  internalCostDefinitions,
  appointmentInternalCosts,
  appointmentSeries,
  admins,
  blacklist,
  verificationCodes,
  shopAvailability,
  barberAvailability,
  barberServices,
  barberInvites,
  customerNotes,
  locations,
  barberLocations,
  serviceLocations,
  auditLogs,
  barberCompensationRules,
  businessExpenses,
  whatsappMessages,
  appointmentNotificationEvents,
  appointmentCommunicationFollowups,
  metaWebhookReceipts,
  type Barber,
  type Service,
  type ServiceCategory,
  type ServiceCatalogueItem,
  type Appointment,
  type AppointmentAvailabilityWindow,
  type AppointmentSeries,
  type ExtraDefinition,
  type ExtraDefinitionWithServices,
  type AppointmentExtra,
  type InternalCostDefinition,
  type AppointmentInternalCost,
  type RecurringNotificationSnapshot,
  type AppointmentPaymentMethod,
  type AppointmentStatus,
  type Admin,
  type Blacklist,
  type ShopAvailability,
  type BarberAvailability,
  type BarberService,
  type BarberInvite,
  type CustomerNote,
  type AuditLog,
  type BarberCompensationRule,
  type BusinessExpense,
  type WhatsappMessage,
  type AppointmentNotificationEvent,
  type MetaWebhookReceipt,
  type WhatsappMessageStatus,
  type CreateBarberRequest,
  type CreateServiceRequest,
  type CreateServiceCategoryRequest,
  type CreateExtraDefinitionRequest,
  type UpdateExtraDefinitionRequest,
  type CreateInternalCostDefinitionRequest,
  type UpdateInternalCostDefinitionRequest,
  type CreateAppointmentRequest,
  type CreateAdminRequest,
  type InsertBlacklist,
  type CreateShopAvailabilityRequest,
  type CreateBarberAvailabilityRequest,
  type CreateBarberServiceRequest,
  type CreateBarberInviteRequest,
  type CreateAuditLogRequest,
  type CreateBarberCompensationRuleRequest,
  type CreateBusinessExpenseRequest,
  type CreateWhatsappMessageRequest,
  insertExtraDefinitionSchema,
  updateExtraDefinitionSchema,
  insertInternalCostDefinitionSchema,
  updateInternalCostDefinitionSchema,
} from "@shared/schema";
import { eq, and, or, inArray, gte, gt, lt, lte, isNull, sql, desc, getTableColumns, type SQL } from "drizzle-orm";
import { barberAvatarReference, barberAvatarVersion, INLINE_BARBER_AVATAR_PATTERN } from "./barber-avatars";
import { normalizeEmail } from "@shared/customer-validation";
import { supportedPhonesMatch } from "@shared/phone-countries";
import {
  assignBarberToLocation as assignBarberToLocationRecord,
  getServiceIdsForLocation,
} from "./location-store";
import {
  createAppointmentCompensationSnapshot,
  getCompensationRuleForDate,
} from "./appointment-finance";
import {
  appointmentOccupancyOverlaps,
  getAppointmentOccupancyPeriods,
  getOperationalAppointmentBounds,
  validateAppointmentAvailabilityWindows,
} from "@shared/appointment-occupancy";
import { getCalendarDateBounds } from "./calendar-timezone";
import { beautyQaTable, qaLegacyEventSuppressedSql } from "./beauty-qa-communications";

export type AppointmentNotificationEventType =
  | "appointment_confirmation"
  | "appointment_rescheduled"
  | "appointment_updated"
  | "appointment_cancelled"
  | "appointment_recurring_confirmation"
  | "appointment_reminder_day_before";

export type AppointmentExtraInput = {
  extraId: number;
  amountCents?: number;
  quantity?: number;
};

export type AppointmentInternalCostInput = {
  internalCostId: number;
  unitCostCents?: number;
  quantity?: number;
};

export type AppointmentAvailabilityWindowInput = {
  startTime: Date | string;
  endTime: Date | string;
};

export type CustomerNoteIdentityInput = {
  locationId: number;
  phone?: string | null;
  email?: string | null;
  customerNameKey: string;
};

export type UpsertCustomerNoteInput = CustomerNoteIdentityInput & {
  notes: string;
};

export const customerNoteIdentityConflictCode = "CUSTOMER_NOTE_IDENTITY_CONFLICT";

export class CustomerNoteIdentityConflictError extends Error {
  code = customerNoteIdentityConflictCode;
  status = 409;

  constructor() {
    super("O telemóvel e o email estão associados a notas de clientes diferentes.");
    this.name = "CustomerNoteIdentityConflictError";
  }
}

function normalizeCustomerNoteIdentity(identity: CustomerNoteIdentityInput) {
  return {
    locationId: identity.locationId,
    phone: identity.phone?.trim() || null,
    email: normalizeEmail(identity.email) || null,
    customerNameKey: identity.customerNameKey || "",
  };
}

// The application stores PostgreSQL `timestamp without time zone` values as
// UTC-naive timestamps. Raw node-postgres Date parameters otherwise inherit
// the database session timezone, which can move a due/lease boundary around
// DST. Drizzle comparisons use the column encoder; raw SQL must be explicit.
function utcTimestampParameter(value: Date) {
  return value.toISOString().replace("T", " ").replace("Z", "");
}

function customerNoteIdentityWhere(identity: CustomerNoteIdentityInput) {
  const normalized = normalizeCustomerNoteIdentity(identity);
  const contacts: SQL[] = [];
  if (normalized.phone) contacts.push(eq(customerNotes.phone, normalized.phone));
  if (normalized.email) contacts.push(eq(customerNotes.emailKey, normalized.email));
  if (contacts.length === 0) {
    throw new Error("Customer note identity requires a phone or email.");
  }
  return {
    normalized,
    where: and(
      eq(customerNotes.locationId, normalized.locationId),
      eq(customerNotes.customerNameKey, normalized.customerNameKey),
      or(...contacts),
    ),
  };
}

export type CreateAppointmentStorageRequest = Omit<CreateAppointmentRequest, "whatsappOptIn"> & {
  whatsappOptIn?: boolean;
  bookingConsent?: BookingConsent;
  locationId?: number;
  cancelToken: string;
  durationMinutes: number;
  serviceNameSnapshot?: string | null;
  servicePriceCentsSnapshot?: number | null;
  bufferBeforeMinutesSnapshot?: number;
  bufferAfterMinutesSnapshot?: number;
  manualOutsideHours?: boolean;
  status?: AppointmentStatus;
  paymentMethod?: AppointmentPaymentMethod;
  depositRequired?: boolean;
  depositReason?: string | null;
  whatsappOptInAt?: Date | null;
  notificationEventType?: "appointment_confirmation";
  reminderAvailableAt?: Date | null;
  seriesId?: string | null;
  seriesOccurrenceIndex?: number | null;
  extras?: AppointmentExtraInput[];
  availabilityWindows?: AppointmentAvailabilityWindowInput[];
};

type AppointmentExtraSnapshotInput = Omit<AppointmentExtra, "appointmentId">;
type AppointmentInternalCostSnapshotInput = Omit<AppointmentInternalCost, "id" | "appointmentId">;

export type CompleteAppointmentRequest = {
  expectedEditRevision?: number;
  appointmentId: number;
  expectedRevision: number;
  paymentMethod: AppointmentPaymentMethod;
  extras: AppointmentExtraInput[];
  internalCosts: AppointmentInternalCostInput[];
  auditLog?: CreateAuditLogRequest;
};

export type CompleteAppointmentResult = {
  appointment: Appointment;
  extras: AppointmentExtra[];
  internalCosts: AppointmentInternalCost[];
};

export type CreateRecurringAppointmentSeriesRequest = {
  series: {
    id: string;
    locationId: number;
    barberId: number;
    serviceId: number;
    customerName: string;
    customerEmail: string | null;
    customerPhone: string;
    whatsappOptIn: boolean;
    whatsappOptInAt: Date | null;
    intervalWeeks: number;
    durationMonths: number;
    occurrenceCount: number;
    firstStartTime: Date;
  };
  appointments: CreateAppointmentStorageRequest[];
  notificationSnapshot: Omit<RecurringNotificationSnapshot, "seriesId" | "occurrences">;
};

export type CreateRecurringAppointmentSeriesResult = {
  series: AppointmentSeries;
  appointments: Appointment[];
  notificationEvent: AppointmentNotificationEvent;
};

function validateRecurringAppointmentSeriesRequest(request: CreateRecurringAppointmentSeriesRequest) {
  const { series, appointments: occurrences, notificationSnapshot: snapshot } = request;
  if (occurrences.length < 2 || series.occurrenceCount !== occurrences.length
    || series.intervalWeeks <= 0 || series.durationMonths <= 0) {
    throw new Error("A recurring appointment series requires at least two matching occurrences.");
  }
  if (snapshot.location.id !== series.locationId || snapshot.barber.id !== series.barberId
    || snapshot.service.id !== series.serviceId || snapshot.customerName !== series.customerName
    || snapshot.customerEmail !== series.customerEmail || snapshot.customerPhone !== series.customerPhone
    || snapshot.whatsappOptIn !== series.whatsappOptIn
    || snapshot.recurrence.intervalWeeks !== series.intervalWeeks
    || snapshot.recurrence.durationMonths !== series.durationMonths
    || snapshot.recurrence.occurrenceCount !== series.occurrenceCount) {
    throw new Error("Recurring notification snapshot does not match its series.");
  }
  if (occurrences.some((occurrence) => (occurrence.extras?.length ?? 0) > 0)) {
    throw new AppointmentExtrasError(appointmentExtrasNotAllowedForRecurringCode);
  }
  let previousStart = -Infinity;
  const cancelTokens = new Set<string>();
  for (const occurrence of occurrences) {
    const start = toAppointmentDate(occurrence.startTime).getTime();
    if (occurrence.locationId !== series.locationId || occurrence.barberId !== series.barberId
      || occurrence.serviceId !== series.serviceId || occurrence.customerName !== series.customerName
      || (occurrence.customerEmail ?? null) !== series.customerEmail
      || occurrence.customerPhone !== series.customerPhone
      || (occurrence.whatsappOptIn ?? false) !== series.whatsappOptIn
      || (occurrence.status ?? "booked") !== "booked" || occurrence.notificationEventType
      || cancelTokens.has(occurrence.cancelToken)
      || !Number.isFinite(start) || start <= previousStart) {
      throw new Error("Recurring appointment occurrences do not match their series.");
    }
    cancelTokens.add(occurrence.cancelToken);
    previousStart = start;
  }
  if (toAppointmentDate(occurrences[0].startTime).getTime() !== series.firstStartTime.getTime()) {
    throw new Error("Recurring series first occurrence does not match its start time.");
  }
}

function buildRecurringNotificationSnapshot(
  request: CreateRecurringAppointmentSeriesRequest,
  createdAppointments: Appointment[],
): RecurringNotificationSnapshot {
  return {
    ...request.notificationSnapshot,
    seriesId: request.series.id,
    location: { ...request.notificationSnapshot.location },
    service: { ...request.notificationSnapshot.service },
    barber: { ...request.notificationSnapshot.barber },
    recurrence: { ...request.notificationSnapshot.recurrence },
    occurrences: createdAppointments.map((appointment) => ({
      appointmentId: appointment.id,
      occurrenceIndex: appointment.seriesOccurrenceIndex!,
      startTime: toAppointmentDate(appointment.startTime).toISOString(),
    })),
  };
}

export type RescheduleAppointmentResult = {
  appointment: Appointment;
  notificationEvent: AppointmentNotificationEvent;
};

export type CancelAppointmentResult = RescheduleAppointmentResult;

export type UpdateAppointmentWithNotificationResult = {
  appointment: Appointment;
  notificationEvent: AppointmentNotificationEvent | null;
};

export type CreateMetaWebhookReceiptRequest = Omit<MetaWebhookReceipt, "id" | "createdAt">;

export type ClaimMetaInboundAutoReplyRequest = {
  receiptKey: string;
  inboundMessageId: string;
  senderKey: string;
  messageType: string;
  providerTimestamp: Date | null;
  wabaId: string;
  phoneNumberId: string;
  windowStart: Date;
};

export type ClaimMetaInboundAutoReplyResult = {
  claimed: boolean;
  reason: "claimed" | "duplicate" | "rate_limited";
  receipt?: MetaWebhookReceipt;
};

const DEFAULT_APPOINTMENT_DURATION_MINUTES = 30;
const appointmentConflictCode = "APPOINTMENT_CONFLICT";
const appointmentOverlapConstraintName = "appointments_no_booked_overlap";
const postgresExclusionViolationCode = "23P01";
const SHOP_TIME_ZONE = process.env.SHOP_TIME_ZONE || "Europe/Lisbon";
const shopDateTimePartsFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: SHOP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function shopCalendarDateToInstant(year: number, month: number, day: number) {
  const targetTimestamp = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  let candidateTimestamp = targetTimestamp;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = Object.fromEntries(
      shopDateTimePartsFormatter
        .formatToParts(new Date(candidateTimestamp))
        .map((part) => [part.type, part.value]),
    );
    const representedTimestamp = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    const difference = representedTimestamp - targetTimestamp;
    if (difference === 0) break;
    candidateTimestamp -= difference;
  }

  return new Date(candidateTimestamp);
}

export function getShopDateBounds(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1));
  return {
    start: shopCalendarDateToInstant(year, month, day),
    endExclusive: shopCalendarDateToInstant(
      nextDate.getUTCFullYear(),
      nextDate.getUTCMonth() + 1,
      nextDate.getUTCDate(),
    ),
  };
}

export class AppointmentConflictError extends Error {
  code = appointmentConflictCode;
  status = 409;

  constructor(message = "Este horário já está reservado.") {
    super(message);
    this.name = "AppointmentConflictError";
  }
}

export const appointmentLocationInactiveCode = "APPOINTMENT_LOCATION_INACTIVE";
export const appointmentBarberLocationUnavailableCode = "APPOINTMENT_BARBER_LOCATION_UNAVAILABLE";
export const appointmentExtraIdsInvalidCode = "APPOINTMENT_EXTRA_IDS_INVALID";
export const appointmentExtraAmountInvalidCode = "APPOINTMENT_EXTRA_AMOUNT_INVALID";
export const appointmentExtraUnavailableCode = "APPOINTMENT_EXTRA_UNAVAILABLE";
export const appointmentExtrasNotEditableCode = "APPOINTMENT_EXTRAS_NOT_EDITABLE";
export const appointmentExtrasNotAllowedForRecurringCode = "APPOINTMENT_EXTRAS_NOT_ALLOWED_FOR_RECURRING";
export const appointmentInternalCostInvalidCode = "APPOINTMENT_INTERNAL_COST_INVALID";
export const appointmentInternalCostUnavailableCode = "APPOINTMENT_INTERNAL_COST_UNAVAILABLE";
export const appointmentInternalCostsNotEditableCode = "APPOINTMENT_INTERNAL_COSTS_NOT_EDITABLE";
export const appointmentAvailabilityWindowsInvalidCode = "APPOINTMENT_AVAILABILITY_WINDOWS_INVALID";
export const appointmentAvailabilityWindowsRecurringCode = "APPOINTMENT_AVAILABILITY_WINDOWS_RECURRING_UNSUPPORTED";
export const appointmentAvailabilityWindowsNotEditableCode = "APPOINTMENT_AVAILABILITY_WINDOWS_NOT_EDITABLE";

export class AppointmentAvailabilityWindowsError extends Error {
  status = 409;

  constructor(public code:
    | typeof appointmentAvailabilityWindowsInvalidCode
    | typeof appointmentAvailabilityWindowsRecurringCode
    | typeof appointmentAvailabilityWindowsNotEditableCode) {
    super(code === appointmentAvailabilityWindowsRecurringCode
      ? "As janelas de disponibilidade não são suportadas em marcações recorrentes."
      : code === appointmentAvailabilityWindowsNotEditableCode
        ? "As janelas desta marcação já não podem ser alteradas."
        : "As janelas de disponibilidade são inválidas, sobrepõem-se ou ficam fora da marcação.");
    this.name = "AppointmentAvailabilityWindowsError";
  }
}

function normalizeAppointmentAvailabilityWindows(
  appointment: {
    startTime: Date | string;
    durationMinutes?: number | null;
    bufferBeforeMinutesSnapshot?: number | null;
    bufferAfterMinutesSnapshot?: number | null;
    seriesId?: string | null;
  },
  windows: readonly AppointmentAvailabilityWindowInput[] | null | undefined,
) {
  if (appointment.seriesId && (windows?.length ?? 0) > 0) {
    throw new AppointmentAvailabilityWindowsError(appointmentAvailabilityWindowsRecurringCode);
  }
  const validation = validateAppointmentAvailabilityWindows({
    startTime: appointment.startTime,
    durationMinutes: appointment.durationMinutes,
    bufferBeforeMinutes: appointment.bufferBeforeMinutesSnapshot,
    bufferAfterMinutes: appointment.bufferAfterMinutesSnapshot,
  }, windows);
  if (!validation.valid) {
    throw new AppointmentAvailabilityWindowsError(appointmentAvailabilityWindowsInvalidCode);
  }
  return validation.windows;
}

function shiftAppointmentAvailabilityWindows(
  windows: readonly AppointmentAvailabilityWindowInput[],
  milliseconds: number,
) {
  return windows.map((window) => ({
    startTime: new Date(toAppointmentDate(window.startTime).getTime() + milliseconds),
    endTime: new Date(toAppointmentDate(window.endTime).getTime() + milliseconds),
  }));
}

function appointmentAvailabilityWindowsChanged(
  requested: readonly AppointmentAvailabilityWindowInput[],
  current: readonly AppointmentAvailabilityWindowInput[],
) {
  if (requested.length !== current.length) return true;
  return requested.some((window, index) => (
    toAppointmentDate(window.startTime).getTime() !== toAppointmentDate(current[index].startTime).getTime()
    || toAppointmentDate(window.endTime).getTime() !== toAppointmentDate(current[index].endTime).getTime()
  ));
}

type AppointmentExtrasErrorCode =
  | typeof appointmentExtraIdsInvalidCode
  | typeof appointmentExtraAmountInvalidCode
  | typeof appointmentExtraUnavailableCode
  | typeof appointmentExtrasNotEditableCode
  | typeof appointmentExtrasNotAllowedForRecurringCode;

export class AppointmentExtrasError extends Error {
  status = 409;

  constructor(public code: AppointmentExtrasErrorCode) {
    super(code === appointmentExtraIdsInvalidCode
      ? "A seleção de Extras é inválida."
      : code === appointmentExtraAmountInvalidCode
        ? "Indique um valor válido, superior a zero, para cada Extra variável."
      : code === appointmentExtraUnavailableCode
        ? "Um dos Extras selecionados já não está disponível nesta localização."
        : code === appointmentExtrasNotAllowedForRecurringCode
          ? "As marcações recorrentes não suportam Extras."
          : "Os Extras desta marcação já não podem ser alterados.");
    this.name = "AppointmentExtrasError";
  }
}

function validateAppointmentExtraInputs(extras: AppointmentExtraInput[]) {
  if (extras.some((extra) => !extra || typeof extra !== "object"
      || !Number.isInteger(extra.extraId) || extra.extraId <= 0)
    || new Set(extras.map((extra) => extra.extraId)).size !== extras.length) {
    throw new AppointmentExtrasError(appointmentExtraIdsInvalidCode);
  }
  if (extras.some((extra) => extra.amountCents !== undefined
    && (!Number.isInteger(extra.amountCents) || extra.amountCents <= 0 || extra.amountCents > 1_000_000))) {
    throw new AppointmentExtrasError(appointmentExtraAmountInvalidCode);
  }
  if (extras.some((extra) => extra.quantity !== undefined
    && (!Number.isInteger(extra.quantity) || extra.quantity < 1 || extra.quantity > 99))) {
    throw new AppointmentExtrasError(appointmentExtraAmountInvalidCode);
  }
  return extras;
}

export class AppointmentInternalCostsError extends Error {
  status = 409;

  constructor(public code:
    | typeof appointmentInternalCostInvalidCode
    | typeof appointmentInternalCostUnavailableCode
    | typeof appointmentInternalCostsNotEditableCode) {
    super(code === appointmentInternalCostInvalidCode
      ? "A seleção de custos ou consumos é inválida."
      : code === appointmentInternalCostUnavailableCode
        ? "Um dos custos ou consumos selecionados já não está disponível nesta localização."
        : "Os custos ou consumos desta marcação já não podem ser alterados.");
    this.name = "AppointmentInternalCostsError";
  }
}

function validateAppointmentInternalCostInputs(costs: AppointmentInternalCostInput[]) {
  if (costs.some((cost) => !cost || typeof cost !== "object"
      || !Number.isInteger(cost.internalCostId) || cost.internalCostId <= 0)
    || new Set(costs.map((cost) => cost.internalCostId)).size !== costs.length
    || costs.some((cost) => cost.unitCostCents !== undefined
      && (!Number.isInteger(cost.unitCostCents) || cost.unitCostCents < 0 || cost.unitCostCents > 1_000_000))
    || costs.some((cost) => cost.quantity !== undefined
      && (!Number.isInteger(cost.quantity) || cost.quantity < 1 || cost.quantity > 9999))) {
    throw new AppointmentInternalCostsError(appointmentInternalCostInvalidCode);
  }
  return costs;
}

function appointmentExtrasSelectionChanged(
  requestedExtras: AppointmentExtraInput[],
  currentExtras: AppointmentExtra[],
) {
  return requestedExtras.length !== currentExtras.length
    || requestedExtras.some((selectedExtra, index) => {
      const currentExtra = currentExtras[index];
      return selectedExtra.extraId !== currentExtra?.extraDefinitionId
        || (selectedExtra.amountCents !== undefined
          && selectedExtra.amountCents !== currentExtra.amountCentsSnapshot)
        || (selectedExtra.quantity ?? 1) !== currentExtra.quantity;
    });
}

function appointmentInternalCostsSelectionChanged(
  requestedCosts: AppointmentInternalCostInput[],
  currentCosts: AppointmentInternalCost[],
) {
  return requestedCosts.length !== currentCosts.length
    || requestedCosts.some((selectedCost, index) => {
      const currentCost = currentCosts[index];
      return selectedCost.internalCostId !== currentCost?.internalCostDefinitionId
        || (selectedCost.unitCostCents !== undefined
          && selectedCost.unitCostCents !== currentCost.unitCostCentsSnapshot)
        || (selectedCost.quantity ?? 1) !== currentCost.quantity;
    });
}

export class AppointmentLocationIntegrityError extends Error {
  status = 409;

  constructor(
    public code: typeof appointmentLocationInactiveCode | typeof appointmentBarberLocationUnavailableCode,
  ) {
    super(code === appointmentLocationInactiveCode
      ? "Esta localização não aceita novas marcações."
      : "Este profissional já não está disponível nesta localização.");
    this.name = "AppointmentLocationIntegrityError";
  }
}

export function isAppointmentLocationIntegrityError(error: unknown): error is AppointmentLocationIntegrityError {
  return error instanceof AppointmentLocationIntegrityError
    || Boolean(error && typeof error === "object" && "code" in error
      && ((error as { code?: unknown }).code === appointmentLocationInactiveCode
        || (error as { code?: unknown }).code === appointmentBarberLocationUnavailableCode));
}

export function isAppointmentConflictError(error: unknown) {
  const visited = new Set<object>();
  let current = error;

  // DrizzleQueryError keeps the PostgreSQL DatabaseError in `cause`; transaction
  // wrappers can add further levels. Only this appointment constraint maps to 409.
  while (current && typeof current === "object") {
    if (visited.has(current)) return false;
    visited.add(current);

    if (current instanceof AppointmentConflictError) return true;

    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (candidate.code === appointmentConflictCode) return true;
    if (
      candidate.code === postgresExclusionViolationCode
      && (candidate.constraint === appointmentOverlapConstraintName || candidate.constraint === "agenda_block_appointment_conflict" || candidate.constraint === "agenda_special_hours_booking_conflict")
    ) {
      return true;
    }

    current = candidate.cause;
  }

  return false;
}

function toAppointmentDate(value: Date | string) {
  return value instanceof Date ? value : new Date(value);
}

function getDurationMinutes(duration?: number | null) {
  return typeof duration === "number" && Number.isFinite(duration) && duration > 0
    ? duration
    : DEFAULT_APPOINTMENT_DURATION_MINUTES;
}

function getAppointmentLockDayKey(date: Date) {
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86400000);
}

function shouldProtectAppointment(status?: string | null) {
  return (status || "booked") === "booked";
}

function appointmentValuesEqual(left: unknown, right: unknown) {
  if (left instanceof Date || right instanceof Date) {
    return new Date(left as Date | string).getTime() === new Date(right as Date | string).getTime();
  }
  return left === right;
}

function getAppointmentUpdateChanges(
  current: Appointment,
  patch: Partial<Omit<Appointment, "id">>,
) {
  const candidate = { ...current, ...patch };
  const changedFields = Object.keys(patch).filter((key) =>
    key !== "notificationRevision"
    && !appointmentValuesEqual(current[key as keyof Appointment], candidate[key as keyof Appointment]));
  const startChanged = !appointmentValuesEqual(current.startTime, candidate.startTime);
  const barberChanged = current.barberId !== candidate.barberId;
  const serviceChanged = current.serviceId !== candidate.serviceId;
  const serviceNameChanged = current.serviceNameSnapshot !== candidate.serviceNameSnapshot;
  const durationChanged = current.durationMinutes !== candidate.durationMinutes;
  const contactChanged = current.customerName !== candidate.customerName
    || current.customerEmail !== candidate.customerEmail
    || current.customerPhone !== candidate.customerPhone;
  const deliveryPreferenceChanged = current.whatsappOptIn !== candidate.whatsappOptIn
    || !appointmentValuesEqual(current.whatsappOptInAt, candidate.whatsappOptInAt);
  const statusChanged = current.status !== candidate.status;
  let notificationEventType: AppointmentNotificationEventType | null = null;
  if (current.status === "booked" && statusChanged
    && (candidate.status === "cancelled" || candidate.status === "late_cancelled")) {
    notificationEventType = "appointment_cancelled";
  } else if (current.status === "booked" && candidate.status === "booked" && startChanged) {
    notificationEventType = "appointment_rescheduled";
  } else if (
    current.status === "booked"
    && candidate.status === "booked"
    && (barberChanged || serviceChanged || serviceNameChanged || durationChanged)
  ) {
    notificationEventType = "appointment_updated";
  }
  return {
    candidate,
    changedFields,
    startChanged,
    barberChanged,
    serviceChanged,
    serviceNameChanged,
    durationChanged,
    contactChanged,
    deliveryPreferenceChanged,
    statusChanged,
    notificationEventType,
  };
}

const bookedAppointmentOccupancyColumns = {
  id: appointments.id,
  locationId: appointments.locationId,
  barberId: appointments.barberId,
  serviceId: appointments.serviceId,
  startTime: appointments.startTime,
  durationMinutes: appointments.durationMinutes,
  serviceNameSnapshot: appointments.serviceNameSnapshot,
  servicePriceCentsSnapshot: appointments.servicePriceCentsSnapshot,
  status: appointments.status,
  bufferBeforeMinutesSnapshot: appointments.bufferBeforeMinutesSnapshot,
  bufferAfterMinutesSnapshot: appointments.bufferAfterMinutesSnapshot,
};
type BookedAppointmentOccupancy = Pick<Appointment, keyof typeof bookedAppointmentOccupancyColumns>;

export type AppointmentWriteGuard = {
  revision: number;
  validate?: (tx: Pick<typeof db, "select" | "execute">, target: Appointment) => Promise<void>;
  audit?: CreateAuditLogRequest;
};

export interface IStorage {
  // Barbers
  getBarbers(options?: { avatarReferences?: boolean }): Promise<Barber[]>;
  getBarber(id: number, options?: { avatarReferences?: boolean }): Promise<Barber | undefined>;
  getBarberAvatarMetadata(id: number): Promise<{ isVisible: boolean | null; version: string | null } | undefined>;
  getBarberAvatarData(id: number, version: string): Promise<string | null | undefined>;
  getBarberByEmail(email: string): Promise<Barber | undefined>;
  createBarber(barber: CreateBarberRequest): Promise<Barber>;
  updateBarber(id: number, barber: Partial<CreateBarberRequest>): Promise<Barber | undefined>;
  updateBarberAndRevokeAccess(id: number, barber: Partial<CreateBarberRequest>): Promise<Barber | undefined>;
  deleteBarber(id: number): Promise<"deleted" | "hidden">;

  // Services
  getServices(): Promise<Service[]>;
  getServicesWithCategories(): Promise<ServiceCatalogueItem[]>;
  getService(id: number): Promise<Service | undefined>;
  createService(service: CreateServiceRequest): Promise<Service>;
  updateService(id: number, service: Partial<CreateServiceRequest>): Promise<Service | undefined>;
  deleteService(id: number): Promise<void>;
  getServiceCategories(options?: { includeInactive?: boolean }): Promise<ServiceCategory[]>;
  getServiceCategory(id: number): Promise<ServiceCategory | undefined>;
  createServiceCategory(category: CreateServiceCategoryRequest): Promise<ServiceCategory>;
  updateServiceCategory(id: number, category: Partial<CreateServiceCategoryRequest>): Promise<ServiceCategory | undefined>;
  deleteServiceCategory(id: number): Promise<boolean>;
  reorderServiceCategories(categoryIds: number[]): Promise<ServiceCategory[]>;

  // Extras
  getExtraDefinitions(locationId: number, options?: { includeInactive?: boolean }): Promise<ExtraDefinitionWithServices[]>;
  getExtraDefinition(id: number, locationId: number): Promise<ExtraDefinitionWithServices | undefined>;
  createExtraDefinition(extra: CreateExtraDefinitionRequest): Promise<ExtraDefinitionWithServices>;
  updateExtraDefinition(id: number, locationId: number, extra: UpdateExtraDefinitionRequest): Promise<ExtraDefinitionWithServices | undefined>;

  // Internal costs / consumptions
  getInternalCostDefinitions(locationId: number, options?: { includeInactive?: boolean }): Promise<InternalCostDefinition[]>;
  getInternalCostDefinition(id: number, locationId: number): Promise<InternalCostDefinition | undefined>;
  createInternalCostDefinition(cost: CreateInternalCostDefinitionRequest): Promise<InternalCostDefinition>;
  updateInternalCostDefinition(id: number, locationId: number, cost: UpdateInternalCostDefinitionRequest): Promise<InternalCostDefinition | undefined>;

  // Appointments
  getAppointments(barberId?: number, date?: string, locationId?: number): Promise<Appointment[]>;
  getAppointmentsByIds(ids: readonly number[], locationId: number): Promise<Appointment[]>;
  getAppointmentsForContact(phone: string, email: string, barberId?: number, locationId?: number): Promise<Appointment[]>;
  getBookedAppointmentOccupancy(barberId?: number, startDate?: string, endDate?: string): Promise<BookedAppointmentOccupancy[]>;
  getAppointmentsRange(barberId?: number, startDate?: string, endDate?: string, locationId?: number): Promise<Appointment[]>;
  getAppointment(id: number): Promise<Appointment | undefined>;
  getAppointmentByToken(token: string): Promise<Appointment | undefined>;
  getAppointmentExtras(appointmentIds: number[]): Promise<AppointmentExtra[]>;
  getAppointmentInternalCosts(appointmentIds: number[]): Promise<AppointmentInternalCost[]>;
  getAppointmentAvailabilityWindows(appointmentIds: number[]): Promise<AppointmentAvailabilityWindow[]>;
  createAppointment(appointment: CreateAppointmentStorageRequest): Promise<Appointment>;
  createAppointments(appointments: CreateAppointmentStorageRequest[]): Promise<Appointment[]>;
  createRecurringAppointmentSeries(request: CreateRecurringAppointmentSeriesRequest): Promise<CreateRecurringAppointmentSeriesResult>;
  getAppointmentSeries(id: string): Promise<AppointmentSeries | undefined>;
  getAppointmentSeriesAppointments(id: string): Promise<Appointment[]>;
  updateAppointment(
    id: number,
    appointment: Partial<Omit<Appointment, "id">>,
    expectedStatus?: AppointmentStatus,
    availabilityWindows?: AppointmentAvailabilityWindowInput[],
    guard?: AppointmentWriteGuard,
  ): Promise<Appointment | undefined>;
  updateAppointmentWithNotification(
    id: number,
    appointment: Partial<Omit<Appointment, "id">>,
    createNotificationEvent: boolean,
    expectedStatus?: AppointmentStatus,
    extras?: AppointmentExtraInput[],
    internalCosts?: AppointmentInternalCostInput[],
    availabilityWindows?: AppointmentAvailabilityWindowInput[],
    reminderAvailableAt?: Date | null,
    guard?: AppointmentWriteGuard,
  ): Promise<UpdateAppointmentWithNotificationResult | undefined>;
  completeAppointment(request: CompleteAppointmentRequest): Promise<CompleteAppointmentResult | undefined>;
  rescheduleAppointment(
    id: number,
    expectedRevision: number,
    startTime: Date,
    reminderAvailableAt?: Date | null,
    guard?: AppointmentWriteGuard,
  ): Promise<RescheduleAppointmentResult | undefined>;
  cancelAppointment(
    id: number,
    expectedStatus: "booked",
    status: "cancelled" | "late_cancelled",
    guard?: AppointmentWriteGuard,
  ): Promise<CancelAppointmentResult | undefined>;
  updateAppointmentStatus(
    id: number,
    status: AppointmentStatus,
    paymentMethod?: AppointmentPaymentMethod,
    guard?: AppointmentWriteGuard,
  ): Promise<Appointment | undefined>;
  updateAppointmentStatusIfCurrent(
    id: number,
    currentStatus: AppointmentStatus,
    status: AppointmentStatus,
    paymentMethod?: AppointmentPaymentMethod,
    guard?: AppointmentWriteGuard,
  ): Promise<Appointment | undefined>;
  
  // Admins
  getAdminByUsername(username: string): Promise<Admin | undefined>;
  createAdmin(admin: CreateAdminRequest): Promise<Admin>;
  updateAdminPassword(id: number, password: string): Promise<void>;

  // Blacklist
  getBlacklist(locationId: number): Promise<Blacklist[]>;
  addToBlacklist(data: InsertBlacklist): Promise<Blacklist>;
  removeFromBlacklist(id: number, locationId: number): Promise<void>;
  isBlacklisted(locationId: number, email?: string, phone?: string): Promise<boolean>;

  // Barber availability
  getShopAvailability(locationId?: number): Promise<ShopAvailability[]>;
  replaceShopAvailability(rows: CreateShopAvailabilityRequest[], locationId?: number): Promise<ShopAvailability[]>;
  getBarberAvailability(barberId: number, locationId?: number): Promise<BarberAvailability[]>;
  getAllBarberAvailability(locationId?: number): Promise<BarberAvailability[]>;
  replaceBarberAvailability(barberId: number, rows: Omit<CreateBarberAvailabilityRequest, "barberId">[], locationId?: number): Promise<BarberAvailability[]>;
  getAllBarberServices(locationId: number): Promise<BarberService[]>;
  getBarberServiceIds(barberId: number, locationId: number): Promise<number[]>;
  replaceBarberServices(barberId: number, locationId: number, serviceIds: number[]): Promise<BarberService[]>;
  assignBarberToLocationWithServices(barberId: number, locationId: number, serviceIds: number[]): Promise<BarberService[]>;

  // Barber invites
  createBarberInvite(invite: CreateBarberInviteRequest): Promise<BarberInvite>;
  createBarberInviteReplacingActive(invite: CreateBarberInviteRequest): Promise<BarberInvite>;
  getBarberInviteByToken(token: string): Promise<BarberInvite | undefined>;
  markBarberInviteUsed(id: number): Promise<BarberInvite | undefined>;
  invalidateBarberInvites(barberId: number): Promise<void>;
  acceptBarberInvite(inviteId: number, barberId: number, password: string): Promise<Barber | undefined>;

  // Customer notes
  getCustomerNoteByIdentity(identity: CustomerNoteIdentityInput): Promise<CustomerNote | undefined>;
  upsertCustomerNote(note: UpsertCustomerNoteInput): Promise<CustomerNote>;

  // Audit log
  getAuditLogs(limit?: number, locationId?: number): Promise<AuditLog[]>;
  createAuditLog(log: CreateAuditLogRequest): Promise<AuditLog>;

  // Barber compensation
  getBarberCompensationRules(barberId?: number, locationId?: number): Promise<BarberCompensationRule[]>;
  createBarberCompensationRule(rule: CreateBarberCompensationRuleRequest): Promise<BarberCompensationRule>;

  // Business expenses
  getBusinessExpenses(filters?: {
    startDate?: string;
    endDate?: string;
    category?: string;
    locationId?: number;
    timeZone?: string;
  }): Promise<BusinessExpense[]>;
  createBusinessExpense(expense: CreateBusinessExpenseRequest): Promise<BusinessExpense>;
  updateBusinessExpense(id: number, expense: Partial<CreateBusinessExpenseRequest>): Promise<BusinessExpense | undefined>;
  deleteBusinessExpense(id: number): Promise<void>;

  // WhatsApp deliveries
  getWhatsappMessage(id: number): Promise<WhatsappMessage | undefined>;
  createWhatsappMessage(message: CreateWhatsappMessageRequest): Promise<WhatsappMessage>;
  updateWhatsappMessageStatusByProviderId(
    providerMessageId: string,
    status: WhatsappMessageStatus,
    providerStatus?: string | null,
    webhookPayload?: string | null,
  ): Promise<WhatsappMessage | undefined>;

  // Transactional notification outbox
  getAppointmentNotificationEvent(id: number): Promise<AppointmentNotificationEvent | undefined>;
  getAppointmentNotificationEvents(appointmentId: number): Promise<AppointmentNotificationEvent[]>;
  getSeparatedAppointmentSchedule?(appointmentId: number): ReturnType<typeof getSeparatedAppointmentSchedule>;
  getAppointmentNotificationEventByProviderId(providerMessageId: string): Promise<AppointmentNotificationEvent | undefined>;
  claimAppointmentNotificationEvent(id: number, availableBefore?: Date, includeReminders?: boolean): Promise<AppointmentNotificationEvent | undefined>;
  claimNextAppointmentNotificationEvent(
    leaseBefore: Date,
    includeUnattemptedWhatsappOptIn?: boolean,
    availableBefore?: Date,
    includeReminders?: boolean,
    includeSmsFallback?: boolean,
  ): Promise<AppointmentNotificationEvent | undefined>;
  isAppointmentNotificationSuppressed?(id: number): Promise<boolean>;
  claimAppointmentNotificationWhatsappAttempt(id: number): Promise<AppointmentNotificationEvent | undefined>;
  startReservedNotificationWhatsapp?<T>(
    id: number, expected: Pick<Appointment, "customerPhone" | "customerName" | "cancelToken">, submit: () => Promise<T>,
  ): Promise<{ result: Promise<T> } | undefined>;

  hasAppointmentNotificationManualContact(id: number): Promise<boolean>;
  claimAppointmentNotificationEmail(id: number, skipReason?: string): Promise<AppointmentNotificationEvent | undefined>;
  startReservedAppointmentNotificationEmail<T>(
    id: number, eligibilityError: string | undefined, submit: () => Promise<T>, expectedEmail?: string,
  ): Promise<{ result: Promise<T> } | undefined>;
  applyAppointmentNotificationReceipt(id: number, status: AppointmentReceiptStatus, receipt: MetaWebhookReceipt): Promise<void>;
  updateAppointmentNotificationEvent(
    id: number,
    patch: Partial<Omit<AppointmentNotificationEvent, "id" | "appointmentId" | "seriesId" | "eventKey" | "eventType" | "eventRevision" | "createdAt">>,
    guard?: { whatsappStatus: string; unattempted?: boolean },
  ): Promise<AppointmentNotificationEvent | undefined>;
  createMetaWebhookReceipt(receipt: CreateMetaWebhookReceiptRequest): Promise<{ receipt: MetaWebhookReceipt; created: boolean }>;
  getMetaWebhookReceipts(providerMessageId: string): Promise<MetaWebhookReceipt[]>;
  reconcileMetaWebhookReceipts(providerMessageId: string, eventId: number): Promise<void>;
  claimMetaInboundAutoReply(request: ClaimMetaInboundAutoReplyRequest): Promise<ClaimMetaInboundAutoReplyResult>;
  completeMetaInboundAutoReply(receiptId: number, status: string, errorCode?: string | null): Promise<void>;

  // Verification
  createVerificationCode(phone: string, code: string): Promise<void>;
  getVerificationCode(phone: string, code: string): Promise<boolean>;

  // Seed check
  hasData(): Promise<boolean>;
}

export class DatabaseStorage implements IStorage {
  getSeparatedAppointmentSchedule(appointmentId: number) {
    return getSeparatedAppointmentSchedule(pool, appointmentId);
  }
  private async resolveAppointmentExtraSnapshots(
    tx: Pick<typeof db, "select">,
    locationId: number | undefined,
    serviceId: number | null | undefined,
    rawExtras: AppointmentExtraInput[],
    existingExtras: AppointmentExtra[] = [],
  ): Promise<AppointmentExtraSnapshotInput[]> {
    const selectedExtras = validateAppointmentExtraInputs(rawExtras);
    if (selectedExtras.length === 0) return [];
    if (!Number.isInteger(locationId) || Number(locationId) <= 0) {
      throw new AppointmentExtrasError(appointmentExtraUnavailableCode);
    }

    const existingByDefinitionId = new Map(existingExtras.map((extra) => [extra.extraDefinitionId, extra]));
    const definitionIdsToResolve = selectedExtras
      .filter((selectedExtra) => {
        const existing = existingByDefinitionId.get(selectedExtra.extraId);
        return !existing || (selectedExtra.amountCents !== undefined
          && selectedExtra.amountCents !== existing.amountCentsSnapshot);
      })
      .map((extra) => extra.extraId);
    const selectedDefinitions = definitionIdsToResolve.length === 0
      ? []
      : await tx.select().from(extraDefinitions).where(and(
          inArray(extraDefinitions.id, definitionIdsToResolve),
          eq(extraDefinitions.locationId, Number(locationId)),
          eq(extraDefinitions.isActive, true),
        )).orderBy(extraDefinitions.id).for("share");
    if (selectedDefinitions.length !== definitionIdsToResolve.length) {
      throw new AppointmentExtrasError(appointmentExtraUnavailableCode);
    }
    const definitionsById = new Map(selectedDefinitions.map((definition) => [definition.id, definition]));
    const assignments = await tx.select().from(extraDefinitionServices).where(
      inArray(extraDefinitionServices.extraDefinitionId, selectedExtras.map((extra) => extra.extraId)),
    );
    const serviceIdsByDefinition = new Map<number, number[]>();
    for (const assignment of assignments) {
      const serviceIds = serviceIdsByDefinition.get(assignment.extraDefinitionId) ?? [];
      serviceIds.push(assignment.serviceId);
      serviceIdsByDefinition.set(assignment.extraDefinitionId, serviceIds);
    }
    if (selectedExtras.some((extra) => {
      const applicableServices = serviceIdsByDefinition.get(extra.extraId) ?? [];
      return applicableServices.length > 0 && (!serviceId || !applicableServices.includes(serviceId));
    })) {
      throw new AppointmentExtrasError(appointmentExtraUnavailableCode);
    }

    return selectedExtras.map((selectedExtra, position) => {
      const extraDefinitionId = selectedExtra.extraId;
      const existing = existingByDefinitionId.get(extraDefinitionId);
      const shouldPreserveExisting = existing
        && (selectedExtra.amountCents === undefined
          || selectedExtra.amountCents === existing.amountCentsSnapshot)
        && (selectedExtra.quantity ?? 1) === existing.quantity;
      if (shouldPreserveExisting) {
        const { appointmentId: _appointmentId, ...snapshot } = existing;
        return { ...snapshot, position };
      }
      const definition = definitionsById.get(extraDefinitionId)!;
      const amountCentsSnapshot = selectedExtra.amountCents ?? definition.amountCents;
      if (!amountCentsSnapshot) {
        throw new AppointmentExtrasError(appointmentExtraAmountInvalidCode);
      }
      return {
        extraDefinitionId,
        nameSnapshot: definition.name,
        amountCentsSnapshot,
        quantity: selectedExtra.quantity ?? 1,
        financialRuleSnapshot: definition.financialRule,
        position,
        createdAt: new Date(),
      };
    });
  }

  private async resolveAppointmentInternalCostSnapshots(
    tx: Pick<typeof db, "select">,
    locationId: number,
    rawCosts: AppointmentInternalCostInput[],
    existingCosts: AppointmentInternalCost[] = [],
  ): Promise<AppointmentInternalCostSnapshotInput[]> {
    const selectedCosts = validateAppointmentInternalCostInputs(rawCosts);
    if (selectedCosts.length === 0) return [];
    const existingByDefinitionId = new Map(
      existingCosts.map((cost) => [cost.internalCostDefinitionId, cost]),
    );
    const idsToResolve = selectedCosts.filter((selected) => {
      const existing = existingByDefinitionId.get(selected.internalCostId);
      return !existing
        || (selected.unitCostCents !== undefined && selected.unitCostCents !== existing.unitCostCentsSnapshot)
        || (selected.quantity ?? 1) !== existing.quantity;
    }).map((selected) => selected.internalCostId);
    const definitions = idsToResolve.length === 0 ? [] : await tx.select()
      .from(internalCostDefinitions)
      .where(and(
        inArray(internalCostDefinitions.id, idsToResolve),
        eq(internalCostDefinitions.locationId, locationId),
        eq(internalCostDefinitions.isActive, true),
      )).orderBy(internalCostDefinitions.id).for("share");
    if (definitions.length !== idsToResolve.length) {
      throw new AppointmentInternalCostsError(appointmentInternalCostUnavailableCode);
    }
    const definitionsById = new Map(definitions.map((definition) => [definition.id, definition]));
    return selectedCosts.map((selected, position) => {
      const existing = existingByDefinitionId.get(selected.internalCostId);
      if (existing
        && (selected.unitCostCents === undefined || selected.unitCostCents === existing.unitCostCentsSnapshot)
        && (selected.quantity ?? 1) === existing.quantity) {
        const { id: _id, appointmentId: _appointmentId, ...snapshot } = existing;
        return { ...snapshot, position, updatedAt: new Date() };
      }
      const definition = definitionsById.get(selected.internalCostId)!;
      return {
        internalCostDefinitionId: definition.id,
        nameSnapshot: definition.name,
        unitCostCentsSnapshot: selected.unitCostCents ?? definition.defaultUnitCostCents,
        unitLabelSnapshot: definition.unitLabel,
        quantity: selected.quantity ?? 1,
        position,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    });
  }

  private async lockAndValidateAppointmentScopes(
    tx: Pick<typeof db, "select">,
    appointmentInputs: Array<Pick<CreateAppointmentStorageRequest, "locationId" | "barberId">>,
  ) {
    const scopedAppointments = appointmentInputs.filter(
      (appointment): appointment is Pick<CreateAppointmentStorageRequest, "barberId"> & { locationId: number } =>
        Number.isInteger(appointment.locationId) && Number(appointment.locationId) > 0,
    );
    if (scopedAppointments.length === 0) return;

    const locationIds = Array.from(new Set(scopedAppointments.map((appointment) => appointment.locationId))).sort((a, b) => a - b);
    const lockedLocations = await tx
      .select({ id: locations.id, isActive: locations.isActive })
      .from(locations)
      .where(inArray(locations.id, locationIds))
      .orderBy(locations.id)
      .for("share");
    const activeLocations = new Set(lockedLocations.filter((location) => location.isActive).map((location) => location.id));
    if (locationIds.some((locationId) => !activeLocations.has(locationId))) {
      throw new AppointmentLocationIntegrityError(appointmentLocationInactiveCode);
    }

    const pairs = Array.from(new Map(scopedAppointments.map((appointment) => [
      `${appointment.locationId}:${appointment.barberId}`,
      { locationId: appointment.locationId, barberId: appointment.barberId },
    ])).values()).sort((left, right) => left.locationId - right.locationId || left.barberId - right.barberId);
    const assignmentConditions = pairs.map((pair) => and(
      eq(barberLocations.locationId, pair.locationId),
      eq(barberLocations.barberId, pair.barberId),
    ));
    const lockedAssignments = await tx
      .select({
        locationId: barberLocations.locationId,
        barberId: barberLocations.barberId,
        isActive: barberLocations.isActive,
      })
      .from(barberLocations)
      .where(or(...assignmentConditions))
      .orderBy(barberLocations.locationId, barberLocations.barberId)
      .for("share");
    const activeAssignments = new Set(lockedAssignments
      .filter((assignment) => assignment.isActive)
      .map((assignment) => `${assignment.locationId}:${assignment.barberId}`));
    if (pairs.some((pair) => !activeAssignments.has(`${pair.locationId}:${pair.barberId}`))) {
      throw new AppointmentLocationIntegrityError(appointmentBarberLocationUnavailableCode);
    }
  }

  private async lockAppointmentOccupancy(
    tx: Pick<typeof db, "execute">,
    appointment: {
      barberId: number;
      startTime: Date | string;
      durationMinutes?: number | null;
      bufferBeforeMinutesSnapshot?: number | null;
      bufferAfterMinutesSnapshot?: number | null;
    },
  ) {
    const bounds = getOperationalAppointmentBounds({
      startTime: appointment.startTime,
      durationMinutes: appointment.durationMinutes,
      bufferBeforeMinutes: appointment.bufferBeforeMinutesSnapshot,
      bufferAfterMinutes: appointment.bufferAfterMinutesSnapshot,
    });
    const dayKeys = Array.from(new Set([
      getAppointmentLockDayKey(bounds.operationalStart),
      getAppointmentLockDayKey(bounds.operationalEnd),
    ])).sort((left, right) => left - right);
    for (const dayKey of dayKeys) {
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock(${appointment.barberId}, ${dayKey})
      `);
    }
  }

  private async assertNoAppointmentConflict(
    tx: Pick<typeof db, "select">,
    candidate: {
      barberId: number;
      startTime: Date | string;
      durationMinutes?: number | null;
      bufferBeforeMinutesSnapshot?: number | null;
      bufferAfterMinutesSnapshot?: number | null;
      status?: string | null;
      availabilityWindows?: readonly AppointmentAvailabilityWindowInput[] | null;
    },
    ignoreAppointmentId?: number,
  ) {
    if (!shouldProtectAppointment(candidate.status)) return;

    const periods = getAppointmentOccupancyPeriods({
      startTime: candidate.startTime,
      durationMinutes: candidate.durationMinutes,
      bufferBeforeMinutes: candidate.bufferBeforeMinutesSnapshot,
      bufferAfterMinutes: candidate.bufferAfterMinutesSnapshot,
      availabilityWindows: candidate.availabilityWindows,
    });
    if (periods.length === 0) return;
    const conflictConditions: SQL[] = [
      eq(appointmentOccupancyPeriods.barberId, candidate.barberId),
      sql`(${appointmentOccupancyPeriods.holdExpiresAt} IS NULL OR ${appointmentOccupancyPeriods.holdExpiresAt} > clock_timestamp())`,
      or(...periods.map((period) => and(
        lt(appointmentOccupancyPeriods.startTime, period.endTime),
        gt(appointmentOccupancyPeriods.endTime, period.startTime),
      )))!,
    ];

    if (ignoreAppointmentId !== undefined) {
      conflictConditions.push(sql`${appointmentOccupancyPeriods.appointmentId} IS DISTINCT FROM ${ignoreAppointmentId}`);
    }

    const [conflictingAppointment] = await tx
      .select({ id: appointmentOccupancyPeriods.appointmentId })
      .from(appointmentOccupancyPeriods)
      .where(and(...conflictConditions))
      .limit(1);

    if (conflictingAppointment) {
      throw new AppointmentConflictError();
    }
  }

  // Keep the legacy inline-photo contract by default. Metadata callers use references
  // so large photo values never cross the database connection.
  private barberReadColumns(avatarReferences?: boolean) {
    const columns = getTableColumns(barbers);
    if (!avatarReferences) return columns;
    return {
      ...columns,
      avatar: sql<string | null>`case when ${barbers.avatar} ~ ${INLINE_BARBER_AVATAR_PATTERN}
        then '/api/barbers/' || ${barbers.id} || '/avatar?v=' || md5(${barbers.avatar})
        else ${barbers.avatar} end`,
    };
  }

  async getBarbers(options?: { avatarReferences?: boolean }): Promise<Barber[]> {
    return db.select(this.barberReadColumns(options?.avatarReferences)).from(barbers).orderBy(barbers.id);
  }

  async getBarber(id: number, options?: { avatarReferences?: boolean }): Promise<Barber | undefined> {
    const [barber] = await db.select(this.barberReadColumns(options?.avatarReferences)).from(barbers).where(eq(barbers.id, id));
    return barber;
  }

  async getBarberAvatarMetadata(id: number) {
    const [barber] = await db.select({
      isVisible: barbers.isVisible,
      version: sql<string | null>`case when ${barbers.avatar} ~ ${INLINE_BARBER_AVATAR_PATTERN} then md5(${barbers.avatar}) else null end`,
    }).from(barbers).where(eq(barbers.id, id));
    return barber;
  }

  async getBarberAvatarData(id: number, version: string) {
    const [barber] = await db.select({ avatar: barbers.avatar }).from(barbers)
      .where(and(eq(barbers.id, id), sql`md5(${barbers.avatar}) = ${version}`));
    return barber?.avatar;
  }

  async getBarberByEmail(email: string): Promise<Barber | undefined> {
    const [barber] = await db.select().from(barbers).where(eq(barbers.email, email));
    return barber;
  }

  async createBarber(barber: CreateBarberRequest): Promise<Barber> {
    const [newBarber] = await db.insert(barbers).values(barber).returning();
    return newBarber;
  }

  async updateBarber(id: number, barber: Partial<CreateBarberRequest>): Promise<Barber | undefined> {
    const [updated] = await db.update(barbers).set(barber).where(eq(barbers.id, id)).returning();
    return updated;
  }

  async updateBarberAndRevokeAccess(
    id: number,
    barber: Partial<CreateBarberRequest>,
  ): Promise<Barber | undefined> {
    return await db.transaction(async (tx) => {
      // Uses the same advisory lock as invite creation so an email change and a
      // concurrent invite can never leave an old invitation active.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${id}, -1)`);
      const now = new Date();
      const [updated] = await tx
        .update(barbers)
        .set({ ...barber, password: null })
        .where(eq(barbers.id, id))
        .returning();
      if (!updated) return undefined;

      await tx
        .update(barberInvites)
        .set({ usedAt: now })
        .where(and(eq(barberInvites.barberId, id), isNull(barberInvites.usedAt)));
      return updated;
    });
  }

  async deleteBarber(id: number): Promise<"deleted" | "hidden"> {
    const [futureAppointment] = await db
      .select({ id: appointments.id })
      .from(appointments)
      .where(and(
        eq(appointments.barberId, id),
        eq(appointments.status, "booked"),
        gte(appointments.startTime, new Date()),
      ))
      .limit(1);

    if (futureAppointment) {
      const error = new Error("Barber has future appointments") as Error & { code?: string };
      error.code = "BARBER_HAS_FUTURE_APPOINTMENTS";
      throw error;
    }

    const [historicalAppointment] = await db
      .select({ id: appointments.id })
      .from(appointments)
      .where(eq(appointments.barberId, id))
      .limit(1);

    const [historicalCompensation] = await db
      .select({ id: barberCompensationRules.id })
      .from(barberCompensationRules)
      .where(eq(barberCompensationRules.barberId, id))
      .limit(1);

    if (historicalAppointment || historicalCompensation) {
      await db.update(barbers).set({ isVisible: false }).where(eq(barbers.id, id));
      return "hidden";
    }

    await db.delete(barberServices).where(eq(barberServices.barberId, id));
    await db.delete(barberAvailability).where(eq(barberAvailability.barberId, id));
    await db.delete(barberLocations).where(eq(barberLocations.barberId, id));
    await db.delete(barbers).where(eq(barbers.id, id));
    return "deleted";
  }

  async getServices(): Promise<Service[]> {
    return await db.select().from(services).orderBy(services.id);
  }

  async getServicesWithCategories(): Promise<ServiceCatalogueItem[]> {
    const rows = await db
      .select({
        service: getTableColumns(services),
        category: {
          id: serviceCategories.id,
          name: serviceCategories.name,
          sortOrder: serviceCategories.sortOrder,
        },
      })
      .from(services)
      .leftJoin(serviceCategories, and(
        eq(services.categoryId, serviceCategories.id),
        eq(serviceCategories.isActive, true),
      ))
      .orderBy(services.id);

    return rows.map((row) => ({
      ...row.service,
      category: !row.category || row.category.id === null ? null : {
        id: row.category.id,
        name: row.category.name!,
        sortOrder: row.category.sortOrder!,
      },
    }));
  }

  async getService(id: number): Promise<Service | undefined> {
    const [service] = await db.select().from(services).where(eq(services.id, id));
    return service;
  }

  async createService(service: CreateServiceRequest): Promise<Service> {
    const [newService] = await db.insert(services).values(service).returning();
    return newService;
  }

  async updateService(id: number, service: Partial<CreateServiceRequest>): Promise<Service | undefined> {
    const [updated] = await db.update(services).set(service).where(eq(services.id, id)).returning();
    return updated;
  }

  async deleteService(id: number): Promise<void> {
    const [futureAppointment] = await db
      .select({ id: appointments.id })
      .from(appointments)
      .where(and(
        eq(appointments.serviceId, id),
        eq(appointments.status, "booked"),
        gte(appointments.startTime, new Date()),
      ))
      .limit(1);

    if (futureAppointment) {
      const error = new Error("Service has future appointments") as Error & { code?: string };
      error.code = "SERVICE_HAS_FUTURE_APPOINTMENTS";
      throw error;
    }

    await db.transaction(async (tx) => {
      await tx.delete(barberServices).where(eq(barberServices.serviceId, id));
      await tx.delete(serviceLocations).where(eq(serviceLocations.serviceId, id));
      // Set serviceId to null for all appointments linked to this service.
      await tx.update(appointments).set({ serviceId: null }).where(eq(appointments.serviceId, id));
      await tx.delete(services).where(eq(services.id, id));
    });
  }

  async getServiceCategories(options?: { includeInactive?: boolean }): Promise<ServiceCategory[]> {
    const query = db.select().from(serviceCategories);
    return options?.includeInactive
      ? await query.orderBy(serviceCategories.sortOrder, serviceCategories.id)
      : await query.where(eq(serviceCategories.isActive, true)).orderBy(serviceCategories.sortOrder, serviceCategories.id);
  }

  async getServiceCategory(id: number): Promise<ServiceCategory | undefined> {
    const [category] = await db.select().from(serviceCategories).where(eq(serviceCategories.id, id));
    return category;
  }

  async createServiceCategory(category: CreateServiceCategoryRequest): Promise<ServiceCategory> {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(424242, 1301)`);
      const [lastCategory] = await tx
        .select({ sortOrder: serviceCategories.sortOrder })
        .from(serviceCategories)
        .orderBy(desc(serviceCategories.sortOrder), desc(serviceCategories.id))
        .limit(1);
      const [created] = await tx.insert(serviceCategories).values({
        ...category,
        name: category.name.trim(),
        sortOrder: category.sortOrder ?? ((lastCategory?.sortOrder ?? -1) + 1),
        isActive: category.isActive ?? true,
      }).returning();
      return created;
    });
  }

  async updateServiceCategory(
    id: number,
    category: Partial<CreateServiceCategoryRequest>,
  ): Promise<ServiceCategory | undefined> {
    const [updated] = await db.update(serviceCategories).set({
      ...category,
      ...(category.name !== undefined ? { name: category.name.trim() } : {}),
      updatedAt: new Date(),
    }).where(eq(serviceCategories.id, id)).returning();
    return updated;
  }

  async deleteServiceCategory(id: number): Promise<boolean> {
    const deleted = await db.delete(serviceCategories).where(eq(serviceCategories.id, id)).returning({ id: serviceCategories.id });
    return deleted.length === 1;
  }

  async reorderServiceCategories(categoryIds: number[]): Promise<ServiceCategory[]> {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(424242, 1301)`);
      const existing = await tx.select({ id: serviceCategories.id }).from(serviceCategories).orderBy(serviceCategories.id);
      const existingIds = existing.map((category) => category.id);
      const uniqueRequested = Array.from(new Set(categoryIds));
      if (
        uniqueRequested.length !== categoryIds.length ||
        uniqueRequested.length !== existingIds.length ||
        [...uniqueRequested].sort((a, b) => a - b).some((id, index) => id !== existingIds[index])
      ) {
        const error = new Error("Service category order is stale") as Error & { code?: string };
        error.code = "SERVICE_CATEGORY_ORDER_MISMATCH";
        throw error;
      }

      for (let sortOrder = 0; sortOrder < categoryIds.length; sortOrder += 1) {
        await tx.update(serviceCategories).set({ sortOrder, updatedAt: new Date() })
          .where(eq(serviceCategories.id, categoryIds[sortOrder]));
      }
      return await tx.select().from(serviceCategories).orderBy(serviceCategories.sortOrder, serviceCategories.id);
    });
  }

  async getExtraDefinitions(
    locationId: number,
    options?: { includeInactive?: boolean },
  ): Promise<ExtraDefinitionWithServices[]> {
    const conditions = [eq(extraDefinitions.locationId, locationId)];
    if (!options?.includeInactive) conditions.push(eq(extraDefinitions.isActive, true));
    const definitions = await db.select().from(extraDefinitions)
      .where(and(...conditions))
      .orderBy(extraDefinitions.sortOrder, extraDefinitions.id);
    if (definitions.length === 0) return [];
    const assignments = await db.select().from(extraDefinitionServices).where(
      inArray(extraDefinitionServices.extraDefinitionId, definitions.map((definition) => definition.id)),
    );
    const servicesByDefinition = new Map<number, number[]>();
    for (const assignment of assignments) {
      const serviceIds = servicesByDefinition.get(assignment.extraDefinitionId) ?? [];
      serviceIds.push(assignment.serviceId);
      servicesByDefinition.set(assignment.extraDefinitionId, serviceIds);
    }
    return definitions.map((definition) => ({
      ...definition,
      serviceIds: (servicesByDefinition.get(definition.id) ?? []).sort((left, right) => left - right),
    }));
  }

  async getExtraDefinition(id: number, locationId: number): Promise<ExtraDefinitionWithServices | undefined> {
    return (await this.getExtraDefinitions(locationId, { includeInactive: true }))
      .find((definition) => definition.id === id);
  }

  async createExtraDefinition(extra: CreateExtraDefinitionRequest): Promise<ExtraDefinitionWithServices> {
    const parsed = insertExtraDefinitionSchema.parse(extra);
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(424242, 1401)`);
      const { serviceIds = [], ...definitionValues } = parsed;
      const [lastDefinition] = await tx.select({ sortOrder: extraDefinitions.sortOrder })
        .from(extraDefinitions)
        .where(eq(extraDefinitions.locationId, parsed.locationId))
        .orderBy(desc(extraDefinitions.sortOrder), desc(extraDefinitions.id))
        .limit(1);
      const [created] = await tx.insert(extraDefinitions).values({
        ...definitionValues,
        name: parsed.name.trim(),
        sortOrder: parsed.sortOrder ?? ((lastDefinition?.sortOrder ?? -1) + 1),
        isActive: parsed.isActive ?? true,
      }).returning();
      if (serviceIds.length > 0) {
        await tx.insert(extraDefinitionServices).values(
          Array.from(new Set(serviceIds)).map((serviceId) => ({ extraDefinitionId: created.id, serviceId })),
        );
      }
      return { ...created, serviceIds: Array.from(new Set(serviceIds)).sort((a, b) => a - b) };
    });
  }

  async updateExtraDefinition(
    id: number,
    locationId: number,
    extra: UpdateExtraDefinitionRequest,
  ): Promise<ExtraDefinitionWithServices | undefined> {
    const existing = await this.getExtraDefinition(id, locationId);
    if (!existing) return undefined;
    const parsed = insertExtraDefinitionSchema.parse({ ...existing, ...updateExtraDefinitionSchema.parse(extra), locationId });
    return await db.transaction(async (tx) => {
      const { serviceIds = [], ...definitionValues } = parsed;
      const [updated] = await tx.update(extraDefinitions).set({
        ...definitionValues,
        name: parsed.name.trim(),
        updatedAt: new Date(),
      }).where(and(eq(extraDefinitions.id, id), eq(extraDefinitions.locationId, locationId))).returning();
      if (!updated) return undefined;
      await tx.delete(extraDefinitionServices).where(eq(extraDefinitionServices.extraDefinitionId, id));
      if (serviceIds.length > 0) {
        await tx.insert(extraDefinitionServices).values(
          Array.from(new Set(serviceIds)).map((serviceId) => ({ extraDefinitionId: id, serviceId })),
        );
      }
      return { ...updated, serviceIds: Array.from(new Set(serviceIds)).sort((a, b) => a - b) };
    });
  }

  async getInternalCostDefinitions(locationId: number, options?: { includeInactive?: boolean }) {
    const conditions = [eq(internalCostDefinitions.locationId, locationId)];
    if (!options?.includeInactive) conditions.push(eq(internalCostDefinitions.isActive, true));
    return await db.select().from(internalCostDefinitions).where(and(...conditions))
      .orderBy(internalCostDefinitions.sortOrder, internalCostDefinitions.id);
  }

  async getInternalCostDefinition(id: number, locationId: number) {
    const [definition] = await db.select().from(internalCostDefinitions).where(and(
      eq(internalCostDefinitions.id, id),
      eq(internalCostDefinitions.locationId, locationId),
    ));
    return definition;
  }

  async createInternalCostDefinition(cost: CreateInternalCostDefinitionRequest) {
    const parsed = insertInternalCostDefinitionSchema.parse(cost);
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(424242, 1402)`);
      const [last] = await tx.select({ sortOrder: internalCostDefinitions.sortOrder })
        .from(internalCostDefinitions).where(eq(internalCostDefinitions.locationId, parsed.locationId))
        .orderBy(desc(internalCostDefinitions.sortOrder), desc(internalCostDefinitions.id)).limit(1);
      const [created] = await tx.insert(internalCostDefinitions).values({
        ...parsed,
        name: parsed.name.trim(),
        description: parsed.description?.trim() || null,
        unitLabel: parsed.unitLabel.trim(),
        isActive: parsed.isActive ?? true,
        sortOrder: parsed.sortOrder ?? ((last?.sortOrder ?? -1) + 1),
      }).returning();
      return created;
    });
  }

  async updateInternalCostDefinition(id: number, locationId: number, cost: UpdateInternalCostDefinitionRequest) {
    const existing = await this.getInternalCostDefinition(id, locationId);
    if (!existing) return undefined;
    const parsed = insertInternalCostDefinitionSchema.parse({
      ...existing,
      ...updateInternalCostDefinitionSchema.parse(cost),
      locationId,
    });
    const [updated] = await db.update(internalCostDefinitions).set({
      ...parsed,
      name: parsed.name.trim(),
      description: parsed.description?.trim() || null,
      unitLabel: parsed.unitLabel.trim(),
      updatedAt: new Date(),
    }).where(and(eq(internalCostDefinitions.id, id), eq(internalCostDefinitions.locationId, locationId))).returning();
    return updated;
  }

  async getAppointments(barberId?: number, date?: string, locationId?: number): Promise<Appointment[]> {
    const conditions: SQL[] = [];
    if (barberId !== undefined) {
      conditions.push(eq(appointments.barberId, barberId));
    }
    if (locationId !== undefined) conditions.push(eq(appointments.locationId, locationId));
    
    if (date) {
      const { start, endExclusive } = getShopDateBounds(date);
      conditions.push(gte(appointments.startTime, start), lt(appointments.startTime, endExclusive));
    }

    if (conditions.length > 0) {
      return await db
        .select()
        .from(appointments)
        .where(and(...conditions))
        .orderBy(appointments.startTime);
    }

    return await db.select().from(appointments).orderBy(appointments.startTime);
  }

  async getAppointmentsByIds(ids: readonly number[], locationId: number): Promise<Appointment[]> {
    if (ids.length === 0) return [];
    return db.select().from(appointments)
      .where(and(eq(appointments.locationId, locationId), inArray(appointments.id, [...ids])))
      .orderBy(appointments.startTime);
  }

  async getAppointmentsForContact(phone: string, email: string, barberId?: number, locationId?: number): Promise<Appointment[]> {
    // Match a narrow set of candidates in PostgreSQL, including legacy local
    // and international phone formats. The caller still applies the existing
    // exact phone/name normalization and access checks.
    const contacts: SQL[] = [];
    if (phone) contacts.push(sql`right(regexp_replace(${appointments.customerPhone}, '[^0-9]', '', 'g'), 6) = right(${phone}, 6)`);
    if (email) contacts.push(sql`lower(${appointments.customerEmail}) = ${email}`);
    if (contacts.length === 0) return [];
    const conditions: SQL[] = [or(...contacts)!];
    if (barberId !== undefined) conditions.push(eq(appointments.barberId, barberId));
    if (locationId !== undefined) conditions.push(eq(appointments.locationId, locationId));
    return db.select().from(appointments).where(and(...conditions)).orderBy(appointments.startTime);
  }

  async getBookedAppointmentOccupancy(barberId?: number, startDate?: string, endDate?: string): Promise<BookedAppointmentOccupancy[]> {
    const conditions: SQL[] = [eq(appointments.status, "booked")];
    if (barberId !== undefined) conditions.push(eq(appointments.barberId, barberId));
    if (startDate) conditions.push(gte(appointments.startTime, getShopDateBounds(startDate).start));
    if (endDate) conditions.push(lt(appointments.startTime, getShopDateBounds(endDate).endExclusive));
    // A professional's occupation can span multiple locations. Keep the
    // existing global occupancy check, without transferring customer data.
    return db.select(bookedAppointmentOccupancyColumns).from(appointments)
      .where(and(...conditions)).orderBy(appointments.startTime);
  }

  async getAppointmentsRange(barberId?: number, startDate?: string, endDate?: string, locationId?: number): Promise<Appointment[]> {
    const conditions: SQL[] = [];
    if (barberId !== undefined) {
      conditions.push(eq(appointments.barberId, barberId));
    }
    if (locationId !== undefined) conditions.push(eq(appointments.locationId, locationId));

    if (startDate) {
      const { start } = getShopDateBounds(startDate);
      conditions.push(gte(appointments.startTime, start));
    }

    if (endDate) {
      const { endExclusive } = getShopDateBounds(endDate);
      conditions.push(lt(appointments.startTime, endExclusive));
    }

    if (conditions.length === 0) {
      return this.getAppointments();
    }

    return await db
      .select()
      .from(appointments)
      .where(and(...conditions))
      .orderBy(appointments.startTime);
  }

  async getAppointmentByToken(token: string): Promise<Appointment | undefined> {
    const [appointment] = await db.select().from(appointments).where(eq(appointments.cancelToken, token));
    return appointment;
  }

  async getAppointment(id: number): Promise<Appointment | undefined> {
    const [appointment] = await db.select().from(appointments).where(eq(appointments.id, id));
    return appointment;
  }

  async getAppointmentExtras(appointmentIds: number[]): Promise<AppointmentExtra[]> {
    const uniqueAppointmentIds = Array.from(new Set(appointmentIds));
    if (uniqueAppointmentIds.length === 0) return [];
    return await db.select().from(appointmentExtras)
      .where(inArray(appointmentExtras.appointmentId, uniqueAppointmentIds))
      .orderBy(appointmentExtras.appointmentId, appointmentExtras.position);
  }

  async getAppointmentInternalCosts(appointmentIds: number[]): Promise<AppointmentInternalCost[]> {
    const uniqueAppointmentIds = Array.from(new Set(appointmentIds));
    if (uniqueAppointmentIds.length === 0) return [];
    return await db.select().from(appointmentInternalCosts)
      .where(inArray(appointmentInternalCosts.appointmentId, uniqueAppointmentIds))
      .orderBy(appointmentInternalCosts.appointmentId, appointmentInternalCosts.position);
  }

  async getAppointmentAvailabilityWindows(appointmentIds: number[]): Promise<AppointmentAvailabilityWindow[]> {
    const uniqueAppointmentIds = Array.from(new Set(appointmentIds));
    if (uniqueAppointmentIds.length === 0) return [];
    return await db.select().from(appointmentAvailabilityWindows)
      .where(inArray(appointmentAvailabilityWindows.appointmentId, uniqueAppointmentIds))
      .orderBy(
        appointmentAvailabilityWindows.appointmentId,
        appointmentAvailabilityWindows.startTime,
        appointmentAvailabilityWindows.endTime,
      );
  }

  private async replaceAppointmentAvailabilityWindows(
    tx: Pick<typeof db, "delete" | "insert">,
    appointmentId: number,
    windows: readonly AppointmentAvailabilityWindowInput[],
  ) {
    await tx.delete(appointmentAvailabilityWindows)
      .where(eq(appointmentAvailabilityWindows.appointmentId, appointmentId));
    if (windows.length === 0) return;
    await tx.insert(appointmentAvailabilityWindows).values(windows.map((window) => ({
      appointmentId,
      startTime: toAppointmentDate(window.startTime),
      endTime: toAppointmentDate(window.endTime),
    })));
  }

  private async resolveAppointmentCompensationSnapshot(
    tx: Pick<typeof db, "select">,
    appointment: Pick<Appointment, "barberId" | "locationId" | "startTime">,
  ) {
    const rules = await tx.select().from(barberCompensationRules).where(and(
      eq(barberCompensationRules.barberId, appointment.barberId),
      eq(barberCompensationRules.locationId, appointment.locationId),
    )).orderBy(desc(barberCompensationRules.effectiveFrom), desc(barberCompensationRules.id));
    return createAppointmentCompensationSnapshot(getCompensationRuleForDate(
      rules,
      appointment.barberId,
      appointment.locationId,
      toAppointmentDate(appointment.startTime),
    ));
  }

  async createAppointment(appointment: CreateAppointmentStorageRequest): Promise<Appointment> {
    const [createdAppointment] = await this.createAppointments([appointment]);
    return createdAppointment;
  }

  async createAppointments(appointmentInputs: CreateAppointmentStorageRequest[]): Promise<Appointment[]> {
    if (appointmentInputs.length === 0) return [];

    try {
      return await db.transaction(async (tx) => {
        await this.lockAndValidateAppointmentScopes(tx, appointmentInputs);
        const sortedLockTargets = [...appointmentInputs].sort((left, right) => {
          if (left.barberId !== right.barberId) return left.barberId - right.barberId;
          return toAppointmentDate(left.startTime).getTime() - toAppointmentDate(right.startTime).getTime();
        });
        for (const appointment of sortedLockTargets) {
          await this.lockAppointmentOccupancy(tx, appointment);
        }

        const createdAppointments: Appointment[] = [];
        for (const appointment of appointmentInputs) {
          if (appointment.seriesId && (appointment.extras?.length ?? 0) > 0) {
            throw new AppointmentExtrasError(appointmentExtrasNotEditableCode);
          }
          const extraSnapshots = await this.resolveAppointmentExtraSnapshots(
            tx,
            appointment.locationId,
            appointment.serviceId,
            appointment.extras ?? [],
          );
          const normalizedWindows = normalizeAppointmentAvailabilityWindows(
            appointment,
            appointment.availabilityWindows,
          );
          await this.assertNoAppointmentConflict(tx, {
            ...appointment,
            availabilityWindows: normalizedWindows,
          });
          const {
            notificationEventType,
            reminderAvailableAt,
            extras: _extras,
            availabilityWindows: _availabilityWindows,
            bookingConsent, ...appointmentValues
          } = appointment;
          const notificationRevision = notificationEventType || reminderAvailableAt ? 1 : 0;
          const locationId = appointment.locationId ?? 1;
          const compensationSnapshot = appointment.status === "completed"
            ? await this.resolveAppointmentCompensationSnapshot(tx, {
                barberId: appointment.barberId,
                locationId,
                startTime: appointment.startTime,
              })
            : {};
          const [newAppointment] = await tx.insert(appointments).values({
            ...appointmentValues,
            ...compensationSnapshot,
            locationId,
            notificationRevision,
            whatsappOptInAt: appointment.whatsappOptIn
              ? appointment.whatsappOptInAt ?? new Date()
              : null,
          }).returning();
          if (bookingConsent) await tx.execute(recordBookingConsent(newAppointment, bookingConsent));
          if (extraSnapshots.length > 0) {
            await tx.insert(appointmentExtras).values(extraSnapshots.map((snapshot) => ({
              ...snapshot,
              appointmentId: newAppointment.id,
            })));
          }
          await this.replaceAppointmentAvailabilityWindows(tx, newAppointment.id, normalizedWindows);
          if (notificationEventType) {
            await tx.insert(appointmentNotificationEvents).values({
              appointmentId: newAppointment.id,
              eventType: notificationEventType,
              eventRevision: notificationRevision,
              eventKey: `appointment:${newAppointment.id}:confirmation:${notificationRevision}`,
              appointmentStartTime: toAppointmentDate(newAppointment.startTime),
              newStartTime: toAppointmentDate(newAppointment.startTime),
            });
          }
          if (reminderAvailableAt) {
            await tx.insert(appointmentNotificationEvents).values({
              appointmentId: newAppointment.id,
              eventType: "appointment_reminder_day_before",
              eventRevision: notificationRevision,
              eventKey: `appointment:${newAppointment.id}:reminder_day_before:${notificationRevision}`,
              availableAt: reminderAvailableAt,
              appointmentStartTime: toAppointmentDate(newAppointment.startTime),
            });
          }
          createdAppointments.push(newAppointment);
        }

        return createdAppointments;
      });
    } catch (error) {
      if (isAppointmentConflictError(error)) {
        throw new AppointmentConflictError();
      }
      throw error;
    }
  }

  async updateAppointment(
    id: number,
    appointment: Partial<Omit<Appointment, "id">>,
    expectedStatus?: AppointmentStatus,
    availabilityWindows?: AppointmentAvailabilityWindowInput[],
    guard?: AppointmentWriteGuard,
  ): Promise<Appointment | undefined> {
    try {
      return await db.transaction(async (tx) => {
        const appointmentConditions = [eq(appointments.id, id)];
        if (expectedStatus) {
          appointmentConditions.push(eq(appointments.status, expectedStatus));
        }
        const [current] = await tx
          .select()
          .from(appointments)
          .where(and(...appointmentConditions))
          .limit(1).for("update");

        if (!current || (guard && guard.revision !== current.editRevision)) return undefined;

        const candidate = {
          ...current,
          ...appointment,
        };
        const currentWindows = await tx.select().from(appointmentAvailabilityWindows)
          .where(eq(appointmentAvailabilityWindows.appointmentId, id))
          .orderBy(appointmentAvailabilityWindows.startTime, appointmentAvailabilityWindows.endTime);
        const startDelta = toAppointmentDate(candidate.startTime).getTime()
          - toAppointmentDate(current.startTime).getTime();
        const requestedWindows = availabilityWindows !== undefined
          ? availabilityWindows
          : startDelta !== 0
            ? shiftAppointmentAvailabilityWindows(currentWindows, startDelta)
            : currentWindows;
        const normalizedWindows = normalizeAppointmentAvailabilityWindows(candidate, requestedWindows);
        const windowsChanged = appointmentAvailabilityWindowsChanged(normalizedWindows, currentWindows);
        if (windowsChanged && (current.status !== "booked" || candidate.status !== "booked" || current.seriesId)) {
          throw new AppointmentAvailabilityWindowsError(appointmentAvailabilityWindowsNotEditableCode);
        }
        const compensationSnapshot = candidate.status === "completed" && !current.compensationModelSnapshot
          ? await this.resolveAppointmentCompensationSnapshot(tx, candidate)
          : {};

        if (shouldProtectAppointment(candidate.status)) {
          const introducesBookedOccupancy = current.status !== "booked"
            || candidate.barberId !== current.barberId
            || toAppointmentDate(candidate.startTime).getTime() !== toAppointmentDate(current.startTime).getTime();
          if (introducesBookedOccupancy) {
            await this.lockAndValidateAppointmentScopes(tx, [candidate]);
          }
          await this.lockAppointmentOccupancy(tx, candidate);
          await guard?.validate?.(tx, candidate);
          await this.assertNoAppointmentConflict(tx, { ...candidate, availabilityWindows: normalizedWindows }, id);
        }

        const [updated] = await tx
          .update(appointments)
          .set({ ...appointment, ...compensationSnapshot })
          .where(and(...appointmentConditions))
          .returning();
        if (updated && windowsChanged) {
          await this.replaceAppointmentAvailabilityWindows(tx, id, normalizedWindows);
        }
        if (updated && current.seriesId) {
          await tx.update(appointmentSeries).set({
            notificationRevision: sql`${appointmentSeries.notificationRevision} + 1`,
            updatedAt: new Date(),
          }).where(eq(appointmentSeries.id, current.seriesId));
        }
        return updated;
      });
    } catch (error) {
      if (isAppointmentConflictError(error)) {
        throw new AppointmentConflictError();
      }
      throw error;
    }
  }

  async updateAppointmentWithNotification(
    id: number,
    appointment: Partial<Omit<Appointment, "id">>,
    createNotificationEvent: boolean,
    expectedStatus?: AppointmentStatus,
    extras?: AppointmentExtraInput[],
    internalCosts?: AppointmentInternalCostInput[],
    availabilityWindows?: AppointmentAvailabilityWindowInput[],
    reminderAvailableAt?: Date | null,
    guard?: AppointmentWriteGuard,
  ): Promise<UpdateAppointmentWithNotificationResult | undefined> {
    try {
      return await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(-2, ${id})`);
        const appointmentConditions = [eq(appointments.id, id)];
        if (expectedStatus) appointmentConditions.push(eq(appointments.status, expectedStatus));
        const [current] = await tx.select().from(appointments)
          .where(and(...appointmentConditions)).limit(1).for("update");
        if (!current || (guard && guard.revision !== current.editRevision)) return undefined;

        const { notificationRevision: _ignoredRevision, ...safePatch } = appointment;
        if (safePatch.customerPhone !== undefined && safePatch.customerPhone !== current.customerPhone) {
          safePatch.whatsappOptIn = false;
          safePatch.whatsappOptInAt = null;
        }
        const changes = getAppointmentUpdateChanges(current, safePatch);
        const currentWindows = await tx.select().from(appointmentAvailabilityWindows)
          .where(eq(appointmentAvailabilityWindows.appointmentId, id))
          .orderBy(appointmentAvailabilityWindows.startTime, appointmentAvailabilityWindows.endTime);
        const requestedWindows = availabilityWindows !== undefined
          ? availabilityWindows
          : changes.startChanged
            ? shiftAppointmentAvailabilityWindows(
                currentWindows,
                toAppointmentDate(changes.candidate.startTime).getTime() - toAppointmentDate(current.startTime).getTime(),
              )
            : currentWindows;
        const normalizedWindows = normalizeAppointmentAvailabilityWindows(changes.candidate, requestedWindows);
        const windowsChanged = appointmentAvailabilityWindowsChanged(normalizedWindows, currentWindows);
        const compensationSnapshot = changes.candidate.status === "completed" && !current.compensationModelSnapshot
          ? await this.resolveAppointmentCompensationSnapshot(tx, changes.candidate)
          : {};
        const currentExtras = extras === undefined
          ? []
          : await tx.select().from(appointmentExtras)
              .where(eq(appointmentExtras.appointmentId, id))
              .orderBy(appointmentExtras.position);
        const requestedExtras = extras === undefined
          ? undefined
          : validateAppointmentExtraInputs(extras);
        const extrasChanged = requestedExtras !== undefined
          && appointmentExtrasSelectionChanged(requestedExtras, currentExtras);
        const currentInternalCosts = internalCosts === undefined ? [] : await tx.select()
          .from(appointmentInternalCosts)
          .where(eq(appointmentInternalCosts.appointmentId, id))
          .orderBy(appointmentInternalCosts.position);
        const requestedInternalCosts = internalCosts === undefined
          ? undefined
          : validateAppointmentInternalCostInputs(internalCosts);
        const internalCostsChanged = requestedInternalCosts !== undefined
          && appointmentInternalCostsSelectionChanged(requestedInternalCosts, currentInternalCosts);
        let replacementExtras: AppointmentExtraSnapshotInput[] = [];
        let replacementInternalCosts: AppointmentInternalCostSnapshotInput[] = [];
        if (extrasChanged) {
          if (current.status !== "booked" || changes.candidate.status !== "booked" || current.seriesId) {
            throw new AppointmentExtrasError(appointmentExtrasNotEditableCode);
          }
          replacementExtras = await this.resolveAppointmentExtraSnapshots(
            tx,
            current.locationId,
            changes.candidate.serviceId,
            requestedExtras,
            currentExtras,
          );
        }
        if (internalCostsChanged) {
          if (current.status !== "booked" || changes.candidate.status !== "booked" || current.seriesId) {
            throw new AppointmentInternalCostsError(appointmentInternalCostsNotEditableCode);
          }
          replacementInternalCosts = await this.resolveAppointmentInternalCostSnapshots(
            tx,
            current.locationId,
            requestedInternalCosts!,
            currentInternalCosts,
          );
        }
        if (windowsChanged
          && (current.status !== "booked" || changes.candidate.status !== "booked" || current.seriesId)) {
          throw new AppointmentAvailabilityWindowsError(appointmentAvailabilityWindowsNotEditableCode);
        }
        if (changes.changedFields.length === 0 && !extrasChanged && !internalCostsChanged && !windowsChanged) {
          return { appointment: current, notificationEvent: null };
        }

        if (shouldProtectAppointment(changes.candidate.status)) {
          const introducesBookedOccupancy = current.status !== "booked"
            || changes.barberChanged || changes.startChanged;
          if (introducesBookedOccupancy) {
            await this.lockAndValidateAppointmentScopes(tx, [changes.candidate]);
          }
          await this.lockAppointmentOccupancy(tx, changes.candidate);
          await guard?.validate?.(tx, changes.candidate);
          await this.assertNoAppointmentConflict(
            tx,
            { ...changes.candidate, availabilityWindows: normalizedWindows },
            id,
          );
        }

        const notificationContextChanged = changes.startChanged || changes.barberChanged
          || changes.serviceChanged || changes.serviceNameChanged || changes.durationChanged
          || changes.contactChanged || changes.deliveryPreferenceChanged
          || changes.statusChanged;
        const nextRevision = notificationContextChanged
          ? current.notificationRevision + 1
          : current.notificationRevision;
        let updated = current;
        if (changes.changedFields.length > 0 || extrasChanged || internalCostsChanged || windowsChanged) {
          const [updatedAppointment] = await tx.update(appointments).set({
            ...safePatch,
            ...compensationSnapshot,
            notificationRevision: nextRevision,
          }).where(and(...appointmentConditions)).returning();
          if (!updatedAppointment) return undefined;
          updated = updatedAppointment;
          if (updated.customerPhone !== current.customerPhone) {
            await tx.execute(sql`UPDATE ${sql.raw(notificationTable("appointment_channel_consents"))}
              SET contact_changed_at=clock_timestamp()
              WHERE appointment_id=${id} AND location_id=${current.locationId} AND contact_changed_at IS NULL`);
          }
        }
        if (extrasChanged) {
          await tx.delete(appointmentExtras).where(eq(appointmentExtras.appointmentId, id));
          if (replacementExtras.length > 0) {
            await tx.insert(appointmentExtras).values(replacementExtras.map((snapshot) => ({
              ...snapshot,
              appointmentId: id,
            })));
          }
        }
        if (internalCostsChanged) {
          await tx.delete(appointmentInternalCosts).where(eq(appointmentInternalCosts.appointmentId, id));
          if (replacementInternalCosts.length > 0) {
            await tx.insert(appointmentInternalCosts).values(replacementInternalCosts.map((snapshot) => ({
              ...snapshot,
              appointmentId: id,
            })));
          }
        }
        if (windowsChanged) {
          await this.replaceAppointmentAvailabilityWindows(tx, id, normalizedWindows);
        }

        if (current.seriesId && notificationContextChanged) {
          await tx.update(appointmentSeries).set({
            notificationRevision: sql`${appointmentSeries.notificationRevision} + 1`,
            updatedAt: new Date(),
          }).where(eq(appointmentSeries.id, current.seriesId));
        }

        const eventStartTime = toAppointmentDate(updated.startTime);
        let notificationEvent: AppointmentNotificationEvent | null = null;
        if (createNotificationEvent && changes.notificationEventType) {
          const eventLabel = changes.notificationEventType === "appointment_rescheduled"
            ? "rescheduled"
            : changes.notificationEventType === "appointment_updated"
              ? "updated"
              : "cancelled";
          [notificationEvent] = await tx.insert(appointmentNotificationEvents).values({
            appointmentId: id,
            eventType: changes.notificationEventType,
            eventRevision: nextRevision,
            eventKey: `appointment:${id}:${eventLabel}:${nextRevision}`,
            appointmentStartTime: eventStartTime,
            previousStartTime: changes.notificationEventType === "appointment_rescheduled"
              || changes.notificationEventType === "appointment_cancelled"
              ? toAppointmentDate(current.startTime)
              : null,
            newStartTime: changes.notificationEventType === "appointment_rescheduled"
              ? eventStartTime
              : null,
          }).returning();
        }
        if (notificationContextChanged && reminderAvailableAt && updated.status === "booked") {
          await tx.insert(appointmentNotificationEvents).values({
            appointmentId: id,
            eventType: "appointment_reminder_day_before",
            eventRevision: nextRevision,
            eventKey: `appointment:${id}:reminder_day_before:${nextRevision}`,
            availableAt: reminderAvailableAt,
            appointmentStartTime: eventStartTime,
          });
        }
        if (guard?.audit) await tx.insert(auditLogs).values(guard.audit);
        return { appointment: updated, notificationEvent };
      });
    } catch (error) {
      if (isAppointmentConflictError(error)) throw new AppointmentConflictError();
      throw error;
    }
  }

  async completeAppointment(request: CompleteAppointmentRequest): Promise<CompleteAppointmentResult | undefined> {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(-2, ${request.appointmentId})`);
      const [current] = await tx.select().from(appointments).where(and(
        eq(appointments.id, request.appointmentId),
        eq(appointments.status, "booked"),
      )).limit(1).for("update");
      if (!current || current.notificationRevision !== request.expectedRevision || (request.expectedEditRevision !== undefined && request.expectedEditRevision !== current.editRevision)) return undefined;
      if (current.seriesId && (request.extras.length > 0 || request.internalCosts.length > 0)) {
        throw new AppointmentExtrasError(appointmentExtrasNotAllowedForRecurringCode);
      }
      const [currentExtras, currentCosts] = await Promise.all([
        tx.select().from(appointmentExtras)
          .where(eq(appointmentExtras.appointmentId, current.id))
          .orderBy(appointmentExtras.position),
        tx.select().from(appointmentInternalCosts)
          .where(eq(appointmentInternalCosts.appointmentId, current.id))
          .orderBy(appointmentInternalCosts.position),
      ]);
      const extraSnapshots = await this.resolveAppointmentExtraSnapshots(
        tx,
        current.locationId,
        current.serviceId,
        request.extras,
        currentExtras,
      );
      const costSnapshots = await this.resolveAppointmentInternalCostSnapshots(
        tx,
        current.locationId,
        request.internalCosts,
        currentCosts,
      );
      const compensationSnapshot = current.compensationModelSnapshot
        ? {}
        : await this.resolveAppointmentCompensationSnapshot(tx, current);

      await tx.delete(appointmentExtras).where(eq(appointmentExtras.appointmentId, current.id));
      if (extraSnapshots.length > 0) {
        await tx.insert(appointmentExtras).values(extraSnapshots.map((snapshot) => ({
          ...snapshot,
          appointmentId: current.id,
        })));
      }
      await tx.delete(appointmentInternalCosts).where(eq(appointmentInternalCosts.appointmentId, current.id));
      if (costSnapshots.length > 0) {
        await tx.insert(appointmentInternalCosts).values(costSnapshots.map((snapshot) => ({
          ...snapshot,
          appointmentId: current.id,
        })));
      }
      const [appointment] = await tx.update(appointments).set({
        status: "completed",
        paymentMethod: request.paymentMethod,
        cancelledAt: null,
        ...compensationSnapshot,
        notificationRevision: current.notificationRevision + 1,
      }).where(and(
        eq(appointments.id, current.id),
        eq(appointments.status, "booked"),
        eq(appointments.notificationRevision, request.expectedRevision),
      )).returning();
      if (!appointment) return undefined;
      if (current.seriesId) {
        await tx.update(appointmentSeries).set({
          notificationRevision: sql`${appointmentSeries.notificationRevision} + 1`,
          updatedAt: new Date(),
        }).where(eq(appointmentSeries.id, current.seriesId));
      }
      if (request.auditLog) {
        await tx.insert(auditLogs).values({
          ...request.auditLog,
          locationId: request.auditLog.locationId ?? current.locationId,
          entityId: current.id,
        });
      }
      const finalCosts = await tx.select().from(appointmentInternalCosts)
        .where(eq(appointmentInternalCosts.appointmentId, current.id))
        .orderBy(appointmentInternalCosts.position);
      return {
        appointment,
        extras: extraSnapshots.map((snapshot) => ({ ...snapshot, appointmentId: current.id })),
        internalCosts: finalCosts,
      };
    });
  }

  async updateAppointmentStatus(
    id: number,
    status: AppointmentStatus,
    paymentMethod?: AppointmentPaymentMethod,
    guard?: AppointmentWriteGuard,
  ): Promise<Appointment | undefined> {
    const updateData: {
      status: AppointmentStatus;
      cancelledAt?: Date | null;
      paymentMethod?: AppointmentPaymentMethod;
    } = { status };
    if (status === "cancelled" || status === "late_cancelled") {
      updateData.cancelledAt = new Date();
    }
    if (status === "booked" || status === "completed") {
      updateData.cancelledAt = null;
    }
    updateData.paymentMethod = status === "completed" ? (paymentMethod || "pending") : "pending";

    const current = await this.getAppointment(id);
    if (!current) return undefined;
    return this.updateAppointment(id, { ...updateData, notificationRevision: current.notificationRevision + 1 }, undefined, undefined, guard);
  }

  async updateAppointmentStatusIfCurrent(
    id: number,
    currentStatus: AppointmentStatus,
    status: AppointmentStatus,
    paymentMethod?: AppointmentPaymentMethod,
    guard?: AppointmentWriteGuard,
  ): Promise<Appointment | undefined> {
    const updateData: {
      status: AppointmentStatus;
      cancelledAt?: Date | null;
      paymentMethod?: AppointmentPaymentMethod;
    } = { status };
    if (status === "cancelled" || status === "late_cancelled") {
      updateData.cancelledAt = new Date();
    }
    if (status === "booked" || status === "completed") {
      updateData.cancelledAt = null;
    }
    updateData.paymentMethod = status === "completed" ? (paymentMethod || "pending") : "pending";

    return db.transaction(async (tx) => {
      const [current] = await tx.select().from(appointments)
        .where(and(eq(appointments.id, id), eq(appointments.status, currentStatus))).limit(1).for("update");
      if (!current || (guard && guard.revision !== current.editRevision)) return undefined;
      const compensationSnapshot = status === "completed" && !current.compensationModelSnapshot
        ? await this.resolveAppointmentCompensationSnapshot(tx, current)
        : {};
      if (status === "booked" && current.status !== "booked") {
        const currentWindows = await tx.select().from(appointmentAvailabilityWindows)
          .where(eq(appointmentAvailabilityWindows.appointmentId, id))
          .orderBy(appointmentAvailabilityWindows.startTime, appointmentAvailabilityWindows.endTime);
        await this.lockAndValidateAppointmentScopes(tx, [current]);
        await this.lockAppointmentOccupancy(tx, current);
        await this.assertNoAppointmentConflict(tx, {
          ...current,
          status,
          availabilityWindows: currentWindows,
        }, id);
      }
      const [updated] = await tx
        .update(appointments)
        .set({ ...updateData, ...compensationSnapshot, notificationRevision: sql`${appointments.notificationRevision} + 1` })
        .where(and(eq(appointments.id, id), eq(appointments.status, currentStatus)))
        .returning();
      if (updated && current.seriesId) {
        await tx.update(appointmentSeries).set({
          notificationRevision: sql`${appointmentSeries.notificationRevision} + 1`,
          updatedAt: new Date(),
        }).where(eq(appointmentSeries.id, current.seriesId));
      }
      return updated;
    });
  }

  async getAdminByUsername(username: string): Promise<Admin | undefined> {
    const [admin] = await db.select().from(admins).where(eq(admins.username, username));
    return admin;
  }

  async createAdmin(admin: CreateAdminRequest): Promise<Admin> {
    const [newAdmin] = await db.insert(admins).values(admin).returning();
    return newAdmin;
  }

  async rescheduleAppointment(
    id: number,
    expectedRevision: number,
    startTime: Date,
    reminderAvailableAt?: Date | null,
    guard?: AppointmentWriteGuard,
  ): Promise<RescheduleAppointmentResult | undefined> {
    try {
      return await db.transaction(async (tx) => {
        // Serialize changes to the same appointment, including requests targeting different days.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(-2, ${id})`);
        const [current] = await tx
          .select()
          .from(appointments)
          .where(and(
            eq(appointments.id, id),
            eq(appointments.status, "booked"),
            eq(appointments.rescheduleRevision, expectedRevision),
          ))
          .limit(1).for("update");
        if (!current || (guard && guard.revision !== current.editRevision)) return undefined;

        const currentWindows = await tx.select().from(appointmentAvailabilityWindows)
          .where(eq(appointmentAvailabilityWindows.appointmentId, id))
          .orderBy(appointmentAvailabilityWindows.startTime, appointmentAvailabilityWindows.endTime);
        const shiftedWindows = shiftAppointmentAvailabilityWindows(
          currentWindows,
          startTime.getTime() - toAppointmentDate(current.startTime).getTime(),
        );
        const candidate = { ...current, startTime };
        const normalizedWindows = normalizeAppointmentAvailabilityWindows(candidate, shiftedWindows);
        await this.lockAndValidateAppointmentScopes(tx, [candidate]);
        await this.lockAppointmentOccupancy(tx, candidate);
        await guard?.validate?.(tx, candidate);
        await this.assertNoAppointmentConflict(tx, { ...candidate, availabilityWindows: normalizedWindows }, id);

        const nextRescheduleRevision = current.rescheduleRevision + 1;
        const nextRevision = current.notificationRevision + 1;
        const [updated] = await tx
          .update(appointments)
          .set({ startTime, rescheduleRevision: nextRescheduleRevision, notificationRevision: nextRevision })
          .where(and(
            eq(appointments.id, id),
            eq(appointments.status, "booked"),
            eq(appointments.rescheduleRevision, expectedRevision),
          ))
          .returning();
        if (!updated) return undefined;
        if (appointmentAvailabilityWindowsChanged(normalizedWindows, currentWindows)) {
          await this.replaceAppointmentAvailabilityWindows(tx, id, normalizedWindows);
        }
        if (current.seriesId) {
          await tx.update(appointmentSeries).set({
            notificationRevision: sql`${appointmentSeries.notificationRevision} + 1`,
            updatedAt: new Date(),
          }).where(eq(appointmentSeries.id, current.seriesId));
        }

        const eventKey = `appointment:${id}:rescheduled:${nextRevision}`;
        const [notificationEvent] = await tx
          .insert(appointmentNotificationEvents)
          .values({
            appointmentId: id,
            eventType: "appointment_rescheduled",
            eventRevision: nextRevision,
            eventKey,
            appointmentStartTime: startTime,
            previousStartTime: toAppointmentDate(current.startTime),
            newStartTime: startTime,
          })
          .returning();

        if (reminderAvailableAt) {
          await tx.insert(appointmentNotificationEvents).values({
            appointmentId: id,
            eventType: "appointment_reminder_day_before",
            eventRevision: nextRevision,
            eventKey: `appointment:${id}:reminder_day_before:${nextRevision}`,
            availableAt: reminderAvailableAt,
            appointmentStartTime: startTime,
          });
        }

        return { appointment: updated, notificationEvent };
      });
    } catch (error) {
      if (isAppointmentConflictError(error)) throw new AppointmentConflictError();
      throw error;
    }
  }

  async createRecurringAppointmentSeries(
    request: CreateRecurringAppointmentSeriesRequest,
  ): Promise<CreateRecurringAppointmentSeriesResult> {
    validateRecurringAppointmentSeriesRequest(request);
    try {
      return await db.transaction(async (tx) => {
        await this.lockAndValidateAppointmentScopes(tx, request.appointments);
        for (const appointment of [...request.appointments].sort((left, right) =>
          left.barberId - right.barberId || toAppointmentDate(left.startTime).getTime() - toAppointmentDate(right.startTime).getTime())) {
          await this.lockAppointmentOccupancy(tx, appointment);
        }

        const [series] = await tx.insert(appointmentSeries).values({
          ...request.series,
          notificationRevision: 1,
          status: "active",
        }).returning();
        const createdAppointments: Appointment[] = [];
        for (let occurrenceIndex = 0; occurrenceIndex < request.appointments.length; occurrenceIndex += 1) {
          const appointment = request.appointments[occurrenceIndex];
          await this.assertNoAppointmentConflict(tx, appointment);
          const { notificationEventType: _notificationEventType, reminderAvailableAt, bookingConsent, ...values } = appointment;
          const [created] = await tx.insert(appointments).values({
            ...values,
            notificationRevision: reminderAvailableAt ? 1 : 0,
            whatsappOptInAt: values.whatsappOptIn ? values.whatsappOptInAt ?? new Date() : null,
            seriesId: series.id,
            seriesOccurrenceIndex: occurrenceIndex,
          }).returning();
          if (bookingConsent) await tx.execute(recordBookingConsent(created, bookingConsent));
          createdAppointments.push(created);
          if (reminderAvailableAt) {
            await tx.insert(appointmentNotificationEvents).values({
              appointmentId: created.id,
              eventType: "appointment_reminder_day_before",
              eventRevision: created.notificationRevision,
              eventKey: `appointment:${created.id}:reminder_day_before:${created.notificationRevision}`,
              availableAt: reminderAvailableAt,
              appointmentStartTime: toAppointmentDate(created.startTime),
            });
          }
        }
        const payloadSnapshot = buildRecurringNotificationSnapshot(request, createdAppointments);
        const [notificationEvent] = await tx.insert(appointmentNotificationEvents).values({
          appointmentId: null,
          seriesId: series.id,
          eventType: "appointment_recurring_confirmation",
          eventRevision: series.notificationRevision,
          eventKey: `series:${series.id}:recurring_confirmation:${series.notificationRevision}`,
          appointmentStartTime: request.series.firstStartTime,
          payloadSnapshot,
        }).returning();
        return { series, appointments: createdAppointments, notificationEvent };
      });
    } catch (error) {
      if (isAppointmentConflictError(error)) throw new AppointmentConflictError();
      throw error;
    }
  }

  async getAppointmentSeries(id: string): Promise<AppointmentSeries | undefined> {
    const [series] = await db.select().from(appointmentSeries).where(eq(appointmentSeries.id, id)).limit(1);
    return series;
  }

  async getAppointmentSeriesAppointments(id: string): Promise<Appointment[]> {
    return db.select().from(appointments).where(eq(appointments.seriesId, id)).orderBy(appointments.seriesOccurrenceIndex);
  }

  async cancelAppointment(
    id: number,
    expectedStatus: "booked",
    status: "cancelled" | "late_cancelled",
    guard?: AppointmentWriteGuard,
  ): Promise<CancelAppointmentResult | undefined> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(-2, ${id})`);
      const [current] = await tx.select().from(appointments).where(and(
        eq(appointments.id, id),
        eq(appointments.status, expectedStatus),
      )).limit(1).for("update");
      if (guard && current?.editRevision !== guard.revision) return undefined;
      if (!current) return undefined;

      const nextRevision = current.notificationRevision + 1;
      const [updated] = await tx.update(appointments).set({
        status,
        cancelledAt: new Date(),
        paymentMethod: "pending",
        notificationRevision: nextRevision,
      }).where(and(eq(appointments.id, id), eq(appointments.status, expectedStatus))).returning();
      if (!updated) return undefined;
      if (current.seriesId) {
        await tx.update(appointmentSeries).set({
          notificationRevision: sql`${appointmentSeries.notificationRevision} + 1`,
          updatedAt: new Date(),
        }).where(eq(appointmentSeries.id, current.seriesId));
      }

      const [notificationEvent] = await tx.insert(appointmentNotificationEvents).values({
        appointmentId: id,
        eventType: "appointment_cancelled",
        eventRevision: nextRevision,
        eventKey: `appointment:${id}:cancelled:${nextRevision}`,
        appointmentStartTime: toAppointmentDate(current.startTime),
        previousStartTime: toAppointmentDate(current.startTime),
      }).returning();
      return { appointment: updated, notificationEvent };
    });
  }

  async updateAdminPassword(id: number, password: string): Promise<void> {
    await db.update(admins).set({ password }).where(eq(admins.id, id));
  }

  async getBlacklist(locationId: number): Promise<Blacklist[]> {
    return await db
      .select()
      .from(blacklist)
      .where(eq(blacklist.locationId, locationId))
      .orderBy(blacklist.createdAt);
  }

  async addToBlacklist(data: InsertBlacklist): Promise<Blacklist> {
    const [entry] = await db.insert(blacklist).values(data).returning();
    return entry;
  }

  async removeFromBlacklist(id: number, locationId: number): Promise<void> {
    await db.delete(blacklist).where(and(
      eq(blacklist.id, id),
      eq(blacklist.locationId, locationId),
    ));
  }

  async isBlacklisted(locationId: number, email?: string, phone?: string): Promise<boolean> {
    const hasPhone = Boolean(phone?.replace(/\D/g, ""));
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail && !hasPhone) return false;

    const entries = await db
      .select()
      .from(blacklist)
      .where(eq(blacklist.locationId, locationId));
    return entries.some((entry) =>
      (hasPhone && supportedPhonesMatch(entry.phone, phone)) ||
      (normalizedEmail && normalizeEmail(entry.email) === normalizedEmail),
    );
  }

  async getShopAvailability(locationId?: number): Promise<ShopAvailability[]> {
    return await db
      .select()
      .from(shopAvailability)
      .where(locationId === undefined ? undefined : eq(shopAvailability.locationId, locationId))
      .orderBy(shopAvailability.dayOfWeek, shopAvailability.startTime);
  }

  async replaceShopAvailability(rows: CreateShopAvailabilityRequest[], locationId = 1): Promise<ShopAvailability[]> {
    return await db.transaction(async (tx) => {
      await tx.select({ id: locations.id }).from(locations).where(eq(locations.id, locationId)).for("update");
      await tx.delete(shopAvailability).where(eq(shopAvailability.locationId, locationId));

      if (rows.length === 0) {
        return [];
      }

      return await tx.insert(shopAvailability).values(rows.map((row) => ({ ...row, locationId }))).returning();
    });
  }

  async getBarberAvailability(barberId: number, locationId?: number): Promise<BarberAvailability[]> {
    return await db
      .select()
      .from(barberAvailability)
      .where(and(
        eq(barberAvailability.barberId, barberId),
        ...(locationId === undefined ? [] : [eq(barberAvailability.locationId, locationId)]),
      ))
      .orderBy(barberAvailability.dayOfWeek, barberAvailability.startTime);
  }

  async getAllBarberAvailability(locationId?: number): Promise<BarberAvailability[]> {
    return await db
      .select()
      .from(barberAvailability)
      .where(locationId === undefined ? undefined : eq(barberAvailability.locationId, locationId))
      .orderBy(barberAvailability.barberId, barberAvailability.dayOfWeek, barberAvailability.startTime);
  }

  async replaceBarberAvailability(
    barberId: number,
    rows: Omit<CreateBarberAvailabilityRequest, "barberId">[],
    locationId = 1,
  ): Promise<BarberAvailability[]> {
    return await db.transaction(async (tx) => {
      await tx.select({ id: locations.id }).from(locations).where(eq(locations.id, locationId)).for("update");
      await tx.delete(barberAvailability).where(and(
        eq(barberAvailability.barberId, barberId),
        eq(barberAvailability.locationId, locationId),
      ));

      if (rows.length === 0) {
        return [];
      }

      return await tx
        .insert(barberAvailability)
        .values(rows.map((row) => ({ ...row, barberId, locationId })))
        .returning();
    });
  }

  async getAllBarberServices(locationId: number): Promise<BarberService[]> {
    return await db
      .select()
      .from(barberServices)
      .where(eq(barberServices.locationId, locationId))
      .orderBy(barberServices.barberId, barberServices.serviceId);
  }

  async getBarberServiceIds(barberId: number, locationId: number): Promise<number[]> {
    const rows = await db
      .select({ serviceId: barberServices.serviceId })
      .from(barberServices)
      .where(and(
        eq(barberServices.barberId, barberId),
        eq(barberServices.locationId, locationId),
      ))
      .orderBy(barberServices.serviceId);

    return rows.map((row) => row.serviceId);
  }

  async replaceBarberServices(barberId: number, locationId: number, serviceIds: number[]): Promise<BarberService[]> {
    return await db.transaction(async (tx) => {
      await tx.delete(barberServices).where(and(
        eq(barberServices.barberId, barberId),
        eq(barberServices.locationId, locationId),
      ));

      const uniqueServiceIds = Array.from(new Set(serviceIds));
      if (uniqueServiceIds.length === 0) {
        return [];
      }

      return await tx
        .insert(barberServices)
        .values(uniqueServiceIds.map((serviceId) => ({
          barberId,
          serviceId,
          locationId,
        } satisfies CreateBarberServiceRequest)))
        .returning();
    });
  }

  async assignBarberToLocationWithServices(
    barberId: number,
    locationId: number,
    serviceIds: number[],
  ): Promise<BarberService[]> {
    return await db.transaction(async (tx) => {
      await tx.insert(barberLocations)
        .values({ barberId, locationId, isActive: true })
        .onConflictDoUpdate({
          target: [barberLocations.barberId, barberLocations.locationId],
          set: { isActive: true },
        });
      await tx.delete(barberServices).where(and(
        eq(barberServices.barberId, barberId),
        eq(barberServices.locationId, locationId),
      ));
      const uniqueServiceIds = Array.from(new Set(serviceIds));
      if (uniqueServiceIds.length === 0) return [];
      return await tx.insert(barberServices)
        .values(uniqueServiceIds.map((serviceId) => ({ barberId, serviceId, locationId })))
        .returning();
    });
  }

  async createBarberInvite(invite: CreateBarberInviteRequest): Promise<BarberInvite> {
    const [newInvite] = await db.insert(barberInvites).values(invite).returning();
    return newInvite;
  }

  async createBarberInviteReplacingActive(invite: CreateBarberInviteRequest): Promise<BarberInvite> {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${invite.barberId}, -1)`);
      await tx
        .update(barberInvites)
        .set({ usedAt: new Date() })
        .where(and(eq(barberInvites.barberId, invite.barberId), isNull(barberInvites.usedAt)));
      const [newInvite] = await tx.insert(barberInvites).values(invite).returning();
      return newInvite;
    });
  }

  async getBarberInviteByToken(token: string): Promise<BarberInvite | undefined> {
    const [invite] = await db.select().from(barberInvites).where(eq(barberInvites.token, token));
    return invite;
  }

  async markBarberInviteUsed(id: number): Promise<BarberInvite | undefined> {
    const [updated] = await db
      .update(barberInvites)
      .set({ usedAt: new Date() })
      .where(eq(barberInvites.id, id))
      .returning();
    return updated;
  }

  async invalidateBarberInvites(barberId: number): Promise<void> {
    await db
      .update(barberInvites)
      .set({ usedAt: new Date() })
      .where(and(eq(barberInvites.barberId, barberId), isNull(barberInvites.usedAt)));
  }

  async acceptBarberInvite(inviteId: number, barberId: number, password: string): Promise<Barber | undefined> {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const [claimedInvite] = await tx
        .update(barberInvites)
        .set({ usedAt: now })
        .where(and(
          eq(barberInvites.id, inviteId),
          eq(barberInvites.barberId, barberId),
          isNull(barberInvites.usedAt),
          gt(barberInvites.expiresAt, now),
        ))
        .returning();
      if (!claimedInvite) return undefined;

      const [updatedBarber] = await tx
        .update(barbers)
        .set({ password })
        .where(eq(barbers.id, barberId))
        .returning();
      if (!updatedBarber) {
        throw new Error("Barber not found while accepting invite");
      }
      return updatedBarber;
    });
  }

  async getCustomerNoteByIdentity(identity: CustomerNoteIdentityInput): Promise<CustomerNote | undefined> {
    const { where } = customerNoteIdentityWhere(identity);
    const matches = await db
      .select()
      .from(customerNotes)
      .where(where)
      .limit(2);
    if (matches.length > 1) throw new CustomerNoteIdentityConflictError();
    return matches[0];
  }

  async upsertCustomerNote(note: UpsertCustomerNoteInput): Promise<CustomerNote> {
    const { normalized, where } = customerNoteIdentityWhere(note);
    return db.transaction(async (tx) => {
      const matches = await tx.select().from(customerNotes).where(where).limit(2);
      if (matches.length > 1) throw new CustomerNoteIdentityConflictError();

      const now = new Date();
      const existing = matches[0];
      if (existing) {
        const phone = existing.phone || normalized.phone;
        const email = existing.emailKey ? existing.email : normalized.email;
        const emailKey = existing.emailKey || normalized.email;
        const [savedNote] = await tx
          .update(customerNotes)
          .set({ phone, email, emailKey, notes: note.notes || "", updatedAt: now })
          .where(eq(customerNotes.id, existing.id))
          .returning();
        return savedNote;
      }

      const [savedNote] = await tx
        .insert(customerNotes)
        .values({
          locationId: normalized.locationId,
          phone: normalized.phone,
          customerNameKey: normalized.customerNameKey,
          email: normalized.email,
          emailKey: normalized.email,
          notes: note.notes || "",
          updatedAt: now,
        })
        .returning();
      return savedNote;
    });
  }

  async getAuditLogs(limit = 50, locationId?: number): Promise<AuditLog[]> {
    return await db
      .select()
      .from(auditLogs)
      .where(locationId === undefined ? undefined : eq(auditLogs.locationId, locationId))
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(limit);
  }

  async createAuditLog(log: CreateAuditLogRequest): Promise<AuditLog> {
    const [entry] = await db.insert(auditLogs).values(log).returning();
    return entry;
  }

  async getBarberCompensationRules(barberId?: number, locationId?: number): Promise<BarberCompensationRule[]> {
    const conditions = [
      ...(barberId === undefined ? [] : [eq(barberCompensationRules.barberId, barberId)]),
      ...(locationId === undefined ? [] : [eq(barberCompensationRules.locationId, locationId)]),
    ];
    return await db
      .select()
      .from(barberCompensationRules)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(
        barberCompensationRules.barberId,
        barberCompensationRules.locationId,
        desc(barberCompensationRules.effectiveFrom),
        desc(barberCompensationRules.id),
      );
  }

  async createBarberCompensationRule(rule: CreateBarberCompensationRuleRequest): Promise<BarberCompensationRule> {
    const [created] = await db.insert(barberCompensationRules).values(rule).returning();
    return created;
  }

  async getBusinessExpenses(filters: {
    startDate?: string;
    endDate?: string;
    category?: string;
    locationId?: number;
    timeZone?: string;
  } = {}): Promise<BusinessExpense[]> {
    const conditions: SQL[] = [];
    if (filters.locationId !== undefined) conditions.push(eq(businessExpenses.locationId, filters.locationId));

    if (filters.startDate) {
      const { start } = filters.timeZone
        ? getCalendarDateBounds(filters.startDate, filters.timeZone)
        : getShopDateBounds(filters.startDate);
      conditions.push(gte(businessExpenses.expenseDate, start));
    }

    if (filters.endDate) {
      const { endExclusive } = filters.timeZone
        ? getCalendarDateBounds(filters.endDate, filters.timeZone)
        : getShopDateBounds(filters.endDate);
      conditions.push(lt(businessExpenses.expenseDate, endExclusive));
    }

    if (filters.category && filters.category !== "all") {
      conditions.push(eq(businessExpenses.category, filters.category as any));
    }

    const query = db
      .select()
      .from(businessExpenses)
      .orderBy(desc(businessExpenses.expenseDate), desc(businessExpenses.id));

    if (conditions.length === 0) return await query;

    return await db
      .select()
      .from(businessExpenses)
      .where(and(...conditions))
      .orderBy(desc(businessExpenses.expenseDate), desc(businessExpenses.id));
  }

  async createBusinessExpense(expense: CreateBusinessExpenseRequest): Promise<BusinessExpense> {
    const [created] = await db.insert(businessExpenses).values(expense).returning();
    return created;
  }

  async updateBusinessExpense(id: number, expense: Partial<CreateBusinessExpenseRequest>): Promise<BusinessExpense | undefined> {
    const [updated] = await db
      .update(businessExpenses)
      .set({ ...expense, updatedAt: new Date() })
      .where(eq(businessExpenses.id, id))
      .returning();
    return updated;
  }

  async deleteBusinessExpense(id: number): Promise<void> {
    await db.delete(businessExpenses).where(eq(businessExpenses.id, id));
  }

  async createWhatsappMessage(message: CreateWhatsappMessageRequest): Promise<WhatsappMessage> {
    const [created] = await db.insert(whatsappMessages).values(message).returning();
    return created;
  }

  async getAppointmentNotificationEvent(id: number): Promise<AppointmentNotificationEvent | undefined> {
    const [event] = await db
      .select()
      .from(appointmentNotificationEvents)
      .where(eq(appointmentNotificationEvents.id, id))
      .limit(1);
    return event;
  }

  async getAppointmentNotificationEvents(appointmentId: number): Promise<AppointmentNotificationEvent[]> {
    return db.select().from(appointmentNotificationEvents)
      .where(eq(appointmentNotificationEvents.appointmentId, appointmentId))
      .orderBy(appointmentNotificationEvents.eventRevision, appointmentNotificationEvents.id);
  }

  async getAppointmentNotificationEventByProviderId(providerMessageId: string): Promise<AppointmentNotificationEvent | undefined> {
    const [event] = await db.select().from(appointmentNotificationEvents)
      .where(eq(appointmentNotificationEvents.providerMessageId, providerMessageId)).limit(1);
    return event;
  }

  async claimAppointmentNotificationEvent(
    id: number,
    availableBefore = new Date(),
    includeReminders = true,
  ): Promise<AppointmentNotificationEvent | undefined> {
    const [event] = await db
      .update(appointmentNotificationEvents)
      .set({ processingStartedAt: new Date(), updatedAt: new Date() })
      .where(and(
        eq(appointmentNotificationEvents.id, id),
        isNull(appointmentNotificationEvents.processingStartedAt),
        isNull(appointmentNotificationEvents.processingCompletedAt),
        sql.raw(`NOT ${qaLegacyEventSuppressedSql(beautyQaTable, "appointment_notification_events")}`),
        lte(appointmentNotificationEvents.availableAt, availableBefore),
        includeReminders
          ? sql`true`
          : sql`${appointmentNotificationEvents.eventType} <> 'appointment_reminder_day_before'`,
      ))
      .returning();
    return event;
  }

  async claimNextAppointmentNotificationEvent(
    leaseBefore: Date,
    includeUnattemptedWhatsappOptIn = true,
    availableBefore = new Date(),
    includeReminders = true,
    includeSmsFallback = false,
  ): Promise<AppointmentNotificationEvent | undefined> {
    return db.transaction(async (tx) => {
      const candidates = await tx.execute(sql`
        SELECT ane.id FROM ${appointmentNotificationEvents} AS ane
        LEFT JOIN ${appointments} AS appt ON appt.id = ane.appointment_id
        WHERE (ane.processing_completed_at IS NULL OR (
          ane.email_attempted_at IS NULL AND ane.webhook_fallback_claimed_at IS NULL
          AND ((ane.email_status = 'pending' AND ane.whatsapp_status = 'failed' AND ane.provider_message_id IS NOT NULL
            ${includeSmsFallback ? sql`AND NOT EXISTS (
              SELECT 1 FROM ${sql.raw(beautyQaTable("appointment_sms_attempts"))} sms
              WHERE sms.event_id = ane.id AND sms.status NOT IN ('failed', 'skipped')
            )` : sql.empty()})
            ${includeSmsFallback ? sql`OR (ane.email_status IN ('not_needed', 'pending') AND ane.whatsapp_status IN ('failed', 'skipped')
              AND EXISTS (
                SELECT 1 FROM ${sql.raw(beautyQaTable("appointment_sms_attempts"))} sms
                WHERE sms.event_id = ane.id AND sms.status IN ('failed', 'skipped')
              )
              AND NOT EXISTS (
                SELECT 1 FROM ${appointmentCommunicationFollowups} f WHERE f.appointment_notification_event_id = ane.id
              )
              AND NOT EXISTS (
                SELECT 1 FROM ${metaWebhookReceipts} r WHERE r.provider_message_id = ane.provider_message_id
                  AND r.status IN ('delivered', 'read')
              ))` : sql.empty()})
        ))
          AND NOT ${sql.raw(qaLegacyEventSuppressedSql(beautyQaTable, "ane"))}
          AND ane.available_at <= ${utcTimestampParameter(availableBefore)}::timestamp
          AND (${includeReminders} OR ane.event_type <> 'appointment_reminder_day_before')
          AND (ane.processing_started_at IS NULL OR ane.processing_started_at < ${utcTimestampParameter(leaseBefore)}::timestamp)
          AND (ane.series_id IS NOT NULL OR ${includeUnattemptedWhatsappOptIn} OR appt.whatsapp_opt_in = false OR ane.whatsapp_attempted_at IS NOT NULL)
        ORDER BY ane.id
        FOR UPDATE OF ane SKIP LOCKED
        LIMIT 1
      `);
      const row = candidates.rows[0] as { id?: number } | undefined;
      if (!row?.id) return undefined;
      const [event] = await tx.update(appointmentNotificationEvents)
        .set({ processingStartedAt: new Date(), updatedAt: new Date() })
        .where(eq(appointmentNotificationEvents.id, Number(row.id))).returning();
      return event;
    });
  }

  async startReservedNotificationWhatsapp<T>(
    id: number, expected: Pick<Appointment, "customerPhone" | "customerName" | "cancelToken">, submit: () => Promise<T>,
  ): Promise<{ result: Promise<T> } | undefined> {
    return db.transaction(async (tx) => {
      // The booking, manual-contact and SMS paths lock the appointment first.
      await tx.execute(sql`
        SELECT a.id FROM ${appointments} a JOIN ${appointmentNotificationEvents} e ON e.appointment_id = a.id
        WHERE e.id = ${id} FOR UPDATE OF a
      `);
      const [reserved] = await tx.select({ id: appointmentNotificationEvents.id }).from(appointmentNotificationEvents)
        .where(and(eq(appointmentNotificationEvents.id, id), eq(appointmentNotificationEvents.whatsappStatus, "pending"),
          sql`${appointmentNotificationEvents.whatsappAttemptedAt} IS NOT NULL`,
          sql`${appointmentNotificationEvents.providerStatus} IS DISTINCT FROM 'META_SUBMISSION_STARTED'`))
        .for("update");
      if (!reserved) return undefined;
      const { rows: [state] } = await tx.execute<{ current: boolean; blocked: boolean }>(sql`
        SELECT EXISTS (
          SELECT FROM ${appointments} a WHERE a.id=e.appointment_id
            AND a.notification_revision=e.event_revision AND a.start_time=e.appointment_start_time
            AND a.whatsapp_opt_in AND a.customer_phone=${expected.customerPhone}
            AND a.customer_name=${expected.customerName} AND a.cancel_token=${expected.cancelToken}
            AND CASE WHEN e.event_type='appointment_cancelled' THEN a.status IN ('cancelled', 'late_cancelled')
              ELSE a.status='booked' END
        ) AS current,
        ${sql.raw(notificationManualContactSql("e"))} OR ${sql.raw(notificationSuppressedSql("e"))} AS blocked
        FROM ${appointmentNotificationEvents} e WHERE e.id=${id}
      `);
      if (!state?.current || state.blocked) {
        const reason = state?.blocked ? "COMMUNICATION_SUPPRESSED" : "STALE_EVENT";
        await tx.update(appointmentNotificationEvents).set({
          whatsappStatus: "skipped", errorCode: reason,
          emailStatus: "skipped", emailErrorCode: reason, updatedAt: new Date(),
        }).where(eq(appointmentNotificationEvents.id, id));
        return undefined;
      }
      // On entry the claim is already committed. Release the locks without
      // waiting for the external response; a restart never reuses the claim.
      await tx.update(appointmentNotificationEvents).set({ providerStatus: "META_SUBMISSION_STARTED" })
        .where(eq(appointmentNotificationEvents.id, id));
      return { result: submit() };
    });
  }

  async claimAppointmentNotificationWhatsappAttempt(id: number): Promise<AppointmentNotificationEvent | undefined> {
    const [event] = await db.update(appointmentNotificationEvents)
      .set({ whatsappAttemptedAt: new Date(), updatedAt: new Date() })
      .where(and(
        eq(appointmentNotificationEvents.id, id),
        eq(appointmentNotificationEvents.whatsappStatus, "pending"),
        isNull(appointmentNotificationEvents.whatsappAttemptedAt),
        sql.raw(`NOT ${qaLegacyEventSuppressedSql(beautyQaTable, "appointment_notification_events")}`),
      ))
      .returning();
    return event;
  }

  async claimAppointmentNotificationEmail(id: number, skipReason?: string): Promise<AppointmentNotificationEvent | undefined> {
    const now = new Date();
    const [event] = await db.update(appointmentNotificationEvents)
      .set({
        emailStatus: skipReason ? "skipped" : "sending",
        emailErrorCode: skipReason ?? null,
        emailAttemptedAt: skipReason ? null : now,
        webhookFallbackClaimedAt: sql`CASE WHEN ${appointmentNotificationEvents.emailStatus} = 'pending'
          THEN ${utcTimestampParameter(now)}::timestamp ELSE ${appointmentNotificationEvents.webhookFallbackClaimedAt} END`,
        updatedAt: now,
      })
      .where(and(
        eq(appointmentNotificationEvents.id, id),
        inArray(appointmentNotificationEvents.whatsappStatus, ["failed", "skipped"]),
        inArray(appointmentNotificationEvents.emailStatus, ["not_needed", "pending"]),
        isNull(appointmentNotificationEvents.emailAttemptedAt),
        isNull(appointmentNotificationEvents.webhookFallbackClaimedAt),
        sql`NOT EXISTS (
          SELECT 1 FROM ${appointmentCommunicationFollowups}
          WHERE ${appointmentCommunicationFollowups.appointmentNotificationEventId} = ${appointmentNotificationEvents.id}
        )`,
        sql`NOT EXISTS (
          SELECT 1 FROM ${metaWebhookReceipts}
          WHERE ${metaWebhookReceipts.providerMessageId} = ${appointmentNotificationEvents.providerMessageId}
            AND ${metaWebhookReceipts.status} IN ('delivered', 'read')
        )`,
        sql.raw(`NOT ${qaLegacyEventSuppressedSql(beautyQaTable, "appointment_notification_events")}`),
      ))
      .returning();
    return event;
  }

  async hasAppointmentNotificationManualContact(id: number): Promise<boolean> {
    const [contact] = await db.select({ id: appointmentCommunicationFollowups.appointmentNotificationEventId })
      .from(appointmentCommunicationFollowups)
      .where(eq(appointmentCommunicationFollowups.appointmentNotificationEventId, id)).limit(1);
    return Boolean(contact);
  }

  async startReservedAppointmentNotificationEmail<T>(
    id: number, eligibilityError: string | undefined, submit: () => Promise<T>, expectedEmail?: string,
  ): Promise<{ result: Promise<T> } | undefined> {
    return db.transaction(async (tx) => {
      if (expectedEmail !== undefined) {
        await tx.execute(sql`
          SELECT a.id FROM ${appointments} a JOIN ${appointmentNotificationEvents} e ON e.appointment_id = a.id
          WHERE e.id = ${id} FOR UPDATE OF a
        `);
      }
      // The Admin holds this same row lock until the manual contact and its audit are committed.
      const [reserved] = await tx.select({ id: appointmentNotificationEvents.id })
        .from(appointmentNotificationEvents)
        .where(and(eq(appointmentNotificationEvents.id, id), eq(appointmentNotificationEvents.emailStatus, "sending")))
        .for("update");
      if (!reserved) return undefined;
      // Read after acquiring the lock: a contact that committed while we waited must be visible.
      const [state] = await tx.select({
        manualContact: sql<boolean>`EXISTS (
          SELECT 1 FROM ${appointmentCommunicationFollowups}
          WHERE ${appointmentCommunicationFollowups.appointmentNotificationEventId} = ${id}
        )`,
        delivered: sql<boolean>`ane.whatsapp_status IN ('delivered', 'read') OR EXISTS (
          SELECT 1 FROM ${metaWebhookReceipts}
          WHERE ${metaWebhookReceipts.providerMessageId} = ane.provider_message_id
            AND ${metaWebhookReceipts.status} IN ('delivered', 'read')
        )`,
        current: sql<boolean>`ane.appointment_id IS NULL OR EXISTS (
          SELECT 1 FROM ${appointments} AS appt
          WHERE appt.id = ane.appointment_id AND appt.notification_revision = ane.event_revision
            AND appt.start_time = ane.appointment_start_time
            ${expectedEmail === undefined ? sql.empty() : sql`AND btrim(appt.customer_email) = ${expectedEmail}`}
            AND CASE WHEN ane.event_type = 'appointment_cancelled' THEN appt.status IN ('cancelled', 'late_cancelled')
              ELSE appt.status = 'booked' END
        )`,
        qaSuppressed: sql<boolean>`${sql.raw(qaLegacyEventSuppressedSql(beautyQaTable, "ane"))}`,
      }).from(sql`${appointmentNotificationEvents} AS ane`).where(sql`ane.id = ${id}`);
      if (!state || state.qaSuppressed) return undefined;
      const skipReason = state.manualContact ? "MANUAL_CONTACT_RECORDED" :
        state.delivered ? "WHATSAPP_DELIVERED" : !state.current ? "STALE_EVENT" : eligibilityError;
      if (skipReason) {
        await tx.update(appointmentNotificationEvents).set({
          emailStatus: "skipped", emailErrorCode: skipReason, emailAttemptedAt: null, updatedAt: new Date(),
        }).where(eq(appointmentNotificationEvents.id, id));
        return undefined;
      }
      const { rows: [schema] } = await tx.execute(sql`
        SELECT to_regclass(${beautyQaTable("appointment_sms_attempts")}) IS NOT NULL AS sms_available
      `);
      if (schema?.sms_available) {
        const { rows: [sms] } = await tx.execute(sql`
          SELECT status FROM ${sql.raw(beautyQaTable("appointment_sms_attempts"))} WHERE event_id = ${id}
        `);
        if (sms && !["failed", "skipped"].includes(String(sms.status))) {
          const emailStatus = sms.status === "delivered" ? "not_needed" : sms.status === "suppressed" ? "skipped" : "pending";
          await tx.update(appointmentNotificationEvents).set({
            emailStatus, emailErrorCode: emailStatus === "skipped" ? "SMS_SUPPRESSED" : null,
            emailAttemptedAt: null, webhookFallbackClaimedAt: null, updatedAt: new Date(),
          }).where(eq(appointmentNotificationEvents.id, id));
          return undefined;
        }
      }
      // Start the provider call under the lock. Release it without waiting for the external response.
      return { result: submit() };
    });
  }

  async applyAppointmentNotificationReceipt(id: number, status: AppointmentReceiptStatus, receipt: MetaWebhookReceipt): Promise<void> {
    const now = new Date();
    const providerTimestamp = receipt.providerTimestamp;
    const statusAt = providerTimestamp ?? receipt.createdAt;
    const errorCode = receipt.errorCode ? `META_ERROR_${receipt.errorCode}` : "META_FAILED";
    const definitiveFailure = status === "failed" && classifyMetaAppointmentError(receipt.errorCode) === "definitive";
    await db.update(appointmentNotificationEvents).set({
      whatsappStatus: status,
      providerStatus: status === "failed" ? errorCode : `META_${status.toUpperCase()}`,
      errorCode: status === "failed" ? errorCode : null,
      lastProviderTimestamp: providerTimestamp,
      ...(status === "sent" ? { sentAt: statusAt } : {}),
      ...(status === "delivered" ? { deliveredAt: statusAt } : {}),
      ...(status === "read" ? { readAt: statusAt } : {}),
      ...(status === "failed" ? { failedAt: statusAt } : {}),
      ...(definitiveFailure ? {
        emailStatus: sql`CASE WHEN ${appointmentNotificationEvents.emailStatus} = 'not_needed'
          AND ${appointmentNotificationEvents.emailAttemptedAt} IS NULL
          AND ${appointmentNotificationEvents.webhookFallbackClaimedAt} IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM ${appointmentCommunicationFollowups}
            WHERE ${appointmentCommunicationFollowups.appointmentNotificationEventId} = ${id}
          )
          THEN 'pending' ELSE ${appointmentNotificationEvents.emailStatus} END`,
      } : {}),
      ...(status === "delivered" || status === "read" ? {
        emailStatus: sql`CASE WHEN ${appointmentNotificationEvents.emailStatus} = 'pending'
          THEN 'not_needed' ELSE ${appointmentNotificationEvents.emailStatus} END`,
      } : {}),
      updatedAt: now,
    }).where(and(
      eq(appointmentNotificationEvents.id, id),
      eq(appointmentNotificationEvents.providerMessageId, receipt.providerMessageId),
      or(
        sql`${appointmentNotificationEvents.whatsappStatus} NOT IN (${sql.join(
          receiptPrecedence.slice(receiptPrecedence.indexOf(status)).map((value) => sql`${value}`), sql`, `,
        )})`,
        definitiveFailure ? and(eq(appointmentNotificationEvents.whatsappStatus, "failed"),
          sql`COALESCE(${appointmentNotificationEvents.errorCode}, '') NOT IN (${sql.join(
            persistedDefinitiveMetaErrors.map((value) => sql`${value}`), sql`, `,
          )})`) : undefined,
      ),
      sql.raw(`NOT ${qaLegacyEventSuppressedSql(beautyQaTable, "appointment_notification_events")}`),
    ));
  }

  async isAppointmentNotificationSuppressed(id: number): Promise<boolean> {
    const result = await db.execute(sql`
      SELECT ${sql.raw(qaLegacyEventSuppressedSql(beautyQaTable, "ane"))} AS suppressed
      FROM ${appointmentNotificationEvents} ane WHERE ane.id = ${id}
    `);
    return result.rows[0]?.suppressed !== false;
  }

  async updateAppointmentNotificationEvent(
    id: number,
    patch: Partial<Omit<AppointmentNotificationEvent, "id" | "appointmentId" | "seriesId" | "eventKey" | "eventType" | "eventRevision" | "createdAt">>,
    guard?: { whatsappStatus: string; unattempted?: boolean },
  ): Promise<AppointmentNotificationEvent | undefined> {
    const [event] = await db
      .update(appointmentNotificationEvents)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(
        eq(appointmentNotificationEvents.id, id),
        guard ? eq(appointmentNotificationEvents.whatsappStatus, guard.whatsappStatus) : undefined,
        guard?.unattempted ? and(
          isNull(appointmentNotificationEvents.whatsappAttemptedAt),
          sql.raw(`NOT ${qaLegacyEventSuppressedSql(beautyQaTable, "appointment_notification_events")}`),
        ) : undefined,
      ))
      .returning();
    return event;
  }

  async createMetaWebhookReceipt(receipt: CreateMetaWebhookReceiptRequest): Promise<{ receipt: MetaWebhookReceipt; created: boolean }> {
    return db.transaction(async (tx) => {
      if (receipt.status === "delivered" || receipt.status === "read") {
        // Serialize positive evidence with the fallback submission boundary.
        await tx.select({ id: appointmentNotificationEvents.id }).from(appointmentNotificationEvents)
          .where(eq(appointmentNotificationEvents.providerMessageId, receipt.providerMessageId)).for("update");
      }
      const [created] = await tx.insert(metaWebhookReceipts).values(receipt)
        .onConflictDoNothing({ target: metaWebhookReceipts.receiptKey }).returning();
      if (created) return { receipt: created, created: true };
      const [existing] = await tx.select().from(metaWebhookReceipts)
        .where(eq(metaWebhookReceipts.receiptKey, receipt.receiptKey)).limit(1);
      return { receipt: existing, created: false };
    });
  }

  async getMetaWebhookReceipts(providerMessageId: string): Promise<MetaWebhookReceipt[]> {
    return db.select().from(metaWebhookReceipts)
      .where(eq(metaWebhookReceipts.providerMessageId, providerMessageId))
      .orderBy(metaWebhookReceipts.providerTimestamp, metaWebhookReceipts.id);
  }

  async reconcileMetaWebhookReceipts(providerMessageId: string, eventId: number): Promise<void> {
    await db.update(metaWebhookReceipts).set({ notificationEventId: eventId })
      .where(and(
        eq(metaWebhookReceipts.providerMessageId, providerMessageId),
        isNull(metaWebhookReceipts.notificationEventId),
      ));
  }

  async claimMetaInboundAutoReply(request: ClaimMetaInboundAutoReplyRequest): Promise<ClaimMetaInboundAutoReplyResult> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('meta_inbound_auto_reply'), hashtext(${request.senderKey}))`);
      const [duplicate] = await tx.select().from(metaWebhookReceipts)
        .where(eq(metaWebhookReceipts.receiptKey, request.receiptKey)).limit(1);
      if (duplicate) return { claimed: false, reason: "duplicate" as const };

      const senderSummary = JSON.stringify({ senderKey: request.senderKey });
      const [recent] = await tx.select({ id: metaWebhookReceipts.id }).from(metaWebhookReceipts)
        .where(and(
          eq(metaWebhookReceipts.payloadSummary, senderSummary),
          gte(metaWebhookReceipts.createdAt, request.windowStart),
          sql`(${metaWebhookReceipts.status} LIKE 'inbound_auto_reply_claimed:%' OR ${metaWebhookReceipts.status} LIKE 'inbound_auto_reply_sent:%' OR ${metaWebhookReceipts.status} LIKE 'inbound_auto_reply_unknown:%')`,
        )).limit(1);
      if (recent) return { claimed: false, reason: "rate_limited" as const };

      const [receipt] = await tx.insert(metaWebhookReceipts).values({
        receiptKey: request.receiptKey,
        providerMessageId: request.inboundMessageId,
        status: `inbound_auto_reply_claimed:${request.messageType}`,
        providerTimestamp: request.providerTimestamp,
        errorCode: null,
        wabaId: request.wabaId,
        phoneNumberId: request.phoneNumberId,
        notificationEventId: null,
        payloadSummary: senderSummary,
      }).onConflictDoNothing({ target: metaWebhookReceipts.receiptKey }).returning();
      return receipt
        ? { claimed: true, reason: "claimed" as const, receipt }
        : { claimed: false, reason: "duplicate" as const };
    });
  }

  async completeMetaInboundAutoReply(receiptId: number, status: string, errorCode?: string | null): Promise<void> {
    await db.update(metaWebhookReceipts).set({ status, errorCode: errorCode ?? null })
      .where(eq(metaWebhookReceipts.id, receiptId));
  }

  async getWhatsappMessage(id: number): Promise<WhatsappMessage | undefined> {
    const [message] = await db
      .select()
      .from(whatsappMessages)
      .where(eq(whatsappMessages.id, id))
      .limit(1);
    return message;
  }

  async updateWhatsappMessageStatusByProviderId(
    providerMessageId: string,
    status: WhatsappMessageStatus,
    providerStatus?: string | null,
    webhookPayload?: string | null,
  ): Promise<WhatsappMessage | undefined> {
    const [updated] = await db
      .update(whatsappMessages)
      .set({
        status,
        providerStatus: providerStatus ?? null,
        webhookPayload: webhookPayload ?? null,
        updatedAt: new Date(),
      })
      .where(eq(whatsappMessages.providerMessageId, providerMessageId))
      .returning();

    return updated;
  }

  async hasData(): Promise<boolean> {
      const [barber] = await db.select().from(barbers).limit(1);
      return !!barber;
  }

  async createVerificationCode(phone: string, code: string): Promise<void> {
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 10);
    await db.insert(verificationCodes).values({
      phone,
      code,
      expiresAt,
    });
  }

  async getVerificationCode(phone: string, code: string): Promise<boolean> {
    const [result] = await db.select()
      .from(verificationCodes)
      .where(and(
        eq(verificationCodes.phone, phone),
        eq(verificationCodes.code, code),
        eq(verificationCodes.used, false),
        gte(verificationCodes.expiresAt, new Date())
      ));
    
    if (result) {
      await db.update(verificationCodes)
        .set({ used: true })
        .where(eq(verificationCodes.id, result.id));
      return true;
    }
    return false;
  }
}

type VerificationCodeRecord = {
  id: number;
  phone: string;
  code: string;
  expiresAt: Date;
  used: boolean;
};

export class MemoryStorage implements IStorage {
  private barbers: Barber[] = [];
  private services: Service[] = [];
  private serviceCategories: ServiceCategory[] = [];
  private extraDefinitions: ExtraDefinition[] = [];
  private extraDefinitionServices: Array<{ extraDefinitionId: number; serviceId: number }> = [];
  private appointmentExtras: AppointmentExtra[] = [];
  private internalCostDefinitions: InternalCostDefinition[] = [];
  private appointmentInternalCosts: AppointmentInternalCost[] = [];
  private appointmentAvailabilityWindows: AppointmentAvailabilityWindow[] = [];
  private appointments: Appointment[] = [];
  private appointmentSeries: AppointmentSeries[] = [];
  private admins: Admin[] = [];
  private blacklist: Blacklist[] = [];
  private shopAvailability: ShopAvailability[] = [];
  private barberAvailability: BarberAvailability[] = [];
  private barberServices: BarberService[] = [];
  private barberInvites: BarberInvite[] = [];
  private customerNotes: CustomerNote[] = [];
  private auditLogs: AuditLog[] = [];
  private barberCompensationRules: BarberCompensationRule[] = [];
  private businessExpenses: BusinessExpense[] = [];
  private whatsappMessages: WhatsappMessage[] = [];
  private appointmentNotificationEvents: AppointmentNotificationEvent[] = [];
  private metaWebhookReceipts: MetaWebhookReceipt[] = [];
  private verificationCodes: VerificationCodeRecord[] = [];

  private nextIds = {
    barber: 1,
    service: 1,
    serviceCategory: 1,
    extraDefinition: 1,
    internalCostDefinition: 1,
    appointmentInternalCost: 1,
    appointmentAvailabilityWindow: 1,
    appointment: 1,
    admin: 1,
    blacklist: 1,
    shopAvailability: 1,
    availability: 1,
    invite: 1,
    customerNote: 1,
    auditLog: 1,
    verificationCode: 1,
    barberCompensationRule: 1,
    businessExpense: 1,
    whatsappMessage: 1,
    appointmentNotificationEvent: 1,
    metaWebhookReceipt: 1,
  };

  private resolveAppointmentExtraSnapshots(
    locationId: number | undefined,
    serviceId: number | null | undefined,
    rawExtras: AppointmentExtraInput[],
    existingExtras: AppointmentExtra[] = [],
  ): AppointmentExtraSnapshotInput[] {
    const selectedExtras = validateAppointmentExtraInputs(rawExtras);
    if (selectedExtras.length === 0) return [];
    if (!Number.isInteger(locationId) || Number(locationId) <= 0) {
      throw new AppointmentExtrasError(appointmentExtraUnavailableCode);
    }
    const existingByDefinitionId = new Map(existingExtras.map((extra) => [extra.extraDefinitionId, extra]));
    return selectedExtras.map((selectedExtra, position) => {
      const extraDefinitionId = selectedExtra.extraId;
      const existing = existingByDefinitionId.get(extraDefinitionId);
      const shouldPreserveExisting = existing
        && (selectedExtra.amountCents === undefined
          || selectedExtra.amountCents === existing.amountCentsSnapshot)
        && (selectedExtra.quantity ?? 1) === existing.quantity;
      if (shouldPreserveExisting) {
        const { appointmentId: _appointmentId, ...snapshot } = existing;
        return { ...snapshot, position };
      }
      const definition = this.extraDefinitions.find((candidate) =>
        candidate.id === extraDefinitionId
        && candidate.locationId === locationId
        && candidate.isActive);
      if (!definition) throw new AppointmentExtrasError(appointmentExtraUnavailableCode);
      const serviceIds = this.extraDefinitionServices
        .filter((assignment) => assignment.extraDefinitionId === extraDefinitionId)
        .map((assignment) => assignment.serviceId);
      if (serviceIds.length > 0 && (!serviceId || !serviceIds.includes(serviceId))) {
        throw new AppointmentExtrasError(appointmentExtraUnavailableCode);
      }
      const amountCentsSnapshot = selectedExtra.amountCents ?? definition.amountCents;
      if (!amountCentsSnapshot) {
        throw new AppointmentExtrasError(appointmentExtraAmountInvalidCode);
      }
      return {
        extraDefinitionId,
        nameSnapshot: definition.name,
        amountCentsSnapshot,
        quantity: selectedExtra.quantity ?? 1,
        financialRuleSnapshot: definition.financialRule,
        position,
        createdAt: new Date(),
      };
    });
  }

  private resolveAppointmentInternalCostSnapshots(
    locationId: number,
    rawCosts: AppointmentInternalCostInput[],
    existingCosts: AppointmentInternalCost[] = [],
  ): AppointmentInternalCostSnapshotInput[] {
    const selectedCosts = validateAppointmentInternalCostInputs(rawCosts);
    const existingByDefinitionId = new Map(existingCosts.map((cost) => [cost.internalCostDefinitionId, cost]));
    return selectedCosts.map((selected, position) => {
      const existing = existingByDefinitionId.get(selected.internalCostId);
      if (existing
        && (selected.unitCostCents === undefined || selected.unitCostCents === existing.unitCostCentsSnapshot)
        && (selected.quantity ?? 1) === existing.quantity) {
        const { id: _id, appointmentId: _appointmentId, ...snapshot } = existing;
        return { ...snapshot, position, updatedAt: new Date() };
      }
      const definition = this.internalCostDefinitions.find((candidate) =>
        candidate.id === selected.internalCostId && candidate.locationId === locationId && candidate.isActive);
      if (!definition) throw new AppointmentInternalCostsError(appointmentInternalCostUnavailableCode);
      const now = new Date();
      return {
        internalCostDefinitionId: definition.id,
        nameSnapshot: definition.name,
        unitCostCentsSnapshot: selected.unitCostCents ?? definition.defaultUnitCostCents,
        unitLabelSnapshot: definition.unitLabel,
        quantity: selected.quantity ?? 1,
        position,
        createdAt: now,
        updatedAt: now,
      };
    });
  }

  private assertNoAppointmentConflict(
    candidate: {
      id?: number;
      barberId: number;
      startTime: Date | string;
      durationMinutes?: number | null;
      bufferBeforeMinutesSnapshot?: number | null;
      bufferAfterMinutesSnapshot?: number | null;
      status?: string | null;
      availabilityWindows?: readonly AppointmentAvailabilityWindowInput[] | null;
    },
    ignoreAppointmentId?: number,
  ) {
    if (!shouldProtectAppointment(candidate.status)) return;

    const conflictingAppointment = this.appointments.find((appointment) => {
      if (appointment.status !== "booked") return false;
      if (appointment.barberId !== candidate.barberId) return false;
      if (ignoreAppointmentId !== undefined && appointment.id === ignoreAppointmentId) return false;

      return appointmentOccupancyOverlaps({
        startTime: candidate.startTime,
        durationMinutes: candidate.durationMinutes,
        bufferBeforeMinutes: candidate.bufferBeforeMinutesSnapshot,
        bufferAfterMinutes: candidate.bufferAfterMinutesSnapshot,
        availabilityWindows: candidate.availabilityWindows,
      }, {
        startTime: appointment.startTime,
        durationMinutes: appointment.durationMinutes,
        bufferBeforeMinutes: appointment.bufferBeforeMinutesSnapshot,
        bufferAfterMinutes: appointment.bufferAfterMinutesSnapshot,
        availabilityWindows: this.appointmentAvailabilityWindows
          .filter((window) => window.appointmentId === appointment.id),
      });
    });

    if (conflictingAppointment) {
      throw new AppointmentConflictError();
    }
  }

  async getBarbers(options?: { avatarReferences?: boolean }): Promise<Barber[]> {
    return [...this.barbers].sort((a, b) => a.id - b.id).map((barber) => options?.avatarReferences
      ? { ...barber, avatar: barberAvatarReference(barber.id, barber.avatar) }
      : barber);
  }

  async getBarber(id: number, options?: { avatarReferences?: boolean }): Promise<Barber | undefined> {
    const barber = this.barbers.find((candidate) => candidate.id === id);
    return barber && options?.avatarReferences
      ? { ...barber, avatar: barberAvatarReference(barber.id, barber.avatar) }
      : barber;
  }

  async getBarberAvatarMetadata(id: number) {
    const barber = await this.getBarber(id);
    return barber ? { isVisible: barber.isVisible, version: barberAvatarVersion(barber.avatar) ?? null } : undefined;
  }

  async getBarberAvatarData(id: number, version: string) {
    const barber = await this.getBarber(id);
    return barber && barberAvatarVersion(barber.avatar) === version ? barber.avatar : undefined;
  }

  async getBarberByEmail(email: string): Promise<Barber | undefined> {
    return this.barbers.find((barber) => barber.email === email);
  }

  async createBarber(barber: CreateBarberRequest): Promise<Barber> {
    if (
      barber.email &&
      this.barbers.some((existing) => existing.email?.toLowerCase() === barber.email?.toLowerCase())
    ) {
      const error = new Error("Duplicate barber email") as Error & { code?: string };
      error.code = "23505";
      throw error;
    }
    const newBarber: Barber = {
      id: this.nextIds.barber++,
      name: barber.name,
      specialty: barber.specialty,
      bio: barber.bio ?? null,
      avatar: barber.avatar ?? null,
      email: barber.email ?? null,
      password: barber.password ?? null,
      userId: null,
      color: barber.color ?? "#D4AF37",
      isVisible: barber.isVisible ?? true,
    };
    this.barbers.push(newBarber);
    return newBarber;
  }

  async updateBarber(id: number, barber: Partial<CreateBarberRequest>): Promise<Barber | undefined> {
    const index = this.barbers.findIndex((item) => item.id === id);
    if (index === -1) return undefined;
    if (
      barber.email &&
      this.barbers.some((existing) =>
        existing.id !== id && existing.email?.toLowerCase() === barber.email?.toLowerCase(),
      )
    ) {
      const error = new Error("Duplicate barber email") as Error & { code?: string };
      error.code = "23505";
      throw error;
    }
    this.barbers[index] = { ...this.barbers[index], ...barber };
    return this.barbers[index];
  }

  async updateBarberAndRevokeAccess(
    id: number,
    barber: Partial<CreateBarberRequest>,
  ): Promise<Barber | undefined> {
    const updated = await this.updateBarber(id, { ...barber, password: null });
    if (!updated) return undefined;
    await this.invalidateBarberInvites(id);
    return updated;
  }

  async deleteBarber(id: number): Promise<"deleted" | "hidden"> {
    const now = new Date();
    if (this.appointments.some((appointment) =>
      appointment.barberId === id &&
      shouldProtectAppointment(appointment.status) &&
      new Date(appointment.startTime) >= now
    )) {
      const error = new Error("Barber has future appointments") as Error & { code?: string };
      error.code = "BARBER_HAS_FUTURE_APPOINTMENTS";
      throw error;
    }
    if (this.appointments.some((appointment) => appointment.barberId === id)
      || this.barberCompensationRules.some((rule) => rule.barberId === id)) {
      this.barbers = this.barbers.map((barber) =>
        barber.id === id ? { ...barber, isVisible: false } : barber,
      );
      return "hidden";
    }
    this.barbers = this.barbers.filter((barber) => barber.id !== id);
    this.barberAvailability = this.barberAvailability.filter((row) => row.barberId !== id);
    this.barberServices = this.barberServices.filter((row) => row.barberId !== id);
    return "deleted";
  }

  async getServices(): Promise<Service[]> {
    return [...this.services].sort((a, b) => a.id - b.id);
  }

  async getServicesWithCategories(): Promise<ServiceCatalogueItem[]> {
    const activeCategories = new Map(this.serviceCategories
      .filter((category) => category.isActive)
      .map((category) => [category.id, category]));
    return (await this.getServices()).map((service) => {
      const category = service.categoryId ? activeCategories.get(service.categoryId) : undefined;
      return {
        ...service,
        category: category ? { id: category.id, name: category.name, sortOrder: category.sortOrder } : null,
      };
    });
  }

  async getService(id: number): Promise<Service | undefined> {
    return this.services.find((service) => service.id === id);
  }

  async createService(service: CreateServiceRequest): Promise<Service> {
    const newService: Service = {
      id: this.nextIds.service++,
      name: service.name,
      description: service.description ?? null,
      agendaLabel: service.agendaLabel ?? null,
      price: service.price,
      duration: service.duration,
      isVisible: service.isVisible ?? true,
      categoryId: service.categoryId ?? null,
    };
    this.services.push(newService);
    return newService;
  }

  async updateService(id: number, service: Partial<CreateServiceRequest>): Promise<Service | undefined> {
    const index = this.services.findIndex((item) => item.id === id);
    if (index === -1) return undefined;
    this.services[index] = { ...this.services[index], ...service };
    return this.services[index];
  }

  async deleteService(id: number): Promise<void> {
    const now = new Date();
    if (this.appointments.some((appointment) =>
      appointment.serviceId === id &&
      shouldProtectAppointment(appointment.status) &&
      new Date(appointment.startTime) >= now
    )) {
      const error = new Error("Service has future appointments") as Error & { code?: string };
      error.code = "SERVICE_HAS_FUTURE_APPOINTMENTS";
      throw error;
    }

    this.appointments = this.appointments.map((appointment) =>
      appointment.serviceId === id ? { ...appointment, serviceId: null } : appointment,
    );
    this.barberServices = this.barberServices.filter((row) => row.serviceId !== id);
    this.services = this.services.filter((service) => service.id !== id);
  }

  async getServiceCategories(options?: { includeInactive?: boolean }): Promise<ServiceCategory[]> {
    return this.serviceCategories
      .filter((category) => options?.includeInactive || category.isActive)
      .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
      .map((category) => ({ ...category }));
  }

  async getServiceCategory(id: number): Promise<ServiceCategory | undefined> {
    const category = this.serviceCategories.find((item) => item.id === id);
    return category ? { ...category } : undefined;
  }

  async createServiceCategory(category: CreateServiceCategoryRequest): Promise<ServiceCategory> {
    const name = category.name.trim();
    if (this.serviceCategories.some((existing) => existing.name.trim().toLocaleLowerCase("pt-PT") === name.toLocaleLowerCase("pt-PT"))) {
      const error = new Error("Duplicate service category name") as Error & { code?: string };
      error.code = "23505";
      throw error;
    }
    const now = new Date();
    const created: ServiceCategory = {
      id: this.nextIds.serviceCategory++,
      name,
      sortOrder: category.sortOrder ?? (this.serviceCategories.reduce((maximum, item) => Math.max(maximum, item.sortOrder), -1) + 1),
      isActive: category.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.serviceCategories.push(created);
    return { ...created };
  }

  async updateServiceCategory(
    id: number,
    category: Partial<CreateServiceCategoryRequest>,
  ): Promise<ServiceCategory | undefined> {
    const index = this.serviceCategories.findIndex((item) => item.id === id);
    if (index === -1) return undefined;
    const name = category.name?.trim();
    if (name && this.serviceCategories.some((existing) =>
      existing.id !== id && existing.name.trim().toLocaleLowerCase("pt-PT") === name.toLocaleLowerCase("pt-PT"))) {
      const error = new Error("Duplicate service category name") as Error & { code?: string };
      error.code = "23505";
      throw error;
    }
    this.serviceCategories[index] = {
      ...this.serviceCategories[index],
      ...category,
      ...(name !== undefined ? { name } : {}),
      updatedAt: new Date(),
    };
    return { ...this.serviceCategories[index] };
  }

  async deleteServiceCategory(id: number): Promise<boolean> {
    if (!this.serviceCategories.some((category) => category.id === id)) return false;
    this.serviceCategories = this.serviceCategories.filter((category) => category.id !== id);
    this.services = this.services.map((service) => service.categoryId === id ? { ...service, categoryId: null } : service);
    return true;
  }

  async reorderServiceCategories(categoryIds: number[]): Promise<ServiceCategory[]> {
    const existingIds = this.serviceCategories.map((category) => category.id).sort((a, b) => a - b);
    const uniqueRequested = Array.from(new Set(categoryIds));
    if (
      uniqueRequested.length !== categoryIds.length ||
      uniqueRequested.length !== existingIds.length ||
      [...uniqueRequested].sort((a, b) => a - b).some((id, index) => id !== existingIds[index])
    ) {
      const error = new Error("Service category order is stale") as Error & { code?: string };
      error.code = "SERVICE_CATEGORY_ORDER_MISMATCH";
      throw error;
    }
    const orderById = new Map(categoryIds.map((id, index) => [id, index]));
    const now = new Date();
    this.serviceCategories = this.serviceCategories.map((category) => ({
      ...category,
      sortOrder: orderById.get(category.id)!,
      updatedAt: now,
    }));
    return this.getServiceCategories({ includeInactive: true });
  }

  async getExtraDefinitions(
    locationId: number,
    options?: { includeInactive?: boolean },
  ): Promise<ExtraDefinitionWithServices[]> {
    return this.extraDefinitions
      .filter((definition) => definition.locationId === locationId)
      .filter((definition) => options?.includeInactive || definition.isActive)
      .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
      .map((definition) => ({
        ...definition,
        serviceIds: this.extraDefinitionServices
          .filter((assignment) => assignment.extraDefinitionId === definition.id)
          .map((assignment) => assignment.serviceId)
          .sort((left, right) => left - right),
      }));
  }

  async getExtraDefinition(id: number, locationId: number): Promise<ExtraDefinitionWithServices | undefined> {
    return (await this.getExtraDefinitions(locationId, { includeInactive: true }))
      .find((definition) => definition.id === id);
  }

  async createExtraDefinition(extra: CreateExtraDefinitionRequest): Promise<ExtraDefinitionWithServices> {
    const parsed = insertExtraDefinitionSchema.parse(extra);
    const name = parsed.name.trim();
    if (this.extraDefinitions.some((definition) =>
      definition.locationId === parsed.locationId
      && definition.name.trim().toLocaleLowerCase("pt-PT") === name.toLocaleLowerCase("pt-PT"))) {
      const error = new Error("Duplicate Extra name") as Error & { code?: string };
      error.code = "23505";
      throw error;
    }
    const now = new Date();
    const created: ExtraDefinition = {
      id: this.nextIds.extraDefinition++,
      locationId: parsed.locationId,
      name,
      description: parsed.description?.trim() || null,
      pricingMode: parsed.pricingMode,
      amountCents: parsed.amountCents,
      financialRule: parsed.financialRule,
      isPubliclyBookable: parsed.isPubliclyBookable ?? false,
      isActive: parsed.isActive ?? true,
      sortOrder: parsed.sortOrder ?? (this.extraDefinitions
        .filter((definition) => definition.locationId === parsed.locationId)
        .reduce((maximum, definition) => Math.max(maximum, definition.sortOrder), -1) + 1),
      createdAt: now,
      updatedAt: now,
    };
    this.extraDefinitions.push(created);
    const serviceIds = Array.from(new Set(parsed.serviceIds ?? [])).sort((a, b) => a - b);
    this.extraDefinitionServices.push(...serviceIds.map((serviceId) => ({
      extraDefinitionId: created.id,
      serviceId,
    })));
    return { ...created, serviceIds };
  }

  async updateExtraDefinition(
    id: number,
    locationId: number,
    extra: UpdateExtraDefinitionRequest,
  ): Promise<ExtraDefinitionWithServices | undefined> {
    const index = this.extraDefinitions.findIndex((definition) =>
      definition.id === id && definition.locationId === locationId);
    if (index === -1) return undefined;
    const parsed = insertExtraDefinitionSchema.parse({
      ...this.extraDefinitions[index],
      ...updateExtraDefinitionSchema.parse(extra),
      locationId,
    });
    const name = parsed.name.trim();
    if (name && this.extraDefinitions.some((definition) =>
      definition.id !== id
      && definition.locationId === this.extraDefinitions[index].locationId
      && definition.name.trim().toLocaleLowerCase("pt-PT") === name.toLocaleLowerCase("pt-PT"))) {
      const error = new Error("Duplicate Extra name") as Error & { code?: string };
      error.code = "23505";
      throw error;
    }
    this.extraDefinitions[index] = {
      ...this.extraDefinitions[index],
      ...(() => {
        const { serviceIds: _serviceIds, ...definition } = parsed;
        return definition;
      })(),
      name,
      updatedAt: new Date(),
    };
    const serviceIds = Array.from(new Set(parsed.serviceIds ?? [])).sort((a, b) => a - b);
    this.extraDefinitionServices = this.extraDefinitionServices
      .filter((assignment) => assignment.extraDefinitionId !== id);
    this.extraDefinitionServices.push(...serviceIds.map((serviceId) => ({ extraDefinitionId: id, serviceId })));
    return { ...this.extraDefinitions[index], serviceIds };
  }

  async getInternalCostDefinitions(locationId: number, options?: { includeInactive?: boolean }) {
    return this.internalCostDefinitions
      .filter((definition) => definition.locationId === locationId)
      .filter((definition) => options?.includeInactive || definition.isActive)
      .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
      .map((definition) => ({ ...definition }));
  }

  async getInternalCostDefinition(id: number, locationId: number) {
    const definition = this.internalCostDefinitions.find((candidate) =>
      candidate.id === id && candidate.locationId === locationId);
    return definition ? { ...definition } : undefined;
  }

  async createInternalCostDefinition(cost: CreateInternalCostDefinitionRequest) {
    const parsed = insertInternalCostDefinitionSchema.parse(cost);
    const now = new Date();
    const created: InternalCostDefinition = {
      id: this.nextIds.internalCostDefinition++,
      locationId: parsed.locationId,
      name: parsed.name.trim(),
      description: parsed.description?.trim() || null,
      defaultUnitCostCents: parsed.defaultUnitCostCents,
      unitLabel: parsed.unitLabel.trim(),
      isActive: parsed.isActive ?? true,
      sortOrder: parsed.sortOrder ?? (this.internalCostDefinitions
        .filter((definition) => definition.locationId === parsed.locationId)
        .reduce((maximum, definition) => Math.max(maximum, definition.sortOrder), -1) + 1),
      createdAt: now,
      updatedAt: now,
    };
    this.internalCostDefinitions.push(created);
    return { ...created };
  }

  async updateInternalCostDefinition(id: number, locationId: number, cost: UpdateInternalCostDefinitionRequest) {
    const index = this.internalCostDefinitions.findIndex((candidate) =>
      candidate.id === id && candidate.locationId === locationId);
    if (index === -1) return undefined;
    const parsed = insertInternalCostDefinitionSchema.parse({
      ...this.internalCostDefinitions[index],
      ...updateInternalCostDefinitionSchema.parse(cost),
      locationId,
    });
    this.internalCostDefinitions[index] = {
      ...this.internalCostDefinitions[index],
      ...parsed,
      name: parsed.name.trim(),
      description: parsed.description?.trim() || null,
      unitLabel: parsed.unitLabel.trim(),
      updatedAt: new Date(),
    };
    return { ...this.internalCostDefinitions[index] };
  }

  async getAppointments(barberId?: number, date?: string, locationId?: number): Promise<Appointment[]> {
    const bounds = date ? getShopDateBounds(date) : null;

    return this.appointments
      .filter((appointment) => barberId === undefined || appointment.barberId === barberId)
      .filter((appointment) => locationId === undefined || appointment.locationId === locationId)
      .filter((appointment) => {
        if (!bounds) return true;
        const appointmentDate = new Date(appointment.startTime);
        return appointmentDate >= bounds.start && appointmentDate < bounds.endExclusive;
      })
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  }

  async getAppointmentsByIds(ids: readonly number[], locationId: number): Promise<Appointment[]> {
    const wanted = new Set(ids);
    return (await this.getAppointments(undefined, undefined, locationId)).filter((appointment) => wanted.has(appointment.id));
  }

  async getAppointmentsForContact(phone: string, email: string, barberId?: number, locationId?: number): Promise<Appointment[]> {
    return (await this.getAppointments(barberId, undefined, locationId)).filter((appointment) =>
      (phone && supportedPhonesMatch(appointment.customerPhone, phone))
      || (email && appointment.customerEmail?.toLowerCase() === email));
  }

  async getBookedAppointmentOccupancy(barberId?: number, startDate?: string, endDate?: string): Promise<BookedAppointmentOccupancy[]> {
    return (await this.getAppointmentsRange(barberId, startDate, endDate))
      .filter((appointment) => appointment.status === "booked")
      .map((appointment) => ({
        id: appointment.id,
        locationId: appointment.locationId,
        barberId: appointment.barberId,
        serviceId: appointment.serviceId,
        startTime: appointment.startTime,
        durationMinutes: appointment.durationMinutes,
        serviceNameSnapshot: appointment.serviceNameSnapshot,
        servicePriceCentsSnapshot: appointment.servicePriceCentsSnapshot,
        status: appointment.status,
        bufferBeforeMinutesSnapshot: appointment.bufferBeforeMinutesSnapshot,
        bufferAfterMinutesSnapshot: appointment.bufferAfterMinutesSnapshot,
      }));
  }

  async getAppointmentsRange(barberId?: number, startDate?: string, endDate?: string, locationId?: number): Promise<Appointment[]> {
    const start = startDate ? getShopDateBounds(startDate).start : null;
    const endExclusive = endDate ? getShopDateBounds(endDate).endExclusive : null;

    return this.appointments
      .filter((appointment) => barberId === undefined || appointment.barberId === barberId)
      .filter((appointment) => locationId === undefined || appointment.locationId === locationId)
      .filter((appointment) => {
        const appointmentDate = new Date(appointment.startTime);
        return (!start || appointmentDate >= start) && (!endExclusive || appointmentDate < endExclusive);
      })
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  }

  async getAppointment(id: number): Promise<Appointment | undefined> {
    return this.appointments.find((appointment) => appointment.id === id);
  }

  async getAppointmentExtras(appointmentIds: number[]): Promise<AppointmentExtra[]> {
    const selectedIds = new Set(appointmentIds);
    return this.appointmentExtras
      .filter((extra) => selectedIds.has(extra.appointmentId))
      .sort((left, right) => left.appointmentId - right.appointmentId || left.position - right.position)
      .map((extra) => ({ ...extra }));
  }

  async getAppointmentInternalCosts(appointmentIds: number[]): Promise<AppointmentInternalCost[]> {
    const selectedIds = new Set(appointmentIds);
    return this.appointmentInternalCosts
      .filter((cost) => selectedIds.has(cost.appointmentId))
      .sort((left, right) => left.appointmentId - right.appointmentId || left.position - right.position)
      .map((cost) => ({ ...cost }));
  }

  async getAppointmentAvailabilityWindows(appointmentIds: number[]): Promise<AppointmentAvailabilityWindow[]> {
    const selectedIds = new Set(appointmentIds);
    return this.appointmentAvailabilityWindows
      .filter((window) => selectedIds.has(window.appointmentId))
      .sort((left, right) => left.appointmentId - right.appointmentId
        || toAppointmentDate(left.startTime).getTime() - toAppointmentDate(right.startTime).getTime())
      .map((window) => ({ ...window }));
  }

  async getAppointmentByToken(token: string): Promise<Appointment | undefined> {
    return this.appointments.find((appointment) => appointment.cancelToken === token);
  }

  private resolveAppointmentCompensationSnapshot(
    appointment: Pick<Appointment, "barberId" | "locationId" | "startTime">,
  ) {
    return createAppointmentCompensationSnapshot(getCompensationRuleForDate(
      this.barberCompensationRules,
      appointment.barberId,
      appointment.locationId,
      toAppointmentDate(appointment.startTime),
    ));
  }

  async createAppointment(appointment: CreateAppointmentStorageRequest): Promise<Appointment> {
    const [createdAppointment] = await this.createAppointments([appointment]);
    return createdAppointment;
  }

  async createAppointments(appointmentInputs: CreateAppointmentStorageRequest[]): Promise<Appointment[]> {
    if (appointmentInputs.length === 0) return [];

    const originalLength = this.appointments.length;
    const originalExtrasLength = this.appointmentExtras.length;
    const originalWindowsLength = this.appointmentAvailabilityWindows.length;
    const originalNextId = this.nextIds.appointment;
    const originalEventLength = this.appointmentNotificationEvents.length;
    const originalNextEventId = this.nextIds.appointmentNotificationEvent;
    const originalNextWindowId = this.nextIds.appointmentAvailabilityWindow;
    const createdAppointments: Appointment[] = [];

    try {
      for (const appointment of appointmentInputs) {
        if (appointment.seriesId && (appointment.extras?.length ?? 0) > 0) {
          throw new AppointmentExtrasError(appointmentExtrasNotEditableCode);
        }
        const extraSnapshots = this.resolveAppointmentExtraSnapshots(
          appointment.locationId,
          appointment.serviceId,
          appointment.extras ?? [],
        );
        const normalizedWindows = normalizeAppointmentAvailabilityWindows(
          appointment,
          appointment.availabilityWindows,
        );
        const notificationRevision = appointment.notificationEventType || appointment.reminderAvailableAt ? 1 : 0;
        const locationId = appointment.locationId ?? 1;
        const compensationSnapshot = appointment.status === "completed"
          ? this.resolveAppointmentCompensationSnapshot({
              barberId: appointment.barberId,
              locationId,
              startTime: appointment.startTime,
            })
          : {
              compensationRuleIdSnapshot: null,
              compensationModelSnapshot: null,
              commissionPercentSnapshot: null,
              chairRentCentsSnapshot: null,
              chairRentPeriodSnapshot: null,
            };
        const newAppointment: Appointment = {
          id: this.nextIds.appointment++,
          locationId,
          barberId: appointment.barberId,
          serviceId: appointment.serviceId ?? null,
          startTime: appointment.startTime,
          customerName: appointment.customerName,
          customerEmail: appointment.customerEmail ?? null,
          customerPhone: appointment.customerPhone,
          durationMinutes: appointment.durationMinutes,
          bufferBeforeMinutesSnapshot: appointment.bufferBeforeMinutesSnapshot ?? 0,
          bufferAfterMinutesSnapshot: appointment.bufferAfterMinutesSnapshot ?? 0,
          serviceNameSnapshot: appointment.serviceNameSnapshot ?? null,
          servicePriceCentsSnapshot: appointment.servicePriceCentsSnapshot ?? null,
          ...compensationSnapshot,
          manualOutsideHours: appointment.manualOutsideHours ?? false,
          status: appointment.status ?? "booked",
          paymentMethod: appointment.paymentMethod ?? "pending",
          cancelToken: appointment.cancelToken,
          cancelledAt: null,
          depositRequired: appointment.depositRequired ?? false,
          depositReason: appointment.depositReason ?? null,
          editRevision: 0, rescheduleRevision: 0,
          notificationRevision,
          whatsappOptIn: appointment.whatsappOptIn ?? false,
          whatsappOptInAt: appointment.whatsappOptIn
            ? appointment.whatsappOptInAt ?? new Date()
            : null,
          seriesId: appointment.seriesId ?? null,
          seriesOccurrenceIndex: appointment.seriesOccurrenceIndex ?? null,
          createdAt: new Date(),
        };
        this.assertNoAppointmentConflict({ ...newAppointment, availabilityWindows: normalizedWindows });
        this.appointments.push(newAppointment);
        const now = new Date();
        this.appointmentAvailabilityWindows.push(...normalizedWindows.map((window) => ({
          id: this.nextIds.appointmentAvailabilityWindow++,
          appointmentId: newAppointment.id,
          startTime: toAppointmentDate(window.startTime),
          endTime: toAppointmentDate(window.endTime),
          createdAt: now,
          updatedAt: now,
        })));
        this.appointmentExtras.push(...extraSnapshots.map((snapshot) => ({
          ...snapshot,
          appointmentId: newAppointment.id,
        })));
        if (appointment.notificationEventType) {
          const now = new Date();
          this.appointmentNotificationEvents.push({
            id: this.nextIds.appointmentNotificationEvent++,
            appointmentId: newAppointment.id,
            seriesId: null,
            appointmentRequestId: null,
            eventType: appointment.notificationEventType,
            eventRevision: notificationRevision,
            eventKey: `appointment:${newAppointment.id}:confirmation:${notificationRevision}`,
            availableAt: now,
            appointmentStartTime: toAppointmentDate(newAppointment.startTime),
            previousStartTime: null,
            newStartTime: toAppointmentDate(newAppointment.startTime),
            provider: null, templateName: null, whatsappStatus: "pending",
            providerMessageId: null, providerStatus: null, responseStatus: null, errorCode: null,
            processingStartedAt: null, processingCompletedAt: null, whatsappAttemptedAt: null, whatsappAcceptedAt: null,
            sentAt: null, deliveredAt: null, readAt: null, failedAt: null,
            lastProviderTimestamp: null, webhookFallbackClaimedAt: null,
            payloadSnapshot: null,
            emailStatus: "not_needed", emailProviderMessageId: null, emailErrorCode: null,
            emailAttemptedAt: null, emailSentAt: null, createdAt: now, updatedAt: now,
          });
        }
        if (appointment.reminderAvailableAt) {
          const now = new Date();
          this.appointmentNotificationEvents.push({
            id: this.nextIds.appointmentNotificationEvent++, appointmentId: newAppointment.id, seriesId: null,
            appointmentRequestId: null,
            eventType: "appointment_reminder_day_before", eventRevision: notificationRevision,
            eventKey: `appointment:${newAppointment.id}:reminder_day_before:${notificationRevision}`,
            availableAt: appointment.reminderAvailableAt,
            appointmentStartTime: toAppointmentDate(newAppointment.startTime),
            previousStartTime: null, newStartTime: null, provider: null, templateName: null,
            whatsappStatus: "pending", providerMessageId: null, providerStatus: null, responseStatus: null,
            errorCode: null, processingStartedAt: null, processingCompletedAt: null,
            whatsappAttemptedAt: null, whatsappAcceptedAt: null, sentAt: null, deliveredAt: null,
            readAt: null, failedAt: null, lastProviderTimestamp: null, webhookFallbackClaimedAt: null,
            payloadSnapshot: null, emailStatus: "not_needed", emailProviderMessageId: null,
            emailErrorCode: null, emailAttemptedAt: null, emailSentAt: null, createdAt: now, updatedAt: now,
          });
        }
        createdAppointments.push(newAppointment);
      }
      return createdAppointments;
    } catch (error) {
      this.appointments.splice(originalLength);
      this.appointmentExtras.splice(originalExtrasLength);
      this.appointmentAvailabilityWindows.splice(originalWindowsLength);
      this.nextIds.appointment = originalNextId;
      this.appointmentNotificationEvents.splice(originalEventLength);
      this.nextIds.appointmentNotificationEvent = originalNextEventId;
      this.nextIds.appointmentAvailabilityWindow = originalNextWindowId;
      throw error;
    }
  }

  async createRecurringAppointmentSeries(
    request: CreateRecurringAppointmentSeriesRequest,
  ): Promise<CreateRecurringAppointmentSeriesResult> {
    validateRecurringAppointmentSeriesRequest(request);
    if (this.appointmentSeries.some((series) => series.id === request.series.id)) {
      throw new Error("Duplicate appointment series id.");
    }
    const originalAppointmentLength = this.appointments.length;
    const originalEventLength = this.appointmentNotificationEvents.length;
    const originalAppointmentId = this.nextIds.appointment;
    const originalEventId = this.nextIds.appointmentNotificationEvent;
    const now = new Date();
    const series: AppointmentSeries = {
      ...request.series, notificationRevision: 1, status: "active", createdAt: now, updatedAt: now,
    };
    try {
      const createdAppointments: Appointment[] = [];
      for (let occurrenceIndex = 0; occurrenceIndex < request.appointments.length; occurrenceIndex += 1) {
        const appointment = request.appointments[occurrenceIndex];
        const created: Appointment = {
          id: this.nextIds.appointment++, locationId: appointment.locationId ?? 1,
          barberId: appointment.barberId, serviceId: appointment.serviceId ?? null,
          startTime: appointment.startTime, customerName: appointment.customerName,
          customerEmail: appointment.customerEmail ?? null, customerPhone: appointment.customerPhone,
          durationMinutes: appointment.durationMinutes, status: appointment.status ?? "booked",
          bufferBeforeMinutesSnapshot: appointment.bufferBeforeMinutesSnapshot ?? 0,
          bufferAfterMinutesSnapshot: appointment.bufferAfterMinutesSnapshot ?? 0,
          serviceNameSnapshot: appointment.serviceNameSnapshot ?? null,
          servicePriceCentsSnapshot: appointment.servicePriceCentsSnapshot ?? null,
          compensationRuleIdSnapshot: null,
          compensationModelSnapshot: null,
          commissionPercentSnapshot: null,
          chairRentCentsSnapshot: null,
          chairRentPeriodSnapshot: null,
          manualOutsideHours: appointment.manualOutsideHours ?? false,
          paymentMethod: appointment.paymentMethod ?? "pending", cancelToken: appointment.cancelToken,
          cancelledAt: null, depositRequired: appointment.depositRequired ?? false,
          depositReason: appointment.depositReason ?? null, editRevision: 0, rescheduleRevision: 0,
          notificationRevision: appointment.reminderAvailableAt ? 1 : 0,
          whatsappOptIn: appointment.whatsappOptIn ?? false,
          whatsappOptInAt: appointment.whatsappOptIn ? appointment.whatsappOptInAt ?? now : null,
          seriesId: series.id, seriesOccurrenceIndex: occurrenceIndex, createdAt: now,
        };
        this.assertNoAppointmentConflict(created);
        this.appointments.push(created);
        createdAppointments.push(created);
        if (appointment.reminderAvailableAt) {
          this.appointmentNotificationEvents.push({
            id: this.nextIds.appointmentNotificationEvent++, appointmentId: created.id, seriesId: null,
            appointmentRequestId: null,
            eventType: "appointment_reminder_day_before", eventRevision: created.notificationRevision,
            eventKey: `appointment:${created.id}:reminder_day_before:${created.notificationRevision}`,
            availableAt: appointment.reminderAvailableAt, appointmentStartTime: toAppointmentDate(created.startTime),
            previousStartTime: null, newStartTime: null, provider: null, templateName: null,
            whatsappStatus: "pending", providerMessageId: null, providerStatus: null, responseStatus: null,
            errorCode: null, processingStartedAt: null, processingCompletedAt: null,
            whatsappAttemptedAt: null, whatsappAcceptedAt: null, sentAt: null, deliveredAt: null,
            readAt: null, failedAt: null, lastProviderTimestamp: null, webhookFallbackClaimedAt: null,
            payloadSnapshot: null, emailStatus: "not_needed", emailProviderMessageId: null,
            emailErrorCode: null, emailAttemptedAt: null, emailSentAt: null, createdAt: now, updatedAt: now,
          });
        }
      }
      const payloadSnapshot = buildRecurringNotificationSnapshot(request, createdAppointments);
      const notificationEvent: AppointmentNotificationEvent = {
        id: this.nextIds.appointmentNotificationEvent++, appointmentId: null, seriesId: series.id,
        appointmentRequestId: null,
        eventType: "appointment_recurring_confirmation", eventRevision: 1,
        eventKey: `series:${series.id}:recurring_confirmation:1`, availableAt: now,
        appointmentStartTime: request.series.firstStartTime,
        previousStartTime: null, newStartTime: null, provider: null, templateName: null, whatsappStatus: "pending",
        providerMessageId: null, providerStatus: null, responseStatus: null, errorCode: null,
        processingStartedAt: null, processingCompletedAt: null, whatsappAttemptedAt: null, whatsappAcceptedAt: null,
        sentAt: null, deliveredAt: null, readAt: null, failedAt: null,
        lastProviderTimestamp: null, webhookFallbackClaimedAt: null, payloadSnapshot,
        emailStatus: "not_needed", emailProviderMessageId: null, emailErrorCode: null,
        emailAttemptedAt: null, emailSentAt: null, createdAt: now, updatedAt: now,
      };
      this.appointmentSeries.push(series);
      this.appointmentNotificationEvents.push(notificationEvent);
      return { series, appointments: createdAppointments, notificationEvent };
    } catch (error) {
      this.appointments.splice(originalAppointmentLength);
      this.appointmentNotificationEvents.splice(originalEventLength);
      this.nextIds.appointment = originalAppointmentId;
      this.nextIds.appointmentNotificationEvent = originalEventId;
      throw error;
    }
  }

  async getAppointmentSeries(id: string): Promise<AppointmentSeries | undefined> {
    return this.appointmentSeries.find((series) => series.id === id);
  }

  async getAppointmentSeriesAppointments(id: string): Promise<Appointment[]> {
    return this.appointments.filter((appointment) => appointment.seriesId === id)
      .sort((left, right) => (left.seriesOccurrenceIndex ?? 0) - (right.seriesOccurrenceIndex ?? 0));
  }

  async updateAppointment(
    id: number,
    appointment: Partial<Omit<Appointment, "id">>,
    expectedStatus?: AppointmentStatus,
    availabilityWindows?: AppointmentAvailabilityWindowInput[],
    guard?: AppointmentWriteGuard,
  ): Promise<Appointment | undefined> {
    if (guard && this.appointments.find(row => row.id === id)?.editRevision !== guard.revision) return undefined;
    const index = this.appointments.findIndex((item) => item.id === id);
    if (index === -1) return undefined;
    if (expectedStatus && this.appointments[index].status !== expectedStatus) return undefined;
    const current = this.appointments[index];
    const candidate = { ...current, ...appointment };
    const currentWindows = this.appointmentAvailabilityWindows
      .filter((window) => window.appointmentId === id)
      .sort((left, right) => toAppointmentDate(left.startTime).getTime() - toAppointmentDate(right.startTime).getTime());
    const startDelta = toAppointmentDate(candidate.startTime).getTime()
      - toAppointmentDate(current.startTime).getTime();
    const normalizedWindows = normalizeAppointmentAvailabilityWindows(
      candidate,
      availabilityWindows !== undefined
        ? availabilityWindows
        : startDelta !== 0 ? shiftAppointmentAvailabilityWindows(currentWindows, startDelta) : currentWindows,
    );
    const windowsChanged = appointmentAvailabilityWindowsChanged(normalizedWindows, currentWindows);
    if (windowsChanged && (current.status !== "booked" || candidate.status !== "booked" || current.seriesId)) {
      throw new AppointmentAvailabilityWindowsError(appointmentAvailabilityWindowsNotEditableCode);
    }
    const compensationSnapshot = candidate.status === "completed" && !current.compensationModelSnapshot
      ? this.resolveAppointmentCompensationSnapshot(candidate)
      : {};
    const updatedAppointment = { ...candidate, ...compensationSnapshot, editRevision: current.editRevision + 1 };
    this.assertNoAppointmentConflict({ ...updatedAppointment, availabilityWindows: normalizedWindows }, id);
    this.appointments[index] = updatedAppointment;
    if (windowsChanged) {
      this.appointmentAvailabilityWindows = this.appointmentAvailabilityWindows
        .filter((window) => window.appointmentId !== id);
      const now = new Date();
      this.appointmentAvailabilityWindows.push(...normalizedWindows.map((window) => ({
        id: this.nextIds.appointmentAvailabilityWindow++, appointmentId: id,
        startTime: toAppointmentDate(window.startTime), endTime: toAppointmentDate(window.endTime),
        createdAt: now, updatedAt: now,
      })));
    }
    if (current.seriesId) {
      const series = this.appointmentSeries.find((item) => item.id === current.seriesId);
      if (series) { series.notificationRevision += 1; series.updatedAt = new Date(); }
    }
    return this.appointments[index];
  }

  async updateAppointmentWithNotification(
    id: number,
    appointment: Partial<Omit<Appointment, "id">>,
    createNotificationEvent: boolean,
    expectedStatus?: AppointmentStatus,
    extras?: AppointmentExtraInput[],
    internalCosts?: AppointmentInternalCostInput[],
    availabilityWindows?: AppointmentAvailabilityWindowInput[],
    reminderAvailableAt?: Date | null,
    guard?: AppointmentWriteGuard,
  ): Promise<UpdateAppointmentWithNotificationResult | undefined> {
    if (guard && this.appointments.find(row => row.id === id)?.editRevision !== guard.revision) return undefined;
    const index = this.appointments.findIndex((item) => item.id === id);
    if (index === -1) return undefined;
    const current = this.appointments[index];
    if (expectedStatus && current.status !== expectedStatus) return undefined;
    const { notificationRevision: _ignoredRevision, ...safePatch } = appointment;
    if (safePatch.customerPhone !== undefined && safePatch.customerPhone !== current.customerPhone) {
      safePatch.whatsappOptIn = false;
      safePatch.whatsappOptInAt = null;
    }
    const changes = getAppointmentUpdateChanges(current, safePatch);
    const currentWindows = this.appointmentAvailabilityWindows
      .filter((window) => window.appointmentId === id)
      .sort((left, right) => toAppointmentDate(left.startTime).getTime() - toAppointmentDate(right.startTime).getTime());
    const normalizedWindows = normalizeAppointmentAvailabilityWindows(
      changes.candidate,
      availabilityWindows !== undefined
        ? availabilityWindows
        : changes.startChanged
          ? shiftAppointmentAvailabilityWindows(
              currentWindows,
              toAppointmentDate(changes.candidate.startTime).getTime() - toAppointmentDate(current.startTime).getTime(),
            )
          : currentWindows,
    );
    const windowsChanged = appointmentAvailabilityWindowsChanged(normalizedWindows, currentWindows);
    const compensationSnapshot = changes.candidate.status === "completed" && !current.compensationModelSnapshot
      ? this.resolveAppointmentCompensationSnapshot(changes.candidate)
      : {};
    const currentExtras = extras === undefined
      ? []
      : this.appointmentExtras
          .filter((extra) => extra.appointmentId === id)
          .sort((left, right) => left.position - right.position);
    const requestedExtras = extras === undefined
      ? undefined
      : validateAppointmentExtraInputs(extras);
    const extrasChanged = requestedExtras !== undefined
      && appointmentExtrasSelectionChanged(requestedExtras, currentExtras);
    const currentInternalCosts = internalCosts === undefined ? [] : this.appointmentInternalCosts
      .filter((cost) => cost.appointmentId === id)
      .sort((left, right) => left.position - right.position);
    const requestedInternalCosts = internalCosts === undefined
      ? undefined
      : validateAppointmentInternalCostInputs(internalCosts);
    const internalCostsChanged = requestedInternalCosts !== undefined
      && appointmentInternalCostsSelectionChanged(requestedInternalCosts, currentInternalCosts);
    let replacementExtras: AppointmentExtraSnapshotInput[] = [];
    let replacementInternalCosts: AppointmentInternalCostSnapshotInput[] = [];
    if (extrasChanged) {
      if (current.status !== "booked" || changes.candidate.status !== "booked" || current.seriesId) {
        throw new AppointmentExtrasError(appointmentExtrasNotEditableCode);
      }
      replacementExtras = this.resolveAppointmentExtraSnapshots(
        current.locationId,
        changes.candidate.serviceId,
        requestedExtras,
        currentExtras,
      );
    }
    if (internalCostsChanged) {
      if (current.status !== "booked" || changes.candidate.status !== "booked" || current.seriesId) {
        throw new AppointmentInternalCostsError(appointmentInternalCostsNotEditableCode);
      }
      replacementInternalCosts = this.resolveAppointmentInternalCostSnapshots(
        current.locationId,
        requestedInternalCosts!,
        currentInternalCosts,
      );
    }
    if (windowsChanged
      && (current.status !== "booked" || changes.candidate.status !== "booked" || current.seriesId)) {
      throw new AppointmentAvailabilityWindowsError(appointmentAvailabilityWindowsNotEditableCode);
    }
    if (changes.changedFields.length === 0 && !extrasChanged && !internalCostsChanged && !windowsChanged) {
      return { appointment: current, notificationEvent: null };
    }
    if (changes.changedFields.length > 0 || windowsChanged) {
      this.assertNoAppointmentConflict({ ...changes.candidate, availabilityWindows: normalizedWindows }, id);
    }
    const notificationContextChanged = changes.startChanged || changes.barberChanged
      || changes.serviceChanged || changes.serviceNameChanged || changes.durationChanged
      || changes.contactChanged || changes.deliveryPreferenceChanged
      || changes.statusChanged;
    const updated: Appointment = changes.changedFields.length > 0 || extrasChanged || internalCostsChanged || windowsChanged
      ? {
          ...changes.candidate,
          ...compensationSnapshot,
          editRevision: current.editRevision + 1,
          notificationRevision: notificationContextChanged
            ? current.notificationRevision + 1
            : current.notificationRevision,
        }
      : current;
    if (changes.changedFields.length > 0 || extrasChanged || internalCostsChanged || windowsChanged) this.appointments[index] = updated;
    if (extrasChanged) {
      this.appointmentExtras = this.appointmentExtras.filter((extra) => extra.appointmentId !== id);
      this.appointmentExtras.push(...replacementExtras.map((snapshot) => ({
        ...snapshot,
        appointmentId: id,
      })));
    }
    if (internalCostsChanged) {
      this.appointmentInternalCosts = this.appointmentInternalCosts.filter((cost) => cost.appointmentId !== id);
      this.appointmentInternalCosts.push(...replacementInternalCosts.map((snapshot) => ({
        ...snapshot,
        id: this.nextIds.appointmentInternalCost++,
        appointmentId: id,
      })));
    }
    if (windowsChanged) {
      this.appointmentAvailabilityWindows = this.appointmentAvailabilityWindows
        .filter((window) => window.appointmentId !== id);
      const now = new Date();
      this.appointmentAvailabilityWindows.push(...normalizedWindows.map((window) => ({
        id: this.nextIds.appointmentAvailabilityWindow++, appointmentId: id,
        startTime: toAppointmentDate(window.startTime), endTime: toAppointmentDate(window.endTime),
        createdAt: now, updatedAt: now,
      })));
    }
    if (current.seriesId && notificationContextChanged) {
      const series = this.appointmentSeries.find((item) => item.id === current.seriesId);
      if (series) { series.notificationRevision += 1; series.updatedAt = new Date(); }
    }
    const now = new Date();
    let notificationEvent: AppointmentNotificationEvent | null = null;
    if (createNotificationEvent && changes.notificationEventType) {
      const eventLabel = changes.notificationEventType === "appointment_rescheduled"
        ? "rescheduled"
        : changes.notificationEventType === "appointment_updated" ? "updated" : "cancelled";
      notificationEvent = {
        id: this.nextIds.appointmentNotificationEvent++, appointmentId: id, seriesId: null,
        appointmentRequestId: null,
        eventType: changes.notificationEventType, eventRevision: updated.notificationRevision,
        eventKey: `appointment:${id}:${eventLabel}:${updated.notificationRevision}`, availableAt: now,
        appointmentStartTime: toAppointmentDate(updated.startTime),
        previousStartTime: changes.notificationEventType === "appointment_rescheduled"
          || changes.notificationEventType === "appointment_cancelled"
          ? toAppointmentDate(current.startTime) : null,
        newStartTime: changes.notificationEventType === "appointment_rescheduled"
          ? toAppointmentDate(updated.startTime) : null,
        provider: null, templateName: null, whatsappStatus: "pending", providerMessageId: null,
        providerStatus: null, responseStatus: null, errorCode: null, processingStartedAt: null,
        processingCompletedAt: null, whatsappAttemptedAt: null, whatsappAcceptedAt: null,
        sentAt: null, deliveredAt: null, readAt: null, failedAt: null, lastProviderTimestamp: null,
        webhookFallbackClaimedAt: null, payloadSnapshot: null, emailStatus: "not_needed",
        emailProviderMessageId: null, emailErrorCode: null, emailAttemptedAt: null,
        emailSentAt: null, createdAt: now, updatedAt: now,
      };
      this.appointmentNotificationEvents.push(notificationEvent);
    }
    if (notificationContextChanged && reminderAvailableAt && updated.status === "booked") {
      this.appointmentNotificationEvents.push({
        id: this.nextIds.appointmentNotificationEvent++, appointmentId: id, seriesId: null,
        appointmentRequestId: null,
        eventType: "appointment_reminder_day_before", eventRevision: updated.notificationRevision,
        eventKey: `appointment:${id}:reminder_day_before:${updated.notificationRevision}`,
        availableAt: reminderAvailableAt, appointmentStartTime: toAppointmentDate(updated.startTime),
        previousStartTime: null, newStartTime: null, provider: null, templateName: null,
        whatsappStatus: "pending", providerMessageId: null, providerStatus: null, responseStatus: null,
        errorCode: null, processingStartedAt: null, processingCompletedAt: null,
        whatsappAttemptedAt: null, whatsappAcceptedAt: null, sentAt: null, deliveredAt: null,
        readAt: null, failedAt: null, lastProviderTimestamp: null, webhookFallbackClaimedAt: null,
        payloadSnapshot: null, emailStatus: "not_needed", emailProviderMessageId: null,
        emailErrorCode: null, emailAttemptedAt: null, emailSentAt: null, createdAt: now, updatedAt: now,
      });
    }
    if (guard?.audit) await this.createAuditLog(guard.audit);
    return { appointment: updated, notificationEvent };
  }

  async completeAppointment(request: CompleteAppointmentRequest): Promise<CompleteAppointmentResult | undefined> {
    const index = this.appointments.findIndex((appointment) => appointment.id === request.appointmentId);
    if (index === -1) return undefined;
    const current = this.appointments[index];
    if (current.status !== "booked" || current.notificationRevision !== request.expectedRevision || (request.expectedEditRevision !== undefined && request.expectedEditRevision !== current.editRevision)) return undefined;
    if (current.seriesId && (request.extras.length > 0 || request.internalCosts.length > 0)) {
      throw new AppointmentExtrasError(appointmentExtrasNotAllowedForRecurringCode);
    }
    const currentExtras = await this.getAppointmentExtras([current.id]);
    const currentCosts = await this.getAppointmentInternalCosts([current.id]);
    const extraSnapshots = this.resolveAppointmentExtraSnapshots(
      current.locationId,
      current.serviceId,
      request.extras,
      currentExtras,
    );
    const costSnapshots = this.resolveAppointmentInternalCostSnapshots(
      current.locationId,
      request.internalCosts,
      currentCosts,
    );
    // The in-memory implementation is used by API/unit tests where concurrent
    // completions can interleave at the awaits above. Re-check the compare-and-
    // set preconditions immediately before mutating, mirroring the guarded
    // UPDATE performed by PostgreSQL.
    const latest = this.appointments[index];
    if (latest.status !== "booked" || latest.notificationRevision !== request.expectedRevision || (request.expectedEditRevision !== undefined && request.expectedEditRevision !== latest.editRevision)) {
      return undefined;
    }
    const appointment: Appointment = {
      ...latest,
      ...(!latest.compensationModelSnapshot ? this.resolveAppointmentCompensationSnapshot(latest) : {}),
      status: "completed",
      paymentMethod: request.paymentMethod,
      cancelledAt: null,
      editRevision: latest.editRevision + 1, notificationRevision: latest.notificationRevision + 1,
    };
    this.appointments[index] = appointment;
    this.appointmentExtras = this.appointmentExtras.filter((extra) => extra.appointmentId !== current.id);
    this.appointmentExtras.push(...extraSnapshots.map((snapshot) => ({ ...snapshot, appointmentId: current.id })));
    this.appointmentInternalCosts = this.appointmentInternalCosts.filter((cost) => cost.appointmentId !== current.id);
    const internalCosts = costSnapshots.map((snapshot) => ({
      ...snapshot,
      id: this.nextIds.appointmentInternalCost++,
      appointmentId: current.id,
    }));
    this.appointmentInternalCosts.push(...internalCosts);
    if (request.auditLog) {
      const now = new Date();
      this.auditLogs.push({
        ...request.auditLog,
        id: this.nextIds.auditLog++,
        entityId: current.id,
        locationId: request.auditLog.locationId ?? current.locationId,
        actorId: request.auditLog.actorId ?? null,
        actorName: request.auditLog.actorName ?? null,
        actorUserId: request.auditLog.actorUserId ?? null,
        actorProfessionalId: request.auditLog.actorProfessionalId ?? null,
        metadata: request.auditLog.metadata ?? null,
        createdAt: now,
      });
    }
    return {
      appointment,
      extras: extraSnapshots.map((snapshot) => ({ ...snapshot, appointmentId: current.id })),
      internalCosts,
    };
  }

  async rescheduleAppointment(
    id: number,
    expectedRevision: number,
    startTime: Date,
    reminderAvailableAt?: Date | null,
    guard?: AppointmentWriteGuard,
  ): Promise<RescheduleAppointmentResult | undefined> {
    if (guard && this.appointments.find(row => row.id === id)?.editRevision !== guard.revision) return undefined;
    const index = this.appointments.findIndex((appointment) => appointment.id === id);
    if (index === -1) return undefined;
    const current = this.appointments[index];
    if (current.status !== "booked" || current.rescheduleRevision !== expectedRevision) return undefined;

    const updated: Appointment = {
      ...current,
      editRevision: current.editRevision + 1,
      startTime,
      rescheduleRevision: current.rescheduleRevision + 1,
      notificationRevision: current.notificationRevision + 1,
    };
    const currentWindows = this.appointmentAvailabilityWindows
      .filter((window) => window.appointmentId === id)
      .sort((left, right) => toAppointmentDate(left.startTime).getTime() - toAppointmentDate(right.startTime).getTime());
    const normalizedWindows = normalizeAppointmentAvailabilityWindows(
      updated,
      shiftAppointmentAvailabilityWindows(
        currentWindows,
        startTime.getTime() - toAppointmentDate(current.startTime).getTime(),
      ),
    );
    this.assertNoAppointmentConflict({ ...updated, availabilityWindows: normalizedWindows }, id);
    this.appointments[index] = updated;
    if (appointmentAvailabilityWindowsChanged(normalizedWindows, currentWindows)) {
      this.appointmentAvailabilityWindows = this.appointmentAvailabilityWindows
        .filter((window) => window.appointmentId !== id);
      const now = new Date();
      this.appointmentAvailabilityWindows.push(...normalizedWindows.map((window) => ({
        id: this.nextIds.appointmentAvailabilityWindow++, appointmentId: id,
        startTime: toAppointmentDate(window.startTime), endTime: toAppointmentDate(window.endTime),
        createdAt: now, updatedAt: now,
      })));
    }
    if (current.seriesId) {
      const series = this.appointmentSeries.find((item) => item.id === current.seriesId);
      if (series) { series.notificationRevision += 1; series.updatedAt = new Date(); }
    }

    const now = new Date();
    const notificationEvent: AppointmentNotificationEvent = {
      id: this.nextIds.appointmentNotificationEvent++,
      appointmentId: id,
      seriesId: null,
      appointmentRequestId: null,
      eventType: "appointment_rescheduled",
      eventRevision: updated.notificationRevision,
      eventKey: `appointment:${id}:rescheduled:${updated.notificationRevision}`,
      availableAt: now,
      appointmentStartTime: startTime,
      previousStartTime: toAppointmentDate(current.startTime),
      newStartTime: startTime,
      provider: null,
      templateName: null,
      whatsappStatus: "pending",
      providerMessageId: null,
      providerStatus: null,
      responseStatus: null,
      errorCode: null,
      processingStartedAt: null,
      processingCompletedAt: null,
      whatsappAttemptedAt: null,
      whatsappAcceptedAt: null,
      sentAt: null,
      deliveredAt: null,
      readAt: null,
      failedAt: null,
      lastProviderTimestamp: null,
      webhookFallbackClaimedAt: null,
      payloadSnapshot: null,
      emailStatus: "not_needed",
      emailProviderMessageId: null,
      emailErrorCode: null,
      emailAttemptedAt: null,
      emailSentAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.appointmentNotificationEvents.push(notificationEvent);
    if (reminderAvailableAt) {
      this.appointmentNotificationEvents.push({
        ...notificationEvent,
        id: this.nextIds.appointmentNotificationEvent++,
        eventType: "appointment_reminder_day_before",
        eventKey: `appointment:${id}:reminder_day_before:${updated.notificationRevision}`,
        availableAt: reminderAvailableAt,
        previousStartTime: null,
        newStartTime: null,
      });
    }
    return { appointment: updated, notificationEvent };
  }

  async cancelAppointment(
    id: number,
    expectedStatus: "booked",
    status: "cancelled" | "late_cancelled",
    guard?: AppointmentWriteGuard,
  ): Promise<CancelAppointmentResult | undefined> {
    if (guard && this.appointments.find(row => row.id === id)?.editRevision !== guard.revision) return undefined;
    const index = this.appointments.findIndex((appointment) => appointment.id === id);
    if (index === -1 || this.appointments[index].status !== expectedStatus) return undefined;
    const current = this.appointments[index];
    const now = new Date();
    const revision = current.notificationRevision + 1;
    const updated: Appointment = {
      ...current, editRevision: current.editRevision + 1, status, cancelledAt: now, paymentMethod: "pending", notificationRevision: revision,
    };
    this.appointments[index] = updated;
    if (current.seriesId) {
      const series = this.appointmentSeries.find((item) => item.id === current.seriesId);
      if (series) { series.notificationRevision += 1; series.updatedAt = now; }
    }
    const notificationEvent: AppointmentNotificationEvent = {
      id: this.nextIds.appointmentNotificationEvent++, appointmentId: id, seriesId: null,
      appointmentRequestId: null,
      eventType: "appointment_cancelled", eventRevision: revision,
      eventKey: `appointment:${id}:cancelled:${revision}`,
      availableAt: now,
      appointmentStartTime: toAppointmentDate(current.startTime),
      previousStartTime: toAppointmentDate(current.startTime), newStartTime: null,
      provider: null, templateName: null, whatsappStatus: "pending",
      providerMessageId: null, providerStatus: null, responseStatus: null, errorCode: null,
      processingStartedAt: null, processingCompletedAt: null, whatsappAttemptedAt: null, whatsappAcceptedAt: null,
      sentAt: null, deliveredAt: null, readAt: null, failedAt: null,
      lastProviderTimestamp: null, webhookFallbackClaimedAt: null,
      payloadSnapshot: null,
      emailStatus: "not_needed", emailProviderMessageId: null, emailErrorCode: null,
      emailAttemptedAt: null, emailSentAt: null, createdAt: now, updatedAt: now,
    };
    this.appointmentNotificationEvents.push(notificationEvent);
    return { appointment: updated, notificationEvent };
  }

  async updateAppointmentStatus(
    id: number,
    status: AppointmentStatus,
    paymentMethod?: AppointmentPaymentMethod,
    guard?: AppointmentWriteGuard,
  ): Promise<Appointment | undefined> {
    if (guard && this.appointments.find(row => row.id === id)?.editRevision !== guard.revision) return undefined;
    const patch: Partial<Omit<Appointment, "id">> = {
      status,
      paymentMethod: status === "completed" ? (paymentMethod || "pending") : "pending",
      notificationRevision: (this.appointments.find((appointment) => appointment.id === id)?.notificationRevision || 0) + 1,
    };
    if (status === "cancelled" || status === "late_cancelled") {
      patch.cancelledAt = new Date();
    }
    if (status === "booked" || status === "completed") {
      patch.cancelledAt = null;
    }
    return this.updateAppointment(id, patch);
  }

  async updateAppointmentStatusIfCurrent(
    id: number,
    currentStatus: AppointmentStatus,
    status: AppointmentStatus,
    paymentMethod?: AppointmentPaymentMethod,
    guard?: AppointmentWriteGuard,
  ): Promise<Appointment | undefined> {
    if (guard && this.appointments.find(row => row.id === id)?.editRevision !== guard.revision) return undefined;
    const current = this.appointments.find((appointment) => appointment.id === id);
    if (!current || current.status !== currentStatus) return undefined;
    return this.updateAppointmentStatus(id, status, paymentMethod);
  }

  async getAdminByUsername(username: string): Promise<Admin | undefined> {
    return this.admins.find((admin) => admin.username === username);
  }

  async createAdmin(admin: CreateAdminRequest): Promise<Admin> {
    if (this.admins.some((existing) => existing.username.toLowerCase() === admin.username.toLowerCase())) {
      const error = new Error("Duplicate admin username") as Error & { code?: string };
      error.code = "23505";
      throw error;
    }
    const newAdmin: Admin = {
      id: this.nextIds.admin++,
      username: admin.username,
      email: admin.email ?? null,
      password: admin.password,
      userId: null,
    };
    this.admins.push(newAdmin);
    return newAdmin;
  }

  async updateAdminPassword(id: number, password: string): Promise<void> {
    const admin = this.admins.find((candidate) => candidate.id === id);
    if (admin) admin.password = password;
  }

  async getBlacklist(locationId: number): Promise<Blacklist[]> {
    return this.blacklist.filter((entry) => entry.locationId === locationId).sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
  }

  async addToBlacklist(data: InsertBlacklist): Promise<Blacklist> {
    const entry: Blacklist = {
      id: this.nextIds.blacklist++,
      locationId: data.locationId,
      phone: data.phone,
      email: data.email ?? null,
      reason: data.reason ?? null,
      createdAt: new Date(),
    };
    this.blacklist.push(entry);
    return entry;
  }

  async removeFromBlacklist(id: number, locationId: number): Promise<void> {
    this.blacklist = this.blacklist.filter((entry) =>
      entry.id !== id || entry.locationId !== locationId,
    );
  }

  async isBlacklisted(locationId: number, email?: string, phone?: string): Promise<boolean> {
    const hasPhone = Boolean(phone?.replace(/\D/g, ""));
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail && !hasPhone) return false;

    return this.blacklist.some((entry) =>
      entry.locationId === locationId && (
        (hasPhone && supportedPhonesMatch(entry.phone, phone)) ||
        (normalizedEmail && normalizeEmail(entry.email) === normalizedEmail)
      ),
    );
  }

  async getShopAvailability(locationId?: number): Promise<ShopAvailability[]> {
    return this.shopAvailability.filter((row) => locationId === undefined || row.locationId === locationId).sort(
      (a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime),
    );
  }

  async replaceShopAvailability(rows: CreateShopAvailabilityRequest[], locationId = 1): Promise<ShopAvailability[]> {
    this.shopAvailability = this.shopAvailability.filter((row) => row.locationId !== locationId);
    const createdRows = rows.map((row) => ({
      id: this.nextIds.shopAvailability++,
      locationId,
      dayOfWeek: row.dayOfWeek,
      startTime: row.startTime,
      endTime: row.endTime,
      isOpen: row.isOpen ?? true,
    }));
    this.shopAvailability.push(...createdRows);
    return createdRows;
  }

  async getBarberAvailability(barberId: number, locationId?: number): Promise<BarberAvailability[]> {
    return this.barberAvailability
      .filter((row) => row.barberId === barberId)
      .filter((row) => locationId === undefined || row.locationId === locationId)
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));
  }

  async getAllBarberAvailability(locationId?: number): Promise<BarberAvailability[]> {
    return this.barberAvailability.filter((row) => locationId === undefined || row.locationId === locationId).sort(
      (a, b) => a.barberId - b.barberId || a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime),
    );
  }

  async replaceBarberAvailability(
    barberId: number,
    rows: Omit<CreateBarberAvailabilityRequest, "barberId">[],
    locationId = 1,
  ): Promise<BarberAvailability[]> {
    this.barberAvailability = this.barberAvailability.filter((row) => row.barberId !== barberId || row.locationId !== locationId);
    const createdRows = rows.map((row) => ({
      id: this.nextIds.availability++,
      locationId,
      barberId,
      dayOfWeek: row.dayOfWeek,
      startTime: row.startTime,
      endTime: row.endTime,
      isWorking: row.isWorking ?? true,
    }));
    this.barberAvailability.push(...createdRows);
    return createdRows;
  }

  async getAllBarberServices(locationId: number): Promise<BarberService[]> {
    return [...this.barberServices].sort(
      (a, b) => a.barberId - b.barberId || a.serviceId - b.serviceId,
    ).filter((row) => row.locationId === locationId);
  }

  async getBarberServiceIds(barberId: number, locationId: number): Promise<number[]> {
    return this.barberServices
      .filter((row) => row.barberId === barberId && row.locationId === locationId)
      .map((row) => row.serviceId)
      .sort((a, b) => a - b);
  }

  async replaceBarberServices(barberId: number, locationId: number, serviceIds: number[]): Promise<BarberService[]> {
    const allowedServiceIds = new Set(await getServiceIdsForLocation(locationId, true));
    const uniqueServiceIds = Array.from(new Set(serviceIds));
    if (uniqueServiceIds.some((serviceId) => !allowedServiceIds.has(serviceId))) {
      const error = new Error("Barber service is not assigned to this location") as Error & { code?: string };
      error.code = "23503";
      throw error;
    }
    this.barberServices = this.barberServices.filter((row) =>
      row.barberId !== barberId || row.locationId !== locationId
    );
    const createdRows = uniqueServiceIds.map((serviceId) => ({ barberId, serviceId, locationId }));
    this.barberServices.push(...createdRows);
    return createdRows;
  }

  async assignBarberToLocationWithServices(
    barberId: number,
    locationId: number,
    serviceIds: number[],
  ): Promise<BarberService[]> {
    const allowedServiceIds = new Set(await getServiceIdsForLocation(locationId, true));
    if (serviceIds.some((serviceId) => !allowedServiceIds.has(serviceId))) {
      const error = new Error("Barber service is not assigned to this location") as Error & { code?: string };
      error.code = "23503";
      throw error;
    }
    await assignBarberToLocationRecord(barberId, locationId);
    return this.replaceBarberServices(barberId, locationId, serviceIds);
  }

  async createBarberInvite(invite: CreateBarberInviteRequest): Promise<BarberInvite> {
    const newInvite: BarberInvite = {
      id: this.nextIds.invite++,
      barberId: invite.barberId,
      token: invite.token,
      expiresAt: invite.expiresAt,
      usedAt: invite.usedAt ?? null,
      createdAt: new Date(),
    };
    this.barberInvites.push(newInvite);
    return newInvite;
  }

  async createBarberInviteReplacingActive(invite: CreateBarberInviteRequest): Promise<BarberInvite> {
    await this.invalidateBarberInvites(invite.barberId);
    return this.createBarberInvite(invite);
  }

  async getBarberInviteByToken(token: string): Promise<BarberInvite | undefined> {
    return this.barberInvites.find((invite) => invite.token === token);
  }

  async markBarberInviteUsed(id: number): Promise<BarberInvite | undefined> {
    const index = this.barberInvites.findIndex((invite) => invite.id === id);
    if (index === -1) return undefined;
    this.barberInvites[index] = { ...this.barberInvites[index], usedAt: new Date() };
    return this.barberInvites[index];
  }

  async invalidateBarberInvites(barberId: number): Promise<void> {
    const now = new Date();
    this.barberInvites = this.barberInvites.map((invite) =>
      invite.barberId === barberId && !invite.usedAt ? { ...invite, usedAt: now } : invite,
    );
  }

  async acceptBarberInvite(inviteId: number, barberId: number, password: string): Promise<Barber | undefined> {
    const inviteIndex = this.barberInvites.findIndex((invite) =>
      invite.id === inviteId &&
      invite.barberId === barberId &&
      !invite.usedAt &&
      invite.expiresAt > new Date(),
    );
    const barberIndex = this.barbers.findIndex((barber) => barber.id === barberId);
    if (inviteIndex === -1 || barberIndex === -1) return undefined;

    this.barberInvites[inviteIndex] = { ...this.barberInvites[inviteIndex], usedAt: new Date() };
    this.barbers[barberIndex] = { ...this.barbers[barberIndex], password };
    return this.barbers[barberIndex];
  }

  async getCustomerNoteByIdentity(identity: CustomerNoteIdentityInput): Promise<CustomerNote | undefined> {
    const normalized = normalizeCustomerNoteIdentity(identity);
    if (!normalized.phone && !normalized.email) {
      throw new Error("Customer note identity requires a phone or email.");
    }
    const matches = this.customerNotes.filter((note) =>
      note.locationId === normalized.locationId
      && note.customerNameKey === normalized.customerNameKey
      && ((normalized.phone && note.phone === normalized.phone)
        || (normalized.email && note.emailKey === normalized.email)),
    );
    if (matches.length > 1) throw new CustomerNoteIdentityConflictError();
    return matches[0];
  }

  async upsertCustomerNote(note: UpsertCustomerNoteInput): Promise<CustomerNote> {
    const normalized = normalizeCustomerNoteIdentity(note);
    if (!normalized.phone && !normalized.email) {
      throw new Error("Customer note identity requires a phone or email.");
    }
    const now = new Date();
    const matchingIndexes = this.customerNotes.flatMap((item, index) => (
      item.locationId === normalized.locationId
      && item.customerNameKey === normalized.customerNameKey
      && ((normalized.phone && item.phone === normalized.phone)
        || (normalized.email && item.emailKey === normalized.email))
        ? [index]
        : []
    ));
    if (matchingIndexes.length > 1) throw new CustomerNoteIdentityConflictError();
    const existingIndex = matchingIndexes[0];
    if (existingIndex !== undefined) {
      const existing = this.customerNotes[existingIndex];
      this.customerNotes[existingIndex] = {
        ...existing,
        phone: existing.phone || normalized.phone,
        email: existing.emailKey ? existing.email : normalized.email,
        emailKey: existing.emailKey || normalized.email,
        notes: note.notes || "",
        updatedAt: now,
      };
      return this.customerNotes[existingIndex];
    }

    const savedNote: CustomerNote = {
      id: this.nextIds.customerNote++,
      locationId: normalized.locationId,
      phone: normalized.phone,
      customerNameKey: normalized.customerNameKey,
      email: normalized.email,
      emailKey: normalized.email,
      notes: note.notes || "",
      createdAt: now,
      updatedAt: now,
    };
    this.customerNotes.push(savedNote);
    return savedNote;
  }

  async getAuditLogs(limit = 50, locationId?: number): Promise<AuditLog[]> {
    return [...this.auditLogs]
      .filter((entry) => locationId === undefined || entry.locationId === locationId)
      .sort((a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id - a.id,
      )
      .slice(0, limit);
  }

  async createAuditLog(log: CreateAuditLogRequest): Promise<AuditLog> {
    const entry: AuditLog = {
      id: this.nextIds.auditLog++,
      actorType: log.actorType,
      actorId: log.actorId ?? null,
      actorName: log.actorName ?? null,
      actorUserId: log.actorUserId ?? null,
      actorProfessionalId: log.actorProfessionalId ?? null,
      locationId: log.locationId ?? null,
      action: log.action,
      entityType: log.entityType,
      entityId: log.entityId ?? null,
      summary: log.summary,
      metadata: log.metadata ?? null,
      createdAt: new Date(),
    };
    this.auditLogs.push(entry);
    return entry;
  }

  async getBarberCompensationRules(barberId?: number, locationId?: number): Promise<BarberCompensationRule[]> {
    return this.barberCompensationRules
      .filter((rule) => (barberId === undefined || rule.barberId === barberId)
        && (locationId === undefined || rule.locationId === locationId))
      .sort((a, b) =>
        a.barberId - b.barberId ||
        a.locationId - b.locationId ||
        new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime() ||
        b.id - a.id,
      );
  }

  async createBarberCompensationRule(rule: CreateBarberCompensationRuleRequest): Promise<BarberCompensationRule> {
    const created: BarberCompensationRule = {
      id: this.nextIds.barberCompensationRule++,
      barberId: rule.barberId,
      locationId: rule.locationId,
      model: rule.model ?? "none",
      commissionPercent: rule.commissionPercent ?? null,
      chairRentCents: rule.chairRentCents ?? null,
      chairRentPeriod: rule.chairRentPeriod ?? null,
      effectiveFrom: rule.effectiveFrom,
      createdAt: new Date(),
    };
    this.barberCompensationRules.push(created);
    return created;
  }

  async getBusinessExpenses(filters: {
    startDate?: string;
    endDate?: string;
    category?: string;
    locationId?: number;
    timeZone?: string;
  } = {}): Promise<BusinessExpense[]> {
    const start = filters.startDate
      ? (filters.timeZone ? getCalendarDateBounds(filters.startDate, filters.timeZone) : getShopDateBounds(filters.startDate)).start
      : undefined;
    const endExclusive = filters.endDate
      ? (filters.timeZone ? getCalendarDateBounds(filters.endDate, filters.timeZone) : getShopDateBounds(filters.endDate)).endExclusive
      : undefined;

    return this.businessExpenses
      .filter((expense) => {
        if (filters.locationId !== undefined && expense.locationId !== filters.locationId) return false;
        const expenseDate = new Date(expense.expenseDate);
        if (start && expenseDate < start) return false;
        if (endExclusive && expenseDate >= endExclusive) return false;
        if (filters.category && filters.category !== "all" && expense.category !== filters.category) return false;
        return true;
      })
      .sort((a, b) =>
        new Date(b.expenseDate).getTime() - new Date(a.expenseDate).getTime() || b.id - a.id,
      );
  }

  async createBusinessExpense(expense: CreateBusinessExpenseRequest): Promise<BusinessExpense> {
    const now = new Date();
    const created: BusinessExpense = {
      id: this.nextIds.businessExpense++,
      locationId: expense.locationId ?? 1,
      category: expense.category,
      description: expense.description,
      amountCents: expense.amountCents,
      expenseDate: expense.expenseDate,
      recurrence: expense.recurrence ?? "once",
      notes: expense.notes ?? null,
      recurringSeriesId: expense.recurringSeriesId ?? null,
      recurringVersionId: expense.recurringVersionId ?? null,
      scheduledDate: expense.scheduledDate ?? null,
      isOccurrenceOverride: expense.isOccurrenceOverride ?? false,
      createdAt: now,
      updatedAt: now,
    };
    this.businessExpenses.push(created);
    return created;
  }

  async updateBusinessExpense(id: number, expense: Partial<CreateBusinessExpenseRequest>): Promise<BusinessExpense | undefined> {
    const index = this.businessExpenses.findIndex((item) => item.id === id);
    if (index === -1) return undefined;
    this.businessExpenses[index] = {
      ...this.businessExpenses[index],
      ...expense,
      updatedAt: new Date(),
    };
    return this.businessExpenses[index];
  }

  async deleteBusinessExpense(id: number): Promise<void> {
    this.businessExpenses = this.businessExpenses.filter((expense) => expense.id !== id);
  }

  async createWhatsappMessage(message: CreateWhatsappMessageRequest): Promise<WhatsappMessage> {
    const now = new Date();
    const created: WhatsappMessage = {
      id: this.nextIds.whatsappMessage++,
      appointmentId: message.appointmentId ?? null,
      messageType: message.messageType,
      phone: message.phone,
      providerMessageId: message.providerMessageId ?? null,
      status: message.status ?? "pending",
      providerStatus: message.providerStatus ?? null,
      responseStatus: message.responseStatus ?? null,
      responseBody: message.responseBody ?? null,
      webhookPayload: message.webhookPayload ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.whatsappMessages.push(created);
    return created;
  }

  async getAppointmentNotificationEvent(id: number): Promise<AppointmentNotificationEvent | undefined> {
    return this.appointmentNotificationEvents.find((event) => event.id === id);
  }

  async getAppointmentNotificationEvents(appointmentId: number): Promise<AppointmentNotificationEvent[]> {
    return this.appointmentNotificationEvents.filter((event) => event.appointmentId === appointmentId)
      .sort((a, b) => a.eventRevision - b.eventRevision || a.id - b.id);
  }

  async getAppointmentNotificationEventByProviderId(providerMessageId: string): Promise<AppointmentNotificationEvent | undefined> {
    return this.appointmentNotificationEvents.find((event) => event.providerMessageId === providerMessageId);
  }

  async claimAppointmentNotificationEvent(
    id: number,
    availableBefore = new Date(),
    includeReminders = true,
  ): Promise<AppointmentNotificationEvent | undefined> {
    const index = this.appointmentNotificationEvents.findIndex((event) => event.id === id
      && event.availableAt <= availableBefore
      && (includeReminders || event.eventType !== "appointment_reminder_day_before"));
    if (index === -1 || this.appointmentNotificationEvents[index].processingStartedAt) return undefined;
    const now = new Date();
    this.appointmentNotificationEvents[index] = {
      ...this.appointmentNotificationEvents[index],
      processingStartedAt: now,
      updatedAt: now,
    };
    return this.appointmentNotificationEvents[index];
  }

  async claimNextAppointmentNotificationEvent(
    leaseBefore: Date,
    includeUnattemptedWhatsappOptIn = true,
    availableBefore = new Date(),
    includeReminders = true,
  ): Promise<AppointmentNotificationEvent | undefined> {
    const event = this.appointmentNotificationEvents.find((candidate) =>
      (!candidate.processingCompletedAt || (
        candidate.emailStatus === "pending" && candidate.whatsappStatus === "failed"
        && candidate.providerMessageId !== null && candidate.emailAttemptedAt === null && candidate.webhookFallbackClaimedAt === null
      ))
      && candidate.availableAt <= availableBefore
      && (includeReminders || candidate.eventType !== "appointment_reminder_day_before")
      && (!candidate.processingStartedAt || candidate.processingStartedAt < leaseBefore)
      && (candidate.seriesId !== null || includeUnattemptedWhatsappOptIn
        || !this.appointments.find((appointment) => appointment.id === candidate.appointmentId)?.whatsappOptIn
        || candidate.whatsappAttemptedAt !== null));
    if (!event) return undefined;
    event.processingStartedAt = new Date();
    event.updatedAt = new Date();
    return event;
  }

  async claimAppointmentNotificationWhatsappAttempt(id: number): Promise<AppointmentNotificationEvent | undefined> {
    const event = this.appointmentNotificationEvents.find((candidate) => candidate.id === id);
    if (!event || event.whatsappStatus !== "pending" || event.whatsappAttemptedAt) return undefined;
    event.whatsappAttemptedAt = new Date();
    event.updatedAt = new Date();
    return event;
  }

  async updateAppointmentNotificationEvent(
    id: number,
    patch: Partial<Omit<AppointmentNotificationEvent, "id" | "appointmentId" | "seriesId" | "eventKey" | "eventType" | "eventRevision" | "createdAt">>,
    guard?: { whatsappStatus: string; unattempted?: boolean },
  ): Promise<AppointmentNotificationEvent | undefined> {
    const index = this.appointmentNotificationEvents.findIndex((event) => event.id === id
      && (!guard || event.whatsappStatus === guard.whatsappStatus)
      && (!guard?.unattempted || !event.whatsappAttemptedAt));
    if (index === -1) return undefined;
    this.appointmentNotificationEvents[index] = {
      ...this.appointmentNotificationEvents[index],
      ...patch,
      updatedAt: new Date(),
    };
    return this.appointmentNotificationEvents[index];
  }

  async hasAppointmentNotificationManualContact(_id: number): Promise<boolean> {
    // Manual contact is available only in the PostgreSQL-backed Beauty v2 Admin.
    return false;
  }

  async startReservedAppointmentNotificationEmail<T>(
    id: number, eligibilityError: string | undefined, submit: () => Promise<T>,
  ): Promise<{ result: Promise<T> } | undefined> {
    const event = this.appointmentNotificationEvents.find((item) => item.id === id);
    if (!event || event.emailStatus !== "sending") return undefined;
    const delivered = ["delivered", "read"].includes(event.whatsappStatus) || this.metaWebhookReceipts.some((receipt) =>
      receipt.providerMessageId === event.providerMessageId && ["delivered", "read"].includes(receipt.status));
    const skipReason = delivered ? "WHATSAPP_DELIVERED" : eligibilityError;
    if (skipReason) {
      await this.updateAppointmentNotificationEvent(id, { emailStatus: "skipped", emailErrorCode: skipReason, emailAttemptedAt: null });
      return undefined;
    }
    return { result: submit() };
  }

  async claimAppointmentNotificationEmail(id: number, skipReason?: string): Promise<AppointmentNotificationEvent | undefined> {
    const index = this.appointmentNotificationEvents.findIndex((event) => event.id === id
      && ["failed", "skipped"].includes(event.whatsappStatus)
      && ["not_needed", "pending"].includes(event.emailStatus)
      && event.emailAttemptedAt === null
      && event.webhookFallbackClaimedAt === null
      && !this.metaWebhookReceipts.some((receipt) => receipt.providerMessageId === event.providerMessageId
        && ["delivered", "read"].includes(receipt.status)));
    if (index < 0) return undefined;
    const event = this.appointmentNotificationEvents[index];
    const now = new Date();
    this.appointmentNotificationEvents[index] = {
      ...event,
      emailStatus: skipReason ? "skipped" : "sending",
      emailErrorCode: skipReason ?? null,
      emailAttemptedAt: skipReason ? null : now,
      webhookFallbackClaimedAt: event.emailStatus === "pending" ? now : null,
      updatedAt: now,
    };
    return this.appointmentNotificationEvents[index];
  }

  async applyAppointmentNotificationReceipt(id: number, status: AppointmentReceiptStatus, receipt: MetaWebhookReceipt): Promise<void> {
    const event = this.appointmentNotificationEvents.find((candidate) => candidate.id === id);
    if (!event || event.providerMessageId !== receipt.providerMessageId) return;
    const definitiveFailure = status === "failed" && classifyMetaAppointmentError(receipt.errorCode) === "definitive";
    const strongerFailure = definitiveFailure && event.whatsappStatus === "failed"
      && classifyMetaAppointmentError(event.errorCode) !== "definitive";
    if (!strongerFailure && receiptPrecedence.findIndex((value) => value === event.whatsappStatus) >= receiptPrecedence.indexOf(status)) return;
    const statusAt = receipt.providerTimestamp ?? receipt.createdAt;
    const errorCode = receipt.errorCode ? `META_ERROR_${receipt.errorCode}` : "META_FAILED";
    const emailPending = event.emailStatus === "not_needed" && !event.emailAttemptedAt && !event.webhookFallbackClaimedAt
      && definitiveFailure;
    await this.updateAppointmentNotificationEvent(id, {
      whatsappStatus: status,
      providerStatus: status === "failed" ? errorCode : `META_${status.toUpperCase()}`,
      errorCode: status === "failed" ? errorCode : null,
      lastProviderTimestamp: receipt.providerTimestamp,
      ...(status === "sent" ? { sentAt: statusAt } : {}),
      ...(status === "delivered" ? { deliveredAt: statusAt } : {}),
      ...(status === "read" ? { readAt: statusAt } : {}),
      ...(status === "failed" ? { failedAt: statusAt, ...(emailPending ? { emailStatus: "pending" } : {}) } : {}),
      ...((status === "delivered" || status === "read") && event.emailStatus === "pending" ? { emailStatus: "not_needed" } : {}),
    });
  }

  async createMetaWebhookReceipt(receipt: CreateMetaWebhookReceiptRequest): Promise<{ receipt: MetaWebhookReceipt; created: boolean }> {
    const existing = this.metaWebhookReceipts.find((item) => item.receiptKey === receipt.receiptKey);
    if (existing) return { receipt: existing, created: false };
    const created: MetaWebhookReceipt = {
      ...receipt, id: this.nextIds.metaWebhookReceipt++, notificationEventId: receipt.notificationEventId ?? null, createdAt: new Date(),
    };
    this.metaWebhookReceipts.push(created);
    return { receipt: created, created: true };
  }

  async getMetaWebhookReceipts(providerMessageId: string): Promise<MetaWebhookReceipt[]> {
    return this.metaWebhookReceipts.filter((receipt) => receipt.providerMessageId === providerMessageId)
      .sort((a, b) => (a.providerTimestamp?.getTime() || 0) - (b.providerTimestamp?.getTime() || 0) || a.id - b.id);
  }

  async reconcileMetaWebhookReceipts(providerMessageId: string, eventId: number): Promise<void> {
    for (const receipt of this.metaWebhookReceipts) {
      if (receipt.providerMessageId === providerMessageId && receipt.notificationEventId === null) {
        receipt.notificationEventId = eventId;
      }
    }
  }

  async claimMetaInboundAutoReply(request: ClaimMetaInboundAutoReplyRequest): Promise<ClaimMetaInboundAutoReplyResult> {
    const duplicate = this.metaWebhookReceipts.find((item) => item.receiptKey === request.receiptKey);
    if (duplicate) return { claimed: false, reason: "duplicate" };
    const senderSummary = JSON.stringify({ senderKey: request.senderKey });
    const recent = this.metaWebhookReceipts.find((item) => item.payloadSummary === senderSummary
      && item.createdAt >= request.windowStart
      && (item.status.startsWith("inbound_auto_reply_claimed:")
        || item.status.startsWith("inbound_auto_reply_sent:")
        || item.status.startsWith("inbound_auto_reply_unknown:")));
    if (recent) return { claimed: false, reason: "rate_limited" };
    const receipt: MetaWebhookReceipt = {
      id: this.nextIds.metaWebhookReceipt++, receiptKey: request.receiptKey,
      providerMessageId: request.inboundMessageId, status: `inbound_auto_reply_claimed:${request.messageType}`,
      providerTimestamp: request.providerTimestamp, errorCode: null, wabaId: request.wabaId,
      phoneNumberId: request.phoneNumberId, notificationEventId: null,
      payloadSummary: senderSummary, createdAt: new Date(),
    };
    this.metaWebhookReceipts.push(receipt);
    return { claimed: true, reason: "claimed", receipt };
  }

  async completeMetaInboundAutoReply(receiptId: number, status: string, errorCode?: string | null): Promise<void> {
    const receipt = this.metaWebhookReceipts.find((item) => item.id === receiptId);
    if (receipt) {
      receipt.status = status;
      receipt.errorCode = errorCode ?? null;
    }
  }

  async getWhatsappMessage(id: number): Promise<WhatsappMessage | undefined> {
    return this.whatsappMessages.find((message) => message.id === id);
  }

  async updateWhatsappMessageStatusByProviderId(
    providerMessageId: string,
    status: WhatsappMessageStatus,
    providerStatus?: string | null,
    webhookPayload?: string | null,
  ): Promise<WhatsappMessage | undefined> {
    const index = this.whatsappMessages.findIndex((message) => message.providerMessageId === providerMessageId);
    if (index === -1) return undefined;
    this.whatsappMessages[index] = {
      ...this.whatsappMessages[index],
      status,
      providerStatus: providerStatus ?? null,
      webhookPayload: webhookPayload ?? null,
      updatedAt: new Date(),
    };
    return this.whatsappMessages[index];
  }

  async createVerificationCode(phone: string, code: string): Promise<void> {
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 10);
    this.verificationCodes.push({
      id: this.nextIds.verificationCode++,
      phone,
      code,
      expiresAt,
      used: false,
    });
  }

  async getVerificationCode(phone: string, code: string): Promise<boolean> {
    const verificationCode = this.verificationCodes.find((item) =>
      item.phone === phone && item.code === code && !item.used && item.expiresAt >= new Date(),
    );
    if (!verificationCode) return false;
    verificationCode.used = true;
    return true;
  }

  async hasData(): Promise<boolean> {
    return this.barbers.length > 0;
  }
}

export const storage: IStorage =
  process.env.USE_MEMORY_STORAGE === "true"
    ? new MemoryStorage()
    : new DatabaseStorage();
