import { useId, useRef } from "react";
import { Button } from "@/components/ui/button-custom";

type Props = {
  mode: "booking" | "request" | "manual" | "series";
  sender?: string;
  location?: string;
  busy: boolean;
  disabled?: boolean;
  hasPhone?: boolean;
  onChoose: (notify: boolean) => Promise<void>;
};

export function BookingActions({ mode, sender, location, busy, disabled, hasPhone = true, onChoose }: Props) {
  const hint = useId();
  const locked = useRef(false);
  const admin = mode === "manual" || mode === "series";
  const verb = mode === "request" ? "Enviar pedido" : mode === "series" ? "Criar série"
    : admin ? "Criar" : "Confirmar";

  async function submit(notify: boolean) {
    if (locked.current || busy || disabled || (notify && !hasPhone)) return;
    locked.current = true;
    try {
      await onChoose(notify);
    } finally {
      locked.current = false;
    }
  }

  const business = sender?.trim() || location?.trim();
  const description = useId();
  const size = "h-auto min-h-11 w-full min-w-0 whitespace-normal break-words px-2.5 py-2 text-center text-sm font-semibold leading-5";
  return (
    <div role="group" aria-labelledby={hint} aria-describedby={description} className="booking-channel-actions w-full min-w-0 space-y-2.5">
      <div className="space-y-1 text-sm leading-5 text-foreground">
        <p id={hint} className="break-words [overflow-wrap:anywhere]">{admin
          ? "Respeite a preferência de comunicação do cliente."
          : <>Receba confirmações, lembretes e alterações da sua marcação{business && <> na <strong>{business}</strong></>} por WhatsApp ou SMS, sem publicidade.</>}</p>
        <div id={description} className="text-[13px] leading-[1.4] text-muted-foreground">
          {admin && !hasPhone && <p className="font-medium text-foreground">Indique um telemóvel para utilizar WhatsApp ou SMS.</p>}
          <p>{admin ? "O email mantém-se disponível em ambas as opções." : "As notificações por WhatsApp/SMS são opcionais. Se indicar email, poderá receber informações da marcação por esse canal."}</p>
        </div>
      </div>
      <div className={admin ? "grid gap-2 sm:grid-cols-2" : "grid gap-2"}>
        <Button type="button" variant="gold" className={size} aria-describedby={hint + " " + description}
          disabled={busy || disabled || !hasPhone} onClick={() => void submit(true)}>
          {verb} e {admin ? "enviar" : "receber"} notificações
        </Button>
        <Button type="button" data-testid={admin ? "appointment-block-submit" : undefined} variant="outline" aria-describedby={hint + " " + description}
          className={size + " border-foreground/40 bg-background text-foreground"}
          disabled={busy || disabled} onClick={() => void submit(false)}>
          {verb} sem WhatsApp/SMS
        </Button>
      </div>
      {busy && <span role="status" className="sr-only">A guardar…</span>}
    </div>
  );
}
