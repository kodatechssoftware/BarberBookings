import { useLocations } from "@/hooks/use-locations";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { BookingLoadingDelay, PublicBookingLoading } from "@/components/PublicBookingLoading";
import { Redirect, Switch, Route } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  preloadAdminPage,
  getLoadedBookingPage,
  preloadBookingPage,
  preloadCancellationPage,
  preloadReschedulePage,
} from "@/lib/page-preloads";
import { applyShopBrandingToDocument } from "@/lib/branding";

const Home = lazy(() => import("@/pages/Home"));
const Booking = lazy(preloadBookingPage);
const Admin = lazy(preloadAdminPage);
const Cancellation = lazy(preloadCancellationPage);
const Reschedule = lazy(preloadReschedulePage);
const BarberInvite = lazy(() => import("@/pages/BarberInvite"));
const UserInvite = lazy(() => import("@/pages/UserInvite"));
const Setup = lazy(() => import("@/pages/Setup"));
const NotFound = lazy(() => import("@/pages/not-found"));

function PageLoader() {
  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
    </div>
  );
}

function BookingRoute() {
  // Start the existing location query in parallel with the route chunk.
  useLocations({ purpose: "booking" });
  // Start at the top even when the previous page was scrolled to a service card.
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, []);

  // Keep the component identity stable if the preload settles during navigation.
  const [Page] = useState(() => getLoadedBookingPage() ?? Booking);
  return (
    <BookingLoadingDelay>
      <Suspense fallback={<PublicBookingLoading />}><Page /></Suspense>
    </BookingLoadingDelay>
  );
}

function Router() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Switch>
        <Route path="/">{() => <Home />}</Route>
        <Route path="/book">{() => <BookingRoute />}</Route>
        <Route path="/booking">{() => <BookingRoute />}</Route>
        <Route path="/admin/login"><Redirect to="/admin" replace /></Route>
        <Route path="/admin">{() => <Admin />}</Route>
        <Route path="/cancel/:token">{() => <Cancellation />}</Route>
        <Route path="/reschedule/:token">{() => <Reschedule />}</Route>
        <Route path="/barber-invite/:token">{() => <BarberInvite />}</Route>
        <Route path="/user-invite">{() => <UserInvite />}</Route>
        <Route path="/setup">{() => <Setup />}</Route>
        <Route>{() => <NotFound />}</Route>
      </Switch>
    </Suspense>
  );
}

function App() {
  useEffect(() => {
    applyShopBrandingToDocument();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Router />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
