import { manualActor } from "./booking-consent";
import { validBookingChoice } from "@shared/booking-choice";
import { createHash, createHmac, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { beautyBusinessCopy } from "@shared/business/copy/beauty.pt";
import { isDateWithinPublicBookingWindow, PUBLIC_BOOKING_WINDOW_CLOSED_CODE, type PublicBookingWindow } from "@shared/public-booking-window";
import { normalizeEmail } from "@shared/customer-validation";
import { supportedPhonesMatch } from "@shared/phone-countries";
import type {
  AppointmentRequestAgreedTimeInput,
  AppointmentRequestProposalResponseInput,
  AppointmentRequestProposalInput,
  AppointmentRequestRefusalInput,
  CreateAppointmentRequestInput,
  ManualSeparatedAppointmentInput,
  PublicAppointmentRequestProposal,
  PublicProposalAppointment,
} from "@shared/appointment-requests";
import { appointmentStatuses, type AppointmentRequestStatus, type AppointmentStatus } from "@shared/schema";
import type { AppointmentServiceScheduleEntry } from "@shared/appointment-service-schedule";
import { appointmentReceiptTokenPattern, type PublicAppointmentReceipt } from "@shared/appointment-receipts";
import {
  appointmentReceiptsEnabled,
  digestAppointmentReceipt,
  issueAppointmentReceipt,
  replayPublicRequestReceipt,
} from "./appointment-receipts";
import {
  MultiServiceAppointmentValidationError,
  planAppointmentServices,
  type MultiServiceSegmentTerms,
} from "@shared/multi-service-appointments";
import { serializeSafeAuditMetadata } from "./audit-log-security";
import { getAppointmentReminderAvailableAt } from "./appointment-reminders";
import { canReservePendingRequest, requestHoldMinutes, reservationDeadline, replaceRequestOccupancy, releaseRequestOccupancy } from "./appointment-request-reservations";
import { classifyBeautyQaRequest, inheritBeautyQaAppointment, isQaRequestSuppressed } from "./beauty-qa-communications";
import {
  cancelPendingRequestRemindersWithClient,
  insertNewRequestAdminNotificationsWithClient,
  insertProposalResponseAdminNotificationWithClient,
  schedulePendingRequestReminderWithClient,
} from "./admin-request-notifications";
import {
  assertBeautyV2FeaturesEnabledWithClient,
  createSequentialAppointmentInTransaction,
  MultiServiceFeatureDisabledError,
  MultiServiceConflictError,
  MultiServiceScopeError,
  previewSequentialAppointmentAvailabilityWithPool,
  resolveAppointmentServiceTermsWithClient,
  resolveExecutionTermsWithClient,
  validateMultiServiceAppointmentAvailabilityInTransaction,
  type MultiServiceEngineOptions,
  withSeparatedServiceStarts,
} from "./multi-service-appointment-engine";
import {
  insertAppointmentRequestClientCommunicationWithClient,
  loadAppointmentRequestClientCommunicationsWithClient,
} from "./appointment-request-client-communications";

export type AppointmentRequestActor = {
  actorType: "admin" | "professional" | "client" | "system";
  actorId?: number | null;
  actorName?: string | null;
  actorUserId?: number | null;
  actorProfessionalId?: number | null;
};

export type AppointmentRequestEngineOptions = Pick<MultiServiceEngineOptions, "masterEnabled" | "businessVertical"> & {
  appointmentNotificationsEnabled?: boolean;
  appointmentRemindersEnabled?: boolean;
  proposalEmailsEnabled?: boolean;
  clientLifecycleEmailsEnabled?: boolean;
  responseTokenSecret?: string;
  now?: () => Date;
  publicWindow?: { window: PublicBookingWindow; timeZone: string };
  afterRequestNotificationCreated?: () => Promise<void>;
  afterAppointmentCreated?: (client: PoolClient, appointmentId: number) => Promise<void>;
  qaCampaign?: { id: string; actorUserId: number };
};

type RequestRow = {
  id: number;
  location_id: number;
  status: AppointmentRequestStatus;
  revision: number;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string;
  whatsapp_opt_in: boolean;
  whatsapp_opt_in_at: Date | null;
  requested_start_time: Date;
  hold_expires_at?: Date | null;
  public_reference?: string | null;
  latest_proposal_status?: string | null;
  final_start_time?: Date | null;
  final_professionals?: string | null;
  final_end_time?: Date | null;
  final_price_cents?: number | null;
  separated_schedule?: boolean;
  partial_overlap?: boolean;
  idempotency_key: string;
  request_fingerprint: string;
  appointment_id: number | null;
  refusal_reason: string | null;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

type SegmentRow = {
  id: number;
  request_id: number;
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
  barber_name?: string | null;
  created_at: Date;
};

type ProposalRow = {
  id: number;
  request_id: number;
  revision: number;
  proposed_start_time: Date;
  segment_start_offsets?: number[] | null;
  segment_barber_ids?: number[] | null;
  segment_professional_names?: string[] | null;
  status: "active" | "accepted" | "rejected" | "replaced" | "expired" | "unavailable";
  response_token_hash: string;
  command_key: string;
  proposal_fingerprint: string;
  expires_at: Date;
  responded_at: Date | null;
  created_by_user_id: number | null;
  created_by_professional_id: number | null;
  email_status: "disabled" | "missing" | "pending" | "sending" | "retry" | "sent" | "failed";
  email_delivery_revision: number;
  email_attempts: number;
  next_email_attempt_at: Date | null;
  email_lease_started_at: Date | null;
  email_provider_message_id: string | null;
  email_error_code: string | null;
  email_last_attempt_at: Date | null;
  email_sent_at: Date | null;
  created_at: Date;
};

type DueProposalRow = ProposalRow & {
  locked_request_id: number;
  locked_location_id: number;
  request_status: AppointmentRequestStatus;
  request_revision: number;
  request_customer_name: string;
  request_customer_email: string | null;
  request_customer_phone: string;
  request_whatsapp_opt_in: boolean;
  request_whatsapp_opt_in_at: Date | null;
  request_requested_start_time: Date;
  request_hold_expires_at: Date | null;
  request_idempotency_key: string;
  request_fingerprint: string;
  request_appointment_id: number | null;
  request_refusal_reason: string | null;
  request_decided_at: Date | null;
  request_created_at: Date;
  request_updated_at: Date;
};

export class AppointmentRequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "AppointmentRequestError";
  }
}
export class AppointmentRequestAvailabilityError extends AppointmentRequestError {
  constructor(message = "O horário deixou de estar disponível. A equipa terá de analisar outra opção.") {
    super(409, "APPOINTMENT_REQUEST_TIME_UNAVAILABLE", message);
  }
}

function quoteIdentifier(identifier: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) throw new Error(`Unsafe database identifier: ${identifier}`);
  return `"${identifier}"`;
}

function tableFactory() {
  const schemaName = process.env.DATABASE_SCHEMA?.trim() || "public";
  const schema = quoteIdentifier(schemaName);
  return (name: string) => `${schema}.${quoteIdentifier(name)}`;
}

function utcTimestamp(value: Date) {
  return value.toISOString().replace("T", " ").replace("Z", "");
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function stableFingerprint(value: unknown) {
  return sha256(JSON.stringify(value));
}

export function generateAppointmentRequestProposalToken(
  secret: string,
  requestId: number,
  revision: number,
  commandKey: string,
  fingerprint: string,
) {
  if (secret.length < 32) {
    throw new AppointmentRequestError(503, "APPOINTMENT_REQUEST_TOKEN_SECRET_INVALID", "A resposta segura a propostas não está configurada.");
  }
  return createHmac("sha256", secret)
    .update(`${requestId}:${revision}:${commandKey}:${fingerprint}`)
    .digest("base64url");
}

export function appointmentRequestProposalTokenHash(token: string) {
  return sha256(token);
}

function tokenSecret(options: AppointmentRequestEngineOptions) {
  return options.responseTokenSecret ?? process.env.SESSION_SECRET ?? "";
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

function isAvailabilityError(error: unknown) {
  return error instanceof MultiServiceConflictError
    || databaseCode(error) === "23P01"
    || (error instanceof MultiServiceAppointmentValidationError
      && [
        "MULTI_SERVICE_OUTSIDE_AVAILABILITY",
        "MULTI_SERVICE_PARALLEL_COMPATIBILITY_INVALID",
        "MULTI_SERVICE_PARALLEL_BARBER_CONFLICT",
        "MULTI_SERVICE_SEPARATED_SCHEDULE_INVALID",
      ].includes(error.code));
}

function mapRequest(row: RequestRow, segments: SegmentRow[] = [], proposal?: ProposalRow | null) {
  return {
    id: Number(row.id),
    locationId: Number(row.location_id),
    status: row.status,
    revision: Number(row.revision),
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    customerPhone: row.customer_phone,
    whatsappOptIn: Boolean(row.whatsapp_opt_in),
    whatsappOptInAt: row.whatsapp_opt_in_at ? new Date(row.whatsapp_opt_in_at) : null,
    requestedStartTime: new Date(row.requested_start_time),
    holdExpiresAt: row.hold_expires_at ? new Date(row.hold_expires_at) : null,
    ...(row.public_reference && { reference: row.public_reference }),
    ...(row.latest_proposal_status && { latestProposalStatus: row.latest_proposal_status }),
    ...(row.final_start_time && { finalStartTime: new Date(row.final_start_time), finalEndTime: row.final_end_time ? new Date(row.final_end_time) : null, finalPriceCents: row.final_price_cents == null ? null : Number(row.final_price_cents), finalProfessionals: row.final_professionals }),
    separatedSchedule: row.separated_schedule === true,
    ...(row.partial_overlap ? { partialOverlap: true } : {}),
    appointmentId: row.appointment_id === null ? null : Number(row.appointment_id),
    refusalReason: row.refusal_reason,
    decidedAt: row.decided_at ? new Date(row.decided_at) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    segments: segments.map((segment) => ({
      id: Number(segment.id),
      position: Number(segment.position),
      executionStage: Number(segment.execution_stage ?? segment.position),
      serviceId: Number(segment.service_id),
      barberId: Number(segment.barber_id),
      barberName: segment.barber_name ?? null,
      startTime: new Date(segment.start_time),
      durationMinutes: Number(segment.duration_minutes),
      bufferBeforeMinutesSnapshot: Number(segment.buffer_before_minutes_snapshot),
      bufferAfterMinutesSnapshot: Number(segment.buffer_after_minutes_snapshot),
      serviceNameSnapshot: segment.service_name_snapshot,
      servicePriceCentsSnapshot: Number(segment.service_price_cents_snapshot),
    })),
    activeProposal: proposal ? {
      id: Number(proposal.id),
      revision: Number(proposal.revision),
      proposedStartTime: new Date(proposal.proposed_start_time),
      status: proposal.status,
      expiresAt: new Date(proposal.expires_at),
      createdAt: new Date(proposal.created_at),
      barberIds: proposal.segment_barber_ids ?? undefined,
      services: formatProposalServices(segments, row.requested_start_time, proposal, row.partial_overlap),
      communication: {
        emailStatus: proposal.email_status,
        emailSentAt: proposal.email_sent_at ? new Date(proposal.email_sent_at) : null,
      },
    } : null,
  };
}

function formatProposalServices(rows: SegmentRow[], requestedStart: Date, proposal: ProposalRow, partial = false) {
  const proposed = new Date(proposal.proposed_start_time).getTime();
  const requested = new Date(requestedStart).getTime();
  return rows.map((row) => ({
    position: Number(row.position),
    executionStage: partial ? 0 : proposal.segment_start_offsets ? row.position : Number(row.execution_stage ?? row.position),
    name: row.service_name_snapshot,
    professionalName: proposal.segment_professional_names?.[row.position] ?? row.barber_name ?? null,
    startTime: new Date(proposed + (proposal.segment_start_offsets
      ? proposal.segment_start_offsets[row.position] * 60_000
      : new Date(row.start_time).getTime() - requested)),
    durationMinutes: Number(row.duration_minutes),
    priceCents: Number(row.service_price_cents_snapshot),
  } satisfies AppointmentServiceScheduleEntry<Date> & { position: number }));
}

export async function getRequestProposalServicesWithClient(
  client: PoolClient, requestId: number, requestedStart: Date, proposalId: number,
) {
  const table = tableFactory();
  const { rows } = await client.query<ProposalRow>(`
    SELECT * FROM ${table("appointment_request_proposals")} WHERE id = $1 AND request_id = $2
  `, [proposalId, requestId]);
  const segments = await loadSegments(client, requestId, table);
  return formatProposalServices(segments, requestedStart, rows[0], hasPartialOverlap(segments));
}

function segmentTerms(rows: SegmentRow[], barberIds?: number[]): MultiServiceSegmentTerms[] {
  if (barberIds && barberIds.length !== rows.length) {
    throw new AppointmentRequestError(400, "APPOINTMENT_REQUEST_PROFESSIONALS_INVALID",
      "Selecione um profissional para cada serviço do pedido.");
  }
  return rows.map((segment, index) => ({
    serviceId: Number(segment.service_id),
    barberId: barberIds?.[index] ?? Number(segment.barber_id),
    serviceName: segment.service_name_snapshot,
    priceCents: Number(segment.service_price_cents_snapshot),
    durationMinutes: Number(segment.duration_minutes),
    bufferBeforeMinutes: Number(segment.buffer_before_minutes_snapshot),
    bufferAfterMinutes: Number(segment.buffer_after_minutes_snapshot),
    executionStage: Number(segment.execution_stage ?? segment.position),
  }));
}

function hasPartialOverlap(rows: SegmentRow[]) {
  return rows.length === 2 && rows[0].execution_stage === 0 && rows[1].execution_stage === 0
    && +new Date(rows[0].start_time) !== +new Date(rows[1].start_time);
}

function termsForDecision(
  request: RequestRow, rows: SegmentRow[], startTime: Date,
  options: { barberIds?: number[]; segmentStarts?: Date[]; proposal?: ProposalRow | null } = {},
) {
  const proposal = options.proposal;
  const terms = segmentTerms(rows, options.barberIds ?? proposal?.segment_barber_ids ?? undefined);
  const origin = new Date(request.requested_start_time).getTime();
  const offsets = proposal?.segment_start_offsets ?? ((request.separated_schedule || request.partial_overlap)
    ? rows.map((row) => (new Date(row.start_time).getTime() - origin) / 60_000)
    : undefined);
  const starts = options.segmentStarts ?? offsets?.map((offset) => new Date(startTime.getTime() + offset * 60_000));
  return starts ? withSeparatedServiceStarts(terms, startTime, starts, request.partial_overlap) : terms;
}

async function loadSegments(client: PoolClient, requestId: number, table: ReturnType<typeof tableFactory>) {
  const result = await client.query<SegmentRow>(`
    SELECT segment.*, professional.name AS barber_name
    FROM ${table("appointment_request_segments")} segment
    JOIN ${table("barbers")} professional ON professional.id = segment.barber_id
    WHERE segment.request_id = $1 ORDER BY segment.position
  `, [requestId]);
  return result.rows;
}

async function loadRequest(client: PoolClient, requestId: number, table: ReturnType<typeof tableFactory>, lock = false) {
  const result = await client.query<RequestRow>(`
    SELECT * FROM ${table("appointment_requests")} WHERE id = $1${lock ? " FOR UPDATE" : ""}
  `, [requestId]);
  return result.rows[0];
}

async function loadActiveProposal(client: PoolClient, requestId: number, table: ReturnType<typeof tableFactory>, lock = false) {
  const result = await client.query<ProposalRow>(`
    SELECT * FROM ${table("appointment_request_proposals")}
    WHERE request_id = $1 AND status = 'active'
    ORDER BY revision DESC LIMIT 1${lock ? " FOR UPDATE" : ""}
  `, [requestId]);
  return result.rows[0] ?? null;
}

async function assertRequestFeature(
  client: PoolClient,
  locationId: number,
  serviceCount: number,
  options: AppointmentRequestEngineOptions,
  table: ReturnType<typeof tableFactory>,
  lockFeatureSettings = true,
) {
  try {
    await assertBeautyV2FeaturesEnabledWithClient(client, locationId, {
      masterEnabled: options.masterEnabled,
      businessVertical: options.businessVertical,
      lockFeatureSettings,
      requiredFeatures: serviceCount > 1
        ? ["appointmentRequests", "multiServiceAppointments"]
        : ["appointmentRequests"],
    }, table);
  } catch (error) {
    if (error instanceof MultiServiceFeatureDisabledError) {
      throw new AppointmentRequestError(
        404,
        "APPOINTMENT_REQUESTS_DISABLED",
        "Os pedidos de marcação não estão ativos nesta instalação.",
      );
    }
    throw error;
  }
}

async function insertHistory(
  client: PoolClient,
  table: ReturnType<typeof tableFactory>,
  input: {
    requestId: number;
    proposalId?: number | null;
    appointmentId?: number | null;
    eventType: string;
    actor: AppointmentRequestActor;
    fromStatus?: AppointmentRequestStatus | null;
    toStatus: AppointmentRequestStatus;
    reason?: string | null;
    metadata?: Record<string, unknown> | null;
  },
) {
  await client.query(`
    INSERT INTO ${table("appointment_request_events")} (
      request_id, proposal_id, appointment_id, event_type, actor_type,
      actor_user_id, actor_professional_id, from_status, to_status, reason, metadata
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
  `, [
    input.requestId,
    input.proposalId ?? null,
    input.appointmentId ?? null,
    input.eventType,
    input.actor.actorType,
    input.actor.actorUserId ?? null,
    input.actor.actorProfessionalId ?? null,
    input.fromStatus ?? null,
    input.toStatus,
    input.reason ?? null,
    JSON.stringify(input.metadata ?? {}),
  ]);
}

async function insertAudit(
  client: PoolClient,
  table: ReturnType<typeof tableFactory>,
  request: Pick<RequestRow, "id" | "location_id" | "customer_name">,
  actor: AppointmentRequestActor,
  action: string,
  summary: string,
  metadata: Record<string, unknown>,
) {
  await client.query(`
    INSERT INTO ${table("audit_logs")} (
      actor_type, actor_id, actor_name, actor_user_id, actor_professional_id,
      location_id, action, entity_type, entity_id, summary, metadata
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'appointment_request', $8, $9, $10)
  `, [
    actor.actorType,
    actor.actorId ?? null,
    actor.actorName ?? null,
    actor.actorUserId ?? null,
    actor.actorProfessionalId ?? null,
    request.location_id,
    action,
    request.id,
    summary,
    serializeSafeAuditMetadata(metadata),
  ]);
}

async function insertPreparedNotification(
  client: PoolClient,
  table: ReturnType<typeof tableFactory>,
  input: {
    requestId: number;
    revision: number;
    eventType: string;
    eventKey: string;
    startTime: Date;
    payload?: Record<string, unknown>;
  },
) {
  await client.query(`
    INSERT INTO ${table("appointment_notification_events")} (
      appointment_request_id, event_type, event_revision, event_key,
      appointment_start_time, payload_snapshot,
      whatsapp_status, error_code, processing_completed_at,
      email_status, email_error_code
    ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'skipped', 'DELIVERY_NOT_ENABLED', now(), 'skipped', 'DELIVERY_NOT_ENABLED')
    ON CONFLICT DO NOTHING
  `, [
    input.requestId,
    input.eventType,
    input.revision,
    input.eventKey,
    utcTimestamp(input.startTime),
    JSON.stringify({ schemaVersion: 1, requestId: input.requestId, ...input.payload }),
  ]);
}

async function insertAppointmentConfirmation(
  client: PoolClient,
  table: ReturnType<typeof tableFactory>,
  appointmentId: number,
  startTime: Date,
) {
  await client.query(`UPDATE ${table("appointments")} SET notification_revision = 1 WHERE id = $1`, [appointmentId]);
  await client.query(`
    INSERT INTO ${table("appointment_notification_events")} (
      appointment_id, event_type, event_revision, event_key, appointment_start_time, new_start_time
    ) VALUES ($1, 'appointment_confirmation', 1, $2, $3, $3)
    ON CONFLICT DO NOTHING
  `, [appointmentId, `appointment:${appointmentId}:confirmation:1`, utcTimestamp(startTime)]);
}

async function queueAppointmentConfirmationAndReminder(
  client: PoolClient, table: ReturnType<typeof tableFactory>, appointmentId: number, locationId: number,
  startTime: Date, now: Date, options: AppointmentRequestEngineOptions,
) {
  if (!options.appointmentNotificationsEnabled) return;
  await insertAppointmentConfirmation(client, table, appointmentId, startTime);
  if (!options.appointmentRemindersEnabled) return;
  const { rows } = await client.query<{ timezone: string }>(
    `SELECT timezone FROM ${table("locations")} WHERE id = $1`, [locationId],
  );
  const availableAt = getAppointmentReminderAvailableAt(startTime, rows[0].timezone, now);
  if (!availableAt) return;
  await client.query(`
    INSERT INTO ${table("appointment_notification_events")} (
      appointment_id, event_type, event_revision, event_key, available_at, appointment_start_time
    ) VALUES ($1, 'appointment_reminder_day_before', 1, $2, $3, $4)
    ON CONFLICT DO NOTHING
  `, [appointmentId, `appointment:${appointmentId}:reminder_day_before:1`,
    utcTimestamp(availableAt), utcTimestamp(startTime)]);
}

export async function listSeparatedServiceOffersWithPool(databasePool: Pool, locationId: number) {
  const table = tableFactory();
  const { rows } = await databasePool.query<{ installed: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS installed", [table("beauty_separated_service_offers")],
  );
  if (!rows[0].installed) return [];
  const offers = await databasePool.query<{ service_id: number }>(`
    SELECT eligible.service_id FROM ${table("beauty_separated_service_offers")} eligible
    JOIN ${table("service_locations")} offer USING (service_id, location_id)
    WHERE eligible.location_id = $1 AND offer.is_active ORDER BY eligible.service_id
  `, [locationId]);
  return offers.rows.map(({ service_id }) => Number(service_id));
}

export async function createManualSeparatedAppointmentWithPool(
  databasePool: Pool, locationId: number, input: ManualSeparatedAppointmentInput, actor: AppointmentRequestActor,
  options: AppointmentRequestEngineOptions = {},
) {
  const responsible = manualActor(actor);
  if (!responsible) throw new AppointmentRequestError(403, "ACCESS_DENIED", "Sessão administrativa inválida.");
  if (!validBookingChoice(input)) {
    throw new AppointmentRequestError(400, "INVALID_CONSENT", "Confirme a autorização de comunicações.");
  }
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await assertBeautyV2FeaturesEnabledWithClient(client, locationId, {
      ...options, requiredFeatures: ["multiServiceAppointments"],
    }, table);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`manual-separated:${input.commandKey}`]);
    const fingerprint = stableFingerprint({ locationId, ...input });
    const { rows: [previous] } = await client.query<{ id: number; location_id: number; fingerprint: string }>(`
      SELECT appointment.id, appointment.location_id, service_set.manual_command_fingerprint AS fingerprint
      FROM ${table("appointment_service_sets")} service_set
      JOIN ${table("appointments")} appointment ON appointment.id = service_set.appointment_id
      WHERE service_set.manual_command_key = $1
    `, [input.commandKey]);
    if (previous) {
      if (previous.location_id !== locationId || previous.fingerprint !== fingerprint) {
        throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_IDEMPOTENCY_CONFLICT", "Esta referência pertence a outra marcação.");
      }
      await client.query("COMMIT");
      return { appointment: { id: previous.id }, reused: true };
    }

    const now = options.now?.() ?? new Date();
    const startTime = input.segmentStarts[0];
    if (startTime <= now) throw new AppointmentRequestAvailabilityError();
    const currentTerms = await resolveAppointmentServiceTermsWithClient(client, locationId, input.services, table);
    const terms = withSeparatedServiceStarts(currentTerms, startTime, input.segmentStarts, input.executionMode === "partial");
    const { appointment } = await createSequentialAppointmentInTransaction(client, {
      ...input, locationId, startTime, cancelToken: randomUUID(),
      manualCommand: { key: input.commandKey, fingerprint },
    }, { ...options, requiredFeatures: ["multiServiceAppointments"], termsSnapshot: terms });
    await client.query(`
      INSERT INTO ${table("appointment_channel_consents")}
        (location_id,appointment_id,source,notice_version,whatsapp_opt_in,sms_opt_in,actor_type,actor_id)
      VALUES ($1,$2,'admin_manual',$3,$4,$5,$6,$7)
    `, [locationId, appointment.id, input.notificationChoice ? "actions_v2" : input.smsOptIn === undefined ? "whatsapp_v1" : "booking_v1",
      input.whatsappOptIn, input.smsOptIn === true, responsible.type, responsible.id]);
    await client.query(`
      INSERT INTO ${table("audit_logs")} (
        actor_type, actor_id, actor_name, actor_user_id, actor_professional_id,
        location_id, action, entity_type, entity_id, summary, metadata
      ) VALUES ($1, $2, $3, $4, $5, $6, 'appointment.created_manual', 'appointment', $7, $8, $9)
    `, [actor.actorType === "professional" ? "barber" : actor.actorType, actor.actorId ?? null,
      actor.actorName ?? null, actor.actorUserId ?? null, actor.actorProfessionalId ?? null, locationId, appointment.id,
      `Marcação manual: ${input.customerName}`, serializeSafeAuditMetadata({
        appointmentProfessionalIds: Array.from(new Set(terms.map(({ barberId }) => barberId))),
        serviceIds: terms.map(({ serviceId }) => serviceId),
      })]);
    await queueAppointmentConfirmationAndReminder(client, table, appointment.id, locationId, startTime, now, options);
    await client.query("COMMIT");
    return { appointment: { id: appointment.id }, reused: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof MultiServiceConflictError || databaseCode(error) === "23P01") {
      throw new AppointmentRequestAvailabilityError();
    }
    throw error;
  } finally {
    client.release();
  }
}

async function createConfirmedAppointment(
  client: PoolClient,
  request: RequestRow,
  terms: MultiServiceSegmentTerms[],
  startTime: Date,
  options: AppointmentRequestEngineOptions,
) {
  return createSequentialAppointmentInTransaction(client, {
    locationId: Number(request.location_id),
    startTime,
    customerName: request.customer_name,
    customerEmail: request.customer_email,
    customerPhone: request.customer_phone,
    whatsappOptIn: request.whatsapp_opt_in,
    whatsappOptInAt: request.whatsapp_opt_in_at,
    cancelToken: randomUUID(),
    manualOutsideHours: false,
    services: terms.map(({ serviceId, barberId }) => ({ serviceId, barberId })),
  }, {
    masterEnabled: options.masterEnabled,
    businessVertical: options.businessVertical,
    requiredFeatures: terms.length > 1
      ? ["appointmentRequests", "multiServiceAppointments"]
      : ["appointmentRequests"],
    minimumSegments: 1,
    termsSnapshot: terms,
    afterSegmentsInserted: options.afterAppointmentCreated,
  });
}

async function markAvailabilityConflict(
  client: PoolClient,
  table: ReturnType<typeof tableFactory>,
  request: RequestRow,
  actor: AppointmentRequestActor,
  proposal: ProposalRow | null,
  now: Date,
) {
  if (proposal) {
    await client.query(`
      UPDATE ${table("appointment_request_proposals")}
      SET status = 'unavailable' WHERE id = $1 AND status = 'active'
    `, [proposal.id]);
  }
  const nextRevision = request.revision + 1;
  await releaseRequestOccupancy(client, table, request.id);
  await client.query(`
    UPDATE ${table("appointment_requests")}
    SET status = 'pending', revision = $2, hold_expires_at = NULL,
      updated_at = GREATEST($3::timestamp, created_at)
    WHERE id = $1
  `, [request.id, nextRevision, utcTimestamp(now)]);
  await insertHistory(client, table, {
    requestId: request.id,
    proposalId: proposal?.id,
    eventType: proposal ? "proposal_unavailable" : "approval_conflict",
    actor,
    fromStatus: request.status,
    toStatus: "pending",
  });
  await insertAudit(client, table, request, actor, "appointment_request.availability_conflict",
    `Pedido de marcação requer outro horário: ${request.customer_name}`,
    { previousStatus: request.status, newStatus: "pending", proposalId: proposal?.id ?? null });
  await insertPreparedNotification(client, table, {
    requestId: request.id,
    revision: nextRevision,
    eventType: "appointment_request_time_unavailable",
    eventKey: `appointment-request:${request.id}:unavailable:${nextRevision}`,
    startTime: proposal?.proposed_start_time ?? request.requested_start_time,
    payload: { status: "pending", proposalId: proposal?.id ?? null },
  });
  if (proposal) {
    await insertProposalResponseAdminNotificationWithClient(client, {
      requestId: request.id,
      locationId: Number(request.location_id),
      revision: nextRevision,
      type: "proposal_unavailable",
      createdAt: now,
    });
  }
  await cancelPendingRequestRemindersWithClient(client, request.id, now);
  await schedulePendingRequestReminderWithClient(client, {
    requestId: request.id,
    locationId: Number(request.location_id),
    revision: nextRevision,
    now,
  });
}

export async function createAppointmentRequestWithPool(
  databasePool: Pool,
  locationId: number,
  input: CreateAppointmentRequestInput,
  options: AppointmentRequestEngineOptions = {},
) {
  if (!validBookingChoice(input)) {
    throw new AppointmentRequestError(400, "INVALID_CONSENT", "Confirme a autorização de comunicações.");
  }
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await assertRequestFeature(client, locationId, input.services.length, options, table);
    const now = options.now?.() ?? new Date();
    const location = await client.query(`
      SELECT id FROM ${table("locations")} WHERE id = $1 AND is_active = true FOR SHARE
    `, [locationId]);
    if (!location.rowCount) throw new MultiServiceScopeError("A localização não está disponível.");

    const executionMode=input.executionMode ?? "sequential";
    const fingerprint = stableFingerprint({
      locationId,
      startTime: input.startTime.toISOString(),
      customerName: input.customerName,
      customerEmail: input.customerEmail ?? null,
      customerPhone: input.customerPhone,
      whatsappOptIn: input.whatsappOptIn,
      ...(input.smsOptIn !== undefined && { smsOptIn: input.smsOptIn }),
      executionMode,
      services: input.services,
      ...(input.segmentStarts ? { segmentStarts: input.segmentStarts.map((start) => start.toISOString()) } : {}),
      ...(options.qaCampaign ? { qaCampaignId: options.qaCampaign.id } : {}),
    });
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`beauty-request-idempotency:${locationId}:${input.idempotencyKey}`]);
    const existing = await client.query<RequestRow>(`
      SELECT * FROM ${table("appointment_requests")}
      WHERE location_id = $1 AND idempotency_key = $2 FOR UPDATE
    `, [locationId, input.idempotencyKey]);
    const receiptsEnabled = !options.qaCampaign && await appointmentReceiptsEnabled(client, locationId);
    // The browser generates its retry key with crypto.randomUUID(). Legacy
    // caller-chosen keys still deduplicate but cannot recover a capability.
    const publicReplay = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(input.idempotencyKey);
    const receiptSubject = (id: number) => ({ kind: "request" as const, id, locationId });
    if (existing.rows[0]) {
      if (existing.rows[0].request_fingerprint !== fingerprint) {
        throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_IDEMPOTENCY_CONFLICT", "A chave de idempotência já foi usada noutro pedido.");
      }
      const rows = await loadSegments(client, existing.rows[0].id, table);
      const proposal = await loadActiveProposal(client, existing.rows[0].id, table);
      const receipt = receiptsEnabled && publicReplay
        ? await replayPublicRequestReceipt(client, receiptSubject(existing.rows[0].id)) : null;
      await client.query("COMMIT");
      return { request: mapRequest(existing.rows[0], rows, proposal), reused: true, ...(receipt && { receipt }) };
    }

    if (input.startTime <= now) {
      throw new AppointmentRequestError(
        400,
        "APPOINTMENT_REQUEST_TIME_INVALID",
        "O horário pedido tem de ser futuro.",
      );
    }
    const publicWindow = options.publicWindow;
    if (publicWindow && [input.startTime, ...(input.segmentStarts ?? [])].some(start =>
      !isDateWithinPublicBookingWindow(start, publicWindow.window, publicWindow.timeZone))) {
      throw new AppointmentRequestError(400, PUBLIC_BOOKING_WINDOW_CLOSED_CODE, "Esta data ainda não está disponível para marcações.");
    }
    const currentTerms = await resolveAppointmentServiceTermsWithClient(client, locationId, input.services, table);
    const partial = executionMode === "partial";
    if ((executionMode === "separated" || partial) !== Boolean(input.segmentStarts)) {
      throw new AppointmentRequestError(400, "MULTI_SERVICE_SEPARATED_SCHEDULE_INVALID", "Escolha o horário de cada serviço.");
    }
    const executionTerms = partial ? currentTerms : await resolveExecutionTermsWithClient(
      client, locationId, currentTerms, options, table, false, executionMode,
    );
    const terms = input.segmentStarts ? withSeparatedServiceStarts(executionTerms, input.startTime, input.segmentStarts, partial) : executionTerms;
    const plan = planAppointmentServices(input.startTime, terms, 1);
    const professionals = Array.from(new Set(input.services.map(service=>service.barberId)));
    const visible = await client.query(`SELECT id FROM ${table("barbers")} WHERE id=ANY($1::int[]) AND is_visible FOR SHARE`,[professionals]);
    if(visible.rowCount!==professionals.length) throw new MultiServiceScopeError("Um profissional deixou de estar disponível.");

    // A block prevents new requests while an existing submission can still be recovered.
    const normalizedEmail = normalizeEmail(input.customerEmail);
    const { rows: blockedContacts } = await client.query<{ phone: string; email: string | null }>(`
      SELECT phone, email FROM ${table("blacklist")} WHERE location_id = $1
    `, [locationId]);
    if (blockedContacts.some((contact) => supportedPhonesMatch(contact.phone, input.customerPhone)
      || (normalizedEmail && normalizeEmail(contact.email) === normalizedEmail))) {
      throw new AppointmentRequestError(403, "APPOINTMENT_REQUEST_CUSTOMER_BLOCKED", beautyBusinessCopy.agenda.backend.bookingBlocked);
    }

    const holdMinutes = await requestHoldMinutes(client, locationId);
    if (holdMinutes !== null && !receiptsEnabled && !options.qaCampaign) {
      throw new AppointmentRequestError(503, "APPOINTMENT_REQUEST_RESERVATION_UNAVAILABLE", "A consulta segura dos pedidos está temporariamente indisponível.");
    }
    const deadline = holdMinutes !== null ? reservationDeadline(now, plan.startTime, holdMinutes) : null;
    if (deadline && !await canReservePendingRequest(client, table, locationId, input.customerPhone.trim(), now)) {
      throw new AppointmentRequestError(429, "APPOINTMENT_REQUEST_RESERVATION_LIMIT", "Já existe um pedido em análise para este contacto ou o estabelecimento atingiu a capacidade de pedidos. Consulte o pedido anterior ou tente mais tarde.");
    }
    // Revalidate the exact plan under the same advisory locks used by booking.
    // A configured reservation is inserted into the existing exclusion constraint.
    try {
      await validateMultiServiceAppointmentAvailabilityInTransaction(client, {
        locationId,
        startTime: plan.startTime,
        manualOutsideHours: false,
        services: input.services,
      }, {
        masterEnabled: options.masterEnabled,
        businessVertical: options.businessVertical,
        requiredFeatures: input.services.length > 1
          ? ["appointmentRequests", "multiServiceAppointments"]
          : ["appointmentRequests"],
        minimumSegments: 1,
        termsSnapshot: terms,
      });
    } catch (error) {
      if (isAvailabilityError(error)) {
        throw new AppointmentRequestAvailabilityError(
          "O horário deixou de estar disponível. Escolha outra opção.",
        );
      }
      throw error;
    }

    const created = await client.query<RequestRow>(`
      INSERT INTO ${table("appointment_requests")} (
        location_id, customer_name, customer_email, customer_phone, whatsapp_opt_in, whatsapp_opt_in_at,
        requested_start_time, idempotency_key, request_fingerprint
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (location_id, idempotency_key) DO NOTHING
      RETURNING *
    `, [
      locationId,
      input.customerName.trim(),
      input.customerEmail?.trim() || null,
      input.customerPhone.trim(),
      input.whatsappOptIn,
      input.whatsappOptIn ? utcTimestamp(now) : null,
      utcTimestamp(plan.startTime),
      input.idempotencyKey,
      fingerprint,
    ]);
    if (!created.rows[0]) {
      const concurrent = await client.query<RequestRow>(`
        SELECT * FROM ${table("appointment_requests")}
        WHERE location_id = $1 AND idempotency_key = $2
      `, [locationId, input.idempotencyKey]);
      const request = concurrent.rows[0];
      if (!request || request.request_fingerprint !== fingerprint) {
        throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_IDEMPOTENCY_CONFLICT", "A chave de idempotência já foi usada noutro pedido.");
      }
      const rows = await loadSegments(client, request.id, table);
      const proposal = await loadActiveProposal(client, request.id, table);
      const receipt = receiptsEnabled && publicReplay
        ? await replayPublicRequestReceipt(client, receiptSubject(request.id)) : null;
      await client.query("COMMIT");
      return { request: mapRequest(request, rows, proposal), reused: true, ...(receipt && { receipt }) };
    }
    const request = created.rows[0];
    await client.query(`
      INSERT INTO ${table("appointment_channel_consents")}
        (location_id,request_id,source,notice_version,whatsapp_opt_in,sms_opt_in)
      VALUES ($1,$2,'public_request',$3,$4,$5)
    `, [locationId, request.id, input.notificationChoice ? "actions_v2" : input.smsOptIn === undefined ? "whatsapp_v1" : "booking_v1",
      input.whatsappOptIn, input.smsOptIn === true]);
    if (partial) {
      await client.query(`UPDATE ${table("appointment_requests")} SET partial_overlap = true WHERE id = $1`, [request.id]);
      request.partial_overlap = true;
    } else if (executionMode === "separated") {
      await client.query(`UPDATE ${table("appointment_requests")} SET separated_schedule = true WHERE id = $1`, [request.id]);
      request.separated_schedule = true;
    }
    if (options.qaCampaign && !await classifyBeautyQaRequest(client, {
      campaignId: options.qaCampaign.id,
      actorUserId: options.qaCampaign.actorUserId,
      locationId,
      requestId: request.id,
    })) {
      throw new AppointmentRequestError(404, "BEAUTY_QA_CAMPAIGN_NOT_FOUND", "Campanha QA indisponível nesta localização.");
    }
    const insertedSegments: SegmentRow[] = [];
    for (const segment of plan.segments) {
      const result = await client.query<SegmentRow>(`
        INSERT INTO ${table("appointment_request_segments")} (
          request_id, position, execution_stage, service_id, barber_id, start_time, duration_minutes,
          buffer_before_minutes_snapshot, buffer_after_minutes_snapshot,
          service_name_snapshot, service_price_cents_snapshot
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING *
      `, [
        request.id,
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
      insertedSegments.push(result.rows[0]);
    }
    if (deadline) {
      await replaceRequestOccupancy(client, table, request.id, plan, deadline);
      request.hold_expires_at = deadline;
    }
    const clientActor: AppointmentRequestActor = options.qaCampaign ? {
      actorType: "admin",
      actorUserId: options.qaCampaign.actorUserId,
    } : {
      actorType: "client",
      actorName: request.customer_name,
    };
    await insertHistory(client, table, {
      requestId: request.id,
      eventType: "request_created",
      actor: clientActor,
      toStatus: "pending",
      metadata: { serviceCount: insertedSegments.length },
    });
    await insertAudit(client, table, request, clientActor, "appointment_request.created",
      `Pedido de marcação recebido: ${request.customer_name}`,
      { status: "pending", serviceCount: insertedSegments.length });
    if (options.qaCampaign) {
      await insertAudit(client, table, request, clientActor, "appointment_request.qa_classified",
        "Pedido associado a uma campanha QA. As comunicações externas foram suprimidas.",
        { campaignId: options.qaCampaign.id });
    }
    await insertPreparedNotification(client, table, {
      requestId: request.id,
      revision: request.revision,
      eventType: "appointment_request_received",
      eventKey: `appointment-request:${request.id}:received:${request.revision}`,
      startTime: request.requested_start_time,
      payload: { status: "pending", serviceCount: insertedSegments.length },
    });
    await insertAppointmentRequestClientCommunicationWithClient(client, {
      requestId: request.id,
      requestRevision: request.revision,
      communicationType: "request_received",
      eventKey: `appointment-request:${request.id}:client:received:${request.revision}`,
      customerEmail: request.customer_email,
      enabled: options.clientLifecycleEmailsEnabled,
      availableAt: now,
    });
    await insertNewRequestAdminNotificationsWithClient(client, {
      requestId: request.id,
      locationId,
      revision: request.revision,
      createdAt: new Date(request.created_at),
    });
    await options.afterRequestNotificationCreated?.();
    const segmentsWithNames = await loadSegments(client, request.id, table);
    const receipt = receiptsEnabled
      ? await issueAppointmentReceipt(client, receiptSubject(request.id), { publicReplay }) : null;
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    await client.query("COMMIT");
    return { request: mapRequest(request, segmentsWithNames), reused: false, ...(receipt && { receipt }) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (["23P01","40P01","40001"].includes(databaseCode(error)??"")) throw new AppointmentRequestAvailabilityError();
    throw error;
  } finally {
    client.release();
  }
}
// Only the non-secret reference and operational scheduling fields are projected for the Admin.
function requestPresentationColumns(table: ReturnType<typeof tableFactory>) {
  return `
    (SELECT public_reference FROM ${table("beauty_appointment_receipts")} receipt
      WHERE receipt.request_id=r.id AND receipt.location_id=r.location_id AND receipt.revoked_at IS NULL
      LIMIT 1) AS public_reference,
    (SELECT status FROM ${table("appointment_request_proposals")} proposal
      WHERE proposal.request_id=r.id ORDER BY proposal.id DESC LIMIT 1) AS latest_proposal_status,
    a.start_time AS final_start_time,
    COALESCE((SELECT MAX(segment.start_time + segment.duration_minutes * interval '1 minute') FROM ${table("appointment_service_segments")} segment WHERE segment.appointment_id=a.id), a.start_time + a.duration_minutes * interval '1 minute') AS final_end_time,
    COALESCE((SELECT string_agg(DISTINCT professional.name, ' · ' ORDER BY professional.name)
      FROM ${table("appointment_service_segments")} segment JOIN ${table("barbers")} professional ON professional.id=segment.barber_id
      WHERE segment.appointment_id=a.id), (SELECT name FROM ${table("barbers")} WHERE id=a.barber_id)) AS final_professionals,
    COALESCE((SELECT SUM(segment.service_price_cents_snapshot) FROM ${table("appointment_service_segments")} segment
      WHERE segment.appointment_id=a.id), a.service_price_cents_snapshot) AS final_price_cents`;
}

// Read-time projection only. The existing worker owns the audited transition.
// An expired proposal without a reservation does not expire its parent request.
const inboxStatus = `CASE WHEN r.status IN ('pending','proposed') AND r.hold_expires_at <= $3::timestamptz
  THEN 'expired' ELSE r.status END`;

export async function listAppointmentRequestsWithPool(
  databasePool: Pool,
  locationId: number,
  status?: AppointmentRequestStatus,
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await assertRequestFeature(client, locationId, 1, options, table);
    const result = await client.query<RequestRow>(`
      SELECT r.*, ${inboxStatus} AS status, ${requestPresentationColumns(table)} FROM ${table("appointment_requests")} r
      LEFT JOIN ${table("appointments")} a ON a.id=r.appointment_id AND a.location_id=r.location_id
      WHERE r.location_id = $1 AND ($2::text IS NULL OR (${inboxStatus}) = $2)
      ORDER BY r.created_at DESC, r.id DESC
    `, [locationId, status ?? null, options.now?.() ?? new Date()]);
    // One scoped batch per relation, irrespective of how many requests are in the inbox.
    const segments = new Map<number, SegmentRow[]>();
    const proposals = new Map<number, ProposalRow>();
    if (result.rows.length) {
      const rows = await client.query<SegmentRow>(`
        SELECT segment.*, professional.name AS barber_name
        FROM ${table("appointment_request_segments")} segment
        JOIN ${table("barbers")} professional ON professional.id = segment.barber_id
        WHERE segment.request_id = ANY($1::int[]) ORDER BY segment.request_id, segment.position
      `, [result.rows.map(row => row.id)]);
      for (const segment of rows.rows) {
        const items = segments.get(segment.request_id) ?? [];
        items.push(segment);
        segments.set(segment.request_id, items);
      }
      const proposed = result.rows.filter(row => row.status === "proposed");
      if (proposed.length) {
        const active = await client.query<ProposalRow>(`
          SELECT DISTINCT ON (request_id) * FROM ${table("appointment_request_proposals")}
          WHERE request_id = ANY($1::int[]) AND status='active'
          ORDER BY request_id, revision DESC
        `, [proposed.map(row => row.id)]);
        for (const proposal of active.rows) proposals.set(proposal.request_id, proposal);
      }
    }
    const mapped = result.rows.map(row => mapRequest(row, segments.get(row.id), proposals.get(row.id)));
    await client.query("COMMIT");
    return mapped;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function getAppointmentRequestWithPool(
  databasePool: Pool,
  requestId: number,
  locationId: number,
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    await assertRequestFeature(client, locationId, 1, options, table);
    const request = await loadRequest(client, requestId, table);
    if (!request || request.location_id !== locationId) {
      await client.query("COMMIT");
      return null;
    }
    const rows = await loadSegments(client, request.id, table);
    const proposal = await loadActiveProposal(client, request.id, table);
    const confirmedAppointment = request.appointment_id === null ? null : (await client.query<{
      id: number;
      start_time: Date;
      duration_minutes: number;
      status: string;
      segments: Array<{
        position: number;
        executionStage: number;
        serviceName: string;
        professionalName: string;
        startTime: string;
        durationMinutes: number;
        priceCents: number;
      }>;
    }>(`
      SELECT appointment.id, appointment.start_time, appointment.duration_minutes, appointment.status,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'position', segment.position,
            'executionStage', COALESCE(segment.execution_stage, segment.position),
            'serviceName', segment.service_name_snapshot,
            'professionalName', professional.name,
            'startTime', segment.start_time AT TIME ZONE 'UTC',
            'durationMinutes', segment.duration_minutes,
            'priceCents', segment.service_price_cents_snapshot
          ) ORDER BY segment.position)
          FROM ${table("appointment_service_segments")} segment
          INNER JOIN ${table("barbers")} professional ON professional.id = segment.barber_id
          WHERE segment.appointment_id = appointment.id
        ), jsonb_build_array(jsonb_build_object(
          'position', 0,
          'executionStage', 0,
          'serviceName', COALESCE(appointment.service_name_snapshot, legacy_service.name, 'Serviço'),
          'professionalName', legacy_professional.name,
          'startTime', appointment.start_time AT TIME ZONE 'UTC',
          'durationMinutes', appointment.duration_minutes,
          'priceCents', COALESCE(appointment.service_price_cents_snapshot, legacy_service.price, 0)
        ))) AS segments
      FROM ${table("appointments")} appointment
      INNER JOIN ${table("barbers")} legacy_professional ON legacy_professional.id = appointment.barber_id
      LEFT JOIN ${table("services")} legacy_service ON legacy_service.id = appointment.service_id
      WHERE appointment.id = $1 AND appointment.location_id = $2
    `, [request.appointment_id, locationId])).rows[0] ?? null;
    const presentation = await client.query<RequestRow>(`SELECT r.*, ${inboxStatus} AS status, ${requestPresentationColumns(table)}
      FROM ${table("appointment_requests")} r LEFT JOIN ${table("appointments")} a ON a.id=r.appointment_id AND a.location_id=r.location_id
      WHERE r.id=$1 AND r.location_id=$2`, [request.id, locationId, options.now?.() ?? new Date()]);
    const current = presentation.rows[0] ?? request;
    const mappedRequest = mapRequest(current, rows, current.status === "proposed" ? proposal : null);
    const canResendEmail = Boolean(proposal && options.proposalEmailsEnabled && request.customer_email?.trim()
      && new Date(proposal.expires_at) > (options.now?.() ?? new Date())
      && !["pending", "sending", "retry"].includes(proposal.email_status)
      && !await isQaRequestSuppressed(client, request.id, table));
    const clientCommunications = await loadAppointmentRequestClientCommunicationsWithClient(client, request.id);
    const history = await client.query(`
      SELECT event.id, event.proposal_id, event.appointment_id, event.event_type,
        event.actor_type, event.from_status, event.to_status, event.reason,
        event.metadata - 'agreementFingerprint' AS metadata, event.created_at,
        COALESCE(NULLIF(btrim(actor_user.display_name), ''), NULLIF(btrim(actor_professional.name), '')) AS actor_name
      FROM ${table("appointment_request_events")} event
      LEFT JOIN ${table("users")} actor_user ON actor_user.id = event.actor_user_id
      LEFT JOIN ${table("barbers")} actor_professional ON actor_professional.id = event.actor_professional_id
      WHERE event.request_id = $1 ORDER BY event.created_at, event.id
    `, [request.id]);
    await client.query("COMMIT");
    return {
      ...mappedRequest,
      activeProposal: mappedRequest.activeProposal && {
        ...mappedRequest.activeProposal,
        communication: { ...mappedRequest.activeProposal.communication, canResendEmail },
      },
      confirmedAppointment: confirmedAppointment ? {
        id: Number(confirmedAppointment.id),
        startTime: new Date(confirmedAppointment.start_time),
        durationMinutes: Number(confirmedAppointment.duration_minutes),
        status: confirmedAppointment.status,
        segments: confirmedAppointment.segments,
      } : null,
      clientCommunications,
      history: history.rows,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function approveLockedRequest(
  client: PoolClient,
  table: ReturnType<typeof tableFactory>,
  request: RequestRow,
  rows: SegmentRow[],
  actor: AppointmentRequestActor,
  startTime: Date,
  proposal: ProposalRow | null,
  options: AppointmentRequestEngineOptions,
  agreement?: { terms: MultiServiceSegmentTerms[]; fingerprint: string },
) {
  const now = options.now?.() ?? new Date();
  if (request.hold_expires_at && new Date(request.hold_expires_at) <= now) {
    throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_RESERVATION_EXPIRED", "A reserva temporária expirou. É necessário um novo pedido.");
  }
  if (startTime <= now) {
    if (agreement) throw new AppointmentRequestAvailabilityError();
    await markAvailabilityConflict(client, table, request, actor, proposal, now);
    return { conflict: true as const };
  }
  await client.query("SAVEPOINT appointment_request_confirmation");
  try {
    await releaseRequestOccupancy(client, table, request.id);
    const terms = agreement?.terms ?? termsForDecision(request, rows, startTime, { proposal });
    const created = await createConfirmedAppointment(client, request, terms, startTime, options);
    await client.query(`
      UPDATE ${table("appointment_channel_consents")} SET appointment_id=$1
      WHERE request_id=$2 AND location_id=$3 AND appointment_id IS NULL
    `, [created.appointment.id, request.id, request.location_id]);
    await inheritBeautyQaAppointment(client, request.id, created.appointment.id);
    const nextRevision = request.revision + 1;
    const acceptedProposal = agreement ? null : proposal;
    if (acceptedProposal) {
      await client.query(`
        UPDATE ${table("appointment_request_proposals")}
        SET status = 'accepted', responded_at = $2
        WHERE id = $1 AND status = 'active'
      `, [acceptedProposal.id, utcTimestamp(now)]);
    }
    if (agreement && proposal) {
      await client.query(`
        UPDATE ${table("appointment_request_proposals")} SET status = 'replaced' WHERE id = $1
      `, [proposal.id]);
      await insertHistory(client, table, {
        requestId: request.id,
        proposalId: proposal.id,
        appointmentId: created.appointment.id,
        eventType: "proposal_replaced",
        actor,
        fromStatus: request.status,
        toStatus: "approved",
        metadata: { approvalMode: "agreed_time" },
      });
    }
    const updated = await client.query<RequestRow>(`
      UPDATE ${table("appointment_requests")}
      SET status = 'approved', revision = $2, appointment_id = $3,
        decided_at = GREATEST($4::timestamp, created_at),
        updated_at = GREATEST($4::timestamp, created_at)
      WHERE id = $1 RETURNING *
    `, [request.id, nextRevision, created.appointment.id, utcTimestamp(now)]);
    await cancelPendingRequestRemindersWithClient(client, request.id, now);
    await insertHistory(client, table, {
      requestId: request.id,
      proposalId: proposal?.id,
      appointmentId: created.appointment.id,
      eventType: acceptedProposal ? "proposal_accepted" : "request_approved",
      actor,
      fromStatus: request.status,
      toStatus: "approved",
      metadata: agreement ? { approvalMode: "agreed_time", agreementFingerprint: agreement.fingerprint } : undefined,
    });
    await insertAudit(client, table, request, actor,
      agreement ? "appointment_request.agreed_time_confirmed"
        : acceptedProposal ? "appointment_request.proposal_accepted" : "appointment_request.approved",
      agreement ? `Horário acordado confirmado: ${request.customer_name}` : `Pedido de marcação aprovado: ${request.customer_name}`,
      { previousStatus: request.status, newStatus: "approved", appointmentId: created.appointment.id, proposalId: proposal?.id ?? null });
    if (!agreement) {
      await insertPreparedNotification(client, table, {
        requestId: request.id,
        revision: nextRevision,
        eventType: acceptedProposal ? "appointment_request_proposal_accepted" : "appointment_request_approved",
        eventKey: `appointment-request:${request.id}:${acceptedProposal ? "proposal-accepted" : "approved"}:${nextRevision}`,
        startTime,
        payload: { status: "approved", appointmentId: created.appointment.id, proposalId: acceptedProposal?.id ?? null },
      });
    }
    if (acceptedProposal) {
      await insertProposalResponseAdminNotificationWithClient(client, {
        requestId: request.id,
        locationId: Number(request.location_id),
        revision: nextRevision,
        type: "proposal_accepted",
        createdAt: now,
      });
    }
    await queueAppointmentConfirmationAndReminder(client, table, created.appointment.id, request.location_id, startTime, now, options);
    await client.query("RELEASE SAVEPOINT appointment_request_confirmation");
    return { request: mapRequest(updated.rows[0], rows), appointment: created.appointment, reused: false };
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT appointment_request_confirmation");
    if (agreement) {
      if (isAvailabilityError(error)) {
        throw new AppointmentRequestAvailabilityError(
          "O horário acordado já não está disponível para os profissionais selecionados. Escolha outro horário ou altere a seleção.",
        );
      }
      throw error;
    }
    if (!isAvailabilityError(error)) throw error;
    await markAvailabilityConflict(client, table, request, actor, proposal, now);
    return { conflict: true as const };
  }
}

export async function confirmAgreedAppointmentRequestTimeWithPool(
  databasePool: Pool,
  requestId: number,
  locationId: number,
  input: AppointmentRequestAgreedTimeInput,
  actor: AppointmentRequestActor,
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const request = await loadRequest(client, requestId, table, true);
    if (!request || request.location_id !== locationId) {
      throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_NOT_FOUND", "Pedido não encontrado.");
    }
    const rows = await loadSegments(client, request.id, table);
    await assertRequestFeature(client, locationId, rows.length, options, table);
    const fingerprint = stableFingerprint({
      revision: input.revision,
      startTime: input.startTime.toISOString(),
      barberIds: input.barberIds,
      ...(input.segmentStarts ? { segmentStarts: input.segmentStarts.map((start) => start.toISOString()) } : {}),
    });
    if (request.status === "approved" && request.appointment_id !== null) {
      const { rowCount } = await client.query(`
        SELECT 1 FROM ${table("appointment_request_events")}
        WHERE request_id = $1 AND appointment_id = $2 AND event_type = 'request_approved'
          AND metadata->>'agreementFingerprint' = $3
      `, [request.id, request.appointment_id, fingerprint]);
      if (rowCount) {
        await client.query("COMMIT");
        return { request: mapRequest(request, rows), appointment: { id: request.appointment_id }, reused: true };
      }
    }
    if (request.status !== "pending" && request.status !== "proposed") {
      throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_TRANSITION_INVALID", "Este pedido já tem uma decisão final.");
    }
    if (request.revision !== input.revision) {
      throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_REVISION_STALE",
        "O pedido foi alterado entretanto. Reveja o pedido antes de confirmar.");
    }
    const terms = termsForDecision(request, rows, input.startTime, input);
    const proposal = await loadActiveProposal(client, request.id, table, true);
    const result = await approveLockedRequest(
      client, table, request, rows, actor, input.startTime, proposal, options, { terms, fingerprint },
    );
    if ("conflict" in result) throw new AppointmentRequestAvailabilityError();
    await client.query("COMMIT");
    return { request: result.request, appointment: { id: result.appointment.id }, reused: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function approveAppointmentRequestWithPool(
  databasePool: Pool,
  requestId: number,
  locationId: number,
  actor: AppointmentRequestActor,
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  let conflict = false;
  try {
    await client.query("BEGIN");
    const request = await loadRequest(client, requestId, table, true);
    if (!request || request.location_id !== locationId) throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_NOT_FOUND", "Pedido não encontrado.");
    const rows = await loadSegments(client, request.id, table);
    await assertRequestFeature(client, locationId, rows.length, options, table);
    if (request.status === "approved") {
      await client.query("COMMIT");
      return { request: mapRequest(request, rows), appointment: { id: request.appointment_id! }, reused: true };
    }
    if (request.status !== "pending") {
      throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_TRANSITION_INVALID", "Este pedido não pode ser aprovado no estado atual.");
    }
    const result = await approveLockedRequest(
      client, table, request, rows, actor, new Date(request.requested_start_time), null, options,
    );
    conflict = "conflict" in result;
    await client.query("COMMIT");
    if (conflict) throw new AppointmentRequestAvailabilityError();
    return result;
  } catch (error) {
    if (!conflict) await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function refuseAppointmentRequestWithPool(
  databasePool: Pool,
  requestId: number,
  locationId: number,
  input: AppointmentRequestRefusalInput,
  actor: AppointmentRequestActor,
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const request = await loadRequest(client, requestId, table, true);
    if (!request || request.location_id !== locationId) throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_NOT_FOUND", "Pedido não encontrado.");
    const rows = await loadSegments(client, request.id, table);
    await assertRequestFeature(client, locationId, rows.length, options, table);
    if (request.status === "refused") {
      await client.query("COMMIT");
      return { request: mapRequest(request, rows), reused: true };
    }
    if (!["pending","proposed"].includes(request.status)) {
      throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_TRANSITION_INVALID", "Este pedido já tem uma decisão final.");
    }
    const now = options.now?.() ?? new Date();
    const proposal = await loadActiveProposal(client, request.id, table, true);
    if (proposal) {
      await client.query(`UPDATE ${table("appointment_request_proposals")} SET status = 'replaced' WHERE id = $1`, [proposal.id]);
    }
    const nextRevision = request.revision + 1;
    const updated = await client.query<RequestRow>(`
      UPDATE ${table("appointment_requests")}
      SET status = 'refused', revision = $2, refusal_reason = $3,
        decided_at = GREATEST($4::timestamp, created_at),
        updated_at = GREATEST($4::timestamp, created_at)
      WHERE id = $1 RETURNING *
    `, [request.id, nextRevision, input.reason?.trim() || null, utcTimestamp(now)]);
    await insertHistory(client, table, {
      requestId: request.id,
      proposalId: proposal?.id,
      eventType: "request_refused",
      actor,
      fromStatus: request.status,
      toStatus: "refused",
      reason: input.reason?.trim() || null,
    });
    await insertAudit(client, table, request, actor, "appointment_request.refused",
      `Pedido de marcação recusado: ${request.customer_name}`,
      { previousStatus: request.status, newStatus: "refused", reasonProvided: Boolean(input.reason?.trim()) });
    await insertPreparedNotification(client, table, {
      requestId: request.id,
      revision: nextRevision,
      eventType: "appointment_request_refused",
      eventKey: `appointment-request:${request.id}:refused:${nextRevision}`,
      startTime: request.requested_start_time,
      payload: { status: "refused", reasonProvided: Boolean(input.reason?.trim()) },
    });
    await insertAppointmentRequestClientCommunicationWithClient(client, {
      requestId: request.id,
      requestRevision: nextRevision,
      communicationType: "request_refused",
      eventKey: `appointment-request:${request.id}:client:refused:${nextRevision}`,
      customerEmail: request.customer_email,
      enabled: options.clientLifecycleEmailsEnabled,
      availableAt: now,
    });
    await cancelPendingRequestRemindersWithClient(client, request.id, now);
    await client.query("COMMIT");
    return { request: mapRequest(updated.rows[0], rows), reused: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function previewAppointmentRequestProposalAvailabilityWithPool(
  databasePool: Pool,
  requestId: number,
  locationId: number,
  input: { date: string; slotIntervalMinutes: number; now?: Date; barberIds?: number[]; separated?: boolean },
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  let rows: SegmentRow[] = [];
  let names = new Map<number, string>();
  let separated = Boolean(input.separated);
  let partial = false;
  try {
    await client.query("BEGIN");
    const request = await loadRequest(client, requestId, table);
    if (!request || request.location_id !== locationId) {
      throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_NOT_FOUND", "Pedido não encontrado.");
    }
    rows = await loadSegments(client, request.id, table);
    separated ||= request.separated_schedule === true;
    partial = request.partial_overlap === true;
    await assertRequestFeature(client, locationId, rows.length, options, table);
    if (!(["pending", "proposed"] as AppointmentRequestStatus[]).includes(request.status)) {
      throw new AppointmentRequestError(
        409,
        "APPOINTMENT_REQUEST_TRANSITION_INVALID",
        "Este pedido já tem uma decisão final.",
      );
    }
    if (input.barberIds) {
      const { rows: professionals } = await client.query<{ id: number; name: string }>(
        `SELECT id, name FROM ${table("barbers")} WHERE id = ANY($1::int[])`, [input.barberIds],
      );
      names = new Map(professionals.map(({ id, name }) => [id, name]));
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const terms = segmentTerms(rows, input.barberIds);
  const preview = await previewSequentialAppointmentAvailabilityWithPool(databasePool, {
    locationId,
    date: input.date,
    ...(partial ? { executionMode: "partial" as const } : separated ? { executionMode: "separated" as const } : {}),
    services: terms.map(({ serviceId, barberId }) => ({ serviceId, barberId })),
    excludeRequestId: requestId,
    slotIntervalMinutes: input.slotIntervalMinutes,
    now: input.now,
  }, {
    ...options,
    minimumSegments: 1,
    termsSnapshot: terms,
  });
  return {
    ...preview,
    segments: preview.segments.map((segment) => ({
      ...segment,
      barberName: input.barberIds
        ? names.get(segment.barberId) ?? null
        : rows[segment.position]?.barber_name ?? null,
    })),
  };
}

export async function listAgreedAppointmentRequestProfessionalsWithPool(
  databasePool: Pool,
  requestId: number,
  locationId: number,
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    const request = await loadRequest(client, requestId, table);
    if (!request || request.location_id !== locationId) {
      throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_NOT_FOUND", "Pedido não encontrado.");
    }
    const segments = await loadSegments(client, request.id, table);
    await assertRequestFeature(client, locationId, segments.length, options, table, false);
    const { rows } = await client.query<{ serviceId: number; id: number; name: string }>(`
      SELECT assignment.service_id AS "serviceId", professional.id, professional.name
      FROM ${table("barber_services")} assignment
      JOIN ${table("barbers")} professional ON professional.id = assignment.barber_id
      JOIN ${table("barber_locations")} membership
        ON membership.barber_id = professional.id AND membership.location_id = assignment.location_id
      JOIN ${table("service_locations")} offer
        ON offer.service_id = assignment.service_id AND offer.location_id = assignment.location_id
      WHERE assignment.location_id = $1 AND assignment.service_id = ANY($2::int[])
        AND membership.is_active AND offer.is_active
      ORDER BY professional.name, professional.id
    `, [locationId, segments.map((segment) => segment.service_id)]);
    return rows;
  } finally {
    client.release();
  }
}

export async function proposeAppointmentRequestTimeWithPool(
  databasePool: Pool,
  requestId: number,
  locationId: number,
  input: AppointmentRequestProposalInput,
  actor: AppointmentRequestActor,
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const request = await loadRequest(client, requestId, table, true);
    if (!request || request.location_id !== locationId) throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_NOT_FOUND", "Pedido não encontrado.");
    const rows = await loadSegments(client, request.id, table);
    await assertRequestFeature(client, locationId, rows.length, options, table);
    if (!(["pending", "proposed"] as AppointmentRequestStatus[]).includes(request.status)) {
      throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_TRANSITION_INVALID", "Este pedido já tem uma decisão final.");
    }
    const now = options.now?.() ?? new Date();
    if (input.startTime <= now || input.expiresAt <= now || input.expiresAt > new Date(now.getTime() + 30 * 86_400_000)) {
      throw new AppointmentRequestError(400, "APPOINTMENT_REQUEST_PROPOSAL_TIME_INVALID", "A proposta ou a sua validade não é válida.");
    }
    const fingerprint = stableFingerprint({
      startTime: input.startTime.toISOString(), expiresAt: input.expiresAt.toISOString(),
      ...(input.segmentStarts ? { segmentStarts: input.segmentStarts.map((start) => start.toISOString()) } : {}),
      ...(input.barberIds ? { barberIds: input.barberIds } : {}),
    });
    const duplicate = await client.query<ProposalRow>(`
      SELECT * FROM ${table("appointment_request_proposals")}
      WHERE request_id = $1 AND command_key = $2
    `, [request.id, input.commandKey]);
    if (duplicate.rows[0]) {
      if (duplicate.rows[0].proposal_fingerprint !== fingerprint) {
        throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_IDEMPOTENCY_CONFLICT", "A chave de idempotência já foi usada noutra proposta.");
      }
      const token = generateAppointmentRequestProposalToken(tokenSecret(options), request.id, duplicate.rows[0].revision, input.commandKey, fingerprint);
      await client.query("COMMIT");
      return { request: mapRequest(request, rows, duplicate.rows[0]), proposal: mapRequest(request, rows, duplicate.rows[0]).activeProposal, responseToken: token, reused: true };
    }
    const terms = termsForDecision(request, rows, input.startTime, input);
    const separated = terms.some((term) => term.startOffsetMinutes !== undefined);
    if (input.barberIds && !separated) {
      throw new AppointmentRequestError(400, "APPOINTMENT_REQUEST_PROFESSIONALS_INVALID",
        "A alteração dos profissionais nesta proposta requer horários separados.");
    }
    const existingDeadline = request.hold_expires_at ? new Date(request.hold_expires_at) : null;
    if (existingDeadline && existingDeadline <= now) throw new AppointmentRequestError(409,"APPOINTMENT_REQUEST_RESERVATION_EXPIRED","A reserva temporária expirou.");
    const effectiveExpiry = existingDeadline ? new Date(Math.min(+existingDeadline,+input.expiresAt,+input.startTime)) : input.expiresAt;
    let proposedPlan;
    try {
      proposedPlan = await validateMultiServiceAppointmentAvailabilityInTransaction(client, {
        locationId: Number(request.location_id),
        startTime: input.startTime,
        manualOutsideHours: false,
        excludeRequestId: request.id,
        services: terms.map(({ serviceId, barberId }) => ({ serviceId, barberId })),
      }, {
        masterEnabled: options.masterEnabled,
        businessVertical: options.businessVertical,
        requiredFeatures: rows.length > 1
          ? ["appointmentRequests", "multiServiceAppointments"]
          : ["appointmentRequests"],
        minimumSegments: 1,
        termsSnapshot: terms,
      });
    } catch (error) {
      if (isAvailabilityError(error)) {
        throw new AppointmentRequestAvailabilityError(
          "O horário proposto não está disponível para todos os profissionais. Escolha outro horário.",
        );
      }
      throw error;
    }
    if (existingDeadline) await replaceRequestOccupancy(client, table, request.id, proposedPlan, effectiveExpiry);
    const active = await loadActiveProposal(client, request.id, table, true);
    if (active) {
      await client.query(`UPDATE ${table("appointment_request_proposals")} SET status = 'replaced' WHERE id = $1`, [active.id]);
      await insertHistory(client, table, {
        requestId: request.id,
        proposalId: active.id,
        eventType: "proposal_replaced",
        actor,
        fromStatus: request.status,
        toStatus: "proposed",
      });
    }
    const nextRevision = request.revision + 1;
    const token = generateAppointmentRequestProposalToken(tokenSecret(options), request.id, nextRevision, input.commandKey, fingerprint);
    const created = await client.query<ProposalRow>(`
      INSERT INTO ${table("appointment_request_proposals")} (
        request_id, revision, proposed_start_time, response_token_hash,
        command_key, proposal_fingerprint, expires_at,
        created_by_user_id, created_by_professional_id,
        email_status, next_email_attempt_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `, [
      request.id,
      nextRevision,
      utcTimestamp(input.startTime),
      sha256(token),
      input.commandKey,
      fingerprint,
      utcTimestamp(effectiveExpiry),
      actor.actorUserId ?? null,
      actor.actorProfessionalId ?? null,
      request.customer_email
        ? options.proposalEmailsEnabled ? "pending" : "disabled"
        : "missing",
      request.customer_email && options.proposalEmailsEnabled ? utcTimestamp(now) : null,
    ]);
    let proposal = created.rows[0];
    if (separated) {
      const { rows: names } = await client.query<{ id: number; name: string }>(
        `SELECT id, name FROM ${table("barbers")} WHERE id = ANY($1::int[])`, [terms.map((term) => term.barberId)],
      );
      const nameById = new Map(names.map(({ id, name }) => [id, name]));
      const saved = await client.query<ProposalRow>(`
        UPDATE ${table("appointment_request_proposals")}
        SET segment_start_offsets = $2, segment_barber_ids = $3, segment_professional_names = $4
        WHERE id = $1 RETURNING *
      `, [proposal.id, terms.map((term) => term.startOffsetMinutes), terms.map((term) => term.barberId),
        terms.map((term) => nameById.get(term.barberId) ?? "Profissional")]);
      proposal = saved.rows[0];
    }
    const updated = await client.query<RequestRow>(`
      UPDATE ${table("appointment_requests")}
      SET status = 'proposed', revision = $2,
        updated_at = GREATEST($3::timestamp, created_at)
      WHERE id = $1 RETURNING *
    `, [request.id, nextRevision, utcTimestamp(now)]);
    await cancelPendingRequestRemindersWithClient(client, request.id, now);
    await insertHistory(client, table, {
      requestId: request.id,
      proposalId: proposal.id,
      eventType: "proposal_created",
      actor,
      fromStatus: request.status,
      toStatus: "proposed",
      metadata: { proposedStartTime: input.startTime.toISOString(), expiresAt: effectiveExpiry.toISOString() },
    });
    await insertAudit(client, table, request, actor, "appointment_request.proposed",
      `Novo horário proposto: ${request.customer_name}`,
      { previousStatus: request.status, newStatus: "proposed", proposalId: proposal.id });
    await insertPreparedNotification(client, table, {
      requestId: request.id,
      revision: nextRevision,
      eventType: "appointment_request_time_proposed",
      eventKey: `appointment-request:${request.id}:proposed:${nextRevision}`,
      startTime: input.startTime,
      payload: {
        status: "proposed",
        proposalId: proposal.id,
        expiresAt: effectiveExpiry.toISOString(),
        responseEndpoint: "/api/appointment-request-proposals/respond",
      },
    });
    await client.query("COMMIT");
    return {
      request: mapRequest(updated.rows[0], rows, proposal),
      proposal: mapRequest(updated.rows[0], rows, proposal).activeProposal,
      responseToken: token,
      reused: false,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (["23P01","40P01","40001"].includes(databaseCode(error)??"")) throw new AppointmentRequestAvailabilityError();
    throw error;
  } finally {
    client.release();
  }
}

async function expireLockedAppointmentRequestProposal(
  client: PoolClient,
  table: ReturnType<typeof tableFactory>,
  request: RequestRow,
  proposal: ProposalRow,
  now: Date,
  options: AppointmentRequestEngineOptions,
) {
  if (proposal.status !== "active"
    || request.status !== "proposed"
    || Number(request.revision) !== Number(proposal.revision)
    || new Date(proposal.expires_at).getTime() > now.getTime()) {
    return null;
  }
  if (request.hold_expires_at) return closePendingRequest(client, table, request, "expired", {actorType:"system"}, now);
  const nextRevision = Number(request.revision) + 1;
  const proposalUpdate = await client.query(`
    UPDATE ${table("appointment_request_proposals")}
    SET status = 'expired', responded_at = $2::timestamp
    WHERE id = $1 AND status = 'active'
  `, [proposal.id, utcTimestamp(now)]);
  if ((proposalUpdate.rowCount ?? 0) !== 1) return null;
  const updated = await client.query<RequestRow>(`
    UPDATE ${table("appointment_requests")}
    SET status = 'pending', revision = $2,
      updated_at = GREATEST($3::timestamp, created_at)
    WHERE id = $1 AND status = 'proposed' AND revision = $4
    RETURNING *
  `, [request.id, nextRevision, utcTimestamp(now), request.revision]);
  if (!updated.rows[0]) {
    throw new AppointmentRequestError(
      409,
      "APPOINTMENT_REQUEST_PROPOSAL_STALE",
      "A proposta deixou de estar ativa.",
    );
  }
  const systemActor: AppointmentRequestActor = { actorType: "system", actorName: "Sistema" };
  await insertHistory(client, table, {
    requestId: request.id,
    proposalId: proposal.id,
    eventType: "proposal_expired",
    actor: systemActor,
    fromStatus: "proposed",
    toStatus: "pending",
  });
  await insertAudit(client, table, request, systemActor, "appointment_request.proposal_expired",
    `Proposta expirada: ${request.customer_name}`,
    { previousStatus: "proposed", newStatus: "pending", proposalId: proposal.id });
  await insertPreparedNotification(client, table, {
    requestId: request.id,
    revision: nextRevision,
    eventType: "appointment_request_proposal_expired",
    eventKey: `appointment-request:${request.id}:proposal-expired:${nextRevision}`,
    startTime: proposal.proposed_start_time,
    payload: { status: "pending", proposalId: proposal.id },
  });
  await insertAppointmentRequestClientCommunicationWithClient(client, {
    requestId: request.id,
    proposalId: proposal.id,
    requestRevision: nextRevision,
    communicationType: "proposal_expired",
    eventKey: `appointment-request:${request.id}:client:proposal-expired:${nextRevision}`,
    customerEmail: request.customer_email,
    enabled: options.clientLifecycleEmailsEnabled,
    availableAt: now,
  });
  await insertProposalResponseAdminNotificationWithClient(client, {
    requestId: request.id,
    locationId: Number(request.location_id),
    revision: nextRevision,
    type: "proposal_expired",
    createdAt: now,
  });
  await cancelPendingRequestRemindersWithClient(client, request.id, now);
  await schedulePendingRequestReminderWithClient(client, {
    requestId: request.id,
    locationId: Number(request.location_id),
    revision: nextRevision,
    now,
  });
  return updated.rows[0];
}

export async function expireNextDueAppointmentRequestProposalWithPool(
  databasePool: Pool,
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const now = options.now?.() ?? new Date();
    const due = await client.query<DueProposalRow>(`
      SELECT proposal.*,
        request.id AS locked_request_id,
        request.location_id AS locked_location_id,
        request.status AS request_status,
        request.revision AS request_revision,
        request.customer_name AS request_customer_name,
        request.customer_email AS request_customer_email,
        request.customer_phone AS request_customer_phone,
        request.whatsapp_opt_in AS request_whatsapp_opt_in,
        request.whatsapp_opt_in_at AS request_whatsapp_opt_in_at,
        request.requested_start_time AS request_requested_start_time,
        request.hold_expires_at AS request_hold_expires_at,
        request.idempotency_key AS request_idempotency_key,
        request.request_fingerprint AS request_fingerprint,
        request.appointment_id AS request_appointment_id,
        request.refusal_reason AS request_refusal_reason,
        request.decided_at AS request_decided_at,
        request.created_at AS request_created_at,
        request.updated_at AS request_updated_at
      FROM ${table("appointment_request_proposals")} proposal
      INNER JOIN ${table("appointment_requests")} request ON request.id = proposal.request_id
      WHERE proposal.status = 'active'
        AND request.status = 'proposed'
        AND request.revision = proposal.revision
        AND proposal.expires_at <= $1::timestamp
      ORDER BY proposal.expires_at, proposal.id
      FOR UPDATE OF proposal, request SKIP LOCKED
      LIMIT 1
    `, [utcTimestamp(now)]);
    const row = due.rows[0];
    if (!row) {
      await client.query("COMMIT");
      return false;
    }
    const proposal = row as ProposalRow;
    const request: RequestRow = {
      id: Number(row.locked_request_id),
      location_id: Number(row.locked_location_id),
      status: row.request_status,
      revision: Number(row.request_revision),
      customer_name: row.request_customer_name,
      customer_email: row.request_customer_email,
      customer_phone: row.request_customer_phone,
      whatsapp_opt_in: Boolean(row.request_whatsapp_opt_in),
      whatsapp_opt_in_at: row.request_whatsapp_opt_in_at,
      requested_start_time: row.request_requested_start_time,
      hold_expires_at: row.request_hold_expires_at,
      idempotency_key: row.request_idempotency_key,
      request_fingerprint: row.request_fingerprint,
      appointment_id: row.request_appointment_id,
      refusal_reason: row.request_refusal_reason,
      decided_at: row.request_decided_at,
      created_at: row.request_created_at,
      updated_at: row.request_updated_at,
    };
    await expireLockedAppointmentRequestProposal(client, table, request, proposal, now, options);
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function expireDueAppointmentRequestProposalsWithPool(
  databasePool: Pool,
  options: AppointmentRequestEngineOptions = {},
  limit = 50,
) {
  let processed = 0;
  for (; processed < limit; processed += 1) {
    if (!await expireNextDueAppointmentRequestProposalWithPool(databasePool, options)) break;
  }
  return processed;
}

export async function respondToAppointmentRequestProposalWithPool(
  databasePool: Pool,
  input: AppointmentRequestProposalResponseInput,
  options: AppointmentRequestEngineOptions = {},
) {
  const table = tableFactory();
  const client = await databasePool.connect();
  let committedConflict = false;
  try {
    await client.query("BEGIN");
    // Take locks in the same order as administrative decisions.
    const tokenHash = sha256(input.token);
    const subject = await client.query<{ request_id: number }>(`
      SELECT request_id FROM ${table("appointment_request_proposals")} WHERE response_token_hash = $1
    `, [tokenHash]);
    if (!subject.rows[0]) throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_PROPOSAL_NOT_FOUND", "A proposta não existe ou o link é inválido.");
    const request = await loadRequest(client, subject.rows[0].request_id, table, true);
    if (!request) throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_NOT_FOUND", "Pedido não encontrado.");
    const proposalResult = await client.query<ProposalRow>(`
      SELECT * FROM ${table("appointment_request_proposals")}
      WHERE request_id = $1 AND response_token_hash = $2 FOR UPDATE
    `, [request.id, tokenHash]);
    const proposal = proposalResult.rows[0];
    if (!proposal) throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_PROPOSAL_NOT_FOUND", "A proposta não existe ou o link é inválido.");
    const rows = await loadSegments(client, request.id, table);
    await assertRequestFeature(client, request.location_id, rows.length, options, table);
    if (proposal.status === "accepted" && request.status === "approved") {
      if (input.decision !== "accept") {
        throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_PROPOSAL_STALE", "Esta proposta já foi aceite.");
      }
      await client.query("COMMIT");
      return { request: mapRequest(request, rows), decision: "accepted" as const, reused: true };
    }
    if (proposal.status === "rejected") {
      if (input.decision !== "reject") {
        throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_PROPOSAL_STALE", "Esta proposta já foi recusada.");
      }
      await client.query("COMMIT");
      return { request: mapRequest(request, rows), decision: "rejected" as const, reused: true };
    }
    if (proposal.status === "expired") {
      throw new AppointmentRequestError(410, "APPOINTMENT_REQUEST_PROPOSAL_EXPIRED", "Esta proposta expirou. Aguarde um novo horário.");
    }
    if (proposal.status === "unavailable") {
      throw new AppointmentRequestAvailabilityError();
    }
    if (proposal.status !== "active" || request.status !== "proposed" || request.revision !== proposal.revision) {
      throw new AppointmentRequestError(409, "APPOINTMENT_REQUEST_PROPOSAL_STALE", "Esta proposta já foi substituída ou deixou de estar ativa.");
    }
    const now = options.now?.() ?? new Date();
    const clientActor: AppointmentRequestActor = { actorType: "client", actorName: request.customer_name };
    if (proposal.expires_at <= now) {
      await expireLockedAppointmentRequestProposal(client, table, request, proposal, now, options);
      await client.query("COMMIT");
      committedConflict = true;
      throw new AppointmentRequestError(410, "APPOINTMENT_REQUEST_PROPOSAL_EXPIRED", "Esta proposta expirou. Aguarde um novo horário.");
    }
    if (input.decision === "reject") {
      await client.query(`
        UPDATE ${table("appointment_request_proposals")}
        SET status = 'rejected', responded_at = $2 WHERE id = $1
      `, [proposal.id, utcTimestamp(now)]);
      const nextRevision = request.revision + 1;
      await releaseRequestOccupancy(client, table, request.id);
      const updated = await client.query<RequestRow>(`
        UPDATE ${table("appointment_requests")}
        SET status = 'pending', revision = $2, hold_expires_at=NULL,
          updated_at = GREATEST($3::timestamp, created_at)
        WHERE id = $1 RETURNING *
      `, [request.id, nextRevision, utcTimestamp(now)]);
      await insertHistory(client, table, {
        requestId: request.id,
        proposalId: proposal.id,
        eventType: "proposal_rejected",
        actor: clientActor,
        fromStatus: "proposed",
        toStatus: "pending",
      });
      await insertAudit(client, table, request, clientActor, "appointment_request.proposal_rejected",
        `Proposta recusada pelo cliente: ${request.customer_name}`,
        { previousStatus: "proposed", newStatus: "pending", proposalId: proposal.id });
      await insertPreparedNotification(client, table, {
        requestId: request.id,
        revision: nextRevision,
        eventType: "appointment_request_proposal_rejected",
        eventKey: `appointment-request:${request.id}:proposal-rejected:${nextRevision}`,
        startTime: proposal.proposed_start_time,
        payload: { status: "pending", proposalId: proposal.id },
      });
      await insertProposalResponseAdminNotificationWithClient(client, {
        requestId: request.id,
        locationId: Number(request.location_id),
        revision: nextRevision,
        type: "proposal_rejected",
        createdAt: now,
      });
      await schedulePendingRequestReminderWithClient(client, {
        requestId: request.id,
        locationId: Number(request.location_id),
        revision: nextRevision,
        now,
      });
      await client.query("COMMIT");
      return { request: mapRequest(updated.rows[0], rows), decision: "rejected" as const, reused: false };
    }
    const result = await approveLockedRequest(
      client,
      table,
      request,
      rows,
      clientActor,
      new Date(proposal.proposed_start_time),
      proposal,
      options,
    );
    committedConflict = "conflict" in result;
    await client.query("COMMIT");
    if ("conflict" in result) throw new AppointmentRequestAvailabilityError();
    return { ...result, decision: "accepted" as const };
  } catch (error) {
    if (!committedConflict) await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function loadPublicReceiptAppointment(
  client: PoolClient,
  table: ReturnType<typeof tableFactory>,
  appointmentId: number,
  locationId: number,
) {
  const result = await client.query<{
    status: AppointmentStatus;
    start_time: Date;
    timezone: string;
    reschedule_revision: number;
    services: Array<{
      serviceId: number | null;
      professionalId: number;
      name: string;
      professionalName: string;
      startTime: string;
      durationMinutes: number;
      priceCents: number;
      executionStage: number;
    }>;
  }>(`
    SELECT appointment.status, appointment.start_time AT TIME ZONE 'UTC' AS start_time, location.timezone,
      appointment.reschedule_revision,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'serviceId', segment.service_id,
          'professionalId', segment.barber_id,
          'name', segment.service_name_snapshot,
          'professionalName', professional.name,
          'startTime', segment.start_time AT TIME ZONE 'UTC',
          'durationMinutes', segment.duration_minutes,
          'priceCents', segment.service_price_cents_snapshot,
          'executionStage', COALESCE(segment.execution_stage, segment.position)
        ) ORDER BY segment.position)
        FROM ${table("appointment_service_segments")} segment
        JOIN ${table("barbers")} professional ON professional.id = segment.barber_id
        WHERE segment.appointment_id = appointment.id
      ), jsonb_build_array(jsonb_build_object(
        'serviceId', appointment.service_id,
        'professionalId', appointment.barber_id,
        'name', COALESCE(appointment.service_name_snapshot, service.name, 'Serviço'),
        'professionalName', professional.name,
        'startTime', appointment.start_time AT TIME ZONE 'UTC',
        'durationMinutes', appointment.duration_minutes,
        'priceCents', COALESCE(appointment.service_price_cents_snapshot, service.price, 0),
        'executionStage', 0
      ))) AS services
    FROM ${table("appointments")} appointment
    JOIN ${table("locations")} location ON location.id = appointment.location_id
    JOIN ${table("barbers")} professional ON professional.id = appointment.barber_id
    LEFT JOIN ${table("services")} service ON service.id = appointment.service_id
    WHERE appointment.id = $1 AND appointment.location_id = $2
  `, [appointmentId, locationId]);
  const appointment = result.rows[0];
  if (!appointment || !appointmentStatuses.includes(appointment.status)) return null;
  return appointment;
}

async function loadPublicProposalAppointment(
  client: PoolClient,
  table: ReturnType<typeof tableFactory>,
  request: RequestRow,
  proposal: ProposalRow,
  original: SegmentRow[],
): Promise<PublicProposalAppointment<Date> | null> {
  if (request.status !== "approved" || request.appointment_id === null) return null;
  const appointment = await loadPublicReceiptAppointment(client, table, request.appointment_id, request.location_id);
  if (!appointment) return null;
  const detailsChanged = appointment.services.length !== original.length
    || appointment.services.some((segment, index) => {
      const previous = original[index];
      return segment.serviceId !== previous.service_id
        || segment.professionalId !== (proposal.segment_barber_ids?.[index] ?? previous.barber_id)
        || segment.name !== previous.service_name_snapshot
        || segment.durationMinutes !== previous.duration_minutes
        || segment.executionStage !== (request.partial_overlap ? 0 : proposal.segment_start_offsets ? previous.position : previous.execution_stage ?? previous.position);
    });
  return {
    status: appointment.status,
    startTime: new Date(appointment.start_time),
    timeZone: appointment.timezone,
    scheduleChanged: appointment.reschedule_revision > 0
      || new Date(appointment.start_time).getTime() !== new Date(proposal.proposed_start_time).getTime(),
    detailsChanged,
    services: appointment.services.map((segment) => ({
      name: segment.name,
      professionalName: segment.professionalName,
      startTime: new Date(segment.startTime),
      durationMinutes: segment.durationMinutes,
      priceCents: segment.priceCents,
      executionStage: segment.executionStage,
    })),
  };
}

async function closePendingRequest(
  client: PoolClient, table: ReturnType<typeof tableFactory>, request: RequestRow,
  status: "withdrawn" | "expired", actor: AppointmentRequestActor, now: Date,
) {
  const proposal = await loadActiveProposal(client, request.id, table, true);
  if (proposal) {
    await client.query(`UPDATE ${table("appointment_request_proposals")}
      SET status=$2, responded_at=$3 WHERE id=$1 AND status='active'`,
    [proposal.id, status === "expired" ? "expired" : "replaced", utcTimestamp(now)]);
  }
  await releaseRequestOccupancy(client, table, request.id);
  const updated = await client.query<RequestRow>(`
    UPDATE ${table("appointment_requests")} SET status=$2,revision=revision+1,
      decided_at=GREATEST($3::timestamp,created_at),updated_at=GREATEST($3::timestamp,created_at)
    WHERE id=$1 RETURNING *`, [request.id, status, utcTimestamp(now)]);
  await cancelPendingRequestRemindersWithClient(client, request.id, now);
  await client.query(`UPDATE ${table("admin_notifications")} SET email_delivery_enabled=false
    WHERE appointment_request_id=$1 AND notification_type='new_request' AND email_delivery_enabled`,[request.id]);
  const eventType = status === "withdrawn" ? "request_withdrawn" : "request_expired";
  await insertHistory(client, table, {
    requestId: request.id, proposalId: proposal?.id, eventType, actor,
    fromStatus: request.status, toStatus: status,
  });
  await insertAudit(client, table, request, actor, `appointment_request.${status}`,
    status === "withdrawn" ? "Cliente desistiu do pedido de marcação." : "Reserva temporária expirada.",
    {previousStatus:request.status,newStatus:status,proposalId:proposal?.id ?? null});
  return updated.rows[0];
}

/** The receipt is rechecked after locking the request so rotation/revocation
 * cannot authorize a stale action. The token is never included in the audit. */
export async function withdrawAppointmentRequestWithPool(
  pool: Pool, token: string, revision: number, options: AppointmentRequestEngineOptions = {},
) {
  if (!appointmentReceiptTokenPattern.test(token)) return null;
  const table = tableFactory();
  const client = await pool.connect();
  const digest = digestAppointmentReceipt(token);
  try {
    await client.query("BEGIN");
    const {rows:[subject]} = await client.query<{request_id:number;location_id:number}>(`
      SELECT request_id,location_id FROM ${table("beauty_appointment_receipts")}
      WHERE token_digest=$1 AND request_id IS NOT NULL AND revoked_at IS NULL AND expires_at>now()
    `,[digest]);
    if (!subject) return null;
    const request = await loadRequest(client, subject.request_id, table, true);
    if (!request || request.location_id !== subject.location_id) return null;
    const valid = await client.query(`SELECT 1 FROM ${table("beauty_appointment_receipts")}
      WHERE token_digest=$1 AND request_id=$2 AND location_id=$3 AND revoked_at IS NULL AND expires_at>now() FOR SHARE`,
      [digest,request.id,request.location_id]);
    if (!valid.rowCount) return null;
    if (request.status === "withdrawn") {
      await client.query("COMMIT");
      return { status:"withdrawn" as const, reused:true };
    }
    const now = options.now?.() ?? new Date();
    if (!["pending","proposed"].includes(request.status) || request.revision !== revision
      || (request.hold_expires_at && new Date(request.hold_expires_at) <= now)) {
      throw new AppointmentRequestError(409,"APPOINTMENT_REQUEST_REVISION_STALE","Este pedido já mudou de estado. Consulte a versão atual.");
    }
    await closePendingRequest(client,table,request,"withdrawn",{actorType:"client"},now);
    await client.query("COMMIT");
    return { status:"withdrawn" as const, reused:false };
  } finally {
    await client.query("ROLLBACK").catch(()=>undefined);
    client.release();
  }
}

export async function expireDueAppointmentRequestReservationsWithPool(
  pool: Pool, options: AppointmentRequestEngineOptions = {}, limit = 50,
) {
  const table = tableFactory();
  const client = await pool.connect();
  let total = 0;
  try {
    const now = options.now?.() ?? new Date();
    while (total < limit) {
      await client.query("BEGIN");
      const {rows:[request]} = await client.query<RequestRow>(`
        SELECT * FROM ${table("appointment_requests")}
        WHERE status IN ('pending','proposed') AND hold_expires_at<=$1
        ORDER BY hold_expires_at,id FOR UPDATE SKIP LOCKED LIMIT 1
      `,[now]);
      if (!request) { await client.query("COMMIT"); break; }
      await closePendingRequest(client,table,request,"expired",{actorType:"system"},now);
      await client.query("COMMIT");
      total++;
    }
    return total;
  } finally {
    await client.query("ROLLBACK").catch(()=>undefined);
    client.release();
  }
}

export async function inspectAppointmentReceiptWithPool(
  pool: Pool, token: string,
): Promise<PublicAppointmentReceipt | null> {
  if (!appointmentReceiptTokenPattern.test(token)) return null;
  const table = tableFactory();
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const relation = await client.query<{ present: boolean }>(
      "SELECT to_regclass($1) IS NOT NULL AS present", [table("beauty_appointment_receipts")],
    );
    if (!relation.rows[0].present) return null;
    const digest = digestAppointmentReceipt(token);
    const issued = await client.query<{
      request_id: number | null; appointment_id: number | null; location_id: number;
      name: string; address: string; timezone: string; public_reference: string;
    }>(`
      SELECT receipt.request_id, receipt.appointment_id, receipt.location_id, receipt.public_reference,
        location.name, location.address, location.timezone
      FROM ${table("beauty_appointment_receipts")} receipt
      JOIN ${table("locations")} location ON location.id = receipt.location_id
      WHERE receipt.token_digest = $1 AND receipt.revoked_at IS NULL AND receipt.expires_at > now()
    `, [digest]);
    const row = issued.rows[0];
    if (!row) return null;
    const request = row.request_id === null ? null : await loadRequest(client, row.request_id, table);
    if (row.request_id !== null && request?.location_id !== row.location_id) return null;
    const scope = {
      reference: row.public_reference,
      location: { name: row.name, address: row.address, timeZone: row.timezone },
    };
    const appointmentId = request?.appointment_id ?? row.appointment_id;
    if (appointmentId !== null) {
      const appointment = await loadPublicReceiptAppointment(client, table, appointmentId, row.location_id);
      if (!appointment) return null;
      return {
        ...scope, status: appointment.status, startTime: new Date(appointment.start_time).toISOString(),
        proposalExpiresAt: null,
        services: appointment.services.map((segment) => ({
          name: segment.name, professionalName: segment.professionalName,
          startTime: segment.startTime, durationMinutes: segment.durationMinutes,
          priceCents: segment.priceCents, executionStage: segment.executionStage,
        })),
      };
    }
    if (!request || request.status === "approved") return null;
    const segments = await loadSegments(client, request.id, table);
    const active = request.status === "proposed" ? await loadActiveProposal(client, request.id, table) : null;
    const proposal = active?.revision === request.revision && active.expires_at > new Date() ? active : null;
    const schedule = proposal ? formatProposalServices(segments, request.requested_start_time, proposal, request.partial_overlap)
      : segments.map((segment) => ({
        name: segment.service_name_snapshot, professionalName: segment.barber_name ?? null,
        startTime: new Date(segment.start_time), durationMinutes: segment.duration_minutes,
        priceCents: segment.service_price_cents_snapshot, executionStage: segment.execution_stage ?? segment.position,
      }));
    return {
      ...scope, status: request.status === "withdrawn" || request.status === "expired" || request.status === "refused" ? request.status
        : request.hold_expires_at && new Date(request.hold_expires_at) <= new Date() ? "expired"
        : proposal ? "proposed" : "pending",
      requestRevision: request.revision, holdExpiresAt: request.hold_expires_at ? new Date(request.hold_expires_at).toISOString() : null,
      startTime: new Date(proposal?.proposed_start_time ?? request.requested_start_time).toISOString(),
      services: schedule.map(({ name, professionalName, startTime, durationMinutes, priceCents, executionStage }) => ({
        name, professionalName, startTime: startTime.toISOString(), durationMinutes, priceCents, executionStage,
      })),
      proposalExpiresAt: proposal ? new Date(proposal.expires_at).toISOString() : null,
    };
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

export async function inspectAppointmentRequestProposalWithPool(
  databasePool: Pool,
  token: string,
  options: AppointmentRequestEngineOptions = {},
): Promise<PublicAppointmentRequestProposal<Date>> {
  const table = tableFactory();
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const proposalResult = await client.query<ProposalRow>(`
      SELECT * FROM ${table("appointment_request_proposals")}
      WHERE response_token_hash = $1
    `, [sha256(token)]);
    const proposal = proposalResult.rows[0];
    if (!proposal) throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_PROPOSAL_NOT_FOUND", "A proposta não existe ou o link é inválido.");
    const request = await loadRequest(client, proposal.request_id, table);
    if (!request) throw new AppointmentRequestError(404, "APPOINTMENT_REQUEST_NOT_FOUND", "Pedido não encontrado.");
    const rows = await loadSegments(client, request.id, table);
    await assertRequestFeature(client, request.location_id, rows.length, options, table, false);
    if (proposal.status === "accepted") {
      const appointment = await loadPublicProposalAppointment(client, table, request, proposal, rows);
      await client.query("COMMIT");
      return { status: "accepted", appointment };
    }
    const location = await client.query<{ timezone: string }>(
      `SELECT timezone FROM ${table("locations")} WHERE id = $1`, [request.location_id],
    );
    await client.query("COMMIT");
    const status = proposal.status === "active" && proposal.expires_at <= (options.now?.() ?? new Date())
      ? "expired" : proposal.status;
    return {
      status,
      requestStatus: request.status,
      canRespond: status === "active" && request.status === "proposed" && request.revision === proposal.revision,
      proposedStartTime: new Date(proposal.proposed_start_time),
      expiresAt: new Date(proposal.expires_at),
      timeZone: location.rows[0]?.timezone,
      services: formatProposalServices(rows, request.requested_start_time, proposal, request.partial_overlap),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
