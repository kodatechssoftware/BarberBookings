import { getAppointmentOccupancyPeriods } from "@shared/appointment-occupancy";
import { format } from "date-fns";
import { canBarberPerformService, calendarTimeInTimeZone, getEffectivePeriodsForBarber,
  type AvailabilityRow, type ShopAvailabilityRow } from "@/lib/availability";
import { getEffectiveAppointmentDurationMinutes } from "@shared/appointment-service-terms";
import { apiRequest } from "@/lib/queryClient";
import { locationHeaders } from "@/lib/location-context";
import type { WeeklyAgendaAppointment as Row, WeeklyAgendaBarber } from "./WeeklyAgenda";

type Busy = { barberId: number | null; startTime: string; endTime: string };
export type MoveCalendar = {
  locationId?: number; zone: string; appointments: Row[]; team: WeeklyAgendaBarber[];
  working?: AvailabilityRow[]; shop?: ShopAvailabilityRow[]; blocksReady: boolean;
  includeHidden: boolean;
  features?: { multiServiceAppointments: boolean; parallelServiceScheduling: boolean };
};
type Range = { from: number; to: number };
const minute = 60_000;
const overlap = (a: Range, b: Range) => a.from < b.to && b.from < a.to;

// Older rows without service snapshots can carry the historical 30-minute default.
export function moveSource<T extends Row>(row: T, services?: {id:number; duration?:number}[]): T {
  if (row.serviceSegments?.length || !row.serviceId || !services) return row;
  const durationMinutes = getEffectiveAppointmentDurationMinutes(row,
    new Map(services.map(service => [service.id, service.duration ?? 30])));
  return durationMinutes === row.durationMinutes ? row : { ...row, durationMinutes };
}

export function canDragPlan(row: Row, calendar: MoveCalendar, interval: number) {
  if (row.availabilityWindows?.length) return false;
  const segments = row.serviceSegments;
  if (!segments?.length) return true;
  if (!calendar.features?.multiServiceAppointments || row.manualOutsideHours ||
      !Number.isInteger(row.rescheduleRevision) || !segments[row.multiServiceSegmentPosition ?? 0]) return false;
  const parallel = segments.some((segment, i) => i > 0 && segment.executionStage === segments[i - 1].executionStage);
  return (!parallel || calendar.features.parallelServiceScheduling) &&
    (Date.parse(row.startTime) - Date.parse(segments[0].startTime)) % (60000 * interval) === 0;
}

export function createMoveSlots(calendar: MoveCalendar, blocks: Busy[], interval: number,
  services: {id:number;duration?:number;isActive?:boolean;isVisible?:boolean|null}[]) {
  // Everything below runs once per actual drag, never on agenda open or pointer movement.
  return async (row: Row, date: Date, ids: number[], signal: AbortSignal) => {
    const { working, shop, team, zone, locationId } = calendar;
    const valid = new Set<string>();
    if (!working || !shop || !locationId || !calendar.blocksReady || !interval || !canDragPlan(row, calendar, interval) ||
        (row.locationId && row.locationId !== locationId)) return valid;
    const key = format(date, "yyyy-MM-dd");
    const durations = new Map(services.map(s => [s.id, s.duration ?? 30]));
    const duration = (entry: Row) => getEffectiveAppointmentDurationMinutes(entry, durations);
    const minutes = (clock: string) => Number(clock.slice(0,2)) * 60 + Number(clock.slice(3,5));
    const clock = (n: number) => String(Math.floor(n/60)).padStart(2,"0") + ":" + String(n%60).padStart(2,"0");
    const cache = new Map<number, number>();
    const instant = (n: number) => {
      if (!cache.has(n)) cache.set(n, +calendarTimeInTimeZone(date, clock(n), zone));
      return cache.get(n)!;
    };
    const periods = new Map<number, Range[]>();
    const busy = new Map<number, Range[]>();
    const free = (id: number, range: Range) => {
      if (!periods.has(id)) periods.set(id, getEffectivePeriodsForBarber({
        barberId: id, dateKey: key, dayOfWeek: date.getDay(), availabilityRows: working, shopAvailabilityRows: shop,
      }).map(p => ({from:instant(p.start), to:instant(p.end)})));
      return periods.get(id)!.some(p => range.from >= p.from && range.to <= p.to) &&
        !busy.get(id)?.some(p => overlap(range,p));
    };
    const source = row.serviceSegments?.length ? row.serviceSegments : [row];
    const position = row.multiServiceSegmentPosition ?? 0;
    const candidates = ids.filter(id => source.every((segment,i) => {
      const professional = team.find(p => p.id === (position === i ? id : segment.barberId));
      if (!professional || professional.isVisible === false) return false;
      if (!segment.serviceId) return professional.id === segment.barberId;
      return services.some(s => s.id === segment.serviceId && s.isActive !== false) &&
        canBarberPerformService(professional, segment.serviceId);
    }));
    if (!candidates.length) return valid;
    const scope = new Set(candidates);
    source.forEach((s,i) => { if (i !== position) scope.add(s.barberId); });
    const add = (id: number, range: Range) => {
      if (!scope.has(id)) return;
      if (!busy.has(id)) busy.set(id, []);
      busy.get(id)!.push(range);
    };
    for (const other of calendar.appointments) {
      if (other.id === row.id || other.status !== "booked") continue;
      const parts = other.serviceSegments?.length ? other.serviceSegments : [other];
      for (const part of parts) {
        if (!scope.has(part.barberId)) continue;
        for (const period of getAppointmentOccupancyPeriods({
          startTime: part.startTime, durationMinutes: part === other ? duration(other) : part.durationMinutes,
          bufferBeforeMinutes: part.bufferBeforeMinutesSnapshot, bufferAfterMinutes: part.bufferAfterMinutesSnapshot,
          availabilityWindows: part === other ? other.availabilityWindows : undefined,
        })) add(part.barberId, {from:+period.startTime,to:+period.endTime});
      }
    }
    const addBlock = (block:Busy) => {
      const range = {from:Date.parse(block.startTime),to:Date.parse(block.endTime)};
      if (block.barberId === null) scope.forEach(id => add(id, range));
      else add(block.barberId,range);
    };
    blocks.forEach(addBlock);
    const hidden = team.filter(p => scope.has(p.id) && (p.locationCount !== 1 || calendar.includeHidden));
    if (hidden.length) {
      const response = await apiRequest("POST", "/api/admin/agenda-blocks/move-busy",
        { date:key, barberIds:hidden.map(p => p.id) }, { headers:locationHeaders(locationId), signal });
      (await response.json() as Busy[]).forEach(addBlock);
    }
    const now = Date.now();
    const localClock = new Intl.DateTimeFormat("pt-PT",{timeZone:zone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
    const origin = Date.parse(row.startTime);
    for (let n=0; n<1440; n+=interval) {
      const start = instant(n);
      if (start <= now || minutes(localClock.format(start)) !== n) continue;
      const shift = start - origin;
      for (const id of candidates) {
        if (!shift && id === row.barberId) continue;
        const planned: Array<Range & { professional: number }> = [];
        if (!source.every((segment,i) => {
          const professional = position === i ? id : segment.barberId;
          const time = Date.parse(segment.startTime) + shift;
          const length = segment === row ? duration(row) : segment.durationMinutes;
          const range = {
            from: time - (segment.bufferBeforeMinutesSnapshot ?? 0) * minute,
            to: time + (length + (segment.bufferAfterMinutesSnapshot ?? 0)) * minute,
          };
          if (time <= now || !free(professional,range) ||
              planned.some(p => p.professional === professional && overlap(p,range))) return false;
          planned.push({ ...range, professional });
          return true;
        })) continue;
        valid.add([key,n,id].join("/"));
      }
    }
    return valid;
  };
}
