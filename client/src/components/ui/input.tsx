import * as React from "react"

import { cn } from "@/lib/utils"
import { controlVariants, type ControlSize } from "./control-styles"

export type InputProps = React.ComponentProps<"input"> & { controlSize?: ControlSize; invalid?: boolean }
const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, controlSize, invalid, ...props }, ref) => {
    return (
      <input
        type={type}
        aria-invalid={invalid || undefined}
        className={cn(
          controlVariants({ controlSize }),
          "file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
