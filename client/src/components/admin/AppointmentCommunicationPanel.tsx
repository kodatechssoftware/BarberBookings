import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { AlertTriangle } from "lucide-react";
import {
  appointmentCommunicationRoute,
  appointmentManualWhatsAppRoute,
  communicationOutcome,
  manualContactMethods,
  type AppointmentManualContactMethod,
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
  accepted: "Aceite para envio",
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
  delivered: "Entregue",
  delayed: "Entrega adiada · a aguardar confirmação",
  bounced: "Não entregue",
  complained: "Entregue · assinalado como spam",
  failed: "Falhou",
  unknown: "Resultado do envio por confirmar",
  missing: "Não enviado",
  not_sent: "Não enviado",
};

const omissionLabels: Record<AppointmentCommunicationOmission, string> = {
  no_phone: "Sem número de telemóvel associado à marcação.",
  invalid_phone: "O número de telemóvel associado não é válido para o envio.",
  no_email: "Sem email associado à marcação.",
  invalid_email: "O email associado à marcação não é válido.",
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
  whatsapp_accepted: "Aceite para envio",
  whatsapp_sent: "WhatsApp enviado",
  whatsapp_delivered: "WhatsApp entregue",
  whatsapp_read: "WhatsApp lido",
  whatsapp_failed: "Falha WhatsApp",
  email_attempted: "Tentativa de email",
  email_accepted: "Email aceite pelo fornecedor",
  email_delivered: "Email entregue",
};

const stepChannels = { whatsapp: "WhatsApp", sms: "SMS", email: "Email", manual: "Contacto manual" };
const stepLabels: Record<string, string> = {
  pending: "Pendente", attempted: "Tentativa iniciada", accepted: "Aceite para envio", sent: "Enviado",
  delivered: "Entregue", read: "Lido", failed: "Falhou", unknown: "Resultado por confirmar",
  skipped: "Não utilizado", suppressed: "Não enviado", contacted: "Contacto registado", opened: "WhatsApp aberto",
  temporary: "Resultado por confirmar",
  delayed: "Entrega adiada", bounced: "Destinatário rejeitou a entrega", complained: "Assinalado como spam após entrega",
};

function CommunicationTime({ at }: { at: string }) {
  return <time dateTime={at} className="whitespace-nowrap">{format(parseISO(at), "dd/MM/yyyy HH:mm")}</time>;
}

function ReminderTime({ schedule }: { schedule: NonNullable<CommunicationDisplay["scheduledWhatsApp"]> }) {
  const { at, timeZone } = schedule;
  const instant = parseISO(at);
  const day = new Intl.DateTimeFormat("pt-PT", { day: "2-digit", month: "2-digit", year: "numeric", timeZone }).format(instant);
  const hour = new Intl.DateTimeFormat("pt-PT", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone })
    .format(instant).replace(":", "h");
  return <>Agendado para <time dateTime={at}>{day} às {hour}</time></>;
}

function CommunicationChannel({ label, status, tone, omission }: {
  label: string;
  status: React.ReactNode;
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
  kind, whatsapp, email, sms, needsAttention, channelsUnavailable, whatsappOmission, emailOmission, smsOmission, activity, steps, manualContact, scheduledWhatsApp, startTime, revision, children,
}: CommunicationDisplay & { startTime?: string; children?: React.ReactNode }) {
  const whatsappUnsent = whatsappOmission !== undefined;
  const delivered = whatsapp === "delivered" || whatsapp === "read" || sms === "delivered"
    || email === "delivered" || email === "complained";
  const showAttention = needsAttention && !manualContact && !channelsUnavailable && !delivered;
  const smsLabel = sms && {
    pending: "Pendente", accepted: "Aceite pelo fornecedor", sent: "Enviado",
    delivered: "Entrega confirmada", failed: "Falhou", unknown: "A aguardar confirmação de entrega",
    skipped: "Indisponível", suppressed: "Não enviado",
  }[sms];
  const waitingForSms = sms && ["pending", "accepted", "sent", "unknown"].includes(sms)
    && (!email || email === "pending" || email === "not_sent") && !manualContact && !delivered;
  const sharedOmission = whatsappOmission === emailOmission ? whatsappOmission : undefined;
  const outcome = manualContact && !delivered ? "Contacto manual efetuado" : scheduledWhatsApp ? "Lembrete agendado"
    : channelsUnavailable ? "Sem canal de comunicação disponível" : communicationOutcome({ whatsapp, sms, email });
  const uncertain = waitingForSms || whatsapp === "unknown" || whatsapp === "sent" || whatsapp === "accepted"
    || email === "sent" || email === "unknown" || email === "delayed";
  const failed = !manualContact && !delivered && !uncertain && !channelsUnavailable
    && email !== "pending" && email !== "sending" && whatsapp !== "pending"
    && (email === "failed" || email === "bounced" || sms === "failed" || (whatsapp === "failed" && !whatsappUnsent));
  return (
    <li className="min-w-0 space-y-2 py-3 text-sm first:pt-0 last:pb-0">
      <h4 className="font-medium leading-snug text-white">{communicationKindTitle(kind)}</h4>
      <p className={cn("text-sm font-medium", delivered ? "text-emerald-200" : "text-gray-200")}>
        {failed ? "Envio falhado · sem entrega confirmada" : outcome}
      </p>
      {scheduledWhatsApp && <p className="text-xs text-gray-300"><ReminderTime schedule={scheduledWhatsApp} /></p>}
      {startTime && <p className="text-xs text-gray-300">{revision && `Revisão ${revision} · `}<CommunicationTime at={startTime} /></p>}
      <details className="min-w-0">
        <summary className="cursor-pointer text-xs text-gray-300">Ver canais e tentativas</summary>
      <dl className="mt-2 space-y-2 break-words">
        <CommunicationChannel
          label="WhatsApp"
          status={scheduledWhatsApp ? <ReminderTime schedule={scheduledWhatsApp} /> : whatsappUnsent ? "Não enviado" : whatsappLabels[whatsapp]}
          tone={cn(
            (whatsapp === "delivered" || whatsapp === "read") && "text-emerald-200",
            !whatsappUnsent && whatsapp === "failed" && "text-amber-200",
          )}
          omission={sharedOmission ? undefined : whatsappOmission}
        />
        {!steps?.length && activity?.kind.startsWith("whatsapp_") && (
          <div className="text-xs text-gray-300">
            <dt className="sr-only">Atividade WhatsApp</dt>
            <dd>{activity.kind === "whatsapp_failed" ? "Falha registada em" : activityLabels[activity.kind] + " ·"} <CommunicationTime at={activity.at} /></dd>
          </div>
        )}
        {smsLabel && <CommunicationChannel label="SMS" status={smsOmission ?? smsLabel} />}
        {waitingForSms ? <CommunicationChannel label="Email" status="A aguardar resultado do SMS" />
          : sms === "delivered" && (!email || email === "pending" || email === "not_sent")
          ? <CommunicationChannel label="Email" status="Não foi necessário enviar" />
          : email && <CommunicationChannel label="Email" status={emailLabels[email]}
            omission={sharedOmission ? undefined : emailOmission ?? (email === "missing" ? "no_email" : undefined)} />}
      </dl>
      {sharedOmission && <p className="text-xs leading-relaxed text-gray-300">{omissionLabels[sharedOmission]}</p>}
      {!steps?.length && activity && !activity.kind.startsWith("whatsapp_") && (activity.kind !== "registered" || startTime) && (
        <p className="text-xs text-gray-300">{activityLabels[activity.kind]} · <CommunicationTime at={activity.at} /></p>
      )}
        {Boolean(steps?.length) && <ul aria-label="Tentativas e recibos" className="mt-2 space-y-1 text-xs text-gray-300">
          {steps?.map((step) => <li key={JSON.stringify(step)} className="break-words">
            <CommunicationTime at={step.at} /> · {stepChannels[step.channel]} · {step.omission ?? stepLabels[step.status]}{step.actor && ` · ${step.actor}`}
          </li>)}
        </ul>}
      </details>
      {showAttention && (
        <p className="flex items-start gap-1.5 pt-1 text-xs text-amber-200">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{uncertain
            ? "A entrega ainda pode ser confirmada. Verifique com o cliente antes de repetir a mensagem."
            : "Verifique se o cliente foi informado. Se necessário, contacte-o por outro meio."}</span>
        </p>
      )}
      {manualContact && (
        <div className="text-xs text-gray-300">
          <p className="font-medium text-white">Contacto manual registado</p>
          <p>{manualContact.actor}{manualContact.method && ` · ${manualContactMethods[manualContact.method]}`} · <CommunicationTime at={manualContact.at} /></p>
        </div>
      )}
      {children}
    </li>
  );
}

type ManualAction = "open" | "web" | "copy";

function ManualWhatsAppContact({ draft, contact, appointment, refresh, handled }: {
  contact?: AppointmentCommunicationContact;
  draft: AppointmentManualWhatsAppDraft;
  appointment: { id: number; locationId?: number };
  refresh: () => void;
  handled: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const messageField = useRef<HTMLTextAreaElement>(null);
  const activeRequest = useRef(false);

  async function act(action: ManualAction) {
    if (activeRequest.current) return;
    activeRequest.current = true;
    setPending(true);
    setFeedback("");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await apiFetch(appointmentManualWhatsAppRoute.replace(":id", String(appointment.id)), {
        method: "POST",
        headers: { ...locationHeaders(appointment.locationId), "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: draft.eventId, snapshot: draft.snapshot, action: action === "web" ? "open" : action }),
        signal: controller.signal,
      });
      if (!response.ok) {
        setFeedback(response.status === 409
          ? "A informação mudou. Reveja a mensagem atual antes de contactar."
          : "Não foi possível preparar o contacto. Tente novamente.");
        refresh();
        return;
      }
      const result = await response.json();
      if (action !== "copy" && typeof result.url === "string") {
        const url = new URL(result.url);
        const text = url.searchParams.get("text");
        if (url.origin !== "https://wa.me" || url.username || url.password || !/^\/[1-9]\d{6,14}$/.test(url.pathname) || !text) {
          throw new Error("invalid_chat_url");
        }
        const phone = url.pathname.slice(1);
        const destination = action === "web" ? new URL("https://web.whatsapp.com/send") : new URL("https://wa.me/" + phone);
        if (action === "web") destination.searchParams.set("phone", phone);
        destination.searchParams.set("text", text);
        const link = document.createElement("a");
        link.href = destination.href;
        link.rel = "noreferrer";
        document.body.append(link);
        link.click();
        link.remove();
        return;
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
    } catch {
      setFeedback("Não foi possível preparar o contacto. Tente novamente.");
    } finally {
      window.clearTimeout(timeout);
      activeRequest.current = false;
      setPending(false);
    }
  }

  return (
    <details className="min-w-0 pt-1">
      <summary className={cn("cursor-pointer rounded-sm text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
        handled ? "text-gray-300" : "text-amber-100")}>
        {handled ? "Contactar novamente" : "Preparar contacto manual"}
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
            ? "Sem número válido. Copie a mensagem apenas para um canal autorizado."
            : "Sem autorização para WhatsApp. Utilize apenas um meio de contacto autorizado."}</p>
        ) : (
          <p className="text-xs text-gray-300">Confirme o envio no WhatsApp antes de registar o contacto.</p>
        )}
        <div className="flex flex-wrap gap-2">
          {!draft.unavailable && (
            <Button type="button" size="sm" variant={handled ? "outline" : "default"} disabled={pending} onClick={() => void act("open")}>
              Contactar por WhatsApp
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void act("copy")}>
            Copiar mensagem
          </Button>
          {contact && <RecordContactButton appointment={appointment} contact={contact} disabled={pending} />}
        </div>
        {!draft.unavailable && (
          <Button type="button" size="sm" variant="ghost" className="h-auto px-0 py-1 text-gray-300 underline underline-offset-2"
            disabled={pending} onClick={() => void act("web")}>Abrir no WhatsApp Web</Button>
        )}
        {feedback && <p role="status" className="text-xs text-gray-200">{feedback}</p>}
      </div>
    </details>
  );
}

export function ManualContactMethodSelect({ value, onChange, disabled }: {
  value: AppointmentManualContactMethod | "";
  onChange: (value: AppointmentManualContactMethod | "") => void;
  disabled?: boolean;
}) {
  return (
    <label className="grid min-w-0 gap-1 text-xs">
      Como contactou o cliente?
      <select value={value} onChange={(event) => onChange(event.currentTarget.value as AppointmentManualContactMethod | "")}
        disabled={disabled} className="w-full max-w-52 rounded border border-border bg-background px-2 py-1.5">
        <option value="">Não indicar</option>
        {Object.entries(manualContactMethods).map(([method, label]) => <option key={method} value={method}>{label}</option>)}
      </select>
    </label>
  );
}

function RecordContactButton({ appointment, contact, disabled }: {
  appointment: { id: number; locationId?: number };
  contact: AppointmentCommunicationContact;
  disabled?: boolean;
}) {
  const mutation = useRecordCommunicationContact(appointment.locationId);
  const [method, setMethod] = useState<AppointmentManualContactMethod | "">("");
  return (
    <div className="flex w-full min-w-0 flex-wrap items-end gap-2">
      <ManualContactMethodSelect value={method} onChange={setMethod} disabled={disabled || mutation.isPending} />
      <Button type="button" size="sm" variant="outline" disabled={disabled || mutation.isPending}
        onClick={() => {
          if (window.confirm(communicationKindLabels[contact.kind] + " — já transmitiu esta informação ao cliente? Este registo não envia mensagens.")) {
            mutation.mutate({ appointmentId: appointment.id, ...contact, method: method || undefined });
          }
        }}>
        {mutation.isPending ? "A registar…" : "Marcar como contactado"}
      </Button>
      {mutation.error && <p role="alert" className="text-xs text-amber-200">{mutation.error.message}</p>}
    </div>
  );
}

function CommunicationHistory({ current, history, manualWhatsApp, seriesHistory }: AppointmentCommunicationDetails) {
  const entries = [
    ...history.map((item, index) => ({ event: item, key: "event-" + (item.eventId ?? index), at: item.activity?.at })),
    ...(manualWhatsApp?.history ?? []).filter((item) => item.action === "contacted" && !current.some(
      ({ eventId, kind }) => (eventId ?? manualWhatsApp?.drafts.find((draft) => draft.kind === kind)?.eventId) === item.eventId,
    ) && !history.some(({ eventId }) => eventId === item.eventId)).map((item) => ({ manual: item, key: "manual-" + item.id, at: item.at })),
  ].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  if (!entries.length && !seriesHistory?.length) return null;

  return (
    <details className="border-t border-white/10 pt-3">
      <summary className="cursor-pointer rounded-sm text-sm font-medium text-gray-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        Histórico de comunicação
      </summary>
      <ul className="mt-3 divide-y divide-white/10">
        {seriesHistory?.map(item => <li key={`series-${item.eventId}`} className="space-y-1 py-3 text-sm">
          <h4 className="font-medium text-white">Confirmação da série de marcações</h4>
          <p className="text-xs text-gray-300">Revisão {item.revision} · <CommunicationTime at={item.startAt} /></p>
          {item.activity.length === 0 && <p className="text-xs text-gray-300">Sem tentativas registadas.</p>}
          {item.activity.map(step => <p key={JSON.stringify(step)} className="break-words text-xs text-gray-300">
            <CommunicationTime at={step.at} /> · {stepChannels[step.channel]} · {step.omission ?? stepLabels[step.status]}{step.actor && ` · ${step.actor}`}
          </p>)}
        </li>)}
        {entries.map((entry) => "event" in entry ? <CommunicationRow key={entry.key} {...entry.event} needsAttention={false} /> : (
          <li key={entry.key} className="min-w-0 space-y-1 py-3 text-sm first:pt-0 last:pb-0">
            <h4 className="font-medium text-white">Contacto manual registado</h4>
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
  canRecordContact = false,
  readOnly = false,
}: {
  appointment: { id: number; locationId?: number; notificationRevision?: number; status: string; startTime: string };
  canRecordContact?: boolean;
  readOnly?: boolean;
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
                const draft = manual?.drafts.find(({ kind, eventId }) => kind === item.kind && (item.eventId == null || item.eventId === eventId));
                const contact = canRecordContact ? communication.data?.contacts?.find(({ kind, eventId }) => kind === item.kind && (item.eventId == null || item.eventId === eventId)) : undefined;
                const eventId = item.eventId ?? draft?.eventId ?? contact?.eventId;
                const manualContact = item.manualContact ?? manual?.history.find(
                  ({ action, eventId: auditEventId }) => action === "contacted" && auditEventId === eventId,
                );
                return (
                  <CommunicationRow key={item.kind} {...item} manualContact={manualContact}>
                    {!readOnly && canRecordContact && manual && draft && <ManualWhatsAppContact
                      key={draft.snapshot}
                      draft={draft}
                      contact={contact}
                      handled={Boolean(manualContact)}
                      appointment={appointment}
                      refresh={() => { void communication.refetch(); }}
                    />}
                    {!readOnly && !draft && contact && <RecordContactButton key={contact.snapshot} appointment={appointment} contact={contact} />}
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

export function CustomerHistoryCommunication({ appointment }: {
  appointment: Parameters<typeof AppointmentCommunicationPanel>[0]["appointment"];
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="min-w-0" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm text-gray-200">Ver comunicações da marcação</summary>
      {open && <div className="mt-2"><AppointmentCommunicationPanel appointment={appointment} readOnly /></div>}
    </details>
  );
}
