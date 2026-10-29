import { cva } from "class-variance-authority"

export type ControlSize = "sm" | "md" | "lg"
export const controlVariants = cva(
  "ui-control flex w-full rounded-control border border-control-border bg-control px-[var(--control-padding)] py-2 text-base text-control-foreground md:text-sm",
  { variants: { controlSize: {
    sm: "h-[var(--control-height-sm)]", md: "h-[var(--control-height-md)]", lg: "h-[var(--control-height-lg)]",
  } }, defaultVariants: { controlSize: "sm" } },
)
