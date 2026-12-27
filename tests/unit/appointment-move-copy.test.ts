import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAppointmentSms } from "../../server/appointment-sms-message";
import { measureSmsText } from "../../server/sms-provider";
import { buildMetaAppointmentTemplateComponents, getMetaAppointmentTemplateName } from "../../server/whatsapp";
import { writeFile } from "node:fs/promises";
import path from "node:path";

test("move examples use the existing Meta models, one SMS segment and explicit email changes", async t => {
  const values = {
    META_WHATSAPP_UPDATED_TEMPLATE: "appointment_updated_prod_v1",
    META_WHATSAPP_RESCHEDULED_TEMPLATE: "appointment_rescheduled_prod_v2",
    RESEND_API_KEY: "re_local_simulation", RESEND_FROM_EMAIL: "booking@example.test",
    PUBLIC_URL: "http://127.0.0.1:5000", SHOP_TIME_ZONE: "Europe/Lisbon",
  };
  const old = Object.entries(values).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env,values);
  t.after(() => {
    for (const [key,value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key]=value;
    }
  });
  const emails: Array<{subject:string;html:string}> = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    emails.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({id:"simulated"}), {status:200, headers:{"Content-Type":"application/json"}});
  });
  const { sendBookingRescheduled, sendBookingUpdated } = await import("../../server/email");
  const report = ["# Exemplos locais de alteração de marcação",
    "Dados fictícios. Origem em 05/01/2027 às 10h00 com Rui. Alternativas de canal simuladas separadamente. As ligações privadas não são reproduzidas.",
    "WhatsApp mostra os parâmetros do corpo pela ordem de envio. O texto alojado e a aprovação dependem da Meta. Existem também dois botões com parâmetros privados."];
  for (const [label, stamp, barberName, serviceName] of [
    ["Hora", "05T11:30", "Rui", "Corte simples"],
    ["Dia", "06T10:00", "Rui", "Corte simples"],
    ["Barbeiro", "05T10:00", "Miguel", "Corte simples"],
    ["Dia, hora e barbeiro", "06T11:30", "Miguel", "Corte simples"],
    ["Barbeiro com nome extenso", "05T10:00", "José António de Albuquerque e Sá", "Corte de Cabelo (Degradê)"],
    ["Nomes extensos", "06T11:30", "José António de Albuquerque e Sá", "Corte de Cabelo (Degradê) com acabamento à tesoura e tratamento de barba"],
  ]) {
    const eventType = stamp === "05T10:00" ? "appointment_updated" : "appointment_rescheduled";
    const startTime = new Date("2027-01-"+stamp+":00Z");
    const locationName = "Baptista Barber Shop", locationAddress = "Rua Exemplo, 10", timeZone = "Europe/Lisbon";
    const common = { serviceName, locationName, startTime, customerName:"João", barberName };
    const barberChanged = barberName !== "Rui";
    const template = getMetaAppointmentTemplateName(eventType);
    assert.equal(template, stamp === "05T10:00" ? "appointment_updated_prod_v1" : "appointment_rescheduled_prod_v2");
    const meta = buildMetaAppointmentTemplateComponents({...common,managementToken:"local-dummy",recipient:"", eventType, address:locationAddress,timeZone});
    assert.equal(meta.length,3);
    const params = meta[0].parameters.map(item=>item.text);
    assert.deepEqual(params, ["João",locationName,serviceName,barberName,
      Number(stamp.slice(0,2))+" de janeiro de 2027",stamp.slice(3)+"h",locationAddress]);
    assert.deepEqual(meta.slice(1),["0","1"].map(index=>({
      type:"button",sub_type:"url",index,parameters:[{type:"text",text:"local-dummy"}]
    })));
    const sms = formatAppointmentSms(locationName,eventType,startTime,timeZone,serviceName,"Baptista", barberChanged ? barberName : null);
    assert.ok(sms);
    const measured = measureSmsText(sms);
    assert.equal(measured.segments,1);
    assert.ok(sms.includes(stamp.slice(0,2)+"/01/2027") && sms.includes(stamp.slice(3).replace(":","h")));
    if (barberChanged) {
      assert.match(sms,/Novo barbeiro: |barbeiro.*mudou/);
      if (barberName === "Miguel" || label === "Barbeiro com nome extenso") assert.ok(sms.includes(barberName));
    } else assert.ok(!sms.includes("barbeiro"));
    const send = eventType==="appointment_updated" ? sendBookingUpdated : sendBookingRescheduled;
    const before = emails.length;
    const outcome = await send({...common, barberChanged, customerEmail:"qa@example.test", cancelToken:"local-dummy",
      locationAddress,locationTimeZone:timeZone,durationMinutes:45});
    assert.equal(outcome.sent,true);
    assert.equal(emails.length,before+1);
    const { subject, html } = emails[before];
    const visible = html.replace(/<[^>]*>/g,"").split("\n").map(line=>line.trim()).filter(Boolean).join("\n");
    assert.ok(visible.includes(barberName) && visible.includes(serviceName));
    assert.equal(visible.includes("Novo barbeiro: "+barberName),barberChanged);
    assert.ok(html.includes("/reschedule/local-dummy") && html.includes("/cancel/local-dummy"));
    report.push("## "+label+" — "+eventType, "**WhatsApp** · "+template+" · "+params.join(" | "),
      "**SMS** · "+measured.alphabet+" · "+measured.units+" unidades · "+measured.segments+" segmento",
      "~~~\n"+sms+"\n~~~", "**Email** · "+subject, "~~~\n"+visible+"\n~~~");
  }
  if (process.env.MOVE_EVIDENCE) await writeFile(path.join(process.env.MOVE_EVIDENCE,"mensagens.md"),report.join("\n\n")+"\n");
});

test("long or unusual names cannot hide the change, leak the sender or split the SMS", () => {
  const start = new Date("2027-01-05T10:00:00Z");
  for (const type of ["appointment_updated","appointment_rescheduled"] as const) {
    for (const barber of ["😀".repeat(90), "João & André", "A[]{}^~|".repeat(50), ""]) {
      const sms = formatAppointmentSms("Loja QA",type,start,"Europe/Lisbon","Corte".repeat(90),undefined,barber);
      assert.ok(sms?.includes("Loja QA") && sms.includes("05/01/2027, 10h00"));
      assert.match(sms!,/Novo barbeiro: |barbeiro.*mudou/);
      assert.equal(measureSmsText(sms!).segments,1);
      if (type === "appointment_rescheduled") assert.match(sms!,/reagendada/i);
    }
    assert.equal(formatAppointmentSms("Á".repeat(80),type,start,"Europe/Lisbon","Corte","Baptista","Miguel"),undefined);
  }
});
