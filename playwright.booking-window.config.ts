import { defineConfig } from "@playwright/test";
import barber from "./playwright.config";

const barberServer = barber.webServer;
if (!barberServer || Array.isArray(barberServer)) throw new Error("Expected one Barber fixture server.");

const port = Number(process.env.E2E_BOOKING_WINDOW_PORT || 5016);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "public-booking-window.spec.ts",
  timeout: 30_000,
  expect: { timeout: 7_500 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL, trace: "on-first-retry" },
  webServer: {
    env: { ...barberServer.env, MULTI_LOCATION_ENABLED: "false", DEMO_MODE: "false", RESEND_API_KEY: "", RESEND_FROM_EMAIL: "", WHATSAPP_NOTIFICATIONS_ENABLED: "false", MESSAGING_PROVIDER: "none" },
    command: `npx cross-env TZ=UTC NODE_ENV=development USE_MEMORY_STORAGE=true PUBLIC_BOOKING_MONTHLY_WINDOW_ENABLED=true PUBLIC_BOOKING_NEXT_MONTH_OPEN_DAY=20 PORT=${port} SESSION_SECRET=playwright-test ADMIN_INITIAL_PASSWORD=Playwright-Test-Admin-2026! tsx server/index.ts`,
    url: `${baseURL}/health`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
