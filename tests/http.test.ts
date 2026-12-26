import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { api } from "../server/http.js";
import { seedDemo } from "../server/demo.js";
import { place, reserve } from "../server/orders.js";
import {
  clearPayuTokenCache,
  type PayuCreateLinkInput,
  payuTransport,
} from "../server/payu.js";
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

test("/api/create-order, /api/verify-payment, and /api/payu-return enforce PayU Payment Links flow", async (t) => {
  const previous = { ...process.env };
  process.env.PAYU_CLIENT_ID = "client_test_mock";
  process.env.PAYU_CLIENT_SECRET = "secret_mock";
  process.env.PAYU_MERCHANT_ID = "merchant_mock";
  t.after(() => {
    process.env = previous;
    clearPayuTokenCache();
  });
  let sdkError: unknown = null;
  let captured = false;
  let capturedUrls: { successURL?: string; failureURL?: string } = {};
  t.mock.method(payuTransport, "createLink", async (args: PayuCreateLinkInput) => {
    if (sdkError) throw sdkError;
    capturedUrls = { successURL: args.successURL, failureURL: args.failureURL };
    return {
      invoiceNumber: args.invoiceNumber,
      paymentLink: `https://pmny.in/${args.invoiceNumber}`,
      totalAmount: args.subAmount,
      status: "active",
    };
  });
  t.mock.method(payuTransport, "checkLinkPage", async () => true);
  t.mock.method(payuTransport, "getLink", async (invoiceNumber: string) => ({
    invoiceNumber,
    paymentLink: `https://pmny.in/${invoiceNumber}`,
    currency: "INR",
    totalAmount: 69,
    totalAmountCollected: captured ? 69 : 0,
    status: captured ? "paid" : "active",
    transactions: captured
      ? [{ mihpayid: "mih_http_1", status: "success", amount: 69 }]
      : [],
  }));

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
      name: "HTTP Guest",
      mobile: "9000000000",
      pickup: "",
      instructions: "",
      method: "online",
      reference: "",
      proof: "",
    },
    now,
  );

  const server = createServer(api(db));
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

  // Auth failure from PayU -> 401
  sdkError = Object.assign(new Error("Authentication failed"), { status: 401 });
  const authErr = await post("/api/create-order", { id: order.id, key: hold.id });
  assert.equal(authErr.status, 401);

  // Unexpected API failure -> 502
  sdkError = new Error("PayU timeout");
  const apiErr = await post("/api/create-order", { id: order.id, key: hold.id });
  assert.equal(apiErr.status, 502);
  sdkError = null;

  // Valid Payment Link creation
  const created = await post("/api/create-order", { id: order.id, key: hold.id });
  assert.equal(created.status, 200);
  const createdBody = await created.json();
  assert.match(createdBody.invoice_number, /^[A-Za-z0-9]+$/);
  assert.match(createdBody.invoice_number, /^PAY0001/);
  assert.deepEqual(createdBody, {
    invoice_number: createdBody.invoice_number,
    payment_url: `https://pmny.in/${createdBody.invoice_number}`,
    amount: 6900,
    currency: "INR",
  });
  assert.match(capturedUrls.successURL || "", /\/api\/payu-return\?/);
  assert.match(capturedUrls.failureURL || "", /\/api\/payu-return\?/);

  // Redirect return converts GET/POST into clean storefront redirect
  const returnRes = await fetch(capturedUrls.successURL!, { redirect: "manual" });
  assert.equal(returnRes.status, 302);
  assert.equal(
    returnRes.headers.get("location"),
    `/?payu_id=${order.id}&payu_key=${hold.id}&payu_status=success`,
  );

  // Unpaid verify -> 409
  const unpaid = await post("/api/verify-payment", { id: order.id, key: hold.id });
  assert.equal(unpaid.status, 409);

  // Paid verify -> 200 and issues LP0001
  captured = true;
  const verified = await post("/api/verify-payment", { id: order.id, key: hold.id });
  assert.equal(verified.status, 200);
  const vBody = await verified.json();
  assert.equal(vBody.ok, true);
  assert.equal(vBody.verified, true);
  assert.equal(vBody.order.orderId, "LP0001");
  assert.equal(vBody.order.reference, "mih_http_1");
});

test("/api/payu-webhook verifies reverse SHA-512 hash and confirms pending online orders idempotently", async (t) => {
  const previous = { ...process.env };
  process.env.PAYU_CLIENT_ID = "client_test_mock";
  process.env.PAYU_CLIENT_SECRET = "secret_mock";
  process.env.PAYU_MERCHANT_ID = "merchant_mock";
  t.after(() => {
    process.env = previous;
    clearPayuTokenCache();
  });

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
  await db.tx(async (tx) => {
    const saved = await tx.get<typeof order>("orders/" + order.id);
    if (saved)
      tx.put("orders/" + order.id, {
        ...saved,
        gateway: order.id,
        gatewayUrl: "https://pmny.in/wh",
      });
  });

  const server = createServer(api(db));
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");

  const fields = {
    key: "payu_key_1",
    txnid: order.id,
    amount: "69.00",
    productinfo: `LIVE PAROTTA Order ${order.id}`,
    firstname: "Webhook Guest",
    email: "guest@example.test",
    status: "success",
    mihpayid: "mih_wh_1",
    udf1: "",
    udf2: "",
    udf3: "",
    udf4: "",
    udf5: "",
  };
  const sendWebhook = (hash: string) =>
    fetch(`http://127.0.0.1:${address.port}/api/payu-webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...fields, hash }).toString(),
    });

  // Unconfigured secret -> 503
  delete process.env.PAYU_CLIENT_SECRET;
  assert.equal((await sendWebhook("0".repeat(128))).status, 503);

  process.env.PAYU_CLIENT_SECRET = "secret_mock";
  // Bad hash -> 401
  assert.equal((await sendWebhook("0".repeat(128))).status, 401);

  const hash = createHash("sha512")
    .update(
      [
        "secret_mock",
        fields.status,
        "",
        "",
        "",
        "",
        "",
        fields.udf5,
        fields.udf4,
        fields.udf3,
        fields.udf2,
        fields.udf1,
        fields.email,
        fields.firstname,
        fields.productinfo,
        fields.amount,
        fields.txnid,
        fields.key,
      ].join("|"),
    )
    .digest("hex");
  const ok = await sendWebhook(hash);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.orderId, "LP0001");
  assert.equal(body.reference, "mih_wh_1");

  // Duplicate webhook delivery is idempotent
  const replay = await sendWebhook(hash);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).orderId, "LP0001");
});
