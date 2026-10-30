import * as React from "react"
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group"
import { cn } from "@/lib/utils"

/** A persistent, single-choice view setting. Use Tabs when rendering tab panels. */
export const SegmentedControl = React.forwardRef<
  React.ElementRef<typeof RadioGroupPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Root>
>(({ className, orientation = "horizontal", ...props }, ref) => (
  <RadioGroupPrimitive.Root {...props} ref={ref} orientation={orientation}
    className={cn("inline-flex gap-1 rounded-control border border-border bg-muted p-1", className)} />
))
SegmentedControl.displayName = "SegmentedControl"

export const SegmentedControlItem = React.forwardRef<
  React.ElementRef<typeof RadioGroupPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Item>
>(({ className, ...props }, ref) => (
  <RadioGroupPrimitive.Item {...props} ref={ref}
    className={cn("ui-segment inline-flex h-[var(--control-height-md)] min-w-max flex-1 items-center justify-center whitespace-nowrap rounded-control border border-transparent px-3 text-sm font-medium text-foreground hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-action data-[state=checked]:font-semibold data-[state=checked]:text-action-foreground", className)} />
))
SegmentedControlItem.displayName = "SegmentedControlItem"
