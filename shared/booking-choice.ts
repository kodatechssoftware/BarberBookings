import { z } from "zod";

export const bookingChoice = z.enum(["notify", "silent"]);

export function channelChoice(enabled: boolean) {
  return {
    notificationChoice: enabled ? "notify" as const : "silent" as const,
    whatsappOptIn: enabled,
    smsOptIn: enabled,
  };
}

// A legacy WhatsApp-only payload must never imply SMS permission.
export function validBookingChoice(input: {
  notificationChoice?: z.infer<typeof bookingChoice>;
  whatsappOptIn: boolean;
  smsOptIn?: boolean;
}) {
  if (input.notificationChoice !== undefined && input.smsOptIn !== (input.notificationChoice === "notify")) return false;
  return input.smsOptIn === undefined || input.smsOptIn === input.whatsappOptIn;
}
