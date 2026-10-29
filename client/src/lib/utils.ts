import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// Keep custom Tailwind radius roles in the same conflict group as rounded-md,
// rounded-full and arbitrary radii, so the explicit variant wins predictably.
const twMerge = extendTailwindMerge({
  extend: { theme: { borderRadius: ["control", "panel", "dialog"] } },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
