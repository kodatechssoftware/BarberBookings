import { getSafeBuildSha } from "./build-identity";
import { prepareBaptistaDevBulkGateReceiptPilot } from "./baptista-dev-bulkgate-receipt-pilot";
import { registerAppointmentResendWebhook } from "./appointment-resend-webhook";
import { prepareBulkGateSmsRuntime } from "./sms-bulkgate-runtime";
import { registerBaptistaDevBulkGateProbe } from "./sms-bulkgate-delivery";
import { beautyNotificationSimulation } from "./beauty-notification-simulation-config";
import "express-async-errors";
import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { hasStaticBuild, serveStatic } from "./static";
import { createServer } from "http";
import { assertBookingRecoveryReady } from "./public-booking-recovery";
import {
  appointmentNotificationWorkerEnabled,
  recurringExpensesEnabled,
  validateRuntimeConfiguration,
} from "./runtime-environment";
import { defaultDependencies, startAppointmentNotificationWorker } from "./appointment-notifications";
import { assertSimulationDatabase, createSimulatedNotificationDependencies } from "./beauty-notification-simulation";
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

startupTimings.mark("entry-module-ready");
const finishHttpConfiguration = startupTimings.start("http-configuration");
const app = express();
const httpServer = createServer(app);
const isProduction = process.env.NODE_ENV === "production";

let shuttingDown = false;
app.use((_req, res, next) => {
  if (!shuttingDown) return next();
  res.set({ "Connection": "close", "Retry-After": "5" });
  return res.status(503).json({ message: "O serviço está a reiniciar. Aguarde alguns instantes." });
});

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
registerBaptistaDevBulkGateProbe(app);
const startReceiptPilot = prepareBaptistaDevBulkGateReceiptPilot(app, pool);
const bulkGateRuntime = prepareBulkGateSmsRuntime(app, pool, "Baptista");

app.use(
  express.json({
    limit: "8mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);

app.use(express.urlencoded({ extended: false, limit: "8mb" }));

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
  startupTimings.sync("runtime-validation", validateRuntimeConfiguration);
  if (authRuntimeMode === "canonical") {
    await startupTimings.measure("canonical-auth-foundation", () => validateCanonicalAuthFoundation(pool));
  }
  if (bulkGateRuntime) {
    await bulkGateRuntime.assertReady();
    Object.assign(defaultDependencies, bulkGateRuntime.dependencies);
  }
  validateRuntimeConfiguration();
  if (beautyNotificationSimulation) await assertSimulationDatabase(pool, beautyNotificationSimulation);
  await assertBookingRecoveryReady();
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
  const recurringExpenseWorkerEnabled = recurringExpensesEnabled
    && process.env.USE_MEMORY_STORAGE !== "true";
  if (recurringExpenseWorkerEnabled) {
    await materializeAllDueRecurringExpenseOccurrences();
  }
  const finishWorkers = startupTimings.start("workers");
  const simulationDependencies = beautyNotificationSimulation
    ? await createSimulatedNotificationDependencies(pool, beautyNotificationSimulation, { ...defaultDependencies, processingEnabled: appointmentNotificationWorkerEnabled })
    : undefined;
  if (simulationDependencies) log("Baptista notification simulation ready (local adapters only)");
  const stopNotifications = startAppointmentNotificationWorker(undefined, simulationDependencies, appointmentNotificationWorkerEnabled);
  const stopRecurringExpenses = recurringExpenseWorkerEnabled
    ? startRecurringExpenseMaterializationWorker(undefined, undefined, false)
    : async () => {};
  const stopReceiptPilot = startReceiptPilot?.();
  finishWorkers();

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

    if ((req.path.startsWith("/api/public-booking/") || req.path === "/api/admin/public-booking/maintenance") && status >= 500) {
      // Database errors can carry query parameters, including contact details.
      console.error("Public booking recovery request failed");
      return res.status(500).json({ message: "Não foi possível verificar o resultado da marcação." });
    }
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
  const gracePeriod = Number(process.env.SHUTDOWN_GRACE_PERIOD_MS || 25_000);
  if (!Number.isInteger(gracePeriod) || gracePeriod < 1_000 || gracePeriod > 300_000) {
    throw new Error("SHUTDOWN_GRACE_PERIOD_MS must be between 1000 and 300000");
  }

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`draining HTTP and workers after ${signal}`);
    const deadline = setTimeout(() => {
      log("shutdown deadline exceeded");
      httpServer.closeAllConnections();
      process.exit(1);
    }, gracePeriod);
    try {
      const httpDrained = new Promise<void>((resolve, reject) => {
        httpServer.close((error) => error ? reject(error) : resolve());
        httpServer.closeIdleConnections();
      });
      // Finish the active HTTP requests and any job already claimed before closing PostgreSQL.
      await Promise.all([httpDrained, stopNotifications(), stopRecurringExpenses(), stopReceiptPilot?.()]);
      await pool.end();
      log("shutdown completed");
      process.exit(0);
    } catch {
      log("shutdown failed");
      process.exit(1);
    } finally {
      clearTimeout(deadline);
    }
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));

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
