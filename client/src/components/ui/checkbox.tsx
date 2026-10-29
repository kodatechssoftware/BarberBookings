import * as React from "react"
import * as CheckboxPrimitive from "@radix-ui/react-checkbox"
import { Check, Minus } from "lucide-react"

import { cn } from "@/lib/utils"

const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      "ui-check peer h-4 w-4 shrink-0 rounded-sm border border-control-border ring-offset-background  disabled:cursor-not-allowed disabled:opacity-50 data-[state=indeterminate]:bg-action data-[state=indeterminate]:text-action-foreground data-[state=checked]:bg-action data-[state=checked]:text-action-foreground",
      className
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      className={cn("flex items-center justify-center text-current")}
    >
      <Check aria-hidden="true" className="ui-check-mark h-4 w-4" /><Minus aria-hidden="true" className="ui-check-mixed h-4 w-4" />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
))
Checkbox.displayName = CheckboxPrimitive.Root.displayName

export { Checkbox }
