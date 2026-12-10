import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { AlertTriangle } from "lucide-react";
import {
  appointmentCommunicationRoute,
  appointmentManualWhatsAppRoute,
  type AppointmentCommunicationContact,
  type AppointmentCommunicationOmission,
  type AppointmentManualWhatsAppDraft,
  type AppointmentCommunicationDetails,
  type AppointmentCommunicationKind,
  type AppointmentEmailStatus,
  type AppointmentWhatsAppStatus,
} from "@shared/appointment-communication";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { cn } from "@/lib/utils";
import { useRecordCommunicationContact } from "@/hooks/use-record-communication-contact";

export const communicationKindLabels: Record<AppointmentCommunicationKind, string> = {
  confirmation: "Confirmação",
  reschedule: "Reagendamento",
  update: "Atualização",
  cancellation: "Cancelamento",
  reminder: "Lembrete",
};

function communicationKindTitle(kind: AppointmentCommunicationKind) {
  return `${communicationKindLabels[kind]} da marcação`;
}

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
  pending: "A aguardar envio",
  sending: "A enviar",
  sent: "Aceite pelo fornecedor · entrega por confirmar",
  failed: "Falhou",
  unknown: "Resultado do envio por confirmar",
  missing: "Não enviado",
  not_sent: "Não enviado",
};

const omissionLabels: Record<AppointmentCommunicationOmission, string> = {
  no_phone: "Sem número de telemóvel associado à marcação.",
  invalid_phone: "O número de telemóvel associado não é válido para o envio.",
  no_email: "Sem email associado à marcação.",
  no_consent: "Sem autorização WhatsApp registada.",
  disabled: "O envio por este canal estava desativado.",
  stale: "Esta comunicação foi substituída por uma versão mais recente da marcação.",
  reminder_expired: "O prazo de envio do lembrete terminou.",
  unavailable: "O envio por este canal estava indisponível.",
};

type CommunicationDisplay = AppointmentCommunicationDetails["current"][number];
const activityLabels: Record<NonNullable<CommunicationDisplay["activity"]>["kind"], string> = {
  registered: "Registo criado",
  whatsapp_attempted: "Tentativa WhatsApp",
  whatsapp_accepted: "Aceite pela Meta",
  whatsapp_sent: "WhatsApp enviado",
  whatsapp_delivered: "WhatsApp entregue",
  whatsapp_read: "WhatsApp lido",
  whatsapp_failed: "Falha WhatsApp",
  email_attempted: "Tentativa de email",
  email_accepted: "Email aceite pelo fornecedor",
};

function CommunicationTime({ at }: { at: string }) {
  return <time dateTime={at} className="whitespace-nowrap">{format(parseISO(at), "dd/MM/yyyy HH:mm")}</time>;
}

function CommunicationChannel({ label, status, tone, omission }: {
  label: string;
  status: string;
  tone?: string;
  omission?: AppointmentCommunicationOmission;
}) {
  return (
    <div>
      <dt className="mr-2 inline text-gray-300">{label}</dt>
      <dd className={cn("inline font-medium text-white", tone)}>{status}</dd>
      {omission && <dd className="text-xs leading-relaxed text-gray-300">{omissionLabels[omission]}</dd>}
    </div>
  );
}

function CommunicationRow({
  kind, whatsapp, email, needsAttention, whatsappOmission, emailOmission, activity, manualContact, startTime, children,
}: CommunicationDisplay & { startTime?: string; children?: React.ReactNode }) {
  const whatsappUnsent = whatsappOmission !== undefined;
  const showAttention = needsAttention && (!whatsappUnsent || email === "unknown");
  const sharedOmission = whatsappOmission === emailOmission ? whatsappOmission : undefined;
  return (
    <li className="min-w-0 space-y-2 py-3 text-sm first:pt-0 last:pb-0">
      <h4 className="font-medium leading-snug text-white">{communicationKindTitle(kind)}</h4>
      {startTime && <p className="text-xs text-gray-300">Marcação: <CommunicationTime at={startTime} /></p>}
      <dl className="grid gap-x-5 gap-y-2 break-words min-[420px]:grid-cols-2">
        <CommunicationChannel
          label="WhatsApp"
          status={whatsappUnsent ? "Não enviado" : whatsappLabels[whatsapp]}
          tone={cn(
            (whatsapp === "delivered" || whatsapp === "read") && "text-emerald-200",
            !whatsappUnsent && whatsapp === "failed" && "text-amber-200",
          )}
          omission={sharedOmission ? undefined : whatsappOmission}
        />
        {email && <CommunicationChannel label="Email" status={emailLabels[email]}
          omission={sharedOmission ? undefined : emailOmission ?? (email === "missing" ? "no_email" : undefined)} />}
      </dl>
      {sharedOmission && <p className="text-xs leading-relaxed text-gray-300">{omissionLabels[sharedOmission]}</p>}
      {activity && (
        <p className="text-xs text-gray-300">{activityLabels[activity.kind]} · <CommunicationTime at={activity.at} /></p>
      )}
      {showAttention && (
        <p className="flex items-start gap-1.5 pt-1 text-xs text-amber-200">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{email === "pending" || email === "sending" || email === "sent"
            ? "Entrega ao cliente ainda por confirmar."
            : "Sem entrega confirmada. Verifique se o cliente foi informado."}</span>
        </p>
      )}
      {manualContact && (
        <div className="text-xs text-gray-300">
          <p className="font-medium text-white">Contacto manual registado</p>
          <p><CommunicationTime at={manualContact.at} /> · {manualContact.actor}</p>
        </div>
      )}
      {children}
    </li>
  );
}

type ManualAction = "open" | "copy";

function ManualWhatsAppContact({ draft, contact, appointment, refresh }: {
  contact?: AppointmentCommunicationContact;
  draft: AppointmentManualWhatsAppDraft;
  appointment: { id: number; locationId?: number };
  refresh: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const messageField = useRef<HTMLTextAreaElement>(null);

  async function act(action: ManualAction) {
    if (pending) return;
    let popup: Window | null = null;
    if (action === "open") {
      popup = window.open("about:blank", "_blank");
      if (!popup) {
        setFeedback("O navegador bloqueou a abertura do WhatsApp. Pode copiar a mensagem.");
        return;
      }
      popup.opener = null;
      const referrer = popup.document.createElement("meta");
      referrer.name = "referrer";
      referrer.content = "no-referrer";
      popup.document.head.appendChild(referrer);
    }

    setPending(true);
    setFeedback("");
    try {
      const response = await apiFetch(appointmentManualWhatsAppRoute.replace(":id", String(appointment.id)), {
        method: "POST",
        headers: { ...locationHeaders(appointment.locationId), "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: draft.eventId, snapshot: draft.snapshot, action }),
      });
      const result = await response.json();
      if (!response.ok) {
        setFeedback(response.status === 409
          ? "A informação mudou. Reveja a mensagem atual antes de contactar."
          : "Não foi possível preparar o contacto. Tente novamente.");
        refresh();
        popup?.close();
        return;
      }
      if (action === "open" && popup && typeof result.url === "string") {
        const url = new URL(result.url);
        if (url.origin !== "https://wa.me" || !/^\/\d+$/.test(url.pathname)) throw new Error("invalid_chat_url");
        popup.location.replace(url.href);
        setFeedback("Reveja e envie a mensagem no WhatsApp.");
      } else if (action === "copy" && typeof result.message === "string") {
        try {
          await navigator.clipboard.writeText(result.message);
          setFeedback("Mensagem copiada.");
        } catch {
          messageField.current?.select();
          setFeedback("A mensagem está selecionada para copiar.");
        }

      } else {
        throw new Error("invalid_manual_contact_result");
      }
      if (action !== "copy") refresh();
    } catch {
      popup?.close();
      setFeedback("Não foi possível preparar o contacto. Tente novamente.");
    } finally {
      setPending(false);
    }
  }

  return (
    <details className="min-w-0 pt-1">
      <summary className="cursor-pointer rounded-sm text-sm font-medium text-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        Preparar contacto manual
      </summary>
      <div className="mt-2 space-y-2">
        <label className="block text-xs text-gray-200">
          Mensagem sugerida
          <textarea
            ref={messageField}
            readOnly
            rows={4}
            className="mt-1 block w-full min-w-0 resize-y rounded-md border border-white/20 bg-background px-2 py-1.5 text-sm text-white"
            value={draft.message}
          />
        </label>
        {draft.unavailable ? (
          <p className="text-xs text-gray-300">{draft.unavailable === "no_phone"
            ? "Sem número válido. Pode copiar a mensagem para outro canal."
            : "Sem autorização WhatsApp registada. Pode copiar a mensagem para outro canal."}</p>
        ) : (
          <p className="text-xs text-gray-300">Confirme o envio no WhatsApp antes de registar o contacto.</p>
        )}
        <div className="flex flex-wrap gap-2">
          {!draft.unavailable && (
            <Button type="button" size="sm" disabled={pending} onClick={() => void act("open")}>
              Contactar por WhatsApp
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void act("copy")}>
            Copiar mensagem
          </Button>
          {contact && <RecordContactButton appointment={appointment} contact={contact} disabled={pending} />}
        </div>
        {feedback && <p role="status" className="text-xs text-gray-200">{feedback}</p>}
      </div>
    </details>
  );
}

function RecordContactButton({ appointment, contact, disabled }: {
  appointment: { id: number; locationId?: number };
  contact: AppointmentCommunicationContact;
  disabled?: boolean;
}) {
  const mutation = useRecordCommunicationContact(appointment.locationId);
  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={disabled || mutation.isPending}
        onClick={() => mutation.mutate({ appointmentId: appointment.id, ...contact })}>
        {mutation.isPending ? "A registar…" : "Marcar como contactado"}
      </Button>
      {mutation.error && <p role="alert" className="text-xs text-amber-200">{mutation.error.message}</p>}
    </>
  );
}

function CommunicationHistory({ history, manualWhatsApp }: AppointmentCommunicationDetails) {
  const entries = [
    ...history.map((item, index) => ({ event: item, key: "event-" + (item.eventId ?? index), at: item.activity?.at })),
    ...(manualWhatsApp?.history ?? []).map((item) => ({ manual: item, key: "manual-" + item.id, at: item.at })),
  ].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  if (!entries.length) return null;

  return (
    <details className="border-t border-white/10 pt-3">
      <summary className="cursor-pointer rounded-sm text-sm font-medium text-gray-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        Histórico de comunicação
      </summary>
      <ul className="mt-3 divide-y divide-white/10">
        {entries.map((entry) => "event" in entry ? <CommunicationRow key={entry.key} {...entry.event} needsAttention={false} /> : (
          <li key={entry.key} className="min-w-0 space-y-1 py-3 text-sm first:pt-0 last:pb-0">
            <h4 className="font-medium text-white">{entry.manual.action === "opened" ? "WhatsApp aberto" : "Contacto manual registado"}</h4>
            <p className="text-xs text-gray-300">{communicationKindTitle(entry.manual.kind)} · {entry.manual.actor}</p>
            <p className="text-xs text-gray-300"><CommunicationTime at={entry.manual.at} /></p>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function AppointmentCommunicationPanel({
  appointment,
  canRecordContact,
}: {
  appointment: { id: number; locationId?: number; notificationRevision?: number; status: string; startTime: string };
  canRecordContact: boolean;
}) {
  const path = appointmentCommunicationRoute.replace(":id", String(appointment.id));
  const communication = useQuery({
    queryKey: [path, appointment.locationId, appointment.notificationRevision, appointment.status, appointment.startTime],
    queryFn: async ({ signal }): Promise<AppointmentCommunicationDetails | null> => {
      const response = await apiFetch(path, { headers: locationHeaders(appointment.locationId), signal });
      if (!response.ok) throw new Error("Não foi possível consultar a comunicação.");
      return response.json();
    },
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: (query) => query.state.data === null ? false : 30_000,
  });

  if (communication.data === null) return null;

  return (
    <section aria-label="Comunicação com o cliente" className="min-w-0 space-y-3 rounded-xl border border-white/10 bg-background/50 p-4">
      <h3 className="text-sm font-semibold text-white">Comunicação com o cliente</h3>
      {communication.isPending ? (
        <p role="status" className="text-sm text-gray-300">A consultar comunicação…</p>
      ) : communication.data === undefined ? (
        <p role="status" className="text-sm text-gray-300">Não foi possível consultar a comunicação.</p>
      ) : (
        <>
          {communication.data.current.length > 0 ? (
            <ul className="divide-y divide-white/10" aria-label="Comunicação atual">
              {communication.data.current.map((item) => {
                const manual = communication.data?.manualWhatsApp;
                const draft = manual?.drafts.find(({ kind }) => kind === item.kind);
                const contact = canRecordContact ? communication.data?.contacts?.find(({ kind }) => kind === item.kind) : undefined;
                const eventId = item.eventId ?? draft?.eventId ?? contact?.eventId;
                const manualContact = item.manualContact ?? manual?.history.find(
                  ({ action, eventId: auditEventId }) => action === "contacted" && auditEventId === eventId,
                );
                return (
                  <CommunicationRow key={item.kind} {...item} manualContact={manualContact}>
                    {manual && draft && <ManualWhatsAppContact
                      key={draft.snapshot}
                      draft={draft}
                      contact={contact}
                      appointment={appointment}
                      refresh={() => { void communication.refetch(); }}
                    />}
                    {!draft && contact && <RecordContactButton appointment={appointment} contact={contact} />}
                  </CommunicationRow>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-gray-300">Sem comunicações registadas para o estado atual da marcação.</p>
          )}
          <CommunicationHistory {...communication.data} />
        </>
      )}
    </section>
  );
}
