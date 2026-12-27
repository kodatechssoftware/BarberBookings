import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/client-api-contract";
import type { CreateServiceRequest } from "@shared/routes";
import { apiFetch } from "@/lib/api";
import { getLocationScope, locationHeaders, useActiveLocationId } from "@/lib/location-context";
import { publicCatalogueKey, takeHomeDataPreload } from "@/lib/home-data-preload";

export function useServices(options?: { enabled?: boolean; includeHidden?: boolean; locationId?: number }) {
  const activeLocationId = useActiveLocationId();
  const scope = getLocationScope();
  const locationId = options?.locationId ?? activeLocationId;
  return useQuery({
    queryKey: publicCatalogueKey(useQueryClient(), api.services.list.path, { includeHidden: options?.includeHidden ?? false, locationId, scope }),
    enabled: options?.enabled ?? true,
    queryFn: async () => {
      const preloaded = scope === "public" && !options?.includeHidden
        ? takeHomeDataPreload<unknown>("services", locationId)
        : undefined;
      if (preloaded) return api.services.list.responses[200].parse(await preloaded);
      const url = options?.includeHidden
        ? `${api.services.list.path}?includeHidden=true`
        : api.services.list.path;
      const res = await apiFetch(url, {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache", ...locationHeaders(locationId) },
            credentials: scope === "public" ? "omit" : "include",
      });
      if (!res.ok) throw new Error("Failed to fetch services");
      return api.services.list.responses[200].parse(await res.json());
    },
    retry: 2,
    retryDelay: 800,
  });
}

export function useCreateService() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: CreateServiceRequest) => {
      const res = await apiFetch(api.services.create.path, {
        method: api.services.create.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error("Failed to create service");
      return api.services.create.responses[201].parse(await res.json());
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [api.services.list.path] }),
  });
}
