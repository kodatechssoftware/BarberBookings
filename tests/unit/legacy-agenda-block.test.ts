import test from "node:test";
import assert from "node:assert/strict";
import { isLegacyAgendaBlock, countOperationalAgendaAppointments } from "../../shared/legacy-agenda-block";

test("legacy absence identification preserves real bookings and arbitrary absence labels", () => {
  const base = { serviceId: null, serviceNameSnapshot: null, servicePriceCentsSnapshot: null, customerPhone: "", customerEmail: null };
  assert.equal(isLegacyAgendaBlock(base), true);
  assert.equal(isLegacyAgendaBlock({ ...base, serviceId: 1 }), false);
  assert.equal(isLegacyAgendaBlock({ ...base, serviceNameSnapshot: "Serviço personalizado" }), false);
  assert.equal(isLegacyAgendaBlock({ ...base, servicePriceCentsSnapshot: 0 }), false);
  assert.equal(isLegacyAgendaBlock({ ...base, customerPhone: "+15550100000" }), false);
  assert.equal(isLegacyAgendaBlock({ ...base, customerEmail: "qa@example.test" }), false);
  const booking = { ...base, id: 2, serviceId: 10 };
  assert.equal(countOperationalAgendaAppointments([{ ...base, id: 1 }, booking, booking]), 1);
});
