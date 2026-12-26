import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { api } from "../server/http.js";
import { seedDemo } from "../server/demo.js";
import { place, reserve } from "../server/orders.js";
import { gateway, razorpayTransport } from "../server/razorpay.js";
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
  assert.equal(data.items.length, 12);
  assert.deepEqual(
    data.items.map((i: { price: number }) => i.price),
    [6900, 7900, 19900, 19900, 14900, 14900, 12900, 12900, 8900, 8900, 8900, 9900],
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

test("/api/create-order and /api/verify-payment enforce amounts, auth, missing fields, and HMAC signatures", async (t) => {
  const previous = { ...process.env };
  process.env.RAZORPAY_KEY_ID = "rzp_test_mock";
  process.env.RAZORPAY_KEY_SECRET = "secret_mock";
  t.after(() => {
    process.env = previous;
  });
  let sdkError: unknown = null;
  t.mock.method(razorpayTransport, "createClient", () => ({
    orders: {
      create: async (args: { amount: number; currency: string; receipt: string }) => {
        if (sdkError) throw sdkError;
        return { id: "order_http_1", amount: args.amount, currency: args.currency };
      },
    },
  }) as never);
  const server = createServer(api(memory()));
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const post = (path: string, body: object) =>
    fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  // Minimum 100 paise validation
  const tooLow = await post("/api/create-order", { amount: 99, currency: "INR" });
  assert.equal(tooLow.status, 400);

  // Valid order creation
  const created = await post("/api/create-order", {
    amount: 5000,
    currency: "INR",
    receipt: "rcpt_1",
  });
  assert.equal(created.status, 200);
  assert.deepEqual(await created.json(), {
    order_id: "order_http_1",
    amount: 5000,
    currency: "INR",
    key: "rzp_test_mock",
  });

  // Auth failure -> 401
  sdkError = { statusCode: 401, error: { description: "Authentication failed" } };
  const authErr = await post("/api/create-order", { amount: 5000 });
  assert.equal(authErr.status, 401);

  // Unexpected API failure -> 500
  sdkError = new Error("Razorpay timeout");
  const apiErr = await post("/api/create-order", { amount: 5000 });
  assert.equal(apiErr.status, 500);
  sdkError = null;

  // Missing verify fields -> 400
  const missing = await post("/api/verify-payment", { razorpay_order_id: "order_http_1" });
  assert.equal(missing.status, 400);

  // Invalid signature -> 400
  const mismatch = await post("/api/verify-payment", {
    razorpay_order_id: "order_http_1",
    razorpay_payment_id: "pay_http_1",
    razorpay_signature: "0".repeat(64),
  });
  assert.equal(mismatch.status, 400);

  // Valid signature -> 200
  const sig = createHmac("sha256", "secret_mock")
    .update("order_http_1|pay_http_1")
    .digest("hex");
  const verified = await post("/api/verify-payment", {
    razorpay_order_id: "order_http_1",
    razorpay_payment_id: "pay_http_1",
    razorpay_signature: sig,
  });
  assert.equal(verified.status, 200);
  assert.deepEqual(await verified.json(), {
    ok: true,
    verified: true,
    order_id: "order_http_1",
    payment_id: "pay_http_1",
  });
});

test("/api/razorpay-webhook verifies signatures and confirms pending online orders idempotently", async (t) => {
  const previous = { ...process.env };
  process.env.RAZORPAY_KEY_ID = "rzp_test_mock";
  process.env.RAZORPAY_KEY_SECRET = "secret_mock";
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
  t.after(() => {
    process.env = previous;
  });
  t.mock.method(razorpayTransport, "createClient", () => ({
    orders: {
      create: async (args: { amount: number; currency: string }) => ({
        id: "order_wh_1",
        amount: args.amount,
        currency: args.currency,
      }),
    },
  }) as never);

  const db = memory();
  await seedDemo(db);
  const now = Date.now();
  const hold = await reserve(
    db,
    { key: crypto.randomUUID(), items: [{ id: "bun-veg", qty: 1 }], total: 6900 },
    now,
  );
  const order = await place(
    db,
    {
      key: hold.id,
      walkIn: false,
      name: "Webhook Guest",
      mobile: "9000000000",
      pickup: "",
      instructions: "",
      method: "online",
      reference: "",
      proof: "",
    },
    now,
  );
  await gateway(db, "gateway", { id: order.id, key: hold.id });

  const server = createServer(api(db));
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");

  const payload = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_wh_1",
          order_id: "order_wh_1",
          currency: "INR",
          amount: 6900,
          status: "captured",
          captured: true,
          amount_refunded: 0,
        },
      },
      order: { entity: { id: "order_wh_1", receipt: order.id } },
    },
  });
  const sendWebhook = (sig: string) =>
    fetch(`http://127.0.0.1:${address.port}/api/razorpay-webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": sig,
      },
      body: payload,
    });

  // Unconfigured secret -> 503
  assert.equal((await sendWebhook("0".repeat(64))).status, 503);

  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test_mock";
  // Bad signature -> 400
  assert.equal((await sendWebhook("0".repeat(64))).status, 400);

  // Valid signature -> 200 and marks order Paid + LP-0001
  const sig = createHmac("sha256", "whsec_test_mock")
    .update(payload)
    .digest("hex");
  const ok = await sendWebhook(sig);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.order.orderId, "LP-0001");
  assert.equal(body.order.payment, "Paid");

  // Duplicate webhook delivery is idempotent
  const replay = await sendWebhook(sig);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).order.orderId, "LP-0001");
});
