import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export function BookingDetails({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group text-[13px] leading-[1.4] text-muted-foreground [overflow-wrap:anywhere]">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-sm font-semibold text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 group-open:rotate-180" />
      </summary>
      <div className="space-y-1 pb-1">{children}</div>
    </details>
  );
}
