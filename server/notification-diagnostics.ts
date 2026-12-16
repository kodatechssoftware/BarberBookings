import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

// The establishment's global administrator also has system.diagnostics.
// Access to provider diagnostics requires a separate server-side operator credential.
export function requireNotificationOperator(secret = process.env.KODATECHS_NOTIFICATION_DIAGNOSTICS_TOKEN): RequestHandler {
  const expected = secret && secret.length >= 32 ? createHash("sha256").update(secret).digest() : null;
  return (req, res, next) => {
    const token = req.get("X-KodaTechs-Notification-Operator");
    if (!expected || !token || !timingSafeEqual(expected, createHash("sha256").update(token).digest())) {
      return res.sendStatus(404);
    }
    res.set("Cache-Control", "private, no-store");
    next();
  };
}
