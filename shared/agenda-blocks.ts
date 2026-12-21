import { z } from "zod";

export const agendaBlockInput = z.object({
  barberId: z.number().int().positive().nullable(),
  startTime: z.string().datetime({ offset: true }),
  endTime: z.string().datetime({ offset: true }),
  reason: z.string().trim().min(1).max(160),
}).strict().refine((value) => {
  const duration = Date.parse(value.endTime) - Date.parse(value.startTime);
  return duration >= 60_000 && duration <= 366 * 86_400_000 && duration % 60_000 === 0;
}, { message: "Indique um período válido, até 366 dias." });

export type AgendaBlockInput = z.infer<typeof agendaBlockInput>;
export type AgendaBlock = AgendaBlockInput & { id: number; locationId: number; revision: number };
