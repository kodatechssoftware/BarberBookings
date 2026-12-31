import { flushSync } from "react-dom";
import { agendaScrollParent, edgeDelta, trackDestination, type Point } from "./drag-destination";
import { clearMoveFeedback, showMoveFeedback } from "./move-feedback";
import { toast } from "@/hooks/use-toast";
import { canDragPlan, createMoveSlots, moveSource, type MoveCalendar } from "./agenda-move-slots";
import { useTouchMove } from "./useTouchMove";
import { isLegacyAgendaBlock, countOperationalAgendaAppointments as countAgendaAppointments } from "@shared/legacy-agenda-block";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { addDays, format, parseISO, startOfWeek } from "date-fns";
import { pt } from "date-fns/locale";
import { AlertTriangle, Ban, ChevronLeft, ChevronRight, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button-custom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { getPortugueseHoliday } from "@shared/portuguese-holidays";
import type { AgendaBlock } from "@shared/agenda-blocks";
type CalendarBusyPeriod = AgendaBlock & {requestId?:number};
import type { AppointmentStatus } from "@/hooks/use-appointments";
import { useBusinessCopy } from "@/business/use-business-copy";
import { useBusinessBranding } from "@/business/use-business-branding";
import { useBusinessServiceIcon } from "@/business/use-business-service-icon";
import { getProfessionalColorOptions, normalizeProfessionalColor } from "@/lib/professional-presentation";
import { getAgendaServiceLabel } from "@shared/agenda-service-label";
import { getOperationalAppointmentBounds } from "@shared/appointment-occupancy";
import { isPendingAppointmentCommunicationFailure, type AppointmentCommunicationFailure } from "@shared/appointment-communications";

export type WeeklyAgendaAppointment = {
  editRevision: number;
  rescheduleRevision?: number;
  locationId?: number;
  id: number;
  barberId: number;
  serviceId: number | null;
  startTime: string;
  durationMinutes: number;
  bufferBeforeMinutesSnapshot?: number;
  bufferAfterMinutesSnapshot?: number;
  serviceNameSnapshot?: string | null;
  servicePriceCentsSnapshot?: number | null;
  manualOutsideHours?: boolean;
  status: AppointmentStatus;
  customerName: string;
  customerPhone: string;
  customerEmail?: string | null;
  depositRequired?: boolean;
  depositReason?: string | null;
  canManage?: boolean;
  availabilityWindows?: Array<{ startTime: string; endTime: string }>;
  serviceSegments?: Array<{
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
  }>;
  agendaEntryKey?: string;
  multiServiceSegmentPosition?: number;
  communicationFailures?: AppointmentCommunicationFailure[];
};

type AppointmentStatusFilter = AppointmentStatus | "all";

type WeeklyAgendaService = {
  id: number;
  name: string;
  agendaLabel?: string | null;
  duration?: number;
  isVisible?: boolean | null;
};

const appointmentStatusFilterOptions: Array<{ value: AppointmentStatusFilter; label: string }> = [
  { value: "all", label: "Todas" },
  { value: "booked", label: "Marcadas" },
  { value: "completed", label: "Concluídas" },
  { value: "cancelled", label: "Canceladas" },
  { value: "late_cancelled", label: "Cancelamentos tardios" },
  { value: "no_show", label: "Faltas" },
];

function normalizeBarberColor(color?: string | null) {
  return normalizeProfessionalColor(color, "#D4AF37");
}

function colorWithAlpha(color: string | undefined | null, alpha: number) {
  const normalized = normalizeBarberColor(color).replace("#", "");
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const weeklyAgendaStartHour = 9;
const weeklyAgendaEndHour = 20;
const weeklyAgendaStartMinutes = weeklyAgendaStartHour * 60;
const weeklyAgendaEndMinutes = weeklyAgendaEndHour * 60;
const weeklyAgendaPixelsPerMinute = 1.12;
const weeklyAgendaBottomPadding = 24;
const weeklyAgendaSlotMinutes = 30;

export type WeeklyAgendaBarber = {
  locationCount?: number;
  serviceIds?: number[] | null;
  isVisible?: boolean | null;
  id: number;
  name: string;
  color?: string | null;
};

function HolidayLabel({ date }: { date: Date }) {
  const holiday = getPortugueseHoliday(getDateKey(date));
  return holiday ? <span className="block whitespace-normal text-[10px] font-medium leading-tight text-amber-300" title={holiday}>Feriado · {holiday}</span> : null;
}

function blocksOnDay(blocks: CalendarBusyPeriod[], date: Date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = addDays(start, 1);
  return blocks.filter((block) => new Date(block.startTime) < end && new Date(block.endTime) > start);
}

function BlockDayLabel({ blocks, date }: { blocks: CalendarBusyPeriod[]; date: Date }) {
  const matches = blocksOnDay(blocks, date);
  if (!matches.length) return null;
  const pending = new Set(matches.flatMap(block=>block.requestId===undefined?[]:[block.requestId])).size;
  const normal = matches.filter(block=>block.requestId===undefined);
  return <>
    {normal.length>0&&<span className="block text-[10px] leading-tight text-orange-300">{normal.some(block=>block.barberId===null)?"Encerramento":normal.length===1?"1 bloqueio":`${normal.length} bloqueios`}</span>}
    {pending>0&&<span className="block text-[10px] leading-tight agenda-pending-label text-sky-300">{pending===1?"1 pedido pendente":`${pending} pedidos pendentes`}</span>}
  </>;
}

function BlockBands({ blocks, day, startMinutes, endMinutes, barberId }: {
  blocks: CalendarBusyPeriod[]; day: Date; startMinutes: number; endMinutes: number; barberId?: number;
}) {
  const midnight = new Date(day); midnight.setHours(0, 0, 0, 0);
  return blocksOnDay(blocks, day).filter((block) => block.barberId === null || block.barberId === barberId || (barberId === undefined && block.requestId !== undefined))
    .map((block) => {
      const from = new Date(block.startTime);
      const to = new Date(block.endTime);
      const nextDay = addDays(midnight, 1);
      const starts = Math.max(startMinutes, from < midnight ? 0 : from.getHours() * 60 + from.getMinutes());
      const ends = Math.min(endMinutes, to >= nextDay ? 1440 : to.getHours() * 60 + to.getMinutes());
      if (ends <= starts) return null;
      return <div key={block.id} title={`${block.reason} · ${format(from,"HH:mm")}–${format(to,"HH:mm")}`} data-testid={block.requestId === undefined ? "agenda-block-band" : "agenda-pending-request-band"}
        className={cn("pointer-events-none absolute inset-x-1 z-[1] overflow-hidden rounded border text-[10px]", block.requestId === undefined ? "p-1 border-orange-400/40 bg-orange-400/15 text-orange-200" : "agenda-pending-band flex items-center gap-1 px-1 leading-none border-sky-400/55 bg-sky-400/20 text-sky-100")}
        style={{ top: getAgendaTopPx(starts, startMinutes), height: getAgendaHeightPx(starts, ends) }}>
        {block.requestId!==undefined ? <><span className="shrink-0 font-semibold">{format(from,"HH:mm")}–{format(to,"HH:mm")}</span><span className="min-w-0 truncate">Pendente de aprovação</span></> : <>{block.barberId === null ? "Encerrado" : "Bloqueado"} · {block.reason}</>}
      </div>;
    });
}

function getDateKey(date: Date) {
  return format(date, "yyyy-MM-dd");
}

// One Tab stop per professional. Preserve the existing activation and drop handlers.
function navigateAgendaTime(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const { currentTarget: slot, key } = event;
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(key)) return;
  const column = slot.parentElement;
  if (!column) return;
  const times = Array.from(column.querySelectorAll<HTMLButtonElement>(":scope > [data-agenda-time]"));
  const index = times.indexOf(slot);
  const target = key === "Home" ? 0 : key === "End" ? times.length - 1 : index + (key === "ArrowDown" ? 1 : -1);
  event.preventDefault();
  times[target]?.focus();
}

function formatAgendaMinutes(minutesFromDayStart: number) {
  const hours = Math.floor(minutesFromDayStart / 60);
  const minutes = minutesFromDayStart % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function getWeeklyAppointmentDuration(appointment: WeeklyAgendaAppointment) {
  return Math.max(15, appointment.durationMinutes || 30);
}

export function getWeeklyAppointmentEnd(appointment: WeeklyAgendaAppointment) {
  const start = parseISO(appointment.startTime);
  return new Date(start.getTime() + getWeeklyAppointmentDuration(appointment) * 60000);
}

function getWeeklyAppointmentOperationalStart(appointment: WeeklyAgendaAppointment) {
  return getOperationalAppointmentBounds({
    startTime: appointment.startTime,
    durationMinutes: getWeeklyAppointmentDuration(appointment),
    bufferBeforeMinutes: appointment.bufferBeforeMinutesSnapshot,
    bufferAfterMinutes: appointment.bufferAfterMinutesSnapshot,
  }).operationalStart;
}

function getWeeklyAppointmentOperationalEnd(appointment: WeeklyAgendaAppointment) {
  return getOperationalAppointmentBounds({
    startTime: appointment.startTime,
    durationMinutes: getWeeklyAppointmentDuration(appointment),
    bufferBeforeMinutes: appointment.bufferBeforeMinutesSnapshot,
    bufferAfterMinutes: appointment.bufferAfterMinutesSnapshot,
  }).operationalEnd;
}

function getAgendaMinutes(date: Date) {
  return date.getHours() * 60 + date.getMinutes();
}

function getAgendaTopPx(minutesFromDayStart: number, gridStartMinutes: number) {
  return (minutesFromDayStart - gridStartMinutes) * weeklyAgendaPixelsPerMinute;
}

function getAgendaHeightPx(startMinutes: number, endMinutes: number) {
  return Math.max(0, (endMinutes - startMinutes) * weeklyAgendaPixelsPerMinute);
}

function getAgendaWindowHeight(startMinutes: number, endMinutes: number) {
  return getAgendaHeightPx(startMinutes, endMinutes) + weeklyAgendaBottomPadding;
}

function OperationalBufferBands({ appointment, color }: {
  appointment: WeeklyAgendaAppointment;
  color: string;
}) {
  const before = appointment.bufferBeforeMinutesSnapshot ?? 0;
  const after = appointment.bufferAfterMinutesSnapshot ?? 0;
  if (before === 0 && after === 0) return null;
  return (
    <>
      {before > 0 && (
        <span
          data-testid="agenda-buffer-before"
          className="pointer-events-none absolute inset-x-0 top-0 border-b border-dashed"
          style={{ height: before * weeklyAgendaPixelsPerMinute, borderColor: colorWithAlpha(color, 0.55), backgroundColor: colorWithAlpha(color, 0.08) }}
        />
      )}
      {after > 0 && (
        <span
          data-testid="agenda-buffer-after"
          className="pointer-events-none absolute inset-x-0 bottom-0 border-t border-dashed"
          style={{ height: after * weeklyAgendaPixelsPerMinute, borderColor: colorWithAlpha(color, 0.55), backgroundColor: colorWithAlpha(color, 0.08) }}
        />
      )}
    </>
  );
}

function AvailabilityWindowBands({ appointment, color }: {
  appointment: WeeklyAgendaAppointment;
  color: string;
}) {
  const operationalStart = getWeeklyAppointmentOperationalStart(appointment).getTime();
  return <>{(appointment.availabilityWindows ?? []).map((window, index) => {
    const start = parseISO(window.startTime);
    const end = parseISO(window.endTime);
    const top = Math.max(0, (start.getTime() - operationalStart) / 60_000) * weeklyAgendaPixelsPerMinute;
    const height = Math.max(2, (end.getTime() - start.getTime()) / 60_000 * weeklyAgendaPixelsPerMinute);
    return <span
      key={`${window.startTime}-${window.endTime}`}
      data-testid="agenda-availability-window"
      title={`Disponível ${format(start, "HH:mm")}–${format(end, "HH:mm")}`}
      aria-label={`Disponível das ${format(start, "HH:mm")} às ${format(end, "HH:mm")}`}
      className="pointer-events-none absolute inset-x-1 z-[1] rounded border border-dashed"
      style={{
        top,
        height,
        borderColor: colorWithAlpha(color, 0.8),
        background: `repeating-linear-gradient(135deg, ${colorWithAlpha(color, 0.06)}, ${colorWithAlpha(color, 0.06)} 4px, ${colorWithAlpha(color, 0.2)} 4px, ${colorWithAlpha(color, 0.2)} 7px)`,
      }}
    />;
  })}</>;
}

function createAgendaHours(startMinutes: number, endMinutes: number) {
  const startHour = Math.floor(startMinutes / 60);
  const endHour = Math.ceil(endMinutes / 60);
  return Array.from({ length: endHour - startHour + 1 }, (_, index) => startHour + index);
}

function createAgendaSlots(startMinutes: number, endMinutes: number, step: number) {
  const firstSlot = Math.ceil(startMinutes / step) * step;
  const slotCount = Math.max(0, Math.floor((endMinutes - firstSlot) / step));
  return Array.from({ length: slotCount }, (_, index) => firstSlot + index * step);
}

function getDayAgendaWindow(appointments: WeeklyAgendaAppointment[]) {
  if (appointments.length === 0) {
    return {
      startMinutes: weeklyAgendaStartMinutes,
      endMinutes: weeklyAgendaEndMinutes,
      hasExtraHours: false,
    };
  }

  const appointmentStartMinutes = appointments.map((appointment) => getAgendaMinutes(getWeeklyAppointmentOperationalStart(appointment)));
  const appointmentEndMinutes = appointments.map((appointment) => {
    const start = getWeeklyAppointmentOperationalStart(appointment);
    const end = getWeeklyAppointmentOperationalEnd(appointment);
    const endMinutes = getAgendaMinutes(end);
    return format(start, "yyyy-MM-dd") === format(end, "yyyy-MM-dd") ? endMinutes : 24 * 60;
  });
  const earliestAppointment = Math.min(...appointmentStartMinutes);
  const latestAppointmentEnd = Math.max(...appointmentEndMinutes);
  const startMinutes = Math.max(0, Math.min(weeklyAgendaStartMinutes, Math.floor(earliestAppointment / 60) * 60));
  const endMinutes = Math.min(24 * 60, Math.max(weeklyAgendaEndMinutes, Math.ceil(latestAppointmentEnd / 60) * 60));

  return {
    startMinutes,
    endMinutes,
    hasExtraHours: startMinutes < weeklyAgendaStartMinutes || endMinutes > weeklyAgendaEndMinutes,
  };
}

function isAppointmentVisibleOnGrid(appointment: WeeklyAgendaAppointment, startMinutes: number, endMinutes: number) {
  const start = getWeeklyAppointmentOperationalStart(appointment);
  const end = getWeeklyAppointmentOperationalEnd(appointment);
  return getAgendaMinutes(end) > startMinutes && getAgendaMinutes(start) < endMinutes;
}

function getAppointmentStartSlotKey(appointment: WeeklyAgendaAppointment) {
  return format(parseISO(appointment.startTime), "HH:mm");
}

function groupAppointmentsByStart(appointments: WeeklyAgendaAppointment[]) {
  const grouped = new Map<string, WeeklyAgendaAppointment[]>();

  appointments.forEach((appointment) => {
    const key = getAppointmentStartSlotKey(appointment);
    const list = grouped.get(key) || [];
    list.push(appointment);
    grouped.set(key, list);
  });

  return Array.from(grouped.entries())
    .map(([slotKey, items]) => ({
      slotKey,
      appointments: items.sort((a, b) => a.barberId - b.barberId || a.customerName.localeCompare(b.customerName)),
    }))
    .sort((a, b) => a.slotKey.localeCompare(b.slotKey));
}

type WeeklyAgendaAppointmentLayout = {
  laneIndex: number;
  laneCount: number;
};

function getWeeklyAppointmentKey(appointment: WeeklyAgendaAppointment) {
  return appointment.agendaEntryKey ?? String(appointment.id);
}

function agendaSegmentLabel(appointment: WeeklyAgendaAppointment) {
  const { multiServiceSegmentPosition: position, serviceSegments } = appointment;
  return position === undefined ? "" : ` · Serviço ${position + 1} de ${serviceSegments?.length ?? position + 1}`;
}

type WeeklyAgendaCrowdedGroup = {
  id: string;
  appointments: WeeklyAgendaAppointment[];
  startMinutes: number;
  endMinutes: number;
  topPx?: number;
  heightPx?: number;
  laneIndex?: number;
  laneCount?: number;
};

const crowdedGroupThreshold = 4;
const startSummaryHeightPx = 46;
const doubleSummaryHeightPx = 58;
const startSummaryGroupColor = "#94a3b8";

function getClippedAppointmentMinutes(
  appointment: WeeklyAgendaAppointment,
  startMinutes: number,
  endMinutes: number,
) {
  const start = getWeeklyAppointmentOperationalStart(appointment);
  const end = getWeeklyAppointmentOperationalEnd(appointment);

  return {
    startMinutes: Math.max(startMinutes, getAgendaMinutes(start)),
    endMinutes: Math.min(endMinutes, getAgendaMinutes(end)),
  };
}

function createAppointmentLayouts(
  appointments: WeeklyAgendaAppointment[],
  startMinutes: number,
  endMinutes: number,
) {
  const layouts = new Map<string, WeeklyAgendaAppointmentLayout>();
  const sortedAppointments = appointments
    .map((appointment) => ({
      appointment,
      ...getClippedAppointmentMinutes(appointment, startMinutes, endMinutes),
    }))
    .filter((item) => item.endMinutes > item.startMinutes)
    .sort((a, b) =>
      a.startMinutes - b.startMinutes ||
      a.endMinutes - b.endMinutes ||
      a.appointment.barberId - b.appointment.barberId ||
      a.appointment.customerName.localeCompare(b.appointment.customerName),
    );

  const commitCluster = (cluster: typeof sortedAppointments) => {
    const laneEndMinutes: number[] = [];
    const clusterLayouts = new Map<string, WeeklyAgendaAppointmentLayout>();

    cluster.forEach((item) => {
      const laneIndex = laneEndMinutes.findIndex((laneEnd) => laneEnd <= item.startMinutes);
      const resolvedLaneIndex = laneIndex === -1 ? laneEndMinutes.length : laneIndex;
      laneEndMinutes[resolvedLaneIndex] = item.endMinutes;
      clusterLayouts.set(getWeeklyAppointmentKey(item.appointment), { laneIndex: resolvedLaneIndex, laneCount: 1 });
    });

    const laneCount = Math.max(1, laneEndMinutes.length);
    clusterLayouts.forEach((layout, appointmentKey) => {
      layouts.set(appointmentKey, { ...layout, laneCount });
    });
  };

  let currentCluster: typeof sortedAppointments = [];
  let currentClusterEndMinutes = 0;

  sortedAppointments.forEach((item) => {
    if (currentCluster.length === 0) {
      currentCluster = [item];
      currentClusterEndMinutes = item.endMinutes;
      return;
    }

    if (item.startMinutes < currentClusterEndMinutes) {
      currentCluster.push(item);
      currentClusterEndMinutes = Math.max(currentClusterEndMinutes, item.endMinutes);
      return;
    }

    commitCluster(currentCluster);
    currentCluster = [item];
    currentClusterEndMinutes = item.endMinutes;
  });

  if (currentCluster.length > 0) {
    commitCluster(currentCluster);
  }

  return layouts;
}

function createCrowdedAppointmentGroups(
  appointments: WeeklyAgendaAppointment[],
  startMinutes: number,
  endMinutes: number,
) {
  const groups: WeeklyAgendaCrowdedGroup[] = [];
  const sortedAppointments = appointments
    .map((appointment) => ({
      appointment,
      ...getClippedAppointmentMinutes(appointment, startMinutes, endMinutes),
    }))
    .filter((item) => item.endMinutes > item.startMinutes)
    .sort((a, b) =>
      a.startMinutes - b.startMinutes ||
      a.endMinutes - b.endMinutes ||
      a.appointment.barberId - b.appointment.barberId ||
      a.appointment.customerName.localeCompare(b.appointment.customerName),
    );

  const commitCluster = (cluster: typeof sortedAppointments) => {
    if (cluster.length < crowdedGroupThreshold) return;

    groups.push({
      id: cluster.map((item) => item.appointment.id).join("-"),
      appointments: cluster.map((item) => item.appointment),
      startMinutes: Math.min(...cluster.map((item) => item.startMinutes)),
      endMinutes: Math.max(...cluster.map((item) => item.endMinutes)),
    });
  };

  let currentCluster: typeof sortedAppointments = [];
  let currentClusterEndMinutes = 0;

  sortedAppointments.forEach((item) => {
    if (currentCluster.length === 0) {
      currentCluster = [item];
      currentClusterEndMinutes = item.endMinutes;
      return;
    }

    if (item.startMinutes < currentClusterEndMinutes) {
      currentCluster.push(item);
      currentClusterEndMinutes = Math.max(currentClusterEndMinutes, item.endMinutes);
      return;
    }

    commitCluster(currentCluster);
    currentCluster = [item];
    currentClusterEndMinutes = item.endMinutes;
  });

  if (currentCluster.length > 0) {
    commitCluster(currentCluster);
  }

  return groups;
}

function createStartSummaryAppointmentGroups(
  appointments: WeeklyAgendaAppointment[],
  startMinutes: number,
  endMinutes: number,
  globalStartMinutes: number,
) {
  const grouped = new Map<number, WeeklyAgendaAppointment[]>();

  appointments.forEach((appointment) => {
    const clipped = getClippedAppointmentMinutes(appointment, startMinutes, endMinutes);
    if (clipped.endMinutes <= clipped.startMinutes) return;

    const appointmentStartMinutes = getAgendaMinutes(parseISO(appointment.startTime));
    const list = grouped.get(appointmentStartMinutes) || [];
    list.push(appointment);
    grouped.set(appointmentStartMinutes, list);
  });

  const groups: WeeklyAgendaCrowdedGroup[] = Array.from(grouped.entries())
    .sort(([firstStart], [secondStart]) => firstStart - secondStart)
    .map(([groupStartMinutes, groupAppointments]) => {
      const sortedAppointments = groupAppointments.sort(
        (a, b) => a.barberId - b.barberId || a.customerName.localeCompare(b.customerName),
      );
      const clippedEndMinutes = Math.max(
        ...sortedAppointments.map((appointment) =>
          getClippedAppointmentMinutes(appointment, startMinutes, endMinutes).endMinutes,
        ),
      );
      const hasMultipleAppointments = sortedAppointments.length > 1;
      const durationHeightPx = Math.max(34, getAgendaHeightPx(groupStartMinutes, clippedEndMinutes));
      const heightPx =
        sortedAppointments.length === 2
          ? Math.max(doubleSummaryHeightPx, durationHeightPx)
          : hasMultipleAppointments
            ? Math.max(startSummaryHeightPx, durationHeightPx)
            : durationHeightPx;
      const timeTopPx = getAgendaTopPx(groupStartMinutes, globalStartMinutes);

      return {
        id: `start-${groupStartMinutes}-${sortedAppointments.map((appointment) => appointment.id).join("-")}`,
        appointments: sortedAppointments,
        startMinutes: groupStartMinutes,
        endMinutes: clippedEndMinutes,
        topPx: timeTopPx,
        heightPx,
      };
    });

  const commitCluster = (cluster: typeof groups) => {
    const laneEndMinutes: number[] = [];

    cluster.forEach((group) => {
      const laneIndex = laneEndMinutes.findIndex((laneEnd) => laneEnd <= group.startMinutes);
      const resolvedLaneIndex = laneIndex === -1 ? laneEndMinutes.length : laneIndex;
      const visualEndMinutes = group.startMinutes + (group.heightPx || 0) / weeklyAgendaPixelsPerMinute;
      laneEndMinutes[resolvedLaneIndex] = Math.max(group.endMinutes, visualEndMinutes);
      group.laneIndex = resolvedLaneIndex;
    });

    const laneCount = Math.max(1, laneEndMinutes.length);
    cluster.forEach((group) => {
      group.laneCount = laneCount;
    });
  };

  let currentCluster: typeof groups = [];
  let currentClusterEndMinutes = 0;

  groups.forEach((group) => {
    const visualEndMinutes = group.startMinutes + (group.heightPx || 0) / weeklyAgendaPixelsPerMinute;
    const effectiveEndMinutes = Math.max(group.endMinutes, visualEndMinutes);

    if (currentCluster.length === 0) {
      currentCluster = [group];
      currentClusterEndMinutes = effectiveEndMinutes;
      return;
    }

    if (group.startMinutes < currentClusterEndMinutes) {
      currentCluster.push(group);
      currentClusterEndMinutes = Math.max(currentClusterEndMinutes, effectiveEndMinutes);
      return;
    }

    commitCluster(currentCluster);
    currentCluster = [group];
    currentClusterEndMinutes = effectiveEndMinutes;
  });

  if (currentCluster.length > 0) {
    commitCluster(currentCluster);
  }

  return groups;
}

function formatAppointmentCount(count: number) {
  return `${count} ${count === 1 ? "marcação" : "marcações"}`;
}

function formatAgendaGroupCount(entries: WeeklyAgendaAppointment[]) {
  return entries.some(isLegacyAgendaBlock) ? `${entries.length} períodos` : formatAppointmentCount(entries.length);
}

function getCompactBarberName(name: string | null | undefined, fallbackName: string) {
  return name?.trim().split(/\s+/)[0] || fallbackName;
}

function getDailyAppointmentLabel(count: number, hasBlocks = false, hasPending = false) {
  if (count === 0) return hasPending ? "Reservado" : hasBlocks ? "Bloqueios" : "Sem registos";
  return `${count} no dia`;
}

export function getAppointmentContactLinks(phone?: string | null) {
  const trimmedPhone = phone?.trim() ?? "";
  const digits = trimmedPhone.replace(/\D/g, "");
  const normalizedDigits = digits.length === 9 && digits.startsWith("9") ? `351${digits}` : digits;
  const displayPhone = normalizedDigits ? `+${normalizedDigits}` : trimmedPhone;

  return {
    displayPhone,
    tel: normalizedDigits ? `tel:+${normalizedDigits}` : "",
    sms: normalizedDigits ? `sms:+${normalizedDigits}` : "",
  };
}

export function getCommunicationAttentionLabel(appointment: WeeklyAgendaAppointment) {
  const pending = (appointment.communicationFailures ?? []).filter(isPendingAppointmentCommunicationFailure);
  if (!pending.length) return null;
  if (pending.some(failure => failure.smsStatus)) return "Comunicação por verificar";
  return pending.some((failure) => failure.whatsappStatus !== "unconfirmed")
    ? "WhatsApp não entregue" : "WhatsApp sem confirmação";
}

function CommunicationFailureBadge({ appointment, compact = false }: { appointment: WeeklyAgendaAppointment; compact?: boolean }) {
  const label = getCommunicationAttentionLabel(appointment);
  if (!label) return null;
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-full border border-rose-400/40 bg-rose-200/30 font-semibold text-rose-800",
        compact ? "h-4 px-1 text-[8px]" : "px-2 py-0.5 text-[10px]",
      )}
      data-testid="appointment-whatsapp-failure-badge"
      title={label}
    >
      <AlertTriangle className={compact ? "h-2.5 w-2.5 shrink-0" : "h-3 w-3 shrink-0"} />
      {!compact && <span className="truncate">{label}</span>}
    </span>
  );
}

export function WeeklyAgenda({
  weekStartDate,
  appointments,
  barbers,
  services,
  isLoading,
  selectedBarberFilter,
  selectedStatusFilter,
  canFilterBarbers,
  canManageSchedule,
  canCreateManualAppointment = canManageSchedule,
  calendarBlocks: allCalendarBlocks = [],
  canBlockTime = canManageSchedule,
  onBarberFilterChange,
  onStatusFilterChange,
  onPreviousWeek,
  onNextWeek,
  onToday,
  onException,
  onManualBooking,
  renderSeparatedManualBooking,
  onCreateAtSlot,
  moveCalendar, onMoveAppointment, canReassign = false, ownBarberId, slotInterval = 30,
  onSelectAppointment,
  getStatusLabel,
}: {
  weekStartDate?: Date;
  appointments: WeeklyAgendaAppointment[];
  barbers?: WeeklyAgendaBarber[];
  services?: WeeklyAgendaService[];
  isLoading: boolean;
  selectedBarberFilter: string;
  selectedStatusFilter: AppointmentStatusFilter;
  canFilterBarbers: boolean;
  canManageSchedule?: boolean;
  canCreateManualAppointment?: boolean;
  calendarBlocks?: CalendarBusyPeriod[];
  canBlockTime?: boolean;
  onBarberFilterChange: (value: string) => void;
  onStatusFilterChange: (value: AppointmentStatusFilter) => void;
  onPreviousWeek?: () => void;
  onNextWeek?: () => void;
  onToday?: () => void;
  onException: (date?: Date) => void;
  onManualBooking: (date?: Date) => void;
  renderSeparatedManualBooking?: (date: Date) => ReactNode;
  onCreateAtSlot: (date: Date, time: string, barberId?: number) => void;
  canReassign?: boolean;
  ownBarberId?: number;
  slotInterval?: number;
  moveCalendar: MoveCalendar;
  onMoveAppointment: (appointment: WeeklyAgendaAppointment, date: Date, time: string, barberId?: number) => void;
  onSelectAppointment: (appointment: WeeklyAgendaAppointment) => void;
  getStatusLabel: (status: string) => string;
}) {
  const agendaCopy = useBusinessCopy().agenda;
  const branding = useBusinessBranding();
  const ServiceIcon = useBusinessServiceIcon();
  const { defaultColor } = getProfessionalColorOptions(branding);
  const normalizeActiveColor = (color?: string | null) => normalizeProfessionalColor(color, defaultColor);
  const [selectedCrowdedGroup, setSelectedCrowdedGroup] = useState<WeeklyAgendaCrowdedGroup | null>(null);
  const [internalWeekStartDate, setInternalWeekStartDate] = useState(() => startOfWeek(new Date(), { weekStartsOn: 1 }));
  const visibleWeekStartDate = weekStartDate || internalWeekStartDate;
  const [selectedDayKey, setSelectedDayKey] = useState(() => getDateKey(new Date()));
  const handlePreviousWeek = () => {
    if (onPreviousWeek) {
      onPreviousWeek();
      return;
    }
    setInternalWeekStartDate((current) => addDays(current, -7));
  };
  const handleNextWeek = () => {
    if (onNextWeek) {
      onNextWeek();
      return;
    }
    setInternalWeekStartDate((current) => addDays(current, 7));
  };
  const pastDays = useRef<HTMLDetailsElement>(null);
  const todayCard = useRef<HTMLDivElement>(null);
  const [returningToday, setReturningToday] = useState(false);
  const handleToday = () => {
    if (pastDays.current) pastDays.current.open = false;
    setReturningToday(true);
    if (onToday) {
      onToday();
      setSelectedDayKey(getDateKey(new Date()));
      return;
    }
    const todayWeekStart = startOfWeek(new Date(), { weekStartsOn: 1 });
    setInternalWeekStartDate(todayWeekStart);
    setSelectedDayKey(getDateKey(new Date()));
  };
  const calendarBlocks = useMemo(() => allCalendarBlocks.filter(block => selectedBarberFilter === "all" || block.barberId === null || String(block.barberId) === selectedBarberFilter), [allCalendarBlocks, selectedBarberFilter]);
  const calendarDays = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(visibleWeekStartDate, index)),
    [visibleWeekStartDate],
  );
  const todayKey = getDateKey(new Date());
  const todayIndex = calendarDays.findIndex(day => getDateKey(day) === todayKey);
  useEffect(() => {
    if (!returningToday || isLoading || todayIndex < 0) return;
    if (todayCard.current?.getClientRects().length) {
      todayCard.current.scrollIntoView({ block: "start", behavior: "instant" });
    }
    setReturningToday(false);
  }, [returningToday, isLoading, todayIndex]);

  useEffect(() => {
    const weekContainsSelectedDay = calendarDays.some((day) => getDateKey(day) === selectedDayKey);
    if (!weekContainsSelectedDay) {
      setSelectedDayKey(getDateKey(visibleWeekStartDate));
    }
  }, [calendarDays, selectedDayKey, visibleWeekStartDate]);
  const barbersById = useMemo(
    () => new Map((barbers || []).map((barber) => [barber.id, barber])),
    [barbers],
  );
  const servicesById = useMemo(
    () => new Map((services || []).map((service) => [service.id, service])),
    [services],
  );
  const appointmentsByDay = useMemo(() => {
    const grouped = new Map<string, WeeklyAgendaAppointment[]>();
    for (const day of calendarDays) grouped.set(getDateKey(day), []);

    appointments.forEach((appointment) => {
      const key = getDateKey(parseISO(appointment.startTime));
      const list = grouped.get(key);
      if (list) list.push(appointment);
    });

    grouped.forEach((items) => {
      items.sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
    });

    return grouped;
  }, [appointments, calendarDays]);
  const selectedDay = useMemo(
    () => calendarDays.find((day) => getDateKey(day) === selectedDayKey) || calendarDays[0] || visibleWeekStartDate,
    [calendarDays, selectedDayKey, visibleWeekStartDate],
  );
  const selectedDayAppointments = useMemo(
    () => appointmentsByDay.get(getDateKey(selectedDay)) || [],
    [appointmentsByDay, selectedDay],
  );
  const resourceBarbers = useMemo(() => {
    const allBarbers = barbers || [];
    if (selectedBarberFilter !== "all") {
      return allBarbers.filter((barber) => String(barber.id) === selectedBarberFilter);
    }
    return allBarbers;
  }, [barbers, selectedBarberFilter]);

  const agendaWindowsByDay = useMemo(() => {
    const windows = new Map<string, ReturnType<typeof getDayAgendaWindow>>();
    calendarDays.forEach((day) => {
      const key = getDateKey(day);
      windows.set(key, getDayAgendaWindow(appointmentsByDay.get(key) || []));
    });
    return windows;
  }, [appointmentsByDay, calendarDays]);
  const globalAgendaStartMinutes = useMemo(
    () => Math.min(...Array.from(agendaWindowsByDay.values()).map((window) => window.startMinutes), weeklyAgendaStartMinutes),
    [agendaWindowsByDay],
  );
  const globalAgendaEndMinutes = useMemo(
    () => Math.max(...Array.from(agendaWindowsByDay.values()).map((window) => window.endMinutes), weeklyAgendaEndMinutes),
    [agendaWindowsByDay],
  );
  const weeklyAgendaHeight = getAgendaWindowHeight(globalAgendaStartMinutes, globalAgendaEndMinutes);
  const weeklyAgendaHours = useMemo(
    () => createAgendaHours(globalAgendaStartMinutes, globalAgendaEndMinutes),
    [globalAgendaStartMinutes, globalAgendaEndMinutes],
  );
  const selectedDayAgendaWindow = useMemo(
    () => getDayAgendaWindow(selectedDayAppointments),
    [selectedDayAppointments],
  );
  const selectedDayAgendaStartMinutes = selectedDayAgendaWindow.startMinutes;
  const selectedDayAgendaEndMinutes = selectedDayAgendaWindow.endMinutes;
  const selectedDayAgendaHeight = getAgendaWindowHeight(selectedDayAgendaStartMinutes, selectedDayAgendaEndMinutes);
  const selectedDayAgendaHours = useMemo(
    () => createAgendaHours(selectedDayAgendaStartMinutes, selectedDayAgendaEndMinutes),
    [selectedDayAgendaStartMinutes, selectedDayAgendaEndMinutes],
  );
  const [drag, setDrag] = useState<WeeklyAgendaAppointment | null>(null);
  const [validSlots, setValidSlots] = useState<Set<string> | null>(null);
  const step = drag ? slotInterval : weeklyAgendaSlotMinutes;
  const selectedDayAgendaSlots = useMemo(
    () => createAgendaSlots(selectedDayAgendaStartMinutes, selectedDayAgendaEndMinutes, step),
    [selectedDayAgendaStartMinutes, selectedDayAgendaEndMinutes, step],
  );

  const draggable = (row: WeeklyAgendaAppointment) => Boolean(canManageSchedule &&
    moveCalendar.working && moveCalendar.shop && moveCalendar.blocksReady &&
    Number.isInteger(row.editRevision) &&
    canDragPlan(row, moveCalendar, slotInterval) &&
    (canReassign || (ownBarberId === row.barberId && !row.serviceSegments?.some(s => s.barberId !== ownBarberId))) && row.canManage !== false &&
    row.status === "booked" && !isLegacyAgendaBlock(row));
  const fetchMoveSlots = createMoveSlots(moveCalendar, allCalendarBlocks, slotInterval, services ?? []);
  const touch = useTouchMove(slotInterval, id => barbersById.get(id)?.name ?? "", onMoveAppointment, fetchMoveSlots);
  const [hover, setHover] = useState<string | null>(null);
  const stopPointer = useRef<() => void>();
  const ignoreClick = useRef(false);
  useEffect(() => () => stopPointer.current?.(), []);
  function startPointer(event: ReactPointerEvent<HTMLButtonElement>, row: WeeklyAgendaAppointment) {
    if (event.button !== 0 || !event.isPrimary) return;
    ignoreClick.current = false;
    if (!draggable(row) || event.pointerType === "touch") return;
    stopPointer.current?.();
    const { pointerId, clientX, clientY, currentTarget } = event;
    const controller = new AbortController();
    const grid = currentTarget.closest<HTMLElement>('[data-testid="weekly-agenda"]');
    if (!grid) return;
    const scroller = agendaScrollParent(grid);
    let point = { x:clientX, y:clientY };
    let active = false;
    let ready = false;
    function slot(p: Point) {
      const cell = document.elementFromPoint(p.x, p.y)?.closest<HTMLElement>("[data-agenda-time]");
      return cell && grid?.contains(cell) ? cell : undefined;
    }
    const preview = trackDestination<string>(
      p => slot(p)?.dataset.moveSlot ?? null, setHover, (p, elapsed) => {
        if (!slot(p)) return false;
        const viewport = scroller === document.scrollingElement;
        const bounds = viewport ? null : scroller.getBoundingClientRect();
        const top = Math.max(0, bounds?.top ?? 0);
        const bottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
        const dy = edgeDelta(p.y - top, bottom - top, elapsed);
        if (!dy) return false;
        const before = scroller.scrollTop;
        scroller.scrollTop += dy;
        return scroller.scrollTop !== before;
      });
    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      point = { x:e.clientX, y:e.clientY };
      if (!active && Math.hypot(e.clientX - clientX, e.clientY - clientY) < 6) return;
      if (!active) {
        active = true;
        clearMoveFeedback();
        currentTarget.setPointerCapture(pointerId);
        setDrag(moveSource(row, services));
        const ids = canReassign ? resourceBarbers.map(b => b.id) : [row.barberId];
        void fetchMoveSlots(row, selectedDay, ids, controller.signal).then(result => {
          if (controller.signal.aborted) return;
          flushSync(() => setValidSlots(result));
          ready = true;
          window.addEventListener("scroll", preview.refresh, true);
          preview.move(point);
        }).catch(() => { if (!controller.signal.aborted) { cancel(); toast({ title: "Não foi possível verificar os horários. Tente novamente." }); } });
      } else if (ready) preview.move(point);
    }
    function finish(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      const lift = {x:e.clientX, y:e.clientY};
      const cell = slot(lift);
      const key = preview.release(lift);
      cancel();
      if (!key) {
        if (active && !cell) showMoveFeedback("Movimento cancelado", "Largou a marcação fora da grelha.");
        else if (active && (Math.abs(e.clientY - clientY) > 8 || Math.abs(e.clientX - clientX) > 24)) {
          showMoveFeedback("Marcação não movida", ready
            ? "Escolha um horário destacado para a duração e o profissional selecionados."
            : "A verificação ainda não tinha terminado. Tente novamente.");
        }
        return;
      }
      const [date, minutes, id] = key.split("/");
      const barberId = Number(id) || row.barberId;
      if (!canReassign && barberId !== row.barberId) return;
      const time = formatAgendaMinutes(Number(minutes));
      if (barberId === row.barberId && date === getDateKey(parseISO(row.startTime)) &&
          time === format(parseISO(row.startTime), "HH:mm")) return;
      onMoveAppointment(row, parseISO(date), time, barberId);
    }
    function escape(e: KeyboardEvent) { if (e.key === "Escape") cancel(); }
    function cancel() {
      controller.abort();
      preview.stop();
      window.removeEventListener("scroll", preview.refresh, true);
      if (currentTarget.hasPointerCapture(pointerId)) currentTarget.releasePointerCapture(pointerId);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancel);
      currentTarget.removeEventListener("lostpointercapture", cancel);
      if (active) {
        ignoreClick.current = true;
        setDrag(null);
        setValidSlots(null);
        setHover(null);
      }
      stopPointer.current = undefined;
    }
    stopPointer.current = cancel;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
    currentTarget.addEventListener("lostpointercapture", cancel);
  }
  function destination(day: Date, minutes: number, barberId?: number) {
    const key = getDateKey(day) + "/" + minutes + "/" + (barberId ?? "");
    const allowed = Boolean(drag && barberId && validSlots?.has(key));
    return {
      "data-move-slot": allowed ? key : undefined,
      ...(drag ? { disabled: !allowed } : {}),
      children: drag && allowed && hover === key ? (
        <span data-testid="move-ghost" className="pointer-events-none absolute inset-x-0 -top-px z-40 rounded-md border-2 border-primary bg-card/95 px-1 text-xs font-bold text-primary"
          style={{ height: drag.durationMinutes * weeklyAgendaPixelsPerMinute }}>
          {formatAgendaMinutes(minutes)}–{formatAgendaMinutes(minutes + drag.durationMinutes)} · {drag.durationMinutes} min
        </span>
      ) : null,
    };
  }

  const weekLabel = `${format(visibleWeekStartDate, "dd MMM", { locale: pt })} - ${format(addDays(visibleWeekStartDate, 6), "dd MMM yyyy", { locale: pt })}`;
  const visibleBarbers = (barbers || []).filter((barber) =>
    appointments.some((appointment) => appointment.barberId === barber.id),
  );

  const renderMobileAppointmentRow = (appointment: WeeklyAgendaAppointment) => {
    const start = parseISO(appointment.startTime);
    const end = getWeeklyAppointmentEnd(appointment);
    const barber = barbersById.get(appointment.barberId);
    const service = appointment.serviceId ? servicesById.get(appointment.serviceId) : undefined;
    const color = normalizeActiveColor(barber?.color);
    const serviceBadge = getAgendaServiceLabel(service, appointment.serviceNameSnapshot);
    const appointmentLabel = `${isLegacyAgendaBlock(appointment) ? "Abrir bloqueio" : "Abrir detalhes da marcação de"} ${appointment.customerName}, ${format(start, "HH:mm")} a ${format(end, "HH:mm")}${agendaSegmentLabel(appointment)}`;

    return (
      <button
        key={getWeeklyAppointmentKey(appointment)}
        type="button"
        aria-label={appointmentLabel}
        title={appointmentLabel}
        data-move-row={appointment.id}
        onTouchStart={event => { if (draggable(appointment)) touch.start(event, moveSource(appointment, services)); }}
        onContextMenu={event => { if (draggable(appointment)) event.preventDefault(); }}
        style={draggable(appointment) ? { WebkitTouchCallout: "none", WebkitUserSelect: "none", userSelect: "none" } : undefined}
        onClick={() => { if (!touch.suppressClick()) onSelectAppointment(appointment); }}
        className={cn(
          "grid w-full grid-cols-[64px_minmax(0,1fr)] gap-3 rounded-lg border border-white/10 bg-background/70 p-3 text-left transition hover:bg-white/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
          appointment.status !== "booked" && "opacity-70",
        )}
      >
        <div>
          <p className="text-sm font-bold text-primary">{format(start, "HH:mm")}</p>
          <p className="text-[11px] text-gray-400">{format(end, "HH:mm")}</p>
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <p className="truncate text-sm font-semibold text-white">{appointment.customerName}</p>
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-2">
            <span className="inline-flex h-5 max-w-full min-w-0 items-center gap-1 rounded-full border border-white/10 bg-white/[0.06] px-2 text-[10px] font-semibold uppercase tracking-wide text-gray-300">
              <ServiceIcon className="h-3 w-3 shrink-0" />
              <span className="min-w-0 truncate">{serviceBadge}{agendaSegmentLabel(appointment)}</span>
            </span>
          </div>
          <p className="mt-1 text-[11px] uppercase tracking-wide text-gray-400">{isLegacyAgendaBlock(appointment) ? (appointment.status === "booked" ? "Bloqueio" : "Bloqueio removido") : getStatusLabel(appointment.status)}</p>
          {getCommunicationAttentionLabel(appointment) && (
            <span className="mt-1 inline-flex"><CommunicationFailureBadge appointment={appointment} /></span>
          )}
          {Boolean((appointment.bufferBeforeMinutesSnapshot ?? 0) || (appointment.bufferAfterMinutesSnapshot ?? 0)) && (
            <p className="mt-1 text-[11px] text-gray-400">
              Ocupação: -{appointment.bufferBeforeMinutesSnapshot ?? 0} / +{appointment.bufferAfterMinutesSnapshot ?? 0} min
            </p>
          )}
        </div>
      </button>
    );
  };

  const renderCrowdedGroupRow = (appointment: WeeklyAgendaAppointment) => {
    const start = parseISO(appointment.startTime);
    const end = getWeeklyAppointmentEnd(appointment);
    const barber = barbersById.get(appointment.barberId);
    const service = appointment.serviceId ? servicesById.get(appointment.serviceId) : undefined;
    const color = normalizeActiveColor(barber?.color);

    return (
      <button
        key={getWeeklyAppointmentKey(appointment)}
        type="button"
        className="grid w-full grid-cols-[72px_minmax(0,1fr)] gap-3 rounded-lg border border-white/10 bg-background/70 p-3 text-left transition hover:bg-white/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        onClick={() => {
          setSelectedCrowdedGroup(null);
          onSelectAppointment(appointment);
        }}
      >
        <div>
          <p className="text-sm font-bold text-primary">{format(start, "HH:mm")}</p>
          <p className="text-[11px] text-gray-400">{format(end, "HH:mm")}</p>
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <p className="truncate text-sm font-semibold text-white">{appointment.customerName}</p>
          </div>
          <p className="mt-1 truncate text-xs text-gray-400">{barber?.name || agendaCopy.professional.fallbackName} · {getAgendaServiceLabel(service, appointment.serviceNameSnapshot)}</p>
          {getCommunicationAttentionLabel(appointment) && (
            <span className="mt-1 inline-flex"><CommunicationFailureBadge appointment={appointment} /></span>
          )}
        </div>
      </button>
    );
  };

  const renderMobileDay = (day: Date) => {
    const key = getDateKey(day);
    const dayAppointments = appointmentsByDay.get(key) || [];
    const slotGroups = groupAppointmentsByStart(dayAppointments);
    const dayBlocks = blocksOnDay(calendarBlocks, day).sort((a,b) => Date.parse(a.startTime) - Date.parse(b.startTime));

    return (
      <div
        key={key}
        ref={key === todayKey ? todayCard : undefined}
        aria-current={key === todayKey ? "date" : undefined}
        className={cn("scroll-mt-24 rounded-xl border p-3", key === todayKey
          ? "border-primary bg-primary/10" : "border-white/10 bg-background/60")}
        data-testid="day-agenda-mobile-barber"
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <p className={cn("font-bold text-white", key === todayKey && "text-primary")}>
              {key === todayKey ? "Hoje" : format(day, "EEEE", { locale: pt })}
            </p>
            <p className="text-xs text-gray-400">
              {key === todayKey && <span className="block">{format(day, "EEEE", { locale: pt })}</span>}
              {format(day, "dd/MM/yyyy")}
            </p>
            <HolidayLabel date={day} />
            <BlockDayLabel blocks={calendarBlocks} date={day} />
          </div>
          <div className="flex items-center gap-2">
            {canCreateManualAppointment && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1 border-white/10 px-2 text-xs"
                onClick={() => onCreateAtSlot(day, "09:00")}
              >
                <Plus className="h-3.5 w-3.5" /> Criar
              </Button>
            )}
            <span className="rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-gray-200">
              {getDailyAppointmentLabel(countAgendaAppointments(dayAppointments), dayAppointments.some(isLegacyAgendaBlock) || blocksOnDay(calendarBlocks,day).some(block=>block.requestId===undefined), blocksOnDay(calendarBlocks,day).some(block=>block.requestId!==undefined))}
            </span>
          </div>
        </div>
        {dayBlocks.length > 0 && <div className="mb-2 space-y-2">{dayBlocks.map(block => (
          <div key={block.id} data-testid={block.requestId === undefined ? "agenda-block-mobile" : "agenda-pending-request-mobile"} className={cn("rounded-lg border p-2 text-sm", block.requestId === undefined ? "border-orange-400/40 bg-orange-400/15 text-orange-200" : "agenda-pending-band border-sky-400/55 bg-sky-400/20 text-sky-100")}>
            <p className="font-semibold">{format(new Date(block.startTime), getDateKey(new Date(block.startTime)) === key ? "HH:mm" : "dd/MM HH:mm")}–{format(new Date(block.endTime), getDateKey(new Date(block.endTime)) === key ? "HH:mm" : "dd/MM HH:mm")} · {block.requestId !== undefined ? "Pendente de aprovação" : block.barberId === null ? "Encerrado" : "Bloqueado"}</p>
            <p className="break-words">{block.barberId === null ? "Estabelecimento" : barbersById.get(block.barberId)?.name ?? "Profissional"}</p>
            {block.requestId === undefined && block.reason && <p className="break-words text-xs">{block.reason}</p>}
          </div>
        ))}</div>}
        {slotGroups.length > 0 ? (
          <div className="space-y-2">
            {slotGroups.map((group) => (
              <div key={group.slotKey} className="rounded-lg border border-white/10 bg-white/[0.02] p-2">
                {group.appointments.length > 1 && (
                  <div className="mb-2 flex items-center justify-between gap-2 px-1">
                    <p className="text-xs font-bold text-white">
                      {group.slotKey} · {formatAgendaGroupCount(group.appointments)}
                    </p>
                    <div className="flex -space-x-1">
                      {group.appointments.slice(0, 4).map((appointment) => {
                        const barber = barbersById.get(appointment.barberId);
                        return (
                          <span
                            key={getWeeklyAppointmentKey(appointment)}
                            className="h-3 w-3 rounded-full border border-background"
                            style={{ backgroundColor: normalizeActiveColor(barber?.color) }}
                          />
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="space-y-2">
                  {group.appointments.map((appointment) => renderMobileAppointmentRow(appointment))}
                </div>
              </div>
            ))}
          </div>
        ) : dayBlocks.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/10 px-3 py-4 text-center text-sm text-gray-400">
            Sem marcações neste dia.
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <>
      {touch.overlay}
      <Card className="border-white/10 bg-card text-white" data-testid="weekly-agenda">
        <CardHeader className="gap-2 space-y-0 p-3 sm:p-4">
          <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
            <div>
              <CardTitle className="text-lg font-bold">Agenda semanal</CardTitle>
              <p className="mt-1 text-sm text-gray-400">{weekLabel}</p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <div className="grid grid-cols-[44px_1fr_44px] gap-2 sm:flex">
                <Button type="button" variant="outline" size="icon" className="h-10 border-white/10" onClick={handlePreviousWeek} aria-label="Semana anterior">
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button type="button" variant="outline" className="h-10 border-white/10" onClick={handleToday}>
                  Hoje
                </Button>
                <Button type="button" variant="outline" size="icon" className="h-10 border-white/10" onClick={handleNextWeek} aria-label="Semana seguinte">
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              {(canCreateManualAppointment || canBlockTime) && (
                <div className="grid grid-cols-2 gap-2 sm:flex">
                  {canBlockTime && (
                    <Button type="button" variant="outline" className="min-h-11 h-auto gap-1 border-white/10 px-1 text-xs sm:gap-2 sm:px-3 sm:text-sm" onClick={() => onException(selectedDay)}>
                      <Ban className="hidden h-4 w-4 min-[380px]:block" aria-hidden="true" /> Bloquear período
                    </Button>
                  )}
                  {canCreateManualAppointment && (
                    <Button type="button" variant="gold" className="min-h-11 h-auto gap-1 px-1 text-xs sm:gap-2 sm:px-3 sm:text-sm" onClick={() => onManualBooking(selectedDay)}>
                      <Plus className="hidden h-4 w-4 min-[380px]:block" aria-hidden="true" /> Nova marcação
                    </Button>
                  )}
                </div>
              )}
              {renderSeparatedManualBooking?.(selectedDay)}
            </div>
          </div>

          <div className="grid gap-2 min-[540px]:grid-cols-2 lg:max-w-xl">
            {canFilterBarbers ? (
              <Select value={selectedBarberFilter} onValueChange={onBarberFilterChange}>
                <SelectTrigger aria-label={agendaCopy.professional.filterPlaceholder} className="h-11 min-w-0 [&>span]:truncate sm:h-10 border-white/10 bg-background/60 text-white">
                  <SelectValue placeholder={agendaCopy.professional.filterPlaceholder} />
                </SelectTrigger>
                <SelectContent className="border-white/10 bg-card text-white">
                  <SelectItem value="all">{agendaCopy.professional.allFilter}</SelectItem>
                  {barbers?.map((barber) => (
                    <SelectItem key={barber.id} value={String(barber.id)}>{barber.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <div className="flex h-10 items-center rounded-md border border-white/10 bg-background/60 px-3 text-sm font-semibold text-primary">
                {barbers?.[0]?.name || agendaCopy.professional.fallbackName}
              </div>
            )}
            <Select value={selectedStatusFilter} onValueChange={(value) => onStatusFilterChange(value as AppointmentStatusFilter)}>
              <SelectTrigger aria-label="Filtrar por estado" className="h-11 min-w-0 sm:h-10 border-white/10 bg-background/60 text-white">
                <SelectValue placeholder="Filtrar estado" />
              </SelectTrigger>
              <SelectContent className="border-white/10 bg-card text-white">
                {appointmentStatusFilterOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {visibleBarbers.length > 0 && (
            <div className="flex min-w-0 flex-wrap gap-2">
              {visibleBarbers.map((barber) => (
                <span key={barber.id} className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-gray-300 sm:max-w-[220px]">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: normalizeActiveColor(barber.color) }} />
                  <span className="min-w-0 truncate">{barber.name}</span>
                </span>
              ))}
            </div>
          )}
        </CardHeader>
        <CardContent className="px-3 pb-3 sm:px-4 sm:pb-4">
          {isLoading ? (
            <div className="flex min-h-[360px] items-center justify-center">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
            </div>
          ) : (
            <>
              <div className="grid gap-3 lg:hidden" data-testid="day-agenda-mobile">
                {todayIndex > 0 && (
                  <details key={todayKey} ref={pastDays} className="rounded-xl border border-white/15">
                    <summary className="cursor-pointer px-3 py-3 text-sm font-medium">
                      Dias anteriores desta semana ({todayIndex})
                    </summary>
                    <div className="grid gap-3 p-2 pt-0">{calendarDays.slice(0, todayIndex).map(renderMobileDay)}</div>
                  </details>
                )}
                {calendarDays.slice(Math.max(0, todayIndex)).map(renderMobileDay)}
              </div>

              <div className="hidden space-y-4 lg:block">
                <div className="grid grid-cols-7 gap-2">
                  {calendarDays.map((day) => {
                    const key = getDateKey(day);
                    const dayAppointments = appointmentsByDay.get(key) || [];
                    const isSelected = key === getDateKey(selectedDay);

                    return (
                      <button
                        key={key}
                        type="button"
                        data-testid={`weekly-agenda-day-${key}`}
                        onClick={() => setSelectedDayKey(key)}
                        className={cn(
                          "flex min-h-[108px] min-w-0 flex-col items-stretch rounded-lg border px-3 py-2 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
                          isSelected
                            ? "brand-selection-ring border-primary bg-primary/10"
                            : "border-white/10 bg-background/50 hover:border-white/20 hover:bg-white/[0.04]",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-bold text-white">{format(day, "EEE", { locale: pt })}</p>
                            <p className="text-xs text-gray-400">{format(day, "dd/MM")}</p>
                          </div>
                          <span
                            className="shrink-0 rounded-full border border-white/10 bg-white/[0.05] px-2 py-0.5 text-[10px] font-bold uppercase text-gray-200"
                            data-testid={`weekly-agenda-day-count-${key}`}
                          >
                            {countAgendaAppointments(dayAppointments)}
                          </span>
                        </div>
                        <HolidayLabel date={day} />
                        <BlockDayLabel blocks={calendarBlocks} date={day} />
                        <p className="mt-auto break-words pt-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-gray-400">
                          {countAgendaAppointments(dayAppointments) === 0 ? getDailyAppointmentLabel(0, dayAppointments.some(isLegacyAgendaBlock) || blocksOnDay(calendarBlocks,day).some(block=>block.requestId===undefined), blocksOnDay(calendarBlocks,day).some(block=>block.requestId!==undefined)) : "Marcações"}
                        </p>
                        <div className="mt-1 flex h-3 shrink-0 -space-x-1" aria-hidden={dayAppointments.length === 0}>
                          {dayAppointments.length > 0 &&
                            dayAppointments.slice(0, 6).map((appointment) => {
                              const barber = barbersById.get(appointment.barberId);
                              return (
                                <span
                                  key={getWeeklyAppointmentKey(appointment)}
                                  className="h-3 w-3 rounded-full border border-background"
                                  style={{ backgroundColor: normalizeActiveColor(barber?.color) }}
                                />
                              );
                            })}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div>
                  <div className="mb-3 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-xs uppercase tracking-widest text-primary">Vista diária</p>
                      <h3 className="text-lg font-bold text-white">
                        {format(selectedDay, "EEEE, dd/MM/yyyy", { locale: pt })}
                        <HolidayLabel date={selectedDay} />
                        <BlockDayLabel blocks={calendarBlocks} date={selectedDay} />
                      </h3>
                    </div>
                    <span className="rounded-full border border-white/10 bg-white/[0.05] px-3 py-1 text-xs font-semibold uppercase tracking-wide text-gray-300">
                      {getDailyAppointmentLabel(countAgendaAppointments(selectedDayAppointments), selectedDayAppointments.some(isLegacyAgendaBlock) || blocksOnDay(calendarBlocks,selectedDay).some(block=>block.requestId===undefined), blocksOnDay(calendarBlocks,selectedDay).some(block=>block.requestId!==undefined))}
                    </span>
                  </div>

                  {resourceBarbers.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center text-sm text-gray-400">
                      {agendaCopy.professional.empty}
                    </div>
                  ) : (
                    <div className="weekly-agenda-horizontal-scroll" data-testid="day-agenda-grid">
                      <div
                        className="min-w-full"
                        style={{
                          minWidth: `${72 + resourceBarbers.length * 260}px`,
                        }}
                      >
                        <div
                          className="grid"
                          style={{
                            gridTemplateColumns: `72px repeat(${resourceBarbers.length}, minmax(260px, 1fr))`,
                          }}
                        >
                          <div />
                          {resourceBarbers.map((barber) => (
                            <div key={barber.id} data-testid="day-agenda-barber-header" className="border-b border-white/10 px-3 pb-3 text-center">
                              <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1">
                                <span
                                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: normalizeActiveColor(barber.color) }}
                                />
                                <span className="truncate text-sm font-bold text-white">{barber.name}</span>
                              </div>
                            </div>
                          ))}
                        </div>

                        <div
                          className="grid overflow-hidden rounded-xl border border-white/10 bg-background/40"
                          style={{
                            gridTemplateColumns: `72px repeat(${resourceBarbers.length}, minmax(260px, 1fr))`,
                          }}
                        >
                          <div className="relative border-r border-white/10 bg-background/80" style={{ height: selectedDayAgendaHeight }}>
                            {selectedDayAgendaHours.slice(0, -1).map((hour) => (
                              <span
                                key={hour}
                                className="absolute right-3 -translate-y-2 first:translate-y-0 text-xs text-gray-400"
                                style={{ top: getAgendaTopPx(hour * 60, selectedDayAgendaStartMinutes) }}
                              >
                                {String(hour).padStart(2, "0")}:00
                              </span>
                            ))}
                          </div>

                          {resourceBarbers.map((barber) => {
                            const barberAppointments = selectedDayAppointments.filter(
                              (appointment) =>
                                appointment.barberId === barber.id &&
                                isAppointmentVisibleOnGrid(
                                  appointment,
                                  selectedDayAgendaStartMinutes,
                                  selectedDayAgendaEndMinutes,
                                ),
                            );
                            const appointmentLayouts = createAppointmentLayouts(
                              barberAppointments,
                              selectedDayAgendaStartMinutes,
                              selectedDayAgendaEndMinutes,
                            );

                            return (
                              <div key={barber.id} className="relative border-r border-white/10 last:border-r-0" style={{ height: selectedDayAgendaHeight }}>
                                <BlockBands blocks={calendarBlocks} day={selectedDay} barberId={barber.id} startMinutes={selectedDayAgendaStartMinutes} endMinutes={selectedDayAgendaEndMinutes} />
                                {selectedDayAgendaHours.map((hour) => (
                                  <div
                                    key={hour}
                                    className="absolute left-0 right-0 border-t border-white/5"
                                    style={{ top: getAgendaTopPx(hour * 60, selectedDayAgendaStartMinutes) }}
                                  />
                                ))}
                                {(canCreateManualAppointment || drag) && selectedDayAgendaSlots.map((slotMinutes, index) => {
                                  const time = formatAgendaMinutes(slotMinutes);
                                  const top = getAgendaTopPx(slotMinutes, selectedDayAgendaStartMinutes);
                                  const height = getAgendaHeightPx(slotMinutes, slotMinutes + step);
                                  return (
                                    <button
                                      key={`resource-slot-${barber.id}-${time}`}
                                      type="button"
                                      data-agenda-time={time}
                                      tabIndex={index === 0 ? 0 : -1}
                                      onKeyDown={navigateAgendaTime}
                                      aria-keyshortcuts="ArrowUp ArrowDown Home End"
                                      aria-description="Use as setas para escolher a hora e Enter para criar a marcação."
                                      aria-label={`Criar marcação para ${barber.name} em ${format(selectedDay, "dd/MM/yyyy")} às ${time}`}
                                      className="absolute left-0 right-0 z-0 border-t border-transparent text-left transition enabled:hover:bg-primary/10 data-[move-slot]:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:z-30 focus-visible:bg-card focus-visible:-outline-offset-2 focus-visible:after:pl-2 focus-visible:after:text-xs focus-visible:after:text-foreground focus-visible:after:content-[attr(data-agenda-time)]"
                                      style={{ top, height, zIndex: drag ? 25 : undefined }}
                                      onClick={() => canCreateManualAppointment && onCreateAtSlot(selectedDay, time, barber.id)}
                                      {...destination(selectedDay, slotMinutes, barber.id)}
                                    />
                                  );
                                })}
                                {barberAppointments.map((appointment) => {
                                  const start = parseISO(appointment.startTime);
                                  const end = getWeeklyAppointmentEnd(appointment);
                                  const { startMinutes, endMinutes } = getClippedAppointmentMinutes(
                                    appointment,
                                    selectedDayAgendaStartMinutes,
                                    selectedDayAgendaEndMinutes,
                                  );
                                  const top = getAgendaTopPx(startMinutes, selectedDayAgendaStartMinutes);
                                  const height = getAgendaHeightPx(startMinutes, endMinutes);
                                  const layout = appointmentLayouts.get(getWeeklyAppointmentKey(appointment)) || { laneIndex: 0, laneCount: 1 };
                                  const laneWidth = 100 / layout.laneCount;
                                  const service = appointment.serviceId ? servicesById.get(appointment.serviceId) : undefined;
                                  const color = normalizeActiveColor(barber.color);
                                  const serviceBadge = getAgendaServiceLabel(service, appointment.serviceNameSnapshot);
                                  const isCompact = height < 46 || laneWidth < 55;
                                  const isTiny = height < 32;
                                  const appointmentLabel = `${isLegacyAgendaBlock(appointment) ? "Abrir bloqueio" : "Abrir detalhes da marcação de"} ${appointment.customerName}, ${format(start, "HH:mm")} a ${format(end, "HH:mm")}${agendaSegmentLabel(appointment)}`;

                                  return (
                                    <button
                                      key={getWeeklyAppointmentKey(appointment)}
                                      type="button"
                                      draggable={false} data-movable={draggable(appointment)}
                                      onTouchStart={event => { if (draggable(appointment)) touch.start(event, moveSource(appointment, services)); }}
                                      onContextMenu={event => { if (draggable(appointment)) event.preventDefault(); }}
                                      aria-label={appointmentLabel}
                                      title={appointmentLabel}
                                      onPointerDown={event => startPointer(event, appointment)}
                                      onClick={event => { if (!event.detail || (!ignoreClick.current && !touch.suppressClick())) onSelectAppointment(appointment); }}
                                      className={cn(
                                        "absolute z-10 select-none overflow-hidden rounded-lg border text-left shadow-sm transition data-[movable=true]:cursor-grab hover:z-20 hover:brightness-110 focus-visible:z-20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
                                        isTiny ? "px-1.5 py-0.5" : isCompact ? "px-2 py-1" : "px-3 py-2",
                                        appointment.status !== "booked" && "opacity-70",
                                      )}
                                      style={{
                                        top,
                                        height,
                                        left: `calc(${layout.laneIndex * laneWidth}% + 4px)`,
                                        width: `calc(${laneWidth}% - 8px)`,
                                        borderColor: colorWithAlpha(color, 0.7),
                                        backgroundColor: colorWithAlpha(color, 0.18),
                                        boxShadow: `0 12px 24px ${colorWithAlpha(color, 0.12)}`,
                                      }}
                                    >
                                      <OperationalBufferBands appointment={appointment} color={color} />
                                      <AvailabilityWindowBands appointment={appointment} color={color} />
                                      <div className="flex min-w-0 items-center justify-between gap-2">
                                        <span className={cn("min-w-0 truncate font-bold text-white", isTiny ? "text-[10px] leading-none" : "text-xs")}>
                                          {format(start, "HH:mm")} - {appointment.customerName}
                                        </span>
                                        <span className="flex shrink-0 items-center gap-1">
                                          <CommunicationFailureBadge appointment={appointment} compact />
                                          <span className={cn("rounded-full", isTiny ? "h-2 w-2" : "h-2.5 w-2.5")} style={{ backgroundColor: color }} />
                                        </span>
                                      </div>
                                      {!isCompact && (
                                        <div className="mt-1 flex min-w-0 items-center gap-1 text-[10px] font-semibold uppercase text-gray-200">
                                          <ServiceIcon className="h-3 w-3 shrink-0" />
                                          <span className="truncate">{serviceBadge}{agendaSegmentLabel(appointment)}</span>
                                        </div>
                                      )}
                                    </button>
                                  );
                                })}
                                {barberAppointments.length === 0 && !blocksOnDay(calendarBlocks, selectedDay).some(block => block.barberId === null || block.barberId === barber.id) && (
                                  <div className="pointer-events-none absolute inset-x-3 top-4 rounded-lg border border-dashed border-white/10 px-3 py-4 text-center text-xs text-gray-400">
                                    Sem marcações
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="hidden">
                <div className="min-w-[1420px]">
                  <div className="grid grid-cols-[64px_repeat(7,minmax(190px,1fr))]">
                    <div />
                    {calendarDays.map((day) => (
                      <div key={getDateKey(day)} className="border-b border-white/10 px-3 pb-3 text-center">
                        <p className="text-sm font-bold text-white">{format(day, "EEE", { locale: pt })}</p>
                        <p className="text-xs text-gray-400">{format(day, "dd/MM")}</p>
                          <HolidayLabel date={day} />
                          <BlockDayLabel blocks={calendarBlocks} date={day} />
                        <span className="mt-2 inline-flex h-6 items-center whitespace-nowrap rounded-full border border-white/10 bg-white/[0.04] px-2.5 text-[10px] font-semibold uppercase tracking-wide text-gray-300">
                          {getDailyAppointmentLabel(countAgendaAppointments(appointmentsByDay.get(getDateKey(day)) || []), (appointmentsByDay.get(getDateKey(day)) || []).some(isLegacyAgendaBlock) || blocksOnDay(calendarBlocks,day).some(block=>block.requestId===undefined), blocksOnDay(calendarBlocks,day).some(block=>block.requestId!==undefined))}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="grid grid-cols-[64px_repeat(7,minmax(190px,1fr))] overflow-hidden rounded-xl border border-white/10 bg-background/40">
                    <div className="relative border-r border-white/10 bg-background/80" style={{ height: weeklyAgendaHeight }}>
                      {weeklyAgendaHours.slice(0, -1).map((hour) => (
                        <span
                          key={hour}
                          className="absolute right-3 -translate-y-2 first:translate-y-0 text-xs text-gray-400"
                          style={{ top: getAgendaTopPx(hour * 60, globalAgendaStartMinutes) }}
                        >
                          {String(hour).padStart(2, "0")}:00
                        </span>
                      ))}
                    </div>

                    {calendarDays.map((day) => {
                      const key = getDateKey(day);
                      const dayWindow = agendaWindowsByDay.get(key) || {
                        startMinutes: weeklyAgendaStartMinutes,
                        endMinutes: weeklyAgendaEndMinutes,
                        hasExtraHours: false,
                      };
                      const dayAppointments = (appointmentsByDay.get(key) || []).filter((appointment) =>
                        isAppointmentVisibleOnGrid(appointment, dayWindow.startMinutes, dayWindow.endMinutes),
                      );
                      const dayTop = getAgendaTopPx(dayWindow.startMinutes, globalAgendaStartMinutes);
                      const dayHeight = getAgendaWindowHeight(dayWindow.startMinutes, dayWindow.endMinutes);
                      const daySlots = createAgendaSlots(dayWindow.startMinutes, dayWindow.endMinutes, step);
                      const shouldUseStartSummaries = false;
                      const crowdedGroups: WeeklyAgendaCrowdedGroup[] = [];
                      const standaloneAppointments = dayAppointments;
                      const appointmentLayouts = createAppointmentLayouts(
                        standaloneAppointments,
                        dayWindow.startMinutes,
                        dayWindow.endMinutes,
                      );

                      return (
                        <div key={key} className="relative border-r border-white/10 last:border-r-0" style={{ height: weeklyAgendaHeight }}>
                          <BlockBands blocks={calendarBlocks} day={day} startMinutes={globalAgendaStartMinutes} endMinutes={globalAgendaEndMinutes} />
                          <div
                            className={cn(
                              "absolute left-0 right-0 rounded-lg",
                              dayWindow.hasExtraHours && "bg-primary/[0.03] ring-1 ring-primary/10",
                            )}
                            style={{ top: dayTop, height: dayHeight }}
                          />
                          {createAgendaHours(dayWindow.startMinutes, dayWindow.endMinutes).map((hour) => (
                            <div
                              key={hour}
                              className="absolute left-0 right-0 border-t border-white/5"
                              style={{ top: getAgendaTopPx(hour * 60, globalAgendaStartMinutes) }}
                            />
                          ))}
                          {daySlots.map((slotMinutes) => {
                            const time = formatAgendaMinutes(slotMinutes);
                            const top = getAgendaTopPx(slotMinutes, globalAgendaStartMinutes);
                            const height = getAgendaHeightPx(slotMinutes, slotMinutes + step);
                            return (
                              <button
                                key={`slot-${key}-${time}`}
                                data-agenda-time={time}
                                type="button"
                                aria-label={`Criar marcação em ${format(day, "dd/MM/yyyy")} às ${time}`}
                                className="absolute left-0 right-0 z-0 border-t border-transparent text-left transition enabled:hover:bg-primary/10 data-[move-slot]:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                                style={{ top, height, zIndex: drag ? 25 : undefined }}
                                onClick={() => canCreateManualAppointment && onCreateAtSlot(day, time)}
                                {...destination(day, slotMinutes)}
                              />
                            );
                          })}
                          {shouldUseStartSummaries ? (
                            <div className="absolute inset-x-2 top-3 z-10 space-y-2">
                              {crowdedGroups.map((group) => {
                                const firstAppointment = group.appointments[0];
                                const hasMultipleAppointments = group.appointments.length > 1;
                                const representativeColor = hasMultipleAppointments
                                  ? startSummaryGroupColor
                                  : normalizeActiveColor(barbersById.get(firstAppointment.barberId)?.color);
                                const groupLabel = `Ver ${formatAgendaGroupCount(group.appointments)} às ${formatAgendaMinutes(group.startMinutes)}`;
                                const timeRange = `${formatAgendaMinutes(group.startMinutes)}-${formatAgendaMinutes(group.endMinutes)}`;
                                const isDetailedSummary = group.appointments.length <= 2;
                                const summaryText =
                                  group.appointments.length === 1
                                    ? `${timeRange} · ${firstAppointment.customerName}`
                                    : `${timeRange} · ${formatAgendaGroupCount(group.appointments)}`;

                                return (
                                  <button
                                    key={group.id}
                                    type="button"
                                    aria-label={groupLabel}
                                    title={groupLabel}
                                    onClick={() => setSelectedCrowdedGroup(group)}
                                    className="w-full rounded-lg border px-2.5 py-2 text-left shadow-sm transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                                    style={{
                                      borderColor: colorWithAlpha(representativeColor, 0.65),
                                      backgroundColor: colorWithAlpha(representativeColor, 0.15),
                                      boxShadow: `0 12px 24px ${colorWithAlpha(representativeColor, 0.12)}`,
                                    }}
                                  >
                                    <span className="flex min-w-0 items-center justify-between gap-2">
                                      <span className="min-w-0 truncate text-xs font-bold text-white">
                                        {summaryText}
                                      </span>
                                      <span className="flex shrink-0 -space-x-1">
                                        {group.appointments.slice(0, 5).map((appointment) => {
                                          const barber = barbersById.get(appointment.barberId);
                                          return (
                                            <span
                                              key={getWeeklyAppointmentKey(appointment)}
                                              className="h-3 w-3 rounded-full border border-background"
                                              style={{ backgroundColor: normalizeActiveColor(barber?.color) }}
                                            />
                                          );
                                        })}
                                      </span>
                                    </span>
                                    {isDetailedSummary && (
                                      <span className="mt-1 flex min-w-0 flex-col gap-0.5">
                                        {group.appointments.map((appointment) => {
                                          const barber = barbersById.get(appointment.barberId);
                                          const barberColor = normalizeActiveColor(barber?.color);
                                          return (
                                            <span
                                              key={getWeeklyAppointmentKey(appointment)}
                                              className="flex min-w-0 items-center gap-1 text-[10px] font-semibold leading-tight text-gray-100"
                                            >
                                              <span
                                                className="h-2 w-2 shrink-0 rounded-full"
                                                style={{ backgroundColor: barberColor }}
                                              />
                                              <span className="min-w-0 truncate">
                                                {getCompactBarberName(barber?.name, agendaCopy.professional.fallbackName)} · {appointment.customerName}
                                              </span>
                                            </span>
                                          );
                                        })}
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          ) : crowdedGroups.map((group) => {
                            const top = group.topPx ?? getAgendaTopPx(group.startMinutes, globalAgendaStartMinutes);
                            const height =
                              group.heightPx ??
                              Math.max(34, getAgendaHeightPx(group.startMinutes, group.endMinutes));
                            const firstAppointment = group.appointments[0];
                            const start = parseISO(firstAppointment.startTime);
                            const hasMultipleAppointments = group.appointments.length > 1;
                            const representativeColor = hasMultipleAppointments
                              ? startSummaryGroupColor
                              : normalizeActiveColor(barbersById.get(firstAppointment.barberId)?.color);
                            const groupLabel = `Ver ${formatAgendaGroupCount(group.appointments)} às ${format(start, "HH:mm")}`;
                            const summaryText =
                              group.appointments.length === 1
                                ? `${format(start, "HH:mm")} · ${firstAppointment.customerName}`
                                : `${format(start, "HH:mm")} · ${formatAgendaGroupCount(group.appointments)}`;
                            const isDoubleSummary = group.appointments.length === 2;
                            const laneIndex = group.laneIndex ?? 0;
                            const laneCount = group.laneCount ?? 1;
                            const laneWidthPercent = 100 / laneCount;

                            return (
                              <button
                                key={group.id}
                                type="button"
                                aria-label={groupLabel}
                                title={groupLabel}
                                onClick={() => setSelectedCrowdedGroup(group)}
                                className={cn(
                                  "absolute left-1 right-1 z-10 overflow-hidden rounded-lg border px-2 text-left shadow-sm transition hover:z-20 hover:brightness-110 focus-visible:z-20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
                                  isDoubleSummary
                                    ? "flex flex-col justify-center gap-0.5"
                                    : "flex items-center justify-between gap-2",
                                )}
                                style={{
                                  top,
                                  left: `calc(${laneIndex * laneWidthPercent}% + 0.25rem)`,
                                  right: `calc(${(laneCount - laneIndex - 1) * laneWidthPercent}% + 0.25rem)`,
                                  height,
                                  borderColor: colorWithAlpha(representativeColor, 0.65),
                                  backgroundColor: colorWithAlpha(representativeColor, 0.15),
                                  boxShadow: `0 12px 24px ${colorWithAlpha(representativeColor, 0.12)}`,
                                }}
                              >
                                {isDoubleSummary ? (
                                  <>
                                    <span className="text-[11px] font-bold leading-tight text-white">
                                      {format(start, "HH:mm")} · 2 marcações
                                    </span>
                                    <span className="flex min-w-0 flex-col gap-0.5">
                                      {group.appointments.slice(0, 2).map((appointment) => {
                                        const barber = barbersById.get(appointment.barberId);
                                        const barberColor = normalizeActiveColor(barber?.color);
                                        return (
                                          <span
                                            key={getWeeklyAppointmentKey(appointment)}
                                            className="flex min-w-0 items-center gap-1 text-[10px] font-semibold leading-tight text-gray-100"
                                          >
                                            <span
                                              className="h-2 w-2 shrink-0 rounded-full"
                                              style={{ backgroundColor: barberColor }}
                                            />
                                            <span className="min-w-0 truncate">
                                              {getCompactBarberName(barber?.name, agendaCopy.professional.fallbackName)} · {appointment.customerName}
                                            </span>
                                          </span>
                                        );
                                      })}
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <span className="min-w-0 truncate text-xs font-bold text-white">
                                      {summaryText}
                                    </span>
                                    <span className="flex shrink-0 -space-x-1">
                                      {group.appointments.slice(0, 5).map((appointment) => {
                                        const barber = barbersById.get(appointment.barberId);
                                        return (
                                          <span
                                            key={getWeeklyAppointmentKey(appointment)}
                                            className="h-3 w-3 rounded-full border border-background"
                                            style={{ backgroundColor: normalizeActiveColor(barber?.color) }}
                                          />
                                        );
                                      })}
                                    </span>
                                  </>
                                )}
                              </button>
                            );
                          })}
                          {standaloneAppointments.map((appointment) => {
                            const start = parseISO(appointment.startTime);
                            const end = getWeeklyAppointmentEnd(appointment);
                            const { startMinutes, endMinutes } = getClippedAppointmentMinutes(
                              appointment,
                              dayWindow.startMinutes,
                              dayWindow.endMinutes,
                            );
                            const top = getAgendaTopPx(startMinutes, globalAgendaStartMinutes);
                            const height = getAgendaHeightPx(startMinutes, endMinutes);
                            const layout = appointmentLayouts.get(getWeeklyAppointmentKey(appointment)) || { laneIndex: 0, laneCount: 1 };
                            const laneIndex = layout.laneIndex;
                            const laneWidth = 100 / layout.laneCount;
                            const isCompact = height < 34 || laneWidth < 52;
                            const isTiny = height < 20 || laneWidth < 40;
                            const barber = barbersById.get(appointment.barberId);
                            const service = appointment.serviceId ? servicesById.get(appointment.serviceId) : undefined;
                            const color = normalizeActiveColor(barber?.color);
                            const serviceBadge = getAgendaServiceLabel(service, appointment.serviceNameSnapshot);
                            const appointmentLabel = `${isLegacyAgendaBlock(appointment) ? "Abrir bloqueio" : "Abrir detalhes da marcação de"} ${appointment.customerName}, ${format(start, "HH:mm")} a ${format(end, "HH:mm")}${agendaSegmentLabel(appointment)}`;

                            return (
                              <button
                                key={getWeeklyAppointmentKey(appointment)}
                                type="button"
                                draggable={false} data-movable={draggable(appointment)}
                                      onTouchStart={event => { if (draggable(appointment)) touch.start(event, moveSource(appointment, services)); }}
                                      onContextMenu={event => { if (draggable(appointment)) event.preventDefault(); }}
                                aria-label={appointmentLabel}
                                title={appointmentLabel}
                                onPointerDown={event => startPointer(event, appointment)}
                                      onClick={event => { if (!event.detail || (!ignoreClick.current && !touch.suppressClick())) onSelectAppointment(appointment); }}
                                className={cn(
                                  "absolute z-10 select-none overflow-hidden rounded-lg border text-left shadow-sm transition data-[movable=true]:cursor-grab hover:z-20 hover:brightness-110 focus-visible:z-20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
                                  isCompact
                                    ? "flex items-center gap-1 px-1.5 py-0.5"
                                    : "flex flex-col justify-center gap-0.5 px-1.5 py-1",
                                  appointment.status !== "booked" && "opacity-70",
                                )}
                                style={{
                                  top,
                                  height,
                                  left: `calc(${laneIndex * laneWidth}% + 4px)`,
                                  width: `calc(${laneWidth}% - 8px)`,
                                  borderColor: colorWithAlpha(color, 0.65),
                                  backgroundColor: colorWithAlpha(color, 0.16),
                                  boxShadow: `0 12px 24px ${colorWithAlpha(color, 0.12)}`,
                                }}
                              >
                                <OperationalBufferBands appointment={appointment} color={color} />
                                <AvailabilityWindowBands appointment={appointment} color={color} />
                                <span
                                  className={cn(
                                    "inline-flex max-w-full items-center gap-1 rounded-full border border-white/10 bg-black/15 font-semibold uppercase text-gray-100",
                                    isCompact ? "h-4 shrink-0 px-1 text-[8px]" : "h-5 px-1.5 text-[9px]",
                                  )}
                                >
                                  <ServiceIcon className="h-3 w-3 shrink-0" />
                                  {!isTiny && <span className="truncate">{serviceBadge}{agendaSegmentLabel(appointment)}</span>}
                                </span>
                                <span
                                  className={cn(
                                    "block truncate font-semibold leading-tight text-white",
                                    isCompact ? "text-[10px]" : "text-[11px]",
                                  )}
                                >
                                  {appointment.customerName}
                                </span>
                                <CommunicationFailureBadge appointment={appointment} compact />
                              </button>
                            );
                          })}
                          {dayAppointments.length === 0 && blocksOnDay(calendarBlocks, day).length === 0 && (
                            <div className="pointer-events-none absolute inset-x-3 top-4 rounded-lg border border-dashed border-white/10 px-3 py-4 text-center text-xs text-gray-400">
                              Sem marcações neste dia
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      <Dialog open={!!selectedCrowdedGroup} onOpenChange={(open) => !open && setSelectedCrowdedGroup(null)}>
        <DialogContent className="max-h-[85vh] w-[calc(100vw-1rem)] overflow-y-auto border-white/10 bg-card text-white sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {selectedCrowdedGroup
                ? `${format(parseISO(selectedCrowdedGroup.appointments[0].startTime), "HH:mm")} · ${formatAgendaGroupCount(selectedCrowdedGroup.appointments)}`
                : "Marcações"}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-2">
            {selectedCrowdedGroup?.appointments.map((appointment) => renderCrowdedGroupRow(appointment))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
