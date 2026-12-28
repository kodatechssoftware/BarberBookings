import { prepareBeautyDevBulkGateReceiptPilot } from "./beauty-dev-bulkgate-receipt-pilot";
import { registerAppointmentResendWebhook } from "./appointment-resend-webhook";
import { prepareBulkGateSmsRuntime } from "./sms-bulkgate-runtime";
import { beautyNotificationSimulation } from "./beauty-notification-simulation-config";
import "express-async-errors";
import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { hasStaticBuild, serveStatic } from "./static";
import { createServer } from "http";
import {
  appointmentNotificationWorkerEnabled,
  appointmentRequestClientEmailWorkerEnabled,
  appointmentRequestProposalEmailsEnabled,
  resolvedBusinessConfig,
  staffRequestEmailsEnabled,
  validateRuntimeConfiguration,
} from "./runtime-environment";
import { defaultDependencies, startAppointmentNotificationWorker } from "./appointment-notifications";
import { assertSimulationDatabase, createSimulatedNotificationDependencies } from "./beauty-notification-simulation";
import { startAdminRequestNotificationWorker } from "./admin-notification-worker";
import { startAppointmentRequestProposalEmailWorker } from "./appointment-request-proposal-emails";
import { startAppointmentRequestClientEmailWorker } from "./appointment-request-client-communications";
import { startAppointmentRequestExpirationWorker } from "./appointment-request-expiration-worker";
import { parseBeautyV2MasterSwitch } from "@shared/business/v2-features";
import { appointmentReceiptPath } from "@shared/appointment-receipts";
import {
  materializeAllDueRecurringExpenseOccurrences,
  startRecurringExpenseMaterializationWorker,
} from "./recurring-expenses";
import {
  ensureAppointmentOverlapProtection,
  ensureAppointmentPaymentMethodColumn,
  ensureBarberServicesTable,
  ensureBusinessExpensesTable,
  ensureServiceAgendaLabelColumn,
  pool,
  repairKnownTextEncodingArtifacts,
} from "./db";
import { performanceTimingMiddleware } from "./performance-timings";
import { startupTimings } from "./startup-timings";
import { authRuntimeMode, validateCanonicalAuthFoundation } from "./auth-runtime";
import { getSafeBuildSha } from "./build-identity";

startupTimings.mark("entry-module-ready");
const finishHttpConfiguration = startupTimings.start("http-configuration");
const app = express();
const httpServer = createServer(app);
const isProduction = process.env.NODE_ENV === "production";

app.set("etag", false);

function getSafeDatabaseTarget() {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) return "DATABASE_URL is not set";

  try {
    const databaseUrl = new URL(rawUrl);
    const username = decodeURIComponent(databaseUrl.username || "");
    const projectRef = username.includes(".") ? username.split(".").pop() : "";
    const sslMode = databaseUrl.searchParams.get("sslmode") || "not set";

    return [
      `host=${databaseUrl.hostname}`,
      `port=${databaseUrl.port || "default"}`,
      `db=${databaseUrl.pathname.replace(/^\//, "") || "default"}`,
      projectRef ? `projectRef=${projectRef}` : null,
      `schema=${process.env.DATABASE_SCHEMA || "public"}`,
      `sslmode=${sslMode}`,
    ].filter(Boolean).join(" ");
  } catch {
    return "DATABASE_URL is set but could not be parsed";
  }
}

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "barberbookings-api",
    buildSha: getSafeBuildSha(),
    uptime: process.uptime(),
  });
});

function normalizeOrigin(origin: string) {
  return origin.trim().replace(/\/+$/, "");
}

function getAllowedOrigins() {
  const rawOrigins = process.env.ALLOWED_ORIGINS || process.env.PUBLIC_URL || "";

  return new Set(
    rawOrigins
      .split(",")
      .map((origin) => normalizeOrigin(origin))
      .filter(Boolean),
  );
}

const allowedOrigins = getAllowedOrigins();

if (isProduction) {
  app.set("trust proxy", 1);
}

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const normalizedOrigin = origin ? normalizeOrigin(origin) : "";
  const isAllowedOrigin = normalizedOrigin
    ? allowedOrigins.has(normalizedOrigin)
    : false;

  if (origin && isAllowedOrigin) {
    res.header("Access-Control-Allow-Origin", origin);
    res.header("Access-Control-Allow-Credentials", "true");
    res.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.header(
      "Access-Control-Allow-Headers",
      req.headers["access-control-request-headers"] || "Content-Type, Authorization",
    );
    res.append("Vary", "Origin");
  }

  if (req.method === "OPTIONS") {
    if (origin && !isAllowedOrigin) {
      return res.sendStatus(403);
    }

    return res.sendStatus(204);
  }

  next();
});

registerAppointmentResendWebhook(app, pool);
const startReceiptPilot = prepareBeautyDevBulkGateReceiptPilot(app, pool);
const bulkGateRuntime = prepareBulkGateSmsRuntime(app, pool, "BeautySalon");

app.use(
  express.json({
    limit: "8mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);

app.use(express.urlencoded({ extended: false, limit: "8mb" }));

if (resolvedBusinessConfig.vertical === "beauty") {
  app.get(appointmentReceiptPath, (_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    next();
  });
}

app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  next();
});

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

function getErrorLogPayload(body: unknown) {
  if (!body || typeof body !== "object" || !("message" in body)) return "";

  const message = (body as { message?: unknown }).message;
  if (typeof message !== "string") return "";

  return ` :: ${JSON.stringify({ message })}`;
}

app.use(performanceTimingMiddleware);

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  let capturedJsonResponse: unknown;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      if (res.statusCode >= 400) {
        logLine += getErrorLogPayload(capturedJsonResponse);
      }

      log(logLine);
    }
  });

  next();
});

finishHttpConfiguration();

(async () => {
  if (bulkGateRuntime) {
    await bulkGateRuntime.assertReady();
    Object.assign(defaultDependencies, bulkGateRuntime.dependencies);
  }
  startupTimings.sync("runtime-validation", validateRuntimeConfiguration);
  if (beautyNotificationSimulation) {
    await assertSimulationDatabase(pool, beautyNotificationSimulation);
  }
  if (authRuntimeMode === "canonical") {
    await startupTimings.measure("canonical-auth-foundation", () => validateCanonicalAuthFoundation(pool));
  }
  const finishStartup = startupTimings.start("starting-to-listen");
  log(`starting BarberBookings API (${getSafeDatabaseTarget()} appPoolMax=${pool.options.max})`);

  await startupTimings.measure("ensureServiceAgendaLabelColumn", ensureServiceAgendaLabelColumn);
  await startupTimings.measure("ensureAppointmentPaymentMethodColumn", ensureAppointmentPaymentMethodColumn);
  await startupTimings.measure("ensureBarberServicesTable", ensureBarberServicesTable);
  await startupTimings.measure("ensureBusinessExpensesTable", ensureBusinessExpensesTable);
  await startupTimings.measure("ensureAppointmentOverlapProtection", ensureAppointmentOverlapProtection);
  const repairedEncodingRows = await startupTimings.measure("repairKnownTextEncodingArtifacts", repairKnownTextEncodingArtifacts);
  if (repairedEncodingRows > 0) {
    log(`repaired ${repairedEncodingRows} text value(s) with legacy encoding artifacts`);
  }
  const server = await startupTimings.measure("registerRoutes", () => registerRoutes(app, httpServer));
  await startReceiptPilot?.();
  const recurringExpenseWorkerEnabled = resolvedBusinessConfig.features.recurringExpenses
    && process.env.USE_MEMORY_STORAGE !== "true";
  const appointmentRequestExpirationWorkerEnabled = resolvedBusinessConfig.vertical === "beauty"
    && parseBeautyV2MasterSwitch(process.env.BEAUTY_V2_FEATURES_ENABLED)
    && process.env.USE_MEMORY_STORAGE !== "true";
  if (recurringExpenseWorkerEnabled) {
    await materializeAllDueRecurringExpenseOccurrences();
  }
  if (appointmentNotificationWorkerEnabled || recurringExpenseWorkerEnabled || staffRequestEmailsEnabled
    || appointmentRequestProposalEmailsEnabled || appointmentRequestClientEmailWorkerEnabled
    || appointmentRequestExpirationWorkerEnabled) {
    // Measure scheduling, not the unawaited first tick or later interval work.
    const finishWorkers = startupTimings.start("workers");
    if (appointmentNotificationWorkerEnabled) {
      const simulationDependencies = beautyNotificationSimulation
        ? await createSimulatedNotificationDependencies(pool, beautyNotificationSimulation, { ...defaultDependencies, processingEnabled: appointmentNotificationWorkerEnabled })
        : undefined;
      startAppointmentNotificationWorker(undefined, simulationDependencies);
      if (simulationDependencies) log("Beauty notification simulation ready (local adapters only)");
    }
    if (staffRequestEmailsEnabled) startAdminRequestNotificationWorker();
    if (appointmentRequestProposalEmailsEnabled) startAppointmentRequestProposalEmailWorker();
    if (appointmentRequestClientEmailWorkerEnabled) startAppointmentRequestClientEmailWorker();
    if (appointmentRequestExpirationWorkerEnabled) startAppointmentRequestExpirationWorker();
    if (recurringExpenseWorkerEnabled) {
      startRecurringExpenseMaterializationWorker(undefined, undefined, false);
    }
    finishWorkers();
  } else startupTimings.mark("workers", "skipped");

  const finishFinalHttpConfiguration = startupTimings.start("http-final-configuration");
  app.use("/api", (_req, res) => {
    res.status(404).json({ message: "Endpoint não encontrado." });
  });

  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }

    const status = err.status || err.statusCode || 500;
    const isJsonParseError = status === 400 && err.type === "entity.parse.failed";
    const message = isJsonParseError
      ? "Pedido JSON inválido."
      : err.message || "Internal Server Error";

    if (status >= 500) {
      console.error("Unhandled request error", err);
    } else if (!req.path.startsWith("/api")) {
      log(`${req.method} ${req.path} ${status} :: ${JSON.stringify({ message })}`);
    }

    res.status(status).json({ message });
  });

  finishFinalHttpConfiguration();

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (isProduction) {
    startupTimings.sync("static-setup", () => {
      if (hasStaticBuild()) {
        serveStatic(app);
      } else {
        log("static client build not found, serving API only");
      }
    });
  } else {
    await startupTimings.measure("vite-setup", async () => {
      const viteDevServerModule = "./vite";
      const { setupVite } = await import(viteDevServerModule);
      await setupVite(httpServer, app);
    });
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port = parseInt(process.env.PORT || "5000", 10);
  startupTimings.totalBeforeListen();
  const finishListen = startupTimings.start("http-listen");
  httpServer.listen({ port, host: beautyNotificationSimulation ? "127.0.0.1" : undefined }, () => {
    finishListen();
    finishStartup();
    startupTimings.mark("listening");
    log(`serving on http://localhost:${port}`);
  });
})().catch((error) => {
  console.error("Failed to start BarberBookings API");
  console.error(error);
  process.exit(1);
});
