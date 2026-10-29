import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Spinner } from "./spinner"

const primary = "bg-action text-action-foreground hover:bg-action-hover"
const brand = "ui-button-brand rounded-[var(--radius-pill)] bg-action text-action-foreground font-bold hover:bg-action-hover"

export const buttonVariants = cva(
  "ui-button inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-control text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary,
        brand,
        destructive: "bg-danger text-danger-foreground hover:bg-danger-hover",
        outline: "border border-control-border bg-control text-control-foreground hover:bg-surface-hover",
        secondary: "bg-secondary text-secondary-foreground hover:bg-surface-hover",
        ghost: "hover:bg-surface-hover hover:text-foreground",
        link: "text-action-link underline-offset-4 hover:underline",
      },
      size: {
        default: "h-[var(--control-height-compat)] px-[var(--button-padding)] py-2",
        sm: "h-[var(--control-height-sm)] px-3",
        md: "h-[var(--control-height-md)] px-[var(--button-padding)] py-2",
        lg: "h-[var(--control-height-lg)] px-8 text-base",
        icon: "h-[var(--control-height-compat)] w-[var(--control-height-compat)] p-0",
      },
    },
    defaultVariants: { variant: "primary", size: "default" },
  },
)

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean
  loading?: boolean
  /** Optional visible busy copy. The accessible name stays stable. */
  loadingLabel?: string
}

function ButtonContent({ children, loading, loadingLabel }: Pick<ButtonProps, "children" | "loading" | "loadingLabel">) {
  return <>
    <span className={cn("inline-flex items-center justify-center gap-2", loading && "opacity-0")}>{children}</span>
    {loading && <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center gap-2"><Spinner size="sm" />{loadingLabel}</span>}
  </>
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading = false, loadingLabel, disabled, children, ...props }, ref) => {
    const blocked = disabled || loading
    if (asChild) {
      // Slot merges child handlers first. Guard the child itself so a disabled
      // link cannot run its own handler or navigate (including middle click).
      const child = React.Children.only(children) as React.ReactElement<React.HTMLAttributes<HTMLElement> & { href?: string }>
      const stop = (event: React.SyntheticEvent) => { event.preventDefault(); event.stopPropagation() }
      return <Slot {...props} ref={ref} className={cn("relative", buttonVariants({ variant, size }), className)}
        onClick={blocked ? stop : props.onClick} onClickCapture={blocked ? stop : props.onClickCapture}
        onAuxClick={blocked ? stop : props.onAuxClick} onAuxClickCapture={blocked ? stop : props.onAuxClickCapture}
        aria-busy={loading || undefined}>
        {React.cloneElement(child, blocked ? {
          "aria-disabled": true, tabIndex: -1, href: undefined,
          role: child.props.role ?? (child.type === "a" ? "link" : undefined),
          onClick: stop, onClickCapture: stop, onAuxClick: stop, onAuxClickCapture: stop,
          onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => { if (event.key === "Enter" || event.key === " ") stop(event) },
        } : {}, <ButtonContent loading={loading} loadingLabel={loadingLabel}>{child.props.children}</ButtonContent>)}
      </Slot>
    }
    return <button {...props} ref={ref} data-ui="button" disabled={blocked} aria-busy={loading || undefined}
      className={cn("relative", buttonVariants({ variant, size }), className)}><ButtonContent loading={loading} loadingLabel={loadingLabel}>{children}</ButtonContent></button>
  },
)
Button.displayName = "Button"

export type IconButtonProps = Omit<ButtonProps, "asChild" | "size" | "aria-label"> & {
  label: string
  size?: "sm" | "md" | "lg"
}
export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, size = "md", children, className, ...props }, ref) => <Button {...props} ref={ref}
    size={size} aria-label={label} className={cn("ui-icon-button aspect-square px-0", className)}>
    <span aria-hidden="true" className="flex items-center justify-center">{children}</span>
  </Button>,
)
IconButton.displayName = "IconButton"
