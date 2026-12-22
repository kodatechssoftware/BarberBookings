import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button-custom";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { locationHeaders } from "@/lib/location-context";

const endpoint = "/api/admin/appointment-request-reservation-policy";

export function AppointmentRequestReservationPolicy({locationId}: {locationId:number}) {
  const key = [endpoint, locationId];
  const query = useQuery<{minutes:number|null}>({
    queryKey:key,
    queryFn:async()=>{
      const response=await apiFetch(endpoint,{headers:locationHeaders(locationId)});
      if(!response.ok) throw new Error("Não foi possível consultar a configuração.");
      return response.json();
    },
  });
  const [draft,setDraft]=useState<{value:string;base:number|null}|null>(null);
  const [message,setMessage]=useState("");
  const [saving,setSaving]=useState(false);
  const current=query.data?.minutes??null;
  const value=draft?.value??(current===null?"":String(current));
  const minutes=value.trim()===""?null:Number(value);
  const valid=minutes===null||(Number.isInteger(minutes)&&minutes>=15&&minutes<=1440);
  async function save(){
    if(!draft||!valid||saving)return;
    setSaving(true);setMessage("");
    try{
      await apiRequest("PATCH",endpoint,{minutes,expectedMinutes:draft.base},{headers:locationHeaders(locationId)});
      await queryClient.invalidateQueries({queryKey:key});
      setDraft(null);setMessage("Prazo guardado.");
    }catch(error){setMessage(error instanceof Error?error.message:"Não foi possível guardar o prazo.");}
    finally{setSaving(false);}
  }
  return <section className="space-y-3 rounded-xl border border-border bg-card p-4" aria-label="Reserva de pedidos pendentes">
    <h3 className="font-semibold">Reserva de pedidos pendentes</h3>
    <p className="text-sm text-muted-foreground">Enquanto um pedido aguarda decisão, os horários reservados deixam de estar disponíveis. Os pedidos anteriores e as reservas já emitidas mantêm as suas condições.</p>
    {query.isLoading?<p role="status">A carregar…</p>:query.isError?<p role="alert">Não foi possível consultar o prazo de reserva.</p>:<>
      <label className="block text-sm font-medium" htmlFor="request-hold-minutes">Prazo em minutos (em branco para desligar)</label>
      <div className="flex flex-wrap items-center gap-2">
        <Input id="request-hold-minutes" className="max-w-40" type="number" min={15} max={1440} step={1} value={value}
          placeholder="15–1440" aria-invalid={!valid} onChange={(event)=>{setDraft({value:event.target.value,base:draft?draft.base:current});setMessage("");}}/>
        <Button type="button" disabled={!draft||!valid||saving} onClick={()=>void save()}>Guardar prazo</Button>
      </div>
      {!valid&&<p role="alert" className="text-sm text-destructive">Indique entre 15 e 1 440 minutos, ou deixe em branco.</p>}
      <p className="text-xs text-muted-foreground">A reserva termina sempre antes do primeiro serviço. Se estiver desligada, os novos pedidos ficam sujeitos à disponibilidade na aprovação.</p>
      {message&&<p role="status" className="text-sm">{message}</p>}
    </>}
  </section>;
}
