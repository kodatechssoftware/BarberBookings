import type { PublicRuntimeConfig } from "@/hooks/use-runtime-config";

export function BookingPolicies({ config, request = false }: { config?: PublicRuntimeConfig; request?: boolean }) {
  const hours = config?.cancellationPolicyHours;
  return <section aria-label="Condições da marcação" className="space-y-2 rounded-xl border border-border bg-card/60 p-4 text-sm text-muted-foreground">
    <h3 className="font-semibold text-foreground">Condições da marcação</h3>
    {typeof hours === "number" && Number.isFinite(hours) && hours >= 0 && <p>{request ? "Após confirmação, " : ""}um cancelamento com menos de {hours} {hours === 1 ? "hora" : "horas"} de antecedência é registado como tardio.</p>}
    <p>{config?.lateArrivalPolicy || "Se prever um atraso, contacte o estabelecimento."}</p>
    <p>Os dados de contacto são utilizados para gerir a marcação. O WhatsApp é opcional e não implica autorização para publicidade.</p>
    {config?.privacyPolicyUrl && <a className="inline-block text-primary underline underline-offset-4" href={config.privacyPolicyUrl} target="_blank" rel="noopener noreferrer">Política de privacidade</a>}
  </section>;
}
