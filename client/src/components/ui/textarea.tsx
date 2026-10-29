import * as React from "react"

import { cn } from "@/lib/utils"
import { controlVariants } from "./control-styles"

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea"> & { invalid?: boolean }
>(({ className, invalid, ...props }, ref) => {
  return (
    <textarea
      aria-invalid={invalid || undefined}
      className={cn(
        controlVariants({ controlSize: null }), "min-h-[80px]",
        className
      )}
      ref={ref}
      {...props}
    />
  )
})
Textarea.displayName = "Textarea"

export { Textarea }
