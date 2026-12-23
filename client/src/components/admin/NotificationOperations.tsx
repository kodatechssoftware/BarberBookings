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

  return <details onToggle={event => setOpen(event.currentTarget.open)} className="min-w-0 rounded-xl border border-border p-3 text-sm text-foreground">
    <summary className="cursor-pointer font-semibold">Preferências de comunicação</summary>
    {read.isLoading && open && <p className="mt-2">A carregar…</p>}
    {read.isError && <p role="alert" className="mt-2">Não foi possível consultar os dados de comunicação.</p>}
    {preferences && <div className="mt-3 space-y-3">
      <section aria-label="Preferências do cliente">
        <p>WhatsApp · {preferences.whatsappOptIn ? "Autorizado" : "Sem autorização"}{!preferences.phoneEligible && " · Sem telefone válido"}</p>
        <p>SMS nesta marcação · {preferences.bookingSmsOptIn ?? preferences.smsOptIn ? "Autorizado" : "Sem autorização"}</p>
        <p>Preferência SMS do contacto · {preferences.smsOptIn === true ? "Autorizado" : preferences.smsOptIn === false ? "Recusado" : "Sem preferência registada"}</p>
        <p>Email · {preferences.emailEligible ? "Endereço válido" : "Sem endereço válido"}</p>
        {preferences.silentBooking ? (
          <p>O cliente optou por não receber notificações WhatsApp/SMS nesta marcação. A preferência geral não foi alterada.</p>
        ) : preferences.bookingSmsOptIn === false && preferences.smsOptIn !== false && (
          <p>Esta marcação não autoriza SMS, mesmo que o contacto tenha uma preferência geral.</p>
        )}
        {canEdit && preferences.version && <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="grid gap-1">
            Como é que o cliente indicou a preferência de SMS?
            <select className="max-w-full rounded border border-border bg-background p-1" value={source}
              onChange={event => setSource(event.target.value as Source | "")}>
              <option value="">Selecione uma opção</option>
              <option value="customer_in_person">Presencial</option>
              <option value="customer_phone">Por telefone</option>
              <option value="customer_written">Por escrito</option>
            </select>
          </label>
          <Button size="sm" disabled={!source || save.isPending} onClick={() => save.mutate(true)}>Registar autorização SMS</Button>
          <Button size="sm" variant="outline" disabled={!source || save.isPending} onClick={() => save.mutate(false)}>Registar recusa SMS</Button>
        </div>}
        {save.isError && <p role="alert">Não foi possível guardar a preferência. Volte a confirmar a informação.</p>}
        {save.isSuccess && <p role="status">Preferência guardada.</p>}
      </section>
    </div>}
  </details>;
}
