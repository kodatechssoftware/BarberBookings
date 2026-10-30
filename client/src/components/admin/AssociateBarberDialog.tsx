import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useActiveLocationId } from "@/lib/location-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useBusinessCopy } from "@/business/use-business-copy";

export function AssociateBarberDialog() {
  const copy = useBusinessCopy().admin.team;
  const [open, setOpen] = useState(false);
  const [barberId, setBarberId] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const locationId = useActiveLocationId();
  const { toast } = useToast();
  const { data: barbers = [], isLoading, isError } = useQuery<Array<{ id: number; name: string }>>({
    queryKey: ["/api/admin/available-barbers", { locationId }], enabled: open, staleTime: 0,
  });
  async function associate() {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await apiRequest("POST", "/api/admin/location-barbers", { barberId: Number(barberId) });
      await Promise.all(["/api/barbers", "/api/account/locations", "/api/locations?purpose=booking", "/api/admin/available-barbers", "/api/admin/audit-logs"]
        .map((path) => queryClient.invalidateQueries({ queryKey: [path] })));
      setOpen(false);
      setBarberId("");
      toast({ title: copy.associateSuccessTitle, description: copy.associateSuccessDescription });
    } catch (error) {
      toast({ title: copy.associateErrorTitle, description: error instanceof Error ? error.message : copy.associateErrorFallback, variant: "destructive" });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  return <Dialog open={open} onOpenChange={(nextOpen) => {
    if (!nextOpen && savingRef.current) return;
    setOpen(nextOpen);
  }}>
    <DialogTrigger asChild><Button variant="outline" size="md">{copy.associateTrigger}</Button></DialogTrigger>
    <DialogContent size="md" scroll="content" mobileViewportAware>
      <DialogHeader><DialogTitle>{copy.associateTitle}</DialogTitle>
        <DialogDescription>{copy.associateDescription}</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4">
        {isLoading ? <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner size="sm" />{copy.associateLoading}</div> : isError ?
          <Alert variant="destructive" role="alert"><AlertDescription>{copy.associateLoadError}</AlertDescription></Alert> : barbers.length === 0 ?
          <p className="text-sm text-muted-foreground">{copy.associateEmpty}</p> :
          <Select value={barberId} onValueChange={setBarberId}>
            <Field label={copy.associateAria}>
              <SelectTrigger controlSize="md"><SelectValue placeholder={copy.associatePlaceholder} /></SelectTrigger>
            </Field>
            <SelectContent>{barbers.map((barber) => <SelectItem key={barber.id} value={String(barber.id)}>{barber.name}</SelectItem>)}</SelectContent>
          </Select>}
        <Button size="md" className="w-full" disabled={!barberId} loading={saving} loadingLabel={copy.associatePending} onClick={associate}>{copy.associateAction}</Button>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}
