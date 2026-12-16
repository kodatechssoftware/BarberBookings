import { randomBytes } from "node:crypto";

// Ephemeral fixture for isolated Playwright servers and their request workers.
export const notificationOperatorTestToken = process.env.TEST_NOTIFICATION_OPERATOR_TOKEN
  ?? (process.env.TEST_NOTIFICATION_OPERATOR_TOKEN = randomBytes(32).toString("hex"));
export const notificationOperatorTestHeaders = {
  "X-KodaTechs-Notification-Operator": notificationOperatorTestToken,
};
