import { PublicBookingLoading } from "@/components/PublicBookingLoading";
import { groupServicesForDisplay } from "@/lib/service-groups";
import { saveReceiptOnDevice } from "@/lib/appointment-receipt-session";
import { BookingPolicies } from "@/components/BookingPolicies";
import { useRuntimeConfig } from "@/hooks/use-runtime-config";
import { normalizePublicBookingLocationSlug } from "@/lib/public-booking-link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatServiceScheduleClock } from "@shared/appointment-service-schedule";
import { format, startOfToday } from "date-fns";
import { pt } from "date-fns/locale";
import {
  AlertCircle,
  CalendarDays,
  Check,
  ChevronLeft,
  Clock,
  Loader2,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  UserRound,
} from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button-custom";
import { Calendar, InternationalPhoneInput } from "@/components/BookingFields";
import { Card, CardContent } from "@/components/ui/card";
import { useBusinessBranding } from "@/business/use-business-branding";
import { BookingActions } from "@/components/BookingActions";
import { channelChoice } from "@shared/booking-choice";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLocations } from "@/hooks/use-locations";
import { useServices } from "@/hooks/use-services";
import { useBarbers } from "@/hooks/use-barbers";
import { usePublicBookingWindow } from "@/hooks/use-public-booking-window";
import { useToast } from "@/hooks/use-toast";
import { apiFetch } from "@/lib/api";
import { appointmentReceiptHref, appointmentReceiptPath, type AppointmentReceiptLink } from "@shared/appointment-receipts";
import { apiRequest } from "@/lib/queryClient";
import { getActiveLocationId, locationHeaders, setActiveLocationId } from "@/lib/location-context";
import { canBarberPerformService } from "@/lib/availability";
import { cn } from "@/lib/utils";
import { ServiceDuration, formatServiceDuration } from "@/components/ServiceDuration";
import { DEFAULT_PHONE_COUNTRY, isValidPhoneForCountry, toStoredPhone, type PhoneCountryCode } from "@shared/phone-countries";
import { useBeautyV2Features, type BeautyV2PublicFeatures } from "@/hooks/use-beauty-v2";
import {
  APPOINTMENT_REQUEST_PUBLIC_COPY as requestCopy,
  requestReviewText,
} from "@shared/business/copy/appointment-request.pt";

import { SeparatedServiceTimes, selectedSeparatedServiceStarts } from "@/components/SeparatedServiceTimes";
import { AppointmentServiceSchedule } from "@/components/AppointmentServiceSchedule";

type Selection = { serviceId: number; barberId: number | null };
type ExecutionMode = "sequential" | "parallel" | "separated";
type AvailabilityMode = ExecutionMode | "partial";
type AvailabilityPreview = {
  date: string;
  timeZone: string;
  starts: string[];
  executionMode: AvailabilityMode;
  partialEligible?: boolean;
  partialOverlap?: boolean;
  parallelEligible: boolean;
  separatedEligible?: boolean;
  segmentStarts?: string[][];
  sequentialDurationMinutes: number;
  parallelDurationMinutes: number | null;
  durationMinutes: number;
  totalPriceCents: number;
  flexiblePlans?: FlexiblePlan[];
  searchLimited?: boolean;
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

type FlexiblePlan = Pick<AvailabilityPreview,"segments"|"durationMinutes"|"totalPriceCents"> & {startTime:string;segmentStarts:string[]};
function flexiblePlanKey(plan:FlexiblePlan){
  return [plan.startTime,...plan.segmentStarts,...plan.segments.map(segment=>segment.barberId)].join("|");
}

function money(cents: number) {
  return new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(cents / 100);
}

function publicSubmissionError(error: unknown) {
  const candidate = error as { code?: unknown; message?: unknown } | null;
  if (!candidate || typeof candidate.code !== "string") return requestCopy.submitErrorDescription;
  const publicMessages: Record<string, string> = {
    APPOINTMENT_REQUEST_RATE_LIMITED: requestCopy.submitErrors.rateLimited,
    APPOINTMENT_REQUEST_TIME_INVALID: requestCopy.submitErrors.invalidTime,
    APPOINTMENT_REQUEST_TIME_UNAVAILABLE: requestCopy.submitErrors.unavailableTime,
    APPOINTMENT_REQUEST_RESERVATION_LIMIT: "Já existe um pedido em análise para este contacto ou o limite de pedidos temporários foi atingido. Consulte o pedido anterior ou tente mais tarde.",
    APPOINTMENT_REQUEST_RESERVATION_EXPIRED: "O prazo da reserva terminou. Escolha um novo horário.",
    APPOINTMENT_REQUEST_RESERVATION_UNAVAILABLE: "A consulta segura está temporariamente indisponível. Tente novamente mais tarde.",
    MULTI_SERVICE_APPOINTMENT_CONFLICT: requestCopy.submitErrors.conflict,
    MULTI_SERVICE_SCOPE_INVALID: requestCopy.submitErrors.unavailableSelection,
    MULTI_SERVICE_APPOINTMENTS_DISABLED: requestCopy.submitErrors.featureUnavailable,
    MULTI_SERVICE_PARALLEL_COMPATIBILITY_INVALID: requestCopy.submitErrors.parallelUnavailable,
    MULTI_SERVICE_PARALLEL_BARBER_CONFLICT: requestCopy.submitErrors.parallelUnavailable,
  };
  return publicMessages[candidate.code] ?? requestCopy.submitErrorDescription;
}

function StepHeading({
  number,
  title,
  description,
  icon,
}: {
  number: number;
  title: string;
  description: string;
  icon: ReactNode;
}) {
  return <div className="flex items-start gap-3">
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground shadow-sm">
      {number}
    </span>
    <div className="min-w-0">
      <h2 className="flex items-center gap-2 text-lg font-bold leading-tight text-foreground sm:text-xl">
        <span className="text-primary" aria-hidden="true">{icon}</span>
        {title}
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>
    </div>
  </div>;
}

function PanelMessage({
  icon,
  title,
  description,
  tone = "neutral",
}: {
  icon: ReactNode;
  title: string;
  description: string;
  tone?: "neutral" | "error";
}) {
  return <div
    className={cn(
      "flex min-h-32 flex-col items-center justify-center rounded-2xl border px-5 py-6 text-center",
      tone === "error"
        ? "border-destructive/30 bg-destructive/5"
        : "border-dashed border-border bg-secondary/35",
    )}
    role={tone === "error" ? "alert" : "status"}
  >
    <span className={cn("mb-2", tone === "error" ? "text-destructive" : "text-primary")} aria-hidden="true">{icon}</span>
    <p className="font-semibold text-foreground">{title}</p>
    <p className="mt-1 max-w-md text-sm leading-relaxed text-muted-foreground">{description}</p>
  </div>;
}

export default function BeautyV2Booking({ features }: { features: BeautyV2PublicFeatures }) {
  const shopBranding = useBusinessBranding();
  const { toast } = useToast();
  const preferredProfessionalId = useMemo(() => {
    const value = new URLSearchParams(window.location.search).get("barberId");
    const parsed = value ? Number(value) : NaN;
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, []);
  const [locationId, setLocationId] = useState<number | null>(() => new URLSearchParams(window.location.search).has("location") ? null : getActiveLocationId());
  const requestedLocationSlug = useMemo(() => normalizePublicBookingLocationSlug(new URLSearchParams(window.location.search).get("location")), []);
  const appliedLocationLink = useRef(false);
  const { data: runtimeConfig } = useRuntimeConfig();
  const [lostSlot, setLostSlot] = useState<string | null>(null);
  const [selections, setSelections] = useState<Selection[]>([]);
  const linkedServiceApplied = useRef(false);
  const linkedServiceId = useMemo(() => Number(new URLSearchParams(window.location.search).get("serviceId")), []);
  const [date, setDate] = useState<Date | undefined>(startOfToday());
  const [startTime, setStartTime] = useState<string | null>(null);
  const [flexibleKey,setFlexibleKey]=useState<string|null>(null);
  const [segmentStarts, setSegmentStarts] = useState<string[]>([]);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("sequential");
  const [parallelOption, setParallelOption] = useState<{
    contextKey: string;
    sequentialDurationMinutes: number;
    parallelDurationMinutes: number;
  } | null>(null);
  const [separatedContext, setSeparatedContext] = useState<string | null>(null);
  const [partialContext, setPartialContext] = useState<string | null>(null);
  const [staggeredStarts, setStaggeredStarts] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneCountry, setPhoneCountry] = useState<PhoneCountryCode>(DEFAULT_PHONE_COUNTRY.code);
  const [contactValidation, setContactValidation] = useState(false);
  const contactErrors = {
    name: !name.trim() ? "Indique o seu nome." : "",
    email: email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? "Indique um email válido ou deixe o campo em branco." : "",
    phone: !isValidPhoneForCountry(phone, phoneCountry) ? "Indique um número de telemóvel válido." : "",
  };
  const [submitting, setSubmitting] = useState(false);
  type PendingRequest = {locationId: number; body: Record<string, unknown>};
  const pendingRequestKey = "beauty:pending-appointment-request";
  const [pendingRequest, setPendingRequest] = useState<PendingRequest | null>(() => {
    try {
      const attempt = JSON.parse(sessionStorage.getItem(pendingRequestKey) ?? "null") as PendingRequest | null;
      return attempt && Number.isInteger(attempt.locationId) && attempt.locationId > 0 && typeof attempt.body?.idempotencyKey === "string" ? attempt : null;
    } catch { return null; }
  });
  function rememberPending(attempt: PendingRequest | null) {
    setPendingRequest(attempt);
    try {
      if (attempt) sessionStorage.setItem(pendingRequestKey, JSON.stringify(attempt));
      else sessionStorage.removeItem(pendingRequestKey);
    } catch { /* storage unavailable */ }
  }
  const [submitted, setSubmitted] = useState<{ receipt?: AppointmentReceiptLink; reference: string; status: string; holdExpiresAt?: string | null;
    location?: { name: string; address: string; timezone: string }; services: import("@shared/appointment-service-schedule").AppointmentServiceScheduleEntry[] } | null>(null);
  const [receiptSaved, setReceiptSaved] = useState(false);
  const [receiptSaveError, setReceiptSaveError] = useState("");
  const idempotencyKey = useRef(crypto.randomUUID());
  const { data: locations = [], isLoading: loadingLocations, isError: locationsError } = useLocations({ purpose: "booking" });
  const activeLocation = locations.find((location) => location.id === locationId);
  const { data: locationFeatures } = useBeautyV2Features({ enabled: Boolean(activeLocation), locationId });
  const effectiveFeatures = locationFeatures ?? features;

  useLayoutEffect(() => {
    if (loadingLocations || locationsError) return;
    if (locations.length && !appliedLocationLink.current) {
      appliedLocationLink.current = true;
      const linked = locations.find((location) => location.slug === requestedLocationSlug);
      if (linked) { setLocationId(linked.id); setActiveLocationId(linked.id); return; }
    }
    const next = locations.length === 1 ? locations[0].id
      : locations.some((location) => location.id === locationId) ? locationId : null;
    if (next === locationId) return;
    setLocationId(next);
    setActiveLocationId(next);
    setSelections([]);
  }, [loadingLocations, locationsError, locationId, locations, requestedLocationSlug]);

  const { data: services = [], isLoading: loadingServices } = useServices({ enabled: Boolean(activeLocation), locationId: locationId ?? undefined });
  const { data: barbers = [], isLoading: loadingBarbers } = useBarbers({ enabled: Boolean(activeLocation), locationId: locationId ?? undefined });
  const { data: bookingWindow } = usePublicBookingWindow();
  const visibleServices = services.filter((service) => service.isVisible);
  const visibleBarbers = barbers.filter((barber) => barber.isVisible);
  const completeSelections = selections.filter((selection): selection is { serviceId: number; barberId: number } => selection.barberId !== null);
  const dateKey = date ? format(date, "yyyy-MM-dd") : null;
  const selectionKey = completeSelections.map((item) => `${item.serviceId}:${item.barberId}`).join(",");
  const executionContextKey = `${locationId ?? "none"}:${selections
    .map((item) => `${item.serviceId}:${item.barberId ?? "pending"}`)
    .join(",")}`;
  const partialAvailable = partialContext === executionContextKey;
  const sameStartAvailable = parallelOption?.contextKey === executionContextKey;
  const requestedExecutionMode: AvailabilityMode = executionMode === "parallel"
    && (sameStartAvailable || partialAvailable)
    ? (partialAvailable && (staggeredStarts || !sameStartAvailable) ? "partial" : "parallel")
    : executionMode === "separated" && separatedContext === executionContextKey ? "separated" : "sequential";
  const individualStarts = requestedExecutionMode === "separated" || requestedExecutionMode === "partial";
  const previewEnabled = Boolean(activeLocation && dateKey && selections.length > 0 && completeSelections.length === selections.length);
  const { data: cachedPreview, isFetching: loadingPreview, isError: previewError, refetch: refreshPreview } = useQuery<AvailabilityPreview>({
    queryKey: ["/api/appointment-requests/availability", dateKey, selectionKey, requestedExecutionMode, { locationId }],
    enabled: previewEnabled,
    refetchInterval: 15_000,
    queryFn: async () => {
      const response = await apiFetch("/api/appointment-requests/availability", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...locationHeaders(locationId) },
        body: JSON.stringify({ date: dateKey, executionMode: requestedExecutionMode, services: completeSelections }),
      });
      if (!response.ok) throw new Error("Não foi possível consultar a disponibilidade conjunta.");
      return response.json();
    },
  });

  // Incomplete choices can share the previous availability key. Never reuse
  // its schedule or allow submission until every service has a professional.
  const preview = previewEnabled ? cachedPreview : undefined;
  useEffect(() => {
    setExecutionMode("sequential");
    setParallelOption(null);
    setSeparatedContext(null);
    setPartialContext(null);
    setStaggeredStarts(false);
  }, [executionContextKey]);
  useEffect(() => {
    if (preview?.parallelEligible && preview.parallelDurationMinutes !== null) {
      setParallelOption({
        contextKey: executionContextKey,
        sequentialDurationMinutes: preview.sequentialDurationMinutes,
        parallelDurationMinutes: preview.parallelDurationMinutes,
      });
    }
    if (preview?.separatedEligible) setSeparatedContext(executionContextKey);
    if (preview && requestedExecutionMode !== "separated") {
      setPartialContext(preview.partialEligible ? executionContextKey : null);
      if (!preview.partialEligible) setStaggeredStarts(false);
    }
  }, [executionContextKey, preview, requestedExecutionMode]);
  useLayoutEffect(() => {
    setStartTime(null); setSegmentStarts([]); setFlexibleKey(null); setLostSlot(null);
  }, [dateKey, executionContextKey, requestedExecutionMode]);
  const separatedPreview = preview && individualStarts ? {
    ...preview,
    segments: preview.segments.map((segment) => ({
      ...segment, barberName: visibleBarbers.find(({ id }) => id === segment.barberId)?.name,
    })),
  } : undefined;
  const flexible = completeSelections.some(selection=>selection.barberId===0);
  const selectedFlexiblePlan=preview?.flexiblePlans?.find(plan=>flexiblePlanKey(plan)===flexibleKey);
  const separatedStarts = flexible ? (individualStarts?selectedFlexiblePlan?.segmentStarts??null:null) : selectedSeparatedServiceStarts(separatedPreview, segmentStarts);
  const selectedStart = flexible ? selectedFlexiblePlan?.startTime??null : individualStarts ? separatedStarts?.[0] ?? null : preview?.starts.find((candidate) => candidate === startTime) ?? null;
  useEffect(() => {
    if (!preview || loadingPreview || previewError || submitting || pendingRequest || submitted || selectedStart) return;
    const previous = individualStarts && segmentStarts.length === preview.segments.length ? segmentStarts[0] : startTime;
    if (!previous) return;
    setLostSlot(previous); setStartTime(null); setSegmentStarts([]); setFlexibleKey(null);
  }, [preview, loadingPreview, previewError, submitting, pendingRequest, submitted, selectedStart, individualStarts, segmentStarts, startTime]);
  const previewStages = useMemo(() => {
    const grouped = new Map<number, AvailabilityPreview["segments"]>();
    for (const segment of preview?.segments ?? []) {
      const entries = grouped.get(segment.executionStage) ?? [];
      entries.push(segment);
      grouped.set(segment.executionStage, entries);
    }
    return Array.from(grouped.entries()).sort(([left], [right]) => left - right);
  }, [preview]);
  const hasParallelStage = previewStages.some(([, segments]) => segments.length > 1);
  const canAddService = effectiveFeatures.multiServiceAppointments && selections.length < 12;
  const canChooseTime = selections.length > 0 && completeSelections.length === selections.length;
  const showContactStep = Boolean(selectedStart || name || email || phone || pendingRequest);
  const selectedIds = new Set(selections.map((selection) => selection.serviceId));
  const isDateAllowed = (candidate: Date) => Boolean(bookingWindow
    && format(candidate, "yyyy-MM-dd") >= bookingWindow.today
    && format(candidate, "yyyy-MM-dd") <= bookingWindow.maxDate);

  const addService = (serviceId: number) => {
    const preferredBarberId = preferredProfessionalId !== null
      && canBarberPerformService(visibleBarbers.find((barber) => barber.id === preferredProfessionalId), serviceId)
      ? preferredProfessionalId
      : null;
    if (!effectiveFeatures.multiServiceAppointments) {
      setSelections([{ serviceId, barberId: preferredBarberId }]);
    } else if (!selectedIds.has(serviceId)) {
      setSelections((current) => [...current, { serviceId, barberId: preferredBarberId }]);
    }
  };

  useLayoutEffect(() => {
    if (linkedServiceApplied.current || !activeLocation || loadingServices || loadingBarbers) return;
    if (requestedLocationSlug && activeLocation.slug !== requestedLocationSlug) return;
    linkedServiceApplied.current = true;
    if (Number.isInteger(linkedServiceId) && linkedServiceId > 0) {
      if (visibleServices.some(service => service.id === linkedServiceId)) addService(linkedServiceId);
      else toast({ title: "Serviço indisponível nesta localização", description: "Escolha outro serviço disponível." });
    }
  }, [activeLocation, loadingServices, loadingBarbers, linkedServiceId, visibleServices, requestedLocationSlug]);

  const submit = async (notify: boolean) => {
    if (!pendingRequest) {
      setContactValidation(true);
      const firstInvalid = Object.entries(contactErrors).find(([,error]) => error);
      if (firstInvalid) { document.getElementById(`request-${firstInvalid[0]}`)?.focus(); return; }
    }
    if (!pendingRequest && (!locationId || !selectedStart || completeSelections.length !== selections.length)) {
      toast({
        title: requestCopy.validationTitle,
        description: requestCopy.validationDescription,
        variant: "destructive",
      });
      return;
    }
    setSubmitting(true);
    try {
      const attempt = pendingRequest ?? { locationId: locationId!, body: {
        startTime: selectedStart,
        customerName: name.trim(),
        customerEmail: email.trim() || null,
        customerPhone: toStoredPhone(phone, phoneCountry),
        ...channelChoice(notify),
        idempotencyKey: idempotencyKey.current,
        executionMode: requestedExecutionMode,
        services: selectedFlexiblePlan ? selectedFlexiblePlan.segments.map(({serviceId,barberId})=>({serviceId,barberId})) : completeSelections,
        ...(separatedStarts ? { segmentStarts: separatedStarts } : {}),
      }};
      rememberPending(attempt);
      const response = await apiRequest("POST", "/api/appointment-requests", attempt.body, { headers: locationHeaders(attempt.locationId) });
      const result = await response.json();
      const request = result?.request;
      if (!Number.isInteger(request?.id) || request.locationId !== attempt.locationId || !Array.isArray(request.segments) || !["pending", "proposed", "approved", "refused", "withdrawn", "expired"].includes(request.status)) throw new Error("Resposta do pedido por confirmar.");
      setSubmitted({ receipt: result.receipt, reference: result.receipt?.reference ?? String(request.id), status: request.status, holdExpiresAt:request.holdExpiresAt,
        location: locations.find(item => item.id === attempt.locationId),
        services: request.segments.map((segment: { serviceNameSnapshot: string; barberName?: string; barberId: number; startTime: string; durationMinutes: number; servicePriceCentsSnapshot: number; executionStage: number }) => ({
          name: segment.serviceNameSnapshot, professionalName: segment.barberName || visibleBarbers.find(item => item.id === segment.barberId)?.name,
          startTime: segment.startTime, durationMinutes: segment.durationMinutes, priceCents: segment.servicePriceCentsSnapshot, executionStage: segment.executionStage,
        })) });
      rememberPending(null);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const status = (error as {status?:number})?.status;
      if(!pendingRequest && status && status>=400 && status<500 && code!=="APPOINTMENT_REQUEST_IDEMPOTENCY_CONFLICT") rememberPending(null);
      if (!pendingRequest && (code === "APPOINTMENT_REQUEST_TIME_UNAVAILABLE" || code === "MULTI_SERVICE_APPOINTMENT_CONFLICT")) {
        setLostSlot(selectedStart); setStartTime(null); setSegmentStarts([]); setFlexibleKey(null); void refreshPreview();
      }
      toast({
        title: requestCopy.submitErrorTitle,
        description: publicSubmissionError(error),
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const preparingService = linkedServiceId > 0 && !linkedServiceApplied.current && activeLocation
    && (loadingServices || loadingBarbers);
  if (loadingLocations || preparingService) return <PublicBookingLoading />;

  if (submitted) return <main className="booking-shell flex min-h-screen items-center justify-center bg-background p-5 text-foreground">
    <Card className="w-full max-w-lg border-primary/30 bg-card shadow-xl shadow-primary/10">
      <CardContent className="space-y-5 p-7 text-center sm:p-9">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
          <Check className="h-8 w-8 text-primary" />
        </div>
        <div>
          <h1 className="font-display text-2xl font-bold text-foreground sm:text-3xl">{requestCopy.success.title}</h1>
          <p className="mt-3 leading-relaxed text-foreground">
            {requestCopy.success.description}
          </p>
          <p className="mt-2 rounded-xl bg-secondary/60 px-4 py-3 text-sm font-medium leading-relaxed text-secondary-foreground">
            {submitted.status === "pending" ? requestCopy.success.notice : "Consulte o estado e os horários atualizados na ligação de consulta."}
          </p>
        </div>
        <section className="space-y-3 rounded-xl border border-border p-3 text-left" aria-label="Resumo do pedido submetido">
          <p className="text-sm">Referência <strong>{submitted.reference}</strong></p>
          <p className="text-sm">Estado: <strong>{submitted.status === "approved" ? "Confirmado" : submitted.status === "refused" ? "Não confirmado" : submitted.status === "withdrawn" ? "Desistência registada" : submitted.status === "expired" ? "Reserva expirada" : submitted.status === "proposed" ? "Proposta disponível" : "A aguardar aprovação"}</strong></p>
          {submitted.holdExpiresAt && ["pending","proposed"].includes(submitted.status) && <p className="text-sm font-medium">Reserva temporária até {new Intl.DateTimeFormat("pt-PT",{timeZone:submitted.location?.timezone??"Europe/Lisbon",dateStyle:"short",timeStyle:"short"}).format(new Date(submitted.holdExpiresAt))}.</p>}
          {submitted.location && <div><p className="font-semibold">{submitted.location.name}</p><p className="text-sm text-muted-foreground">{submitted.location.address}</p></div>}
          {submitted.status !== "pending" && <p className="text-sm font-medium">Horário originalmente pedido. Consulte o comprovativo para o horário definitivo.</p>}
          {submitted.services[0]?.startTime && <p className="text-sm font-semibold">{new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeZone: submitted.location?.timezone ?? "Europe/Lisbon" }).format(new Date(submitted.services[0].startTime))}</p>}
          <AppointmentServiceSchedule formatDuration={formatServiceDuration} services={submitted.services} timeZone={submitted.location?.timezone ?? "Europe/Lisbon"} />
        </section>
        {submitted.receipt && <div className="space-y-2 print:hidden">
          <Button asChild><a href={appointmentReceiptHref(submitted.receipt.token)}>Consultar pedido</a></Button>
          <p className="text-sm text-muted-foreground">Guarde a ligação da consulta para voltar a acompanhar o pedido.</p>
          <Button variant="outline" disabled={receiptSaved} onClick={() => {
            if (submitted.receipt && saveReceiptOnDevice(submitted.receipt.token)) { setReceiptSaved(true); setReceiptSaveError(""); }
            else setReceiptSaveError("Não foi possível guardar a consulta neste dispositivo.");
          }}>{receiptSaved ? "Consulta guardada" : "Guardar neste dispositivo"}</Button>
          <p className="text-xs text-muted-foreground">Apenas num dispositivo pessoal. Pode remover esta ligação na página de consulta.</p>
          {receiptSaveError && <p role="alert" className="text-sm text-destructive">{receiptSaveError}</p>}
        </div>}
        <Button asChild variant="outline"><Link href="/">{requestCopy.success.backHome}</Link></Button>
      </CardContent>
    </Card>
  </main>;

  return <div className="booking-shell beauty-v2-booking min-h-screen bg-background pb-10 text-foreground" data-testid="beauty-v2-booking">
    <header className="border-b border-border/80 bg-card/95 shadow-sm backdrop-blur">
      <div className="mx-auto flex max-w-5xl items-start gap-2 px-3 py-3 sm:items-center sm:gap-3 sm:px-4 sm:py-4">
        <Button asChild variant="ghost" size="sm" className="shrink-0"><Link href="/"><ChevronLeft className="mr-1 h-4 w-4" />Voltar</Link></Button>
        <div className="min-w-0 border-l border-border pl-3">
          <h1 className="font-display text-lg font-bold leading-tight text-foreground sm:text-2xl">{requestCopy.pageTitle}</h1>
          <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">{requestCopy.pageIntroduction}</p>
        </div>
      </div>
    </header>

    <main className="mx-auto max-w-5xl [overflow-wrap:anywhere] space-y-5 px-4 py-5 sm:space-y-6 sm:py-7">
      <Link href={appointmentReceiptPath} className="inline-block text-sm font-medium underline underline-offset-4">Consultar um pedido ou marcação</Link>
      {locations.length > 1 && <section className="rounded-3xl border border-border bg-card p-4 shadow-sm sm:p-5">
        <h2 className="font-semibold text-foreground">Estabelecimento</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">{locations.map((location) => <button
          key={location.id}
          type="button"
          aria-pressed={locationId === location.id}
          onClick={() => { setLocationId(location.id); setActiveLocationId(location.id); setSelections([]); }}
          className={cn(
            "rounded-2xl border p-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
            locationId === location.id
              ? "border-primary bg-primary/10 shadow-sm"
              : "border-border bg-background hover:border-primary/60 hover:bg-secondary/35",
          )}
        >
          <strong className="block text-foreground">{location.name}</strong>
          <small className="mt-1 block text-muted-foreground">{location.address}</small>
        </button>)}</div>
      </section>}

      {!effectiveFeatures.appointmentRequests ? <div className="rounded-2xl border border-amber-600/30 bg-amber-50 p-4 text-sm font-medium text-amber-900" role="status">
        {requestCopy.unavailable}
      </div> : null}

      <section className={cn(
        "rounded-3xl border border-border bg-card p-4 shadow-sm sm:p-6",
        !effectiveFeatures.appointmentRequests && "pointer-events-none opacity-60",
      )}>
        <StepHeading
          number={1}
          title={effectiveFeatures.multiServiceAppointments ? requestCopy.services.titleMultiple : requestCopy.services.titleSingle}
          description={effectiveFeatures.multiServiceAppointments
            ? requestCopy.services.instructionMultiple
            : requestCopy.services.instructionSingle}
          icon={<Sparkles className="h-5 w-5" />}
        />

        {selections.length > 0 && <div className="mt-4 grid grid-cols-1 gap-2 md:grid-cols-2">{selections.map((selection, index) => {
          const service = visibleServices.find((item) => item.id === selection.serviceId);
          const professionals = visibleBarbers.filter((barber) => canBarberPerformService(barber, selection.serviceId));
          return <Card key={`${selection.serviceId}-${index}`} className="border-primary/45 bg-primary/5 shadow-none">
            <CardContent className="space-y-3 p-3 sm:p-4">
              <div className="flex items-start gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground">{index + 1}</span>
                <div className="min-w-0 flex-1">
                  <strong className="block text-base leading-tight text-foreground [overflow-wrap:anywhere]">{service?.name}</strong>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
                    {service && <ServiceDuration minutes={service.duration} className="rounded-full border border-border bg-card px-2.5 py-1" />}
                    <span className="rounded-full border border-border bg-card px-2.5 py-1">{service ? money(service.price) : ""}</span>
                  </div>
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  aria-label={`Remover ${service?.name ?? "serviço"}`}
                  onClick={() => setSelections((current) => current.filter((_, position) => position !== index))}
                ><Trash2 className="h-4 w-4" /></Button>
              </div>
              <div className="space-y-2">
                <Label className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <UserRound className="h-4 w-4 text-primary" /> {requestCopy.services.professionalLabel}
                </Label>
                <Select
                  value={selection.barberId!==null ? String(selection.barberId) : ""}
                  onValueChange={(value) => setSelections((current) => current.map((item, position) => position === index ? { ...item, barberId: Number(value) } : item))}
                >
                  <SelectTrigger className="h-auto min-h-11 gap-2 [&>svg]:shrink-0 border-border bg-card text-left text-foreground [&>span]:line-clamp-none [&>span]:whitespace-normal [&>span]:[overflow-wrap:anywhere]" aria-label={`Profissional para ${service?.name ?? "serviço"}`}>
                    <SelectValue placeholder={requestCopy.services.professionalPlaceholder} />
                  </SelectTrigger>
                  <SelectContent className="w-[var(--radix-select-trigger-width)] [overflow-wrap:anywhere]">{professionals.length>0&&<SelectItem value="0">Sem preferência</SelectItem>}{professionals.map((barber) => <SelectItem key={barber.id} value={String(barber.id)}>{barber.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>;
        })}</div>}

        {(!selections.length || effectiveFeatures.multiServiceAppointments) && <div className="mt-4 border-t border-border pt-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-foreground">{selections.length > 0 ? requestCopy.services.addAnother : requestCopy.services.chooseSingle}</p>
            {selections.length === 12 && <span className="text-xs font-medium text-muted-foreground">Limite de 12 serviços atingido</span>}
          </div>
          {(loadingServices || loadingBarbers) ? <div className="flex min-h-28 items-center justify-center gap-2 text-muted-foreground" role="status">
            <Loader2 className="h-5 w-5 animate-spin text-primary" /> {requestCopy.services.loading}
          </div> : visibleServices.filter((service) => !selectedIds.has(service.id)).length === 0 ? <PanelMessage
            icon={<Check className="h-5 w-5" />}
            title={selections.length === 1 ? requestCopy.services.selectedSingle : requestCopy.services.selectedMultiple}
            description={requestCopy.services.allSelectedDescription}
          /> :           <div className="space-y-4">{groupServicesForDisplay(visibleServices.filter(service => !selectedIds.has(service.id))).map(group => <section key={group.key}>
            {group.label && <h4 className="mb-2 text-sm font-semibold text-foreground">{group.label}</h4>}
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{group.services.map((service) => <button
            key={service.id}
            type="button"
            disabled={!canAddService && selections.length > 0}
            onClick={() => addService(service.id)}
            className="group flex h-full min-w-0 flex-col items-stretch rounded-xl border border-border bg-background p-3 text-left transition hover:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <span className="flex items-center justify-between gap-2">
              <strong className="min-w-0 text-base leading-tight text-foreground [overflow-wrap:anywhere]">{service.name}</strong>
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-primary/35 bg-primary/10 text-primary transition group-hover:bg-primary group-hover:text-primary-foreground" aria-hidden="true">
                <Plus className="h-4 w-4" />
              </span>
            </span>
            {service.description && <small className="mt-1 text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">{service.description}</small>}
            <span className="mt-auto pt-3">
              <span className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                <ServiceDuration minutes={service.duration} />
                <span className="ml-auto whitespace-nowrap text-base font-bold tabular-nums text-foreground">{money(service.price)}</span>
              </span>
            </span>
          </button>)}</div></section>)}</div>}
        </div>}
      </section>

      <section className="rounded-3xl border border-border bg-card p-4 shadow-sm sm:p-6">
        <StepHeading
          number={2}
          title={requestCopy.schedule.title}
          description={requestCopy.schedule.instruction}
          icon={<CalendarDays className="h-5 w-5" />}
        />
        {!canChooseTime ? <p role="status" className="mt-3 text-sm text-muted-foreground">
          {selections.length ? requestCopy.schedule.chooseProfessionalsDescription : requestCopy.schedule.chooseServiceDescription}
        </p> : <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(290px,340px)_minmax(0,1fr)] lg:items-start">
          <div className="booking-calendar-card overflow-hidden rounded-2xl border bg-card p-2 sm:p-3">
            <Calendar
              mode="single"
              selected={date}
              onSelect={setDate}
              disabled={(candidate) => !isDateAllowed(candidate)}
              fromMonth={startOfToday()}
              locale={pt}
              className="w-full p-1 sm:p-2"
              classNames={{
                months: "w-full",
                month: "w-full space-y-3",
                caption: "relative flex items-center justify-center px-10 py-1",
                caption_label: "beauty-v2-calendar-caption text-base font-bold capitalize text-foreground",
                nav: "flex items-center",
                nav_button: "h-9 w-9 rounded-full border border-border bg-background p-0 text-foreground opacity-100 transition hover:border-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                nav_button_previous: "absolute left-0",
                nav_button_next: "absolute right-0",
                table: "w-full table-fixed border-collapse",
                head_row: "grid grid-cols-7",
                row: "mt-1 grid w-full grid-cols-7",
                head_cell: "w-auto rounded-md py-1 text-center text-xs font-semibold uppercase text-muted-foreground",
                cell: "relative h-10 w-full p-0 text-center text-sm",
                day: "booking-calendar-day mx-auto h-9 w-9 max-w-full rounded-lg p-0 font-medium aria-selected:opacity-100",
                day_selected: "booking-calendar-day-selected",
                day_today: "booking-calendar-day-today",
                day_outside: "booking-calendar-day-outside day-outside",
                day_disabled: "booking-calendar-day-disabled",
              }}
            />
          </div>

          <div className="space-y-3">
            {completeSelections.length > 1
              && completeSelections.length === selections.length
              && (sameStartAvailable || partialAvailable || separatedContext === executionContextKey)
              ? <fieldset className="min-w-0 space-y-2 rounded-xl border border-border p-3" data-testid="execution-mode-selector">
                  <legend className="px-1 text-sm font-bold text-foreground">{requestCopy.schedule.execution.title}</legend>
                  <div className="grid gap-2">
                    {([
                      {
                        mode: "sequential" as const,
                        label: "Consecutivos",
                        description: requestCopy.schedule.execution.sequentialDescription,
                        duration: parallelOption?.sequentialDurationMinutes,
                      },
                      {
                        mode: "parallel" as const,
                        label: requestCopy.schedule.execution.parallel,
                        description: requestCopy.schedule.execution.parallelDescription,
                        duration: sameStartAvailable && !staggeredStarts ? parallelOption?.parallelDurationMinutes : null,
                      },
                      {
                        mode: "separated" as const,
                        label: "Em horários separados",
                        description: "Escolha uma hora para cada serviço, com um intervalo livre entre eles.",
                        duration: null,
                      },
                    ]).filter((option) => option.mode === "sequential"
                      || (option.mode === "parallel" && effectiveFeatures.parallelServiceScheduling && (sameStartAvailable || partialAvailable))
                      || (option.mode === "separated" && separatedContext === executionContextKey))
                      .map((option) => <label
                      key={option.mode}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-left transition focus-within:ring-2 focus-within:ring-ring",
                        executionMode === option.mode
                          ? "border-primary bg-primary/5"
                          : "border-border bg-background hover:border-primary/60 hover:bg-card",
                      )}
                    >
                      <input type="radio" name="execution-mode" value={option.mode} checked={executionMode === option.mode}
                        onChange={() => setExecutionMode(option.mode)} className="mt-0.5 h-4 w-4 shrink-0 accent-primary" />
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                          <strong className="text-foreground">{option.label}</strong>
                          {option.duration != null && <span className="text-xs font-bold text-muted-foreground">{formatServiceDuration(option.duration)}</span>}
                        </span>
                        <span className="block text-xs text-muted-foreground">{option.description}</span>
                      </span>
                    </label>)}
                  </div>
                </fieldset>
              : null}
            {executionMode === "parallel" && partialAvailable && sameStartAvailable && <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={staggeredStarts} disabled={submitting}
                onChange={(event) => setStaggeredStarts(event.target.checked)} />
              Escolher inícios diferentes para os dois serviços
            </label>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 font-bold text-foreground"><Clock className="h-5 w-5 text-primary" />{requestCopy.schedule.availableTimes}</h3>
              {bookingWindow && <p className="mt-1 text-xs text-muted-foreground">Pode pedir marcações até {bookingWindow.maxDate.split("-").reverse().join("/")}.</p>}
              <div className="flex gap-3 text-xs font-medium text-muted-foreground" aria-label="Legenda dos horários">
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full border border-primary bg-card" />{requestCopy.schedule.available}</span>
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-primary" />{requestCopy.schedule.selected}</span>
              </div>
            </div>
            <div className="rounded-2xl border border-border bg-background p-3 sm:p-4" aria-live="polite">
              {loadingPreview && !preview ? <div className="flex min-h-24 flex-col items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
                <Loader2 className="h-6 w-6 animate-spin text-primary" /> {requestCopy.schedule.loading}
              </div> : previewError ? <PanelMessage
                icon={<AlertCircle className="h-5 w-5" />}
                title={requestCopy.schedule.errorTitle}
                description={requestCopy.schedule.errorDescription}
                tone="error"
              /> : flexible && preview?.flexiblePlans ? (preview.flexiblePlans.length ? <div className="grid gap-2" role="region" aria-label="Horários com profissionais atribuídos">
                {preview.flexiblePlans.map(plan=><button type="button" key={flexiblePlanKey(plan)} aria-pressed={flexibleKey===flexiblePlanKey(plan)} className={cn("rounded-xl border p-3 text-left",flexibleKey===flexiblePlanKey(plan)?"border-primary bg-primary/10":"border-border bg-card")} onClick={()=>{setFlexibleKey(flexiblePlanKey(plan));setStartTime(plan.startTime);setSegmentStarts(plan.segmentStarts);setLostSlot(null);}}>
                  <span className="font-semibold">{formatServiceScheduleClock(plan.startTime, preview.timeZone).replace(":", "h")} · {formatServiceDuration(plan.durationMinutes)}</span>
                  {plan.segments.map((segment,index)=><span key={index} className="block text-xs text-muted-foreground">{segment.serviceName} · {visibleBarbers.find(person=>person.id===segment.barberId)?.name??"Profissional"} · {formatServiceScheduleClock(plan.segmentStarts[index], preview.timeZone).replace(":", "h")}</span>)}
                </button>)}
              </div> : <PanelMessage icon={<Clock className="h-5 w-5"/>} title={requestCopy.schedule.emptyTitle} description={preview.searchLimited?"Não foi encontrado um plano neste conjunto de combinações. Experimente escolher uma profissional ou outra data.":requestCopy.schedule.emptyDescription}/>) : separatedPreview ? <SeparatedServiceTimes showPeriod availability={separatedPreview} values={segmentStarts} onChange={values => { setSegmentStarts(values); setLostSlot(null); }} disabled={submitting} />
                : preview?.starts.length === 0 ? <PanelMessage
                icon={<Clock className="h-5 w-5" />}
                title={requestCopy.schedule.emptyTitle}
                description={requestCopy.schedule.emptyDescription}
              /> : <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-5">{preview?.starts.map((instant) => {
                const isSelected = startTime === instant;
                return <button
                  key={instant}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => { setStartTime(instant); setLostSlot(null); }}
                  className={cn(
                    "booking-time-slot rounded-xl border px-2 py-3 text-sm font-bold",
                    isSelected ? "booking-time-slot-selected" : "booking-time-slot-available",
                  )}
                >{formatServiceScheduleClock(instant, preview.timeZone).replace(":", "h")}</button>;
              })}</div>}
            </div>
            {lostSlot && !selectedStart && <div role="status" className="space-y-2 rounded-xl border border-amber-500/30 p-3 text-sm text-foreground"><p>O horário selecionado deixou de estar disponível. Escolha um dos horários apresentados ou outra data.</p>
              {!flexible && !individualStarts && preview && <div className="flex flex-wrap gap-2">{[...preview.starts].sort((a,b)=>Math.abs(Date.parse(a)-Date.parse(lostSlot))-Math.abs(Date.parse(b)-Date.parse(lostSlot))).slice(0,3).map(instant=><Button key={instant} size="sm" variant="outline" onClick={()=>{setStartTime(instant);setLostSlot(null);}}>{formatServiceScheduleClock(instant, preview.timeZone).replace(":", "h")}</Button>)}</div>}
            </div>}
            {activeLocation && selectedStart && <div className="rounded-xl border border-border px-4 py-2 text-sm" aria-label="Estabelecimento selecionado"><p className="font-semibold break-words">{activeLocation.name}</p><p className="text-muted-foreground break-words">{activeLocation.address}</p></div>}
            {flexible&&individualStarts&&<p className="text-xs text-muted-foreground">Escolha um plano completo. Para definir individualmente as horas de cada serviço, selecione os profissionais.</p>}
            {flexible&&preview?.searchLimited&&<p role="status" className="text-xs text-muted-foreground">São apresentados os planos disponíveis encontrados. Pode selecionar uma profissional para procurar outras combinações.</p>}
            {flexible&&selectedFlexiblePlan&&preview&&<AppointmentServiceSchedule showPeriod formatDuration={formatServiceDuration} timeZone={preview.timeZone} services={selectedFlexiblePlan.segments.map((segment,index)=>({...segment,name:segment.serviceName,professionalName:visibleBarbers.find(person=>person.id===segment.barberId)?.name,startTime:selectedFlexiblePlan.segmentStarts[index]}))}/>}
            {!flexible && preview && !individualStarts && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-secondary/55 px-4 py-3 text-sm text-secondary-foreground">
              <span>{requestCopy.schedule.totalDuration}: <strong>{formatServiceDuration(preview.durationMinutes)}</strong></span>
              <span>{requestCopy.schedule.totalPrice}: <strong className="text-primary">{money(preview.totalPriceCents)}</strong></span>
            </div>}
            {!flexible && !individualStarts && preview && selectedStart && <AppointmentServiceSchedule showPeriod formatDuration={formatServiceDuration} showTotal={false} showDuration={false}
              timeZone={preview.timeZone} services={preview.segments.map((segment) => ({
                ...segment, name: segment.serviceName,
                professionalName: visibleBarbers.find(({ id }) => id === segment.barberId)?.name,
                startTime: new Date(Date.parse(selectedStart) + segment.startOffsetMinutes * 60_000),
              }))} />}
            {!flexible && hasParallelStage && !selectedStart && <div className="rounded-2xl border border-primary/20 bg-primary/5 p-4" data-testid="parallel-service-plan">
              <h4 className="font-semibold text-foreground">Como serão realizados</h4>
              <div className="mt-3 space-y-2">{previewStages.map(([stage, segments]) => <div key={stage} className="rounded-xl bg-card px-3 py-2.5 text-sm">
                <p className="text-xs font-semibold uppercase tracking-wide text-primary">
                  {segments.length > 1 ? "Ao mesmo tempo" : stage === 0 ? "Primeiro serviço" : "Serviço seguinte"}
                </p>
                <p className="mt-1 text-foreground">{segments.map((segment) => segment.serviceName).join(" + ")}</p>
              </div>)}</div>
              <p className="mt-3 text-xs leading-relaxed text-muted-foreground">A duração apresentada já considera os serviços que decorrem em simultâneo.</p>
            </div>}
          </div>
        </div>}
      </section>

      <section className="rounded-3xl border border-border bg-card p-4 shadow-sm sm:p-6" hidden={!showContactStep}>
        <StepHeading
          number={3}
          title={requestCopy.customer.title}
          description={requestCopy.customer.instruction}
          icon={<UserRound className="h-5 w-5" />}
        />
        <div className="mt-5 grid items-start gap-4 lg:grid-cols-2 lg:gap-6">
          <div className="booking-contact-fields min-w-0 space-y-3">
            <div className="space-y-2">
              <Label htmlFor="request-name" className="text-sm font-semibold text-foreground">{requestCopy.customer.name} <span aria-hidden="true">*</span></Label>
              <Input id="request-name" aria-invalid={contactValidation && Boolean(contactErrors.name)} aria-describedby={contactValidation && contactErrors.name ? "request-name-error" : undefined} className="h-11 border-border bg-background text-foreground shadow-sm" autoComplete="name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
              {contactValidation && contactErrors.name && <p id="request-name-error" role="alert" className="text-sm text-destructive">{contactErrors.name}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="request-email" className="text-sm font-semibold text-foreground">{requestCopy.customer.email} <span className="font-normal text-muted-foreground">({requestCopy.customer.optional})</span></Label>
              <Input id="request-email" aria-invalid={contactValidation && Boolean(contactErrors.email)} aria-describedby={contactValidation && contactErrors.email ? "request-email-error" : undefined} className="h-11 border-border bg-background text-foreground shadow-sm" type="email" autoComplete="email" maxLength={120} value={email} onChange={(event) => setEmail(event.target.value)} />
              {contactValidation && contactErrors.email && <p id="request-email-error" role="alert" className="text-sm text-destructive">{contactErrors.email}</p>}
            </div>
            <div className="space-y-2 md:col-span-2 lg:col-span-1">
              <Label htmlFor="request-phone" className="text-sm font-semibold text-foreground">{requestCopy.customer.phone} <span aria-hidden="true">*</span></Label>
              {showContactStep && <InternationalPhoneInput id="request-phone" aria-invalid={contactValidation && Boolean(contactErrors.phone)} aria-describedby={contactValidation && contactErrors.phone ? "request-phone-error" : undefined} value={phone} countryCode={phoneCountry} onValueChange={(value, country) => { setPhone(value); setPhoneCountry(country); }} />}
              {contactValidation && contactErrors.phone && <p id="request-phone-error" role="alert" className="text-sm text-destructive">{contactErrors.phone}</p>}
            </div>
            <div className="space-y-1 rounded-xl bg-primary/5 px-3 py-2">
              <p className="text-sm font-medium leading-relaxed text-foreground">{requestReviewText(selections.length)}</p>
              <p className="text-xs leading-relaxed text-muted-foreground">{requestCopy.approvalNotice}</p>
              {pendingRequest && <p role="status" className="text-sm font-medium text-foreground">O resultado do pedido anterior está por confirmar. Consulte primeiro esse pedido. Se continuar sem confirmação, contacte o estabelecimento.</p>}
            </div>
          </div>
          {showContactStep && <div className="min-w-0 space-y-3">
            <BookingPolicies config={runtimeConfig} request />
            {pendingRequest ? (
              <Button type="button" disabled={submitting} onClick={() => void submit(false)}>
                {submitting ? "A consultar…" : "Consultar pedido anterior"}
              </Button>
            ) : <BookingActions mode="request" sender={shopBranding.name} location={activeLocation?.name}
              busy={submitting} disabled={!selectedStart} onChoose={submit} />}
          </div>}
        </div>
      </section>
    </main>
  </div>;
}
