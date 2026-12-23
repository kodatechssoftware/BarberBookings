import { useId } from "react";

type Props = {
  checked: boolean;
  onChange: (value: boolean) => void;
  manual?: boolean;
  series?: boolean;
};

export function BookingConsent({ checked, onChange, manual, series }: Props) {
  const hint = useId();
  return (
    <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border border-border bg-background/60 p-4 text-sm leading-relaxed text-foreground focus-within:ring-2 focus-within:ring-ring">
      <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-primary"
        checked={checked} aria-describedby={hint} onChange={(event) => onChange(event.target.checked)} />
      <span>
        <span className="block font-medium">{manual
          ? `O cliente autorizou o envio de confirmações, lembretes e alterações ${series ? "desta série" : "desta marcação"} por WhatsApp ou SMS.`
          : "Quero receber confirmações, lembretes e alterações da minha marcação por WhatsApp ou SMS."}</span>
        <span id={hint} className="mt-1 block text-sm text-muted-foreground">{manual
          ? "Assinale apenas com autorização expressa. Não inclui publicidade."
          : "Recomendado para não esquecer a marcação. Sem custos adicionais e sem publicidade. A marcação pode ser concluída sem esta autorização."}</span>
      </span>
    </label>
  );
}
