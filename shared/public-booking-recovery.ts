export const bookingAttemptHeader = "X-Booking-Attempt";
export const bookingRecoveryPaths = {
  status: "/api/public-booking/status",
  attempt: "/api/public-booking/attempts",
  result: "/api/public-booking/attempts/result",
  confirm: "/api/public-booking/confirm",
  maintenance: "/api/admin/public-booking/maintenance",
} as const;

export type BookingRecoveryMode = "off" | "optional" | "required";
export type BookingMaintenancePhase = "open" | "warning" | "draining" | "closed";
export type BookingSelection = { serviceId: number; barberId: number; startTime: string };
export type BookingReceipt = BookingSelection & {
  id: number;
  locationId: number;
  details?: { serviceName: string; durationMinutes: number; priceCents: number; professionalName?: string; locationName?: string; locationAddress?: string; timeZone: string };
};
export type BookingOutcome =
  | { state: "confirmed"; receipt: BookingReceipt }
  | { state: "rejected"; status: 400 | 403 | 409; message: string };

export type BookingResult = BookingOutcome | { state: "pending" } | { state: "expired" };
export type BookingPolicy = {
  mode: BookingRecoveryMode;
  phase: BookingMaintenancePhase;
  message: string | null;
};
export type BookingMaintenanceSchedule = {
  revision: number;
  warnAt: string;
  stopAdmissionAt: string;
  closeAt: string;
  message: string;
};
