import { clearMoveFeedback, showMoveFeedback } from "./move-feedback";
import { toast } from "@/hooks/use-toast";
import type { createMoveSlots } from "./agenda-move-slots";
import { useEffect, useRef, useState, type TouchEvent as ReactTouch } from "react";
import { edgeDelta, trackDestination, type Point } from "./drag-destination";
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
    let dragging = false, moved = false;
    let point = { x, y };
    function inside(p: Point) {
      const el = ruler.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const offset = p.y - rect.top - el.clientTop;
      if (p.x < rect.left + el.clientLeft || p.x >= rect.left + el.clientLeft + el.clientWidth ||
          offset < 0 || offset >= el.clientHeight) return;
      return { el, offset };
    }
    const preview = trackDestination<number>(p => {
      const cell = inside(p);
      if (!cell) return null;
      const start = Math.floor((cell.el.scrollTop + cell.offset) / rowHeight) * interval;
      return targets?.has([day, start, row.barberId].join("/")) ? start : null;
    }, setMinute, (p, elapsed) => {
      const cell = inside(p);
      if (!cell || !moved || !targets?.size) return false;
      const { el, offset } = cell;
      const before = el.scrollTop;
      el.scrollTop += edgeDelta(offset, el.clientHeight, elapsed);
      return el.scrollTop !== before;
    });
    const timer = window.setTimeout(() => {
      clearMoveFeedback();
      dragging = true;
      flushSync(() => setActive(row));
      const el = ruler.current;
      if (!el) return cancel();
      const offset = y - el.getBoundingClientRect().top - el.clientTop;
      el.scrollTop = (Math.floor(origin / interval) + 0.5) * rowHeight - Math.min(Math.max(0, offset), el.clientHeight);
      void fetchMoveSlots(row, date, [row.barberId], controller.signal).then(result => {
        if (controller.signal.aborted) return;
        targets = result;
        flushSync(() => setValid(result));
        if (moved) preview.move(point);
      }).catch(() => { if (!controller.signal.aborted) { cancel(); toast({ title: "Não foi possível verificar os horários. Tente novamente." }); } });
    }, 420);

    function move(e: TouchEvent) {
      if (e.touches.length !== 1 || e.touches[0].identifier !== identifier) return cancel();
      point = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      if (Math.hypot(point.x - x, point.y - y) > 8) moved = true;
      if (!dragging) { if (moved) cancel(); return; }
      if (!e.cancelable) return cancel();
      e.preventDefault();
      if (moved && targets) preview.move(point);
    }
    function end(e: TouchEvent) {
      if (dragging && e.cancelable) e.preventDefault();
      const last = e.changedTouches[0];
      const lift = last?.identifier === identifier ? { x:last.clientX, y:last.clientY } : null;
      const result = dragging && moved && lift ? preview.release(lift) : null;
      const missed = dragging && moved && result === null;
      const onRuler = lift && inside(lift);
      cancel();
      if (missed && onRuler) showMoveFeedback("Marcação não movida", !targets
        ? "A verificação ainda não tinha terminado. Tente novamente."
        : "Escolha uma hora destacada com tempo para o serviço ou use Mover marcação.");
      else if (missed) showMoveFeedback("Movimento cancelado", "Largou a marcação fora da grelha.");
      if (result !== null && result !== origin) drop(row, date, clock(result));
    }
    function escape(e: KeyboardEvent) { if (e.key === "Escape") cancel(); }
    function cancel() {
      controller.abort();
      clearTimeout(timer);
      preview.stop();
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
          <p className="text-base font-bold text-foreground tabular-nums sm:text-lg">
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
