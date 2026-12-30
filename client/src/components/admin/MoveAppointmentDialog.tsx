import { applySavedAppointments } from "@/lib/appointment-cache";
import { showMoveFeedback } from "./move-feedback";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { bookingSlotIntervalMessage, isClockTimeAligned, type BookingSlotIntervalMinutes } from "@shared/booking-slot-interval";
import { calendarTimeInTimeZone } from "@/lib/availability";
import { locationHeaders } from "@/lib/location-context";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button-custom";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScheduleField } from "@/components/ui/schedule-field";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { WeeklyAgendaAppointment } from "./WeeklyAgenda";

export type MoveDraft = {
  appointment: WeeklyAgendaAppointment & { locationId?: number };
  date?: Date;
  time?: string;
  barberId: number;
};
type Preview = { channel: string | null; reminder: boolean; suspended: boolean };
type Professional = { id: number; name: string; isVisible?: boolean | null; serviceIds?: number[] | null };

export function MoveAppointmentDialog({ draft, barbers, service, canReassign, interval, timeZone, onClose, onSaved }: {
  draft: MoveDraft; barbers: Professional[]; service: string; canReassign: boolean;
  interval: BookingSlotIntervalMinutes; timeZone: string; onClose: () => void; onSaved: () => void;
}) {
  const { appointment: row } = draft;
  const segments = row.serviceSegments ?? [];
  const position = row.multiServiceSegmentPosition ?? 0;
  const anchor = segments[position];
  const previous = parseISO(anchor?.startTime ?? row.startTime);
  const offset = anchor ? +previous - +parseISO(segments[0].startTime) : 0;
  const clock = (date: Date) => date.toLocaleTimeString("pt-PT", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const [day, setDay] = useState(draft.date ? format(draft.date, "yyyy-MM-dd") : previous.toLocaleDateString("sv-SE", { timeZone }));
  const [time, setTime] = useState(draft.time ?? clock(previous));
  const [barberId, setBarberId] = useState(draft.barberId);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const cache = useQueryClient();
  const duration = anchor?.durationMinutes ?? row.durationMinutes;
  const range = (start: Date) => start.toLocaleDateString("pt-PT", { timeZone }) + " · " +
    clock(start) + "–" + clock(new Date(+start + duration * 60000));
  const name = (id: number) => barbers.find(item => item.id === id)?.name ?? "Profissional indisponível";
  const choices = barbers.filter(item => ((canReassign && row.serviceId != null) || item.id === row.barberId) && item.isVisible !== false &&
    (!row.serviceId || item.serviceIds?.includes(row.serviceId!)));
  const start = day && time ? calendarTimeInTimeZone(parseISO(day), time, timeZone) : null;
  const first = start && new Date(+start - offset);
  const unchanged = !!start && +start === +previous && row.barberId === barberId;
  const timeChanged = !!start && Number.isFinite(+start) && +start !== +previous;
  const professionalChanged = row.barberId !== barberId;
  const change = timeChanged
    ? professionalChanged ? "Novo horário e profissional" : "Novo horário"
    : professionalChanged ? "Novo profissional" : "Destino";
  const issue = !start || !Number.isFinite(+start) || clock(start) !== time ? "Escolha uma data e hora válidas."
    : unchanged ? "Escolha um horário ou profissional diferente."
    : !first || +first <= Date.now() ? "Escolha um horário futuro."
    : !choices.some(item => item.id === barberId) ? "Escolha um profissional que realize este serviço."
    : +start !== +previous && !isClockTimeAligned(clock(first), interval) ? bookingSlotIntervalMessage(interval) : "";
  const endpoint = "/api/appointments/" + row.id;
  const headers = row.locationId ? locationHeaders(row.locationId) : undefined;
  const payload = { expectedEditRevision: row.editRevision, startTime: first, ...(anchor ? {
    expectedRevision: row.rescheduleRevision,
    segmentBarberIds: segments.map((segment, i) => i === position ? barberId : segment.barberId),
  } : { barberId }) };
  const preview = useQuery<Preview, Error>({
    queryKey: ["move-preview", row.locationId, row.id, row.editRevision, position, day, time, barberId],
    enabled: !issue, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => (await apiRequest("POST", endpoint + "/move-preview", payload, { headers, signal })).json(),
  });
  const refresh = () => cache.invalidateQueries({ queryKey: ["/api/appointments"] });
  async function save() {
    if (pending.current || issue || !preview.data || preview.isFetching || preview.error) return;
    pending.current = true;
    setSaving(true);
    try {
      const response = await apiRequest("PATCH", endpoint, { ...payload, intent: "move" }, { headers });
      const saved = await response.json();
      if (saved.unchanged || saved.reused) {
        onClose();
        showMoveFeedback("Marcação sem alterações");
        return;
      }
      applySavedAppointments(cache, [saved], timeZone);
      void refresh();
      void cache.invalidateQueries({ queryKey: ["/api/appointments/public"] });
      void cache.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível confirmar a alteração. Verifique a agenda.");
      void refresh();
      pending.current = false;
      setSaving(false);
    }
  }
  const info = preview.data;
  return <Dialog open onOpenChange={open => { if (!open && !pending.current) onClose(); }}>
    <DialogContent mobileViewportAware onOpenAutoFocus={e => { e.preventDefault(); heading.current?.focus(); }} className="max-h-[90dvh] w-[calc(100%-1rem)] gap-4 overflow-y-auto sm:max-w-lg">
      <DialogHeader className="text-left">
        <DialogTitle ref={heading} tabIndex={-1} className="outline-none">Mover marcação</DialogTitle>
        <DialogDescription className="break-words">{row.customerName} · {anchor?.serviceNameSnapshot ?? service} · {duration} min</DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-2 text-sm tabular-nums [overflow-wrap:anywhere] sm:grid-cols-2">
        <div className="rounded-lg border p-2.5"><strong>Marcação atual</strong><p>{range(previous)}</p><p>{name(row.barberId)}</p></div>
        <div className="rounded-lg border border-primary/60 bg-primary/10 p-2.5" aria-live="polite">
          <strong className="text-primary">{change}</strong>
          <p className={timeChanged ? "font-semibold" : undefined}>{start && Number.isFinite(+start) ? range(start) : "Por escolher"}</p>
          <p className={professionalChanged ? "font-semibold" : undefined}>{name(barberId)}</p>
        </div>
      </div>
      {anchor && <div className="space-y-2 text-sm">
        <p>{timeChanged ? "Todos os serviços mudam de horário, mantendo os intervalos." : "Os horários dos serviços mantêm-se."} A escolha de profissional aplica-se apenas a {anchor.serviceNameSnapshot}.</p>
        {segments.map((s, i) => {
          const before = parseISO(s.startTime);
          const after = start && Number.isFinite(+start) ? new Date(+before + (+start - +previous)) : null;
          const hours = (date: Date) => clock(date) + "–" + clock(new Date(+date + s.durationMinutes * 60000));
          return <div key={s.id} className="break-words border-t pt-1">
            <strong>{s.serviceNameSnapshot}</strong>
            <p>{hours(before)} · {name(s.barberId)} → {after ? hours(after) : "Por escolher"} · {name(i === position ? barberId : s.barberId)}</p>
          </div>;
        })}
      </div>}
      <fieldset disabled={saving} className="grid min-w-0 grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] gap-3 text-sm">
        <div>Data<ScheduleField aria-label="Nova data" type="date" value={day} onValueChange={v => { setDay(v); setError(""); }} /></div>
        <div>Hora<ScheduleField aria-label="Nova hora" type="time" value={time} onValueChange={v => { setTime(v); setError(""); }} /></div>
        {canReassign && <div className="col-span-full">Profissional
          <Select value={String(barberId)} disabled={saving}
            onValueChange={value => { setBarberId(Number(value)); setError(""); }}>
            <SelectTrigger aria-label="Profissional de destino" className="mt-1 h-11">
              <SelectValue placeholder="Escolher profissional" />
            </SelectTrigger>
            <SelectContent>
              {choices.map(item => <SelectItem key={item.id} value={String(item.id)}>{item.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>}
      </fieldset>
      <div aria-live="polite" className="space-y-1 text-sm text-muted-foreground">
        {issue || preview.error?.message || (info ? <>
          <p>{info.suspended ? "Envios automáticos suspensos. Não será enviada uma mensagem agora."
            : info.channel ? "Após guardar, será tentada a notificação por " + info.channel + " em primeiro lugar, sujeita às verificações de envio."
            : "Sem canal elegível para notificação automática. Contacte o cliente."}</p>
          <p>O lembrete anterior fica sem efeito. {info.reminder ? "Será agendado um novo para a véspera." : "Não será agendado outro lembrete."}</p>
        </> : "A verificar as notificações…")}
      </div>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancelar</Button>
        <Button type="button" disabled={!!issue || !info || !!preview.error || preview.isFetching || saving} onClick={save}>
          {saving ? "A guardar…" : "Confirmar alteração"}
        </Button>
      </div>
    </DialogContent>
  </Dialog>;
}
