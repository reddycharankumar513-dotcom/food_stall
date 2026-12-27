import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { api } from "../server/http.js";
import { seedDemo } from "../server/demo.js";
import { place, reserve } from "../server/orders.js";
import {
  signCheckoutPayload,
  signWebhookPayload,
  type RazorpayTransport,
} from "../server/razorpay.js";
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
      error: "Something went wrong on our end. Please try again.",
    });
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, [
      "LIVE PAROTO API",
      expected,
    ]);
    code = "private unexpected value";
  }
});

test("Vercel without database serves a closed menu, rejects live actions, and reports 503 health", async (t) => {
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
  const health = await fetch(`http://127.0.0.1:${address.port}/api/health`);
  assert.equal(health.status, 503);
  assert.equal((await health.json()).database.ok, false);
});

test("Complete Razorpay REST lifecycle: create-order, verify, receipt, status, history, refund, admin revenue, settlements, health", async (t) => {
  const previous = { ...process.env };
  process.env.RAZORPAY_KEY_ID = "rzp_test_httpkey123";
  process.env.RAZORPAY_KEY_SECRET = "http_secret_123456";
  process.env.RAZORPAY_WEBHOOK_SECRET = "http_whsec_123456";
  process.env.PAYMENT_CURRENCY = "INR";
  process.env.PAYMENT_PROVIDER = "razorpay";
  t.after(() => {
    process.env = previous;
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

  let failGateway = false;
  let captured = false;
  const transport: RazorpayTransport = {
    async createOrder(params) {
      if (failGateway) throw new Error("Razorpay timeout");
      return {
        id: "order_http_1",
        amount: params.amount,
        currency: params.currency,
        receipt: params.receipt,
        status: "created",
      };
    },
    async fetchPayment(paymentId) {
      return {
        id: paymentId,
        order_id: "order_http_1",
        amount: 6900,
        currency: "INR",
        status: captured ? "captured" : "failed",
        method: "card",
        fee: 140,
        tax: 25,
      };
    },
    async fetchOrderPayments() {
      return captured
        ? [
            {
              id: "pay_http_1",
              order_id: "order_http_1",
              amount: 6900,
              currency: "INR",
              status: "captured",
              method: "card",
              fee: 140,
              tax: 25,
            },
          ]
        : [];
    },
    async refundPayment(paymentId, params) {
      return {
        id: "rfnd_http_1",
        payment_id: paymentId,
        amount: params.amount ?? 6900,
        currency: "INR",
        status: "processed",
      };
    },
    async fetchSettlements() {
      return [
        {
          id: "setl_http_1",
          utr: "UTRHTTP01",
          amount: 6900,
          fees: 140,
          tax: 25,
          status: "processed",
        },
      ];
    },
    async checkConnectivity() {
      return { ok: true };
    },
  };

  const server = createServer(api(db, undefined, transport));
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const post = (path: string, body: object) =>
    fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  // Health check
  const health = await fetch(base + "/api/health");
  assert.equal(health.status, 200);
  const hBody = await health.json();
  assert.equal(hBody.ok, true);
  assert.equal(hBody.gateway.apiReachable, true);

  // Gateway failure -> 400/502 error without crashing
  failGateway = true;
  const gwFail = await post("/api/payments/create-order", { id: order.id, key: hold.id });
  assert.equal(gwFail.status >= 400, true);
  failGateway = false;

  // Create order -> 200
  const created = await post("/api/payments/create-order", { id: order.id, key: hold.id });
  assert.equal(created.status, 200);
  const createdBody = await created.json();
  assert.equal(createdBody.orderId, "order_http_1");
  assert.equal(createdBody.amount, 6900);

  // Non-captured payment verify -> 409
  const sig = signCheckoutPayload("order_http_1", "pay_http_1", "http_secret_123456");
  const uncaptured = await post("/api/payments/verify", {
    id: order.id,
    key: hold.id,
    razorpay_order_id: "order_http_1",
    razorpay_payment_id: "pay_http_1",
    razorpay_signature: sig,
  });
  assert.equal(uncaptured.status, 409);

  // Captured payment verify -> 200 & issues LP0001
  captured = true;
  const verified = await post("/api/payments/verify", {
    id: order.id,
    key: hold.id,
    razorpay_order_id: "order_http_1",
    razorpay_payment_id: "pay_http_1",
    razorpay_signature: sig,
  });
  assert.equal(verified.status, 200);
  const vBody = await verified.json();
  assert.equal(vBody.verified, true);
  assert.equal(vBody.order.orderId, "LP0001");
  assert.equal(vBody.order.razorpayPaymentId, "pay_http_1");

  // Status, history, receipt (key-scoped)
  const stRes = await fetch(`${base}/api/payments/status/${order.id}?key=${hold.id}`);
  assert.equal(stRes.status, 200);
  assert.equal((await stRes.json()).payment, "Paid");

  const histRes = await fetch(`${base}/api/payments/history?key=${hold.id}`);
  assert.equal(histRes.status, 200);
  assert.equal((await histRes.json()).payments.length, 1);

  const recRes = await fetch(`${base}/api/payments/receipt/pay_http_1?key=${hold.id}`);
  assert.equal(recRes.status, 200);
  assert.equal((await recRes.json()).receiptNumber, "LP0001");

  // Unauthorized refund / admin revenue before staff user exists -> 403
  assert.equal((await fetch(base + "/api/admin/revenue")).status, 403);
  assert.equal(
    (await post("/api/payments/refund", { orderId: order.id })).status,
    403,
  );

  // Seed demo admin user and test admin analytics, settlements, reconcile, refund
  await db.tx(async (tx) =>
    tx.put("users/demo", {
      id: "demo",
      email: "demo@localhost",
      role: "admin",
      active: true,
    }),
  );
  const revRes = await fetch(base + "/api/admin/revenue");
  assert.equal(revRes.status, 200);
  const revBody = await revRes.json();
  // Because this run used rzp_test_httpkey123, revenue is strictly isolated under testRevenue
  assert.equal(revBody.totalRevenue, 0);
  assert.equal(revBody.testTransactions, 1);
  assert.equal(revBody.testRevenue, 6900);

  const diagRes = await fetch(base + "/api/admin/payment-diagnostics");
  assert.equal(diagRes.status, 200);
  assert.equal((await diagRes.json()).authStatus, "authenticated");

  const setlRes = await fetch(base + "/api/admin/settlements?sync=1");
  assert.equal(setlRes.status, 200);
  assert.equal((await setlRes.json()).settlements.length, 1);

  const admPayRes = await fetch(base + "/api/admin/payments");
  assert.equal(admPayRes.status, 200);
  assert.equal((await admPayRes.json()).payments.length, 1);

  // Refund
  const refRes = await post("/api/payments/refund", {
    orderId: order.id,
    reason: "Test refund",
  });
  assert.equal(refRes.status, 200);
  assert.equal((await refRes.json()).refundId, "rfnd_http_1");

  // Collection code REST endpoints: regenerate & verify-collection & backfill
  const hCash = await reserve(
    db,
    { key: crypto.randomUUID(), items: [{ id: "bun-veg", qty: 1 }], total: 6900 },
    now,
  );
  const cashOrd = await place(
    db,
    {
      key: hCash.id,
      walkIn: false,
      name: "Cash Collector",
      mobile: "9000000001",
      pickup: "",
      instructions: "",
      method: "cash",
      reference: "",
      proof: "",
    },
    now,
  );
  await post("/api/stall", { action: "change", id: cashOrd.id, op: "approve" });
  await post("/api/stall", { action: "change", id: cashOrd.id, op: "start" });
  await post("/api/stall", { action: "change", id: cashOrd.id, op: "ready" });
  const regenRes = await post("/api/orders/regenerate-collection", { id: cashOrd.id });
  assert.equal(regenRes.status, 200);
  const regenBody = await regenRes.json();
  assert.match(regenBody.collection, /^[0-9]{8}$/);
  const verRes = await post("/api/orders/verify-collection", {
    id: cashOrd.id,
    code: regenBody.collection,
  });
  assert.equal(verRes.status, 200);
  const verBody = await verRes.json();
  assert.equal(verBody.order.stage, "Completed");
  assert.equal(verBody.order.completedBy, "demo");
  // Re-submitting same single-use code is rejected
  const replayVer = await post("/api/orders/verify-collection", {
    id: cashOrd.id,
    code: regenBody.collection,
  });
  assert.equal(replayVer.status, 409);

  const bfRes = await post("/api/admin/backfill-collection-codes", {});
  assert.equal(bfRes.status, 200);
});

test("/api/payments/webhook enforces raw-body HMAC-SHA256, handles payment.failed and settlement.processed", async (t) => {
  const previous = { ...process.env };
  process.env.RAZORPAY_KEY_ID = "rzp_test_httpkey123";
  process.env.RAZORPAY_KEY_SECRET = "http_secret_123456";
  process.env.RAZORPAY_WEBHOOK_SECRET = "http_whsec_123456";
  process.env.PAYMENT_CURRENCY = "INR";
  process.env.PAYMENT_PROVIDER = "razorpay";
  t.after(() => {
    process.env = previous;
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
        gateway: "Razorpay",
        razorpayOrderId: "order_wh_1",
      });
    tx.put("razorpay_orders/order_wh_1", { order: order.id });
  });

  const server = createServer(api(db));
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");

  const sendWh = (raw: string, sig: string, evtId: string) =>
    fetch(`http://127.0.0.1:${address.port}/api/payments/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": sig,
        "x-razorpay-event-id": evtId,
      },
      body: raw,
    });

  // Invalid signature -> 401
  const failRaw = JSON.stringify({
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "pay_fail_1",
          order_id: "order_wh_1",
          amount: 6900,
          currency: "INR",
          status: "failed",
          method: "upi",
          error_code: "BAD_REQUEST_ERROR",
        },
      },
    },
  });
  assert.equal((await sendWh(failRaw, "0".repeat(64), "evt_bad")).status, 401);

  const failRes = await sendWh(
    failRaw,
    signWebhookPayload(failRaw, "http_whsec_123456"),
    "evt_fail_1",
  );
  assert.equal(failRes.status, 200);
  const failedOrder = await db.get<typeof order>("orders/" + order.id);
  assert.equal(failedOrder?.payment, "Failed");
  assert.equal(failedOrder?.stage, "Cancelled");

  // settlement.processed webhook
  const setlRaw = JSON.stringify({
    event: "settlement.processed",
    payload: {
      settlement: {
        entity: {
          id: "setl_wh_1",
          utr: "UTRWH999",
          amount: 6900,
          fees: 138,
          tax: 25,
          status: "processed",
        },
      },
    },
  });
  const setlRes = await sendWh(
    setlRaw,
    signWebhookPayload(setlRaw, "http_whsec_123456"),
    "evt_setl_1",
  );
  assert.equal(setlRes.status, 200);
  assert.equal((await db.list("settlements")).length, 1);
});
