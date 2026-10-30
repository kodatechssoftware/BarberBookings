import * as React from "react"
import { cn } from "@/lib/utils"

/** Layout only: filter values, options, query timing and reset policies belong to the feature. */
export const FilterBar = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & {
  label: string
  surface?: "panel" | "plain"
}>(({ label, surface = "panel", className, ...props }, ref) => (
  <div {...props} ref={ref} role="group" aria-label={label}
    className={cn("grid min-w-0 gap-3 sm:flex sm:flex-wrap sm:items-end", surface === "panel" && "rounded-panel border border-border bg-card p-3", className)} />
))
FilterBar.displayName = "FilterBar"
