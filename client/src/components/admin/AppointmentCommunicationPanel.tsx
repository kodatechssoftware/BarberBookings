import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import {
  appointmentCommunicationRoute,
  type AppointmentCommunication,
  type AppointmentCommunicationKind,
  type AppointmentEmailStatus,
  type AppointmentWhatsAppStatus,
} from "@shared/appointment-communication";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { cn } from "@/lib/utils";

const kindLabels: Record<AppointmentCommunicationKind, string> = {
  confirmation: "Confirmação",
  reschedule: "Reagendamento",
  update: "Atualização",
  cancellation: "Cancelamento",
  reminder: "Lembrete",
};

const whatsappLabels: Record<AppointmentWhatsAppStatus, string> = {
  pending: "Pendente",
  accepted: "Aceite pela Meta",
  sent: "Enviado",
  delivered: "Entregue",
  read: "Lido",
  failed: "Falhou",
  skipped: "Não enviado",
  unknown: "Entrega por confirmar",
};

const emailLabels: Record<AppointmentEmailStatus, string> = {
  sending: "A enviar",
  sent: "Enviado · entrega por confirmar",
  failed: "Falhou",
  missing: "Sem email",
  not_sent: "Não enviado",
};

export function AppointmentCommunicationPanel({
  appointment,
}: {
  appointment: { id: number; locationId?: number; notificationRevision?: number; status: string; startTime: string };
}) {
  const path = appointmentCommunicationRoute.replace(":id", String(appointment.id));
  const communication = useQuery({
    queryKey: [path, appointment.locationId, appointment.notificationRevision, appointment.status, appointment.startTime],
    queryFn: async ({ signal }): Promise<AppointmentCommunication[] | null> => {
      const response = await apiFetch(path, { headers: locationHeaders(appointment.locationId), signal });
      if (!response.ok) throw new Error("Não foi possível consultar a comunicação.");
      return response.json();
    },
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: (query) => query.state.data === null ? false : 15_000,
  });

  if (communication.data === null) return null;

  return (
    <section aria-label="Comunicação com o cliente" className="space-y-2 rounded-2xl border border-white/10 bg-background/50 p-4">
      <h3 className="text-sm font-semibold text-white">Comunicação com o cliente</h3>
      {communication.isPending ? (
        <p role="status" className="text-sm text-gray-300">A consultar comunicação…</p>
      ) : communication.data === undefined ? (
        <p role="status" className="text-sm text-gray-300">Não foi possível consultar a comunicação.</p>
      ) : communication.data.length === 0 ? (
        <p className="text-sm text-gray-300">Sem comunicações registadas para o estado atual da marcação.</p>
      ) : (
        <ul className="space-y-2">
          {communication.data.map(({ kind, whatsapp, email, needsAttention }) => (
            <li key={kind} className={cn(
              "min-w-0 space-y-1 rounded-xl border border-white/10 bg-card px-3 py-2 text-sm",
              needsAttention && "border-amber-400/40",
            )}>
              <h4 className="font-medium text-white">{kindLabels[kind]}</h4>
              <dl className="space-y-1 break-words">
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-gray-300">WhatsApp</dt>
                  <dd className={cn(
                    "font-medium text-white",
                    (whatsapp === "delivered" || whatsapp === "read") && "text-emerald-200",
                    whatsapp === "failed" && "text-amber-200",
                  )}>{whatsappLabels[whatsapp]}</dd>
                </div>
                {email && (
                  <div className="flex flex-wrap gap-x-2">
                    <dt className="text-gray-300">Email</dt>
                    <dd className="font-medium text-white">{emailLabels[email]}</dd>
                  </div>
                )}
              </dl>
              {needsAttention && (
                <p className="flex items-start gap-1.5 pt-1 text-xs text-amber-200">
                  <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{email === "sending" || email === "sent"
                    ? "Entrega ao cliente ainda por confirmar."
                    : "Sem entrega confirmada. Verifique se o cliente foi informado."}</span>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
