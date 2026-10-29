import { type SyntheticEvent } from "react";
import { resolveLocationLogoUrl } from "@/lib/branding";
import { useBusinessBranding } from "@/business/use-business-branding";
import { PendingOverlay, type PendingOverlayProps } from "@/components/ui/pending-overlay";

function handleLogoLoadError(event: SyntheticEvent<HTMLImageElement>, fallbackLogoUrl: string) {
  const image = event.currentTarget;
  if (image.dataset.fallbackApplied !== "true") {
    image.dataset.fallbackApplied = "true";
    image.src = fallbackLogoUrl;
  } else image.hidden = true;
}

export function BrandedPendingOverlay({ logoUrl, label = "A processar...", ...props }:
  Omit<PendingOverlayProps, "visual" | "label"> & { logoUrl?: string | null; label?: string }) {
  const branding = useBusinessBranding();
  const resolvedLogoUrl = resolveLocationLogoUrl(logoUrl, branding.logoUrl);
  return <PendingOverlay {...props} label={label} visual={
    <div className="relative flex h-20 w-20 shrink-0 items-center justify-center">
      <span aria-hidden="true" className="ui-spinner absolute inset-0 animate-spin rounded-full border-2 border-border border-r-action border-t-action" />
      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-card text-lg font-bold text-action-link shadow-raised">
        {branding.name.trim().charAt(0).toUpperCase() || "B"}
      </div>
      <img key={resolvedLogoUrl} src={resolvedLogoUrl} alt="" onError={event => handleLogoLoadError(event, branding.logoUrl)}
        className="absolute h-14 w-14 rounded-full bg-card object-contain shadow-raised" />
    </div>
  } />;
}
