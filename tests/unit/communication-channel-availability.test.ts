import assert from "node:assert/strict";
import test from "node:test";
import { hasNoEligibleCommunicationChannel, omissionText } from "../../server/communication-channel-availability";

test("only recorded contact or policy omissions are informational after processing completes", () => {
  assert.equal(omissionText("sms","MONTHLY_BUDGET_LIMIT"), "Limite de envio atingido.");
  assert.equal(omissionText("sms","SMS_PROVIDER_BALANCE_UNVERIFIED"), "SMS indisponível.");
  assert.equal(omissionText("sms","SMS_OPT_IN_MISSING"), "Sem autorização SMS.");
  const base = { whatsappStatus: "skipped", whatsappError: "WHATSAPP_OPT_IN_MISSING", emailStatus: "skipped", emailError: "EMAIL_MISSING", completed: true };
  assert.equal(hasNoEligibleCommunicationChannel(base), true);
  assert.equal(hasNoEligibleCommunicationChannel({ ...base, whatsappError: "INVALID_RECIPIENT", emailError: "EMAIL_INVALID" }), true);
  for (const smsReason of ["PHONE_INELIGIBLE", "SMS_OPT_IN_MISSING", "SMS_OPT_IN_REVOKED", "EVENT_TYPE_DISABLED", "SMS_SUBMISSIONS_PAUSED", "SMS_CONTENT_DOES_NOT_FIT"]) {
    assert.equal(hasNoEligibleCommunicationChannel({ ...base, smsStatus: "skipped", smsReason }), true);
  }
  for (const patch of [
    { completed: false }, { whatsappStatus: "failed" }, { whatsappStatus: "unknown" },
    { whatsappError: "META_NOT_CONFIGURED" }, { emailStatus: "failed" }, { emailStatus: "unknown" },
    { emailStatus: "sent" }, { emailStatus: "delivered" }, { emailStatus: "pending" },
    { smsStatus: "failed" }, { smsStatus: "unknown" }, { smsStatus: "accepted" }, { smsStatus: "delivered" },
    { smsStatus: "skipped", smsReason: "MONTHLY_BUDGET_LIMIT" }, { smsStatus: "skipped", smsReason: "SMS_PROVIDER_BALANCE_UNVERIFIED" },
  ] as const) assert.equal(hasNoEligibleCommunicationChannel({ ...base, ...patch }), false);
});
test("Beauty counters separate contact availability from unresolved delivery", async () => {
  const { isPendingAppointmentCommunicationFailure } = await import("../../shared/appointment-communications");
  const omitted = { eventId: 1, eventType: "appointment_confirmation", whatsappStatus: "skipped", failedAt: new Date().toISOString(), emailStatus: "skipped", emailSentAt: null, contactedAt: null, contactedByUserId: null, contactedByName: null, contactMethod: null, actionable: true } as const;
  assert.equal(isPendingAppointmentCommunicationFailure({ ...omitted, channelsUnavailable: true }), false);
  assert.equal(isPendingAppointmentCommunicationFailure({ ...omitted, smsStatus: "failed" }), true);
  assert.equal(isPendingAppointmentCommunicationFailure({ ...omitted, smsStatus: "unknown", smsReconciliationOverdue: false }), false);
  assert.equal(isPendingAppointmentCommunicationFailure({ ...omitted, smsStatus: "unknown", smsReconciliationOverdue: true }), true);
  assert.equal(isPendingAppointmentCommunicationFailure({ ...omitted, emailStatus: "delivered" }), false);
  assert.equal(isPendingAppointmentCommunicationFailure({ ...omitted, actionable: false }), false);
  assert.equal(isPendingAppointmentCommunicationFailure({ ...omitted, contactedAt: new Date().toISOString() }), false);
});
