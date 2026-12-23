import { bookingChoice } from "./booking-choice";
import { z } from "zod";
import type { AppointmentServiceScheduleEntry } from "./appointment-service-schedule";
import { normalizePhoneNumber, supportedPhoneValidationMessage } from "./phone-countries";
import type { AppointmentRequestProposalStatus, AppointmentRequestStatus, AppointmentStatus } from "./schema";

export const appointmentRequestSelectionSchema = z.object({
  serviceId: z.number().int().positive(),
  barberId: z.number().int().positive(),
});

export const appointmentRequestExecutionModeSchema = z.enum(["sequential", "parallel", "separated", "partial"]);
export const separatedServiceStartsSchema = z.array(
  z.string().datetime({ offset: true }).transform((value) => new Date(value)),
).min(2).max(12);

export const createAppointmentRequestSchema = z.object({
  startTime: z.coerce.date(),
  customerName: z.string().trim().min(1).max(80),
  customerEmail: z.string().trim().email().max(120).optional().nullable(),
  customerPhone: z.string().trim()
    .refine((value) => Boolean(normalizePhoneNumber(value)), supportedPhoneValidationMessage)
    .transform((value) => normalizePhoneNumber(value)),
  whatsappOptIn: z.boolean().optional().default(false),
  smsOptIn: z.boolean().optional(),
  notificationChoice: bookingChoice.optional(),
  idempotencyKey: z.string().trim().min(8).max(100),
  executionMode: appointmentRequestExecutionModeSchema.optional().default("sequential"),
  segmentStarts: separatedServiceStartsSchema.optional(),
  services: z.array(appointmentRequestSelectionSchema).min(1).max(12),
});

export const appointmentRequestRefusalSchema = z.object({
  reason: z.string().trim().max(500).optional().nullable(),
});

export const manualSeparatedAppointmentSchema = createAppointmentRequestSchema.pick({
  customerName: true, customerEmail: true, services: true, whatsappOptIn: true, smsOptIn: true, notificationChoice: true,
}).extend({
  customerPhone: z.string().trim().max(32).default("")
    .refine((value) => !value || Boolean(normalizePhoneNumber(value)), supportedPhoneValidationMessage)
    .transform((value) => value ? normalizePhoneNumber(value) : ""),
  segmentStarts: separatedServiceStartsSchema,
  commandKey: z.string().uuid(),
  executionMode: z.enum(["separated", "partial"]).optional(),
}).refine((input) => !input.whatsappOptIn || Boolean(input.customerPhone), {
  path: ["customerPhone"], message: "Indique um telemóvel para utilizar WhatsApp ou SMS.",
});

export const appointmentRequestProposalSchema = z.object({
  startTime: z.coerce.date(),
  expiresAt: z.coerce.date(),
  commandKey: z.string().trim().min(8).max(100),
  segmentStarts: separatedServiceStartsSchema.optional(),
  barberIds: z.array(z.number().int().positive()).min(2).max(12).optional(),
});

export const appointmentRequestProposalResponseSchema = z.object({
  token: z.string().trim().min(32).max(256),
  decision: z.enum(["accept", "reject"]),
});

export const appointmentRequestProposalTokenSchema = z.object({
  token: z.string().trim().min(32).max(256),
});

export const appointmentRequestAvailabilitySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  executionMode: appointmentRequestExecutionModeSchema.optional().default("sequential"),
  services: z.array(appointmentRequestSelectionSchema.extend({barberId:z.number().int().nonnegative()})).min(1).max(12),
});

export const appointmentRequestProposalAvailabilitySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  barberIds: z.array(z.number().int().positive()).min(1).max(12).optional(),
  separated: z.boolean().optional(),
});

export const appointmentRequestAgreedTimeSchema = z.object({
  revision: z.number().int().positive(),
  startTime: z.string().datetime({ offset: true }).transform((value) => new Date(value)),
  barberIds: z.array(z.number().int().positive()).min(1).max(12),
  segmentStarts: separatedServiceStartsSchema.optional(),
});

export const appointmentRequestListQuerySchema = z.object({
  status: z.enum(["pending", "proposed", "approved", "refused", "withdrawn", "expired"]).optional(),
});

export type CreateAppointmentRequestInput = z.infer<typeof createAppointmentRequestSchema>;
export type AppointmentRequestExecutionMode = z.infer<typeof appointmentRequestExecutionModeSchema>;
export type AppointmentRequestRefusalInput = z.infer<typeof appointmentRequestRefusalSchema>;
export type AppointmentRequestProposalInput = z.infer<typeof appointmentRequestProposalSchema>;
export type AppointmentRequestAgreedTimeInput = z.infer<typeof appointmentRequestAgreedTimeSchema>;
export type ManualSeparatedAppointmentInput = z.infer<typeof manualSeparatedAppointmentSchema>;
export type AppointmentRequestProposalResponseInput = z.infer<typeof appointmentRequestProposalResponseSchema>;

export type PublicProposalAppointment<Timestamp = string> = {
  status: AppointmentStatus;
  startTime: Timestamp;
  timeZone: string;
  scheduleChanged: boolean;
  detailsChanged: boolean;
  services: Array<AppointmentServiceScheduleEntry<Timestamp> & { professionalName: string; startTime: Timestamp }>;
};

export type PublicAppointmentRequestProposal<Timestamp = string> = {
  status: "accepted";
  appointment: PublicProposalAppointment<Timestamp> | null;
} | {
  status: Exclude<AppointmentRequestProposalStatus, "accepted">;
  requestStatus: AppointmentRequestStatus;
  canRespond: boolean;
  proposedStartTime: Timestamp;
  expiresAt: Timestamp;
  timeZone?: string;
  services: Array<AppointmentServiceScheduleEntry<Timestamp> & { position: number; priceCents: number }>;
};
