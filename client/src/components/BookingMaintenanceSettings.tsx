import { ScheduleDateTime } from "@/components/ui/schedule-field";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { bookingRecoveryPaths, type BookingMaintenancePhase, type BookingMaintenanceSchedule } from "@shared/public-booking-recovery";
import { apiFetch } from "@/lib/api";
import { calendarTimeInTimeZone } from "@/lib/availability";
import { Button } from "@/components/ui/button-custom";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Maintenance = { revision: number; phase: BookingMaintenancePhase; schedule: BookingMaintenanceSchedule | null };
type Update = { action: "reopen" } | { action: "schedule"; warnAt: string; stopAdmissionAt: string; closeAt: string; message: string };

const phaseLabels: Record<BookingMaintenancePhase, string> = {
  open: "Aberto", warning: "Aviso ativo", draining: "A concluir tentativas iniciadas", closed: "Fechado",
};

function officeTimeToIso(value: string, timeZone: string) {
  const [day, time] = value.split("T");
  if (!day || !time) throw new Error("Preencha as três datas de manutenção.");
  const [year, month, date] = day.split("-").map(Number);
  const input = new Date(year, month - 1, date, 12);
  return calendarTimeInTimeZone(input, time, timeZone).toISOString();
}

export function BookingMaintenanceSettings({ locationId, timeZone }: { locationId: number; timeZone: string }) {
  const queryClient = useQueryClient();
  const key = [bookingRecoveryPaths.maintenance, locationId];
  const headers = { "X-Location-Id": String(locationId), "Content-Type": "application/json" };
  const [warnAt, setWarnAt] = useState("");
  const [stopAdmissionAt, setStopAdmissionAt] = useState("");
  const [closeAt, setCloseAt] = useState("");
  const [message, setMessage] = useState("Estamos a atualizar o site. As marcações online estarão disponíveis em breve.");
  const [feedback, setFeedback] = useState("");

  const query = useQuery<Maintenance | null>({
    queryKey: key,
    queryFn: async () => {
      const response = await apiFetch(bookingRecoveryPaths.maintenance, { headers, cache: "no-store" });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Não foi possível consultar a manutenção.");
      return response.json();
    },
    refetchInterval: 15_000,
  });

  const mutation = useMutation({
    mutationFn: async (update: Update) => {
      const response = await apiFetch(bookingRecoveryPaths.maintenance, {
        method: "PUT", headers, body: JSON.stringify({ ...update, revision: query.data!.revision }),
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.message || "Não foi possível confirmar a alteração.");
      }
    },
    onSuccess: (_data, update) => setFeedback(update.action === "reopen" ? "Marcações públicas reabertas." : "Manutenção agendada."),
    onError: (error) => setFeedback(error.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  if (query.isError) return <p role="status">Não foi possível consultar a manutenção.</p>;
  if (!query.data) return null;
  const { phase, schedule } = query.data;
  const formatTime = (value: string) => new Intl.DateTimeFormat("pt-PT", {
    dateStyle: "short", timeStyle: "short", timeZone,
  }).format(new Date(value));

  return (
    <section className="mb-6 space-y-4 rounded-xl border border-border bg-card p-4 text-foreground md:p-6">
      <h2 className="text-xl font-semibold">Manutenção das marcações online</h2>
      <p>Estado atual · {phaseLabels[phase]}</p>
      <p className="text-sm text-muted-foreground">As confirmações anteriores continuam consultáveis. O Admin e os cancelamentos mantêm-se disponíveis.</p>
      {schedule && (
        <div className="space-y-2 text-sm">
          <p>Aviso {formatTime(schedule.warnAt)} · Pausa {formatTime(schedule.stopAdmissionAt)} · Fecho {formatTime(schedule.closeAt)}</p>
          <p>{schedule.message}</p>
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => {
            if (window.confirm("Reabrir as marcações online e cancelar o plano de manutenção?")) mutation.mutate({ action: "reopen" });
          }}>Reabrir marcações</Button>
        </div>
      )}
      {!schedule && (
        <form className="grid gap-3 md:grid-cols-3" onSubmit={(event) => {
          event.preventDefault();
          try {
            const update: Update = {
              action: "schedule", warnAt: officeTimeToIso(warnAt, timeZone),
              stopAdmissionAt: officeTimeToIso(stopAdmissionAt, timeZone),
              closeAt: officeTimeToIso(closeAt, timeZone), message,
            };
            if (window.confirm("Agendar a pausa e o fecho das novas marcações para esta localização?")) mutation.mutate(update);
          } catch (error) {
            setFeedback(error instanceof Error ? error.message : "Datas inválidas.");
          }
        }}>
          <div className="space-y-1">
            <Label htmlFor="booking-warn-at">Mostrar aviso ({timeZone})</Label>
            <ScheduleDateTime id="booking-warn-at" label="Mostrar aviso" value={warnAt} onValueChange={setWarnAt} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="booking-stop-at">Suspender novas tentativas</Label>
            <ScheduleDateTime id="booking-stop-at" label="Suspender novas tentativas" value={stopAdmissionAt} onValueChange={setStopAdmissionAt} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="booking-close-at">Fechar a marcação online</Label>
            <ScheduleDateTime id="booking-close-at" label="Fechar a marcação online" value={closeAt} onValueChange={setCloseAt} />
          </div>
          <div className="space-y-1 md:col-span-3">
            <Label htmlFor="booking-maintenance-message">Mensagem para clientes</Label>
            <Input required maxLength={300} id="booking-maintenance-message" value={message} onChange={(event) => setMessage(event.target.value)} />
          </div>
          <Button type="submit" variant="outline" disabled={mutation.isPending}>Agendar manutenção</Button>
        </form>
      )}
      {feedback && <p role="status" className="text-sm">{feedback}</p>}
    </section>
  );
}
