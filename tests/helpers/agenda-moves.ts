import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createAgendaBlock } from "../../server/agenda-blocks";
import { createAppointmentSmsFallback } from "../../server/appointment-sms-fallback";
import { webkit, type Page } from "playwright";
import type pg from "pg";
import { calendarTimeInTimeZone } from "../../client/src/lib/availability";

export async function exerciseAgendaMoves({ page, db, main, other, professional, service, base, password }: {
  page: Page; db: pg.Pool; main: number; other: number; professional: number; service: number; base: string; password: string;
}) {
  assert.equal(new URL(base).hostname, "127.0.0.1");
  const second = (await db.query("INSERT INTO barbers(name,specialty,is_visible) VALUES('Miguel','Cabelo',true) RETURNING id")).rows[0].id;
  await db.query("INSERT INTO barber_locations(barber_id,location_id,is_active) VALUES ($1,$2,true)", [second, main]);
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + 8 - (date.getUTCDay() || 7) + 1);
  const day = date.toISOString().slice(0,10);
  const at = (time: string) => calendarTimeInTimeZone(date, time, "Europe/Lisbon").toISOString();
  const create = async (time: string, name: string) => (await db.query(
    "INSERT INTO appointments(location_id,barber_id,service_id,start_time,duration_minutes,service_name_snapshot,service_price_cents_snapshot,customer_name,customer_phone,cancel_token) VALUES ($1,$2,$3,$4,45,'Corte clássico',1700,$5,'',$6) RETURNING id,cancel_token",
    [main, professional, service, at(time), name, randomUUID()])).rows[0];
  const row = await create("09:00", "André Silva");
  await db.query("UPDATE barbers SET name='Rui' WHERE id=$1",[professional]);
  const extraId = (await db.query("INSERT INTO extra_definitions(location_id,name,pricing_mode,amount_cents,financial_rule) VALUES($1,'Extra QA','fixed',250,'barber') RETURNING id",[main])).rows[0].id;
  await db.query("INSERT INTO appointment_extras(appointment_id,extra_definition_id,name_snapshot,amount_cents_snapshot,financial_rule_snapshot,position) VALUES($1,$2,'Extra QA',250,'barber',0)",[row.id,extraId]);
  const pathFor = "/api/appointments/" + row.id;
  const headers = { "X-Location-Id": String(main) };
  const draft = (time: string, barberId = professional, expectedEditRevision = 0) =>
    ({ intent: "move", startTime: at(time), barberId, expectedEditRevision });
  const patch = (data: object, url = pathFor) => page.request.patch(url, { headers, data });
  const check = async (response: Awaited<ReturnType<typeof patch>>, status: number) => {
    assert.equal(response.status(), status, (await response.text()).slice(0,250));
  };
  const events = async () => (await db.query("SELECT event_type,event_revision FROM appointment_notification_events WHERE appointment_id=$1 ORDER BY id", [row.id])).rows;
  await check(await page.request.patch(pathFor,{headers:{"X-Location-Id":String(other)},data:draft("10:00")}),404);
  await check(await patch(draft("10:00",second)),400);
  await db.query("INSERT INTO barber_services(barber_id,service_id,location_id) VALUES($1,$2,$3)", [second, service, main]);
  const who = (await db.query("INSERT INTO users(username,email,display_name,password_hash,status) SELECT 'qa-own','own@example.test','Rui',password_hash,'active' FROM users WHERE username='qa-agenda' RETURNING id")).rows[0].id;
  await db.query("INSERT INTO user_access_scopes(user_id,location_id,preset_key) VALUES($1,$2,'consultation')",[who,main]);
  const own = await page.context().browser()!.newContext({baseURL:base});
  try {
    assert.ok((await own.request.post("/api/admin/login",{data:{username:"qa-own",password}})).ok());
    await check(await own.request.patch(pathFor,{headers,data:draft("10:00",second)}),403);
    await check(await own.request.post(pathFor+"/move-preview",{headers,data:draft("10:00",second)}),403);
    await check(await own.request.post(pathFor+"/move-preview",{headers,data:draft("10:00")}),403);
    await check(await own.request.post("/api/admin/agenda-blocks/move-busy",{headers,data:{barberIds:[professional],date:day}}),403);
  } finally { await own.close(); }
  await createAgendaBlock(db,main,{barberId:second,startTime:at("17:00"),endTime:at("18:00"),reason:"Férias QA"});
  await check(await patch(draft("17:00",second)),409);
  await check(await patch(draft("12:30")),400);
  await check(await patch({ ...draft("10:00"), servicePriceCents: 0 }),400);
  await check(await patch({startTime:at("10:00")}),409);
  await check(await patch(draft("09:00")),200);
  assert.deepEqual(await events(),[]);
  const results = await Promise.all([patch(draft("10:00")),patch(draft("11:00"))]);
  assert.deepEqual(results.map(r=>r.status()).sort(), [200,409], await Promise.all(results.map(r=>r.text())).then(rows=>rows.map(r=>r.slice(0,150)).join(" ")));
  await check(await patch({ status: "cancelled", expectedEditRevision:0 }, pathFor + "/status"),409);
  await check(await patch({ barberId: second, expectedEditRevision:0 }),409);
  const tokenUrl = "/api/appointments/";
  const read = await page.request.get(tokenUrl + "token/" + row.cancel_token);
  assert.equal((await read.json()).editRevision,1);
  for (const action of ["cancel","reschedule"]) {
    await check(await page.request.post(tokenUrl + action + "/" + row.cancel_token, {data:{startTime:at("14:30"),expectedEditRevision:0}}),409);
  }
  const current = async () => (await db.query("SELECT * FROM appointments WHERE id=$1",[row.id])).rows[0];
  const first = await current();
  assert.equal(first.edit_revision,1);
  await check(await patch({ ...draft("10:00",second,1),startTime:first.start_time.toISOString() }),200);
  assert.deepEqual(await events(),[{event_type:"appointment_rescheduled",event_revision:1},{event_type:"appointment_updated",event_revision:2}]);
  const final = await current();
  assert.equal(final.edit_revision,2);
  assert.equal(final.reschedule_revision,0);
  assert.equal(final.duration_minutes,45);
  assert.equal(final.service_price_cents_snapshot,1700);
  assert.equal(final.cancel_token,row.cancel_token);
  assert.equal(final.customer_name,first.customer_name);
  assert.equal(final.barber_id,second);
  assert.deepEqual((await db.query("SELECT extra_definition_id,amount_cents_snapshot FROM appointment_extras WHERE appointment_id=$1",[row.id])).rows,[{extra_definition_id:extraId,amount_cents_snapshot:250}]);
  const tomorrow = new Date(date);
  tomorrow.setUTCDate(date.getUTCDate()+1);
  const combo = await create("18:00","Carlos Santos");
  const simultaneous = { ...draft("10:00",second), startTime:calendarTimeInTimeZone(tomorrow,"11:30","Europe/Lisbon").toISOString() };
  const repeats=await Promise.all([0,1].map(()=>patch(simultaneous,tokenUrl+combo.id)));
  assert.deepEqual(repeats.map(r=>r.status()).sort(),[200,409]);
  const combined = (await db.query("SELECT id,event_type,new_start_time,payload_snapshot FROM appointment_notification_events WHERE appointment_id=$1",[combo.id])).rows;
  assert.equal(combined.length,1);
  assert.equal(combined[0].event_type,"appointment_rescheduled");
  assert.equal(combined[0].new_start_time.toISOString(),simultaneous.startTime);
  assert.equal((await db.query("SELECT barber_id FROM appointments WHERE id=$1",[combo.id])).rows[0].barber_id,second);

  const submissions: string[] = [];
  const sms = createAppointmentSmsFallback(db,{submit:async payload=>{
    submissions.push(payload.text);
    return { status:"accepted", messageId:"simulation" };
  }},
    {enabled:true,businessKey:"qa-preview",locationIds:[main],eligibleFrom:new Date(0),contactKeySecret:"preview-local-test-secret".repeat(3)});
  await db.query("INSERT INTO appointment_sms_submission_control(business_key,provider,paused) VALUES('qa-preview','simulated',false)");
  await db.query("UPDATE appointments SET customer_phone='+351910000000' WHERE id=$1",[combo.id]);
  assert.equal(await sms.canNotifyMove(combo.id,main,tomorrow,"appointment_updated"),false);
  await sms.setPreference(main,"+351910000000",true);
  assert.equal(await sms.canNotifyMove(combo.id,main,tomorrow,"appointment_updated"),true);
  await sms.setPreference(main,"+351910000000",false);
  assert.equal(await sms.canNotifyMove(combo.id,main,tomorrow,"appointment_updated"),false);
  assert.equal((await db.query("SELECT count(*)::int n FROM appointment_sms_attempts")).rows[0].n,0);
  assert.equal(submissions.length,0);
  await sms.setPreference(main,"+351910000000",true);
  const eventId = combined[0].id;
  await db.query("UPDATE appointment_notification_events SET whatsapp_status='skipped' WHERE id=$1",[eventId]);
  const smsDecisions = await Promise.all([sms.canContinueToEmail(eventId),sms.canContinueToEmail(eventId)]);
  assert.deepEqual(smsDecisions,[false,false]);
  assert.equal(submissions.length,1);
  assert.match(submissions[0],/Reserva reagendada/);
  assert.doesNotMatch(submissions[0],/barbeiro/i);
  assert.equal((await db.query("SELECT segments FROM appointment_sms_attempts WHERE event_id=$1",[eventId])).rows[0].segments,1);
  console.log("PASS single simulated SMS using Beauty templates across duplicate calls");
  console.log("PASS own permissions, block, extras, day + time + professional, replay, SMS preview without reservations");
  assert.equal((await db.query("SELECT count(*)::int n FROM audit_logs WHERE entity_type='appointment' AND entity_id=$1",[row.id])).rows[0].n,2);
  const guest = await page.context().browser()!.newContext({ baseURL: base, serviceWorkers:"block" });
  try {
    await guest.route("**/*",route=>new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const detail = await guest.newPage();
    for (const token of [row.cancel_token,combo.cancel_token]) {
      for (const action of ["reschedule","cancel"]) {
        await detail.goto("/"+action+"/"+token);
        await detail.getByRole("heading",{name:action==="cancel" ? "Cancelar marcação" : "Reagendar marcação"}).first().waitFor({timeout:10000});
        await detail.getByText(/Miguel/).first().waitFor({timeout:5000});
      }
    }
    assert.equal((await current()).edit_revision,2);
    assert.equal((await events()).length,2);
    console.log("PASS both original management links after barber-only and combined moves, anonymous browser");
  } finally { await guest.close(); }
  const clash = await create("14:00","Rui Sousa");
  const extra = await create("15:00","Luís Costa");
  const competing = await Promise.all([clash,extra].map(r=>patch(draft("16:00"),tokenUrl+r.id)));
  assert.deepEqual(competing.map(r=>r.status()).sort(),[200,409]);
  await check(await page.request.post(tokenUrl+"reschedule/"+row.cancel_token,
    {data:{expectedEditRevision:2,startTime:first.start_time.toISOString()}}),400);
  const rescheduled = await page.request.post(tokenUrl+"reschedule/"+row.cancel_token,
    {data:{expectedEditRevision:2,startTime:at("14:30")}});
  await check(rescheduled,200);
  assert.equal((await current()).reschedule_revision,1);
  await check(await page.request.post(tokenUrl+"cancel/"+row.cancel_token,{data:{expectedEditRevision:3}}),200);
  await check(await page.request.post(tokenUrl+"cancel/"+row.cancel_token,{data:{expectedEditRevision:3}}),200);
  assert.equal((await events()).filter(r=>r.event_type==="appointment_cancelled").length,1);
  console.log("PASS concurrency, CAS, no-op, authorization scope, services, time, audit, events and public token");
  const demo = await create("09:00","Pedro Martins");
  const snap = async (p: Page, name: string) => {
    await p.waitForTimeout(300);
    if (process.env.MOVE_EVIDENCE) await p.screenshot({path:path.join(process.env.MOVE_EVIDENCE,name+".png")});
  };
  async function open(p: Page) {
    p.setDefaultTimeout(12000);
    p.on("pageerror",err=>console.log("browser",err.message.slice(0,150)));
    console.log("opening",day);
    await p.goto("/admin",{waitUntil:"domcontentloaded"});
    console.log("DOM ready");
    const nextWeek = p.getByRole("button",{name:"Semana seguinte"});
    await nextWeek.waitFor();
    if (!await p.getByTestId("weekly-agenda-day-"+day).count()) await nextWeek.click();
    await p.locator('[data-move-row="'+demo.id+'"]').waitFor({state:"attached"});
  }
  async function desktop(page: Page, engine: string) {
  await page.setViewportSize({width:1366,height:900});
  await open(page);
  await page.getByTestId("weekly-agenda-day-"+day).click();
  const grid=page.getByTestId("day-agenda-grid");
  const source=grid.getByRole("button",{name:/Pedro Martins/});
  const dest=grid.getByRole("button",{name:/Miguel.*11:30/});
  await source.scrollIntoViewIfNeeded();
  await dest.scrollIntoViewIfNeeded();
  console.log("drag started");
  let lookups = 0;
  page.on("request", r => { if (r.url().endsWith("/move-busy")) lookups++; });
  await source.hover();
  await page.mouse.down();
  await page.mouse.move((await source.boundingBox())!.x + 10, (await source.boundingBox())!.y + 10);
  await grid.locator("[data-move-slot]").first().waitFor({state:"attached"});
  assert.ok(await grid.getByRole("button",{name:/Miguel.*16:30/}).isDisabled());
  assert.ok(await grid.getByRole("button",{name:/Miguel.*17:00/}).isDisabled());
  const invalid = grid.getByRole("button",{name:/Miguel.*16:30/});
  assert.equal(await invalid.getAttribute("data-move-slot"),null);
  await dest.hover();
  await dest.hover({position:{x:35,y:10}});
  await page.getByTestId("move-ghost").waitFor();
  const height = await page.getByTestId("move-ghost").evaluate(el=>el.getBoundingClientRect().height);
  const gap = (await grid.getByRole("button",{name:/Miguel.*12:00/}).boundingBox())!.y-(await dest.boundingBox())!.y;
  assert.ok(Math.abs(height - 1.5 * gap) <= 1);
  assert.equal(lookups,1,"one lookup for the professional shared between two locations");
  await snap(page,engine+"-desktop-arrastar");
  await page.mouse.up();
  assert.equal(await grid.locator("[data-move-slot]").count(),0);
  const dialog=page.getByRole("dialog",{name:"Mover marcação"});
  await dialog.getByText(/Envios automáticos suspensos/).waitFor();
  assert.match(await dialog.innerText(),/11:30–12:15/);
  assert.match(await dialog.innerText(),/Novo horário e profissional/);
  await snap(page,engine+"-desktop-confirmar");
  await dialog.getByRole("button",{name:"Cancelar",exact:true}).click();
  await dialog.waitFor({state:"hidden"});
  await source.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button",{name:"Mover marcação"}).click();
  await dialog.getByText(/Escolha um horário/).waitFor();
  await dialog.getByLabel("Nova hora", {exact:true}).fill("11:30");
  await dialog.getByText(/Envios automáticos suspensos/).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  // Either fixture could have won the earlier race for 16:00.
  const original = (await db.query("SELECT * FROM appointments WHERE id=$1",[extra.id])).rows[0];
  await grid.getByRole("button",{name:/Luís Costa/}).click();
  await page.getByRole("button",{name:"Editar",exact:true}).click();
  const edit = page.getByRole("dialog",{name:"Editar marcação",exact:true});
  const professionalField = edit.getByRole("combobox",{name:/^Barbeiro$|^Profissional$/i});
  const save = edit.getByRole("button",{name:"Guardar alterações"});
  await professionalField.click();
  await page.getByRole("option",{name:"Miguel",exact:true}).click();
  await edit.getByLabel("Hora",{exact:true}).click();
  await page.getByRole("option",{name:/^17[:h]00$/}).click();
  // Miguel is blocked but Rui is free. Do not silently change the professional.
  await edit.getByRole("status").filter({hasText:/disponível|disponíveis/i}).first().waitFor();
  assert.match(await professionalField.innerText(),/Miguel/);
  assert.equal(await save.isDisabled(),true);
  await snap(page,engine+"-editor");
  await professionalField.click();
  await page.getByRole("option",{name:"Rui",exact:true}).click();
  assert.equal(await save.isEnabled(),true);
  if (engine === "webkit") {
    await edit.getByLabel("Hora",{exact:true}).click();
    await page.getByRole("option",{name:/^11[:h]30$/}).click();
    await professionalField.click();
    await page.getByRole("option",{name:"Miguel",exact:true}).click();
    await save.click();
    await edit.waitFor({state:"hidden"});
  } else await page.keyboard.press("Escape");
  const edited = (await db.query("SELECT * FROM appointments WHERE id=$1",[extra.id])).rows[0];
  assert.equal(edited.edit_revision,original.edit_revision + Number(engine==="webkit"));
  assert.equal(edited.barber_id,engine==="webkit"?second:professional);
  assert.equal(edited.start_time.toISOString(),engine==="webkit" ? at("11:30") : original.start_time.toISOString());
  assert.equal(edited.duration_minutes,45);
  assert.equal(edited.service_price_cents_snapshot,1700);
  console.log("PASS",engine,"desktop drag, keyboard, professional change, blocked edit and cancel");
  }
  await desktop(page,"chromium");
  for (const engine of ["chromium","webkit"]) {
    const browser = engine==="webkit" ? await webkit.launch() : page.context().browser()!;
    const context=await browser.newContext({baseURL:base,viewport:{width:390,height:844},hasTouch:true,isMobile:true,timezoneId:"Europe/Lisbon",serviceWorkers:"block"});
    try {
      await context.route("**/*",route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
      const phone=await context.newPage();
      const auth=await phone.request.post("/api/admin/login",{data:{username:"qa-agenda",password}});
      assert.ok(auth.ok());
      if(engine==="webkit") {
        const desktopContext=await browser.newContext({baseURL:base,timezoneId:"Europe/Lisbon",serviceWorkers:"block",storageState:await context.storageState()});
        try {
          await desktopContext.route("**/*",route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
          await desktop(await desktopContext.newPage(),engine);
        } finally { await desktopContext.close(); }
      }
      await open(phone);
      const item=phone.locator('[data-move-row="'+demo.id+'"]');
      await item.evaluate(el=>el.scrollIntoView({block:"center"}));
      const box=(await item.boundingBox())!;
      const cdp=engine==="chromium"?await context.newCDPSession(phone):null;
      const touch=async (type:"touchStart"|"touchMove"|"touchEnd"|"touchCancel",y:number) => {
        if(cdp) return cdp.send("Input.dispatchTouchEvent",{type,touchPoints:type==="touchStart"||type==="touchMove"?[{x:160,y}]:[]});
        await item.evaluate((el,{type,y})=>{
          const event=new Event(type.toLowerCase(),{bubbles:true,cancelable:true});
          const pt={identifier:3,clientX:160,clientY:y};
          Object.assign(event,{touches:type==="touchEnd"?[]:[pt],changedTouches:[pt]});
          el.dispatchEvent(event);
        },{type,y});
      };
      let y=box.y+box.height/2;
      if(cdp) {
        const before=await phone.evaluate(()=>scrollY);
        await touch("touchStart",y);
        await touch("touchMove",y-75);
        await touch("touchEnd",y-75);
        await phone.waitForTimeout(550);
        assert.equal(await phone.getByTestId("move-ruler").count(),0);
        assert.notEqual(await phone.evaluate(()=>scrollY),before);
        await item.evaluate(el=>el.scrollIntoView({block:"center"}));
        y=(await item.boundingBox())!.y+box.height/2;
      }
      await touch("touchStart",y);
      const ruler=phone.getByTestId("move-ruler");
      await ruler.waitFor();
      const list=ruler.locator("div.overflow-hidden");
      const bounds=(await list.boundingBox())!;
      const scroll=await list.evaluate(el=>el.scrollTop);
      await touch("touchMove",bounds.y+bounds.height-12);
      await phone.waitForTimeout(320);
      assert.ok(await list.evaluate(el=>el.scrollTop)>scroll);
      await touch("touchCancel",0);
      await ruler.waitFor({state:"detached"});
      assert.equal(await phone.getByRole("dialog").count(),0);
      console.log("PASS",engine,"edge scroll and touch cancellation");
      const afterScroll = (await item.boundingBox())!;
      await touch("touchStart",afterScroll.y + afterScroll.height * 0.85);
      await phone.getByTestId("move-ruler").waitFor();
      await ruler.locator('[data-valid-start]').first().waitFor({state:"attached"});
      assert.equal(await ruler.locator('[data-valid-start]').filter({hasText:"12:30"}).count(),0);
      const initialTop = await list.evaluate(el=>el.scrollTop);
      const requests: string[] = [];
      const record = (request: import("playwright").Request) => {
        const path = new URL(request.url()).pathname;
        if (path.endsWith("/move-busy") || path.endsWith("/move-preview") || request.method()==="PATCH") requests.push(path);
      };
      phone.on("request", record);
      await touch("touchMove",bounds.y+bounds.height-16);
      await phone.waitForFunction(top=>document.querySelector("[data-testid=move-ruler] .overflow-hidden")!.scrollTop >= top+55, initialTop);
      // Stop edge scrolling, then target the centre of a visible, valid start row.
      await touch("touchMove",bounds.y+bounds.height/2);
      const target = await list.evaluate(el=>{
        const {top,height}=el.getBoundingClientRect();
        const rows=Array.from(el.querySelectorAll("[data-valid-start]"),row=>{
          const box=row.getBoundingClientRect();
          return {time:row.textContent!, y:box.y+box.height/2, distance:Math.abs(box.y+box.height/2-top-height/2)};
        });
        return rows.filter(r=>r.distance<height/2-60).sort((a,b)=>a.distance-b.distance)[0];
      });
      assert.ok(target);
      await touch("touchMove", target.y);
      await ruler.locator("p").filter({hasText:target.time+"–"}).waitFor();
      const ghost = (await list.locator(".absolute").boundingBox())!;
      assert.ok(Math.abs(ghost.y+24-target.y)<=1 && Math.abs(ghost.height-72)<=1);
      phone.off("request",record);
      assert.deepEqual(requests,[]);
      await snap(phone,engine+"-arrastar");
      await touch("touchEnd",target.y+2);
      const panel=phone.getByRole("dialog",{name:"Mover marcação"});
      await panel.getByText(/Envios automáticos suspensos/).waitFor();
      assert.ok((await panel.innerText()).includes(target.time+"–"));
      await snap(phone,engine+"-confirmar");
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
      if(engine==="webkit") {
        await panel.getByRole("button",{name:"Confirmar alteração"}).click();
        await panel.waitFor({state:"hidden"});
      } else await phone.keyboard.press("Escape");
      console.log("PASS",engine,"mobile, long press, duration and confirmation");
    } finally {
      await context.close();
      console.log(engine, "mobile context closed");
      if (engine === "webkit") await browser.close();
    }
  }
  console.log("checking final appointment and outbox");
  assert.equal((await db.query("SELECT edit_revision FROM appointments WHERE id=$1",[demo.id])).rows[0].edit_revision,1);
  assert.equal((await db.query("SELECT count(*)::int n FROM appointment_notification_events WHERE appointment_id=$1",[demo.id])).rows[0].n,1);
  // Selecting the second service keeps its professional and the original appointment ID.
  const dayAfter = new Date(date);
  dayAfter.setUTCDate(dayAfter.getUTCDate()+1);
  const nextKey = dayAfter.toISOString().slice(0,10);
  const otherService = (await db.query("INSERT INTO services(name,description,price,duration,is_visible) VALUES('Acabamento QA','QA',1200,30,true) RETURNING id")).rows[0].id;
  await db.query("INSERT INTO service_locations(service_id,location_id,is_active) VALUES($1,$2,true)", [otherService, main]);
  await db.query("INSERT INTO barber_services(barber_id,service_id,location_id) VALUES($1,$2,$3)", [second, otherService, main]);
  await db.query("INSERT INTO business_feature_settings(feature_name,location_id,enabled) VALUES('multiServiceAppointments',$1,true) ON CONFLICT (feature_name,location_id) WHERE location_id IS NOT NULL DO UPDATE SET enabled=true",[main]);
  const {createMultiServiceAppointmentWithPool} = await import("../../server/multi-service-appointment-engine");
  const pair = await createMultiServiceAppointmentWithPool(db, {
    locationId:main, startTime:calendarTimeInTimeZone(dayAfter,"09:00","Europe/Lisbon").toISOString(),
    customerName:"Exemplo Combinado",customerPhone:"+351910000001",customerEmail:null,cancelToken:randomUUID(),
    services:[{serviceId:service,barberId:professional},{serviceId:otherService,barberId:second}],
  },{masterEnabled:true,businessVertical:"beauty"});
  assert.equal(pair.segments.length,2);
  await open(page);
  await page.getByTestId("weekly-agenda-day-"+nextKey).click();
  await page.getByTestId("day-agenda-grid").getByRole("button",{name:/Exemplo Combinado.*Serviço 2 de 2/}).click();
  await page.getByRole("button",{name:"Mover marcação"}).click();
  const move = page.getByRole("dialog",{name:"Mover marcação"});
  assert.match(await move.getByLabel("Profissional de destino").innerText(),/Miguel/);
  assert.match(await move.innerText(),/Acabamento QA/);
  const preview = page.waitForRequest(r => r.url().endsWith("/move-preview"));
  await move.getByLabel("Nova hora",{exact:true}).fill("10:30");
  const request = await preview;
  assert.ok(request.url().endsWith("/appointments/"+pair.appointment.id+"/move-preview"));
  assert.deepEqual(request.postDataJSON().segmentBarberIds,[professional,second]);
  assert.equal(request.postDataJSON().startTime, calendarTimeInTimeZone(dayAfter,"10:00","Europe/Lisbon").toISOString());
  await snap(page,"segundo-servico");
  await move.getByRole("button",{name:"Cancelar",exact:true}).click();
  console.log("PASS second segment, same parent, original assignments, offset and cancel");
  // Drag the second service, keeping the visible time distinct from the parent start.
  await move.waitFor({state:"hidden"});
  const grid = page.getByTestId("day-agenda-grid");
  const card = grid.getByRole("button",{name:/Exemplo Combinado.*Serviço 2 de 2/});
  await card.evaluate(el=>el.scrollIntoView({block:"center"}));
  const box=(await card.boundingBox())!;
  await page.mouse.move(box.x+18, box.y+box.height-3);
  await page.mouse.down();
  await page.mouse.move(box.x+31, box.y+box.height-3);
  const target=grid.getByRole("button",{name:/Miguel.*10:30/});
  await grid.locator("[data-move-slot]").first().waitFor({state:"attached"});
  assert.equal(await target.getAttribute("data-move-slot"),nextKey+"/630/"+second);
  await target.hover({position:{x:25,y:10}});
  const ghost=page.getByTestId("move-ghost");
  assert.match(await ghost.innerText(),/10:30–11:00/);
  await snap(page,"segundo-arrastar");
  await page.mouse.up();
  await move.getByText(/Envios automáticos suspensos/).waitFor();
  assert.equal(await move.getByLabel("Nova hora",{exact:true}).inputValue(),"10:30");
  await snap(page,"segundo-confirmar");
  const saved=page.waitForRequest(r=>r.method()==="PATCH" && r.url().endsWith("/appointments/"+pair.appointment.id));
  await move.getByRole("button",{name:"Confirmar alteração"}).click();
  const body=(await saved).postDataJSON();
  assert.deepEqual(body.segmentBarberIds,[professional,second]);
  assert.equal(body.startTime,request.postDataJSON().startTime);
  await move.waitFor({state:"hidden"});
  const segments=(await db.query("SELECT barber_id, start_time FROM appointment_service_segments WHERE appointment_id=$1 ORDER BY position",[pair.appointment.id])).rows;
  assert.deepEqual(segments.map(r=>r.barber_id),[professional,second]);
  assert.deepEqual(segments.map(r=>r.start_time.toISOString()),["10:00","10:30"].map(t=>calendarTimeInTimeZone(dayAfter,t,"Europe/Lisbon").toISOString()));
  console.log("PASS dragged segment 2, 10:30 preview / confirmation / storage, original team, start of plan 10:00");
}
