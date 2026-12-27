import { avatarSources } from "@/lib/avatar-sources";
import { revealPublicFocus } from "@/lib/public-focus";
import { ServiceDuration } from "@/components/ServiceDuration";
import { professionalBookingHref, serviceBookingHref } from "@/lib/public-booking-link";
import { normalizeSupportedPhone } from "@shared/phone-countries";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ChevronRight, Clock, ExternalLink, MapPin } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button-custom";
import { cn } from "@/lib/utils";
import { periodsForShop, dateKeyInTimeZone } from "@/lib/availability";
import { preloadAdminPage, preloadBookingPage } from "@/lib/page-preloads";
import { useBarbers, useShopAvailability } from "@/hooks/use-barbers";
import { useServices } from "@/hooks/use-services";
import { useBusinessBranding } from "@/business/use-business-branding";
import { useBusinessServiceIcon } from "@/business/use-business-service-icon";
import { useBusinessConfig } from "@/business/use-business-config";
import type { BusinessBrandingProfile } from "@shared/business/branding";
import { useLocations } from "@/hooks/use-locations";
import { setActiveLocationId, useActiveLocationId } from "@/lib/location-context";
import { resolveLocationMapLinks } from "@shared/location-maps";
import { groupServicesForDisplay } from "@/lib/service-groups";
import { getProfessionalAvatar } from "@/lib/professional-presentation";
import { useBeautyV2Features } from "@/hooks/use-beauty-v2";
import { usePublicTeamProfiles } from "@/hooks/use-team-profiles";
import { usePublicGoogleReviews } from "@/hooks/use-google-reviews";
import { resolvePublicBookingPrimaryAction } from "@shared/business/copy/appointment-request.pt";

const adminUrl = import.meta.env.VITE_ADMIN_URL || "/admin";
const shouldPreloadAdminPage = !/^https?:\/\//i.test(adminUrl);
const GoogleReviewsSection = lazy(() => import("@/components/public/GoogleReviewsSection")
  .then((module) => ({ default: module.GoogleReviewsSection })));

// Warm only the entry code. Booking queries start on navigation.
function warmBookingFlow() {
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  if (document.readyState !== "complete" || document.hidden || connection?.saveData ||
      ["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "")) return;
  void preloadBookingPage().catch(() => { /* Navigation can retry a failed preload. */ });
}

function warmWhenIdle() {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(warmBookingFlow);
  } else {
    warmBookingFlow();
  }
}

function scheduleBookingPreload() {
  let cancel: (() => void) | undefined;
  function schedule() {
    // Safari may not expose connection quality. Skip background work after a slow document response.
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (navigation && navigation.responseStart - navigation.requestStart > 800) return;
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warmBookingFlow);
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = window.requestAnimationFrame(warmBookingFlow);
      cancel = () => window.cancelAnimationFrame(id);
    }
  }
  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", schedule, { once: true });
  return () => {
    window.removeEventListener("load", schedule);
    cancel?.();
  };
}

const bookingIntent = {
  onFocus: warmWhenIdle,
  onMouseEnter: warmWhenIdle,
  onTouchStart: warmBookingFlow,
};

const navItems = [
  { id: "services", label: "Serviços" },
  { id: "team", label: "Equipa" },
  { id: "location", label: "Morada" },
];

function timeToMinutes(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function formatScheduleHour(time: string) {
  const [hours, minutes] = time.split(":");
  const hour = String(Number(hours));
  return minutes === "00" ? `${hour}h` : `${hour}h${minutes}`;
}

function getTodayOpeningStatus(
  rows: Array<{ dayOfWeek: number; startTime: string; endTime: string; isOpen: boolean }> | undefined,
  timeZone: string,
  copy: BusinessBrandingProfile["home"],
) {
  if (!rows) return { title: copy.openingUnavailableTitle, detail: copy.appointmentOnlyDetail };
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(part("weekday"));
  const asTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  const periods = periodsForShop({ dayOfWeek: weekday, dateKey: dateKeyInTimeZone(now, timeZone), shopAvailabilityRows: rows })
    .map((period) => ({ start: asTime(period.start), end: asTime(period.end) }))
    .sort((a, b) => a.start.localeCompare(b.start));

  if (periods.length === 0) {
    return {
      title: copy.closedTodayTitle,
      detail: copy.closedTodayDetail,
    };
  }

  const currentMinutes = Number(part("hour")) * 60 + Number(part("minute"));
  const activePeriod = periods.find((period) => {
    const start = timeToMinutes(period.start);
    const end = timeToMinutes(period.end);
    return currentMinutes >= start && currentMinutes < end;
  });

  if (activePeriod) {
    return {
      title: `${copy.openUntilPrefix} ${formatScheduleHour(activePeriod.end)}`,
      detail: copy.openDetail,
    };
  }

  const nextPeriod = periods.find((period) => timeToMinutes(period.start) > currentMinutes);
  if (nextPeriod) {
    return {
      title: `${currentMinutes > timeToMinutes(periods[0].end) ? copy.reopensPrefix : copy.opensPrefix} ${formatScheduleHour(nextPeriod.start)}`,
      detail: copy.appointmentOnlyDetail,
    };
  }

  return {
    title: copy.closedNowTitle,
    detail: copy.closedNowDetail,
  };
}

export default function Home() {
  useEffect(scheduleBookingPreload, []);
  const businessConfig = useBusinessConfig();
  const shopBranding = useBusinessBranding();
  const ServiceIcon = useBusinessServiceIcon();
  const homeCopy = businessConfig.branding.home;
  const instagramUrl = shopBranding.instagramUrl;
  const [activeSection, setActiveSection] = useState("");
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const [mapFrame, setMapFrame] = useState({ key: "", src: "", loaded: false });
  const {
    data: services,
    isLoading: isLoadingServices,
    isFetching: isFetchingServices,
    isError: isServicesError,
  } = useServices();
  const { data: barbers, isLoading: isLoadingBarbers } = useBarbers();
  const { data: locations } = useLocations({ purpose: "booking" });
  const activeLocationId = useActiveLocationId();
  const publicLocations = useMemo(() => {
    const available = locations?.filter((location) => location.isActive) ?? [];
    if (available.length > 0) {
      return available.map((location) => location.isDefault ? {
        ...location,
        address: location.address || shopBranding.address,
        // Legacy branding only fills records without their own address. Empty links
        // on a configured location mean automatic maps, not old environment URLs.
        mapUrl: location.mapUrl || (!location.address.trim() ? shopBranding.mapUrl : ""),
        mapEmbedUrl: location.mapEmbedUrl || (!location.address.trim() ? shopBranding.mapEmbedUrl : ""),
      } : location);
    }
    return [{
      id: 0,
      name: shopBranding.name,
      slug: "principal",
      address: shopBranding.address,
      mapUrl: shopBranding.mapUrl,
      mapEmbedUrl: shopBranding.mapEmbedUrl,
      phone: null,
      email: null,
      timezone: "Europe/Lisbon",
      isActive: true,
      isDefault: true,
      sortOrder: 0,
      createdAt: "",
      updatedAt: "",
    }];
  }, [locations]);
  const selectedLocationId = activeLocationId;
  const selectedLocation = publicLocations.find((location) => location.id === selectedLocationId)
    ?? publicLocations.find((location) => location.isDefault)
    ?? publicLocations[0];
  const { data: beautyV2Features } = useBeautyV2Features({
    enabled: businessConfig.vertical === "beauty" && selectedLocation.id > 0,
    locationId: selectedLocation.id > 0 ? selectedLocation.id : null,
  });
  const primaryBookingAction = resolvePublicBookingPrimaryAction(
    Boolean(beautyV2Features?.appointmentRequests),
    shopBranding.heroPrimaryCtaLabel,
  );
  const { data: publicTeamProfiles = [] } = usePublicTeamProfiles({
    enabled: beautyV2Features?.teamProfiles === true,
    locationId: selectedLocation.id > 0 ? selectedLocation.id : null,
  });
  const { data: googleReviewsPresentation } = usePublicGoogleReviews({
    enabled: beautyV2Features?.googleReviews === true,
    locationId: selectedLocation.id > 0 ? selectedLocation.id : null,
  });
  const publicProfilesByProfessionalId = useMemo(
    () => new Map(publicTeamProfiles.map((profile) => [profile.professionalId, profile])),
    [publicTeamProfiles],
  );
  const selectedContactPhone = normalizeSupportedPhone(selectedLocation.phone);
  const selectedContactEmail = selectedLocation.email?.trim();
  const canEmailLocation = Boolean(selectedContactEmail && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(selectedContactEmail));
  const contactLinks = (selectedContactPhone || canEmailLocation) && (
    <div className="flex min-w-0 max-w-full flex-wrap justify-center gap-x-4 gap-y-2 text-sm" aria-label="Contactos do estabelecimento">
      {selectedContactPhone && <a className="underline underline-offset-4 text-primary" href={`tel:${selectedContactPhone}`}>{selectedLocation.phone}</a>}
      {canEmailLocation && selectedContactEmail && <a className="break-all underline underline-offset-4 text-primary" href={`mailto:${encodeURIComponent(selectedContactEmail).replace("%40", "@")}`}>{selectedContactEmail}</a>}
    </div>
  );
  const selectedMapLinks = resolveLocationMapLinks(selectedLocation);
  const selectedMapKey = `${selectedLocation.id}:${selectedMapLinks.mapEmbedUrl}`;

  useEffect(() => {
    const container = mapContainerRef.current;
    const mapSrc = selectedMapLinks.mapEmbedUrl;
    setMapFrame({ key: selectedMapKey, src: "", loaded: false });
    if (!container || !mapSrc) return;

    if (!("IntersectionObserver" in window)) {
      setMapFrame({ key: selectedMapKey, src: mapSrc, loaded: false });
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setMapFrame({ key: selectedMapKey, src: mapSrc, loaded: false });
      observer.disconnect();
    }, { rootMargin: "400px 0px" });

    observer.observe(container);
    return () => observer.disconnect();
  }, [selectedMapKey, selectedMapLinks.mapEmbedUrl]);

  useEffect(() => {
    if (!locations?.length || selectedLocationId === null) return;
    if (!publicLocations.some((location) => location.id === selectedLocationId)) {
      setActiveLocationId(null);
    }
  }, [locations, publicLocations, selectedLocationId]);

  const visibleServices = useMemo(() => services?.filter((service) => service.isVisible) ?? [], [services]);
  // [] is a valid response. Keep usable services visible during background refetches.
  const showServicesSkeleton = services === undefined && (isLoadingServices || isFetchingServices);
  const showServicesFallback = services === undefined && isServicesError;
  const serviceGroups = useMemo(() => groupServicesForDisplay(visibleServices), [visibleServices]);
  const visibleBarbers = useMemo(() => barbers?.filter((barber) => barber.isVisible) ?? [], [barbers]);
  const {
    data: shopHours,
    isLoading: isLoadingShopHours,
    isFetching: isFetchingShopHours,
    isError: isShopHoursError,
  } = useShopAvailability({ locationId: activeLocationId, includeSpecialHours: true });
  // [] is valid availability data. A background refetch must not hide a known status.
  const showOpeningSkeleton = shopHours === undefined && (isLoadingShopHours || isFetchingShopHours);
  const showOpeningFallback = shopHours === undefined && isShopHoursError;
  const openingStatus = getTodayOpeningStatus(shopHours, selectedLocation.timezone, homeCopy);

  useEffect(() => {
    const handleScroll = () => {
      const current = navItems.find((section) => {
        const element = document.getElementById(section.id);
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        return rect.top <= 120 && rect.bottom >= 120;
      });
      setActiveSection(current?.id || "");
    };

    window.addEventListener("scroll", handleScroll);
    handleScroll();
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  return (
    <div className="home-shell flex min-h-screen flex-col overflow-x-hidden bg-background text-foreground font-body" onFocusCapture={revealPublicFocus} onBlurCapture={revealPublicFocus}>
      <nav data-public-header className="home-nav fixed top-0 z-50 w-full border-b border-white/5 bg-background/85 backdrop-blur-xl">
        <div className="container mx-auto flex min-w-0 items-center justify-between px-4 py-3 md:px-6 md:py-4">
          <a href="#top" className="home-brand flex items-center gap-3" aria-label={`${shopBranding.name} — início`}>
            <img
              src={shopBranding.horizontalLogoUrl}
              fetchPriority="high"
              alt={shopBranding.name}
              className="home-brand-logo h-10 w-10 rounded-full border border-primary/20 object-contain md:h-12 md:w-12"
            />
            <span className="home-brand-name hidden font-display text-lg font-bold text-white sm:inline">{shopBranding.shortName}</span>
          </a>

          <div className="hidden gap-7 text-xs font-semibold uppercase tracking-widest md:flex">
            {navItems.map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                className={cn(
                  "home-nav-link transition-colors",
                  activeSection === item.id ? "text-primary" : "text-gray-400 hover:text-primary",
                )}
              >
                {item.label}
              </a>
            ))}
          </div>
        </div>
      </nav>

      <section id="top" className="home-hero relative min-h-[68vh] overflow-hidden pt-20 md:min-h-[72vh]">
        <div className="home-hero-media absolute inset-0">
          <img
            src={shopBranding.heroImageUrl}
            alt={shopBranding.heroImageAlt}
            loading="eager"
            className="home-hero-image h-full w-full object-cover"
          />
          <div className="home-hero-overlay absolute inset-0 bg-black/65" />
          <div className="home-hero-fade absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-background to-transparent" />
        </div>

        <div className="home-hero-inner container relative z-10 mx-auto flex min-h-[calc(68vh-5rem)] items-center px-4 pb-10 md:min-h-[calc(72vh-5rem)] md:pb-12">
          <div className="home-hero-copy w-full min-w-0 sm:max-w-xl md:max-w-3xl">
            {shopBranding.theme === "barber-pole" && (
              <img
                src={shopBranding.logoUrl}
                alt=""
                aria-hidden="true"
                className="mb-5 h-20 w-20 rounded-full object-contain drop-shadow-[0_10px_24px_rgba(0,0,0,0.55)] md:h-24 md:w-24"
              />
            )}
            <p className="home-eyebrow mb-4 text-xs font-semibold uppercase tracking-[0.28em] text-primary">{shopBranding.name}</p>
            <h1 className="home-hero-title font-display text-3xl font-bold leading-[0.98] text-white sm:text-5xl md:text-7xl">
              {shopBranding.heroTitle}
            </h1>
            <p className="home-hero-description mt-6 max-w-xl text-base leading-relaxed text-gray-300 md:text-lg">
              {shopBranding.heroDescription}
            </p>

            <div className="home-hero-actions mt-8 flex w-full flex-col flex-wrap gap-3 sm:w-auto sm:flex-row">
              <Button
                asChild
                variant="gold"
                size="lg"
                className="home-primary-cta h-12 w-full px-8 text-base sm:w-auto"
                {...bookingIntent}
              >
                <Link href="/book">{primaryBookingAction}</Link>
              </Button>
              <Button asChild variant="outline" size="lg" className="home-secondary-cta h-12 w-full border-white/15 bg-black/30 px-8 text-base text-white hover:bg-white/10 hover:text-white sm:w-auto">
                <a href="#services">{shopBranding.heroSecondaryCtaLabel}</a>
              </Button>
              {businessConfig.vertical === "beauty" && <Button asChild variant="outline" size="lg" className="home-consult-booking h-12 w-full border-white/15 bg-black/30 px-5 text-white hover:bg-white/10 hover:text-white sm:w-auto"><Link href="/consultar-marcacao">Consultar marcação</Link></Button>}
            </div>

            <div
              data-testid="home-opening-card"
              aria-busy={showOpeningSkeleton}
              className="home-opening-card mt-6 w-full rounded-lg border border-white/10 bg-black/30 p-4 backdrop-blur-sm sm:max-w-sm"
            >
              <div className="flex items-start gap-3">
                <Clock className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                <div className="min-w-0 min-h-[6.25rem] flex-1">
                  {showOpeningSkeleton ? (
                    <div data-testid="home-opening-skeleton" role="status" aria-label="A carregar horários" className="space-y-2 pt-0.5">
                      <span className="block h-5 w-4/5 animate-pulse rounded bg-white/15" aria-hidden="true" />
                      <span className="block h-4 w-11/12 animate-pulse rounded bg-white/10" aria-hidden="true" />
                    </div>
                  ) : (
                    <>
                      <p className="font-bold text-white">{showOpeningFallback ? "Consulte os horários" : openingStatus.title}</p>
                      <p className="mt-1 text-sm text-gray-300">{showOpeningFallback ? "Atendimento por hora marcada." : openingStatus.detail}</p>
                      {shopHours && <details className="mt-2 text-sm text-white">
                        <summary className="cursor-pointer font-medium">Horário semanal</summary>
                        <dl className="mt-2 space-y-1">
                          {[1,2,3,4,5,6,0].map((day, index) => {
                            const periods = periodsForShop({ dayOfWeek: day, shopAvailabilityRows: shopHours });
                            const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}h${String(minutes % 60).padStart(2, "0")}`;
                            return <div key={day} className="flex flex-wrap justify-between gap-x-2"><dt>{["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"][index]}</dt><dd>{periods.length ? periods.map(row => `${clock(row.start)}–${clock(row.end)}`).join(" · ") : "Encerrado"}</dd></div>;
                          })}
                        </dl><p className="mt-2 text-xs text-gray-300">Podem aplicar-se horários especiais em datas específicas.</p>
                      </details>}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="services" aria-busy={showServicesSkeleton} className="home-section home-services-section border-b border-white/5 bg-white/[0.02] py-14 md:py-20">
        <div className="container mx-auto px-4">
          <div className="mb-8 max-w-2xl">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.24em] text-primary">Serviços</p>
              <h2 className="home-section-title mt-2 text-3xl font-bold text-white md:text-5xl">{homeCopy.servicesTitle}</h2>
            </div>
          </div>

          {showServicesSkeleton ? (
            <div data-testid="home-services-skeleton" role="status" aria-label="A carregar serviços" className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {Array.from({ length: 3 }, (_, index) => (
                <div key={index} data-testid="home-service-skeleton-card" aria-hidden="true" className="flex h-56 max-[359px]:h-80 animate-pulse flex-col rounded-lg border border-white/10 bg-card p-5 md:h-44">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <span className="h-10 w-10 shrink-0 rounded-md bg-white/10" />
                      <div className="space-y-2 pt-1">
                        <span className="block h-4 w-24 rounded bg-white/15" />
                        <span className="block h-3 w-32 rounded bg-white/10" />
                        <span className="block h-3 w-24 rounded bg-white/10 md:hidden" />
                      </div>
                    </div>
                    <span className="h-6 w-12 shrink-0 rounded bg-white/15" />
                  </div>
                  <div className="mt-auto flex min-h-10 items-center justify-between gap-2"><span className="h-3 w-14 rounded bg-white/10" /><span className="h-4 w-12 rounded bg-white/15" /></div>
                </div>
              ))}
            </div>
          ) : showServicesFallback ? (
            <p className="text-sm text-gray-400">Não foi possível carregar os serviços neste momento.</p>
          ) : (
            <div className="space-y-9">
              {serviceGroups.map((group) => (
                <div key={group.key}>
                  {group.label && (
                    <h3 className="mb-4 text-sm font-semibold uppercase tracking-[0.22em] text-gray-300">
                      {group.label}
                    </h3>
                  )}
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    {group.services.map((service) => (
                      <article key={service.id} className="home-service-card flex h-full flex-col rounded-lg border border-white/10 bg-card p-5">
                        <div className="flex flex-1 items-start justify-between gap-4">
                          <div className="flex min-w-0 items-start gap-3">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                              <ServiceIcon className="h-5 w-5" />
                            </span>
                            <div className="min-w-0">
                              <h4 className="text-lg font-bold text-white [overflow-wrap:anywhere]">{service.name}</h4>
                              <p className="mt-2 text-sm leading-relaxed text-gray-400 [overflow-wrap:anywhere]">{service.description}</p>
                            </div>
                          </div>
                          <p className="shrink-0 font-display text-2xl font-bold text-primary">
                            {new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(service.price / 100)}
                          </p>
                        </div>
                        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4">
                          <ServiceDuration minutes={service.duration} />
                          <Link {...bookingIntent} href={serviceBookingHref(service.id, selectedLocation.slug)} aria-label={`Marcar ${service.name}`} className="inline-flex min-h-10 items-center text-sm font-semibold text-primary hover:underline">Marcar</Link>
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section id="team" className="home-section home-team-section bg-white/[0.03] py-16 md:py-24">
        <div className="container mx-auto px-4">
          <div className="mb-10 max-w-2xl">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.24em] text-primary">Equipa</p>
              <h2 className="home-section-title mt-2 text-3xl font-bold text-white md:text-5xl">{homeCopy.teamTitle}</h2>
              <p className="mt-4 text-sm leading-relaxed text-gray-400 md:text-base">
                {homeCopy.teamDescription}
              </p>
              {beautyV2Features?.teamProfiles && publicTeamProfiles.length > 0 && <Link href="/equipa" className="mt-5 inline-flex min-h-10 items-center text-sm font-semibold text-primary hover:underline">Conhecer toda a equipa</Link>}
            </div>
          </div>

          {isLoadingBarbers ? (
            <div className="flex justify-center py-12">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {visibleBarbers.map((barber) => {
                const profile = publicProfilesByProfessionalId.get(barber.id);
                return (
                  <motion.article
                    key={barber.id}
                    whileHover={{ y: -4 }}
                    className={cn("home-professional-card relative flex h-full overflow-hidden rounded-lg border border-white/10 bg-card",
                      profile && "group transition-colors hover:border-primary/60 focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-2 focus-within:ring-offset-background")}
                  >
                    <div className="grid flex-1 grid-cols-[38%_minmax(0,1fr)] gap-0 sm:grid-cols-[160px_1fr]">
                      <img
                        {...avatarSources(getProfessionalAvatar(barber, shopBranding), "home")}
                      src={getProfessionalAvatar(barber, shopBranding)}
                        alt={businessConfig.vertical === "beauty" && !barber.avatar ? `Identidade visual de ${shopBranding.shortName}` : barber.name}
                        loading="lazy"
                        decoding="async"
                        className={`h-full min-h-32 w-full bg-background sm:min-h-44 ${businessConfig.vertical === "beauty" && !barber.avatar ? "object-contain p-3 sm:p-4" : "object-cover object-top"}`}
                      />
                      <div className="flex min-w-0 flex-col justify-center p-3 sm:p-5">
                        <div className="min-w-0">
                          <h3 className="text-lg font-bold leading-tight text-white [overflow-wrap:anywhere] sm:text-2xl">
                            {profile ? <Link href={`/equipa/${profile.slug}`} className="flex items-start justify-between gap-2 outline-none before:absolute before:inset-0 group-hover:text-primary group-focus-within:text-primary">
                              <span className="min-w-0 break-words">{barber.name}</span><ChevronRight aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 text-primary" />
                            </Link> : barber.name}
                          </h3>
                          <p className="mt-1 text-xs font-semibold uppercase tracking-widest text-primary">{barber.specialty}</p>
                          {barber.bio && <p className="mt-2 line-clamp-3 text-sm sm:mt-4 leading-relaxed text-gray-400">{barber.bio}</p>}
                          {profile?.services.length ? <p className="mt-3 line-clamp-2 text-xs leading-relaxed text-gray-500">{profile.services.map((service) => service.name).join(" · ")}</p> : null}
                          {!profile && <Link {...bookingIntent} href={professionalBookingHref(barber.id, selectedLocation.slug)} className="relative z-10 mt-3 inline-flex min-h-10 items-center text-sm font-semibold text-primary underline-offset-4 hover:underline">Marcar com {barber.name.split(" ")[0]}</Link>}
                        </div>
                      </div>
                    </div>
                  </motion.article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {googleReviewsPresentation ? (
        <Suspense fallback={null}>
          <GoogleReviewsSection presentation={googleReviewsPresentation} />
        </Suspense>
      ) : null}

      <section id="location" className="home-section home-location-section py-16 md:py-24">
        <div className="container mx-auto px-4">
          <div className="mb-10 text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.24em] text-primary">Morada</p>
            <h2 className="home-section-title mt-2 text-3xl font-bold text-white md:text-5xl">{homeCopy.locationTitle}</h2>
            <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-gray-300 [overflow-wrap:anywhere]">
              {publicLocations.length > 1
                ? "Selecione o estabelecimento para consultar a morada e os contactos."
                : selectedLocation.address}
            </p>
            {publicLocations.length > 1 && (
              <div className="mx-auto mt-7 grid max-w-5xl gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {publicLocations.map((location) => {
                  const selected = location.id === selectedLocation.id;
                  return (
                    <button
                      key={location.id}
                      type="button"
                      onClick={() => {
                        setActiveLocationId(location.id);
                      }}
                      aria-pressed={selected}
                      className={cn(
                        "min-h-28 rounded-xl border p-4 text-left transition-colors",
                        selected
                          ? "border-primary bg-primary/10"
                          : "border-white/10 bg-card hover:border-primary/40",
                      )}
                    >
                      <span className="flex items-center gap-2 font-bold text-white">
                        <MapPin className="h-4 w-4 shrink-0 text-primary" /> {location.name}
                      </span>
                      <span className="mt-2 block text-xs leading-relaxed text-gray-400">{location.address}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {publicLocations.length > 1 && (
              <p className="mx-auto mt-6 max-w-xl text-sm leading-relaxed text-gray-300 [overflow-wrap:anywhere]">
                <strong className="text-white">{selectedLocation.name}</strong><br />{selectedLocation.address}
              </p>
            )}
            {contactLinks && <div className="mt-4">{contactLinks}</div>}
            {businessConfig.vertical === "beauty" && selectedMapLinks.mapUrl && (
              <a
                href={selectedMapLinks.mapUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-primary/40 px-4 py-2 text-sm font-semibold text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                <MapPin className="h-4 w-4" /> Obter direções no Google Maps <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>

          {shopBranding.showMap && selectedMapLinks.mapEmbedUrl && <div
            ref={mapContainerRef}
            data-testid="location-map-container"
            className="relative mx-auto aspect-[4/3] max-w-5xl overflow-hidden rounded-lg border border-white/10 bg-card md:aspect-[21/9]"
          >
            {(!mapFrame.loaded || mapFrame.key !== selectedMapKey) && (
              <div
                data-testid="location-map-placeholder"
                aria-hidden="true"
                className="absolute inset-0 animate-pulse bg-white/[0.04]"
              />
            )}
            {mapFrame.key === selectedMapKey && mapFrame.src && (
              <iframe
                key={selectedMapKey}
                title={`Mapa de ${selectedLocation.name}`}
                src={mapFrame.src}
                width="100%"
                height="100%"
                style={{ border: 0 }}
                allowFullScreen
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
                onLoad={() => setMapFrame((current) => current.key === selectedMapKey
                  ? { ...current, loaded: true }
                  : current)}
                className="relative h-full w-full grayscale contrast-[1.1]"
              />
            )}
          </div>}
        </div>
      </section>

      <footer className="home-footer mt-auto border-t border-white/10 bg-black/50 py-10">
        <div className="container mx-auto flex flex-col items-center gap-5 px-4 text-center">
          <img src={shopBranding.horizontalLogoUrl} alt={shopBranding.name} className="home-footer-logo h-10 w-10 rounded-full object-contain" />
          <p className="text-sm text-gray-400">
            © 2026 {shopBranding.name}. {selectedLocation.address}.
          </p>
          {contactLinks}
          <div className="flex flex-wrap justify-center gap-5 text-sm">
            {instagramUrl && (
              <a href={instagramUrl} target="_blank" rel="noreferrer" className="text-gray-400 hover:text-primary">
                Instagram
              </a>
            )}
            <a
              href={adminUrl}
              className="text-gray-400 hover:text-primary"
              onFocus={() => {
                if (shouldPreloadAdminPage) void preloadAdminPage();
              }}
              onMouseEnter={() => {
                if (shouldPreloadAdminPage) void preloadAdminPage();
              }}
              onTouchStart={() => {
                if (shouldPreloadAdminPage) void preloadAdminPage();
              }}
            >
              Acesso administrativo
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
