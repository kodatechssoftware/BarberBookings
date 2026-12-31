import { showMoveFeedback } from "@/components/admin/move-feedback";
import { applySavedAppointments } from "@/lib/appointment-cache";
import { moveSource } from "@/components/admin/agenda-move-slots";
import { MoveAppointmentDialog, type MoveDraft } from "@/components/admin/MoveAppointmentDialog";
import { confirmDiscard, editedFieldsChanged, useDiscardGuard } from "@/hooks/use-discard-guard";
import { schedulePopoverClass, ScheduleField } from "@/components/ui/schedule-field";
import { useIsMobile } from "@/hooks/use-mobile";
import { AdminRuntimeStatus } from "@/components/admin/AdminRuntimeStatus";
import { parseServicePriceInput } from "@/lib/service-price-input";
import { isLegacyAgendaBlock } from "@shared/legacy-agenda-block";
import { BookingMaintenanceSettings } from "@/components/BookingMaintenanceSettings";
import { CommunicationAlerts, useAppointmentCommunicationAlerts } from "@/components/admin/CommunicationAlerts";
import { lazy, Suspense, useState, useEffect, useMemo, useRef } from "react";
import { Link } from "wouter";
import { type AppointmentPaymentMethod, type AppointmentStatus, useAppointments, useUpdateAppointmentStatus } from "@/hooks/use-appointments";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO, startOfToday, subDays, addDays, startOfWeek } from "date-fns";
import { pt } from "date-fns/locale";
import { Loader2, CheckCircle, XCircle, Plus, Calendar as CalendarIcon, Clock, User, LogOut, Scissors, Users, FileDown, Copy, TrendingUp, Euro, AlertTriangle, Upload, Trash2, MapPin, Sparkles, Pencil, Megaphone } from "lucide-react";
import { Button } from "@/components/ui/button-custom";
import { useBarberAvailability, useBarbers, useShopAvailability } from "@/hooks/use-barbers";
import { useServices } from "@/hooks/use-services";
import { useExtras } from "@/hooks/use-extras";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InternationalPhoneInput } from "@/components/InternationalPhoneInput";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AppointmentsTab, blockTimeOptions, type AppointmentBlockData, type AppointmentStatusFilter, type AppointmentViewMode } from "@/components/admin/AppointmentsTab";
import { AppointmentBlockDialog } from "@/components/admin/AppointmentBlockDialog";
import { AgendaBlocksManager, useAgendaBlocks, type AgendaBlockRequest } from "@/components/admin/AgendaBlocksManager";
import { SpecialHoursManager } from "@/components/admin/SpecialHoursManager";
import { CustomerHistoryCommunication } from "@/components/admin/AppointmentCommunicationPanel";
import {
  AppointmentDetailsDialog,
  type AppointmentMutationPendingAction,
} from "@/components/admin/AppointmentDetailsDialog";
import { LocationsTab } from "@/components/admin/LocationsTab";
import { AssociateBarberDialog } from "@/components/admin/AssociateBarberDialog";
import { AssociateServiceDialog } from "@/components/admin/AssociateServiceDialog";
import { BarberLocationScheduleDialog } from "@/components/admin/BarberLocationScheduleDialog";
import { ServiceCategoriesManager } from "@/components/admin/ServiceCategoriesManager";
import { ExtrasManager } from "@/components/admin/ExtrasManager";
import { UserAccessManager } from "@/components/admin/UserAccessManager";
import {
  RecurringExpenseOccurrenceDialog,
  RecurringExpensesManager,
  type RecurringExpenseOccurrence,
} from "@/components/admin/RecurringExpensesManager";
import { getAppointmentContactLinks, WeeklyAgenda } from "@/components/admin/WeeklyAgenda";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { API_UNAUTHORIZED_EVENT, apiFetch } from "@/lib/api";
import { useRuntimeConfig } from "@/hooks/use-runtime-config";
import { locationHeaders, setActiveLocationId, useActiveLocationId, getActiveLocationId } from "@/lib/location-context";
import { moneyInputToCents } from "@/lib/money-input";
import type { ShopLocation } from "@shared/locations";
import {
  calendarTimeInTimeZone,
  canBarberPerformService,
  getEffectivePeriodsForBarber,
  hasAppointmentIntervalConflict,
  periodsForShop,
  timeToMinutes,
  type AvailabilityRow,
  type ShopAvailabilityRow,
} from "@/lib/availability";
import {
  emailValidationMessage,
  isValidOptionalEmail,
  normalizeEmail,
} from "@shared/customer-validation";
import {
  formatPhoneForDisplay,
  normalizeSupportedPhone,
  supportedPhoneValidationMessage,
  supportedPhonesMatch,
  type PhoneCountryCode,
} from "@shared/phone-countries";
import fabioAvatar from "@assets/fabio-baptista-avatar.jpg";
import { shopBranding } from "@/lib/branding";
import brunoAvatar from "@assets/bruno-santos-avatar.jpg";
import { useServiceCategories } from "@/hooks/use-service-categories";
import {
  DEFAULT_BOOKING_SLOT_INTERVAL_MINUTES,
  createClockAlignedTimeOptions,
  isClockTimeAligned,
} from "@shared/booking-slot-interval";
import {
  appointmentCompletionTimingMessage,
  canCompleteAppointment,
} from "@shared/appointment-completion";
import {
  getAppointmentPriceCents as resolveAppointmentPriceCents,
  getAppointmentServiceName as resolveAppointmentServiceName,
  MAX_APPOINTMENT_DURATION_MINUTES,
  MAX_APPOINTMENT_SERVICE_NAME_LENGTH,
} from "@shared/appointment-service-terms";
import type { EffectiveAccess } from "@shared/auth";
import { canUseRuntimeCapability } from "@/lib/auth-capabilities";

const AvailabilityPromotionTab = lazy(() => import("@/components/admin/AvailabilityPromotionTab"));

type AvailabilityPeriod = { startTime: string; endTime: string };
type AvailabilityForm = Record<number, { isWorking: boolean; periods: AvailabilityPeriod[] }>;
type AdminUser = {
  authorized: boolean;
  role: "" | "admin" | "barber" | "user";
  id?: number;
  userId?: number;
  professionalId?: number | null;
  access?: EffectiveAccess;
  name?: string;
  email?: string;
};
type AdminAppointment = {
  editRevision: number;
  id: number;
  locationId?: number;
  barberId: number;
  serviceId: number | null;
  startTime: string;
  durationMinutes: number;
  serviceNameSnapshot?: string | null;
  servicePriceCentsSnapshot?: number | null;
  manualOutsideHours?: boolean;
  extras?: Array<{
    extraDefinitionId: number;
    nameSnapshot: string;
    amountCentsSnapshot: number;
    financialRuleSnapshot?: "follow_compensation" | "barber" | "establishment";
    position: number;
  }>;
  status: AppointmentStatus;
  customerName: string;
  customerPhone: string;
  customerEmail?: string | null;
  depositRequired?: boolean;
  depositReason?: string | null;
  canManage?: boolean;
};

function normalizeManualBookingPhoneForSubmit(phone: string, countryCode: PhoneCountryCode) {
  return phone.trim() ? normalizeSupportedPhone(phone, countryCode) : "";
}

type FutureBlacklistAppointment = {
  editRevision: number;
  id: number;
  barberId: number;
  barberName: string;
  serviceId: number | null;
  serviceName: string;
  startTime: string;
  durationMinutes: number;
  customerName: string;
  customerPhone: string;
};
type PendingBlacklistAction = {
  phone: string;
  email?: string;
  reason: string;
  futureAppointments: FutureBlacklistAppointment[];
};
type PendingManualBookingBlacklistWarning = {
  notify?: boolean;
  entryId: number;
  phone: string;
  email?: string | null;
  matchedByEmail?: boolean;
};
type DashboardData = {
  range: {
    startDate: string;
    endDate: string;
    days: number;
    barberId: number | "all";
  };
  summary: {
    appointments: number;
    completed: number;
    booked: number;
    cancellations: number;
    noShows: number;
    revenueCents: number;
    nominalCompletedCents: number;
    receivedCents: number;
    cashCents: number;
    cardCents: number;
    voucherCents: number;
    giftCents: number;
    pendingPaymentCents: number;
    projectedRevenueCents: number;
    extrasRevenueCents: number;
    barberRevenueCents: number;
    establishmentRevenueCents: number;
    commissionCents: number;
    chairRentCents: number;
    averageTicketCents: number;
    completionRate: number;
    noShowRate: number;
    upcomingWeek: number;
    inactiveCustomers: number;
    busiestHour: string | null;
  };
  daily: Array<{
    date: string;
    label: string;
    appointments: number;
    completed: number;
    booked: number;
    cancelled: number;
    noShows: number;
    revenueCents: number;
  }>;
  barbers: Array<{
    id: number;
    name: string;
    appointments: number;
    completed: number;
    booked: number;
    noShows: number;
    revenueCents: number;
  }>;
  services: Array<{
    key: string;
    id: number | null;
    name: string;
    count: number;
    revenueCents: number;
  }>;
  inactiveCustomers: Array<{
    name: string;
    phone: string;
    email: string;
    lastVisit: string;
    totalVisits: number;
    daysSinceLastVisit: number;
  }>;
};

type AuditLogItem = {
  id: number;
  actorType: string;
  actorId?: number | null;
  actorName?: string | null;
  action: string;
  entityType: string;
  entityId?: number | null;
  summary: string;
  metadata?: string | null;
  createdAt: string;
};

type BusinessExpenseCategory =
  | "rent"
  | "utilities"
  | "internet"
  | "materials"
  | "equipment"
  | "marketing"
  | "accounting"
  | "staff"
  | "other";
type BusinessExpenseRecurrence = "once" | "weekly" | "monthly";
type BusinessExpense = {
  id: number;
  category: BusinessExpenseCategory;
  description: string;
  amountCents: number;
  expenseDate: string;
  recurrence: BusinessExpenseRecurrence;
  notes?: string | null;
  recurringSeriesId?: number | null;
  recurringVersionId?: number | null;
  scheduledDate?: string | null;
  isOccurrenceOverride?: boolean;
  createdAt: string;
  updatedAt: string;
};
type ExportBarberOption = {
  id: number;
  name: string;
};
type ExportBarberOptions = {
  active: ExportBarberOption[];
  historical: ExportBarberOption[];
};
type BusinessExpenseForm = {
  category: BusinessExpenseCategory;
  description: string;
  amount: string;
  expenseDate: Date;
  recurrence: BusinessExpenseRecurrence;
  notes: string;
};

const businessExpenseCategories: Array<{ value: BusinessExpenseCategory; label: string; help: string }> = [
  { value: "rent", label: "Renda", help: "Valor fixo do espaço." },
  { value: "utilities", label: "Água / luz", help: "Contas de funcionamento." },
  { value: "internet", label: "Internet / telefone", help: "Comunicações da loja." },
  { value: "materials", label: "Material e produtos", help: "Produtos, lâminas, toalhas e consumíveis." },
  { value: "equipment", label: "Equipamentos", help: "Máquinas, cadeiras e reparações." },
  { value: "marketing", label: "Marketing", help: "Publicidade e conteúdo." },
  { value: "accounting", label: "Contabilidade", help: "Apoio contabilístico e administrativo." },
  { value: "staff", label: "Pagamentos de equipa", help: "Acertos manuais fora das regras automáticas." },
  { value: "other", label: "Outros", help: "Qualquer despesa pontual." },
];

const businessExpenseRecurrences: Array<{ value: BusinessExpenseRecurrence; label: string }> = [
  { value: "once", label: "Única" },
  { value: "weekly", label: "Semanal" },
  { value: "monthly", label: "Mensal" },
];

const defaultBusinessExpenseForm: BusinessExpenseForm = {
  category: "materials",
  description: "",
  amount: "",
  expenseDate: startOfToday(),
  recurrence: "once",
  notes: "",
};

function getBusinessExpenseCategoryLabel(category: BusinessExpenseCategory) {
  return businessExpenseCategories.find((item) => item.value === category)?.label || category;
}

function getBusinessExpenseRecurrenceLabel(recurrence: BusinessExpenseRecurrence) {
  return businessExpenseRecurrences.find((item) => item.value === recurrence)?.label || recurrence;
}

const currencyFormatter = new Intl.NumberFormat("pt-PT", {
  style: "currency",
  currency: "EUR",
});

function formatCents(value: number) {
  return currencyFormatter.format((value || 0) / 100);
}

function isOperationalAdminAppointment(appointment: AdminAppointment) {
  return !isLegacyAgendaBlock(appointment);
}

function getAdminAppointmentEnd(appointment: AdminAppointment) {
  const start = parseISO(appointment.startTime);
  const duration = appointment.durationMinutes > 0 ? appointment.durationMinutes : 30;
  return new Date(start.getTime() + duration * 60000);
}

function getAppointmentServicePriceCents(
  appointment: AdminAppointment,
  services?: Array<{ id: number; price?: number | null }>,
) {
  return resolveAppointmentPriceCents(
    appointment,
    new Map((services || []).map((service) => [service.id, service.price ?? 0])),
  );
}

function formatAuditTimestamp(value: string) {
  const date = parseISO(value);
  if (Number.isNaN(date.getTime())) return "";
  return format(date, "dd/MM HH:mm", { locale: pt });
}

const auditActionLabels: Record<string, string> = {
  "appointment.created_online": "Marcação criada pelo site",
  "appointment.created_manual": "Marcação manual criada",
  "appointment.absence_created": "Ausência criada na agenda",
  "appointment.updated": "Marcação alterada",
  "appointment.status_changed": "Estado da marcação alterado",
  "barber.created": "Barbeiro criado",
  "barber.updated": "Barbeiro atualizado",
  "barber.services_updated": "Serviços do barbeiro atualizados",
  "barber.deleted": "Barbeiro removido",
  "barber.password_reset": "Acesso do barbeiro reposto",
  "barber.invite_created": "Convite enviado ao barbeiro",
  "service.created": "Serviço criado",
  "service.updated": "Serviço atualizado",
  "service.deleted": "Serviço removido",
  "extra.created": "Extra criado",
  "extra.updated": "Extra atualizado",
  "extra.activated": "Extra ativado",
  "extra.deactivated": "Extra desativado",
  "shop_availability.updated": "Horário da barbearia atualizado",
  "barber_availability.updated": "Horário do barbeiro atualizado",
  "customer.blocked": "Cliente bloqueado",
  "customer.unblocked": "Cliente desbloqueado",
  "customer_note.updated": "Notas do cliente atualizadas",
};

function getAuditActionLabel(action: string) {
  return auditActionLabels[action] || "Atividade registada";
}

function getAuditActorLabel(log: AuditLogItem) {
  if (log.actorType === "admin") return log.actorName || "Administrador";
  if (log.actorType === "barber") return log.actorName ? `Barbeiro: ${log.actorName}` : "Barbeiro";
  if (log.actorType === "customer") return log.actorName ? `Cliente: ${log.actorName}` : "Cliente";
  return log.actorName || "Sistema";
}

const adminTabTriggerClass = "h-10 shrink-0 gap-2 whitespace-nowrap px-3 text-white data-[state=active]:text-primary max-md:min-w-0 max-md:justify-start max-md:gap-1.5 max-md:whitespace-normal max-md:px-1.5 max-md:text-xs max-md:[&_svg]:shrink-0";

function AuditLogPanel({
  logs,
  isLoading,
}: {
  logs?: AuditLogItem[];
  isLoading: boolean;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const latestLogs = (logs || []).slice(0, 6);
  const toggleLabel = isExpanded ? "Ocultar atividade recente" : "Mostrar atividade recente";

  return (
    <Card className="border-white/10 bg-card text-white">
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base font-bold">Atividade recente</CardTitle>
            <p className="mt-1 text-sm text-gray-400">
              Histórico interno das alterações. Abra apenas quando precisar de confirmar o que aconteceu.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full gap-2 border-white/10 sm:w-auto"
            aria-expanded={isExpanded}
            onClick={() => setIsExpanded((current) => !current)}
          >
            <Clock className="h-4 w-4" />
            {toggleLabel}
          </Button>
        </div>
      </CardHeader>
      {isExpanded && (
        <CardContent>
          {isLoading ? (
            <div className="flex min-h-[120px] items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : latestLogs.length > 0 ? (
            <div className="space-y-2">
              {latestLogs.map((log) => (
                <div
                  key={log.id}
                  className="flex flex-col gap-2 rounded-lg border border-white/10 bg-background/60 p-3 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{log.summary}</p>
                    <p className="mt-1 text-xs text-gray-500">
                      {getAuditActorLabel(log)} · {getAuditActionLabel(log.action)}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-gray-500">
                    {formatAuditTimestamp(log.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-white/10 px-4 py-8 text-center">
              <Clock className="mx-auto h-5 w-5 text-gray-600" />
              <p className="mt-3 text-sm font-semibold text-white">Ainda sem atividade registada</p>
              <p className="mt-1 text-sm text-gray-500">
                As próximas alterações feitas na gestão aparecem aqui automaticamente.
              </p>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

type TodaySummary = {
  booked: number;
  completed: number;
  cancelled: number;
  noShows: number;
  delayed: number;
  probableNoShows: number;
  projectedRevenueCents: number;
  nextAppointment: AdminAppointment | null;
};

function TodayOverviewPanel({
  summary,
  pendingMessage,
  getBarberName,
  getServiceName,
  showFinancialSummary = false,
}: {
  summary: TodaySummary;
  pendingMessage?: string;
  getBarberName: (id: number) => string;
  getServiceName: (appointment: AdminAppointment) => string;
  showFinancialSummary?: boolean;
}) {
  const next = pendingMessage ? null : summary.nextAppointment;
  const nextStart = next ? parseISO(next.startTime) : null;
  const metrics = [
    { label: "Marcadas hoje", value: String(summary.booked), tone: "text-white" },
    { label: "Atrasadas", value: String(summary.delayed), tone: summary.delayed ? "text-orange-300" : "text-gray-300" },
    { label: "Faltas prováveis", value: String(summary.probableNoShows), tone: summary.probableNoShows ? "text-rose-300" : "text-gray-300" },
    ...(showFinancialSummary
      ? [{ label: "Receita prevista", value: formatCents(summary.projectedRevenueCents), tone: "text-primary" }]
      : []),
  ];

  return (
    <Card className="border-white/10 bg-card text-white">
      <CardHeader className="px-3 pt-3 pb-2 sm:px-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <div>
            <CardTitle className="text-lg font-bold">Resumo do dia</CardTitle>
            <p className="mt-1 text-xs text-muted-foreground" data-testid="today-status-breakdown">{pendingMessage ?? <>{summary.completed} {summary.completed === 1 ? "concluída" : "concluídas"} · {summary.cancelled} {summary.cancelled === 1 ? "cancelada" : "canceladas"} · {summary.noShows} {summary.noShows === 1 ? "falta" : "faltas"}</>}</p>
          </div>
          <p className="text-sm text-gray-400">{format(startOfToday(), "dd 'de' MMMM", { locale: pt })}</p>
        </div>
      </CardHeader>
      <CardContent className={cn(
        "grid min-w-0 grid-cols-2 gap-2 px-3 pb-3 md:px-4",
        showFinancialSummary
          ? "md:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))]"
          : "md:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))]",
      )}>
        <div className="col-span-2 min-w-0 md:col-span-1 rounded-xl border border-white/10 bg-background/60 p-3">
          <p className="text-xs uppercase tracking-widest text-gray-400">Próxima marcação</p>
          {next && nextStart ? (
            <div className="mt-1 min-w-0">
              <p className="[overflow-wrap:anywhere] text-lg font-bold text-white">{next.customerName}</p>
              <p className="mt-1 [overflow-wrap:anywhere] text-sm text-primary">{format(nextStart, "HH:mm")} · {getServiceName(next)}</p>
              <p className="mt-1 [overflow-wrap:anywhere] text-xs text-gray-400">{getBarberName(next.barberId)}</p>
            </div>
          ) : (
            <p className="mt-3 text-sm font-semibold text-gray-400">{pendingMessage ? "—" : "Sem próximas marcações hoje"}</p>
          )}
        </div>
        {metrics.map((item) => (
          <div key={item.label} className="flex min-w-0 flex-col justify-between rounded-xl border border-white/10 bg-background/60 px-2.5 py-2 md:justify-center md:px-3">
            <p className="text-[11px] uppercase leading-4 tracking-wide text-gray-400 md:text-xs md:tracking-widest [overflow-wrap:anywhere] lg:min-h-0">{item.label}</p>
            <p className={cn("mt-1 text-lg font-bold tabular-nums [overflow-wrap:anywhere] md:mt-2 md:text-xl", item.tone)}>{pendingMessage ? "—" : item.value}</p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function SimpleBusinessDashboard({ data }: { data: DashboardData }) {
  const busiestBarber = [...data.barbers].sort((a, b) => b.booked - a.booked)[0];
  const topServices = data.services.slice(0, 5);
  const noShowsByMonth = Array.from(
    data.daily.reduce((map, day) => {
      const monthKey = day.date.slice(0, 7);
      const current = map.get(monthKey) || 0;
      map.set(monthKey, current + day.noShows);
      return map;
    }, new Map<string, number>()),
  ).map(([month, noShows]) => ({
    month,
    label: format(parseISO(`${month}-01`), "MMM yyyy", { locale: pt }),
    noShows,
  }));

  return (
    <Card className="border-white/10 bg-card text-white">
      <CardHeader>
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <CardTitle className="text-xl font-bold">Indicadores principais</CardTitle>
            <p className="mt-1 text-sm text-gray-400">Receita, marcações e faltas num só lugar.</p>
          </div>
          <span className="w-fit rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-gray-300">
            Últimos {data.range.days} dias
          </span>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-white/10 bg-background/60 p-4">
            <p className="flex items-center gap-2 text-xs uppercase tracking-widest text-gray-500">
              <Euro className="h-4 w-4 text-green-300" /> Receita concluída
            </p>
            <p className="mt-2 text-2xl font-bold text-white">{formatCents(data.summary.revenueCents)}</p>
            <p className="mt-1 text-xs text-gray-400">{data.summary.completed} serviços concluídos</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-background/60 p-4">
            <p className="flex items-center gap-2 text-xs uppercase tracking-widest text-gray-500">
              <TrendingUp className="h-4 w-4 text-primary" /> Receita prevista
            </p>
            <p className="mt-2 text-2xl font-bold text-primary">{formatCents(data.summary.projectedRevenueCents)}</p>
            <p className="mt-1 text-xs text-gray-400">{data.summary.booked} marcações ativas</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-background/60 p-4">
            <p className="flex items-center gap-2 text-xs uppercase tracking-widest text-gray-500">
              <Users className="h-4 w-4 text-blue-300" /> Barbeiro mais ocupado
            </p>
            <p className="mt-2 truncate text-xl font-bold text-white">{busiestBarber?.name || "Sem dados"}</p>
            <p className="mt-1 text-xs text-gray-400">{busiestBarber ? `${busiestBarber.booked} marca\u00e7\u00f5es ativas` : "Ainda sem marca\u00e7\u00f5es"}</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-background/60 p-4">
            <p className="flex items-center gap-2 text-xs uppercase tracking-widest text-gray-500">
              <AlertTriangle className="h-4 w-4 text-rose-300" /> Faltas no período
            </p>
            <p className="mt-2 text-2xl font-bold text-rose-300">{data.summary.noShows}</p>
            <p className="mt-1 text-xs text-gray-400">{data.summary.noShowRate}% de risco registado</p>
          </div>
        </div>

        <div className="space-y-3" data-testid="dashboard-payment-breakdown">
          <div>
            <h3 className="font-semibold text-white">Pagamentos das marcações concluídas</h3>
            <p className="mt-1 text-xs text-gray-400">
              O Vale/Cupão preserva o valor nominal e os acertos, mas não conta como dinheiro recebido no momento.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {[
              ["Valor nominal", data.summary.nominalCompletedCents],
              ["Dinheiro", data.summary.cashCents],
              ["Multibanco", data.summary.cardCents],
              ["Vale/Cupão", data.summary.voucherCents],
              ["Oferta", data.summary.giftCents],
              ["Por confirmar", data.summary.pendingPaymentCents],
            ].map(([label, amount]) => (
              <div key={String(label)} className="rounded-xl border border-white/10 bg-background/60 p-3">
                <p className="text-xs uppercase tracking-wider text-gray-500">{label}</p>
                <p className="mt-2 text-lg font-bold text-white">{formatCents(Number(amount))}</p>
              </div>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              ["Valor realizado", data.summary.revenueCents],
              ["Parte dos barbeiros", data.summary.barberRevenueCents],
              ["Parte do estabelecimento", data.summary.establishmentRevenueCents],
              ["Comissões", data.summary.commissionCents],
            ].map(([label, amount]) => (
              <div key={String(label)} className="rounded-xl border border-white/10 bg-background/60 p-3">
                <p className="text-xs uppercase tracking-wider text-gray-500">{label}</p>
                <p className="mt-2 text-lg font-bold text-white">{formatCents(Number(amount))}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
          <div className="rounded-xl border border-white/10 bg-background/60 p-4">
            <div className="mb-4 flex items-center gap-2">
              <Scissors className="h-4 w-4 text-primary" />
              <h3 className="font-semibold text-white">Serviços mais pedidos</h3>
            </div>
            {topServices.length === 0 ? (
              <p className="py-6 text-center text-sm text-gray-500">Sem dados neste período.</p>
            ) : (
              <div className="space-y-3">
                {topServices.map((service) => {
                  const maxCount = Math.max(...topServices.map((item) => item.count), 1);
                  return (
                    <div key={service.key || service.id || service.name} className="space-y-2">
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate font-medium text-white">{service.name}</span>
                        <span className="shrink-0 text-gray-400">{service.count} marcações</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${Math.max(8, (service.count / maxCount) * 100)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-white/10 bg-background/60 p-4">
            <div className="mb-4 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-300" />
              <h3 className="font-semibold text-white">Faltas por mês</h3>
            </div>
            {noShowsByMonth.length === 0 ? (
              <p className="py-6 text-center text-sm text-gray-500">Sem dados neste período.</p>
            ) : (
              <div className="space-y-2">
                {noShowsByMonth.map((item) => (
                  <div key={item.month} className="flex items-center justify-between rounded-lg border border-white/10 bg-card px-3 py-2">
                    <span className="text-sm text-gray-300">{item.label}</span>
                    <span className={cn("text-sm font-bold", item.noShows ? "text-rose-300" : "text-gray-500")}>
                      {item.noShows}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function getBarberAvatar(barber: { name: string; avatar?: string | null }) {
  if (barber.avatar) return barber.avatar;
  const name = barber.name.toLowerCase();
  if (shopBranding.useLegacyBarberAvatars && name.includes("baptista")) return fabioAvatar;
  if (name.includes("bruno")) return brunoAvatar;
  return shopBranding.logoUrl;
}

const MAX_BARBER_PHOTO_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_BARBER_PHOTO_OUTPUT_BYTES = 900 * 1024;
const BARBER_PHOTO_MAX_SIDE = 1200;
const BARBER_PHOTO_MIN_SIDE = 360;
const BARBER_PHOTO_RESIZE_FACTOR = 0.82;
const BARBER_PHOTO_QUALITIES = [0.82, 0.74, 0.66, 0.58, 0.5, 0.42];
const SUPPORTED_BARBER_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SUPPORTED_BARBER_PHOTO_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];

function isSupportedBarberPhoto(file: File) {
  const type = file.type.toLowerCase();
  if (SUPPORTED_BARBER_PHOTO_TYPES.has(type)) return true;

  const name = file.name.toLowerCase();
  return SUPPORTED_BARBER_PHOTO_EXTENSIONS.some((extension) => name.endsWith(extension));
}

function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Não foi possível ler a imagem."));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Não foi possível preparar a imagem."));
    image.src = src;
  });
}

function getDataUrlByteSize(dataUrl: string) {
  const marker = ";base64,";
  const markerIndex = dataUrl.indexOf(marker);
  if (markerIndex === -1) return dataUrl.length;

  const base64 = dataUrl.slice(markerIndex + marker.length);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.ceil((base64.length * 3) / 4) - padding;
}

function renderBarberPhoto(image: HTMLImageElement, maxSide: number, quality: number) {
  const originalWidth = image.naturalWidth || image.width;
  const originalHeight = image.naturalHeight || image.height;
  const scale = Math.min(1, maxSide / originalWidth, maxSide / originalHeight);
  const width = Math.max(1, Math.round(originalWidth * scale));
  const height = Math.max(1, Math.round(originalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");
  if (!context) throw new Error("Não foi possível otimizar a imagem.");

  context.fillStyle = "#111111";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", quality);
}

async function fileToBarberAvatar(file: File) {
  if (!isSupportedBarberPhoto(file)) {
    throw new Error("Escolha uma imagem JPG, PNG ou WebP.");
  }

  if (file.size > MAX_BARBER_PHOTO_INPUT_BYTES) {
    throw new Error("A imagem deve ter no máximo 25 MB antes de otimizar.");
  }

  const dataUrl = await readFileAsDataUrl(file);
  const image = await loadImage(dataUrl);

  for (
    let maxSide = BARBER_PHOTO_MAX_SIDE;
    maxSide >= BARBER_PHOTO_MIN_SIDE;
    maxSide = Math.floor(maxSide * BARBER_PHOTO_RESIZE_FACTOR)
  ) {
    for (const quality of BARBER_PHOTO_QUALITIES) {
      const avatar = renderBarberPhoto(image, maxSide, quality);
      if (getDataUrlByteSize(avatar) <= MAX_BARBER_PHOTO_OUTPUT_BYTES) {
        return avatar;
      }
    }
  }

  throw new Error("Não foi possível reduzir a imagem. Experimente uma foto com menos resolução.");
}

type ToastFn = ReturnType<typeof useToast>["toast"];

async function handleBarberPhotoFile(file: File | undefined, onChange: (avatar: string) => void, toast: ToastFn) {
  if (!file) return;

  try {
    onChange(await fileToBarberAvatar(file));
  } catch (err: any) {
    toast({
      title: "Erro",
      description: err.message || "Não foi possível carregar a foto.",
      variant: "destructive",
    });
  }
}

function BarberPhotoPicker({
  inputId,
  value,
  fallbackSrc,
  onChange,
  onRemove,
  toast,
}: {
  inputId: string;
  value: string;
  fallbackSrc: string;
  onChange: (avatar: string) => void;
  onRemove: () => void;
  toast: ToastFn;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-2">
      <Label>Foto</Label>
      <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-background/60 p-3">
        <img
          src={value || fallbackSrc}
          alt=""
          className="h-20 w-20 shrink-0 rounded-md object-cover"
        />
        <div className="flex min-w-0 flex-1 flex-wrap gap-2">
          <Input
            ref={inputRef}
            id={inputId}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={async (event) => {
              await handleBarberPhotoFile(event.target.files?.[0], onChange, toast);
              event.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={() => inputRef.current?.click()}
          >
            <Upload className="h-4 w-4" /> Carregar foto
          </Button>
          {value && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-2 text-red-400 hover:text-red-300"
              onClick={onRemove}
            >
              <Trash2 className="h-4 w-4" /> Remover foto
            </Button>
          )}
          <p className="w-full text-xs text-gray-400">JPG, PNG ou WebP até 25 MB. A foto é reduzida automaticamente.</p>
        </div>
      </div>
    </div>
  );
}

function getEditedBarberAvatar(
  drafts: Record<number, string | null>,
  barber: { id: number; avatar?: string | null },
) {
  return Object.prototype.hasOwnProperty.call(drafts, barber.id)
    ? drafts[barber.id] || ""
    : barber.avatar || "";
}

type ServiceListItem = {
  id: number;
  name: string;
  description?: string | null;
  agendaLabel?: string | null;
  price: number;
  duration?: number;
  isVisible?: boolean | null;
  isActive?: boolean;
  locationId?: number;
  priceOverride?: number | null;
  durationOverride?: number | null;
  basePrice?: number;
  baseDuration?: number;
  baseIsVisible?: boolean | null;
  categoryId?: number | null;
  category?: { id: number; name: string; sortOrder: number } | null;
};

type BarberListItem = {
  id: number;
  name: string;
  email?: string | null;
  userId?: number | null;
  locationCount?: number;
  specialty?: string | null;
  bio?: string | null;
  avatar?: string | null;
  color?: string | null;
  isVisible?: boolean | null;
  serviceIds?: number[] | null;
  compensationModel?: CompensationModel | null;
  commissionPercent?: number | null;
  chairRentCents?: number | null;
  chairRentPeriod?: ChairRentPeriod | null;
};

type CompensationModel = "none" | "commission" | "chair_rent";
type ChairRentPeriod = "day" | "week" | "month";
type BarberCompensationFormData = {
  compensationModel: CompensationModel;
  commissionPercent: string;
  chairRentAmount: string;
  chairRentPeriod: ChairRentPeriod;
};

type ServiceMutationResponse = {
  id?: number;
  agendaLabel?: string | null;
} | null;

type ServiceFormData = {
  name: string;
  description: string;
  agendaLabel: string;
  price: number;
  duration: number;
  categoryId: number | null;
};

const emptyServiceFormData: ServiceFormData = {
  name: "",
  description: "",
  agendaLabel: "",
  price: 0,
  duration: 30,
  categoryId: null,
};

const serviceCategorySelectContentClassName = "z-[100] border-white/10 bg-card text-white shadow-2xl";
const serviceCategorySelectItemClassName = "focus:bg-primary/15 focus:text-white data-[state=checked]:bg-primary/10 data-[state=checked]:text-primary";

function getAgendaLabelPayload(value?: string | null) {
  const trimmed = (value || "").trim();
  return trimmed ? trimmed : null;
}

async function assertServiceAgendaLabelPersisted(response: Response, expectedAgendaLabel: string | null) {
  const service = await response.json().catch(() => null);
  if (expectedAgendaLabel && service?.agendaLabel !== expectedAgendaLabel) {
    throw new Error("A etiqueta da agenda não ficou gravada. O servidor/API ainda não tem esta alteração ativa.");
  }

  return service;
}

async function rollbackServiceIfAgendaLabelFailed(service: ServiceMutationResponse, expectedAgendaLabel: string | null) {
  if (!expectedAgendaLabel || service?.agendaLabel === expectedAgendaLabel) return;

  if (service?.id) {
    await apiRequest("DELETE", `/api/services/${service.id}`).catch(() => null);
  }

  throw new Error("A etiqueta da agenda não ficou gravada. Reinicie ou atualize o backend e tente novamente.");
}

type BarberListCacheItem = {
  id: number;
  [key: string]: unknown;
};

const barberColorPalette = shopBranding.theme === "barber-pole"
  ? ["#9F2638", "#6B7280", "#374151", "#7F1D1D", "#52525B", "#A85555", "#475569", "#78716C"]
  : ["#38BDF8", "#22C55E", "#F97316", "#D4AF37", "#A78BFA", "#F43F5E", "#14B8A6", "#EAB308"];
const defaultBarberColor = shopBranding.theme === "barber-pole" ? "#9F2638" : "#D4AF37";
const defaultBarberCompensationFormData: BarberCompensationFormData = {
  compensationModel: "none",
  commissionPercent: "40",
  chairRentAmount: "0",
  chairRentPeriod: "month",
};

const emptyBarberFormData = {
  name: "",
  specialty: "",
  bio: "",
  avatar: "",
  email: "",
  color: defaultBarberColor,
  serviceIds: [] as number[],
  ...defaultBarberCompensationFormData,
};

function normalizeBarberColor(color?: string | null) {
  return color && /^#[0-9a-fA-F]{6}$/.test(color) ? color.toUpperCase() : defaultBarberColor;
}

function centsToEurosInputValue(cents?: number | null) {
  if (!cents) return "";
  return String(cents / 100).replace(".", ",");
}

function eurosInputToCents(value: string) {
  const normalized = value.replace(",", ".").trim();
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100);
}

function getBarberCompensationFormData(barber?: BarberListItem): BarberCompensationFormData {
  return {
    compensationModel: barber?.compensationModel || defaultBarberCompensationFormData.compensationModel,
    commissionPercent: barber?.commissionPercent != null
      ? String(barber.commissionPercent)
      : defaultBarberCompensationFormData.commissionPercent,
    chairRentAmount: barber?.chairRentCents != null
      ? centsToEurosInputValue(barber.chairRentCents)
      : defaultBarberCompensationFormData.chairRentAmount,
    chairRentPeriod: barber?.chairRentPeriod || defaultBarberCompensationFormData.chairRentPeriod,
  };
}

function getBarberCompensationPayload(data: BarberCompensationFormData) {
  if (data.compensationModel === "commission") {
    const parsedPercent = Number(data.commissionPercent.replace(",", "."));
    return {
      compensationModel: "commission" as const,
      commissionPercent: Number.isFinite(parsedPercent) ? Math.max(0, Math.min(100, parsedPercent)) : 0,
      chairRentCents: null,
      chairRentPeriod: null,
    };
  }

  if (data.compensationModel === "chair_rent") {
    return {
      compensationModel: "chair_rent" as const,
      commissionPercent: null,
      chairRentCents: eurosInputToCents(data.chairRentAmount),
      chairRentPeriod: data.chairRentPeriod,
    };
  }

  return {
    compensationModel: "none" as const,
    commissionPercent: null,
    chairRentCents: null,
    chairRentPeriod: null,
  };
}

function getCompensationSummary(barber: BarberListItem) {
  if (barber.compensationModel === "commission") {
    return `Comissão: ${barber.commissionPercent ?? 0}% dos serviços concluídos`;
  }

  if (barber.compensationModel === "chair_rent") {
    const periodLabel = barber.chairRentPeriod === "day"
      ? "dia trabalhado"
      : barber.chairRentPeriod === "week"
        ? "semana trabalhada"
        : "mês trabalhado";
    return `Aluguer de cadeira: ${formatCents(barber.chairRentCents || 0)} por ${periodLabel}`;
  }

  return "Sem cálculo financeiro no relatório";
}

function colorWithAlpha(color: string | undefined | null, alpha: number) {
  const normalized = normalizeBarberColor(color).replace("#", "");
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function isBarbersQuery(queryKey: readonly unknown[]) {
  return queryKey[0] === "/api/barbers";
}

function refreshBarbersCache(_updatedBarber?: BarberListCacheItem) {
  // A shared profile can have different visibility and services in each shop.
  // Refetch every affected cache using its own location instead of copying a response.
  return Promise.all([
    queryClient.invalidateQueries({ predicate: (query) => isBarbersQuery(query.queryKey) }),
    queryClient.invalidateQueries({ queryKey: ["/api/admin/available-barbers"] }),
    queryClient.invalidateQueries({ queryKey: ["/api/locations?purpose=booking"] }),
  ]);
}

function refreshBookableLocationsCache() {
  void queryClient.invalidateQueries({ queryKey: ["/api/locations?purpose=booking"] });
}

function getAllServiceIds(services?: ServiceListItem[]) {
  return (services || []).map((service) => service.id);
}

function normalizeServiceSelection(selectedServiceIds: number[], allServiceIds: number[]) {
  const allowedServiceIds = new Set(allServiceIds);
  return Array.from(new Set(selectedServiceIds)).filter((serviceId) => allowedServiceIds.has(serviceId));
}

function getEffectiveServiceSelection(
  explicitServiceIds: number[] | undefined,
  services?: ServiceListItem[],
) {
  const allServiceIds = getAllServiceIds(services);
  if (!explicitServiceIds) return allServiceIds;
  return explicitServiceIds.filter((serviceId) => allServiceIds.includes(serviceId));
}

function formatBarberServicesSummary(
  barber: { serviceIds?: number[] | null; allServicesAllowed?: boolean },
  services?: ServiceListItem[],
) {
  const allServices = services || [];
  const serviceIds = barber.serviceIds || [];
  if (allServices.length === 0 || serviceIds.length === 0) return "Sem serviços";
  if (serviceIds.length >= allServices.length) {
    return "Todos os serviços";
  }
  return `${serviceIds.length} ${serviceIds.length === 1 ? "serviço" : "serviços"}`;
}

function BarberServicesPicker({
  services,
  selectedServiceIds,
  onChange,
}: {
  services?: ServiceListItem[];
  selectedServiceIds: number[];
  onChange: (serviceIds: number[]) => void;
}) {
  const allServices = services || [];

  if (allServices.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-white/10 px-3 py-3 text-sm text-gray-500">
        Crie serviços antes de limitar a equipa.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div>
        <Label>Serviços que executa</Label>
        <p className="text-xs text-gray-500">Configuração exclusiva da loja em gestão. Pode selecionar todos, alguns ou nenhum.</p>
      </div>
      <div className="grid gap-2 rounded-lg border border-white/10 bg-background/50 p-3 sm:grid-cols-2">
        {allServices.map((service) => {
          const checked = selectedServiceIds.includes(service.id);
          return (
            <label
              key={service.id}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md border border-white/10 bg-white/[0.03] p-2 text-sm text-white transition-colors hover:bg-white/[0.06]",
                checked && "border-primary/40 bg-primary/10",
              )}
            >
              <Checkbox
                checked={checked}
                onCheckedChange={(value) => {
                  const next = value
                    ? Array.from(new Set([...selectedServiceIds, service.id]))
                    : selectedServiceIds.filter((serviceId) => serviceId !== service.id);
                  onChange(next);
                }}
                className="mt-0.5"
              />
              <span className="min-w-0">
                <span className="block truncate font-medium">{service.name}</span>
                {service.isVisible === false && <span className="block text-[11px] text-gray-500">Oculto no site</span>}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

function BarberCompensationFields({
  value,
  onChange,
}: {
  value: BarberCompensationFormData;
  onChange: (value: BarberCompensationFormData) => void;
}) {
  const setValue = (patch: Partial<BarberCompensationFormData>) => onChange({ ...value, ...patch });

  return (
    <div className="space-y-3 rounded-lg border border-white/10 bg-background/50 p-3">
      <div>
        <Label>Modelo financeiro — nesta loja</Label>
        <p className="text-xs text-gray-500">
          Esta regra entra em vigor a partir do momento em que guardar. O histórico anterior mantém a regra antiga no Excel.
        </p>
      </div>
      <Select
        value={value.compensationModel}
        onValueChange={(selected) => setValue({ compensationModel: selected as CompensationModel })}
      >
        <SelectTrigger className="border-white/10 bg-background text-white">
          <SelectValue placeholder="Escolher modelo" />
        </SelectTrigger>
        <SelectContent className="border-white/10 bg-card text-white">
          <SelectItem value="none">Sem cálculo financeiro</SelectItem>
          <SelectItem value="commission">Comissão percentual</SelectItem>
          <SelectItem value="chair_rent">Aluguer fixo de cadeira</SelectItem>
        </SelectContent>
      </Select>

      <div className="rounded-md border border-white/10 bg-white/[0.03] p-3 text-xs leading-relaxed text-gray-400">
        {value.compensationModel === "commission" ? (
          <span>
            O relatório calcula para o barbeiro a percentagem indicada sobre os serviços concluídos. A barbearia fica com o restante.
          </span>
        ) : value.compensationModel === "chair_rent" ? (
          <span>
            O barbeiro mantém a receita dos serviços concluídos e o relatório desconta o aluguer fixo uma vez por período trabalhado.
          </span>
        ) : (
          <span>
            O relatório mostra a receita da barbearia sem calcular pagamentos ao barbeiro.
          </span>
        )}
      </div>

      {value.compensationModel === "commission" ? (
        <div className="space-y-2">
          <Label>Percentagem do barbeiro (%)</Label>
          <Input
            type="number"
            min="0"
            max="100"
            step="1"
            inputMode="decimal"
            value={value.commissionPercent}
            onChange={(event) => setValue({ commissionPercent: event.target.value })}
            className="border-white/10 bg-background text-white"
          />
        </div>
      ) : null}

      {value.compensationModel === "chair_rent" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Valor do aluguer (€)</Label>
            <Input
              inputMode="decimal"
              value={value.chairRentAmount}
              onChange={(event) => setValue({ chairRentAmount: event.target.value })}
              className="border-white/10 bg-background text-white"
              placeholder="Ex.: 250"
            />
          </div>
          <div className="space-y-2">
            <Label>Periodicidade</Label>
            <Select
              value={value.chairRentPeriod}
              onValueChange={(selected) => setValue({ chairRentPeriod: selected as ChairRentPeriod })}
            >
              <SelectTrigger className="border-white/10 bg-background text-white">
                <SelectValue placeholder="Período" />
              </SelectTrigger>
              <SelectContent className="border-white/10 bg-card text-white">
                <SelectItem value="day">Por dia trabalhado</SelectItem>
                <SelectItem value="week">Por semana trabalhada</SelectItem>
                <SelectItem value="month">Por mês trabalhado</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function BarberColorField({
  value,
  onChange,
}: {
  value: string;
  onChange: (color: string) => void;
}) {
  const selectedColor = normalizeBarberColor(value);

  return (
    <div className="space-y-2">
      <Label>Cor na agenda</Label>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-background/50 p-3">
        {barberColorPalette.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={`Escolher ${color}`}
            className={cn(
              "h-8 w-8 rounded-full border-2 transition-transform hover:scale-105",
              selectedColor === color ? "border-white" : "border-white/15",
            )}
            style={{ backgroundColor: color }}
            onClick={() => onChange(color)}
          />
        ))}
        <Input
          type="color"
          value={selectedColor}
          onChange={(event) => onChange(normalizeBarberColor(event.target.value))}
          className="h-8 w-12 cursor-pointer border-white/10 bg-transparent p-1"
        />
        <span className="text-xs text-gray-400">{selectedColor}</span>
      </div>
    </div>
  );
}

function getFilenameFromContentDisposition(header: string | null) {
  if (!header) return null;

  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }

  const fallbackMatch = header.match(/filename="?([^";]+)"?/i);
  return fallbackMatch?.[1] || null;
}

const weekDays = [
  { id: 1, label: "Segunda", short: "Seg" },
  { id: 2, label: "Terça", short: "Ter" },
  { id: 3, label: "Quarta", short: "Qua" },
  { id: 4, label: "Quinta", short: "Qui" },
  { id: 5, label: "Sexta", short: "Sex" },
  { id: 6, label: "Sábado", short: "Sáb" },
  { id: 0, label: "Domingo", short: "Dom" },
];

function ConfirmAction({
  children,
  title,
  description,
  confirmLabel = "Confirmar",
  confirmClassName = "",
  onConfirm,
}: {
  children: React.ReactNode;
  title: string;
  description: string;
  confirmLabel?: string;
  confirmClassName?: string;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent className="border-white/10 bg-card text-white">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-gray-400">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-white/10 bg-background text-white hover:bg-white/10">
            Voltar
          </AlertDialogCancel>
          <AlertDialogAction className={confirmClassName} onClick={() => void onConfirm()}>
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function createDefaultAvailabilityForm(): AvailabilityForm {
  return {
    0: { isWorking: false, periods: [{ startTime: "09:00", endTime: "13:00" }] },
    1: { isWorking: true, periods: [{ startTime: "14:00", endTime: "20:00" }] },
    2: { isWorking: true, periods: [{ startTime: "09:00", endTime: "13:00" }, { startTime: "14:00", endTime: "20:00" }] },
    3: { isWorking: true, periods: [{ startTime: "09:00", endTime: "13:00" }, { startTime: "14:00", endTime: "20:00" }] },
    4: { isWorking: true, periods: [{ startTime: "09:00", endTime: "13:00" }, { startTime: "14:00", endTime: "20:00" }] },
    5: { isWorking: true, periods: [{ startTime: "09:00", endTime: "13:00" }, { startTime: "14:00", endTime: "20:00" }] },
    6: { isWorking: true, periods: [{ startTime: "09:00", endTime: "13:00" }, { startTime: "14:00", endTime: "19:00" }] },
  };
}

function createBlankAvailabilityForm(): AvailabilityForm {
  return weekDays.reduce((acc, day) => {
    acc[day.id] = { isWorking: false, periods: [{ startTime: "09:00", endTime: "13:00" }] };
    return acc;
  }, {} as AvailabilityForm);
}

function formatAvailabilitySummary(dayConfig?: { isWorking: boolean; periods: AvailabilityPeriod[] }) {
  if (!dayConfig?.isWorking) return "Fechada";
  return dayConfig.periods.map((period) => `${period.startTime}-${period.endTime}`).join(" / ");
}

function validateAvailabilityForm(form: AvailabilityForm) {
  const issues: string[] = [];

  for (const day of weekDays) {
    const dayConfig = form[day.id];
    if (!dayConfig?.isWorking) continue;

    const sortedPeriods = [...dayConfig.periods].sort((a, b) => a.startTime.localeCompare(b.startTime));

    sortedPeriods.forEach((period) => {
      if (!period.startTime || !period.endTime || period.endTime <= period.startTime) {
        issues.push(`${day.label}: verifique a hora de abertura e fecho.`);
      }
    });

    for (let index = 1; index < sortedPeriods.length; index += 1) {
      if (sortedPeriods[index].startTime < sortedPeriods[index - 1].endTime) {
        issues.push(`${day.label}: existem períodos sobrepostos.`);
        break;
      }
    }
  }

  return issues;
}

export default function Admin() {
  const [user, setUser] = useState<AdminUser | null>(null);
  const sessionExpiryHandledRef = useRef(false);
  const compactNavigation = useIsMobile();
  const [adminMenuOpen, setAdminMenuOpen] = useState(false);
  const adminMenuButton = useRef<HTMLButtonElement>(null);
  const [activeTab, setActiveTab] = useState(() => {
    try { return sessionStorage.getItem("barberbookings:admin-tab") || "dashboard"; }
    catch { return "dashboard"; }
  });
  useEffect(() => {
    try { sessionStorage.setItem("barberbookings:admin-tab", activeTab); } catch { /* browser storage unavailable */ }
  }, [activeTab]);
  const [isAddingBarber, setIsAddingBarber] = useState(false);
  const [isAddingService, setIsAddingService] = useState(false);
  const addBarberSubmissionRef = useRef(false);
  const [isCreatingBarber, setIsCreatingBarber] = useState(false);
  const addServiceSubmissionRef = useRef(false);
  const [isCreatingService, setIsCreatingService] = useState(false);
  const [barberFormData, setBarberFormData] = useState(emptyBarberFormData);
  const canDiscardNewBarber = useDiscardGuard(isAddingBarber, barberFormData);
  const [barberAvatarDrafts, setBarberAvatarDrafts] = useState<Record<number, string | null>>({});
  const [barberServiceDrafts, setBarberServiceDrafts] = useState<Record<number, number[]>>({});
  const [barberCompensationDrafts, setBarberCompensationDrafts] = useState<Record<number, BarberCompensationFormData>>({});
  const [savingBarberId, setSavingBarberId] = useState<number | null>(null);
  const savingBarberIdRef = useRef<number | null>(null);
  const [invitingBarberId, setInvitingBarberId] = useState<number | null>(null);
  const invitingBarberIdRef = useRef<number | null>(null);
  const [accessInviteBarber, setAccessInviteBarber] = useState<BarberListItem | null>(null);
  const [editingBarberId, setEditingBarberId] = useState<number | null>(null);
  const [showArchivedBarbers, setShowArchivedBarbers] = useState(false);
  const [barberRemovalCandidate, setBarberRemovalCandidate] = useState<BarberListItem | null>(null);
  const [futureRemovalAppointments, setFutureRemovalAppointments] = useState<AdminAppointment[]>([]);
  const [absenceConflict, setAbsenceConflict] = useState<{ barber: BarberListItem; appointments: AdminAppointment[] } | null>(null);
  const [barberReassignments, setBarberReassignments] = useState<Record<number, string>>({});
  const [isReassigningBarber, setIsReassigningBarber] = useState(false);
  const [serviceFormData, setServiceFormData] = useState<ServiceFormData>(emptyServiceFormData);
  const [servicePriceInput, setServicePriceInput] = useState("0");
  const canDiscardNewService = useDiscardGuard(isAddingService, [serviceFormData, servicePriceInput]);
  const [servicePriceError, setServicePriceError] = useState("");
  const [editServicePriceError, setEditServicePriceError] = useState<number | null>(null);
  const [editingServiceId, setEditingServiceId] = useState<number | null>(null);
  const [savingServiceId, setSavingServiceId] = useState<number | null>(null);
  const savingServiceIdRef = useRef<number | null>(null);
  const [serviceCategoryDrafts, setServiceCategoryDrafts] = useState<Record<number, number | null>>({});

  const [selectedDateFilter, setSelectedDateFilter] = useState<Date>(startOfToday());
  const [selectedBarberFilter, setSelectedBarberFilter] = useState<string>("all");
  const [selectedStatusFilter, setSelectedStatusFilter] = useState<AppointmentStatusFilter>("all");
  const [selectedAgendaStatusFilter, setSelectedAgendaStatusFilter] = useState<AppointmentStatusFilter>("booked");
  const [appointmentViewMode, setAppointmentViewMode] = useState<AppointmentViewMode>("day");
  const [dashboardDays, setDashboardDays] = useState("30");
  const [dashboardBarberFilter, setDashboardBarberFilter] = useState("all");
  const [isExporting, setIsExporting] = useState(false);
  const [exportDates, setExportDates] = useState({
    start: subDays(startOfToday(), 30),
    end: startOfToday(),
    barberId: "all"
  });
  const [expenseForm, setExpenseForm] = useState<BusinessExpenseForm>(() => ({
    ...defaultBusinessExpenseForm,
    expenseDate: startOfToday(),
  }));
  const [isSavingExpense, setIsSavingExpense] = useState(false);
  const savingExpenseRef = useRef(false);
  const recurringExpenseCreationKeyRef = useRef(crypto.randomUUID());
  const [deletingExpenseId, setDeletingExpenseId] = useState<number | null>(null);
  const deletingExpenseIdRef = useRef<number | null>(null);
  const [editingRecurringOccurrence, setEditingRecurringOccurrence] = useState<RecurringExpenseOccurrence | null>(null);
  const businessDashboardRef = useRef<HTMLDivElement>(null);
  const [selectedAppointment, setSelectedAppointment] = useState<AdminAppointment | null>(null);
  const activeLocationId = useActiveLocationId();
  useEffect(() => setEditingRecurringOccurrence(null), [activeLocationId]);
  const canViewTeamAgenda = canUseRuntimeCapability(
    user,
    "agenda.view_team",
    activeLocationId,
    (role) => role === "admin" || role === "barber",
  );
  const canCreateManualAppointment = canUseRuntimeCapability(
    user,
    "appointments.create_manual",
    activeLocationId,
    (role) => role === "admin",
  );
  const canBlockTime = canUseRuntimeCapability(
    user,
    "appointments.block_time",
    activeLocationId,
    (role) => role === "admin",
  );
  const canManageOwnAppointments = canUseRuntimeCapability(
    user,
    "appointments.manage_own",
    activeLocationId,
    (role) => role === "admin",
  );
  const canManageTeamAppointments = canUseRuntimeCapability(
    user,
    "appointments.manage_team",
    activeLocationId,
    (role) => role === "admin",
  );
  const canChangeOwnAppointmentStatus = canUseRuntimeCapability(
    user,
    "appointments.change_status_own",
    activeLocationId,
    (role) => role === "admin" || role === "barber",
  );
  const canChangeTeamAppointmentStatus = canUseRuntimeCapability(
    user,
    "appointments.change_status_team",
    activeLocationId,
    (role) => role === "admin",
  );
  const canViewOwnCustomers = canUseRuntimeCapability(
    user,
    "customers.view_own",
    activeLocationId,
    (role) => role === "admin" || role === "barber",
  );
  const canViewTeamCustomers = canUseRuntimeCapability(
    user,
    "customers.view_team",
    activeLocationId,
    (role) => role === "admin",
  );
  const canManageOwnCustomerNotes = canUseRuntimeCapability(
    user,
    "customers.notes_own",
    activeLocationId,
    (role) => role === "admin" || role === "barber",
  );
  const canManageTeamCustomerNotes = canUseRuntimeCapability(
    user,
    "customers.notes_team",
    activeLocationId,
    (role) => role === "admin",
  );
  const canViewOwnFinance = canUseRuntimeCapability(
    user,
    "finance.view_own",
    activeLocationId,
    (role) => role === "admin",
  );
  const canViewTeamFinance = canUseRuntimeCapability(
    user,
    "finance.view_team",
    activeLocationId,
    (role) => role === "admin",
  );
  const canExportOwnReports = canUseRuntimeCapability(
    user,
    "reports.export_own",
    activeLocationId,
    (role) => role === "admin" || role === "barber",
  );
  const canExportTeamReports = canUseRuntimeCapability(
    user,
    "reports.export_team",
    activeLocationId,
    (role) => role === "admin",
  );
  const canManageUsers = canUseRuntimeCapability(
    user,
    "users.manage",
    activeLocationId,
    (role) => role === "admin",
  );
  const canManageAccess = canUseRuntimeCapability(
    user,
    "access.manage",
    activeLocationId,
    (role) => role === "admin",
  );
  const usesCanonicalAuth = Boolean(user?.access && user.userId);
  const canViewTeam = canUseRuntimeCapability(user, "team.view", activeLocationId, (role) => role === "admin");
  const canManageTeamGlobal = canUseRuntimeCapability(user, "team.manage_global", activeLocationId, (role) => role === "admin");
  const canAssignTeamLocation = canUseRuntimeCapability(user, "team.assign_location", activeLocationId, (role) => role === "admin");
  const canManageCatalogGlobal = canUseRuntimeCapability(user, "catalog.manage_global", activeLocationId, (role) => role === "admin");
  const canManageCatalogLocation = canUseRuntimeCapability(user, "catalog.manage_location", activeLocationId, (role) => role === "admin");
  const canManageOwnHours = canUseRuntimeCapability(user, "hours.manage_own", activeLocationId, (role) => role === "admin");
  const canManageTeamHours = canUseRuntimeCapability(user, "hours.manage_team", activeLocationId, (role) => role === "admin");
  const canManageShopHours = canUseRuntimeCapability(user, "hours.manage_establishment", activeLocationId, (role) => role === "admin");
  const canManageExtras = canUseRuntimeCapability(user, "extras.manage", activeLocationId, (role) => role === "admin");
  const canManageExpenses = canUseRuntimeCapability(user, "finance.manage_expenses", activeLocationId, (role) => role === "admin");
  const canManageCompensation = canUseRuntimeCapability(user, "finance.manage_compensation", activeLocationId, (role) => role === "admin");
  const canManageLocations = canUseRuntimeCapability(user, "locations.manage", activeLocationId, (role) => role === "admin");
  const canViewAudit = canUseRuntimeCapability(user, "audit.view", activeLocationId, (role) => role === "admin");
  const canBlockCustomers = canUseRuntimeCapability(
    user,
    "customers.block",
    activeLocationId,
    (role) => role === "admin",
  );
  const canPromoteAvailability = user?.role === "admin";
  const canOpenTeamManagement = canViewTeam || canManageTeamGlobal || canAssignTeamLocation
    || canManageTeamHours || canManageOwnHours || canManageCompensation || canManageUsers;
  const canOpenCatalogManagement = canManageCatalogGlobal || canManageCatalogLocation;
  const canCreateProfessional = canManageTeamGlobal && canAssignTeamLocation
    && canManageCatalogLocation && canManageCompensation;
  const canEditProfessional = canManageTeamGlobal || canManageCatalogLocation || canManageCompensation;
  const canSeeCompensation = canViewTeamFinance || canManageCompensation;
  const operationalProfessionalId = user?.professionalId
    ?? (!user?.access && user?.role === "barber" ? user.id : null);
  const canUseOwnOrTeamFinance = canViewTeamFinance
    || (canViewOwnFinance && Boolean(operationalProfessionalId));
  const canUseOwnOrTeamReports = canExportTeamReports
    || (canExportOwnReports && Boolean(operationalProfessionalId));
  const canMoveAppointments = canManageOwnAppointments || canManageTeamAppointments;
  const usesOwnOperationalView = Boolean(
    operationalProfessionalId && !canManageTeamAppointments,
  );
  const [agendaWeekStart, setAgendaWeekStart] = useState(() => startOfWeek(startOfToday(), { weekStartsOn: 1 }));
  const agendaStartDate = format(agendaWeekStart, "yyyy-MM-dd");
  const agendaEndDate = format(addDays(agendaWeekStart, 6), "yyyy-MM-dd");
  const todayDateKey = format(startOfToday(), "yyyy-MM-dd");
  const todayIsInWeek = todayDateKey >= agendaStartDate && todayDateKey <= agendaEndDate;
  const agendaActive = activeTab === "dashboard";
  const appointmentQueryDate = appointmentViewMode === "day" ? format(selectedDateFilter, 'yyyy-MM-dd') : undefined;
  const { data: appointments, isLoading: isLoadingAppointments, isError: appointmentsError, dataUpdatedAt: appointmentsUpdatedAt } = useAppointments({
    enabled: user?.authorized === true && activeTab === "appointments",
    date: appointmentQueryDate,
    startDate: appointmentViewMode === "upcoming" ? todayDateKey : undefined,
    barberId: usesOwnOperationalView
      ? String(operationalProfessionalId)
      : (selectedBarberFilter === "all" ? undefined : selectedBarberFilter),
    refetchInterval: 15000,
  });
  const {
    data: weeklyAppointments, isLoading: isLoadingWeeklyAppointments,
    isError: weeklyError, dataUpdatedAt: weeklyUpdatedAt,
  } = useAppointments({
    enabled: user?.authorized === true && agendaActive,
    scope: canViewTeamAgenda ? "team" : undefined,
    startDate: agendaStartDate,
    endDate: agendaEndDate,
    refetchInterval: 15000,
  });
  const {
    data: todayAppointmentsOutsideWeek, isError: todayError, dataUpdatedAt: todayUpdatedAt,
  } = useAppointments({
    enabled: user?.authorized === true && agendaActive && !todayIsInWeek,
    scope: canViewTeamAgenda ? "team" : undefined,
    date: todayDateKey,
    refetchInterval: 15000,
  });
  const selectedAppointmentInActiveList = selectedAppointment !== null && (
    (agendaActive && weeklyAppointments?.some((appointment) => appointment.id === selectedAppointment.id))
    || (activeTab === "appointments" && appointments?.some((appointment) => appointment.id === selectedAppointment.id))
  );
  const { data: selectedAppointmentData } = useAppointments({
    enabled: user?.authorized === true && selectedAppointment !== null && !selectedAppointmentInActiveList,
    scope: canViewTeamAgenda ? "team" : undefined,
    appointmentId: selectedAppointment?.id,
    refetchInterval: selectedAppointment ? 15000 : false,
  });
  const { data: reassignmentAppointments } = useAppointments({
    enabled: user?.authorized === true && (barberRemovalCandidate !== null || absenceConflict !== null),
    scope: canViewTeamAgenda ? "team" : undefined,
    startDate: format(addDays(startOfToday(), -1), "yyyy-MM-dd"),
  });
  const {
    data: barbers,
    isLoading: isLoadingBarbers,
    isFetching: isFetchingBarbers,
    isError: isBarbersError,
  } = useBarbers({ enabled: user?.authorized === true, includeHidden: true });
  const activeBarbers = useMemo(
    () => (barbers || []).filter((barber) => barber.isVisible !== false),
    [barbers],
  );
  const archivedBarbers = useMemo(
    () => (barbers || []).filter((barber) => barber.isVisible === false),
    [barbers],
  );
  const {
    data: services,
    isLoading: isLoadingServices,
    isFetching: isFetchingServices,
    isError: isServicesError,
  } = useServices({ enabled: user?.authorized === true, includeHidden: true });
  const {
    data: serviceCategories = [],
    isLoading: isLoadingServiceCategories,
    isError: isServiceCategoriesError,
  } = useServiceCategories({ enabled: canOpenCatalogManagement && activeTab === "services" });
  // Only initial loads delay secondary panels. Background refreshes keep the
  // existing agenda and normal polling behaviour; errors also release the gate.
  const isLoadingAgenda = isLoadingWeeklyAppointments || isLoadingBarbers || isLoadingServices;
  const { data: blacklistEntries, isLoading: loadingBlacklist, isError: blacklistError } = useQuery<any[]>({
    queryKey: ["/api/admin/blacklist", { locationId: activeLocationId }],
    enabled: canBlockCustomers,
  });
  const { data: auditLogs, isLoading: isLoadingAuditLogs } = useQuery<AuditLogItem[]>({
    queryKey: ["/api/admin/audit-logs", { locationId: activeLocationId }],
    enabled: canViewAudit && agendaActive && !isLoadingAgenda,
    refetchInterval: 60000,
  });
  const { data: multiLocationConfig, isError: isRuntimeConfigError } = useRuntimeConfig({ enabled: user?.authorized === true });
  const canManageSingleLocation = canManageLocations
    && multiLocationConfig?.singleLocationManagementEnabled === true;
  const bookingSlotIntervalMinutes = multiLocationConfig?.bookingSlotIntervalMinutes
    ?? DEFAULT_BOOKING_SLOT_INTERVAL_MINUTES;
  const { data: availableLocations = [] } = useQuery<ShopLocation[]>({
    queryKey: ["/api/account/locations"],
    enabled: user?.authorized === true,
  });
  const activeLocation = availableLocations.find((location) => location.id === activeLocationId)
    ?? availableLocations.find((location) => location.isDefault)
    ?? availableLocations[0];
  const agendaBlocksQuery = useAgendaBlocks(activeLocation?.id, user?.authorized === true && agendaActive && canViewTeamAgenda);
  const activeBookingLocations = useMemo(
    () => availableLocations.filter((location) => location.isActive),
    [availableLocations],
  );
  const preferredManualBookingLocation = activeBookingLocations.find((location) => location.id === activeLocationId)
    ?? activeBookingLocations.find((location) => location.isDefault)
    ?? activeBookingLocations[0];
  const showManualBookingLocationSelector = Boolean(
    multiLocationConfig?.enabled && activeBookingLocations.length >= 2,
  );
  useEffect(() => {
    if (!activeLocation) return;
    if (availableLocations.some((location) => location.id === activeLocationId)) return;
    setActiveLocationId(activeLocation.id);
  }, [activeLocation, activeLocationId, availableLocations]);
  const canViewCommunications = (canViewTeamAgenda && canViewTeamCustomers)
    || (canViewOwnCustomers && canUseRuntimeCapability(user, "agenda.view_own", activeLocationId, (role) => role === "barber"));
  const communicationAlerts = useAppointmentCommunicationAlerts(
    user?.authorized === true && canViewCommunications && multiLocationConfig !== undefined
      && (!multiLocationConfig.enabled || activeLocationId === activeLocation?.id),
    activeLocationId,
    [user?.role, user?.id].join(":"),
  );
  const communicationAlertIds = useMemo(
    () => new Set(communicationAlerts.data?.map(({ appointmentId }) => appointmentId)),
    [communicationAlerts.data],
  );
  const { data: allAvailabilityRows, isError: isBarberAvailabilityError } = useBarberAvailability({ enabled: user?.authorized === true, includeSpecialHours: true });
  const { data: shopAvailabilityRows, isError: isShopAvailabilityError } = useShopAvailability({ includeSpecialHours: true });
  const { data: dashboardData, isLoading: isLoadingDashboard } = useQuery<DashboardData>({
    queryKey: ["/api/admin/dashboard", dashboardDays, dashboardBarberFilter, user?.role, user?.professionalId ?? user?.id, { locationId: activeLocationId }],
    enabled: user?.authorized === true && canUseOwnOrTeamFinance && agendaActive && !isLoadingAgenda,
    queryFn: async () => {
      const params = new URLSearchParams({ days: dashboardDays });
      if (dashboardBarberFilter !== "all") {
        params.set("barberId", dashboardBarberFilter);
      }

      const res = await apiFetch(`/api/admin/dashboard?${params.toString()}`, {
        headers: locationHeaders(activeLocationId),
      });
      if (!res.ok) throw new Error("Não foi possível carregar o dashboard.");
      return res.json();
    },
  });
  const expensesUrl = useMemo(() => {
    const params = new URLSearchParams({
      startDate: format(exportDates.start, "yyyy-MM-dd"),
      endDate: format(exportDates.end, "yyyy-MM-dd"),
      category: "all",
    });
    return `/api/admin/expenses?${params.toString()}`;
  }, [exportDates.start, exportDates.end]);
  const { data: businessExpenses = [], isLoading: isLoadingExpenses } = useQuery<BusinessExpense[]>({
    queryKey: [expensesUrl, { locationId: activeLocationId }],
    enabled: user?.authorized === true && canManageExpenses && activeTab === "reports",
  });
  const exportBarberOptionsUrl = useMemo(() => {
    const params = new URLSearchParams({
      startDate: format(exportDates.start, "yyyy-MM-dd"),
      endDate: format(exportDates.end, "yyyy-MM-dd"),
    });
    return `/api/admin/export/barbers?${params.toString()}`;
  }, [exportDates.start, exportDates.end]);
  const { data: exportBarberOptions } = useQuery<ExportBarberOptions>({
    queryKey: [exportBarberOptionsUrl, { locationId: activeLocationId }],
    enabled: user?.authorized === true && canExportTeamReports && activeTab === "reports",
    queryFn: async () => {
      const response = await apiFetch(exportBarberOptionsUrl);
      if (!response.ok) throw new Error("Não foi possível carregar os barbeiros do relatório.");
      return response.json();
    },
  });
  useEffect(() => {
    if (!exportBarberOptions || exportDates.barberId === "all") return;
    const selectedBarberId = Number(exportDates.barberId);
    const isAvailable = [...exportBarberOptions.active, ...exportBarberOptions.historical]
      .some((barber) => barber.id === selectedBarberId);
    if (!isAvailable) {
      setExportDates((current) => ({ ...current, barberId: "all" }));
    }
  }, [exportBarberOptions, exportDates.barberId]);
  const businessExpensesTotalCents = useMemo(
    () => businessExpenses.reduce((total, expense) => total + expense.amountCents, 0),
    [businessExpenses],
  );
  const keepBusinessDashboardInView = () => {
    window.requestAnimationFrame(() => {
      businessDashboardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  const handleDashboardDaysChange = (value: string) => {
    setDashboardDays(value);
    keepBusinessDashboardInView();
  };
  const handleDashboardBarberChange = (value: string) => {
    setDashboardBarberFilter(value);
    keepBusinessDashboardInView();
  };
  const appointmentList = useMemo(() => {
    const list = Array.isArray(appointments) ? (appointments as AdminAppointment[]) : [];
    const visibleAppointments = appointmentViewMode === "upcoming"
      ? list.filter((appointment) => new Date(appointment.startTime).getTime() >= startOfToday().getTime() && !["cancelled", "late_cancelled"].includes(appointment.status))
      : list;

    return [...visibleAppointments].sort(
      (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime(),
    );
  }, [appointments, appointmentViewMode]);
  // Apply the customer list filter only to the view, never to occupancy or reassignment.
  const customerAppointments = useMemo(() => {
    const now = Date.now();
    return appointmentList.filter((item) => isOperationalAdminAppointment(item) &&
      (appointmentViewMode === "day" || (item.status === "booked" && Date.parse(item.startTime) >= now)));
  }, [appointmentList, appointmentViewMode, appointmentsUpdatedAt, activeTab]);
  const listStatus = appointmentViewMode === "day" ? selectedStatusFilter : "all";
  const filteredAppointmentList = useMemo(
    () => listStatus === "all" ? customerAppointments : customerAppointments.filter((item) => item.status === listStatus),
    [customerAppointments, listStatus],
  );
  const agendaAppointmentList = useMemo(() => {
    const list = Array.isArray(weeklyAppointments) ? (weeklyAppointments as AdminAppointment[]) : [];
    return [...list].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  }, [weeklyAppointments]);
  const communicationAppointments = useMemo(() => new Map(
    [...appointmentList, ...agendaAppointmentList].map((appointment) => [appointment.id, appointment]),
  ), [appointmentList, agendaAppointmentList]);
  const filteredAgendaAppointmentList = useMemo(() => {
    return agendaAppointmentList.filter((appointment) => {
      const matchesBarber = selectedBarberFilter === "all" || String(appointment.barberId) === selectedBarberFilter;
      const matchesStatus = selectedAgendaStatusFilter === "all"
        || appointment.status === selectedAgendaStatusFilter;
      return matchesBarber && matchesStatus;
    });
  }, [agendaAppointmentList, selectedAgendaStatusFilter, selectedBarberFilter]);
  const appointmentsForToday = todayIsInWeek ? agendaAppointmentList : (todayAppointmentsOutsideWeek ?? []) as AdminAppointment[];
  const summaryMissing = !(todayIsInWeek ? weeklyAppointments : todayAppointmentsOutsideWeek) || !services || !barbers;
  const summaryFailed = (todayIsInWeek ? weeklyError : todayError) || isServicesError || isBarbersError;
  // A refresh can return identical rows after the next appointment has started or ended.
  const summaryUpdatedAt = todayIsInWeek ? weeklyUpdatedAt : todayUpdatedAt;
  const todaySummary = useMemo<TodaySummary>(() => {
    const now = new Date();
    const todayKey = format(startOfToday(), "yyyy-MM-dd");
    const todayAppointments = Array.from(new Map(appointmentsForToday.map(appointment => [appointment.id, appointment])).values()).filter((appointment) => {
      const matchesDay = format(parseISO(appointment.startTime), "yyyy-MM-dd") === todayKey;
      const matchesBarber = selectedBarberFilter === "all" || String(appointment.barberId) === selectedBarberFilter;
      return matchesDay && matchesBarber && isOperationalAdminAppointment(appointment);
    });
    const bookedToday = todayAppointments.filter((appointment) => appointment.status === "booked");
    const nextAppointment = bookedToday.find((appointment) => parseISO(appointment.startTime).getTime() >= now.getTime()) || null;

    return {
      booked: bookedToday.length,
      completed: todayAppointments.filter(appointment => appointment.status === "completed").length,
      cancelled: todayAppointments.filter(appointment => appointment.status === "cancelled" || appointment.status === "late_cancelled").length,
      noShows: todayAppointments.filter(appointment => appointment.status === "no_show").length,
      delayed: bookedToday.filter((appointment) => {
        const start = parseISO(appointment.startTime);
        const end = getAdminAppointmentEnd(appointment);
        return start < now && end >= now;
      }).length,
      probableNoShows: bookedToday.filter((appointment) => getAdminAppointmentEnd(appointment) < now).length,
      projectedRevenueCents: todayAppointments
        .filter((appointment) => appointment.status === "booked" || appointment.status === "completed")
        .reduce((total, appointment) => total + getAppointmentServicePriceCents(appointment, services), 0),
      nextAppointment,
    };
  }, [appointmentsForToday, selectedBarberFilter, services, summaryUpdatedAt, todayDateKey]);
  const selectedAppointmentDetails = useMemo(() => {
    if (!selectedAppointment) return null;
    const candidates = [...(agendaActive ? agendaAppointmentList : []), ...(activeTab === "appointments" ? appointmentList : []), ...((selectedAppointmentData ?? []) as AdminAppointment[])];
    return candidates.find((appointment) => appointment.id === selectedAppointment.id) || selectedAppointment;
  }, [agendaActive, activeTab, agendaAppointmentList, appointmentList, selectedAppointmentData, selectedAppointment]);
  const selectedAppointmentIsOwn = Boolean(
    selectedAppointmentDetails
    && operationalProfessionalId
    && selectedAppointmentDetails.barberId === operationalProfessionalId,
  );
  const canEditSelectedAppointment = canManageTeamAppointments
    || (canManageOwnAppointments && selectedAppointmentIsOwn);
  const canChangeSelectedAppointmentStatus = canChangeTeamAppointmentStatus
    || (canChangeOwnAppointmentStatus && selectedAppointmentIsOwn);
  const canViewSelectedAppointmentCustomer = canViewTeamCustomers
    || (canViewOwnCustomers && selectedAppointmentIsOwn);
  const canManageSelectedAppointmentNotes = canManageTeamCustomerNotes
    || (canManageOwnCustomerNotes && selectedAppointmentIsOwn);
  const selectedAppointmentLocationLogoUrl = selectedAppointmentDetails?.locationId
    ? availableLocations.find((location) => location.id === selectedAppointmentDetails.locationId)?.logoUrl
    : null;
  const updateStatus = useUpdateAppointmentStatus();
  const appointmentMutationRef = useRef<AppointmentMutationPendingAction | null>(null);
  const [pendingAppointmentAction, setPendingAppointmentAction] = useState<AppointmentMutationPendingAction | null>(null);
  const { toast } = useToast();

  const [agendaBlockRequest, setAgendaBlockRequest] = useState<AgendaBlockRequest | null>(null);
  const [isBlocking, setIsBlocking] = useState(false);
  const blockSubmissionRef = useRef(false);
  const [isSubmittingBlock, setIsSubmittingBlock] = useState(false);
  const [blockAvailabilitySession, setBlockAvailabilitySession] = useState(0);
  const [blockData, setBlockData] = useState<AppointmentBlockData>({
    locationId: activeLocationId,
    barberId: "",
    serviceId: "",
    serviceMode: "existing",
    customServiceName: "",
    customDurationMinutes: "30",
    existingServicePrice: "",
    customServicePrice: "",
    extras: [],
    times: [],
    name: "",
    phone: "900000000",
    phoneCountryCode: "PT",
    email: "",
    date: startOfToday(),
    endDate: startOfToday(),
    isMultiDay: false,
    isManualBooking: false,
    allowOutsideHours: false,
    hasSpecialTerms: false,
    isAlreadyCompleted: false,
    paymentMethod: "pending",
    isRecurring: false,
    recurringWeeks: "2",
    recurringMonths: "6",
  });
  const [manualBookingCompletionNow, setManualBookingCompletionNow] = useState(() => Date.now());
  const blockLocationId = blockData.isManualBooking
    ? (blockData.locationId ?? preferredManualBookingLocation?.id ?? activeLocationId)
    : activeLocationId;
  const blockLocation = availableLocations.find((location) => location.id === blockLocationId)
    ?? (blockData.isManualBooking ? undefined : activeLocation);
  const usesIndependentManualLocationData = Boolean(
    blockData.isManualBooking
    && (showManualBookingLocationSelector || blockLocationId !== activeLocationId),
  );
  const shouldLoadManualLocationData = Boolean(
    canCreateManualAppointment && isBlocking && usesIndependentManualLocationData && blockLocationId,
  );
  const manualLocationBarbersQuery = useBarbers({
    enabled: shouldLoadManualLocationData,
    includeHidden: true,
    locationId: blockLocationId ?? undefined,
  });
  const manualLocationServicesQuery = useServices({
    enabled: shouldLoadManualLocationData,
    includeHidden: true,
    locationId: blockLocationId ?? undefined,
  });
  const manualLocationBarberAvailabilityQuery = useBarberAvailability({ includeSpecialHours: true,
    enabled: shouldLoadManualLocationData,
    locationId: blockLocationId ?? undefined,
  });
  const manualLocationShopAvailabilityQuery = useShopAvailability({ includeSpecialHours: true,
    enabled: shouldLoadManualLocationData,
    locationId: blockLocationId ?? null,
  });
  const manualLocationBlacklistQuery = useQuery<any[]>({
    queryKey: ["/api/admin/blacklist", { locationId: blockLocationId }],
    enabled: shouldLoadManualLocationData && canBlockCustomers,
    queryFn: async () => {
      const response = await apiFetch("/api/admin/blacklist", {
        headers: locationHeaders(blockLocationId),
      });
      if (!response.ok) throw new Error("Não foi possível carregar a lista de bloqueio desta localização.");
      return response.json();
    },
  });
  const manualLocationBarbers = useMemo(
    () => (manualLocationBarbersQuery.data || []).filter((barber) => barber.isVisible !== false),
    [manualLocationBarbersQuery.data],
  );
  const blockBarbers = usesIndependentManualLocationData ? manualLocationBarbers : activeBarbers;
  const blockServices = usesIndependentManualLocationData ? manualLocationServicesQuery.data : services;
  const blockAvailabilityRows = usesIndependentManualLocationData
    ? manualLocationBarberAvailabilityQuery.data
    : allAvailabilityRows;
  const blockShopAvailabilityRows = usesIndependentManualLocationData
    ? manualLocationShopAvailabilityQuery.data
    : shopAvailabilityRows;
  const manualBookingBlacklistEntries = usesIndependentManualLocationData
    ? manualLocationBlacklistQuery.data
    : blacklistEntries;
  const blockAppointmentDate = format(blockData.date, "yyyy-MM-dd");
  const {
    data: blockAppointments,
  } = useAppointments({
    enabled: user?.authorized === true && isBlocking && Boolean(blockData.barberId),
    scope: "busy",
    date: blockAppointmentDate,
    barberId: blockData.barberId || undefined,
    locationId: blockLocationId ?? undefined,
    cacheVersion: blockAvailabilitySession,
    refetchInterval: 10000,
  });
  const blockAppointmentList = useMemo(
    () => Array.isArray(blockAppointments) ? (blockAppointments as AdminAppointment[]) : [],
    [blockAppointments],
  );
  const hasLoadedBlockAppointments = !blockData.barberId || Array.isArray(blockAppointments);
  const {
    data: extraDefinitions = [],
    isLoading: isLoadingExtraDefinitions,
    isFetching: isFetchingExtraDefinitions,
    isError: isExtraDefinitionsError,
  } = useExtras({
    enabled: canCreateManualAppointment && isBlocking && blockData.isManualBooking,
    locationId: blockLocationId ?? undefined,
  });
  const activeManualBookingExtras = useMemo(
    () => extraDefinitions.filter((extra) => extra.isActive),
    [extraDefinitions],
  );
  const isLoadingManualBookingLocationData = shouldLoadManualLocationData && (
    manualLocationBarbersQuery.isFetching
    || manualLocationServicesQuery.isFetching
    || manualLocationBarberAvailabilityQuery.isFetching
    || manualLocationShopAvailabilityQuery.isFetching
    || manualLocationBlacklistQuery.isFetching
    || isFetchingExtraDefinitions
  );
  const hasManualBookingLocationDataError = shouldLoadManualLocationData && (
    manualLocationBarbersQuery.isError
    || manualLocationServicesQuery.isError
    || manualLocationBarberAvailabilityQuery.isError
    || manualLocationShopAvailabilityQuery.isError
    || manualLocationBlacklistQuery.isError
    || isExtraDefinitionsError
  );

  const [loginData, setLoginData] = useState({ username: "", password: "" });
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [blacklistForm, setBlacklistForm] = useState({ phone: "", email: "" });
  const [blacklistPhoneCountryCode, setBlacklistPhoneCountryCode] = useState<PhoneCountryCode>("PT");
  const [pendingBlacklistAction, setPendingBlacklistAction] = useState<PendingBlacklistAction | null>(null);
  const [pendingManualBookingBlacklistWarning, setPendingManualBookingBlacklistWarning] = useState<PendingManualBookingBlacklistWarning | null>(null);
  const [isSubmittingBlacklist, setIsSubmittingBlacklist] = useState(false);
  const [isResolvingManualBookingBlacklistWarning, setIsResolvingManualBookingBlacklistWarning] = useState(false);
  const [shopAvailabilityForm, setShopAvailabilityForm] = useState<AvailabilityForm>(() => createDefaultAvailabilityForm());
  const [savedShopHours, setSavedShopHours] = useState<AvailabilityForm>();
  const [isSavingShopAvailability, setIsSavingShopAvailability] = useState(false);
  const [customerHistory, setCustomerHistory] = useState<any | null>(null);
  const [historyAppointment, setHistoryAppointment] = useState<AdminAppointment | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [customerNotes, setCustomerNotes] = useState("");
  const [isSavingCustomerNotes, setIsSavingCustomerNotes] = useState(false);
  const historyRequestIdRef = useRef(0);

  useEffect(() => {
    // Never carry an unfinished operation into another shop, including a change in another tab.
    setSelectedBarberFilter("all");
    setDashboardBarberFilter("all");
    setExportDates((current) => ({ ...current, barberId: "all" }));
    setSelectedAppointment(null);
    setEditingBarberId(null);
    setEditingServiceId(null);
    setIsAddingBarber(false);
    setIsAddingService(false);
    setBarberFormData(emptyBarberFormData);
    setBarberAvatarDrafts({});
    setBarberCompensationDrafts({});
    setServiceFormData(emptyServiceFormData);
    setServicePriceInput("0");
    setServicePriceError("");
    setEditServicePriceError(null);
    setIsBlocking(false);
    historyRequestIdRef.current += 1;
    setIsHistoryOpen(false);
    setHistoryAppointment(null);
    setHistoryError(null);
    setBarberRemovalCandidate(null);
    setAbsenceConflict(null);
    setBarberServiceDrafts({});
    setPendingManualBookingBlacklistWarning(null);
    setBlockData((current) => ({
      ...current,
      locationId: activeLocationId,
      barberId: "",
      serviceId: "",
      serviceMode: "existing",
      customServiceName: "",
      customDurationMinutes: "30",
      existingServicePrice: "",
      customServicePrice: "",
      extras: [],
      times: [],
      hasSpecialTerms: false,
      isAlreadyCompleted: false,
      paymentMethod: "pending",
    }));
  }, [activeLocationId]);

  function showRequiredField(id: string, message: string) {
    const input = document.getElementById(id) as HTMLInputElement | null;
    input?.focus();
    input?.setCustomValidity(message);
    input?.reportValidity();
    input?.setCustomValidity("");
  }

  const handleAddBarber = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addBarberSubmissionRef.current) return;
    if (!barberFormData.name.trim()) return showRequiredField("create-barber-name", "Indique o nome.");
    if (!barberFormData.specialty.trim()) return showRequiredField("create-barber-specialty", "Indique a especialidade.");
    addBarberSubmissionRef.current = true;
    setIsCreatingBarber(true);
    try {
      const allServiceIds = getAllServiceIds(services);
      await apiRequest("POST", "/api/barbers", {
        ...barberFormData,
        avatar: barberFormData.avatar || null,
        color: normalizeBarberColor(barberFormData.color),
        serviceIds: normalizeServiceSelection(barberFormData.serviceIds, allServiceIds),
        ...getBarberCompensationPayload(barberFormData),
      });
      await refreshBarbersCache();
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      setIsAddingBarber(false);
      setBarberFormData(emptyBarberFormData);
      toast({ title: "Sucesso", description: "Barbeiro adicionado com sucesso." });
    } catch (err: any) {
      toast({ title: "Erro", description: err.message || "Erro ao adicionar barbeiro.", variant: "destructive" });
    } finally {
      addBarberSubmissionRef.current = false;
      setIsCreatingBarber(false);
    }
  };

  const handleAddService = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addServiceSubmissionRef.current) return;
    if (!serviceFormData.name.trim()) return showRequiredField("create-service-name", "Indique o nome.");
    const price = parseServicePriceInput(servicePriceInput);
    if (price === null) {
      setServicePriceError("Indique um preço válido, igual ou superior a 0 €, com até duas casas decimais.");
      document.getElementById("create-service-price")?.focus();
      return;
    }
    addServiceSubmissionRef.current = true;
    setIsCreatingService(true);
    try {
      const payload = {
        ...serviceFormData,
        price,
        agendaLabel: getAgendaLabelPayload(serviceFormData.agendaLabel),
      };
      const response = await apiRequest("POST", "/api/services", payload);
      const createdService = await response.json().catch(() => null);
      await rollbackServiceIfAgendaLabelFailed(createdService, payload.agendaLabel);
      queryClient.invalidateQueries({ queryKey: ["/api/services"] });
      queryClient.invalidateQueries({ queryKey: ["/api/service-categories"] });
      refreshBookableLocationsCache();
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      setIsAddingService(false);
      setServiceFormData(emptyServiceFormData);
      setServicePriceInput("0"); setServicePriceError("");
      toast({ title: "Sucesso", description: "Serviço adicionado com sucesso." });
    } catch (err: any) {
      toast({ title: "Erro", description: err.message || "Erro ao adicionar serviço.", variant: "destructive" });
    } finally {
      addServiceSubmissionRef.current = false;
      setIsCreatingService(false);
    }
  };

  const handleExport = async () => {
    setIsExporting(true);
    try {
      if (exportDates.start > exportDates.end) {
        toast({
          title: "Datas inválidas",
          description: "A data de início não pode ser posterior à data de fim.",
          variant: "destructive",
        });
        return;
      }

      const exportBarberId = !canExportTeamReports && operationalProfessionalId
        ? String(operationalProfessionalId)
        : exportDates.barberId;
      const url = `/api/admin/export?startDate=${format(exportDates.start, 'yyyy-MM-dd')}&endDate=${format(exportDates.end, 'yyyy-MM-dd')}&barberId=${exportBarberId}`;
      const response = await apiFetch(url);

      if (!response.ok) {
        const errorBody = await response.json().catch(() => null);
        throw new Error(errorBody?.message || "Falha ao gerar o relatório.");
      }

      const blob = await response.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = getFilenameFromContentDisposition(response.headers.get("Content-Disposition")) || "Relatório.xlsx";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(downloadUrl);
      toast({ title: "Sucesso", description: "O relatório foi descarregado." });
    } catch (err: any) {
      toast({ title: "Erro", description: err.message || "Falha ao gerar o relatório.", variant: "destructive" });
    } finally {
      setIsExporting(false);
    }
  };

  const invalidateExpensesQueries = () => {
    void queryClient.invalidateQueries({
      predicate: (query) => {
        const key = query.queryKey[0];
        return typeof key === "string" && key.startsWith("/api/admin/expenses");
      },
    });
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingExpenseRef.current) return;
    const amountCents = eurosInputToCents(expenseForm.amount);

    if (!expenseForm.description.trim()) {
      toast({ title: "Descrição em falta", description: "Indique a descrição da despesa.", variant: "destructive" });
      return;
    }

    if (amountCents <= 0) {
      toast({ title: "Valor em falta", description: "Indique um valor superior a zero.", variant: "destructive" });
      return;
    }

    savingExpenseRef.current = true;
    setIsSavingExpense(true);
    try {
      const isRecurringSeries = multiLocationConfig?.recurringExpensesEnabled === true
        && expenseForm.recurrence !== "once";
      await apiRequest("POST", isRecurringSeries ? "/api/admin/expense-series" : "/api/admin/expenses", {
        category: expenseForm.category,
        description: expenseForm.description.trim(),
        amountCents,
        ...(isRecurringSeries
          ? { startDate: format(expenseForm.expenseDate, "yyyy-MM-dd") }
          : { expenseDate: format(expenseForm.expenseDate, "yyyy-MM-dd") }),
        recurrence: expenseForm.recurrence,
        notes: expenseForm.notes.trim() || null,
        ...(isRecurringSeries ? { idempotencyKey: recurringExpenseCreationKeyRef.current } : {}),
      });
      if (isRecurringSeries) recurringExpenseCreationKeyRef.current = crypto.randomUUID();
      setExpenseForm({
        ...defaultBusinessExpenseForm,
        expenseDate: startOfToday(),
      });
      invalidateExpensesQueries();
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/expense-series"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Sucesso", description: "Despesa registada." });
    } catch (err: any) {
      toast({ title: "Erro", description: err.message || "Erro ao registar despesa.", variant: "destructive" });
    } finally {
      savingExpenseRef.current = false;
      setIsSavingExpense(false);
    }
  };

  const handleDeleteExpense = async (expense: BusinessExpense) => {
    if (deletingExpenseIdRef.current !== null) return;
    deletingExpenseIdRef.current = expense.id;
    setDeletingExpenseId(expense.id);
    try {
      await apiRequest("DELETE", `/api/admin/expenses/${expense.id}`);
      invalidateExpensesQueries();
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Sucesso", description: "Despesa removida." });
    } catch (err: any) {
      toast({ title: "Erro", description: err.message || "Erro ao remover despesa.", variant: "destructive" });
    } finally {
      deletingExpenseIdRef.current = null;
      setDeletingExpenseId(null);
    }
  };

  const checkAuth = async () => {
    try {
      const res = await apiFetch("/api/admin/me");
      if (res.ok) {
        const data = await res.json();
        sessionExpiryHandledRef.current = false;
        setUser(data);
      } else {
        setUser({ authorized: false, role: "" });
      }
    } catch {
      setUser({ authorized: false, role: "" });
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoggingIn(true);
    try {
      const res = await apiFetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(loginData),
      });
      if (res.ok) {
        const data = await res.json();
        sessionExpiryHandledRef.current = false;
        setUser({
          authorized: true,
          role: data.role,
          id: data.id,
          userId: data.userId,
          professionalId: data.professionalId,
          access: data.access,
          name: data.name,
          email: data.email,
        });
        queryClient.invalidateQueries();
        toast({ title: "Bem-vindo", description: data.message === "Login efetuado com sucesso" ? "Sessão iniciada com sucesso" : data.message });
      } else {
        const data = await res.json().catch(() => null);
        toast({ title: "Erro", description: data?.message || "Utilizador ou palavra-passe incorretos.", variant: "destructive" });
      }
    } catch {
      toast({ title: "Erro", description: "Não foi possível iniciar sessão.", variant: "destructive" });
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch("/api/admin/logout", { method: "POST" });
    } finally {
      queryClient.clear();
      setSelectedAppointment(null);
      setUser({ authorized: false, role: "" });
    }
  };

  const availabilityRowsToForm = (rows: any[], openField: "isWorking" | "isOpen" = "isWorking") => {
    if (!rows || rows.length === 0) return createDefaultAvailabilityForm();

    const form = createBlankAvailabilityForm();
    weekDays.forEach((day) => {
      const dayRows = rows.filter((row) => row.dayOfWeek === day.id);
      if (dayRows.length === 0) return;

      const openRows = dayRows.filter((row) => row[openField] !== false);
      if (openRows.length === 0) {
        form[day.id].isWorking = false;
        form[day.id].periods = [{
          startTime: dayRows[0]?.startTime || "09:00",
          endTime: dayRows[0]?.endTime || "13:00",
        }];
        return;
      }

      form[day.id].isWorking = true;
      form[day.id].periods = openRows.map((row) => ({
        startTime: row.startTime || "09:00",
        endTime: row.endTime || "13:00",
      }));
    });

    return form;
  };

  const buildAvailabilityRows = (form: AvailabilityForm) => {
    const rows = [];

    for (const day of weekDays) {
      const dayConfig = form[day.id] || {
        isWorking: false,
        periods: [{ startTime: "09:00", endTime: "13:00" }],
      };

      if (!dayConfig.isWorking) {
        rows.push({
          dayOfWeek: day.id,
          startTime: "09:00",
          endTime: "13:00",
          isWorking: false,
        });
        continue;
      }

      const validPeriods = dayConfig.periods.filter(
        (period) => period.startTime && period.endTime && period.endTime > period.startTime,
      );

      if (validPeriods.length !== dayConfig.periods.length || validPeriods.length === 0) {
        throw new Error(`Verifique os horários de ${day.label}.`);
      }

      rows.push(...validPeriods.map((period) => ({
        dayOfWeek: day.id,
        startTime: period.startTime,
        endTime: period.endTime,
        isWorking: true,
      })));
    }

    return rows;
  };

  // Closed days do not submit their editable time ranges.
  const shopHoursChanged = !!savedShopHours && weekDays.some(({ id }) =>
    formatAvailabilitySummary(shopAvailabilityForm[id]) !== formatAvailabilitySummary(savedShopHours[id]),
  );

  const hoursLocation = useRef(activeLocationId);
  useEffect(() => {
    const switched = hoursLocation.current !== activeLocationId;
    hoursLocation.current = activeLocationId;
    if (switched) {
      setSavedShopHours(undefined);
      setShopAvailabilityForm(createDefaultAvailabilityForm());
    }
    // A refresh (e.g. after editing a special day) must not replace a draft in this shop.
    if (!shopAvailabilityRows || (!switched && shopHoursChanged)) return;
    const saved = availabilityRowsToForm(shopAvailabilityRows.filter((row: ShopAvailabilityRow) => !row.dateKey), "isOpen");
    setSavedShopHours(saved);
    setShopAvailabilityForm(saved);
  }, [shopAvailabilityRows, activeLocationId]);

  const savingHours = useRef(false);
  const canSwitchShop = () => !savingHours.current && confirmDiscard(shopHoursChanged);

  const handleSaveShopAvailability = async () => {
    if (savingHours.current) return;
    savingHours.current = true;
    setIsSavingShopAvailability(true);
    try {
      const issues = validateAvailabilityForm(shopAvailabilityForm);
      if (issues.length > 0) {
        throw new Error(issues[0]);
      }

      const rows = buildAvailabilityRows(shopAvailabilityForm).map((row) => ({
        dayOfWeek: row.dayOfWeek,
        startTime: row.startTime,
        endTime: row.endTime,
        isOpen: row.isWorking,
      }));

      await apiRequest("PATCH", "/api/shop/availability", rows);
      setSavedShopHours(shopAvailabilityForm);
      queryClient.invalidateQueries({ queryKey: ["/api/shop/availability"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Sucesso", description: "Horário da barbearia atualizado." });
    } catch (err: any) {
      toast({ title: "Erro", description: err.message || "Não foi possível guardar o horário da barbearia.", variant: "destructive" });
    } finally {
      savingHours.current = false;
      setIsSavingShopAvailability(false);
    }
  };

  const updateShopDay = (
    dayId: number,
    updater: (dayConfig: { isWorking: boolean; periods: AvailabilityPeriod[] }) => { isWorking: boolean; periods: AvailabilityPeriod[] },
  ) => {
    const dayConfig = shopAvailabilityForm[dayId] || {
      isWorking: false,
      periods: [{ startTime: "09:00", endTime: "13:00" }],
    };
    setShopAvailabilityForm({
      ...shopAvailabilityForm,
      [dayId]: updater(dayConfig),
    });
  };

  const updateShopPeriod = (dayId: number, periodIndex: number, patch: Partial<AvailabilityPeriod>) => {
    updateShopDay(dayId, (dayConfig) => {
      const periods = [...dayConfig.periods];
      periods[periodIndex] = { ...periods[periodIndex], ...patch };
      return { ...dayConfig, periods };
    });
  };

  const shopAvailabilityIssues = useMemo(
    () => validateAvailabilityForm(shopAvailabilityForm),
    [shopAvailabilityForm],
  );

  const openScheduleBlockDialog = (
    mode: "exception" | "manual",
    barberId?: string,
    date?: Date,
    time?: string,
  ) => {
    const initialTimes = time && (
      mode === "exception" || isClockTimeAligned(time, bookingSlotIntervalMinutes)
    ) ? [time] : [];
    setBlockData((current) => ({
      ...current,
      locationId: mode === "manual"
        ? (preferredManualBookingLocation?.id ?? activeLocationId)
        : activeLocationId,
      barberId: barberId || current.barberId,
      serviceId: "",
      serviceMode: "existing",
      customServiceName: "",
      customDurationMinutes: "30",
      existingServicePrice: "",
      customServicePrice: "",
      extras: [],
      times: initialTimes,
      name: "",
      phone: mode === "manual" ? "" : "900000000",
      phoneCountryCode: "PT",
      email: "",
      date: date || current.date,
      endDate: date || current.endDate,
      isMultiDay: false,
      isManualBooking: mode === "manual",
      allowOutsideHours: false,
      hasSpecialTerms: false,
      isAlreadyCompleted: false,
      paymentMethod: "pending",
      isRecurring: false,
    }));
    if (mode === "manual") {
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/extras"] });
    }
    setBlockAvailabilitySession((current) => current + 1);
    setManualBookingCompletionNow(Date.now());
    setIsBlocking(true);
  };

  const openExceptionDialog = (barberId?: string, date?: Date, time?: string) => {
    if (activeLocation?.id) setAgendaBlockRequest({ locationId: activeLocation.id, barberId, date, time });
  };

  const getAgendaSelectedBarberId = () => {
    if (usesOwnOperationalView && operationalProfessionalId) {
      return String(operationalProfessionalId);
    }
    return selectedBarberFilter !== "all" ? selectedBarberFilter : undefined;
  };

  const openAgendaExceptionDialog = (date?: Date) => {
    openExceptionDialog(getAgendaSelectedBarberId(), date);
  };

  const openManualBookingDialog = (date?: Date, time?: string) => {
    openScheduleBlockDialog("manual", getAgendaSelectedBarberId(), date, time);
  };

  const openManualBookingAtSlot = (date: Date, time: string, barberId?: number) => {
    openScheduleBlockDialog("manual", barberId ? String(barberId) : getAgendaSelectedBarberId(), date, time);
  };

  const handleManualBookingLocationChange = (locationId: number) => {
    if (blockData.locationId === locationId) return;
    setPendingManualBookingBlacklistWarning(null);
    setBlockAvailabilitySession((current) => current + 1);
    setBlockData((current) => ({
      ...current,
      locationId,
      barberId: "",
      serviceId: "",
      serviceMode: "existing",
      customServiceName: "",
      customDurationMinutes: "30",
      existingServicePrice: "",
      customServicePrice: "",
      extras: [],
      times: [],
      allowOutsideHours: false,
      hasSpecialTerms: false,
      isAlreadyCompleted: false,
      paymentMethod: "pending",
      isRecurring: false,
    }));
  };

  const [move, setMove] = useState<MoveDraft | null>(null);
  useEffect(() => { setMove(null); }, [activeLocationId]);
  const handleMoveAppointment = (appointment: AdminAppointment, date?: Date, time?: string, barberId?: number) => {
    if (!canMoveAppointments || appointment.canManage === false || appointment.status !== "booked"
      || (!canManageTeamAppointments && (appointment.barberId !== operationalProfessionalId ||
        (barberId != null && barberId !== appointment.barberId)))) return;
    if (appointment.locationId && activeLocationId && appointment.locationId !== activeLocationId) return;
    setSelectedAppointment(null);
    setMove({ appointment: moveSource(appointment, services), date, time, barberId: barberId ?? appointment.barberId });
  };

  const handleCreateBarberInvite = async (barber: any) => {
    if (invitingBarberIdRef.current !== null) return false;
    invitingBarberIdRef.current = barber.id;
    setInvitingBarberId(barber.id);
    try {
      const res = await apiRequest("POST", `/api/barbers/${barber.id}/invite`, {});
      const data = await res.json();

      try {
        await navigator.clipboard?.writeText(data.inviteUrl);
      } catch {
        // Clipboard can fail on non-HTTPS local previews; the link is still shown in the toast.
      }

      toast({
        title: "Convite criado",
        description: `Link copiado para enviar a ${barber.name}: ${data.inviteUrl}`,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/barbers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      return true;
    } catch (err: any) {
      toast({ title: "Erro", description: err.message || "Não foi possível criar o convite.", variant: "destructive" });
      return false;
    } finally {
      invitingBarberIdRef.current = null;
      setInvitingBarberId(null);
    }
  };

  const loadCustomerHistory = async (appointment: AdminAppointment) => {
    const requestId = ++historyRequestIdRef.current;
    setIsLoadingHistory(true);
    setHistoryError(null);
    setCustomerHistory(null);
    setCustomerNotes("");
    try {
      const locationId = appointment.locationId ?? activeLocationId;
      const res = await apiFetch(
        `/api/admin/customers/history?appointmentId=${appointment.id}`,
        locationId ? { headers: locationHeaders(locationId) } : undefined,
      );
      if (!res.ok) {
        const responseBody = await res.json().catch(() => null);
        const requestError = new Error(responseBody?.message || "Não foi possível carregar o histórico do cliente.") as Error & {
          status?: number;
          code?: unknown;
        };
        requestError.status = res.status;
        requestError.code = responseBody?.code;
        throw requestError;
      }
      const data = await res.json();
      if (historyRequestIdRef.current !== requestId) return;
      setCustomerHistory(data);
      setCustomerNotes(data.notes?.notes || "");
    } catch (err: any) {
      if (historyRequestIdRef.current !== requestId) return;
      console.error("Customer history request failed", {
        status: err?.status,
        code: err?.code,
        message: err?.message,
      });
      setHistoryError("Não foi possível carregar o histórico.");
    } finally {
      if (historyRequestIdRef.current === requestId) setIsLoadingHistory(false);
    }
  };

  const openCustomerHistory = (appointment: AdminAppointment) => {
    setHistoryAppointment(appointment);
    setIsHistoryOpen(true);
    void loadCustomerHistory(appointment);
  };

  const handleSaveCustomerNotes = async () => {
    if (!historyAppointment || (!customerHistory?.customer?.phone && !customerHistory?.customer?.email)) return;
    setIsSavingCustomerNotes(true);
    try {
      const locationId = historyAppointment?.locationId ?? activeLocationId;
      const res = await apiRequest("PATCH", "/api/admin/customers/notes", {
        appointmentId: historyAppointment.id,
        notes: customerNotes,
      }, locationId ? { headers: locationHeaders(locationId) } : undefined);
      const savedNote = await res.json();
      setCustomerHistory({
        ...customerHistory,
        notes: {
          notes: savedNote.notes,
          updatedAt: savedNote.updatedAt,
        },
      });
      setCustomerNotes(savedNote.notes || "");
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Notas guardadas", description: "As preferências do cliente foram atualizadas." });
    } catch (err: any) {
      toast({ title: "Erro", description: err.message || "Não foi possível guardar as notas.", variant: "destructive" });
    } finally {
      setIsSavingCustomerNotes(false);
    }
  };

  const getBarberName = (id: number) => {
    if (!barbers && isLoadingBarbers) return "A carregar...";
    return barbers?.find(b => b.id === id)?.name || "Desconhecido";
  };
  const getServiceName = (id?: number | null) => {
    if (!id) return "Serviço indisponível";
    if (!services && isLoadingServices) return "A carregar...";
    return services?.find(s => s.id === id)?.name || "Serviço indisponível";
  };
  const getStatusLabel = (status: string) => ({
    booked: "Marcada",
    completed: "Concluída",
    cancelled: "Cancelada",
    late_cancelled: "Cancelamento tardio",
    no_show: "Falta",
  }[status] || status);
  const getStatusClass = (status: string) => ({
    booked: "text-blue-300 border-blue-400/20 bg-blue-500/10",
    completed: "text-green-300 border-green-400/20 bg-green-500/10",
    cancelled: "text-red-300 border-red-400/20 bg-red-500/10",
    late_cancelled: "text-orange-300 border-orange-400/20 bg-orange-500/10",
    no_show: "text-rose-300 border-rose-400/20 bg-rose-500/10",
  }[status] || "text-gray-300 border-white/10 bg-white/5");

  const removeBarber = async (barber: BarberListItem) => {
    const response = await apiRequest("DELETE", `/api/barbers/${barber.id}`);
    const result = await response.json().catch(() => null);
    await refreshBarbersCache();
    queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
    queryClient.invalidateQueries({ queryKey: ["/api/appointments"] });
    queryClient.invalidateQueries({ queryKey: ["/api/appointments/public"] });
    if (selectedBarberFilter === String(barber.id)) setSelectedBarberFilter("all");
    if (dashboardBarberFilter === String(barber.id)) setDashboardBarberFilter("all");
    toast({ title: "Sucesso", description: result?.message || "Barbeiro removido." });
  };

  const updateBarberVisibility = async (barber: BarberListItem, isVisible: boolean) => {
    const response = await apiRequest("PATCH", `/api/barbers/${barber.id}`, { isVisible });
    const updatedBarber = await response.json();
    await refreshBarbersCache(updatedBarber);
    queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
    queryClient.invalidateQueries({ queryKey: ["/api/appointments"] });
    queryClient.invalidateQueries({ queryKey: ["/api/appointments/public"] });
    if (!isVisible && selectedBarberFilter === String(barber.id)) setSelectedBarberFilter("all");
    if (!isVisible && dashboardBarberFilter === String(barber.id)) setDashboardBarberFilter("all");
    toast({
      title: "Sucesso",
      description: isVisible
        ? "Barbeiro reativado e visível na operação."
        : "Barbeiro arquivado. Não aparece no site nem recebe novas reservas.",
    });
  };

  const openBarberRemovalFlow = async (barber: BarberListItem) => {
    const response = await apiRequest("GET", `/api/barbers/${barber.id}/future-appointments`);
    const futureAppointments = (await response.json()) as AdminAppointment[];
    if (futureAppointments.length === 0) {
      await removeBarber(barber);
      return;
    }

    setBarberRemovalCandidate(barber);
    setFutureRemovalAppointments(futureAppointments);
    setBarberReassignments({});
  };

  const getCompatibleReplacementBarbers = (
    appointment: AdminAppointment,
    sourceBarberId = barberRemovalCandidate?.id,
  ) => {
    return (barbers || []).filter((barber) =>
      barber.id !== sourceBarberId &&
      barber.isVisible !== false &&
      canBarberPerformService(barber, appointment.serviceId) &&
      canReassignAppointmentToBarber(appointment, barber.id)
    );
  };

  const getReassignmentCandidateAppointments = () => {
    const appointmentsById = new Map<number, AdminAppointment>();
    [
      ...agendaAppointmentList,
      ...appointmentList,
      ...((reassignmentAppointments ?? []) as AdminAppointment[]),
      ...futureRemovalAppointments,
      ...(absenceConflict?.appointments ?? []),
    ].forEach((appointment) => {
      appointmentsById.set(appointment.id, appointment);
    });
    return Array.from(appointmentsById.values());
  };

  const appointmentsOverlap = (first: AdminAppointment, second: AdminAppointment) => {
    const firstStart = parseISO(first.startTime).getTime();
    const firstEnd = firstStart + Math.max(15, first.durationMinutes || 30) * 60000;
    const secondStart = parseISO(second.startTime).getTime();
    const secondEnd = secondStart + Math.max(15, second.durationMinutes || 30) * 60000;
    return firstStart < secondEnd && firstEnd > secondStart;
  };

  const canReassignAppointmentToBarber = (
    appointment: AdminAppointment,
    barberId: number,
    proposedAssignments: Record<number, string> = barberReassignments,
  ) => {
    if (!reassignmentAppointments) return false;
    const appointmentStart = parseISO(appointment.startTime);
    const startMinutes = timeToMinutes(format(appointmentStart, "HH:mm"));
    const durationMinutes = Math.max(15, appointment.durationMinutes || 30);
    const endMinutes = startMinutes + durationMinutes;
    const dayOfWeek = appointmentStart.getDay();

    const fitsSchedule = getEffectivePeriodsForBarber({
      barberId,
      dayOfWeek,
      dateKey: format(appointmentStart, "yyyy-MM-dd"),
      shopAvailabilityRows: (shopAvailabilityRows as ShopAvailabilityRow[] | undefined) ?? [],
      availabilityRows: (allAvailabilityRows as AvailabilityRow[] | undefined) ?? [],
    }).some((period) => startMinutes >= period.start && endMinutes <= period.end);

    if (!fitsSchedule) return false;

    return !getReassignmentCandidateAppointments().some((candidate) => {
      if (candidate.id === appointment.id || candidate.status !== "booked") return false;
      const assignedBarberId = proposedAssignments[candidate.id]
        ? Number(proposedAssignments[candidate.id])
        : candidate.barberId;
      return assignedBarberId === barberId && appointmentsOverlap(appointment, candidate);
    });
  };

  const handleBulkReassignmentChange = (barberId: string) => {
    const replacement = barbers?.find((barber) => String(barber.id) === barberId);
    if (!replacement) return;

    setBarberReassignments((current) => {
      const next = { ...current };
      futureRemovalAppointments.forEach((appointment) => {
        if (
          canBarberPerformService(replacement, appointment.serviceId) &&
          canReassignAppointmentToBarber(appointment, replacement.id, next)
        ) {
          next[appointment.id] = barberId;
        }
      });
      return next;
    });
  };

  const closeBarberRemovalFlow = () => {
    setBarberRemovalCandidate(null);
    setFutureRemovalAppointments([]);
    setBarberReassignments({});
    setIsReassigningBarber(false);
  };

  const closeAbsenceConflictFlow = () => {
    setAbsenceConflict(null);
    setBarberReassignments({});
    setIsReassigningBarber(false);
  };

  const handleReassignFutureAppointmentsAndRemoveBarber = async () => {
    if (!barberRemovalCandidate) return;

    const missingAppointment = futureRemovalAppointments.find((appointment) => !barberReassignments[appointment.id]);
    if (missingAppointment) {
      toast({
        title: "Falta escolher barbeiro",
        description: `Escolha um novo barbeiro para ${missingAppointment.customerName}.`,
        variant: "destructive",
      });
      return;
    }

    setIsReassigningBarber(true);
    try {
      for (const appointment of futureRemovalAppointments) {
        const newBarberId = Number(barberReassignments[appointment.id]);
        const response = await apiRequest("PATCH", `/api/appointments/${appointment.id}`, { barberId: newBarberId, expectedEditRevision: appointment.editRevision });
        applySavedAppointments(queryClient, [await response.json()], activeLocation?.timezone || "Europe/Lisbon");
      }

      await removeBarber(barberRemovalCandidate);
      closeBarberRemovalFlow();
      toast({
        title: "Marcações reatribuídas",
        description: "As marcações futuras foram passadas para outro barbeiro.",
      });
    } catch (err: any) {
      toast({
        title: "Não foi possível reatribuir",
        description: err.message || "Confirme os horários e tente novamente.",
        variant: "destructive",
      });
      setIsReassigningBarber(false);
    }
  };

  const handleReassignAbsenceConflictsAndCreateAbsence = async () => {
    if (!absenceConflict) return;

    const missingAppointment = absenceConflict.appointments.find((appointment) => !barberReassignments[appointment.id]);
    if (missingAppointment) {
      toast({
        title: "Falta escolher barbeiro",
        description: `Escolha um novo barbeiro para ${missingAppointment.customerName}.`,
        variant: "destructive",
      });
      return;
    }

    setIsReassigningBarber(true);
    try {
      for (const appointment of absenceConflict.appointments) {
        const newBarberId = Number(barberReassignments[appointment.id]);
        const response = await apiRequest("PATCH", `/api/appointments/${appointment.id}`, { barberId: newBarberId, expectedEditRevision: appointment.editRevision });
        applySavedAppointments(queryClient, [await response.json()], activeLocation?.timezone || "Europe/Lisbon");
      }

      setAbsenceConflict(null);
      setBarberReassignments({});
      setIsReassigningBarber(false);
      await handleBlockTime({ skipBlacklistCheck: true });
    } catch (err: any) {
      toast({
        title: "Não foi possível reatribuir",
        description: err.message || "Confirme os horários e tente novamente.",
        variant: "destructive",
      });
      setIsReassigningBarber(false);
    }
  };

  const handleStatusChange = (
    appointmentId: number,
    status: AppointmentStatus,
    options?: { onSuccess?: () => void; paymentMethod?: AppointmentPaymentMethod },
  ) => {
    if (appointmentMutationRef.current || selectedAppointment?.id !== appointmentId) return;

    const pendingAction: AppointmentMutationPendingAction = {
      appointmentId,
      status,
      paymentMethod: options?.paymentMethod,
    };
    appointmentMutationRef.current = pendingAction;
    setPendingAppointmentAction(pendingAction);

    updateStatus.mutate(
      { id: appointmentId, status, expectedEditRevision: selectedAppointment.editRevision, expectedStatus: "booked", paymentMethod: options?.paymentMethod },
      {
        onSuccess: () => {
          toast({ title: "Atualizado", description: `Estado alterado para ${getStatusLabel(status).toLowerCase()}.` });
          queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
          options?.onSuccess?.();
        },
        onError: (error: any) => {
          toast({ title: "Erro", description: error.message || "Não foi possível atualizar a marcação.", variant: "destructive" });
        },
        onSettled: () => {
          appointmentMutationRef.current = null;
          setPendingAppointmentAction(null);
        },
      },
    );
  };

  const handleBlockCustomer = async (appointment: AdminAppointment) => {
    await apiRequest("POST", "/api/admin/blacklist", {
      phone: appointment.customerPhone,
      email: appointment.customerEmail,
      reason: `Faltou à marcação de ${format(parseISO(appointment.startTime), "dd/MM/yyyy HH:mm")}`,
    });
    toast({ title: "Sucesso", description: "Cliente adicionado à lista de bloqueio." });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/blacklist"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
  };

  const handleAddBlacklistEntry = async () => {
    const phone = blacklistForm.phone;
    const email = blacklistForm.email;
    const normalizedPhone = normalizeSupportedPhone(phone, blacklistPhoneCountryCode);
    const normalizedEmail = normalizeEmail(email);

    if (!phone.trim()) {
      toast({ title: "Erro", description: "O telemóvel é obrigatório.", variant: "destructive" });
      return;
    }

    if (!normalizedPhone) {
      toast({ title: "Telemóvel inválido", description: supportedPhoneValidationMessage, variant: "destructive" });
      return;
    }

    if (!isValidOptionalEmail(email)) {
      toast({ title: "Email inválido", description: emailValidationMessage, variant: "destructive" });
      return;
    }

    await apiRequest("POST", "/api/admin/blacklist", {
      phone: normalizedPhone,
      email: normalizedEmail || undefined,
      reason: "Bloqueio manual pelo administrador",
    });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/blacklist"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
    setBlacklistForm({ phone: "", email: "" });
    setBlacklistPhoneCountryCode("PT");
    toast({ title: "Sucesso", description: "Cliente adicionado à lista de bloqueio." });
  };

  const refreshBlacklistData = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/admin/blacklist"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
  };

  const submitBlacklistEntryWithFutureCheck = async (
    payload: { phone: string; email?: string; reason: string },
    options?: { cancelFutureAppointments?: boolean; clearForm?: boolean },
  ) => {
    setIsSubmittingBlacklist(true);
    try {
      const response = await apiFetch("/api/admin/blacklist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          cancelFutureAppointments: options?.cancelFutureAppointments,
          expectedAppointments: options?.cancelFutureAppointments
            ? pendingBlacklistAction?.futureAppointments.map(({ id, editRevision }) => ({ id, editRevision })) : undefined,
        }),
      });
      const responseBody = await response.json().catch(() => ({}));

      if (response.status === 409 && responseBody?.code === "CUSTOMER_HAS_FUTURE_APPOINTMENTS") {
        setPendingBlacklistAction({
          ...payload,
          futureAppointments: responseBody.futureAppointments || [],
        });
        return true;
      }

      if (!response.ok) {
        throw new Error(responseBody?.message || "Não foi possível bloquear o cliente.");
      }

      const cancelledCount = Array.isArray(responseBody?.cancelledAppointments)
        ? responseBody.cancelledAppointments.length
        : 0;

      refreshBlacklistData();
      setPendingBlacklistAction(null);
      if (options?.clearForm) {
        setBlacklistForm({ phone: "", email: "" });
        setBlacklistPhoneCountryCode("PT");
      }

      toast({
        title: responseBody?.alreadyBlacklisted ? "Cliente já bloqueado" : "Cliente bloqueado",
        description: responseBody?.alreadyBlacklisted
          ? "Este contacto já se encontrava na lista de bloqueio. Não foi criado um duplicado."
          : cancelledCount > 0
          ? `${cancelledCount} marcação(ões) futura(s) foram cancelada(s).`
          : "Cliente adicionado à lista de bloqueio.",
      });
      return true;
    } catch (err: any) {
      toast({
        title: "Erro",
        description: err.message || "Não foi possível bloquear o cliente.",
        variant: "destructive",
      });
      return false;
    } finally {
      setIsSubmittingBlacklist(false);
    }
  };

  const handleBlockCustomerWithFutureCheck = async (appointment: AdminAppointment) => {
    return submitBlacklistEntryWithFutureCheck({
      phone: appointment.customerPhone,
      email: appointment.customerEmail || undefined,
      reason: `Faltou à marcação de ${format(parseISO(appointment.startTime), "dd/MM/yyyy HH:mm")}`,
    });
  };

  const handleAddBlacklistEntryWithFutureCheck = async () => {
    const phone = blacklistForm.phone;
    const email = blacklistForm.email;
    const normalizedPhone = normalizeSupportedPhone(phone, blacklistPhoneCountryCode);
    const normalizedEmail = normalizeEmail(email);

    if (!phone.trim()) {
      toast({ title: "Erro", description: "O telemóvel é obrigatório.", variant: "destructive" });
      return;
    }

    if (!normalizedPhone) {
      toast({ title: "Telemóvel inválido", description: supportedPhoneValidationMessage, variant: "destructive" });
      return;
    }

    if (!isValidOptionalEmail(email)) {
      toast({ title: "Email inválido", description: emailValidationMessage, variant: "destructive" });
      return;
    }

    await submitBlacklistEntryWithFutureCheck({
      phone: normalizedPhone,
      email: normalizedEmail || undefined,
      reason: "Bloqueio manual pelo administrador",
    }, { clearForm: true });
  };

  // WeeklyAgenda filters the visible columns. Keep the picker and booking forms complete.
  const weeklyAgendaBarberOptions = activeBarbers;

  const dayAppointmentSummary = useMemo(() => {
    const operational = appointmentList.filter(isOperationalAdminAppointment);
    return {
      total: operational.length,
      booked: operational.filter((appointment) => appointment.status === "booked").length,
      completed: operational.filter((appointment) => appointment.status === "completed").length,
      risk: operational.filter((appointment) => appointment.status === "no_show" || appointment.status === "late_cancelled").length,
    };
  }, [appointmentList]);

  useEffect(() => {
    const handleUnauthorized = () => {
      if (sessionExpiryHandledRef.current) return;

      sessionExpiryHandledRef.current = true;
      queryClient.clear();
      setSelectedAppointment(null);
      setUser({ authorized: false, role: "" });
      toast({
        title: "Sessão terminada",
        description: "Inicie sessão novamente para continuar.",
        variant: "destructive",
      });
    };

    window.addEventListener(API_UNAUTHORIZED_EVENT, handleUnauthorized);
    checkAuth();

    return () => {
      window.removeEventListener(API_UNAUTHORIZED_EVENT, handleUnauthorized);
    };
  }, []);

  const isDayClosed = (date: Date) => {
    const day = date.getDay();
    return periodsForShop({
      dayOfWeek: day,
      dateKey: format(date, "yyyy-MM-dd"),
      shopAvailabilityRows: (blockShopAvailabilityRows as ShopAvailabilityRow[] | undefined) ?? [],
    }).length === 0;
  };

  const isTimeAvailableForDay = (date: Date, timeStr: string, duration = 30, barberId?: string) => {
    const day = date.getDay();
    const [hours, minutes] = timeStr.split(':').map(Number);
    const startMinutes = hours * 60 + minutes;
    const endMinutes = startMinutes + duration;

    const periods = barberId
      ? getEffectivePeriodsForBarber({
          barberId: Number(barberId),
          dayOfWeek: day,
          dateKey: format(date, "yyyy-MM-dd"),
          shopAvailabilityRows: (blockShopAvailabilityRows as ShopAvailabilityRow[] | undefined) ?? [],
          availabilityRows: (blockAvailabilityRows as AvailabilityRow[] | undefined) ?? [],
        })
      : periodsForShop({
          dayOfWeek: day,
          dateKey: format(date, "yyyy-MM-dd"),
          shopAvailabilityRows: (blockShopAvailabilityRows as ShopAvailabilityRow[] | undefined) ?? [],
        });

    return periods.some((period: any) => startMinutes >= period.start && endMinutes <= period.end);
  };

  const selectedBlockBarber = blockBarbers.find((barber) => String(barber.id) === blockData.barberId);
  const manualBookingServices = useMemo(() => {
    const serviceList = (blockServices || []).filter((service) => service.isVisible !== false);
    if (!blockData.barberId) return serviceList;
    return serviceList.filter((service) => canBarberPerformService(selectedBlockBarber, service.id));
  }, [blockData.barberId, blockServices, selectedBlockBarber]);

  useEffect(() => {
    if (!blockData.isManualBooking || blockData.serviceMode !== "existing" || !blockData.serviceId) return;
    if (manualBookingServices.some((service) => String(service.id) === blockData.serviceId)) return;

    setBlockData((current) => ({
      ...current,
      serviceId: "",
      times: [],
    }));
  }, [blockData.isManualBooking, blockData.serviceId, blockData.serviceMode, manualBookingServices]);

  const parsedCustomBlockDuration = Number(blockData.customDurationMinutes);
  const selectedBlockDuration = blockData.isManualBooking && blockData.hasSpecialTerms && blockData.serviceMode === "custom"
    ? Number.isInteger(parsedCustomBlockDuration) && parsedCustomBlockDuration > 0
      ? parsedCustomBlockDuration
      : 30
    : blockData.isManualBooking && blockData.serviceId
      ? blockServices?.find((service) => String(service.id) === blockData.serviceId)?.duration ?? 30
      : 30;

  const manualBookingTimeOptions = useMemo(() => [
    ...createClockAlignedTimeOptions({
      startMinute: 9 * 60,
      endMinuteExclusive: 13 * 60,
      intervalMinutes: bookingSlotIntervalMinutes,
    }),
    ...createClockAlignedTimeOptions({
      startMinute: 14 * 60,
      endMinuteExclusive: 20 * 60,
      intervalMinutes: bookingSlotIntervalMinutes,
    }),
  ], [bookingSlotIntervalMinutes]);
  const manualBookingOutsideHoursTimeOptions = useMemo(() => createClockAlignedTimeOptions({
    startMinute: 6 * 60,
    endMinuteExclusive: 23 * 60,
    intervalMinutes: bookingSlotIntervalMinutes,
  }), [bookingSlotIntervalMinutes]);

  const blockLocationTimeZone = blockLocation?.timezone || "Europe/Lisbon";
  const createBlockStartTime = (date: Date, timeStr: string) =>
    calendarTimeInTimeZone(date, timeStr, blockLocationTimeZone);
  const canCreateManualBookingAsCompleted = Boolean(
    blockData.isManualBooking &&
    !blockData.isRecurring &&
    blockData.times.length === 1 &&
    canCompleteAppointment({
      startTime: createBlockStartTime(blockData.date, blockData.times[0] || "00:00"),
      durationMinutes: selectedBlockDuration,
    }, new Date(manualBookingCompletionNow)),
  );
  const getAppointmentServiceName = (appointment: AdminAppointment) => resolveAppointmentServiceName(
    appointment,
    new Map((services || []).map((service) => [service.id, service.name])),
  );

  useEffect(() => {
    if (blockData.serviceMode !== "custom") return;
    if (blockData.hasSpecialTerms && !blockData.isRecurring) return;

    setBlockData((current) => current.serviceMode === "custom"
      ? {
          ...current,
          serviceMode: "existing",
          customServiceName: "",
          customDurationMinutes: "30",
          existingServicePrice: "",
          customServicePrice: "",
        }
      : current);
  }, [blockData.hasSpecialTerms, blockData.isRecurring, blockData.serviceMode]);

  useEffect(() => {
    if (!isBlocking || !blockData.isManualBooking) return;
    setManualBookingCompletionNow(Date.now());
    const intervalId = window.setInterval(
      () => setManualBookingCompletionNow(Date.now()),
      30_000,
    );
    return () => window.clearInterval(intervalId);
  }, [blockData.isManualBooking, isBlocking]);

  useEffect(() => {
    if (canCreateManualBookingAsCompleted) return;
    if (!blockData.isAlreadyCompleted && blockData.paymentMethod === "pending") return;
    setBlockData((current) => ({
      ...current,
      isAlreadyCompleted: false,
      paymentMethod: "pending",
    }));
  }, [
    blockData.isAlreadyCompleted,
    blockData.paymentMethod,
    canCreateManualBookingAsCompleted,
  ]);

  const availableBlockTimes = useMemo(() => {
    if (!blockData.barberId || !hasLoadedBlockAppointments) return [];
    const barberId = Number(blockData.barberId);

    const timeOptions = blockData.isManualBooking
      ? blockData.allowOutsideHours ? manualBookingOutsideHoursTimeOptions : manualBookingTimeOptions
      : blockTimeOptions;

    return timeOptions.filter((time) => {
      if (!blockData.allowOutsideHours && !isTimeAvailableForDay(blockData.date, time, selectedBlockDuration, blockData.barberId)) {
        return false;
      }

      return !hasAppointmentIntervalConflict({
        appointments: blockAppointmentList,
        barberId,
        startTime: createBlockStartTime(blockData.date, time),
        durationMinutes: selectedBlockDuration,
      });
    });
  }, [
    blockAvailabilityRows,
    blockAppointmentList,
    blockData.barberId,
    blockData.date,
    blockData.allowOutsideHours,
    blockData.isManualBooking,
    blockLocationTimeZone,
    hasLoadedBlockAppointments,
    manualBookingOutsideHoursTimeOptions,
    manualBookingTimeOptions,
    selectedBlockDuration,
    blockShopAvailabilityRows,
  ]);
  const availableBlockTimesKey = availableBlockTimes.join("|");
  const selectedBlockTimesKey = blockData.times.join("|");

  useEffect(() => {
    if (!blockData.barberId || !hasLoadedBlockAppointments) return;

    setBlockData((current) => {
      const availableTimes = new Set(availableBlockTimes);
      const validTimes = current.times.filter((time) => availableTimes.has(time));
      const nextTimes = current.isManualBooking ? validTimes.slice(0, 1) : validTimes;
      if (
        nextTimes.length === current.times.length &&
        nextTimes.every((time, index) => time === current.times[index])
      ) {
        return current;
      }
      return { ...current, times: nextTimes };
    });
  }, [availableBlockTimesKey, blockData.barberId, hasLoadedBlockAppointments, selectedBlockTimesKey]);

  const canDiscardBooking = useDiscardGuard(isBlocking, blockData);
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);

  const findManualBookingBlacklistEntry = () => {
    if (!blockData.isManualBooking) return null;

    const phone = normalizeSupportedPhone(blockData.phone, blockData.phoneCountryCode);
    const email = normalizeEmail(blockData.email);

    return manualBookingBlacklistEntries?.find((entry: any) => (
      (phone && supportedPhonesMatch(entry.phone, phone)) ||
      (email && normalizeEmail(entry.email) === email)
    )) || null;
  };

  const handleBlockTime = async (options?: { skipBlacklistCheck?: boolean; notify?: boolean }) => {
    if (blockSubmissionRef.current) return;

    if (blockData.isManualBooking && (!blockLocationId || !blockLocation?.isActive)) {
      toast({ title: "Erro", description: "Selecione uma localização ativa.", variant: "destructive" });
      return;
    }
    if (blockData.isManualBooking && (isLoadingManualBookingLocationData || hasManualBookingLocationDataError)) {
      toast({
        title: "Dados da localização indisponíveis",
        description: "Aguarde pelo carregamento ou tente novamente antes de criar a marcação.",
        variant: "destructive",
      });
      return;
    }

    if (!blockData.barberId) {
      toast({ title: "Erro", description: "Selecione um barbeiro.", variant: "destructive" });
      return;
    }
    if (blockData.times.length === 0) {
      toast({ title: "Erro", description: "Selecione pelo menos um horário.", variant: "destructive" });
      return;
    }
    const usesSpecialTerms = Boolean(
      blockData.isManualBooking && blockData.hasSpecialTerms && !blockData.isRecurring,
    );
    const usesCustomService = usesSpecialTerms && blockData.serviceMode === "custom";
    if (blockData.isManualBooking && !usesCustomService && !blockData.serviceId) {
      toast({ title: "Erro", description: "Selecione um serviço.", variant: "destructive" });
      return;
    }
    const activeServicePrice = usesCustomService
      ? blockData.customServicePrice
      : blockData.existingServicePrice;
    const appointmentPriceCents = usesSpecialTerms
      ? moneyInputToCents(activeServicePrice, { maxCents: 1_000_000 })
      : null;
    const customDurationMinutes = Number(blockData.customDurationMinutes);
    if (usesCustomService) {
      if (!blockData.customServiceName.trim() || blockData.customServiceName.trim().length > MAX_APPOINTMENT_SERVICE_NAME_LENGTH) {
        toast({ title: "Erro", description: "Indique uma descrição do serviço até 100 caracteres.", variant: "destructive" });
        return;
      }
      if (!Number.isInteger(customDurationMinutes) || customDurationMinutes < 1 || customDurationMinutes > MAX_APPOINTMENT_DURATION_MINUTES) {
        toast({ title: "Erro", description: "Indique uma duração entre 1 e 720 minutos.", variant: "destructive" });
        return;
      }
    }
    if (usesSpecialTerms && appointmentPriceCents === null) {
      toast({ title: "Erro", description: "Indique um preço válido para esta marcação.", variant: "destructive" });
      return;
    }
    if (blockData.isManualBooking && !blockData.name.trim()) {
      toast({ title: "Erro", description: "Indique o nome do cliente.", variant: "destructive" });
      return;
    }
    if (
      blockData.isManualBooking
      && blockData.phone.trim()
      && !normalizeManualBookingPhoneForSubmit(blockData.phone, blockData.phoneCountryCode)
    ) {
      toast({
        title: "Telemóvel inválido",
        description: supportedPhoneValidationMessage,
        variant: "destructive",
      });
      return;
    }
    if (blockData.isManualBooking && blockData.times.length !== 1) {
      toast({ title: "Erro", description: "Escolha apenas uma hora de início para a marcação.", variant: "destructive" });
      return;
    }
    if (blockData.isManualBooking && !isValidOptionalEmail(blockData.email)) {
      toast({ title: "Email inválido", description: emailValidationMessage, variant: "destructive" });
      return;
    }
    if (blockData.isAlreadyCompleted && !canCreateManualBookingAsCompleted) {
      toast({ title: "Erro", description: appointmentCompletionTimingMessage, variant: "destructive" });
      return;
    }
    if (blockData.isAlreadyCompleted && blockData.paymentMethod === "pending") {
      toast({
        title: "Meio de pagamento obrigatório",
        description: "Indique como o cliente pagou antes de concluir a marcação.",
        variant: "destructive",
      });
      return;
    }

    if (blockData.isRecurring && format(blockData.date, "yyyy-MM-dd") < format(startOfToday(), "yyyy-MM-dd")) {
      toast({ title: "Erro", description: "A recorrência deve começar hoje ou numa data futura.", variant: "destructive" });
      return;
    }

    const appointmentExtraInputs: Array<{ extraId: number; amountCents?: number }> = [];
    if (blockData.isManualBooking && !blockData.isRecurring) {
      for (const selection of blockData.extras) {
        const definition = activeManualBookingExtras.find((extra) => extra.id === selection.extraId);
        if (!definition) {
          toast({
            title: "Extra indisponível",
            description: "Atualize a seleção de Extras e tente novamente.",
            variant: "destructive",
          });
          return;
        }
        if (definition.pricingMode === "variable") {
          const amountCents = moneyInputToCents(selection.amountEuros, {
            minCents: 1,
            maxCents: 1_000_000,
          });
          if (amountCents === null || amountCents <= 0) {
            toast({
              title: "Valor inválido",
              description: `Indique um valor superior a zero para ${definition.name}.`,
              variant: "destructive",
            });
            return;
          }
          appointmentExtraInputs.push({ extraId: definition.id, amountCents });
        } else {
          appointmentExtraInputs.push({ extraId: definition.id });
        }
      }
    }

    if (!options?.skipBlacklistCheck) {
      const blacklistEntry = findManualBookingBlacklistEntry();
      if (blacklistEntry) {
        setPendingManualBookingBlacklistWarning({
          notify: options?.notify,
          entryId: blacklistEntry.id,
          phone: blacklistEntry.phone,
          email: blacklistEntry.email,
          matchedByEmail: Boolean(
            normalizeEmail(blockData.email) &&
            normalizeEmail(blacklistEntry.email) === normalizeEmail(blockData.email),
          ),
        });
        return;
      }
    }

    blockSubmissionRef.current = true;
    setIsSubmittingBlock(true);
    try {
      if (blockData.isRecurring) {
        const timeStr = blockData.times[0];
        const startTime = createBlockStartTime(blockData.date, timeStr);

        if (startTime.getTime() < Date.now()) {
          toast({ title: "Erro", description: "A recorrência deve começar numa data e hora futuras.", variant: "destructive" });
          return;
        }

        const savedResponse = await apiRequest("POST", "/api/appointments/block", {
          barberId: Number(blockData.barberId),
          serviceId: Number(blockData.serviceId),
          serviceMode: "existing",
          startTime: startTime,
          name: blockData.name.trim(),
          phone: normalizeManualBookingPhoneForSubmit(blockData.phone, blockData.phoneCountryCode),
          customerEmail: normalizeEmail(blockData.email),
          isManualBooking: true,
          notificationChoice: options?.notify === undefined ? undefined : options.notify ? "notify" : "silent",
          isRecurring: true,
          recurringWeeks: Number(blockData.recurringWeeks),
          recurringMonths: Number(blockData.recurringMonths),
          allowOutsideHours: blockData.allowOutsideHours,
          isAlreadyCompleted: false,
          paymentMethod: "pending",
          hasSpecialTerms: false,
        }, { headers: locationHeaders(blockLocationId) });
        applySavedAppointments(queryClient, (await savedResponse.json()).appointments ?? [], activeLocation?.timezone || "Europe/Lisbon");
      } else {
        let datesToBlock = [blockData.date];
        if (blockData.isMultiDay && blockData.endDate > blockData.date) {
          datesToBlock = [];
          let current = new Date(blockData.date);
          while (current <= blockData.endDate) {
            if (!isDayClosed(current)) datesToBlock.push(new Date(current));
            current.setDate(current.getDate() + 1);
          }
        }
        
        const startTimes = datesToBlock.flatMap((date) =>
          blockData.times.map((timeStr) => createBlockStartTime(date, timeStr)),
        );
        if (startTimes.length === 0) {
          toast({ title: "Erro", description: "Não existem dias abertos no período selecionado.", variant: "destructive" });
          return;
        }

        const savedResponse = await apiRequest("POST", "/api/appointments/block", {
          barberId: Number(blockData.barberId),
          serviceId: blockData.isManualBooking && !usesCustomService
            ? Number(blockData.serviceId)
            : null,
          ...(blockData.isManualBooking ? {
            serviceMode: usesCustomService ? "custom" : "existing",
            hasSpecialTerms: usesSpecialTerms,
          } : {}),
          ...(usesCustomService ? {
            customServiceName: blockData.customServiceName.trim(),
            customDurationMinutes,
          } : {}),
          ...(usesSpecialTerms ? {
            servicePriceCents: appointmentPriceCents,
          } : {}),
          startTime: startTimes[0],
          ...(!blockData.isManualBooking ? { startTimes } : {}),
          name: blockData.isManualBooking ? blockData.name.trim() : (blockData.name.trim() || "BLOQUEIO MANUAL"),
          phone: blockData.isManualBooking
            ? normalizeManualBookingPhoneForSubmit(blockData.phone, blockData.phoneCountryCode)
            : (blockData.phone || "900000000"),
          customerEmail: blockData.isManualBooking ? normalizeEmail(blockData.email) : "",
          isManualBooking: blockData.isManualBooking,
          notificationChoice: options?.notify === undefined ? undefined : options.notify ? "notify" : "silent",
          allowOutsideHours: blockData.allowOutsideHours,
          ...(blockData.isManualBooking ? {
            isAlreadyCompleted: blockData.isAlreadyCompleted,
            paymentMethod: blockData.isAlreadyCompleted ? blockData.paymentMethod : "pending",
          } : {}),
          ...(blockData.isManualBooking ? { extras: appointmentExtraInputs } : {}),
        }, { headers: locationHeaders(blockLocationId) });
        applySavedAppointments(queryClient, (await savedResponse.json()).appointments ?? [], activeLocation?.timezone || "Europe/Lisbon");
      }
      
      toast({ title: blockData.isManualBooking
        ? blockData.isRecurring ? "Série registada" : "Marcação criada"
        : "Bloqueio registado", duration: 2200 });
      setIsBlocking(false);
      setBlockData({
        ...blockData,
        times: [],
        name: "",
        phone: "900000000",
        phoneCountryCode: "PT",
        email: "",
        serviceId: "",
        serviceMode: "existing",
        customServiceName: "",
        customDurationMinutes: "30",
        existingServicePrice: "",
        customServicePrice: "",
        extras: [],
        isMultiDay: false,
        isManualBooking: false,
        allowOutsideHours: false,
        hasSpecialTerms: false,
        isAlreadyCompleted: false,
        paymentMethod: "pending",
        isRecurring: false,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/appointments"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/appointments/public"] }),
      ]);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
    } catch (err: any) {
      if (
        err?.code === "ABSENCE_HAS_EXISTING_APPOINTMENTS" &&
        !blockData.isManualBooking &&
        selectedBlockBarber &&
        Array.isArray(err.affectedAppointments)
      ) {
        setAbsenceConflict({
          barber: selectedBlockBarber,
          appointments: err.affectedAppointments as AdminAppointment[],
        });
        setBarberReassignments({});
        toast({
          title: "Existem marcações neste período",
          description: "Reatribua ou cancele essas marcações antes de guardar a ausência.",
          variant: "destructive",
        });
        return;
      }
      toast({ title: "Erro", description: err.message, variant: "destructive" });
    } finally {
      blockSubmissionRef.current = false;
      setIsSubmittingBlock(false);
    }
  };

  const handleCreateManualBookingWithBlacklistedCustomer = async (options?: { removeFromBlacklist?: boolean }) => {
    const pendingWarning = pendingManualBookingBlacklistWarning;
    if (!pendingWarning) return;

    setIsResolvingManualBookingBlacklistWarning(true);
    try {
      if (options?.removeFromBlacklist) {
        await apiRequest(
          "DELETE",
          `/api/admin/blacklist/${pendingWarning.entryId}`,
          undefined,
          { headers: locationHeaders(blockLocationId) },
        );
        refreshBlacklistData();
      }

      setPendingManualBookingBlacklistWarning(null);
      await handleBlockTime({ skipBlacklistCheck: true, notify: pendingWarning.notify });
    } catch (err: any) {
      toast({
        title: "Erro",
        description: err.message || "Não foi possível continuar com a marcação.",
        variant: "destructive",
      });
    } finally {
      setIsResolvingManualBookingBlacklistWarning(false);
    }
  };

  const availableAdminTabs = [
    "dashboard", "appointments", ...(canPromoteAvailability ? ["promote-availability"] : []),
    ...(canOpenTeamManagement ? ["barbers"] : []), ...(canOpenCatalogManagement ? ["services"] : []),
    ...(canManageExtras ? ["extras"] : []), ...(canManageShopHours ? ["settings"] : []),
    ...(canManageLocations && (multiLocationConfig?.enabled || canManageSingleLocation) ? ["locations"] : []),
    ...(usesCanonicalAuth && canManageUsers ? ["users"] : []),
    ...(canBlockCustomers ? ["blacklist"] : []), ...(canUseOwnOrTeamReports ? ["reports"] : []),
  ];
  const visibleAdminTab = availableAdminTabs.includes(activeTab) ? activeTab : "dashboard";
  useEffect(() => {
    if (user?.authorized && multiLocationConfig !== undefined && visibleAdminTab !== activeTab) {
      setActiveTab(visibleAdminTab);
    }
  }, [activeTab, visibleAdminTab, user?.authorized, multiLocationConfig]);

  if (user === null) {
    return <div className="min-h-screen bg-background flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-primary" /></div>;
  }

  if (!user.authorized) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <Card className="max-w-md w-full bg-card border-white/10">
          <CardHeader>
            <img
              src={shopBranding.logoUrl}
              alt=""
              aria-hidden="true"
              className="mx-auto mb-2 h-20 w-20 rounded-full object-contain"
            />
            <CardTitle className="text-2xl font-display font-bold text-center text-white">{shopBranding.name}</CardTitle>
            <p className="text-center text-gray-400 text-sm mt-2">Acesso para Administradores e Barbeiros</p>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleLogin} className="space-y-4">
              <div className="space-y-2">
                <Label className="text-white">Email ou nome de utilizador</Label>
                <Input value={loginData.username} onChange={(e) => setLoginData({...loginData, username: e.target.value})} className="bg-background border-white/10 text-white" placeholder="Introduza o email ou nome de utilizador" autoComplete="username" required />
              </div>
              <div className="space-y-2">
                <Label className="text-white">Palavra-passe</Label>
                <Input type="password" value={loginData.password} onChange={(e) => setLoginData({...loginData, password: e.target.value})} className="bg-background border-white/10 text-white" autoComplete="current-password" required />
              </div>
              <Button type="submit" variant="gold" className="w-full" disabled={isLoggingIn}>{isLoggingIn ? "A entrar..." : "Entrar"}</Button>
              <p className="text-[10px] text-gray-500 text-center">Barbeiros devem definir a palavra-passe através do convite enviado pelo administrador.</p>
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }


  const adminAreaLabels: Record<string, string> = {
    "promote-availability": "Divulgar vagas", barbers: "Equipa", services: "Serviços", extras: "Extras",
    settings: "Horário", locations: multiLocationConfig?.enabled ? "Localizações" : "Estabelecimento",
    users: "Utilizadores", blacklist: "Bloqueados", reports: "Relatórios",
  };
  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground font-body p-4 md:p-8">
      <div className="container mx-auto max-w-full overflow-x-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 md:gap-6 mb-4 md:mb-8 text-white">
          <div className="flex-1">
            <div className="flex items-center flex-wrap gap-2 sm:gap-4 mb-2">
              <img
                src={shopBranding.logoUrl}
                alt=""
                aria-hidden="true"
                className="h-9 w-9 md:h-12 md:w-12 shrink-0 rounded-full object-contain"
              />
              <h1 className="text-lg md:text-3xl font-display font-bold">Painel Administrativo</h1>
              <div className="flex items-center gap-2">
                <Link href="/"><Button variant="outline" size="sm" className="text-primary border-primary/20 hover:bg-primary/10 h-8">Ver site</Button></Link>
                <Button variant="ghost" size="sm" onClick={handleLogout} className="text-gray-500 hover:text-white w-fit px-0 sm:px-3"><LogOut className="w-4 h-4 mr-2" /> Sair</Button>
              </div>
            </div>
            <p className="text-gray-400 text-sm">Faça a gestão das marcações, da equipa e dos serviços.</p>
            <AdminRuntimeStatus />
          </div>
          {multiLocationConfig?.enabled && availableLocations.length > 0 && (
            <div className="w-full lg:w-80">
              <Label htmlFor="managed-location" className="mb-2 block text-xs font-semibold uppercase tracking-widest text-gray-500">Loja em gestão</Label>
              <Select
                value={String(activeLocation?.id ?? "")}
                onValueChange={(value) => {
                  if (Number(value) !== activeLocationId && !canSwitchShop()) return;
                  setActiveLocationId(Number(value));
                  setSelectedBarberFilter("all");
                  setDashboardBarberFilter("all");
                  void queryClient.invalidateQueries();
                }}
              >
                <SelectTrigger id="managed-location" className="border-white/10 bg-card text-white">
                  <SelectValue placeholder="Selecionar localização" />
                </SelectTrigger>
                <SelectContent
                  className="w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-2rem)] border-white/10 bg-card text-white"
                  collisionPadding={16}
                >
                  {availableLocations.map((location) => (
                    <SelectItem key={location.id} value={String(location.id)} className="whitespace-normal break-words [&>span:last-child]:min-w-0">
                      {location.name}{location.isActive ? "" : " (rascunho)"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <Dialog
          open={isHistoryOpen}
          onOpenChange={(open) => {
            setIsHistoryOpen(open);
            if (!open) {
              historyRequestIdRef.current += 1;
              setIsLoadingHistory(false);
              setHistoryError(null);
              setHistoryAppointment(null);
            }
          }}
        >
          <DialogContent
            mobileViewportAware
            className="w-[calc(100vw-1rem)] max-w-2xl overflow-y-auto border-white/10 bg-card text-white"
          >
            <DialogHeader>
              <DialogTitle>Histórico do cliente</DialogTitle>
            </DialogHeader>
            {isLoadingHistory ? (
              <div className="py-12 flex justify-center"><Loader2 className="w-8 h-8 animate-spin text-primary" /></div>
            ) : historyError ? (
              <div role="alert" className="space-y-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4">
                <div>
                  <p className="font-semibold text-red-200">{historyError}</p>
                  <p className="mt-1 text-sm text-gray-300">A Agenda continua disponível. Confirme a ligação e tente novamente.</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => historyAppointment && void loadCustomerHistory(historyAppointment)}
                  disabled={!historyAppointment}
                >
                  Tentar novamente
                </Button>
              </div>
            ) : customerHistory ? (
              <div className="space-y-5">
                <div>
                  <h3 className="text-xl font-bold">{customerHistory.customer.name || "Cliente"}</h3>
                  <p className="text-sm text-gray-400">
                    {[customerHistory.customer.phone, customerHistory.customer.email].filter(Boolean).join(" · ") || "Sem telemóvel ou email associado"}
                  </p>
                </div>
                {!customerHistory.customer.phone && !customerHistory.customer.email && (
                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-100">
                    Sem um contacto que identifique o cliente, o histórico apresenta apenas esta marcação.
                  </div>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <div className="rounded-xl bg-white/5 p-3"><p className="text-xs text-gray-400">Total</p><p className="text-xl font-bold">{customerHistory.stats.total}</p></div>
                  <div className="rounded-xl bg-blue-500/10 p-3"><p className="text-xs text-gray-400">Marcadas</p><p className="text-xl font-bold text-blue-300">{customerHistory.stats.booked}</p></div>
                  <div className="rounded-xl bg-green-500/10 p-3"><p className="text-xs text-gray-400">Concluídas</p><p className="text-xl font-bold text-green-300">{customerHistory.stats.completed}</p></div>
                  <div className="rounded-xl bg-red-500/10 p-3"><p className="text-xs text-gray-400">Canceladas</p><p className="text-xl font-bold text-red-300">{customerHistory.stats.cancelled}</p></div>
                  <div className="rounded-xl bg-orange-500/10 p-3"><p className="text-xs text-gray-400">Tardios</p><p className="text-xl font-bold text-orange-300">{customerHistory.stats.lateCancelled}</p></div>
                  <div className="rounded-xl bg-rose-500/10 p-3"><p className="text-xs text-gray-400">Faltas</p><p className="text-xl font-bold text-rose-300">{customerHistory.stats.noShows}</p></div>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/5 p-3 text-sm text-gray-300">
                  Última presença: {customerHistory.stats.lastPresence ? format(parseISO(customerHistory.stats.lastPresence), "dd/MM/yyyy HH:mm") : "sem presença registada"}
                </div>
                {customerHistory.customer.phone || customerHistory.customer.email ? (
                  <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        <Label className="text-sm font-semibold text-white">Notas do cliente</Label>
                        <p className="text-xs text-gray-400">
                          Preferências de corte, hábitos de visita ou barbeiro preferido. Não registe informação sensível ou dados de saúde.
                        </p>
                      </div>
                      {customerHistory.notes?.updatedAt && (
                        <span className="text-[11px] text-gray-500">
                          Atualizado em {format(parseISO(customerHistory.notes.updatedAt), "dd/MM/yyyy HH:mm")}
                        </span>
                      )}
                    </div>
                    <Textarea
                      value={customerNotes}
                      onChange={(e) => setCustomerNotes(e.target.value)}
                      maxLength={1200}
                      placeholder="Ex.: Degradê médio, máquina 0.5 dos lados, prefere Bruno, costuma vir a cada 3 semanas."
                      className="min-h-[110px] scroll-mb-24 resize-y border-white/10 bg-background text-white placeholder:text-gray-600"
                    />
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <span className="text-xs text-gray-500">{customerNotes.length}/1200</span>
                      <Button
                        variant="gold"
                        size="sm"
                        onClick={handleSaveCustomerNotes}
                        disabled={isSavingCustomerNotes}
                        className="w-full sm:w-auto"
                      >
                        {isSavingCustomerNotes ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                        Guardar notas
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-white/10 bg-white/5 p-3 text-sm text-gray-400">
                    Adicione um telemóvel ou email à marcação para utilizar notas internas.
                  </div>
                )}
                <div className="space-y-2">
                  {customerHistory.appointments.map((appointment: any) => (
                    <div key={appointment.id} className="rounded-xl border border-white/10 p-3 space-y-3" data-testid="customer-history-appointment">
                      <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start">
                        <div>
                          <p className="font-medium">{appointment.serviceName}</p>
                          <p className="text-xs text-gray-400">{appointment.barberName} · {format(parseISO(appointment.startTime), "dd/MM/yyyy HH:mm")}</p>
                        </div>
                        <span className="text-xs uppercase tracking-widest text-gray-400">{getStatusLabel(appointment.status)}</span>
                      </div>
                      <div className="space-y-1.5 border-t border-white/10 pt-2 text-sm">
                        <div className="flex items-start justify-between gap-4 text-gray-300">
                          <span className="min-w-0 break-words">Serviço</span>
                          <span className="shrink-0">{formatCents(appointment.servicePrice)}</span>
                        </div>
                        {(appointment.extras || []).map((extra: any) => (
                          <div key={`${extra.extraDefinitionId}-${extra.position}`} className="flex items-start justify-between gap-4 text-gray-300">
                            <span className="min-w-0 break-words">{extra.nameSnapshot}</span>
                            <span className="shrink-0">{formatCents(extra.amountCentsSnapshot)}</span>
                          </div>
                        ))}
                        <div className="flex items-center justify-between gap-4 border-t border-white/10 pt-2 font-semibold text-white">
                          <span>Total</span>
                          <span className="shrink-0 text-primary">{formatCents(appointment.totalPrice)}</span>
                        </div>
                      </div>
                      <CustomerHistoryCommunication appointment={appointment} />
                    </div>
                  ))}
                  {customerHistory.appointments.length === 0 && (
                    <p className="text-center text-gray-500 py-6">Sem histórico para este cliente.</p>
                  )}
                </div>
              </div>
            ) : null}
          </DialogContent>
        </Dialog>

        <Dialog open={!!barberRemovalCandidate} onOpenChange={(open) => {
          if (!open) closeBarberRemovalFlow();
        }}>
          <DialogContent className="bg-card border-white/10 text-white w-[95vw] max-w-3xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Reatribuir marcações de {barberRemovalCandidate?.name}</DialogTitle>
            </DialogHeader>

            <div className="space-y-5 pt-2">
              <div className="rounded-lg border border-amber-400/20 bg-amber-400/10 p-4">
                <p className="text-sm text-amber-100">
                  Este barbeiro ainda tem {futureRemovalAppointments.length} marcação(ões) futura(s). Escolha outro barbeiro para cada uma antes de remover.
                </p>
              </div>

              <div className="space-y-2">
                <Label>Atribuir todas as compatíveis a</Label>
                <Select onValueChange={handleBulkReassignmentChange}>
                  <SelectTrigger className="bg-background border-white/10">
                    <SelectValue placeholder="Escolher barbeiro" />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-white/10 text-white">
                    {(barbers || [])
                      .filter((barber) =>
                        barber.id !== barberRemovalCandidate?.id &&
                        barber.isVisible !== false &&
                        futureRemovalAppointments.some((appointment) =>
                          canBarberPerformService(barber, appointment.serviceId) &&
                          canReassignAppointmentToBarber(appointment, barber.id),
                        )
                      )
                      .map((barber) => (
                        <SelectItem key={barber.id} value={String(barber.id)}>
                          {barber.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-gray-500">
                  Só aparecem barbeiros que fazem o serviço, trabalham nesse horário e não têm marcação sobreposta.
                </p>
              </div>

              <div className="space-y-3">
                {futureRemovalAppointments.map((appointment) => {
                  const compatibleBarbers = getCompatibleReplacementBarbers(appointment);
                  return (
                    <div key={appointment.id} className="grid gap-3 rounded-lg border border-white/10 bg-background/50 p-4 md:grid-cols-[1fr_260px] md:items-center">
                      <div>
                        <p className="font-semibold text-white">{appointment.customerName}</p>
                        <p className="mt-1 text-sm text-gray-300">
                          {format(parseISO(appointment.startTime), "dd/MM/yyyy 'às' HH:mm")} · {getAppointmentServiceName(appointment)}
                        </p>
                        <p className="mt-1 text-xs text-gray-500">{getAppointmentContactLinks(appointment.customerPhone).displayPhone}</p>
                      </div>

                      <div className="space-y-2">
                        <Label className="text-xs text-gray-400">Novo barbeiro</Label>
                        <Select
                          value={barberReassignments[appointment.id]}
                          onValueChange={(value) => setBarberReassignments((current) => ({
                            ...current,
                            [appointment.id]: value,
                          }))}
                          disabled={compatibleBarbers.length === 0 || isReassigningBarber}
                        >
                          <SelectTrigger className="bg-background border-white/10">
                            <SelectValue placeholder={compatibleBarbers.length === 0 ? "Sem opção compatível" : "Escolher"} />
                          </SelectTrigger>
                          <SelectContent className="bg-card border-white/10 text-white">
                            {compatibleBarbers.map((barber) => (
                              <SelectItem key={barber.id} value={String(barber.id)}>
                                {barber.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <Button
                  variant="outline"
                  onClick={closeBarberRemovalFlow}
                  disabled={isReassigningBarber}
                >
                  Cancelar
                </Button>
                <Button
                  variant="gold"
                  onClick={handleReassignFutureAppointmentsAndRemoveBarber}
                  disabled={
                    isReassigningBarber ||
                    futureRemovalAppointments.length === 0 ||
                    futureRemovalAppointments.some((appointment) => !barberReassignments[appointment.id])
                  }
                >
                  {isReassigningBarber ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                  {isReassigningBarber ? "A reatribuir..." : "Reatribuir e remover"}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={!!absenceConflict} onOpenChange={(open) => {
          if (!open) closeAbsenceConflictFlow();
        }}>
          <DialogContent className="bg-card border-white/10 text-white w-[95vw] max-w-3xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Resolver marcações de {absenceConflict?.barber.name}</DialogTitle>
            </DialogHeader>

            <div className="space-y-5 pt-2">
              <div className="rounded-lg border border-amber-400/20 bg-amber-400/10 p-4">
                <p className="text-sm text-amber-100">
                  Este período ainda tem {absenceConflict?.appointments.length ?? 0} marcação(ões). Escolha outro barbeiro antes de guardar a ausência.
                </p>
              </div>

              <div className="space-y-3">
                {(absenceConflict?.appointments ?? []).map((appointment) => {
                  const compatibleBarbers = getCompatibleReplacementBarbers(appointment, absenceConflict?.barber.id);
                  return (
                    <div key={appointment.id} className="grid gap-3 rounded-lg border border-white/10 bg-background/50 p-4 md:grid-cols-[1fr_260px] md:items-center">
                      <div>
                        <p className="font-semibold text-white">{appointment.customerName}</p>
                        <p className="mt-1 text-sm text-gray-300">
                          {format(parseISO(appointment.startTime), "dd/MM/yyyy 'às' HH:mm")} · {getAppointmentServiceName(appointment)}
                        </p>
                        <p className="mt-1 text-xs text-gray-500">{getAppointmentContactLinks(appointment.customerPhone).displayPhone}</p>
                      </div>

                      <div className="space-y-2">
                        <Label className="text-xs text-gray-400">Novo barbeiro</Label>
                        <Select
                          value={barberReassignments[appointment.id]}
                          onValueChange={(value) => setBarberReassignments((current) => ({
                            ...current,
                            [appointment.id]: value,
                          }))}
                          disabled={compatibleBarbers.length === 0 || isReassigningBarber}
                        >
                          <SelectTrigger className="bg-background border-white/10">
                            <SelectValue placeholder={compatibleBarbers.length === 0 ? "Sem opção compatível" : "Escolher"} />
                          </SelectTrigger>
                          <SelectContent className="bg-card border-white/10 text-white">
                            {compatibleBarbers.map((barber) => (
                              <SelectItem key={barber.id} value={String(barber.id)}>
                                {barber.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <Button
                  variant="outline"
                  onClick={closeAbsenceConflictFlow}
                  disabled={isReassigningBarber}
                >
                  Cancelar
                </Button>
                <Button
                  variant="gold"
                  onClick={handleReassignAbsenceConflictsAndCreateAbsence}
                  disabled={
                    isReassigningBarber ||
                    !absenceConflict ||
                    absenceConflict.appointments.length === 0 ||
                    absenceConflict.appointments.some((appointment) => !barberReassignments[appointment.id])
                  }
                >
                  {isReassigningBarber ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                  {isReassigningBarber ? "A reatribuir..." : "Reatribuir e guardar ausência"}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {move && <MoveAppointmentDialog draft={move} barbers={barbers ?? []}
          service={move.appointment.serviceNameSnapshot || getServiceName(move.appointment.serviceId)}
          canReassign={canManageTeamAppointments} interval={bookingSlotIntervalMinutes}
          timeZone={activeLocation?.timezone || "Europe/Lisbon"}
          onClose={() => setMove(null)}
          onSaved={() => {
            setMove(null);
            showMoveFeedback("Marcação movida");
          }} />}
        <AppointmentDetailsDialog
          onMove={handleMoveAppointment}
          appointment={selectedAppointmentDetails}
          open={!!selectedAppointmentDetails}
          onOpenChange={(open) => {
            if (!open) setSelectedAppointment(null);
          }}
          barbers={barbers}
          services={services}
          availabilityRows={allAvailabilityRows as AvailabilityRow[] | undefined}
          shopAvailabilityRows={shopAvailabilityRows as ShopAvailabilityRow[] | undefined}
          editContext={{
            canReassign: canManageTeamAppointments,
            calendarBlocks: agendaBlocksQuery.data,
            timeZone: activeLocation?.timezone || "Europe/Lisbon",
            availabilityError: isServicesError || isBarbersError || isBarberAvailabilityError || isShopAvailabilityError
              || (agendaActive && canViewTeamAgenda && agendaBlocksQuery.isError),
          }}
          bookingSlotIntervalMinutes={bookingSlotIntervalMinutes}
          toast={toast}
          getBarberName={getBarberName}
          getServiceName={getServiceName}
          getStatusLabel={getStatusLabel}
          getStatusClass={getStatusClass}
          onOpenHistory={openCustomerHistory}
          onStatusChange={handleStatusChange}
          pendingAction={pendingAppointmentAction}
          locationLogoUrl={selectedAppointmentLocationLogoUrl}
          onBlockCustomer={handleBlockCustomerWithFutureCheck}
          canManageSchedule={canMoveAppointments}
          canEditAppointment={canEditSelectedAppointment && selectedAppointmentDetails?.canManage !== false}
          canBlockCustomer={canBlockCustomers}
          canManageAppointment={canEditSelectedAppointment || canChangeSelectedAppointmentStatus || canViewSelectedAppointmentCustomer}
          canViewCustomer={canViewSelectedAppointmentCustomer}
          canManageCustomerNotes={canManageSelectedAppointmentNotes}
          canChangeStatus={canChangeSelectedAppointmentStatus}
          canCancelAppointment={canEditSelectedAppointment || canChangeSelectedAppointmentStatus}
        />

        <Dialog
          open={!!pendingBlacklistAction}
          onOpenChange={(open) => {
            if (!open && !isSubmittingBlacklist) setPendingBlacklistAction(null);
          }}
        >
          <DialogContent className="max-h-[90vh] overflow-y-auto border-white/10 bg-card text-white sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>Cliente com marcações futuras</DialogTitle>
              <p className="text-sm text-gray-400">
                Este cliente ainda tem marcações futuras. Escolha se pretende manter ou cancelar essas marcações ao bloquear o cliente.
              </p>
            </DialogHeader>

            <div className="space-y-3">
              {pendingBlacklistAction?.futureAppointments.map((appointment) => (
                <div key={appointment.id} className="rounded-xl border border-white/10 bg-background/60 p-3">
                  <p className="font-semibold text-white">
                    {format(parseISO(appointment.startTime), "dd/MM/yyyy 'as' HH:mm", { locale: pt })}
                  </p>
                  <p className="mt-1 text-sm text-gray-300">
                    {appointment.barberName} · {appointment.serviceName}
                  </p>
                  <p className="mt-1 text-xs text-gray-500">
                    {appointment.customerName} · {getAppointmentContactLinks(appointment.customerPhone).displayPhone}
                  </p>
                </div>
              ))}
            </div>

            <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row sm:justify-end">
              <Button
                variant="outline"
                disabled={isSubmittingBlacklist}
                onClick={() => setPendingBlacklistAction(null)}
              >
                Voltar
              </Button>
              <Button
                variant="ghost"
                disabled={isSubmittingBlacklist || !pendingBlacklistAction}
                onClick={() => pendingBlacklistAction && submitBlacklistEntryWithFutureCheck(
                  {
                    phone: pendingBlacklistAction.phone,
                    email: pendingBlacklistAction.email,
                    reason: pendingBlacklistAction.reason,
                  },
                  { cancelFutureAppointments: false, clearForm: true },
                )}
              >
                Bloquear e manter marcações
              </Button>
              <Button
                variant="destructive"
                disabled={isSubmittingBlacklist || !pendingBlacklistAction}
                onClick={() => pendingBlacklistAction && submitBlacklistEntryWithFutureCheck(
                  {
                    phone: pendingBlacklistAction.phone,
                    email: pendingBlacklistAction.email,
                    reason: pendingBlacklistAction.reason,
                  },
                  { cancelFutureAppointments: true, clearForm: true },
                )}
              >
                {isSubmittingBlacklist ? "A bloquear..." : "Bloquear e cancelar marcações"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <AlertDialog
          open={!!pendingManualBookingBlacklistWarning}
          onOpenChange={(open) => {
            if (!open && !isResolvingManualBookingBlacklistWarning) {
              setPendingManualBookingBlacklistWarning(null);
            }
          }}
        >
          <AlertDialogContent className="border-white/10 bg-card text-white">
            <AlertDialogHeader>
              <AlertDialogTitle>Cliente bloqueado</AlertDialogTitle>
              <AlertDialogDescription className="text-gray-400">
                {pendingManualBookingBlacklistWarning?.matchedByEmail
                  ? `Este email (${pendingManualBookingBlacklistWarning.email}) está na lista de bloqueio.`
                  : `Este número (${pendingManualBookingBlacklistWarning
                    ? getAppointmentContactLinks(pendingManualBookingBlacklistWarning.phone).displayPhone
                    : ""}) está na lista de bloqueio.`}{" "}
                Para criar esta marcação, remova primeiro o cliente da lista de bloqueio.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="gap-2 sm:gap-2">
              <AlertDialogCancel
                className="border-white/10 bg-background text-white hover:bg-white/10"
                disabled={isResolvingManualBookingBlacklistWarning}
              >
                Voltar
              </AlertDialogCancel>
              <Button
                type="button"
                variant="destructive"
                disabled={isResolvingManualBookingBlacklistWarning}
                onClick={() => handleCreateManualBookingWithBlacklistedCustomer({ removeFromBlacklist: true })}
              >
                {isResolvingManualBookingBlacklistWarning ? "A processar..." : "Desbloquear e criar"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AppointmentBlockDialog
          open={isBlocking}
          onOpenChange={(open) => {
            // Keep the draft available until the blacklist confirmation has finished.
            if (!open && (pendingManualBookingBlacklistWarning || isResolvingManualBookingBlacklistWarning || blockSubmissionRef.current)) return;
            if (!open && !canDiscardBooking()) return;
            setIsBlocking(open);
            if (!open) {
              setBlockData((current) => ({
                ...current,
                serviceId: "",
                serviceMode: "existing",
                customServiceName: "",
                customDurationMinutes: "30",
                existingServicePrice: "",
                customServicePrice: "",
                extras: [],
                hasSpecialTerms: false,
                isAlreadyCompleted: false,
                paymentMethod: "pending",
              }));
            }
          }}
          barbers={blockBarbers}
          manualBookingServices={manualBookingServices}
          extras={activeManualBookingExtras}
          isLoadingExtras={isLoadingExtraDefinitions}
          blockData={blockData}
          onBlockDataChange={setBlockData}
          isCalendarOpen={isCalendarOpen}
          onCalendarOpenChange={setIsCalendarOpen}
          availableBlockTimes={availableBlockTimes}
          bookingSlotIntervalMinutes={bookingSlotIntervalMinutes}
          isCheckingAvailability={Boolean(blockData.barberId) && !hasLoadedBlockAppointments}
          canCreateAsCompleted={canCreateManualBookingAsCompleted}
          onSubmit={notify => handleBlockTime({ notify })}
          isSubmitting={isSubmittingBlock}
          locationLogoUrl={blockLocation?.logoUrl}
          locations={activeBookingLocations}
          showLocationSelector={showManualBookingLocationSelector}
          onLocationChange={handleManualBookingLocationChange}
          isLoadingLocationData={isLoadingManualBookingLocationData}
          hasLocationDataError={hasManualBookingLocationDataError}
        />

        <Tabs data-admin-areas="" value={visibleAdminTab} activationMode={compactNavigation ? "manual" : "automatic"} onValueChange={(value) => {
          if (compactNavigation && adminMenuButton.current && adminMenuButton.current.getBoundingClientRect().top <= 8) {
            adminMenuButton.current.closest("[data-admin-areas]")?.scrollIntoView({ block: "start" });
          }
          if (adminMenuOpen && compactNavigation && document.activeElement?.closest("[data-admin-secondary-navigation]")) adminMenuButton.current?.focus();
          setActiveTab(value);
          setAdminMenuOpen(false);
        }} className="space-y-4 md:space-y-6">
          <div className="sticky top-0 z-30 w-full max-w-full rounded-xl bg-background py-1 md:static md:bg-transparent md:py-0" onKeyDown={(event) => {
            if (event.key === "Escape" && adminMenuOpen && compactNavigation) {
              event.preventDefault();
              event.stopPropagation();
              adminMenuButton.current?.focus();
              setAdminMenuOpen(false);
            }
          }}>
            <div className="mb-1.5 flex min-h-9 items-center justify-between gap-2 md:hidden">
              {!["dashboard", "appointments"].includes(visibleAdminTab) && <span className="min-w-0 text-sm font-semibold text-primary [overflow-wrap:anywhere]" aria-current="page">{adminAreaLabels[visibleAdminTab]}</span>}
              <Button ref={adminMenuButton} type="button" aria-label="Menu" aria-description={availableAdminTabs.length + " áreas disponíveis"} variant="outline" size="sm" className="ml-auto h-10 shrink-0 gap-1.5" aria-expanded={adminMenuOpen} aria-controls="admin-area-navigation" onClick={()=>setAdminMenuOpen(open=>!open)}>{adminMenuOpen ? "Menu · fechar" : `Menu · ${availableAdminTabs.length} áreas`}</Button>
            </div>
            <TabsList id="admin-area-navigation" aria-label="Áreas da administração" className="h-auto w-full flex-wrap gap-1 whitespace-normal justify-start rounded-xl border border-white/10 bg-card/95 p-1 shadow-lg shadow-black/20 backdrop-blur supports-[backdrop-filter]:bg-card/85 max-md:grid max-md:max-h-[65dvh] max-md:grid-cols-2 max-md:overflow-y-auto max-md:overscroll-contain md:shadow-none" onClick={(event) => {
            if (adminMenuOpen && compactNavigation && event.target instanceof Element && event.target.closest('[role="tab"][aria-selected="true"]')) {
              adminMenuButton.current?.focus();
              setAdminMenuOpen(false);
            }
          }}>
            <TabsTrigger value="dashboard" className={adminTabTriggerClass}><CalendarIcon className="w-4 h-4" /> Agenda</TabsTrigger>
            <TabsTrigger value="appointments" className={adminTabTriggerClass}><Clock className="w-4 h-4" /> Marcações</TabsTrigger>
            <div data-admin-secondary-navigation className={cn("md:contents", adminMenuOpen ? "col-span-2 grid grid-cols-2 gap-1 border-t border-border pt-1" : "hidden")}>
            {canPromoteAvailability && <TabsTrigger value="promote-availability" className={adminTabTriggerClass}><Megaphone className="w-4 h-4" /> Divulgar vagas</TabsTrigger>}
            {canOpenTeamManagement && <TabsTrigger value="barbers" className={adminTabTriggerClass}><Users className="w-4 h-4" /> Equipa</TabsTrigger>}
            {canOpenCatalogManagement && <TabsTrigger value="services" className={adminTabTriggerClass}><Scissors className="w-4 h-4" /> Serviços</TabsTrigger>}
            {canManageExtras && <TabsTrigger value="extras" className={adminTabTriggerClass}><Sparkles className="w-4 h-4" /> Extras</TabsTrigger>}
            {canManageShopHours && <TabsTrigger value="settings" className={adminTabTriggerClass}><CalendarIcon className="w-4 h-4" /> Horário</TabsTrigger>}
            {canManageLocations && (multiLocationConfig?.enabled || canManageSingleLocation) && (
              <TabsTrigger value="locations" className={adminTabTriggerClass}>
                <MapPin className="w-4 h-4" /> {multiLocationConfig?.enabled ? "Localizações" : "Estabelecimento"}
              </TabsTrigger>
            )}
            {usesCanonicalAuth && canManageUsers && (
              <TabsTrigger value="users" className={adminTabTriggerClass}><Users className="w-4 h-4" /> Utilizadores</TabsTrigger>
            )}
            {canBlockCustomers && <TabsTrigger value="blacklist" className={adminTabTriggerClass}><User className="w-4 h-4 text-red-400" /> Bloqueados</TabsTrigger>}
            {canUseOwnOrTeamReports && (
              <TabsTrigger value="reports" className={adminTabTriggerClass}><FileDown className="w-4 h-4" /> Relatórios</TabsTrigger>
            )}
            </div>
          </TabsList>
          </div>

          <TabsContent value="dashboard" className="space-y-3 outline-none">
            <TodayOverviewPanel
              summary={todaySummary}
              pendingMessage={summaryMissing
                ? summaryFailed ? "Não foi possível carregar o resumo." : "A carregar o resumo…"
                : undefined}
              getBarberName={getBarberName}
              getServiceName={getAppointmentServiceName}
              showFinancialSummary={canViewTeamFinance}
            />

            {canViewCommunications && communicationAlerts.isError && (
              <p role="status" className="mb-4 text-sm text-gray-300">Não foi possível atualizar os avisos de comunicação.</p>
            )}
            {canViewCommunications && Boolean(communicationAlerts.data?.length) && (
              <CommunicationAlerts
                key={activeLocationId ?? "default"}
                alerts={communicationAlerts.data ?? []}
                appointments={communicationAppointments}
                locationId={activeLocationId}
                timeZone={activeLocation?.timezone || "Europe/Lisbon"}
                canRecordContact={(id, barberId) => canManageTeamAppointments || (canManageOwnAppointments
                  && (!(canViewTeamAgenda && canViewTeamCustomers)
                    || (communicationAppointments.get(id)?.barberId ?? barberId) === operationalProfessionalId))}
                getBarberName={getBarberName}
                isLoadingAppointments={isLoadingWeeklyAppointments || isLoadingAppointments}
                onRefreshAppointments={() => { void queryClient.invalidateQueries({ queryKey: ["/api/appointments"] }); }}
            onOpenAppointment={async (id) => {
                  const appointment = communicationAppointments.get(id);
              if (appointment) {
                if (appointment.canManage !== false) setSelectedAppointment(appointment);
                return;
              }
              try {
                const response = await apiFetch("/api/appointments?appointmentId=" + id, { headers: locationHeaders(activeLocationId) });
                if (!response.ok) throw new Error();
                const [record] = await response.json() as AdminAppointment[];
                if (getActiveLocationId() !== activeLocationId) return;
                if (!record || record.id !== id || record.canManage === false) throw new Error();
                setSelectedAppointment(record);
              } catch {
                toast({ title: "Não foi possível abrir a marcação.", variant: "destructive" });
              }
            }}
              />
            )}
            <div className="grid items-start gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,21rem),1fr))] empty:hidden">
              {activeLocation?.id && <AgendaBlocksManager
                key={"blocks-" + activeLocation.id}
                locationId={activeLocation.id}
                timeZone={activeLocation.timezone || "Europe/Lisbon"}
                professionals={activeBarbers}
                canCloseShop={canManageShopHours}
                canBlockTeam={canBlockTime}
                blocks={agendaBlocksQuery.data ?? []}
                isLoading={agendaBlocksQuery.isLoading}
                isError={agendaBlocksQuery.isError}
                createRequest={agendaBlockRequest}
                onCloseRequest={() => setAgendaBlockRequest(null)}
              />}
              {activeLocation?.id && (canManageShopHours || canManageTeamHours || canManageOwnHours) && <SpecialHoursManager
                key={"special-hours-" + activeLocation.id}
                locationId={activeLocation.id}
                timeZone={activeLocation.timezone || "Europe/Lisbon"}
                professionals={activeBarbers}
                canManageShop={canManageShopHours}
                canManageTeam={canManageTeamHours}
                ownProfessionalId={canManageOwnHours && operationalProfessionalId ? operationalProfessionalId : undefined}
              />}
            </div>
            {weeklyError && !weeklyAppointments ? (
              <p role="status" className="p-3 text-sm text-red-300">Não foi possível carregar as marcações desta semana.</p>
            ) : <WeeklyAgenda
              weekStartDate={agendaWeekStart}
              onPreviousWeek={() => setAgendaWeekStart((week) => addDays(week, -7))}
              onNextWeek={() => setAgendaWeekStart((week) => addDays(week, 7))}
              onToday={() => setAgendaWeekStart(startOfWeek(startOfToday(), { weekStartsOn: 1 }))}
              calendarBlocks={agendaBlocksQuery.data ?? []}
              communicationAlertIds={communicationAlertIds}
              appointments={filteredAgendaAppointmentList}
              barbers={weeklyAgendaBarberOptions}
              services={services}
              isLoading={isLoadingAgenda}
              selectedBarberFilter={selectedBarberFilter}
              selectedStatusFilter={selectedAgendaStatusFilter}
              canFilterBarbers={canViewTeamAgenda}
              canManageSchedule={canMoveAppointments}
              canCreateManualAppointment={canCreateManualAppointment}
              canBlockTime={canBlockTime || canManageShopHours}
              onBarberFilterChange={setSelectedBarberFilter}
              onStatusFilterChange={setSelectedAgendaStatusFilter}
              onException={openAgendaExceptionDialog}
              onManualBooking={openManualBookingDialog}
              onCreateAtSlot={openManualBookingAtSlot}
              canReassign={canManageTeamAppointments}
              moveCalendar={{
                locationId: activeLocation?.id, zone: activeLocation?.timezone || "Europe/Lisbon",
                appointments: agendaAppointmentList, team: activeBarbers,
                working: allAvailabilityRows, shop: shopAvailabilityRows,
                blocksReady: !!agendaBlocksQuery.data && !agendaBlocksQuery.isError,
              }}
              slotInterval={bookingSlotIntervalMinutes}
              ownBarberId={operationalProfessionalId ?? undefined}
              onMoveAppointment={handleMoveAppointment}
              onSelectAppointment={setSelectedAppointment}
              getStatusLabel={getStatusLabel}
            />}

            {canViewAudit && (
              <AuditLogPanel logs={auditLogs} isLoading={isLoadingAuditLogs || (isLoadingAgenda && !auditLogs)} />
            )}

            {canUseOwnOrTeamFinance && (
              <>
            <div ref={businessDashboardRef} className="scroll-mt-24 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <h2 className="text-xl font-bold text-white">Resumo do negócio</h2>
                <p className="text-sm text-gray-400">
                  Receita, procura, faltas e clientes a recuperar num só lugar.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Select value={dashboardDays} onValueChange={handleDashboardDaysChange}>
                  <SelectTrigger className="h-11 border-white/10 bg-card text-white sm:w-[170px]">
                    <SelectValue placeholder="Período" />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-white/10 text-white">
                    <SelectItem value="7">Últimos 7 dias</SelectItem>
                    <SelectItem value="30">Últimos 30 dias</SelectItem>
                    <SelectItem value="90">Últimos 90 dias</SelectItem>
                  </SelectContent>
                </Select>
                {canViewTeamFinance ? (
                  <Select value={dashboardBarberFilter} onValueChange={handleDashboardBarberChange}>
                    <SelectTrigger className="h-11 border-white/10 bg-card text-white sm:w-[190px]">
                      <SelectValue placeholder="Barbeiro" />
                    </SelectTrigger>
                    <SelectContent className="bg-card border-white/10 text-white">
                      <SelectItem value="all">Todos os barbeiros</SelectItem>
                      {activeBarbers.map((barber) => (
                        <SelectItem key={barber.id} value={String(barber.id)}>{barber.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <div className="flex h-11 items-center rounded-md border border-white/10 bg-card px-3 text-sm font-semibold text-primary">
                    {user.name}
                  </div>
                )}
              </div>
            </div>

            {isLoadingDashboard || !dashboardData ? (
              <Card className="border-white/10 bg-card text-white">
                <CardContent className="flex min-h-[260px] items-center justify-center">
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
                </CardContent>
              </Card>
            ) : (
              <SimpleBusinessDashboard data={dashboardData} />
            )}
              </>
            )}
          </TabsContent>

          <TabsContent value="appointments" className="space-y-6 outline-none">
            <AppointmentsTab
              communicationAlertIds={communicationAlertIds}
              user={user}
              barbers={activeBarbers}
              appointmentList={customerAppointments}
              filteredAppointmentList={filteredAppointmentList}
              appointmentViewMode={appointmentViewMode}
              onAppointmentViewModeChange={setAppointmentViewMode}
              selectedDateFilter={selectedDateFilter}
              onSelectedDateFilterChange={setSelectedDateFilter}
              selectedBarberFilter={selectedBarberFilter}
              onSelectedBarberFilterChange={setSelectedBarberFilter}
              selectedStatusFilter={listStatus}
              onSelectedStatusFilterChange={setSelectedStatusFilter}
              isLoadingAppointments={isLoadingAppointments || isLoadingBarbers || isLoadingServices}
              appointmentsError={appointmentsError || isBarbersError || isServicesError}
              dayAppointmentSummary={dayAppointmentSummary}
              canFilterProfessionals={canViewTeamAgenda}
              canCreateManualAppointment={canCreateManualAppointment}
              onOpenManualBooking={() => openManualBookingDialog()}
              onSelectAppointment={(appointment) => setSelectedAppointment(appointment)}
              getBarberName={getBarberName}
              getServiceName={getServiceName}
              getStatusLabel={getStatusLabel}
              getStatusClass={getStatusClass}
            />
          </TabsContent>

          {canPromoteAvailability && (
            <TabsContent value="promote-availability" className="outline-none">
              <Suspense fallback={<div className="flex min-h-[320px] items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>}>
                <AvailabilityPromotionTab
                  key={activeLocation?.id ?? "no-location"}
                  location={activeLocation}
                  publicBaseUrl={multiLocationConfig?.publicUrl}
                  barbers={barbers}
                  services={services}
                  availabilityRows={allAvailabilityRows}
                  shopAvailabilityRows={shopAvailabilityRows as ShopAvailabilityRow[] | undefined}
                  hasAvailabilityInputError={isServicesError || isBarbersError || isBarberAvailabilityError || isShopAvailabilityError || isRuntimeConfigError}
                  bookingSlotIntervalMinutes={multiLocationConfig ? bookingSlotIntervalMinutes : undefined}
                />
              </Suspense>
            </TabsContent>
          )}

          <TabsContent value="barbers" className="outline-none">
            <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-xl font-bold text-white">Equipa de Barbeiros</h2>
                <p className="text-sm text-gray-400">
                  Barbeiros ativos aparecem no site, na agenda e nas reservas.
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                {archivedBarbers.length > 0 ? (
                  <Button
                    variant="outline"
                    className="border-white/10 text-sm"
                    onClick={() => setShowArchivedBarbers((current) => !current)}
                  >
                    {showArchivedBarbers ? "Ocultar arquivados" : `Mostrar arquivados (${archivedBarbers.length})`}
                  </Button>
                ) : null}
              {canAssignTeamLocation && multiLocationConfig?.enabled && <AssociateBarberDialog key={activeLocationId} />}
              {canCreateProfessional && <Dialog open={isAddingBarber} onOpenChange={(open) => {
                if (!open && addBarberSubmissionRef.current) return;
                if (!open && !canDiscardNewBarber()) return;
                if (!open) setBarberFormData(emptyBarberFormData);
                if (open) {
                  setBarberFormData((current) => ({
                    ...current,
                    serviceIds: (services ?? []).filter(service => service.isActive !== false && service.isVisible !== false).map(service => service.id),
                  }));
                }
                setIsAddingBarber(open);
              }}>
                <DialogTrigger asChild>
                  <Button variant="gold" className="gap-2">
                    <Plus className="w-4 h-4" /> Adicionar Barbeiro
                  </Button>
                </DialogTrigger>
                <DialogContent className="bg-card border-white/10 text-white w-[95vw] max-h-[90vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>Adicionar Membro à Equipa</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4 pt-4">
                    <div>
                      <Label htmlFor="create-barber-name">Nome *</Label>
                      <Input id="create-barber-name"
                        value={barberFormData.name} 
                        onChange={e => setBarberFormData({...barberFormData, name: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                        required
                      />
                    </div>
                    <div>
                      <Label htmlFor="create-barber-specialty">Especialidade *</Label>
                      <Input id="create-barber-specialty"
                        value={barberFormData.specialty} 
                        onChange={e => setBarberFormData({...barberFormData, specialty: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                        required
                      />
                    </div>
                    <div>
                      <Label htmlFor="create-barber-email">Email de acesso</Label>
                      <Input id="create-barber-email"
                        type="email"
                        value={barberFormData.email} 
                        onChange={e => setBarberFormData({...barberFormData, email: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                      />
                    </div>
                    <div>
                      <Label>Bio</Label>
                      <Input 
                        value={barberFormData.bio} 
                        onChange={e => setBarberFormData({...barberFormData, bio: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                      />
                    </div>
                    <BarberColorField
                      value={barberFormData.color}
                      onChange={(color) => setBarberFormData({ ...barberFormData, color })}
                    />
                    <BarberPhotoPicker
                      inputId="new-barber-photo"
                      value={barberFormData.avatar}
                      fallbackSrc={getBarberAvatar({ name: barberFormData.name, avatar: null })}
                      onChange={(avatar) => setBarberFormData({ ...barberFormData, avatar })}
                      onRemove={() => setBarberFormData({ ...barberFormData, avatar: "" })}
                      toast={toast}
                    />
                    <BarberServicesPicker
                      services={services}
                      selectedServiceIds={getEffectiveServiceSelection(barberFormData.serviceIds, services)}
                      onChange={(serviceIds) => setBarberFormData({
                        ...barberFormData,
                        serviceIds: normalizeServiceSelection(serviceIds, getAllServiceIds(services)),
                      })}
                    />
                    <BarberCompensationFields
                      value={barberFormData}
                      onChange={(compensation) => setBarberFormData({ ...barberFormData, ...compensation })}
                    />
                    <Button 
                      variant="gold" 
                      className="w-full" 
                      disabled={isCreatingBarber}
                      onClick={handleAddBarber}
                    >
                      {isCreatingBarber ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      Criar Barbeiro
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {activeBarbers.map(barber => (
                <Card
                  key={barber.id}
                  data-testid="team-barber-card"
                  data-barber-id={barber.id}
                  className="relative min-w-0 overflow-hidden border-white/10 bg-card text-white"
                >
                  <div className="contents">
                    <img src={getBarberAvatar(barber)} alt="" className="absolute left-4 top-4 h-14 w-14 rounded-lg bg-muted object-cover md:h-16 md:w-16" />
                    {(multiLocationConfig?.enabled ? canAssignTeamLocation : canManageTeamGlobal) && <ConfirmAction
                      title={`Remover ${barber.name}?`}
                      description="Se tiver marcações futuras, reatribua-as primeiro. Se tiver apenas histórico, será ocultado para preservar relatórios."
                      confirmLabel="Remover"
                      confirmClassName="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      onConfirm={async () => {
                        try {
                          await openBarberRemovalFlow(barber);
                        } catch (err: any) {
                          toast({ title: "Erro", description: err.message || "Não foi possível remover o barbeiro.", variant: "destructive" });
                        }
                      }}
                    >
                      <Button
                        variant="destructive"
                        size="icon"
                        className="absolute right-2 top-2 h-10 w-10"
                        aria-label={`Remover ${barber.name}`}
                      >
                        <XCircle className="w-4 h-4" />
                      </Button>
                    </ConfirmAction>}
                  </div>
                  <CardContent className="p-4">
                    <div className="mb-3 min-h-14 pl-[4.25rem] pr-9 [overflow-wrap:anywhere] md:min-h-16 md:pl-20">
                      <div className="flex items-center gap-2">
                        <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: normalizeBarberColor(barber.color) }} />
                        <h3 className="min-w-0 font-bold leading-tight md:text-lg">{barber.name}</h3>
                      </div>
                      <p className="mt-1 text-sm text-primary">{barber.specialty}</p>
                    </div>
                    {multiLocationConfig?.enabled && (barber.locationCount ?? 0) > 1 && (
                      <p className="mb-3 text-xs text-gray-400">Partilhado entre lojas: perfil e acesso comuns; serviços, horário e modelo financeiro próprios de cada loja.</p>
                    )}
                    <p className="mb-3 line-clamp-2 text-xs text-gray-400">
                      {formatBarberServicesSummary(barber, services)}
                    </p>
                    {canSeeCompensation && <p className="mb-3 rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-xs text-gray-400">
                      {getCompensationSummary(barber)}
                    </p>}
                    {usesCanonicalAuth && canManageUsers && (
                      <div className="mb-3 flex flex-col gap-2 rounded-lg border border-white/10 bg-background/40 p-3 text-xs min-[420px]:flex-row min-[420px]:items-center min-[420px]:justify-between">
                        <span className="text-gray-300">
                          Acesso ao painel: <strong className={barber.userId ? "text-emerald-300" : "text-gray-100"}>{barber.userId ? "Sim" : "Não"}</strong>
                        </span>
                        {barber.userId ? (
                          <Button type="button" variant="ghost" size="sm" className="h-7 justify-start px-2 text-[11px] min-[420px]:justify-center" onClick={() => setActiveTab("users")}>
                            Gerir acesso
                          </Button>
                        ) : (
                          <Button type="button" variant="outline" size="sm" className="h-7 justify-start px-2 text-[11px] min-[420px]:justify-center" onClick={() => setAccessInviteBarber(barber)}>
                            Dar acesso
                          </Button>
                        )}
                      </div>
                    )}
                    {multiLocationConfig?.enabled && activeLocation
                      && (canManageTeamHours || (canManageOwnHours && operationalProfessionalId === barber.id)) && (
                      <BarberLocationScheduleDialog
                        key={`${activeLocation.id}:${barber.id}`}
                        barber={barber}
                        location={activeLocation}
                      />
                    )}
                    <div className="flex flex-wrap gap-2">
                      {canEditProfessional && <Dialog open={editingBarberId === barber.id} onOpenChange={(open) => {
                        if (!open && savingBarberIdRef.current === barber.id) return;
                        if (!open) {
                          const serviceIds = (ids?: number[]) => getEffectiveServiceSelection(ids, services).slice().sort((a, b) => a - b);
                          const changed = editedFieldsChanged("[data-edit-barber-form] [id^='edit-barber-']:is(input,textarea)")
                            || getEditedBarberAvatar(barberAvatarDrafts, barber) !== (barber.avatar || "")
                            || (barberServiceDrafts[barber.id] !== undefined
                              && JSON.stringify(serviceIds(barberServiceDrafts[barber.id])) !== JSON.stringify(serviceIds(barber.serviceIds ?? undefined)))
                            || (barberCompensationDrafts[barber.id] !== undefined
                              && JSON.stringify(barberCompensationDrafts[barber.id]) !== JSON.stringify(getBarberCompensationFormData(barber)));
                          if (!confirmDiscard(changed)) return;
                          setBarberAvatarDrafts({});
                          setBarberServiceDrafts({});
                          setBarberCompensationDrafts({});
                        }
                        setEditingBarberId(open ? barber.id : null);
                      }}>
                        <DialogTrigger asChild>
                          <Button variant="outline" size="sm" className="flex-1 min-h-10 text-sm md:min-h-8 md:text-xs">Editar</Button>
                        </DialogTrigger>
                        <DialogContent className="bg-card border-white/10 text-white w-[95vw] max-h-[90vh] overflow-y-auto transition-none">
                          <DialogHeader><DialogTitle>Editar Barbeiro</DialogTitle></DialogHeader>
                          <div className="space-y-4 pt-4" data-edit-barber-form>
                            {canManageTeamGlobal && <div><Label>Nome</Label><Input defaultValue={barber.name} id={`edit-barber-name-${barber.id}`} className="bg-background border-white/10" /></div>}
                            {canManageTeamGlobal && <div><Label>Especialidade</Label><Input defaultValue={barber.specialty} id={`edit-barber-spec-${barber.id}`} className="bg-background border-white/10" /></div>}
                            {canManageTeamGlobal && <div className="space-y-2">
                              <Label htmlFor={`edit-barber-bio-${barber.id}`}>Bio</Label>
                              <Textarea
                                defaultValue={barber.bio || ""}
                                id={`edit-barber-bio-${barber.id}`}
                                className="min-h-24 bg-background border-white/10"
                                maxLength={1000}
                              />
                              <p className="text-xs leading-relaxed text-gray-400">
                                Este texto aparece na apresentação pública do barbeiro.
                              </p>
                            </div>}
                            {canManageTeamGlobal && canManageUsers && <div className="space-y-2">
                              <Label htmlFor={`edit-barber-email-${barber.id}`}>Email de acesso</Label>
                              <Input
                                type="email"
                                defaultValue={barber.email || ""}
                                id={`edit-barber-email-${barber.id}`}
                                className="bg-background border-white/10"
                                autoComplete="off"
                              />
                              <p className="text-xs leading-relaxed text-gray-400">
                                Ao alterar o email, o acesso e os convites anteriores são revogados. Crie depois um novo convite.
                              </p>
                            </div>}
                            {canManageTeamGlobal && <div className="space-y-2">
                              <Label>Cor na agenda</Label>
                              <Input type="color" defaultValue={normalizeBarberColor(barber.color)} id={`edit-barber-color-${barber.id}`} className="h-10 w-20 bg-background border-white/10 p-1" />
                            </div>}
                            {canManageTeamGlobal && <BarberPhotoPicker
                              inputId={`edit-barber-photo-${barber.id}`}
                              value={getEditedBarberAvatar(barberAvatarDrafts, barber)}
                              fallbackSrc={getBarberAvatar({ ...barber, avatar: null })}
                              onChange={(avatar) => setBarberAvatarDrafts((current) => ({ ...current, [barber.id]: avatar }))}
                              onRemove={() => setBarberAvatarDrafts((current) => ({ ...current, [barber.id]: null }))}
                              toast={toast}
                            />}
                            {canManageCatalogLocation && <BarberServicesPicker
                              services={services}
                              selectedServiceIds={getEffectiveServiceSelection(
                                Object.prototype.hasOwnProperty.call(barberServiceDrafts, barber.id)
                                  ? barberServiceDrafts[barber.id]
                                  : barber.serviceIds,
                                services,
                              )}
                              onChange={(serviceIds) => setBarberServiceDrafts((current) => ({
                                ...current,
                                [barber.id]: normalizeServiceSelection(serviceIds, getAllServiceIds(services)),
                              }))}
                            />}
                            {canManageCompensation && <BarberCompensationFields
                              value={
                                Object.prototype.hasOwnProperty.call(barberCompensationDrafts, barber.id)
                                  ? barberCompensationDrafts[barber.id]
                                  : getBarberCompensationFormData(barber)
                              }
                              onChange={(compensation) => setBarberCompensationDrafts((current) => ({
                                ...current,
                                [barber.id]: compensation,
                              }))}
                            />}
                            <Button
                              variant="gold"
                              className="w-full"
                              disabled={savingBarberId === barber.id}
                              onClick={async (event) => {
                                if (savingBarberIdRef.current !== null) return;
                                savingBarberIdRef.current = barber.id;
                                setSavingBarberId(barber.id);
                                try {
                                  const formRoot = event.currentTarget.closest("[data-edit-barber-form]");
                                  const name = formRoot?.querySelector<HTMLInputElement>(`#edit-barber-name-${barber.id}`)?.value || "";
                                  const specialty = formRoot?.querySelector<HTMLInputElement>(`#edit-barber-spec-${barber.id}`)?.value || "";
                                  const bio = formRoot?.querySelector<HTMLTextAreaElement>(`#edit-barber-bio-${barber.id}`)?.value.trim() || "";
                                  const email = formRoot?.querySelector<HTMLInputElement>(`#edit-barber-email-${barber.id}`)?.value.trim() || "";
                                  const color = formRoot?.querySelector<HTMLInputElement>(`#edit-barber-color-${barber.id}`)?.value || defaultBarberColor;
                                  const avatar = getEditedBarberAvatar(barberAvatarDrafts, barber);
                                  const hasServiceDraft = Object.prototype.hasOwnProperty.call(barberServiceDrafts, barber.id);
                                  const compensationDraft = Object.prototype.hasOwnProperty.call(barberCompensationDrafts, barber.id)
                                    ? barberCompensationDrafts[barber.id]
                                    : getBarberCompensationFormData(barber);
                                  const selectedServiceIds = getEffectiveServiceSelection(
                                    hasServiceDraft ? barberServiceDrafts[barber.id] : barber.serviceIds,
                                    services,
                                  );
                                  const payload: Record<string, unknown> = {
                                    ...(canManageTeamGlobal ? {
                                      name,
                                      specialty,
                                      bio: bio || null,
                                      color: normalizeBarberColor(color),
                                      ...(Object.prototype.hasOwnProperty.call(barberAvatarDrafts, barber.id)
                                        ? { avatar: avatar || null } : {}),
                                    } : {}),
                                    ...(canManageTeamGlobal && canManageUsers ? { email } : {}),
                                    ...(canManageCompensation ? getBarberCompensationPayload(compensationDraft) : {}),
                                  };
                                  if (canManageCatalogLocation && hasServiceDraft) {
                                    payload.serviceIds = normalizeServiceSelection(selectedServiceIds, getAllServiceIds(services));
                                  }

                                  const response = await apiRequest("PATCH", `/api/barbers/${barber.id}`, payload);
                                  const updatedBarber = await response.json();
                                  refreshBarbersCache(updatedBarber);
                                  void queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
                                  setBarberAvatarDrafts((current) => {
                                    const next = { ...current };
                                    delete next[barber.id];
                                    return next;
                                  });
                                  setBarberServiceDrafts((current) => {
                                    const next = { ...current };
                                    delete next[barber.id];
                                    return next;
                                  });
                                  setBarberCompensationDrafts((current) => {
                                    const next = { ...current };
                                    delete next[barber.id];
                                    return next;
                                  });
                                  setEditingBarberId(null);
                                  toast({
                                    title: "Sucesso",
                                    description: updatedBarber.accessReset
                                      ? "Email atualizado. O acesso anterior foi revogado; crie um novo convite para o barbeiro."
                                      : "Barbeiro atualizado.",
                                  });
                                } catch (err: any) {
                                  toast({
                                    title: "Erro",
                                    description: err.message || "Não foi possível atualizar o barbeiro.",
                                    variant: "destructive",
                                  });
                                } finally {
                                  savingBarberIdRef.current = null;
                                  setSavingBarberId(null);
                                }
                              }}
                            >
                              {savingBarberId === barber.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                              {savingBarberId === barber.id ? "A guardar..." : "Guardar"}
                            </Button>
                          </div>
                        </DialogContent>
                      </Dialog>}
                      {!usesCanonicalAuth && canManageUsers && <ConfirmAction
                        title={`Criar convite para ${barber.name}?`}
                        description="Se já existir outro convite, esse link deixa de funcionar. A palavra-passe atual mantém-se válida até o novo convite ser aceite."
                        confirmLabel="Criar convite"
                        confirmClassName="bg-primary text-primary-foreground hover:bg-primary/90"
                        onConfirm={async () => { await handleCreateBarberInvite(barber); }}
                      >
                        <Button
                          variant="outline"
                          size="sm"
                          className="flex-1 min-h-10 text-xs md:min-h-8 border-red-500/20 text-red-400 hover:bg-red-500/10"
                          disabled={invitingBarberId === barber.id}
                        >
                          {invitingBarberId === barber.id
                            ? <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                            : <Copy className="mr-1 h-3 w-3" />}
                          {invitingBarberId === barber.id ? "A criar..." : "Convite"}
                        </Button>
                      </ConfirmAction>}
                      {(multiLocationConfig?.enabled ? canAssignTeamLocation : canManageTeamGlobal) && <Button
                        variant="outline"
                        size="sm"
                        className="min-h-10 text-xs text-gray-400 border-white/5 md:min-h-8"
                        onClick={async () => {
                          try {
                            const response = await apiRequest("PATCH", `/api/barbers/${barber.id}`, { isVisible: !barber.isVisible });
                            const updatedBarber = await response.json();
                            await refreshBarbersCache(updatedBarber);
                            queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
                            toast({
                              title: "Sucesso",
                              description: barber.isVisible ? "Barbeiro ocultado." : "Barbeiro visível no site.",
                            });
                          } catch (err: any) {
                            toast({
                              title: "Erro",
                              description: err.message || "Não foi possível atualizar a visibilidade do barbeiro.",
                              variant: "destructive",
                            });
                          }
                        }}
                      >
                        {barber.isVisible ? "Visível" : "Oculto"}
                      </Button>}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
            {activeBarbers.length === 0 && (isLoadingBarbers || isFetchingBarbers) ? (
              <div className="mt-6 flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-card p-6 text-center text-sm text-gray-400">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                A carregar barbeiros...
              </div>
            ) : null}
            {activeBarbers.length === 0 && isBarbersError ? (
              <div className="mt-6 rounded-lg border border-red-500/30 bg-red-500/10 p-6 text-center text-sm text-red-100">
                Não foi possível carregar a equipa. Atualize a página e tente novamente.
              </div>
            ) : null}
            {activeBarbers.length === 0 && !isLoadingBarbers && !isFetchingBarbers && !isBarbersError ? (
              <div className="mt-6 rounded-lg border border-white/10 bg-card p-6 text-center text-sm text-gray-400">
                Não há barbeiros ativos neste momento.
              </div>
            ) : null}
            {showArchivedBarbers && archivedBarbers.length > 0 ? (
              <div className="mt-8 space-y-3">
                <div>
                  <h3 className="text-base font-semibold text-white">Barbeiros arquivados</h3>
                  <p className="text-sm text-gray-400">
                    Ficam guardados para histórico e relatórios, mas não aparecem no site, na agenda nem nas novas reservas.
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {archivedBarbers.map((barber) => (
                    <div key={barber.id} className="flex items-center gap-3 rounded-lg border border-white/10 bg-card p-3 text-white">
                      <img
                        src={getBarberAvatar(barber)}
                        className="h-14 w-14 rounded-md object-cover"
                        alt=""
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{barber.name}</p>
                        <p className="truncate text-sm text-gray-400">{barber.specialty}</p>
                      </div>
                      {(multiLocationConfig?.enabled ? canAssignTeamLocation : canManageTeamGlobal) && <Button
                        variant="outline"
                        size="sm"
                        className="border-white/10"
                        onClick={async () => {
                          try {
                            await updateBarberVisibility(barber, true);
                          } catch (err: any) {
                            toast({
                              title: "Erro",
                              description: err.message || "Não foi possível reativar o barbeiro.",
                              variant: "destructive",
                            });
                          }
                        }}
                      >
                        Reativar
                      </Button>}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            <Dialog open={Boolean(accessInviteBarber)} onOpenChange={(open) => { if (!open && invitingBarberIdRef.current === null) setAccessInviteBarber(null); }}>
              <DialogContent className="w-[calc(100vw-1rem)] border-white/10 bg-card text-white sm:max-w-lg">
                <DialogHeader>
                  <DialogTitle>Dar acesso ao painel</DialogTitle>
                  <DialogDescription>
                    O sistema cria o User, associa o Professional e envia um convite seguro, sem expor a complexidade interna.
                  </DialogDescription>
                </DialogHeader>
                {accessInviteBarber && (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="professional-access-email">Email</Label>
                      <Input id="professional-access-email" type="email" value={accessInviteBarber.email || ""} readOnly className="border-white/10 bg-background" />
                      {!accessInviteBarber.email && <p role="alert" className="text-xs text-amber-200">Adicione primeiro um email na edição do Professional.</p>}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
                        <p className="text-xs text-gray-400">Tipo de acesso</p>
                        <p className="mt-1 font-semibold text-white">Professional</p>
                      </div>
                      <div className="rounded-lg border border-white/10 bg-background/40 p-3">
                        <p className="text-xs text-gray-400">Localização</p>
                        <p className="mt-1 font-semibold text-white">{activeLocation?.name || "Localização ativa"}</p>
                      </div>
                    </div>
                    <p className="text-xs leading-relaxed text-gray-400">
                      Terá acesso operacional à agenda, marcações, clientes e resultados próprios nesta localização. Não recebe acesso administrativo.
                    </p>
                  </div>
                )}
                <DialogFooter>
                  <Button type="button" variant="outline" disabled={invitingBarberId !== null} onClick={() => setAccessInviteBarber(null)}>Cancelar</Button>
                  <Button
                    type="button"
                    variant="gold"
                    disabled={!accessInviteBarber?.email || invitingBarberId !== null}
                    onClick={async () => {
                      if (!accessInviteBarber) return;
                      if (await handleCreateBarberInvite(accessInviteBarber)) setAccessInviteBarber(null);
                    }}
                  >
                    {invitingBarberId === accessInviteBarber?.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {invitingBarberId === accessInviteBarber?.id ? "A enviar..." : "Enviar convite"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </TabsContent>

          <TabsContent value="blacklist" className="outline-none">
            <Card className="bg-card border-white/10 text-white">
              <CardHeader className="max-sm:p-4">
                <CardTitle className="flex items-center gap-2 text-red-400">
                  <User className="w-5 h-5" /> Clientes bloqueados
                </CardTitle>
                <p className="text-sm text-gray-400">Clientes nesta lista não conseguirão fazer marcações online através do site.</p>
              </CardHeader>
              <CardContent className="max-sm:px-3">
                <div className="space-y-4">
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 p-3 bg-white/5 rounded-xl border border-white/10">
                    <div className="space-y-2">
                      <Label htmlFor="bl-phone" className="text-xs">Telemóvel (obrigatório)</Label>
                      <InternationalPhoneInput
                        id="bl-phone"
                        value={blacklistForm.phone}
                        countryCode={blacklistPhoneCountryCode}
                        onValueChange={(phone, countryCode) => {
                          setBlacklistPhoneCountryCode(countryCode);
                          setBlacklistForm((current) => ({ ...current, phone }));
                        }}
                        countryAriaLabel="País do número a bloquear"
                        countryButtonClassName="max-sm:w-[108px] max-sm:gap-1 max-sm:px-2"
                        inputClassName="max-sm:px-2"
                        autoComplete="tel"
                        className="h-10 focus-within:border-red-400/60 focus-within:ring-red-400/30"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="bl-email" className="text-xs">Email (opcional)</Label>
                      <Input
                        id="bl-email"
                        type="email"
                        autoComplete="email"
                        value={blacklistForm.email}
                        onChange={(event) => setBlacklistForm((current) => ({ ...current, email: event.target.value }))}
                        className="bg-background border-white/10"
                        placeholder="cliente@email.com"
                      />
                    </div>
                    <div className="flex items-end">
                      <Button variant="destructive" className="w-full" disabled={isSubmittingBlacklist} onClick={handleAddBlacklistEntryWithFutureCheck}>Bloquear cliente</Button>
                    </div>
                  </div>

                  <div className="rounded-xl lg:border lg:border-white/10">
                    <table className="w-full text-left text-sm max-lg:block">
                      <thead className="max-lg:sr-only bg-white/5 uppercase text-xs font-bold text-gray-400">
                        <tr>
                          <th className="px-6 py-4">Telemóvel</th>
                          <th className="px-6 py-4">Email</th>
                          <th className="px-6 py-4">Data do bloqueio</th>
                          <th className="text-right lg:px-6 lg:py-4">Ação</th>
                        </tr>
                      </thead>
                      <tbody className="max-lg:grid max-lg:gap-3 lg:divide-y lg:divide-white/5">
                        {blacklistEntries?.map((entry: any) => (
                          <tr key={entry.id} className="hover:bg-white/5 max-lg:grid max-lg:min-w-0 max-lg:gap-1 max-lg:rounded-xl max-lg:border max-lg:border-border max-lg:p-3">
                            <td className="font-mono font-semibold lg:px-6 lg:py-4">{formatPhoneForDisplay(entry.phone)}</td>
                            <td className="min-w-0 [overflow-wrap:anywhere] lg:px-6 lg:py-4">{entry.email || "Sem email"}</td>
                            <td className="text-muted-foreground max-lg:text-xs lg:px-6 lg:py-4"><span className="lg:hidden">Bloqueio desde </span>{format(parseISO(entry.createdAt), "dd/MM/yyyy")}</td>
                            <td className="text-right lg:px-6 lg:py-4">
                              <Button variant="ghost" size="sm" className="text-foreground max-lg:mt-1 max-lg:h-10 max-lg:w-full max-lg:border max-lg:border-border" onClick={async () => {
                                try {
                                  await apiRequest("DELETE", `/api/admin/blacklist/${entry.id}`);
                                  queryClient.invalidateQueries({ queryKey: ["/api/admin/blacklist"] });
                                  queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
                                  toast({ title: "Sucesso", description: "Cliente removido da lista de bloqueio." });
                                } catch (err: any) {
                                  toast({ title: "Erro", description: err.message || "Não foi possível remover o cliente da lista de bloqueio.", variant: "destructive" });
                                }
                              }}>Desbloquear</Button>
                            </td>
                          </tr>
                        ))}
                        {(!blacklistEntries || blacklistEntries.length === 0) && (
                          <tr><td colSpan={4} className="px-4 py-8 text-center text-gray-300">
                            {loadingBlacklist ? <span role="status">A carregar contactos…</span>
                              : blacklistError ? <span role="alert">Não foi possível carregar os contactos bloqueados.</span>
                              : "Nenhum cliente bloqueado."}
                          </td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </CardContent>
            </Card>

          </TabsContent>

          <TabsContent value="services" className="outline-none">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
              <h2 className="text-xl font-bold text-white">Serviços Disponíveis</h2>
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                {canManageCatalogGlobal && (
                  <ServiceCategoriesManager
                    categories={serviceCategories}
                    isLoading={isLoadingServiceCategories}
                    isError={isServiceCategoriesError}
                  />
                )}
                {canManageCatalogLocation && multiLocationConfig?.enabled && (
                  <AssociateServiceDialog
                    locationName={activeLocation?.name}
                    onChanged={refreshBookableLocationsCache}
                  />
                )}
                {canManageCatalogGlobal && canManageCatalogLocation && <Dialog open={isAddingService} onOpenChange={(open) => {
                  if (!open && addServiceSubmissionRef.current) return;
                  if (!open) {
                    if (!canDiscardNewService()) return;
                    setServiceFormData(emptyServiceFormData);
                    setServicePriceInput("0");
                    setServicePriceError("");
                  }
                  setIsAddingService(open);
                }}>
                <DialogTrigger asChild>
                  <Button variant="gold" className="w-full gap-2 sm:w-auto">
                    <Plus className="w-4 h-4" /> Adicionar Serviço
                  </Button>
                </DialogTrigger>
                <DialogContent className="bg-card border-white/10 text-white">
                  <DialogHeader>
                    <DialogTitle>Novo Serviço</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4 pt-4">
                    <div>
                      <Label htmlFor="create-service-name">Nome *</Label>
                      <Input id="create-service-name"
                        value={serviceFormData.name} 
                        onChange={e => setServiceFormData({...serviceFormData, name: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                        required
                      />
                    </div>
                    <div>
                      <Label htmlFor="create-service-description">Descrição</Label>
                      <Input id="create-service-description"
                        value={serviceFormData.description} 
                        onChange={e => setServiceFormData({...serviceFormData, description: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                      />
                    </div>
                    <div>
                      <Label>Nome curto na agenda (opcional)</Label>
                      <Input
                        value={serviceFormData.agendaLabel}
                        onChange={e => setServiceFormData({...serviceFormData, agendaLabel: e.target.value})}
                        className="bg-background border-white/10 text-white"
                        maxLength={40}
                      />
                    </div>
                    <div>
                      <Label htmlFor="create-service-price">Preço (€) *</Label>
                      <Input 
                        id="create-service-price" type="text" inputMode="decimal"
                        value={servicePriceInput}
                        onChange={e => { setServicePriceInput(e.target.value); setServicePriceError(""); }}
                        aria-invalid={Boolean(servicePriceError)} aria-describedby={servicePriceError ? "create-service-price-error" : undefined}
                        className="bg-background border-white/10 text-white" 
                        required
                      />
                      {servicePriceError && <p id="create-service-price-error" role="alert" className="text-xs text-destructive">{servicePriceError}</p>}
                    </div>
                    <div>
                      <Label>Duração (Min) *</Label>
                      <Input 
                        type="number" 
                        value={serviceFormData.duration} 
                        onChange={e => setServiceFormData({...serviceFormData, duration: Number(e.target.value)})} 
                        className="bg-background border-white/10 text-white" 
                        required
                      />
                    </div>
                    {serviceCategories.some((category) => category.isActive) && (
                      <div>
                        <Label>Categoria</Label>
                        <Select
                          value={serviceFormData.categoryId === null ? "none" : String(serviceFormData.categoryId)}
                          onValueChange={(value) => setServiceFormData({
                            ...serviceFormData,
                            categoryId: value === "none" ? null : Number(value),
                          })}
                        >
                          <SelectTrigger className="border-white/10 bg-background text-white">
                            <SelectValue placeholder="Sem categoria" />
                          </SelectTrigger>
                          <SelectContent className={serviceCategorySelectContentClassName}>
                            <SelectItem className={serviceCategorySelectItemClassName} value="none">Sem categoria</SelectItem>
                            {serviceCategories.filter((category) => category.isActive).map((category) => (
                              <SelectItem className={serviceCategorySelectItemClassName} key={category.id} value={String(category.id)}>{category.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    <Button 
                      variant="gold" 
                      className="w-full" 
                      disabled={isCreatingService}
                      onClick={handleAddService}
                    >
                      {isCreatingService ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      Criar Serviço
                    </Button>
                  </div>
                </DialogContent>
                </Dialog>}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {services?.map(service => {
                const assignedCategory = serviceCategories.find((category) => category.id === service.categoryId);
                const hasBookableBarber = activeBarbers.some((barber) => canBarberPerformService(barber, service.id));
                const isServiceActiveHere = service.isActive ?? service.isVisible !== false;
                const showMissingBarberWarning = isServiceActiveHere
                  && !isLoadingBarbers
                  && !isBarbersError
                  && !hasBookableBarber;
                return (
                <Card key={service.id} data-testid={`admin-service-card-${service.id}`} className="bg-card border-white/10 text-white">
                  <CardHeader className="flex flex-row items-start justify-between gap-3">
                    <div className="min-w-0">
                      <CardTitle className="text-lg font-bold">{service.name}</CardTitle>
                      {assignedCategory && (
                        <span className={cn(
                          "mt-2 inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                          assignedCategory.isActive
                            ? "border-primary/30 bg-primary/10 text-primary"
                            : "border-white/10 bg-white/5 text-gray-400",
                        )}>
                          {assignedCategory.name}{assignedCategory.isActive ? "" : " · inativa"}
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 text-primary font-bold">{formatCents(service.price)}</span>
                  </CardHeader>
                  <CardContent>
                    <div className="mb-4 space-y-1 text-sm text-gray-400">
                      <p>{service.duration} min</p>
                      <p className="text-xs text-gray-500">Agenda: {service.agendaLabel || "etiqueta automática"}</p>
                    </div>
                    {showMissingBarberWarning && (
                      <div className="mb-4 flex gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200" role="status">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>Para este serviço aparecer nas marcações online, associe-o a pelo menos um barbeiro visível na área Equipa.</span>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Dialog open={editingServiceId === service.id} onOpenChange={(open) => {
                        if (!open && savingServiceIdRef.current === service.id) return;
                        if (!open) {
                          const changed = serviceCategoryDrafts[service.id] !== (service.categoryId ?? null)
                            || editedFieldsChanged("[data-edit-service-form] [id^='edit-service-']:is(input,textarea)");
                          if (!confirmDiscard(changed)) return;
                          setEditServicePriceError(null);
                        }
                        setEditingServiceId(open ? service.id : null);
                        if (open) {
                          setServiceCategoryDrafts((current) => ({
                            ...current,
                            [service.id]: service.categoryId ?? null,
                          }));
                        }
                      }}>
                        <DialogTrigger asChild>
                          <Button variant="outline" size="sm" className="flex-1 min-h-10 text-sm md:min-h-8 md:text-xs">Editar</Button>
                        </DialogTrigger>
                        <DialogContent className="bg-card border-white/10 text-white">
                          <DialogHeader><DialogTitle>Editar Serviço</DialogTitle></DialogHeader>
                          <div className="space-y-4 pt-4" data-edit-service-form>
                            {canManageCatalogGlobal && multiLocationConfig?.enabled && (
                              <div className="rounded-lg border border-amber-400/20 bg-amber-400/10 p-3 text-sm text-amber-100">
                                <p className="font-semibold">Dados globais</p>
                                <p className="mt-1 text-xs leading-relaxed text-amber-100/80">
                                  Nome, descrição, nome na agenda e categoria são partilhados. Alterá-los afeta todas as lojas associadas.
                                </p>
                              </div>
                            )}
                            {canManageCatalogGlobal && <div><Label>Nome</Label><Input defaultValue={service.name} id={`edit-service-name-${service.id}`} className="bg-background border-white/10" /></div>}
                            {canManageCatalogGlobal && <div><Label>Descrição</Label><Textarea defaultValue={service.description || ""} id={`edit-service-desc-${service.id}`} className="bg-background border-white/10" /></div>}
                            {canManageCatalogGlobal && <div>
                              <Label>Nome curto na agenda (opcional)</Label>
                              <Input
                                defaultValue={service.agendaLabel || ""}
                                id={`edit-service-agenda-label-${service.id}`}
                                className="bg-background border-white/10"
                                maxLength={40}
                              />
                            </div>}
                            {canManageCatalogGlobal && serviceCategories.length > 0 && (
                              <div>
                                <Label>Categoria</Label>
                                <Select
                                  value={(serviceCategoryDrafts[service.id] ?? null) === null ? "none" : String(serviceCategoryDrafts[service.id])}
                                  onValueChange={(value) => setServiceCategoryDrafts((current) => ({
                                    ...current,
                                    [service.id]: value === "none" ? null : Number(value),
                                  }))}
                                >
                                  <SelectTrigger className="border-white/10 bg-background text-white">
                                    <SelectValue placeholder="Sem categoria" />
                                  </SelectTrigger>
                                  <SelectContent className={serviceCategorySelectContentClassName}>
                                    <SelectItem className={serviceCategorySelectItemClassName} value="none">Sem categoria</SelectItem>
                                    {serviceCategories
                                      .filter((category) => category.isActive || category.id === service.categoryId)
                                      .map((category) => (
                                        <SelectItem className={serviceCategorySelectItemClassName} key={category.id} value={String(category.id)}>
                                          {category.name}{category.isActive ? "" : " (inativa)"}
                                        </SelectItem>
                                      ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            )}
                            {canManageCatalogLocation && multiLocationConfig?.enabled && (
                              <div className="border-t border-white/10 pt-4">
                                <p className="font-semibold text-white">Nesta loja</p>
                                <p className="mt-1 text-xs text-gray-400">
                                  O preço e a duração seguintes aplicam-se apenas a {activeLocation?.name || "esta loja"}.
                                </p>
                              </div>
                            )}
                            {canManageCatalogLocation && <div>
                              <Label htmlFor={`edit-service-price-${service.id}`}>{multiLocationConfig?.enabled ? "Preço nesta loja (€)" : "Preço (€)"}</Label>
                              <Input type="text" inputMode="decimal" defaultValue={(service.price / 100).toFixed(2).replace(".", ",")} id={`edit-service-price-${service.id}`} className="bg-background border-white/10" aria-invalid={editServicePriceError === service.id} aria-describedby={editServicePriceError === service.id ? `edit-service-price-error-${service.id}` : undefined} onChange={() => setEditServicePriceError(null)} />
                {editServicePriceError === service.id && <p id={`edit-service-price-error-${service.id}`} role="alert" className="text-xs text-destructive">Indique um preço válido, igual ou superior a 0 €.</p>}
                              {multiLocationConfig?.enabled && <p className="mt-1 text-xs text-gray-500">Valor base global: {formatCents(service.basePrice ?? service.price)}</p>}
                            </div>}
                            {canManageCatalogLocation && <div>
                              <Label htmlFor={`edit-service-dur-${service.id}`}>{multiLocationConfig?.enabled ? "Duração nesta loja (Min)" : "Duração (Min)"}</Label>
                              <Input type="number" defaultValue={service.duration} id={`edit-service-dur-${service.id}`} className="bg-background border-white/10" />
                              {multiLocationConfig?.enabled && <p className="mt-1 text-xs text-gray-500">Duração base global: {service.baseDuration ?? service.duration} min</p>}
                            </div>}
                            <Button variant="gold" className="w-full" disabled={savingServiceId === service.id} onClick={async (event) => {
                              if (savingServiceIdRef.current !== null) return;
                              savingServiceIdRef.current = service.id;
                              setSavingServiceId(service.id);
                              try {
                                const formRoot = event.currentTarget.closest("[data-edit-service-form]");
                                const name = formRoot?.querySelector<HTMLInputElement>(`#edit-service-name-${service.id}`)?.value || "";
                                const description = formRoot?.querySelector<HTMLTextAreaElement>(`#edit-service-desc-${service.id}`)?.value || "";
                                const agendaLabel = getAgendaLabelPayload(formRoot?.querySelector<HTMLInputElement>(`#edit-service-agenda-label-${service.id}`)?.value);
                                const priceField = formRoot?.querySelector<HTMLInputElement>(`#edit-service-price-${service.id}`);
                  const price = parseServicePriceInput(priceField?.value ?? "");
                  if (price === null) { setEditServicePriceError(service.id); priceField?.focus(); return; }
                                const duration = Number(formRoot?.querySelector<HTMLInputElement>(`#edit-service-dur-${service.id}`)?.value || 0);
                                const categoryId = Object.prototype.hasOwnProperty.call(serviceCategoryDrafts, service.id)
                                  ? serviceCategoryDrafts[service.id]
                                  : service.categoryId ?? null;
                                const payload = {
                                  ...(canManageCatalogGlobal ? { name, description, agendaLabel, categoryId } : {}),
                                  ...(canManageCatalogLocation
                                    ? multiLocationConfig?.enabled
                                      ? { priceOverride: price, durationOverride: duration }
                                      : { price, duration }
                                    : {}),
                                };
                                const response = await apiRequest("PATCH", `/api/services/${service.id}`, payload);
                                if (canManageCatalogGlobal) await assertServiceAgendaLabelPersisted(response, agendaLabel);
                                queryClient.invalidateQueries({ queryKey: ["/api/services"] });
                                queryClient.invalidateQueries({ queryKey: ["/api/service-categories"] });
                                refreshBookableLocationsCache();
                                queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
                                setEditingServiceId(null);
                                toast({ title: "Sucesso", description: "Serviço atualizado." });
                              } catch (err: any) {
                                toast({ title: "Erro", description: err.message || "Erro ao atualizar serviço.", variant: "destructive" });
                              } finally {
                                savingServiceIdRef.current = null;
                                setSavingServiceId(null);
                              }
                            }}>
                              {savingServiceId === service.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                              Guardar
                            </Button>
                          </div>
                        </DialogContent>
                      </Dialog>
                      {(multiLocationConfig?.enabled ? canManageCatalogLocation : canManageCatalogGlobal && canManageCatalogLocation) && <ConfirmAction
                        title={multiLocationConfig?.enabled
                          ? `Retirar ${service.name} desta loja?`
                          : `Remover ${service.name}?`}
                        description={multiLocationConfig?.enabled
                          ? `O serviço deixa de estar disponível em ${activeLocation?.name || "esta loja"}, sem afetar as outras lojas nem as marcações antigas.`
                          : "As marcações antigas ficam guardadas, mas este serviço deixa de estar disponível."}
                        confirmLabel={multiLocationConfig?.enabled ? "Retirar desta loja" : "Remover"}
                        confirmClassName="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        onConfirm={async () => {
                          try {
                            await apiRequest("DELETE", `/api/services/${service.id}`);
                            queryClient.invalidateQueries({ queryKey: ["/api/services"] });
                            queryClient.invalidateQueries({ queryKey: ["/api/service-categories"] });
                            refreshBookableLocationsCache();
                            queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
                            toast({ title: "Sucesso", description: multiLocationConfig?.enabled ? "Serviço retirado desta loja." : "Serviço removido." });
                          } catch {
                            toast({ title: "Erro", description: "Não foi possível remover o serviço. Verifique se existem marcações associadas.", variant: "destructive" });
                          }
                        }}
                      >
                        <Button variant="ghost" size="sm" className="min-h-10 text-red-400 hover:text-red-300 md:min-h-8">
                          {multiLocationConfig?.enabled ? "Retirar" : "Remover"}
                        </Button>
                      </ConfirmAction>}
                      {canManageCatalogLocation && <Button
                        variant="outline"
                        size="sm"
                        className="min-h-10 text-xs text-gray-400 border-white/5 md:min-h-8"
                        onClick={async () => {
                          try {
                            await apiRequest("PATCH", `/api/services/${service.id}`, multiLocationConfig?.enabled
                              ? { isActive: !isServiceActiveHere }
                              : { isVisible: !isServiceActiveHere });
                            queryClient.invalidateQueries({ queryKey: ["/api/services"] });
                            refreshBookableLocationsCache();
                            queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
                            toast({
                              title: "Sucesso",
                              description: isServiceActiveHere
                                ? (multiLocationConfig?.enabled ? "Serviço ocultado nesta loja." : "Serviço ocultado.")
                                : (multiLocationConfig?.enabled ? "Serviço ativo nesta loja." : "Serviço visível no site."),
                            });
                          } catch (err: any) {
                            toast({
                              title: "Erro",
                              description: err.message || "Não foi possível atualizar a visibilidade do serviço.",
                              variant: "destructive",
                            });
                          }
                        }}
                      >
                        {isServiceActiveHere
                          ? (multiLocationConfig?.enabled ? "Ativo nesta loja" : "Visível")
                          : (multiLocationConfig?.enabled ? "Inativo nesta loja" : "Oculto")}
                      </Button>}
                    </div>
                  </CardContent>
                </Card>
                );
              })}
            </div>
            {(!services || services.length === 0) && (isLoadingServices || isFetchingServices) ? (
              <div className="mt-6 flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-card p-6 text-center text-sm text-gray-400">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                A carregar serviços...
              </div>
            ) : null}
            {(!services || services.length === 0) && isServicesError ? (
              <div className="mt-6 rounded-lg border border-red-500/30 bg-red-500/10 p-6 text-center text-sm text-red-100">
                Não foi possível carregar os serviços. Atualize a página e tente novamente.
              </div>
            ) : null}
            {services && services.length === 0 && !isLoadingServices && !isFetchingServices && !isServicesError ? (
              <div className="mt-6 rounded-lg border border-white/10 bg-card p-6 text-center text-sm text-gray-400">
                Não há serviços ativos neste momento.
              </div>
            ) : null}
          </TabsContent>

          {canManageExtras && (
            <TabsContent value="extras" className="outline-none">
              <ExtrasManager enabled={activeTab === "extras"} />
            </TabsContent>
          )}

          <TabsContent value="settings" className="outline-none">
            {user?.role === "admin" && activeLocationId !== null && (
              <BookingMaintenanceSettings key={activeLocationId} locationId={activeLocationId}
                timeZone={activeLocation?.timezone || "Europe/Lisbon"} />
            )}
            <Card className="bg-card border-white/10 text-white">
              <CardHeader className="border-b border-white/10 pb-5">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-xl font-bold">
                      <CalendarIcon className="h-5 w-5 text-primary" /> Horário base da barbearia
                    </CardTitle>
                    <p className="mt-2 max-w-2xl text-sm text-gray-400">
                      Este horário define quando a loja aceita marcações. Ausências, férias e ajustes pontuais são geridos na Agenda.
                    </p>
                    <p role="status" className={cn("mt-2 text-sm font-medium", shopHoursChanged ? "text-primary" : "text-muted-foreground")}>
                      {isSavingShopAvailability ? "A guardar…" : shopHoursChanged ? "Alterações por guardar" : savedShopHours ? "Sem alterações" : ""}
                    </p>
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Button
                      variant="gold"
                      className="gap-2"
                      disabled={!shopHoursChanged || isSavingShopAvailability || shopAvailabilityIssues.length > 0}
                      onClick={handleSaveShopAvailability}
                    >
                      {isSavingShopAvailability ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                      {isSavingShopAvailability ? "A guardar..." : "Guardar horário"}
                    </Button>
                  </div>
                </div>
              </CardHeader>
              {!savedShopHours ? (
                <CardContent className="p-4 text-sm" role={isShopAvailabilityError ? "alert" : "status"}>
                  {isShopAvailabilityError ? "Não foi possível carregar o horário da loja." : "A carregar o horário…"}
                </CardContent>
              ) : (
                <CardContent className="space-y-4 p-4 md:p-5">
                <details className="rounded-xl border border-white/10 bg-background/40 px-3">
                  <summary className="cursor-pointer py-3 text-sm font-semibold">Resumo semanal</summary>
                  <div className="grid gap-2 pb-3 md:grid-cols-2 xl:grid-cols-4">
                    {weekDays.map((day) => (
                      <div key={day.id} className="flex items-center justify-between gap-3 rounded-lg bg-white/[0.03] px-3 py-2">
                        <span className="text-sm font-medium text-white">{day.short}</span>
                        <span className={cn("text-right text-xs", shopAvailabilityForm[day.id]?.isWorking ? "text-gray-300" : "text-gray-500")}>
                          {formatAvailabilitySummary(shopAvailabilityForm[day.id])}
                        </span>
                      </div>
                    ))}
                  </div>
                </details>

                {shopAvailabilityIssues.length > 0 && (
                  <div className="rounded-xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-200">
                    <div className="mb-2 flex items-center gap-2 font-bold">
                      <AlertTriangle className="h-4 w-4" /> Verifique o horário antes de guardar
                    </div>
                    <ul className="space-y-1">
                      {shopAvailabilityIssues.map((issue) => (
                        <li key={issue}>{issue}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="grid gap-3 xl:grid-cols-2">
                  {weekDays.map((day) => {
                    const dayConfig = shopAvailabilityForm[day.id];
                    const isWorking = dayConfig?.isWorking || false;
                    return (
                      <div
                        key={day.id}
                        className={cn(
                          "rounded-xl border border-white/10 p-4 transition-colors",
                          isWorking ? "bg-card hover:bg-white/[0.03]" : "bg-background/30",
                        )}
                      >
                        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                          <div className="flex items-center gap-3">
                            <div className={cn(
                              "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border text-sm font-bold",
                              isWorking ? "border-primary/30 bg-primary/10 text-primary" : "border-white/10 bg-white/5 text-gray-500",
                            )}>
                              {day.short}
                            </div>
                            <div>
                              <Label className="font-bold text-white">{day.label}</Label>
                              <p className={cn("mt-1 text-xs", isWorking ? "text-gray-400" : "text-gray-500")}>
                                {formatAvailabilitySummary(dayConfig)}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-3 md:justify-end">
                            <span className="text-sm text-gray-400">{isWorking ? "Aberta" : "Fechada"}</span>
                            <Switch
                              aria-label={"Aberto · " + day.label}
                              checked={isWorking}
                              onCheckedChange={(checked) => updateShopDay(day.id, (current) => ({
                                ...current,
                                isWorking: checked,
                              }))}
                            />
                          </div>
                        </div>

                        {isWorking ? (
                          <div className="mt-4 space-y-2">
                            {dayConfig.periods.map((period, index) => (
                              <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_40px] items-end gap-2 sm:max-w-xl">
                                <div className="min-w-0">
                                  <Label className="text-[11px] text-gray-400">Abre</Label>
                                  <ScheduleField aria-label="Abre"
                                    type="time"
                                    value={period.startTime}
                                    onValueChange={(next) => updateShopPeriod(day.id, index, { startTime: next })}
                                  />
                                </div>
                                <div className="min-w-0">
                                  <Label className="text-[11px] text-gray-400">Fecha</Label>
                                  <ScheduleField aria-label="Fecha"
                                    type="time"
                                    value={period.endTime}
                                    onValueChange={(next) => updateShopPeriod(day.id, index, { endTime: next })}
                                  />
                                </div>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-10 w-10 text-red-400 hover:text-red-300"
                                  disabled={dayConfig.periods.length === 1}
                                  aria-label={`Remover período de ${day.label}`}
                                  onClick={() => updateShopDay(day.id, (current) => ({
                                    ...current,
                                    periods: current.periods.filter((_, periodIndex) => periodIndex !== index),
                                  }))}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            ))}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-9 gap-2 border-white/10 text-xs"
                              onClick={() => updateShopDay(day.id, (current) => ({
                                ...current,
                                periods: [...current.periods, { startTime: "14:00", endTime: "18:00" }],
                              }))}
                            >
                              <Plus className="h-3.5 w-3.5" /> Adicionar período
                            </Button>
                          </div>
                        ) : (
                          <div className="mt-4 rounded-lg border border-dashed border-white/10 px-3 py-3 text-sm text-gray-500">
                            Loja fechada neste dia.
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <Button
                  variant="gold"
                  className="w-full gap-2 md:hidden"
                  disabled={!shopHoursChanged || isSavingShopAvailability || shopAvailabilityIssues.length > 0}
                  onClick={handleSaveShopAvailability}
                >
                  {isSavingShopAvailability ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                  {isSavingShopAvailability ? "A guardar..." : "Guardar horário"}
                </Button>
                </CardContent>
              )}
            </Card>
          </TabsContent>

          {canManageLocations && (multiLocationConfig?.enabled || canManageSingleLocation) && (
            <TabsContent value="locations" className="outline-none">
              <LocationsTab
                maxLocations={multiLocationConfig?.maxLocations ?? 1}
                mode={multiLocationConfig?.enabled ? "multiple" : "single"}
              />
            </TabsContent>
          )}

          {usesCanonicalAuth && canManageUsers && user?.userId && user.access && (
            <TabsContent value="users" className="outline-none">
              <UserAccessManager
                enabled={activeTab === "users"}
                currentUserId={user.userId}
                currentAccess={user.access}
                locations={availableLocations}
                professionals={(barbers ?? []).map((barber) => ({
                  id: barber.id,
                  name: barber.name,
                  userId: barber.userId,
                }))}
              />
              {!canManageAccess && (
                <p className="mt-3 text-xs text-amber-200">
                  Pode gerir identidades, mas o acesso fica limitado às localizações onde tem `access.manage`.
                </p>
              )}
            </TabsContent>
          )}

          <TabsContent value="reports" className="outline-none space-y-6">
            <div
              className={cn(
                "grid grid-cols-1 gap-6",
                canExportTeamReports
                  ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]"
                  : "mx-auto max-w-3xl",
              )}
            >
            <Card
              className={cn(
                "bg-card border-white/10",
                canExportTeamReports && "xl:col-start-2 xl:row-start-1",
              )}
            >
              <CardHeader>
                <CardTitle className="text-xl font-display font-bold text-primary">Exportar Relatório Excel</CardTitle>
                <p className="text-gray-400 text-sm">
                  {canExportTeamReports
                    ? "Gere um ficheiro .xlsx com o resumo financeiro, os estados e os detalhes das marcações do período."
                    : "Gere um ficheiro .xlsx apenas com as suas marcações e resumo do período."}
                </p>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label className="text-white">Data de início</Label>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className="w-full justify-start border-white/10 bg-background text-white h-11">
                          <CalendarIcon className="mr-2 h-4 w-4" />
                          {format(exportDates.start, "dd/MM/yyyy")}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent collisionPadding={8} className={schedulePopoverClass}>
                        <Calendar mode="single" selected={exportDates.start} onSelect={(d) => d && setExportDates({...exportDates, start: d})} locale={pt} initialFocus />
                      </PopoverContent>
                    </Popover>
                  </div>
                  <div className="space-y-2">
                    <Label className="text-white">Data de fim</Label>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className="w-full justify-start border-white/10 bg-background text-white h-11">
                          <CalendarIcon className="mr-2 h-4 w-4" />
                          {format(exportDates.end, "dd/MM/yyyy")}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent collisionPadding={8} className={schedulePopoverClass}>
                        <Calendar mode="single" selected={exportDates.end} onSelect={(d) => d && setExportDates({...exportDates, end: d})} locale={pt} initialFocus />
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>

                {canExportTeamReports ? (
                  <div className="space-y-2">
                    <Label className="text-white">Barbeiro</Label>
                    <Select value={exportDates.barberId} onValueChange={(v) => setExportDates({...exportDates, barberId: v})}>
                      <SelectTrigger className="border-white/10 bg-background text-white h-11">
                        <SelectValue placeholder="Selecione o barbeiro" />
                      </SelectTrigger>
                      <SelectContent className="bg-card border-white/10 text-white">
                        <SelectItem value="all">Todos os barbeiros</SelectItem>
                        {(exportBarberOptions?.active || []).map((barber) => (
                          <SelectItem key={barber.id} value={String(barber.id)}>{barber.name}</SelectItem>
                        ))}
                        {(exportBarberOptions?.historical.length || 0) > 0 && (
                          <div className="px-2 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-gray-400">
                            Com movimentos no período
                          </div>
                        )}
                        {exportBarberOptions?.historical.map((barber) => (
                          <SelectItem key={barber.id} value={String(barber.id)}>
                            {barber.name} (histórico)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {(exportBarberOptions?.historical.length || 0) > 0 && (
                      <p className="text-xs text-gray-400">
                        Os perfis antigos aparecem apenas quando têm movimentos no período selecionado.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Label className="text-white">Barbeiro</Label>
                    <div className="flex h-11 items-center rounded-md border border-white/10 bg-background px-3 text-sm font-semibold text-primary">
                      {user.name}
                    </div>
                  </div>
                )}

                <Button variant="gold" className="h-12 min-h-12 w-full gap-2 text-base font-bold" onClick={handleExport} disabled={isExporting}>
                  {isExporting ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileDown className="w-5 h-5" />}
                  Gerar Relatório Excel
                </Button>
              </CardContent>
            </Card>

            {canManageExpenses && (
            <>
              <Card className="bg-card border-white/10 xl:col-start-1 xl:row-span-2 xl:row-start-1 xl:flex xl:h-full xl:flex-col">
                <CardHeader>
                  <CardTitle className="text-xl font-display font-bold text-primary">Despesas da Barbearia</CardTitle>
                  <p className="text-gray-400 text-sm">Registe renda, água, luz, material, marketing ou outras despesas para serem incluídas no resumo financeiro.</p>
                </CardHeader>
                <CardContent className="xl:flex xl:flex-1 xl:flex-col">
                  <form className="flex flex-1 flex-col gap-4" onSubmit={handleAddExpense}>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label className="text-white">Categoria</Label>
                        <Select value={expenseForm.category} onValueChange={(value) => setExpenseForm({...expenseForm, category: value as BusinessExpenseCategory})}>
                          <SelectTrigger className="border-white/10 bg-background text-white h-11">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="bg-card border-white/10 text-white">
                            {businessExpenseCategories.map((category) => (
                              <SelectItem key={category.value} value={category.value}>{category.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-xs text-gray-500">
                          {businessExpenseCategories.find((category) => category.value === expenseForm.category)?.help}
                        </p>
                      </div>
                      <div className="space-y-2">
                        <Label className="text-white">Data</Label>
                        <Popover>
                          <PopoverTrigger asChild>
                            <Button variant="outline" className="w-full justify-start border-white/10 bg-background text-white h-11">
                              <CalendarIcon className="mr-2 h-4 w-4" />
                              {format(expenseForm.expenseDate, "dd/MM/yyyy")}
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent collisionPadding={8} className={schedulePopoverClass}>
                            <Calendar mode="single" selected={expenseForm.expenseDate} onSelect={(d) => d && setExpenseForm({...expenseForm, expenseDate: d})} locale={pt} initialFocus />
                          </PopoverContent>
                        </Popover>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label className="text-white">Descrição</Label>
                      <Input
                        value={expenseForm.description}
                        onChange={(event) => setExpenseForm({...expenseForm, description: event.target.value})}
                        className="border-white/10 bg-background text-white h-11"
                        placeholder="Ex.: renda de julho, lâminas, eletricidade"
                      />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label className="text-white">Valor</Label>
                        <Input
                          value={expenseForm.amount}
                          onChange={(event) => setExpenseForm({...expenseForm, amount: event.target.value})}
                          className="border-white/10 bg-background text-white h-11"
                          inputMode="decimal"
                          placeholder="Ex.: 125,50"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label className="text-white">Recorrência</Label>
                        <Select value={expenseForm.recurrence} onValueChange={(value) => setExpenseForm({...expenseForm, recurrence: value as BusinessExpenseRecurrence})}>
                          <SelectTrigger className="border-white/10 bg-background text-white h-11">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="bg-card border-white/10 text-white">
                            {businessExpenseRecurrences.map((recurrence) => (
                              <SelectItem key={recurrence.value} value={recurrence.value}>{recurrence.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-xs text-gray-500">
                          {multiLocationConfig?.recurringExpensesEnabled === true
                            ? "Semanal e mensal criam uma série recorrente. As ocorrências só são registadas quando chega a respetiva data."
                            : "O valor é incluído no período correspondente à data registada. Use a periodicidade para identificar despesas fixas ou recorrentes."}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label className="text-white">Notas</Label>
                      <Textarea
                        value={expenseForm.notes}
                        onChange={(event) => setExpenseForm({...expenseForm, notes: event.target.value})}
                        className="min-h-[76px] border-white/10 bg-background text-white"
                        placeholder="Opcional. Ex.: pago em dinheiro, fornecedor, referência."
                      />
                    </div>

                    <Button type="submit" variant="gold" className="mt-0 h-12 min-h-12 w-full gap-2 text-base font-bold xl:mt-auto" disabled={isSavingExpense}>
                      {isSavingExpense ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />}
                      Registar despesa
                    </Button>
                  </form>
                </CardContent>
              </Card>

              <Card className="bg-card border-white/10 xl:col-start-2 xl:row-start-2">
                <CardHeader>
                  <CardTitle className="text-xl font-display font-bold text-primary">Resumo financeiro</CardTitle>
                  <p className="text-gray-400 text-sm">Despesas registadas no período selecionado para o relatório.</p>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="rounded-md border border-white/10 bg-background/70 px-4 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-xs uppercase tracking-[0.18em] text-gray-500">Total de despesas</p>
                        <p data-testid="business-expenses-total" className="text-2xl font-bold text-white">{(businessExpensesTotalCents / 100).toFixed(2).replace(".", ",")} €</p>
                      </div>
                      <Euro className="h-6 w-6 text-primary" />
                    </div>
                    <p className="mt-2 text-xs text-gray-500">O Excel combina este valor com a receita concluída e os pagamentos estimados aos barbeiros.</p>
                  </div>

                  {isLoadingExpenses ? (
                    <div className="flex items-center justify-center rounded-md border border-white/10 py-10 text-gray-400">
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      A carregar despesas...
                    </div>
                  ) : businessExpenses.length === 0 ? (
                    <div className="rounded-md border border-dashed border-white/10 py-10 text-center text-gray-500">
                      Sem despesas registadas neste período.
                    </div>
                  ) : (
                    <div className="divide-y divide-white/10 rounded-md border border-white/10">
                      {businessExpenses.map((expense) => (
                        <div key={expense.id} data-testid={`business-expense-${expense.id}`} className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="font-semibold text-white">{expense.description}</p>
                              <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-xs text-gray-300">
                                {getBusinessExpenseCategoryLabel(expense.category)}
                              </span>
                              <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-xs text-gray-300">
                                {getBusinessExpenseRecurrenceLabel(expense.recurrence)}
                              </span>
                            </div>
                            <p className="mt-1 text-sm text-gray-400">
                              {format(parseISO(expense.expenseDate), "dd/MM/yyyy")}
                              {expense.notes ? ` - ${expense.notes}` : ""}
                            </p>
                          </div>
                          <div className="flex items-center justify-between gap-3 md:justify-end">
                            <p className="text-lg font-bold text-white">{(expense.amountCents / 100).toFixed(2).replace(".", ",")} €</p>
                            {expense.recurringSeriesId && expense.scheduledDate && expense.recurrence !== "once" ? (
                              <Button
                                variant="outline"
                                size="sm"
                                aria-label={`Editar ocorrência ${expense.description}`}
                                onClick={() => setEditingRecurringOccurrence({
                                  id: expense.id,
                                  recurringSeriesId: expense.recurringSeriesId!,
                                  scheduledDate: expense.scheduledDate!,
                                  category: expense.category,
                                  description: expense.description,
                                  amountCents: expense.amountCents,
                                  recurrence: expense.recurrence as "weekly" | "monthly",
                                  notes: expense.notes,
                                })}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                            ) : (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={deletingExpenseId !== null}
                                aria-label={`Remover despesa ${expense.description}`}
                                className="border-red-500/30 text-red-300 hover:bg-red-500/10"
                                onClick={() => handleDeleteExpense(expense)}
                              >
                                {deletingExpenseId === expense.id
                                  ? <Loader2 className="h-4 w-4 animate-spin" />
                                  : <Trash2 className="h-4 w-4" />}
                              </Button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
              {multiLocationConfig?.recurringExpensesEnabled === true && <RecurringExpensesManager />}
            </>
            )}
            </div>
            {multiLocationConfig?.recurringExpensesEnabled === true && (
              <RecurringExpenseOccurrenceDialog
                key={editingRecurringOccurrence?.id ?? "closed"}
                occurrence={editingRecurringOccurrence}
                onClose={() => setEditingRecurringOccurrence(null)}
              />
            )}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
