import assert from "node:assert/strict";
import test from "node:test";
import {
  buildManualWhatsAppDraft,
  currentFailedWhatsApp,
  summarizeAppointmentCommunication,
} from "../../server/appointment-communication";

type Event = Parameters<typeof summarizeAppointmentCommunication>[1][number];
const now = new Date("2031-06-03T08:00:00Z");
const start = new Date("2031-06-04T10:00:00Z");
const appointment = { id: 1, startTime: start, status: "booked" as const, notificationRevision: 2 };

function event(patch: Partial<Event> = {}): Event {
  return {
    id: 1,
    appointmentId: appointment.id,
    appointmentStartTime: start,
    eventType: "appointment_confirmation",
    eventRevision: 2,
    whatsappStatus: "pending",
    whatsappAcceptedAt: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    failedAt: null,
    errorCode: null,
    emailStatus: "not_needed",
    emailErrorCode: null,
    ...patch,
  };
}

test("manual drafts use current local time and normalize both Portuguese and international numbers", () => {
  const subject = { ...appointment, locationId: 1, barberId: 1, customerName: "Cliente QA", customerPhone: "912 345 678", whatsappOptIn: true };
  const shop = { name: "Barbearia QA", timezone: "Europe/Lisbon" };
  const builder = (kind: Parameters<typeof buildManualWhatsAppDraft>[2], patch: Partial<typeof subject> = {}) =>
    buildManualWhatsAppDraft({ ...subject, ...patch }, 10, kind, shop, "Barbeiro QA", "test-secret");
  for (const [kind, wording] of [
    ["confirmation", "Confirmamos"], ["reminder", "Lembramos"], ["reschedule", "reagendada"], ["cancellation", "cancelada"],
  ] as const) {
    const { draft, number } = builder(kind);
    assert.equal(number, "351912345678");
    assert.equal(draft.unavailable, null);
    for (const fragment of [wording, "Cliente QA", "4 de junho de 2031", "11:00", "Barbeiro QA", "Barbearia QA"]) {
      assert.ok(draft.message.includes(fragment), draft.message);
    }
  }
  assert.equal(builder("confirmation", { customerPhone: "0044 7700 900123" }).number, "447700900123");
  for (const customerPhone of ["", "123", "ext 912345678", "+351351912345678"]) {
    assert.equal(builder("reminder", { customerPhone }).draft.unavailable, "no_phone");
  }
  assert.equal(builder("reminder", { whatsappOptIn: false }).draft.unavailable, "no_opt_in");
  assert.notEqual(builder("reschedule").draft.snapshot, builder("reschedule", { customerPhone: "+447700900123" }).draft.snapshot);
  assert.notEqual(builder("reschedule").draft.snapshot, builder("reschedule", { startTime: now }).draft.snapshot);
});

test("manual action is reserved for an actionable failure at the current revision", () => {
  const failure = event({ whatsappStatus: "failed", errorCode: "META_ERROR_131026" });
  assert.equal(currentFailedWhatsApp(appointment, [failure], now).length, 1);
  assert.equal(currentFailedWhatsApp(appointment, [failure, event({ id: 2, whatsappStatus: "pending" })], now).length, 0);
  assert.equal(currentFailedWhatsApp(appointment, [{ ...failure, deliveredAt: now }], now).length, 0);
  assert.equal(currentFailedWhatsApp(appointment, [{ ...failure, whatsappStatus: "unknown" }], now).length, 0);
  assert.equal(currentFailedWhatsApp(appointment, [failure], start).length, 0);
  assert.equal(currentFailedWhatsApp({ ...appointment, status: "completed" }, [failure], now).length, 0);
  assert.equal(currentFailedWhatsApp({ ...appointment, notificationRevision: 3 }, [failure], now).length, 0);
  assert.equal(currentFailedWhatsApp({ ...appointment, status: "cancelled" }, [failure], now).length, 0);
  assert.equal(currentFailedWhatsApp({ ...appointment, status: "cancelled" }, [{ ...failure, eventType: "appointment_cancelled" }], now).length, 1);
});

test("summary distinguishes the provider's recorded WhatsApp states", () => {
  for (const whatsapp of ["pending", "accepted", "sent", "delivered", "read", "failed", "skipped", "unknown"]) {
    const [summary] = summarizeAppointmentCommunication(appointment, [event({ whatsappStatus: whatsapp })], now);
    assert.equal(summary.whatsapp, whatsapp);
    assert.equal(summary.needsAttention, whatsapp === "failed");
  }
});

test("recorded read and delivery outrank contradictory or out-of-order receipts", () => {
  for (const [milestone, expected] of [
    [{ failedAt: now }, "failed"],
    [{ deliveredAt: now, failedAt: now }, "delivered"],
    [{ readAt: now, deliveredAt: now, failedAt: now }, "read"],
  ] as const) {
    const [summary] = summarizeAppointmentCommunication(appointment, [
      event({ whatsappStatus: "sent", sentAt: now, ...milestone }),
    ], now);
    assert.equal(summary.whatsapp, expected);
    assert.equal(summary.needsAttention, expected === "failed");
  }
});

test("failed WhatsApp shows fallback progress without claiming email delivery", () => {
  for (const [emailStatus, emailErrorCode, expected] of [
    ["skipped", "EMAIL_MISSING", "missing"],
    ["not_needed", null, "not_sent"],
    ["skipped", "STALE_EVENT", "not_sent"],
    ["failed", "PRIVATE_PROVIDER_ERROR", "failed"],
    ["sending", null, "sending"],
    ["sent", null, "sent"],
  ] as const) {
    const [summary] = summarizeAppointmentCommunication(appointment, [event({
      whatsappStatus: "failed", errorCode: "META_ERROR_131026", emailStatus, emailErrorCode,
    })], now);
    assert.deepEqual(summary, { kind: "confirmation", whatsapp: "failed", email: expected, needsAttention: true });
  }
});

test("the Admin distinguishes a queued, active or interrupted email and respects later WhatsApp delivery", () => {
  const recent = new Date(now.getTime() - 10_000);
  const interrupted = new Date(now.getTime() - 120_000);
  for (const [patch, email, needsAttention] of [
    [{ whatsappStatus: "failed", processingCompletedAt: null }, "pending", true],
    [{ whatsappStatus: "failed", emailStatus: "sending", emailAttemptedAt: recent }, "sending", true],
    [{ whatsappStatus: "failed", emailStatus: "sending", emailAttemptedAt: interrupted }, "unknown", true],
    [{ whatsappStatus: "skipped", emailStatus: "unknown" }, "unknown", true],
    [{ whatsappStatus: "failed", deliveredAt: now, emailStatus: "unknown" }, "unknown", false],
  ] as const) {
    const [summary] = summarizeAppointmentCommunication(appointment, [event(patch)], now);
    assert.equal(summary.email, email);
    assert.equal(summary.needsAttention, needsAttention);
  }
});

test("only the latest current change and current reminder are presented", () => {
  const clean = summarizeAppointmentCommunication(appointment, [
    event({ id: 10, eventType: "appointment_rescheduled", whatsappStatus: "accepted" }),
    event({ id: 11, eventType: "appointment_reminder_day_before" }),
    event({ id: 12, eventType: "appointment_reminder_day_before", whatsappStatus: "sent" }),
    event({ id: 99, eventRevision: 1, whatsappStatus: "failed" }),
    event({ id: 98, appointmentStartTime: new Date("2031-06-04T11:00:00Z"), whatsappStatus: "failed" }),
    event({ id: 97, appointmentId: 2, whatsappStatus: "failed" }),
    event({ id: 96, whatsappStatus: "skipped", errorCode: "STALE_EVENT" }),
    event({ id: 2, whatsappStatus: "failed" }),
  ], now);
  assert.deepEqual(clean, [
    { kind: "reschedule", whatsapp: "accepted", email: null, needsAttention: false },
    { kind: "reminder", whatsapp: "sent", email: null, needsAttention: false },
  ]);
});

test("past and closed bookings never raise an action warning, and cancellations keep their own message", () => {
  const failed = event({ whatsappStatus: "failed" });
  assert.equal(summarizeAppointmentCommunication(appointment, [failed], start)[0].needsAttention, false);
  assert.equal(summarizeAppointmentCommunication({ ...appointment, status: "completed" }, [failed], now)[0].needsAttention, false);
  assert.deepEqual(summarizeAppointmentCommunication(appointment, [event()], start), []);
  assert.deepEqual(summarizeAppointmentCommunication({ ...appointment, status: "cancelled" }, [
    failed,
    event({ id: 2, eventType: "appointment_cancelled", whatsappStatus: "failed" }),
  ], now), [{ kind: "cancellation", whatsapp: "failed", email: "not_sent", needsAttention: true }]);
});
