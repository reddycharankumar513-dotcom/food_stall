import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { firebase } from "../server/store.js";
import { seedDemo } from "../server/demo.js";
import { place, reserve, updateOrder } from "../server/orders.js";
import { catalog } from "../server/management.js";

const host = process.env.FIRESTORE_EMULATOR_HOST;
test("Firestore transactions and security rules", { skip: !host }, async () => {
  assert.match(host!, /^127\.0\.0\.1:\d+$/);
  assert(!process.env.FIREBASE_SERVICE_ACCOUNT);
  const url = "http://" + host;
  const path = "/projects/demo-live-paroto/databases/(default)/documents";
  assert((await fetch(url + "/emulator/v1" + path, { method: "DELETE" })).ok);
  const { store } = firebase();
  await seedDemo(store);
  const now = Date.now();
  const results = await Promise.allSettled(
    [1, 2].map(() =>
      reserve(
        store,
        {
          key: randomUUID(),
          campaign: "first",
          tokens: [1303],
          total: 4000,
          items: [{ id: "item0", qty: 1 }],
        },
        now,
      ),
    ),
  );
  const winner = results.find((r) => r.status === "fulfilled");
  assert(winner);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const o = await place(
    store,
    {
      key: winner.value.id,
      method: "cash",
      name: "Guest",
      mobile: "9000000000",
      proof: "",
      reference: "",
      pickup: "",
      instructions: "",
      walkIn: false,
    },
    now,
  );
  await updateOrder(store, { id: o.id, op: "approve" }, now, {
    role: "cashier",
    email: "test@example.test",
    active: true,
    id: "id",
  });
  const data = await catalog(store);
  assert.equal(data.items[0].stock, 47);
  assert.equal(data.tokens[0].state, "Allocated");
  assert.equal(data.tokens[0].number, 1303);
  assert.equal(
    (await fetch(url + "/v1" + path + "/orders/" + o.id)).status,
    403,
  );
  assert.equal(
    (await fetch(url + "/v1" + path + "/signals/store")).status,
    200,
  );
  assert.equal(
    (
      await fetch(url + "/v1" + path + "/signals/store", {
        method: "PATCH",
        body: '{"fields":{}}',
      })
    ).status,
    403,
  );
});
