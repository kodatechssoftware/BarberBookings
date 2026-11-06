import { defineConfig } from "@playwright/test";
import beauty from "./playwright.beauty-buffers.config";

// Isolated synthetic memory store. Explicit auth prevents local .env settings
// from silently disabling the existing legacy seed used by regression suites.
export default defineConfig({
  ...beauty,
  testMatch: ["ui-kit.spec.ts", "ui-kit-service-catalogue.spec.ts", "ui-kit-professionals.spec.ts", "ui-kit-navigation.spec.ts", "ui-kit-locations.spec.ts", "booking-choice-cards.spec.ts", "auth-bootstrap-ui.spec.ts", "auth-user-invite-ui.spec.ts", "auth-user-access-ui.spec.ts", "appointment-time-selector.spec.ts", "booking-smoke.spec.ts", "beauty-admin-contrast.spec.ts", "beauty-booking-visual-states.spec.ts", "beauty-financial-clarity.spec.ts", "beauty-recurring-expenses.spec.ts"],
  webServer: {
    ...beauty.webServer,
    env: { ...(beauty.webServer as { env: Record<string, string> }).env, AUTH_RUNTIME_MODE: "legacy" },
  },
});
