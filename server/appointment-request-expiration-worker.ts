import { pool } from "./db";
import { expireDueAppointmentRequestProposalsWithPool } from "./appointment-request-engine";
import { resolvedBusinessConfig } from "./runtime-environment";
import { parseBeautyV2MasterSwitch } from "@shared/business/v2-features";

export type AppointmentRequestExpirationWorkerDependencies = {
  expireDue: () => Promise<number>;
};

export const defaultAppointmentRequestExpirationWorkerDependencies: AppointmentRequestExpirationWorkerDependencies = {
  expireDue: () => expireDueAppointmentRequestProposalsWithPool(pool, {
    masterEnabled: parseBeautyV2MasterSwitch(process.env.BEAUTY_V2_FEATURES_ENABLED),
    businessVertical: resolvedBusinessConfig.vertical,
  }),
};

export function startAppointmentRequestExpirationWorker(
  intervalMs = Number(process.env.APPOINTMENT_REQUEST_EXPIRATION_POLL_INTERVAL_MS || 30_000),
  dependencies = defaultAppointmentRequestExpirationWorkerDependencies,
  enabled = parseBeautyV2MasterSwitch(process.env.BEAUTY_V2_FEATURES_ENABLED)
    && resolvedBusinessConfig.vertical === "beauty"
    && process.env.USE_MEMORY_STORAGE !== "true",
) {
  if (!enabled) return () => undefined;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await dependencies.expireDue();
    } catch (error) {
      console.error(
        "Appointment request expiration worker tick failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
