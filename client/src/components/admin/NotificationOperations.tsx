import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { notificationOperationsRoute, type NotificationPreference } from "@shared/notification-operations";

type Props = { appointmentId: number; locationId?: number; canEdit: boolean };
type Data = { preference: NotificationPreference };
type Source = "customer_in_person" | "customer_phone" | "customer_written";

export function NotificationOperations({ appointmentId, locationId, canEdit }: Props) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<Source | "">("");
  const queryClient = useQueryClient();
  const route = notificationOperationsRoute.replace(":id", String(appointmentId));
  const headers = locationId ? { "x-location-id": String(locationId) } : undefined;
  const queryKey = [route, locationId];
  const read = useQuery({
    queryKey,
    enabled: open,
    queryFn: async () => (await (await apiRequest("GET", route + "?view=preferences", undefined, { headers })).json()) as Data,
  });
  const save = useMutation({
    mutationFn: async (optedIn: boolean) => {
      await apiRequest("PUT", route + "/sms-preference", { optedIn, source, version: read.data?.preference.version }, { headers });
    },
    onSuccess: () => {
      setSource("");
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: () => { void queryClient.invalidateQueries({ queryKey }); },
  });
  const preferences = read.data?.preference;

  return <details onToggle={event => setOpen(event.currentTarget.open)} className="min-w-0 [overflow-wrap:anywhere] rounded-xl border border-border p-3 text-sm text-foreground">
    <summary className="cursor-pointer rounded py-1 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">Preferências de comunicação</summary>
    {read.isLoading && open && <p className="mt-2">A carregar…</p>}
    {read.isError && <p role="alert" className="mt-2">Não foi possível consultar os dados de comunicação.</p>}
    {preferences && <div className="mt-3 space-y-3">
      <section aria-label="Preferências do cliente">
        <dl className="divide-y divide-border">
          {[
            ["WhatsApp", preferences.whatsappOptIn ? "Autorizado" : "Não autorizado"],
            ["SMS nesta marcação", preferences.bookingSmsOptIn === true ? "Autorizado" : "Não autorizado"],
            ["Preferência SMS do cliente", preferences.smsOptIn === true ? "Autorizada" : preferences.smsOptIn === false ? "Recusada" : "Não registada"],
            ["Email", preferences.emailEligible ? "Disponível" : "Não disponível"],
          ].map(([label, value]) => <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>)}
        </dl>
        {!preferences.phoneEligible && <p className="text-[13px] text-muted-foreground">Sem número de telemóvel válido.</p>}
        {preferences.silentBooking ? (
          <p>O cliente optou por não receber notificações WhatsApp/SMS nesta marcação. A preferência geral não foi alterada.</p>
        ) : preferences.bookingSmsOptIn === false && preferences.smsOptIn !== false && (
          <p>Esta marcação não autoriza SMS, mesmo que o contacto tenha uma preferência geral.</p>
        )}
        {canEdit && preferences.version && <div className="mt-3 grid min-w-0 gap-2 border-t border-border pt-3">
          <label className="grid min-w-0 gap-1.5 font-medium">
            Origem da preferência SMS
            <span className="relative min-w-0">
              <select className="min-h-11 w-full min-w-0 appearance-none rounded-md border border-border bg-background pl-2 pr-8 text-base font-normal sm:text-sm text-foreground" value={source}
                onChange={event => setSource(event.target.value as Source | "")}>
                <option value="">Selecione uma opção</option>
                <option value="customer_in_person">Presencial</option>
                <option value="customer_phone">Por telefone</option>
                <option value="customer_written">Por escrito</option>
              </select>
              <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2" />
            </span>
          </label>
          <div className="flex min-w-0 flex-wrap gap-2">
            <Button type="button" className="h-auto min-h-10 flex-[1_1_12rem] whitespace-normal px-2 py-2" size="sm" disabled={!source || save.isPending || read.isError || read.isFetching} onClick={() => save.mutate(true)}>Registar autorização SMS</Button>
            <Button type="button" className="h-auto min-h-10 flex-[1_1_12rem] whitespace-normal px-2 py-2" size="sm" variant="outline" disabled={!source || save.isPending || read.isError || read.isFetching} onClick={() => save.mutate(false)}>Registar recusa SMS</Button>
          </div>
        </div>}
        {save.isError && <p role="alert">Não foi possível guardar a preferência. Volte a confirmar a informação.</p>}
        {save.isSuccess && <p role="status">Preferência guardada.</p>}
      </section>
    </div>}
  </details>;
}
