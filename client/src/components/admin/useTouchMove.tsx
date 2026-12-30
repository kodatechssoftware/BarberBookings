import { clearMoveFeedback, showMoveFeedback } from "./move-feedback";
import { toast } from "@/hooks/use-toast";
import type { createMoveSlots } from "./agenda-move-slots";
import { useEffect, useRef, useState, type TouchEvent as ReactTouch } from "react";
import { createPortal, flushSync } from "react-dom";
import { format, parseISO } from "date-fns";
import type { WeeklyAgendaAppointment as Row } from "./WeeklyAgenda";

const clock = (minute: number) => [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, "0")).join(":");
const rowHeight = 48;

// The mobile agenda is a list. A temporary time ruler gives it precise drop
// targets without replacing the element that owns the active touch sequence.
export function useTouchMove(interval: number, name: (id: number) => string,
  drop: (row: Row, date: Date, time: string) => void, fetchMoveSlots: ReturnType<typeof createMoveSlots>) {
  const [active, setActive] = useState<Row | null>(null);
  const [valid, setValid] = useState<Set<string> | null>(null);
  const [minute, setMinute] = useState<number | null>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const cleanup = useRef<() => void>();
  const ignoreUntil = useRef(0);
  useEffect(() => () => cleanup.current?.(), []);

  function start(event: ReactTouch, row: Row) {
    cleanup.current?.();
    if (event.touches.length !== 1) return;
    const { clientX: x, clientY: y, identifier } = event.touches[0];
    const date = parseISO(row.startTime);
    const controller = new AbortController();
    let targets: Set<string> | undefined;
    const day = format(date, "yyyy-MM-dd");
    const origin = date.getHours() * 60 + date.getMinutes();
    let dragging = false, moved = false, positioned = false, frame = 0;
    let left = x, top = y, candidate: number | null = null;
    const timer = window.setTimeout(() => {
      clearMoveFeedback();
      dragging = true;
      setActive(row);
      void fetchMoveSlots(row, date, [row.barberId], controller.signal).then(result => {
        if (controller.signal.aborted) return;
        targets = result;
        setValid(result);
      }).catch(() => { if (!controller.signal.aborted) { cancel(); toast({ title: "Não foi possível verificar os horários. Tente novamente." }); } });
      frame = requestAnimationFrame(tick);
    }, 420);

    function locate() {
      const el = ruler.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const height = el.clientHeight;
      if (!positioned) {
        el.scrollTop = (Math.floor(origin / interval) + 0.5) * rowHeight - Math.min(Math.max(0, y - rect.top - el.clientTop), height);
        positioned = true;
      }
      const offset = top - rect.top - el.clientTop;
      if (left < rect.left || left >= rect.right || offset < 0 || offset >= height) return null;
      if (moved && Math.abs(top - y) > 8) {
        if (offset < 52) el.scrollTop -= Math.ceil((52 - offset) / 7);
        if (offset > height - 52) el.scrollTop += Math.ceil((offset - height + 52) / 7);
      }
      // Each row is a start time. Duration only affects eligibility and the ghost height.
      const value = Math.floor((el.scrollTop + offset) / rowHeight) * interval;
      return targets?.has([day, value, row.barberId].join("/")) ? value : null;
    }
    function tick() {
      const next = locate();
      if (candidate !== next) {
        candidate = next;
        // Commit the preview in the same frame as the scroll, only on changes of row.
        flushSync(() => setMinute(next));
      }
      frame = requestAnimationFrame(tick);
    }
    function move(e: TouchEvent) {
      if (e.touches.length !== 1 || e.touches[0].identifier !== identifier) return cancel();
      left = e.touches[0].clientX;
      top = e.touches[0].clientY;
      if (Math.hypot(left - x, top - y) > 8) moved = true;
      if (!dragging) { if (moved) cancel(); return; }
      if (!e.cancelable) return cancel();
      e.preventDefault();
    }
    function end(e: TouchEvent) {
      if (dragging && e.cancelable) e.preventDefault();
      const last = e.changedTouches[0];
      const el = ruler.current;
      const rect = el?.getBoundingClientRect();
      const inside = el && rect && last && last.clientX >= rect.left && last.clientX < rect.right &&
        last.clientY >= rect.top + el.clientTop && last.clientY < rect.top + el.clientTop + el.clientHeight;
      // Never pick a new time from touchend. Lifting a finger can shift its reported
      // position slightly. Reject a jump to another row before its preview was painted.
      const matchesPreview = inside && candidate !== null && (Math.abs(last.clientY - top) <= 8 ||
        Math.floor((el.scrollTop + last.clientY - rect.top - el.clientTop) / rowHeight) * interval === candidate);
      const result = dragging && moved && last?.identifier === identifier && matchesPreview ? candidate : null;
      const invalidDrop = dragging && moved && result === null;
      const missed = invalidDrop && inside;
      cancel();
      if (missed) showMoveFeedback("Marcação não movida", "Escolha uma hora destacada ou use Mover marcação.");
      else if (invalidDrop) showMoveFeedback("Movimento cancelado");
      if (result !== null && result !== origin) drop(row, date, clock(result));
    }
    function escape(e: KeyboardEvent) { if (e.key === "Escape") cancel(); }
    function cancel() {
      controller.abort();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", cancel);
      document.removeEventListener("touchstart", cancel, true);
      document.removeEventListener("keydown", escape);
      document.removeEventListener("visibilitychange", cancel);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("blur", cancel);
      if (dragging) {
        ignoreUntil.current = Date.now() + 450;
        setActive(null);
        setValid(null);
        setMinute(null);
      }
      cleanup.current = undefined;
    }
    cleanup.current = cancel;
    document.addEventListener("touchmove", move, { passive: false });
    document.addEventListener("touchend", end, { passive: false });
    document.addEventListener("touchcancel", cancel);
    document.addEventListener("touchstart", cancel, true);
    document.addEventListener("keydown", escape);
    document.addEventListener("visibilitychange", cancel);
    window.addEventListener("pagehide", cancel);
    window.addEventListener("blur", cancel);
  }

  return {
    start, suppressClick: () => Date.now() < ignoreUntil.current,
    overlay: active && createPortal(
      <div className="fixed inset-0 z-[80] flex touch-none select-none overscroll-none flex-col bg-background p-3 text-center" data-testid="move-ruler">
        <div className="py-2">
          <p className="text-sm">{name(active.barberId)} · {format(parseISO(active.startTime), "dd/MM/yyyy")}</p>
          <p className="text-lg font-bold text-foreground tabular-nums">
            {minute === null ? (valid === null ? "A verificar horários…" : valid.size ? "Mover marcação" : "Sem vagas neste dia") : clock(minute) + "–" + clock(minute + active.durationMinutes)} · {active.durationMinutes} min
          </p>
        </div>
        <div ref={ruler} className="relative min-h-0 flex-1 overflow-hidden rounded-xl border bg-card [overflow-anchor:none]">
          {Array.from({ length: 1440 / interval }, (_, i) =>
            <div key={i} style={{ height: rowHeight }} data-valid-start={valid?.has([format(parseISO(active.startTime), "yyyy-MM-dd"), i * interval, active.barberId].join("/")) || undefined}
              className="border-b border-border/50 border-l-4 border-l-transparent px-3 pt-1 text-left text-sm tabular-nums data-[valid-start=true]:border-l-primary data-[valid-start=true]:bg-primary/15 data-[valid-start=true]:font-semibold">{clock(i * interval)}</div>)}
          {minute !== null && <div className="pointer-events-none absolute inset-x-0 rounded-lg border-2 border-primary bg-primary/15"
            style={{ top: minute / interval * rowHeight, height: active.durationMinutes / interval * rowHeight }} />}
        </div>
        <p className="py-4 text-sm">Largue numa hora destacada para rever ou fora da lista para cancelar.</p>
      </div>, document.body),
  };
}
