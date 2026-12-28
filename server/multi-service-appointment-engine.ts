import { listSpecialHours } from "./special-hours";
import type { SpecialHours } from "@shared/special-hours";
import type { Pool, PoolClient } from "pg";
import { pool as applicationPool } from "./db";
import { parseBeautyV2MasterSwitch } from "@shared/business/v2-features";
import type { BeautyV2FeatureName } from "@shared/business/v2-features";
import {
  assertParallelServiceCompatibility,
  assignParallelExecutionStages,
  assertMultiServicePlanFitsWorkingPeriods,
  MIN_MULTI_SERVICE_SEGMENTS,
  MultiServiceAppointmentValidationError,
  planAppointmentServices,
  planSequentialAppointmentServices,
  serviceCompatibilityKey,
  type MultiServiceAppointmentPlan,
  type MultiServiceSegmentTerms,
  type MultiServiceWorkingPeriod,
} from "@shared/multi-service-appointments";
import {
  calendarDateTimeToInstant,
  getCalendarDateBounds,
  getCalendarDateTimeParts,
} from "./calendar-timezone";
import type { AppointmentRequestExecutionMode } from "@shared/appointment-requests";
import { serializeSafeAuditMetadata } from "./audit-log-security";
import { summarizeAppointmentServices } from "@shared/appointment-service-schedule";

export type MultiServiceSelection = {
  serviceId: number;
  barberId: number;
};

export type CreateMultiServiceAppointmentInput = {
  locationId: number;
  startTime: Date | string;
  customerName: string;
  customerEmail?: string | null;
  customerPhone: string;
  whatsappOptIn?: boolean;
  whatsappOptInAt?: Date | null;
  cancelToken: string;
  manualOutsideHours?: boolean;
  services: MultiServiceSelection[];
  manualCommand?: { key: string; fingerprint: string };
};

export type ValidateMultiServiceAppointmentAvailabilityInput = Pick<
  CreateMultiServiceAppointmentInput,
  "locationId" | "startTime" | "manualOutsideHours" | "services"
> & {
  excludeAppointmentId?: number;
    excludeRequestId?: number;
};

export type MultiServiceRescheduleActor = {
  actorType: "client" | "admin" | "barber" | "system";
  actorId?: number | null;
  actorName?: string | null;
  actorUserId?: number | null;
  actorProfessionalId?: number | null;
};

export type RescheduleMultiServiceAppointmentInput = {
  appointmentId: number;
  locationId: number;
  expectedRevision: number;
  expectedEditRevision?: number;
  segmentBarberIds?: number[];
  startTime: Date | string;
  segmentStarts?: Date[];
  requireFutureCurrentStart?: boolean;
  reminderAvailableAt?: Date | null;
  actor?: MultiServiceRescheduleActor;
};

export type MultiServiceReschedulePreview = {
  date: string;
  timeZone: string;
  starts: string[];
  durationMinutes: number;
  totalPriceCents: number;
  separatedEligible?: boolean;
  partialOverlap?: boolean;
  segmentStarts?: string[][];
  segments: Array<{
    position: number;
    executionStage: number;
    serviceId: number;
    barberId: number;
    startOffsetMinutes: number;
    durationMinutes: number;
    serviceName: string;
    priceCents: number;
  }>;
};

export type RescheduledMultiServiceAppointment = {
  appointmentId: number;
  previousStartTime: Date;
  startTime: Date;
  rescheduleRevision: number;
  notificationRevision: number;
  notificationEventId: number | null;
  reused: boolean;
  segments: StoredMultiServiceSegment[];
};

export type StoredMultiServiceSegment = {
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

export type CreatedMultiServiceAppointment = {
  appointment: {
    id: number;
    locationId: number;
    barberId: number;
    serviceId: number;
    startTime: Date;
    durationMinutes: number;
    serviceNameSnapshot: string;
    servicePriceCentsSnapshot: number;
    status: string;
  };
  segments: StoredMultiServiceSegment[];
  plan: MultiServiceAppointmentPlan;
};

function mapStoredSegment(row: {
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
}): StoredMultiServiceSegment {
  return {
    id: Number(row.id),
    appointmentId: Number(row.appointment_id),
    position: Number(row.position),
    executionStage: Number(row.execution_stage ?? row.position),
    serviceId: Number(row.service_id),
    barberId: Number(row.barber_id),
    startTime: new Date(row.start_time),
    durationMinutes: Number(row.duration_minutes),
    bufferBeforeMinutesSnapshot: Number(row.buffer_before_minutes_snapshot),
    bufferAfterMinutesSnapshot: Number(row.buffer_after_minutes_snapshot),
    serviceNameSnapshot: row.service_name_snapshot,
    servicePriceCentsSnapshot: Number(row.service_price_cents_snapshot),
  };
}

export class MultiServiceFeatureDisabledError extends Error {
  status = 404;
  code = "MULTI_SERVICE_APPOINTMENTS_DISABLED";

  constructor() {
    super("As marcações com vários serviços não estão ativas nesta instalação.");
    this.name = "MultiServiceFeatureDisabledError";
  }
}

export class MultiServiceScopeError extends Error {
  status = 409;
  code = "MULTI_SERVICE_SCOPE_INVALID";

  constructor(message = "Um serviço ou profissional deixou de estar disponível nesta localização.") {
    super(message);
    this.name = "MultiServiceScopeError";
  }
}

export class MultiServiceConflictError extends Error {
  status = 409;
  code = "MULTI_SERVICE_APPOINTMENT_CONFLICT";

  constructor() {
    super("Um dos profissionais já tem uma marcação neste período.");
    this.name = "MultiServiceConflictError";
  }
}

export class MultiServiceRescheduleError extends Error {
  constructor(
    public code:
      | "MULTI_SERVICE_RESCHEDULE_NOT_FOUND"
      | "MULTI_SERVICE_RESCHEDULE_UNAVAILABLE"
      | "MULTI_SERVICE_RESCHEDULE_REVISION_CONFLICT"
      | "MULTI_SERVICE_RESCHEDULE_TOKEN_EXPIRED",
    message: string,
    public status = 409,
  ) {
    super(message);
    this.name = "MultiServiceRescheduleError";
  }
}

export type MultiServiceEngineOptions = {
  masterEnabled?: boolean;
  businessVertical?: string;
  requiredFeatures?: readonly BeautyV2FeatureName[];
  minimumSegments?: number;
  termsSnapshot?: readonly MultiServiceSegmentTerms[];
  afterSegmentsInserted?: (client: PoolClient, appointmentId: number) => Promise<void>;
  afterSegmentsRescheduled?: (client: PoolClient, appointmentId: number) => Promise<void>;
  appointmentNotificationsEnabled?: boolean;
  now?: () => Date;
};

const defaultWorkingPeriods = (weekday: number): MultiServiceWorkingPeriod[] => {
  if (weekday === 1) return [{ start: 14 * 60, end: 20 * 60 }];
  if (weekday >= 2 && weekday <= 5) {
    return [{ start: 9 * 60, end: 13 * 60 }, { start: 14 * 60, end: 20 * 60 }];
  }
  if (weekday === 6) {
    return [{ start: 9 * 60, end: 13 * 60 }, { start: 14 * 60, end: 19 * 60 }];
  }
  return [];
};

function quoteIdentifier(identifier: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Unsafe database identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

function utcTimestamp(value: Date) {
  return value.toISOString().replace("T", " ").replace("Z", "");
}

function lockDayKey(date: Date) {
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000);
}

function parseMinute(value: string) {
  const match = /^(\d{2}):(\d{2})/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function rowsToPeriods(rows: Array<{ start_time: string; end_time: string }>) {
  return rows.flatMap((row): MultiServiceWorkingPeriod[] => {
    const start = parseMinute(row.start_time);
    const end = parseMinute(row.end_time);
    return start !== null && end !== null && end > start ? [{ start, end }] : [];
  });
}

function intersectPeriods(primary: readonly MultiServiceWorkingPeriod[], override: readonly MultiServiceWorkingPeriod[]) {
  const result: MultiServiceWorkingPeriod[] = [];
  for (const left of primary) {
    for (const right of override) {
      const start = Math.max(left.start, right.start);
      const end = Math.min(left.end, right.end);
      if (end > start) result.push({ start, end });
    }
  }
  return result;
}

function databaseCode(error: unknown) {
  let current = error;
  const visited = new Set<object>();
  while (current && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    const candidate = current as { code?: unknown; cause?: unknown };
    if (typeof candidate.code === "string") return candidate.code;
    current = candidate.cause;
  }
  return undefined;
}

export async function assertBeautyV2FeaturesEnabledWithClient(
  client: PoolClient,
  locationId: number,
  options: MultiServiceEngineOptions & { lockFeatureSettings?: boolean },
  table: (name: string) => string,
) {
  const masterEnabled = options.masterEnabled
    ?? parseBeautyV2MasterSwitch(process.env.BEAUTY_V2_FEATURES_ENABLED);
  const vertical = (options.businessVertical ?? process.env.BUSINESS_VERTICAL ?? "barber").trim().toLowerCase();
  if (!masterEnabled || vertical !== "beauty") throw new MultiServiceFeatureDisabledError();

  const requiredFeatures = options.requiredFeatures ?? ["multiServiceAppointments"];
  const settings = await client.query<{ feature_name: BeautyV2FeatureName; location_id: number | null; enabled: boolean }>(`
    SELECT feature_name, location_id, enabled
    FROM ${table("business_feature_settings")}
    WHERE feature_name = ANY($2::text[])
      AND (location_id IS NULL OR location_id = $1)
    ORDER BY feature_name, location_id NULLS FIRST
    ${options.lockFeatureSettings === false ? "" : "FOR SHARE"}
  `, [locationId, requiredFeatures]);
  const effective = new Map<BeautyV2FeatureName, boolean>(
    requiredFeatures.map((feature) => [feature, false]),
  );
  for (const setting of settings.rows) effective.set(setting.feature_name, Boolean(setting.enabled));
  if (requiredFeatures.some((feature) => !effective.get(feature))) throw new MultiServiceFeatureDisabledError();
}

export async function isBeautyV2FeatureEnabledWithClient(
  client: PoolClient,
  locationId: number,
  featureName: BeautyV2FeatureName,
  options: MultiServiceEngineOptions,
  table: (name: string) => string,
) {
  const masterEnabled = options.masterEnabled
    ?? parseBeautyV2MasterSwitch(process.env.BEAUTY_V2_FEATURES_ENABLED);
  const vertical = (options.businessVertical ?? process.env.BUSINESS_VERTICAL ?? "barber").trim().toLowerCase();
  if (!masterEnabled || vertical !== "beauty") return false;
  const result = await client.query<{ location_id: number | null; enabled: boolean }>(`
    SELECT location_id, enabled FROM ${table("business_feature_settings")}
    WHERE feature_name = $2 AND (location_id IS NULL OR location_id = $1)
    ORDER BY location_id NULLS FIRST
    FOR SHARE
  `, [locationId, featureName]);
  let enabled = false;
  for (const row of result.rows) enabled = Boolean(row.enabled);
  return enabled;
}

export async function loadParallelServiceCompatibilityWithClient(
  client: PoolClient,
  locationId: number,
  serviceIds: readonly number[],
  table: (name: string) => string,
) {
  const uniqueIds = Array.from(new Set(serviceIds));
  if (uniqueIds.length < 2) return new Set<string>();
  const result = await client.query<{ first_service_id: number; second_service_id: number }>(`
    SELECT first_service_id, second_service_id
    FROM ${table("parallel_service_compatibilities")} pair
    WHERE location_id = $1
      AND coalesce((to_jsonb(pair)->>'allow_same_start')::boolean, true)
      AND first_service_id = ANY($2::int[])
      AND second_service_id = ANY($2::int[])
    FOR SHARE
  `, [locationId, uniqueIds]);
  return new Set(result.rows.map((row) => serviceCompatibilityKey(
    Number(row.first_service_id),
    Number(row.second_service_id),
  )));
}

async function canSchedulePartialOverlap(
  client: PoolClient, locationId: number, terms: readonly MultiServiceSegmentTerms[],
  options: MultiServiceEngineOptions, table: (name: string) => string,
) {
  if (terms.length !== 2 || terms[0].serviceId === terms[1].serviceId || terms[0].barberId === terms[1].barberId
    || !await isBeautyV2FeatureEnabledWithClient(client, locationId, "parallelServiceScheduling", options, table)) return false;
  const [first, second] = terms.map(({ serviceId }) => serviceId).sort((a, b) => a - b);
  const allowed = await client.query(`
    SELECT 1 FROM ${table("parallel_service_compatibilities")} pair
    JOIN ${table("locations")} location ON location.id = pair.location_id
    WHERE location.id = $1 AND location.is_active
      AND to_jsonb(location)->>'partial_service_overlap_enabled' = 'true'
      AND pair.first_service_id = $2 AND pair.second_service_id = $3
      AND to_jsonb(pair)->>'allow_partial_overlap' = 'true'
    FOR SHARE OF pair
  `, [locationId, first, second]);
  return Boolean(allowed.rowCount);
}

export async function resolveExecutionTermsWithClient(
  client: PoolClient,
  locationId: number,
  terms: readonly MultiServiceSegmentTerms[],
  options: MultiServiceEngineOptions,
  table: (name: string) => string,
  preserveStages: boolean,
  executionMode?: AppointmentRequestExecutionMode,
) {
  if (executionMode === "partial" || terms.some((term) => term.partialOverlap)) {
    if (!await canSchedulePartialOverlap(client, locationId, terms, options, table)) {
      throw new MultiServiceAppointmentValidationError(
        "MULTI_SERVICE_PARALLEL_COMPATIBILITY_INVALID", "Este par de serviços e profissionais não está autorizado a começar a horas diferentes.",
      );
    }
    return terms.map((term) => ({ ...term, executionStage: 0 }));
  }
  if (executionMode === "separated" || terms.some((term) => term.startOffsetMinutes !== undefined)) {
    return terms.map((term, position) => ({ ...term, executionStage: position }));
  }
  if (!preserveStages && executionMode === "sequential") {
    return terms.map((term, position) => ({ ...term, executionStage: position }));
  }
  const parallelEnabled = await isBeautyV2FeatureEnabledWithClient(
    client, locationId, "parallelServiceScheduling", options, table,
  );
  if (!parallelEnabled) {
    if (!preserveStages && executionMode === "parallel") {
      throw new MultiServiceFeatureDisabledError();
    }
    if (preserveStages && terms.some((term, position) => (term.executionStage ?? position) !== position)) {
      throw new MultiServiceFeatureDisabledError();
    }
    return terms.map((term, position) => ({ ...term, executionStage: position }));
  }
  const pairs = await loadParallelServiceCompatibilityWithClient(
    client, locationId, terms.map((term) => term.serviceId), table,
  );
  const staged = preserveStages
    ? terms.map((term, position) => ({ ...term, executionStage: term.executionStage ?? position }))
    : assignParallelExecutionStages(terms, pairs);
  assertParallelServiceCompatibility(staged, pairs);
  if (!preserveStages && executionMode === "parallel") {
    const stageCounts = new Map<number, number>();
    staged.forEach((term, position) => {
      const stage = term.executionStage ?? position;
      stageCounts.set(stage, (stageCounts.get(stage) ?? 0) + 1);
    });
    if (!Array.from(stageCounts.values()).some((count) => count > 1)) {
      throw new MultiServiceAppointmentValidationError(
        "MULTI_SERVICE_PARALLEL_COMPATIBILITY_INVALID",
        "Os serviços e profissionais selecionados não permitem uma execução em simultâneo.",
      );
    }
  }
  return staged;
}

export async function canScheduleServicesSeparately(
  client: PoolClient, table: (name: string) => string, locationId: number,
  terms: readonly MultiServiceSegmentTerms[], lock = false,
) {
  if (terms.length < 2) return false;
  const { rows: [schema] } = await client.query<{ installed: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS installed", [table("beauty_separated_service_offers")],
  );
  if (!schema.installed) return false;
  const serviceIds = Array.from(new Set(terms.map(({ serviceId }) => serviceId))).sort((a, b) => a - b);
  const { rows } = await client.query(`
    SELECT service_id FROM ${table("beauty_separated_service_offers")}
    WHERE location_id = $1 AND service_id = ANY($2::int[])
    ORDER BY service_id ${lock ? "FOR SHARE" : ""}
  `, [locationId, serviceIds]);
  return rows.length === serviceIds.length;
}

export function withSeparatedServiceStarts(
  terms: readonly MultiServiceSegmentTerms[], startTime: Date | string, segmentStarts: readonly Date[], partial = false,
) {
  const first = new Date(startTime).getTime();
  if (terms.length !== segmentStarts.length || segmentStarts[0]?.getTime() !== first) {
    throw new MultiServiceAppointmentValidationError(
      "MULTI_SERVICE_SEPARATED_SCHEDULE_INVALID", "Escolha o horário de cada serviço, começando pelo primeiro.",
    );
  }
  return terms.map((term, position) => ({
    ...term, executionStage: partial ? 0 : position, startOffsetMinutes: (segmentStarts[position].getTime() - first) / 60_000,
    ...(partial ? { partialOverlap: true as const } : {}),
  }));
}

export async function resolveAppointmentServiceTermsWithClient(
  client: PoolClient,
  locationId: number,
  selections: readonly MultiServiceSelection[],
  table: (name: string) => string,
) {
  const uniqueSelections = Array.from(new Map(selections.map((selection) => [
    `${selection.barberId}:${selection.serviceId}`,
    selection,
  ])).values()).sort((left, right) => left.barberId - right.barberId || left.serviceId - right.serviceId);
  const resolved = new Map<string, MultiServiceSegmentTerms>();

  for (const selection of uniqueSelections) {
    const result = await client.query<{
      service_id: number;
      barber_id: number;
      service_name: string;
      price_cents: number;
      duration_minutes: number;
      buffer_before_minutes: number;
      buffer_after_minutes: number;
    }>(`
      SELECT
        service.id AS service_id,
        assignment.barber_id,
        service.name AS service_name,
        coalesce(offer.price_override, service.price) AS price_cents,
        coalesce(offer.duration_override, service.duration) AS duration_minutes,
        offer.buffer_before_minutes,
        offer.buffer_after_minutes
      FROM ${table("services")} service
      JOIN ${table("service_locations")} offer
        ON offer.service_id = service.id AND offer.location_id = $1 AND offer.is_active = true
      JOIN ${table("barber_services")} assignment
        ON assignment.service_id = service.id
        AND assignment.location_id = offer.location_id
        AND assignment.barber_id = $2
      JOIN ${table("barber_locations")} professional_location
        ON professional_location.barber_id = assignment.barber_id
        AND professional_location.location_id = assignment.location_id
        AND professional_location.is_active = true
      WHERE service.id = $3
      FOR SHARE OF service, offer, assignment, professional_location
    `, [locationId, selection.barberId, selection.serviceId]);
    const row = result.rows[0];
    if (!row) throw new MultiServiceScopeError();
    resolved.set(`${selection.barberId}:${selection.serviceId}`, {
      serviceId: Number(row.service_id),
      barberId: Number(row.barber_id),
      serviceName: row.service_name,
      priceCents: Number(row.price_cents),
      durationMinutes: Number(row.duration_minutes),
      bufferBeforeMinutes: Number(row.buffer_before_minutes),
      bufferAfterMinutes: Number(row.buffer_after_minutes),
    });
  }

  return selections.map((selection) => resolved.get(`${selection.barberId}:${selection.serviceId}`)!);
}

async function resolveWorkingPeriods(
  client: PoolClient,
  plan: MultiServiceAppointmentPlan,
  locationId: number,
  timeZone: string,
  table: (name: string) => string,
  cached?: {
    shopRows: Array<{ day_of_week: number; start_time: string; end_time: string; is_open: boolean }>;
    barberRows: Array<{ barber_id: number; day_of_week: number; start_time: string; end_time: string; is_working: boolean }>;
    specialRows?: SpecialHours[];
  },
) {
  const barberIds = Array.from(new Set(plan.segments.map((segment) => segment.barberId)));
  const shopResult = cached ? { rows: cached.shopRows } : await client.query<{
    day_of_week: number; start_time: string; end_time: string; is_open: boolean;
  }>(`
    SELECT day_of_week, start_time, end_time, is_open
    FROM ${table("shop_availability")}
    WHERE location_id = $1
    ORDER BY day_of_week, start_time, end_time
    FOR SHARE
  `, [locationId]);
  const barberResult = cached ? { rows: cached.barberRows } : await client.query<{
    barber_id: number; day_of_week: number; start_time: string; end_time: string; is_working: boolean;
  }>(`
    SELECT barber_id, day_of_week, start_time, end_time, is_working
    FROM ${table("barber_availability")}
    WHERE location_id = $1 AND barber_id = ANY($2::int[])
    ORDER BY barber_id, day_of_week, start_time, end_time
    FOR SHARE
  `, [locationId, barberIds]);

  const periods = new Map<string, MultiServiceWorkingPeriod[]>();
  for (const segment of plan.segments) {
    const local = getCalendarDateTimeParts(segment.operationalStart, timeZone);
    const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
    const dateKey = [String(local.year), String(local.month).padStart(2, "0"), String(local.day).padStart(2, "0")].join("-");
    const special = cached?.specialRows ?? await listSpecialHours(client, locationId, dateKey);
    const shopOverride = special.find((row) => row.date === dateKey && row.barberId === null);
    const professionalOverride = special.find((row) => row.date === dateKey && row.barberId === segment.barberId);
    const toRows = (row: SpecialHours) => row.periods.map((period) => ({ start_time: period.startTime, end_time: period.endTime }));
    const shopPeriods = shopOverride ? rowsToPeriods(toRows(shopOverride)) : shopResult.rows.length === 0
      ? defaultWorkingPeriods(weekday)
      : rowsToPeriods(shopResult.rows.filter((row) => row.day_of_week === weekday && row.is_open));
    const professionalRows = barberResult.rows.filter((row) => row.barber_id === segment.barberId);
    const professionalPeriods = !professionalOverride && professionalRows.length === 0
      ? shopPeriods
      : intersectPeriods(
          shopPeriods,
          rowsToPeriods(professionalOverride ? toRows(professionalOverride) : professionalRows.filter((row) => row.day_of_week === weekday && row.is_working)),
        );
    periods.set(`${segment.barberId}:${weekday}`, professionalPeriods);
  }
  return periods;
}

type PreviewCalendar = Awaited<ReturnType<typeof loadPreviewCalendar>>;

async function loadPreviewCalendar(
  client: PoolClient, table: (name:string)=>string, locationId:number, date:string, timeZone:string,
  barberIds:number[], excludeAppointmentId?:number, excludeRequestId?:number,
){
  const bounds=getCalendarDateBounds(date,timeZone);
  const occupied=await client.query<{barber_id:number;start_time:Date;end_time:Date}>(`
    SELECT barber_id,start_time,end_time FROM ${table("appointment_occupancy_periods")}
    WHERE barber_id=ANY($1::int[]) AND start_time<$3 AND end_time>$2
      AND ($4::int IS NULL OR appointment_id IS DISTINCT FROM $4)
      AND (hold_expires_at IS NULL OR hold_expires_at>clock_timestamp())
      AND ($6::int IS NULL OR request_id IS DISTINCT FROM $6)
    UNION ALL SELECT p.barber_id,b.start_time,b.end_time FROM ${table("agenda_blocks")} b
      CROSS JOIN unnest($1::int[]) p(barber_id)
    WHERE (b.barber_id=p.barber_id OR (b.barber_id IS NULL AND b.location_id=$5))
      AND b.start_time<$3 AND b.end_time>$2
  `,[barberIds,bounds.start,bounds.endExclusive,excludeAppointmentId??null,locationId,excludeRequestId??null]);
  const shopAvailability=await client.query<{day_of_week:number;start_time:string;end_time:string;is_open:boolean}>(`
    SELECT day_of_week,start_time,end_time,is_open FROM ${table("shop_availability")}
    WHERE location_id=$1 ORDER BY day_of_week,start_time,end_time`,[locationId]);
  const professionalAvailability=await client.query<{barber_id:number;day_of_week:number;start_time:string;end_time:string;is_working:boolean}>(`
    SELECT barber_id,day_of_week,start_time,end_time,is_working FROM ${table("barber_availability")}
    WHERE location_id=$1 AND barber_id=ANY($2::int[]) ORDER BY barber_id,day_of_week,start_time,end_time`,[locationId,barberIds]);
  const specialRows=await listSpecialHours(client,locationId,date);
  return {occupied:occupied.rows,shopRows:shopAvailability.rows,barberRows:professionalAvailability.rows,specialRows};
}

function previewGrid(date:string,timeZone:string,slotIntervalMinutes:number,now:Date){
  const [year,month,day]=date.split("-").map(Number);
  const times:Date[]=[];
  for(let minute=0;minute<1440;minute+=slotIntervalMinutes){
    const time=calendarDateTimeToInstant({year,month,day,hour:Math.floor(minute/60),minute:minute%60,second:0},timeZone);
    const represented=getCalendarDateTimeParts(time,timeZone);
    if(represented.year===year&&represented.month===month&&represented.day===day
      &&represented.hour===Math.floor(minute/60)&&represented.minute===minute%60&&time>now) times.push(time);
  }
  return times;
}

function presentPlan(plan:MultiServiceAppointmentPlan){
  return {
    durationMinutes:plan.durationMinutes,totalPriceCents:plan.totalPriceCents,
    segments:plan.segments.map(segment=>({
      position:segment.position,executionStage:segment.executionStage,serviceId:segment.serviceId,barberId:segment.barberId,
      startOffsetMinutes:Math.round((+segment.startTime-+plan.startTime)/60000),durationMinutes:segment.durationMinutes,
      bufferBeforeMinutes:segment.bufferBeforeMinutesSnapshot,bufferAfterMinutes:segment.bufferAfterMinutesSnapshot,
      serviceName:segment.serviceNameSnapshot,priceCents:segment.servicePriceCentsSnapshot,
    })),
  };
}

function boundedAssignments(choices:MultiServiceSegmentTerms[][],limit=128){
  // Breadth-first exploration of indices considers alternatives for every
  // service before exhausting the catalogue of any single professional.
  const queue=[choices.map(()=>0)],seen=new Set([queue[0].join(",")]);
  const assignments:MultiServiceSegmentTerms[][]=[];
  for(let cursor=0;cursor<queue.length&&assignments.length<limit;cursor++){
    const indices=queue[cursor];assignments.push(indices.map((index,position)=>choices[position][index]));
    for(let position=0;position<indices.length;position++){
      if(indices[position]+1>=choices[position].length)continue;
      const next=[...indices];next[position]++;
      const key=next.join(",");if(!seen.has(key)){seen.add(key);queue.push(next);}
    }
  }
  return {assignments,limited:queue.length>assignments.length};
}

async function previewFlexibleAvailabilityWithClient(
  client:PoolClient,table:(name:string)=>string,input:{locationId:number;date:string;services:MultiServiceSelection[];
    executionMode?:AppointmentRequestExecutionMode;slotIntervalMinutes:number;now?:Date},timeZone:string,options:MultiServiceEngineOptions,
){
  const {rows}=await client.query<{service_id:number;barber_id:number;name:string;price_cents:number;duration_minutes:number;buffer_before_minutes:number;buffer_after_minutes:number}>(`
    SELECT s.id service_id,a.barber_id,s.name,coalesce(o.price_override,s.price) price_cents,
      coalesce(o.duration_override,s.duration) duration_minutes,o.buffer_before_minutes,o.buffer_after_minutes
    FROM ${table("services")} s JOIN ${table("service_locations")} o ON o.service_id=s.id AND o.location_id=$1 AND o.is_active
    JOIN ${table("barber_services")} a ON a.service_id=s.id AND a.location_id=o.location_id
    JOIN ${table("barber_locations")} l ON l.barber_id=a.barber_id AND l.location_id=a.location_id AND l.is_active
    JOIN ${table("barbers")} p ON p.id=a.barber_id AND p.is_visible
    WHERE s.id=ANY($2::int[]) ORDER BY a.barber_id,s.id
    FOR SHARE OF s,o,a,l,p
  `,[input.locationId,input.services.map(s=>s.serviceId)]);
  const choices=input.services.map(selection=>rows.filter(r=>r.service_id===selection.serviceId
    &&(!selection.barberId||selection.barberId===r.barber_id)).map(r=>({
      serviceId:r.service_id,barberId:r.barber_id,serviceName:r.name,priceCents:r.price_cents,durationMinutes:r.duration_minutes,
      bufferBeforeMinutes:r.buffer_before_minutes,bufferAfterMinutes:r.buffer_after_minutes,
    })));
  if(choices.some(available=>!available.length))throw new MultiServiceScopeError();
  const calendar=await loadPreviewCalendar(client,table,input.locationId,input.date,timeZone,
    Array.from(new Set(rows.map(r=>r.barber_id))));
  const occupiedByProfessional=new Map<number,PreviewCalendar["occupied"]>();
  for(const period of calendar.occupied){
    const list=occupiedByProfessional.get(period.barber_id)??[];
    list.push(period);occupiedByProfessional.set(period.barber_id,list);
  }
  const slots=previewGrid(input.date,timeZone,input.slotIntervalMinutes,input.now??new Date());
  const representative=choices.map(c=>c[0]);
  const pairs=await loadParallelServiceCompatibilityWithClient(client,input.locationId,input.services.map(s=>s.serviceId),table);
  const parallelEnabled=await isBeautyV2FeatureEnabledWithClient(client,input.locationId,"parallelServiceScheduling",options,table);
  const combinations=boundedAssignments(choices);
  const parallelChoices=parallelEnabled?combinations.assignments.map(assignment=>assignParallelExecutionStages(assignment,pairs))
    .filter(terms=>terms.some((term,index)=>term.executionStage!==index)):[];
  let partialEligible=false;
  const distinctPartial=choices.length===2?choices[0].flatMap(a=>choices[1].filter(b=>b.barberId!==a.barberId).map(b=>[a,b])):[];
  if(distinctPartial.length)partialEligible=await canSchedulePartialOverlap(client,input.locationId,distinctPartial[0],options,table);
  const separatedEligible=await canScheduleServicesSeparately(client,table,input.locationId,representative);
  const mode=input.executionMode??"sequential";
  const sampleTime=calendarDateTimeToInstant({...getCalendarDateTimeParts(new Date(input.date+"T12:00:00Z"),timeZone),hour:12,minute:0,second:0},timeZone);
  const sampleSeq=planAppointmentServices(sampleTime,representative,1);
  const sampleParallel=parallelChoices.length?planAppointmentServices(sampleTime,parallelChoices[0],1):null;
  async function fit(plan:MultiServiceAppointmentPlan){
    try{
      const periods=await resolveWorkingPeriods(client,plan,input.locationId,timeZone,table,calendar);
      assertMultiServicePlanFitsWorkingPeriods(plan,timeZone,periods);
    }catch(error){if(error instanceof MultiServiceAppointmentValidationError)return false;throw error;}
    return !plan.occupancyPeriods.some(period=>(occupiedByProfessional.get(period.barberId)??[]).some(row=>new Date(row.start_time)<period.endTime&&new Date(row.end_time)>period.startTime));
  }
  async function planIfAvailable(start:Date,terms:MultiServiceSegmentTerms[]){
    try{const plan=planAppointmentServices(start,terms,1);return await fit(plan)?plan:null;}
    catch(error){if(error instanceof MultiServiceAppointmentValidationError)return null;throw error;}
  }
  const individualAvailability=new Map<string,Date[]>();
  if(mode==="separated"||mode==="partial"){
    for(const terms of choices)for(const term of terms){
      const key=`${term.serviceId}:${term.barberId}`;
      if(individualAvailability.has(key))continue;
      const starts:Date[]=[];
      for(const slot of slots)if(await planIfAvailable(slot,[{...term,executionStage:0}]))starts.push(slot);
      individualAvailability.set(key,starts);
    }
  }
  const availabilityOf=(term:MultiServiceSegmentTerms)=>individualAvailability.get(`${term.serviceId}:${term.barberId}`)??[];
  async function choosePlan(start:Date){
    if(mode==="sequential"){
      const selected:MultiServiceSegmentTerms[]=[];
      for(let index=0,offset=0;index<choices.length;index++){
        const segmentStart=new Date(+start+offset*60000);
        let chosen:MultiServiceSegmentTerms|undefined;
        for(const candidate of choices[index])if(await planIfAvailable(segmentStart,[{...candidate,executionStage:0}])){chosen=candidate;break;}
        if(!chosen)return null;
        selected.push({...chosen,executionStage:index});offset+=chosen.durationMinutes;
      }
      return planIfAvailable(start,selected);
    }
    if(mode==="parallel"){
      for(const terms of parallelChoices){const plan=await planIfAvailable(start,terms);if(plan)return plan;}
      return null;
    }
    if(mode==="partial"&&!partialEligible||mode==="separated"&&!separatedEligible)return null;
    const assignments=mode==="partial"?distinctPartial:combinations.assignments;
    for(const terms of assignments){
      if(!availabilityOf(terms[0]).some(time=>+time===+start))continue;
      if(mode==="partial"){
        for(const second of availabilityOf(terms[1])){
          if(second<=start||+second>=+start+terms[0].durationMinutes*60000)continue;
          const plan=await planIfAvailable(start,withSeparatedServiceStarts(terms,start,[start,second],true));
          if(plan)return plan;
        }
      }else{
        // A genuine separated plan must include at least one free interval.
        for(let gap=1;gap<terms.length;gap++){
          const selected=[start];
          for(let index=1;index<terms.length;index++){
            const previousEnd=+selected[index-1]+terms[index-1].durationMinutes*60000;
            const candidate=availabilityOf(terms[index]).find(time=>gap===index?+time>previousEnd:+time>=previousEnd);
            if(!candidate)break;
            selected.push(candidate);
          }
          if(selected.length===terms.length){const plan=await planIfAvailable(start,withSeparatedServiceStarts(terms,start,selected));if(plan)return plan;}
        }
      }
    }
    return null;
  }
  const flexiblePlans=[];
  for(const start of slots){
    const plan=await choosePlan(start);
    if(plan)flexiblePlans.push({startTime:start.toISOString(),segmentStarts:plan.segments.map(segment=>segment.startTime.toISOString()),...presentPlan(plan)});
  }
  const defaultPlan=mode==="parallel"&&sampleParallel?sampleParallel:sampleSeq;
  return {date:input.date,timeZone,starts:flexiblePlans.map(p=>p.startTime),executionMode:mode,
    partialEligible,partialOverlap:mode==="partial",separatedEligible,parallelEligible:parallelChoices.length>0,
    sequentialDurationMinutes:sampleSeq.durationMinutes,parallelDurationMinutes:sampleParallel?.durationMinutes??null,
    ...presentPlan(defaultPlan),flexiblePlans,
    searchLimited:combinations.limited&&mode!=="sequential"&&mode!=="partial"};
}

export async function previewSequentialAppointmentAvailabilityWithPool(
  databasePool: Pool,
  input: {
    locationId: number;
    date: string;
    services: MultiServiceSelection[];
    executionMode?: AppointmentRequestExecutionMode;
    excludeAppointmentId?: number;
    excludeRequestId?: number;
    slotIntervalMinutes: number;
    now?: Date;
  },
  options: MultiServiceEngineOptions = {},
) {
  const schemaName = process.env.DATABASE_SCHEMA?.trim() || "public";
  const schema = quoteIdentifier(schemaName);
  const table = (name: string) => `${schema}.${quoteIdentifier(name)}`;
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await assertBeautyV2FeaturesEnabledWithClient(client, input.locationId, {
      ...options,
      requiredFeatures: options.requiredFeatures ?? (input.services.length > 1
        ? ["appointmentRequests", "multiServiceAppointments"]
        : ["appointmentRequests"]),
    }, table);
    const location = await client.query<{ timezone: string }>(`
      SELECT timezone FROM ${table("locations")}
      WHERE id = $1 AND is_active = true
    `, [input.locationId]);
    if (!location.rows[0]) throw new MultiServiceScopeError("A localização não está disponível.");
    const timeZone = location.rows[0].timezone;
    if (input.services.some(selection=>selection.barberId===0)) {
      const result=await previewFlexibleAvailabilityWithClient(client,table,input,timeZone,options);
      await client.query("COMMIT");
      return result;
    }
    const currentTerms = await resolveAppointmentServiceTermsWithClient(client, input.locationId, input.services, table);
    const snapshotTerms = options.termsSnapshot
      ? options.termsSnapshot.map((snapshot, index) => {
          const current = currentTerms[index];
          if (!current || current.serviceId !== snapshot.serviceId || current.barberId !== snapshot.barberId) {
            throw new MultiServiceScopeError();
          }
          return { ...snapshot };
        })
      : currentTerms;
    if (snapshotTerms.length !== currentTerms.length) throw new MultiServiceScopeError();
    const executionMode = input.executionMode ?? "sequential";
    const separated = executionMode === "separated";
    const partial = executionMode === "partial";
    const individualStarts = separated || partial;
    const partialEligible = !separated && await canSchedulePartialOverlap(client, input.locationId, snapshotTerms, options, table);
    if (partial && !partialEligible) throw new MultiServiceFeatureDisabledError();
    const separatedEligible = await canScheduleServicesSeparately(client, table, input.locationId, snapshotTerms);
    if (separated && !separatedEligible) {
      throw new MultiServiceAppointmentValidationError(
        "MULTI_SERVICE_SEPARATED_SCHEDULE_INVALID",
        "Um dos serviços não está autorizado para realização em horários separados nesta localização.",
      );
    }
    const preserveExecutionStages = Boolean(options.termsSnapshot) && !individualStarts;
    const sequentialTerms = snapshotTerms.map((term, position) => ({
      ...term, executionStage: position, startOffsetMinutes: undefined, partialOverlap: undefined,
    }));
    let parallelTerms: Array<MultiServiceSegmentTerms & { executionStage: number }> | null = null;
    let parallelFailure: unknown;
    if (preserveExecutionStages) {
      const preservedTerms = await resolveExecutionTermsWithClient(
        client, input.locationId, snapshotTerms, options, table, true,
      );
      const hasParallelStage = preservedTerms.some((term, position) =>
        Number(term.executionStage ?? position) !== position,
      );
      parallelTerms = hasParallelStage ? preservedTerms : null;
    } else if (!individualStarts && currentTerms.length > 1) {
      try {
        parallelTerms = await resolveExecutionTermsWithClient(
          client, input.locationId, snapshotTerms, options, table, false, "parallel",
        );
      } catch (error) {
        if (error instanceof MultiServiceFeatureDisabledError
          || (error instanceof MultiServiceAppointmentValidationError
            && [
              "MULTI_SERVICE_PARALLEL_COMPATIBILITY_INVALID",
              "MULTI_SERVICE_PARALLEL_BARBER_CONFLICT",
            ].includes(error.code))) {
          parallelFailure = error;
        } else {
          throw error;
        }
      }
    }
    if (!preserveExecutionStages && executionMode === "parallel" && !parallelTerms) {
      throw parallelFailure ?? new MultiServiceAppointmentValidationError(
        "MULTI_SERVICE_PARALLEL_COMPATIBILITY_INVALID",
        "Os serviços e profissionais selecionados não permitem uma execução em simultâneo.",
      );
    }
    const terms = preserveExecutionStages
      ? (parallelTerms ?? sequentialTerms)
      : executionMode === "parallel" ? parallelTerms! : sequentialTerms;
    const [year, month, day] = input.date.split("-").map(Number);
    const barberIds = Array.from(new Set(input.services.map((selection)=>selection.barberId)));
    const calendar=await loadPreviewCalendar(client,table,input.locationId,input.date,timeZone,barberIds,input.excludeAppointmentId,input.excludeRequestId);
    const availabilityTerms = individualStarts
      ? sequentialTerms.map((term) => [{ ...term, executionStage: 0 }])
      : [terms];
    const startsByPlan = availabilityTerms.map((): string[] => []);
    const now = input.now ?? new Date();
    for (let minute = 0; minute < 24 * 60; minute += input.slotIntervalMinutes) {
      const startTime = calendarDateTimeToInstant({
        year,
        month,
        day,
        hour: Math.floor(minute / 60),
        minute: minute % 60,
        second: 0,
      }, timeZone);
      const represented = getCalendarDateTimeParts(startTime, timeZone);
      if (represented.year !== year || represented.month !== month || represented.day !== day
        || represented.hour !== Math.floor(minute / 60) || represented.minute !== minute % 60
        || startTime <= now) continue;
      for (let index = 0; index < availabilityTerms.length; index += 1) {
        const candidateTerms = availabilityTerms[index];
        const plan = planAppointmentServices(startTime, candidateTerms, 1);
        try {
          const periods = await resolveWorkingPeriods(client, plan, input.locationId, timeZone, table, {
            shopRows: calendar.shopRows,
            barberRows: calendar.barberRows,
          specialRows: calendar.specialRows,
          });
          assertMultiServicePlanFitsWorkingPeriods(plan, timeZone, periods);
        } catch (error) {
          if (error instanceof MultiServiceAppointmentValidationError) continue;
          throw error;
        }
        const conflict = plan.occupancyPeriods.some((period) => calendar.occupied.some((row) =>
          row.barber_id === period.barberId
          && new Date(row.start_time) < period.endTime
          && new Date(row.end_time) > period.startTime));
        if (!conflict) startsByPlan[index].push(startTime.toISOString());
      }
    }
    await client.query("COMMIT");
    const plan = planAppointmentServices(
      calendarDateTimeToInstant({ year, month, day, hour: 12, minute: 0, second: 0 }, timeZone),
      terms,
      1,
    );
    const sequentialPlan = planAppointmentServices(plan.startTime, sequentialTerms, 1);
    const parallelPlan = parallelTerms ? planAppointmentServices(plan.startTime, parallelTerms, 1) : null;
    return {
      date: input.date,
      timeZone,
      starts: individualStarts ? [] : startsByPlan[0],
      separatedEligible,
      ...(partialEligible ? { partialEligible } : {}),
      ...(partial ? { partialOverlap: true } : {}),
      ...(individualStarts ? { segmentStarts: startsByPlan } : {}),
      executionMode: preserveExecutionStages && parallelTerms ? "parallel" : executionMode,
      parallelEligible: Boolean(parallelPlan && parallelPlan.durationMinutes < sequentialPlan.durationMinutes),
      sequentialDurationMinutes: sequentialPlan.durationMinutes,
      parallelDurationMinutes: parallelPlan?.durationMinutes ?? null,
      durationMinutes: plan.durationMinutes,
      totalPriceCents: plan.totalPriceCents,
      segments: plan.segments.map((segment) => ({
        position: segment.position,
        executionStage: segment.executionStage,
        serviceId: segment.serviceId,
        barberId: segment.barberId,
        startOffsetMinutes: Math.round((segment.startTime.getTime() - plan.startTime.getTime()) / 60_000),
        durationMinutes: segment.durationMinutes,
        bufferBeforeMinutes: segment.bufferBeforeMinutesSnapshot,
        bufferAfterMinutes: segment.bufferAfterMinutesSnapshot,
        serviceName: segment.serviceNameSnapshot,
        priceCents: segment.servicePriceCentsSnapshot,
      })),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function validateMultiServiceAppointmentAvailabilityInTransaction(
  client: PoolClient,
  input: ValidateMultiServiceAppointmentAvailabilityInput,
  options: MultiServiceEngineOptions = {},
): Promise<MultiServiceAppointmentPlan> {
  const schemaName = process.env.DATABASE_SCHEMA?.trim() || "public";
  const schema = quoteIdentifier(schemaName);
  const table = (name: string) => `${schema}.${quoteIdentifier(name)}`;
  await assertBeautyV2FeaturesEnabledWithClient(client, input.locationId, options, table);
  const location = await client.query<{ id: number; timezone: string }>(`
    SELECT id, timezone FROM ${table("locations")}
    WHERE id = $1 AND is_active = true
    FOR SHARE
  `, [input.locationId]);
  if (!location.rows[0]) throw new MultiServiceScopeError("A localização não está disponível.");

  const currentTerms = await resolveAppointmentServiceTermsWithClient(
    client,
    input.locationId,
    input.services,
    table,
  );
  const snapshotTerms = options.termsSnapshot
    ? options.termsSnapshot.map((snapshot, index) => {
        const current = currentTerms[index];
        if (!current || current.serviceId !== snapshot.serviceId || current.barberId !== snapshot.barberId) {
          throw new MultiServiceScopeError();
        }
        return { ...snapshot };
      })
    : currentTerms;
  if (snapshotTerms.length !== currentTerms.length) throw new MultiServiceScopeError();
  const terms = await resolveExecutionTermsWithClient(
    client, input.locationId, snapshotTerms, options, table, Boolean(options.termsSnapshot),
  );
  const plan = planAppointmentServices(
    input.startTime,
    terms,
    options.minimumSegments ?? MIN_MULTI_SERVICE_SEGMENTS,
  );
  const partial = terms.some((term) => term.partialOverlap);
  if (terms.some((term) => term.startOffsetMinutes !== undefined)) {
    if (!partial && !await canScheduleServicesSeparately(client, table, input.locationId, terms, true)) {
      throw new MultiServiceAppointmentValidationError(
        "MULTI_SERVICE_SEPARATED_SCHEDULE_INVALID", "Os serviços não estão autorizados para horários separados nesta localização.",
      );
    }
    const timeZone = location.rows[0].timezone;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone });
    if (day.format(plan.startTime) !== day.format(plan.endTime)) {
      throw new MultiServiceAppointmentValidationError(
        "MULTI_SERVICE_SEPARATED_SCHEDULE_INVALID", "Todos os serviços devem decorrer no mesmo dia.",
      );
    }
  }
  if (partial || !input.manualOutsideHours) {
    const workingPeriods = await resolveWorkingPeriods(
      client,
      plan,
      input.locationId,
      location.rows[0].timezone,
      table,
    );
    assertMultiServicePlanFitsWorkingPeriods(plan, location.rows[0].timezone, workingPeriods);
  }

  const lockKeys = Array.from(new Set(plan.occupancyPeriods.flatMap((period) => [
    `${period.barberId}:${lockDayKey(period.startTime)}`,
    `${period.barberId}:${lockDayKey(period.endTime)}`,
  ]))).map((key) => key.split(":").map(Number) as [number, number])
    .sort(([leftBarber, leftDay], [rightBarber, rightDay]) => leftBarber - rightBarber || leftDay - rightDay);
  for (const [barberId, dayKey] of lockKeys) {
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [barberId, dayKey]);
  }

  for (const period of plan.occupancyPeriods) {
    const conflict = await client.query(`
      SELECT appointment_id
      FROM ${table("appointment_occupancy_periods")}
      WHERE barber_id = $1 AND start_time < $2 AND end_time > $3
        AND ($4::int IS NULL OR appointment_id IS DISTINCT FROM $4)
        AND (hold_expires_at IS NULL OR hold_expires_at > clock_timestamp())
        AND ($6::int IS NULL OR request_id IS DISTINCT FROM $6)
      UNION ALL
      SELECT 0 FROM ${table("agenda_blocks")} b
      WHERE (b.barber_id = $1 OR (b.barber_id IS NULL AND b.location_id = $5))
        AND b.start_time < $2 AND b.end_time > $3
      LIMIT 1
    `, [
      period.barberId,
      utcTimestamp(period.endTime),
      utcTimestamp(period.startTime),
      input.excludeAppointmentId ?? null,
      input.locationId,
      input.excludeRequestId ?? null,
    ]);
    if (conflict.rowCount) throw new MultiServiceConflictError();
  }

  return plan;
}

export async function createSequentialAppointmentInTransaction(
  client: PoolClient,
  input: CreateMultiServiceAppointmentInput,
  options: MultiServiceEngineOptions = {},
): Promise<CreatedMultiServiceAppointment> {
  const schemaName = process.env.DATABASE_SCHEMA?.trim() || "public";
  const schema = quoteIdentifier(schemaName);
  const table = (name: string) => `${schema}.${quoteIdentifier(name)}`;
  const plan = await validateMultiServiceAppointmentAvailabilityInTransaction(client, input, options);

  const customerName = input.customerName.trim();
  const customerPhone = input.customerPhone.trim();
  if (!customerName || (!customerPhone && !input.manualCommand) || !input.cancelToken.trim()) {
    throw new MultiServiceScopeError("Os dados essenciais da marcação são inválidos.");
  }

  const appointmentResult = await client.query<{
      id: number;
      location_id: number;
      barber_id: number;
      service_id: number;
      start_time: Date;
      duration_minutes: number;
      service_name_snapshot: string;
      service_price_cents_snapshot: number;
      status: string;
    }>(`
      INSERT INTO ${table("appointments")} (
        location_id, barber_id, service_id, start_time,
        customer_name, customer_email, customer_phone,
        duration_minutes, buffer_before_minutes_snapshot, buffer_after_minutes_snapshot,
        service_name_snapshot, service_price_cents_snapshot,
        manual_outside_hours, status, cancel_token, whatsapp_opt_in, whatsapp_opt_in_at
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7,
        $8, $9, $10,
        $11, $12,
        $13, 'booked', $14, $15, $16
      )
      RETURNING id, location_id, barber_id, service_id, start_time, duration_minutes,
        service_name_snapshot, service_price_cents_snapshot, status
    `, [
      input.locationId,
      plan.primaryBarberId,
      plan.primaryServiceId,
      utcTimestamp(plan.startTime),
      customerName,
      input.customerEmail?.trim() || null,
      customerPhone,
      plan.durationMinutes,
      plan.bufferBeforeMinutesSnapshot,
      plan.bufferAfterMinutesSnapshot,
      plan.summaryServiceName,
      plan.totalPriceCents,
      input.manualOutsideHours ?? false,
      input.cancelToken.trim(),
      input.whatsappOptIn ?? false,
      input.whatsappOptIn
        ? utcTimestamp(input.whatsappOptInAt ?? new Date())
        : null,
    ]);
  const appointmentId = appointmentResult.rows[0].id;
  const storedSegments: StoredMultiServiceSegment[] = [];
  if (plan.segments.length > 1) {
    if (options.termsSnapshot?.some((term) => term.partialOverlap)) {
      await client.query(`
        INSERT INTO ${table("appointment_service_sets")} (
          appointment_id, partial_overlap, manual_command_key, manual_command_fingerprint
        ) VALUES ($1, true, $2, $3)
      `, [appointmentId, input.manualCommand?.key ?? null, input.manualCommand?.fingerprint ?? null]);
    } else if (options.termsSnapshot?.some((term) => term.startOffsetMinutes !== undefined)) {
      await client.query(`
        INSERT INTO ${table("appointment_service_sets")} (
          appointment_id, separated_schedule, manual_command_key, manual_command_fingerprint
        ) VALUES ($1, true, $2, $3)
      `, [appointmentId, input.manualCommand?.key ?? null, input.manualCommand?.fingerprint ?? null]);
    } else {
      await client.query(`INSERT INTO ${table("appointment_service_sets")} (appointment_id) VALUES ($1)`, [appointmentId]);
    }

    for (const segment of plan.segments) {
      const result = await client.query<{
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
        INSERT INTO ${table("appointment_service_segments")} (
          appointment_id, position, execution_stage, service_id, barber_id, start_time, duration_minutes,
          buffer_before_minutes_snapshot, buffer_after_minutes_snapshot,
          service_name_snapshot, service_price_cents_snapshot
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING id, appointment_id, position, execution_stage, service_id, barber_id, start_time, duration_minutes,
          buffer_before_minutes_snapshot, buffer_after_minutes_snapshot,
          service_name_snapshot, service_price_cents_snapshot
      `, [
        appointmentId,
        segment.position,
        segment.executionStage,
        segment.serviceId,
        segment.barberId,
        utcTimestamp(segment.startTime),
        segment.durationMinutes,
        segment.bufferBeforeMinutesSnapshot,
        segment.bufferAfterMinutesSnapshot,
        segment.serviceNameSnapshot,
        segment.servicePriceCentsSnapshot,
      ]);
      const row = result.rows[0];
      storedSegments.push(mapStoredSegment(row));
    }
  }

  await options.afterSegmentsInserted?.(client, appointmentId);
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  const appointment = appointmentResult.rows[0];
  return {
    appointment: {
      id: Number(appointment.id),
      locationId: Number(appointment.location_id),
      barberId: Number(appointment.barber_id),
      serviceId: Number(appointment.service_id),
      startTime: new Date(appointment.start_time),
      durationMinutes: Number(appointment.duration_minutes),
      serviceNameSnapshot: appointment.service_name_snapshot,
      servicePriceCentsSnapshot: Number(appointment.service_price_cents_snapshot),
      status: appointment.status,
    },
    segments: storedSegments,
    plan,
  };
}

export async function createMultiServiceAppointmentWithPool(
  databasePool: Pool,
  input: CreateMultiServiceAppointmentInput,
  options: MultiServiceEngineOptions = {},
): Promise<CreatedMultiServiceAppointment> {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const created = await createSequentialAppointmentInTransaction(client, input, {
      ...options,
      requiredFeatures: options.requiredFeatures ?? ["multiServiceAppointments"],
      minimumSegments: options.minimumSegments ?? MIN_MULTI_SERVICE_SEGMENTS,
    });
    await client.query("COMMIT");
    return created;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (databaseCode(error) === "23P01") throw new MultiServiceConflictError();
    throw error;
  } finally {
    client.release();
  }
}

export function createMultiServiceAppointment(input: CreateMultiServiceAppointmentInput) {
  return createMultiServiceAppointmentWithPool(applicationPool, input);
}

export async function getMultiServiceAppointmentSegmentsWithPool(
  databasePool: Pool,
  appointmentId: number,
) {
  const schemaName = process.env.DATABASE_SCHEMA?.trim() || "public";
  const schema = quoteIdentifier(schemaName);
  const result = await databasePool.query<Parameters<typeof mapStoredSegment>[0]>(`
    SELECT id, appointment_id, position, execution_stage, service_id, barber_id, start_time, duration_minutes,
      buffer_before_minutes_snapshot, buffer_after_minutes_snapshot,
      service_name_snapshot, service_price_cents_snapshot
    FROM ${schema}.${quoteIdentifier("appointment_service_segments")}
    WHERE appointment_id = $1
    ORDER BY position
  `, [appointmentId]);
  return result.rows.map(mapStoredSegment);
}

export function getMultiServiceAppointmentSegments(appointmentId: number) {
  return getMultiServiceAppointmentSegmentsWithPool(applicationPool, appointmentId);
}

type MultiServiceRescheduleAppointmentRow = {
  edit_revision: number;
  id: number;
  location_id: number;
  status: string;
  start_time: Date;
  reschedule_revision: number;
  notification_revision: number;
  manual_outside_hours: boolean;
  customer_name: string;
};

function schemaTables() {
  const schemaName = process.env.DATABASE_SCHEMA?.trim() || "public";
  const schema = quoteIdentifier(schemaName);
  return (name: string) => `${schema}.${quoteIdentifier(name)}`;
}

async function loadMultiServiceRescheduleContextWithClient(
  client: PoolClient,
  input: {
    appointmentId: number;
    locationId: number;
    expectedRevision?: number;
    segmentBarberIds?: number[];
    lock?: "share" | "update";
  },
  options: MultiServiceEngineOptions,
) {
  const table = schemaTables();
  const lock = input.lock === "update" ? "FOR UPDATE" : "FOR SHARE";
  const appointmentResult = await client.query<MultiServiceRescheduleAppointmentRow>(`
    SELECT id, location_id, status, start_time, reschedule_revision, notification_revision,
      manual_outside_hours, customer_name
    FROM ${table("appointments")}
    WHERE id = $1 AND location_id = $2
    ${lock}
  `, [input.appointmentId, input.locationId]);
  const appointment = appointmentResult.rows[0];
  if (!appointment) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_NOT_FOUND",
      "A marcação não foi encontrada neste estabelecimento.",
      404,
    );
  }
  if (appointment.status !== "booked" || appointment.manual_outside_hours) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_UNAVAILABLE",
      "Esta marcação não pode ser reagendada online.",
    );
  }
  if (input.expectedRevision !== undefined
    && Number(appointment.reschedule_revision) !== input.expectedRevision) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_REVISION_CONFLICT",
      "A marcação foi alterada entretanto. Atualize a página antes de escolher outro horário.",
    );
  }

  const segmentResult = await client.query<Parameters<typeof mapStoredSegment>[0]>(`
    SELECT id, appointment_id, position, execution_stage, service_id, barber_id, start_time,
      duration_minutes, buffer_before_minutes_snapshot, buffer_after_minutes_snapshot,
      service_name_snapshot, service_price_cents_snapshot
    FROM ${table("appointment_service_segments")}
    WHERE appointment_id = $1
    ORDER BY position
    ${lock}
  `, [input.appointmentId]);
  const segments = segmentResult.rows.map(mapStoredSegment);
  if (segments.length < MIN_MULTI_SERVICE_SEGMENTS) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_UNAVAILABLE",
      "Esta marcação não contém um plano multi-serviço válido.",
    );
  }

  const serviceSchedule = summarizeAppointmentServices(segments.map((segment) => ({
    ...segment, name: segment.serviceNameSnapshot,
  })));
  // Legacy stages always start together. The database permits staggered starts
  // within a stage only for an explicitly marked partial overlap.
  const partial = segments.length === 2 && segments[0].executionStage === segments[1].executionStage
    && +segments[0].startTime !== +segments[1].startTime;
  const originalStart = new Date(appointment.start_time).getTime();
  if (input.segmentBarberIds) {
    if (input.segmentBarberIds.length !== segments.length) throw new MultiServiceScopeError();
    const ids = Array.from(new Set(input.segmentBarberIds));
    const professionals = await client.query(`SELECT id FROM ${table("barbers")}
      WHERE id=ANY($1::int[]) AND is_visible FOR SHARE`, [ids]);
    if (professionals.rowCount !== ids.length) throw new MultiServiceScopeError();
  }
  const snapshots: MultiServiceSegmentTerms[] = segments.map((segment, index) => ({
    serviceId: segment.serviceId,
    barberId: input.segmentBarberIds?.[index] ?? segment.barberId,
    serviceName: segment.serviceNameSnapshot,
    priceCents: segment.servicePriceCentsSnapshot,
    durationMinutes: segment.durationMinutes,
    bufferBeforeMinutes: segment.bufferBeforeMinutesSnapshot,
    bufferAfterMinutes: segment.bufferAfterMinutesSnapshot,
    executionStage: segment.executionStage,
    ...(partial ? { partialOverlap: true as const } : {}),
    ...(partial || serviceSchedule.gaps.length
      ? { startOffsetMinutes: (segment.startTime.getTime() - originalStart) / 60_000 } : {}),
  }));
  await assertBeautyV2FeaturesEnabledWithClient(client, input.locationId, {
    ...options,
    requiredFeatures: ["multiServiceAppointments"],
  }, table);
  const currentTerms = await resolveAppointmentServiceTermsWithClient(
    client,
    input.locationId,
    snapshots.map(({ serviceId, barberId }) => ({ serviceId, barberId })),
    table,
  );
  currentTerms.forEach((current, index) => {
    const snapshot = snapshots[index];
    if (current.serviceId !== snapshot.serviceId || current.barberId !== snapshot.barberId) {
      throw new MultiServiceScopeError();
    }
  });
  await resolveExecutionTermsWithClient(client, input.locationId, snapshots, options, table, true);
  return { appointment, segments, snapshots, table };
}

export async function canRescheduleMultiServiceAppointmentWithPool(
  databasePool: Pool,
  input: { appointmentId: number; locationId: number },
  options: MultiServiceEngineOptions = {},
) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await loadMultiServiceRescheduleContextWithClient(client, input, options);
    await client.query("COMMIT");
    return true;
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    return false;
  } finally {
    client.release();
  }
}

export async function previewMultiServiceRescheduleAvailabilityWithPool(
  databasePool: Pool,
  input: {
    appointmentId: number;
    locationId: number;
    expectedRevision: number;
    date: string;
    slotIntervalMinutes: number;
    now?: Date;
  },
  options: MultiServiceEngineOptions = {},
): Promise<MultiServiceReschedulePreview> {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const context = await loadMultiServiceRescheduleContextWithClient(client, input, options);
    if (context.snapshots.some((segment) => segment.startOffsetMinutes !== undefined)) {
      await client.query("COMMIT");
      return previewSequentialAppointmentAvailabilityWithPool(databasePool, {
        ...input,
        executionMode: context.snapshots[0].partialOverlap ? "partial" : "separated",
        excludeAppointmentId: input.appointmentId,
        services: context.snapshots.map(({ serviceId, barberId }) => ({ serviceId, barberId })),
      }, {
        ...options,
        requiredFeatures: ["multiServiceAppointments"],
        termsSnapshot: context.snapshots,
      });
    }
    const location = await client.query<{ timezone: string }>(`
      SELECT timezone FROM ${context.table("locations")}
      WHERE id = $1 AND is_active = true
      FOR SHARE
    `, [input.locationId]);
    if (!location.rows[0]) throw new MultiServiceScopeError("A localização não está disponível.");
    const timeZone = location.rows[0].timezone;
    const [year, month, day] = input.date.split("-").map(Number);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)
      || !Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
      throw new MultiServiceRescheduleError(
        "MULTI_SERVICE_RESCHEDULE_UNAVAILABLE",
        "A data escolhida é inválida.",
        400,
      );
    }
    const bounds = getCalendarDateBounds(input.date, timeZone);
    const barberIds = Array.from(new Set(context.snapshots.map((segment) => segment.barberId)));
    const [occupied, shopAvailability, professionalAvailability] = await Promise.all([
      client.query<{ barber_id: number; start_time: Date; end_time: Date }>(`
        SELECT barber_id, start_time, end_time
        FROM ${context.table("appointment_occupancy_periods")}
        WHERE barber_id = ANY($1::int[])
          AND appointment_id IS DISTINCT FROM $2
          AND (hold_expires_at IS NULL OR hold_expires_at > clock_timestamp())
          AND start_time < $4 AND end_time > $3
        UNION ALL
        SELECT p.barber_id, b.start_time, b.end_time
        FROM ${context.table("agenda_blocks")} b CROSS JOIN unnest($1::int[]) AS p(barber_id)
        WHERE (b.barber_id = p.barber_id OR (b.barber_id IS NULL AND b.location_id = $5))
          AND b.start_time < $4 AND b.end_time > $3
      `, [barberIds, input.appointmentId, bounds.start, bounds.endExclusive, input.locationId]),
      client.query<{ day_of_week: number; start_time: string; end_time: string; is_open: boolean }>(`
        SELECT day_of_week, start_time, end_time, is_open
        FROM ${context.table("shop_availability")}
        WHERE location_id = $1
        ORDER BY day_of_week, start_time, end_time
      `, [input.locationId]),
      client.query<{ barber_id: number; day_of_week: number; start_time: string; end_time: string; is_working: boolean }>(`
        SELECT barber_id, day_of_week, start_time, end_time, is_working
        FROM ${context.table("barber_availability")}
        WHERE location_id = $1 AND barber_id = ANY($2::int[])
        ORDER BY barber_id, day_of_week, start_time, end_time
      `, [input.locationId, barberIds]),
    ]);
    const specialRows = await listSpecialHours(client, input.locationId, input.date);
    const starts: string[] = [];
    const now = input.now ?? options.now?.() ?? new Date();
    for (let minute = 0; minute < 24 * 60; minute += input.slotIntervalMinutes) {
      const startTime = calendarDateTimeToInstant({
        year,
        month,
        day,
        hour: Math.floor(minute / 60),
        minute: minute % 60,
        second: 0,
      }, timeZone);
      const represented = getCalendarDateTimeParts(startTime, timeZone);
      if (represented.year !== year || represented.month !== month || represented.day !== day
        || represented.hour !== Math.floor(minute / 60) || represented.minute !== minute % 60
        || startTime <= now) continue;
      const plan = planAppointmentServices(startTime, context.snapshots, MIN_MULTI_SERVICE_SEGMENTS);
      try {
        const periods = await resolveWorkingPeriods(client, plan, input.locationId, timeZone, context.table, {
          shopRows: shopAvailability.rows,
          barberRows: professionalAvailability.rows,
          specialRows,
        });
        assertMultiServicePlanFitsWorkingPeriods(plan, timeZone, periods);
      } catch (error) {
        if (error instanceof MultiServiceAppointmentValidationError) continue;
        throw error;
      }
      const conflict = plan.occupancyPeriods.some((period) => occupied.rows.some((row) =>
        row.barber_id === period.barberId
        && new Date(row.start_time) < period.endTime
        && new Date(row.end_time) > period.startTime));
      if (!conflict) starts.push(startTime.toISOString());
    }
    const referenceStart = calendarDateTimeToInstant({ year, month, day, hour: 12, minute: 0, second: 0 }, timeZone);
    const referencePlan = planAppointmentServices(referenceStart, context.snapshots, MIN_MULTI_SERVICE_SEGMENTS);
    await client.query("COMMIT");
    return {
      date: input.date,
      timeZone,
      starts,
      durationMinutes: referencePlan.durationMinutes,
      totalPriceCents: referencePlan.totalPriceCents,
      segments: referencePlan.segments.map((segment) => ({
        position: segment.position,
        executionStage: segment.executionStage,
        serviceId: segment.serviceId,
        barberId: segment.barberId,
        startOffsetMinutes: Math.round((segment.startTime.getTime() - referencePlan.startTime.getTime()) / 60_000),
        durationMinutes: segment.durationMinutes,
        serviceName: segment.serviceNameSnapshot,
        priceCents: segment.servicePriceCentsSnapshot,
      })),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function rescheduleMultiServiceAppointmentInTransaction(
  client: PoolClient,
  input: RescheduleMultiServiceAppointmentInput,
  options: MultiServiceEngineOptions = {},
): Promise<RescheduledMultiServiceAppointment> {
  const requestedStartTime = input.startTime instanceof Date ? new Date(input.startTime) : new Date(input.startTime);
  if (Number.isNaN(requestedStartTime.getTime())) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_UNAVAILABLE",
      "A data escolhida é inválida.",
      400,
    );
  }
  await client.query("SELECT pg_advisory_xact_lock(-2, $1)", [input.appointmentId]);
  const table = schemaTables();
  const currentResult = await client.query<MultiServiceRescheduleAppointmentRow>(`
    SELECT edit_revision, id, location_id, status, start_time, reschedule_revision, notification_revision,
      manual_outside_hours, customer_name
    FROM ${table("appointments")}
    WHERE id = $1 AND location_id = $2
    FOR UPDATE
  `, [input.appointmentId, input.locationId]);
  const current = currentResult.rows[0];
  if (!current) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_NOT_FOUND",
      "A marcação não foi encontrada neste estabelecimento.",
      404,
    );
  }
  if (input.expectedEditRevision !== undefined && input.expectedEditRevision !== current.edit_revision) {
    throw new MultiServiceRescheduleError("MULTI_SERVICE_RESCHEDULE_REVISION_CONFLICT",
      "A marcação foi alterada entretanto. Atualize os dados antes de continuar.");
  }
  const currentRevision = Number(current.reschedule_revision);
  const sameStart = new Date(current.start_time).getTime() === requestedStartTime.getTime();
  if (sameStart && [input.expectedRevision, input.expectedRevision + 1].includes(currentRevision)) {
    const segments = await getMultiServiceAppointmentSegmentsWithClient(client, input.appointmentId, table, "FOR SHARE");
    const requestedSegments = input.segmentStarts;
    const sameTeam = !input.segmentBarberIds || (input.segmentBarberIds.length === segments.length &&
      segments.every((segment, i) => segment.barberId === input.segmentBarberIds![i]));
    if (sameTeam && (!requestedSegments || (segments.length === requestedSegments.length
      && segments.every((segment, index) => segment.startTime.getTime() === requestedSegments[index].getTime())))) {
      return {
        appointmentId: input.appointmentId,
        previousStartTime: new Date(current.start_time),
        startTime: new Date(current.start_time),
        rescheduleRevision: currentRevision,
        notificationRevision: Number(current.notification_revision),
        notificationEventId: null,
        reused: true,
        segments,
      };
    }
  }
  if (currentRevision !== input.expectedRevision) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_REVISION_CONFLICT",
      "A marcação foi alterada entretanto. Atualize a página antes de escolher outro horário.",
    );
  }
  if (current.status !== "booked" || current.manual_outside_hours) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_UNAVAILABLE",
      "Esta marcação não pode ser reagendada online.",
    );
  }
  const now = options.now?.() ?? new Date();
  if (input.requireFutureCurrentStart && new Date(current.start_time) <= now) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_TOKEN_EXPIRED",
      "A ligação de reagendamento já não está disponível.",
      410,
    );
  }
  const context = await loadMultiServiceRescheduleContextWithClient(client, {
    appointmentId: input.appointmentId,
    locationId: input.locationId,
    expectedRevision: input.expectedRevision,
    segmentBarberIds: input.segmentBarberIds,
    lock: "update",
  }, options);
  if (input.segmentStarts && !context.snapshots.some((term) => term.startOffsetMinutes !== undefined)) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_UNAVAILABLE", "O reagendamento mantém o modo de realização da marcação.",
    );
  }
  const snapshots = input.segmentStarts
    ? withSeparatedServiceStarts(context.snapshots, requestedStartTime, input.segmentStarts, context.snapshots[0].partialOverlap)
    : context.snapshots;
  const plan = await validateMultiServiceAppointmentAvailabilityInTransaction(client, {
    locationId: input.locationId,
    startTime: requestedStartTime,
    manualOutsideHours: false,
    services: context.snapshots.map(({ serviceId, barberId }) => ({ serviceId, barberId })),
    excludeAppointmentId: input.appointmentId,
  }, {
    ...options,
    requiredFeatures: ["multiServiceAppointments"],
    minimumSegments: MIN_MULTI_SERVICE_SEGMENTS,
    termsSnapshot: snapshots,
  });

  await client.query("SET CONSTRAINTS ALL DEFERRED");
  const values: unknown[] = [];
  const plannedRows = plan.segments.map((segment, index) => {
    values.push(context.segments[index].id, utcTimestamp(segment.startTime), segment.barberId);
    const offset = index * 3;
    return `($${offset + 1}::int, $${offset + 2}::timestamp, $${offset + 3}::int)`;
  });
  const updatedSegments = await client.query(`
    UPDATE ${table("appointment_service_segments")} AS segment
    SET start_time = planned.start_time, barber_id = planned.barber_id
    FROM (VALUES ${plannedRows.join(", ")}) AS planned(id, start_time, barber_id)
    WHERE segment.id = planned.id AND segment.appointment_id = $${values.length + 1}
  `, [...values, input.appointmentId]);
  if (updatedSegments.rowCount !== plan.segments.length) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_REVISION_CONFLICT",
      "A marcação foi alterada entretanto. Atualize a página antes de escolher outro horário.",
    );
  }

  const nextRescheduleRevision = currentRevision + 1;
  const nextNotificationRevision = Number(current.notification_revision) + 1;
  const updated = await client.query<MultiServiceRescheduleAppointmentRow>(`
    UPDATE ${table("appointments")}
    SET start_time = $1, barber_id = $10,
      reschedule_revision = $2,
      notification_revision = $3,
      duration_minutes = CASE WHEN $7 THEN $8::integer ELSE duration_minutes END,
      buffer_after_minutes_snapshot = CASE WHEN $7 THEN $9::integer ELSE buffer_after_minutes_snapshot END
    WHERE id = $4 AND location_id = $5 AND status = 'booked' AND reschedule_revision = $6
    RETURNING id, location_id, status, start_time, reschedule_revision, notification_revision,
      manual_outside_hours, customer_name
  `, [
    utcTimestamp(plan.startTime),
    nextRescheduleRevision,
    nextNotificationRevision,
    input.appointmentId,
    input.locationId,
    input.expectedRevision,
    snapshots[0].partialOverlap === true,
    plan.durationMinutes,
    plan.bufferAfterMinutesSnapshot,
    plan.segments[0].barberId,
  ]);
  if (!updated.rows[0]) {
    throw new MultiServiceRescheduleError(
      "MULTI_SERVICE_RESCHEDULE_REVISION_CONFLICT",
      "A marcação foi alterada entretanto. Atualize a página antes de escolher outro horário.",
    );
  }

  let notificationEventId: number | null = null;
  if (options.appointmentNotificationsEnabled) {
    const change = sameStart && input.segmentBarberIds && !input.segmentStarts ? "updated" : "rescheduled";
    const notification = await client.query<{ id: number }>(`
      INSERT INTO ${table("appointment_notification_events")} (
        appointment_id, event_type, event_revision, event_key, appointment_start_time,
        previous_start_time, new_start_time
      ) VALUES ($1, $6, $2, $3, $4, $5, $4)
      RETURNING id
    `, [
      input.appointmentId,
      nextNotificationRevision,
      `appointment:${input.appointmentId}:${change}:${nextNotificationRevision}`,
      utcTimestamp(plan.startTime),
      utcTimestamp(new Date(current.start_time)),
      "appointment_" + change,
    ]);
    notificationEventId = Number(notification.rows[0].id);
    if (input.reminderAvailableAt) {
      await client.query(`
        INSERT INTO ${table("appointment_notification_events")} (
          appointment_id, event_type, event_revision, event_key, available_at, appointment_start_time
        ) VALUES ($1, 'appointment_reminder_day_before', $2, $3, $4, $5)
      `, [
        input.appointmentId,
        nextNotificationRevision,
        `appointment:${input.appointmentId}:reminder_day_before:${nextNotificationRevision}`,
        utcTimestamp(input.reminderAvailableAt),
        utcTimestamp(plan.startTime),
      ]);
    }
  }

  const actor = input.actor ?? { actorType: "system" as const, actorName: "Sistema" };
  await client.query(`
    INSERT INTO ${table("audit_logs")} (
      actor_type, actor_id, actor_name, actor_user_id, actor_professional_id,
      location_id, action, entity_type, entity_id, summary, metadata
    ) VALUES ($1, $2, $3, $4, $5, $6, 'appointment.rescheduled', 'appointment', $7, $8, $9)
  `, [
    actor.actorType,
    actor.actorId ?? null,
    actor.actorName ?? null,
    actor.actorUserId ?? null,
    actor.actorProfessionalId ?? null,
    input.locationId,
    input.appointmentId,
    `Marcação multi-serviço reagendada: ${current.customer_name}`,
    serializeSafeAuditMetadata({
      previousBarberIds: context.segments.map(item => item.barberId),
      newBarberIds: plan.segments.map(item => item.barberId),
      previousStartTime: new Date(current.start_time).toISOString(),
      newStartTime: plan.startTime.toISOString(),
      serviceCount: plan.segments.length,
      professionalCount: new Set(plan.segments.map((segment) => segment.barberId)).size,
      appointmentProfessionalIds: Array.from(new Set(plan.segments.map((segment) => segment.barberId))),
      executionStages: plan.segments.map((segment) => segment.executionStage),
      rescheduleRevision: nextRescheduleRevision,
    }),
  ]);

  await options.afterSegmentsRescheduled?.(client, input.appointmentId);
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  return {
    appointmentId: input.appointmentId,
    previousStartTime: new Date(current.start_time),
    startTime: new Date(updated.rows[0].start_time),
    rescheduleRevision: nextRescheduleRevision,
    notificationRevision: nextNotificationRevision,
    notificationEventId,
    reused: false,
    segments: await getMultiServiceAppointmentSegmentsWithClient(client, input.appointmentId, table, "FOR SHARE"),
  };
}

async function getMultiServiceAppointmentSegmentsWithClient(
  client: PoolClient,
  appointmentId: number,
  table: (name: string) => string,
  lock = "",
) {
  const result = await client.query<Parameters<typeof mapStoredSegment>[0]>(`
    SELECT id, appointment_id, position, execution_stage, service_id, barber_id, start_time,
      duration_minutes, buffer_before_minutes_snapshot, buffer_after_minutes_snapshot,
      service_name_snapshot, service_price_cents_snapshot
    FROM ${table("appointment_service_segments")}
    WHERE appointment_id = $1
    ORDER BY position
    ${lock}
  `, [appointmentId]);
  return result.rows.map(mapStoredSegment);
}

export async function rescheduleMultiServiceAppointmentWithPool(
  databasePool: Pool,
  input: RescheduleMultiServiceAppointmentInput,
  options: MultiServiceEngineOptions = {},
) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const result = await rescheduleMultiServiceAppointmentInTransaction(client, input, options);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (databaseCode(error) === "23P01") throw new MultiServiceConflictError();
    throw error;
  } finally {
    client.release();
  }
}
