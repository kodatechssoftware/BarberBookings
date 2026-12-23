import { Clock3 } from "lucide-react";
import { cn } from "@/lib/utils";

export function formatServiceDuration(minutes: number) {
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!hours) return `${total} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export function ServiceDuration({ minutes, className }: { minutes: number; className?: string }) {
  return (
    <span className={cn("service-duration inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold leading-5 tabular-nums text-foreground", className)}>
      <Clock3 aria-hidden="true" className="h-4 w-4 shrink-0" />
      {formatServiceDuration(minutes)}
    </span>
  );
}
