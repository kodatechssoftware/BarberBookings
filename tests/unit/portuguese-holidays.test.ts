import assert from "node:assert/strict";
import test from "node:test";
import { getPortugueseHoliday } from "../../shared/portuguese-holidays";

test("national holidays include fixed and Easter-dependent dates without treating Sundays as holidays", () => {
  assert.equal(getPortugueseHoliday("2026-04-03"), "Sexta-feira Santa");
  assert.equal(getPortugueseHoliday("2026-04-05"), "Páscoa");
  assert.equal(getPortugueseHoliday("2026-06-04"), "Corpo de Deus");
  assert.equal(getPortugueseHoliday("2027-03-26"), "Sexta-feira Santa");
  assert.equal(getPortugueseHoliday("2027-03-28"), "Páscoa");
  assert.equal(getPortugueseHoliday("2027-05-27"), "Corpo de Deus");
  assert.equal(getPortugueseHoliday("2026-12-25"), "Natal");
  assert.equal(getPortugueseHoliday("2026-12-27"), undefined);
  assert.equal(getPortugueseHoliday("2026-12-26"), undefined);
});
