"use client"

import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { X } from "lucide-react"

import { cn } from "@/lib/utils"
import { IconButton } from "./button"

const Dialog = DialogPrimitive.Root

const DialogTrigger = DialogPrimitive.Trigger

const DialogPortal = DialogPrimitive.Portal

const DialogClose = DialogPrimitive.Close

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-[var(--layer-overlay)] bg-[hsl(var(--scrim))] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className
    )}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

type DialogContentProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  mobileViewportAware?: boolean
  size?: "sm" | "md" | "lg" | "xl"
  scroll?: "content" | "body"
  /** Defaults to the existing label while older screens migrate. */
  closeLabel?: string
}

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(({ className, children, mobileViewportAware = false, size = "md", scroll, closeLabel = "Close", ...props }, forwardedRef) => {
  const [contentNode, setContentNode] = React.useState<React.ElementRef<typeof DialogPrimitive.Content> | null>(null)
  const setContentRef = React.useCallback((node: React.ElementRef<typeof DialogPrimitive.Content> | null) => {
    setContentNode(node)
    if (typeof forwardedRef === "function") forwardedRef(node)
    else if (forwardedRef) forwardedRef.current = node
  }, [forwardedRef])

  React.useEffect(() => {
    if (!mobileViewportAware) return
    const content = contentNode
    if (!content) return

    let revealFrame = 0
    let revealTimer = 0
    let lastFocusedControl: HTMLElement | null = null
    const revealFocusedControl = () => {
      const reveal = () => {
        const focused = lastFocusedControl ?? document.activeElement
        if (focused instanceof HTMLElement && content.contains(focused)) {
          const contentRect = content.getBoundingClientRect()
          const focusedRect = focused.getBoundingClientRect()
          const visibleTop = contentRect.top + 16
          const visibleBottom = contentRect.bottom - 16
          if (focusedRect.bottom > visibleBottom) {
            content.scrollTop += focusedRect.bottom - visibleBottom
          } else if (focusedRect.top < visibleTop) {
            content.scrollTop -= visibleTop - focusedRect.top
          }
        }
      }
      window.cancelAnimationFrame(revealFrame)
      window.clearTimeout(revealTimer)
      revealFrame = window.requestAnimationFrame(reveal)
      revealTimer = window.setTimeout(reveal, 250)
    }
    const handleFocusIn = (event: FocusEvent) => {
      lastFocusedControl = event.target instanceof HTMLElement ? event.target : null
      revealFocusedControl()
    }
    const syncVisualViewport = () => {
      const viewport = window.visualViewport
      const height = Math.max(0, viewport?.height ?? window.innerHeight)
      const offsetTop = Math.max(0, viewport?.offsetTop ?? 0)
      content.style.setProperty("--dialog-visual-viewport-height", `${height}px`)
      content.style.setProperty("--dialog-visual-viewport-top", `${offsetTop}px`)
      revealFocusedControl()
    }

    const viewport = window.visualViewport
    syncVisualViewport()
    content.addEventListener("focusin", handleFocusIn)
    viewport?.addEventListener("resize", syncVisualViewport)
    viewport?.addEventListener("scroll", syncVisualViewport)
    window.addEventListener("resize", syncVisualViewport)
    window.addEventListener("orientationchange", syncVisualViewport)

    return () => {
      window.cancelAnimationFrame(revealFrame)
      window.clearTimeout(revealTimer)
      content.removeEventListener("focusin", handleFocusIn)
      viewport?.removeEventListener("resize", syncVisualViewport)
      viewport?.removeEventListener("scroll", syncVisualViewport)
      window.removeEventListener("resize", syncVisualViewport)
      window.removeEventListener("orientationchange", syncVisualViewport)
      content.style.removeProperty("--dialog-visual-viewport-height")
      content.style.removeProperty("--dialog-visual-viewport-top")
    }
  }, [contentNode, mobileViewportAware])

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={setContentRef}
        data-ui="dialog"
        data-mobile-viewport-aware={mobileViewportAware ? "true" : undefined}
        className={cn(
          "fixed left-[50%] top-[50%] z-[var(--layer-overlay)] grid w-[calc(100%-1rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-dialog border border-card-border bg-card p-6 text-card-foreground shadow-modal duration-overlay data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%]",
          { sm: "max-w-sm", md: "max-w-lg", lg: "max-w-3xl", xl: "max-w-5xl" }[size],
          scroll && "max-h-[calc(100dvh-2rem)]",
          scroll === "content" && "overflow-y-auto",
          scroll === "body" && "grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden",
          mobileViewportAware && "top-[calc(var(--dialog-visual-viewport-top,0px)+max(0.5rem,env(safe-area-inset-top)))] max-h-[calc(var(--dialog-visual-viewport-height,100dvh)-max(1rem,env(safe-area-inset-top))-max(1rem,env(safe-area-inset-bottom)))] translate-y-0 overscroll-contain pb-[max(1.5rem,env(safe-area-inset-bottom))] touch-pan-y sm:top-[50%] sm:max-h-[90vh] sm:translate-y-[-50%] sm:pb-6",
          className
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close asChild>
          <IconButton type="button" label={closeLabel} variant="ghost" size="sm" className="absolute right-2 top-2">
            <X className="h-4 w-4" />
          </IconButton>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  )
})
DialogContent.displayName = DialogPrimitive.Content.displayName

const DialogBody = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => <div {...props} ref={ref} className={cn("min-h-0 overflow-y-auto overscroll-contain p-1", className)} />,
)
DialogBody.displayName = "DialogBody"

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col space-y-1.5 pr-6 text-center sm:text-left",
      className
    )}
    {...props}
  />
)
DialogHeader.displayName = "DialogHeader"

const DialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
      className
    )}
    {...props}
  />
)
DialogFooter.displayName = "DialogFooter"

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      "font-body text-lg font-semibold leading-tight tracking-tight",
      className
    )}
    {...props}
  />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
