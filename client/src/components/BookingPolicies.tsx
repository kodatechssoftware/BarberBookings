import type { PublicRuntimeConfig } from "@/hooks/use-runtime-config";

export function BookingPolicies({ config, request = false }: { config?: PublicRuntimeConfig; request?: boolean }) {
  const hours = config?.cancellationPolicyHours;
  return <section aria-label="Condições da marcação" className="space-y-2 rounded-xl border border-border bg-card/60 p-4 text-sm text-muted-foreground">
    <h3 className="font-semibold text-foreground">Condições da marcação</h3>
    {typeof hours === "number" && Number.isFinite(hours) && hours > 0 && (
      <p>{request ? "Após a confirmação, os" : "Os"} cancelamentos efetuados com menos de {hours.toLocaleString("pt-PT")} {hours === 1 ? "hora" : "horas"} de antecedência são registados como cancelamentos tardios.</p>
    )}
    <p>{config?.lateArrivalPolicy || "Caso preveja um atraso, contacte o estabelecimento."}</p>
    <p>Os dados de contacto são utilizados para gerir a marcação. A autorização de comunicações por WhatsApp ou SMS é opcional e não implica autorização para o envio de publicidade.</p>
    {config?.privacyPolicyUrl && <a className="inline-block text-primary underline underline-offset-4" href={config.privacyPolicyUrl} target="_blank" rel="noopener noreferrer">Política de privacidade</a>}
  </section>;
}
