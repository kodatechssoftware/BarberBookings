export type ResendAppointmentOutcome = "accepted" | "delayed" | "unknown" | "delivered" | "bounced" | "failed" | "complained";

export type ResendAppointmentDelivery = {
  status: ResendAppointmentOutcome | null;
  lastSignalAt: Date | null;
};

const resendAppointmentReconciliationMs = 10 * 60_000;

export function isResendDeliveryConfirmed(status: string | null | undefined) {
  return status === "delivered" || status === "complained";
}

export function resendAppointmentNeedsAttention(
  receipt: ResendAppointmentDelivery, attemptedAt: Date | null | undefined, now: Date,
) {
  if (isResendDeliveryConfirmed(receipt.status)) return false;
  if (receipt.status === "bounced" || receipt.status === "failed") return true;
  const latest = Math.max(receipt.lastSignalAt?.getTime() ?? 0, attemptedAt?.getTime() ?? 0);
  return latest > 0 && now.getTime() - latest >= resendAppointmentReconciliationMs;
}
