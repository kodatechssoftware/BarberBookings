import { applySavedAppointments } from "@/lib/appointment-cache";
import { confirmDiscard } from "@/hooks/use-discard-guard";
import { ScheduleField } from "@/components/ui/schedule-field";
import type { AgendaBlock } from "@shared/agenda-blocks";
import { getEffectiveAppointmentDurationMinutes } from "@shared/appointment-service-terms";
import { isLegacyAgendaBlock } from "@shared/legacy-agenda-block";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { addDays, format, parseISO } from "date-fns";
import { pt } from "date-fns/locale";
import { AlertTriangle, CheckCircle, ChevronDown, Pencil, Phone, User, XCircle } from "lucide-react";
import {
  useAppointments,
  type AppointmentExtraSnapshot,
  type AppointmentPaymentMethod,
  type AppointmentStatus,
} from "@/hooks/use-appointments";
import { useExtras } from "@/hooks/use-extras";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button-custom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  calendarTimeInTimeZone,
  dateKeyInTimeZone,
  canBarberPerformService,
  getEffectivePeriodsForBarber,
  timeToMinutes,
  type AvailabilityRow,
  type ShopAvailabilityRow,
} from "@/lib/availability";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import {
  centsToMoneyInput,
  formatMoneyInputOnBlur,
  moneyInputToCents,
  normalizeMoneyInput,
} from "@/lib/money-input";
import { createAppointmentTimeOptions } from "@/lib/appointment-time-options";
import { getAppointmentContactLinks, getWeeklyAppointmentEnd } from "@/components/admin/WeeklyAgenda";
import { AppointmentPaymentOptions } from "@/components/admin/AppointmentPaymentOptions";
import { AppointmentCommunicationPanel } from "@/components/admin/AppointmentCommunicationPanel";
import { NotificationOperations } from "@/components/admin/NotificationOperations";
import { MutationPendingOverlay } from "@/components/ui/mutation-pending-overlay";
import {
  isClockTimeAligned,
  type BookingSlotIntervalMinutes,
} from "@shared/booking-slot-interval";
import { getAppointmentCompletionTimingError } from "@shared/appointment-completion";

type AdminAppointment = {
  editRevision: number;
  id: number;
  locationId?: number;
  notificationRevision?: number;
  seriesId?: string | null;
  barberId: number;
  serviceId: number | null;
  startTime: string;
  durationMinutes: number;
  serviceNameSnapshot?: string | null;
  servicePriceCentsSnapshot?: number | null;
  manualOutsideHours?: boolean;
  status: AppointmentStatus;
  paymentMethod?: AppointmentPaymentMethod;
  customerName: string;
  customerPhone: string;
  customerEmail?: string | null;
  depositRequired?: boolean;
  depositReason?: string | null;
  canManage?: boolean;
  extras?: AppointmentExtraSnapshot[];
};

export type AppointmentMutationPendingAction = {
  appointmentId: number;
  status: AppointmentStatus;
  paymentMethod?: AppointmentPaymentMethod;
};

type ServiceListItem = {
  id: number;
  name: string;
  duration?: number;
  price?: number;
  isActive?: boolean | null;
  isVisible?: boolean | null;
};

function parseAppointmentPriceInput(value: string) {
  return moneyInputToCents(value, { maxCents: 1_000_000 });
}

function parseAppointmentExtraPriceInput(value: string) {
  const cents = parseAppointmentPriceInput(value);
  return cents !== null && cents > 0 ? cents : null;
}

function formatAppointmentPrice(amountCents: number) {
  return `${centsToMoneyInput(amountCents)} €`;
}

type AppointmentExtraSelection = {
  extraId: number;
  amountEuros: string;
};

function appointmentExtraSelections(appointment: AdminAppointment): AppointmentExtraSelection[] {
  return [...(appointment.extras ?? [])]
    .sort((left, right) => left.position - right.position)
    .map((extra) => ({
      extraId: extra.extraDefinitionId,
      amountEuros: centsToMoneyInput(extra.amountCentsSnapshot),
    }));
}

type EditContext = {
  canReassign: boolean;
  calendarBlocks?: AgendaBlock[];
  timeZone: string;
  availabilityError: boolean;
};

function EditAppointmentDialog({
  appointment,
  barbers,
  services,
  availabilityRows,
  shopAvailabilityRows,
  editContext,
  bookingSlotIntervalMinutes,
  toast,
  disabled = false,
  locationLogoUrl,
}: {
  appointment: AdminAppointment;
  barbers?: Array<{ id: number; name: string; serviceIds?: number[] | null; isVisible?: boolean | null }>;
  services?: ServiceListItem[];
  availabilityRows?: AvailabilityRow[];
  shopAvailabilityRows?: ShopAvailabilityRow[];
  editContext: EditContext;
  bookingSlotIntervalMinutes: BookingSlotIntervalMinutes;
  toast: ReturnType<typeof useToast>["toast"];
  disabled?: boolean;
  locationLogoUrl?: string | null;
}) {
  const { canReassign, calendarBlocks, availabilityError, timeZone } = editContext;
  const isRecurring = Boolean(appointment.seriesId);
  const isCustomAppointment = appointment.serviceId === null
    && appointment.serviceNameSnapshot != null
    && appointment.servicePriceCentsSnapshot != null;
  const [open, setOpen] = useState(false);
  const originalStart = parseISO(appointment.startTime);
  const originalDate = dateKeyInTimeZone(originalStart, timeZone);
  const originalTime = originalStart.toLocaleTimeString("pt-PT", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const [dateValue, setDateValue] = useState(originalDate);
  const [timeValue, setTimeValue] = useState(originalTime);
  const [barberId, setBarberId] = useState(String(appointment.barberId));
  const [serviceId, setServiceId] = useState(
    isCustomAppointment ? "custom" : appointment.serviceId ? String(appointment.serviceId) : "none",
  );
  const [customServiceName, setCustomServiceName] = useState(appointment.serviceNameSnapshot || "");
  const [customDuration, setCustomDuration] = useState(String(appointment.durationMinutes || 30));
  // Changing the catalogue selection must not erase a partially edited custom price.
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const timeout = window.setTimeout(() => setSaved(false), 2800);
    return () => window.clearTimeout(timeout);
  }, [saved]);
  const [selectedExtras, setSelectedExtras] = useState<AppointmentExtraSelection[]>(
    () => appointmentExtraSelections(appointment),
  );
  const [isExtrasOpen, setIsExtrasOpen] = useState(() => (appointment.extras ?? []).length > 0);
  const [allowOutsideHours, setAllowOutsideHours] = useState(Boolean(appointment.manualOutsideHours));
  const [isSaving, setIsSaving] = useState(false);
  const isSavingRef = useRef(false);
  const { data: extraDefinitions = [], isLoading: isLoadingExtras } = useExtras({
    enabled: open && !isRecurring,
    locationId: appointment.locationId,
  });
  const timeOptions = useMemo(() => createAppointmentTimeOptions({
    currentTime: originalTime,
    intervalMinutes: bookingSlotIntervalMinutes,
  }), [bookingSlotIntervalMinutes, originalTime]);
  const activeBarbers = (barbers || []).filter((barber) =>
    barber.id === appointment.barberId || (canReassign && barber.isVisible !== false),
  );
  const serviceList = (services || []).filter((service) => service.id === appointment.serviceId ||
    (service.isVisible !== false && service.isActive !== false &&
      activeBarbers.some((barber) => canBarberPerformService(barber, service.id))));
  const durations = useMemo(() => new Map((services ?? []).map(service => [service.id, service.duration ?? 30])), [services]);
  const originalDuration = getEffectiveAppointmentDurationMinutes(appointment, durations);
  const selectedService = serviceId === "none" || serviceId === "custom"
    ? null
    : serviceList.find((service) => String(service.id) === serviceId) || null;
  const originalPrice = serviceId === "custom" || selectedService?.id === appointment.serviceId
    ? appointment.servicePriceCentsSnapshot ?? selectedService?.price : selectedService?.price;
  const priceValue = priceDrafts[serviceId] ?? centsToMoneyInput(originalPrice);
  const setPriceValue = (update: (current: string) => string) => {
    setPriceDrafts(drafts => ({ ...drafts, [serviceId]: update(drafts[serviceId] ?? centsToMoneyInput(originalPrice)) }));
  };
  const parsedCustomDuration = Number(customDuration);
  const selectedDuration = serviceId === "custom"
    ? Number.isInteger(parsedCustomDuration) && parsedCustomDuration > 0 ? parsedCustomDuration : 30
    : selectedService && selectedService.id !== appointment.serviceId ? selectedService.duration || 30 : originalDuration;
  const editDate = parseISO(dateValue);
  const hasEditDate = !Number.isNaN(editDate.getTime());
  const { data: dayAppointments, isError: dayError } = useAppointments({
    enabled: open && hasEditDate,
    locationId: appointment.locationId,
    startDate: hasEditDate ? format(addDays(editDate, -1), "yyyy-MM-dd") : undefined,
    endDate: hasEditDate ? format(addDays(editDate, 1), "yyyy-MM-dd") : undefined,
  });
  const requestedStartTime = hasEditDate && timeValue
    ? calendarTimeInTimeZone(editDate, timeValue, timeZone)
    : new Date(NaN);
  const schedulesReady = !!(availabilityRows && shopAvailabilityRows && barbers && services && dayAppointments);
  const checkingFailed = availabilityError || dayError;
  const availableBarbers = useMemo(() => {
    if (!open || checkingFailed || !schedulesReady || Number.isNaN(requestedStartTime.getTime())) return [];

    const requestedEndTime = new Date(requestedStartTime.getTime() + selectedDuration * 60000);
    if (!dayAppointments) return [];

    return activeBarbers.filter((barber) => {
      if (!canBarberPerformService(barber, selectedService?.id ?? null)) return false;

      const startMinutes = timeToMinutes(timeValue);
      const fitsSchedule = getEffectivePeriodsForBarber({
        barberId: barber.id,
        dayOfWeek: editDate.getDay(),
        dateKey: dateValue,
        shopAvailabilityRows: shopAvailabilityRows ?? [],
        availabilityRows: availabilityRows ?? [],
      }).some((period) => startMinutes >= period.start && startMinutes + selectedDuration <= period.end);
      if (!fitsSchedule && !allowOutsideHours) return false;

      if (calendarBlocks?.some(block =>
        (block.barberId == null || block.barberId === barber.id) &&
        Date.parse(block.startTime) < +requestedEndTime && Date.parse(block.endTime) > +requestedStartTime,
      )) return false;

      return !dayAppointments.some((candidate) => {
        if (candidate.id === appointment.id) return false;
        if (candidate.barberId !== barber.id) return false;
        if (candidate.status !== "booked") return false;

        const candidateStart = parseISO(candidate.startTime);
        const candidateDuration = getEffectiveAppointmentDurationMinutes(candidate, durations);
        const candidateEnd = new Date(candidateStart.getTime() + candidateDuration * 60000);
        return requestedStartTime < candidateEnd && requestedEndTime > candidateStart;
      });
    });
  }, [
    activeBarbers,
    calendarBlocks,
    checkingFailed,
    schedulesReady,
    durations,
    open,
    editDate,
    dateValue,
    allowOutsideHours,
    appointment.id,
    dayAppointments,
    availabilityRows,
    requestedStartTime,
    selectedDuration,
    selectedService?.id,
    shopAvailabilityRows,
    timeValue,
  ]);
  const selectedBarber = activeBarbers.find((barber) => String(barber.id) === barberId);
  const canUseNoService = appointment.serviceId === null && !isCustomAppointment;
  const hasCompatibleService = serviceId === "custom" ? isCustomAppointment && !isRecurring
    : serviceId === "none" ? canUseNoService
    : !!selectedService && selectedService.isActive !== false && canBarberPerformService(selectedBarber, selectedService.id);
  const barberAvailable = availableBarbers.some(barber => String(barber.id) === barberId);
  const selectionIssue = checkingFailed ? "Não foi possível verificar a disponibilidade. Tente novamente."
    : !hasEditDate || !timeValue ? "Escolha a data e a hora."
    : !schedulesReady ? "A verificar a disponibilidade…"
    : !hasCompatibleService ? "Escolha um serviço e um barbeiro compatíveis."
    : !barberAvailable ? availableBarbers.length > 0
      ? "O barbeiro selecionado não está disponível. Escolha outro barbeiro ou horário."
      : "Não há barbeiros disponíveis para este serviço e horário. Escolha outra hora ou data."
    : "";
  const selectedStartMinutes = timeToMinutes(timeValue);
  const selectedFitsSchedule = selectedBarber ? getEffectivePeriodsForBarber({
    barberId: selectedBarber.id,
    dayOfWeek: editDate.getDay(),
    dateKey: dateValue,
    shopAvailabilityRows: shopAvailabilityRows ?? [],
    availabilityRows: availabilityRows ?? [],
  }).some((period) =>
    selectedStartMinutes >= period.start && selectedStartMinutes + selectedDuration <= period.end,
  ) : false;
  const selectedIsOutsideHours = Boolean(selectedBarber && !selectedFitsSchedule);
  const hasExistingSpecificPrice = serviceId !== "custom"
    && serviceId !== "none"
    && appointment.serviceId === Number(serviceId)
    && appointment.servicePriceCentsSnapshot != null
    && selectedService?.price != null
    && appointment.servicePriceCentsSnapshot !== selectedService.price;
  const showExistingPriceTerms = !isRecurring && serviceId !== "custom"
    && serviceId !== "none"
    && (selectedIsOutsideHours || hasExistingSpecificPrice);
  const existingExtrasByDefinitionId = useMemo(
    () => new Map((appointment.extras ?? []).map((extra) => [extra.extraDefinitionId, extra])),
    [appointment.extras],
  );
  const extraDefinitionsById = useMemo(
    () => new Map(extraDefinitions.map((extra) => [extra.id, extra])),
    [extraDefinitions],
  );
  const visibleExtraDefinitions = useMemo(() => {
    const activeDefinitions = extraDefinitions.filter((extra) => extra.isActive);
    const inactiveSelectedDefinitions = extraDefinitions.filter((extra) =>
      !extra.isActive && selectedExtras.some((selection) => selection.extraId === extra.id));
    return [...activeDefinitions, ...inactiveSelectedDefinitions]
      .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id);
  }, [extraDefinitions, selectedExtras]);
  const missingSelectedExtras = useMemo(() => selectedExtras
    .filter((selection) => !extraDefinitionsById.has(selection.extraId))
    .map((selection) => existingExtrasByDefinitionId.get(selection.extraId))
    .filter((extra): extra is AppointmentExtraSnapshot => Boolean(extra)), [
      existingExtrasByDefinitionId,
      extraDefinitionsById,
      selectedExtras,
    ]);
  const proposedServicePriceCents = serviceId === "custom" || showExistingPriceTerms
    ? parseAppointmentPriceInput(priceValue)
    : hasExistingSpecificPrice ? appointment.servicePriceCentsSnapshot
    : selectedService?.price ?? (serviceId === "none" ? 0 : null);
  const proposedExtrasTotalCents = selectedExtras.reduce((total, selection) => {
    const definition = extraDefinitionsById.get(selection.extraId);
    const existing = existingExtrasByDefinitionId.get(selection.extraId);
    const amount = definition?.pricingMode === "fixed"
      ? existing?.amountCentsSnapshot ?? definition.amountCents
      : parseAppointmentExtraPriceInput(selection.amountEuros);
    return total + (amount ?? existing?.amountCentsSnapshot ?? 0);
  }, 0);
  const incompleteVariableExtra = selectedExtras.find((selection) => {
    const definition = extraDefinitionsById.get(selection.extraId);
    return definition?.isActive && definition.pricingMode === "variable"
      && parseAppointmentExtraPriceInput(selection.amountEuros) === null;
  });
  const selectedExtrasCount = selectedExtras.length;
  const extrasHeading = selectedExtrasCount === 0
    ? "Extras (opcional)"
    : `Extras (${selectedExtrasCount} ${selectedExtrasCount === 1 ? "selecionado" : "selecionados"})`;

  const editRevision = useRef(appointment.editRevision);
  const resetForm = () => {
    editRevision.current = appointment.editRevision;
    setDateValue(originalDate);
    setTimeValue(originalTime);
    setBarberId(String(appointment.barberId));
    setServiceId(isCustomAppointment ? "custom" : appointment.serviceId ? String(appointment.serviceId) : "none");
    setCustomServiceName(appointment.serviceNameSnapshot || "");
    setCustomDuration(String(appointment.durationMinutes || 30));
    setPriceDrafts({});
    setSaved(false);
    setSelectedExtras(appointmentExtraSelections(appointment));
    setIsExtrasOpen((appointment.extras ?? []).length > 0);
    setAllowOutsideHours(Boolean(appointment.manualOutsideHours));
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isSavingRef.current) return;
    if (nextOpen) resetForm();
    setOpen(nextOpen);
  };

  const handleSave = async () => {
    if (isSavingRef.current) return;
    const newStartTime = requestedStartTime;
    const parsedBarberId = Number(barberId);
    const parsedServiceId = serviceId === "none" || serviceId === "custom" ? null : Number(serviceId);
    const priceCents = parseAppointmentPriceInput(priceValue);

    if (Number.isNaN(newStartTime.getTime()) || !Number.isSafeInteger(parsedBarberId) || parsedBarberId <= 0) {
      toast({ title: "Erro", description: "Verifique a data, hora e barbeiro.", variant: "destructive" });
      return;
    }

    const startTimeChanged = dateValue !== originalDate || timeValue !== originalTime;
    if (startTimeChanged && !isClockTimeAligned(timeValue, bookingSlotIntervalMinutes)) {
      toast({
        title: "Hora não permitida",
        description: bookingSlotIntervalMinutes === 60
          ? "Escolha uma hora certa para reagendar."
          : `Escolha uma hora alinhada em intervalos de ${bookingSlotIntervalMinutes} minutos.`,
        variant: "destructive",
      });
      return;
    }

    if (selectionIssue) {
      toast({ title: "Verifique a seleção", description: selectionIssue, variant: "destructive" });
      return;
    }
    if (serviceId === "custom") {
      if (!customServiceName.trim() || customServiceName.trim().length > 100) {
        toast({ title: "Serviço inválido", description: "Indique uma descrição até 100 caracteres.", variant: "destructive" });
        return;
      }
      if (!Number.isInteger(parsedCustomDuration) || parsedCustomDuration < 1 || parsedCustomDuration > 720) {
        toast({ title: "Duração inválida", description: "Indique uma duração entre 1 e 720 minutos.", variant: "destructive" });
        return;
      }
    }
    if ((serviceId === "custom" || showExistingPriceTerms) && priceCents === null) {
      toast({ title: "Preço inválido", description: "Indique o preço final desta marcação.", variant: "destructive" });
      return;
    }
    const initialExtras = appointmentExtraSelections(appointment);
    const extrasChanged = initialExtras.length !== selectedExtras.length || selectedExtras.some((item, index) =>
      item.extraId !== initialExtras[index]?.extraId ||
      parseAppointmentPriceInput(item.amountEuros) !== parseAppointmentPriceInput(initialExtras[index].amountEuros));
    const extrasPayload = selectedExtras.map((selection) => {
      const definition = extraDefinitionsById.get(selection.extraId);
      const existing = existingExtrasByDefinitionId.get(selection.extraId);
      if (!definition || !definition.isActive) {
        return { extraId: selection.extraId, amountCents: existing?.amountCentsSnapshot };
      }
      if (definition.pricingMode === "fixed") return { extraId: selection.extraId };
      return {
        extraId: selection.extraId,
        amountCents: parseAppointmentExtraPriceInput(selection.amountEuros) ?? undefined,
      };
    });
    if (incompleteVariableExtra) {
      setIsExtrasOpen(true);
      window.setTimeout(() => {
        document.getElementById(`edit-appointment-extra-amount-${incompleteVariableExtra.extraId}`)?.focus();
      }, 0);
      toast({
        title: "Valor de Extra inválido",
        description: "Indique um valor superior a zero para cada Extra variável.",
        variant: "destructive",
      });
      return;
    }

    isSavingRef.current = true;
    setIsSaving(true);
    try {
      const savedResponse = await apiRequest("PATCH", `/api/appointments/${appointment.id}`, {
        expectedEditRevision: editRevision.current,
        startTime: startTimeChanged ? newStartTime : appointment.startTime,
        ...(parsedBarberId !== appointment.barberId ? { barberId: parsedBarberId } : {}),
        ...(parsedServiceId === appointment.serviceId ? {} : {
          serviceId: parsedServiceId,
          serviceMode: serviceId === "custom" ? "custom" : "existing",
        }),
        allowOutsideHours: allowOutsideHours && selectedIsOutsideHours,
        ...(!isRecurring && extrasChanged ? { extras: extrasPayload } : {}),
        ...(serviceId === "custom" && customServiceName.trim() !== appointment.serviceNameSnapshot
          ? { customServiceName: customServiceName.trim() } : {}),
        ...(serviceId === "custom" && parsedCustomDuration !== appointment.durationMinutes
          ? { customDurationMinutes: parsedCustomDuration } : {}),
        ...((serviceId === "custom" || showExistingPriceTerms) && priceCents !== originalPrice
          ? { servicePriceCents: priceCents } : {}),
      }, appointment.locationId ? { headers: locationHeaders(appointment.locationId) } : undefined);
      applySavedAppointments(queryClient, [await savedResponse.json()], timeZone);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/appointments"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/appointments/public"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] }),
      ]);
      setSaved(true);
      setOpen(false);
    } catch (err: any) {
      toast({
        title: "Erro",
        description: err.message || "Não foi possível atualizar a marcação.",
        variant: "destructive",
      });
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {saved && <p role="status" className="col-span-2 w-full text-sm text-green-300">Marcação guardada.</p>}
      <DialogTrigger asChild>
        <Button data-testid="appointment-action-edit" disabled={disabled} size="sm" variant="gold" className="h-11 text-sm">
          <Pencil className="mr-1 h-3.5 w-3.5" /> Editar
        </Button>
      </DialogTrigger>
      <DialogContent
        mobileViewportAware
        aria-busy={isSaving}
        className="w-[calc(100vw-1rem)] overflow-y-auto border-white/10 bg-card text-white sm:max-w-lg"
      >
        <DialogHeader><DialogTitle>Editar marcação</DialogTitle></DialogHeader>
        <div className="space-y-4 pt-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Data</Label>
              <ScheduleField aria-label="Data" type="date" value={dateValue} onValueChange={(next) => setDateValue(next)} />
            </div>
            <div className="space-y-2">
              <Label>Hora</Label>
              <Select value={timeValue} onValueChange={setTimeValue}>
                <SelectTrigger
                  aria-label="Hora"
                  className="border-white/10 bg-background text-white focus:ring-primary"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-[70] max-h-[min(20rem,70dvh)] border-white/10 bg-card text-white">
                  {timeOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-background/50 px-3 py-3">
            <div>
              <Label htmlFor="edit-outside-hours" className="cursor-pointer text-sm font-medium">Permitir marcação fora do horário habitual</Label>
              <p className="text-xs text-gray-500">Ative apenas se o barbeiro puder atender fora do horário habitual.</p>
            </div>
            <Switch id="edit-outside-hours" checked={allowOutsideHours} onCheckedChange={setAllowOutsideHours} />
          </div>
          <div className="space-y-2">
            <Label>Barbeiro</Label>
            <Select value={barberId} onValueChange={setBarberId}
              disabled={!canReassign || isSaving || checkingFailed || !schedulesReady}>
              <SelectTrigger aria-label="Barbeiro" className="bg-background border-white/10 text-white">
                <SelectValue placeholder="Escolher barbeiro" />
              </SelectTrigger>
              <SelectContent className="bg-card border-white/10 text-white">
                {!barberAvailable && (
                  <SelectItem value={barberId} disabled>{selectedBarber?.name ?? "Barbeiro indisponível"}</SelectItem>
                )}
                {availableBarbers.map((barber) => <SelectItem key={barber.id} value={String(barber.id)}>{barber.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {selectionIssue && (
              <p role="status" className={cn("text-xs", checkingFailed || schedulesReady ? "text-red-300" : "text-gray-300")}>
                {selectionIssue}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label>Serviço</Label>
            <Select
              value={serviceId}
              onValueChange={setServiceId}
            >
              <SelectTrigger aria-label="Serviço" className="bg-background border-white/10 text-white"><SelectValue placeholder="Escolher serviço" /></SelectTrigger>
              <SelectContent className="bg-card border-white/10 text-white">
                {canUseNoService && <SelectItem value="none">Sem serviço</SelectItem>}
                {isCustomAppointment && <SelectItem value="custom">{appointment.serviceNameSnapshot || "Serviço personalizado"}</SelectItem>}
                {serviceList.map((service) => {
                  const duration = service.id === appointment.serviceId ? originalDuration : service.duration;
                  return (
                    <SelectItem key={service.id} value={String(service.id)} disabled={service.isActive === false}>
                      {service.name}{duration ? ` · ${duration} min` : ""}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>
          {serviceId === "custom" && (
            <div className="grid gap-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="edit-custom-service-name">Descrição do serviço</Label>
                <Input
                  id="edit-custom-service-name"
                  value={customServiceName}
                  maxLength={100}
                  onChange={(event) => setCustomServiceName(event.target.value)}
                  className="border-white/10 bg-background text-white"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-custom-duration">Duração (min)</Label>
                <Input
                  id="edit-custom-duration"
                  type="number"
                  min="1"
                  max="720"
                  value={customDuration}
                  onChange={(event) => setCustomDuration(event.target.value)}
                  className="border-white/10 bg-background text-white"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-custom-price">Preço (€)</Label>
                <Input
                  id="edit-custom-price"
                  inputMode="decimal"
                  value={priceValue}
                  onChange={(event) => setPriceValue((current) => normalizeMoneyInput(event.target.value, current))}
                  onBlur={() => setPriceValue((current) => formatMoneyInputOnBlur(current, { maxCents: 1_000_000 }))}
                  className="border-white/10 bg-background text-white"
                />
              </div>
            </div>
          )}
          {showExistingPriceTerms && (
            <div className="space-y-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3">
              <div>
                <p className="font-semibold text-amber-100">Preço específico desta marcação</p>
                <p className="text-xs text-amber-100/75">
                  {selectedIsOutsideHours
                    ? "O servidor voltará a validar o horário, o preço e os conflitos ao guardar."
                    : "Este valor é próprio da marcação e não altera o preço do serviço no catálogo."}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-white/10 bg-background/40 p-3 text-sm">
                  <p className="text-xs text-gray-400">Preço habitual</p>
                  <p className="mt-1 font-semibold">{selectedService?.price != null ? `${(selectedService.price / 100).toFixed(2).replace(".", ",")} €` : "—"}</p>
                </div>
                <div className="space-y-2">
                  <Label>Preço desta marcação (€)</Label>
                  <Input
                    inputMode="decimal"
                    value={priceValue}
                    onChange={(event) => setPriceValue((current) => normalizeMoneyInput(event.target.value, current))}
                    onBlur={() => setPriceValue((current) => formatMoneyInputOnBlur(current, { maxCents: 1_000_000 }))}
                    className="border-white/10 bg-background text-white"
                  />
                </div>
              </div>
            </div>
          )}
          {!isRecurring && <Collapsible
            open={isExtrasOpen}
            onOpenChange={setIsExtrasOpen}
            className={cn(
              "overflow-hidden rounded-xl border bg-background/30",
              incompleteVariableExtra ? "border-amber-400/40" : "border-white/10",
            )}
            data-testid="appointment-extras-editor"
          >
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex min-h-14 w-full items-center justify-between gap-3 px-3 py-3 text-left transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                data-testid="appointment-extras-editor-trigger"
              >
                <span className="min-w-0">
                  <span className="block font-semibold text-white">{extrasHeading}</span>
                  {incompleteVariableExtra && (
                    <span className="mt-1 flex items-center gap-1.5 text-xs font-medium text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      Valor por completar
                    </span>
                  )}
                </span>
                <ChevronDown className={cn("h-5 w-5 shrink-0 text-gray-400 transition-transform", isExtrasOpen && "rotate-180")} />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-3 border-t border-white/10 p-3" data-testid="appointment-extras-editor-content">
              <p className="text-xs text-gray-400">Os valores guardados só mudam quando altera explicitamente a seleção.</p>
              {isLoadingExtras ? (
                <p className="text-xs text-gray-500">A carregar Extras...</p>
              ) : visibleExtraDefinitions.length === 0 && missingSelectedExtras.length === 0 ? (
                <p className="text-xs text-gray-500">Não existem Extras disponíveis nesta localização.</p>
              ) : (
                <div className="space-y-2">
                {visibleExtraDefinitions.map((extra) => {
                  const selection = selectedExtras.find((candidate) => candidate.extraId === extra.id);
                  const existing = existingExtrasByDefinitionId.get(extra.id);
                  const selected = Boolean(selection);
                  const displayedFixedAmount = existing?.amountCentsSnapshot ?? extra.amountCents;
                  return (
                    <div key={extra.id} className="space-y-2 rounded-lg border border-white/10 bg-card/60 p-3">
                      <label htmlFor={`edit-appointment-extra-${extra.id}`} className="flex min-h-6 cursor-pointer items-start gap-3">
                        <Checkbox
                          id={`edit-appointment-extra-${extra.id}`}
                          checked={selected}
                          onCheckedChange={(checked) => setSelectedExtras((current) => checked
                            ? current.some((candidate) => candidate.extraId === extra.id)
                              ? current
                              : [...current, { extraId: extra.id, amountEuros: "" }]
                            : current.filter((candidate) => candidate.extraId !== extra.id))}
                          aria-label={`Selecionar Extra ${extra.name}`}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm text-gray-200">{existing?.nameSnapshot ?? extra.name}</span>
                          {!extra.isActive && (
                            <span className="mt-0.5 block text-[11px] text-amber-300">Inativo · pode remover, mas não voltar a adicionar</span>
                          )}
                        </span>
                        <span className="shrink-0 text-sm font-semibold text-primary">
                          {extra.pricingMode === "fixed" && displayedFixedAmount
                            ? formatAppointmentPrice(displayedFixedAmount)
                            : "Variável"}
                        </span>
                      </label>
                      {selected && extra.pricingMode === "variable" && (
                        <div className="space-y-1.5 pl-7">
                          <Label htmlFor={`edit-appointment-extra-amount-${extra.id}`} className="text-xs text-gray-300">
                            Valor (€)
                          </Label>
                          <Input
                            id={`edit-appointment-extra-amount-${extra.id}`}
                            inputMode="decimal"
                            value={selection?.amountEuros ?? ""}
                            disabled={!extra.isActive}
                            onChange={(event) => setSelectedExtras((current) => current.map((candidate) =>
                              candidate.extraId === extra.id
                                ? {
                                    ...candidate,
                                    amountEuros: normalizeMoneyInput(event.target.value, candidate.amountEuros),
                                  }
                                : candidate))}
                            onBlur={() => setSelectedExtras((current) => current.map((candidate) =>
                              candidate.extraId === extra.id
                                ? {
                                    ...candidate,
                                    amountEuros: formatMoneyInputOnBlur(candidate.amountEuros, {
                                      minCents: 1,
                                      maxCents: 1_000_000,
                                    }),
                                  }
                                : candidate))}
                            aria-label={`Valor do Extra ${extra.name}`}
                            className="h-10 border-white/10 bg-background text-white"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
                {missingSelectedExtras.map((extra) => (
                  <div key={extra.extraDefinitionId} className="rounded-lg border border-amber-400/20 bg-amber-400/5 p-3">
                    <label htmlFor={`edit-appointment-extra-missing-${extra.extraDefinitionId}`} className="flex cursor-pointer items-start gap-3">
                      <Checkbox
                        id={`edit-appointment-extra-missing-${extra.extraDefinitionId}`}
                        checked
                        onCheckedChange={(checked) => {
                          if (!checked) setSelectedExtras((current) => current.filter((candidate) => candidate.extraId !== extra.extraDefinitionId));
                        }}
                        aria-label={`Remover Extra ${extra.nameSnapshot}`}
                      />
                      <span className="min-w-0 flex-1 text-sm text-gray-200">
                        {extra.nameSnapshot}
                        <span className="mt-0.5 block text-[11px] text-amber-300">Indisponível no catálogo · apenas pode remover</span>
                      </span>
                      <span className="shrink-0 text-sm font-semibold text-primary">{formatAppointmentPrice(extra.amountCentsSnapshot)}</span>
                    </label>
                  </div>
                ))}
                </div>
              )}
            </CollapsibleContent>
          </Collapsible>}
          {proposedServicePriceCents != null && (
            <div className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm" data-testid="appointment-edit-total">
              <div className="flex justify-between gap-4 text-gray-300">
                <span>Serviço</span>
                <span className="shrink-0">{formatAppointmentPrice(proposedServicePriceCents)}</span>
              </div>
              <div className="flex justify-between gap-4 border-t border-white/10 pt-2 font-bold text-white">
                <span>Total</span>
                <span className="shrink-0 text-primary">{formatAppointmentPrice(proposedServicePriceCents + proposedExtrasTotalCents)}</span>
              </div>
            </div>
          )}
          <Button
            data-testid="edit-appointment-save"
            variant="gold"
            className="w-full"
            disabled={isSaving || !!selectionIssue}
            onClick={handleSave}
          >
            {isSaving ? "A guardar..." : "Guardar alterações"}
          </Button>
        </div>
        <MutationPendingOverlay active={isSaving} label="A guardar marcação..." logoUrl={locationLogoUrl} />
      </DialogContent>
    </Dialog>
  );
}

function getPaymentMethodLabel(paymentMethod?: AppointmentPaymentMethod | null) {
  if (paymentMethod === "cash") return "Dinheiro";
  if (paymentMethod === "card") return "Multibanco";
  if (paymentMethod === "voucher") return "Vale/Cupão";
  if (paymentMethod === "gift") return "Oferta";
  return "Por confirmar";
}

function getStatusTimingMessage(appointment: AdminAppointment, status: AppointmentStatus) {
  const now = new Date();
  const start = parseISO(appointment.startTime);

  if (status === "completed") {
    return getAppointmentCompletionTimingError({
      startTime: start,
      durationMinutes: appointment.durationMinutes,
    }, now) ?? "";
  }

  if (status === "no_show" && start.getTime() > now.getTime()) {
    return "Só pode marcar falta depois da hora da marcação.";
  }

  return "";
}

function ConfirmAction({
  children,
  title,
  description,
  confirmLabel = "Confirmar",
  confirmClassName = "",
  onConfirm,
}: {
  children: ReactNode;
  title: string;
  description: string;
  confirmLabel?: string;
  confirmClassName?: string;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent className="border-white/10 bg-card text-white">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-gray-400">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-white/10 bg-background text-white hover:bg-white/10">
            Voltar
          </AlertDialogCancel>
          <AlertDialogAction className={confirmClassName} onClick={() => void onConfirm()}>
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function AppointmentDetailsDialog({
  appointment,
  open,
  onOpenChange,
  barbers,
  services,
  availabilityRows,
  shopAvailabilityRows,
  editContext,
  bookingSlotIntervalMinutes,
  toast,
  getBarberName,
  getServiceName,
  getStatusLabel,
  getStatusClass,
  onOpenHistory,
  onMove,
  onStatusChange,
  onBlockCustomer,
  canManageSchedule,
  canEditAppointment = canManageSchedule,
  canBlockCustomer = canManageSchedule,
  canManageAppointment,
  canViewCustomer = canManageAppointment,
  canManageCustomerNotes = canManageAppointment,
  canChangeStatus = canManageAppointment,
  canCancelAppointment = canManageAppointment,
  pendingAction = null,
  locationLogoUrl,
}: {
  appointment: AdminAppointment | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  barbers?: Array<{ id: number; name: string; serviceIds?: number[] | null; isVisible?: boolean | null }>;
  services?: ServiceListItem[];
  availabilityRows?: AvailabilityRow[];
  shopAvailabilityRows?: ShopAvailabilityRow[];
  editContext: EditContext;
  bookingSlotIntervalMinutes: BookingSlotIntervalMinutes;
  toast: ReturnType<typeof useToast>["toast"];
  getBarberName: (id: number) => string;
  getServiceName: (id?: number | null) => string;
  getStatusLabel: (status: string) => string;
  getStatusClass: (status: string) => string;
  onOpenHistory: (appointment: AdminAppointment) => void;
  onMove: (appointment: AdminAppointment) => void;
  onStatusChange: (
    appointmentId: number,
    status: AppointmentStatus,
    options?: { onSuccess?: () => void; paymentMethod?: AppointmentPaymentMethod },
  ) => void;
  onBlockCustomer: (appointment: AdminAppointment) => Promise<boolean | void>;
  canManageSchedule: boolean;
  canEditAppointment?: boolean;
  canBlockCustomer?: boolean;
  canManageAppointment: boolean;
  canViewCustomer?: boolean;
  canManageCustomerNotes?: boolean;
  canChangeStatus?: boolean;
  canCancelAppointment?: boolean;
  pendingAction?: AppointmentMutationPendingAction | null;
  locationLogoUrl?: string | null;
}) {
  const [customerNotes, setCustomerNotes] = useState("");
  const [customerNotesUpdatedAt, setCustomerNotesUpdatedAt] = useState<string | null>(null);
  const [savedNotes, setSavedNotes] = useState("");
  const [notesLoadFailed, setNotesLoadFailed] = useState(false);
  const [isLoadingCustomerNotes, setIsLoadingCustomerNotes] = useState(false);
  const [isSavingCustomerNotes, setIsSavingCustomerNotes] = useState(false);
  const [isPaymentDialogOpen, setIsPaymentDialogOpen] = useState(false);
  const isAppointmentMutationPending = Boolean(
    pendingAction && appointment && pendingAction.appointmentId === appointment.id,
  );

  useEffect(() => {
    if (!open || !canViewCustomer || (!appointment?.customerPhone && !appointment?.customerEmail)) {
      setCustomerNotes("");
      setSavedNotes("");
      setCustomerNotesUpdatedAt(null);
      return;
    }

    let isMounted = true;
    const loadCustomerNotes = async () => {
      setNotesLoadFailed(false);
      setIsLoadingCustomerNotes(true);
      try {
        const res = await apiFetch(
          `/api/admin/customers/history?appointmentId=${appointment.id}`,
          appointment.locationId ? { headers: locationHeaders(appointment.locationId) } : undefined,
        );
        if (!res.ok) throw new Error("Não foi possível carregar as notas.");
        const data = await res.json();
        if (!isMounted) return;
        setCustomerNotes(data.notes?.notes || "");
        setSavedNotes(data.notes?.notes || "");
        setCustomerNotesUpdatedAt(data.notes?.updatedAt || null);
      } catch {
        if (!isMounted) return;
        setNotesLoadFailed(true);
        setSavedNotes("");
        setCustomerNotes("");
        setCustomerNotesUpdatedAt(null);
      } finally {
        if (isMounted) setIsLoadingCustomerNotes(false);
      }
    };

    loadCustomerNotes();
    return () => {
      isMounted = false;
    };
  }, [appointment?.customerEmail, appointment?.customerPhone, appointment?.id, appointment?.locationId, canViewCustomer, open]);

  const handleSaveCustomerNotes = async () => {
    if (!appointment || (!appointment.customerPhone && !appointment.customerEmail)) return;
    if (notesLoadFailed || isLoadingCustomerNotes || isSavingCustomerNotes) return;
    setIsSavingCustomerNotes(true);
    try {
      const res = await apiRequest("PATCH", "/api/admin/customers/notes", {
        appointmentId: appointment.id,
        notes: customerNotes,
      }, appointment.locationId ? { headers: locationHeaders(appointment.locationId) } : undefined);
      const savedNote = await res.json();
      setCustomerNotes(savedNote.notes || "");
      setSavedNotes(savedNote.notes || "");
      setCustomerNotesUpdatedAt(savedNote.updatedAt || null);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Notas guardadas", description: "As notas internas do cliente foram atualizadas." });
    } catch (err: any) {
      toast({
        title: "Erro",
        description: err.message || "Não foi possível guardar as notas.",
        variant: "destructive",
      });
    } finally {
      setIsSavingCustomerNotes(false);
    }
  };

  if (!appointment) {
    return <Dialog open={open} onOpenChange={onOpenChange} />;
  }
  if (isLegacyAgendaBlock(appointment)) {
    const starts = parseISO(appointment.startTime);
    const ends = getWeeklyAppointmentEnd(appointment);
    return <Dialog open={open} onOpenChange={(value) => { if (!isAppointmentMutationPending) onOpenChange(value); }}>
      <DialogContent className="w-[calc(100vw-1rem)] max-w-md overflow-y-auto" >
        <DialogHeader>
          <DialogTitle>Bloqueio anterior</DialogTitle>
          <DialogDescription>Período de indisponibilidade guardado no formato anterior da agenda.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 break-words text-sm">
          <p className="font-semibold">{appointment.customerName}</p>
          <p>{getBarberName(appointment.barberId)}</p>
          <p>{format(starts, "dd/MM/yyyy 'às' HH:mm", { locale: pt })} — {format(ends, "dd/MM/yyyy 'às' HH:mm", { locale: pt })}</p>
          <p>{appointment.status === "booked" ? "Bloqueio ativo" : "Bloqueio removido"}</p>
        </div>
        {appointment.status === "booked" && canCancelAppointment && appointment.canManage !== false && (
          <ConfirmAction title="Remover bloqueio?" description="O horário volta a ficar disponível se não existirem outras restrições." confirmLabel="Remover" onConfirm={async () => {
            onStatusChange(appointment.id, "cancelled", { onSuccess: () => onOpenChange(false) });
          }}>
            <Button disabled={isAppointmentMutationPending} variant="outline" className="text-destructive">Remover bloqueio</Button>
          </ConfirmAction>
        )}
      </DialogContent>
    </Dialog>;
  }

  const start = parseISO(appointment.startTime);
  const end = getWeeklyAppointmentEnd(appointment);
  const contactLinks = getAppointmentContactLinks(appointment.customerPhone);
  const serviceName = appointment.serviceNameSnapshot?.trim() || getServiceName(appointment.serviceId);
  const finalPrice = appointment.servicePriceCentsSnapshot
    ?? services?.find((service) => service.id === appointment.serviceId)?.price
    ?? 0;
  const appointmentExtras = [...(appointment.extras ?? [])]
    .sort((left, right) => left.position - right.position);
  const appointmentTotal = finalPrice + appointmentExtras.reduce(
    (total, extra) => total + extra.amountCentsSnapshot,
    0,
  );
  const completeDisabledMessage = getStatusTimingMessage(appointment, "completed");
  const noShowDisabledMessage = getStatusTimingMessage(appointment, "no_show");

  const handleOpenHistory = () => {
    onOpenChange(false);
    onOpenHistory(appointment);
  };

  const handleStatusChange = (status: AppointmentStatus) => {
    onStatusChange(appointment.id, status, { onSuccess: () => onOpenChange(false) });
  };

  const handleCompleteWithPayment = (paymentMethod: AppointmentPaymentMethod) => {
    onStatusChange(appointment.id, "completed", {
      paymentMethod,
      onSuccess: () => {
        setIsPaymentDialogOpen(false);
        onOpenChange(false);
      },
    });
  };

  const handleBlockCustomer = async () => {
    const completed = await onBlockCustomer(appointment);
    if (completed !== false) {
      onOpenChange(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        // The confirmation owns dismissal while its parent form is underneath it.
        if (!nextOpen && (isPaymentDialogOpen || isAppointmentMutationPending)) return;
        if (!nextOpen && (isSavingCustomerNotes || !confirmDiscard(customerNotes !== savedNotes))) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        mobileViewportAware
        aria-busy={isAppointmentMutationPending}
        className="w-[calc(100vw-1rem)] overflow-y-auto border-white/10 bg-card text-white sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>Detalhes da marcação</DialogTitle>
          <DialogDescription className="text-gray-400">
            {format(start, "dd/MM/yyyy", { locale: pt })} · {format(start, "HH:mm")} - {format(end, "HH:mm")}
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4 pt-2">
          <div className="rounded-2xl border border-white/10 bg-background/60 p-4 [overflow-wrap:anywhere]">
            <div className="flex items-start justify-between gap-3">
              <p className="text-2xl font-display font-bold text-primary">{format(start, "HH:mm")}</p>
              <span className={cn("shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide", getStatusClass(appointment.status))}>
                {getStatusLabel(appointment.status)}
              </span>
            </div>
            <h3 className="mt-1 text-lg font-bold text-white">{appointment.customerName}</h3>
            {canViewCustomer && (
              <p className="text-sm text-gray-400">
                {contactLinks.displayPhone || appointment.customerPhone || appointment.customerEmail}
              </p>
            )}

            <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div className="rounded-xl border border-white/10 bg-card px-3 py-2">
                <p className="text-xs uppercase tracking-widest text-gray-500">Barbeiro</p>
                <p className="mt-1 font-semibold text-white">{getBarberName(appointment.barberId)}</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-card px-3 py-2">
                <p className="text-xs uppercase tracking-widest text-gray-500">Serviço</p>
                <p className="mt-1 font-semibold text-white">{serviceName}</p>
                {appointment.manualOutsideHours && (
                  <span className="mt-2 inline-flex rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-200">
                    Marcação fora do horário
                  </span>
                )}
              </div>
              {canViewCustomer && appointment.status === "completed" && (
                <div className="rounded-xl border border-white/10 bg-card px-3 py-2 sm:col-span-2">
                  <p className="text-xs uppercase tracking-widest text-gray-500">Pagamento</p>
                  <p className="mt-1 font-semibold text-white">{getPaymentMethodLabel(appointment.paymentMethod)}</p>
                </div>
              )}
            </div>
            <div className="mt-3 space-y-2 rounded-xl border border-white/10 bg-card px-3 py-3 text-sm" data-testid="appointment-price-breakdown">
              {appointmentExtras.length > 0 && (
                <>
                  <div className="flex items-start justify-between gap-4">
                    <span className="min-w-0 break-words text-gray-300">Serviço</span>
                    <span className="shrink-0 font-medium text-white">{formatAppointmentPrice(finalPrice)}</span>
                  </div>
                  <p className="pt-1 text-xs uppercase tracking-widest text-gray-500">Extras</p>
                  {appointmentExtras.map((extra) => (
                    <div key={`${extra.extraDefinitionId}-${extra.position}`} className="flex items-start justify-between gap-4">
                      <span className="min-w-0 break-words text-gray-300">{extra.nameSnapshot}</span>
                      <span className="shrink-0 font-medium text-white">{formatAppointmentPrice(extra.amountCentsSnapshot)}</span>
                    </div>
                  ))}
                </>
              )}
              <div className={cn("flex items-center justify-between gap-4 font-bold", appointmentExtras.length > 0 && "border-t border-white/10 pt-2")}>
                <span className="text-white">Total</span>
                <span className="shrink-0 text-primary">{formatAppointmentPrice(appointmentTotal)}</span>
              </div>
            </div>
          </div>

          <div role="group" aria-label="Ações da marcação" className="grid grid-cols-2 gap-2 empty:hidden sm:flex sm:flex-wrap">
            {canEditAppointment && appointment.status === "booked" && (
              <EditAppointmentDialog
                appointment={appointment}
                barbers={barbers}
                services={services}
                availabilityRows={availabilityRows}
                shopAvailabilityRows={shopAvailabilityRows}
                editContext={editContext}
                bookingSlotIntervalMinutes={bookingSlotIntervalMinutes}
                toast={toast}
                disabled={isAppointmentMutationPending}
                locationLogoUrl={locationLogoUrl}
              />
            )}
            {canChangeStatus && appointment.status === "booked" && (
              <Button
                data-testid="appointment-action-complete"
                size="sm"
                variant="outline"
                onClick={() => setIsPaymentDialogOpen(true)}
                disabled={Boolean(completeDisabledMessage) || isAppointmentMutationPending}
                title={completeDisabledMessage || "Marcar como feita"}
                className="h-11 border-green-500/30 bg-green-500/10 text-sm text-green-300 hover:text-green-200 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <CheckCircle className="mr-1 h-3.5 w-3.5" /> Feita
              </Button>
            )}
            {canEditAppointment && appointment.status === "booked" && (
              <Button type="button" className="h-11" disabled={isAppointmentMutationPending}
                onClick={() => onMove(appointment)}>Mover marcação</Button>
            )}
            {canViewCustomer && contactLinks.tel && (
              <Button asChild size="sm" variant="outline" className="h-11 border-white/10 text-sm">
                <a href={contactLinks.tel}>
                  <Phone className="mr-1 h-3.5 w-3.5" /> Ligar
                </a>
              </Button>
            )}
            {canViewCustomer && <Button size="sm" variant="outline" onClick={handleOpenHistory} className="h-11 border-white/10 text-sm">
              <User className="mr-1 h-3.5 w-3.5" /> Histórico
            </Button>}
            {appointment.status === "booked" && (canChangeStatus || canCancelAppointment || canBlockCustomer) && (
              <div role="group" aria-label="Alterações de estado e bloqueio" className="col-span-full flex basis-full flex-wrap gap-1 border-t border-white/10 pt-2 [&_button]:grow sm:[&_button]:grow-0">
                {canChangeStatus && (
                  <Button
                    data-testid="appointment-action-no-show"
                    size="sm"
                    variant="ghost"
                    onClick={() => handleStatusChange("no_show")}
                    disabled={Boolean(noShowDisabledMessage) || isAppointmentMutationPending}
                    title={noShowDisabledMessage || "Marcar falta"}
                    className="h-11 text-sm text-rose-300 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Falta
                  </Button>
                )}
                {canCancelAppointment && (
                  <ConfirmAction title="Cancelar marcação?" description={`${appointment.customerName}: a marcação será cancelada e o horário ficará disponível, se elegível.`} confirmLabel="Cancelar marcação" confirmClassName="bg-destructive text-destructive-foreground hover:bg-destructive/90" onConfirm={async () => handleStatusChange("cancelled")}>
                    <Button data-testid="appointment-action-cancel" disabled={isAppointmentMutationPending} size="sm" variant="ghost" className="h-11 text-sm text-red-300 hover:text-red-200">
                      <XCircle className="mr-1 h-3.5 w-3.5" /> Cancelar
                    </Button>
                  </ConfirmAction>
                )}
                {canBlockCustomer && (
                  <ConfirmAction
                    title="Bloquear cliente?"
                    description={`${appointment.customerName} (${contactLinks.displayPhone || appointment.customerPhone}) deixa de conseguir fazer marcações online.`}
                    confirmLabel="Bloquear"
                    confirmClassName="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    onConfirm={handleBlockCustomer}
                  >
                    <Button data-testid="appointment-action-block-customer" disabled={isAppointmentMutationPending} size="sm" variant="ghost" className="h-11 text-sm text-red-300 hover:text-red-200">
                      Bloquear
                    </Button>
                  </ConfirmAction>
                )}
              </div>
            )}
          </div>

          {open && canViewCustomer && <>
            <AppointmentCommunicationPanel appointment={appointment} canRecordContact={canManageAppointment} />
            <NotificationOperations key={appointment.id} appointmentId={appointment.id} locationId={appointment.locationId} canEdit={canEditAppointment} />
          </>}

          {canViewCustomer ? (
          <div className="rounded-2xl border border-white/10 bg-background/50 p-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <Label className="text-sm font-semibold text-white">Notas internas</Label>
                <p className="mt-1 text-xs text-gray-400">
                  Preferências de atendimento e detalhes práticos. Não registe informação sensível ou dados de saúde.
                </p>
              </div>
              {customerNotesUpdatedAt && (
                <span className="text-[11px] text-gray-500">
                  {format(parseISO(customerNotesUpdatedAt), "dd/MM HH:mm")}
                </span>
              )}
            </div>
            {appointment.customerPhone || appointment.customerEmail ? (
              <>
                <Textarea
                  value={customerNotes}
                  onChange={(event) => setCustomerNotes(event.target.value)}
                  maxLength={1200}
                  disabled={!canManageCustomerNotes || notesLoadFailed || isLoadingCustomerNotes || isSavingCustomerNotes || isAppointmentMutationPending}
                  placeholder="Ex.: prefere máquina 0.5, costuma atrasar 10 min, quer sempre barba curta."
                  className="mt-3 min-h-[96px] scroll-mb-24 resize-y border-white/10 bg-card text-white placeholder:text-gray-600"
                />
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-xs text-gray-500">
                    {notesLoadFailed ? <span role="alert">Não foi possível carregar as notas. Reabra a marcação.</span> : isLoadingCustomerNotes ? "A carregar notas..." : `${customerNotes.length}/1200`}
                  </span>
                  {canManageCustomerNotes && (
                    <Button
                      type="button"
                      variant="gold"
                      size="sm"
                      onClick={handleSaveCustomerNotes}
                      disabled={notesLoadFailed || isLoadingCustomerNotes || isSavingCustomerNotes || isAppointmentMutationPending}
                      className="w-full sm:w-auto"
                    >
                      {isSavingCustomerNotes ? "A guardar..." : "Guardar notas"}
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <p className="mt-3 rounded-xl border border-white/10 bg-card px-3 py-2 text-sm text-gray-400">
                Adicione um telemóvel ou email à marcação para utilizar notas internas.
              </p>
            )}
          </div>
          ) : (
            <div className="rounded-2xl border border-white/10 bg-background/50 p-4 text-sm text-gray-400">
              Esta marcação pertence a outro barbeiro. Pode consultar o horário, o cliente e o serviço para coordenar a agenda, mas apenas o barbeiro responsável ou um administrador pode gerir os detalhes.
            </div>
          )}
        </div>
        <MutationPendingOverlay
          active={isAppointmentMutationPending && !isPaymentDialogOpen}
          logoUrl={locationLogoUrl}
          label={pendingAction?.status === "no_show"
            ? "A marcar falta..."
            : pendingAction?.status === "cancelled"
              ? "A cancelar marcação..."
              : "A atualizar marcação..."}
        />
      </DialogContent>
      <AlertDialog
        open={isPaymentDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && isAppointmentMutationPending) return;
          setIsPaymentDialogOpen(nextOpen);
        }}
      >
        <AlertDialogContent
          aria-busy={isAppointmentMutationPending}
          onKeyDownCapture={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            if (!isAppointmentMutationPending) setIsPaymentDialogOpen(false);
          }}
          className="overflow-hidden border-white/10 bg-card text-white"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Como foi pago?</AlertDialogTitle>
            <AlertDialogDescription className="text-gray-400">
              Esta escolha fica registada no relatório Excel e permite distinguir os pagamentos em dinheiro, Multibanco, vale/cupão e oferta.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AppointmentPaymentOptions
            onSelect={handleCompleteWithPayment}
            disabled={isAppointmentMutationPending}
            pendingValue={pendingAction?.status === "completed" ? pendingAction.paymentMethod : null}
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isAppointmentMutationPending} className="border-white/10 bg-background text-white hover:bg-white/10">
              Voltar
            </AlertDialogCancel>
          </AlertDialogFooter>
          <MutationPendingOverlay
            active={isAppointmentMutationPending}
            label="A processar pagamento..."
            logoUrl={locationLogoUrl}
          />
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
