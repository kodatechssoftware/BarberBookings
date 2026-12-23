import { useDiscardGuard } from "@/hooks/use-discard-guard";
import { ScheduleField } from "@/components/ui/schedule-field";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button-custom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { calendarTimeInTimeZone, dateKeyInTimeZone } from "@/lib/availability";
import { format, addDays } from "date-fns";
import type { AgendaBlock, AgendaBlockInput } from "@shared/agenda-blocks";

export type AgendaBlockRequest = { locationId: number; barberId?: string; date?: Date; time?: string };

type Form = {
  id?: number; revision?: number; professional: string;
  startDate: string; startHour: string; endDate: string; endHour: string; reason: string;
};

function timeInZone(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
}

function intervalLabel(block: AgendaBlock, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("pt-PT", { timeZone, dateStyle: "short", timeStyle: "short" });
  return `${formatter.format(new Date(block.startTime))} – ${formatter.format(new Date(block.endTime))}`;
}

export function useAgendaBlocks(locationId: number | undefined, enabled: boolean) {
  const queryKey = ["/api/admin/agenda-blocks", { locationId }] as const;
  return useQuery<AgendaBlock[]>({
    queryKey,
    enabled: enabled && locationId !== undefined,
    queryFn: async () => {
      const response = await apiFetch("/api/admin/agenda-blocks", { headers: locationHeaders(locationId) });
      if (!response.ok) throw new Error("Não foi possível carregar os bloqueios.");
      return response.json();
    },
    refetchInterval: 30000,
  });
}

export function AgendaBlocksManager({ locationId, timeZone, professionals, canCloseShop, canBlockTeam,
  ownProfessionalId, createRequest, onCloseRequest, blocks, isLoading, isError }: {
  locationId: number; timeZone: string;
  professionals: { id: number; name: string }[];
  canCloseShop: boolean; canBlockTeam: boolean;
  ownProfessionalId?: number; createRequest: AgendaBlockRequest | null;
  onCloseRequest: () => void;
  blocks: AgendaBlock[]; isLoading: boolean; isError: boolean;
}) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmBlock, setConfirmBlock] = useState<AgendaBlock | null>(null);
  const [saving, setSaving] = useState(false);
  const [showPast, setShowPast] = useState(false);
  const eligible = professionals.filter((professional) => canBlockTeam || professional.id === ownProfessionalId);
  const canEdit = (block: AgendaBlock) => block.barberId === null
    ? canCloseShop : canBlockTeam || block.barberId === ownProfessionalId;

  function openCreate(request: AgendaBlockRequest) {
    const day = request.date ? format(request.date, "yyyy-MM-dd") : dateKeyInTimeZone(new Date(), timeZone);
    const professional = eligible.some((person) => String(person.id) === request.barberId)
      ? request.barberId! : eligible[0] ? String(eligible[0].id) : "shop";
    if (professional === "shop" && !canCloseShop) return;
    setError("");
    setForm({ professional, startDate: day, startHour: request.time || "09:00",
      endDate: day, endHour: "18:00", reason: professional === "shop" ? "Encerramento" : "Ausência" });
  }

  useEffect(() => {
    if (createRequest?.locationId === locationId) openCreate(createRequest);
  // A new request object represents an explicit user action.
  }, [createRequest, locationId]);

  function openEdit(block: AgendaBlock) {
    setError("");
    setForm({ id: block.id, revision: block.revision, professional: block.barberId === null ? "shop" : String(block.barberId),
      startDate: dateKeyInTimeZone(new Date(block.startTime), timeZone), startHour: timeInZone(block.startTime, timeZone),
      endDate: dateKeyInTimeZone(new Date(block.endTime), timeZone), endHour: timeInZone(block.endTime, timeZone),
      reason: block.reason });
  }

  const canDiscard = useDiscardGuard(form !== null, form);
  function requestClose() {
    if (!saving && canDiscard()) close();
  }

  function close() {
    setForm(null);
    setError("");
    onCloseRequest();
  }

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/admin/agenda-blocks"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/appointments"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/appointments/public"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/appointment-requests/availability"] }),
    ]);
  }

  async function save() {
    if (!form || saving) return;
    if (!form.startDate || !form.startHour || !form.endDate || !form.endHour) {
      setError("Indique um período válido e o motivo.");
      return;
    }
    const start = calendarTimeInTimeZone(new Date(form.startDate + "T12:00:00"), form.startHour, timeZone);
    const end = calendarTimeInTimeZone(new Date(form.endDate + "T12:00:00"), form.endHour, timeZone);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end || !form.reason.trim()
      || dateKeyInTimeZone(start, timeZone) !== form.startDate || dateKeyInTimeZone(end, timeZone) !== form.endDate
      || timeInZone(start.toISOString(), timeZone) !== form.startHour || timeInZone(end.toISOString(), timeZone) !== form.endHour) {
      setError("Indique um período válido e o motivo.");
      return;
    }
    const block: AgendaBlockInput = { barberId: form.professional === "shop" ? null : Number(form.professional),
      startTime: start.toISOString(), endTime: end.toISOString(), reason: form.reason.trim() };
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await apiFetch(form.id ? `/api/admin/agenda-blocks/${form.id}` : "/api/admin/agenda-blocks", {
        method: form.id ? "PATCH" : "POST", headers: { ...locationHeaders(locationId), "Content-Type": "application/json" },
        body: JSON.stringify(form.id ? { revision: form.revision, block } : block),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        setError(payload.message || "Não foi possível guardar o bloqueio.");
        return;
      }
      close();
      setNotice(form.id ? "Bloqueio atualizado." : "Bloqueio guardado.");
      await refresh();
    } catch { setError("Não foi possível guardar o bloqueio. Verifique a ligação."); }
    finally { setSaving(false); }
  }

  async function remove(block: AgendaBlock) {
    if (saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await apiFetch(`/api/admin/agenda-blocks/${block.id}?revision=${block.revision}`, {
        method: "DELETE", headers: locationHeaders(locationId),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        setError(payload.message || "Não foi possível remover o bloqueio.");
      } else { await refresh(); setNotice("Bloqueio removido."); }
    } catch { setError("Não foi possível remover o bloqueio."); }
    finally { setSaving(false); }
  }

  const visible = blocks.filter((block) => showPast || new Date(block.endTime).getTime() >= Date.now());

  return <section className={`min-w-0 rounded-xl border border-border bg-card px-3 py-1.5 ${visible.length ? "col-span-full" : ""}`} aria-label="Bloqueios da agenda">
    <div className="flex items-center justify-between gap-2">
      <div>
        <h3 className="text-sm font-semibold">Bloqueios</h3>
        {!isLoading && !isError && visible.length === 0 && (
          <p className="text-xs text-muted-foreground">{showPast ? "Sem registos." : "Sem bloqueios atuais ou futuros."}</p>
        )}
      </div>
      <Button type="button" size="sm" variant="ghost" className="min-h-10 shrink-0" aria-pressed={showPast} onClick={() => setShowPast(!showPast)}>{showPast ? "Futuros" : "Histórico"}</Button>
    </div>
    {showPast && <p className="mb-2 text-xs text-muted-foreground">Os bloqueios antigos registados como marcações estão na grelha.</p>}
    {isLoading ? <p role="status" className="text-sm text-muted-foreground">A carregar bloqueios…</p>
      : isError ? <p role="alert" className="text-sm text-red-400">Não foi possível carregar os bloqueios.</p>
      : visible.length === 0 ? null
      : <ul className="mt-2 divide-y divide-border">{visible.map((block) => (
        <li key={block.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div className="min-w-0">
            <p className="font-medium break-words">{block.barberId === null ? "Estabelecimento encerrado" : professionals.find((person) => person.id === block.barberId)?.name ?? "Profissional"} · {block.reason}</p>
            <p className="text-xs text-muted-foreground">{intervalLabel(block, timeZone)}</p>
          </div>
          {canEdit(block) && <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => openEdit(block)}>Editar</Button>
            <Button type="button" variant="ghost" size="sm" className="text-red-400" disabled={saving} onClick={() => setConfirmBlock(block)}>Remover</Button>
          </div>}
        </li>
      ))}</ul>}
    {notice && <p role="status" className="mt-2 text-sm text-foreground">{notice}</p>}
    {!form && error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}
    <Dialog open={form !== null} onOpenChange={(open) => { if (!open) requestClose(); }}>
      <DialogContent mobileViewportAware className="w-[calc(100%_-_1rem)] max-w-md grid-cols-[minmax(0,1fr)] overflow-y-auto bg-card text-foreground">
        {form && <>
          <DialogHeader>
            <DialogTitle>{form.id ? "Editar bloqueio" : "Bloquear período"}</DialogTitle>
            <DialogDescription>As marcações existentes serão verificadas antes de guardar.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block text-sm">A quem se aplica o bloqueio?
              <select value={form.professional} onChange={(event) => {
                const professional = event.target.value;
                setForm({ ...form, professional, reason: professional === "shop" ? "Encerramento" : "Ausência" });
              }} className="mt-1 h-10 w-full min-w-0 max-w-full rounded-md border border-border bg-background px-2">
                {eligible.map((professional) => <option key={professional.id} value={professional.id}>{professional.name}</option>)}
                {canCloseShop && <option value="shop">Todo o estabelecimento</option>}
              </select>
            </label>
            {form.professional === "shop" && <p role="status" className="text-sm font-medium">O estabelecimento fica encerrado neste período para toda a equipa.</p>}
            <Button type="button" size="sm" variant="outline" onClick={() => setForm({ ...form,
              startHour: "00:00", endDate: format(addDays(new Date(form.startDate + "T12:00:00"), 1), "yyyy-MM-dd"), endHour: "00:00" })}>Dia inteiro</Button>
            <div className="grid grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] gap-2">
              <div className="min-w-0 text-sm">Data de início<ScheduleField aria-label="Data de início" type="date" value={form.startDate} onValueChange={(next) => setForm({ ...form, startDate: next })} /></div>
              <div className="min-w-0 text-sm">Hora de início<ScheduleField aria-label="Hora de início" type="time" value={form.startHour} onValueChange={(next) => setForm({ ...form, startHour: next })} /></div>
              <div className="min-w-0 text-sm">Data de fim<ScheduleField aria-label="Data de fim" type="date" value={form.endDate} onValueChange={(next) => setForm({ ...form, endDate: next })} /></div>
              <div className="min-w-0 text-sm">Hora de fim<ScheduleField aria-label="Hora de fim" type="time" value={form.endHour} onValueChange={(next) => setForm({ ...form, endHour: next })} /></div>
            </div>
            <label className="block text-sm">Motivo<Input value={form.reason} maxLength={160} onChange={(event) => setForm({ ...form, reason: event.target.value })} /></label>
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2" data-dialog-footer>
              <Button type="button" variant="outline" disabled={saving} onClick={requestClose}>Cancelar</Button>
              <Button type="button" variant="gold" disabled={saving} onClick={() => void save()}>{saving ? "A guardar…" : "Guardar bloqueio"}</Button>
            </div>
          </div>
        </>}
      </DialogContent>
    </Dialog>
    <AlertDialog open={Boolean(confirmBlock)} onOpenChange={open => { if (!open) setConfirmBlock(null); }}>
      <AlertDialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-md">
        <AlertDialogHeader><AlertDialogTitle>Remover bloqueio?</AlertDialogTitle><AlertDialogDescription>O período ficará novamente disponível, quando elegível. As marcações existentes serão preservadas.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancelar</AlertDialogCancel><AlertDialogAction disabled={saving} onClick={() => { if (confirmBlock) void remove(confirmBlock); }}>Remover bloqueio</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}
