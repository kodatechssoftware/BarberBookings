import { useSyncExternalStore } from "react";

const PUBLIC_STORAGE_KEY = "barberbookings:location-id";
const ADMIN_STORAGE_KEY = "barberbookings:admin-location-id";

export function getLocationScope(): "admin" | "public" {
  if (typeof window === "undefined") return "public";
  const pathname = window.location.pathname;
  return pathname === "/admin" || pathname.startsWith("/admin/") ? "admin" : "public";
}

function locationStorageKey() {
  return getLocationScope() === "admin" ? ADMIN_STORAGE_KEY : PUBLIC_STORAGE_KEY;
}
const CHANGE_EVENT = "barberbookings:location-change";

export function getActiveLocationId() {
  if (typeof window === "undefined") return null;
  try {
    const value = Number(window.localStorage.getItem(locationStorageKey()));
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch { return null; }
}

export function setActiveLocationId(locationId: number | null) {
  if (typeof window === "undefined") return;
  try {
    const key = locationStorageKey();
    if (locationId === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(locationId));
  } catch {
    // Storage restrictions must not prevent navigation or booking.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function useActiveLocationId() {
  return useSyncExternalStore(subscribe, getActiveLocationId, () => null);
}

export function locationHeaders(locationId: number | null | undefined) {
  return { "X-Location-Id": locationId == null ? "" : String(locationId) };
}
