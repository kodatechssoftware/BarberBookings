import { ScheduleField } from "@/components/ui/schedule-field";
import { BookingActions } from "@/components/BookingActions";
import { channelChoice } from "@shared/booking-choice";
import { useId, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button-custom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SeparatedServiceTimes, selectedSeparatedServiceStarts, type SeparatedServiceAvailability } from "@/components/SeparatedServiceTimes";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { locationHeaders } from "@/lib/location-context";
import { canBarberPerformService, dateKeyInTimeZone } from "@/lib/availability";
import { useToast } from "@/hooks/use-toast";

type ServiceSelection = { serviceId: number; barberId: number };
const emptySelection: ServiceSelection = { serviceId: 0, barberId: 0 };
const selectClass = "h-10 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground";

export function ManualSeparatedAppointmentDialog({ locationId, timeZone, day, services, professionals, partial = false }: {
  locationId: number;
  timeZone: string;
  day: Date;
  partial?: boolean;
  services: { id: number; name: string }[];
  professionals: { id: number; name: string; serviceIds?: number[] | null; isVisible?: boolean | null }[];
}) {
  const { toast } = useToast();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [selections, setSelections] = useState<ServiceSelection[]>([emptySelection, emptySelection]);
  const [starts, setStarts] = useState<string[]>([]);
  const form = useRef<HTMLFormElement>(null);
  const [contact, setContact] = useState({ customerName: "", customerPhone: "", customerEmail: "" });
  const [commandKey, setCommandKey] = useState("");
  const headers = locationHeaders(locationId);
  const executionMode = partial ? "partial" : "separated";
  const title = partial ? "Marcação em simultâneo com inícios diferentes" : "Marcação em horários separados";
  const offers = useQuery<number[]>({
    queryKey: ["admin-separated-service-offers", locationId, executionMode],
    queryFn: async () => (await apiRequest("GET", partial ? "/api/admin/separated-appointments/offers?mode=partial" : "/api/admin/separated-appointments/offers", undefined, { headers })).json(),
  });
  const eligible = services.filter(({ id }) => offers.data?.includes(id));
  const availability = useQuery<SeparatedServiceAvailability>({
    queryKey: ["admin-separated-appointment-availability", locationId, date, selections, executionMode],
    enabled: open && Boolean(date) && selections.every(({ serviceId, barberId }) => serviceId > 0 && barberId > 0),
    queryFn: async () => (await apiRequest("POST", "/api/admin/separated-appointments/availability", {
      date, services: selections, executionMode,
    }, { headers })).json(),
  });
  const preview = availability.data && {
    ...availability.data, segments: availability.data.segments.map((segment) => ({
      ...segment, barberName: professionals.find(({ id }) => id === segment.barberId)?.name,
    })),
  };
  const chosen = selectedSeparatedServiceStarts(preview, starts);
  const create = useMutation({
    mutationFn: async (notify: boolean) => {
      if (!chosen) throw new Error("Escolha o horário de cada serviço.");
      return apiRequest("POST", "/api/admin/separated-appointments", {
        ...contact, ...channelChoice(notify), customerEmail: contact.customerEmail.trim() || null,
        commandKey, segmentStarts: chosen, services: selections, ...(partial ? { executionMode } : {}),
      }, { headers });
    },
    onSuccess: () => {
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["/api/appointments"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/appointments/public"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Marcação criada", description: "Os serviços ficaram associados à mesma marcação." });
    },
  });

  function changeSelection(index: number, patch: Partial<ServiceSelection>) {
    setSelections((current) => current.map((selection, position) => position === index ? { ...selection, ...patch } : selection));
    setStarts([]);
    create.reset();
  }

  if (!eligible.length) return null;
  return <Dialog open={open} onOpenChange={(next) => {
    if (create.isPending) return;
    if (next) {
      const today = dateKeyInTimeZone(new Date(), timeZone);
      const selectedDay = dateKeyInTimeZone(day, timeZone);
      setDate(selectedDay >= today ? selectedDay : today);
      setSelections([emptySelection, emptySelection]);
      setStarts([]);
      setContact({ customerName: "", customerPhone: "", customerEmail: "" });
      setCommandKey(crypto.randomUUID());
      create.reset();
    }
    setOpen(next);
  }}>
    <DialogTrigger asChild><Button type="button" variant="outline" className="min-h-10 h-auto whitespace-normal">{title}</Button></DialogTrigger>
    <DialogContent mobileViewportAware className="max-w-xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{partial
          ? "Escolha dois serviços autorizados e profissionais distintos, com inícios diferentes e tempo em comum."
          : "Crie uma marcação com vários serviços no mesmo dia. Os intervalos entre serviços ficam livres."}</DialogDescription>
      </DialogHeader>
      <form ref={form} className="space-y-4" onSubmit={(event) => event.preventDefault()}>
        <fieldset className="min-w-0 space-y-3" disabled={create.isPending}>
          <div className="block space-y-1 text-sm font-medium">Data
            <ScheduleField aria-label="Data" required type="date" min={dateKeyInTimeZone(new Date(), timeZone)} value={date}
              onValueChange={(next) => { setDate(next); setStarts([]); create.reset(); }} />
          </div>
          {selections.map((selection, index) => <div key={index} className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1 text-sm font-medium">
              <label htmlFor={`${fieldId}-servico-${index}`}>Serviço {index + 1}</label>
              <select id={`${fieldId}-servico-${index}`} className={selectClass} value={selection.serviceId}
                onChange={(event) => changeSelection(index, { serviceId: Number(event.target.value), barberId: 0 })}>
                <option value="0">Selecione o serviço</option>
                {eligible.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </div>
            <div className="space-y-1 text-sm font-medium">
              <label htmlFor={`${fieldId}-profissional-${index}`}>Profissional do serviço {index + 1}</label>
              <select id={`${fieldId}-profissional-${index}`} className={selectClass} value={selection.barberId} disabled={!selection.serviceId}
                onChange={(event) => changeSelection(index, { barberId: Number(event.target.value) })}>
                <option value="0">Selecione o profissional</option>
                {professionals.filter((professional) => canBarberPerformService(professional, selection.serviceId))
                  .map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </div>
          </div>)}
          <div className="flex flex-wrap gap-2">
            {!partial && selections.length < 12 && <Button type="button" size="sm" variant="outline" onClick={() => {
              setSelections([...selections, emptySelection]); setStarts([]);
            }}>Acrescentar serviço</Button>}
            {selections.length > 2 && <Button type="button" size="sm" variant="outline" onClick={() => {
              setSelections(selections.slice(0, -1)); setStarts([]);
            }}>Retirar último serviço</Button>}
          </div>
          {availability.isFetching && <p role="status" className="text-sm">A consultar os horários…</p>}
          {availability.isError && <p role="alert" className="text-sm text-destructive">{availability.error.message}</p>}
          {preview && <SeparatedServiceTimes availability={preview} values={starts} onChange={(value) => { setStarts(value); create.reset(); }} />}
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="space-y-1 text-sm font-medium">Nome da cliente
              <Input required maxLength={80} value={contact.customerName}
                onChange={(event) => setContact({ ...contact, customerName: event.target.value })} />
            </label>
            <label className="space-y-1 text-sm font-medium">Telemóvel
              <Input type="tel" maxLength={32} value={contact.customerPhone}
                onChange={(event) => setContact({ ...contact, customerPhone: event.target.value })} />
            </label>
            <label className="space-y-1 text-sm font-medium">Email
              <Input type="email" maxLength={120} value={contact.customerEmail}
                onChange={(event) => setContact({ ...contact, customerEmail: event.target.value })} />
            </label>
          </div>
        </fieldset>
        {create.isError && <p role="alert" className="text-sm text-destructive">{create.error.message}</p>}
        <BookingActions mode="manual" hasPhone={Boolean(contact.customerPhone.trim())}
          disabled={!chosen || availability.isFetching} busy={create.isPending}
          onChoose={async notify => {
            if (!form.current?.reportValidity()) return;
            try { await create.mutateAsync(notify); } catch { /* The mutation error is shown in the form. */ }
          }} />
      </form>
    </DialogContent>
  </Dialog>;
}
