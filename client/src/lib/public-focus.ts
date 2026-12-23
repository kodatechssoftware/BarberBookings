import type { FocusEvent } from "react";

// WebKit can leave the tab target behind a fixed header or move focus into an
// off-screen map without firing focusin on the iframe in the parent document.
export function revealPublicFocus(event: FocusEvent<HTMLElement>) {
  if (event.type === "blur" && event.relatedTarget) return;
  const root = event.currentTarget;
  requestAnimationFrame(() => {
    const target = document.activeElement;
    if (!(target instanceof HTMLElement) || !root.contains(target)) return;
    if (!(target instanceof HTMLIFrameElement) && !target.matches(":focus-visible")) return;
    const header = root.querySelector("[data-public-header]");
    if (!header || header.contains(target)) return;
    const top = Math.max(0, header.getBoundingClientRect().bottom) + 8;
    const actions = root.querySelector(".booking-next")?.closest("[data-testid='booking-actions']");
    const bottom = actions && getComputedStyle(actions).position === "fixed" && !actions.contains(target)
      ? actions.getBoundingClientRect().top - 8 : window.innerHeight - 8;
    const rect = target.getBoundingClientRect();
    if (rect.top < top) window.scrollBy(0, rect.top - top);
    else if (rect.bottom > bottom) window.scrollBy(0, Math.min(rect.top - top, rect.bottom - bottom));
  });
}
