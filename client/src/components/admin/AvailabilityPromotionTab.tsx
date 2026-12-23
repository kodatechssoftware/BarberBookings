import { schedulePopoverClass } from "@/components/ui/schedule-field";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CalendarDays,
  Check,
  Copy,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Instagram,
  Loader2,
  RefreshCw,
  Share2,
} from "lucide-react";
import { format } from "date-fns";
import { pt } from "date-fns/locale";
import { Button } from "@/components/ui/button-custom";
import { Calendar } from "@/components/ui/calendar";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useAvailabilitySocialCustomization } from "@/hooks/use-availability-social-customization";
import { usePublicAppointments } from "@/hooks/use-appointments";
import { usePublicBookingWindow } from "@/hooks/use-public-booking-window";
import { calendarTimeInTimeZone, dateKeyInTimeZone, getPromotionAvailableTimes, canBarberPerformService, type ServiceOption, type AvailabilityRow, type ShopAvailabilityRow } from "@/lib/availability";
import {
  AVAILABILITY_SOCIAL_FORMATS,
  AVAILABILITY_SOCIAL_TEMPLATES,
  GENERIC_AVAILABILITY_NOTE,
  availabilityCanvasToPng,
  formatAvailabilitySocialServiceLine,
  renderAvailabilitySocialImage,
  sanitizeAvailabilitySocialFileName,
  type AvailabilitySocialFormat,
  type AvailabilitySocialImageInput,
  type AvailabilitySocialTemplate,
} from "@/lib/availability-social-image";
import { resolveLocationLogoUrl } from "@/lib/branding";
import { useBusinessBranding } from "@/business/use-business-branding";
import { resolvePublicBookingUrl } from "@/lib/public-booking-link";
import { queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import type { ShopLocation } from "@shared/locations";
import { SUPPORTED_BOOKING_SLOT_INTERVAL_MINUTES, type BookingSlotIntervalMinutes } from "@shared/booking-slot-interval";
import AvailabilitySocialCustomizer from "@/components/admin/AvailabilitySocialCustomizer";

type PromotionBarber = {
  id: number;
  name: string;
  isVisible?: boolean | null;
  serviceIds?: number[] | null;
};

type PromotionService = {
  id: number;
  name: string;
  duration?: number;
  isVisible?: boolean | null;
  isActive?: boolean;
  bufferBeforeMinutes?: number | null;
  bufferAfterMinutes?: number | null;
};

type AvailabilityPromotionTabProps = {
  location?: ShopLocation;
  publicBaseUrl?: string;
  barbers?: PromotionBarber[];
  services?: PromotionService[];
  availabilityRows?: AvailabilityRow[];
  shopAvailabilityRows?: ShopAvailabilityRow[];
  hasAvailabilityInputError: boolean;
  bookingSlotIntervalMinutes?: BookingSlotIntervalMinutes;
  requestBooking?: boolean;
};

const MAX_SELECTED_SLOTS = 8;
const GENERIC_SERVICE = "generic";

function dateKeyToCalendarDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  return Number.isNaN(date.getTime()) ? null : date;
}

function addCalendarDays(value: string, days: number) {
  const date = dateKeyToCalendarDate(value);
  if (!date) return value;
  date.setDate(date.getDate() + days);
  return format(date, "yyyy-MM-dd");
}

function capitalize(value: string) {
  return value ? `${value.charAt(0).toUpperCase()}${value.slice(1)}` : value;
}

function formatPromotionDate(value: string, timeZone: string) {
  const date = dateKeyToCalendarDate(value);
  if (!date) return value;
  return capitalize(new Intl.DateTimeFormat("pt-PT", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(date));
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function copyTextWithFallback(value: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to the selection-based browser fallback.
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

export default function AvailabilityPromotionTab({
  location,
  publicBaseUrl,
  barbers,
  services,
  availabilityRows,
  shopAvailabilityRows,
  hasAvailabilityInputError,
  bookingSlotIntervalMinutes,
  requestBooking = false,
}: AvailabilityPromotionTabProps) {
  const { toast } = useToast();
  const branding = useBusinessBranding();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bookingLinkRef = useRef<HTMLInputElement>(null);
  const hasInitializedSlots = useRef(false);
  const [selectedDateKey, setSelectedDateKey] = useState("");
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [visibleCalendarMonth, setVisibleCalendarMonth] = useState<Date>();
  const [selectedServiceId, setSelectedServiceId] = useState(GENERIC_SERVICE);
  const [selectedBarberId, setSelectedBarberId] = useState("all");
  const [selectedSlots, setSelectedSlots] = useState<string[]>([]);
  const [lastSlotExpiry, setLastSlotExpiry] = useState(0);
  const [title, setTitle] = useState("Vagas disponíveis");
  const [imageFormat, setImageFormat] = useState<AvailabilitySocialFormat>("story");
  const [preview, setPreview] = useState<{ input: AvailabilitySocialImageInput; error?: string }>();
  const [isInstagramPreparationOpen, setIsInstagramPreparationOpen] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [storyDownloaded, setStoryDownloaded] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const exportLock = useRef(false);
  const {
    settings: visualSettings,
    backgroundImageUrl,
    presets,
    selectedPresetId,
    isBackgroundProcessing,
    updateSettings: updateVisualSettings,
    importBackground,
    removeBackground,
    savePreset,
    updatePreset,
    selectPreset,
    setDefaultPreset,
    deletePreset,
    resetToOriginal,
  } = useAvailabilitySocialCustomization(location?.id ? `location-${location.id}` : "no-location");
  const template = visualSettings.template;

  const {
    data: bookingWindow,
    isLoading: isLoadingBookingWindow,
    isError: isBookingWindowError,
  } = usePublicBookingWindow();
  const tomorrowDateKey = bookingWindow ? addCalendarDays(bookingWindow.today, 1) : "";
  const canSelectTomorrow = Boolean(bookingWindow && tomorrowDateKey <= bookingWindow.maxDate);

  const visibleBarbers = useMemo(
    () => (barbers ?? []).filter((barber) => barber.isVisible !== false),
    [barbers],
  );
  const visibleServices = useMemo(
    () => (services ?? []).filter((service) => service.isVisible !== false && service.isActive !== false && Number.isFinite(Number(service.duration)) && Number(service.duration) > 0),
    [services],
  );

  useEffect(() => {
    if (!bookingWindow || (selectedDateKey >= bookingWindow.today && selectedDateKey <= bookingWindow.maxDate)) return;
    setSelectedDateKey(bookingWindow.today);
    setVisibleCalendarMonth(dateKeyToCalendarDate(bookingWindow.today) ?? undefined);
    setTitle("Vagas de hoje");
  }, [bookingWindow, selectedDateKey]);

  useEffect(() => {
    if (services && selectedServiceId !== GENERIC_SERVICE && !visibleServices.some((service) => String(service.id) === selectedServiceId)) {
      setSelectedServiceId(GENERIC_SERVICE);
    }
  }, [selectedServiceId, services, visibleServices]);

  useEffect(() => {
    if (selectedBarberId === "all" || visibleBarbers.some((barber) => String(barber.id) === selectedBarberId)) return;
    setSelectedBarberId("all");
  }, [selectedBarberId, visibleBarbers]);

  const selectedService = visibleServices.find((service) => String(service.id) === selectedServiceId);
  const selectedBarber = visibleBarbers.find((barber) => String(barber.id) === selectedBarberId);
  const selectedDate = useMemo(() => dateKeyToCalendarDate(selectedDateKey), [selectedDateKey]);
  const timeZone = location?.timezone || "Europe/Lisbon";
  const locationId = location?.id;
  const inputsReady = Boolean(barbers && services && availabilityRows && shopAvailabilityRows && bookingSlotIntervalMinutes);
  const canQueryAvailability = Boolean(location?.isActive && locationId && bookingWindow
    && selectedDateKey >= bookingWindow.today && selectedDateKey <= bookingWindow.maxDate);
  const {
    data: appointments,
    isLoading: isLoadingAppointments,
    isFetching: isFetchingAppointments,
    isError: isAppointmentsError,
    dataUpdatedAt,
    refetch: refetchAppointments,
  } = usePublicAppointments({
    locationId,
    barberId: selectedBarberId === "all" ? undefined : selectedBarberId,
    // Include neighbouring days so a booking that crosses midnight can still block a start.
    startDate: selectedDateKey ? addCalendarDays(selectedDateKey, -1) : undefined,
    endDate: selectedDateKey ? addCalendarDays(selectedDateKey, 1) : undefined,
    enabled: canQueryAvailability,
    refetchInterval: 30_000,
  });

  const hasAvailabilityError = isAppointmentsError || isBookingWindowError || hasAvailabilityInputError;
  const hasAvailability = canQueryAvailability && inputsReady && !hasAvailabilityError && appointments !== undefined;
  const availabilityAsOf = Math.max(lastSlotExpiry, dataUpdatedAt);
  const availableSlots = useMemo(() => {
    if (!hasAvailability || !selectedDate || appointments === undefined) return [];
    const now = new Date();
    if (selectedDateKey < dateKeyInTimeZone(now, timeZone)) return [];
    const candidates = selectedServiceId === GENERIC_SERVICE ? visibleServices : selectedService ? [selectedService] : [];
    const bookableServices: ServiceOption[] = candidates.map((service) => ({
      id: service.id,
      duration: Number(service.duration),
      bufferBeforeMinutes: service.bufferBeforeMinutes ?? undefined,
      bufferAfterMinutes: service.bufferAfterMinutes ?? undefined,
    }));
    return getPromotionAvailableTimes(bookableServices, {
      selectedDate,
      selectedBarberId: selectedBarberId === "all" ? 0 : Number(selectedBarberId),
      visibleBarbers,
      availabilityRows,
      shopAvailabilityRows,
      existingAppointments: appointments,
      now,
      timeZone,
      slotIntervalMinutes: bookingSlotIntervalMinutes,
    });
  }, [appointments, availabilityAsOf, availabilityRows, bookingSlotIntervalMinutes, hasAvailability, selectedBarberId, selectedDate, selectedDateKey, selectedService, selectedServiceId, shopAvailabilityRows, timeZone, visibleBarbers, visibleServices]);

  const nextAvailableTime = availableSlots[0];
  useEffect(() => {
    if (!selectedDate || !nextAvailableTime || selectedDateKey !== dateKeyInTimeZone(new Date(), timeZone)) return;
    const nextStart = calendarTimeInTimeZone(selectedDate, nextAvailableTime, timeZone).getTime();
    const timer = window.setTimeout(() => setLastSlotExpiry(Date.now()), Math.max(0, nextStart - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextAvailableTime, selectedDate, selectedDateKey, timeZone]);

  useEffect(() => {
    if (!hasAvailability) return;
    setSelectedSlots((current) => {
      if (!hasInitializedSlots.current && availableSlots.length > 0) {
        hasInitializedSlots.current = true;
        return availableSlots.slice(0, Math.min(6, MAX_SELECTED_SLOTS));
      }
      const valid = current.filter((slot) => availableSlots.includes(slot));
      return valid.length === current.length ? current : valid;
    });
  }, [availableSlots, hasAvailability]);

  const selectedAvailableSlots = useMemo(() => {
    const valid = selectedSlots.filter((slot) => availableSlots.includes(slot));
    return valid.length === selectedSlots.length ? selectedSlots : valid;
  }, [availableSlots, selectedSlots]);
  const isAvailabilitySelectionPending = !hasAvailabilityError && (
    isLoadingBookingWindow || (canQueryAvailability && (!inputsReady || isLoadingAppointments))
  );

  const dateLabel = formatPromotionDate(selectedDateKey, timeZone);
  const businessName = location?.name?.trim() || branding.name;
  const logoUrl = resolveLocationLogoUrl(location?.logoUrl, branding.logoUrl);
  const publicBookingUrl = useMemo(
    () => resolvePublicBookingUrl(
      publicBaseUrl,
      typeof window === "undefined" ? "" : window.location.origin,
      location?.slug,
    ),
    [location?.slug, publicBaseUrl],
  );
  const imageInput = useMemo<AvailabilitySocialImageInput>(() => ({
    format: imageFormat,
    template,
    businessName,
    logoUrl,
    title: title.trim() || "Vagas disponíveis",
    dateLabel,
    serviceName: selectedService?.name ?? null,
    professionalName: selectedBarber?.name || "",
    slots: selectedAvailableSlots,
    visual: { ...visualSettings, backgroundImageUrl },
  }), [backgroundImageUrl, businessName, dateLabel, imageFormat, logoUrl, selectedBarber?.name, selectedService?.name, selectedAvailableSlots, template, title, visualSettings]);
  const currentPreview = preview?.input === imageInput ? preview : undefined;
  const isRendering = !currentPreview;
  const renderError = currentPreview?.error;
  const imageActionsDisabled = !hasAvailability || selectedAvailableSlots.length === 0 || isRendering || isFetchingAppointments || exporting || Boolean(renderError);
  const currentImage = useRef(imageInput);
  currentImage.current = imageInput;

  useEffect(() => setLinkCopied(false), [publicBookingUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    void renderAvailabilitySocialImage(canvas, imageInput)
      .then((rendered) => {
        if (!cancelled && rendered) setPreview({ input: imageInput });
      })
      .catch((error) => {
        if (!cancelled) {
          setPreview({ input: imageInput, error: error instanceof Error ? error.message : "Não foi possível gerar a pré-visualização." });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [imageInput]);

  const setQuickDate = (kind: "today" | "tomorrow") => {
    if (!bookingWindow) return;
    if (kind === "today") {
      setSelectedDateKey(bookingWindow.today);
      setVisibleCalendarMonth(dateKeyToCalendarDate(bookingWindow.today) ?? undefined);
      setTitle("Vagas de hoje");
      return;
    }
    if (!canSelectTomorrow) return;
    setSelectedDateKey(tomorrowDateKey);
    setVisibleCalendarMonth(dateKeyToCalendarDate(tomorrowDateKey) ?? undefined);
    setTitle("Vagas de amanhã");
  };

  const selectCalendarDate = (date: Date | undefined) => {
    if (!date) return;
    setSelectedDateKey(format(date, "yyyy-MM-dd"));
    setVisibleCalendarMonth(date);
    setTitle("Vagas disponíveis");
    setIsCalendarOpen(false);
  };

  const toggleSlot = (slot: string) => {
    setExportError("");
    setSelectedSlots((current) => {
      if (current.includes(slot)) return current.filter((value) => value !== slot);
      if (current.length >= MAX_SELECTED_SLOTS) {
        toast({ title: "Limite de horários", description: `Pode divulgar até ${MAX_SELECTED_SLOTS} horários por imagem.` });
        return current;
      }
      return [...current, slot].sort((left, right) => left.localeCompare(right));
    });
  };

  const refreshAvailability = async (notify = true) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/barbers"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/services"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/barbers/availability"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/shop/availability"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/public-booking-window"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/multi-location/config"] }),
      ...(canQueryAvailability ? [refetchAppointments()] : []),
    ]);
    if (notify) toast({ title: "Vagas atualizadas", description: "A disponibilidade foi consultada novamente." });
  };

  const getPng = async () => {
    const canvas = canvasRef.current;
    if (imageActionsDisabled || !selectedDate || !canvas || !locationId || exportLock.current) throw new Error("A pré-visualização ainda não está pronta.");
    const expected = imageInput;
    exportLock.current = true;
    setExporting(true);
    setExportError("");
    const assertCurrent = () => {
      if (currentImage.current !== expected || canvasRef.current !== canvas) throw new Error("A seleção mudou. Reveja a pré-visualização.");
      if (expected.slots.some((slot) => calendarTimeInTimeZone(selectedDate, slot, timeZone).getTime() <= Date.now())) {
        setLastSlotExpiry(Date.now());
        throw new Error("Um dos horários selecionados já passou. Selecione outra vaga.");
      }
    };
    try {
      assertCurrent();
      const fetchCurrent = async (endpoint: string) => {
        const response = await apiFetch(endpoint, { cache: "no-store", headers: locationHeaders(locationId) });
        if (!response.ok) throw new Error("Não foi possível confirmar as vagas agora. Tente atualizar.");
        return response.json();
      };
      const params = new URLSearchParams({ startDate: addCalendarDays(selectedDateKey, -1), endDate: addCalendarDays(selectedDateKey, 1) });
      if (selectedBarberId !== "all") params.set("barberId", selectedBarberId);
      const [freshBarbers, freshServices, freshAvailability, freshShop, busy, freshWindow, config] = await Promise.all([
        fetchCurrent("/api/barbers?avatarMode=reference") as Promise<PromotionBarber[]>,
        fetchCurrent("/api/services") as Promise<PromotionService[]>,
        fetchCurrent("/api/barbers/availability?includeSpecialHours=true") as Promise<AvailabilityRow[]>,
        fetchCurrent("/api/shop/availability?includeSpecialHours=true") as Promise<ShopAvailabilityRow[]>,
        fetchCurrent("/api/appointments/public?" + params),
        fetchCurrent("/api/public-booking-window"),
        fetchCurrent("/api/multi-location/config"),
      ]);
      assertCurrent();
      if (!SUPPORTED_BOOKING_SLOT_INTERVAL_MINUTES.includes(config.bookingSlotIntervalMinutes) || typeof freshWindow.today !== "string" || typeof freshWindow.maxDate !== "string") throw new Error("Não foi possível confirmar as regras atuais de reserva.");
      const freshCandidates = freshServices.filter((service) => service.isVisible !== false && service.isActive !== false
        && Number(service.duration) > 0 && (selectedServiceId === GENERIC_SERVICE || String(service.id) === selectedServiceId));
      const valid = selectedDateKey < freshWindow.today || selectedDateKey > freshWindow.maxDate || selectedDateKey < dateKeyInTimeZone(new Date(),timeZone) ? [] : getPromotionAvailableTimes(freshCandidates.map((service) => ({
        id: service.id, duration: Number(service.duration), bufferBeforeMinutes: service.bufferBeforeMinutes ?? undefined, bufferAfterMinutes: service.bufferAfterMinutes ?? undefined,
      })), { selectedDate, selectedBarberId: selectedBarberId === "all" ? 0 : Number(selectedBarberId), visibleBarbers: freshBarbers.filter((barber) => barber.isVisible !== false),
        availabilityRows: freshAvailability, shopAvailabilityRows: freshShop, existingAppointments: busy, timeZone, now: new Date(), slotIntervalMinutes: config.bookingSlotIntervalMinutes });
      if (expected.slots.some((slot) => !valid.includes(slot))) {
        setSelectedSlots((current) => current.filter((slot) => valid.includes(slot)));
        void refreshAvailability(false);
        throw new Error("Uma das vagas deixou de estar disponível. Reveja a seleção antes de descarregar.");
      }
      // In the request-based Beauty flow, the server's real multi-service engine
      // is authoritative, even for an advertised single-service opening.
      if(requestBooking) {
        const unverified=new Set(expected.slots);
        const professionals=freshBarbers.filter((person)=>person.isVisible!==false && (selectedBarberId==="all"||String(person.id)===selectedBarberId));
        let queries=0;
        for(const service of freshCandidates){
          for(const person of professionals){
            if(!unverified.size) break;
            if(!canBarberPerformService(person,service.id)) continue;
            const possible=getPromotionAvailableTimes([{id:service.id,duration:Number(service.duration),bufferBeforeMinutes:service.bufferBeforeMinutes ?? undefined,bufferAfterMinutes:service.bufferAfterMinutes ?? undefined}],{selectedDate,selectedBarberId:person.id,visibleBarbers:[person],availabilityRows:freshAvailability,shopAvailabilityRows:freshShop,existingAppointments:busy,timeZone,now:new Date(),slotIntervalMinutes:config.bookingSlotIntervalMinutes});
            if(!possible.some(time=>unverified.has(time))) continue;
            if(++queries>20) throw new Error("Selecione um serviço ou profissional para confirmar as vagas desta imagem.");
            const response=await apiFetch("/api/appointment-requests/availability", {method:"POST",cache:"no-store",headers:{"Content-Type":"application/json",...locationHeaders(locationId)},body:JSON.stringify({date:selectedDateKey,executionMode:"sequential",services:[{serviceId:service.id,barberId:person.id}]})});
            if(!response.ok) throw new Error("Não foi possível confirmar a disponibilidade dos pedidos. Atualize as vagas.");
            const {starts}=await response.json() as {starts:string[]};
            for(const start of starts){
              const time=new Intl.DateTimeFormat("en-GB",{timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(start));
              unverified.delete(time);
            }
          }
          if(!unverified.size) break;
        }
        if(unverified.size){setSelectedSlots(current=>current.filter(time=>!unverified.has(time)));void refreshAvailability(false);throw new Error("Algumas vagas já não podem ser pedidas. Reveja a seleção.");}
      }
      assertCurrent();
      const png = await availabilityCanvasToPng(canvas);
      assertCurrent();
      return png;
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "Não foi possível validar a imagem.");
      throw error;
    } finally { exportLock.current = false; setExporting(false); }
  };

  const fileName = `${sanitizeAvailabilitySocialFileName(businessName)}-vagas-${selectedDateKey || "data"}-${imageFormat}.png`;
  const downloadImage = async () => {
    try {
      downloadBlob(await getPng(), fileName);
      toast({ title: "Imagem descarregada", description: "O PNG está pronto para publicar." });
      return true;
    } catch (error) {
      toast({ title: "Não foi possível descarregar", description: error instanceof Error ? error.message : "Tente novamente.", variant: "destructive" });
      return false;
    }
  };

  const copyBookingLink = async () => {
    const copied = Boolean(publicBookingUrl) && await copyTextWithFallback(publicBookingUrl);
    setLinkCopied(copied);
    if (copied) {
      toast({ title: "Link copiado", description: "Cole-o no sticker «Ligação» do Instagram." });
      return;
    }
    bookingLinkRef.current?.focus();
    bookingLinkRef.current?.select();
    toast({
      title: "Copie o link manualmente",
      description: "O navegador bloqueou a cópia automática. O link ficou selecionado.",
      variant: "destructive",
    });
  };

  const prepareInstagramStory = () => {
    setImageFormat("story");
    setLinkCopied(false);
    setStoryDownloaded(false);
    setIsInstagramPreparationOpen(true);
  };

  const downloadInstagramStory = async () => {
    setStoryDownloaded(await downloadImage());
  };

  const shareImage = async () => {
    try {
      const blob = await getPng();
      const file = new File([blob], fileName, { type: "image/png" });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: imageInput.title, text: `${dateLabel} · ${businessName}` });
        return;
      }
      downloadBlob(blob, fileName);
      toast({ title: "Partilha não disponível", description: "A imagem foi descarregada para poder partilhá-la manualmente." });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast({ title: "Não foi possível partilhar", description: error instanceof Error ? error.message : "Tente novamente.", variant: "destructive" });
    }
  };

  const importCustomBackground = async (file: File) => {
    try {
      const result = await importBackground(file);
      toast({
        title: "Imagem de fundo pronta",
        description: `Otimizada de ${(result.originalBytes / 1024 / 1024).toFixed(1)} MB para ${Math.max(1, Math.round(result.optimizedBytes / 1024))} KB.`,
      });
    } catch (error) {
      toast({ title: "Não foi possível importar a imagem", description: error instanceof Error ? error.message : "Tente outra imagem.", variant: "destructive" });
    }
  };

  const saveCustomPreset = (name: string) => {
    try {
      const preset = savePreset(name);
      toast({ title: "Modelo guardado", description: `«${preset.name}» fica disponível neste navegador.` });
    } catch (error) {
      toast({ title: "Não foi possível guardar", description: error instanceof Error ? error.message : "Tente novamente.", variant: "destructive" });
    }
  };

  const updateCustomPreset = async (id: string, name: string) => {
    try {
      const preset = await updatePreset(id, name);
      toast({ title: "Modelo atualizado", description: `As alterações a «${preset.name}» ficaram guardadas neste navegador.` });
    } catch (error) {
      toast({ title: "Não foi possível atualizar", description: error instanceof Error ? error.message : "Tente novamente.", variant: "destructive" });
    }
  };

  const setDefaultCustomPreset = (id: string) => {
    try {
      setDefaultPreset(id);
      toast({ title: "Modelo predefinido atualizado" });
    } catch (error) {
      toast({ title: "Não foi possível guardar", description: error instanceof Error ? error.message : "Tente novamente.", variant: "destructive" });
    }
  };

  const deleteCustomPreset = async (id: string) => {
    try {
      await deletePreset(id);
      toast({ title: "Modelo eliminado" });
    } catch (error) {
      toast({ title: "Não foi possível eliminar", description: error instanceof Error ? error.message : "Tente novamente.", variant: "destructive" });
    }
  };

  const noAvailability = hasAvailability && availableSlots.length === 0;
  const updatedAtLabel = dataUpdatedAt
    ? new Intl.DateTimeFormat("pt-PT", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone }).format(new Date(dataUpdatedAt))
    : null;

  return (
    <div className="space-y-6" data-testid="availability-promotion">
      <div>
        <h2 className="text-xl font-bold text-foreground">Divulgar vagas</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Escolha horários disponíveis para pedidos de marcação, personalize a imagem e descarregue-a. A confirmação depende da disponibilidade no momento em que o pedido for aprovado.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(360px,0.78fr)]">
        <div className="space-y-6">
          <Card className="border-border bg-card">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg text-foreground"><CalendarDays className="h-5 w-5 text-primary" /> 1. Escolher vagas</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-2">
                <Label>Data</Label>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-[auto_auto_minmax(190px,1fr)]">
                  <Button type="button" variant={selectedDateKey === bookingWindow?.today ? "gold" : "outline"} onClick={() => setQuickDate("today")} disabled={!bookingWindow}>Hoje</Button>
                  <Button type="button" variant={selectedDateKey === tomorrowDateKey ? "gold" : "outline"} onClick={() => setQuickDate("tomorrow")} disabled={!canSelectTomorrow}>Amanhã</Button>
                  <Popover open={isCalendarOpen} onOpenChange={(open) => {
                    setIsCalendarOpen(open);
                    if (open && selectedDate) setVisibleCalendarMonth(selectedDate);
                  }}>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        className="col-span-2 justify-start sm:col-span-1"
                        disabled={isLoadingBookingWindow || !bookingWindow}
                        aria-label="Escolher data"
                      >
                        <CalendarDays className="mr-2 h-4 w-4 text-primary" /> Escolher data
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent collisionPadding={8} align="start" className={schedulePopoverClass}>
                      <Calendar
                        mode="single"
                        selected={selectedDate ?? undefined}
                        month={visibleCalendarMonth}
                        onMonthChange={setVisibleCalendarMonth}
                        onSelect={selectCalendarDate}
                        fromMonth={bookingWindow ? dateKeyToCalendarDate(bookingWindow.today) ?? undefined : undefined}
                        toMonth={bookingWindow ? dateKeyToCalendarDate(bookingWindow.maxDate) ?? undefined : undefined}
                        disabled={(date) => {
                          if (!bookingWindow) return true;
                          const key = format(date, "yyyy-MM-dd");
                          return key < bookingWindow.today || key > bookingWindow.maxDate;
                        }}
                        initialFocus
                        locale={pt}
                        className="w-full rounded-md p-3"
                        classNames={{
                          day_selected: "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground focus:bg-primary focus:text-primary-foreground",
                          day_today: "border border-primary/60 text-primary",
                        }}
                      />
                    </PopoverContent>
                  </Popover>
                </div>
                {selectedDate && (
                  <p className="text-sm text-foreground" aria-live="polite" data-testid="promotion-selected-date">
                    Data selecionada: <span className="font-semibold text-primary">{capitalize(format(selectedDate, "EEEE, d 'de' MMMM 'de' yyyy", { locale: pt }))}</span>
                  </p>
                )}
                {isBookingWindowError && <p className="text-sm text-red-300">Não foi possível consultar as datas disponíveis para marcação.</p>}
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="promotion-service">Serviço (opcional)</Label>
                  <Select value={selectedServiceId} onValueChange={(value) => { hasInitializedSlots.current = true; setSelectedSlots([]); setSelectedServiceId(value); }}>
                    <SelectTrigger id="promotion-service"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={GENERIC_SERVICE}>Sem serviço específico</SelectItem>
                      {visibleServices.map((service) => <SelectItem key={service.id} value={String(service.id)}>{service.name} · {service.duration} min</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">Com serviço, mostramos só as vagas compatíveis. Sem serviço, basta que um serviço possa começar nesse horário.</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="promotion-barber">Profissional</Label>
                  <Select value={selectedBarberId} onValueChange={(value) => { hasInitializedSlots.current = true; setSelectedSlots([]); setSelectedBarberId(value); }}>
                    <SelectTrigger id="promotion-barber"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todos os profissionais</SelectItem>
                      {visibleBarbers.map((barber) => <SelectItem key={barber.id} value={String(barber.id)}>{barber.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="rounded-xl border border-border bg-background/40 p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-semibold text-foreground">Horários disponíveis</p>
                    <p className="text-xs text-muted-foreground">
                      {updatedAtLabel ? `Consulta atualizada às ${updatedAtLabel}.` : "A consultar disponibilidade atual…"} Selecione até {MAX_SELECTED_SLOTS}.
                    </p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={() => void refreshAvailability()} disabled={(!canQueryAvailability && !hasAvailabilityError) || isFetchingAppointments}>
                    <RefreshCw className={cn("mr-2 h-4 w-4", isFetchingAppointments && "animate-spin")} /> Atualizar vagas
                  </Button>
                </div>

                {isAvailabilitySelectionPending && <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> A consultar horários…</div>}
                {hasAvailabilityError && <div className="mt-4 flex items-center gap-2 text-sm text-red-300"><AlertCircle className="h-4 w-4" /> Não foi possível consultar as vagas. Tente atualizar.</div>}
                {location?.isActive === false && <p className="mt-4 text-sm text-muted-foreground">Esta localização não aceita marcações online.</p>}
                {noAvailability && <div className="mt-4 rounded-lg border border-amber-400/20 bg-amber-400/10 p-4 text-sm text-amber-100">{selectedService ? "Não existem vagas para esta combinação de data, serviço e profissional." : "Não existem vagas para os serviços reserváveis nesta data e para a seleção de profissionais."}</div>}
                {availableSlots.length > 0 && (
                  <div className="mt-4 grid grid-cols-2 gap-2 min-[380px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5" aria-label="Vagas disponíveis">
                    {availableSlots.map((slot) => {
                      const checked = selectedAvailableSlots.includes(slot);
                      return (
                        <label key={slot} className={cn("flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border px-2 py-2 text-sm font-semibold transition-colors", checked ? "border-primary bg-primary/15 text-primary" : "border-border bg-background text-foreground hover:border-white/30")}>
                          <Checkbox checked={checked} onCheckedChange={() => toggleSlot(slot)} aria-label={`Selecionar ${slot}`} />
                          {slot}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          <Card className="border-border bg-card">
            <CardHeader><CardTitle className="flex items-center gap-2 text-lg text-foreground"><ImageIcon className="h-5 w-5 text-primary" /> 2. Personalizar</CardTitle></CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="promotion-title">Título</Label>
                <Input id="promotion-title" value={title} maxLength={70} onChange={(event) => setTitle(event.target.value)} placeholder="Vagas disponíveis" />
                <p className="text-right text-xs text-muted-foreground">{title.length}/70</p>
              </div>

              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-gray-200">Modelo visual</legend>
                <div className="grid gap-3 sm:grid-cols-3">
                  {(Object.keys(AVAILABILITY_SOCIAL_TEMPLATES) as AvailabilitySocialTemplate[]).map((value) => {
                    const option = AVAILABILITY_SOCIAL_TEMPLATES[value];
                    const active = template === value;
                    return (
                      <button key={value} type="button" aria-pressed={active} onClick={() => updateVisualSettings({ template: value })} className={cn("relative min-h-24 rounded-xl border p-3 text-left transition-all", active ? "border-primary bg-primary/10" : "border-border bg-background/50 hover:border-white/30")}>
                        {active && <Check className="absolute right-3 top-3 h-4 w-4 text-primary" />}
                        <span className="block font-semibold text-foreground">{option.label}</span>
                        <span className="mt-1 block text-xs text-muted-foreground">{option.description}</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-gray-200">Formato</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(Object.keys(AVAILABILITY_SOCIAL_FORMATS) as AvailabilitySocialFormat[]).map((value) => {
                    const option = AVAILABILITY_SOCIAL_FORMATS[value];
                    const active = imageFormat === value;
                    return (
                      <button key={value} type="button" aria-pressed={active} onClick={() => setImageFormat(value)} className={cn("rounded-xl border p-3 text-left transition-all", active ? "border-primary bg-primary/10" : "border-border bg-background/50 hover:border-white/30")}>
                        <span className="font-semibold text-foreground">{option.label}</span>
                        <span className="ml-2 text-xs text-muted-foreground">{option.detail}</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <AvailabilitySocialCustomizer
                settings={visualSettings}
                presets={presets}
                selectedPresetId={selectedPresetId}
                isBackgroundProcessing={isBackgroundProcessing}
                onChange={updateVisualSettings}
                onImportBackground={importCustomBackground}
                onRemoveBackground={removeBackground}
                onSavePreset={saveCustomPreset}
                onUpdatePreset={updateCustomPreset}
                onSelectPreset={selectPreset}
                onSetDefaultPreset={setDefaultCustomPreset}
                onDeletePreset={deleteCustomPreset}
                onReset={resetToOriginal}
              />
            </CardContent>
          </Card>
        </div>

        <Card className="h-fit border-border bg-card xl:sticky xl:top-4">
          <CardHeader>
            <CardTitle className="text-lg text-foreground">3. Pré-visualizar e partilhar</CardTitle>
            <p className="text-xs text-muted-foreground">A pré-visualização usa exatamente os mesmos píxeis do PNG final.</p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className={cn("relative mx-auto overflow-hidden rounded-xl border border-border bg-black shadow-2xl", imageFormat === "story" ? "max-w-[360px]" : "max-w-[480px]")}>
              <canvas
                ref={canvasRef}
                aria-label={`Pré-visualização ${AVAILABILITY_SOCIAL_FORMATS[imageFormat].label}`}
                data-format={imageFormat}
                data-template={template}
                data-slot-count={selectedAvailableSlots.length}
                data-schedule-layout={visualSettings.scheduleLayout}
                data-custom-background={Boolean(visualSettings.backgroundImageId)}
                data-business-name={businessName}
                data-location-logo-url={logoUrl}
                className="block h-auto w-full"
              />
              {exportError && <p role="alert" className="mt-3 rounded-lg border border-destructive/30 p-3 text-sm text-foreground">{exportError}</p>}
              {(isRendering || isAvailabilitySelectionPending) && (
                <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/50 text-sm font-medium text-foreground">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" />
                  {isAvailabilitySelectionPending ? "A validar vagas…" : null}
                </div>
              )}
            </div>
            {renderError && <p className="text-sm text-red-300">{renderError}</p>}
            <div className="sr-only" aria-live="polite">
              {imageInput.title}. {imageInput.dateLabel}. {formatAvailabilitySocialServiceLine(imageInput.serviceName, imageInput.professionalName)}
              {" "}Horários: {selectedAvailableSlots.join(", ") || "nenhum selecionado"}.
              {!selectedService && selectedAvailableSlots.length > 0 && " " + GENERIC_AVAILABILITY_NOTE}
            </div>
            <Button
              type="button"
              variant="gold"
              size="lg"
              className="h-auto min-h-11 w-full whitespace-normal text-center"
              onClick={prepareInstagramStory}
              disabled={imageActionsDisabled}
            >
              <Instagram className="mr-2 h-5 w-5 shrink-0" /> Preparar Story para Instagram
            </Button>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
              <Button type="button" variant="gold" onClick={downloadImage} disabled={imageActionsDisabled}>
                <Download className="mr-2 h-4 w-4" /> Descarregar PNG
              </Button>
              <Button type="button" variant="outline" onClick={shareImage} disabled={imageActionsDisabled}>
                <Share2 className="mr-2 h-4 w-4" /> Partilhar
              </Button>
            </div>
            <Button type="button" variant="outline" className="w-full" onClick={() => void copyBookingLink()} disabled={!publicBookingUrl}>
              {linkCopied ? <Check className="mr-2 h-4 w-4 text-emerald-400" /> : <Copy className="mr-2 h-4 w-4" />}
              {linkCopied ? "Link copiado" : "Copiar link de marcação"}
            </Button>
            <p className="text-xs leading-relaxed text-muted-foreground">
              A partilha nativa depende do dispositivo. Quando não estiver disponível, a imagem é descarregada. A publicação nas redes sociais continua a ser manual.
            </p>
          </CardContent>
        </Card>
      </div>

      <Dialog open={isInstagramPreparationOpen} onOpenChange={setIsInstagramPreparationOpen}>
        <DialogContent mobileViewportAware className="max-w-xl overflow-y-auto border-border bg-card text-foreground">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-xl"><Instagram className="h-5 w-5 text-primary" /> Preparar Story para Instagram</DialogTitle>
            <DialogDescription className="text-left text-muted-foreground">
              Faça cada passo separadamente. O Instagram não permite adicionar automaticamente o link ao PNG.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <section className="rounded-xl border border-border bg-background/50 p-4">
              <p className="font-semibold text-foreground">1. Descarregar a imagem</p>
              <p className="mt-1 text-sm text-muted-foreground">O formato Story 1080 × 1920 está pronto para personalizar no Instagram.</p>
              <Button className="mt-3 w-full" variant="gold" onClick={() => void downloadInstagramStory()} disabled={imageActionsDisabled}>
                {storyDownloaded ? <Check className="mr-2 h-4 w-4" /> : <Download className="mr-2 h-4 w-4" />}
                {storyDownloaded ? "Story descarregado" : "Descarregar Story PNG"}
              </Button>
            </section>

            <section className="rounded-xl border border-border bg-background/50 p-4">
              <p className="font-semibold text-foreground">2. Copiar o link de marcação</p>
              <p className="mt-1 text-sm text-muted-foreground">Este é o endereço público que os clientes devem abrir.</p>
              <Input
                ref={bookingLinkRef}
                aria-label="Link público de marcação"
                className="mt-3 text-sm"
                readOnly
                value={publicBookingUrl}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button className="mt-3 w-full" variant="outline" onClick={() => void copyBookingLink()} disabled={!publicBookingUrl}>
                {linkCopied ? <Check className="mr-2 h-4 w-4 text-emerald-400" /> : <Copy className="mr-2 h-4 w-4" />}
                {linkCopied ? "Link copiado" : "Copiar link de marcação"}
              </Button>
            </section>

            <section className="rounded-xl border border-primary/25 bg-primary/5 p-4">
              <p className="font-semibold text-foreground">3. Publicar no Instagram</p>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-foreground">
                <li>Abra o Instagram e crie um novo Story.</li>
                <li>Escolha o PNG que acabou de descarregar.</li>
                <li>Adicione o sticker «Ligação» e cole o link copiado.</li>
                <li>Posicione o sticker onde preferir e publique.</li>
              </ol>
              <Button asChild className="mt-3 w-full" variant="outline">
                <a href="https://www.instagram.com/" target="_blank" rel="noreferrer">
                  <ExternalLink className="mr-2 h-4 w-4" /> Abrir Instagram
                </a>
              </Button>
            </section>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
