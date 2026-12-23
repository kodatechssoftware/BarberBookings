import { useId, useState } from "react";
import { format, isValid, parseISO } from "date-fns";
import { pt } from "date-fns/locale";
import { CalendarDays, ChevronDown, ChevronUp, Clock3 } from "lucide-react";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button-custom";
import { cn } from "@/lib/utils";

type Props = {
  type: "date" | "time";
  value: string;
  onValueChange: (value: string) => void;
  id?: string;
  "aria-label"?: string;
  disabled?: boolean;
  required?: boolean;
  min?: string;
  className?: string;
};

export const schedulePopoverClass = cn(
  "z-[70] w-auto max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain border-border bg-card p-0 text-foreground",
  "[&_button[aria-label]:not(:disabled)]:opacity-100",
  "[@media(max-height:600px)]:[&_tr]:mt-0 [@media(max-height:600px)]:[&_td]:h-8 [@media(max-height:600px)]:[&_td_button]:h-8",
  "[@media(max-height:600px)]:[&_table]:mt-3",
);

const two = (n: number) => String(n).padStart(2, "0");
const displayDate = (iso: string) => iso.split("-").reverse().join("/");

// Keep calendar dates in local civil time. Never coerce an invalid date to the next month.
function readValue(raw: string, date: boolean) {
  if (!date) {
    const parts = /^(\d{1,2}):?(\d{2})$/.exec(raw);
    return parts && +parts[1] < 24 && +parts[2] < 60 ? two(+parts[1]) + ":" + parts[2] : "";
  }
  const iso = raw.replace(/^(\d{2})\/?(\d{2})\/?(\d{4})$/, "$3-$2-$1");
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && !iso.startsWith("0000") && isValid(parseISO(iso)) ? iso : "";
}

function TimePanel({ value, apply }: { value: string; apply: (time: string) => void }) {
  const prefix = useId();
  const [parts, setParts] = useState((value || "00:00").split(":"));
  const valid = parts.every((s, i) => /^\d{1,2}$/.test(s) && +s < (i ? 60 : 24));
  function commit() {
    if (valid) apply(parts.map(s => two(+s)).join(":"));
  }
  return <div className="schedule-time-panel w-56 space-y-3 p-3">
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
      {["Horas", "Minutos"].map((unit, i) => {
        const limit = i ? 60 : 24;
        const update = (s: string) => setParts(previous => previous.map((v, j) => i === j ? s : v));
        const step = (amount: number) => update(two((Number(parts[i]) + amount + limit) % limit));
        return <div className={cn("grid gap-1 text-center", i === 1 && "col-start-3")} key={unit}>
          <label htmlFor={prefix + i} className="text-xs font-medium">{unit}</label>
          <Button type="button" variant="ghost" aria-label={"Aumentar " + unit.toLowerCase()} onClick={() => step(1)}>
            <ChevronUp aria-hidden className="h-5 w-5" />
          </Button>
          <input id={prefix + i} className="h-12 w-full min-w-0 rounded-lg border border-border bg-background text-center text-xl font-semibold tabular-nums text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            inputMode="numeric" maxLength={2} value={parts[i]} onFocus={e => e.currentTarget.select()}
            onChange={e => { if (/^\d{0,2}$/.test(e.target.value)) update(e.target.value); }}
            onKeyDown={e => {
              if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                if (e.key === "Enter") commit();
                else step(e.key === "ArrowUp" ? 1 : -1);
              }
            }} />
          <Button type="button" variant="ghost" aria-label={"Diminuir " + unit.toLowerCase()} onClick={() => step(-1)}>
            <ChevronDown aria-hidden className="h-5 w-5" />
          </Button>
        </div>;
      })}
      <span className="col-start-2 row-start-1 pt-5 text-xl font-bold" aria-hidden>:</span>
    </div>
    {!valid && <p role="alert" className="text-sm">Indique uma hora entre 00:00 e 23:59.</p>}
    <Button type="button" variant="gold" className="w-full" disabled={!valid} onClick={commit}>Aplicar hora</Button>
  </div>;
}

export function ScheduleField({ type, value, onValueChange, className, min, ...props }: Props) {
  const date = type === "date";
  const Icon = date ? CalendarDays : Clock3;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{ raw: string; value: string }>();
  const hint = useId();
  const shown = draft?.value === value ? draft.raw : date ? displayDate(value) : value;
  const invalid = !!shown && !readValue(shown, date);
  const tooEarly = !!(min && value && value < min);
  const error = tooEarly && min ? "A partir de " + displayDate(min) : invalid ? (date ? "Use dd/mm/aaaa." : "Use hh:mm.") : "";
  const title = date ? "Abrir calendário" : "Escolher hora";
  function apply(next: string) {
    setDraft(undefined);
    onValueChange(next);
    setOpen(false);
  }
  return <span className="block min-w-0 flex-1">
    <span className={cn("flex h-10 w-full min-w-0 items-center rounded-md border border-input bg-background text-foreground focus-within:ring-2 focus-within:ring-ring", className, props.disabled && "opacity-60")}>
      <input {...props} type="text" inputMode="numeric" autoComplete="off" ref={el => {
        el?.setCustomValidity(error);
      }} placeholder={date ? "dd/mm/aaaa" : "hh:mm"} value={shown}
        aria-invalid={!!error} aria-describedby={error ? hint : undefined}
        className="h-full w-0 min-w-0 flex-1 bg-transparent pl-2 text-base tabular-nums outline-none md:text-sm"
        onFocus={e => e.currentTarget.select()}
        onChange={e => {
          const raw = e.target.value;
          const next = readValue(raw, date);
          setDraft({ raw, value: next });
          if (next !== value) onValueChange(next);
        }}
        onBlur={() => { if (!invalid) setDraft(undefined); }}
        onKeyDown={e => {
          if (e.altKey && e.key === "ArrowDown") { e.preventDefault(); setOpen(true); }
        }} />
      <Popover open={open} onOpenChange={setOpen} modal>
        <PopoverTrigger asChild>
          <button type="button" aria-label={title + (props["aria-label"] ? " · " + props["aria-label"] : "")}
            disabled={props.disabled} className="grid h-full w-9 shrink-0 place-items-center rounded-md text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
            <Icon className="h-[18px] w-[18px]" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent aria-label={title} align="start" collisionPadding={8} className={schedulePopoverClass}>
          {date ? <Calendar mode="single" locale={pt} initialFocus
            selected={value ? parseISO(value) : undefined}
            defaultMonth={value && !tooEarly ? parseISO(value) : min ? parseISO(min) : undefined}
            disabled={min ? { before: parseISO(min) } : undefined}
            onSelect={day => { if (day) apply(format(day, "yyyy-MM-dd")); }}
          /> : <TimePanel value={value} apply={apply} />}
        </PopoverContent>
      </Popover>
    </span>
    {error && <span id={hint} className="mt-1 block text-xs text-destructive">{error}</span>}
  </span>;
}

export function ScheduleDateTime({ id, label, value, onValueChange }: {
  id: string; label: string; value: string; onValueChange: (value: string) => void;
}) {
  const [date, time = ""] = value.split("T");
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
    <ScheduleField type="date" id={id} required value={date} aria-label={label + " · Data"}
      onValueChange={day => onValueChange(day + "T" + time)} />
    <ScheduleField type="time" required value={time} aria-label={label + " · Hora"}
      onValueChange={hour => onValueChange(date + "T" + hour)} />
  </div>;
}
