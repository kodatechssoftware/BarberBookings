import assert from "node:assert/strict";
import test from "node:test";
import {
  buildManualWhatsAppDraft,
  contactableNotifications,
  summarizeAppointmentCommunicationAlerts,
  currentFailedWhatsApp,
  getAppointmentCommunicationDetails,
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
    for (const fragment of [wording, "Cliente QA", "4 de junho de 2031", "11h00", "Barbeiro QA", "Barbearia QA"]) {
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

test("the detail explains verified omissions without changing event states or alert rules", () => {
  for (const [phone, patch, whatsappOmission, emailOmission] of [
    ["", { whatsappStatus: "skipped", errorCode: "WHATSAPP_OPT_IN_MISSING", emailStatus: "skipped", emailErrorCode: "EMAIL_MISSING" }, "no_phone", "no_email"],
    ["", { whatsappStatus: "skipped", errorCode: "WHATSAPP_OPT_IN_MISSING", emailStatus: "sent" }, "no_phone", undefined],
    ["912345678", { whatsappStatus: "skipped", errorCode: "WHATSAPP_OPT_IN_MISSING" }, "no_consent", undefined],
    ["912345678", { whatsappStatus: "delivered", emailStatus: "skipped", emailErrorCode: "EMAIL_MISSING" }, undefined, "no_email"],
    ["912345678", { whatsappStatus: "read", emailStatus: "sent" }, undefined, undefined],
    ["", { whatsappStatus: "skipped", errorCode: "WHATSAPP_DISABLED" }, "disabled", undefined],
    ["", { whatsappStatus: "skipped", errorCode: "unknown reason" }, undefined, undefined],
    ["", { whatsappStatus: "failed", errorCode: "INVALID_RECIPIENT", responseStatus: null }, "no_phone", undefined],
    ["123", { whatsappStatus: "failed", errorCode: "INVALID_RECIPIENT", responseStatus: null }, "invalid_phone", undefined],
    ["", { whatsappStatus: "failed", errorCode: "META_ERROR_131026", failedAt: now, emailStatus: "skipped", emailErrorCode: "EMAIL_MISSING" }, undefined, "no_email"],
    ["", { whatsappStatus: "pending", errorCode: "WHATSAPP_OPT_IN_MISSING" }, undefined, undefined],
    ["", { whatsappStatus: "unknown", errorCode: "WHATSAPP_OPT_IN_MISSING" }, undefined, undefined],
  ] as const) {
    const subject = { ...appointment, customerPhone: phone };
    const events = [event(patch)];
    const detail = getAppointmentCommunicationDetails(subject, events, now);
    const [{ kind, whatsapp, email, needsAttention }] = detail.current;
    assert.deepEqual({ kind, whatsapp, email, needsAttention }, summarizeAppointmentCommunication(subject, events, now)[0]);
    assert.equal(detail.current[0]?.whatsappOmission, whatsappOmission);
    assert.equal(detail.current[0]?.emailOmission, emailOmission);
  }
});

test("the detail keeps booking times separate from recorded actions and only associates manual contact with its event", () => {
  const details = getAppointmentCommunicationDetails({ ...appointment, customerPhone: "" }, [
    event({ id: 2, eventRevision: 1, whatsappStatus: "skipped", errorCode: "STALE_EVENT", emailStatus: "skipped", emailErrorCode: "STALE_EVENT", createdAt: new Date("2031-06-02T10:00:00Z") }),
    event({ id: 3, whatsappStatus: "failed" }),
    event({ id: 4, eventType: "appointment_reminder_day_before", whatsappStatus: "read", readAt: now }),
    event({ id: 5, eventRevision: 1, whatsappStatus: "skipped", errorCode: "WHATSAPP_OPT_IN_MISSING" }),
  ], now, [
    { id: 1, eventId: 3, kind: "confirmation", action: "opened", actor: "QA aberto", at: now.toISOString() },
    { id: 2, eventId: 3, kind: "confirmation", action: "contacted", actor: "QA contacto", at: now.toISOString() },
  ]);
  assert.deepEqual(details.current.map(({ eventId, whatsapp }) => [eventId, whatsapp]), [[3, "failed"], [4, "read"]]);
  assert.deepEqual(details.current[0]?.manualContact, { actor: "QA contacto", at: now.toISOString() });
  assert.equal(details.current[0]?.activity, undefined);
  assert.equal(details.current[1]?.manualContact, undefined);
  assert.deepEqual(details.current[1]?.activity, { at: now.toISOString(), kind: "whatsapp_read" });
  const old = details.history.find(({ eventId }) => eventId === 2);
  assert.equal(old?.startTime, start.toISOString());
  assert.deepEqual(old?.activity, { at: "2031-06-02T10:00:00.000Z", kind: "registered" });
  assert.equal(old?.whatsappOmission, "stale");
  assert.equal(details.history.find(({ eventId }) => eventId === 5)?.whatsappOmission, "no_consent");
  assert.deepEqual(getAppointmentCommunicationDetails({ ...appointment, customerPhone: "" }, [], now), { current: [], history: [] });
});

test("the detail marks only an eligible future reminder as scheduled, using the existing delivery window", () => {
  const subject = { ...appointment, customerPhone: "912345678", whatsappOptIn: true };
  const due = new Date("2031-06-03T10:00:00Z");
  const reminder = event({ eventType: "appointment_reminder_day_before", availableAt: due });
  const zone = "Europe/Lisbon";
  const detail = (row = reminder, instant = now, booking = subject, timeZone: string | undefined = zone) =>
    getAppointmentCommunicationDetails(booking, [row], instant, [], timeZone).current[0]?.scheduledWhatsApp;
  assert.deepEqual(detail(), { at: due.toISOString(), timeZone: zone });
  assert.equal(detail(reminder, due), undefined);
  assert.equal(detail(reminder, new Date("2031-06-03T11:00:00Z")), undefined);
  for (const patch of [
    { eventRevision: 1 },
    { processingStartedAt: now },
    { processingCompletedAt: now },
    { whatsappAttemptedAt: now },
    { emailAttemptedAt: now },
    { whatsappStatus: "failed" },
    { whatsappStatus: "skipped" },
    { whatsappStatus: "unknown" },
    { availableAt: new Date("2031-06-04T08:00:00Z") },
  ]) {
    assert.equal(detail({ ...reminder, ...patch }), undefined);
  }
  assert.equal(detail(reminder, now, { ...subject, status: "cancelled" }), undefined);
  assert.equal(detail(reminder, now, { ...subject, whatsappOptIn: false }), undefined);
  assert.equal(detail(reminder, now, { ...subject, customerPhone: "" }), undefined);
  assert.equal(getAppointmentCommunicationDetails(subject, [reminder], now).current[0]?.scheduledWhatsApp, undefined);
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
    assert.deepEqual(summary, { kind: "confirmation", whatsapp: "failed", email: expected, needsAttention: !["sending", "sent"].includes(expected) });
  }
});

test("the Admin distinguishes a queued, active or interrupted email and respects later WhatsApp delivery", () => {
  const recent = new Date(now.getTime() - 10_000);
  const interrupted = new Date(now.getTime() - 120_000);
  for (const [patch, email, needsAttention] of [
    [{ whatsappStatus: "failed", processingCompletedAt: null, createdAt: recent }, "pending", false],
    [{ whatsappStatus: "failed", emailStatus: "sending", emailAttemptedAt: recent }, "sending", false],
    [{ whatsappStatus: "failed", emailStatus: "sending", emailAttemptedAt: interrupted }, "unknown", false],
    [{ whatsappStatus: "skipped", emailStatus: "unknown" }, "unknown", true],
    [{ whatsappStatus: "failed", deliveredAt: now, emailStatus: "unknown" }, "unknown", false],
  ] as const) {
    const [summary] = summarizeAppointmentCommunication(appointment, [event(patch)], now);
    assert.equal(summary.email, email);
    assert.equal(summary.needsAttention, needsAttention);
  }
});

test("delivery by any channel settles the alert while the history keeps failures and late receipts", () => {
  const recent = new Date(now.getTime() - 10_000);
  const failed = { whatsappStatus: "failed", failedAt: recent, smsStatus: "failed", emailStatus: "sent", emailSentAt: recent } as const;
  for (const [patch, attention] of [
    [{ ...failed }, false],
    [{ ...failed, emailSentAt: new Date(now.getTime() - 86_400_000) }, false],
    [{ ...failed, emailAttemptedAt: recent, resendDelivery: { status: "accepted", lastSignalAt: recent } }, false],
    [{ ...failed, emailAttemptedAt: recent, resendDelivery: { status: "delayed", lastSignalAt: recent } }, false],
    [{ ...failed, emailAttemptedAt: new Date(now.getTime() - 600_000), resendDelivery: { status: "accepted", lastSignalAt: null } }, true],
    [{ ...failed, resendDelivery: { status: "bounced", lastSignalAt: recent } }, true],
    [{ ...failed, resendDelivery: { status: "delivered", lastSignalAt: recent } }, false],
    [{ ...failed, resendDelivery: { status: "complained", lastSignalAt: recent } }, false],
    [{ ...failed, emailDeliveredAt: now }, false],
    [{ ...failed, emailStatus: "failed" }, true],
    [{ ...failed, emailStatus: "not_needed", smsStatus: "unknown", smsOverdue: false }, false],
    [{ ...failed, emailStatus: "not_needed", smsStatus: "unknown", smsOverdue: true }, true],
    [{ ...failed, emailStatus: "failed", smsStatus: "delivered" }, false],
    [{ ...failed, emailStatus: "failed", deliveredAt: now }, false],
  ] as const) {
    assert.equal(summarizeAppointmentCommunication(appointment, [event(patch)], now)[0].needsAttention, attention);
  }
  const earlier = event({ ...failed, eventRevision: 1, emailDeliveredAt: now });
  const { current, history } = getAppointmentCommunicationDetails({ ...appointment, customerPhone: "" }, [earlier], now);
  assert.equal(current.length, 0);
  assert.equal(history[0]?.whatsapp, "failed");
  assert.equal(history[0]?.sms, "failed");
  assert.equal(history[0]?.email, "delivered");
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


test("unconfirmed WhatsApp and email only require attention after ten minutes", () => {
  for (const status of ["pending", "accepted", "sent", "unknown"] as const) {
    for (const minutes of [9, 10]) {
      const at = new Date(now.getTime() - minutes * 60_000);
      const [summary] = summarizeAppointmentCommunication(appointment, [event({ whatsappStatus: status, whatsappAttemptedAt: at })], now);
      assert.equal(summary.needsAttention, minutes === 10);
    }
  }
  for (const minutes of [9, 10]) {
    const [summary] = summarizeAppointmentCommunication(appointment, [event({ whatsappStatus: "failed", emailStatus: "unknown", emailAttemptedAt: new Date(now.getTime() - minutes * 60_000) })], now);
    assert.equal(summary.needsAttention, minutes === 10);
  }
});

test("contact omissions remain visible and contactable without incrementing genuine alerts", () => {
  const subject = { ...appointment, customerPhone: "", customerEmail: null, customerName: "QA", locationId: 1, barberId: 1, serviceId: 1, whatsappOptIn: false };
  const omitted = event({ whatsappStatus: "skipped", errorCode: "WHATSAPP_OPT_IN_MISSING", emailStatus: "skipped", emailErrorCode: "EMAIL_MISSING", processingCompletedAt: now });
  const rows = (notification: Event, contacted = false) => [{ appointment: subject, notification, contacted }];
  assert.equal(summarizeAppointmentCommunicationAlerts(rows(omitted), now, "qa").length, 0);
  assert.equal(getAppointmentCommunicationDetails(subject, [omitted], now).current[0].channelsUnavailable, true);
  assert.equal(contactableNotifications(subject, [omitted], now).length, 1);
  assert.equal(contactableNotifications(subject, [omitted], start).length, 0);
  for (const patch of [{ whatsappStatus: "failed", errorCode: "META_ERROR_131026" }, { smsStatus: "failed" }, { smsStatus: "unknown", smsOverdue: true }, { smsStatus: "skipped", smsReason: "MONTHLY_BUDGET_LIMIT" }] as const) {
    const unresolved = { ...omitted, ...patch };
    assert.equal(summarizeAppointmentCommunicationAlerts(rows(unresolved), now, "qa").length, 1);
    assert.equal(summarizeAppointmentCommunicationAlerts(rows(unresolved, true), now, "qa").length, 0);
    assert.equal(summarizeAppointmentCommunicationAlerts(rows({ ...unresolved, emailDeliveredAt: now }), now, "qa").length, 0);
  }
  assert.equal(summarizeAppointmentCommunicationAlerts(rows({ ...omitted, smsStatus: "delivered" }), now, "qa").length, 0);
});

test("59 future bookings with 56 recorded channel omissions count only three unresolved failures", () => {
  const rows = Array.from({ length: 59 }, (_, i) => {
    const subject = { ...appointment, id: i + 1, customerPhone: "", customerEmail: null, customerName: "QA", locationId: 1, barberId: 1, serviceId: 1, whatsappOptIn: false };
    const notification = event({ id: i + 1, appointmentId: subject.id, whatsappStatus: i < 3 ? "failed" : "skipped", errorCode: i < 3 ? "META_ERROR_131026" : "WHATSAPP_OPT_IN_MISSING", emailStatus: "skipped", emailErrorCode: "EMAIL_MISSING", processingCompletedAt: now });
    return { appointment: subject, notification, contacted: false };
  });
  const alerts = summarizeAppointmentCommunicationAlerts(rows, now, "qa");
  assert.deepEqual(alerts.map(({ appointmentId }) => appointmentId), [1, 2, 3]);
  assert.doesNotMatch(JSON.stringify(alerts), /smsReason|errorCode|estimatedCost|budget/i);
});

test("internal queue entries honour appointment choice and never replace evidence of submission", () => {
  const view = (opt: boolean, phone: string, worker: boolean, patch: Partial<Event> = {}) =>
    getAppointmentCommunicationDetails({ ...appointment, customerPhone: phone, whatsappOptIn: opt },
      [event(patch)], now, [], undefined, worker).current[0];
  const silent = view(false, "912345678", true);
  assert.equal(silent.whatsappOmission, "no_consent");
  assert.equal(silent.registeredOnly, true);
  assert.equal(silent.needsAttention, false);
  assert.equal(view(false, "", false).whatsappOmission, "no_phone");
  assert.equal(view(true, "912345678", false).registeredOnly, true);
  assert.equal(view(true, "912345678", true).registeredOnly, undefined);
  assert.equal(view(false, "912345678", false, { whatsappAttemptedAt: now }).registeredOnly, undefined);
  assert.equal(view(false, "912345678", false, { deliveredAt: now }).whatsapp, "delivered");
});
