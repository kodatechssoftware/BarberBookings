import * as React from "react"
import * as TabsPrimitive from "@radix-ui/react-tabs"
import { cn } from "@/lib/utils"

const Tabs = TabsPrimitive.Root

const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> & { overflow?: "visible" | "scroll" }
>(({ className, overflow = "visible", ...props }, ref) => (
  <TabsPrimitive.List
    {...props}
    ref={ref}
    data-ui="tabs-list"
    data-overflow={overflow}
    className={cn("ui-tabs-list inline-flex max-w-full items-center gap-1 rounded-panel border border-border bg-muted p-1 text-muted-foreground", overflow === "scroll" ? "w-full justify-start" : "justify-center", className)}
  />
))
TabsList.displayName = TabsPrimitive.List.displayName

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    {...props}
    ref={ref}
    className={cn("ui-tab inline-flex h-[var(--control-height-md)] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control border border-transparent px-3 text-sm font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 data-[state=active]:border-action data-[state=active]:bg-control data-[state=active]:text-action-link", className)}
  />
))
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content {...props} ref={ref} className={cn("ui-tab-panel mt-2", className)} />
))
TabsContent.displayName = TabsPrimitive.Content.displayName

export { Tabs, TabsList, TabsTrigger, TabsContent }
