import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button-custom";
import { Checkbox } from "@/components/ui/checkbox";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { serviceCompatibilityKey } from "@shared/multi-service-appointments";

type ServiceOption = { id: number; name: string; isVisible?: boolean | null; isActive?: boolean | null };
type Pair = { firstServiceId: number; secondServiceId: number; allowSameStart?: boolean; allowPartialOverlap?: boolean };
type CompatibilitySettings = { pairs: Pair[]; partialOverlapEnabled?: boolean | null; revision?: string };
type PairMode = "none" | "same" | "staggered" | "both";

const modeLabels: Record<PairMode, string> = {
  none: "Sem simultaneidade",
  same: "Começam à mesma hora",
  staggered: "Começam a horas diferentes",
  both: "Ambas as opções",
};

const pageSize = 12;

function pairMode(pair: Pair | undefined): PairMode {
  if (!pair) return "none";
  if (pair.allowPartialOverlap) return pair.allowSameStart === false ? "staggered" : "both";
  return pair.allowSameStart === false ? "none" : "same";
}

function searchText(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("pt-PT");
}

type ServiceConfigurationProps = {
  locationId: number;
  services: readonly ServiceOption[];
  configurationEnabled: boolean;
  onDraftChange?: (draft: { dirty: boolean; saving: boolean }) => void;
  onOpenShopHours?: () => void;
  children: ReactNode;
};

export function ParallelServiceCompatibilityManager({ configurationEnabled, ...props }: ServiceConfigurationProps) {
  if (!configurationEnabled) return <>{props.children}</>;
  return <ServiceConfiguration key={props.locationId} {...props} />;
}

function ServiceConfiguration({
  locationId, services, onOpenShopHours, onDraftChange, children,
}: Omit<ServiceConfigurationProps, "configurationEnabled">) {
  const { toast } = useToast();
  const [tab, setTab] = useState("catalogue");
  const [selectedId, setSelectedId] = useState<number>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [configuredOnly, setConfiguredOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [changes, setChanges] = useState<Map<string, Pair | null>>(() => new Map());
  const [partialChange, setPartialChange] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [baseRevision, setBaseRevision] = useState<string>();

  const endpoint = "/api/admin/parallel-service-compatibilities";
  const queryKey = [endpoint, { locationId }];
  const { data, isLoading, isError, refetch } = useQuery<CompatibilitySettings>({
    queryKey,
    queryFn: async () => {
      const response = await apiFetch(endpoint, { cache: "no-store", headers: locationHeaders(locationId) });
      if (!response.ok) throw new Error("Não foi possível carregar as compatibilidades.");
      return response.json();
    },
    enabled: locationId > 0 && tab !== "catalogue",
  });

  const activeServices = useMemo(() => services
    .filter((service) => service.isVisible !== false && service.isActive !== false)
    .sort((a, b) => a.name.localeCompare(b.name, "pt-PT")), [services]);
  const activeIds = new Set(activeServices.map((service) => service.id));
  const namesById = new Map(services.map((service) => [service.id, service.name]));
  const nameFor = (id: number) => namesById.get(id) ?? `Serviço #${id}`;
  const selected = activeServices.find((service) => service.id === selectedId) ?? activeServices[0];
  const savedPairs = useMemo(() => new Map(data?.pairs.map((pair) =>
    [serviceCompatibilityKey(pair.firstServiceId, pair.secondServiceId), pair])), [data]);
  const pairs = useMemo(() => {
    const next = new Map(savedPairs);
    changes.forEach((value, key) => {
      if (value) next.set(key, value);
      else next.delete(key);
    });
    return next;
  }, [savedPairs, changes]);
  const supportsPartial = typeof data?.partialOverlapEnabled === "boolean";
  const partialEnabled = partialChange ?? (data?.partialOverlapEnabled === true);
  const inactivePairs = Array.from(savedPairs.values()).filter((pair) => !activeIds.has(pair.firstServiceId) || !activeIds.has(pair.secondServiceId));
  const dirty = changes.size > 0 || partialChange !== undefined;
  useLayoutEffect(() => {
    // While edits are pending, activating a tab on focus as well as on click would ask twice.
    if (!dirty && !saving) return;
    onDraftChange?.({ dirty, saving });
    return () => onDraftChange?.({ dirty: false, saving: false });
  }, [onDraftChange, dirty, saving]);
  const related = selected ? activeServices.filter((service) => service.id !== selected.id).map((service) => ({
    ...service, mode: pairMode(pairs.get(serviceCompatibilityKey(selected.id, service.id))),
  })) : [];
  const configured = related.filter((service) => service.mode !== "none").length;
  const filtered = related.filter((service) => searchText(service.name).includes(searchText(query))
    && (!configuredOnly || service.mode !== "none"));
  const slots = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, slots - 1);

  function changePair(otherId: number, mode: PairMode) {
    if (!selected) return;
    if (!dirty) setBaseRevision(data?.revision);
    const key = serviceCompatibilityKey(selected.id, otherId);
    setChanges((current) => {
      const next = new Map(current);
      if (mode === pairMode(savedPairs.get(key))) next.delete(key);
      else next.set(key, mode === "none" ? null : {
        firstServiceId: Math.min(selected.id, otherId),
        secondServiceId: Math.max(selected.id, otherId),
        allowSameStart: mode === "same" || mode === "both",
        allowPartialOverlap: mode === "staggered" || mode === "both",
      });
      return next;
    });
  }

  async function save() {
    if (!data || !dirty || saving) return;
    setSaving(true);
    try {
      const response = await apiRequest("PUT", endpoint, {
        pairs: Array.from(pairs.values(), (pair) => supportsPartial ? pair : {
          firstServiceId: pair.firstServiceId, secondServiceId: pair.secondServiceId,
        }),
        ...(partialChange !== undefined ? { partialOverlapEnabled: partialChange } : {}),
        ...(baseRevision ? { revision: baseRevision } : {}),
      }, { headers: locationHeaders(locationId) });
      const result = await response.json() as CompatibilitySettings;
      queryClient.setQueryData<CompatibilitySettings>(queryKey, {
        pairs: result.pairs,
        partialOverlapEnabled: result.partialOverlapEnabled ?? partialChange ?? data.partialOverlapEnabled,
        revision: result.revision,
      });
      setChanges(new Map());
      setPartialChange(undefined);
      setBaseRevision(undefined);
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Configuração guardada" });
    } catch (error) {
      toast({
        title: "Não foi possível guardar",
        description: error instanceof Error ? error.message : "Tente novamente.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  const loadStatus = isError ? <div role="alert" className="rounded-lg border border-border p-3 text-sm">
    <p>Não foi possível carregar a configuração.</p>
    <Button variant="outline" size="sm" className="mt-2" onClick={() => void refetch()}>Tentar novamente</Button>
  </div> : isLoading || !data ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
    <Loader2 className="h-4 w-4 animate-spin" /> A carregar configuração…
  </p> : null;

  return <Tabs value={tab} onValueChange={setTab} className="min-w-0 space-y-4">
    <TabsList aria-label="Gestão de serviços" className="grid h-auto w-full max-w-xl grid-cols-[minmax(0,0.8fr)_minmax(0,1.15fr)_minmax(0,1.05fr)]">
      <TabsTrigger value="catalogue" className="min-h-10 min-w-0 whitespace-normal px-1 text-xs sm:text-sm">Serviços</TabsTrigger>
      <TabsTrigger value="compatibility" className="min-h-10 min-w-0 whitespace-normal px-1 text-xs sm:text-sm">Compatibilidades</TabsTrigger>
      <TabsTrigger value="rules" className="min-h-10 min-w-0 whitespace-normal px-1 text-xs sm:text-sm">Regras de agendamento</TabsTrigger>
    </TabsList>

    <TabsContent value="catalogue" className="outline-none">{children}</TabsContent>

    <TabsContent value="compatibility" className="outline-none">
      <section data-testid="parallel-service-compatibilities" className="space-y-4 rounded-xl border border-border bg-card p-3 sm:p-5">
        <div>
          <h2 className="text-lg font-semibold">Compatibilidades entre serviços</h2>
          <p className="mt-1 text-sm text-muted-foreground">Escolha um serviço e indique como pode coincidir com os outros. A autorização é a mesma nos dois sentidos.</p>
        </div>
        {supportsPartial && !loadStatus && <>
          <p className="text-sm text-muted-foreground">
            Sobreposição com inícios diferentes: <strong className="text-foreground">{data?.partialOverlapEnabled ? "ligada" : "desligada"}</strong>.
            {!data?.partialOverlapEnabled && " As autorizações ficam guardadas."}
          </p>
          <details className="rounded-lg border border-border p-3 text-sm text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground">Ver exemplos de simultaneidade</summary>
            <ul className="mt-2 space-y-1">
              <li><strong>À mesma hora.</strong> Cabelo 10h00–11h00 e manicure 10h00–10h30.</li>
              <li><strong>A horas diferentes.</strong> Cabelo 10h00–11h00 e manicure 10h30–11h00.</li>
              <li>Para combinar três serviços ou mais, autorize cada par.</li>
            </ul>
          </details>
        </>}
        {loadStatus ?? (activeServices.length < 2 ? <p className="text-sm text-muted-foreground">
          São necessários pelo menos dois serviços ativos neste estabelecimento.
        </p> : <>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <span className="text-sm font-medium">Serviço a configurar</span>
              <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" aria-label="Serviço a configurar" aria-expanded={pickerOpen} className="min-h-11 w-full justify-between gap-2">
                    <span className="min-w-0 truncate">{selected?.name}</span><ChevronDown className="h-4 w-4 shrink-0" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
                  <Command filter={(value, search) => Number(searchText(value).includes(searchText(search)))}>
                    <CommandInput aria-label="Procurar serviço" placeholder="Procurar serviço…" />
                    <CommandList>
                      <CommandEmpty>Nenhum serviço encontrado.</CommandEmpty>
                      <CommandGroup>
                        {activeServices.map((service) => <CommandItem key={service.id} value={service.name + " " + service.id} onSelect={() => {
                          setSelectedId(service.id);
                          setPickerOpen(false);
                          setQuery("");
                          setPage(0);
                        }}>
                          <span className="min-w-0 break-words">{service.name}</span>
                        </CommandItem>)}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>
            <label className="min-w-0 space-y-1 text-sm font-medium">
              <span>Pesquisar outros serviços</span>
              <span className="relative block">
                <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted-foreground" />
                <Input type="search" className="h-11 pl-9" placeholder="Nome do serviço" value={query} onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(0);
                }} />
              </span>
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
            <p aria-live="polite" className="text-muted-foreground">
              <strong className="text-foreground">{configured}</strong> {configured === 1 ? "compatibilidade neste serviço" : "compatibilidades neste serviço"}
              <span> · {pairs.size} {pairs.size === 1 ? "par no total" : "pares no total"}</span>
            </p>
            <label className="flex min-h-9 items-center gap-2">
              <Checkbox checked={configuredOnly} onCheckedChange={(checked) => {
                setConfiguredOnly(checked === true);
                setPage(0);
              }} />
              Só compatibilidades configuradas
            </label>
          </div>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((service) => <li key={service.id}
              className="grid min-w-0 items-center gap-1.5 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(14rem,18rem)] sm:gap-4">
              <label htmlFor={"compatibility-" + locationId + "-" + service.id} className="min-w-0 break-words text-sm font-medium">
                {service.name}
              </label>
              <select id={"compatibility-" + locationId + "-" + service.id} value={service.mode}
                aria-label={"Compatibilidade com " + service.name} disabled={saving}
                onChange={(event) => changePair(service.id, event.target.value as PairMode)}
                className="h-10 min-w-0 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground">
                <option value="none">{modeLabels.none}</option>
                <option value="same">{modeLabels.same}</option>
                {supportsPartial && <>
                  <option value="staggered">{modeLabels.staggered}</option>
                  <option value="both">{modeLabels.both}</option>
                </>}
              </select>
            </li>)}
            {filtered.length === 0 && <li className="p-3 text-sm text-muted-foreground">Nenhum serviço corresponde à pesquisa ou ao filtro.</li>}
          </ul>
          {slots > 1 && <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <span>Página {currentPage + 1} de {slots}</span>
            <div className="flex gap-2">
              <Button variant="outline" size="icon" aria-label="Página anterior" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft className="h-4 w-4" /></Button>
              <Button variant="outline" size="icon" aria-label="Página seguinte" disabled={currentPage + 1 === slots} onClick={() => setPage(currentPage + 1)}><ChevronRight className="h-4 w-4" /></Button>
            </div>
          </div>}
        </>)}
        {!loadStatus && inactivePairs.length > 0 && <details className="rounded-lg border border-border p-3 text-sm">
          <summary className="cursor-pointer font-medium">Autorizações com serviços desativados ({inactivePairs.length})</summary>
          <p className="my-2 text-muted-foreground">Estas autorizações ficam guardadas e podem voltar a ser editadas quando ambos os serviços estiverem ativos.</p>
          <ul className="max-h-56 divide-y divide-border overflow-y-auto">
            {inactivePairs.map((pair) => <li key={serviceCompatibilityKey(pair.firstServiceId, pair.secondServiceId)} className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2">
              <span className="min-w-0 break-words">{nameFor(pair.firstServiceId)}{activeIds.has(pair.firstServiceId) ? "" : " (desativado)"} · {nameFor(pair.secondServiceId)}{activeIds.has(pair.secondServiceId) ? "" : " (desativado)"}</span>
              <span className="text-muted-foreground">{modeLabels[pairMode(pair)]}</span>
            </li>)}
          </ul>
        </details>}
        {!loadStatus && <p className="text-sm text-muted-foreground">
          O estabelecimento confirma a disponibilidade dos espaços e equipamentos partilhados. A aplicação verifica os horários dos profissionais.
        </p>}
      </section>
    </TabsContent>

    <TabsContent value="rules" className="outline-none">
      <section data-testid="service-scheduling-rules" className="space-y-4 rounded-xl border border-border bg-card p-3 sm:p-5">
        <div>
          <h2 className="text-lg font-semibold">Regras de agendamento</h2>
          <p className="mt-1 text-sm text-muted-foreground">Opções que se aplicam a toda a localização.</p>
        </div>
        {loadStatus ?? (supportsPartial ? <div className="space-y-2 rounded-lg border border-border p-3">
          <label className="flex min-h-10 items-center gap-2 text-sm font-medium">
            <Checkbox checked={partialEnabled} disabled={saving} onCheckedChange={(checked) => {
              if (!dirty) setBaseRevision(data?.revision);
              setPartialChange(checked === data?.partialOverlapEnabled ? undefined : checked === true);
            }} />
            Permitir sobreposição com inícios diferentes
          </label>
          <p className="text-sm text-muted-foreground">
            Aplica-se aos pares autorizados em Compatibilidades. Desligar a opção preserva essas autorizações e as marcações existentes.
          </p>
        </div> : null)}
        {onOpenShopHours && <div className="grid gap-2 border-t border-border pt-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div>
            <h3 className="text-sm font-medium">Horário do estabelecimento</h3>
            <p className="text-sm text-muted-foreground">Consulte os dias de abertura e os intervalos do estabelecimento.</p>
          </div>
          <Button variant="outline" onClick={onOpenShopHours}><CalendarDays className="mr-2 h-4 w-4" /> Abrir Horário</Button>
        </div>}
        <div className="grid gap-2 border-t border-border pt-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div>
            <h3 className="text-sm font-medium">Preparação e tempo após o serviço</h3>
            <p className="text-sm text-muted-foreground">Ajuste estes tempos na edição de cada serviço.</p>
          </div>
          <Button variant="outline" onClick={() => setTab("catalogue")}>Ver serviços</Button>
        </div>
      </section>
    </TabsContent>

    {(tab !== "catalogue" || dirty) && data && <div className={dirty
      ? "sticky bottom-2 z-10 flex flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-lg border border-border bg-card p-2 shadow-sm"
      : "flex flex-wrap items-center justify-end gap-x-3 gap-y-2"}>
      {dirty && <>
        <span role="status" className="text-sm text-muted-foreground">Alterações por guardar</span>
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => {
          setChanges(new Map());
          setPartialChange(undefined);
          setBaseRevision(undefined);
          void refetch();
        }}>Descartar alterações</Button>
      </>}
      <Button variant="gold" disabled={!dirty || saving || isError} onClick={() => void save()}>
        {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Guardar alterações
      </Button>
    </div>}
  </Tabs>;
}
