import { useLayoutEffect, useRef } from "react";

export function confirmDiscard(changed: boolean) {
  return !changed || window.confirm("Há alterações por guardar. Pretende descartá-las?");
}

// Drafts use immutable updates. Compare only on dismissal, never on every keystroke.
export function useDiscardGuard<T>(open: boolean, draft: T) {
  const initial = useRef<T | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) initial.current = undefined;
    else if (initial.current === undefined) initial.current = draft;
  }, [open, draft]);

  return () => confirmDiscard(open && initial.current !== undefined
    && JSON.stringify(initial.current) !== JSON.stringify(draft));
}

// These catalogue fields are uncontrolled. Compare with the values from the same
// dialog, not the last key pressed (undo must also clear the warning).
export function editedFieldsChanged(selector: string) {
  const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(selector);
  return Array.from(fields).some(field => {
    if (field.type === "file") return false;
    return field.type === "color"
      ? field.value.toLowerCase() !== field.defaultValue.toLowerCase()
      : field.value !== field.defaultValue;
  });
}
