import { Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"

export function Spinner({ label, size = "md", className }: {
  label?: string
  size?: "sm" | "md" | "lg"
  className?: string
}) {
  return <span role={label ? "status" : undefined} aria-hidden={label ? undefined : true}
    className={cn("inline-flex shrink-0 items-center gap-2", className)}>
    <Loader2 aria-hidden="true" className={cn("ui-spinner animate-spin", { sm: "h-4 w-4", md: "h-5 w-5", lg: "h-8 w-8" }[size])} />
    {label && <span className="sr-only">{label}</span>}
  </span>
}
