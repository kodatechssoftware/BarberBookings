import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { notificationLabels, notificationOperationsRoute, type NotificationOperation, type NotificationPreference } from "@shared/notification-operations";

type Props = { appointmentId: number; locationId?: number; canEdit: boolean; smsLink?: string; historyOnly?: boolean };
type Data = { events: NotificationOperation[]; preference: NotificationPreference };
type Source = "customer_in_person" | "customer_phone" | "customer_written";
const statusLabels: Record<string, string> = {
  pending: "Pendente", accepted: "Aceite pelo fornecedor", sent: "Enviado", delivered: "Entregue",
  read: "Lido", failed: "Falhou", unknown: "Sem confirmação", temporary: "Sem confirmação",
  delayed: "Entrega adiada", bounced: "Não entregue", complained: "Entregue · assinalado como spam",
  attempted: "Tentativa iniciada", contacted: "Contacto registado", skipped: "Não utilizado", suppressed: "Não enviado",
};
const channels = { whatsapp: "WhatsApp", sms: "SMS", email: "Email", manual: "Contacto manual" };

export function NotificationOperations({ appointmentId, locationId, canEdit, smsLink, historyOnly = false }: Props) {
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const open = openedAt !== null;
  const [source, setSource] = useState<Source | "">("");
  const queryClient = useQueryClient();
  const route = notificationOperationsRoute.replace(":id", String(appointmentId));
  const headers = locationId ? { "x-location-id": String(locationId) } : undefined;
  const queryKey = [route, locationId];
  const read = useQuery({
    queryKey,
    enabled: open,
    refetchInterval: open ? 30_000 : false,
    refetchOnWindowFocus: true,
    queryFn: async () => (await (await apiRequest("GET", route, undefined, { headers })).json()) as Data,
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
  const date = (value: string) => new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
  const preferences = read.data?.preference;

  return <details onToggle={event => {
    if (event.target === event.currentTarget) setOpenedAt(event.currentTarget.open ? Date.now() : null);
  }} className="min-w-0 rounded-xl border border-border p-3 text-sm text-foreground">
    <summary className="cursor-pointer font-semibold">{historyOnly ? "Ver comunicações da marcação" : "Histórico de comunicações e preferências"}</summary>
    {read.isLoading && open && <p className="mt-2">A carregar…</p>}
    {read.isError && <p role="alert" className="mt-2">Não foi possível consultar os dados de comunicação.</p>}
    {preferences && <div className="mt-3 space-y-3">
      {!historyOnly && <section aria-label="Preferências da cliente">
        <p>WhatsApp · {preferences.whatsappOptIn ? "Autorizado" : "Sem autorização"}{!preferences.phoneEligible && " · Sem telefone válido"}</p>
        <p>SMS nesta marcação · {preferences.bookingSmsOptIn ?? preferences.smsOptIn ? "Autorizado" : "Sem autorização"}</p>
        <p>Preferência SMS do contacto · {preferences.smsOptIn === true ? "Autorizado" : preferences.smsOptIn === false ? "Recusado" : "Sem preferência registada"}</p>
        <p>Email · {preferences.emailEligible ? "Endereço válido" : "Sem endereço válido"}</p>
        {preferences.silentBooking ? (
          <p>O cliente optou por não receber notificações WhatsApp/SMS nesta marcação. A preferência geral não foi alterada.</p>
        ) : preferences.bookingSmsOptIn === false && preferences.smsOptIn !== false && (
          <p>Esta marcação não autoriza SMS, mesmo que o contacto tenha uma preferência geral.</p>
        )}
        {/* Never offer the device shortcut from a previously cached permission. */}
        {smsLink && openedAt !== null && read.dataUpdatedAt >= openedAt && !read.isFetching && !read.isError && !save.isPending && !save.isError
          && preferences.phoneEligible && preferences.bookingSmsOptIn === true && preferences.smsOptIn !== false
          && !preferences.silentBooking && (
          <Button asChild size="sm" variant="outline">
            <a href={smsLink} data-testid="appointment-open-sms">Abrir SMS no dispositivo</a>
          </Button>
        )}
        {canEdit && preferences.version && <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="grid gap-1">
            Como é que a cliente indicou a preferência de SMS?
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
      </section>}
      {read.data?.events.map(event => (
        <details key={event.eventId} className="border-t border-border pt-2">
          <summary className="cursor-pointer">{notificationLabels[event.type]} · {event.type === "appointment_recurring_confirmation" ? `Confirmação da série · Revisão ${event.revision}` : event.current ? "Revisão atual" : `Revisão ${event.revision} · ${date(event.startAt)}`}</summary>
          {event.reminderScheduledAt && <p className="mt-1">Agendado para {date(event.reminderScheduledAt)}.</p>}{!event.reminderScheduledAt && event.activity.length === 0 && <p className="mt-1">Sem tentativas registadas.</p>}
          <ul className="mt-1 space-y-1">
            {event.activity.map((step, index) => <li key={index}>{date(step.at)} · {channels[step.channel]} · {step.omission ?? statusLabels[step.status]}{step.actor ? ` · ${step.actor}` : ""}</li>)}
          </ul>
        </details>
      ))}
    </div>}
  </details>;
}
