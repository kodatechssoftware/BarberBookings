// Allow an in-flight call to settle before reporting an interrupted result.
export const appointmentEmailOutcomeTimeoutMs = 120_000;

export function isAmbiguousAppointmentEmailError(errorCode: string | null) {
  return errorCode === "EMAIL_NETWORK_ERROR" || errorCode === "EMAIL_UNEXPECTED_ERROR";
}
