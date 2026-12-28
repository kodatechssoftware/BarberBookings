import { toast } from "@/hooks/use-toast";

let dismissPrevious: (() => void) | undefined;

export function clearMoveFeedback() {
  dismissPrevious?.();
  dismissPrevious = undefined;
}

export function showMoveFeedback(title: string, description?: string) {
  clearMoveFeedback();
  dismissPrevious = toast({ title, description, duration: description ? 3500 : 2200 }).dismiss;
}
