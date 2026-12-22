import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { AppointmentServiceSchedule } from "@/components/AppointmentServiceSchedule";
import { Button } from "@/components/ui/button-custom";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { readAppointmentReceiptToken, rememberAppointmentReceipt, saveReceiptOnDevice, getSavedReceiptOnDevice, forgetSavedReceipt } from "@/lib/appointment-receipt-session";
import {
  appointmentReceiptHref,
  appointmentReceiptPath,
  appointmentReceiptTokenPattern,
  type PublicAppointmentReceipt,
} from "@shared/appointment-receipts";

const stateLabels: Record<PublicAppointmentReceipt["status"], string> = {
  pending: "Pedido a aguardar confirmação",
  proposed: "Proposta de horário disponível",
  refused: "Pedido não confirmado",
  withdrawn: "Desistência registada",
  expired: "Reserva temporária expirada",
  booked: "Marcação confirmada",
  completed: "Marcação concluída",
  cancelled: "Marcação cancelada",
  late_cancelled: "Marcação cancelada",
  no_show: "Falta registada",
};

function referenceFromInput(value: string) {
  const text = value.trim();
  if (appointmentReceiptTokenPattern.test(text)) return text;
  try {
    const url = new URL(text, window.location.origin);
    if (url.origin === window.location.origin && url.pathname === appointmentReceiptPath) {
      return new URLSearchParams(url.hash.slice(1)).get("ref") ?? "";
    }
  } catch {
    return "";
  }
  return "";
}

export default function AppointmentReceipt() {
  const [input, setInput] = useState("");
  const [savedToken, setSavedToken] = useState(getSavedReceiptOnDevice);
  const [token, setToken] = useState(readAppointmentReceiptToken);
  const [receipt, setReceipt] = useState<PublicAppointmentReceipt | null>(null);
  const [loading, setLoading] = useState(Boolean(token));
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [withdrawing,setWithdrawing]=useState(false);
  const [withdrawMessage,setWithdrawMessage]=useState("");
  async function withdraw(){
    if(!receipt?.requestRevision||withdrawing)return;
    setWithdrawing(true);setWithdrawMessage("");
    try{
      const response=await fetch("/api/appointment-receipts/withdraw",{method:"POST",credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer",headers:{"Content-Type":"application/json"},body:JSON.stringify({token,revision:receipt.requestRevision})});
      if(response.ok){setWithdrawMessage("Desistência registada.");refreshReceipt();}
      else if(response.status===409){setWithdrawMessage("O pedido foi alterado. Consulte o estado atualizado.");refreshReceipt();}
      else setWithdrawMessage("Não foi possível desistir do pedido. Tente consultar o estado novamente.");
    }catch{setWithdrawMessage("Não foi possível confirmar a desistência. Atualize o estado antes de repetir.");refreshReceipt();}
    finally{setWithdrawing(false);}
  }

  function refreshReceipt() {
    setCopied(false);
    setManualCopy(false);
    setError("");
    setLoading(true);
    setReceipt(null);
    setAttempt((previous) => previous + 1);
  }

  useEffect(() => {
    function restoreReceipt() {
      const restored = readAppointmentReceiptToken();
      if (restored === token) return;
      setReceipt(null);
      setCopied(false);
      setManualCopy(false);
      setError("");
      setLoading(Boolean(restored));
      setToken(restored);
    }
    window.addEventListener("popstate", restoreReceipt);
    window.addEventListener("hashchange", restoreReceipt);
    return () => {
      window.removeEventListener("popstate", restoreReceipt);
      window.removeEventListener("hashchange", restoreReceipt);
    };
  }, [token]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/appointment-receipts/inspect", {
          method: "POST",
          credentials: "omit",
          cache: "no-store",
          referrerPolicy: "no-referrer",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 404) {
          setError("Esta ligação está inválida ou já não está disponível. Peça uma nova ao estabelecimento.");
        } else if (response.status === 429) {
          setError("Foram feitas demasiadas consultas. Aguarde alguns minutos e tente novamente.");
        } else if (response.ok) {
          const currentReceipt: PublicAppointmentReceipt = await response.json();
          if (!controller.signal.aborted) setReceipt(currentReceipt);
        } else {
          throw new Error("Receipt lookup unavailable");
        }
      } catch {
        if (!controller.signal.aborted) setError("Não foi possível consultar a marcação. Tente novamente.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [token, attempt]);

  function consult(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reference = referenceFromInput(input);
    setReceipt(null);
    setCopied(false);
    if (!appointmentReceiptTokenPattern.test(reference)) {
      setLoading(false);
      setToken("");
      setError("A ligação ou o código de consulta é inválido.");
      return;
    }
    if (!rememberAppointmentReceipt(reference)) {
      setError("Não foi possível abrir a ligação de consulta neste navegador.");
      return;
    }
    setInput("");
    setToken(reference);
    refreshReceipt();
  }

  const date = receipt && new Intl.DateTimeFormat("pt-PT", {
    timeZone: receipt.location.timeZone, dateStyle: "long",
  }).format(new Date(receipt.startTime));
  const confirmed = receipt?.status === "booked" || receipt?.status === "completed";
  return <main data-appointment-receipt-page
    className="booking-shell min-h-screen bg-background px-4 py-8 text-foreground sm:py-12 print:min-h-0 print:bg-white print:p-0 print:text-black">
    <div className="mx-auto max-w-xl space-y-4">
      {receipt ? <article className="space-y-5 rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-8 print:border-0 print:bg-white print:p-0 print:shadow-none">
        <header className="space-y-2">
          <p className="text-sm font-semibold">{receipt.location.name}</p>
          <h1 className="font-display text-2xl font-bold">{confirmed ? "Comprovativo de marcação" : receipt.status === "pending" || receipt.status === "proposed" ? "Comprovativo do pedido de marcação" : "Consulta de pedido ou marcação"}</h1>
          <p className="font-semibold" role="status">{stateLabels[receipt.status]}</p>
          <p className="text-sm text-muted-foreground">Referência <span className="font-mono">{receipt.reference}</span></p>
          {receipt.location.address && <p className="break-words text-sm">{receipt.location.address}</p>}
        </header>
        <section className="space-y-3">
          <h2 className="font-semibold">{date}</h2>
          <AppointmentServiceSchedule services={receipt.services} timeZone={receipt.location.timeZone} />
        </section>
        {receipt.status === "pending" && <p className="text-sm">O horário foi pedido e ainda aguarda decisão do estabelecimento.</p>}
        {receipt.holdExpiresAt && ["pending","proposed"].includes(receipt.status) && <p className="text-sm font-medium">Reserva temporária até {new Intl.DateTimeFormat("pt-PT",{timeZone:receipt.location.timeZone,dateStyle:"short",timeStyle:"short"}).format(new Date(receipt.holdExpiresAt))}.</p>}
        {receipt.proposalExpiresAt && <p className="text-sm">
          Para responder até {new Intl.DateTimeFormat("pt-PT", {
            timeZone: receipt.location.timeZone, dateStyle: "short", timeStyle: "short",
          }).format(new Date(receipt.proposalExpiresAt))}, utilize a ligação da proposta enviada pelo estabelecimento.
        </p>}
        {receipt.status === "booked" && <p className="text-sm print:hidden">
          Para alterar ou cancelar, utilize a ligação de gestão que recebeu ou contacte o estabelecimento.
        </p>}
        {confirmed && <p className="text-xs text-muted-foreground">Comprovativo de agendamento. Não substitui uma fatura ou um recibo de pagamento.</p>}
        <div className="flex flex-wrap gap-2 print:hidden">
          <Button onClick={() => {
            if (window.location.pathname !== appointmentReceiptPath || window.location.search || window.location.hash) {
              setError("Atualize a consulta antes de imprimir o comprovativo.");
              return;
            }
            window.print();
          }}>Imprimir ou guardar em PDF</Button>
          <Button variant="outline" onClick={async () => {
            try {
              await navigator.clipboard.writeText(new URL(appointmentReceiptHref(token), window.location.origin).href);
              setCopied(true);
            } catch {
              setManualCopy(true);
            }
          }}>{copied ? "Ligação copiada" : "Copiar ligação"}</Button>
          <Button variant="ghost" onClick={refreshReceipt}>Atualizar estado</Button>
          {receipt.requestRevision && ["pending","proposed"].includes(receipt.status) && <AlertDialog>
            <AlertDialogTrigger asChild><Button disabled={withdrawing} variant="outline">Desistir do pedido</Button></AlertDialogTrigger>
            <AlertDialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-md"><AlertDialogHeader><AlertDialogTitle>Desistir deste pedido?</AlertDialogTitle><AlertDialogDescription>O pedido será encerrado e os horários reservados serão libertados.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Voltar</AlertDialogCancel><AlertDialogAction disabled={withdrawing} onClick={()=>void withdraw()}>Confirmar desistência</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
          </AlertDialog>}
          {savedToken === token ? <Button variant="outline" onClick={() => { forgetSavedReceipt(); setSavedToken(""); }}>Esquecer neste dispositivo</Button>
            : <Button variant="outline" onClick={() => {
              if (saveReceiptOnDevice(token)) setSavedToken(token);
              else setError("Não foi possível guardar a consulta neste dispositivo.");
            }}>Guardar neste dispositivo</Button>}
          {savedToken === token && <p className="w-full text-xs text-muted-foreground">Guardado neste navegador. Utilize esta opção apenas num dispositivo pessoal.</p>}
        </div>
        {manualCopy && <Input className="print:hidden" readOnly aria-label="Copiar ligação de consulta"
          value={new URL(appointmentReceiptHref(token), window.location.origin).href}
          onFocus={(event) => event.target.select()} />}
      </article> : <section className="space-y-4 rounded-2xl border border-border bg-card p-5 sm:p-8">
        <h1 className="font-display text-2xl font-bold">Consultar pedido ou marcação</h1>
        {loading ? <p role="status">A consultar a marcação…</p> : <form onSubmit={consult} className="space-y-3">
          <label htmlFor="receipt-reference" className="block text-sm font-medium">Ligação ou código de consulta</label>
          <Input id="receipt-reference" value={input} onChange={(event) => setInput(event.target.value)} maxLength={1024}
            autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} required />
          <Button type="submit">Consultar</Button>
          {savedToken && <div className="space-y-2 border-t border-border pt-3">
            <p className="text-sm">Existe uma consulta guardada neste dispositivo.</p>
            <Button type="button" variant="outline" onClick={() => {
              if (rememberAppointmentReceipt(savedToken)) { setToken(savedToken); refreshReceipt(); }
              else setError("Não foi possível abrir a consulta guardada.");
            }}>Consultar marcação guardada</Button>
            <Button type="button" variant="ghost" onClick={() => { forgetSavedReceipt(); setSavedToken(""); }}>Esquecer</Button>
          </div>}
          <p className="text-sm text-muted-foreground">Sem a ligação, contacte o estabelecimento.</p>
        </form>}
      </section>}
      {withdrawMessage && <p role="status" className="rounded-lg border border-border p-3 text-sm print:hidden">{withdrawMessage}</p>}
      {error && <p role="alert" className="rounded-lg border border-border bg-card p-3 text-sm print:hidden">{error}</p>}
      <Button asChild variant="ghost" className="print:hidden"><Link href="/">Voltar ao início</Link></Button>
    </div>
  </main>;
}
