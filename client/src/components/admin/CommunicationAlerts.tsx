import { useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { parseISO } from "date-fns";
import { AlertTriangle } from "lucide-react";
import {
  appointmentCommunicationAlertsRoute,
  type AppointmentCommunicationAlert,
  type AppointmentCommunicationContact,
  type AppointmentEmailStatus,
  type AppointmentManualContactMethod,
} from "@shared/appointment-communication";
import { Button } from "@/components/ui/button-custom";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useRecordCommunicationContact } from "@/hooks/use-record-communication-contact";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { communicationKindLabels, ManualContactMethodSelect } from "./AppointmentCommunicationPanel";

const pageSize = 10;
const fallbackLabels: Record<AppointmentEmailStatus, string> = {
  pending: "Email alternativo a aguardar envio.",
  sending: "A enviar email alternativo.",
  unknown: "Resultado do envio por confirmar.",
  sent: "Email aceite pelo fornecedor. Entrega por confirmar.",
  delivered: "Email entregue.",
  delayed: "Entrega do email adiada.",
  bounced: "O email alternativo foi rejeitado.",
  complained: "O email foi entregue e assinalado como spam.",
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
  locationId,
  timeZone,
  canRecordContact,
  getBarberName,
  onOpenAppointment,
  onRefreshAppointments,
  isLoadingAppointments,
}: {
  alerts: AppointmentCommunicationAlert[];
  locationId: number | null;
  timeZone: string;
  canRecordContact: (appointmentId: number, barberId?: number) => boolean;
  appointments: ReadonlyMap<number, AlertAppointment>;
  getBarberName: (id: number) => string;
  onOpenAppointment: (id: number) => void;
  onRefreshAppointments: () => void;
  isLoadingAppointments: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(1);
  const listId = useId();
  const disclosure = useRef<HTMLButtonElement>(null);
  const contactTrigger = useRef<HTMLButtonElement | null>(null);
  const [confirming, setConfirming] = useState<{ appointmentId: number; customerName: string; startTime: string; contact: AppointmentCommunicationContact } | null>(null);
  const [method, setMethod] = useState<AppointmentManualContactMethod | "">("");
  const mutation = useRecordCommunicationContact(locationId);
  const appointmentTime = (startTime: string) => new Intl.DateTimeFormat("pt-PT", {
    dateStyle: "short", timeStyle: "short", timeZone,
  }).format(parseISO(startTime));

  async function confirmContact() {
    if (!confirming || mutation.isPending) return;
    try {
      await mutation.mutateAsync({ appointmentId: confirming.appointmentId, ...confirming.contact, method: method || undefined });
      setConfirming(null);
    } catch {
      // Keep the dialog open so the operator can read the failure.
    }
  }
  if (alerts.length === 0) return null;

  const pageCount = Math.ceil(alerts.length / pageSize);
  const visiblePage = Math.min(page, pageCount);
  return (
    <section aria-label="Comunicações a resolver" className="mb-5 min-w-0 rounded-xl border border-amber-500/45 bg-card px-4 py-3">
      <button
        type="button"
        ref={disclosure}
        aria-expanded={expanded}
        aria-controls={listId}
        className="flex w-full min-w-0 items-center gap-3 rounded-sm text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        onClick={() => setExpanded(!expanded)}
      >
        <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0 text-amber-300" />
        <span className="min-w-0 flex-1">
          <span role="status" className="block text-sm font-semibold text-white">
            Comunicações a resolver
          </span>
          <span className="block text-xs text-gray-300">{alerts.length === 1 ? "1 marcação precisa de atenção" : `${alerts.length} marcações precisam de atenção`}</span>
        </span>
        <span className="text-xs font-medium text-amber-200">{expanded ? "Ocultar" : "Ver marcações"}</span>
      </button>
      <div id={listId} hidden={!expanded}>
        {expanded && (
          <div className="mt-3 space-y-3">
            <ul className="divide-y divide-white/10">
              {alerts.slice((visiblePage - 1) * pageSize, visiblePage * pageSize).map(({ appointmentId, barberId, customerName, startTime, notifications }) => {
                const appointment = appointments.get(appointmentId);
                const canOpen = appointment?.canManage !== false;
                const professionalId = appointment?.barberId ?? barberId;
                return (
                  <li key={appointmentId} className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 break-words">
                      <p className="text-sm font-medium text-white">{customerName}</p>
                      <p className="text-xs text-gray-300">
                        {appointmentTime(startTime)}{professionalId !== undefined && canOpen && <> · {getBarberName(professionalId)}</>}
                      </p>
                      {notifications.map((contact) => {
                        const { kind, email, sms, whatsapp = "failed" } = contact;
                        const waitingForSms = sms && ["pending", "accepted", "sent", "unknown"].includes(sms);
                        return <div key={contact.eventId} className="my-1 flex flex-wrap items-center gap-2">
                          <p className="text-xs leading-relaxed text-gray-300">
                            <span className="font-medium text-amber-200">
                              {communicationKindLabels[kind]} · {waitingForSms ? "SMS por confirmar." : sms === "failed" ? "SMS não entregue." : whatsapp === "failed" ? "WhatsApp falhou." : whatsapp === "skipped" && (!email || email === "missing" || email === "not_sent") ? "Canais automáticos indisponíveis." : "Comunicação por confirmar."}
                            </span>{" "}
                            {waitingForSms ? "Resultado do SMS ainda desconhecido." : fallbackLabels[email ?? "not_sent"]}
                            {" Verifique se o cliente foi informado."}
                          </p>
                          {canRecordContact(appointmentId, professionalId) && (
                            <Button type="button" size="sm" variant="outline" onClick={(event) => {
                              contactTrigger.current = event.currentTarget;
                              mutation.reset();
                              setMethod("");
                              setConfirming({ appointmentId, customerName, startTime, contact });
                            }}>
                              Marcar como contactado
                              <span className="sr-only"> · {communicationKindLabels[kind]} de {customerName}</span>
                            </Button>
                          )}
                        </div>;
                      })}
                    </div>
                    {canOpen ? (
                      <Button type="button" size="sm" variant="outline" className="self-start sm:self-center" onClick={() => onOpenAppointment(appointmentId)}>
                        Abrir detalhes<span className="sr-only"> de {customerName}</span>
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
      <AlertDialog open={confirming !== null} onOpenChange={(open) => { if (!open && !mutation.isPending) setConfirming(null); }}>
        <AlertDialogContent className="w-[calc(100%-2rem)] max-w-lg rounded-lg border-white/10 bg-card text-white"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (contactTrigger.current?.isConnected ? contactTrigger.current : disclosure.current)?.focus();
          }}>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmar contacto manual</AlertDialogTitle>
            {confirming && (
              <AlertDialogDescription className="space-y-2 break-words text-gray-300">
                <span className="block font-medium text-white">{confirming.customerName}</span>
                <span className="block">{communicationKindLabels[confirming.contact.kind]} · {appointmentTime(confirming.startTime)}</span>
                <span className="block">Já contactou o cliente e lhe transmitiu a informação desta marcação?</span>
              </AlertDialogDescription>
            )}
          </AlertDialogHeader>
          <ManualContactMethodSelect value={method} onChange={setMethod} disabled={mutation.isPending} />
          {mutation.error && <p role="alert" className="text-sm text-amber-200">{mutation.error.message}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutation.isPending}>Cancelar</AlertDialogCancel>
            <Button type="button" disabled={mutation.isPending} onClick={() => void confirmContact()}>
              {mutation.isPending ? "A registar…" : "Confirmar contacto"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export function CommunicationAlertMarker({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 text-xs font-medium text-amber-200" title="Comunicação a resolver">
      <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className={compact ? "sr-only" : undefined}>Comunicação a resolver</span>
    </span>
  );
}
