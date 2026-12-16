import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";
import { appointmentReceiptHref, type AppointmentReceiptLink as ReceiptLink } from "@shared/appointment-receipts";

export function AppointmentReceiptLink({ kind, id, locationId }: {
  kind: "appointments" | "appointment-requests"; id: number; locationId?: number;
}) {
  const [url, setUrl] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirmRotation, setConfirmRotation] = useState(false);
  const headers = locationHeaders(locationId);
  const { data: enabled } = useQuery({
    queryKey: ["appointment-receipt-availability", locationId],
    enabled: Boolean(locationId),
    queryFn: async () => {
      const response = await apiFetch("/api/appointment-receipts/availability", { headers });
      return response.ok && (await response.json()).enabled === true;
    },
  });
  if (!enabled) return null;

  async function getLink(rotate: boolean) {
    setBusy(true);
    setMessage("");
    try {
      const response = await apiRequest("POST", `/api/admin/${kind}/${id}/receipt-link`, { rotate }, { headers });
      const link: ReceiptLink = await response.json();
      const href = new URL(appointmentReceiptHref(link.token), window.location.origin).href;
      setUrl(href);
      setReference(link.reference);
      setConfirmRotation(false);
      try {
        await navigator.clipboard.writeText(href);
        setMessage("Ligação copiada.");
      } catch {
        setMessage("Pode copiar a ligação no campo abaixo.");
      }
    } catch {
      setMessage("Não foi possível obter a ligação de consulta.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-2 rounded-xl border border-border p-3 text-sm print:hidden">
    <h3 className="font-semibold">Ligação de consulta da cliente</h3>
    <p className="text-muted-foreground">Partilhe-a apenas com a cliente. A ligação permite consultar o pedido ou a marcação.</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void getLink(false)}>Copiar ligação</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmRotation(true)}>Substituir ligação</Button>
    </div>
    {confirmRotation && <div className="space-y-2">
      <p>Ao substituir a ligação, a anterior deixa de funcionar.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => void getLink(true)}>Confirmar substituição</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmRotation(false)}>Cancelar</Button>
      </div>
    </div>}
    {message && <p role="status">{message}</p>}
    {url && <>
      <p>Referência da marcação <span className="font-mono">{reference}</span></p>
      <Input readOnly value={url} aria-label="Ligação de consulta da cliente" onFocus={(event) => event.target.select()} />
    </>}
  </section>;
}
