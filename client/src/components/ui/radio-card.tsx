import * as React from "react"
import * as RadioPrimitive from "@radix-ui/react-radio-group"
import { cn } from "@/lib/utils"

export { RadioGroup as RadioCardGroup } from "./radio-group"

/** Card content is phrasing content (spans, icons, images), without nested actions. */
export const RadioCard = React.forwardRef<React.ElementRef<typeof RadioPrimitive.Item>, React.ComponentPropsWithoutRef<typeof RadioPrimitive.Item>>(
  ({ className, children, ...props }, ref) => <RadioPrimitive.Item {...props} ref={ref}
    className={cn("ui-choice rounded-panel border border-control-border bg-card p-4 text-left text-card-foreground transition-colors hover:bg-surface-hover data-[state=checked]:border-action data-[state=checked]:bg-action/10 disabled:cursor-not-allowed disabled:opacity-60", className)}>
    {children}
  </RadioPrimitive.Item>,
)
RadioCard.displayName = "RadioCard"
