import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { ServiceCatalogueItem } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { moneyInputToCents } from "@/lib/money-input";
import { useActiveLocationId } from "@/lib/location-context";
import { useBusinessCopy } from "@/business/use-business-copy";
import { useBusinessConfig } from "@/business/use-business-config";
import { formatBusinessCopy } from "@shared/business/copy/types";

type Props = {
  locationName?: string;
  onChanged?: () => void;
};

export function AssociateServiceDialog({ locationName, onChanged }: Props) {
  const activeLocationId = useActiveLocationId();
  const { toast } = useToast();
  const adminCopy = useBusinessCopy().admin;
  const businessConfig = useBusinessConfig();
  const copy = adminCopy.services;
  const locationLabel = locationName || copy.associateLocationFallback;
  const [open, setOpen] = useState(false);
  const [serviceId, setServiceId] = useState("");
  const [price, setPrice] = useState("");
  const [duration, setDuration] = useState("");
  const [bufferBefore, setBufferBefore] = useState("0");
  const [bufferAfter, setBufferAfter] = useState("0");
  const [isSaving, setIsSaving] = useState(false);
  const savingRef = useRef(false);
  const { data: available = [], isLoading, isError } = useQuery<ServiceCatalogueItem[]>({
    queryKey: ["/api/admin/services/available", { locationId: activeLocationId }],
    enabled: open && activeLocationId !== null,
  });
  const selected = useMemo(
    () => available.find((service) => String(service.id) === serviceId),
    [available, serviceId],
  );

  useEffect(() => {
    if (!selected) return;
    setPrice(((selected.basePrice ?? selected.price) / 100).toFixed(2).replace(".", ","));
    setDuration(String(selected.baseDuration ?? selected.duration));
    setBufferBefore("0");
    setBufferAfter("0");
  }, [selected]);

  const reset = () => {
    setServiceId("");
    setPrice("");
    setDuration("");
    setBufferBefore("0");
    setBufferAfter("0");
  };

  const submit = async () => {
    if (savingRef.current || !selected) return;
    const priceOverride = moneyInputToCents(price);
    const durationOverride = Number(duration);
    const bufferBeforeMinutes = Number(bufferBefore);
    const bufferAfterMinutes = Number(bufferAfter);
    if (priceOverride === null || !Number.isInteger(durationOverride) || durationOverride <= 0 || durationOverride > 720
      || !Number.isInteger(bufferBeforeMinutes) || bufferBeforeMinutes < 0 || bufferBeforeMinutes > 720
      || !Number.isInteger(bufferAfterMinutes) || bufferAfterMinutes < 0 || bufferAfterMinutes > 720) {
      toast({ title: copy.associateInvalidTitle, description: copy.associateInvalidDescription, variant: "destructive" });
      return;
    }
    savingRef.current = true;
    setIsSaving(true);
    try {
      await apiRequest("POST", "/api/admin/service-locations", {
        serviceId: selected.id,
        priceOverride,
        durationOverride,
        ...(businessConfig.features.preparationBuffers ? { bufferBeforeMinutes, bufferAfterMinutes } : {}),
        isActive: true,
      });
      await queryClient.invalidateQueries({ queryKey: ["/api/services"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/admin/services/available"] });
      onChanged?.();
      setOpen(false);
      reset();
      toast({
        title: copy.associateSuccessTitle,
        description: formatBusinessCopy(copy.associateSuccessDescription, { location: locationLabel }),
      });
    } catch (error: any) {
      toast({ title: adminCopy.common.errorTitle, description: error?.message || copy.associateError, variant: "destructive" });
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (!next && savingRef.current) return;
      setOpen(next);
      if (!next) reset();
    }}>
      <DialogTrigger asChild>
        <Button variant="outline" size="md" className="gap-2">
          <Plus aria-hidden="true" className="h-4 w-4" /> {copy.associateTrigger}
        </Button>
      </DialogTrigger>
      <DialogContent size="md" scroll="content" mobileViewportAware>
        <DialogHeader>
          <DialogTitle>{formatBusinessCopy(copy.associateTitle, { location: locationLabel })}</DialogTitle>
          <DialogDescription>{copy.associateDescription}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <div className="space-y-2">
            <Select value={serviceId} onValueChange={setServiceId} disabled={isLoading || isSaving}>
              <Field label={copy.associateServiceAria}>
                <SelectTrigger controlSize="md">
                  <SelectValue placeholder={isLoading ? copy.associateLoadingPlaceholder : copy.associateSelectPlaceholder} />
                </SelectTrigger>
              </Field>
              <SelectContent>
                {available.map((service) => (
                  <SelectItem key={service.id} value={String(service.id)}>{service.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {isError && <Alert variant="destructive" role="alert"><AlertDescription>{copy.associateLoadError}</AlertDescription></Alert>}
            {!isLoading && !isError && available.length === 0 && (
              <p className="text-sm text-muted-foreground">{copy.associateEmpty}</p>
            )}
          </div>
          {selected && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={copy.associatePriceLabel} help={formatBusinessCopy(copy.associateBasePrice, {
                  price: ((selected.basePrice ?? selected.price) / 100).toFixed(2),
                })}>
                <Input id="associate-service-price" controlSize="md" inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
              </Field>
              <Field label={copy.associateDurationLabel} help={formatBusinessCopy(copy.associateBaseDuration, {
                  duration: selected.baseDuration ?? selected.duration,
                })}>
                <Input id="associate-service-duration" controlSize="md" type="number" min={1} max={720} value={duration} onChange={(event) => setDuration(event.target.value)} />
              </Field>
              {businessConfig.features.preparationBuffers && (
                <>
                  <Field label={copy.associateBufferBeforeLabel}>
                    <Input id="associate-service-buffer-before" controlSize="md" type="number" min={0} max={720} value={bufferBefore} onChange={(event) => setBufferBefore(event.target.value)} aria-describedby="associate-service-buffer-help" />
                  </Field>
                  <Field label={copy.associateBufferAfterLabel}>
                    <Input id="associate-service-buffer-after" controlSize="md" type="number" min={0} max={720} value={bufferAfter} onChange={(event) => setBufferAfter(event.target.value)} aria-describedby="associate-service-buffer-help" />
                  </Field>
                  <p id="associate-service-buffer-help" className="text-sm text-muted-foreground sm:col-span-2">{copy.buffersHelp}</p>
                </>
              )}
            </div>
          )}
          <Button className="w-full" size="md" loading={isSaving} loadingLabel={copy.associatePending} disabled={!selected || isLoading} onClick={submit}>
            {copy.associateAction}
          </Button>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
