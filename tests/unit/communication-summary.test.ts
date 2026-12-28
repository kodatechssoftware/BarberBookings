import test from "node:test";
import assert from "node:assert/strict";
import { describeCommunication as describe } from "../../client/src/components/admin/CommunicationSummary";
import { omissionText } from "../../server/communication-channel-availability";

const at = "2026-12-27T18:00:00Z";
const scheduled = { at: "2026-12-28T19:00:00Z", channel: "WhatsApp" };

test("delivery by any channel overrides earlier failures, independently for each event", () => {
  for (const [whatsapp, sms, email, outcome] of [
    ["delivered", "", "not_sent", "Entregue"],
    ["read", "", "", "Lido"],
    ["failed", "delivered", "not_sent", "Entregue"],
    ["failed", "skipped", "delivered", "Entregue"],
    ["failed", "failed", "bounced", "Não entregue"],
    ["failed", "failed", "sent", "Entrega por confirmar"],
    ["failed", "unknown", "pending", "Entrega por confirmar"],
    ["failed", "accepted", "", "Entrega por confirmar"],
    ["unknown", "", "", "Entrega por confirmar"],
    ["pending", "", "", "Em processamento"],
    ["skipped", "suppressed", "not_sent", "Não enviado"],
  ]) {
    const states = { whatsapp, sms, email };
    assert.equal(describe({ states }).outcome, outcome);
    const steps = Object.entries(states).map(([channel, status]) => ({
      channel: channel as keyof typeof states, status, at,
    }));
    assert.equal(describe({ steps }).outcome, outcome);
    if (sms === "delivered") assert.deepEqual(describe({ steps }).relevant.map(r => r.channel), ["whatsapp", "sms"]);
  }
});

test("one result per channel for late and repeated receipts without changing the audit trail", () => {
  const steps = ["accepted", "failed", "read", "delivered", "delivered"].map((status, i) => ({
    channel: "whatsapp" as const, status, at: new Date(Date.parse(at) - i * 1000).toISOString(),
  }));
  const result = describe({ steps });
  assert.equal(result.outcome, "Lido");
  assert.equal(result.relevant.length, 1);
  assert.equal(result.relevant[0].at, steps[2].at);
  assert.equal(steps[0].status, "accepted");
  assert.equal(steps.length, 5);
  assert.equal(describe({ steps: [{ channel: "sms", status: "attempted", at }, { channel: "sms", status: "unknown", at }] }).outcome, "Entrega por confirmar");
});

test("a planned reminder is distinct from a stale, failed or delivered reminder and from confirmation", () => {
  assert.equal(describe({ scheduled, states: { whatsapp: "pending" } }).outcome, "Agendado");
  assert.equal(describe({ scheduled }).plan?.at, scheduled.at);
  for (const whatsapp of ["skipped", "failed", "delivered"]) assert.equal(describe({ scheduled, states: { whatsapp } }).plan, undefined);
  assert.equal(describe({ states: { whatsapp: "skipped" }, reasons: { whatsapp: "Comunicação substituída." } }).outcome, "Não enviado");
  assert.equal(describe({ steps: [{ channel: "manual", status: "opened", at }] }).outcome, "Sem tentativas registadas");
  assert.equal(describe({ steps: [{ channel: "manual", status: "contacted", at }] }).outcome, "Contacto manual");
  assert.equal(describe({ manual: true, states: { sms: "delivered" } }).outcome, "Entregue");
});

test("only the public reason is surfaced for a blocked or unavailable channel", () => {
  for (const reason of ["MONTHLY_BUDGET_LIMIT", "SMS_OPT_IN_REVOKED", "SMS_OPT_IN_MISSING", "PHONE_INELIGIBLE"]) {
    const omission = omissionText("sms", reason);
    const result = describe({ steps: [{ channel: "sms", status: "skipped", at, omission }], unavailable: true });
    assert.equal(result.outcome, "Sem canal disponível");
    assert.ok(result.relevant[0].reason);
    assert.doesNotMatch(JSON.stringify(result), /budget|saldo|crédito|custo|orçamento|BulkGate|€/i);
  }
});

test("a registered event is not a provider submission", () => {
  assert.equal(describe({ registeredOnly: true, states: { whatsapp: "skipped" },
    reasons: { whatsapp: "Sem autorização" } }).outcome, "Registo interno · sem tentativas de envio");
});
