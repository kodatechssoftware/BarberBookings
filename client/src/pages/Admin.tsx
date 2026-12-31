import { showMoveFeedback } from "@/components/admin/move-feedback";
import { applySavedAppointments } from "@/lib/appointment-cache";
import { moveSource } from "@/components/admin/agenda-move-slots";
import { MoveAppointmentDialog, type MoveDraft } from "@/components/admin/MoveAppointmentDialog";
import { confirmDiscard, editedFieldsChanged, useDiscardGuard } from "@/hooks/use-discard-guard";
import { schedulePopoverClass, ScheduleField } from "@/components/ui/schedule-field";
import { AdminRuntimeStatus } from "@/components/admin/AdminRuntimeStatus";
import { parseServicePriceInput } from "@/lib/service-price-input";
import { isPendingAppointmentCommunicationFailure, type AppointmentCommunicationFailure } from "@shared/appointment-communications";
import { notificationLabels } from "@shared/notification-operations";
import { NotificationOperations } from "@/components/admin/NotificationOperations";
import { Megaphone } from "lucide-react";
import { isLegacyAgendaBlock } from "@shared/legacy-agenda-block";
import { Children, lazy, Suspense, useState, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Link } from "wouter";
import {
  type AppointmentPaymentMethod,
  type AppointmentStatus,
  useAppointments,
  useCompleteAppointment,
  useUpdateAppointmentStatus,
} from "@/hooks/use-appointments";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO, startOfToday, subDays, addDays, startOfWeek } from "date-fns";
import { pt } from "date-fns/locale";
import { Loader2, CheckCircle, XCircle, Plus, Calendar as CalendarIcon, Clock, User, LogOut, Users, FileDown, Copy, Menu, TrendingUp, Euro, AlertTriangle, Upload, Trash2, MapPin, Sparkles, Pencil, Boxes, Inbox, Settings2 } from "lucide-react";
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
import { AppointmentRequestReservationPolicy } from "@/components/admin/AppointmentRequestReservationPolicy";
import { AgendaBlocksManager, useAgendaBlocks, type AgendaBlockRequest } from "@/components/admin/AgendaBlocksManager";
import { SpecialHoursManager } from "@/components/admin/SpecialHoursManager";
import { ManualSeparatedAppointmentDialog } from "@/components/admin/ManualSeparatedAppointmentDialog";
import {
  type AppointmentCompletionPayload,
  AppointmentDetailsDialog,
  type AppointmentMutationPendingAction,
} from "@/components/admin/AppointmentDetailsDialog";
import { LocationsTab } from "@/components/admin/LocationsTab";
import { AssociateBarberDialog } from "@/components/admin/AssociateBarberDialog";
import { AssociateServiceDialog } from "@/components/admin/AssociateServiceDialog";
import { BarberLocationScheduleDialog } from "@/components/admin/BarberLocationScheduleDialog";
import { ServiceCategoriesManager } from "@/components/admin/ServiceCategoriesManager";
import { ExtrasManager } from "@/components/admin/ExtrasManager";
import { InternalCostsManager } from "@/components/admin/InternalCostsManager";
import { UserAccessManager } from "@/components/admin/UserAccessManager";
import { AppointmentRequestsManager } from "@/components/admin/AppointmentRequestsManager";
import { AdminRequestNotificationBell } from "@/components/admin/AdminRequestNotificationBell";
import { BeautyServiceCatalogue } from "@/components/admin/BeautyServiceCatalogue";
import { ParallelServiceCompatibilityManager } from "@/components/admin/ParallelServiceCompatibilityManager";
import { TeamProfileManager } from "@/components/admin/TeamProfileManager";
import { GoogleReviewsSettings } from "@/components/admin/GoogleReviewsSettings";
import { BeautyV2FeatureSettings } from "@/components/admin/BeautyV2FeatureSettings";
import { useBeautyV2Features } from "@/hooks/use-beauty-v2";
import {
  RecurringExpenseOccurrenceDialog,
  RecurringExpensesManager,
  type RecurringExpenseOccurrence,
} from "@/components/admin/RecurringExpensesManager";
import { getAppointmentContactLinks, WeeklyAgenda } from "@/components/admin/WeeklyAgenda";
import { appointmentIncludesProfessional } from "@shared/appointment-participants";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { API_UNAUTHORIZED_EVENT, apiFetch } from "@/lib/api";
import { useRuntimeConfig } from "@/hooks/use-runtime-config";
import { locationHeaders, setActiveLocationId, useActiveLocationId } from "@/lib/location-context";
import { moneyInputToCents } from "@/lib/money-input";
import { useIsMobile } from "@/hooks/use-mobile";
import type { ServiceCatalogueItem } from "@shared/schema";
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
import type { AdminNotificationFeed, AdminNotificationItem } from "@shared/admin-notifications";
import { canUseRuntimeCapability } from "@/lib/auth-capabilities";
import { useBusinessCopy } from "@/business/use-business-copy";
import { useBusinessConfig } from "@/business/use-business-config";
import { useBusinessBranding } from "@/business/use-business-branding";
import { useBusinessServiceIcon } from "@/business/use-business-service-icon";
import { formatBusinessCopy, type AdminCopy } from "@shared/business/copy/types";
import {
  getProfessionalAvatar,
  getProfessionalColorOptions,
  normalizeProfessionalColor,
} from "@/lib/professional-presentation";
import {
  getAuditActionLabel,
  getAuditActorLabel,
  getAuditSummary,
} from "@/lib/audit-presentation";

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
  consultationAssigned?: boolean;
  consultationMode?: boolean;
  consultationLocationIds?: number[];
};
const AvailabilityPromotionTab = lazy(() => import("@/components/admin/AvailabilityPromotionTab"));

type AdminAppointment = {
  editRevision: number;
  rescheduleRevision?: number;
  id: number;
  locationId?: number;
  barberId: number;
  serviceId: number | null;
  startTime: string;
  durationMinutes: number;
  bufferBeforeMinutesSnapshot?: number;
  bufferAfterMinutesSnapshot?: number;
  serviceNameSnapshot?: string | null;
  servicePriceCentsSnapshot?: number | null;
  manualOutsideHours?: boolean;
  extras?: Array<{
    extraDefinitionId: number;
    nameSnapshot: string;
    amountCentsSnapshot: number;
    quantity: number;
    financialRuleSnapshot?: "follow_compensation" | "barber" | "establishment";
    position: number;
  }>;
  internalCosts?: Array<{
    id: number;
    internalCostDefinitionId: number;
    nameSnapshot: string;
    unitCostCentsSnapshot: number;
    unitLabelSnapshot: string;
    quantity: number;
    position: number;
  }>;
  availabilityWindows?: Array<{ startTime: string; endTime: string }>;
  seriesId?: string | null;
  notificationRevision?: number;
  status: AppointmentStatus;
  customerName: string;
  customerPhone: string;
  customerEmail?: string | null;
  depositRequired?: boolean;
  depositReason?: string | null;
  canManage?: boolean;
  communicationFailures?: AppointmentCommunicationFailure[];
  serviceSegments?: Array<{
    id: number;
    appointmentId: number;
    position: number;
    executionStage: number;
    serviceId: number;
    barberId: number;
    startTime: string;
    durationMinutes: number;
    bufferBeforeMinutesSnapshot: number;
    bufferAfterMinutesSnapshot: number;
    serviceNameSnapshot: string;
    servicePriceCentsSnapshot: number;
  }>;
  agendaEntryKey?: string;
  multiServiceSegmentPosition?: number;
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
    businessExpensesIncluded: boolean;
    businessExpensesCents: number;
    establishmentResultCents: number | null;
    nominalServiceRevenueCents: number;
    nominalExtrasRevenueCents: number;
    directCostCents: number;
    directMarginCents: number;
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

function getBusinessExpenseCategories(copy: AdminCopy["reports"]): Array<{ value: BusinessExpenseCategory; label: string; help: string }> {
  return [
    { value: "rent", label: "Renda", help: "Valor fixo do espaço." },
    { value: "utilities", label: "Água / luz", help: "Contas de funcionamento." },
    { value: "internet", label: "Internet / telefone", help: "Comunicações da loja." },
    { value: "materials", label: "Material e produtos", help: copy.expenseMaterialsHelp },
    { value: "equipment", label: "Equipamentos", help: copy.expenseEquipmentHelp },
    { value: "marketing", label: "Marketing", help: "Publicidade e conteúdo." },
    { value: "accounting", label: "Contabilidade", help: "Apoio contabilístico e administrativo." },
    { value: "staff", label: "Pagamentos de equipa", help: "Acertos manuais fora das regras automáticas." },
    { value: "other", label: "Outros", help: "Qualquer despesa pontual." },
  ];
}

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

function getBusinessExpenseCategoryLabel(category: BusinessExpenseCategory, copy: AdminCopy["reports"]) {
  return getBusinessExpenseCategories(copy).find((item) => item.value === category)?.label || category;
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
  return new Date(start.getTime() + Math.max(15, appointment.durationMinutes || 30) * 60000);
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

const adminTabTriggerClass = "h-10 shrink-0 gap-2 whitespace-nowrap px-3 text-white data-[state=active]:text-primary";

function AdminTabGroup({ title, grouped, className, secondary, children }: { title: string; grouped: boolean; className?: string; secondary?: boolean; children: ReactNode }) {
  if (!grouped) return <>{children}</>;
  if (!Children.toArray(children).length) return null;
  return <div role="group" aria-label={title} data-admin-secondary-navigation={secondary ? "" : undefined} className={cn("min-w-0 border-b border-white/10 pb-1.5 last:border-0 last:pb-0 lg:h-full lg:border-b-0 lg:border-r lg:pr-2", className)}>
    <p aria-hidden="true" className="admin-tab-group-label px-2 text-xs font-medium text-gray-400">{title}</p>
    <div className="mt-0.5 flex flex-wrap gap-y-1 [&_[role=tab]]:gap-1.5 [&_[role=tab]]:px-2">{children}</div>
  </div>;
}

function AuditLogPanel({
  logs,
  isLoading,
  copy,
}: {
  logs?: AuditLogItem[];
  isLoading: boolean;
  copy: AdminCopy["audit"];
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
                    <p className="truncate text-sm font-semibold text-white">{getAuditSummary(log, copy)}</p>
                    <p className="mt-1 text-xs text-gray-500">
                      {getAuditActorLabel(log, copy)} · {getAuditActionLabel(log.action, copy)}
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
  total: number;
  delayed: number;
  probableNoShows: number;
  projectedRevenueCents: number;
  nextAppointment: AdminAppointment | null;
};

function TodayOverviewPanel({
  summary,
  getBarberName,
  getServiceName,
  showFinancialSummary = false,
}: {
  summary: TodaySummary;
  getBarberName: (id: number) => string;
  getServiceName: (appointment: AdminAppointment) => string;
  showFinancialSummary?: boolean;
}) {
  const copy = useBusinessCopy().admin.dashboard;
  const compact = useBusinessConfig().vertical === "beauty";
  const next = summary.nextAppointment;
  const nextStart = next ? parseISO(next.startTime) : null;
  const metrics = [
    { label: copy.totalToday, value: String(summary.total), tone: "text-white" },
    { label: copy.delayed, value: String(summary.delayed), tone: summary.delayed ? "text-orange-300" : "text-gray-300" },
    { label: copy.probableNoShows, value: String(summary.probableNoShows), tone: summary.probableNoShows ? "text-rose-300" : "text-gray-300" },
    ...(showFinancialSummary
      ? [{ label: copy.projectedRevenue, value: formatCents(summary.projectedRevenueCents), tone: "text-primary" }]
      : []),
  ];

  return (
    <Card className="border-white/10 bg-card text-white">
      <CardHeader className="px-3 pt-3 pb-2 sm:px-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <div>
            <CardTitle className="text-lg font-bold">{copy.todaySummary}</CardTitle>
          </div>
          <p className="text-sm text-gray-400">{format(startOfToday(), "dd 'de' MMMM", { locale: pt })}</p>
        </div>
      </CardHeader>
      <CardContent className={cn(
        "grid min-w-0 grid-cols-2 gap-2 px-3 pb-3 md:px-4",
        compact && "px-4 md:gap-2 md:px-4 md:pb-3",
        showFinancialSummary
          ? "md:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))]"
          : "md:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))]",
      )}>
        <div className={cn("col-span-2 min-w-0 rounded-xl border border-white/10 bg-background/60 p-3 md:col-span-1", compact && "p-2.5")}>
          <p className="text-xs uppercase tracking-widest text-gray-400">{copy.nextAppointment}</p>
          {next && nextStart ? (
            <div className="mt-1 min-w-0">
              <p className="[overflow-wrap:anywhere] text-lg font-bold text-white">{next.customerName}</p>
              <p className="mt-1 [overflow-wrap:anywhere] text-sm text-primary">{format(nextStart, "HH:mm")} · {getServiceName(next)}</p>
              <p className="mt-1 [overflow-wrap:anywhere] text-xs text-gray-400">{getBarberName(next.barberId)}</p>
            </div>
          ) : (
            <p className="mt-3 text-sm font-semibold text-gray-400">{copy.noUpcomingToday}</p>
          )}
        </div>
        {metrics.map((item) => (
          <div key={item.label} className="flex min-w-0 flex-col justify-between rounded-xl border border-white/10 bg-background/60 px-2.5 py-2 md:justify-center md:px-3">
            <p className="text-[11px] uppercase leading-4 tracking-wide text-gray-400 md:text-xs md:tracking-widest [overflow-wrap:anywhere] lg:min-h-0">{item.label}</p>
            <p className={cn("mt-1 text-lg font-bold tabular-nums [overflow-wrap:anywhere] md:mt-2 md:text-xl", item.tone)}>{item.value}</p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function SimpleBusinessDashboard({ data }: { data: DashboardData }) {
  const copy = useBusinessCopy().admin.dashboard;
  const isBeauty = useBusinessConfig().vertical === "beauty";
  const ServiceIcon = useBusinessServiceIcon();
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
      <CardHeader className="p-3 sm:p-5">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <CardTitle className="text-xl font-bold">{copy.simpleTitle}</CardTitle>
            <p className="mt-1 text-sm text-gray-400">{copy.simpleDescription}</p>
          </div>
          <span className="w-fit rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-gray-300">
            {formatBusinessCopy(copy.lastDays, { days: data.range.days })}
          </span>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 px-3 sm:px-5">
        <div className="grid gap-2 min-[360px]:grid-cols-2 xl:grid-cols-4">
          <div className="min-w-0 rounded-xl border border-white/10 bg-background/60 p-3 [overflow-wrap:anywhere]">
            <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-muted-foreground [&_svg]:shrink-0 sm:text-xs">
              <Euro className="h-4 w-4 text-green-300" /> {copy.completedRevenue}
            </p>
            <p className="mt-1 text-lg font-bold tabular-nums sm:text-xl text-white">{formatCents(data.summary.revenueCents)}</p>
            <p className="mt-1 text-xs text-gray-400">{data.summary.completed === 1 ? "1 serviço concluído" : formatBusinessCopy(copy.completedServices, { count: data.summary.completed })}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-white/10 bg-background/60 p-3 [overflow-wrap:anywhere]">
            <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-muted-foreground [&_svg]:shrink-0 sm:text-xs">
              <TrendingUp className="h-4 w-4 text-primary" /> {copy.projectedRevenue}
            </p>
            <p className="mt-1 text-lg font-bold tabular-nums sm:text-xl text-primary">{formatCents(data.summary.projectedRevenueCents)}</p>
            <p className="mt-1 text-xs text-gray-400">{formatBusinessCopy(copy.activeAppointments, { count: data.summary.booked })}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-white/10 bg-background/60 p-3 [overflow-wrap:anywhere]">
            <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-muted-foreground [&_svg]:shrink-0 sm:text-xs">
              <Users className="h-4 w-4 text-blue-300" /> {copy.busiestProfessional}
            </p>
            <p className="mt-1 text-lg sm:text-xl font-bold text-white">{busiestBarber?.name || copy.noData}</p>
            <p className="mt-1 text-xs text-gray-400">{busiestBarber
              ? formatBusinessCopy(copy.activeAppointments, { count: busiestBarber.booked })
              : copy.noAppointments}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-white/10 bg-background/60 p-3 [overflow-wrap:anywhere]">
            <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-muted-foreground [&_svg]:shrink-0 sm:text-xs">
              <AlertTriangle className="h-4 w-4 text-rose-300" /> {copy.noShowsInPeriod}
            </p>
            <p className="mt-1 text-lg font-bold tabular-nums sm:text-xl text-rose-300">{data.summary.noShows}</p>
            <p className="mt-1 text-xs text-gray-400">{formatBusinessCopy(copy.riskRate, { rate: data.summary.noShowRate })}</p>
          </div>
        </div>

        <div className="space-y-3" data-testid="dashboard-payment-breakdown">
          <div>
            <h3 className="font-semibold text-white">{copy.completedPayments}</h3>
            <p className="mt-1 text-xs text-gray-400">
              {copy.voucherHelp}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {[
              [copy.nominalValue, data.summary.nominalCompletedCents],
              [copy.cash, data.summary.cashCents],
              [copy.card, data.summary.cardCents],
              [copy.voucher, data.summary.voucherCents],
              [copy.gift, data.summary.giftCents],
              [copy.paymentPending, data.summary.pendingPaymentCents],
            ].map(([label, amount]) => (
              <div key={String(label)} className="rounded-xl border border-white/10 bg-background/60 p-3">
                <p className="text-xs uppercase tracking-wider text-gray-500">{label}</p>
                <p className="mt-2 text-lg font-bold text-white">{formatCents(Number(amount))}</p>
              </div>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              [copy.realizedValue, data.summary.revenueCents],
              [copy.professionalShare, data.summary.barberRevenueCents],
              [copy.establishmentShare, data.summary.establishmentRevenueCents],
              [copy.commissions, data.summary.commissionCents],
            ].map(([label, amount]) => (
              <div key={String(label)} className="rounded-xl border border-white/10 bg-background/60 p-3">
                <p className="text-xs uppercase tracking-wider text-gray-500">{label}</p>
                <p className="mt-2 text-lg font-bold text-white">{formatCents(Number(amount))}</p>
              </div>
            ))}
          </div>
        </div>

        {isBeauty && <div className="space-y-3" data-testid="dashboard-establishment-result">
          <div>
            <h3 className="font-semibold text-white">{copy.establishmentResult}</h3>
            <p className="mt-1 text-xs text-gray-400">
              {data.summary.businessExpensesIncluded
                ? copy.establishmentResultDescription
                : copy.professionalExpenseFilterHelp}
            </p>
          </div>
          {data.summary.businessExpensesIncluded && data.summary.establishmentResultCents !== null ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-white/10 bg-background/60 p-4">
                <p className="text-xs uppercase tracking-wider text-gray-500">{copy.registeredExpenses}</p>
                <p className="mt-2 text-xl font-bold text-white">{formatCents(data.summary.businessExpensesCents)}</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-background/60 p-4">
                <p className="text-xs uppercase tracking-wider text-gray-500">{copy.establishmentResult}</p>
                <p className={cn(
                  "mt-2 text-xl font-bold",
                  data.summary.establishmentResultCents >= 0 ? "text-green-300" : "text-rose-300",
                )}>
                  {formatCents(data.summary.establishmentResultCents)}
                </p>
              </div>
            </div>
          ) : null}
        </div>}

        {isBeauty && <div className="space-y-3" data-testid="dashboard-direct-margin">
          <div>
            <h3 className="font-semibold text-white">{copy.directMarginTitle}</h3>
            <p className="mt-1 text-xs text-gray-400">{copy.directMarginDescription}</p>
          </div>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {[
              [copy.nominalServiceRevenue, data.summary.nominalServiceRevenueCents],
              [copy.nominalExtrasRevenue, data.summary.nominalExtrasRevenueCents],
              [copy.directCosts, data.summary.directCostCents],
              [copy.directMargin, data.summary.directMarginCents],
            ].map(([label, amount]) => (
              <div key={String(label)} className="rounded-xl border border-white/10 bg-background/60 p-3">
                <p className="text-xs uppercase tracking-wider text-gray-500">{label}</p>
                <p className="mt-2 text-lg font-bold text-white">{formatCents(Number(amount))}</p>
              </div>
            ))}
          </div>
        </div>}

        <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
          <div className="rounded-xl border border-white/10 bg-background/60 p-4">
            <div className="mb-4 flex items-center gap-2">
              <ServiceIcon className="h-4 w-4 text-primary" />
              <h3 className="font-semibold text-white">{copy.popularServices}</h3>
            </div>
            {topServices.length === 0 ? (
              <p className="py-6 text-center text-sm text-gray-500">{copy.noDataInPeriod}</p>
            ) : (
              <div className="space-y-3">
                {topServices.map((service) => {
                  const maxCount = Math.max(...topServices.map((item) => item.count), 1);
                  return (
                    <div key={service.key || service.id || service.name} className="space-y-2">
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate font-medium text-white">{service.name}</span>
                        <span className="shrink-0 text-gray-400">{formatBusinessCopy(copy.appointmentCount, { count: service.count })}</span>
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
              <h3 className="font-semibold text-white">{copy.noShowsByMonth}</h3>
            </div>
            {noShowsByMonth.length === 0 ? (
              <p className="py-6 text-center text-sm text-gray-500">{copy.noDataInPeriod}</p>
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

function readFileAsDataUrl(file: File, errorMessage: string) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(errorMessage));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string, errorMessage: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(errorMessage));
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

function renderBarberPhoto(image: HTMLImageElement, maxSide: number, quality: number, errorMessage: string) {
  const originalWidth = image.naturalWidth || image.width;
  const originalHeight = image.naturalHeight || image.height;
  const scale = Math.min(1, maxSide / originalWidth, maxSide / originalHeight);
  const width = Math.max(1, Math.round(originalWidth * scale));
  const height = Math.max(1, Math.round(originalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");
  if (!context) throw new Error(errorMessage);

  context.fillStyle = "#111111";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", quality);
}

async function fileToBarberAvatar(file: File, copy: AdminCopy["team"]) {
  if (!isSupportedBarberPhoto(file)) {
    throw new Error(copy.photoUnsupportedError);
  }

  if (file.size > MAX_BARBER_PHOTO_INPUT_BYTES) {
    throw new Error(copy.photoTooLargeError);
  }

  const dataUrl = await readFileAsDataUrl(file, copy.photoReadError);
  const image = await loadImage(dataUrl, copy.photoPrepareError);

  for (
    let maxSide = BARBER_PHOTO_MAX_SIDE;
    maxSide >= BARBER_PHOTO_MIN_SIDE;
    maxSide = Math.floor(maxSide * BARBER_PHOTO_RESIZE_FACTOR)
  ) {
    for (const quality of BARBER_PHOTO_QUALITIES) {
      const avatar = renderBarberPhoto(image, maxSide, quality, copy.photoOptimizeError);
      if (getDataUrlByteSize(avatar) <= MAX_BARBER_PHOTO_OUTPUT_BYTES) {
        return avatar;
      }
    }
  }

  throw new Error(copy.photoResizeError);
}

type ToastFn = ReturnType<typeof useToast>["toast"];

async function handleBarberPhotoFile(
  file: File | undefined,
  onChange: (avatar: string) => void,
  toast: ToastFn,
  copy: AdminCopy["team"],
  errorTitle: string,
) {
  if (!file) return;

  try {
    onChange(await fileToBarberAvatar(file, copy));
  } catch (err: any) {
    toast({
      title: errorTitle,
      description: err.message || copy.photoLoadError,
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
  const adminCopy = useBusinessCopy().admin;
  const copy = adminCopy.team;

  return (
    <div className="space-y-2">
      <Label>{copy.photoLabel}</Label>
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
              await handleBarberPhotoFile(event.target.files?.[0], onChange, toast, copy, adminCopy.common.errorTitle);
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
            <Upload className="h-4 w-4" /> {copy.uploadPhoto}
          </Button>
          {value && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-2 text-red-400 hover:text-red-300"
              onClick={onRemove}
            >
              <Trash2 className="h-4 w-4" /> {copy.removePhoto}
            </Button>
          )}
          <p className="w-full text-xs text-gray-400">{copy.photoHelp}</p>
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
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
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
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  categoryId: number | null;
};

const emptyServiceFormData: ServiceFormData = {
  name: "",
  description: "",
  agendaLabel: "",
  price: 0,
  duration: 30,
  bufferBeforeMinutes: 0,
  bufferAfterMinutes: 0,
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

const defaultBarberCompensationFormData: BarberCompensationFormData = {
  compensationModel: "none",
  commissionPercent: "40",
  chairRentAmount: "0",
  chairRentPeriod: "month",
};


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

function getCompensationSummary(barber: BarberListItem, copy: AdminCopy["compensation"]) {
  if (barber.compensationModel === "commission") {
    return formatBusinessCopy(copy.commissionSummary, { percent: barber.commissionPercent ?? 0 });
  }

  if (barber.compensationModel === "chair_rent") {
    const periodLabel = barber.chairRentPeriod === "day"
      ? copy.periodDay
      : barber.chairRentPeriod === "week"
        ? copy.periodWeek
        : copy.periodMonth;
    return formatBusinessCopy(copy.workspaceRentSummary, {
      amount: formatCents(barber.chairRentCents || 0),
      period: periodLabel,
    });
  }

  return copy.noneSummary;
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
  services: ServiceListItem[] | undefined,
  copy: AdminCopy["team"],
) {
  const allServices = services || [];
  const serviceIds = barber.serviceIds || [];
  if (allServices.length === 0 || serviceIds.length === 0) return copy.serviceSummaryNone;
  if (serviceIds.length >= allServices.length) {
    return copy.serviceSummaryAll;
  }
  return formatBusinessCopy(copy.serviceSummaryCount, {
    count: serviceIds.length,
    label: serviceIds.length === 1 ? copy.serviceSummarySingular : copy.serviceSummaryPlural,
  });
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
  const copy = useBusinessCopy().admin.team;
  const allServices = services || [];

  if (allServices.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-white/10 px-3 py-3 text-sm text-gray-500">
        {copy.serviceAssignmentEmpty}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div>
        <Label>{copy.servicesPerformedLabel}</Label>
        <p className="text-xs text-gray-500">{copy.serviceSelectionHelp}</p>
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
                {service.isVisible === false && <span className="block text-[11px] text-gray-500">{copy.hiddenOnSite}</span>}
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
  const copy = useBusinessCopy().admin.compensation;
  const setValue = (patch: Partial<BarberCompensationFormData>) => onChange({ ...value, ...patch });

  return (
    <div className="space-y-3 rounded-lg border border-white/10 bg-background/50 p-3">
      <div>
        <Label>{copy.modelLabel}</Label>
        <p className="text-xs text-gray-500">
          {copy.effectiveFromNowHelp}
        </p>
      </div>
      <Select
        value={value.compensationModel}
        onValueChange={(selected) => setValue({ compensationModel: selected as CompensationModel })}
      >
        <SelectTrigger className="border-white/10 bg-background text-white">
          <SelectValue placeholder={copy.modelPlaceholder} />
        </SelectTrigger>
        <SelectContent className="border-white/10 bg-card text-white">
          <SelectItem value="none">{copy.noneModel}</SelectItem>
          <SelectItem value="commission">{copy.commissionModel}</SelectItem>
          <SelectItem value="chair_rent">{copy.workspaceRentModel}</SelectItem>
        </SelectContent>
      </Select>

      <div className="rounded-md border border-white/10 bg-white/[0.03] p-3 text-xs leading-relaxed text-gray-400">
        {value.compensationModel === "commission" ? (
          <span>
            {copy.commissionHelp}
          </span>
        ) : value.compensationModel === "chair_rent" ? (
          <span>
            {copy.workspaceRentHelp}
          </span>
        ) : (
          <span>
            {copy.noneHelp}
          </span>
        )}
      </div>

      {value.compensationModel === "commission" ? (
        <div className="space-y-2">
          <Label>{copy.professionalPercentLabel}</Label>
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
            <Label>{copy.workspaceRentAmountLabel}</Label>
            <Input
              inputMode="decimal"
              value={value.chairRentAmount}
              onChange={(event) => setValue({ chairRentAmount: event.target.value })}
              className="border-white/10 bg-background text-white"
              placeholder={copy.amountPlaceholder}
            />
          </div>
          <div className="space-y-2">
            <Label>{copy.periodicityLabel}</Label>
            <Select
              value={value.chairRentPeriod}
              onValueChange={(selected) => setValue({ chairRentPeriod: selected as ChairRentPeriod })}
            >
              <SelectTrigger className="border-white/10 bg-background text-white">
                <SelectValue placeholder={copy.periodPlaceholder} />
              </SelectTrigger>
              <SelectContent className="border-white/10 bg-card text-white">
                <SelectItem value="day">{copy.periodDayOption}</SelectItem>
                <SelectItem value="week">{copy.periodWeekOption}</SelectItem>
                <SelectItem value="month">{copy.periodMonthOption}</SelectItem>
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
  const branding = useBusinessBranding();
  const { defaultColor, palette } = getProfessionalColorOptions(branding);
  const selectedColor = normalizeProfessionalColor(value, defaultColor);
  const copy = useBusinessCopy().admin.team;

  return (
    <div className="space-y-2">
      <Label>{copy.agendaColorLabel}</Label>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-background/50 p-3">
        {palette.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={formatBusinessCopy(copy.chooseColorAria, { color })}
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
          onChange={(event) => onChange(normalizeProfessionalColor(event.target.value, defaultColor))}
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

const weekDayOrder = [1, 2, 3, 4, 5, 6, 0] as const;

function getScheduleWeekDays(copy: AdminCopy["schedules"]) {
  return weekDayOrder.map((id) => ({
    id,
    label: copy.weekdayLabels[id],
    short: copy.weekdayShorts[id],
  }));
}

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
  return weekDayOrder.reduce((acc, dayId) => {
    acc[dayId] = { isWorking: false, periods: [{ startTime: "09:00", endTime: "13:00" }] };
    return acc;
  }, {} as AvailabilityForm);
}

function formatAvailabilitySummary(
  dayConfig: { isWorking: boolean; periods: AvailabilityPeriod[] } | undefined,
  closedLabel: string,
) {
  if (!dayConfig?.isWorking) return closedLabel;
  return dayConfig.periods.map((period) => `${period.startTime}-${period.endTime}`).join(" / ");
}

function validateAvailabilityForm(
  form: AvailabilityForm,
  weekDays: ReturnType<typeof getScheduleWeekDays>,
  copy: AdminCopy["schedules"],
) {
  const issues: string[] = [];

  for (const day of weekDays) {
    const dayConfig = form[day.id];
    if (!dayConfig?.isWorking) continue;

    const sortedPeriods = [...dayConfig.periods].sort((a, b) => a.startTime.localeCompare(b.startTime));

    sortedPeriods.forEach((period) => {
      if (!period.startTime || !period.endTime || period.endTime <= period.startTime) {
        issues.push(formatBusinessCopy(copy.invalidHoursForDay, { day: day.label }));
      }
    });

    for (let index = 1; index < sortedPeriods.length; index += 1) {
      if (sortedPeriods[index].startTime < sortedPeriods[index - 1].endTime) {
        issues.push(formatBusinessCopy(copy.overlappingPeriodsForDay, { day: day.label }));
        break;
      }
    }
  }

  return issues;
}

export default function Admin() {
  const businessConfig = useBusinessConfig();
  const organizeBeautyNavigation = businessConfig.vertical === "beauty";
  const useCompactAdminNavigation = useIsMobile() && organizeBeautyNavigation;
  const resolvedShopBranding = useBusinessBranding();
  const businessCopy = useBusinessCopy();
  const adminCopy = businessCopy.admin;
  const agendaCopy = businessCopy.agenda;
  const inviteCopy = businessCopy.publicCycle.invite;
  const ServiceIcon = useBusinessServiceIcon();
  const { defaultColor: defaultBarberColor } = useMemo(
    () => getProfessionalColorOptions(resolvedShopBranding),
    [resolvedShopBranding],
  );
  const businessExpenseCategories = useMemo(
    () => getBusinessExpenseCategories(adminCopy.reports),
    [adminCopy.reports],
  );
  const normalizeBarberColor = (color?: string | null) => normalizeProfessionalColor(color, defaultBarberColor);

  useEffect(() => {
    document.documentElement.dataset.adminSurface = "true";
    return () => {
      delete document.documentElement.dataset.adminSurface;
    };
  }, []);

  const weekDays = useMemo(() => getScheduleWeekDays(adminCopy.schedules), [adminCopy.schedules]);
  const [user, setUser] = useState<AdminUser | null>(null);
  const sessionExpiryHandledRef = useRef(false);
  const [activeTab, setActiveTab] = useState(() => {
    try { return sessionStorage.getItem("barberbookings:admin-tab") || "dashboard"; }
    catch { return "dashboard"; }
  });
  useEffect(() => {
    try { sessionStorage.setItem("barberbookings:admin-tab", activeTab); } catch { /* browser storage unavailable */ }
  }, [activeTab]);
  const [adminMenuOpen, setAdminMenuOpen] = useState(false);
  const adminMenuButton = useRef<HTMLButtonElement>(null);
  const [notificationRequestId, setNotificationRequestId] = useState<number | null>(null);
  const notificationDeepLinkHandledRef = useRef(false);
  const [isAddingBarber, setIsAddingBarber] = useState(false);
  const [isAddingService, setIsAddingService] = useState(false);
  const addBarberSubmissionRef = useRef(false);
  const [isCreatingBarber, setIsCreatingBarber] = useState(false);
  const addServiceSubmissionRef = useRef(false);
  const [isCreatingService, setIsCreatingService] = useState(false);
  const emptyBarberFormData = useMemo(() => ({
    name: "",
    specialty: "",
    bio: "",
    avatar: "",
    email: "",
    color: defaultBarberColor,
    serviceIds: [] as number[],
    ...defaultBarberCompensationFormData,
  }), [defaultBarberColor]);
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
  const canBlockOwnTime = canUseRuntimeCapability(
    user,
    "appointments.block_time_own",
    activeLocationId,
    () => false,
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
  const canViewCatalog = canUseRuntimeCapability(user, "catalog.view", activeLocationId, (role) => role === "admin" || role === "barber");
  const canManageTeamGlobal = canUseRuntimeCapability(user, "team.manage_global", activeLocationId, (role) => role === "admin");
  const canAssignTeamLocation = canUseRuntimeCapability(user, "team.assign_location", activeLocationId, (role) => role === "admin");
  const canManageCatalogGlobal = canUseRuntimeCapability(user, "catalog.manage_global", activeLocationId, (role) => role === "admin");
  const canManageCatalogLocation = canUseRuntimeCapability(user, "catalog.manage_location", activeLocationId, (role) => role === "admin");
  const canManageAppointmentTerms = canManageCatalogGlobal || canManageCatalogLocation;
  const canManageOwnHours = canUseRuntimeCapability(user, "hours.manage_own", activeLocationId, (role) => role === "admin");
  const canManageTeamHours = canUseRuntimeCapability(user, "hours.manage_team", activeLocationId, (role) => role === "admin");
  const canViewTeamHours = canUseRuntimeCapability(user, "hours.view_team", activeLocationId, () => false);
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
  const canOpenTeamManagement = canViewTeam || canManageTeamGlobal || canAssignTeamLocation
    || canManageTeamHours || canManageOwnHours || canManageCompensation || canManageUsers;
  // catalog.view is also part of the long-standing Professional preset, whose
  // UI intentionally did not expose the full Services surface. Consultation
  // is the only read-only mode that opens it without a management capability.
  const canOpenCatalogManagement = Boolean(user?.consultationMode && canViewCatalog)
    || canManageCatalogGlobal || canManageCatalogLocation;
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
  const canPromoteAvailability = user?.role === "admin" && canViewTeamAgenda && canViewCatalog && !user.consultationMode;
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
    enabled: user?.authorized === true && canViewTeamAgenda && activeTab === "appointments",
    date: appointmentQueryDate,
    startDate: appointmentViewMode === "upcoming" ? todayDateKey : undefined,
    barberId: usesOwnOperationalView
      ? String(operationalProfessionalId)
      : (selectedBarberFilter === "all" ? undefined : selectedBarberFilter),
    refetchInterval: 15000,
  });
  const { data: weeklyAppointments, isLoading: isLoadingWeeklyAppointments } = useAppointments({
    enabled: user?.authorized === true && canViewTeamAgenda && agendaActive,
    scope: canViewTeamAgenda ? "team" : undefined,
    startDate: agendaStartDate,
    endDate: agendaEndDate,
    refetchInterval: 15000,
  });
  const { data: todayAppointmentsOutsideWeek } = useAppointments({
    enabled: user?.authorized === true && canViewTeamAgenda && agendaActive && !todayIsInWeek,
    scope: canViewTeamAgenda ? "team" : undefined,
    date: todayDateKey,
    refetchInterval: 15000,
  });
  const selectedAppointmentInActiveList = selectedAppointment !== null && (
    (agendaActive && weeklyAppointments?.some((appointment) => appointment.id === selectedAppointment.id))
    || (activeTab === "appointments" && appointments?.some((appointment) => appointment.id === selectedAppointment.id))
  );
  const { data: selectedAppointmentData } = useAppointments({
    enabled: user?.authorized === true && canViewTeamAgenda && selectedAppointment !== null && !selectedAppointmentInActiveList,
    scope: canViewTeamAgenda ? "team" : undefined,
    appointmentId: selectedAppointment?.id,
    refetchInterval: selectedAppointment ? 15000 : false,
  });
  const { data: reassignmentAppointments } = useAppointments({
    enabled: user?.authorized === true && canViewTeamAgenda && (barberRemovalCandidate !== null || absenceConflict !== null),
    scope: canViewTeamAgenda ? "team" : undefined,
    startDate: format(addDays(startOfToday(), -1), "yyyy-MM-dd"),
  });
  const {
    data: barbers,
    isLoading: isLoadingBarbers,
    isFetching: isFetchingBarbers,
    isError: isBarbersError,
  } = useBarbers({
    enabled: user?.authorized === true && (canViewTeam || canViewTeamAgenda),
    includeHidden: canViewTeam,
  });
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
  } = useServices({ enabled: user?.authorized === true && canViewCatalog, includeHidden: true });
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
  const { data: multiLocationConfig } = useRuntimeConfig({ enabled: user?.authorized === true });
  const canManageSingleBeautyLocation = canManageLocations
    && businessConfig.vertical === "beauty"
    && multiLocationConfig?.enabled === false;
  const bookingSlotIntervalMinutes = multiLocationConfig?.bookingSlotIntervalMinutes
    ?? DEFAULT_BOOKING_SLOT_INTERVAL_MINUTES;
  const { data: availableLocations = [] } = useQuery<ShopLocation[]>({
    queryKey: ["/api/account/locations"],
    enabled: user?.authorized === true,
  });
  const activeLocation = availableLocations.find((location) => location.id === activeLocationId)
    ?? availableLocations.find((location) => location.isDefault)
    ?? availableLocations[0];
  const agendaBlocksQuery = useAgendaBlocks(activeLocation?.id, user?.authorized === true && canViewTeamAgenda && agendaActive);
  const { data: beautyV2Features } = useBeautyV2Features({
    enabled: user?.authorized === true && businessConfig.vertical === "beauty",
    locationId: activeLocation?.id ?? activeLocationId,
  });
  const { data: attentionAppointments } = useAppointments({
    enabled: user?.authorized === true && canViewTeamAgenda && agendaActive && canViewTeamCustomers && beautyV2Features?.notificationDeliveryStatus === true,
    scope: "team",
    attentionOnly: true,
    refetchInterval: 15000,
  });
  const canManageAppointmentRequests = canManageTeamAppointments
    && beautyV2Features?.appointmentRequests === true;
  const canViewAppointmentRequests = (canManageAppointmentRequests || canUseRuntimeCapability(
    user,
    "appointment_requests.view",
    activeLocation?.id ?? activeLocationId,
    (role) => role === "admin",
  )) && beautyV2Features?.appointmentRequests === true;
  const pendingReservations = useQuery<Array<{id:number;requestId:number;locationId:number;barberId:number;startTime:string;endTime:string;revision:number;expiresAt:string}>>({
    queryKey:["admin-request-reservations",activeLocation?.id],
    enabled:user?.authorized===true && agendaActive && canViewAppointmentRequests && canViewTeamAgenda && Boolean(activeLocation?.id),
    queryFn:async()=>{
      const response=await apiFetch("/api/admin/appointment-request-reservations",{headers:locationHeaders(activeLocation?.id)});
      if(!response.ok)throw new Error("Não foi possível consultar os pedidos pendentes.");
      return response.json();
    },
    refetchInterval:15000,
  });
  const canManageRequestNotificationSettings = canUseRuntimeCapability(
    user,
    "settings.manage",
    activeLocation?.id ?? activeLocationId,
    (role) => role === "admin",
  );
  const canManageBeautyV2Features = businessConfig.vertical === "beauty"
    && canManageRequestNotificationSettings;
  const notificationLocationId = activeLocation?.id ?? activeLocationId;
  const {
    data: requestNotificationFeed,
    isLoading: isLoadingRequestNotifications,
  } = useQuery<AdminNotificationFeed>({
    queryKey: ["admin-request-notifications", notificationLocationId],
    enabled: canManageAppointmentRequests && Boolean(notificationLocationId),
    queryFn: async () => {
      const response = await apiFetch("/api/admin/request-notifications", {
        headers: locationHeaders(notificationLocationId),
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Não foi possível carregar as notificações.");
      return response.json();
    },
    staleTime: 12_000,
    refetchInterval: 12_000,
    refetchOnWindowFocus: true,
  });
  // Reuse the existing notification feed. Never schedule an extra background request.
  const inboxSignal = requestNotificationFeed && notificationLocationId
    ? [notificationLocationId, requestNotificationFeed.pendingDecisionCount, requestNotificationFeed.items[0]?.id].join(":")
    : null;
  useEffect(() => {
    if (!inboxSignal) return;
    queryClient.removeQueries({queryKey: ["admin-appointment-requests", notificationLocationId], type: "inactive"});
  }, [inboxSignal, notificationLocationId]);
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
  useEffect(() => {
    if (notificationDeepLinkHandledRef.current || !user?.authorized || availableLocations.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const requestId = Number(params.get("requestId"));
    const locationId = Number(params.get("locationId"));
    const isRequestLink = params.get("tab") === "appointment-requests"
      && Number.isInteger(requestId) && requestId > 0
      && Number.isInteger(locationId) && locationId > 0;
    if (!isRequestLink) return;
    notificationDeepLinkHandledRef.current = true;
    if (!availableLocations.some((location) => location.id === locationId)) return;
    setActiveLocationId(locationId);
    setActiveTab("appointment-requests");
    setNotificationRequestId(requestId);
  }, [availableLocations, user?.authorized]);

  const openRequestFromNotification = (item: AdminNotificationItem) => {
    if (!availableLocations.some((location) => location.id === item.locationId)) return;
    if (item.locationId !== activeLocationId ? !canSwitchShop() : !canLeaveServices()) return;
    setActiveLocationId(item.locationId);
    setActiveTab("appointment-requests");
    setNotificationRequestId(item.requestId);
  };
  const { data: allAvailabilityRows, isError: isAvailabilityError } = useBarberAvailability({ enabled: user?.authorized === true, includeSpecialHours: true });
  const { data: shopAvailabilityRows, isError: isShopAvailabilityError } = useShopAvailability({ includeSpecialHours: true });
  const { data: dashboardData, isLoading: isLoadingDashboard } = useQuery<DashboardData>({
    queryKey: ["/api/admin/dashboard", dashboardDays, dashboardBarberFilter, user?.role, user?.professionalId ?? user?.id, { locationId: activeLocationId }],
    enabled: user?.authorized === true && canUseOwnOrTeamFinance
      && (organizeBeautyNavigation ? activeTab === "salon-management" : agendaActive && !isLoadingAgenda),
    queryFn: async () => {
      const params = new URLSearchParams({ days: dashboardDays });
      if (dashboardBarberFilter !== "all") {
        params.set("barberId", dashboardBarberFilter);
      }

      const res = await apiFetch(`/api/admin/dashboard?${params.toString()}`, {
        headers: locationHeaders(activeLocationId),
      });
      if (!res.ok) throw new Error(adminCopy.dashboard.loadError);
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
      if (!response.ok) throw new Error(adminCopy.reports.professionalsLoadError);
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
  const communicationAlerts = useMemo(() => ((attentionAppointments ?? []) as AdminAppointment[]).flatMap(appointment =>
    (appointment.communicationFailures ?? []).filter(isPendingAppointmentCommunicationFailure)
      .map(failure => ({ appointment, failure }))), [attentionAppointments]);
  const agendaDisplayAppointmentList = useMemo(() => agendaAppointmentList.flatMap((appointment) => {
    if (!appointment.serviceSegments || appointment.serviceSegments.length < 2) return [appointment];
    return appointment.serviceSegments.map((segment) => ({
      ...appointment,
      barberId: segment.barberId,
      serviceId: segment.serviceId,
      startTime: segment.startTime,
      durationMinutes: segment.durationMinutes,
      bufferBeforeMinutesSnapshot: segment.bufferBeforeMinutesSnapshot,
      bufferAfterMinutesSnapshot: segment.bufferAfterMinutesSnapshot,
      serviceNameSnapshot: segment.serviceNameSnapshot,
      agendaEntryKey: `${appointment.id}:${segment.position}`,
      multiServiceSegmentPosition: segment.position,
    }));
  }), [agendaAppointmentList]);
  const filteredAgendaAppointmentList = useMemo(() => {
    return agendaDisplayAppointmentList.filter((appointment) => {
      const matchesBarber = selectedBarberFilter === "all" || String(appointment.barberId) === selectedBarberFilter;
      const matchesStatus = selectedAgendaStatusFilter === "all"
        || appointment.status === selectedAgendaStatusFilter;
      return matchesBarber && matchesStatus;
    });
  }, [agendaDisplayAppointmentList, selectedAgendaStatusFilter, selectedBarberFilter]);
  const appointmentsForToday = todayIsInWeek ? agendaAppointmentList : (todayAppointmentsOutsideWeek ?? []) as AdminAppointment[];
  const todaySummary = useMemo<TodaySummary>(() => {
    const now = new Date();
    const todayKey = format(startOfToday(), "yyyy-MM-dd");
    const todayAppointments = appointmentsForToday.filter((appointment) => {
      const matchesDay = format(parseISO(appointment.startTime), "yyyy-MM-dd") === todayKey;
      const matchesBarber = selectedBarberFilter === "all"
        || String(appointment.barberId) === selectedBarberFilter
        || appointment.serviceSegments?.some((segment) => String(segment.barberId) === selectedBarberFilter);
      return matchesDay && matchesBarber && isOperationalAdminAppointment(appointment);
    });
    const bookedToday = todayAppointments.filter((appointment) => appointment.status === "booked");
    const nextAppointment = bookedToday.find((appointment) => parseISO(appointment.startTime).getTime() >= now.getTime()) || null;

    return {
      total: todayAppointments.length,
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
  }, [appointmentsForToday, selectedBarberFilter, services]);
  const selectedAppointmentDetails = useMemo(() => {
    if (!selectedAppointment) return null;
    const candidates = [...(agendaActive ? agendaAppointmentList : []), ...(activeTab === "appointments" ? appointmentList : []), ...((selectedAppointmentData ?? []) as AdminAppointment[])];
    return candidates.find((appointment) => appointment.id === selectedAppointment.id) || selectedAppointment;
  }, [agendaActive, activeTab, agendaAppointmentList, appointmentList, selectedAppointmentData, selectedAppointment]);
  const selectedAppointmentIsOwn = Boolean(
    selectedAppointmentDetails
    && operationalProfessionalId
    && appointmentIncludesProfessional(selectedAppointmentDetails, operationalProfessionalId),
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
  const completeAppointment = useCompleteAppointment();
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
    availabilityWindows: [],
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
  const allBlockBarbers = usesIndependentManualLocationData ? manualLocationBarbers : activeBarbers;
  const blockBarbers = !blockData.isManualBooking && canBlockOwnTime && !canBlockTime
    ? allBlockBarbers.filter((barber) => barber.id === operationalProfessionalId)
    : allBlockBarbers;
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
      availabilityWindows: [],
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
      toast({ title: adminCopy.common.successTitle, description: adminCopy.team.createSuccess });
    } catch (err: any) {
      toast({ title: adminCopy.common.errorTitle, description: err.message || adminCopy.team.createError, variant: "destructive" });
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
      toast({ title: adminCopy.common.successTitle, description: adminCopy.services.createSuccess });
    } catch (err: any) {
      toast({ title: adminCopy.common.errorTitle, description: err.message || adminCopy.services.createError, variant: "destructive" });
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
          title: adminCopy.reports.invalidDatesTitle,
          description: adminCopy.reports.invalidDatesDescription,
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
        throw new Error(errorBody?.message || adminCopy.reports.exportError);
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
      toast({ title: adminCopy.common.successTitle, description: adminCopy.reports.exportSuccess });
    } catch (err: any) {
      toast({ title: adminCopy.common.errorTitle, description: err.message || adminCopy.reports.exportError, variant: "destructive" });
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
      const isRecurringSeries = businessConfig.features.recurringExpenses && expenseForm.recurrence !== "once";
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
          consultationAssigned: data.consultationAssigned,
          consultationMode: data.consultationMode,
          consultationLocationIds: data.consultationLocationIds,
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
        throw new Error(formatBusinessCopy(adminCopy.schedules.verifyHoursForDay, { day: day.label }));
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
    formatAvailabilitySummary(shopAvailabilityForm[id], adminCopy.schedules.closedStatus) !== formatAvailabilitySummary(savedShopHours[id], adminCopy.schedules.closedStatus),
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
  const [compatibilityDraft, setCompatibilityDraft] = useState({ dirty: false, saving: false });
  const canLeaveServices = () => !compatibilityDraft.saving && confirmDiscard(compatibilityDraft.dirty);
  const canSwitchShop = () => !savingHours.current && !compatibilityDraft.saving
    && confirmDiscard(shopHoursChanged || compatibilityDraft.dirty);

  const handleSaveShopAvailability = async () => {
    if (savingHours.current) return;
    savingHours.current = true;
    setIsSavingShopAvailability(true);
    try {
      const issues = validateAvailabilityForm(shopAvailabilityForm, weekDays, adminCopy.schedules);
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
      toast({ title: adminCopy.common.successTitle, description: adminCopy.schedules.establishmentSaved });
    } catch (err: any) {
      toast({ title: adminCopy.common.errorTitle, description: err.message || adminCopy.schedules.establishmentSaveError, variant: "destructive" });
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
    () => validateAvailabilityForm(shopAvailabilityForm, weekDays, adminCopy.schedules),
    [adminCopy.schedules, shopAvailabilityForm, weekDays],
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
      availabilityWindows: [],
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
    const ownProfessionalId = canBlockOwnTime && !canBlockTime && operationalProfessionalId
      ? String(operationalProfessionalId)
      : getAgendaSelectedBarberId();
    openExceptionDialog(ownProfessionalId, date);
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
      availabilityWindows: [],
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
    if (!canManageTeamAppointments && appointment.serviceSegments?.some(s => s.barberId !== operationalProfessionalId)) return;
    setSelectedAppointment(null);
    setMove({ appointment: moveSource(appointment, services), date, time, barberId: barberId ?? appointment.barberId });
  };

  const moveFromDetails = (appointment: AdminAppointment) => {
    const position = selectedAppointment?.multiServiceSegmentPosition;
    if (position == null) return handleMoveAppointment(appointment);
    // Keep details and edits on the whole appointment. Only the move destination
    // belongs to the service selected in the agenda, even after a refresh.
    const segmentId = selectedAppointment?.serviceSegments?.find(s => s.position === position)?.id;
    const source = agendaDisplayAppointmentList.find(row => row.id === appointment.id
      && row.multiServiceSegmentPosition === position && row.serviceSegments?.[position]?.id === segmentId);
    if (!source || segmentId == null || source.editRevision !== appointment.editRevision) {
      toast({ title: "Reabra a marcação na Agenda para confirmar o serviço.", variant: "destructive" });
      return;
    }
    handleMoveAppointment(source);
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
        title: inviteCopy.adminCreatedTitle,
        description: formatBusinessCopy(inviteCopy.adminCopiedDescription, {
          name: barber.name,
          url: data.inviteUrl,
        }),
      });
      queryClient.invalidateQueries({ queryKey: ["/api/barbers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      return true;
    } catch (err: any) {
      toast({
        title: adminCopy.common.errorTitle,
        description: err.message || inviteCopy.adminCreateError,
        variant: "destructive",
      });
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
    toast({ title: adminCopy.common.successTitle, description: result?.message || adminCopy.team.removeSuccess });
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
      title: adminCopy.common.successTitle,
      description: isVisible
        ? adminCopy.team.reactivated
        : adminCopy.team.archived,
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
        title: adminCopy.team.missingReplacementTitle,
        description: formatBusinessCopy(adminCopy.team.missingReplacementDescription, { customerName: missingAppointment.customerName }),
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
        description: adminCopy.team.futureReassigned,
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
        title: adminCopy.team.missingReplacementTitle,
        description: formatBusinessCopy(adminCopy.team.missingReplacementDescription, { customerName: missingAppointment.customerName }),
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

  const handleCompleteAppointment = (
    appointmentId: number,
    payload: AppointmentCompletionPayload,
    options?: { onSuccess?: () => void },
  ) => {
    if (appointmentMutationRef.current) return;

    const pendingAction: AppointmentMutationPendingAction = {
      appointmentId,
      status: "completed",
      paymentMethod: payload.paymentMethod,
    };
    appointmentMutationRef.current = pendingAction;
    setPendingAppointmentAction(pendingAction);

    completeAppointment.mutate(
      { id: appointmentId, ...payload },
      {
        onSuccess: () => {
          toast({ title: "Marcação concluída", description: "O pagamento e o total final ficaram registados." });
          options?.onSuccess?.();
        },
        onError: (error: any) => {
          toast({
            title: "Não foi possível concluir",
            description: error.message || "Atualize a agenda e tente novamente.",
            variant: "destructive",
          });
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

  // A consultation assignment is evaluated on every server request. Polling
  // /me also makes flag revocation visible immediately without requiring a
  // reload or keeping stale protected panels mounted.
  useEffect(() => {
    if (!user?.authorized || !user.consultationAssigned) return;
    const refreshConsultationAccess = () => void checkAuth();
    const intervalId = window.setInterval(refreshConsultationAccess, 15_000);
    window.addEventListener("focus", refreshConsultationAccess);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshConsultationAccess);
    };
  }, [user?.authorized, user?.consultationAssigned]);

  useEffect(() => {
    if (!user?.consultationMode) return;
    const allowedTabs = new Set([
      ...(canViewTeamAgenda ? ["dashboard", "appointments"] : []),
      ...(canViewAppointmentRequests ? ["appointment-requests"] : []),
      ...(canViewTeam ? ["barbers"] : []),
      ...(canViewCatalog ? ["services"] : []),
    ]);
    if (allowedTabs.has(activeTab)) return;
    setSelectedAppointment(null);
    setActiveTab(canViewTeamAgenda ? "dashboard" : canViewTeam ? "barbers" : "services");
  }, [activeTab, canViewAppointmentRequests, canViewCatalog, canViewTeam, canViewTeamAgenda, user?.consultationMode]);

  // Capability changes are evaluated from the current session on every refresh.
  // Close any write surface that may have been opened before a grant was
  // removed so that a stale dialog cannot outlive the effective permission.
  useEffect(() => {
    if (!canCreateProfessional) setIsAddingBarber(false);
    if (!canEditProfessional) setEditingBarberId(null);
    if (!canManageUsers) setAccessInviteBarber(null);
    if (!(canManageCatalogGlobal && canManageCatalogLocation)) setIsAddingService(false);
    if (!(canManageCatalogGlobal || canManageCatalogLocation)) setEditingServiceId(null);
  }, [
    canCreateProfessional,
    canEditProfessional,
    canManageCatalogGlobal,
    canManageCatalogLocation,
    canManageUsers,
  ]);

  const isDayClosed = (date: Date) => {
    const day = date.getDay();
    return periodsForShop({
      dayOfWeek: day,
      dateKey: format(date, "yyyy-MM-dd"),
      shopAvailabilityRows: (blockShopAvailabilityRows as ShopAvailabilityRow[] | undefined) ?? [],
    }).length === 0;
  };

  const isTimeAvailableForDay = (
    date: Date,
    timeStr: string,
    duration = 30,
    barberId?: string,
    bufferBefore = 0,
    bufferAfter = 0,
  ) => {
    const day = date.getDay();
    const [hours, minutes] = timeStr.split(':').map(Number);
    const startMinutes = hours * 60 + minutes;
    const operationalStartMinutes = startMinutes - bufferBefore;
    const operationalEndMinutes = startMinutes + duration + bufferAfter;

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

    return periods.some((period: any) => operationalStartMinutes >= period.start && operationalEndMinutes <= period.end);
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
  const selectedBlockService = blockServices?.find((service) => String(service.id) === blockData.serviceId);
  const selectedBlockBufferBefore = blockData.serviceMode === "custom" ? 0 : selectedBlockService?.bufferBeforeMinutes ?? 0;
  const selectedBlockBufferAfter = blockData.serviceMode === "custom" ? 0 : selectedBlockService?.bufferAfterMinutes ?? 0;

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
      if (!blockData.allowOutsideHours && !isTimeAvailableForDay(
        blockData.date,
        time,
        selectedBlockDuration,
        blockData.barberId,
        selectedBlockBufferBefore,
        selectedBlockBufferAfter,
      )) {
        return false;
      }

      return !hasAppointmentIntervalConflict({
        appointments: blockAppointmentList,
        barberId,
        startTime: createBlockStartTime(blockData.date, time),
        durationMinutes: selectedBlockDuration,
        bufferBeforeMinutes: selectedBlockBufferBefore,
        bufferAfterMinutes: selectedBlockBufferAfter,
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
    selectedBlockBufferBefore,
    selectedBlockBufferAfter,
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
      toast({ title: "Erro", description: agendaCopy.professional.selectRequired, variant: "destructive" });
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
    if (blockData.isManualBooking && blockData.availabilityWindows.length > 0) {
      const appointmentStart = createBlockStartTime(blockData.date, blockData.times[0]);
      const appointmentEnd = new Date(appointmentStart.getTime() + selectedBlockDuration * 60_000);
      const windows = blockData.availabilityWindows
        .map((window) => ({
          start: createBlockStartTime(blockData.date, window.startTime),
          end: createBlockStartTime(blockData.date, window.endTime),
        }))
        .sort((left, right) => left.start.getTime() - right.start.getTime());
      const invalidWindow = windows.some((window, index) => (
        window.start >= window.end
        || window.start < appointmentStart
        || window.end > appointmentEnd
        || (index > 0 && window.start < windows[index - 1].end)
      ));
      if (invalidWindow) {
        toast({
          title: "Janela de disponibilidade inválida",
          description: "As janelas devem ficar dentro do serviço e não podem sobrepor-se.",
          variant: "destructive",
        });
        return;
      }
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

    const appointmentExtraInputs: Array<{ extraId: number; amountCents?: number; quantity?: number }> = [];
    if (blockData.isManualBooking && !blockData.isRecurring) {
      for (const selection of blockData.extras) {
        const definition = activeManualBookingExtras.find((extra) => extra.id === selection.extraId);
        if (!definition) {
          toast({
            title: `${adminCopy.extras.singularLabel} indisponível`,
            description: `Atualize a seleção de ${adminCopy.extras.pluralLabel} e tente novamente.`,
            variant: "destructive",
          });
          return;
        }
        {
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
          appointmentExtraInputs.push({ extraId: definition.id, amountCents, quantity: selection.quantity });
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
          ...(blockData.isManualBooking && !blockData.isAlreadyCompleted
            && businessConfig.features.appointmentAvailabilityWindows ? {
            availabilityWindows: blockData.availabilityWindows.map((window) => ({
              startTime: createBlockStartTime(blockData.date, window.startTime),
              endTime: createBlockStartTime(blockData.date, window.endTime),
            })),
          } : {}),
        }, { headers: locationHeaders(blockLocationId) });
        applySavedAppointments(queryClient, (await savedResponse.json()).appointments ?? [], activeLocation?.timezone || "Europe/Lisbon");
      }
      
      toast({ title: "Sucesso", description: "Registo(s) processado(s) com sucesso." });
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
        availabilityWindows: [],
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
        description: err.message || "Nao foi possivel continuar com a marcacao.",
        variant: "destructive",
      });
    } finally {
      setIsResolvingManualBookingBlacklistWarning(false);
    }
  };

  const availableAdminTabs = [
    ...(canViewTeamAgenda ? ["dashboard", "appointments"] : []), ...(canViewAppointmentRequests ? ["appointment-requests"] : []),
    ...(organizeBeautyNavigation && canUseOwnOrTeamFinance ? ["salon-management"] : []), ...(canPromoteAvailability ? ["promote-availability"] : []),
    ...(canOpenTeamManagement ? ["barbers"] : []), ...(canOpenCatalogManagement ? ["services"] : []), ...(canManageExtras ? ["extras"] : []),
    ...(canManageExpenses ? ["internal-costs"] : []), ...(canBlockCustomers ? ["blacklist"] : []), ...(canUseOwnOrTeamReports ? ["reports"] : []),
    ...(canManageShopHours ? ["settings"] : []), ...(canManageLocations && (multiLocationConfig?.enabled || canManageSingleBeautyLocation) ? ["locations"] : []),
    ...(usesCanonicalAuth && canManageUsers ? ["users"] : []), ...(canManageBeautyV2Features && notificationLocationId ? ["features"] : []),
  ];
  const visibleAdminTab = availableAdminTabs.includes(activeTab) ? activeTab : availableAdminTabs[0] ?? "dashboard";
  useEffect(() => {
    if (user?.authorized && multiLocationConfig !== undefined && (beautyV2Features !== undefined || !canViewTeamAgenda) && visibleAdminTab !== activeTab) {
      setActiveTab(visibleAdminTab);
    }
  }, [activeTab, visibleAdminTab, user?.authorized, multiLocationConfig, beautyV2Features, canViewTeamAgenda]);

  if (user === null) {
    return <div className="admin-shell min-h-screen bg-background flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-primary" /></div>;
  }

  if (!user.authorized) {
    return (
      <div className="admin-shell min-h-screen bg-background flex items-center justify-center p-4">
        <Card className="max-w-md w-full bg-card border-white/10">
          <CardHeader>
            <img
              src={resolvedShopBranding.logoUrl}
              alt=""
              aria-hidden="true"
              className="mx-auto mb-2 h-20 w-20 rounded-full object-contain"
            />
            <CardTitle className="text-2xl font-display font-bold text-center text-white">{resolvedShopBranding.name}</CardTitle>
            <p className="text-center text-gray-400 text-sm mt-2">{adminCopy.auth.accessAudience}</p>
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
              <p className="text-[10px] text-gray-500 text-center">{adminCopy.auth.passwordInviteHelp}</p>
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (user.consultationAssigned && !user.consultationMode) {
    return (
      <div className="admin-shell min-h-screen bg-background p-4 text-foreground md:p-8">
        <div className="mx-auto flex min-h-[70vh] max-w-lg items-center">
          <Card className="w-full border-white/10 bg-card text-center">
            <CardHeader>
              <CardTitle className="text-xl text-white">Acesso de consulta indisponível</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm text-gray-300">
              <p>Este perfil deixou de estar ativo nesta localização. Não foi apresentada informação protegida.</p>
              <Button variant="outline" onClick={handleLogout}><LogOut className="mr-2 h-4 w-4" /> Sair</Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  function renderServiceActions(service: ServiceCatalogueItem) {
    const isServiceActiveHere = service.isActive ?? service.isVisible !== false;
    return (
      <div className={cn("flex flex-wrap gap-2", organizeBeautyNavigation && "md:justify-end")}>
        {(canManageCatalogGlobal || canManageCatalogLocation) && <Dialog open={editingServiceId === service.id} onOpenChange={(open) => {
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
            <Button variant="outline" size="sm" className={cn("min-h-10 text-sm md:min-h-8 md:text-xs", !organizeBeautyNavigation && "flex-1")}>{adminCopy.common.edit}</Button>
          </DialogTrigger>
          <DialogContent mobileViewportAware={organizeBeautyNavigation} className="bg-card border-white/10 text-white">
            <DialogHeader><DialogTitle>{adminCopy.services.edit}</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-4" data-edit-service-form>
              {canManageCatalogGlobal && multiLocationConfig?.enabled && (
                <div className="rounded-lg border border-amber-400/20 bg-amber-400/10 p-3 text-sm text-amber-100">
                  <p className="font-semibold">{adminCopy.services.globalDataHeading}</p>
                  <p className="mt-1 text-xs leading-relaxed text-amber-100/80">
                    {adminCopy.services.globalSharedHelp}
                  </p>
                </div>
              )}
              {canManageCatalogGlobal && <div><Label>{adminCopy.services.nameLabel}</Label><Input defaultValue={service.name} id={`edit-service-name-${service.id}`} className="bg-background border-white/10" /></div>}
              {canManageCatalogGlobal && <div><Label>{adminCopy.services.descriptionLabel}</Label><Textarea defaultValue={service.description || ""} id={`edit-service-desc-${service.id}`} className="bg-background border-white/10" /></div>}
              {canManageCatalogGlobal && <div>
                <Label>{adminCopy.services.agendaLabel}</Label>
                <Input
                  defaultValue={service.agendaLabel || ""}
                  id={`edit-service-agenda-label-${service.id}`}
                  className="bg-background border-white/10"
                  maxLength={40}
                />
              </div>}
              {canManageCatalogGlobal && serviceCategories.length > 0 && (
                <div>
                  <Label>{adminCopy.services.categoryLabel}</Label>
                  <Select
                    value={(serviceCategoryDrafts[service.id] ?? null) === null ? "none" : String(serviceCategoryDrafts[service.id])}
                    onValueChange={(value) => setServiceCategoryDrafts((current) => ({
                      ...current,
                      [service.id]: value === "none" ? null : Number(value),
                    }))}
                  >
                    <SelectTrigger className="border-white/10 bg-background text-white" aria-label={adminCopy.services.categoryLabel}>
                      <SelectValue placeholder={adminCopy.services.noCategory} />
                    </SelectTrigger>
                    <SelectContent className={serviceCategorySelectContentClassName}>
                      <SelectItem className={serviceCategorySelectItemClassName} value="none">{adminCopy.services.noCategory}</SelectItem>
                      {serviceCategories
                        .filter((category) => category.isActive || category.id === service.categoryId)
                        .map((category) => (
                          <SelectItem className={serviceCategorySelectItemClassName} key={category.id} value={String(category.id)}>
                            {category.name}{category.isActive ? "" : ` (${adminCopy.services.inactiveCategorySuffix})`}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {canManageCatalogLocation && multiLocationConfig?.enabled && (
                <div className="border-t border-white/10 pt-4">
                  <p className="font-semibold text-white">{adminCopy.services.localSectionHeading}</p>
                  <p className="mt-1 text-xs text-gray-400">
                    {formatBusinessCopy(adminCopy.services.localTermsDescription, {
                      location: activeLocation?.name || adminCopy.services.localSectionHeading.toLocaleLowerCase("pt-PT"),
                    })}
                  </p>
                </div>
              )}
              {canManageCatalogLocation && <div>
                <Label htmlFor={`edit-service-price-${service.id}`}>{multiLocationConfig?.enabled ? adminCopy.services.localPriceLabel : adminCopy.services.priceLabel}</Label>
                <Input type="text" inputMode="decimal" defaultValue={(service.price / 100).toFixed(2).replace(".", ",")} id={`edit-service-price-${service.id}`} className="bg-background border-white/10" aria-invalid={editServicePriceError === service.id} aria-describedby={editServicePriceError === service.id ? `edit-service-price-error-${service.id}` : undefined} onChange={() => setEditServicePriceError(null)} />
                {editServicePriceError === service.id && <p id={`edit-service-price-error-${service.id}`} role="alert" className="text-xs text-destructive">Indique um preço válido, igual ou superior a 0 €.</p>}
                {multiLocationConfig?.enabled && <p className="mt-1 text-xs text-gray-500">{formatBusinessCopy(adminCopy.services.basePriceLabel, {
                  price: ((service.basePrice ?? service.price) / 100).toFixed(2).replace(".", ","),
                })}</p>}
              </div>}
              {canManageCatalogLocation && businessConfig.features.preparationBuffers && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <Label htmlFor={`edit-service-buffer-before-${service.id}`}>{adminCopy.services.bufferBeforeLabel}</Label>
                    <Input type="number" min={0} max={720} defaultValue={service.bufferBeforeMinutes ?? 0} id={`edit-service-buffer-before-${service.id}`} className="bg-background border-white/10" />
                  </div>
                  <div>
                    <Label htmlFor={`edit-service-buffer-after-${service.id}`}>{adminCopy.services.bufferAfterLabel}</Label>
                    <Input type="number" min={0} max={720} defaultValue={service.bufferAfterMinutes ?? 0} id={`edit-service-buffer-after-${service.id}`} className="bg-background border-white/10" />
                  </div>
                  <p className="text-xs text-gray-400 sm:col-span-2">{adminCopy.services.buffersHelp}</p>
                </div>
              )}
              {canManageCatalogLocation && <div>
                <Label htmlFor={`edit-service-dur-${service.id}`}>{multiLocationConfig?.enabled ? adminCopy.services.localDurationLabel : adminCopy.services.durationLabel}</Label>
                <Input type="number" defaultValue={service.duration} id={`edit-service-dur-${service.id}`} className="bg-background border-white/10" />
                {multiLocationConfig?.enabled && <p className="mt-1 text-xs text-gray-500">{formatBusinessCopy(adminCopy.services.baseDurationLabel, {
                  duration: service.baseDuration ?? service.duration,
                })}</p>}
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
                  const bufferBeforeMinutes = Number(formRoot?.querySelector<HTMLInputElement>(`#edit-service-buffer-before-${service.id}`)?.value || 0);
                  const bufferAfterMinutes = Number(formRoot?.querySelector<HTMLInputElement>(`#edit-service-buffer-after-${service.id}`)?.value || 0);
                  const categoryId = Object.prototype.hasOwnProperty.call(serviceCategoryDrafts, service.id)
                    ? serviceCategoryDrafts[service.id]
                    : service.categoryId ?? null;
                  const payload = {
                    ...(canManageCatalogGlobal ? { name, description, agendaLabel, categoryId } : {}),
                    ...(canManageCatalogLocation
                      ? multiLocationConfig?.enabled
                        ? {
                            priceOverride: price,
                            durationOverride: duration,
                            ...(businessConfig.features.preparationBuffers ? { bufferBeforeMinutes, bufferAfterMinutes } : {}),
                          }
                        : {
                            price,
                            duration,
                            ...(businessConfig.features.preparationBuffers ? { bufferBeforeMinutes, bufferAfterMinutes } : {}),
                          }
                      : {}),
                  };
                  const response = await apiRequest("PATCH", `/api/services/${service.id}`, payload);
                  if (canManageCatalogGlobal) await assertServiceAgendaLabelPersisted(response, agendaLabel);
                  queryClient.invalidateQueries({ queryKey: ["/api/services"] });
                  queryClient.invalidateQueries({ queryKey: ["/api/service-categories"] });
                  refreshBookableLocationsCache();
                  queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
                  setEditingServiceId(null);
                  toast({ title: adminCopy.common.successTitle, description: adminCopy.services.updateSuccess });
                } catch (err: any) {
                  toast({ title: adminCopy.common.errorTitle, description: err.message || adminCopy.services.updateError, variant: "destructive" });
                } finally {
                  savingServiceIdRef.current = null;
                  setSavingServiceId(null);
                }
              }}>
                {savingServiceId === service.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {savingServiceId === service.id ? adminCopy.services.saving : adminCopy.services.save}
              </Button>
            </div>
          </DialogContent>
        </Dialog>}
        {(multiLocationConfig?.enabled ? canManageCatalogLocation : canManageCatalogGlobal && canManageCatalogLocation) && <ConfirmAction
          title={multiLocationConfig?.enabled
            ? formatBusinessCopy(adminCopy.services.removeFromLocationTitle, { service: service.name })
            : formatBusinessCopy(adminCopy.services.removeTitle, { service: service.name })}
          description={multiLocationConfig?.enabled
            ? formatBusinessCopy(adminCopy.services.removeFromLocationDescription, {
                location: activeLocation?.name || adminCopy.services.localSectionHeading.toLocaleLowerCase("pt-PT"),
              })
            : adminCopy.services.removeDescription}
          confirmLabel={multiLocationConfig?.enabled ? adminCopy.services.removeFromLocationConfirm : adminCopy.services.removeConfirm}
          confirmClassName="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          onConfirm={async () => {
            try {
              await apiRequest("DELETE", `/api/services/${service.id}`);
              queryClient.invalidateQueries({ queryKey: ["/api/services"] });
              queryClient.invalidateQueries({ queryKey: ["/api/service-categories"] });
              refreshBookableLocationsCache();
              queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
              toast({ title: adminCopy.common.successTitle, description: multiLocationConfig?.enabled ? adminCopy.services.removedFromLocation : adminCopy.services.removeSuccess });
            } catch {
              toast({ title: adminCopy.common.errorTitle, description: adminCopy.services.removeError, variant: "destructive" });
            }
          }}
        >
          <Button variant="ghost" size="sm" className="min-h-10 text-red-400 hover:text-red-300 md:min-h-8">
            {multiLocationConfig?.enabled ? adminCopy.services.removeFromLocationShort : adminCopy.services.removeConfirm}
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
                title: adminCopy.common.successTitle,
                description: isServiceActiveHere
                  ? (multiLocationConfig?.enabled ? adminCopy.services.hiddenAtLocation : adminCopy.services.hidden)
                  : (multiLocationConfig?.enabled ? adminCopy.services.activeAtLocation : adminCopy.services.visible),
              });
            } catch (err: any) {
              toast({
                title: adminCopy.common.errorTitle,
                description: err.message || adminCopy.services.visibilityError,
                variant: "destructive",
              });
            }
          }}
        >
          {organizeBeautyNavigation ? (isServiceActiveHere ? "Ocultar" : "Mostrar") : isServiceActiveHere
            ? (multiLocationConfig?.enabled ? adminCopy.services.activeAtLocationStatus : adminCopy.common.visible)
            : (multiLocationConfig?.enabled ? adminCopy.services.inactiveAtLocationStatus : adminCopy.common.hidden)}
        </Button>}
      </div>
    );
  }

  const adminAreaLabels: Record<string, string> = {
    dashboard: "Agenda", appointments: "Marcações", "appointment-requests": "Pedidos",
    "salon-management": "Gestão do salão",
    "promote-availability": "Divulgar vagas",
    barbers: adminCopy.team.tabLabel, services: adminCopy.services.tabLabel,
    extras: adminCopy.extras.tabLabel, "internal-costs": adminCopy.internalCosts.tabLabel,
    blacklist: "Bloqueados", reports: adminCopy.reports.tabLabel, settings: adminCopy.schedules.tabLabel,
    locations: multiLocationConfig?.enabled ? "Localizações" : "Estabelecimento",
    users: "Utilizadores", features: "Funcionalidades",
  };

  const activeTabIsDaily = ["dashboard", "appointments", "appointment-requests"].includes(visibleAdminTab);
  const hasSecondaryAdminAreas = canPromoteAvailability || (organizeBeautyNavigation && canUseOwnOrTeamFinance) || canOpenTeamManagement || canOpenCatalogManagement || canManageExtras || canManageExpenses
    || canBlockCustomers || canUseOwnOrTeamReports || canManageShopHours
    || (canManageLocations && (multiLocationConfig?.enabled || canManageSingleBeautyLocation))
    || (usesCanonicalAuth && canManageUsers) || (canManageBeautyV2Features && !!notificationLocationId);

  const renderBusinessOverview = () => (
    <>
      <div ref={businessDashboardRef} className="scroll-mt-24 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="text-xl font-bold text-white">{adminCopy.dashboard.sectionTitle}</h2>
          <p className="text-sm text-gray-400">
            {adminCopy.dashboard.sectionDescription}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select value={dashboardDays} onValueChange={handleDashboardDaysChange}>
            <SelectTrigger aria-label={adminCopy.dashboard.periodPlaceholder} className="h-11 border-white/10 bg-card text-white sm:w-[170px]">
              <SelectValue placeholder={adminCopy.dashboard.periodPlaceholder} />
            </SelectTrigger>
            <SelectContent className="bg-card border-white/10 text-white">
              <SelectItem value="7">{adminCopy.dashboard.last7Days}</SelectItem>
              <SelectItem value="30">{adminCopy.dashboard.last30Days}</SelectItem>
              <SelectItem value="90">{adminCopy.dashboard.last90Days}</SelectItem>
            </SelectContent>
          </Select>
          {canViewTeamFinance ? (
            <Select value={dashboardBarberFilter} onValueChange={handleDashboardBarberChange}>
              <SelectTrigger aria-label={adminCopy.dashboard.professionalFilterPlaceholder} className="h-11 border-white/10 bg-card text-white sm:w-[190px]">
                <SelectValue placeholder={adminCopy.dashboard.professionalFilterPlaceholder} />
              </SelectTrigger>
              <SelectContent className="bg-card border-white/10 text-white">
                <SelectItem value="all">{adminCopy.dashboard.allProfessionals}</SelectItem>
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
  );
  return (
    <div className="admin-shell min-h-screen overflow-x-hidden bg-background text-foreground font-body p-4 md:p-8">
      <div className="container mx-auto max-w-full overflow-x-hidden">
        <div className={cn("flex flex-col lg:flex-row lg:items-center justify-between gap-6 mb-8 text-white", organizeBeautyNavigation && "max-md:mb-3 max-md:gap-3")}>
          <div className="flex-1">
            <div className={cn("flex flex-col sm:flex-row sm:items-center gap-4 mb-2", organizeBeautyNavigation && "max-md:mb-0 max-md:flex-row max-md:flex-wrap max-md:items-center max-md:gap-2")}>
              <img
                src={resolvedShopBranding.logoUrl}
                alt=""
                aria-hidden="true"
                className={cn("h-12 w-12 shrink-0 rounded-full object-contain", organizeBeautyNavigation && "max-md:h-8 max-md:w-8")}
              />
              <h1 className={cn("text-2xl md:text-3xl font-display font-bold", organizeBeautyNavigation && "max-md:flex-1 max-md:text-lg")}>Painel <span className={organizeBeautyNavigation ? "max-md:sr-only" : undefined}>Administrativo</span></h1>
              {user.consultationMode && (
                <span className="rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary" data-testid="consultation-mode-badge">
                  Modo de consulta
                </span>
              )}
              <div className={cn("flex items-center gap-2", organizeBeautyNavigation && "max-md:gap-1")}>
                {canManageAppointmentRequests && notificationLocationId && (
                  <AdminRequestNotificationBell
                    locationId={notificationLocationId}
                    timeZone={activeLocation?.timezone || "Europe/Lisbon"}
                    feed={requestNotificationFeed}
                    loading={isLoadingRequestNotifications}
                    onOpenRequest={openRequestFromNotification}
                  />
                )}
                <Link href="/"><Button variant="outline" size="sm" className="text-primary border-primary/20 hover:bg-primary/10 h-8">Ver site</Button></Link>
                <Button variant="ghost" size="sm" onClick={handleLogout} className="h-10 min-w-10 shrink-0 text-muted-foreground hover:text-foreground px-2 sm:px-3"><LogOut className={cn("w-4 h-4 mr-2", organizeBeautyNavigation && "max-md:mr-0")} /> <span className={organizeBeautyNavigation ? "max-md:sr-only" : undefined}>Sair</span></Button>
              </div>
            </div>
            <p className={cn("text-gray-400 text-sm", organizeBeautyNavigation && "max-md:hidden")}>{user.consultationMode
              ? "Consulte a agenda, as marcações, a equipa e os serviços."
              : "Faça a gestão das marcações, da equipa e dos serviços."}</p>
            <AdminRuntimeStatus />
          </div>
          {multiLocationConfig?.enabled && availableLocations.length > 0 && (
            <div className="w-full lg:w-80">
              <Label htmlFor="managed-location" className="mb-2 block text-xs font-semibold uppercase tracking-widest text-gray-500">{adminCopy.locations.managedLabel}</Label>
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
                          {agendaCopy.historyNotesHelp}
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
                      placeholder={agendaCopy.historyNotesPlaceholder}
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
                            <span className="min-w-0 break-words">{extra.nameSnapshot}{(extra.quantity ?? 1) > 1 ? ` × ${extra.quantity}` : ""}</span>
                            <span className="shrink-0">{formatCents(extra.amountCentsSnapshot * (extra.quantity ?? 1))}</span>
                          </div>
                        ))}
                        <div className="flex items-center justify-between gap-4 border-t border-white/10 pt-2 font-semibold text-white">
                          <span>Total</span>
                          <span className="shrink-0 text-primary">{formatCents(appointment.totalPrice)}</span>
                        </div>
                      </div>
                      <NotificationOperations appointmentId={appointment.id} locationId={historyAppointment?.locationId ?? activeLocationId ?? undefined} canEdit={false} historyOnly />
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
                  {formatBusinessCopy(adminCopy.team.removeConflict, { count: futureRemovalAppointments.length })}
                </p>
              </div>

              <div className="space-y-2">
                <Label>Atribuir todas as compatíveis a</Label>
                <Select onValueChange={handleBulkReassignmentChange}>
                  <SelectTrigger className="bg-background border-white/10">
                    <SelectValue placeholder={adminCopy.team.chooseReplacement} />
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
                  {adminCopy.team.replacementHelp}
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
                        <Label className="text-xs text-gray-400">{adminCopy.team.replacementLabel}</Label>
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
                  {formatBusinessCopy(adminCopy.team.absenceConflict, { count: absenceConflict?.appointments.length ?? 0 })}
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
                        <Label className="text-xs text-gray-400">{adminCopy.team.replacementLabel}</Label>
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
          onMove={moveFromDetails}
          appointment={selectedAppointmentDetails}
          open={!!selectedAppointmentDetails}
          onOpenChange={(open) => {
            if (!open) setSelectedAppointment(null);
          }}
          barbers={barbers}
          services={services}
          availabilityRows={allAvailabilityRows as AvailabilityRow[] | undefined}
          shopAvailabilityRows={shopAvailabilityRows as ShopAvailabilityRow[] | undefined}
          canReassign={canManageTeamAppointments}
          calendarBlocks={agendaActive ? [...(agendaBlocksQuery.data ?? []), ...(pendingReservations.data ?? [])] : []}
          availabilityFailed={isAvailabilityError || isShopAvailabilityError || isBarbersError || isServicesError
            || (agendaActive && (agendaBlocksQuery.isError || (canViewAppointmentRequests && pendingReservations.isError)))}
          bookingSlotIntervalMinutes={bookingSlotIntervalMinutes}
          toast={toast}
          getBarberName={getBarberName}
          getServiceName={getServiceName}
          getStatusLabel={getStatusLabel}
          getStatusClass={getStatusClass}
          onOpenHistory={openCustomerHistory}
          onStatusChange={handleStatusChange}
          onComplete={handleCompleteAppointment}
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
          canManageCommunicationFollowups={canManageTeamAppointments
            && canViewTeamCustomers
            && beautyV2Features?.notificationDeliveryStatus === true}
          canShareAppointmentReceipt={beautyV2Features?.enabled === true && canManageTeamAppointments
            && canViewTeamCustomers && canEditSelectedAppointment}
          canManageInternalCosts={canManageExpenses}
          canManageAppointmentTerms={canManageAppointmentTerms}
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
            if (!open && blockSubmissionRef.current) return;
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
                availabilityWindows: [],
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
          canManageSpecialTerms={canManageAppointmentTerms}
          onSubmit={notify => handleBlockTime({ notify })}
          isSubmitting={isSubmittingBlock}
          locationLogoUrl={blockLocation?.logoUrl}
          locations={activeBookingLocations}
          showLocationSelector={showManualBookingLocationSelector}
          onLocationChange={handleManualBookingLocationChange}
          isLoadingLocationData={isLoadingManualBookingLocationData}
          hasLocationDataError={hasManualBookingLocationDataError}
        />

        <Tabs data-admin-areas="" value={visibleAdminTab} activationMode={useCompactAdminNavigation || compatibilityDraft.dirty || compatibilityDraft.saving ? "manual" : "automatic"} onValueChange={(value) => {
          if (value !== visibleAdminTab && !canLeaveServices()) return;
          if (useCompactAdminNavigation && adminMenuButton.current && adminMenuButton.current.getBoundingClientRect().top <= 8) {
            adminMenuButton.current.closest("[data-admin-areas]")?.scrollIntoView({ block: "start" });
          }
          if (adminMenuOpen && useCompactAdminNavigation
            && document.activeElement?.closest("[data-admin-secondary-navigation]")) {
            adminMenuButton.current?.focus();
          }
          setActiveTab(value);
          setAdminMenuOpen(false);
        }} className={organizeBeautyNavigation ? "space-y-4 max-md:space-y-3" : "space-y-6"}>
          <div className={cn("w-full max-w-full overflow-hidden rounded-xl", organizeBeautyNavigation && "max-md:sticky max-md:top-0 max-md:z-30 max-md:bg-background max-md:py-1", !organizeBeautyNavigation && "sticky top-2 z-30 md:static")}
            onKeyDown={(event) => {
              if (event.key === "Escape" && adminMenuOpen && useCompactAdminNavigation) {
                event.preventDefault();
                event.stopPropagation();
                setAdminMenuOpen(false);
                adminMenuButton.current?.focus();
              }
            }}
          >
          {organizeBeautyNavigation && hasSecondaryAdminAreas && <div className="mb-1.5 flex min-h-9 items-center justify-between gap-2 md:hidden">
            {!activeTabIsDaily && <span className="min-w-0 text-sm font-semibold text-primary [overflow-wrap:anywhere]" aria-current="page">{adminAreaLabels[visibleAdminTab]}</span>}
            <Button ref={adminMenuButton} type="button" aria-label="Menu" aria-description={availableAdminTabs.length + " áreas disponíveis"} variant="outline" size="sm" className="ml-auto h-10 shrink-0 gap-1.5"
              aria-expanded={adminMenuOpen} aria-controls="admin-area-navigation" onClick={() => setAdminMenuOpen(!adminMenuOpen)}
            ><Menu className="h-4 w-4" aria-hidden="true" /> {adminMenuOpen ? "Menu · fechar" : `Menu · ${availableAdminTabs.length} áreas`}</Button>
          </div>}
          <TabsList id="admin-area-navigation" aria-label="Áreas da administração"
            onClick={(event) => {
              if (adminMenuOpen && useCompactAdminNavigation && event.target instanceof Element
                && event.target.closest('[role="tab"][aria-selected="true"]')) {
                setAdminMenuOpen(false);
                adminMenuButton.current?.focus();
              }
            }} className={cn("w-full justify-start rounded-xl border border-white/10 bg-card/95 p-1",
            organizeBeautyNavigation ? "grid h-auto items-start gap-1.5 p-2 text-left max-md:max-h-[65dvh] max-md:overflow-y-auto max-md:overscroll-contain lg:grid-cols-[auto_minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-x-3"
              : "admin-tabs-horizontal-scroll scrollbar-none shadow-lg shadow-black/20 backdrop-blur supports-[backdrop-filter]:bg-card/85 md:shadow-none")}>
            <AdminTabGroup title="Operação diária" grouped={organizeBeautyNavigation} className={adminMenuOpen ? undefined : "max-md:border-0 max-md:pb-0 max-md:[&>.admin-tab-group-label]:hidden max-md:[&_[role=tab]]:text-xs"}>
            {canViewTeamAgenda && <TabsTrigger value="dashboard" className={adminTabTriggerClass}><CalendarIcon className="w-4 h-4" /> {adminAreaLabels.dashboard}</TabsTrigger>}
            {canViewTeamAgenda && <TabsTrigger value="appointments" className={adminTabTriggerClass}><Clock className="w-4 h-4" /> {adminAreaLabels.appointments}</TabsTrigger>}
            {canViewAppointmentRequests && <TabsTrigger value="appointment-requests" className={adminTabTriggerClass}>
              <Inbox className="w-4 h-4" /> {adminAreaLabels["appointment-requests"]}
              {(requestNotificationFeed?.pendingDecisionCount ?? 0) > 0 && (
                <span
                  className="ml-1 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-bold text-primary"
                  aria-label={`${requestNotificationFeed!.pendingDecisionCount} pedidos por analisar`}
                  data-testid="pending-request-count"
                >
                  {requestNotificationFeed!.pendingDecisionCount > 99 ? "99+" : requestNotificationFeed!.pendingDecisionCount}
                </span>
              )}
            </TabsTrigger>}
            </AdminTabGroup>
            <AdminTabGroup title="Gestão" grouped={organizeBeautyNavigation} className={adminMenuOpen ? undefined : "hidden md:block"} secondary>
            {organizeBeautyNavigation && canUseOwnOrTeamFinance && <TabsTrigger value="salon-management" className={adminTabTriggerClass}><TrendingUp className="w-4 h-4" /> {adminAreaLabels["salon-management"]}</TabsTrigger>}
            {canPromoteAvailability && <TabsTrigger value="promote-availability" className={adminTabTriggerClass}><Megaphone className="w-4 h-4" /> Divulgar vagas</TabsTrigger>}
            {canOpenTeamManagement && <TabsTrigger value="barbers" className={adminTabTriggerClass}><Users className="w-4 h-4" /> {adminAreaLabels.barbers}</TabsTrigger>}
            {canOpenCatalogManagement && <TabsTrigger value="services" className={adminTabTriggerClass}><ServiceIcon className="w-4 h-4" /> {adminAreaLabels.services}</TabsTrigger>}
            {canManageExtras && <TabsTrigger value="extras" className={adminTabTriggerClass}><Sparkles className="w-4 h-4" /> {adminAreaLabels.extras}</TabsTrigger>}
            {canManageExpenses && <TabsTrigger value="internal-costs" className={adminTabTriggerClass}><Boxes className="w-4 h-4" /> {adminAreaLabels["internal-costs"]}</TabsTrigger>}
            {organizeBeautyNavigation && canBlockCustomers && <TabsTrigger value="blacklist" className={adminTabTriggerClass}><User className="w-4 h-4 text-red-400" /> {adminAreaLabels.blacklist}</TabsTrigger>}
            {organizeBeautyNavigation && canUseOwnOrTeamReports && (
              <TabsTrigger value="reports" className={adminTabTriggerClass}><FileDown className="w-4 h-4" /> {adminAreaLabels.reports}</TabsTrigger>
            )}
            </AdminTabGroup>
            <AdminTabGroup title="Configurações" grouped={organizeBeautyNavigation} className={adminMenuOpen ? undefined : "hidden md:block"} secondary>
            {canManageShopHours && <TabsTrigger value="settings" className={adminTabTriggerClass}><CalendarIcon className="w-4 h-4" /> {adminAreaLabels.settings}</TabsTrigger>}
            {canManageLocations && (multiLocationConfig?.enabled || canManageSingleBeautyLocation) && (
              <TabsTrigger value="locations" className={adminTabTriggerClass}>
                <MapPin className="w-4 h-4" /> {adminAreaLabels.locations}
              </TabsTrigger>
            )}
            {usesCanonicalAuth && canManageUsers && (
              <TabsTrigger value="users" className={adminTabTriggerClass}><Users className="w-4 h-4" /> {adminAreaLabels.users}</TabsTrigger>
            )}
            {canManageBeautyV2Features && notificationLocationId && (
              <TabsTrigger value="features" className={adminTabTriggerClass}><Settings2 className="w-4 h-4" /> {adminAreaLabels.features}</TabsTrigger>
            )}
            </AdminTabGroup>
            {!organizeBeautyNavigation && canBlockCustomers && <TabsTrigger value="blacklist" className={adminTabTriggerClass}><User className="w-4 h-4 text-red-400" /> {adminAreaLabels.blacklist}</TabsTrigger>}
            {!organizeBeautyNavigation && canUseOwnOrTeamReports && (
              <TabsTrigger value="reports" className={adminTabTriggerClass}><FileDown className="w-4 h-4" /> {adminAreaLabels.reports}</TabsTrigger>
            )}
          </TabsList>
          </div>

          <TabsContent value="dashboard" className="space-y-3 outline-none">
            {beautyV2Features?.notificationDeliveryStatus && canViewTeamCustomers && communicationAlerts.length > 0 && (
              <section aria-label="Comunicações a resolver" className="min-w-0 rounded-xl border border-amber-500/45 bg-card p-3">
                <details open>
                  <summary className="cursor-pointer font-semibold text-amber-200">Comunicações a resolver ({new Set(communicationAlerts.map(({ appointment }) => appointment.id)).size})</summary>
                  <ul className="mt-2 max-h-60 space-y-2 overflow-y-auto">
                    {communicationAlerts.map(({ appointment, failure }) => <li key={failure.eventId} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2" data-testid={`communication-alert-${appointment.id}`}>
                      <div className="min-w-0 break-words text-sm">
                        <p className="font-medium">{appointment.customerName}</p>
                                                <p className="text-xs text-muted-foreground">{notificationLabels[failure.eventType]} · {format(parseISO(appointment.startTime), "dd/MM/yyyy HH:mm")}</p>
                        <p className="text-xs">{failure.smsReconciliationOverdue && ["pending", "accepted", "sent", "unknown"].includes(failure.smsStatus ?? "")
                          ? "SMS sem confirmação de entrega" : failure.emailReconciliationOverdue && ["sent", "unknown", "delayed", "sending"].includes(failure.emailStatus)
                          ? "Email sem confirmação de entrega" : failure.whatsappStatus === "unconfirmed"
                          ? "WhatsApp sem confirmação de entrega" : failure.whatsappStatus === "skipped" && failure.smsStatus !== "failed" && ["skipped", "not_needed"].includes(failure.emailStatus)
                          ? "Canais automáticos indisponíveis. Verificar com a cliente." : "Comunicação por resolver. Verificar com a cliente."}</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => setSelectedAppointment(appointment)}>Ver comunicação</Button>
                    </li>)}
                  </ul>
                </details>
              </section>
            )}
            <TodayOverviewPanel
              summary={todaySummary}
              getBarberName={getBarberName}
              getServiceName={getAppointmentServiceName}
              showFinancialSummary={canViewTeamFinance && !organizeBeautyNavigation}
            />

            <div className="grid items-start gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,21rem),1fr))] empty:hidden">
              {activeLocation?.id && <AgendaBlocksManager
                key={"blocks-" + activeLocation.id}
                locationId={activeLocation.id}
                timeZone={activeLocation.timezone || "Europe/Lisbon"}
                professionals={activeBarbers}
                canCloseShop={canManageShopHours}
                canBlockTeam={canBlockTime}
                ownProfessionalId={canBlockOwnTime && operationalProfessionalId ? operationalProfessionalId : undefined}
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
            <WeeklyAgenda
              weekStartDate={agendaWeekStart}
              onPreviousWeek={() => setAgendaWeekStart((week) => addDays(week, -7))}
              onNextWeek={() => setAgendaWeekStart((week) => addDays(week, 7))}
              onToday={() => setAgendaWeekStart(startOfWeek(startOfToday(), { weekStartsOn: 1 }))}
              calendarBlocks={[...(agendaBlocksQuery.data ?? []), ...(pendingReservations.data ?? []).filter(period=>Date.parse(period.expiresAt)>Date.now()).map(period=>({...period,reason:"Pendente de aprovação"}))]}
              appointments={filteredAgendaAppointmentList}
              barbers={weeklyAgendaBarberOptions}
              services={services}
              isLoading={isLoadingAgenda}
              selectedBarberFilter={selectedBarberFilter}
              selectedStatusFilter={selectedAgendaStatusFilter}
              canFilterBarbers={canViewTeamAgenda}
              canManageSchedule={canMoveAppointments}
              canCreateManualAppointment={canCreateManualAppointment}
              canBlockTime={canBlockTime || canBlockOwnTime || canManageShopHours}
              onBarberFilterChange={setSelectedBarberFilter}
              onStatusFilterChange={setSelectedAgendaStatusFilter}
              onException={openAgendaExceptionDialog}
              onManualBooking={openManualBookingDialog}
              renderSeparatedManualBooking={canManageTeamAppointments && canCreateManualAppointment
                && beautyV2Features?.multiServiceAppointments && activeLocationId
                ? (day) => <>
                  <ManualSeparatedAppointmentDialog locationId={activeLocationId}
                    timeZone={activeLocation?.timezone || "Europe/Lisbon"} day={day}
                    services={services ?? []} professionals={weeklyAgendaBarberOptions ?? []} />
                  {beautyV2Features?.parallelServiceScheduling && <ManualSeparatedAppointmentDialog partial locationId={activeLocationId}
                    timeZone={activeLocation?.timezone || "Europe/Lisbon"} day={day}
                    services={services ?? []} professionals={weeklyAgendaBarberOptions ?? []} />}
                </>
                : undefined}
              onCreateAtSlot={openManualBookingAtSlot}
              canReassign={canManageTeamAppointments}
              moveCalendar={{
                locationId: activeLocation?.id, zone: activeLocation?.timezone || "Europe/Lisbon",
                appointments: agendaAppointmentList, team: activeBarbers,
                working: allAvailabilityRows, shop: shopAvailabilityRows,
                blocksReady: !!agendaBlocksQuery.data && !agendaBlocksQuery.isError,
                features: beautyV2Features,
                includeHidden: !pendingReservations.data || pendingReservations.isError,
              }}
              slotInterval={bookingSlotIntervalMinutes}
              ownBarberId={operationalProfessionalId ?? undefined}
              onMoveAppointment={handleMoveAppointment}
              onSelectAppointment={(appointment) => {
                const complete = agendaAppointmentList.find((row) => row.id === appointment.id) ?? appointment;
                setSelectedAppointment({ ...complete, multiServiceSegmentPosition: appointment.multiServiceSegmentPosition });
              }}
              getStatusLabel={getStatusLabel}
            />

            {canViewAudit && (
              <AuditLogPanel logs={auditLogs} isLoading={isLoadingAuditLogs || (isLoadingAgenda && !auditLogs)} copy={adminCopy.audit} />
            )}

            {!organizeBeautyNavigation && canUseOwnOrTeamFinance && renderBusinessOverview()}
          </TabsContent>

          {organizeBeautyNavigation && canUseOwnOrTeamFinance && (
            <TabsContent value="salon-management" className="space-y-6 outline-none">
              {canViewTeamFinance && (
                <Card className="border-white/10 bg-card text-white">
                  <CardContent className="p-4">
                    <p className="text-sm text-gray-400">{adminCopy.dashboard.projectedRevenue} · {adminCopy.dashboard.today}</p>
                    <p className="mt-1 text-xl font-bold text-primary">{formatCents(todaySummary.projectedRevenueCents)}</p>
                  </CardContent>
                </Card>
              )}
              {renderBusinessOverview()}
            </TabsContent>
          )}

          <TabsContent value="appointments" className="space-y-6 outline-none">
            <AppointmentsTab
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
              consultationMode={user.consultationMode}
              onOpenManualBooking={() => openManualBookingDialog()}
              onSelectAppointment={(appointment) => setSelectedAppointment(appointment)}
              getBarberName={getBarberName}
              getServiceName={getServiceName}
              getStatusLabel={getStatusLabel}
              getStatusClass={getStatusClass}
            />
          </TabsContent>

          {canViewAppointmentRequests && activeLocation && (
            <TabsContent value="appointment-requests" className="space-y-6 outline-none">
              <AppointmentRequestsManager
                locationId={activeLocation.id}
                timeZone={activeLocation.timezone || "Europe/Lisbon"}
                openRequestId={notificationRequestId}
                onOpenRequestHandled={() => setNotificationRequestId(null)}
                canManageNotificationSettings={canManageRequestNotificationSettings}
                readOnly={!canManageAppointmentRequests}
              />
            </TabsContent>
          )}

          {canPromoteAvailability && <TabsContent value="promote-availability" className="outline-none">
            <Suspense fallback={<div role="status" className="p-6 text-sm text-muted-foreground">A carregar divulgação de vagas…</div>}><AvailabilityPromotionTab key={activeLocation?.id ?? "no-location"} location={activeLocation} barbers={barbers} services={services} availabilityRows={allAvailabilityRows} shopAvailabilityRows={shopAvailabilityRows as ShopAvailabilityRow[] | undefined} hasAvailabilityInputError={isBarbersError || isServicesError} bookingSlotIntervalMinutes={multiLocationConfig?.bookingSlotIntervalMinutes} requestBooking={Boolean(beautyV2Features?.appointmentRequests || beautyV2Features?.appointmentRequestsAvailable)} /></Suspense>
          </TabsContent>}
          <TabsContent value="barbers" className="outline-none">
            <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-xl font-bold text-white">{adminCopy.team.heading}</h2>
                <p className="text-sm text-gray-400">
                  {adminCopy.team.description}
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                {archivedBarbers.length > 0 ? (
                  <Button
                    variant="outline"
                    className="border-white/10 text-sm"
                    onClick={() => setShowArchivedBarbers((current) => !current)}
                  >
                    {showArchivedBarbers
                      ? adminCopy.team.hideArchived
                      : formatBusinessCopy(adminCopy.team.showArchived, { count: archivedBarbers.length })}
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
                    <Plus className="w-4 h-4" /> {adminCopy.team.add}
                  </Button>
                </DialogTrigger>
                <DialogContent className="bg-card border-white/10 text-white w-[95vw] max-h-[90vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>{adminCopy.team.addMemberTitle}</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4 pt-4">
                    <div>
                      <Label htmlFor="create-barber-name">{adminCopy.team.nameRequiredLabel}</Label>
                      <Input id="create-barber-name"
                        value={barberFormData.name} 
                        onChange={e => setBarberFormData({...barberFormData, name: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                        required
                      />
                    </div>
                    <div>
                      <Label htmlFor="create-barber-specialty">{adminCopy.team.specialtyRequiredLabel}</Label>
                      <Input id="create-barber-specialty"
                        value={barberFormData.specialty} 
                        onChange={e => setBarberFormData({...barberFormData, specialty: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                        required
                      />
                    </div>
                    <div>
                      <Label htmlFor="create-barber-email">{adminCopy.team.emailLoginLabel}</Label>
                      <Input id="create-barber-email"
                        type="email"
                        value={barberFormData.email} 
                        onChange={e => setBarberFormData({...barberFormData, email: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                      />
                    </div>
                    <div>
                      <Label>{adminCopy.team.bioLabel}</Label>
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
                      fallbackSrc={getProfessionalAvatar({ name: barberFormData.name, avatar: null }, resolvedShopBranding)}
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
                      {adminCopy.team.create}
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {activeBarbers.map(barber => {
                const canManageProfessionalVisibility = multiLocationConfig?.enabled ? canAssignTeamLocation : canManageTeamGlobal;
                const removeProfessionalAction = <>
                  {canManageProfessionalVisibility && <ConfirmAction
                    title={formatBusinessCopy(adminCopy.team.removeTitle, { name: barber.name })}
                    description={adminCopy.team.removeDescription}
                    confirmLabel={adminCopy.team.removeConfirm}
                    confirmClassName="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    onConfirm={async () => {
                      try {
                        await openBarberRemovalFlow(barber);
                      } catch (err: any) {
                        toast({ title: adminCopy.common.errorTitle, description: err.message || adminCopy.team.removeError, variant: "destructive" });
                      }
                    }}
                  >
                    <Button
                      variant={organizeBeautyNavigation ? "ghost" : "destructive"}
                      size={organizeBeautyNavigation ? "sm" : "icon"}
                      className={organizeBeautyNavigation ? "min-h-10 text-red-400 md:min-h-8" : "absolute top-2 right-2 h-8 w-8"}
                      aria-label={formatBusinessCopy(adminCopy.team.removeAria, { name: barber.name })}
                    >
                      {organizeBeautyNavigation ? "Remover" : <XCircle className="w-4 h-4" />}
                    </Button>
                  </ConfirmAction>}
                </>;
                const secondaryProfessionalActions = <>
                  {!usesCanonicalAuth && canManageUsers && <ConfirmAction
                    title={formatBusinessCopy(inviteCopy.adminConfirmTitle, { name: barber.name })}
                    description={inviteCopy.adminConfirmDescription}
                    confirmLabel={inviteCopy.adminConfirmAction}
                    confirmClassName="bg-primary text-primary-foreground hover:bg-primary/90"
                    onConfirm={async () => { await handleCreateBarberInvite(barber); }}
                  >
                    <Button
                      variant="outline"
                      size="sm"
                      className={cn("h-8", organizeBeautyNavigation ? "text-xs" : "flex-1 text-[10px] border-red-500/20 text-red-400 hover:bg-red-500/10")}
                      disabled={invitingBarberId === barber.id}
                      aria-label={formatBusinessCopy(inviteCopy.adminTriggerAria, { name: barber.name })}
                    >
                      {invitingBarberId === barber.id
                        ? <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                        : <Copy className="mr-1 h-3 w-3" aria-hidden="true" />}
                      {invitingBarberId === barber.id ? "A criar..." : inviteCopy.adminTrigger}
                    </Button>
                  </ConfirmAction>}
                  {canManageProfessionalVisibility && <Button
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
                          title: adminCopy.common.successTitle,
                          description: barber.isVisible ? adminCopy.team.hidden : adminCopy.team.visible,
                        });
                      } catch (err: any) {
                        toast({
                          title: adminCopy.common.errorTitle,
                          description: err.message || adminCopy.team.visibilityError,
                          variant: "destructive",
                        });
                      }
                    }}
                  >
                    {barber.isVisible ? adminCopy.common.visible : adminCopy.common.hidden}
                  </Button>}
                </>;
                return <Card
                  key={barber.id}
                  data-testid="team-barber-card"
                  data-barber-id={barber.id}
                  className={cn("bg-card border-white/10 overflow-hidden text-white", organizeBeautyNavigation && "relative")}
                >
                  <div className={organizeBeautyNavigation ? "contents" : "aspect-square bg-muted relative"}>
                    <img src={getProfessionalAvatar(barber, resolvedShopBranding)} alt=""
                      className={organizeBeautyNavigation ? "absolute left-4 top-4 h-14 w-14 rounded-lg bg-muted object-cover" : "w-full h-full object-cover"} />
                    {!organizeBeautyNavigation && removeProfessionalAction}
                  </div>
                  <CardContent className="p-4">
                    <div className={cn(organizeBeautyNavigation && "mb-3 min-h-14 pl-[4.25rem] [overflow-wrap:anywhere]")}>
                      <div className="mb-1 flex items-center gap-2">
                        <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: normalizeBarberColor(barber.color) }} />
                        <h3 className="min-w-0 font-bold leading-tight md:text-lg">{barber.name}</h3>
                      </div>
                      <p className="text-sm text-primary mb-2">{barber.specialty}</p>
                    </div>
                    {multiLocationConfig?.enabled && (barber.locationCount ?? 0) > 1 && (
                      <p className="mb-3 text-xs text-gray-400">{adminCopy.team.sharedAcrossLocations}</p>
                    )}
                    <p className="mb-3 line-clamp-2 text-xs text-gray-400">
                      {formatBarberServicesSummary(barber, services, adminCopy.team)}
                    </p>
                    {canSeeCompensation && <p className="mb-3 rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-xs text-gray-400">
                      {getCompensationSummary(barber, adminCopy.compensation)}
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
                    {activeLocation
                      && ((canViewTeamHours && !canManageTeamHours && !canManageOwnHours) || (multiLocationConfig?.enabled
                        && (canManageTeamHours || (canManageOwnHours && operationalProfessionalId === barber.id)))) && (
                      <BarberLocationScheduleDialog
                        key={`${activeLocation.id}:${barber.id}`}
                        barber={barber}
                        location={activeLocation}
                        readOnly={!(canManageTeamHours || (canManageOwnHours && operationalProfessionalId === barber.id))}
                      />
                    )}
                    <div className="flex flex-wrap gap-2">
                      {canManageTeamGlobal && beautyV2Features?.teamProfiles === true && (
                        <TeamProfileManager professionalId={barber.id} professionalName={barber.name} />
                      )}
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
                          <Button variant="outline" size="sm" className="flex-1 min-h-10 text-sm md:min-h-8 md:text-xs">{adminCopy.common.edit}</Button>
                        </DialogTrigger>
                        <DialogContent className="bg-card border-white/10 text-white w-[95vw] max-h-[90vh] overflow-y-auto transition-none">
                          <DialogHeader><DialogTitle>{adminCopy.team.edit}</DialogTitle></DialogHeader>
                          <div className="space-y-4 pt-4" data-edit-barber-form>
                            {canManageTeamGlobal && <div><Label>{adminCopy.team.nameLabel}</Label><Input defaultValue={barber.name} id={`edit-barber-name-${barber.id}`} className="bg-background border-white/10" /></div>}
                            {canManageTeamGlobal && <div><Label>{adminCopy.team.specialtyLabel}</Label><Input defaultValue={barber.specialty} id={`edit-barber-spec-${barber.id}`} className="bg-background border-white/10" /></div>}
                            {canManageTeamGlobal && <div className="space-y-2">
                              <Label htmlFor={`edit-barber-bio-${barber.id}`}>{adminCopy.team.bioLabel}</Label>
                              <Textarea
                                defaultValue={barber.bio || ""}
                                id={`edit-barber-bio-${barber.id}`}
                                className="min-h-24 bg-background border-white/10"
                                maxLength={1000}
                              />
                              <p className="text-xs leading-relaxed text-gray-400">
                                {adminCopy.team.publicPresentationHelp}
                              </p>
                            </div>}
                            {canManageTeamGlobal && canManageUsers && <div className="space-y-2">
                              <Label htmlFor={`edit-barber-email-${barber.id}`}>{adminCopy.team.emailAccessLabel}</Label>
                              <Input
                                type="email"
                                defaultValue={barber.email || ""}
                                id={`edit-barber-email-${barber.id}`}
                                className="bg-background border-white/10"
                                autoComplete="off"
                              />
                              <p className="text-xs leading-relaxed text-gray-400">
                                {adminCopy.team.emailChangeHelp}
                              </p>
                            </div>}
                            {canManageTeamGlobal && <div className="space-y-2">
                              <Label>{adminCopy.team.agendaColorLabel}</Label>
                              <Input type="color" defaultValue={normalizeBarberColor(barber.color)} id={`edit-barber-color-${barber.id}`} className="h-10 w-20 bg-background border-white/10 p-1" />
                            </div>}
                            {canManageTeamGlobal && <BarberPhotoPicker
                              inputId={`edit-barber-photo-${barber.id}`}
                              value={getEditedBarberAvatar(barberAvatarDrafts, barber)}
                              fallbackSrc={getProfessionalAvatar({ ...barber, avatar: null }, resolvedShopBranding)}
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
                                    title: adminCopy.common.successTitle,
                                    description: updatedBarber.accessReset
                                      ? adminCopy.team.updateEmailChanged
                                      : adminCopy.team.updateSuccess,
                                  });
                                } catch (err: any) {
                                  toast({
                                    title: adminCopy.common.errorTitle,
                                    description: err.message || adminCopy.team.updateError,
                                    variant: "destructive",
                                  });
                                } finally {
                                  savingBarberIdRef.current = null;
                                  setSavingBarberId(null);
                                }
                              }}
                            >
                              {savingBarberId === barber.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                              {savingBarberId === barber.id ? adminCopy.common.saving : adminCopy.common.save}
                            </Button>
                          </div>
                        </DialogContent>
                      </Dialog>}
                      {!organizeBeautyNavigation && secondaryProfessionalActions}
                    </div>
                    {organizeBeautyNavigation && (canManageProfessionalVisibility || (!usesCanonicalAuth && canManageUsers)) && (
                      <details className="mt-2 border-t border-border pt-2">
                        <summary className="cursor-pointer rounded py-2.5 text-sm font-medium text-muted-foreground md:py-1 md:text-xs">Mais ações</summary>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          {secondaryProfessionalActions}
                          {removeProfessionalAction}
                        </div>
                      </details>
                    )}
                  </CardContent>
                </Card>;
              })}
            </div>
            {activeBarbers.length === 0 && (isLoadingBarbers || isFetchingBarbers) ? (
              <div className="mt-6 flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-card p-6 text-center text-sm text-gray-400">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                {adminCopy.team.loading}
              </div>
            ) : null}
            {activeBarbers.length === 0 && isBarbersError ? (
              <div className="mt-6 rounded-lg border border-red-500/30 bg-red-500/10 p-6 text-center text-sm text-red-100">
                {adminCopy.team.loadError}
              </div>
            ) : null}
            {activeBarbers.length === 0 && !isLoadingBarbers && !isFetchingBarbers && !isBarbersError ? (
              <div className="mt-6 rounded-lg border border-white/10 bg-card p-6 text-center text-sm text-gray-400">
                {adminCopy.team.empty}
              </div>
            ) : null}
            {showArchivedBarbers && archivedBarbers.length > 0 ? (
              <div className="mt-8 space-y-3">
                <div>
                  <h3 className="text-base font-semibold text-white">{adminCopy.team.archivedHeading}</h3>
                  <p className="text-sm text-gray-400">
                    {adminCopy.team.archivedDescription}
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {archivedBarbers.map((barber) => (
                    <div key={barber.id} className="flex items-center gap-3 rounded-lg border border-white/10 bg-card p-3 text-white">
                      <img
                        src={getProfessionalAvatar(barber, resolvedShopBranding)}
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
                              title: adminCopy.common.errorTitle,
                              description: err.message || adminCopy.team.reactivateError,
                              variant: "destructive",
                            });
                          }
                        }}
                      >
                        {adminCopy.team.reactivateAction}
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
            <ParallelServiceCompatibilityManager
              configurationEnabled={canManageCatalogLocation && beautyV2Features?.enabled === true && beautyV2Features.multiServiceAppointments}
              locationId={activeLocation?.id ?? activeLocationId}
              services={services ?? []}
              onDraftChange={setCompatibilityDraft}
              onOpenShopHours={canManageShopHours ? () => { if (canLeaveServices()) setActiveTab("settings"); } : undefined}
            >
            <div className={cn("flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6", organizeBeautyNavigation && "max-sm:mb-3 max-sm:gap-2")}>
              <h2 className="text-xl font-bold text-white">{organizeBeautyNavigation ? "Catálogo de serviços" : adminCopy.services.heading}</h2>
              <div className={cn("flex w-full flex-col gap-2 sm:w-auto sm:flex-row", organizeBeautyNavigation && "max-sm:flex-row max-sm:flex-wrap max-sm:gap-1.5 max-sm:[&>button]:w-auto max-sm:[&>button]:px-1.5 max-sm:[&>button]:text-xs")}>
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
                    <Plus className="w-4 h-4" /> {adminCopy.services.add}
                  </Button>
                </DialogTrigger>
                <DialogContent mobileViewportAware={organizeBeautyNavigation} className="bg-card border-white/10 text-white">
                  <DialogHeader>
                    <DialogTitle>{adminCopy.services.createTitle}</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4 pt-4">
                    <div>
                      <Label htmlFor="create-service-name">{adminCopy.services.nameRequiredLabel}</Label>
                      <Input id="create-service-name"
                        value={serviceFormData.name} 
                        onChange={e => setServiceFormData({...serviceFormData, name: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                        required
                      />
                    </div>
                    <div>
                      <Label htmlFor="create-service-description">{adminCopy.services.descriptionLabel}</Label>
                      <Input id="create-service-description"
                        value={serviceFormData.description} 
                        onChange={e => setServiceFormData({...serviceFormData, description: e.target.value})} 
                        className="bg-background border-white/10 text-white" 
                      />
                    </div>
                    <div>
                      <Label>{adminCopy.services.agendaLabel}</Label>
                      <Input
                        value={serviceFormData.agendaLabel}
                        onChange={e => setServiceFormData({...serviceFormData, agendaLabel: e.target.value})}
                        className="bg-background border-white/10 text-white"
                        maxLength={40}
                      />
                    </div>
                    <div>
                      <Label htmlFor="create-service-price">{adminCopy.services.priceRequiredLabel}</Label>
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
                      <Label>{adminCopy.services.durationRequiredLabel}</Label>
                      <Input 
                        type="number" 
                        value={serviceFormData.duration} 
                        onChange={e => setServiceFormData({...serviceFormData, duration: Number(e.target.value)})} 
                        className="bg-background border-white/10 text-white" 
                        required
                      />
                    </div>
                    {businessConfig.features.preparationBuffers && (
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <Label>{adminCopy.services.bufferBeforeLabel}</Label>
                          <Input
                            type="number"
                            min={0}
                            max={720}
                            value={serviceFormData.bufferBeforeMinutes}
                            onChange={e => setServiceFormData({ ...serviceFormData, bufferBeforeMinutes: Number(e.target.value) })}
                            className="bg-background border-white/10 text-white"
                          />
                        </div>
                        <div>
                          <Label>{adminCopy.services.bufferAfterLabel}</Label>
                          <Input
                            type="number"
                            min={0}
                            max={720}
                            value={serviceFormData.bufferAfterMinutes}
                            onChange={e => setServiceFormData({ ...serviceFormData, bufferAfterMinutes: Number(e.target.value) })}
                            className="bg-background border-white/10 text-white"
                          />
                        </div>
                        <p className="text-xs text-gray-400 sm:col-span-2">{adminCopy.services.buffersHelp}</p>
                      </div>
                    )}
                    {serviceCategories.some((category) => category.isActive) && (
                      <div>
                        <Label>{adminCopy.services.categoryLabel}</Label>
                        <Select
                          value={serviceFormData.categoryId === null ? "none" : String(serviceFormData.categoryId)}
                          onValueChange={(value) => setServiceFormData({
                            ...serviceFormData,
                            categoryId: value === "none" ? null : Number(value),
                          })}
                        >
                          <SelectTrigger className="border-white/10 bg-background text-white" aria-label={adminCopy.services.categoryLabel}>
                            <SelectValue placeholder={adminCopy.services.noCategory} />
                          </SelectTrigger>
                          <SelectContent className={serviceCategorySelectContentClassName}>
                            <SelectItem className={serviceCategorySelectItemClassName} value="none">{adminCopy.services.noCategory}</SelectItem>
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
                      {adminCopy.services.create}
                    </Button>
                  </div>
                </DialogContent>
                </Dialog>}
              </div>
            </div>
            {organizeBeautyNavigation ? (
              services && services.length > 0 && <BeautyServiceCatalogue
                key={activeLocation?.id ?? activeLocationId}
                services={services}
                categories={serviceCategories}
                hasBookableProfessional={(id) => activeBarbers.some((barber) => canBarberPerformService(barber, id))}
                professionalsLoaded={Array.isArray(barbers) && !isBarbersError}
                formatPrice={formatCents}
                renderActions={renderServiceActions}
              />
            ) : (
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
                          {assignedCategory.name}{assignedCategory.isActive ? "" : ` · ${adminCopy.services.inactiveCategorySuffix}`}
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 text-primary font-bold">{formatCents(service.price)}</span>
                  </CardHeader>
                  <CardContent>
                    <div className="mb-4 space-y-1 text-sm text-gray-400">
                      <p>{service.duration} min</p>
                      {businessConfig.features.preparationBuffers
                        && Boolean((service.bufferBeforeMinutes ?? 0) || (service.bufferAfterMinutes ?? 0)) && (
                        <p className="text-xs text-gray-500">{formatBusinessCopy(adminCopy.services.buffersSummary, {
                          before: service.bufferBeforeMinutes ?? 0,
                          after: service.bufferAfterMinutes ?? 0,
                        })}</p>
                      )}
                      <p className="text-xs text-gray-500">{formatBusinessCopy(adminCopy.services.agendaDisplayLabel, {
                        label: service.agendaLabel || adminCopy.services.automaticAgendaLabel,
                      })}</p>
                    </div>
                    {showMissingBarberWarning && (
                      <div className="mb-4 flex gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200" role="status">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{adminCopy.services.professionalAssociationHelp}</span>
                      </div>
                    )}
                    {renderServiceActions(service)}
                  </CardContent>
                </Card>
                );
              })}
            </div>
            )}
            {(!services || services.length === 0) && (isLoadingServices || isFetchingServices) ? (
              <div className="mt-6 flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-card p-6 text-center text-sm text-gray-400">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                {adminCopy.services.loading}
              </div>
            ) : null}
            {(!services || services.length === 0) && isServicesError ? (
              <div className="mt-6 rounded-lg border border-red-500/30 bg-red-500/10 p-6 text-center text-sm text-red-100">
                {adminCopy.services.loadError}
              </div>
            ) : null}
            {services && services.length === 0 && !isLoadingServices && !isFetchingServices && !isServicesError ? (
              <div className="mt-6 rounded-lg border border-white/10 bg-card p-6 text-center text-sm text-gray-400">
                {adminCopy.services.empty}
              </div>
            ) : null}
            </ParallelServiceCompatibilityManager>
          </TabsContent>

          {canManageExtras && (
            <TabsContent value="extras" className="outline-none">
              <ExtrasManager enabled={activeTab === "extras"} />
            </TabsContent>
          )}

          {canManageExpenses && (
            <TabsContent value="internal-costs" className="outline-none">
              <InternalCostsManager enabled={activeTab === "internal-costs"} />
            </TabsContent>
          )}

          <TabsContent value="settings" className="space-y-4 outline-none">
            {activeLocation && canManageShopHours && beautyV2Features?.appointmentRequests && <AppointmentRequestReservationPolicy key={activeLocation.id} locationId={activeLocation.id} />}
            <Card className="bg-card border-white/10 text-white">
              <CardHeader className="border-b border-white/10 pb-5">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-xl font-bold">
                      <CalendarIcon className="h-5 w-5 text-primary" /> {adminCopy.schedules.establishmentBaseHeading}
                    </CardTitle>
                    <p className="mt-2 max-w-2xl text-sm text-gray-400">
                      {adminCopy.schedules.establishmentDescription}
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
                      {isSavingShopAvailability ? adminCopy.schedules.saving : adminCopy.schedules.save}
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
                  <summary className="cursor-pointer py-3 text-sm font-semibold">{adminCopy.schedules.weeklySummary}</summary>
                  <div className="grid gap-2 pb-3 md:grid-cols-2 xl:grid-cols-4">
                    {weekDays.map((day) => (
                      <div key={day.id} className="flex items-center justify-between gap-3 rounded-lg bg-white/[0.03] px-3 py-2">
                        <span className="text-sm font-medium text-white">{day.short}</span>
                        <span className={cn("text-right text-xs", shopAvailabilityForm[day.id]?.isWorking ? "text-gray-300" : "text-gray-500")}>
                          {formatAvailabilitySummary(shopAvailabilityForm[day.id], adminCopy.schedules.closedStatus)}
                        </span>
                      </div>
                    ))}
                  </div>
                </details>

                {shopAvailabilityIssues.length > 0 && (
                  <div className="rounded-xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-200">
                    <div className="mb-2 flex items-center gap-2 font-bold">
                      <AlertTriangle className="h-4 w-4" /> {adminCopy.schedules.validationTitle}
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
                                {formatAvailabilitySummary(dayConfig, adminCopy.schedules.closedStatus)}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-3 md:justify-end">
                            <span className="text-sm text-gray-400">
                              {isWorking ? adminCopy.schedules.openStatus : adminCopy.schedules.closedStatus}
                            </span>
                            <Switch
                              aria-label={formatBusinessCopy(adminCopy.schedules.openDayAria, { day: day.label })}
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
                                  <Label className="text-[11px] text-gray-400">{adminCopy.schedules.opensLabel}</Label>
                                  <ScheduleField aria-label="Abre"
                                    type="time"
                                    value={period.startTime}
                                    onValueChange={(next) => updateShopPeriod(day.id, index, { startTime: next })}
                                  />
                                </div>
                                <div className="min-w-0">
                                  <Label className="text-[11px] text-gray-400">{adminCopy.schedules.closesLabel}</Label>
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
                                  aria-label={formatBusinessCopy(adminCopy.schedules.removePeriodAria, { period: index + 1, day: day.label })}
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
                              <Plus className="h-3.5 w-3.5" /> {adminCopy.schedules.addPeriod}
                            </Button>
                          </div>
                        ) : (
                          <div className="mt-4 rounded-lg border border-dashed border-white/10 px-3 py-3 text-sm text-gray-500">
                            {adminCopy.schedules.establishmentClosedDay}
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
                  {isSavingShopAvailability ? adminCopy.schedules.saving : adminCopy.schedules.save}
                </Button>
                </CardContent>
              )}
            </Card>
          </TabsContent>

          {canManageLocations && (multiLocationConfig?.enabled || canManageSingleBeautyLocation) && (
            <TabsContent value="locations" className="outline-none">
              {beautyV2Features?.googleReviews === true && notificationLocationId ? (
                <Tabs key={notificationLocationId} defaultValue="location" className="space-y-4">
                  <TabsList aria-label="Configuração do estabelecimento" className="grid h-auto w-full max-w-md grid-cols-2">
                    <TabsTrigger value="location" className="min-h-10 whitespace-normal px-1.5">Dados do estabelecimento</TabsTrigger>
                    <TabsTrigger value="reviews" className="min-h-10 whitespace-normal px-1.5">Avaliações Google</TabsTrigger>
                  </TabsList>
                  <TabsContent value="location">
                    <LocationsTab maxLocations={multiLocationConfig?.maxLocations ?? 1} mode={multiLocationConfig?.enabled ? "multiple" : "single"} />
                  </TabsContent>
                  <TabsContent value="reviews">
                    <GoogleReviewsSettings locationId={notificationLocationId} />
                  </TabsContent>
                </Tabs>
              ) : (
                <LocationsTab maxLocations={multiLocationConfig?.maxLocations ?? 1} mode={multiLocationConfig?.enabled ? "multiple" : "single"} />
              )}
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
                consultationEnabledLocationIds={beautyV2Features?.consultationRole && notificationLocationId
                  ? [notificationLocationId]
                  : []}
                professionalPresetProfile={beautyV2Features?.enabled ? "beauty-v2" : "default"}
              />
              {!canManageAccess && (
                <p className="mt-3 text-xs text-amber-200">
                  Pode gerir identidades, mas o acesso fica limitado às localizações onde tem `access.manage`.
                </p>
              )}
            </TabsContent>
          )}

          {canManageBeautyV2Features && notificationLocationId && activeLocation && (
            <TabsContent value="features" className="outline-none">
              <BeautyV2FeatureSettings
                locationId={notificationLocationId}
                locationName={activeLocation.name}
              />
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
                <CardTitle className="text-xl font-display font-bold text-primary">{adminCopy.reports.exportTitle}</CardTitle>
                <p className="text-gray-400 text-sm">
                  {canExportTeamReports
                    ? adminCopy.reports.adminExportDescription
                    : adminCopy.reports.professionalExportDescription}
                </p>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label className="text-white">{adminCopy.reports.startDate}</Label>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button aria-label={adminCopy.reports.startDate} variant="outline" className="w-full justify-start border-white/10 bg-background text-white h-11">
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
                    <Label className="text-white">{adminCopy.reports.endDate}</Label>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button aria-label={adminCopy.reports.endDate} variant="outline" className="w-full justify-start border-white/10 bg-background text-white h-11">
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
                    <Label className="text-white">{adminCopy.reports.professionalLabel}</Label>
                    <Select value={exportDates.barberId} onValueChange={(v) => setExportDates({...exportDates, barberId: v})}>
                      <SelectTrigger aria-label={adminCopy.reports.selectProfessional} className="border-white/10 bg-background text-white h-11">
                        <SelectValue placeholder={adminCopy.reports.selectProfessional} />
                      </SelectTrigger>
                      <SelectContent className="bg-card border-white/10 text-white">
                        <SelectItem value="all">{adminCopy.reports.allProfessionals}</SelectItem>
                        {(exportBarberOptions?.active || []).map((barber) => (
                          <SelectItem key={barber.id} value={String(barber.id)}>{barber.name}</SelectItem>
                        ))}
                        {(exportBarberOptions?.historical.length || 0) > 0 && (
                          <div className="px-2 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-gray-400">
                            {adminCopy.reports.historicalSection}
                          </div>
                        )}
                        {exportBarberOptions?.historical.map((barber) => (
                          <SelectItem key={barber.id} value={String(barber.id)}>
                            {barber.name} ({adminCopy.reports.historicalSuffix})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {(exportBarberOptions?.historical.length || 0) > 0 && (
                      <p className="text-xs text-gray-400">
                        {adminCopy.reports.historicalHelp}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Label className="text-white">{adminCopy.reports.professionalLabel}</Label>
                    <div className="flex h-11 items-center rounded-md border border-white/10 bg-background px-3 text-sm font-semibold text-primary">
                      {user.name}
                    </div>
                  </div>
                )}

                <Button variant="gold" className="h-12 min-h-12 w-full gap-2 text-base font-bold" onClick={handleExport} disabled={isExporting}>
                  {isExporting ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileDown className="w-5 h-5" />}
                  {adminCopy.reports.generate}
                </Button>
              </CardContent>
            </Card>

            {canManageExpenses && (
            <>
              <Card className="bg-card border-white/10 xl:col-start-1 xl:row-span-2 xl:row-start-1 xl:flex xl:h-full xl:flex-col">
                <CardHeader>
                  <CardTitle className="text-xl font-display font-bold text-primary">{adminCopy.reports.expensesTitle}</CardTitle>
                  <p className="text-gray-400 text-sm">{adminCopy.reports.expensesDescription}</p>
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
                        placeholder={adminCopy.reports.expenseDescriptionPlaceholder}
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
                          {adminCopy.reports.expenseRecurrenceHelp}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label className="text-white">Notas</Label>
                      <Textarea
                        value={expenseForm.notes}
                        onChange={(event) => setExpenseForm({...expenseForm, notes: event.target.value})}
                        className="min-h-[76px] border-white/10 bg-background text-white"
                        placeholder={adminCopy.reports.expenseNotesPlaceholder}
                      />
                    </div>

                    <Button type="submit" variant="gold" className="mt-0 h-12 min-h-12 w-full gap-2 text-base font-bold xl:mt-auto" disabled={isSavingExpense}>
                      {isSavingExpense ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />}
                      {adminCopy.reports.registerExpense}
                    </Button>
                  </form>
                </CardContent>
              </Card>

              <Card className="bg-card border-white/10 xl:col-start-2 xl:row-start-2">
                <CardHeader>
                  <CardTitle className="text-xl font-display font-bold text-primary">{adminCopy.reports.financeSummaryTitle}</CardTitle>
                  <p className="text-gray-400 text-sm">{adminCopy.reports.financeSummaryDescription}</p>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="rounded-md border border-white/10 bg-background/70 px-4 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-xs uppercase tracking-[0.18em] text-gray-500">{adminCopy.reports.totalExpenses}</p>
                        <p data-testid="business-expenses-total" className="text-2xl font-bold text-white">{(businessExpensesTotalCents / 100).toFixed(2).replace(".", ",")} €</p>
                      </div>
                      <Euro className="h-6 w-6 text-primary" />
                    </div>
                    <p className="mt-2 text-xs text-gray-500">{adminCopy.reports.financeExcelHelp}</p>
                  </div>

                  {isLoadingExpenses ? (
                    <div className="flex items-center justify-center rounded-md border border-white/10 py-10 text-gray-400">
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      {adminCopy.reports.loadingExpenses}
                    </div>
                  ) : businessExpenses.length === 0 ? (
                    <div className="rounded-md border border-dashed border-white/10 py-10 text-center text-gray-500">
                      {adminCopy.reports.noExpenses}
                    </div>
                  ) : (
                    <div className="divide-y divide-white/10 rounded-md border border-white/10">
                      {businessExpenses.map((expense) => (
                        <div key={expense.id} data-testid={`business-expense-${expense.id}`} className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="font-semibold text-white">{expense.description}</p>
                              <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-xs text-gray-300">
                                {getBusinessExpenseCategoryLabel(expense.category, adminCopy.reports)}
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
                                aria-label={formatBusinessCopy(adminCopy.reports.removeExpenseAria, { description: expense.description })}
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
              {businessConfig.features.recurringExpenses && <RecurringExpensesManager />}
            </>
            )}
            </div>
            {businessConfig.features.recurringExpenses && (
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
