import { ScheduleField } from "@/components/ui/schedule-field";
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { pt } from "date-fns/locale";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Clock,
  Link2,
  Loader2,
  Mail,
  MessageSquare,
  Send,
  X,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button-custom";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AppointmentServiceSchedule } from "@/components/AppointmentServiceSchedule";
import { AppointmentReceiptLink } from "@/components/admin/AppointmentReceiptLink";
import { SeparatedServiceTimes, selectedSeparatedServiceStarts } from "@/components/SeparatedServiceTimes";
import { summarizeAppointmentServices, type AppointmentServiceScheduleEntry } from "@shared/appointment-service-schedule";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { locationHeaders } from "@/lib/location-context";
import { dateKeyInTimeZone } from "@/lib/availability";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { RequestNotificationSettingsDialog } from "@/components/admin/RequestNotificationSettingsDialog";
import type { AppointmentRequestAgreedTimeInput } from "@shared/appointment-requests";

type RequestStatus = "pending" | "proposed" | "approved" | "refused" | "withdrawn" | "expired";
type RequestAction = "refuse" | "propose" | "confirm-agreed";
type AppointmentRequest = {
  id: number;
  locationId: number;
  status: RequestStatus;
  revision: number;
  customerName: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  requestedStartTime: string;
  reference?: string;
  latestProposalStatus?: string;
  finalStartTime?: string;
  finalProfessionals?: string | null;
  finalEndTime?: string | null;
  finalPriceCents?: number | null;
  holdExpiresAt?: string | null;
  separatedSchedule?: boolean;
  partialOverlap?: boolean;
  appointmentId?: number | null;
  refusalReason?: string | null;
  createdAt: string;
  segments: Array<{
    position: number;
    executionStage: number;
    serviceId: number;
    barberId: number;
    barberName?: string | null;
    startTime: string;
    durationMinutes: number;
    serviceNameSnapshot: string;
    servicePriceCentsSnapshot: number;
  }>;
  activeProposal?: {
    id: number;
    proposedStartTime: string;
    expiresAt: string;
    status: string;
    services?: AppointmentServiceScheduleEntry[];
    barberIds?: number[];
    communication: {
      emailStatus: "disabled" | "missing" | "pending" | "sending" | "retry" | "sent" | "failed";
      canResendEmail?: boolean;
      emailSentAt?: string | null;
    };
  } | null;
  confirmedAppointment?: {
    id: number;
    startTime: string;
    durationMinutes: number;
    status: string;
    segments: Array<{
      position: number;
      executionStage: number;
      serviceName: string;
      professionalName: string;
      startTime: string;
      durationMinutes: number;
      priceCents: number;
    }>;
  } | null;
  clientCommunications?: Array<{
    id: number;
    communicationType: "request_received" | "request_refused" | "proposal_expired";
    emailStatus: "disabled" | "missing" | "pending" | "sending" | "retry" | "sent" | "failed" | "skipped";
    emailSentAt?: string | null;
    createdAt: string;
  }>;
  history?: Array<{
    id: number;
    event_type: string;
    actor_type: string;
    actor_name?: string | null;
    from_status?: string | null;
    to_status?: string | null;
    reason?: string | null;
    metadata?: { approvalMode?: string } | null;
    created_at: string;
  }>;
};

type ProposalAvailability = {
  date: string;
  timeZone: string;
  starts: string[];
  separatedEligible?: boolean;
  segmentStarts?: string[][];
  partialOverlap?: boolean;
  durationMinutes: number;
  totalPriceCents: number;
  segments: Array<{
    position: number;
    executionStage: number;
    serviceId: number;
    barberId: number;
    barberName?: string | null;
    startOffsetMinutes: number;
    durationMinutes: number;
    serviceName: string;
    priceCents: number;
  }>;
};

type AgreedProfessional = { serviceId: number; id: number; name: string };

const statusLabels: Record<RequestStatus, string> = {
  pending: "Pendente",
  proposed: "Proposta registada",
  approved: "Aprovado",
  refused: "Recusado",
  withdrawn: "Desistência",
  expired: "Expirado",
};

const statusDescriptions: Record<RequestStatus, string> = {
  pending: "Pedido recebido — aguarda aprovação do estabelecimento.",
  proposed: "Foi registada uma proposta de alteração. Consulte abaixo o estado da comunicação à cliente.",
  approved: "Pedido aprovado — marcação confirmada.",
  refused: "Pedido recusado pelo estabelecimento.",
  withdrawn: "A cliente desistiu do pedido.",
  expired: "O prazo da reserva temporária terminou. O horário está disponível quando elegível.",
};

const proposalEmailCopy: Record<NonNullable<AppointmentRequest["activeProposal"]>["communication"]["emailStatus"], {
  label: string;
  description: string;
  tone: string;
}> = {
  disabled: {
    label: "Email desativado",
    description: "A proposta ficou registada, mas o envio de emails está desativado neste ambiente.",
    tone: "border-gray-400/25 bg-gray-400/10 text-gray-200",
  },
  missing: {
    label: "Sem email",
    description: "A cliente não indicou um email. Copie a ligação segura e partilhe-a por um canal autorizado.",
    tone: "border-amber-400/25 bg-amber-400/10 text-amber-100",
  },
  pending: {
    label: "Email pendente",
    description: "A comunicação está em fila para envio.",
    tone: "border-sky-400/25 bg-sky-400/10 text-sky-100",
  },
  sending: {
    label: "Email em processamento",
    description: "O envio está a ser processado.",
    tone: "border-sky-400/25 bg-sky-400/10 text-sky-100",
  },
  retry: {
    label: "Nova tentativa agendada",
    description: "A tentativa anterior falhou e será repetida automaticamente.",
    tone: "border-amber-400/25 bg-amber-400/10 text-amber-100",
  },
  sent: {
    label: "Email aceite pelo fornecedor",
    description: "O fornecedor aceitou o envio. A entrega e a leitura não estão confirmadas.",
    tone: "border-emerald-400/25 bg-emerald-400/10 text-emerald-100",
  },
  failed: {
    label: "Falha no envio",
    description: "Não foi possível enviar o email. A ligação segura continua disponível para partilha manual.",
    tone: "border-red-400/25 bg-red-400/10 text-red-100",
  },
};

const historyEventCopy: Record<string, {
  title: string;
  action: string;
  icon: typeof Clock;
  tone: string;
}> = {
  request_created: {
    title: "Pedido recebido",
    action: "Enviado",
    icon: Send,
    tone: "border-sky-400/25 bg-sky-400/10 text-sky-200",
  },
  request_approved: {
    title: "Marcação aprovada",
    action: "Aprovada",
    icon: CheckCircle2,
    tone: "border-emerald-400/25 bg-emerald-400/10 text-emerald-200",
  },
  agreed_time_confirmed: {
    title: "Horário acordado confirmado",
    action: "Confirmado",
    icon: CheckCircle2,
    tone: "border-emerald-400/25 bg-emerald-400/10 text-emerald-200",
  },
  proposal_closed_by_agreement: {
    title: "Proposta encerrada pela confirmação do horário acordado",
    action: "Encerrada",
    icon: MessageSquare,
    tone: "border-violet-400/25 bg-violet-400/10 text-violet-200",
  },
  request_refused: {
    title: "Pedido recusado",
    action: "Recusado",
    icon: XCircle,
    tone: "border-red-400/25 bg-red-400/10 text-red-200",
  },
  request_withdrawn: { title:"Cliente desistiu do pedido",action:"Desistência",icon:XCircle,tone:"border-red-400/25 bg-red-400/10 text-red-200" },
  request_expired: { title:"Reserva temporária expirada",action:"Expirado",icon:AlertTriangle,tone:"border-amber-400/25 bg-amber-400/10 text-amber-200" },
  approval_conflict: {
    title: "Conflito de disponibilidade",
    action: "Registado",
    icon: AlertTriangle,
    tone: "border-amber-400/25 bg-amber-400/10 text-amber-200",
  },
  proposal_created: {
    title: "Novo horário proposto",
    action: "Proposto",
    icon: MessageSquare,
    tone: "border-violet-400/25 bg-violet-400/10 text-violet-200",
  },
  proposal_replaced: {
    title: "Proposta substituída",
    action: "Substituída",
    icon: MessageSquare,
    tone: "border-violet-400/25 bg-violet-400/10 text-violet-200",
  },
  proposal_accepted: {
    title: "Proposta aceite e marcação confirmada",
    action: "Aceite",
    icon: CheckCircle2,
    tone: "border-emerald-400/25 bg-emerald-400/10 text-emerald-200",
  },
  proposal_rejected: {
    title: "Proposta recusada",
    action: "Recusada",
    icon: XCircle,
    tone: "border-red-400/25 bg-red-400/10 text-red-200",
  },
  proposal_expired: {
    title: "Proposta expirada",
    action: "Registada",
    icon: Clock,
    tone: "border-gray-400/25 bg-gray-400/10 text-gray-200",
  },
  proposal_unavailable: {
    title: "Horário proposto indisponível",
    action: "Registado",
    icon: AlertTriangle,
    tone: "border-amber-400/25 bg-amber-400/10 text-amber-200",
  },
};

function dateTimeInTimeZone(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("pt-PT", {
    timeZone,
    dateStyle: "long",
    timeStyle: "short",
  }).format(new Date(value));
}

function timeInTimeZone(value: string | Date, timeZone: string) {
  return new Intl.DateTimeFormat("pt-PT", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function historyDateTime(value: string) {
  return format(parseISO(value), "d 'de' MMMM 'de' yyyy, 'às' HH:mm", { locale: pt });
}

function historyActor(action: string, event: NonNullable<AppointmentRequest["history"]>[number]) {
  if (event.actor_name?.trim()) return `${action} por ${event.actor_name.trim()}`;
  if (event.actor_type === "client") return `${action} pelo cliente`;
  if (event.actor_type === "admin") return `${action} pelo administrador`;
  if (event.actor_type === "professional") return `${action} pelo profissional`;
  if (event.actor_type === "system") return `${action} automaticamente pelo sistema`;
  return "Responsável não registado";
}

async function requestJson(url: string, locationId: number) {
  const response = await apiFetch(url, { headers: locationHeaders(locationId), cache: "no-store" });
  if (!response.ok) throw new Error("Não foi possível carregar os pedidos.");
  return response.json();
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error("O navegador não permitiu copiar automaticamente.");
}

export function AppointmentRequestsManager({
  locationId,
  timeZone,
  openRequestId = null,
  onOpenRequestHandled,
  canManageNotificationSettings = false,
  readOnly = false,
}: {
  locationId: number;
  timeZone: string;
  openRequestId?: number | null;
  onOpenRequestHandled?: () => void;
  canManageNotificationSettings?: boolean;
  readOnly?: boolean;
}) {
  const [status, setStatus] = useState<RequestStatus | "all">("pending");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [action, setAction] = useState<RequestAction | null>(null);
  const [reason, setReason] = useState("");
  const [proposalDate, setProposalDate] = useState("");
  const [proposalTime, setProposalTime] = useState("");
  const [separateServices, setSeparateServices] = useState(false);
  const [segmentStarts, setSegmentStarts] = useState<string[]>([]);
  const [agreementRevision, setAgreementRevision] = useState(0);
  const [barberIds, setBarberIds] = useState<number[]>([]);
  const [decisionError, setDecisionError] = useState("");
  const { toast } = useToast();
  useEffect(() => {
    if (!openRequestId) return;
    setStatus("all");
    setSelectedId(openRequestId);
    onOpenRequestHandled?.();
  }, [onOpenRequestHandled, openRequestId]);
  const listUrl = `/api/admin/appointment-requests${status === "all" ? "" : `?status=${status}`}`;
  const { data: requests = [], isLoading, isError } = useQuery<AppointmentRequest[]>({
    queryKey: ["admin-appointment-requests", locationId, status],
    queryFn: () => requestJson(listUrl, locationId),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: 15_000,
  });
  const visibleRequests = requests.filter(request => {
    const query = search.trim().toLocaleLowerCase("pt-PT");
    return !query || [request.customerName, request.customerPhone, request.customerEmail, request.finalProfessionals, request.reference, String(request.id),
      ...request.segments.flatMap(segment => [segment.serviceNameSnapshot, segment.barberName])]
      .some(value => value?.toLocaleLowerCase("pt-PT").includes(query));
  });
  const { data: detail, isLoading: loadingDetail } = useQuery<AppointmentRequest>({
    queryKey: ["admin-appointment-request", locationId, selectedId],
    queryFn: () => requestJson(`/api/admin/appointment-requests/${selectedId}`, locationId),
    enabled: selectedId !== null,
    staleTime: 10_000,
    refetchInterval: selectedId !== null ? 10_000 : false,
    refetchOnWindowFocus: true,
  });
  const isAgreement = action === "confirm-agreed";
  const isScheduling = action === "propose" || isAgreement;
  const isPartial = Boolean(detail?.partialOverlap);
  const isSeparated = !isPartial && Boolean(detail?.separatedSchedule || separateServices);
  const individualStarts = isSeparated || isPartial;
  const isChangingProfessionals = isAgreement || individualStarts;
  const professionals = useQuery<AgreedProfessional[]>({
    queryKey: ["admin-appointment-request-agreed-professionals", locationId, selectedId],
    enabled: !readOnly && isScheduling && isChangingProfessionals && selectedId !== null,
    queryFn: () => requestJson(`/api/admin/appointment-requests/${selectedId}/agreed-professionals`, locationId),
  });
  const hasProfessionalSelection = Boolean(detail?.segments.length
    && detail.segments.every((segment, index) => professionals.data?.some(
      (candidate) => candidate.serviceId === segment.serviceId && candidate.id === barberIds[index],
    )));
  const proposalAvailability = useQuery<ProposalAvailability>({
    queryKey: ["admin-appointment-request-proposal-availability", locationId, selectedId,
      isAgreement ? agreementRevision : detail?.revision, proposalDate, isSeparated, isChangingProfessionals ? barberIds : null],
    enabled: !readOnly && isScheduling && selectedId !== null && Boolean(proposalDate)
      && (!isChangingProfessionals || hasProfessionalSelection),
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const response = await apiRequest(
        "POST",
        `/api/admin/appointment-requests/${selectedId}/proposal-availability`,
        { date: proposalDate, ...(isSeparated ? { separated: true } : {}), ...(isChangingProfessionals ? { barberIds } : {}) },
        { headers: locationHeaders(locationId) },
      );
      return response.json();
    },
  });
  const selectedSegments = selectedSeparatedServiceStarts(proposalAvailability.data, segmentStarts);
  const selectedProposalStart = individualStarts ? selectedSegments?.[0] ?? null : proposalAvailability.data?.starts.includes(proposalTime)
    ? proposalTime
    : null;

  useEffect(() => {
    if (proposalTime && !proposalAvailability.data?.starts.includes(proposalTime)) {
      setProposalTime("");
    }
  }, [proposalAvailability.data?.starts, proposalTime]);

  const openScheduleDialog = (kind: "propose" | "confirm-agreed") => {
    if (readOnly || !detail) return;
    const today = dateKeyInTimeZone(new Date(), timeZone);
    const reference = detail.activeProposal?.proposedStartTime ?? detail.requestedStartTime;
    const requestedDate = reference ? dateKeyInTimeZone(new Date(reference), timeZone) : today;
    setProposalDate(requestedDate >= today ? requestedDate : today);
    setProposalTime("");
    setSegmentStarts([]);
    setSeparateServices(summarizeAppointmentServices(detail.activeProposal?.services ?? []).gaps.length > 0);
    setAgreementRevision(detail.revision);
    setBarberIds(detail.activeProposal?.barberIds ?? detail.segments.map((segment) => segment.barberId));
    setDecisionError("");
    setAction(kind);
  };

  const mutation = useMutation({
    mutationFn: async (kind: "approve" | RequestAction) => {
      if (readOnly) throw new Error("O modo de consulta não permite alterar pedidos.");
      if (!selectedId) throw new Error("Pedido inválido.");
      let body: unknown = {};
      setDecisionError("");
      if (kind === "refuse") body = { reason: reason.trim() || null };
      if (kind === "confirm-agreed") {
        if (!selectedProposalStart || !hasProfessionalSelection) {
          throw new Error("Escolha os profissionais e um dos horários disponíveis.");
        }
        body = {
          revision: agreementRevision,
          startTime: new Date(selectedProposalStart).toISOString(),
          barberIds,
          ...(selectedSegments ? { segmentStarts: selectedSegments } : {}),
        } satisfies Omit<AppointmentRequestAgreedTimeInput, "startTime" | "segmentStarts"> & { startTime: string; segmentStarts?: string[] };
      }
      if (kind === "propose") {
        if (!proposalDate || !selectedProposalStart) throw new Error("Escolha a data e os horários da proposta.");
        const startTime = new Date(selectedProposalStart);
        body = {
          startTime: startTime.toISOString(),
          expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1_000).toISOString(),
          commandKey: crypto.randomUUID(),
          ...(selectedSegments ? { segmentStarts: selectedSegments, barberIds } : {}),
        };
      }
      const response = await apiRequest("POST", `/api/admin/appointment-requests/${selectedId}/${kind}`, body, {
        headers: locationHeaders(locationId),
      });
      return response.json();
    },
    onSuccess: async (_result, kind) => {
      await queryClient.invalidateQueries({ queryKey: ["admin-request-notifications", locationId] });
      await queryClient.invalidateQueries({ queryKey: ["admin-request-reservations", locationId] });
      await queryClient.invalidateQueries({ queryKey: ["admin-appointment-requests", locationId] });
      await queryClient.invalidateQueries({ queryKey: ["admin-appointment-request", locationId, selectedId] });
      if (kind === "approve" || kind === "confirm-agreed") {
        await queryClient.invalidateQueries({
          predicate: (query) => {
            const root = query.queryKey[0];
            return typeof root === "string"
              && (root.includes("appointment") || root.includes("availability"));
          },
        });
      }
      toast({
        title: kind === "confirm-agreed" ? "Horário acordado confirmado"
          : kind === "approve" ? "Pedido aprovado" : kind === "refuse" ? "Pedido recusado" : "Proposta registada",
        description: kind === "approve" || kind === "confirm-agreed"
          ? "A marcação foi criada e a disponibilidade voltou a ser validada."
          : kind === "propose"
            ? "O novo horário ficou registado. Consulte o estado da comunicação no detalhe do pedido."
            : "A decisão ficou registada no histórico.",
      });
      setAction(null);
      setReason("");
      setProposalDate("");
      setProposalTime("");
      setSegmentStarts([]);
    },
    onError: (error: Error & { code?: string }, kind) => {
      if (error.code === "APPOINTMENT_REQUEST_TIME_UNAVAILABLE") {
        setProposalTime("");
        setSegmentStarts([]);
        void proposalAvailability.refetch();
      }
      if (kind === "confirm-agreed") {
        setDecisionError(error instanceof TypeError
          ? "Não foi possível receber a resposta. Pode voltar a confirmar a mesma seleção ou consultar o pedido."
          : error.message);
        if (error.code === "APPOINTMENT_REQUEST_REVISION_STALE" || error.code === "APPOINTMENT_REQUEST_TRANSITION_INVALID") {
          setProposalTime("");
          void queryClient.invalidateQueries({ queryKey: ["admin-appointment-request", locationId, selectedId] });
          void queryClient.invalidateQueries({ queryKey: ["admin-appointment-requests", locationId] });
        }
      }
      toast({
        title: error.code === "APPOINTMENT_REQUEST_TIME_UNAVAILABLE" ? "Horário indisponível" : "Não foi possível concluir",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const copyProposalLink = useMutation({
    mutationFn: async () => {
      if (!selectedId) throw new Error("Pedido inválido.");
      const response = await apiRequest(
        "POST",
        `/api/admin/appointment-requests/${selectedId}/proposal-link`,
        {},
        { headers: locationHeaders(locationId) },
      );
      const result = await response.json() as { url: string };
      await copyText(result.url);
      return result;
    },
    onSuccess: () => toast({
      title: "Ligação copiada",
      description: "A ligação segura da proposta foi copiada. Partilhe-a apenas com a cliente deste pedido.",
    }),
    onError: (error: Error) => toast({
      title: "Não foi possível copiar",
      description: error.message,
      variant: "destructive",
    }),
  });

  const resendProposalEmail = useMutation({
    mutationFn: async () => {
      if (!selectedId) throw new Error("Pedido inválido.");
      const response = await apiRequest(
        "POST",
        `/api/admin/appointment-requests/${selectedId}/proposal-email/resend`,
        {},
        { headers: locationHeaders(locationId) },
      );
      return response.json();
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin-appointment-request", locationId, selectedId] });
      toast({ title: "Reenvio agendado", description: "O email ficou em fila para uma nova tentativa." });
    },
    onError: (error: Error) => toast({
      title: "Não foi possível reenviar",
      description: error.message,
      variant: "destructive",
    }),
  });

  return <div className="space-y-3" data-testid="appointment-requests-manager">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h2 className="text-lg font-bold text-white sm:text-xl">Pedidos de marcação</h2>
      {canManageNotificationSettings && <RequestNotificationSettingsDialog locationId={locationId} />}
    </div>
    <div role="group" aria-label="Filtrar pedidos por estado" className="flex flex-wrap items-center gap-2">
        {(["pending", "proposed", "approved", "refused", "withdrawn", "expired", "all"] as const).map((value) => <Button
          key={value}
          size="sm"
          variant="outline"
          className={cn("transition-none hover:bg-muted hover:text-foreground",
            status === value && "border-primary font-semibold text-primary shadow-[inset_0_-2px_0_currentColor] hover:text-primary")}
          aria-pressed={status === value}
          onClick={() => setStatus(value)}
        >{status === value && <Check className="mr-1.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" data-testid="selected-request-filter-mark" />}
          {value === "all" ? "Todos" : statusLabels[value]}</Button>)}
    </div>
    <Input aria-label="Pesquisar pedidos" value={search} onChange={event => setSearch(event.target.value)} placeholder="Pesquisar cliente, contacto, serviço ou referência" className="bg-background" />
    {isLoading ? <div role="status" aria-label="A carregar pedidos" className="flex min-h-44 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-primary" /></div>
      : isError ? <p className="rounded-xl border border-red-500/20 bg-red-500/10 p-4 text-red-200">Não foi possível carregar os pedidos.</p>
      : visibleRequests.length === 0 ? <p className="rounded-xl border border-dashed border-white/10 p-5 text-center text-gray-400">Não existem pedidos neste estado.</p>
      : <div className="overflow-hidden rounded-xl border border-white/10 bg-card">
        <Table role="table" aria-label="Pedidos de marcação" className="block md:table">
          <TableHeader role="rowgroup" className="max-md:sr-only">
            <TableRow role="row" className="border-white/10 bg-background/40">
              <TableHead role="columnheader" scope="col" className="h-10 px-3">Cliente</TableHead>
              <TableHead role="columnheader" scope="col" className="h-10 px-3">Serviços</TableHead>
              <TableHead role="columnheader" scope="col" className="h-10 px-3">Horário pedido</TableHead>
              <TableHead role="columnheader" scope="col" className="h-10 px-3">Estado</TableHead>
              <TableHead role="columnheader" scope="col" className="h-10 px-3 text-right">Ações</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody role="rowgroup" className="block md:table-row-group">
            {visibleRequests.map((request) => <TableRow key={request.id} role="row"
              className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 border-white/10 p-3 md:table-row md:p-0">
              <TableCell role="cell" className="col-start-1 row-start-1 break-words p-0 font-semibold md:px-3 md:py-2">
                {request.customerName}
                <p className="break-all text-xs font-normal text-muted-foreground">{request.customerPhone || request.customerEmail || "Sem contacto"}</p>
                <p className="text-xs font-normal text-muted-foreground">Referência {request.reference || `#${request.id}`}</p>
              </TableCell>
              <TableCell role="cell" className="col-start-1 row-start-2 break-words p-0 text-gray-300 md:px-3 md:py-2">
                <span className="line-clamp-2">{request.segments.map((segment) => segment.serviceNameSnapshot).join(" + ")}</span>
                <p className="text-xs text-muted-foreground">{request.finalProfessionals || Array.from(new Set(request.segments.map(segment => segment.barberName).filter(Boolean))).join(" · ") || "Profissional a confirmar"}</p>
                <p className="text-xs font-medium">{new Intl.NumberFormat("pt-PT", {style:"currency", currency:"EUR"}).format((request.finalPriceCents ?? request.segments.reduce((sum, segment) => sum + segment.servicePriceCentsSnapshot, 0))/100)}</p>
              </TableCell>
              <TableCell role="cell" className="col-start-1 row-start-3 p-0 text-xs text-gray-300 md:px-3 md:py-2 md:text-sm">
                <time dateTime={request.finalStartTime ?? request.requestedStartTime}>{dateTimeInTimeZone(request.finalStartTime ?? request.requestedStartTime, timeZone)}</time>
                {request.holdExpiresAt && ["pending","proposed"].includes(request.status) && <p className="text-xs text-muted-foreground">Reservado até {dateTimeInTimeZone(request.holdExpiresAt,timeZone)}</p>}
                {request.finalEndTime && <p className="text-xs text-muted-foreground">Fim {dateTimeInTimeZone(request.finalEndTime, timeZone)}</p>}
                {request.finalStartTime && <p className="text-xs text-muted-foreground">Horário confirmado</p>}
              </TableCell>
              <TableCell role="cell" className="col-start-2 row-start-1 p-0 text-right md:px-3 md:py-2 md:text-left">
                <span className={cn("inline-block max-w-28 rounded-full border px-2 py-0.5 text-center text-xs font-medium md:max-w-none",
                  request.status === "expired" || (request.status === "pending" && request.latestProposalStatus === "expired") ? "border-amber-400/40 text-amber-200" : request.status === "approved" ? "border-emerald-400/30 text-emerald-300" : request.status === "refused" ? "border-red-400/30 text-red-300" : "border-primary/30 text-primary")}>
                  {request.status === "pending" && request.latestProposalStatus === "expired" ? "Pedido pendente · proposta expirada" : statusLabels[request.status]}
                </span>
              </TableCell>
              <TableCell role="cell" className="col-start-2 row-span-2 row-start-2 self-end p-0 text-right md:px-3 md:py-2">
                <Button size="sm" variant={!readOnly && (request.status === "pending" || request.status === "proposed") ? "default" : "outline"} className="min-h-11 whitespace-nowrap" onClick={() => setSelectedId(request.id)}>
                  {!readOnly && (request.status === "pending" || request.status === "proposed") ? "Ver e decidir" : "Ver detalhe"}
                </Button>
              </TableCell>
            </TableRow>)}
          </TableBody>
        </Table>
      </div>}

    <Dialog open={selectedId !== null} onOpenChange={(open) => { if (!open && !mutation.isPending) setSelectedId(null); }}>
      <DialogContent mobileViewportAware className="flex max-w-2xl flex-col gap-0 overflow-hidden border-white/10 bg-card p-0 text-white sm:p-0">
        <DialogHeader className="shrink-0 border-b border-white/10 px-4 py-3 pr-10 text-left sm:px-6 sm:pr-10">
          <DialogTitle>Pedido de marcação{detail && <span className="mt-1 block break-words text-xs font-normal text-muted-foreground">Referência {detail.reference || `#${detail.id}`}</span>}</DialogTitle>
          <DialogDescription className="text-gray-400">
            {detail ? statusDescriptions[detail.status] : "A carregar o pedido de marcação…"}
          </DialogDescription>
        </DialogHeader>
        <div data-dialog-scroll-area className="min-h-0 min-w-0 flex-auto space-y-4 overflow-y-auto overscroll-contain px-4 py-3 sm:px-6">
          {loadingDetail || !detail ? <Loader2 className="mx-auto my-12 h-7 w-7 animate-spin text-primary" /> : <>
          <div className="grid gap-3 rounded-xl border border-white/10 bg-background/40 p-3 text-sm sm:grid-cols-2">
            <div className="min-w-0 break-words">
              <p className="text-xs text-gray-400">Cliente</p>
              <p className="font-semibold">{detail.customerName}</p>
              {detail.customerPhone && <p>{detail.customerPhone}</p>}
              {detail.customerEmail && <p>{detail.customerEmail}</p>}
              <p className="mt-1 text-xs text-gray-400">Recebido {dateTimeInTimeZone(detail.createdAt, timeZone)}</p>
            </div>
            <div>
              <p className="text-xs text-gray-400">{detail.confirmedAppointment ? "Horário atual da marcação" : "Horário pedido"}</p>
              <p className="font-semibold">{dateTimeInTimeZone(detail.confirmedAppointment?.startTime ?? detail.requestedStartTime, timeZone)}</p>
              <p className="mt-1 text-xs text-gray-400">Estado</p>
              <p>{detail.status === "pending" && detail.latestProposalStatus === "expired" ? "Pedido pendente · proposta expirada" : statusLabels[detail.status]}</p>
            </div>
          </div>
          {!readOnly && detail.status !== "approved" && (
            <AppointmentReceiptLink key={detail.id} kind="appointment-requests" id={detail.id} locationId={locationId} />
          )}
          {!detail.confirmedAppointment && <section aria-labelledby="requested-services-heading" className="space-y-2"><h3 id="requested-services-heading" className="font-semibold">Serviços e horários pedidos</h3>
            <AppointmentServiceSchedule timeZone={timeZone} services={detail.segments.map((segment) => ({
              ...segment, name: segment.serviceNameSnapshot, professionalName: segment.barberName,
              priceCents: segment.servicePriceCentsSnapshot,
            }))} />
          </section>}
          {detail.confirmedAppointment && <section className="space-y-3 rounded-xl border border-emerald-400/25 bg-emerald-400/5 p-4" data-testid="confirmed-appointment-summary">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" aria-hidden="true" />
              <div>
                <h3 className="font-semibold text-emerald-200">Marcação efetivamente confirmada</h3>
                <p className="mt-1 text-sm text-white">{dateTimeInTimeZone(detail.confirmedAppointment.startTime, timeZone)}</p>
              </div>
            </div>
            {detail.requestedStartTime !== detail.confirmedAppointment.startTime && <div className="grid gap-2 text-xs sm:grid-cols-2">
              <div className="rounded-lg bg-background/35 p-3"><span className="text-gray-400">Horário pedido</span><strong className="mt-1 block text-white">{dateTimeInTimeZone(detail.requestedStartTime, timeZone)}</strong></div>
              <div className="rounded-lg bg-background/35 p-3"><span className="text-gray-400">Horário confirmado</span><strong className="mt-1 block text-emerald-200">{dateTimeInTimeZone(detail.confirmedAppointment.startTime, timeZone)}</strong></div>
            </div>}
            <AppointmentServiceSchedule timeZone={timeZone}
              services={detail.confirmedAppointment.segments.map((segment) => ({ ...segment, name: segment.serviceName }))} />
          </section>}
          {detail.confirmedAppointment && <details className="rounded-xl border border-border p-3">
            <summary className="cursor-pointer text-sm font-medium">Serviços e horários pedidos originalmente</summary>
            <AppointmentServiceSchedule timeZone={timeZone} services={detail.segments.map((segment) => ({
              ...segment, name: segment.serviceNameSnapshot, professionalName: segment.barberName,
              priceCents: segment.servicePriceCentsSnapshot,
            }))} />
          </details>}
          {detail.activeProposal && (() => {
            const { emailStatus, canResendEmail } = detail.activeProposal.communication;
            const email = emailStatus === "disabled" && canResendEmail ? {
              ...proposalEmailCopy.disabled,
              label: "Email não enviado",
              description: "O envio estava desativado quando a proposta foi registada.",
            } : proposalEmailCopy[emailStatus];
            return <section className="space-y-4 rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm" aria-labelledby="active-proposal-heading">
              <div>
                <h3 id="active-proposal-heading" className="font-semibold">Proposta ativa</h3>
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg bg-background/40 p-3">
                    <p className="text-xs text-gray-400">Horário originalmente pedido</p>
                    <p className="mt-1 font-medium">{dateTimeInTimeZone(detail.requestedStartTime, timeZone)}</p>
                  </div>
                  <div className="rounded-lg border border-primary/20 bg-background/40 p-3">
                    <p className="text-xs text-gray-400">Novo horário proposto</p>
                    <p className="mt-1 font-semibold text-primary">{dateTimeInTimeZone(detail.activeProposal.proposedStartTime, timeZone)}</p>
                  </div>
                </div>
                <p className="mt-2 text-xs text-gray-400">Disponível até {dateTimeInTimeZone(detail.activeProposal.expiresAt, timeZone)}.</p>
              </div>
              {!!detail.activeProposal.services?.length &&
                <AppointmentServiceSchedule services={detail.activeProposal.services} timeZone={timeZone} />}
              <div className={cn("rounded-lg border p-3", email.tone)} data-testid="proposal-email-status">
                <div className="flex items-start gap-2">
                  <Mail className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <strong className="block">{email.label}</strong>
                    <p className="mt-1 text-xs opacity-90">{email.description}</p>
                    {detail.activeProposal.communication.emailSentAt && <p className="mt-1 text-xs opacity-75">
                      Processado {dateTimeInTimeZone(detail.activeProposal.communication.emailSentAt, timeZone)}
                    </p>}
                  </div>
                </div>
              </div>
              {!readOnly && <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={copyProposalLink.isPending}
                  onClick={() => copyProposalLink.mutate()}
                >{copyProposalLink.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Copy className="mr-2 h-4 w-4" />}Copiar ligação segura</Button>
                {canResendEmail && <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={resendProposalEmail.isPending}
                  onClick={() => resendProposalEmail.mutate()}
                >{resendProposalEmail.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" />}Reenviar email</Button>}
              </div>}
              <p className="flex items-start gap-2 text-xs text-gray-400">
                <Link2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                A ligação permite à cliente aceitar ou recusar esta proposta. Não a partilhe com terceiros.
              </p>
            </section>;
          })()}
          {(detail.clientCommunications?.length ?? 0) > 0 && <section className="space-y-2 rounded-xl border border-white/10 p-4 text-sm">
            <h3 className="font-semibold">Comunicações à cliente</h3>
            {detail.clientCommunications!.map((communication) => <div key={communication.id} className="flex items-center justify-between gap-3 rounded-lg bg-background/35 px-3 py-2">
              <span>{communication.communicationType === "request_received" ? "Pedido recebido" : communication.communicationType === "request_refused" ? "Pedido recusado" : "Proposta expirada"}</span>
              <span className="text-xs text-gray-300">{communication.emailStatus === "skipped" ? "Email não enviado" : proposalEmailCopy[communication.emailStatus].label}</span>
            </div>)}
          </section>}
          {(detail.history?.length ?? 0) > 0 && <details className="group rounded-xl border border-white/10 bg-background/25">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
              Histórico e auditoria <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <ol className="space-y-2 border-t border-white/10 p-3" aria-label="Histórico do pedido">
              {detail.history!.map((event) => {
                const eventType = event.metadata?.approvalMode === "agreed_time"
                  ? event.event_type === "proposal_replaced" ? "proposal_closed_by_agreement" : "agreed_time_confirmed"
                  : event.event_type;
                const presentation = historyEventCopy[eventType] ?? {
                  title: "Atualização do pedido",
                  action: "Registada",
                  icon: Clock,
                  tone: "border-gray-400/25 bg-gray-400/10 text-gray-200",
                };
                const EventIcon = presentation.icon;
                return <li key={event.id} className="flex gap-3 rounded-xl border border-white/10 bg-background/30 p-3 text-sm">
                  <span className={cn("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border", presentation.tone)} aria-hidden="true">
                    <EventIcon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <strong className="block text-white">{presentation.title}</strong>
                    <time className="block text-xs text-gray-400" dateTime={event.created_at}>{historyDateTime(event.created_at)}</time>
                    <small className="mt-1 block text-gray-300">{historyActor(presentation.action, event)}</small>
                    {event.reason && <small className="mt-1 block rounded-md bg-white/5 px-2 py-1 text-gray-300">{event.reason}</small>}
                  </span>
                </li>;
              })}
            </ol>
          </details>}
          </>}
        </div>
        {!readOnly && !loadingDetail && detail && (detail.status === "pending" || detail.status === "proposed") && <div role="group" aria-label="Decisão do pedido"
          className="grid shrink-0 grid-cols-2 gap-2 border-t border-white/10 bg-card px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 [&_button]:h-auto [&_button]:min-h-10 [&_button]:whitespace-normal [&_svg]:shrink-0">
          {detail.status === "pending" && <Button disabled={mutation.isPending} onClick={() => mutation.mutate("approve")}><Check className="mr-2 h-4 w-4" />Aprovar horário pedido</Button>}
          <Button variant="outline" disabled={mutation.isPending} onClick={() => openScheduleDialog("confirm-agreed")}><CalendarClock className="mr-2 h-4 w-4" />Confirmar horário acordado</Button>
          <Button variant="outline" disabled={mutation.isPending} onClick={() => openScheduleDialog("propose")}><MessageSquare className="mr-2 h-4 w-4" />Enviar proposta</Button>
          <Button variant="outline" className="border-red-400/30 text-red-300" disabled={mutation.isPending} onClick={() => setAction("refuse")}><X className="mr-2 h-4 w-4" />Recusar</Button>
        </div>}
      </DialogContent>
    </Dialog>

    <Dialog open={!readOnly && action !== null} onOpenChange={(open) => { if (!open && !mutation.isPending) setAction(null); }}>
      <DialogContent mobileViewportAware className="flex max-w-xl flex-col gap-0 overflow-hidden border-white/10 bg-card p-0 text-white sm:p-0">
        <DialogHeader className="shrink-0 border-b border-white/10 px-4 py-3 pr-10 text-left sm:px-6 sm:pr-10">
          <DialogTitle>{action === "refuse" ? "Recusar pedido" : isAgreement ? "Confirmar horário acordado" : "Enviar proposta"}</DialogTitle>
          <DialogDescription className="text-gray-400">
            {action === "refuse"
              ? "A decisão fica registada no histórico do pedido."
              : isAgreement
                ? "Use esta opção se a cliente já aceitou o horário. A marcação é criada de imediato e qualquer proposta ativa fica encerrada."
                : "Escolha uma data e um dos horários disponíveis para todos os serviços e profissionais."}
          </DialogDescription>
        </DialogHeader>
        <div data-dialog-scroll-area className="min-h-0 min-w-0 flex-auto overflow-y-auto overscroll-contain px-4 py-3 sm:px-6">
          {action === "refuse" ? <div className="space-y-2"><Label htmlFor="request-refusal-reason">Motivo opcional</Label><Textarea id="request-refusal-reason" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></div>
            : <div className="space-y-5 pb-24 sm:pb-0">
              <div className="space-y-2">
                <Label htmlFor="proposal-date">Data</Label>
                <ScheduleField
                  id="proposal-date"
                  type="date"
                  min={dateKeyInTimeZone(new Date(), timeZone)}
                  value={proposalDate}
                  disabled={mutation.isPending}
                  onValueChange={(next) => {
                    setProposalDate(next);
                    setProposalTime("");
                    setSegmentStarts([]);
                    setDecisionError("");
                  }}
                />
              </div>

              {!isPartial && !detail?.separatedSchedule && (isSeparated || proposalAvailability.data?.separatedEligible) &&
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input type="checkbox" checked={isSeparated} disabled={mutation.isPending} onChange={(event) => {
                    setSeparateServices(event.target.checked);
                    setProposalTime("");
                    setSegmentStarts([]);
                  }} />
                  Serviços em horários separados
                </label>}
              {isChangingProfessionals && <fieldset disabled={mutation.isPending} className="min-w-0 space-y-3">
                <legend className="text-sm font-semibold">Profissionais por serviço</legend>
                {professionals.isError
                  ? <div role="alert" className="space-y-2 text-sm text-red-200">
                    <p>Não foi possível carregar os profissionais.</p>
                    <Button size="sm" variant="outline" onClick={() => professionals.refetch()}>Tentar novamente</Button>
                  </div>
                  : professionals.isPending
                    ? <p role="status" className="text-sm text-gray-300">A carregar profissionais…</p>
                    : detail?.segments.map((segment, index) => {
                      const choices = professionals.data.filter(({ serviceId }) => serviceId === segment.serviceId);
                      return <div key={segment.position} className="min-w-0 space-y-1">
                        <Label htmlFor={`agreed-professional-${segment.position}`}>{segment.serviceNameSnapshot}</Label>
                        <select
                          id={`agreed-professional-${segment.position}`}
                          className="block h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
                          value={choices.some(({ id }) => id === barberIds[index]) ? barberIds[index] : ""}
                          onChange={(event) => {
                            const id = Number(event.target.value);
                            setBarberIds((current) => current.map((barberId, position) => position === index ? id : barberId));
                            setProposalTime("");
                            setSegmentStarts([]);
                            setDecisionError("");
                          }}
                        >
                          <option value="">{choices.length ? "Selecione um profissional" : "Sem profissionais elegíveis"}</option>
                          {choices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                        </select>
                      </div>;
                    })}
              </fieldset>}

              {(!isChangingProfessionals || hasProfessionalSelection) && <section className="space-y-3" aria-labelledby="proposal-times-heading">
                <div>
                  <h3 id="proposal-times-heading" className="text-sm font-semibold">Horários disponíveis</h3>
                  <p className="text-xs text-gray-400">{isAgreement
                    ? "Os horários incluem as margens de tempo dos serviços e a disponibilidade dos profissionais."
                    : "A disponibilidade inclui os profissionais, buffers e a organização dos serviços."}</p>
                </div>
                {proposalAvailability.isFetching ? <div className="flex min-h-24 items-center justify-center gap-2 rounded-xl border border-white/10 text-sm text-gray-300" role="status">
                  <Loader2 className="h-5 w-5 animate-spin text-primary" /> A consultar disponibilidade…
                </div> : proposalAvailability.isError ? <div className="space-y-3 rounded-xl border border-red-400/25 bg-red-400/10 p-4 text-sm text-red-100" role="alert">
                  <p>{proposalAvailability.error instanceof Error ? proposalAvailability.error.message : "Não foi possível consultar os horários."}</p>
                  <Button size="sm" variant="outline" onClick={() => proposalAvailability.refetch()}>Tentar novamente</Button>
                </div> : individualStarts && proposalAvailability.data ? <SeparatedServiceTimes availability={proposalAvailability.data}
                  values={segmentStarts} onChange={setSegmentStarts} disabled={mutation.isPending} />
                  : proposalAvailability.data?.starts.length === 0 ? <p className="rounded-xl border border-dashed border-white/15 p-5 text-center text-sm text-gray-300" role="status">
                  Não existem horários disponíveis nesta data. Escolha outro dia.
                </p> : <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" data-testid="proposal-available-times">
                  {proposalAvailability.data?.starts.map((start) => {
                    const label = timeInTimeZone(start, timeZone);
                    const selected = proposalTime === start;
                    return <Button
                      key={start}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={mutation.isPending}
                      className={cn("transition-none", selected && "border-primary bg-primary font-semibold text-white hover:bg-primary/90 hover:text-white")}
                      aria-pressed={selected}
                      aria-label={`Escolher ${label}`}
                      onClick={() => {
                        setProposalTime(start);
                        setDecisionError("");
                      }}
                    >{label}</Button>;
                  })}
                </div>}
              </section>}

              {!individualStarts && selectedProposalStart && proposalAvailability.data && <section className="space-y-3 rounded-xl border border-primary/25 bg-primary/5 p-4" aria-labelledby="proposal-summary-heading" data-testid="proposal-summary">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                  <div>
                    <h3 id="proposal-summary-heading" className="font-semibold">{isAgreement ? "Rever marcação" : "Resumo da proposta"}</h3>
                    <p className="text-sm text-gray-200">{dateTimeInTimeZone(selectedProposalStart, timeZone)}</p>
                  </div>
                </div>
                <AppointmentServiceSchedule timeZone={timeZone} services={proposalAvailability.data.segments.map((segment) => ({
                  ...segment, name: segment.serviceName, professionalName: segment.barberName,
                  startTime: new Date(new Date(selectedProposalStart).getTime() + segment.startOffsetMinutes * 60_000),
                }))} />
                <p className="text-xs text-gray-400">{isAgreement
                  ? "Ao confirmar, verificamos novamente a disponibilidade e registamos a notificação habitual de confirmação."
                  : "A disponibilidade será novamente validada ao enviar a proposta e quando a cliente a aceitar."}</p>
              </section>}
              {isAgreement && decisionError && <p role="alert" className="rounded-lg border border-red-400/25 bg-red-400/10 p-3 text-sm text-red-100">{decisionError}</p>}
            </div>}
        </div>
        <DialogFooter className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)] gap-2 border-t border-white/10 bg-card px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex sm:gap-0 sm:px-6 [&_button]:h-auto [&_button]:min-h-10 [&_button]:whitespace-normal">
          <Button variant="outline" disabled={mutation.isPending} onClick={() => setAction(null)}>Cancelar</Button>
          <Button
            disabled={mutation.isPending || (isScheduling && (!selectedProposalStart || proposalAvailability.isFetching || proposalAvailability.isError))}
            onClick={() => action && mutation.mutate(action)}
          >{mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" />
            : action === "propose" ? "Registar proposta" : isAgreement ? "Confirmar marcação" : "Confirmar"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
