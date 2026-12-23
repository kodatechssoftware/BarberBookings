import { ScheduleField } from "@/components/ui/schedule-field";
import { confirmDiscard } from "@/hooks/use-discard-guard";
import { useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Clock, Loader2, Plus, Trash2 } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { queryClient } from "@/lib/queryClient";
import { periodsForShop, type AvailabilityRow, type ShopAvailabilityRow } from "@/lib/availability";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button-custom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useBusinessCopy } from "@/business/use-business-copy";
import { formatBusinessCopy } from "@shared/business/copy/types";

type Props = {
  barber: { id: number; name: string };
  location: { id: number; name: string; timezone: string };
  readOnly?: boolean;
};
type FormGuard = { current: { dirty: boolean; saving: boolean } };
type ScheduleRow = Omit<AvailabilityRow, "barberId">;
const dayOrder = [1, 2, 3, 4, 5, 6, 0];
const clockTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

// Mounted only in multi-location, keyed by location + barber by the caller.
export function BarberLocationScheduleDialog({ barber, location, readOnly = false }: Props) {
  const copy = useBusinessCopy().admin.schedules;
  const [open, setOpen] = useState(false);
  const guard = useRef({ dirty: false, saving: false });
  return <Dialog open={open} onOpenChange={(next) => {
    if (!next && (guard.current.saving || !confirmDiscard(guard.current.dirty))) return;
    setOpen(next);
  }}>
    <DialogTrigger asChild>
      <Button variant="outline" size="sm" className="mb-3 w-full border-white/10" aria-label={formatBusinessCopy(copy.locationProfessionalAria, { name: barber.name })}>
        <Clock className="mr-2 h-4 w-4" /> {readOnly ? "Consultar horários" : copy.locationProfessionalTrigger}
      </Button>
    </DialogTrigger>
    <DialogContent className="max-h-[90dvh] w-[95vw] max-w-xl overflow-y-auto border-white/10 bg-card text-white">
      <DialogHeader>
        <DialogTitle>{formatBusinessCopy(copy.locationProfessionalTitle, { name: barber.name })}</DialogTitle>
        <DialogDescription className="break-words">
          {formatBusinessCopy(copy.locationProfessionalDescription, {
            location: location.name,
            timezone: location.timezone,
          })}
        </DialogDescription>
      </DialogHeader>
      {open && <LoadSchedule guard={guard} barber={barber} location={location} readOnly={readOnly} onSaved={() => setOpen(false)} />}
    </DialogContent>
  </Dialog>;
}

function LoadSchedule({ guard, barber, location, readOnly = false, onSaved }: Props & { guard: FormGuard; onSaved: () => void }) {
  const copy = useBusinessCopy().admin.schedules;
  const path = `/api/barbers/${barber.id}/availability`;
  const schedule = useQuery<ScheduleRow[]>({
    queryKey: [path, { locationId: location.id }], staleTime: 0,
    queryFn: async ({ signal }) => {
      const response = await apiFetch(path, { signal, headers: locationHeaders(location.id) });
      if (!response.ok) throw new Error(copy.loadProfessionalError);
      return response.json();
    },
  });
  const shop = useQuery<ShopAvailabilityRow[]>({
    queryKey: ["/api/shop/availability", { locationId: location.id }], staleTime: 0,
    queryFn: async ({ signal }) => {
      const response = await apiFetch("/api/shop/availability", { signal, headers: locationHeaders(location.id) });
      if (!response.ok) throw new Error(copy.establishmentLoadError);
      return response.json();
    },
  });
  const editing = guard.current.dirty || guard.current.saving;
  if (!editing && (schedule.isError || shop.isError)) return <p role="alert">{copy.loadError}</p>;
  // Never initialise an editable form from stale cached rows during a location switch/reopen.
  if (!schedule.data || !shop.data || (!editing && (schedule.isFetching || shop.isFetching))) return <p role="status" className="flex gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />{copy.loading}</p>;
  return <ScheduleForm guard={guard} barber={barber} location={location} readOnly={readOnly} rows={schedule.data} shopRows={shop.data} onSaved={onSaved} />;
}

function ScheduleForm({ guard, barber, location, readOnly = false, rows, shopRows, onSaved }: Props & {
  guard: FormGuard; rows: ScheduleRow[]; shopRows: ShopAvailabilityRow[]; onSaved: () => void;
}) {
  const copy = useBusinessCopy().admin.schedules;
  const weekdays = copy.weekdays;
  const { toast } = useToast();
  const savingRef = useRef(false);
  const [days, setDays] = useState(() => weekdays.map((_, dayOfWeek) => {
    const periods = rows.length
      ? rows.filter((row) => row.dayOfWeek === dayOfWeek && row.isWorking).map(({ startTime, endTime }) => ({ startTime, endTime }))
      : periodsForShop({ dayOfWeek, shopAvailabilityRows: shopRows }).map(({ start, end }) => ({ startTime: clockTime(start), endTime: clockTime(end) }));
    return { isWorking: periods.length > 0, periods: periods.length ? periods : [{ startTime: "09:00", endTime: "19:00" }] };
  }));
  const save = useMutation({
    mutationFn: async (data: ScheduleRow[]) => {
      const response = await apiFetch(`/api/barbers/${barber.id}/availability`, {
        method: "PATCH", headers: { ...locationHeaders(location.id), "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.message || copy.saveError);
      }
      return response.json();
    },
    onSuccess: () => {
      onSaved();
      // Only the edited shop's availability changes. Other shops retain their cached schedules.
      for (const path of ["/api/barbers/availability", `/api/barbers/${barber.id}/availability`]) {
        void queryClient.invalidateQueries({ queryKey: [path, { locationId: location.id }] });
      }
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({
        title: copy.savedTitle,
        description: formatBusinessCopy(copy.locationScheduleSaved, {
          name: barber.name,
          location: location.name,
        }),
      });
    },
  });
  const originalDays = useRef(days);
  useLayoutEffect(() => {
    const activePeriods = (day: typeof days[number]) => day.isWorking ? day.periods : [];
    const dirty = JSON.stringify(days.map(activePeriods)) !== JSON.stringify(originalDays.current.map(activePeriods));
    guard.current = { dirty, saving: save.isPending };
    return () => { guard.current = { dirty: false, saving: false }; };
  }, [days, save.isPending, guard]);
  const submitSchedule = (data: ScheduleRow[]) => {
    if (savingRef.current) return;
    savingRef.current = true;
    save.mutate(data, {
      onSettled: () => {
        savingRef.current = false;
      },
    });
  };
  const updateDay = (day: number, data: Partial<typeof days[number]>) => setDays((current) => current.map((value, index) => index === day ? { ...value, ...data } : value));
  return <form className="min-w-0 space-y-4" onSubmit={(event) => {
    event.preventDefault();
    if (readOnly) return;
    // Closed rows are intentional: [] means inherit shop hours, not a closed week.
    submitSchedule(days.flatMap<ScheduleRow>((day, dayOfWeek) => day.isWorking
      ? day.periods.map((period) => ({ ...period, dayOfWeek, isWorking: true }))
      : [{ dayOfWeek, startTime: "09:00", endTime: "19:00", isWorking: false }]));
  }}>
    <p className="text-sm text-gray-400">{rows.length ? copy.ownLocationSchedule : copy.inheritedLocationSchedule}</p>
    {readOnly && <p className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-gray-300">Modo de consulta — estes horários não podem ser alterados.</p>}
    <fieldset disabled={save.isPending || readOnly} className="min-w-0 space-y-3">
      {dayOrder.map((day) => <section key={day} className="min-w-0 space-y-2 rounded-lg border border-white/10 p-3" aria-label={weekdays[day]}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">{weekdays[day]}</span>
          <Switch aria-label={formatBusinessCopy(copy.worksDayAria, { day: weekdays[day] })} checked={days[day].isWorking} onCheckedChange={(isWorking) => updateDay(day, { isWorking })} />
        </div>
        {days[day].isWorking ? <>
          {days[day].periods.map((period, index) => <div className="flex min-w-0 items-center gap-2" key={index}>
            {(["startTime", "endTime"] as const).map((field) => <ScheduleField
              key={field} type="time" required value={period[field]}
              aria-label={formatBusinessCopy(
                field === "startTime" ? copy.startAria : copy.endAria,
                { day: weekdays[day], period: index + 1 },
              )}
              onValueChange={(next) => updateDay(day, { periods: days[day].periods.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: next } : row) })}
              />)}
            <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label={formatBusinessCopy(copy.removePeriodAria, { period: index + 1, day: weekdays[day] })} disabled={days[day].periods.length === 1} onClick={() => updateDay(day, { periods: days[day].periods.filter((_, rowIndex) => rowIndex !== index) })}><Trash2 className="h-4 w-4" /></Button>
          </div>)}
          <Button type="button" variant="ghost" size="sm" onClick={() => updateDay(day, { periods: [...days[day].periods, { startTime: "14:00", endTime: "19:00" }] })}><Plus className="mr-1 h-3 w-3" />{copy.addPeriod}</Button>
        </> : <p className="text-xs text-gray-400">{copy.notWorkingAtLocation}</p>}
      </section>)}
      {!readOnly && <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" variant="gold" className="flex-1">{save.isPending ? copy.saving : copy.saveLocationSchedule}</Button>
        <Button type="button" variant="outline" onClick={() => submitSchedule([])}>{copy.useEstablishmentSchedule}</Button>
      </div>}
    </fieldset>
    {save.isError && <p role="alert" className="text-sm text-red-400">{save.error.message}</p>}
  </form>;
}
