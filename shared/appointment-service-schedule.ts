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
  const stageDurations = new Map<number, number>();
  let totalServiceMinutes = 0;
  let totalPriceCents = 0;
  for (const service of services) {
    totalServiceMinutes += service.durationMinutes;
    totalPriceCents += service.priceCents ?? 0;
    stageDurations.set(service.executionStage, Math.max(
      stageDurations.get(service.executionStage) ?? 0, service.durationMinutes,
    ));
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
  const start = orderedStages[0]?.start;
  const end = Math.max(...orderedStages.map((stage) => stage.end));
  const gaps = orderedStages.flatMap((stage, index) => {
    const previous = orderedStages[index - 1];
    return previous && previous.end < stage.start
      ? [{ start: new Date(previous.end), end: new Date(stage.start) }]
      : [];
  });
  return {
    modeLabel: services.length < 2 ? null : gaps.length ? "Serviços em horários separados"
      : stageDurations.size < services.length ? "Em simultâneo" : "Serviços consecutivos",
    appointmentDurationMinutes: services.every((service) => service.startTime)
      ? orderedStages.reduce((total, stage) => total + (stage.end - stage.start) / 60_000, 0)
      : Array.from(stageDurations.values()).reduce((total, duration) => total + duration, 0),
    totalServiceMinutes,
    period: start !== undefined && services.every((service) => service.startTime)
      ? { start: new Date(start), end: new Date(end), durationMinutes: (end - start) / 60_000 }
      : null,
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
