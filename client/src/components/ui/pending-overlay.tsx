import { type ReactNode, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { Spinner } from "./spinner";

export type PendingOverlayProps = {
  active: boolean;
  label: string;
  delayMs?: number;
  visual?: ReactNode;
  className?: string;
};

/** Presentation only. The owner must lock submission and dismissal immediately. */
export function PendingOverlay({ active, label, delayMs = 180, visual, className }: PendingOverlayProps) {
  const [visible, setVisible] = useState(active && delayMs <= 0);
  useEffect(() => {
    if (!active) { setVisible(false); return; }
    if (delayMs <= 0) { setVisible(true); return; }
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [active, delayMs]);
  if (!active || !visible) return null;
  return <div role="status" aria-live="polite" aria-label={label} data-testid="mutation-pending-overlay"
    className={cn("absolute inset-0 z-[var(--layer-pending)] flex min-h-40 items-center justify-center overflow-hidden rounded-[inherit] bg-background/95 px-4 text-center text-foreground backdrop-blur-sm", className)}>
    <div className="flex max-w-full flex-col items-center gap-4">
      <div aria-hidden="true">{visual ?? <Spinner size="lg" />}</div>
      <p className="break-words text-sm font-semibold">{label}</p>
    </div>
  </div>;
}
