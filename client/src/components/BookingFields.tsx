import { lazy, Suspense, type ComponentProps } from "react";
import type { CalendarProps } from "@/components/ui/calendar";

const CalendarField = lazy(() => import("@/components/ui/calendar").then(m => ({ default: m.Calendar })));
const PhoneField = lazy(() => import("@/components/InternationalPhoneInput").then(m => ({ default: m.InternationalPhoneInput })));

export function Calendar(props: CalendarProps) {
  return (
    <Suspense fallback={<div role="status" className="grid min-h-72 place-items-center text-sm">A carregar o calendário…</div>}>
      <CalendarField {...props} />
    </Suspense>
  );
}

export function InternationalPhoneInput(props: ComponentProps<typeof PhoneField>) {
  return (
    <Suspense fallback={<div role="status" className="flex h-11 items-center text-sm">A carregar o campo de telemóvel…</div>}>
      <PhoneField {...props} />
    </Suspense>
  );
}
