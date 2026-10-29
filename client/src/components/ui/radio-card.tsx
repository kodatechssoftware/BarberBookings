import * as React from "react"
import * as RadioPrimitive from "@radix-ui/react-radio-group"
import { Check } from "lucide-react"
import { cn } from "@/lib/utils"

export { RadioGroup as RadioCardGroup } from "./radio-group"

/** Card content is phrasing content (spans, icons, images), without nested actions. */
type RadioCardProps = React.ComponentPropsWithoutRef<typeof RadioPrimitive.Item> & {
  variant?: "standard" | "media"
}

export const RadioCard = React.forwardRef<React.ElementRef<typeof RadioPrimitive.Item>, RadioCardProps>(
  ({ className, children, variant = "standard", ...props }, ref) => <RadioPrimitive.Item {...props} ref={ref}
    className={cn("ui-choice rounded-panel border border-control-border bg-card text-left text-card-foreground transition-colors hover:bg-surface-hover data-[state=checked]:border-action data-[state=checked]:bg-action/10 disabled:cursor-not-allowed disabled:opacity-60",
      variant === "media" ? "overflow-hidden p-0" : "p-4", className)}>
    {children}
  </RadioPrimitive.Item>,
)
RadioCard.displayName = "RadioCard"

/** Optional non-color indication of the selected value. Position in the composition. */
export const RadioCardIndicator = React.forwardRef<React.ElementRef<typeof RadioPrimitive.Indicator>, React.ComponentPropsWithoutRef<typeof RadioPrimitive.Indicator>>(
  ({ className, ...props }, ref) => <RadioPrimitive.Indicator {...props} ref={ref} aria-hidden="true"
    className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-selected p-1.5 text-selected-foreground", className)}>
    <Check className="h-4 w-4" />
  </RadioPrimitive.Indicator>,
)
RadioCardIndicator.displayName = "RadioCardIndicator"
