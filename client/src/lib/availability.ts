import { addDays, isAfter } from "date-fns";
import type { PublicAppointment } from "@/hooks/use-appointments";
import {
  DEFAULT_BOOKING_SLOT_INTERVAL_MINUTES,
  firstClockAlignedMinute,
  type BookingSlotIntervalMinutes,
} from "@shared/booking-slot-interval";
import { appointmentOccupancyOverlaps } from "@shared/appointment-occupancy";

export type AvailabilityRow = {
  dateKey?: string;
  barberId: number;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isWorking: boolean;
};

export type ShopAvailabilityRow = {
  dateKey?: string;
  closure?: boolean;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isOpen: boolean;
};

export type BarberOption = {
  id: number;
  serviceIds?: number[] | null;
  allServicesAllowed?: boolean;
};

export type ServiceOption = {
  id: number;
  duration: number;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
};

export type TimeSlot = {
  time: string;
  available: boolean;
};

export type AvailabilityAppointment = {
  barberId: number;
  startTime: string | Date;
  duration?: number | null;
  durationMinutes?: number | null;
  status?: string;
  bufferBeforeMinutes?: number | null;
  bufferAfterMinutes?: number | null;
  bufferBeforeMinutesSnapshot?: number | null;
  bufferAfterMinutesSnapshot?: number | null;
  availabilityWindows?: ReadonlyArray<{ startTime: string | Date; endTime: string | Date }>;
  serviceSegments?: ReadonlyArray<Omit<AvailabilityAppointment, "serviceSegments">>;
};

function calendarDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function dateKeyInTimeZone(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value || "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function timeZoneOffsetMs(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const number = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(number("year"), number("month") - 1, number("day"), number("hour"), number("minute"), number("second")) - date.getTime();
}

export function calendarTimeInTimeZone(date: Date, time: string, timeZone: string) {
  const [hours, minutes] = time.split(":").map(Number);
  const utcGuess = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes);
  let result = new Date(utcGuess - timeZoneOffsetMs(new Date(utcGuess), timeZone));
  result = new Date(utcGuess - timeZoneOffsetMs(result, timeZone));
  return result;
}

export function canBarberPerformService(barber: BarberOption | undefined | null, serviceId?: number | null) {
  if (!barber || !serviceId) return true;
  const serviceIds = barber.serviceIds ?? [];
  return serviceIds.includes(serviceId);
}

export function hasAppointmentIntervalConflict({
  appointments,
  barberId,
  startTime,
  durationMinutes,
  bufferBeforeMinutes = 0,
  bufferAfterMinutes = 0,
  availabilityWindows,
}: {
  appointments: AvailabilityAppointment[];
  barberId: number;
  startTime: Date;
  durationMinutes: number;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  availabilityWindows?: ReadonlyArray<{ startTime: string | Date; endTime: string | Date }>;
}) {
  return appointments.some((appointment) => {
    if (appointment.status !== undefined && appointment.status !== "booked") return false;
    const subjects = appointment.serviceSegments?.length ? appointment.serviceSegments : [appointment];
    return subjects.some((subject) => {
      if (subject.barberId !== barberId) return false;

      const appointmentStart = new Date(subject.startTime);
      if (Number.isNaN(appointmentStart.getTime())) return false;
      const storedDuration = subject.durationMinutes ?? subject.duration ?? 30;
      const appointmentDuration = Number.isFinite(storedDuration) && storedDuration > 0 ? storedDuration : 30;
      return appointmentOccupancyOverlaps({
        startTime,
        durationMinutes,
        bufferBeforeMinutes,
        bufferAfterMinutes,
        availabilityWindows,
      }, {
        startTime: appointmentStart,
        durationMinutes: appointmentDuration,
        bufferBeforeMinutes: subject.bufferBeforeMinutesSnapshot ?? subject.bufferBeforeMinutes,
        bufferAfterMinutes: subject.bufferAfterMinutesSnapshot ?? subject.bufferAfterMinutes,
        availabilityWindows: subject.availabilityWindows,
      });
    });
  });
}

type MinutePeriod = {
  start: number;
  end: number;
};

export function defaultPeriodsForDay(day: number): MinutePeriod[] {
  if (day === 1) return [{ start: 14 * 60, end: 20 * 60 }];
  if (day >= 2 && day <= 5) return [{ start: 9 * 60, end: 13 * 60 }, { start: 14 * 60, end: 20 * 60 }];
  if (day === 6) return [{ start: 9 * 60, end: 13 * 60 }, { start: 14 * 60, end: 19 * 60 }];
  return [];
}

export function timeToMinutes(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function rowsToPeriods(rows: Array<{ startTime: string; endTime: string }>): MinutePeriod[] {
  return rows
    .map((row) => ({ start: timeToMinutes(row.startTime), end: timeToMinutes(row.endTime) }))
    .filter((period) => period.end > period.start);
}

function intersectPeriods(primaryPeriods: MinutePeriod[], overridePeriods: MinutePeriod[]) {
  const intersections: MinutePeriod[] = [];

  primaryPeriods.forEach((primary) => {
    overridePeriods.forEach((override) => {
      const start = Math.max(primary.start, override.start);
      const end = Math.min(primary.end, override.end);
      if (end > start) intersections.push({ start, end });
    });
  });

  return intersections;
}

export function periodsForShop({
  dayOfWeek,
  dateKey,
  shopAvailabilityRows,
}: {
  dayOfWeek: number;
  dateKey?: string;
  shopAvailabilityRows: ShopAvailabilityRow[];
}) {
  const special = dateKey ? shopAvailabilityRows.filter((row) => row.dateKey === dateKey && !row.closure) : [];
  const weekly = shopAvailabilityRows.filter((row) => !row.dateKey);
  let periods = special.length > 0 ? rowsToPeriods(special.filter((row) => row.isOpen))
    : weekly.length === 0 ? defaultPeriodsForDay(dayOfWeek)
    : rowsToPeriods(weekly.filter((row) => row.dayOfWeek === dayOfWeek && row.isOpen));
  const closures = dateKey ? rowsToPeriods(shopAvailabilityRows.filter((row) => row.dateKey === dateKey && row.closure)) : [];
  for (const closure of closures) {
    periods = periods.flatMap((period) => {
      if (closure.end <= period.start || closure.start >= period.end) return [period];
      return [
        { start: period.start, end: Math.min(period.end, closure.start) },
        { start: Math.max(period.start, closure.end), end: period.end },
      ].filter((piece) => piece.end > piece.start);
    });
  }
  return periods;
}

export function getEffectivePeriodsForBarber({
  barberId,
  dayOfWeek,
  dateKey,
  shopAvailabilityRows,
  availabilityRows,
}: {
  barberId: number;
  dayOfWeek: number;
  dateKey?: string;
  shopAvailabilityRows: ShopAvailabilityRow[];
  availabilityRows: AvailabilityRow[];
}) {
  const shopPeriods = periodsForShop({ dayOfWeek, dateKey, shopAvailabilityRows });
  if (shopPeriods.length === 0) return [];

  const scopedRows = availabilityRows.filter((row) => row.barberId === barberId);
  const special = dateKey ? scopedRows.filter((row) => row.dateKey === dateKey) : [];
  if (special.length > 0) return intersectPeriods(shopPeriods, rowsToPeriods(special.filter((row) => row.isWorking)));
  const barberRows = scopedRows.filter((row) => !row.dateKey);
  if (barberRows.length === 0) return shopPeriods;

  const barberPeriods = rowsToPeriods(
    barberRows.filter((row) => row.dayOfWeek === dayOfWeek && row.isWorking),
  );

  return intersectPeriods(shopPeriods, barberPeriods);
}

export function getAvailableTimeSlots({
  selectedService,
  selectedDate,
  selectedBarberId,
  visibleBarbers,
  availabilityRows,
  shopAvailabilityRows,
  existingAppointments,
  now = new Date(),
  timeZone,
  slotIntervalMinutes = DEFAULT_BOOKING_SLOT_INTERVAL_MINUTES,
}: {
  selectedService?: ServiceOption | null;
  selectedDate?: Date | null;
  selectedBarberId: number | null;
  visibleBarbers: BarberOption[];
  availabilityRows?: AvailabilityRow[] | null;
  shopAvailabilityRows?: ShopAvailabilityRow[] | null;
  existingAppointments?: PublicAppointment[] | null;
  now?: Date;
  timeZone?: string;
  slotIntervalMinutes?: BookingSlotIntervalMinutes;
}): TimeSlot[] {
  if (!selectedService || !existingAppointments || !selectedDate) return [];

  const slotsByTime = new Map<string, TimeSlot>();
  const dayOfWeek = selectedDate.getDay();
  const availability = availabilityRows ?? [];
  const shopAvailability = shopAvailabilityRows ?? [];
  const targetBarbers = selectedBarberId === 0
    ? visibleBarbers
    : visibleBarbers.filter((barber) => barber.id === selectedBarberId);
  const eligibleBarbers = targetBarbers.filter((barber) =>
    canBarberPerformService(barber, selectedService.id),
  );

  const candidateStartMinutes = new Set<number>();
  eligibleBarbers.forEach((barber) => {
    getEffectivePeriodsForBarber({
      barberId: barber.id,
      dayOfWeek,
      dateKey: calendarDateKey(selectedDate),
      shopAvailabilityRows: shopAvailability,
      availabilityRows: availability,
    }).forEach((period) => {
      const firstMinute = firstClockAlignedMinute(period.start, slotIntervalMinutes);
      for (let minutes = firstMinute; minutes < period.end; minutes += slotIntervalMinutes) {
        if (minutes - (selectedService.bufferBeforeMinutes ?? 0) >= period.start
          && minutes + selectedService.duration + (selectedService.bufferAfterMinutes ?? 0) <= period.end) {
          candidateStartMinutes.add(minutes);
        }
      }
    });
  });

  Array.from(candidateStartMinutes).sort((a, b) => a - b).forEach((minutesFromDayStart) => {
    const hours = Math.floor(minutesFromDayStart / 60);
    const minutes = minutesFromDayStart % 60;
    const timeString = `${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
    const slotDateTime = timeZone
      ? calendarTimeInTimeZone(selectedDate, timeString, timeZone)
      : new Date(selectedDate);
    if (!timeZone) slotDateTime.setHours(hours, minutes, 0, 0);
    const isPast = (timeZone ? calendarDateKey(selectedDate) === dateKeyInTimeZone(now, timeZone) : calendarDateKey(selectedDate) === calendarDateKey(now))
      && slotDateTime <= now;

    const busyBarberIds = new Set(
      eligibleBarbers
        .filter((barber) => hasAppointmentIntervalConflict({
          appointments: existingAppointments,
          barberId: barber.id,
          startTime: slotDateTime,
          durationMinutes: selectedService.duration,
          bufferBeforeMinutes: selectedService.bufferBeforeMinutes,
          bufferAfterMinutes: selectedService.bufferAfterMinutes,
        }))
        .map((barber) => barber.id),
    );

    const hasAvailableBarber = eligibleBarbers.some((barber) => {
      const fitsBarberSchedule = getEffectivePeriodsForBarber({
        barberId: barber.id,
        dayOfWeek,
        dateKey: calendarDateKey(selectedDate),
        shopAvailabilityRows: shopAvailability,
        availabilityRows: availability,
      }).some(
        (period) => minutesFromDayStart - (selectedService.bufferBeforeMinutes ?? 0) >= period.start &&
          minutesFromDayStart + selectedService.duration + (selectedService.bufferAfterMinutes ?? 0) <= period.end,
      );
      return fitsBarberSchedule && !busyBarberIds.has(barber.id);
    });

    slotsByTime.set(timeString, {
      time: timeString,
      available: !isPast && hasAvailableBarber,
    });
  });

  return Array.from(slotsByTime.values());
}

export function findFirstAvailableDate({
  startDate,
  endDate,
  ...availabilityInput
}: Omit<Parameters<typeof getAvailableTimeSlots>[0], "selectedDate"> & {
  startDate: Date;
  endDate: Date;
}) {
  for (let date = new Date(startDate); !isAfter(date, endDate); date = addDays(date, 1)) {
    const slots = getAvailableTimeSlots({ ...availabilityInput, selectedDate: date });
    if (slots.some((slot) => slot.available)) return date;
  }
  return null;
}

export function getPromotionAvailableTimes(
  services: readonly ServiceOption[],
  input: Omit<Parameters<typeof getAvailableTimeSlots>[0], "selectedService">,
) {
  const availability = { ...input, now: input.now ?? new Date() };
  const times = new Set<string>();
  for (const service of services) {
    for (const slot of getAvailableTimeSlots({ ...availability, selectedService: service })) {
      if (slot.available) times.add(slot.time);
    }
  }
  return Array.from(times).sort();
}
