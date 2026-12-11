export type MetaAppointmentFailureKind = "definitive" | "transient" | "ambiguous" | "configuration";

const temporaryErrors = new Set([
  "1", "2", "4", "17", "32", "341", "613", "80007", "130429", "131000", "131016",
  "131048", "131049", "131056", "131064", "132069",
]);
const configurationErrors = new Set([
  "10", "33", "100", "190", "200", "131005", "131008", "131009", "131021", "131031",
  "131037", "131042", "131045", "131047", "131057", "132000", "132001", "132005",
  "132007", "132012", "132015", "132016", "133010",
  "META_TEMPLATE_NOT_CONFIGURED", "META_NOT_CONFIGURED", "META_RECURRING_TEMPLATE_DISABLED", "DEV_ALLOWLIST_BLOCKED",
]);
const definitiveErrors = ["131026", "INVALID_RECIPIENT"];
export const persistedDefinitiveMetaErrors = definitiveErrors.map((code) =>
  /^\d+$/.test(code) ? `META_ERROR_${code}` : code);

export function classifyMetaAppointmentError(errorCode: string | null, isTransient = false): MetaAppointmentFailureKind {
  const code = errorCode?.replace(/^META_ERROR_/, "") ?? "";
  if (isTransient || temporaryErrors.has(code)) return "transient";
  if (configurationErrors.has(code)) return "configuration";
  if (definitiveErrors.includes(code)) return "definitive";
  return "ambiguous";
}

export function classifyMetaAppointmentHttpError(
  status: number,
  errorCode: string | null,
  isTransient: boolean,
): MetaAppointmentFailureKind {
  if (status === 429) return "transient";
  if (status === 408 || status < 400 || status >= 500) return "ambiguous";
  if (isTransient) return "transient";
  if (status === 401 || status === 403) return "configuration";
  return classifyMetaAppointmentError(errorCode);
}
