import type { ReactElement } from "react";
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "./alert-dialog";
import { buttonVariants } from "./button";

/** Immediate-close confirmation, matching the existing Admin contract.
 * The caller owns asynchronous work, duplicate guards and error reporting.
 * Workflows that must retain the dialog on failure use a controlled Dialog.
 */
export function ConfirmAction({ children, title, description, confirmLabel = "Confirmar", cancelLabel = "Voltar", intent = "primary", onConfirm }: {
  children: ReactElement;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  intent?: "primary" | "destructive";
  onConfirm: () => void | Promise<void>;
}) {
  return <AlertDialog>
    <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{description}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{cancelLabel}</AlertDialogCancel>
        <AlertDialogAction className={buttonVariants({ variant: intent })} onClick={() => void onConfirm()}>{confirmLabel}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
