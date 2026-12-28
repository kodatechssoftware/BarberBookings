import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, buildUrl } from "@/lib/client-api-contract";
import type { CreateAppointmentRequest } from "@shared/routes";
import { apiFetch } from "@/lib/api";
import { locationHeaders, useActiveLocationId } from "@/lib/location-context";
import type { AppointmentCommunicationFailure } from "@shared/appointment-communications";

export type AppointmentStatus = "booked" | "completed" | "cancelled" | "late_cancelled" | "no_show";
export type AppointmentPaymentMethod = "pending" | "cash" | "card" | "voucher" | "gift";

export type AppointmentExtraSnapshot = {
  extraDefinitionId: number;
  nameSnapshot: string;
  amountCentsSnapshot: number;
  quantity: number;
  financialRuleSnapshot?: "follow_compensation" | "barber" | "establishment";
  position: number;
};

export type AppointmentInternalCostSnapshot = {
  id: number;
  internalCostDefinitionId: number;
  nameSnapshot: string;
  unitCostCentsSnapshot: number;
  unitLabelSnapshot: string;
  quantity: number;
  position: number;
};

export type AppointmentRecord = {
  editRevision: number;
  id: number;
  locationId: number;
  barberId: number;
  serviceId: number | null;
  startTime: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string;
  durationMinutes: number;
  bufferBeforeMinutesSnapshot: number;
  bufferAfterMinutesSnapshot: number;
  serviceNameSnapshot: string | null;
  servicePriceCentsSnapshot: number | null;
  manualOutsideHours: boolean;
  extras?: AppointmentExtraSnapshot[];
  internalCosts?: AppointmentInternalCostSnapshot[];
  availabilityWindows?: Array<{ startTime: string; endTime: string }>;
  status: AppointmentStatus;
  paymentMethod: AppointmentPaymentMethod;
  cancelToken: string;
  cancelledAt: string | null;
  depositRequired: boolean;
  depositReason: string | null;
  rescheduleRevision: number;
  notificationRevision: number;
  whatsappOptIn: boolean;
  whatsappOptInAt: string | null;
  seriesId: string | null;
  seriesOccurrenceIndex: number | null;
  notificationEventId?: number;
  createdAt: string | null;
  notificationChannel?: "email" | "none";
  notificationSent?: boolean;
  canManage?: boolean;
  serviceSegments?: AppointmentServiceSegmentSnapshot[];
  communicationFailures?: AppointmentCommunicationFailure[];
};

export type AppointmentServiceSegmentSnapshot = {
  id: number;
  appointmentId: number;
  position: number;
  executionStage: number;
  serviceId: number;
  barberId: number;
  startTime: string;
  durationMinutes: number;
  bufferBeforeMinutesSnapshot: number;
  bufferAfterMinutesSnapshot: number;
  serviceNameSnapshot: string;
  servicePriceCentsSnapshot: number;
  barberName?: string;
};

export type PublicAppointment = {
  id: number;
  barberId: number;
  serviceId: number | null;
  startTime: string;
  duration: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  availabilityWindows?: Array<{ startTime: string; endTime: string }>;
};

export type AppointmentByToken = {
  editRevision: number;
  id: number;
  locationId: number;
  locationName: string;
  locationAddress: string;
  locationTimeZone: string;
  barberId: number;
  serviceId: number | null;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  startTime: string;
  status: AppointmentStatus;
  customerName: string;
  depositRequired: boolean;
  depositReason: string | null;
  cancellationPolicyHours: number;
  isLateCancellation: boolean;
  barberName: string;
  serviceName: string;
  duration: number;
  price: number;
  extras: Array<Pick<AppointmentExtraSnapshot, "nameSnapshot" | "amountCentsSnapshot" | "quantity" | "position">>;
  totalPrice: number;
  manualOutsideHours: boolean;
  rescheduleRevision: number;
  requiresAssistedReschedule?: boolean;
  supportsMultiServiceReschedule?: boolean;
  serviceSegments?: AppointmentServiceSegmentSnapshot[];
};

export type MultiServiceRescheduleAvailability = {
  partialOverlap?: boolean;
  date: string;
  timeZone: string;
  starts: string[];
  segmentStarts?: string[][];
  durationMinutes: number;
  totalPriceCents: number;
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

export type CancelAppointmentResponse = {
  message: string;
  status?: AppointmentStatus;
  lateCancellation?: boolean;
  policyHours?: number;
  alreadyCancelled?: boolean;
  notificationChannel?: "email" | "none";
  notificationSent?: boolean;
};

type AppointmentQueryParams = {
  barberId?: string;
  date?: string;
  startDate?: string;
  endDate?: string;
  enabled?: boolean;
  refetchInterval?: number | false;
  scope?: "team" | "busy";
  locationId?: number;
  cacheVersion?: number;
  appointmentId?: number;
  attentionOnly?: boolean;
};

const PUBLIC_APPOINTMENTS_PATH = "/api/appointments/public";

function appendAppointmentQuery(path: string, params?: AppointmentQueryParams) {
  if (!params?.barberId && !params?.date && !params?.startDate && !params?.endDate && !params?.scope && !params?.appointmentId && !params?.attentionOnly) return path;

  const queryParams = new URLSearchParams();
  if (params.barberId) queryParams.append("barberId", params.barberId);
  if (params.date) queryParams.append("date", params.date);
  if (params.startDate) queryParams.append("startDate", params.startDate);
  if (params.endDate) queryParams.append("endDate", params.endDate);
  if (params.scope) queryParams.append("scope", params.scope);
  if (params.appointmentId) queryParams.append("appointmentId", String(params.appointmentId));
  if (params.attentionOnly) queryParams.append("attentionOnly", "true");
  return `${path}?${queryParams.toString()}`;
}

export function useAppointments(params?: AppointmentQueryParams) {
  const activeLocationId = useActiveLocationId();
  const locationId = params?.locationId ?? activeLocationId;
  return useQuery<AppointmentRecord[]>({
    queryKey: [api.appointments.list.path, { locationId, barberId: params?.barberId, date: params?.date, startDate: params?.startDate, endDate: params?.endDate, scope: params?.scope, cacheVersion: params?.cacheVersion, appointmentId: params?.appointmentId, attentionOnly: params?.attentionOnly }],
    enabled: params?.enabled ?? true,
    refetchInterval: params?.refetchInterval,
    refetchIntervalInBackground: false,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const url = appendAppointmentQuery(api.appointments.list.path, params);
      const res = await apiFetch(url, { headers: locationHeaders(locationId), signal });
      if (!res.ok) throw new Error("Failed to fetch appointments");
      return await res.json() as AppointmentRecord[];
    },
  });
}

export function usePublicAppointments(params?: AppointmentQueryParams) {
  const activeLocationId = useActiveLocationId();
  const locationId = params?.locationId ?? activeLocationId;
  return useQuery<PublicAppointment[]>({
    queryKey: [PUBLIC_APPOINTMENTS_PATH, {
      locationId,
      barberId: params?.barberId,
      date: params?.date,
      startDate: params?.startDate,
      endDate: params?.endDate,
      scope: params?.scope,
    }],
    enabled: params?.enabled ?? true,
    refetchInterval: params?.refetchInterval,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const url = appendAppointmentQuery(PUBLIC_APPOINTMENTS_PATH, params);
      const res = await apiFetch(url, { headers: locationHeaders(locationId), signal });
      if (!res.ok) throw new Error("Failed to fetch public appointments");
      return await res.json() as PublicAppointment[];
    },
  });
}

export function useCreateAppointment(options?: { locationId?: number }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: CreateAppointmentRequest) => {
      const res = await apiFetch(api.appointments.create.path, {
        method: api.appointments.create.method,
        headers: {
          "Content-Type": "application/json",
          ...(options?.locationId === undefined ? {} : locationHeaders(options.locationId)),
        },
        body: JSON.stringify(data),
      });

      if (!res.ok) {
        const err = await res.json();
        if (res.status === 409) {
          throw Object.assign(new Error(err.message || "Este horário já está reservado."), { status: 409 });
        }
        throw new Error(err.message || "Falha ao criar marcação");
      }

      return await res.json() as AppointmentRecord;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.appointments.list.path] });
      queryClient.invalidateQueries({ queryKey: [PUBLIC_APPOINTMENTS_PATH] });
    },
  });
}

export function useUpdateAppointmentStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      status,
      expectedEditRevision,
      expectedStatus,
      paymentMethod,
    }: {
      id: number;
      status: AppointmentStatus;
      expectedEditRevision: number;
      expectedStatus?: AppointmentStatus;
      paymentMethod?: AppointmentPaymentMethod;
    }) => {
      const url = buildUrl(api.appointments.updateStatus.path, { id });
      const res = await apiFetch(url, {
        method: api.appointments.updateStatus.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, expectedStatus, expectedEditRevision, paymentMethod }),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => null);
        throw new Error(error?.message || "Falha ao atualizar o estado da marcação.");
      }
      return await res.json() as AppointmentRecord;
    },
    onSuccess: (updatedAppointment) => {
      queryClient.setQueriesData<AppointmentRecord[]>(
        { queryKey: [api.appointments.list.path] },
        (current) => current?.map((appointment) => appointment.id === updatedAppointment.id
          ? {
              ...appointment,
              ...updatedAppointment,
              extras: updatedAppointment.extras ?? appointment.extras,
              internalCosts: updatedAppointment.internalCosts ?? appointment.internalCosts,
            }
          : appointment),
      );
      // Keep the UI responsive after the PATCH succeeds. The cache already has
      // the returned status; the authoritative refresh can finish in background.
      void queryClient.invalidateQueries({ queryKey: [api.appointments.list.path] });
    },
  });
}

export function useCompleteAppointment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      expectedRevision, expectedEditRevision,
      paymentMethod,
      extras,
      internalCosts,
    }: {
      id: number;
      expectedRevision: number; expectedEditRevision: number;
      paymentMethod: Exclude<AppointmentPaymentMethod, "pending">;
      extras: Array<{ extraId: number; amountCents?: number; quantity?: number }>;
      internalCosts?: Array<{ internalCostId: number; unitCostCents?: number; quantity?: number }>;
    }) => {
      const response = await apiFetch(`/api/appointments/${id}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRevision, expectedEditRevision,
          paymentMethod,
          extras,
          ...(internalCosts === undefined ? {} : { internalCosts }),
        }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.message || "Não foi possível concluir a marcação.");
      }
      return response.json() as Promise<AppointmentRecord>;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [api.appointments.list.path] });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
    },
  });
}

export function useAppointmentByToken(token?: string) {
  return useQuery<AppointmentByToken | null>({
    queryKey: ["/api/appointments/token", token],
    enabled: !!token,
    queryFn: async () => {
      const res = await apiFetch(`/api/appointments/token/${token}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("Falha ao carregar marcação");
      return await res.json() as AppointmentByToken;
    },
  });
}

export function useMultiServiceRescheduleAvailability({
  token,
  date,
  expectedRevision,
  enabled,
}: {
  token?: string;
  date?: string;
  expectedRevision?: number;
  enabled: boolean;
}) {
  return useQuery<MultiServiceRescheduleAvailability>({
    queryKey: ["/api/appointments/reschedule/availability", token, date, expectedRevision],
    enabled: enabled && Boolean(token && date && expectedRevision !== undefined),
    queryFn: async ({ signal }) => {
      const response = await apiFetch(`/api/appointments/reschedule/${token}/availability`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, expectedRevision }),
        signal,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.message || "Não foi possível consultar a disponibilidade conjunta.");
      }
      return response.json() as Promise<MultiServiceRescheduleAvailability>;
    },
  });
}

export function useAdminMultiServiceRescheduleAvailability({
  appointmentId,
  locationId,
  date,
  expectedRevision,
  enabled,
}: {
  appointmentId: number;
  locationId?: number;
  date?: string;
  expectedRevision?: number;
  enabled: boolean;
}) {
  return useQuery<MultiServiceRescheduleAvailability>({
    queryKey: ["/api/appointments/reschedule-availability", appointmentId, date, expectedRevision, { locationId }],
    enabled: enabled && Boolean(locationId && date && expectedRevision !== undefined),
    queryFn: async ({ signal }) => {
      const response = await apiFetch(`/api/appointments/${appointmentId}/reschedule-availability`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...locationHeaders(locationId) },
        body: JSON.stringify({ date, expectedRevision }),
        signal,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.message || "Não foi possível consultar a disponibilidade conjunta.");
      }
      return response.json() as Promise<MultiServiceRescheduleAvailability>;
    },
  });
}

export function useRescheduleAppointment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      token,
      startTime,
      expectedRevision, expectedEditRevision,
      segmentStarts,
    }: {
      token: string;
      startTime: Date;
      expectedRevision?: number; expectedEditRevision: number;
      segmentStarts?: string[];
    }) => {
      const res = await apiFetch(`/api/appointments/reschedule/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ startTime, expectedRevision, expectedEditRevision, segmentStarts }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Falha ao reagendar marcação");
      }
      return await res.json() as AppointmentRecord;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.appointments.list.path] });
      queryClient.invalidateQueries({ queryKey: [PUBLIC_APPOINTMENTS_PATH] });
    },
  });
}

export function useCancelAppointment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ token, expectedEditRevision }: { token: string; expectedEditRevision: number }) => {
      const url = `/api/appointments/cancel/${token}`;
      const res = await apiFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedEditRevision }) });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Falha ao cancelar marcação");
      }
      return await res.json() as CancelAppointmentResponse;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.appointments.list.path] });
      queryClient.invalidateQueries({ queryKey: [PUBLIC_APPOINTMENTS_PATH] });
      queryClient.invalidateQueries({ queryKey: ["/api/appointments/token"] });
    },
  });
}
