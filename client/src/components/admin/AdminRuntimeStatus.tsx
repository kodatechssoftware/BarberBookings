import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";

type AdminRuntimeStatusData = { buildSha: string | null; externalSendingDisabled: boolean };

export function AdminRuntimeStatus() {
  const { data } = useQuery<AdminRuntimeStatusData>({
    queryKey: ["/api/admin/runtime-status"],
    queryFn: async () => {
      const response = await apiFetch("/api/admin/runtime-status");
      if (!response.ok) throw new Error("Estado indisponível");
      return response.json();
    },
    staleTime: 60_000,
    retry: false,
  });
  if (!data) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label="Estado da aplicação">
      {data.buildSha && <span title={data.buildSha} data-testid="admin-build-version">Versão {data.buildSha.slice(0, 8)}</span>}
      {data.externalSendingDisabled && <span className="font-medium text-amber-400" role="status">Envios externos desligados</span>}
    </div>
  );
}