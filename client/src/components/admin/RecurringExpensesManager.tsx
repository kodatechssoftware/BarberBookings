import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, startOfToday } from "date-fns";
import { History, Pause, Play, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Field } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useActiveLocationId } from "@/lib/location-context";
import { moneyInputToCents } from "@/lib/money-input";
import { apiRequest, queryClient } from "@/lib/queryClient";

type Category = "rent" | "utilities" | "internet" | "materials" | "equipment" | "marketing" | "accounting" | "staff" | "other";
type Frequency = "weekly" | "monthly";
type Version = {
  id: number;
  effectiveFrom: string;
  category: Category;
  description: string;
  amountCents: number;
  recurrence: Frequency;
  weekday: number | null;
  monthDay: number | null;
  notes: string | null;
  createdAt: string;
};
type Series = {
  id: number;
  locationId: number;
  status: "active" | "paused" | "ended";
  anchorDate: string;
  endedOn: string | null;
  occurrenceCount: number;
  hasOccurrences: boolean;
  locationToday: string;
  minimumFutureEffectiveFrom: string;
  nextOccurrenceDate: string | null;
  currentVersion: Version;
  versions: Version[];
  pauses: Array<{ id: number; pausedFrom: string; resumedOn: string | null; createdAt: string }>;
  occurrences: Array<{
    id: number;
    scheduledDate: string;
    category: Category;
    description: string;
    amountCents: number;
    recurrence: Frequency;
    notes: string | null;
    isOccurrenceOverride: boolean;
    updatedAt: string;
  }>;
};

export type RecurringExpenseOccurrence = {
  id: number;
  recurringSeriesId: number;
  scheduledDate: string;
  category: Category;
  description: string;
  amountCents: number;
  recurrence: Frequency;
  notes?: string | null;
};

const statusLabels = { active: "Ativa", paused: "Pausada", ended: "Terminada" } as const;
const statusVariants = { active: "success", paused: "warning", ended: "secondary" } as const;
const recurrenceLabels = { weekly: "Semanal", monthly: "Mensal" } as const;
const categoryLabels: Array<{ value: Category; label: string }> = [
  { value: "rent", label: "Renda" },
  { value: "utilities", label: "Água / luz" },
  { value: "internet", label: "Internet / telefone" },
  { value: "materials", label: "Material e produtos" },
  { value: "equipment", label: "Equipamentos" },
  { value: "marketing", label: "Marketing" },
  { value: "accounting", label: "Contabilidade" },
  { value: "staff", label: "Pagamentos de equipa" },
  { value: "other", label: "Outros" },
];

function euros(cents: number) {
  return new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(cents / 100);
}

export function RecurringExpensesManager() {
  const activeLocationId = useActiveLocationId();
  const { toast } = useToast();
  const [filter, setFilter] = useState<"all" | Series["status"]>("all");
  const [editing, setEditing] = useState<Series | null>(null);
  const [stateAction, setStateAction] = useState<{ item: Series; action: "pause" | "end" } | null>(null);
  const [stateDates, setStateDates] = useState({ effectiveFrom: "", resumeOn: "" });
  const [pendingSeriesId, setPendingSeriesId] = useState<number | null>(null);
  const pendingRef = useRef(false);
  const [draft, setDraft] = useState({
    effectiveFrom: format(startOfToday(), "yyyy-MM-dd"),
    category: "other" as Category,
    description: "",
    amount: "",
    recurrence: "monthly" as Frequency,
    notes: "",
  });
  const queryKey = ["/api/admin/expense-series", { locationId: activeLocationId }];
  const { data: series = [], isLoading, isError, refetch } = useQuery<Series[]>({ queryKey });
  const visible = useMemo(
    () => filter === "all" ? series : series.filter((item) => item.status === filter),
    [filter, series],
  );
  useEffect(() => {
    setEditing(null);
    setStateAction(null);
    setFilter("all");
  }, [activeLocationId]);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/admin/expense-series"] }),
      queryClient.invalidateQueries({ predicate: ({ queryKey }) => String(queryKey[0]).startsWith("/api/admin/expenses") }),
    ]);
  };

  const changeState = async (item: Series, action: "pause" | "resume" | "end", input?: { effectiveFrom: string; resumeOn?: string | null }) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPendingSeriesId(item.id);
    try {
      await apiRequest("POST", `/api/admin/expense-series/${item.id}/state`, {
        action,
        effectiveFrom: input?.effectiveFrom ?? item.locationToday,
        ...(action === "pause" ? { resumeOn: input?.resumeOn || null } : {}),
      });
      setStateAction(null);
      await refresh();
      toast({ title: "Despesa recorrente atualizada" });
    } catch (error) {
      toast({ title: "Não foi possível alterar a série", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally {
      pendingRef.current = false;
      setPendingSeriesId(null);
    }
  };

  const openEdit = (item: Series) => {
    const latestVersion = item.versions.at(-1) ?? item.currentVersion;
    setEditing(item);
    setDraft({
      effectiveFrom: item.hasOccurrences
        ? [latestVersion.effectiveFrom, item.minimumFutureEffectiveFrom].sort().at(-1)!
        : item.anchorDate,
      category: latestVersion.category,
      description: latestVersion.description,
      amount: (latestVersion.amountCents / 100).toFixed(2).replace(".", ","),
      recurrence: latestVersion.recurrence,
      notes: latestVersion.notes ?? "",
    });
  };

  const openStateAction = (item: Series, action: "pause" | "end") => {
    setStateAction({ item, action });
    setStateDates({
      effectiveFrom: action === "end"
        ? [item.nextOccurrenceDate ?? "", item.minimumFutureEffectiveFrom].sort().at(-1)!
        : item.minimumFutureEffectiveFrom,
      resumeOn: "",
    });
  };

  const deleteSeries = async (item: Series) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPendingSeriesId(item.id);
    try {
      await apiRequest("DELETE", `/api/admin/expense-series/${item.id}`);
      await refresh();
      toast({ title: "Despesa recorrente apagada" });
    } catch (error) {
      toast({
        title: "Não foi possível apagar",
        description: error instanceof Error ? error.message : "Esta despesa já possui ocorrências registadas e não pode ser apagada. Termine a recorrência para impedir novas ocorrências.",
        variant: "destructive",
      });
    } finally {
      pendingRef.current = false;
      setPendingSeriesId(null);
    }
  };

  const saveVersion = async () => {
    if (!editing || pendingRef.current) return;
    const amountCents = moneyInputToCents(draft.amount);
    if (amountCents === null || !draft.description.trim()) {
      toast({ title: "Preencha a descrição e um valor válido.", variant: "destructive" });
      return;
    }
    pendingRef.current = true;
    setPendingSeriesId(editing.id);
    try {
      await apiRequest(editing.hasOccurrences ? "POST" : "PATCH", editing.hasOccurrences
        ? `/api/admin/expense-series/${editing.id}/versions`
        : `/api/admin/expense-series/${editing.id}`, {
        ...(editing.hasOccurrences ? { effectiveFrom: draft.effectiveFrom } : { startDate: draft.effectiveFrom }),
        category: draft.category,
        description: draft.description.trim(),
        amountCents,
        recurrence: draft.recurrence,
        notes: draft.notes.trim() || null,
      });
      setEditing(null);
      await refresh();
      toast({ title: editing.hasOccurrences ? "Condições futuras guardadas" : "Série atualizada" });
    } catch (error) {
      toast({ title: "Não foi possível guardar", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally {
      pendingRef.current = false;
      setPendingSeriesId(null);
    }
  };

  return (
    <Card data-testid="recurring-expenses-manager" className="xl:col-span-2">
      <CardHeader className="gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <CardTitle asChild className="text-xl"><h2>Despesas recorrentes</h2></CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">Gira séries semanais e mensais sem alterar o histórico já registado.</p>
        </div>
        <Select value={filter} onValueChange={(value) => setFilter(value as typeof filter)}>
          <SelectTrigger aria-label="Filtrar séries por estado" controlSize="md" className="w-full md:w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos os estados</SelectItem>
            <SelectItem value="active">Ativas</SelectItem>
            <SelectItem value="paused">Pausadas</SelectItem>
            <SelectItem value="ended">Terminadas</SelectItem>
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div role="status" className="flex items-center justify-center gap-2 py-8 text-muted-foreground"><Spinner size="sm" />A carregar séries...</div>
        ) : isError ? (
          <Alert variant="destructive" role="alert">
            <p>Não foi possível carregar as séries desta localização.</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => void refetch()}>Tentar novamente</Button>
          </Alert>
        ) : visible.length === 0 ? (
          <div className="rounded-panel border border-dashed border-border py-8 text-center text-muted-foreground">Ainda não existem séries neste estado.</div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {visible.map((item) => (
              <Card key={item.id} variant="inset" className="p-4" data-testid={`recurring-expense-series-${item.id}`}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold text-foreground">{item.currentVersion.description}</p>
                    <p className="text-sm text-muted-foreground">{euros(item.currentVersion.amountCents)} · {recurrenceLabels[item.currentVersion.recurrence]}</p>
                  </div>
                  <Badge variant={statusVariants[item.status]}>{statusLabels[item.status]}</Badge>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Desde {item.anchorDate}
                  {item.nextOccurrenceDate ? ` · próxima: ${item.nextOccurrenceDate}` : ""}
                  {item.endedOn ? ` · ${item.endedOn > item.locationToday ? "termina" : "terminada"} em ${item.endedOn}` : ""}
                </p>
                <details className="mt-3 text-sm text-muted-foreground">
                  <summary className="flex cursor-pointer items-center gap-2 text-action-link"><History aria-hidden="true" className="h-4 w-4" />Ver histórico</summary>
                  <div className="mt-2 space-y-3 pl-6 text-xs text-muted-foreground">
                    <div className="space-y-1">
                      <p className="font-semibold text-foreground">Ocorrências</p>
                      {item.occurrences.length === 0
                        ? <p>Ainda não existem ocorrências até hoje.</p>
                        : item.occurrences.map((occurrence) => (
                          <p key={`occurrence-${occurrence.id}`}>
                            {occurrence.scheduledDate} · {euros(occurrence.amountCents)}
                            {occurrence.isOccurrenceOverride ? " · correção isolada" : ""}
                          </p>
                        ))}
                    </div>
                    <div className="space-y-1">
                      <p className="font-semibold text-foreground">Alterações da série</p>
                      {item.versions.map((version) => <p key={version.id}>{version.effectiveFrom} · {euros(version.amountCents)} · {recurrenceLabels[version.recurrence]} · registado em {new Date(version.createdAt).toLocaleString("pt-PT")}</p>)}
                      {item.pauses.map((pause) => <p key={`pause-${pause.id}`}>Pausa: {pause.pausedFrom} → {pause.resumedOn ?? "em curso"} · registada em {new Date(pause.createdAt).toLocaleString("pt-PT")}</p>)}
                    </div>
                  </div>
                </details>
                <div className="mt-4 flex flex-wrap gap-2">
                  {!item.hasOccurrences ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => openEdit(item)}>Editar</Button>
                      <ConfirmAction title="Apagar esta série sem histórico?" description="Esta ação não pode ser anulada." confirmLabel="Apagar série" cancelLabel="Cancelar" intent="destructive" onConfirm={() => deleteSeries(item)}>
                        <Button size="sm" variant="outline" className="text-feedback-danger" disabled={pendingSeriesId !== null}><Trash2 aria-hidden="true" className="mr-1 h-4 w-4" />Apagar</Button>
                      </ConfirmAction>
                    </>
                  ) : (
                    <>
                      {item.status !== "ended" && <Button size="sm" variant="outline" onClick={() => openEdit(item)}>Editar futuro</Button>}
                      {item.status === "active" && <Button size="sm" variant="outline" onClick={() => openStateAction(item, "pause")} disabled={pendingSeriesId !== null}><Pause className="mr-1 h-4 w-4" />Pausar</Button>}
                      {item.status === "paused" && <Button size="sm" variant="outline" onClick={() => changeState(item, "resume", { effectiveFrom: item.locationToday })} disabled={pendingSeriesId !== null} loading={pendingSeriesId === item.id}><Play className="mr-1 h-4 w-4" />Retomar</Button>}
                      {item.status !== "ended" && <Button size="sm" variant="outline" className="text-feedback-danger" onClick={() => openStateAction(item, "end")} disabled={pendingSeriesId !== null}><Square className="mr-1 h-4 w-4" />{item.endedOn ? "Alterar término" : "Terminar"}</Button>}
                    </>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}
      </CardContent>

      <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent mobileViewportAware size="md" scroll="content">
          <DialogHeader>
            <DialogTitle>{editing?.hasOccurrences ? "Alterar esta e as ocorrências seguintes" : "Editar série recorrente"}</DialogTitle>
            <DialogDescription>{editing?.hasOccurrences
              ? "Esta alteração não modifica despesas anteriores. É criada uma nova versão com efeitos na data escolhida."
              : "Esta série ainda não teve impacto financeiro e pode ser editada livremente."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <Field label={editing?.hasOccurrences ? "Data de efeito da série" : "Data de início da série"}>
              <Input controlSize="md" type="date" min={editing?.hasOccurrences ? [editing.minimumFutureEffectiveFrom, editing.versions.at(-1)?.effectiveFrom ?? ""].sort().at(-1) : undefined} value={draft.effectiveFrom} onChange={(event) => setDraft({ ...draft, effectiveFrom: event.target.value })} />
            </Field>
            <Field label="Descrição da série"><Input controlSize="md" value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></Field>
            <Select value={draft.category} onValueChange={(value) => setDraft({ ...draft, category: value as Category })}>
              <Field label="Categoria da série"><SelectTrigger controlSize="md"><SelectValue /></SelectTrigger></Field>
              <SelectContent>{categoryLabels.map((category) => <SelectItem key={category.value} value={category.value}>{category.label}</SelectItem>)}</SelectContent>
            </Select>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Valor da série"><Input controlSize="md" inputMode="decimal" value={draft.amount} onChange={(event) => setDraft({ ...draft, amount: event.target.value })} /></Field>
              <Select value={draft.recurrence} onValueChange={(value) => setDraft({ ...draft, recurrence: value as Frequency })}>
                <Field label="Periodicidade da série"><SelectTrigger controlSize="md"><SelectValue /></SelectTrigger></Field>
                <SelectContent><SelectItem value="weekly">Semanal</SelectItem><SelectItem value="monthly">Mensal</SelectItem></SelectContent>
              </Select>
            </div>
            <Field label="Notas da série"><Textarea value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} /></Field>
          </div>
          <DialogFooter>
            <Button variant="outline" size="md" onClick={() => setEditing(null)}>Cancelar</Button>
            <Button variant="primary" size="md" onClick={saveVersion} disabled={pendingSeriesId !== null} loading={pendingSeriesId === editing?.id}>{editing?.hasOccurrences ? "Guardar alteração futura" : "Guardar alterações"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(stateAction)} onOpenChange={(open) => !open && setStateAction(null)}>
        <DialogContent mobileViewportAware size="sm" scroll="content">
          <DialogHeader>
            <DialogTitle>{stateAction?.action === "pause" ? "Pausar recorrência" : "Terminar recorrência"}</DialogTitle>
            <DialogDescription>{stateAction?.action === "pause"
              ? "As ocorrências dentro do intervalo não serão geradas. O histórico já registado permanece inalterado."
              : "Não serão geradas ocorrências a partir da data escolhida. O histórico permanece consultável."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <Field label={stateAction?.action === "pause" ? "Data de início da pausa" : "Data de término da série"}>
              <Input
                controlSize="md"
                type="date"
                min={stateAction?.item.minimumFutureEffectiveFrom}
                value={stateDates.effectiveFrom}
                onChange={(event) => setStateDates({ ...stateDates, effectiveFrom: event.target.value })}
              />
            </Field>
            {stateAction?.action === "pause" && (
              <Field label="Data de retoma da série (opcional)" help="Sem data de retoma, a série fica pausada até usar “Retomar”.">
                <Input controlSize="md" type="date" min={stateDates.effectiveFrom} value={stateDates.resumeOn} onChange={(event) => setStateDates({ ...stateDates, resumeOn: event.target.value })} />
              </Field>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" size="md" onClick={() => setStateAction(null)}>Cancelar</Button>
            <Button
              variant={stateAction?.action === "end" ? "destructive" : "primary"}
              size="md"
              loading={pendingSeriesId === stateAction?.item.id}
              disabled={pendingSeriesId !== null || !stateDates.effectiveFrom}
              onClick={() => stateAction && changeState(stateAction.item, stateAction.action, stateDates)}
            >{stateAction?.action === "pause" ? "Confirmar pausa" : "Confirmar término"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

export function RecurringExpenseOccurrenceDialog({
  occurrence,
  onClose,
}: {
  occurrence: RecurringExpenseOccurrence | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [scope, setScope] = useState<"only" | "following">("only");
  const [category, setCategory] = useState<Category>(occurrence?.category ?? "other");
  const [description, setDescription] = useState(occurrence?.description ?? "");
  const [amount, setAmount] = useState(occurrence ? (occurrence.amountCents / 100).toFixed(2).replace(".", ",") : "");
  const [notes, setNotes] = useState(occurrence?.notes ?? "");
  const today = format(startOfToday(), "yyyy-MM-dd");

  const save = async () => {
    if (!occurrence || pendingRef.current) return;
    const amountCents = moneyInputToCents(amount);
    if (amountCents === null || !description.trim()) {
      toast({ title: "Preencha a descrição e um valor válido.", variant: "destructive" });
      return;
    }
    pendingRef.current = true;
    setPending(true);
    try {
      if (scope === "only") {
        await apiRequest("PATCH", `/api/admin/expenses/${occurrence.id}/occurrence`, {
          category,
          description: description.trim(),
          amountCents,
          notes: notes.trim() || null,
        });
      } else {
        await apiRequest("POST", `/api/admin/expense-series/${occurrence.recurringSeriesId}/versions`, {
          effectiveFrom: occurrence.scheduledDate,
          category,
          description: description.trim(),
          amountCents,
          recurrence: occurrence.recurrence,
          notes: notes.trim() || null,
        });
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/admin/expense-series"] }),
        queryClient.invalidateQueries({ predicate: ({ queryKey }) => String(queryKey[0]).startsWith("/api/admin/expenses") }),
      ]);
      toast({ title: scope === "only" ? "Ocorrência atualizada" : "Ocorrências futuras atualizadas" });
      onClose();
    } catch (error) {
      toast({ title: "Não foi possível guardar", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog open={Boolean(occurrence)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent mobileViewportAware size="md" scroll="content">
        <DialogHeader>
          <DialogTitle>Editar despesa recorrente</DialogTitle>
          <DialogDescription>Escolha se a alteração afeta apenas esta ocorrência ou também as seguintes.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <Select value={scope} onValueChange={(value) => setScope(value as typeof scope)}>
            <Field label="Âmbito da alteração" help={occurrence && occurrence.scheduledDate <= today ? "Uma ocorrência já aplicável só pode ser corrigida individualmente. Alterações à série exigem uma data futura." : undefined}>
              <SelectTrigger controlSize="md"><SelectValue /></SelectTrigger>
            </Field>
            <SelectContent>
              <SelectItem value="only">Apenas esta ocorrência</SelectItem>
              <SelectItem value="following" disabled={Boolean(occurrence && occurrence.scheduledDate <= today)}>Esta e as seguintes</SelectItem>
            </SelectContent>
          </Select>
          <Field label="Descrição da ocorrência"><Input controlSize="md" value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
          <Select value={category} onValueChange={(value) => setCategory(value as Category)}>
            <Field label="Categoria da ocorrência"><SelectTrigger controlSize="md"><SelectValue /></SelectTrigger></Field>
            <SelectContent>{categoryLabels.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
          <Field label="Valor da ocorrência"><Input controlSize="md" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
          <Field label="Notas da ocorrência"><Textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        </div>
        <DialogFooter>
          <Button variant="outline" size="md" onClick={onClose}>Cancelar</Button>
          <Button variant="primary" size="md" onClick={save} loading={pending}>Guardar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
