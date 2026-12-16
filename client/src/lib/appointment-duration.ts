export function formatAppointmentDuration(minutes: number) {
  const wholeMinutes = Math.round(minutes);
  const hours = Math.floor(wholeMinutes / 60);
  const remainder = wholeMinutes % 60;
  if (!hours) return `${wholeMinutes} min`;
  return `${hours}h${remainder ? String(remainder).padStart(2, "0") : ""}`;
}
