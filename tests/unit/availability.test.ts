import assert from "node:assert/strict";
import test from "node:test";
import {
  calendarTimeInTimeZone,
  canBarberPerformService,
  findFirstAvailableDate,
  getEffectivePeriodsForBarber,
  hasAppointmentIntervalConflict,
  type ShopAvailabilityRow,
} from "../../client/src/lib/availability";

test("barber service permissions are explicit and an empty list denies the service", () => {
  assert.equal(canBarberPerformService({ id: 1, serviceIds: [10] }, 10), true);
  assert.equal(canBarberPerformService({ id: 1, serviceIds: [10] }, 11), false);
  assert.equal(canBarberPerformService({ id: 1, serviceIds: [] }, 10), false);
  assert.equal(canBarberPerformService({ id: 1 }, 10), false);
});

const timeZone = "Europe/Lisbon";
const service = { id: 1, duration: 30 };
const barbers = [{ id: 1, serviceIds: [service.id] }];
const date = (year: number, month: number, day: number) => new Date(year, month - 1, day);
const dateKey = (value: Date | null) => value
  ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`
  : null;
const openDays = (...days: number[]): ShopAvailabilityRow[] => days.map((dayOfWeek) => ({
  dayOfWeek, startTime: "09:00", endTime: "10:00", isOpen: true,
}));
const find = ({ startDate, endDate, now, shopAvailabilityRows, existingAppointments = [] }: {
  startDate: Date;
  endDate: Date;
  now: Date;
  shopAvailabilityRows: ShopAvailabilityRow[];
  existingAppointments?: Array<{ id: number; barberId: number; serviceId: number; startTime: string; duration: number }>;
}) => findFirstAvailableDate({
  startDate, endDate, now, timeZone, selectedService: service, selectedBarberId: 1,
  visibleBarbers: barbers, availabilityRows: [], shopAvailabilityRows, existingAppointments,
});

test("selects today when a valid slot remains", () => {
  assert.equal(dateKey(find({ startDate: date(2026, 9, 15), endDate: date(2026, 9, 18),
    now: new Date("2026-09-15T07:00:00Z"), shopAvailabilityRows: openDays(2, 3, 4, 5) })), "2026-09-15");
});

test("after closing selects tomorrow when tomorrow has availability", () => {
  assert.equal(dateKey(find({ startDate: date(2026, 9, 15), endDate: date(2026, 9, 18),
    now: new Date("2026-09-15T20:00:00Z"), shopAvailabilityRows: openDays(2, 3, 4, 5) })), "2026-09-16");
});

test("skips a closed tomorrow and selects the following open day", () => {
  assert.equal(dateKey(find({ startDate: date(2026, 9, 15), endDate: date(2026, 9, 18),
    now: new Date("2026-09-15T20:00:00Z"), shopAvailabilityRows: openDays(2, 4, 5) })), "2026-09-17");
});

test("skips a fully occupied tomorrow", () => {
  const occupiedStart = calendarTimeInTimeZone(date(2026, 9, 16), "09:00", timeZone);
  assert.equal(dateKey(find({ startDate: date(2026, 9, 15), endDate: date(2026, 9, 18),
    now: new Date("2026-09-15T20:00:00Z"), shopAvailabilityRows: openDays(2, 3, 4, 5),
    existingAppointments: [{ id: 1, barberId: 1, serviceId: 1, startTime: occupiedStart.toISOString(), duration: 60 }],
  })), "2026-09-17");
});

test("finds the first availability in the next month", () => {
  assert.equal(dateKey(find({ startDate: date(2026, 9, 30), endDate: date(2026, 10, 3),
    now: new Date("2026-09-30T20:00:00Z"), shopAvailabilityRows: openDays(6) })), "2026-10-03");
});

test("uses the location date near midnight and preserves availability across DST", () => {
  assert.equal(dateKey(find({ startDate: date(2026, 9, 15), endDate: date(2026, 9, 16),
    now: new Date("2026-09-14T23:30:00Z"), shopAvailabilityRows: openDays(2, 3) })), "2026-09-15");
  assert.equal(dateKey(find({ startDate: date(2026, 3, 28), endDate: date(2026, 3, 30),
    now: new Date("2026-03-28T20:00:00Z"), shopAvailabilityRows: openDays(1, 6) })), "2026-03-30");
  assert.equal(calendarTimeInTimeZone(date(2026, 3, 30), "09:00", timeZone).toISOString(), "2026-03-30T08:00:00.000Z");
});

test("returns no arbitrary date when the booking window has no availability", () => {
  assert.equal(find({ startDate: date(2026, 9, 15), endDate: date(2026, 9, 18),
    now: new Date("2026-09-15T07:00:00Z"), shopAvailabilityRows: openDays(0) }), null);
});

test("uses the shared interval rule for every occupied block and only blocking appointments", () => {
  const occupiedStart = calendarTimeInTimeZone(date(2026, 10, 8), "09:00", timeZone);
  const appointments = [{
    barberId: 7,
    startTime: occupiedStart.toISOString(),
    durationMinutes: 60,
    status: "booked",
  }];
  const conflictsAt = (time: string, durationMinutes = 30) => hasAppointmentIntervalConflict({
    appointments,
    barberId: 7,
    startTime: calendarTimeInTimeZone(date(2026, 10, 8), time, timeZone),
    durationMinutes,
  });

  assert.equal(conflictsAt("08:30"), false);
  assert.equal(conflictsAt("08:30", 60), true);
  assert.equal(conflictsAt("09:00"), true);
  assert.equal(conflictsAt("09:30"), true);
  assert.equal(conflictsAt("10:00"), false);
  assert.equal(hasAppointmentIntervalConflict({
    appointments,
    barberId: 8,
    startTime: occupiedStart,
    durationMinutes: 30,
  }), false);
  assert.equal(hasAppointmentIntervalConflict({
    appointments: appointments.map((appointment) => ({ ...appointment, status: "completed" })),
    barberId: 7,
    startTime: occupiedStart,
    durationMinutes: 30,
  }), false);
});

test("public availability exposes only configured gaps and includes nested appointment buffers", () => {
  const day = date(2026, 10, 8);
  const parentStart = calendarTimeInTimeZone(day, "09:00", timeZone);
  const windowStart = calendarTimeInTimeZone(day, "10:00", timeZone);
  const windowEnd = calendarTimeInTimeZone(day, "11:00", timeZone);
  const appointments = [{
    barberId: 7,
    startTime: parentStart.toISOString(),
    durationMinutes: 180,
    status: "booked",
    availabilityWindows: [{ startTime: windowStart.toISOString(), endTime: windowEnd.toISOString() }],
  }];
  assert.equal(hasAppointmentIntervalConflict({
    appointments, barberId: 7, startTime: windowStart, durationMinutes: 60,
  }), false);
  assert.equal(hasAppointmentIntervalConflict({
    appointments, barberId: 7, startTime: windowStart, durationMinutes: 60, bufferAfterMinutes: 1,
  }), true);
  assert.equal(hasAppointmentIntervalConflict({
    appointments, barberId: 7,
    startTime: calendarTimeInTimeZone(day, "10:30", timeZone), durationMinutes: 30,
  }), false);
  assert.equal(hasAppointmentIntervalConflict({
    appointments, barberId: 7,
    startTime: calendarTimeInTimeZone(day, "10:45", timeZone), durationMinutes: 30,
  }), true);
});

test("accepts the public duration contract and blocks appointments without an exposed status", () => {
  const occupiedStart = calendarTimeInTimeZone(date(2026, 3, 30), "09:00", timeZone);
  assert.equal(hasAppointmentIntervalConflict({
    appointments: [{ barberId: 1, startTime: occupiedStart.toISOString(), duration: 60 }],
    barberId: 1,
    startTime: calendarTimeInTimeZone(date(2026, 3, 30), "09:30", timeZone),
    durationMinutes: 30,
  }), true);
});

test("availability blocks conflicts caused only by service buffers and permits the exact boundary", () => {
  const existingStart = calendarTimeInTimeZone(date(2026, 10, 8), "10:00", timeZone);
  const appointments = [{
    barberId: 1,
    startTime: existingStart,
    durationMinutes: 60,
    bufferBeforeMinutesSnapshot: 10,
    bufferAfterMinutesSnapshot: 15,
    status: "booked",
  }];

  assert.equal(hasAppointmentIntervalConflict({
    appointments,
    barberId: 1,
    startTime: calendarTimeInTimeZone(date(2026, 10, 8), "09:30", timeZone),
    durationMinutes: 20,
  }), false);
  assert.equal(hasAppointmentIntervalConflict({
    appointments,
    barberId: 1,
    startTime: calendarTimeInTimeZone(date(2026, 10, 8), "09:40", timeZone),
    durationMinutes: 20,
  }), true);
  assert.equal(hasAppointmentIntervalConflict({
    appointments,
    barberId: 1,
    startTime: calendarTimeInTimeZone(date(2026, 10, 8), "11:15", timeZone),
    durationMinutes: 30,
  }), false);
});


test("date-specific shop and professional schedules open a Sunday without changing the weekly schedule", () => {
  const specialShop = [{ dateKey: "2026-12-27", dayOfWeek: 0, startTime: "09:00", endTime: "12:00", isOpen: true }];
  const specialProfessional = [{ dateKey: "2026-12-27", barberId: 1, dayOfWeek: 0, startTime: "10:00", endTime: "11:00", isWorking: true }];
  const input = { barberId: 1, dayOfWeek: 0, shopAvailabilityRows: specialShop, availabilityRows: specialProfessional };
  assert.deepEqual(getEffectivePeriodsForBarber({ ...input, dateKey: "2026-12-27" }), [{ start: 600, end: 660 }]);
  assert.deepEqual(getEffectivePeriodsForBarber({ ...input, dateKey: "2027-01-03" }), []);
  assert.deepEqual(getEffectivePeriodsForBarber({ ...input, dateKey: "2026-12-26", dayOfWeek: 6 }), [
    { start: 540, end: 780 }, { start: 840, end: 1140 },
  ]);
});


test("shop closures subtract time from the effective weekly or special opening hours", () => {
  const opening: ShopAvailabilityRow[] = [{ dateKey: "2026-12-27", dayOfWeek: 0, startTime: "09:00", endTime: "18:00", isOpen: true }];
  const closure: ShopAvailabilityRow = { dateKey: "2026-12-27", dayOfWeek: 0, startTime: "12:00", endTime: "14:00", isOpen: false, closure: true };
  const effective = getEffectivePeriodsForBarber({ barberId: 1, dayOfWeek: 0, dateKey: closure.dateKey,
    shopAvailabilityRows: [...opening, closure], availabilityRows: [] });
  assert.deepEqual(effective, [{ start: 540, end: 720 }, { start: 840, end: 1080 }]);
  assert.deepEqual(getEffectivePeriodsForBarber({ barberId: 1, dayOfWeek: 0, dateKey: closure.dateKey,
    shopAvailabilityRows: [...opening, { ...closure, startTime: "00:00", endTime: "24:00" }], availabilityRows: [] }), []);
});
