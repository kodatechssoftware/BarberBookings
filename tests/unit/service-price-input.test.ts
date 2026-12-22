import assert from "node:assert/strict";
import test from "node:test";
import { parseServicePriceInput } from "../../client/src/lib/service-price-input";
import { serviceUpdateInputSchema } from "../../shared/routes";
import { insertServiceSchema as serviceCreateInputSchema } from "../../shared/schema";

test("service prices preserve the sign and reject invalid input in the editor and API", () => {
  for (const value of ["-25", "-0,01", "", "1,234", "Infinity", "10001"]) assert.equal(parseServicePriceInput(value), null);
  assert.equal(parseServicePriceInput("25,50"), 2550);
  assert.equal(parseServicePriceInput("0"), 0);
  assert.equal(serviceCreateInputSchema.safeParse({name:"QA",price:-2500,duration:30}).success,false);
  assert.equal(serviceUpdateInputSchema.safeParse({price:-2500}).success,false);
  assert.equal(serviceUpdateInputSchema.safeParse({priceOverride:-2500}).success,false);
});