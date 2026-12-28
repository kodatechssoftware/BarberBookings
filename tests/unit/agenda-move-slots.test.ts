import test from "node:test";
import assert from "node:assert/strict";
import { createMoveSlots, moveSource, type MoveCalendar } from "../../client/src/components/admin/agenda-move-slots";
import type { WeeklyAgendaAppointment as Row } from "../../client/src/components/admin/WeeklyAgenda";

const day = "2031-02-19";
const at = (time: string) => day + "T" + time + ":00.000Z";
const row: Row = {
  id: 8, locationId: 1, editRevision: 0, barberId: 1, serviceId: 10,
  startTime: at("09:00"), durationMinutes: 60, servicePriceCentsSnapshot: 1500,
  serviceNameSnapshot: "Serviço QA", customerName: "QA", customerPhone: "", status: "booked",
};
const calendar: MoveCalendar = {
  locationId: 1, zone: "Europe/Lisbon", appointments: [row], blocksReady: true, includeHidden: false,
  features: { multiServiceAppointments:true, parallelServiceScheduling:true },
  team: [
    {id: 1, name: "Ana", locationCount: 1, serviceIds:[10,11]},
    {id: 2, name: "Eva", locationCount: 1, serviceIds:[11]},
    {id: 3, name: "Lu", locationCount: 1, serviceIds:[10]},
  ],
  shop: [{dayOfWeek:3,startTime:"09:00",endTime:"19:00",isOpen:true}],
  working: [
    {barberId:1,dayOfWeek:3,startTime:"09:00",endTime:"12:00",isWorking:true},
    {barberId:1,dayOfWeek:3,startTime:"13:00",endTime:"19:00",isWorking:true},
    {barberId:3,dayOfWeek:3,dateKey:day,startTime:"10:00",endTime:"16:00",isWorking:true},
  ],
};
const slots = (r:Row, data=calendar) => createMoveSlots(data, [
  {barberId: 1, startTime:at("10:30"),endTime:at("11:00")},
  {barberId: null, startTime:at("15:00"),endTime:at("15:30")},
], 30, [{id:10,duration:30},{id:11,duration:30}])(r,new Date(day+"T12:00:00"),[1,2,3],new AbortController().signal);
const key = (n:number, p=1) => [day,n,p].join("/");

test("only whole, skilled appointments fit; no request for a complete in-memory agenda", async () => {
  const valid = await slots(row);
  assert.ok(valid.has(key(570)), "the source does not block itself");
  assert.ok(!valid.has(key(600)), "ends inside an absence");
  assert.ok(valid.has(key(660)), "exactly 60 min before lunch");
  assert.ok(!valid.has(key(690)), "only 30 min remain");
  assert.ok(!valid.has(key(810,2)), "unqualified");
  assert.ok(valid.has(key(810,3)));
  assert.ok(!valid.has(key(870,3)), "closure");
  assert.ok(!valid.has(key(930,3)), "special closing time");
  assert.ok(!valid.has(key(540)), "unchanged");
  assert.equal((await slots(row,{...calendar,locationId:2})).size,0);
  assert.equal((await slots(row,{...calendar,working:undefined})).size,0);
  const conflict = await slots(row,{...calendar,appointments:[row,{...row,id:41,startTime:at("11:30")}]});
  assert.ok(!conflict.has(key(660)));
});

test("move one service only to a qualified destination; check all remaining segments", async () => {
  const segments = [0,1].map(i => ({
    id:10+i, appointmentId:8, position:i, executionStage:i, serviceId:10+i,
    barberId:1+i, startTime:at(i ? "10:00" : "09:00"), durationMinutes: i ? 30 : 60,
    bufferBeforeMinutesSnapshot:0, bufferAfterMinutesSnapshot:0,
    serviceNameSnapshot:"Serviço "+i, servicePriceCentsSnapshot:1100,
  }));
  const plan = {...row,rescheduleRevision:0,serviceSegments:segments,multiServiceSegmentPosition:0};
  assert.equal((await slots(plan,{ ...calendar, features:undefined })).size,0);
  const valid = await slots(plan);
  assert.ok(valid.has(key(660,3)), "only the first service changes professional");
  assert.ok(!valid.has(key(660,2)), "free but not skilled");
  // A director can filter the visible agenda to one professional. A hold or block
  // on the hidden professional must still invalidate the whole shifted plan.
  const hidden = await createMoveSlots(calendar, [
    {barberId: 2, startTime:at("12:00"), endTime:at("12:15")},
  ], 30, [{id:10,duration:60},{id:11,duration:30}])(plan,new Date(day+"T12:00:00"),[3],new AbortController().signal);
  assert.ok(!hidden.has(key(660,3)));
  const pending = {...row,id:20,barberId:2,startTime:at("12:00")};
  assert.ok(!(await slots(plan,{...calendar,appointments:[pending]})).has(key(660,3)));
  const withBuffer = await slots({...row, bufferBeforeMinutesSnapshot:15, bufferAfterMinutesSnapshot:15});
  assert.ok(!withBuffer.has(key(660)));
  assert.ok(!withBuffer.has(key(780)));
  for (const [time,simultaneous] of [["09:00",true],["09:30",true],["13:00",false]] as const) {
    const next = {...segments[1], startTime:at(time), executionStage:simultaneous?0:1};
    const second = {...plan,...next,id:row.id,serviceSegments:[segments[0],next],multiServiceSegmentPosition:1};
    if (simultaneous) assert.equal((await slots(second,{ ...calendar, features:{multiServiceAppointments:true,parallelServiceScheduling:false} })).size,0);
    const options = await slots(second);
    assert.ok(!options.has(key(simultaneous?810:1020,3)), "no skills for second service");
    if (simultaneous) assert.ok(!options.has(key(810,1)), "cannot overlap the first professional");
    else assert.ok(options.has(key(1020,2)), "free gap remains free");
  }
});

test("preview uses the same legacy duration as the move validator and preserves snapshots", () => {
  const services = [{ id: 10, duration: 90 }];
  assert.equal(moveSource(row, services).durationMinutes, 60);
  assert.equal(moveSource({ ...row, durationMinutes: 30, serviceNameSnapshot: null, servicePriceCentsSnapshot: null }, services).durationMinutes, 90);
});
