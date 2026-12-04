import assert from "node:assert/strict";
import test from "node:test";
import { summarizeAppointmentCommunication } from "../../server/appointment-communication";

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
