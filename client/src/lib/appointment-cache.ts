import type { QueryClient } from "@tanstack/react-query";
import type { AppointmentRecord } from "@/hooks/use-appointments";

type Filter = {
  locationId?: number; appointmentId?: number; barberId?: string;
  scope?: string; attentionOnly?: boolean; date?: string; startDate?: string; endDate?: string;
};

// Only confirmed server responses. Keep the existing refetch for derived data,
// restricted projections and changes made concurrently by other users.
export function applySavedAppointments(cache: QueryClient, saved: AppointmentRecord[], timeZone = "Europe/Lisbon") {
  const lists = cache.getQueriesData<AppointmentRecord[]>({ queryKey: ["/api/appointments"] });
  const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone });
  for (const row of saved) {
    if (!row?.locationId || !Number.isInteger(row.editRevision) || !Number.isFinite(Date.parse(row.startTime))) continue;
    const matches = (item: AppointmentRecord) => item.id === row.id && item.locationId === row.locationId;
    if (lists.some(([, rows]) => rows?.some(item => matches(item) && item.editRevision > row.editRevision))) continue;
    // A request keeps its original proposal for audit. Discard only inactive
    // projections of the saved appointment, never fetch a request during a move.
    cache.removeQueries({
      type: "inactive",
      predicate: ({queryKey, state}) => {
        if (queryKey[1] !== row.locationId || !["admin-appointment-requests", "admin-appointment-request"].includes(String(queryKey[0]))) return false;
        const requests = Array.isArray(state.data) ? state.data : [state.data];
        return requests.some(request => request?.appointmentId === row.id);
      },
    });
    const day = calendar.format(new Date(row.startTime));
    for (const [key] of lists) {
      const filter = key[1] as Filter | undefined;
      if (filter?.locationId !== row.locationId || filter.scope === "busy" || filter.attentionOnly) continue;
      const included = (!filter.date || day === filter.date) && (!filter.startDate || day >= filter.startDate)
        && (!filter.endDate || day <= filter.endDate) && (!filter.barberId || Number(filter.barberId) === row.barberId)
        && (!filter.appointmentId || filter.appointmentId === row.id);
      const rows = cache.getQueryData<AppointmentRecord[]>(key);
      if (!rows) continue;
      const previous = rows.find(matches);
      if (previous?.canManage === false || (previous && previous.editRevision >= row.editRevision)) continue;
      if (!included) {
        if (previous) cache.setQueryData(key, rows.filter(item => !matches(item)));
      } else if (previous) {
        cache.setQueryData(key, rows.map(item => matches(item) ? { ...item, ...row } : item));
      } else if (cache.getQueryCache().find({ queryKey: key, exact: true })?.isActive() && !filter.appointmentId) {
        cache.setQueryData(key, [...rows, row].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime)));
      }
    }
  }
}
