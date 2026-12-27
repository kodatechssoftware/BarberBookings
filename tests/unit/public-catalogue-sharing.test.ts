import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { publicCatalogueKey } from "../../client/src/lib/home-data-preload";

test("only the verified default shop can reuse the public home catalogue", () => {
  const client = new QueryClient();
  const path = "/api/barbers";
  const options = { scope: "public", locationId: 1, includeHidden: false } as const;
  const home = [path, { ...options, locationId: null }];
  client.setQueryData(home, [1]);
  assert.deepEqual(publicCatalogueKey(client, path, options), [path, options]);
  client.setQueryData(["/api/locations?purpose=booking"], [{ id: 1, isActive: true, isDefault: true }]);
  assert.deepEqual(publicCatalogueKey(client, path, options), home);
  for (const other of [{ ...options, locationId: 2 }, { ...options, scope: "admin" as const }, { ...options, includeHidden: true }]) {
    assert.deepEqual(publicCatalogueKey(client, path, other), [path, other]);
  }
  client.setQueryData([path, options], [2]);
  assert.deepEqual(publicCatalogueKey(client, path, options), [path, options]);
  client.clear();
});
