import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { pt } from "date-fns/locale";
import { Check, Loader2, X } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button-custom";
import { Card, CardContent } from "@/components/ui/card";
import { apiRequest } from "@/lib/queryClient";
import { APPOINTMENT_REQUEST_PUBLIC_COPY as requestCopy } from "@shared/business/copy/appointment-request.pt";
import type { PublicAppointmentRequestProposal, PublicProposalAppointment } from "@shared/appointment-requests";

function getFragmentToken() {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.hash.replace(/^#/, "")).get("token")?.trim() ?? "";
}

function formatDateTime(value: string) {
  const formatted = format(parseISO(value), "EEEE, d 'de' MMMM 'de' yyyy, 'às' HH:mm", { locale: pt });
  return `${formatted.charAt(0).toLocaleUpperCase("pt-PT")}${formatted.slice(1)}`;
}

function formatShortDateTime(value: string) {
  return format(parseISO(value), "dd/MM/yyyy, HH:mm", { locale: pt });
}

function money(cents: number) {
  return new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(cents / 100);
}

function currentAppointmentCopy(appointment: PublicProposalAppointment | null) {
  if (!appointment) return {
    title: "Estado da marcação indisponível",
    description: "Contacte o estabelecimento para saber o estado desta marcação.",
  };

  switch (appointment.status) {
    case "cancelled":
    case "late_cancelled":
      return { title: "Marcação cancelada", description: "A marcação foi cancelada e o horário deixou de estar reservado para si." };
    case "completed":
      return { title: "Marcação concluída", description: "O estabelecimento registou esta marcação como concluída." };
    case "no_show":
      return { title: "Falta registada", description: "O estabelecimento registou uma falta nesta marcação." };
    case "booked":
      if (appointment.scheduleChanged) return {
        title: "Marcação reagendada",
        description: "O horário foi alterado. Consulte abaixo a data e a hora atuais.",
      };
      if (appointment.detailsChanged) return {
        title: "Marcação atualizada",
        description: "Os serviços ou os profissionais foram atualizados. Consulte os detalhes abaixo.",
      };
      return { title: requestCopy.proposal.acceptedTitle, description: requestCopy.proposal.acceptedDescription };
  }
}

function AcceptedProposal({ appointment }: { appointment: PublicProposalAppointment | null }) {
  const copy = currentAppointmentCopy(appointment);
  const dateTime = new Intl.DateTimeFormat("pt-PT", {
    timeZone: appointment?.timeZone,
    dateStyle: "full",
    timeStyle: "short",
  });
  const clock = new Intl.DateTimeFormat("pt-PT", { timeZone: appointment?.timeZone, hour: "2-digit", minute: "2-digit" });

  return <section className="space-y-5" aria-labelledby="proposal-booking-status">
    <div className="space-y-2">
      <h1 id="proposal-booking-status" className="font-display text-2xl font-bold text-foreground">{copy.title}</h1>
      <p className="text-sm leading-relaxed text-muted-foreground">{copy.description}</p>
    </div>
    {appointment && <div className="space-y-3" data-testid="proposal-current-appointment">
      <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
        <p className="text-xs font-semibold text-muted-foreground">{appointment.status === "booked" ? "Horário atual" : "Horário da marcação"}</p>
        <time className="mt-1 block font-bold text-foreground" dateTime={appointment.startTime}>{dateTime.format(parseISO(appointment.startTime))}</time>
      </div>
      <ul className="space-y-2" aria-label="Serviços da marcação">
        {appointment.services.map((service, index) => {
          const inParallel = appointment.services.some((other, otherIndex) => otherIndex !== index
            && other.executionStage === service.executionStage);
          return <li key={index} className="rounded-xl border border-border bg-background px-3 py-2.5 text-sm">
            <p className="font-semibold text-foreground">{service.name}</p>
            <p className="break-words text-muted-foreground">{service.professionalName} · {service.durationMinutes} min
              {appointment.services.length > 1 && <> · <time dateTime={service.startTime}>{clock.format(parseISO(service.startTime))}</time></>}
              {inParallel && " · em simultâneo"}
            </p>
          </li>;
        })}
      </ul>
    </div>}
    <Button asChild variant="outline"><Link href="/">{requestCopy.success.backHome}</Link></Button>
  </section>;
}

export default function AppointmentRequestProposal() {
  const [token, setToken] = useState(getFragmentToken);
  useEffect(() => {
    const refreshToken = () => setToken(getFragmentToken());
    window.addEventListener("hashchange", refreshToken);
    return () => window.removeEventListener("hashchange", refreshToken);
  }, []);
  return <ProposalLink key={token} token={token} />;
}

function ProposalLink({ token }: { token: string }) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const { data, isFetching, isError, refetch } = useQuery<PublicAppointmentRequestProposal>({
    queryKey: ["appointment-request-proposal", token],
    enabled: token.length >= 32,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    queryFn: async ({ signal }) => {
      const response = await apiRequest("POST", "/api/appointment-request-proposals/inspect", { token }, { signal });
      return response.json();
    },
  });
  const total = data && data.status !== "accepted" ? data.services.reduce((sum, service) => sum + service.priceCents, 0) : 0;
  const active = data?.status === "active" && data.canRespond;
  const inactiveMessage = data?.status === "expired"
    ? "Esta proposta expirou. Não foi criada qualquer marcação por esta proposta."
    : data?.status === "unavailable"
      ? "Este horário deixou de estar disponível. Não foi criada qualquer marcação por esta proposta."
      : data?.status === "replaced"
        ? "Esta proposta foi substituída por outra e já não pode ser utilizada."
        : data?.status === "rejected"
          ? "Esta proposta foi recusada. A sua resposta ficou registada."
          : requestCopy.proposal.inactive;
  const respond = async (next: "accept" | "reject") => {
    if (!active || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await apiRequest("POST", "/api/appointment-request-proposals/respond", { token, decision: next });
    } catch (caught) {
      const candidate = caught as { code?: string };
      if (candidate.code === "APPOINTMENT_REQUEST_TIME_UNAVAILABLE") {
        setError("O horário deixou de estar disponível. Não foi criada qualquer marcação; a equipa irá analisar outra opção.");
      } else if (candidate.code === "APPOINTMENT_REQUEST_PROPOSAL_EXPIRED") {
        setError("A proposta expirou e já não pode ser aceite. Não foi criada qualquer marcação.");
      } else if (candidate.code === "APPOINTMENT_REQUEST_PROPOSAL_STALE") {
        setError("Esta proposta foi substituída ou já recebeu uma resposta e não pode voltar a ser utilizada.");
      } else {
        setError(requestCopy.proposal.responseError);
      }
    } finally {
      await refetch();
      setSubmitting(false);
    }
  };
  return <main className="booking-shell flex min-h-screen items-center justify-center bg-background p-4 text-foreground sm:p-6">
    <Card className="w-full max-w-xl border-border bg-card shadow-xl shadow-primary/10">
      <CardContent className="space-y-5 p-5 sm:p-8">
        {isFetching ? <div className="flex min-h-52 flex-col items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-8 w-8 animate-spin text-primary" /> A carregar a proposta...
        </div>
          : !token || isError || !data ? <div className="space-y-4 text-center">
            <h1 className="font-display text-2xl font-bold text-foreground">{requestCopy.proposal.unavailableTitle}</h1>
            <p className="text-sm leading-relaxed text-muted-foreground">{requestCopy.proposal.unavailableDescription}</p>
            <Button asChild variant="outline"><Link href="/">{requestCopy.success.backHome}</Link></Button>
          </div>
          : data.status === "accepted" ? <AcceptedProposal appointment={data.appointment} />
          : <>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">{requestCopy.proposal.eyebrow}</p>
              <h1 className="mt-2 font-display text-2xl font-bold text-foreground sm:text-3xl">{requestCopy.proposal.title}</h1>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{requestCopy.proposal.description}</p>
            </div>
            <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
              <p className="text-lg font-bold capitalize text-foreground">{formatDateTime(data.proposedStartTime)}</p>
              <p className="mt-1 text-xs text-muted-foreground">{requestCopy.proposal.validUntil} {formatShortDateTime(data.expiresAt)}</p>
            </div>
            <div className="space-y-3">
              <h2 className="font-semibold text-foreground">{data.services.length === 1 ? "Serviço" : "Serviços"}</h2>
              {data.services.map((service, index) => <div key={service.position} className="flex justify-between gap-3 rounded-xl border border-border bg-background px-3 py-2.5 text-sm">
                <span className="text-foreground">{service.position + 1}. {service.name}<small className="mt-0.5 block text-muted-foreground">{service.durationMinutes} min{index > 0 && service.executionStage === data.services[index - 1].executionStage ? " · em simultâneo" : ""}</small></span>
                <strong className="shrink-0 text-foreground">{money(service.priceCents)}</strong>
              </div>)}
              <div className="flex justify-between border-t border-border pt-3 font-bold text-foreground">
                <span>Total</span><span className="text-primary">{money(total)}</span>
              </div>
            </div>
            {active && <p className="rounded-xl bg-secondary/60 px-4 py-3 text-sm leading-relaxed text-secondary-foreground">
              {requestCopy.proposal.availabilityNotice}
            </p>}
            {!active && <p className="rounded-xl border border-amber-600/30 bg-amber-50 p-3 text-sm font-medium text-amber-900" role="status">{inactiveMessage}</p>}
            {error && <p className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</p>}
            <div className="grid gap-2 sm:grid-cols-2">
              <Button variant="outline" disabled={!active || submitting} onClick={() => respond("reject")}>
                <X className="mr-2 h-4 w-4" />{requestCopy.proposal.reject}
              </Button>
              <Button disabled={!active || submitting} onClick={() => respond("accept")}>
                {submitting ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />{requestCopy.proposal.submitting}</> : <><Check className="mr-2 h-4 w-4" />{requestCopy.proposal.accept}</>}
              </Button>
            </div>
          </>}
      </CardContent>
    </Card>
  </main>;
}
