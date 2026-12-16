import { useState, type ReactNode } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button-custom";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatAppointmentDuration } from "@/lib/appointment-duration";
import type { ServiceCatalogueItem, ServiceCategory } from "@shared/schema";

const pageSize = 15;

type Availability = "hidden" | "unassigned" | "available" | "unknown";

const availabilityLabels: Record<Availability, string> = {
  hidden: "Indisponível",
  unassigned: "Sem profissional",
  available: "Pode ser marcado",
  unknown: "Por confirmar",
};

function normalizeName(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("pt-PT");
}

export function BeautyServiceCatalogue({
  services, categories, hasBookableProfessional, professionalsLoaded, formatPrice, renderActions,
}: {
  services: readonly ServiceCatalogueItem[];
  categories: readonly ServiceCategory[];
  hasBookableProfessional: (id: number) => boolean;
  professionalsLoaded: boolean;
  formatPrice: (cents: number) => string;
  renderActions: (service: ServiceCatalogueItem) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(0);
  const search = normalizeName(query);
  const categoryById = new Map(categories.map((item) => [item.id, item]));
  const rows = services.map((service) => {
    const visible = service.isActive ?? service.isVisible !== false;
    const availability: Availability = !visible ? "hidden" : !professionalsLoaded ? "unknown"
      : hasBookableProfessional(service.id) ? "available" : "unassigned";
    return { service, visible, availability };
  });
  const unassignedCount = rows.filter(({ availability }) => availability === "unassigned").length;
  const filtered = rows.filter(({ service, visible, availability }) =>
    normalizeName(service.name).includes(search)
    && (category === "all" || (category === "none" ? service.categoryId == null : String(service.categoryId) === category))
    && (status === "all" || (status === "visible" ? visible : status === availability)));
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const filterClass = "h-10 w-full min-w-0 truncate rounded-md border border-input bg-background pl-2 pr-5 text-sm text-foreground";

  return <section aria-label="Catálogo de serviços" className="space-y-3">
    <div className={cn("grid grid-cols-2 gap-2", categories.length > 0
      ? "sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]" : "sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]")}>
      <label className="col-span-2 min-w-0 space-y-1 text-sm font-medium sm:col-span-1">
        <span>Pesquisar serviços</span>
        <Input type="search" value={query} placeholder="Nome do serviço" onChange={(event) => {
          setQuery(event.target.value);
          setPage(0);
        }} />
      </label>
      {categories.length > 0 && <label className="min-w-0 space-y-1 text-sm font-medium">
        <span>Categoria</span>
        <select className={filterClass} value={category} onChange={(event) => {
          setCategory(event.target.value);
          setPage(0);
        }}>
          <option value="all">Todas</option>
          <option value="none">Sem categoria</option>
          {categories.map((item) => <option key={item.id} value={item.id}>{item.name}{item.isActive ? "" : " (inativa)"}</option>)}
        </select>
      </label>}
      <label className={cn("min-w-0 space-y-1 text-sm font-medium", categories.length === 0 && "col-span-2 sm:col-span-1")}>
        <span>Estado</span>
        <select className={filterClass} value={status} onChange={(event) => {
          setStatus(event.target.value);
          setPage(0);
        }}>
          <option value="all">Todos</option>
          <option value="visible">Visíveis</option>
          <option value="hidden">Ocultos</option>
          <option value="available">Disponíveis online</option>
          <option value="unassigned">Sem profissional</option>
        </select>
      </label>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
      <p aria-live="polite">{filtered.length} {filtered.length === 1 ? "serviço" : "serviços"}</p>
      {unassignedCount > 0 && <button type="button" className="flex items-center gap-1.5 rounded px-1 text-sm text-amber-800 underline-offset-2 hover:underline dark:text-amber-300"
        onClick={() => { setStatus("unassigned"); setCategory("all"); setQuery(""); setPage(0); }}>
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        {unassignedCount} {unassignedCount === 1 ? "serviço sem profissional" : "serviços sem profissional"}
      </button>}
    </div>
    {unassignedCount > 0 && <p className="text-sm text-muted-foreground">Associe estes serviços a profissionais visíveis em Equipa.</p>}
    {filtered.length > 0 ? <div className="rounded-xl border border-border bg-card">
      <table role="table" className="block w-full text-left text-sm md:table">
        <thead role="rowgroup" className="sr-only text-xs text-muted-foreground md:not-sr-only md:table-header-group">
          <tr role="row" className="border-b border-border">
            <th role="columnheader" scope="col" className="px-3 py-2">Serviço</th>
            <th role="columnheader" scope="col" className="px-3 py-2">Duração</th>
            <th role="columnheader" scope="col" className="px-3 py-2">Preço</th>
            <th role="columnheader" scope="col" className="px-3 py-2">Visibilidade</th>
            <th role="columnheader" scope="col" className="px-3 py-2">Marcação online</th>
            <th role="columnheader" scope="col" className="px-3 py-2 text-right">Ações</th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="block divide-y divide-border md:table-row-group">
          {filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(({ service, visible, availability }) => {
            const assignedCategory = service.categoryId == null ? undefined : categoryById.get(service.categoryId) ?? service.category;
            return <tr role="row" key={service.id} data-testid={`admin-service-card-${service.id}`}
              className="grid grid-cols-2 gap-x-3 gap-y-1 px-3 py-2.5 md:table-row md:p-0">
              <th role="rowheader" scope="row" className="col-span-2 min-w-0 break-words font-medium md:px-3 md:py-2">
                {service.name}
                {assignedCategory && <span className="block text-xs font-normal text-muted-foreground">
                  {assignedCategory.name}{'isActive' in assignedCategory && !assignedCategory.isActive ? " (inativa)" : ""}
                </span>}
              </th>
              <td role="cell" className="text-muted-foreground md:px-3 md:py-2">{formatAppointmentDuration(service.duration)}</td>
              <td role="cell" className="font-medium tabular-nums max-md:justify-self-end md:whitespace-nowrap md:px-3 md:py-2">{formatPrice(service.price)}</td>
              <td role="cell" className="text-xs md:px-3 md:py-2">
                <span className="inline-flex rounded-full border border-border px-2 py-0.5">{visible ? "Visível" : "Oculto"}</span>
              </td>
              <td role="cell" className="min-w-0 text-xs max-md:text-right md:px-3 md:py-2">
                <span aria-hidden="true" className="block text-muted-foreground md:hidden">Marcação online</span>
                <span className={availability === "unassigned" ? "font-semibold text-amber-800 dark:text-amber-300" : "text-muted-foreground"}>{availabilityLabels[availability]}</span>
              </td>
              <td role="cell" className="col-span-2 min-w-0 max-md:pt-1 md:px-3 md:py-2">{renderActions(service)}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div> : <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">Nenhum serviço corresponde à pesquisa ou aos filtros.</p>}
    {pages > 1 && <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
      <span>Página {currentPage + 1} de {pages}</span>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="icon" aria-label="Página anterior do catálogo" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft className="h-4 w-4" /></Button>
        <Button type="button" variant="outline" size="icon" aria-label="Página seguinte do catálogo" disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)}><ChevronRight className="h-4 w-4" /></Button>
      </div>
    </div>}
  </section>;
}
