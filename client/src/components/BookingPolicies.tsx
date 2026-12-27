import type { PublicRuntimeConfig } from "@/hooks/use-runtime-config";
import { BookingDetails } from "./BookingDetails";

export function BookingPolicies({ config, request = false }: { config?: PublicRuntimeConfig; request?: boolean }) {
  const hours = config?.cancellationPolicyHours;
  const privacyUrl = config?.privacyPolicyUrl || "/privacidade";
  return (
    <section aria-label="Condições da marcação" className="border-y border-border pb-1 text-[13px] leading-[1.4] text-muted-foreground">
      <BookingDetails title="Condições da marcação">
        <p>{config?.lateArrivalPolicy || "Caso preveja um atraso, contacte o estabelecimento."}</p>
        <p>Os dados de contacto são utilizados para gerir a marcação.</p>
      </BookingDetails>
      {typeof hours === "number" && Number.isFinite(hours) && hours > 0 && (
        <p className="pb-1">
          {request ? "Após a confirmação, os cancelamentos" : "Cancelamentos"} com menos de {hours.toLocaleString("pt-PT")} {hours === 1 ? "hora" : "horas"} de antecedência são considerados tardios.
        </p>
      )}
      {privacyUrl && (
        <a className="inline-flex min-h-7 items-center font-medium text-foreground underline underline-offset-4" href={privacyUrl} target="_blank" rel="noopener noreferrer">
          Política de Privacidade
        </a>
      )}
    </section>
  );
}
