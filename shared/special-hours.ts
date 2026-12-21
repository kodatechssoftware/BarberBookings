import { z } from "zod";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const specialHoursInput = z.object({
  barberId: z.number().int().positive().nullable(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
    const date = new Date(value + "T12:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }),
  periods: z.array(z.object({ startTime: clock, endTime: clock }).strict()).min(1).max(8)
    .refine((periods) => periods.every((period, index) => period.startTime < period.endTime
      && (index === 0 || periods[index - 1].endTime <= period.startTime)), "Os per?odos n?o podem sobrepor-se."),
}).strict();

export type SpecialHoursInput = z.infer<typeof specialHoursInput>;
export type SpecialHours = SpecialHoursInput & { id: number; revision: number };
