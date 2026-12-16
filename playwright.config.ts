import { notificationOperatorTestToken } from "./tests/helpers/notification-operator";
import { defineConfig } from "@playwright/test";

const port = Number(process.env.E2E_PORT || 5015);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  testIgnore: [
    "production-runtime.spec.ts",
    "booking-slot-interval.spec.ts",
    "beauty-admin-contrast.spec.ts",
    "beauty-appointment-reminders.spec.ts",
    "beauty-booking-visual-states.spec.ts",
    "beauty-financial-clarity.spec.ts",
    "beauty-recurring-expenses.spec.ts",
    "beauty-service-buffers.spec.ts",
    "beauty-ana-isabel-branding.spec.ts",
    "beauty-single-location-settings.spec.ts",
    "beauty-v2-booking.spec.ts",
    "canonical-multi-location.spec.ts",
    "demo-service-categories.spec.ts",
  ],
  grepInvert: /janela mensal de marcações públicas|\[multi-location\]|\[beauty\]/,
  timeout: 30_000,
  expect: {
    timeout: 7_500,
  },
  fullyParallel: false,
  workers: 1,
  reporter: [
    ["list"],
    ["html", { open: "never" }],
  ],
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  webServer: {
    env: { KODATECHS_NOTIFICATION_DIAGNOSTICS_TOKEN: notificationOperatorTestToken, MULTI_LOCATION_ENABLED: "false", DEMO_MODE: process.env.DEMO_MODE ?? "false", RESEND_API_KEY: "", RESEND_FROM_EMAIL: "", WHATSAPP_NOTIFICATIONS_ENABLED: "false", MESSAGING_PROVIDER: "none", META_WHATSAPP_WEBHOOK_ENABLED: "true", META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED: "true", META_WHATSAPP_WEBHOOK_VERIFY_TOKEN: "playwright-verify-token", META_WHATSAPP_APP_SECRET: "playwright-app-secret", META_WHATSAPP_WABA_ID: "playwright-waba", META_WHATSAPP_PHONE_NUMBER_ID: "playwright-phone" },
    command: `npx cross-env TZ=UTC NODE_ENV=development USE_MEMORY_STORAGE=true PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED=false PORT=${port} SESSION_SECRET=playwright-test ADMIN_INITIAL_PASSWORD=Playwright-Test-Admin-2026! tsx server/index.ts`,
    url: `${baseURL}/health`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
