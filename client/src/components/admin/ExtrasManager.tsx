import { useMemo, useRef, useState } from "react";
import { Pencil, Plus, Sparkles } from "lucide-react";
import type { ExtraDefinitionWithServices, ExtraFinancialRule, ExtraPricingMode } from "@shared/schema";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/ui/field";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { RadioCardGroup, RadioCard, RadioCardIndicator } from "@/components/ui/radio-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useExtras } from "@/hooks/use-extras";
import { useServices } from "@/hooks/use-services";
import { useToast } from "@/hooks/use-toast";
import {
  centsToMoneyInput,
  formatMoneyInputOnBlur,
  moneyInputToCents,
  normalizeMoneyInput,
} from "@/lib/money-input";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useBusinessCopy } from "@/business/use-business-copy";

type ExtraForm = {
  name: string;
  description: string;
  pricingMode: ExtraPricingMode;
  amountEuros: string;
  financialRule: ExtraFinancialRule;
  sortOrder: string;
  isPubliclyBookable: boolean;
  serviceIds: number[];
};

const emptyForm: ExtraForm = {
  name: "",
  description: "",
  pricingMode: "fixed",
  amountEuros: "",
  financialRule: "follow_compensation",
  sortOrder: "0",
  isPubliclyBookable: false,
  serviceIds: [],
};

const euroFormatter = new Intl.NumberFormat("pt-PT", {
  style: "currency",
  currency: "EUR",
});

export function ExtrasManager({ enabled }: { enabled: boolean }) {
  const copy = useBusinessCopy().admin.extras;
  const financialRuleLabels: Record<ExtraFinancialRule, string> = {
    follow_compensation: copy.followCompensation,
    barber: copy.professional,
    establishment: copy.establishment,
  };
  const { toast } = useToast();
  const { data: extras = [], isLoading, isError, refetch } = useExtras({ enabled });
  const { data: services = [] } = useServices({ enabled, includeHidden: true });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingExtra, setEditingExtra] = useState<ExtraDefinitionWithServices | null>(null);
  const [form, setForm] = useState<ExtraForm>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const pendingActionRef = useRef<string | null>(null);

  const nextSortOrder = useMemo(
    () => extras.reduce((highest, extra) => Math.max(highest, extra.sortOrder), -1) + 1,
    [extras],
  );

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/admin/extras"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] }),
    ]);
  };

  const openCreateDialog = () => {
    setEditingExtra(null);
    setForm({ ...emptyForm, sortOrder: String(nextSortOrder) });
    setFormError(null);
    setDialogOpen(true);
  };

  const openEditDialog = (extra: ExtraDefinitionWithServices) => {
    setEditingExtra(extra);
    setForm({
      name: extra.name,
      description: extra.description ?? "",
      pricingMode: extra.pricingMode,
      amountEuros: centsToMoneyInput(extra.amountCents),
      financialRule: extra.financialRule,
      sortOrder: String(extra.sortOrder),
      isPubliclyBookable: extra.isPubliclyBookable,
      serviceIds: extra.serviceIds,
    });
    setFormError(null);
    setDialogOpen(true);
  };

  const closeDialog = () => {
    setDialogOpen(false);
    setEditingExtra(null);
    setForm(emptyForm);
    setFormError(null);
  };

  const saveExtra = async () => {
    if (pendingActionRef.current) return;
    const name = form.name.trim();
    const amountCents = form.pricingMode === "fixed"
      ? moneyInputToCents(form.amountEuros, { minCents: 1, maxCents: 1_000_000 })
      : null;
    const sortOrder = Number(form.sortOrder);
    if (!name) {
      setFormError(`Indique o nome do ${copy.singularLabel}.`);
      return;
    }
    if (form.pricingMode === "fixed" && amountCents === null) {
      setFormError("Indique um valor superior a zero, com no máximo duas casas decimais.");
      return;
    }
    if (!Number.isInteger(sortOrder) || sortOrder < 0) {
      setFormError("A ordem deve ser um número inteiro igual ou superior a zero.");
      return;
    }

    const actionKey = editingExtra ? `save-${editingExtra.id}` : "create";
    pendingActionRef.current = actionKey;
    setPendingAction(actionKey);
    setFormError(null);
    try {
      const path = editingExtra ? `/api/admin/extras/${editingExtra.id}` : "/api/admin/extras";
      await apiRequest(editingExtra ? "PATCH" : "POST", path, {
        name,
        description: form.description.trim() || null,
        pricingMode: form.pricingMode,
        amountCents,
        financialRule: form.financialRule,
        sortOrder,
        isPubliclyBookable: form.isPubliclyBookable,
        serviceIds: form.serviceIds,
      });
      await refresh();
      closeDialog();
      toast({
        title: "Sucesso",
        description: editingExtra ? `${copy.singularLabel} atualizado.` : `${copy.singularLabel} criado.`,
      });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : `Não foi possível guardar o ${copy.singularLabel}.`);
    } finally {
      pendingActionRef.current = null;
      setPendingAction(null);
    }
  };

  const toggleExtra = async (extra: ExtraDefinitionWithServices, isActive: boolean) => {
    if (pendingActionRef.current) return;
    const actionKey = `toggle-${extra.id}`;
    pendingActionRef.current = actionKey;
    setPendingAction(actionKey);
    try {
      await apiRequest("PATCH", `/api/admin/extras/${extra.id}`, { isActive });
      await refresh();
      toast({
        title: "Sucesso",
        description: isActive ? `${copy.singularLabel} ativado.` : `${copy.singularLabel} desativado.`,
      });
    } catch (error) {
      toast({
        title: "Erro",
        description: error instanceof Error ? error.message : `Não foi possível atualizar o ${copy.singularLabel}.`,
        variant: "destructive",
      });
    } finally {
      pendingActionRef.current = null;
      setPendingAction(null);
    }
  };

  return (
    <Card data-testid="extras-manager">
      <CardHeader className="border-b border-border">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle asChild className="text-xl">
              <h2 className="flex items-center gap-2"><Sparkles aria-hidden="true" className="h-5 w-5 text-action" /> {copy.catalogTitle}</h2>
            </CardTitle>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
              {copy.catalogDescription}
            </p>
          </div>
          <Button variant="primary" size="md" className="w-full gap-2 sm:w-auto" onClick={openCreateDialog}>
            <Plus className="h-4 w-4" /> Novo {copy.singularLabel}
          </Button>
        </div>
      </CardHeader>

      <CardContent className="pt-6">
        {isLoading ? (
          <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Spinner size="sm" /> A carregar {copy.pluralLabel}...
          </div>
        ) : isError ? (
          <Alert variant="destructive" role="alert">
            <p>Não foi possível carregar {copy.pluralLabel} desta localização.</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => void refetch()}>
              Tentar novamente
            </Button>
          </Alert>
        ) : extras.length === 0 ? (
          <div className="rounded-panel border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            Ainda não existem {copy.pluralLabel} nesta localização.
          </div>
        ) : (
          <div className="space-y-3">
            {extras.map((extra) => (
              <div
                key={extra.id}
                data-testid={`extra-card-${extra.id}`}
                className="flex flex-col gap-4 rounded-panel border border-border bg-background p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="break-words font-semibold text-foreground">{extra.name}</h3>
                    <Badge variant={extra.isActive ? "success" : "outline"}>
                      {extra.isActive ? "Ativo" : "Inativo"}
                    </Badge>
                  </div>
                  <div className="flex flex-col gap-1 text-sm text-muted-foreground sm:flex-row sm:flex-wrap sm:gap-x-4">
                    <span className="font-semibold text-action">
                      {extra.pricingMode === "fixed"
                        ? euroFormatter.format(extra.amountCents! / 100)
                        : "Valor definido na marcação"}
                    </span>
                    <span>{extra.pricingMode === "fixed" ? "Valor fixo" : "Variável por marcação"}</span>
                    <span data-testid={`extra-financial-rule-${extra.id}`}>
                      {financialRuleLabels[extra.financialRule]}
                    </span>
                    <span>Ordem: {extra.sortOrder}</span>
                    <span>{extra.serviceIds.length === 0 ? "Todos os serviços" : `${extra.serviceIds.length} serviço(s)`}</span>
                  </div>
                  {extra.description && <p className="text-sm text-muted-foreground">{extra.description}</p>}
                </div>

                <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto sm:flex-nowrap sm:justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1 gap-2 sm:flex-none"
                    disabled={pendingAction !== null}
                    onClick={() => openEditDialog(extra)}
                    aria-label={`Editar ${extra.name}`}
                  >
                    <Pencil className="h-3.5 w-3.5" /> Editar
                  </Button>
                  <label className="flex min-h-9 items-center gap-2 text-xs text-muted-foreground">
                    <Switch
                      checked={extra.isActive}
                      disabled={pendingAction !== null}
                      aria-label={`${extra.isActive ? "Desativar" : "Ativar"} ${extra.name}`}
                      onCheckedChange={(isActive) => void toggleExtra(extra, isActive)}
                    />
                    {pendingAction === `toggle-${extra.id}`
                      ? <Spinner size="sm" />
                      : extra.isActive ? "Ativo" : "Inativo"}
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Dialog open={dialogOpen} onOpenChange={(open) => {
        if (!open && !pendingActionRef.current) closeDialog();
      }}>
        <DialogContent
          mobileViewportAware
          size="md"
          scroll="content"
        >
          <DialogHeader>
            <DialogTitle>{editingExtra ? `Editar ${copy.singularLabel}` : `Novo ${copy.singularLabel}`}</DialogTitle>
            <DialogDescription>
              O {copy.singularLabel} fica disponível apenas na localização ativa. A ordem mais baixa aparece primeiro.
            </DialogDescription>
          </DialogHeader>

          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void saveExtra();
            }}
          >
            <Field label="Nome">
              <Input
                controlSize="md"
                id="extra-name"
                value={form.name}
                onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                maxLength={100}
                required
                autoFocus
              />
            </Field>

            <Field label="Descrição (opcional)">
              <Textarea
                id="extra-description"
                value={form.description}
                onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))}
                maxLength={500}
              />
            </Field>

            <fieldset className="space-y-3">
              <legend id="extra-pricing-label" className="text-sm font-medium">Tipo de valor</legend>
              <RadioCardGroup
                aria-labelledby="extra-pricing-label"
                value={form.pricingMode}
                onValueChange={(pricingMode: ExtraPricingMode) => setForm((current) => ({
                  ...current,
                  pricingMode,
                  amountEuros: "",
                }))}
                className="grid gap-3 sm:grid-cols-2"
              >
                <RadioCard value="fixed" id="extra-pricing-fixed" className="flex items-center justify-between gap-2 text-sm">
                  <span>Fixo</span><span className="flex h-7 w-7 shrink-0"><RadioCardIndicator /></span>
                </RadioCard>
                <RadioCard value="variable" id="extra-pricing-variable" className="flex items-center justify-between gap-2 text-sm">
                  <span>Variável por marcação</span><span className="flex h-7 w-7 shrink-0"><RadioCardIndicator /></span>
                </RadioCard>
              </RadioCardGroup>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              {form.pricingMode === "fixed" ? (
                <Field label="Valor (€)">
                  <Input
                    controlSize="md"
                    id="extra-amount"
                    inputMode="decimal"
                    value={form.amountEuros}
                    onChange={(event) => setForm((current) => ({
                      ...current,
                      amountEuros: normalizeMoneyInput(event.target.value, current.amountEuros),
                    }))}
                    onBlur={() => setForm((current) => ({
                      ...current,
                      amountEuros: formatMoneyInputOnBlur(current.amountEuros, {
                        minCents: 1,
                        maxCents: 1_000_000,
                      }),
                    }))}
                    placeholder="Ex.: 5,00"
                    required
                  />
                </Field>
              ) : (
                <div className="flex min-h-12 items-center rounded-panel border border-border bg-muted px-3 text-sm text-muted-foreground">
                  Valor definido na marcação
                </div>
              )}
              <Field label="Ordem">
                <Input
                  controlSize="md"
                  id="extra-sort-order"
                  type="number"
                  min={0}
                  step={1}
                  value={form.sortOrder}
                  onChange={(event) => setForm((current) => ({ ...current, sortOrder: event.target.value }))}
                  required
                />
              </Field>
            </div>

            <Select
              value={form.financialRule}
              onValueChange={(financialRule: ExtraFinancialRule) => {
                setForm((current) => ({ ...current, financialRule }));
              }}
            >
              <Field label="Regra financeira">
                <SelectTrigger id="extra-financial-rule" controlSize="md">
                  <SelectValue />
                </SelectTrigger>
              </Field>
              <SelectContent>
                {(Object.entries(financialRuleLabels) as Array<[ExtraFinancialRule, string]>).map(([value, label]) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            <fieldset aria-describedby="extra-services-help" className="space-y-3 rounded-panel border border-border p-3">
              <legend className="text-sm font-medium">Serviços aplicáveis</legend>
              <p id="extra-services-help" className="text-xs text-muted-foreground">Sem seleção, o {copy.singularLabel} aplica-se a todos os serviços.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {services.map((service) => {
                  const checked = form.serviceIds.includes(service.id);
                  return (
                    <label key={service.id} className="flex min-h-10 items-center gap-2 rounded-control border border-border px-3 text-sm">
                      <Switch
                        checked={checked}
                        aria-label={`Aplicar ${form.name || copy.singularLabel} a ${service.name}`}
                        onCheckedChange={(value) => setForm((current) => ({
                          ...current,
                          serviceIds: value
                            ? [...current.serviceIds, service.id]
                            : current.serviceIds.filter((id) => id !== service.id),
                        }))}
                      />
                      {service.name}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <label className="flex items-start gap-3 rounded-panel border border-border p-3 text-sm">
              <Switch
                checked={form.isPubliclyBookable}
                aria-label={`Marcar ${copy.singularLabel} como elegível para futura seleção online`}
                onCheckedChange={(isPubliclyBookable) => setForm((current) => ({ ...current, isPubliclyBookable }))}
              />
              <span>
                <strong className="block text-foreground">Elegível para futura seleção online</strong>
                <span className="text-muted-foreground">A marcação pública de {copy.pluralLabel} continua desativada nesta fase.</span>
              </span>
            </label>

            {formError && (
              <Alert role="alert" variant="destructive">
                {formError}
              </Alert>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" size="md" onClick={closeDialog} disabled={pendingAction !== null}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" size="md" loading={pendingAction !== null}>
                {editingExtra ? "Guardar alterações" : `Criar ${copy.singularLabel}`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
