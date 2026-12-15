export type AppointmentServiceScheduleEntry<Timestamp = string> = {
  name: string;
  professionalName?: string | null;
  startTime?: Timestamp;
  durationMinutes: number;
  priceCents?: number;
  executionStage: number;
};

export function summarizeAppointmentServices(
  services: readonly AppointmentServiceScheduleEntry<string | Date>[],
) {
  const stages = new Map<number, { start: number; end: number }>();
  const parallel = new Set(services.map((service) => service.executionStage)).size < services.length;
  let totalServiceMinutes = 0;
  let totalPriceCents = 0;
  for (const service of services) {
    totalServiceMinutes += service.durationMinutes;
    totalPriceCents += service.priceCents ?? 0;
    if (!service.startTime) continue;
    const start = new Date(service.startTime).getTime();
    const end = start + service.durationMinutes * 60_000;
    const current = stages.get(service.executionStage);
    stages.set(service.executionStage, {
      start: Math.min(start, current?.start ?? start),
      end: Math.max(end, current?.end ?? end),
    });
  }
  const orderedStages = Array.from(stages.values()).sort((first, second) => first.start - second.start);
  const gaps = orderedStages.flatMap((stage, index) => {
    const previous = orderedStages[index - 1];
    return previous && previous.end < stage.start
      ? [{ start: new Date(previous.end), end: new Date(stage.start) }]
      : [];
  });
  return {
    modeLabel: services.length < 2 ? null : gaps.length ? "Serviços em horários separados"
      : parallel ? "Em simultâneo" : "Serviços consecutivos",
    totalServiceMinutes,
    totalPriceCents: services.every((service) => service.priceCents !== undefined) ? totalPriceCents : null,
    gaps,
  };
}

export function formatServiceScheduleClock(value: string | Date, timeZone?: string) {
  return new Intl.DateTimeFormat("pt-PT", { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

export function formatServiceSchedulePrice(cents: number) {
  return new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(cents / 100);
}

export function getServiceScheduleSpanMinutes(
  startTime: Date | string, durationMinutes: number,
  services: readonly { startTime: Date | string; durationMinutes: number }[] = [],
) {
  const start = new Date(startTime).getTime();
  return Math.max(durationMinutes, ...services.map((service) =>
    (new Date(service.startTime).getTime() - start) / 60_000 + service.durationMinutes));
}
