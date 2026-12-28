import type { NotificationOperation } from "@shared/notification-operations";

type Step = NotificationOperation["activity"][number];
type Channel = Exclude<Step["channel"], "manual">;
type States = Partial<Record<Channel, string | null>>;
type Props = {
  title: string;
  steps?: Step[];
  states?: States;
  reasons?: States;
  scheduled?: { at: string; timeZone?: string; channel?: string };
  manual?: boolean;
  unavailable?: boolean;
  registeredOnly?: boolean;
  previous?: string;
};
const channels = { whatsapp: "WhatsApp", sms: "SMS", email: "Email", manual: "Contacto manual" };
const labels: Record<string, string> = {
  attempted: "Tentativa iniciada", accepted: "Aceite para envio", pending: "Pendente", sending: "A enviar",
  sent: "Enviado", delivered: "Entregue", read: "Lido", failed: "Não entregue", bounced: "Não entregue",
  delayed: "Entrega adiada", unknown: "Resultado por confirmar", temporary: "Resultado por confirmar",
  complained: "Entregue · assinalado como spam", skipped: "Não enviado", not_sent: "Não enviado",
  missing: "Sem email", suppressed: "Não enviado", contacted: "Contacto registado", opened: "WhatsApp aberto",
};
const confirmed = ["read", "delivered", "complained"];
const failed = ["failed", "bounced"];
const omitted = ["skipped", "suppressed", "not_sent", "missing"];
const tone = (s: string) => confirmed.includes(s) || s === "contacted" ? "text-emerald-200"
  : failed.includes(s) ? "text-rose-200" : omitted.includes(s) ? "text-muted-foreground" : "text-amber-200";

function Stamp({ at, timeZone }: { at: string; timeZone?: string }) {
  const instant = new Date(at);
  const day = instant.toLocaleDateString("pt-PT", { day: "2-digit", month: "2-digit", year: "numeric", timeZone });
  const hour = instant.toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });
  return <time dateTime={at}>{day} às {hour.replace(":", "h")}</time>;
}

// The appointment API is authoritative. Where only the timeline is available,
// a late acceptance must never replace a delivery, read or terminal failure.
export function describeCommunication({ states, steps = [], scheduled, manual, unavailable, registeredOnly, reasons }: Omit<Props, "title">) {
  const ordered = [...steps].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const results = (["whatsapp", "sms", "email"] as const).flatMap(channel => {
    const activity = ordered.filter(s => s.channel === channel);
    const status = states?.[channel] ?? ["read", "complained", "delivered", ...failed].find(value => activity.some(s => s.status === value))
      ?? activity.find(s => s.status !== "attempted")?.status ?? activity[0]?.status;
    if (!status) return [];
    const detail = activity.find(s => s.status === status)
      ?? (channel === "email" && status === "sent" ? activity.find(s => s.status === "accepted") : undefined);
    return [{ channel, status, at: detail?.at, reason: reasons?.[channel] ?? detail?.omission }];
  });
  const delivered = results.find(r => confirmed.includes(r.status));
  const contacted = manual || ordered.some(s => s.status === "contacted" && s.channel === "manual");
  const plan = !delivered && !contacted && !unavailable && scheduled && !results.some(r => r.status !== "pending") ? scheduled : undefined;
  const relevant = results.filter(r => {
    if (r.status === "pending" && (plan || delivered || contacted || unavailable)) return false;
    if (r.channel === "email" && r.status === "pending" && results.some(s => s.channel === "sms"
      && ![...failed, ...omitted].includes(s.status))) return false;
    return !omitted.includes(r.status) || (!delivered && Boolean(r.reason || r.status === "missing"));
  });
  const waiting = relevant.some(r => ![...failed, ...omitted].includes(r.status));
  const uncertain = relevant.some(r => ["accepted", "sent", "unknown", "temporary", "delayed"].includes(r.status));
  const result = delivered ? [delivered.status, delivered.status === "read" ? "Lido" : "Entregue"]
    : contacted ? ["contacted", "Contacto manual"]
    : plan ? ["pending", "Agendado"]
    : unavailable ? ["skipped", "Sem canal disponível"]
    : registeredOnly && !waiting ? ["skipped", "Registo interno · sem tentativas de envio"]
    : waiting ? ["pending", uncertain ? "Entrega por confirmar" : "Em processamento"]
    : relevant.some(r => failed.includes(r.status)) ? ["failed", "Não entregue"]
    : ["skipped", results.length ? "Não enviado" : "Sem tentativas registadas"];
  return { relevant, plan, outcome: result[1], color: tone(result[0]) };
}

export function CommunicationSummary({ title, previous, steps = [], ...props }: Props) {
  const { relevant, plan, outcome, color } = describeCommunication({ ...props, steps });
  return <div className="min-w-0 space-y-1.5 text-sm text-foreground [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h4 className="font-semibold leading-snug">{title}</h4>
      <span data-testid="communication-outcome" className={`font-semibold ${color}`}>{outcome}</span>
    </div>
    {previous && <p className="text-xs text-muted-foreground">{previous}</p>}
    {plan && <div className="space-y-1">
      <p><Stamp at={plan.at} timeZone={plan.timeZone} /></p>
      {plan.channel && <p className="text-xs text-muted-foreground">Canal previsto: {plan.channel}</p>}
    </div>}
    {!plan && <dl className="space-y-1.5">
      {relevant.map(({ channel, status, at, reason }, index) => {
        const singleResult = relevant.length === 1 && labels[status] === outcome;
        const alternative = index > 0 && relevant.slice(0, index).some(s => failed.includes(s.status));
        return <div key={channel} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <dt>{channels[channel]}{alternative && " (alternativa)"}</dt>
          <dd className={singleResult ? "sr-only" : `font-medium ${tone(status)}`}>{channel === "email" && status === "sent" ? "Aceite para envio" : labels[status] ?? "Por confirmar"}</dd>
          {reason && <dd className="w-full text-xs text-muted-foreground">{reason}</dd>}
          {at && !omitted.includes(status) && <dd className="w-full text-xs text-muted-foreground">
            {channel === "sms" && status === "delivered" && "Entrega confirmada · "}<Stamp at={at} />
          </dd>}
        </div>;
      })}
    </dl>}
    {(steps.length > 1 || steps.some(s => s.actor || s.omission || !relevant.some(r => r.status === s.status))) && <details className="min-w-0">
      <summary className="cursor-pointer rounded py-1 text-[13px] text-muted-foreground underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">Ver canais e tentativas</summary>
      <ul aria-label="Tentativas e recibos" className="space-y-2 border-l border-border pl-3 pt-1 text-[13px]">
        {steps.map((step, index) => <li key={index}>
          <div>{channels[step.channel]} · {step.omission ?? labels[step.status] ?? "Estado por confirmar"}{step.actor && ` · ${step.actor}`}</div>
          <div className="text-xs text-muted-foreground"><Stamp at={step.at} /></div>
        </li>)}
      </ul>
    </details>}
  </div>;
}
