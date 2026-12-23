import { sql } from "drizzle-orm";
import { notificationTable } from "./notification-sms-profile";

export type BookingConsent = {
  source: "public_booking" | "admin_manual";
  notice: "booking_v1" | "whatsapp_v1";
  sms: boolean;
};

export function recordBookingConsent(appointment: {
  id: number; locationId: number; whatsappOptIn: boolean;
}, choice: BookingConsent) {
  return sql`INSERT INTO ${sql.raw(notificationTable("appointment_channel_consents"))}
    (appointment_id,location_id,source,notice_version,whatsapp_opt_in,sms_opt_in)
    VALUES (${appointment.id},${appointment.locationId},${choice.source},${choice.notice},
      ${appointment.whatsappOptIn},${choice.sms})`;
}

// No entry means a pre-migration appointment. Preserve only actual contact preferences.
// A recorded refusal takes precedence, even if the booking checkbox was selected.
export function effectiveSmsConsent(booking: boolean | null | undefined, contact: boolean | undefined) {
  if (booking == null) return contact ?? null;
  return booking && contact !== false;
}
