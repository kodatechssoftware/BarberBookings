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
    : admin ? "Criar marcação" : "Confirmar";

  async function submit(notify: boolean) {
    if (locked.current || busy || disabled || (notify && !hasPhone)) return;
    locked.current = true;
    try {
      await onChoose(notify);
    } finally {
      locked.current = false;
    }
  }

  const size = "h-auto min-h-11 w-full whitespace-normal break-words px-3 py-2.5 text-center text-sm font-semibold leading-5";
  return (
    <div role="group" aria-labelledby={hint} aria-busy={busy} className="booking-channel-actions w-full min-w-0 space-y-3">
      <div id={hint} className="space-y-1 text-sm leading-5 text-foreground">
        {!admin && <p className="break-words font-semibold">{sender}{location && location !== sender ? " · " + location : ""}</p>}
        <p>{admin
          ? "Selecione a opção de acordo com a preferência manifestada pelo cliente."
          : "Receba confirmações, lembretes e alterações da sua marcação por WhatsApp ou SMS. Estas mensagens não incluem publicidade."}</p>
        {admin && !hasPhone && <p className="text-xs">Indique um telemóvel para utilizar WhatsApp ou SMS.</p>}
        <p className="text-xs">{admin ? "O cliente pode receber emails sobre a marcação em qualquer das opções." : "Se indicar um email, poderá receber informações sobre a marcação em qualquer das opções."}</p>
      </div>
      <div className="grid gap-2">
        <Button type="button" variant="gold" className={size} aria-describedby={hint}
          disabled={busy || disabled || !hasPhone} onClick={() => void submit(true)}>
          {verb} e {admin ? "enviar" : "receber"} notificações
        </Button>
        <Button type="button" data-testid={admin ? "appointment-block-submit" : undefined} variant="outline" aria-describedby={hint}
          className={size + " border-foreground/40 bg-background text-foreground"}
          disabled={busy || disabled} onClick={() => void submit(false)}>
          {verb} sem notificações WhatsApp/SMS
        </Button>
      </div>
      {busy && <span role="status" className="sr-only">A guardar…</span>}
    </div>
  );
}
