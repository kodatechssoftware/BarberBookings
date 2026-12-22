import { appointmentReceiptPath, appointmentReceiptTokenPattern } from "@shared/appointment-receipts";

const storagePrefix = "beauty:appointment-receipt:";
let current: { entry: string; token: string } | undefined;

function replaceReceiptAddress(entry?: string) {
  try {
    // History instrumentation sees only the clean path and a non-secret entry key.
    const state = { ...window.history.state, appointmentReceiptEntry: entry };
    window.history.replaceState(state, "", appointmentReceiptPath);
    return true;
  } catch {
    return false;
  }
}

export function rememberAppointmentReceipt(token: string) {
  const entry = window.crypto.randomUUID();
  if (!replaceReceiptAddress(entry)) return false;
  current = { entry, token };
  try {
    // Scope reload/back navigation to this history entry and this tab.
    window.sessionStorage.setItem(storagePrefix + entry, token);
  } catch {
    // The open page can still consult and copy the link when storage is denied.
  }
  return true;
}

export function readAppointmentReceiptToken() {
  const { pathname, hash } = window.location;
  if (pathname !== appointmentReceiptPath && pathname !== appointmentReceiptPath + "/") return "";
  if (hash) {
    const token = new URLSearchParams(hash.slice(1)).get("ref") ?? "";
    if (appointmentReceiptTokenPattern.test(token)) return rememberAppointmentReceipt(token) ? token : "";
    replaceReceiptAddress();
    return "";
  }
  const entry = window.history.state?.appointmentReceiptEntry;
  if (typeof entry !== "string") return "";
  if (current?.entry === entry) return current.token;
  try {
    const token = window.sessionStorage.getItem(storagePrefix + entry) ?? "";
    return appointmentReceiptTokenPattern.test(token) ? token : "";
  } catch {
    return "";
  }
}

const savedReceiptKey = "beauty:saved-appointment-receipt";
export function saveReceiptOnDevice(token: string): boolean {
  if (!appointmentReceiptTokenPattern.test(token)) return false;
  try { localStorage.setItem(savedReceiptKey, token); return true; } catch { return false; }
}
export function getSavedReceiptOnDevice(): string {
  try {
    const value = localStorage.getItem(savedReceiptKey) ?? "";
    return appointmentReceiptTokenPattern.test(value) ? value : "";
  } catch { return ""; }
}
export function forgetSavedReceipt(): void {
  try { localStorage.removeItem(savedReceiptKey); } catch { /* storage unavailable */ }
}