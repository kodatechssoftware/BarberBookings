import {
  formatServiceScheduleClock,
  formatServiceSchedulePrice,
  summarizeAppointmentServices,
  type AppointmentServiceScheduleEntry,
} from "@shared/appointment-service-schedule";

export function AppointmentServiceSchedule({ services, timeZone, showTotal = true, showDuration = true, label = "Horários dos serviços" }: {
  services: AppointmentServiceScheduleEntry<string | Date>[];
  timeZone?: string;
  showTotal?: boolean;
  showDuration?: boolean;
  label?: string;
}) {
  const summary = summarizeAppointmentServices(services);
  const separated = summary.gaps.length > 0;
  const formatRange = (start: Date, end: Date) =>
    `${formatServiceScheduleClock(start, timeZone)}–${formatServiceScheduleClock(end, timeZone)}`;
  return <div className="space-y-2 text-sm" data-testid="appointment-service-schedule">
    {summary.modeLabel && <div className="space-y-1 text-xs text-muted-foreground">
      <p className="font-medium">{summary.modeLabel}</p>
      {showDuration && (separated ? <>
        <p>Tempo de serviço: <strong>{summary.totalServiceMinutes} min</strong></p>
        {summary.period && <p>Período total: <strong>{formatRange(summary.period.start, summary.period.end)} ({summary.period.durationMinutes} min)</strong></p>}
      </> : <p>Duração da marcação: <strong>{summary.appointmentDurationMinutes} min</strong></p>)}
    </div>}
    <ul className="space-y-2" aria-label={label}>
      {services.map((service, index) => {
        const start = service.startTime ? new Date(service.startTime) : null;
        const end = start && new Date(start.getTime() + service.durationMinutes * 60_000);
        const inParallel = services.some((other, otherIndex) => otherIndex !== index
          && other.executionStage === service.executionStage);
        return <li key={index} className="flex items-start justify-between gap-3 rounded-lg border border-border bg-background/50 px-3 py-2">
          <div className="min-w-0">
            <p className="break-words font-semibold">{service.name}</p>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">
              {service.professionalName && <><span>{service.professionalName}</span> · </>}
              {inParallel && "em simultâneo · "}{service.durationMinutes} min
            </p>
            {start && end && <p className="mt-0.5 text-xs font-medium">
              <time dateTime={start.toISOString()}>{formatServiceScheduleClock(start, timeZone)}</time>
              {"–"}{formatServiceScheduleClock(end, timeZone)}
            </p>}
          </div>
          {service.priceCents !== undefined && <span className="shrink-0 font-semibold">{formatServiceSchedulePrice(service.priceCents)}</span>}
        </li>;
      })}
    </ul>
    {separated && <p className="text-xs text-muted-foreground">
      Intervalos livres: {summary.gaps.map(({ start, end }) =>
        `${formatRange(start, end)} (${(end.getTime() - start.getTime()) / 60_000} min)`).join(", ")}.
    </p>}
    {showTotal && summary.totalPriceCents !== null && <div className="flex justify-between gap-3 border-t border-border pt-2 font-bold">
      <span>Total dos serviços</span><span className="text-primary">{formatServiceSchedulePrice(summary.totalPriceCents)}</span>
    </div>}
  </div>;
}
