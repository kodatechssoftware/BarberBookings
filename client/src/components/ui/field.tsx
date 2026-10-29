import * as React from "react"
import { Label } from "./label"
import { cn } from "@/lib/utils"

type ControlProps = { id?: string; required?: boolean; "aria-describedby"?: string; "aria-invalid"?: React.AriaAttributes["aria-invalid"] }
export type FieldProps = {
  id?: string
  label: React.ReactNode
  help?: React.ReactNode
  error?: React.ReactNode
  required?: boolean
  children: React.ReactElement<ControlProps>
  className?: string
}

/** One labelable control. For Radix Select, put Field around SelectTrigger. */
export function Field({ id, label, help, error, required, children, className }: FieldProps) {
  const generatedId = React.useId()
  const controlId = children.props.id ?? id ?? generatedId
  const description = [children.props["aria-describedby"], help ? `${controlId}-help` : null, error ? `${controlId}-error` : null].filter(Boolean).join(" ") || undefined
  return <div data-ui="field" className={cn("grid gap-[var(--field-gap)]", className)}>
    <Label htmlFor={controlId} className="ui-field-label">{label}{required && <span aria-hidden="true"> *</span>}</Label>
    {React.cloneElement(children, { id: controlId, required: required ?? children.props.required,
      "aria-invalid": error ? true : children.props["aria-invalid"], "aria-describedby": description })}
    {help && <p id={`${controlId}-help`} className="text-sm text-muted-foreground">{help}</p>}
    {error && <p id={`${controlId}-error`} className="text-sm text-feedback-danger">{error}</p>}
  </div>
}
