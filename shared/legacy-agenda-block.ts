// Old absences had no customer contact or commercial service. Preserve them as
// occupancy, while excluding them from business metrics and customer actions.
export function isLegacyAgendaBlock(appointment: {
  serviceId: number | null;
  serviceNameSnapshot?: string | null;
  servicePriceCentsSnapshot?: number | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
}) {
  return appointment.serviceId === null && appointment.serviceNameSnapshot == null
    && appointment.servicePriceCentsSnapshot == null && !appointment.customerPhone?.trim()
    && !appointment.customerEmail?.trim();
}

export function countOperationalAgendaAppointments(entries: Array<Parameters<typeof isLegacyAgendaBlock>[0] & { id: number }>) {
  return new Set(entries.filter((entry) => !isLegacyAgendaBlock(entry)).map(({ id }) => id)).size;
}
