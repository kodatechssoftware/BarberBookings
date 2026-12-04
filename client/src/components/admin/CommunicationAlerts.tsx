import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { AlertTriangle } from "lucide-react";
import {
  appointmentCommunicationAlertsRoute,
  type AppointmentCommunicationAlert,
  type AppointmentEmailStatus,
} from "@shared/appointment-communication";
import { Button } from "@/components/ui/button-custom";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { cn } from "@/lib/utils";
import { communicationKindLabels } from "./AppointmentCommunicationPanel";

const pageSize = 10;
const fallbackLabels: Record<AppointmentEmailStatus, string> = {
  pending: "Email alternativo a aguardar envio.",
  sending: "A enviar email alternativo.",
  unknown: "Resultado do envio por confirmar.",
  sent: "Email alternativo enviado. Entrega por confirmar.",
  failed: "O email alternativo também falhou.",
  missing: "Sem email alternativo disponível.",
  not_sent: "Email alternativo não enviado.",
};

export function useAppointmentCommunicationAlerts(
  enabled: boolean,
  locationId: number | null,
  sessionKey: string,
) {
  return useQuery({
    queryKey: [appointmentCommunicationAlertsRoute, locationId, sessionKey],
    enabled,
    queryFn: async ({ signal }): Promise<AppointmentCommunicationAlert[] | null> => {
      const response = await apiFetch(appointmentCommunicationAlertsRoute, { headers: locationHeaders(locationId), signal });
      if (!response.ok) throw new Error("Não foi possível verificar os problemas de comunicação.");
      return response.json();
    },
    staleTime: 30_000,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: (query) => query.state.data === null ? false : 60_000,
  });
}

type AlertAppointment = {
  id: number;
  customerName: string;
  barberId: number;
  startTime: string;
  canManage?: boolean;
};

export function CommunicationAlerts({
  alerts,
  appointments,
  getBarberName,
  onOpenAppointment,
  onRefreshAppointments,
  isLoadingAppointments,
}: {
  alerts: AppointmentCommunicationAlert[];
  appointments: ReadonlyMap<number, AlertAppointment>;
  getBarberName: (id: number) => string;
  onOpenAppointment: (id: number) => void;
  onRefreshAppointments: () => void;
  isLoadingAppointments: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(1);
  const listId = useId();
  if (alerts.length === 0) return null;

  const pageCount = Math.ceil(alerts.length / pageSize);
  const visiblePage = Math.min(page, pageCount);
  const notifySalon = alerts.some(({ notifications }) => notifications.some(({ email }) => email !== "sent" && email !== "sending" && email !== "pending"));
  return (
    <section aria-label="Problemas de comunicação" className={cn(
      "mb-5 min-w-0 rounded-xl border bg-card px-4 py-3",
      notifySalon ? "border-amber-500/45" : "border-white/15",
    )}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={listId}
        className="flex w-full min-w-0 items-center gap-3 rounded-sm text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        onClick={() => setExpanded(!expanded)}
      >
        <AlertTriangle aria-hidden="true" className={cn("h-5 w-5 shrink-0", notifySalon ? "text-amber-300" : "text-gray-300")} />
        <span className="min-w-0 flex-1">
          <span role="status" className="block text-sm font-semibold text-white">
            {alerts.length === 1 ? "1 marcação com problemas de comunicação" : `${alerts.length} marcações com problemas de comunicação`}
          </span>
          <span className="block text-xs text-gray-300">Há notificações WhatsApp cuja entrega falhou.</span>
        </span>
        <span className="text-xs font-medium text-amber-200">{expanded ? "Ocultar" : "Ver marcações"}</span>
      </button>
      <div id={listId} hidden={!expanded}>
        {expanded && (
          <div className="mt-3 space-y-3">
            <ul className="divide-y divide-white/10">
              {alerts.slice((visiblePage - 1) * pageSize, visiblePage * pageSize).map(({ appointmentId, notifications }) => {
                const appointment = appointments.get(appointmentId);
                const canOpen = appointment && appointment.canManage !== false;
                return (
                  <li key={appointmentId} className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 break-words">
                      <p className="text-sm font-medium text-white">{canOpen ? appointment.customerName : `Marcação #${appointmentId}`}</p>
                      {canOpen && (
                        <p className="text-xs text-gray-300">
                          {format(parseISO(appointment.startTime), "dd/MM/yyyy HH:mm")} · {getBarberName(appointment.barberId)}
                        </p>
                      )}
                      {notifications.map(({ kind, email, whatsapp = "failed" }) => (
                        <p key={kind} className="text-xs leading-relaxed text-gray-300">
                          <span className="font-medium text-amber-200">
                            {communicationKindLabels[kind]} · {whatsapp === "failed" ? "WhatsApp falhou." : "Comunicação por confirmar."}
                          </span>{" "}
                          {fallbackLabels[email ?? "not_sent"]}
                          {email !== "sent" && email !== "sending" && email !== "pending" && " Verifique se o cliente foi informado."}
                        </p>
                      ))}
                    </div>
                    {canOpen ? (
                      <Button type="button" size="sm" variant="outline" className="self-start sm:self-center" onClick={() => onOpenAppointment(appointmentId)}>
                        Abrir detalhes<span className="sr-only"> de {appointment.customerName}</span>
                      </Button>
                    ) : (
                      <Button type="button" size="sm" variant="outline" className="self-start sm:self-center" disabled={isLoadingAppointments} onClick={onRefreshAppointments}>
                        {isLoadingAppointments ? "A carregar marcação…" : "Atualizar marcações"}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {pageCount > 1 && (
              <nav className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-300" aria-label="Páginas dos problemas de comunicação">
                <Button type="button" size="sm" variant="outline" disabled={visiblePage === 1} onClick={() => setPage(visiblePage - 1)}>Anterior</Button>
                <span>Página {visiblePage} de {pageCount}</span>
                <Button type="button" size="sm" variant="outline" disabled={visiblePage === pageCount} onClick={() => setPage(visiblePage + 1)}>Seguinte</Button>
              </nav>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function CommunicationAlertMarker({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 text-xs font-medium text-amber-200" title="Falha de comunicação">
      <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className={compact ? "sr-only" : undefined}>Falha de comunicação</span>
    </span>
  );
}
