import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { api } from "../server/http.js";
import { memory } from "../server/store.js";

test("API errors log known codes without exposing driver details", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  let code = "SELF_SIGNED_CERT_IN_CHAIN";
  const db = memory();
  db.list = async () => {
    throw Object.assign(new Error("private driver details"), { code });
  };
  const server = createServer(api(db));
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  for (const expected of ["SELF_SIGNED_CERT_IN_CHAIN", "Error"]) {
    const response: Response = await fetch(
      `http://127.0.0.1:${address.port}/api/stall`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "catalog" }),
      },
    );
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: "The stall service is unavailable. Please try again.",
    });
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, [
      "LIVE PAROTO API",
      expected,
    ]);
    code = "private unexpected value";
  }
});

test("Vercel without Firebase serves a closed menu and rejects all live actions", async (t) => {
  const previous = { ...process.env };
  process.env.VERCEL = "1";
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  delete process.env.SUPABASE_DB_URL;
  delete process.env.LP_DATABASE_URL;
  delete process.env.LP_DATABASE_URL_POOLED;
  delete process.env.POSTGRES_URL;
  t.after(() => {
    process.env = previous;
  });
  const { default: endpoint } = await import("../api/stall.js");
  const server = createServer(endpoint);
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const request = (action: string) =>
    fetch(`http://127.0.0.1:${address.port}/api/stall`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
  const response = await request("catalog");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  const data = await response.json();
  assert.equal(data.demo, false);
  assert.equal(data.config.open, false);
  assert.equal(data.tokenSales.active, false);
  assert.equal(data.items.length, 8);
  assert.deepEqual(
    data.items.map((i: { price: number }) => i.price),
    [6900, 7900, 19900, 19900, 14900, 14900, 12900, 12900],
  );
  for (const action of [
    "reserve",
    "place",
    "gateway",
    "board",
    "track",
    "change",
  ]) {
    const denied = await request(action);
    assert.equal(denied.status, 503);
    assert.match((await denied.json()).error, /setup is incomplete/);
  }
});
