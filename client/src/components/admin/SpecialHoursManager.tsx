import { useDiscardGuard } from "@/hooks/use-discard-guard";
import { ScheduleField } from "@/components/ui/schedule-field";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button-custom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { dateKeyInTimeZone } from "@/lib/availability";
import { specialHoursInput, type SpecialHours, type SpecialHoursInput } from "@shared/special-hours";

type Draft = SpecialHoursInput & { id?: number; revision?: number };

export function SpecialHoursManager({ locationId, timeZone, professionals, canManageShop, canManageTeam, ownProfessionalId }: {
  locationId: number; timeZone: string; professionals: { id: number; name: string }[];
  canManageShop: boolean; canManageTeam: boolean; ownProfessionalId?: number;
}) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmHours, setConfirmHours] = useState<SpecialHours | null>(null);
  const eligible = professionals.filter((person) => canManageTeam || person.id === ownProfessionalId);
  const rows = useQuery<SpecialHours[]>({
    queryKey: ["/api/admin/special-hours", { locationId }],
    enabled: expanded,
    queryFn: async () => {
      const result = await apiFetch("/api/admin/special-hours", { headers: locationHeaders(locationId) });
      if (!result.ok) throw new Error("Não foi possível carregar os horários especiais.");
      return result.json();
    },
  });
  const create = () => {
    setError("");
    setDraft({ barberId: canManageShop ? null : eligible[0].id, date: dateKeyInTimeZone(new Date(), timeZone),
      periods: [{ startTime: "09:00", endTime: "18:00" }] });
  };

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/admin/special-hours"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/barbers/availability"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/shop/availability"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/appointment-requests/availability"] }),
    ]);
  }

  const canDiscard = useDiscardGuard(draft !== null, draft);
  function requestClose() {
    if (saving || !canDiscard()) return;
    setDraft(null);
    setError("");
  }

  async function save(restore?: SpecialHours) {
    if (saving || (!draft && !restore)) return;

    const value = draft && specialHoursInput.safeParse({ date: draft.date, barberId: draft.barberId, periods: draft.periods });
    if (!restore && (!value || !value.success)) { setError("Indique períodos válidos, ordenados e sem sobreposição."); return; }
    setSaving(true); setError(""); setNotice("");
    try {
      const id = restore?.id ?? draft?.id;
      const body = restore ? { revision: restore.revision, periods: null }
        : draft?.id ? { revision: draft.revision, periods: draft.periods } : value && value.success ? value.data : null;
      const result = await apiFetch(id ? `/api/admin/special-hours/${id}` : "/api/admin/special-hours", {
        method: id ? "PATCH" : "POST", headers: { ...locationHeaders(locationId), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!result.ok) {
        const payload = await result.json().catch(() => ({}));
        setError(payload.message || "Não foi possível guardar o horário.");
      } else {
        setDraft(null);
        await refresh();
        setNotice(restore ? "Horário semanal reposto." : "Horário especial guardado.");
      }
    } catch { setError("Não foi possível guardar o horário. Verifique a ligação."); }
    finally { setSaving(false); }
  }

  if (!canManageShop && !eligible.length) return null;
  return <section className={expanded ? "col-span-full rounded-xl border border-border bg-card p-3" : "rounded-xl border border-border bg-card px-3 py-1.5"} aria-label="Horários especiais">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">Horários especiais</h3>
      <Button type="button" size="sm" variant="ghost" className="min-h-10 px-2" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "Fechar" : "Gerir horários"}
      </Button>
    </div>
    {expanded && <div className="mt-3 space-y-3">
      <p className="text-sm text-muted-foreground">Defina horários diferentes numa data específica. Os horários semanais mantêm-se nos restantes dias. Para encerrar, use um bloqueio.</p>
      <Button type="button" size="sm" variant="outline" onClick={create}>Adicionar horário especial</Button>
      {rows.isLoading ? <p>A carregar…</p> : rows.isError ? <p role="alert">Não foi possível carregar os horários especiais.</p>
        : (rows.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">Sem horários especiais.</p>
        : <ul className="divide-y divide-border">{rows.data?.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="font-medium">{row.date.split("-").reverse().join("/")} · {row.barberId === null ? "Estabelecimento" : professionals.find((person) => person.id === row.barberId)?.name ?? "Profissional"}</p>
              <p className="text-xs text-muted-foreground">{row.periods.map((period) => `${period.startTime}–${period.endTime}`).join(" · ")}</p>
            </div>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => { setError(""); setDraft(row); }}>Editar</Button>
              <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setConfirmHours(row)}>Repor semanal</Button>
            </div>
          </li>
        ))}</ul>}
      {notice && <p role="status" className="text-sm text-foreground">{notice}</p>}
      {!draft && error && <p role="alert" className="text-sm text-red-400">{error}</p>}
    </div>}
    <Dialog open={draft !== null} onOpenChange={(open) => { if (!open) requestClose(); }}>
      <DialogContent mobileViewportAware className="w-[calc(100%_-_1rem)] max-w-md grid-cols-[minmax(0,1fr)] overflow-y-auto bg-card text-foreground">
        {draft && <>
          <DialogHeader><DialogTitle>Horário especial</DialogTitle><DialogDescription>Substitui o horário semanal apenas nesta data.</DialogDescription></DialogHeader>
          <div className="space-y-3">
            <label className="block text-sm">A quem se aplica este horário?
              <select disabled={!!draft.id} value={draft.barberId ?? "shop"} onChange={(event) => setDraft({ ...draft, barberId: event.target.value === "shop" ? null : Number(event.target.value) })} className="mt-1 h-10 w-full rounded-md border border-border bg-background px-2">
                {canManageShop && <option value="shop">Todo o estabelecimento</option>}
                {eligible.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
              </select>
            </label>
            <div className="block text-sm">Data<ScheduleField aria-label="Data" disabled={!!draft.id} type="date" value={draft.date} onValueChange={(next) => setDraft({ ...draft, date: next })} /></div>
            {draft.periods.map((period, index) => <div key={index} className="flex items-end gap-2">
              <div className="min-w-0 flex-1 text-sm">Início {index + 1}<ScheduleField aria-label={`Início ${index + 1}`} type="time" value={period.startTime} onValueChange={(next) => setDraft({ ...draft, periods: draft.periods.map((item, current) => current === index ? { ...item, startTime: next } : item) })} /></div>
              <div className="min-w-0 flex-1 text-sm">Fim {index + 1}<ScheduleField aria-label={`Fim ${index + 1}`} type="time" value={period.endTime} onValueChange={(next) => setDraft({ ...draft, periods: draft.periods.map((item, current) => current === index ? { ...item, endTime: next } : item) })} /></div>
              {draft.periods.length > 1 && <Button type="button" size="sm" variant="ghost" aria-label={`Remover período ${index + 1}`} onClick={() => setDraft({ ...draft, periods: draft.periods.filter((_, current) => current !== index) })}>×</Button>}
            </div>)}
            {draft.periods.length < 8 && <Button type="button" size="sm" variant="outline" onClick={() => setDraft({ ...draft, periods: [...draft.periods, { startTime: "18:00", endTime: "20:00" }] })}>Adicionar período</Button>}
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2" data-dialog-footer>
              <Button type="button" variant="outline" disabled={saving} onClick={requestClose}>Cancelar</Button>
              <Button type="button" variant="gold" disabled={saving} onClick={() => void save()}>{saving ? "A guardar…" : "Guardar horário"}</Button>
            </div>
          </div>
        </>}
      </DialogContent>
    </Dialog>
    <AlertDialog open={Boolean(confirmHours)} onOpenChange={open => { if (!open) setConfirmHours(null); }}>
      <AlertDialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-md">
        <AlertDialogHeader><AlertDialogTitle>Repor horário semanal?</AlertDialogTitle><AlertDialogDescription>O horário especial desta data será removido e voltarão a aplicar-se os horários semanais.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancelar</AlertDialogCancel><AlertDialogAction disabled={saving} onClick={() => { if (confirmHours) void save(confirmHours); }}>Repor horário semanal</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}
