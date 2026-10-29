import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "whitespace-nowrap inline-flex items-center rounded-control border px-2.5 py-0.5 text-xs font-semibold",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-action text-action-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        destructive:
          "border-transparent bg-danger text-danger-foreground",

        outline: "border-border text-foreground",
        success: "border-feedback-success/30 bg-feedback-success/10 text-feedback-success",
        warning: "border-feedback-warning/30 bg-feedback-warning/10 text-feedback-warning",
        danger: "border-feedback-danger/30 bg-feedback-danger/10 text-feedback-danger",
        info: "border-feedback-info/30 bg-feedback-info/10 text-feedback-info",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants }
