import { beautyQaTable, qaLegacyEventSuppressedSql } from "./beauty-qa-communications";

export const notificationTable = beautyQaTable;
export const notificationSuppressedSql = (event: string) => qaLegacyEventSuppressedSql(notificationTable, event);
export const notificationManualContactSql = (event: string) => `EXISTS (
  SELECT FROM ${notificationTable("appointment_communication_followups")} f
  WHERE f.appointment_notification_event_id = ${event}.id
)`;
