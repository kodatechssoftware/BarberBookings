import { useId } from "react";
import { AppointmentServiceSchedule } from "@/components/AppointmentServiceSchedule";
import { formatServiceScheduleClock } from "@shared/appointment-service-schedule";

type TimedService = {
  position: number;
  barberId: number;
  barberName?: string | null;
  serviceName: string;
  durationMinutes: number;
  priceCents: number;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
};

export type SeparatedServiceAvailability = {
  timeZone: string;
  segments: TimedService[];
  segmentStarts?: string[][];
  partialOverlap?: boolean;
};

function availableStarts(availability: SeparatedServiceAvailability, values: readonly string[], index: number) {
  if (availability.partialOverlap) {
    const candidates = availability.segmentStarts?.[index] ?? [];
    const secondFits = (first: string, second: string) => Date.parse(second) > Date.parse(first)
      && Date.parse(second) < Date.parse(first) + availability.segments[0].durationMinutes * 60_000;
    return index === 0
      ? candidates.filter((first) => availability.segmentStarts?.[1]?.some((second) => secondFits(first, second)))
      : values[0] ? candidates.filter((second) => secondFits(values[0], second)) : [];
  }
  const service = availability.segments[index];
  if (values.slice(0, index).filter(Boolean).length !== index) return [];
  // Separated plans need at least one real gap. Earlier services may be
  // adjacent as long as a gap already exists or can still be introduced.
  const previousStarts = values.slice(0, index);
  const needsGap = index > 0 && index === availability.segments.length - 1
    && !previousStarts.some((value, i) => i > 0
      && Date.parse(value) > Date.parse(previousStarts[i - 1]) + availability.segments[i - 1].durationMinutes * 60_000);
  return (availability.segmentStarts?.[index] ?? []).filter((start) => previousStarts.every((selected, position) => {
    const previous = availability.segments[position];
    const buffer = previous.barberId === service.barberId
      ? (previous.bufferAfterMinutes ?? 0) + (service.bufferBeforeMinutes ?? 0)
      : 0;
    const end = Date.parse(selected) + previous.durationMinutes * 60_000;
    return Date.parse(start) >= end + buffer * 60_000
      && (!needsGap || position !== index - 1 || Date.parse(start) > end);
  }));
}

export function selectedSeparatedServiceStarts(
  availability: SeparatedServiceAvailability | undefined, values: string[],
): string[] | null {
  if (!availability?.segmentStarts || availability.segments.length !== values.length
    || !values.every((value, index) => availableStarts(availability, values, index).includes(value))) return null;
  if (availability.partialOverlap) return values;
  const hasGap = values.some((value, index) => index > 0
    && Date.parse(value) > Date.parse(values[index - 1]) + availability.segments[index - 1].durationMinutes * 60_000);
  return hasGap ? values : null;
}

export function SeparatedServiceTimes({ availability, values, onChange, disabled, showPeriod }: {
  availability: SeparatedServiceAvailability;
  values: string[];
  onChange: (starts: string[]) => void;
  disabled?: boolean;
  showPeriod?: boolean;
}) {
  const key = useId();
  const selected = selectedSeparatedServiceStarts(availability, values);
  return <fieldset className="min-w-0 space-y-3" disabled={disabled} data-testid="separated-service-times">
    <legend className="text-sm font-semibold">Horário de cada serviço</legend>
    <p className="text-xs text-muted-foreground">{availability.partialOverlap
      ? "Escolha dois inícios diferentes. O segundo serviço começa antes de terminar o primeiro."
      : "Escolha os horários pela ordem dos serviços, com pelo menos um intervalo entre eles."}</p>
    {availability.segments.map((service, index) => {
      const starts = availableStarts(availability, values, index);
      const field = `${key}-${index}`;
      return <div key={service.position} className="space-y-1">
        <label htmlFor={field} className="block text-sm font-medium">
          {service.serviceName}{service.barberName && <> · {service.barberName}</>}
        </label>
        <select id={field} disabled={starts.length === 0} value={starts.includes(values[index]) ? values[index] : ""}
          className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
          onChange={(event) => onChange([...values.slice(0, index), event.target.value].filter(Boolean))}>
          <option value="">{starts.length ? "Selecione uma hora" : index && !values[index - 1]
            ? "Escolha o horário anterior" : "Sem horário disponível"}</option>
          {starts.map((start) => <option key={start} value={start}>{showPeriod ? formatServiceScheduleClock(start, availability.timeZone).replace(":", "h") : formatServiceScheduleClock(start, availability.timeZone)}</option>)}
        </select>
      </div>;
    })}
    {selected ? <AppointmentServiceSchedule showPeriod={showPeriod} timeZone={availability.timeZone} services={availability.segments.map((service, index) => ({
      ...service, name: service.serviceName, professionalName: service.barberName,
      executionStage: availability.partialOverlap ? 0 : index, startTime: selected[index],
    }))} /> : values.length === availability.segments.length && <p role="status" className="text-xs text-muted-foreground">
      {availability.partialOverlap ? "Escolha horários que se sobreponham." : "Reveja os horários e deixe um intervalo entre serviços."}
    </p>}
  </fieldset>;
}
