import { Fragment } from "react";
import { formatAppointmentDuration } from "@/lib/appointment-duration";
import {
  formatServiceScheduleClock,
  formatServiceSchedulePrice,
  summarizeAppointmentServices,
  type AppointmentServiceScheduleEntry,
} from "@shared/appointment-service-schedule";

export function AppointmentServiceSchedule({ services, timeZone, formatDuration = formatAppointmentDuration, showTotal = true, showDuration = true, showPeriod = false, label = "Horários dos serviços" }: {
  services: AppointmentServiceScheduleEntry<string | Date>[];
  timeZone?: string;
  formatDuration?: (minutes: number) => string;
  showTotal?: boolean;
  showDuration?: boolean;
  showPeriod?: boolean;
  label?: string;
}) {
  const summary = summarizeAppointmentServices(services);
  const separated = summary.gaps.length > 0;
  const clock = (value: Date) => {
    const text = formatServiceScheduleClock(value, timeZone);
    return showPeriod ? text.replace(":", "h") : text;
  };
  const formatRange = (start: Date, end: Date) =>
    `${clock(start)}–${clock(end)}`;
  return <div className="space-y-2 text-sm" data-testid="appointment-service-schedule">
    {showPeriod && summary.period && !separated && (
      <p className="font-medium text-foreground">Horário previsto: <span className="whitespace-nowrap">{formatRange(summary.period.start, summary.period.end)}</span></p>
    )}
    {summary.modeLabel && <div className="space-y-1 text-xs text-muted-foreground">
      <p className="font-medium">{summary.modeLabel}</p>
      {showDuration && (separated ? <>
        <p>Tempo de atendimento: <strong>{formatDuration(summary.totalServiceMinutes)}</strong></p>
        {summary.period && <p>Do primeiro ao último serviço: <strong>{formatRange(summary.period.start, summary.period.end)} ({formatDuration(summary.period.durationMinutes)})</strong></p>}
      </> : <p>Duração da marcação: <strong>{formatDuration(summary.appointmentDurationMinutes)}</strong></p>)}
    </div>}
    <ul className="divide-y divide-border rounded-lg border border-border bg-background/50" aria-label={label}>
      {services.map((service, index) => {
        const start = service.startTime ? new Date(service.startTime) : null;
        const end = start && new Date(start.getTime() + service.durationMinutes * 60_000);
        const inParallel = services.some((other, otherIndex) => otherIndex !== index
          && other.executionStage === service.executionStage);
        const gap = start && summary.gaps.find((interval) => +interval.end === +start);
        return <Fragment key={index}>
          {gap && <li className="bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
            <strong>Intervalo livre:</strong> {formatRange(gap.start, gap.end)} ({formatDuration((+gap.end - +gap.start) / 60_000)})
          </li>}
          <li className="flex items-start justify-between gap-2 px-3 py-2">
          <div className="min-w-0">
            <p className="break-words font-semibold">{service.name}</p>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">
              {service.professionalName && <><span>{service.professionalName}</span> · </>}
              {inParallel && "em simultâneo · "}{formatDuration(service.durationMinutes)}
              {start && end && <> · <span className="whitespace-nowrap font-medium">
                <time dateTime={start.toISOString()}>{clock(start)}</time>
                {"–"}{clock(end)}
              </span></>}
            </p>
          </div>
          {service.priceCents !== undefined && <span className="shrink-0 font-semibold">{formatServiceSchedulePrice(service.priceCents)}</span>}
          </li>
        </Fragment>;
      })}
    </ul>
    {separated && <p className="text-xs text-muted-foreground">
      Pode sair do estabelecimento durante os intervalos livres e regressar à hora do serviço seguinte.
    </p>}
    {showTotal && summary.totalPriceCents !== null && <div className="flex justify-between gap-3 border-t border-border pt-2 font-bold">
      <span>Total dos serviços</span><span className="text-primary">{formatServiceSchedulePrice(summary.totalPriceCents)}</span>
    </div>}
  </div>;
}
