export function notificationTable(name: string) {
  const schema = process.env.DATABASE_SCHEMA?.trim() || "public";
  if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) throw new Error("Invalid notification schema");
  return '"' + schema + '"."' + name + '"';
}

// Baptista records confirmed manual contact in its existing appointment audit, under the same appointment lock.
export const notificationManualContactSql = (event: string) => "EXISTS (SELECT FROM " + notificationTable("audit_logs")
  + " audit JOIN " + notificationTable("appointments") + " booked ON booked.id = audit.entity_id"
  + " WHERE audit.entity_type='appointment' AND booked.id=" + event + ".appointment_id"
  + " AND audit.action='appointment.whatsapp_manual_contacted'"
  + " AND audit.metadata=concat('{\"eventId\":'," + event + ".id,',\"locationId\":',booked.location_id,'}'))";

export const notificationSuppressedSql = (_event: string) => "false";