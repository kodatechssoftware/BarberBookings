// A negative receipt outranks "sent", but never outranks evidence of delivery.
export const receiptPrecedence = ["sent", "failed", "delivered", "read"] as const;
export type AppointmentReceiptStatus = typeof receiptPrecedence[number];

export function isAppointmentReceiptStatus(value: string): value is AppointmentReceiptStatus {
  return receiptPrecedence.some((status) => status === value);
}
