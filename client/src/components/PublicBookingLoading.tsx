import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button-custom";
import { Skeleton } from "@/components/ui/skeleton";

const ShowBookingProgress = createContext(true);

// Share one threshold across Suspense and location loading. Never delay the page itself.
export function BookingLoadingDelay({ children }: { children: ReactNode }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShow(true), 230);
    return () => window.clearTimeout(timer);
  }, []);
  return <ShowBookingProgress.Provider value={show}>{children}</ShowBookingProgress.Provider>;
}

export function PublicBookingLoading({ message = "A preparar a marcação…", title = "Marcação online" }: { message?: string; title?: string }) {
  const showProgress = useContext(ShowBookingProgress);
  return <div className="min-h-screen bg-background text-foreground">
    <nav className="sticky top-0 border-b border-border bg-background px-4 py-3" data-testid="public-booking-loading-header">
      <div className="mx-auto flex max-w-6xl items-center gap-3">
        <Button asChild size="icon" variant="ghost"><Link href="/" aria-label="Voltar ao início"><ChevronLeft className="h-5 w-5" aria-hidden="true" /></Link></Button>
        <span className="font-semibold">{title}</span>
      </div>
    </nav>
    {showProgress && <main className="mx-auto max-w-3xl space-y-4 px-4 py-8" aria-busy="true">
      <p role="status" className="text-base font-medium">{message}</p>
      <div aria-hidden="true" className="grid gap-3 sm:grid-cols-2">
        {[0, 1, 2, 3].map(key => <Skeleton key={key} className="h-24 border border-border motion-reduce:animate-none" />)}
      </div>
    </main>}
  </div>;
}