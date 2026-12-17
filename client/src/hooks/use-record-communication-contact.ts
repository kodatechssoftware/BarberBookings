import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  appointmentCommunicationAlertsRoute, appointmentCommunicationRoute, appointmentManualWhatsAppRoute,
  type AppointmentCommunicationAlert, type AppointmentCommunicationContact, type AppointmentManualContactMethod,
} from "@shared/appointment-communication";
import { apiFetch } from "@/lib/api";
import { locationHeaders } from "@/lib/location-context";

export function useRecordCommunicationContact(locationId?: number | null) {
  const cache = useQueryClient();
  const alertKey = [appointmentCommunicationAlertsRoute];
  const detailKey = (id: number) => [appointmentCommunicationRoute.replace(":id", String(id))];
  return useMutation({
    mutationFn: async ({ appointmentId, eventId, snapshot, method }: AppointmentCommunicationContact & {
      appointmentId: number; method?: AppointmentManualContactMethod;
    }) => {
      const response = await apiFetch(appointmentManualWhatsAppRoute.replace(":id", String(appointmentId)), {
        method: "POST",
        headers: { ...locationHeaders(locationId), "Content-Type": "application/json" },
        body: JSON.stringify({ eventId, snapshot, action: "contacted", method }),
      });
      if (response.status === 409) throw new Error("A marcação ou a comunicação foi atualizada. Reveja a informação atual.");
      if (!response.ok || !(await response.json()).recorded) throw new Error("Não foi possível registar o contacto.");
    },
    onSuccess: async (_, { appointmentId, eventId }) => {
      await cache.cancelQueries({ queryKey: alertKey });
      cache.setQueriesData<AppointmentCommunicationAlert[] | null>({ queryKey: alertKey }, (alerts) =>
        alerts?.flatMap((alert) => {
          if (alert.appointmentId !== appointmentId) return [alert];
          const notifications = alert.notifications.filter((item) => item.eventId !== eventId);
          return notifications.length ? [{ ...alert, notifications }] : [];
        }) ?? alerts);
      void cache.invalidateQueries({ queryKey: alertKey });
      void cache.invalidateQueries({ queryKey: detailKey(appointmentId) });
    },
    onError: (_, { appointmentId }) => {
      void cache.invalidateQueries({ queryKey: alertKey });
      void cache.invalidateQueries({ queryKey: detailKey(appointmentId) });
    },
  });
}
