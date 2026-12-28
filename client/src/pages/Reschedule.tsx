import { useEffect, useMemo, useState } from "react";
import { Link, useRoute } from "wouter";
import { format, parseISO, startOfToday } from "date-fns";
import { pt } from "date-fns/locale";
import { Calendar as CalendarIcon, Check, Clock, Layers3, Loader2, XCircle } from "lucide-react";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button-custom";
import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";
import { preloadCancellationPage } from "@/lib/page-preloads";
import { useToast } from "@/hooks/use-toast";
import {
  useAppointmentByToken,
  useMultiServiceRescheduleAvailability,
  usePublicAppointments,
  useRescheduleAppointment,
} from "@/hooks/use-appointments";
import { useBarberAvailability, useShopAvailability } from "@/hooks/use-barbers";
import { calendarTimeInTimeZone, dateKeyInTimeZone, type AvailabilityRow, type ShopAvailabilityRow, getAvailableTimeSlots } from "@/lib/availability";
import { usePublicBookingWindow } from "@/hooks/use-public-booking-window";
import { useRuntimeConfig } from "@/hooks/use-runtime-config";
import { DEFAULT_BOOKING_SLOT_INTERVAL_MINUTES } from "@shared/booking-slot-interval";
import { AppointmentCommercialSummary } from "@/components/AppointmentCommercialSummary";
import {
  formatPublicBookingMonthOpeningNotice,
  getPublicBookingMonthOpeningNotice,
} from "@shared/public-booking-window";
import { useBusinessCopy } from "@/business/use-business-copy";
import { formatBusinessCopy } from "@shared/business/copy/types";

function formatPublicDateTime(value: Date | string, timeZone: string, dateStyle: "short" | "long") {
  const date = new Date(value);
  const formattedDate = new Intl.DateTimeFormat("pt-PT", dateStyle === "long"
    ? { timeZone, day: "2-digit", month: "long", year: "numeric" }
    : { timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
  const time = new Intl.DateTimeFormat("pt-PT", {
    timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(date);
  return `${formattedDate} às ${time}h`;
}

import { SeparatedServiceTimes, selectedSeparatedServiceStarts } from "@/components/SeparatedServiceTimes";
import { AppointmentServiceSchedule } from "@/components/AppointmentServiceSchedule";
import { formatAppointmentDuration } from "@/lib/appointment-duration";

function formatPrice(amountCents: number) {
  return new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(amountCents / 100);
}

export default function Reschedule() {
  const copy = useBusinessCopy().publicCycle;
  const [, params] = useRoute("/reschedule/:token");
  const token = params?.token;
  const { toast } = useToast();
  const [selectedDate, setSelectedDate] = useState<Date | undefined>();
  const [visibleCalendarMonth, setVisibleCalendarMonth] = useState<Date>(startOfToday());
  const [selectedTime, setSelectedTime] = useState<string | null>(null);
  const [segmentStarts, setSegmentStarts] = useState<string[]>([]);
  const [success, setSuccess] = useState(false);
  const [rescheduledStart, setRescheduledStart] = useState<Date | null>(null);

  const { data: appointment, isLoading: loadingAppointment, isError: appointmentLoadError } = useAppointmentByToken(token);
  const isMultiServiceAppointment = (appointment?.serviceSegments?.length ?? 0) >= 2;
  const { data: availabilityRows, isLoading: loadingAvailability } = useBarberAvailability({ includeSpecialHours: true,
    locationId: appointment?.locationId,
    enabled: Boolean(appointment && !isMultiServiceAppointment),
  });
  const { data: shopAvailabilityRows, isLoading: loadingShopAvailability } = useShopAvailability({ includeSpecialHours: true,
    locationId: appointment?.locationId,
    enabled: Boolean(appointment && !isMultiServiceAppointment),
  });
  const { data: publicBookingWindow, isLoading: loadingPublicBookingWindow } = usePublicBookingWindow();
  const { data: runtimeConfig, isLoading: loadingRuntimeConfig } = useRuntimeConfig();
  const bookingSlotIntervalMinutes = runtimeConfig?.bookingSlotIntervalMinutes
    ?? DEFAULT_BOOKING_SLOT_INTERVAL_MINUTES;
  const rescheduleAppointment = useRescheduleAppointment();
  const maxPublicBookingDate = useMemo(
    () => publicBookingWindow ? parseISO(publicBookingWindow.maxDate) : startOfToday(),
    [publicBookingWindow],
  );
  const isPublicDateAllowed = (date: Date) => Boolean(
    publicBookingWindow &&
    format(date, "yyyy-MM-dd") >= publicBookingWindow.today &&
    format(date, "yyyy-MM-dd") <= publicBookingWindow.maxDate
  );
  const bookingMonthOpeningNotice = useMemo(
    () => getPublicBookingMonthOpeningNotice(
      publicBookingWindow,
      format(visibleCalendarMonth, "yyyy-MM-dd"),
    ),
    [publicBookingWindow, visibleCalendarMonth],
  );

  useEffect(() => {
    if (appointment?.startTime && publicBookingWindow) {
      const appointmentDate = parseISO(`${dateKeyInTimeZone(
        parseISO(appointment.startTime),
        appointment.locationTimeZone,
      )}T12:00:00`);
      const initialDate = isPublicDateAllowed(appointmentDate) ? appointmentDate : parseISO(publicBookingWindow.today);
      setSelectedDate(initialDate);
      setVisibleCalendarMonth(initialDate);
      setSelectedTime(null);
    }
  }, [appointment?.startTime, appointment?.editRevision, publicBookingWindow]);

  useEffect(() => {
    if (appointment?.status === "booked") {
      void preloadCancellationPage();
    }
  }, [appointment?.status]);

  const { data: existingAppointments, isLoading: loadingAppointments } = usePublicAppointments({
    locationId: appointment?.locationId,
    barberId: appointment?.barberId ? String(appointment.barberId) : undefined,
    date: selectedDate ? format(selectedDate, "yyyy-MM-dd") : undefined,
    enabled: Boolean(!isMultiServiceAppointment && appointment?.barberId && selectedDate && isPublicDateAllowed(selectedDate)),
  });
  const selectedDateKey = selectedDate ? format(selectedDate, "yyyy-MM-dd") : undefined;
  const {
    data: multiServiceAvailability,
    isLoading: loadingMultiServiceAvailability,
    isError: multiServiceAvailabilityError,
  } = useMultiServiceRescheduleAvailability({
    token,
    date: selectedDateKey,
    expectedRevision: appointment?.rescheduleRevision,
    enabled: Boolean(
      isMultiServiceAppointment
      && appointment?.supportsMultiServiceReschedule
      && selectedDate
      && isPublicDateAllowed(selectedDate),
    ),
  });
  const separatedAvailability = multiServiceAvailability?.segmentStarts ? {
    partialOverlap: multiServiceAvailability.partialOverlap,
    ...multiServiceAvailability,
    segments: multiServiceAvailability.segments.map((segment) => ({
      ...segment, barberName: appointment?.serviceSegments?.find(({ position }) => position === segment.position)?.barberName,
    })),
  } : undefined;
  const selectedSegments = selectedSeparatedServiceStarts(separatedAvailability, segmentStarts);

  const timeSlots = useMemo<Array<{
    key: string;
    label: string;
    available: boolean;
    startTime?: string;
  }>>(() => {
    if (!runtimeConfig || !appointment || !selectedDate) return [];

    if (isMultiServiceAppointment) {
      return (multiServiceAvailability?.starts ?? []).map((startTime) => ({
        key: startTime,
        label: new Intl.DateTimeFormat("pt-PT", {
          timeZone: appointment.locationTimeZone,
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        }).format(new Date(startTime)),
        startTime,
        available: true,
      }));
    }
    if (!existingAppointments || !availabilityRows || !shopAvailabilityRows) return [];

    const duration = appointment.duration || 30;
    return getAvailableTimeSlots({
      selectedService: {
        id: appointment.serviceId || 0,
        duration,
        bufferBeforeMinutes: appointment.bufferBeforeMinutes,
        bufferAfterMinutes: appointment.bufferAfterMinutes,
      },
      selectedDate,
      selectedBarberId: appointment.barberId,
      visibleBarbers: [{ id: appointment.barberId }],
      availabilityRows: (availabilityRows as AvailabilityRow[] | undefined) ?? [],
      shopAvailabilityRows: (shopAvailabilityRows as ShopAvailabilityRow[] | undefined) ?? [],
      existingAppointments: existingAppointments.filter((existing) => existing.id !== appointment.id),
      timeZone: appointment.locationTimeZone,
      slotIntervalMinutes: bookingSlotIntervalMinutes,
    }).map(({ time, available }) => ({ key: time, label: time, available }));
  }, [appointment, availabilityRows, bookingSlotIntervalMinutes, existingAppointments, isMultiServiceAppointment, multiServiceAvailability, runtimeConfig, selectedDate, shopAvailabilityRows]);

  const handleSubmit = async () => {
    if (!token || !selectedDate || (!selectedTime && !selectedSegments)) return;
    if (!isPublicDateAllowed(selectedDate)) {
      toast({
        title: copy.reschedule.unavailableDateTitle,
        description: publicBookingWindow
          ? formatBusinessCopy(copy.reschedule.unavailableDateOpening, { day: publicBookingWindow.openDay })
          : copy.reschedule.unavailableDateFallback,
        variant: "destructive",
      });
      return;
    }

    const selectedSlot = timeSlots.find((slot) => slot.key === selectedTime);
    const startTime = selectedSegments ? new Date(selectedSegments[0]) : selectedSlot?.startTime
      ? new Date(selectedSlot.startTime)
      : calendarTimeInTimeZone(selectedDate, selectedSlot?.label || selectedTime!, appointment?.locationTimeZone || "Europe/Lisbon");

    try {
      await rescheduleAppointment.mutateAsync({
        token,
        startTime,
        expectedEditRevision: appointment!.editRevision,
        expectedRevision: isMultiServiceAppointment ? appointment?.rescheduleRevision : undefined,
        segmentStarts: selectedSegments ?? undefined,
      });
      setRescheduledStart(startTime);
      setSuccess(true);
    } catch (error: any) {
      toast({
        title: copy.common.genericErrorTitle,
        description: error.message || copy.reschedule.submitErrorFallback,
        variant: "destructive",
      });
    }
  };

  if (loadingAppointment) {
    return <div role="status" aria-label={copy.common.loadingAppointmentAria} className="min-h-screen bg-background flex items-center justify-center"><Loader2 aria-hidden="true" className="w-8 h-8 animate-spin text-primary" /></div>;
  }

  if (appointmentLoadError || !appointment) {
    return (
      <div className="public-cycle-shell min-h-screen bg-background flex items-center justify-center p-4 text-center">
        <div className="max-w-md">
          <XCircle className="w-16 h-16 text-red-500 mx-auto mb-4" />
          <h1 className="text-3xl font-display mb-4">{appointmentLoadError ? copy.common.genericErrorTitle : copy.reschedule.notFoundTitle}</h1>
          <p className="text-gray-400 mb-6">{appointmentLoadError ? copy.reschedule.submitErrorFallback : copy.reschedule.notFoundDescription}</p>
          <Link href="/"><Button variant="gold">{copy.common.returnHome}</Button></Link>
        </div>
      </div>
    );
  }

  if ((appointment.manualOutsideHours || appointment.requiresAssistedReschedule) && appointment.status === "booked") {
    return (
      <div className="public-cycle-shell min-h-screen bg-background flex items-center justify-center p-4 text-center">
        <div className="max-w-md">
          <Clock className="mx-auto mb-4 h-16 w-16 text-primary" />
          <h1 className="mb-4 text-3xl font-display">{copy.reschedule.assistedTitle}</h1>
          <p className="mb-6 text-gray-400">{copy.reschedule.assistedDescription}</p>
          <AppointmentCommercialSummary
            serviceName={appointment.serviceName}
            servicePriceCents={appointment.price}
            extras={appointment.extras ?? []}
            totalPriceCents={appointment.totalPrice ?? appointment.price}
            className="mb-6"
          />
          <div className="flex flex-col justify-center gap-3 sm:flex-row">
            <Link href={`/cancel/${token}`}><Button variant="outline">{copy.reschedule.cancelAppointment}</Button></Link>
            <Link href="/"><Button variant="gold">{copy.common.returnHome}</Button></Link>
          </div>
        </div>
      </div>
    );
  }

  if (appointment.status !== "booked" || success) {
    return (
      <div className="public-cycle-shell min-h-screen bg-background flex items-center justify-center p-4 text-center">
        <div className="max-w-md">
          <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="w-20 h-20 bg-primary rounded-full flex items-center justify-center mx-auto mb-6">
            <Check className="w-10 h-10 text-background" />
          </motion.div>
          <h1 className="text-3xl font-display mb-4">{success ? copy.reschedule.successTitle : copy.reschedule.unavailableTitle}</h1>
          <p className="text-gray-400 mb-6">
            {success ? copy.reschedule.successDescription : copy.reschedule.unavailableDescription}
          </p>
          {success && rescheduledStart && (
            <p className="mb-6 rounded-xl border border-white/10 bg-card px-4 py-3 text-sm text-gray-300">
              {formatPublicDateTime(rescheduledStart, appointment.locationTimeZone, "long")}
            </p>
          )}
          {success && selectedSegments && separatedAvailability &&
            <AppointmentServiceSchedule timeZone={separatedAvailability.timeZone}
              services={separatedAvailability.segments.map((segment, index) => ({
                ...segment, name: segment.serviceName, professionalName: segment.barberName,
                executionStage: index, startTime: selectedSegments[index],
              }))} />}
          <Link href="/"><Button variant="gold">{copy.common.returnHome}</Button></Link>
        </div>
      </div>
    );
  }

  return (
    <div className="public-cycle-shell min-h-screen bg-background text-foreground font-body">
      <div className="container mx-auto px-4 py-8 max-w-3xl">
        <div className="mb-8 text-center">
          <h1 className="text-3xl md:text-5xl font-display mb-3">{copy.reschedule.pageTitle}</h1>
          <p className="text-gray-400">
            {formatBusinessCopy(copy.reschedule.appointmentWithProfessional, {
              service: appointment.serviceName,
              professional: appointment.barberName,
            })}
          </p>
          <p className="mt-2 text-sm text-gray-400">{appointment.locationName} · {appointment.locationAddress}</p>
          <p className="text-sm text-gray-500 mt-2">
            {formatBusinessCopy(copy.reschedule.currentLabel, {
              dateTime: formatPublicDateTime(appointment.startTime, appointment.locationTimeZone, "short"),
            })}
          </p>
          {isMultiServiceAppointment && (
            <div className="mx-auto mt-4 max-w-xl rounded-2xl border border-primary/20 bg-primary/5 p-4 text-left" data-testid="multi-service-reschedule-plan">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-2 font-semibold text-foreground">
                  <Layers3 className="h-4 w-4 text-primary" aria-hidden="true" />
                  Marcação completa
                </p>
                <span className="text-sm text-muted-foreground">
                  {formatAppointmentDuration(appointment.duration)} · {formatPrice(appointment.price)}
                </span>
              </div>
              <div className="mt-3 space-y-2">
                {Array.from(new Set((appointment.serviceSegments ?? []).map((segment) => segment.executionStage)))
                  .sort((left, right) => left - right)
                  .map((stage, stageIndex) => {
                    const stageSegments = (appointment.serviceSegments ?? []).filter((segment) => segment.executionStage === stage);
                    return <div key={stage} className="rounded-xl border border-border/70 bg-card/70 px-3 py-2">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-primary">
                        {stageSegments.length > 1 ? "Em simultâneo" : stageIndex === 0 ? "Primeiro serviço" : "Serviço seguinte"}
                      </p>
                      {stageSegments.map((segment) => <p key={segment.id} className="mt-1 text-sm text-foreground">
                        <strong>{segment.serviceNameSnapshot}</strong>
                        <span className="text-muted-foreground"> · {segment.barberName || "Profissional"} · {formatAppointmentDuration(segment.durationMinutes)}</span>
                      </p>)}
                    </div>;
                  })}
              </div>
              <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                Ao reagendar, todos os serviços e profissionais são deslocados em conjunto.
              </p>
            </div>
          )}
          <AppointmentCommercialSummary
            serviceName={appointment.serviceName}
            servicePriceCents={appointment.price}
            extras={appointment.extras ?? []}
            totalPriceCents={appointment.totalPrice ?? appointment.price}
            className="mx-auto mt-4 max-w-md"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="booking-calendar-card bg-card border border-white/10 rounded-xl p-4">
            <h2 className="font-bold mb-4 flex items-center gap-2"><CalendarIcon className="w-5 h-5 text-primary" aria-hidden="true" /> {copy.reschedule.newDateHeading}</h2>
            <Calendar
              mode="single"
              selected={selectedDate}
              month={visibleCalendarMonth}
              onMonthChange={setVisibleCalendarMonth}
              onSelect={(date) => {
                setSelectedDate(date);
                if (date) setVisibleCalendarMonth(date);
                setSelectedTime(null);
                setSegmentStarts([]);
              }}
              toMonth={maxPublicBookingDate}
              disabled={(date) => !isPublicDateAllowed(date)}
              locale={pt}
              className="rounded-md mx-auto"
              classNames={{
                day_selected: "booking-calendar-day-selected bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground focus:bg-primary focus:text-primary-foreground",
                day_today: "booking-calendar-day-today border border-primary/50 text-primary",
                day_outside: "booking-calendar-day-outside day-outside text-muted-foreground",
                day_disabled: "booking-calendar-day-disabled text-muted-foreground opacity-50",
                day: "booking-calendar-day h-9 w-9 p-0 font-normal aria-selected:opacity-100",
              }}
            />
            {(loadingPublicBookingWindow || bookingMonthOpeningNotice) && publicBookingWindow?.enabled !== false && (
              <p className="mt-3 text-center text-xs leading-relaxed text-gray-400">
                {loadingPublicBookingWindow
                  ? copy.reschedule.loadingWindow
                  : formatPublicBookingMonthOpeningNotice(bookingMonthOpeningNotice!)}
              </p>
            )}
          </div>

          <div className="bg-card border border-white/10 rounded-xl p-4">
            <h2 className="font-bold mb-4 flex items-center gap-2"><Clock className="w-5 h-5 text-primary" aria-hidden="true" /> {copy.reschedule.newTimeHeading}</h2>
            {loadingRuntimeConfig || (isMultiServiceAppointment
              ? loadingMultiServiceAvailability
              : loadingAppointments || loadingAvailability || loadingShopAvailability) ? (
              <div role="status" aria-label={copy.reschedule.loadingWindow} className="flex justify-center py-10"><Loader2 aria-hidden="true" className="w-6 h-6 animate-spin text-primary" /></div>
            ) : isMultiServiceAppointment && multiServiceAvailabilityError ? (
              <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-4 text-center text-sm text-destructive">
                Não foi possível confirmar a disponibilidade conjunta. Atualize a página e tente novamente.
              </p>
            ) : separatedAvailability ? <SeparatedServiceTimes availability={separatedAvailability}
              values={segmentStarts} onChange={setSegmentStarts} disabled={rescheduleAppointment.isPending} />
              : timeSlots.length === 0 ? (
              <p className="text-gray-500 text-sm text-center py-10">
                {isMultiServiceAppointment
                  ? "Não existe um horário em que todos os profissionais estejam disponíveis neste dia."
                  : copy.reschedule.noSlots}
              </p>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                {timeSlots.map(({ key, label, available }) => (
                  <button
                    key={key}
                    aria-label={`${label}h`}
                    disabled={!available}
                    aria-pressed={selectedTime === key}
                    data-slot-state={!available ? "unavailable" : selectedTime === key ? "selected" : "available"}
                    onClick={() => setSelectedTime(key)}
                    className={cn(
                      "booking-time-slot py-3 rounded-lg text-sm border transition-colors",
                      !available ? "booking-time-slot-unavailable bg-white/5 text-gray-600 border-transparent cursor-not-allowed" :
                        selectedTime === key ? "booking-time-slot-selected bg-primary text-background border-primary" :
                          "booking-time-slot-available border-white/10 text-gray-300 hover:border-primary/50",
                    )}
                  >
                    {label}h
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center">
          <Button variant="gold" disabled={!(selectedSegments || selectedTime) || !selectedDate || !isPublicDateAllowed(selectedDate) || rescheduleAppointment.isPending} onClick={handleSubmit}>
            {rescheduleAppointment.isPending ? copy.reschedule.submitting : copy.reschedule.confirm}
          </Button>
          <Link
            href={`/cancel/${token}`}
            onFocus={() => void preloadCancellationPage()}
            onMouseEnter={() => void preloadCancellationPage()}
            onTouchStart={() => void preloadCancellationPage()}
          >
            <Button variant="outline" className="border-white/10">{copy.reschedule.cancelAppointment}</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
