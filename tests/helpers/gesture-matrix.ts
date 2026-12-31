import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {existsSync} from "node:fs";
import path from "node:path";
import type pg from "pg";
import {webkit, type Page} from "playwright";
import {calendarTimeInTimeZone} from "../../client/src/lib/availability";
import {createAgendaBlock} from "../../server/agenda-blocks";

export async function exerciseGestures({page,db,main,professional,service,base}:{
 page:Page;db:pg.Pool;main:number;professional:number;service:number;base:string;
}){
 assert.equal(new URL(base).hostname,"127.0.0.1");
 const out=process.env.MOVE_EVIDENCE!;
 const before=process.env.AGENDA_GESTURES==="before";
 const dist=path.resolve(before?path.join(out,"before"):"dist/public");
 assert.ok(existsSync(path.join(dist,"index.html")));
 const date=new Date();
 date.setUTCDate(date.getUTCDate()+8-(date.getUTCDay()||7)+1);
 const day=date.toISOString().slice(0,10);
 const at=(time:string)=>calendarTimeInTimeZone(date,time,"Europe/Lisbon").toISOString();
 await db.query("UPDATE barbers SET name='Rui' WHERE id=$1",[professional]);
 async function colleague(name:string,eligible:boolean){
   const id=(await db.query("INSERT INTO barbers(name,specialty,is_visible) VALUES($1,'QA',true) RETURNING id",[name])).rows[0].id;
   await db.query("INSERT INTO barber_locations(barber_id,location_id,is_active) VALUES ($1,$2,true)",[id,main]);
   if(eligible)await db.query("INSERT INTO barber_services(barber_id,service_id,location_id) VALUES ($1,$2,$3)",[id,service,main]);
   return id;
 }
 const second=await colleague("Miguel",true);
 const incompatible=await colleague("SemCompetencia",false);
 const demo:number[]=[];
 for (const [i,duration] of [45,30,60,90].entries()){
   const t=["12:00","09:00","10:00","15:30"][i];
   demo.push((await db.query("INSERT INTO appointments(location_id,barber_id,service_id,start_time,duration_minutes,service_name_snapshot,service_price_cents_snapshot,customer_name,customer_phone,cancel_token) VALUES ($1,$2,$3,$4,$5,'Serviço QA',1700,$6,'',$7) RETURNING id",
     [main,professional,service,at(t),duration,"Movimento "+duration,randomUUID()])).rows[0].id);
 }
 await createAgendaBlock(db,main,{barberId:second,startTime:at("13:00"),endTime:at("13:30"),reason:"Pausa QA"});
 const image=async(p:Page,n:string)=>{if(out)await p.screenshot({path:path.join(out,(before?"before-":"after-")+n+".png"),timeout:4000})};
 for(const engine of ["chromium","webkit"]){
  const browser=engine==="webkit"?await webkit.launch():page.context().browser()!;
  try{
   for(const width of (before?[390,1366]:[1366,390,360,430,540])){
    const phone=width<1000;
    const context=await browser.newContext({storageState:await page.context().storageState(),baseURL:base,viewport:{width,height:phone?800:860},hasTouch:phone,isMobile:phone,timezoneId:"Europe/Lisbon",serviceWorkers:"block"});
    const p=await context.newPage();p.setDefaultTimeout(7500);
    const tag=engine+"-"+width;
    let delay=0;
    await context.route("**/*",async route=>{
      const u=new URL(route.request().url());
      if(u.origin!==base)return route.abort();
      if(u.pathname.startsWith("/api/")){
        if(delay&&u.pathname.endsWith("/move-busy"))await new Promise(r=>setTimeout(r,delay));
        return route.continue().catch(()=>{});
      }
      const file=path.resolve(dist,u.pathname==="/admin"?"index.html":u.pathname.slice(1));
      return file.startsWith(dist+path.sep)&&existsSync(file)?route.fulfill({path:file}):route.abort();
    });
    try{
     await p.goto("/admin",{waitUntil:"domcontentloaded"});
     const next=p.getByRole("button",{name:"Semana seguinte"});await next.waitFor();
     const dayButton=p.getByTestId("weekly-agenda-day-"+day);
     if(!await dayButton.count())await next.click();
     if(!phone)await dayButton.click();
     await p.locator('[data-move-row="'+demo[0]+'"]').first().waitFor({state:"attached"});
     const panel=p.getByRole("dialog",{name:"Mover marcação"});
     const hour=panel.getByLabel("Nova hora",{exact:true});
     const ruler=p.getByTestId("move-ruler");
     const list=ruler.locator("div.overflow-hidden");
     const grid=p.getByTestId("day-agenda-grid");
     const ghost=p.getByTestId("move-ghost");
     if(phone){
       const item=p.locator('[data-move-row="'+demo[0]+'"]:visible').first();
       await item.evaluate(el=>el.scrollIntoView({block:"center"}));
       const send=(moves:[string,number][])=>item.evaluate((el,moves)=>{
          for(const [type,y] of moves){
           const e=new Event("touch"+type,{bubbles:true,cancelable:true});
           const pt={identifier:3,clientX:160,clientY:y};
           Object.assign(e,{touches:type==="end"?[]:[pt],changedTouches:[pt]});el.dispatchEvent(e);
          }
          return document.querySelector("[data-testid=move-ruler] p:nth-child(2)")?.textContent;
       },moves);
       if(!before && width===390){
         for(const mode of ["micro","outside","busy","cancel"]){
           const box=(await item.boundingBox())!,start=box.y+box.height/2;
           await send([["start",start]]);
           await list.locator("[data-valid-start]").first().waitFor({state:"attached"});
           const point=mode==="micro"?start+2:mode==="outside"?3:
             await list.getByText(mode==="busy"?"10:00":"14:00",{exact:true}).evaluate(el=>el.getBoundingClientRect().top+24);
           await send([["move",point],[mode==="cancel"?"cancel":"end",point]]);
           await ruler.waitFor({state:"detached"});
           assert.equal(await panel.count(),0);
         }
         console.log("negative",tag,"micro, outside, busy and touchcancel OK");
       }
       for(const old of ["10:00","11:00"]){
         const box=(await item.boundingBox())!;
         await send([["start",box.y+box.height/2]]);
         await list.locator("[data-valid-start]").first().waitFor({state:"attached"});
         const point=async(time:string)=>list.getByText(time,{exact:true}).evaluate(el=>el.getBoundingClientRect().top+24);
         await send([["move",await point(old)]]);
         await p.waitForTimeout(100);
         const target=await point("14:00");
         const bb=(await list.boundingBox())!;
         assert.ok(target>=bb.y && target<bb.y+bb.height,"target outside");
         const lastLabel=await ruler.locator("p").nth(1).innerText();
         if(old==="11:00"&&width===390)await image(p,tag+"-first");
         assert.equal(await list.getByText("14:00",{exact:true}).getAttribute("data-valid-start"),"true");
         const painted=await send([["move",target],["end",target]]);
         await p.waitForTimeout(210);
         const result=await panel.count()?await hour.inputValue():"cancel";
         console.log("same-turn",tag,old,"prior",lastLabel,"target 14:00",painted,result);
         if(!before)assert.equal(result,"14:00");
         if(await panel.count())await p.keyboard.press("Escape");
         await panel.waitFor({state:"hidden"});
       }
     }else{
       const src=grid.getByRole("button",{name:/Movimento 45/});
       const dest=grid.getByRole("button",{name:/Miguel.*12:00/});
       await src.evaluate(el=>el.scrollIntoView({block:"center"}));
       const box=(await src.boundingBox())!;
       await p.mouse.move(box.x+11,box.y+box.height-4);
       await p.mouse.down();
       await p.mouse.move(box.x+28,box.y+box.height-5);
       await grid.locator("[data-move-slot]").first().waitFor({state:"attached"});
       const pos=(await dest.boundingBox())!;
       await p.mouse.move(pos.x+25,pos.y+pos.height/2);
       await p.waitForTimeout(140);
       const label=await ghost.count()?await ghost.innerText():"-";
       await image(p,tag+"-offset");
       await p.mouse.up();
       await p.waitForTimeout(240);
       const result=await panel.count()?await hour.inputValue():"cancel";
       console.log("bottom-grab",tag,"target 12:00",label,result);
       if(!before)assert.equal(result,"12:00");
       if(await panel.count())await p.keyboard.press("Escape");
       await panel.waitFor({state:"hidden"});
     }
     // Independent checks of actual highlight, painted period, dialog, submitted payload and row.
     const confirm=panel.getByRole("button",{name:"Confirmar alteração"});
     async function closeMove(time:string, id:number, targetId:number, save:boolean) {
       await hour.waitFor();
       assert.equal(await hour.inputValue(),time);
       assert.equal(await panel.getByLabel("Profissional de destino").innerText(),targetId===second?"Miguel":"Rui");
       if(save){
         const beforeSave=await db.query("SELECT * FROM appointments WHERE id=$1",[id]);
         await panel.getByText(/Envios automáticos suspensos/).waitFor();
         const sent=p.waitForRequest(r=>r.method()==="PATCH"&&r.url().endsWith("/appointments/"+id));
         await image(p,tag+"-confirmation");
         await confirm.click();
         const body=(await sent).postDataJSON();
         assert.equal(body.startTime,at(time));assert.equal(body.barberId,targetId);
         await panel.waitFor({state:"detached"});
         const original=beforeSave.rows[0];
         const saved=(await db.query("SELECT * FROM appointments WHERE id=$1",[id])).rows[0];
         assert.equal(saved.start_time.toISOString(),at(time));
         assert.equal(saved.barber_id,targetId);
         assert.equal(saved.edit_revision,original.edit_revision+1);
         assert.equal(saved.duration_minutes,original.duration_minutes);
         assert.equal(saved.service_price_cents_snapshot,original.service_price_cents_snapshot);
         assert.equal((await db.query("SELECT count(*)::int n FROM appointment_notification_events WHERE appointment_id=$1 AND event_type='appointment_rescheduled'",[id])).rows[0].n,saved.edit_revision);
         console.log("PERSIST",tag,saved.duration_minutes,time,targetId===second?"Miguel":"Rui","DB and event OK");
         // Return the synthetic row to the starting point through the same revision-checked API.
         const response=await p.request.patch("/api/appointments/"+id,{headers:{"X-Location-Id":String(main)},data:{
           intent:"move",barberId:professional,startTime:original.start_time.toISOString(),expectedEditRevision:saved.edit_revision}});
         assert.equal(response.status(),200,(await response.text()).slice(0,120));
       }else{
         await p.keyboard.press("Escape");
         await panel.waitFor({state:"detached"});
       }
       assert.equal(await ghost.count()+await ruler.count(),0);
     }
     const durations=[45,30,60,90];
     const rowIndex=[0,3,1,2,0,3,1,2,0,0];
     let starts=0, writes=0, phases=0;
     p.on("request",r=>{
       if(r.url().endsWith("/move-busy"))starts++;
       if(r.method()==="PATCH")writes++;
       if(/\/(move-busy|move-preview)$/.test(r.url())||r.method()==="PATCH")phases++;
     });
     function range(t:string,duration:number){
        const [h,m]=t.split(":").map(Number);
        const end=h*60+m+duration;
        return t+"–"+String(Math.floor(end/60)).padStart(2,"0")+":"+String(end%60).padStart(2,"0");
     }
     if(!before && phone){
       const cdp=engine==="chromium"?await context.newCDPSession(p):null;
       for(const [i,index] of rowIndex.entries()){
         delay=i===2?430:0;
         const id=demo[index],duration=durations[index];
         const item=p.locator('[data-move-row="'+id+'"]:visible').first();
         const y0=await item.evaluate((el,offset)=>{
           el.scrollIntoView({block:"center"});window.scrollBy(0,offset);
           const b=el.getBoundingClientRect();return b.top+b.height*0.62;
         },[0,-49,55,-32][i%4]);
         const top=await p.evaluate(()=>scrollY);
         const press=async (type:"touchStart"|"touchMove"|"touchEnd"|"touchCancel",y:number,x=156)=>{
           if(cdp&&i<8){
             await cdp.send("Input.dispatchTouchEvent",{type,touchPoints:type==="touchStart"||type==="touchMove"?[{x,y}]:[]});
           }else await item.evaluate((el,{x,y,type})=>{
             const evt=new Event(type.toLowerCase(),{bubbles:true,cancelable:true});
             const pt={identifier:3,clientX:x,clientY:y};
             Object.assign(evt,{touches:/End|Cancel/.test(type)?[]:[pt],changedTouches:[pt]});el.dispatchEvent(evt);
           },{x,y,type});
         };
         const prev=starts;
         await press("touchStart",y0);
         await ruler.waitFor();
         if(i===2)await press("touchMove",y0+33);
         await list.locator("[data-valid-start]").first().waitFor({state:"attached"});
         const atStart=phases;
         assert.ok(starts-prev<=1);
         const b=(await list.boundingBox())!;
         const choose=async()=>list.evaluate((el,i)=>{
           const r=el.getBoundingClientRect();
           const valid=Array.from(el.querySelectorAll("[data-valid-start]"),x=>{
             const b=x.getBoundingClientRect();
             return {time:x.textContent!,y:b.top+b.height/2};
           }).filter(s=>s.y>r.top+60&&s.y<r.bottom-60);
           return valid[i%valid.length];
         },i);
         let time:string;
         if(i>=8){
           // Release during scrolling, not after returning to a stable centre cell.
           const sign=i===8?1:-1;
           // Approach each edge from the other side, keeping legal cells ahead.
           const initial=await list.evaluate(el=>el.scrollTop);
           await press("touchMove",sign===1?b.y+14:b.y+b.height-14);
           await p.waitForFunction(({initial,sign})=>{
             const ruler=document.querySelector<HTMLElement>("[data-testid=move-ruler] .overflow-hidden")!;
             return (initial-ruler.scrollTop)*sign>55 &&
               (sign>0 ? ruler.scrollTop+ruler.clientHeight<13*96 : ruler.scrollTop>13*96);
           },{initial,sign});
           const result=await item.evaluate(async(el,{sign})=>{
             const list=document.querySelector<HTMLElement>("[data-testid=move-ruler] .overflow-hidden")!;
             const b=list.getBoundingClientRect(),initial=list.scrollTop;
             const y=sign>0?b.bottom-16:b.top+16;
             const pt={identifier:3,clientX:156,clientY:y};
             el.dispatchEvent(Object.assign(new Event("touchmove",{bubbles:true,cancelable:true}),{touches:[pt],changedTouches:[pt]}));
             const deadline=performance.now()+3600;
             do{
               await new Promise(requestAnimationFrame);
               const scroll=(list.scrollTop-initial)*sign;
               const hit=document.elementFromPoint(156,y)?.closest<HTMLElement>("[data-valid-start]");
               const preview=list.parentElement!.querySelector("p:nth-child(2)")!.textContent!;
               const box=list.querySelector(".absolute")?.getBoundingClientRect();
               if(scroll>12&&hit&&box&&preview.startsWith(hit.textContent!+"–")){
                 const chosen=hit.textContent!,height=box.height;
                 el.dispatchEvent(Object.assign(new Event("touchend",{bubbles:true,cancelable:true}),{touches:[],changedTouches:[pt]}));return {chosen,scroll,height,preview};
               }
               if(scroll>600)break;
             }while(performance.now()<deadline);
             throw Error("No suitable edge target "+sign+" "+list.scrollTop+" from "+initial);
           },{sign});
           time=result.chosen;assert.ok(result.scroll>12);
           assert.ok(result.preview.startsWith(range(time,duration)));assert.ok(Math.abs(result.height-duration*48/30)<1);
           console.log("EDGE",tag,sign,result.scroll,result.preview);
         }else{
           if(i===3||i===6){
             const direction=i===3?-1:1;
             const initial=await list.evaluate(el=>el.scrollTop);
             await press("touchMove",direction===1?b.y+b.height-16:b.y+16);
             await p.waitForFunction(({initial,direction})=>(document.querySelector("[data-testid=move-ruler] .overflow-hidden")!.scrollTop-initial)*direction>76,{initial,direction});
           }
           await press("touchMove",b.y+b.height/2,125);
           if(i===4)await p.waitForTimeout(170);
           let pick=await choose();
           if(!pick){
             const direction=y0>400?-1:1;
             await press("touchMove",direction>0?b.y+b.height-20:b.y+20);
             await p.waitForTimeout(360);
             await press("touchMove",b.y+b.height/2,125);
             pick=await choose();
           }
           assert.ok(pick,"No visible start "+i);
           if(i%2===0)for(const dy of [-34,20,-7,4])await press("touchMove",pick.y+dy,145+dy/2);
           await press("touchMove",pick.y,156);
           time=pick.time;
           await ruler.locator("p").filter({hasText:range(time,duration)}).waitFor();
           const box=(await list.locator(".absolute").boundingBox())!;
           assert.ok(Math.abs(box.y+24-pick.y)<1.5 && Math.abs(box.height-duration*48/30)<1);
           if(i===0&&width===390)await image(p,tag+"-preview");
           assert.equal(phases,atStart);
           await press("touchEnd",pick.y);
         }
         await closeMove(time,id,professional,i===9);
         const drift=Math.abs((await p.evaluate(()=>scrollY))-top); if(i===9)console.log("DRIFT after save",tag,drift);else assert.ok(drift<=2,"lost agenda scroll");
       }
       assert.equal(writes,1);
       console.log("PASS",tag,"10 mobile previews and dialogs, 2 moving edges, 1 save");
     }
     if(!before && !phone){
       async function begin(i:number){
         const card=grid.getByRole("button",{name:"Movimento "+durations[rowIndex[i]]});
         await card.evaluate((el,i)=>{el.scrollIntoView({block:"center"});window.scrollBy(0,i%2?40:-40)},i);
         const b=(await card.boundingBox())!;
         const y=b.y+Math.max(3,Math.min(b.height-3,b.height*(i%3)*0.45));
         await p.mouse.move(b.x+19,y);await p.mouse.down();
         await p.mouse.move(b.x+40,y+1);
         await grid.locator("[data-move-slot]").first().waitFor({state:"attached"});
         assert.equal(await grid.locator('[data-move-slot$="/'+incompatible+'"]').count(),0);
         assert.equal(await grid.getByRole("button",{name:/Miguel.*13:00/}).getAttribute("data-move-slot"),null);
       }
       await begin(0);
       await p.mouse.move(2,2);
       await p.mouse.up();
       await grid.locator("[data-move-slot]").first().waitFor({state:"detached"});
       assert.equal(await panel.count(),0);
       await begin(0);
       const blocked=(await grid.getByRole("button",{name:/Miguel.*13:00/}).boundingBox())!;
       await p.mouse.move(blocked.x+15,blocked.y+3);await p.mouse.up();
       assert.equal(await panel.count(),0);
       for(const [i,index] of rowIndex.entries()){
         delay=i===2?390:0;
         await begin(i);
         const phase=phases;
         const target=grid.getByRole("button",{name:/Miguel.*11:00/});
         const rect=(await target.boundingBox())!;
         const x=rect.x+35;
         if(i===4||i===8){
           const down=i===4;
           const edgeCell=grid.getByRole("button",{name:down?/Miguel.*16:00/:/Miguel.*10:00/});
           const edge=down?845:20;
           await edgeCell.evaluate((el,to)=>window.scrollBy(0,el.getBoundingClientRect().top+12-to),edge);
           const prev=await p.evaluate(()=>scrollY);
           await p.mouse.move(x,edge);
           await p.waitForFunction(({prev,down})=>(scrollY-prev)*(down?1:-1)>40,{prev,down},{timeout:2000});
           await p.mouse.move(x,430);
         }
         await target.evaluate(el=>{ const y=el.getBoundingClientRect().top;if(y<70||y>740)el.scrollIntoView({block:"center"}); });
         const current=(await target.boundingBox())!;
         const y=current.y+(i%2?4:current.height-4);
         assert.ok(y>52&&y<808,"target must be visible "+i+"/"+y);
         if(i===6)await p.waitForTimeout(320);
         await p.mouse.move(x,y,{steps:i%2?1:7});
         if(i===5)for(const dy of [-16,21,6,0])await p.mouse.move(x,y+dy);
         const hit=await p.evaluate(({x,y})=>document.elementFromPoint(x,y)?.closest<HTMLElement>("[data-move-slot]")?.dataset.moveSlot,{x,y});
         assert.equal(hit,day+"/660/"+second,"misplaced test pointer "+i+" at "+y);
         const shown=await ghost.innerText();
         assert.ok(shown.startsWith(range("11:00",durations[index])),shown);
         const height=(await ghost.boundingBox())!.height;
         assert.ok(Math.abs(height-durations[index]*1.12)<1);
         if(i===3)await image(p,tag+"-preview");
         assert.equal(phase,phases);
         const prev=await p.evaluate(()=>scrollY);
         await p.mouse.up();
         await closeMove("11:00",demo[index],second,i===9);
         if(i!==9)assert.ok(Math.abs(prev-await p.evaluate(()=>scrollY))<=2);
       }
       assert.equal(writes,1);
       console.log("PASS",tag,"10 pointer previews and dialogs, 2 edge scrolls, 1 save");
     }
    }catch(e){await image(p,tag+"-failed").catch(()=>{});throw e}
    finally{await context.close()}
   }
  }finally{if(engine==="webkit")await browser.close()}
 }
}
