import type { HomeDataPreloadKey } from "@/lib/home-data-preload-types";
import type { ShopLocation } from "@shared/locations";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

// The home page may already be loading the default shop without a location
// header. Only share that public query after the default id has been verified.
export function publicCatalogueKey(client: QueryClient, path: string, params: {
  locationId: number | null; scope: "public" | "admin"; includeHidden?: boolean; includeSpecialHours?: boolean;
}): QueryKey {
  const key = [path, params];
  if (!params.locationId || params.scope !== "public" || params.includeHidden) return key;
  if (client.getQueryState(key)?.data !== undefined) return key;
  const homeKey = [path, { ...params, locationId: null }];
  const home = client.getQueryState(homeKey);
  if (!home || home.isInvalidated || home.status === "error" || (home.data === undefined && home.fetchStatus !== "fetching")) return key;
  const locations = client.getQueryData<ShopLocation[]>(["/api/locations?purpose=booking"]);
  return locations?.some(l => l.isDefault && l.isActive && l.id === params.locationId) ? homeKey : key;
}

export function takeHomeDataPreload<T>(key: HomeDataPreloadKey, locationId: number | null | undefined) {
  if (typeof window === "undefined") return undefined;
  const state = window.__barberBookingsHomeDataPreload;
  if (!state || state.locationId !== (locationId ?? null)) return undefined;
  const request = state.requests[key];
  if (!request) return undefined;

  // The preload belongs to the first render only. Invalidations and retries
  // must perform a fresh read instead of replaying the startup snapshot.
  delete state.requests[key];
  return request.then((result) => {
    if (!result.ok) {
      const error = new Error(result.message) as Error & { status?: number };
      error.status = result.status;
      throw error;
    }
    return result.data as T;
  });
}
