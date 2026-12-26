import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { memory } from "../server/store.js";
import { seedDemo } from "../server/demo.js";
import { syncMenu } from "../server/menu.js";
import {
  checkoutId,
  expire,
  place,
  reserve,
  updateOrder,
  release,
} from "../server/orders.js";
import { board, catalog, manage } from "../server/management.js";
import { summary, series } from "../src/accounting.js";
import {
  gateway,
  matches,
  razorpayTransport,
} from "../server/razorpay.js";
import { type Staff } from "../src/model.js";
const admin: Staff = {
  email: "staff@example.test",
  role: "admin",
  id: "manager",
  active: true,
};
const cashier: Staff = { ...admin, role: "cashier" };
const chef: Staff = { ...admin, role: "kitchen" };
const now = Date.UTC(2026, 0, 1);
const basket = () => ({
  key: randomUUID(),
  total: 6900,
  items: [{ id: "bun-veg", qty: 1 }],
});
const checkout = (key: string) => ({
  key,
  method: "cash",
  name: "Guest",
  mobile: "9000000000",
  proof: "",
  reference: "",
  pickup: "",
  instructions: "",
  walkIn: true,
});
const onlineCheckout = (key: string) => ({
  ...checkout(key),
  method: "online",
  reference: "",
  walkIn: false,
});
const setup = async () => {
  const db = memory();
  await seedDemo(db);
  return db;
};
test("all dishes offer independent prices, stock, and veg-only choices", async () => {
  const db = memory();
  await seedDemo(db);
  const data = await catalog(db);
  const dishes = data.items.filter((i) => !i.addon);
  assert.deepEqual(data.categories, ["Parottas", "Sides"]);
  assert.deepEqual(
    dishes.map((i) => [i.name, i.veg, i.price]),
    [
      ["Bun Parotta", true, 6900],
      ["Bun Parotta", false, 7900],
      ["Killi Parotta", true, 19900],
      ["Killi Parotta", false, 19900],
      ["Kuthu Parotta", true, 14900],
      ["Kuthu Parotta", false, 14900],
      ["Nool Parotta", true, 12900],
      ["Nool Parotta", false, 12900],
      ["Gopi Parotta", true, 8900],
      ["Formal Parotta", true, 8900],
      ["Formal Parotta", false, 8900],
      ["Masala Roasted Kaju", true, 9900],
    ],
  );
  assert.equal(new Set(dishes.map((i) => i.id)).size, 12);
  for (const item of data.items) {
    assert(item.description.trim().length >= 20, `Missing description for ${item.id}`);
  }
  const items = dishes.map((i) => ({ id: i.id, qty: 1 }));
  await assert.rejects(
    reserve(db, { ...basket(), items: [items[1]] }, now),
    /Prices changed/,
  );
  const hold = await reserve(db, { ...basket(), items, total: 146800 }, now, cashier);
  const order = await place(db, checkout(hold.id), now, cashier);
  await updateOrder(db, { id: order.id, op: "approve" }, now, admin);
  const kitchen = (await board(db, chef)).orders[0];
  assert.deepEqual(
    kitchen.lines.map((l) => l.name),
    dishes.map((i) =>
      i.curry ? i.name + (i.veg ? " · Veg Curry" : " · Non-Veg Curry") : i.name,
    ),
  );
  const first = dishes[0];
  await manage(
    db,
    admin,
    "saveItem",
    { ...first, stock: 0, price: 7200 },
    now,
    async () => "",
  );
  await seedDemo(db);
  const updated = await catalog(db);
  assert.equal(updated.items[0].price, 7200);
  assert.equal(updated.items[0].stock, 0);
  assert.equal(updated.items[0].curry, true);
  assert.equal(updated.items[1].stock, 47);
  assert.equal(updated.items[1].price, 7900);
});
test("previous demo menu is hidden once, preserving the extra and receipts", async () => {
  const db = memory();
  await seedDemo(db);
  const sample = (await catalog(db)).items[0];
  await db.tx(async (t) => {
    t.remove("settings/menu_version");
    t.put("menu_items/item1", { ...sample, id: "item1", name: "Old menu" });
    t.put("receipts/sample", { order: "LP-0001" });
    t.put("addons/item9", {
      ...sample,
      id: "item9",
      addon: true,
      price: 2500,
      stock: 4,
    });
  });
  await seedDemo(db);
  const data = await catalog(db);
  assert.equal(data.items.filter((i) => !i.addon).length, 12);
  assert.equal(data.items.find((i) => i.addon)?.price, 2500);
  assert.deepEqual(await db.get("receipts/sample"), { order: "LP-0001" });
  assert.equal((await catalog(db, true)).items.find((i) => i.id === "item1")?.enabled, false);
});

test("syncMenu adds newly added default dishes and fills empty stall defaults without overwriting stock", async () => {
  const db = memory();
  await seedDemo(db);
  await db.tx(async (t) => {
    t.put("settings/menu_version", { version: 3 });
    t.remove("menu_items/kaju");
    t.remove("menu_items/formal-nonveg");
    const bun = await t.get<{ stock: number; price: number }>("menu_items/bun-veg");
    t.put("menu_items/bun-veg", { ...bun, stock: 7, price: 7500 });
    const store = await t.get<{ location: string; contact: string }>("settings/store");
    t.put("settings/store", { ...store, location: "", contact: "" });
  });
  await db.tx(syncMenu);
  const data = await catalog(db);
  assert.equal(data.items.find((i) => i.id === "bun-veg")?.stock, 7);
  assert.equal(data.items.find((i) => i.id === "bun-veg")?.price, 7500);
  assert.equal(data.items.find((i) => i.id === "kaju")?.price, 9900);
  assert.equal(data.items.find((i) => i.id === "formal-nonveg")?.price, 8900);
  assert.equal(data.config.location, "Stall No. 16");
  assert.equal(data.config.contact, "8500282097, 6300192136, 9515319643");
});
test("previously saved drinks are excluded from ordering and staff menus", async () => {
  const db = await setup();
  const { items } = await catalog(db);
  await db.tx(async (t) => {
    t.put("categories/3", { name: "Drinks", position: 3 });
    t.put("menu_items/item7", {
      ...items[0],
      id: "item7",
      category: "Drinks",
      name: "Fresh Lime Soda",
    });
  });
  for (const staff of [true, false]) {
    const data = await catalog(db, staff);
    assert(!data.items.some((i) => i.category === "Drinks"));
    assert(!data.categories.includes("Drinks"));
  }
  await assert.rejects(
    reserve(db, { ...basket(), items: [{ id: "item7", qty: 1 }] }, now),
    /no longer available/,
  );
});
test("offline cash checkout retries are idempotent", async () => {
  const db = await setup();
  const b = basket();
  const h = await reserve(db, b, now, cashier);
  assert.equal((await reserve(db, b, now, cashier)).id, h.id);
  const [a, z] = await Promise.all([
    place(db, checkout(b.key), now, cashier),
    place(db, checkout(b.key), now, cashier),
  ]);
  assert.equal(a.id, "PAY-0001");
  assert.equal(a.orderId, undefined);
  assert.equal(a.collection, "");
  assert.equal(z.id, a.id);
  assert.equal(a.payment, "Pending");
  assert.equal((await catalog(db)).items[0].stock, 47);
  assert.equal(summary([a], []).verified, 0);
});
test("only verified payments issue unique IDs, even with retries and a stale sequence", async () => {
  const db = await setup();
  const checkouts = await Promise.all(
    Array.from({ length: 12 }, async () => {
      const hold = await reserve(db, basket(), now, cashier);
      return {
        key: hold.id,
        order: await place(db, checkout(hold.id), now, cashier),
      };
    }),
  );
  const [cancelled, ...pending] = checkouts;
  const failed = await updateOrder(
    db,
    { id: cancelled.order.id, op: "cancel" },
    now,
    admin,
  );
  assert.equal(failed.orderId, undefined);
  assert.equal(failed.collection, "");
  assert.equal(await db.get("settings/sequence"), undefined);
  const approve = (id: string) =>
    updateOrder(db, { id, op: "approve" }, now + 1, admin);
  const paid = await Promise.all(
    pending.reverse().map(({ order }) => approve(order.id)),
  );
  assert.equal(paid[0].orderId, "LP-0001");
  assert.equal(new Set(paid.map((o) => o.orderId)).size, pending.length);
  for (const [i, o] of paid.entries()) {
    assert.match(o.orderId!, /^LP-\d{4}$/);
    assert.match(o.collection, /^\d{8}$/);
    assert.equal(await checkoutId(db, o.orderId!), o.id);
    assert.deepEqual(
      await updateOrder(db, { id: o.id, op: "approve" }, now + 1000, admin),
      o,
    );
    assert.deepEqual(
      await place(db, checkout(pending[i].key), now + 2, cashier),
      o,
    );
  }
  await db.tx(async (t) => {
    t.put("settings/checkouts", { n: 0 });
    t.put("settings/sequence", { n: 0 });
    t.put("orders/LP-0012", { ...paid[0], id: "LP-0012", orderId: undefined });
  });
  const last = await place(
    db,
    checkout((await reserve(db, basket(), now, cashier)).id),
    now,
    cashier,
  );
  assert.equal(last.id, "PAY-0013");
  assert.equal((await approve(last.id)).orderId, "LP-0013");
  assert.equal(await checkoutId(db, "LP-0012"), "LP-0012");
  assert.equal((await db.list("order_ids")).length, 12);
});
test("atomic reservations reject competing claims and expired holds return stock", async () => {
  const db = await setup();
  const bun = (await catalog(db)).items[0];
  await db.tx(async (tx) => tx.put("menu_items/" + bun.id, { ...bun, stock: 1 }));
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, () => reserve(db, basket(), now)),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await catalog(db)).items[0].stock, 0);
  await expire(db, now + 600001);
  const data = await catalog(db);
  assert.equal(data.items[0].stock, 1);
  await reserve(db, basket(), now + 600002);
});
test("only four orders of twelve can take forty-eight items", async () => {
  const db = await setup();
  const results = await Promise.allSettled(
    Array.from({ length: 7 }, () =>
      reserve(
        db,
        { ...basket(), items: [{ id: "bun-veg", qty: 12 }], total: 82800 },
        now,
      ),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 4);
  assert.equal((await catalog(db)).items[0].stock, 0);
});
test("reject duplicate items, forged prices, and invalid quantities", async () => {
  const db = await setup();
  const b = basket();
  for (const x of [
    { total: 1 },
    { items: [...b.items, ...b.items] },
    { items: [{ id: "bun-veg", qty: -1 }] },
    { items: [{ id: "item9", qty: 1 }], total: 2000 },
  ]) {
    await assert.rejects(() => reserve(db, { ...b, ...x }, now));
  }
  assert.equal((await catalog(db)).items[0].stock, 48);
});
test("proof stays under review, reference cannot be reused, kitchen cannot approve or obtain private details", async () => {
  const db = await setup();
  const h = await reserve(db, basket(), now, cashier);
  const form = {
    ...checkout(h.id),
    method: "upi",
    reference: "TEST123456789",
    proof: "data:image/jpeg;base64,/9j/AAAA",
  };
  const o = await place(db, form, now, cashier);
  assert.equal(o.payment, "Under verification");
  const other = await reserve(db, basket(), now, cashier);
  await assert.rejects(() =>
    place(db, { ...form, key: other.id }, now, cashier),
  );
  await assert.rejects(() =>
    updateOrder(db, { id: o.id, op: "approve" }, now, chef),
  );
  await assert.rejects(() =>
    updateOrder(db, { id: o.id, op: "start" }, now, chef),
  );
  const paid = await updateOrder(db, { id: o.id, op: "approve" }, now, admin);
  assert.equal(paid.payment, "Paid");
  const kitchen = await board(db, chef);
  for (const k of [
    "mobile",
    "name",
    "payment",
    "reference",
    "collection",
  ])
    assert(!Object.hasOwn(kitchen.orders[0], k));
  await assert.rejects(() =>
    manage(db, chef, "expense", {}, now, async () => ""),
  );
});
test("QR pickup needs the right code and accepts only once", async () => {
  const db = await setup();
  const h = await reserve(db, basket(), now, cashier);
  let o = await place(db, checkout(h.id), now, cashier);
  for (const op of ["approve", "start", "ready"])
    o = await updateOrder(db, { id: o.id, op }, now, admin);
  await assert.rejects(() =>
    updateOrder(db, { id: o.id, op: "complete", code: "123" }, now, chef),
  );
  const complete = () =>
    updateOrder(db, { id: o.id, op: "collect", code: o.collection }, now, chef);
  const results = await Promise.allSettled([complete(), complete()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});
test("cash expiry and explicit release restore inventory once", async () => {
  const db = await setup();
  const a = await reserve(db, basket(), now, cashier);
  const b = await reserve(db, basket(), now, cashier);
  await place(db, checkout(a.id), now, cashier);
  await place(
    db,
    { ...checkout(b.id), method: "upi", reference: "TESTREF2" },
    now,
    cashier,
  );
  await release(db, b.id, now, true);
  await expire(db, now + 1800001);
  await expire(db, now + 1800001);
  assert.equal((await catalog(db)).items[0].stock, 47);
});
test("verified income, paid add-ons, refunds and costs use independent dates", async () => {
  const db = await setup();
  const h = await reserve(
    db,
    {
      ...basket(),
      items: [
        { id: "bun-veg", qty: 1 },
        { id: "item9", qty: 2 },
      ],
      total: 10900,
    },
    now,
    cashier,
  );
  const o = await place(db, checkout(h.id), now, cashier);
  await updateOrder(db, { id: o.id, op: "approve" }, now, admin);
  const tomorrow = now + 86400000;
  const r = await updateOrder(db, { id: o.id, op: "refund" }, tomorrow, admin);
  const costs = [
    { category: "Gas", amount: 500, id: "1", created: now, note: "" },
  ];
  const s = summary([r], costs, now, tomorrow);
  assert.equal(s.food, 6900);
  assert.equal(s.extras, 4000);
  assert.equal(s.profit, 10400);
  assert.equal(summary([r], costs).profit, -500);
  assert.equal(summary([r], costs, tomorrow).net, -10900);
  assert.equal(series([r], costs, now, Infinity, "Daily").length, 2);
  await assert.rejects(() =>
    updateOrder(db, { id: o.id, op: "refund" }, tomorrow, admin),
  );
});
test("gateway requires matching capture, order, INR, full amount and no refund", async () => {
  const db = await setup(),
    h = await reserve(db, basket(), now, cashier);
  const o = {
    ...(await place(db, checkout(h.id), now, cashier)),
    gateway: "order_123",
  };
  const p = {
    id: "pay_123",
    order_id: o.gateway,
    currency: "INR",
    status: "captured",
    captured: true,
    amount: 6900,
    amount_refunded: 0,
  };
  assert(matches(o, p));
  for (const override of [
    { amount: 2 },
    { order_id: "wrong" },
    { currency: "USD" },
    { status: "authorized" },
    { captured: false },
    { amount_refunded: 100 },
  ]) {
    assert(!matches(o, { ...p, ...override }));
  }
});

test("admin toggles online/offline orders and enforces channel-specific payment methods", async (t) => {
  const db = await setup();
  const prev = process.env;
  process.env = { ...prev, RAZORPAY_KEY_ID: "mock", RAZORPAY_KEY_SECRET: "" };
  t.after(() => {
    process.env = prev;
  });
  const enable = (me: Staff) =>
    manage(db, me, "enableRazorpay", {}, now, async () => "");
  await assert.rejects(enable(admin), /Configure Razorpay/);
  process.env.RAZORPAY_KEY_SECRET = "mock";
  await assert.rejects(enable(cashier), /Administrator/);
  await enable(admin);

  const cfg = (await catalog(db)).config;
  await assert.rejects(
    manage(
      db,
      admin,
      "settings",
      { ...cfg, online: false, cash: false, open: true },
      now,
      async () => "",
    ),
    /Enable Razorpay or Cash at stall/,
  );
  await assert.rejects(
    manage(
      db,
      admin,
      "settings",
      { ...cfg, offlineOpen: true, cash: false, upi: false },
      now,
      async () => "",
    ),
    /Enable Cash at stall or UPI QR/,
  );

  // Online orders accept Razorpay and Cash at stall; UPI is rejected.
  const first = await reserve(db, basket(), now);
  await assert.rejects(
    place(db, { ...onlineCheckout(first.id), method: "upi", reference: "UTR111222" }, now),
    /Online orders only accept Razorpay or Cash at stall/,
  );
  const guestCashHold = await reserve(db, basket(), now);
  const guestCash = await place(
    db,
    { ...onlineCheckout(guestCashHold.id), method: "cash" },
    now,
  );
  assert.equal(guestCash.method, "cash");
  assert.equal(guestCash.walkIn, false);
  assert.equal(guestCash.expiresAt, now + 1800000);
  await updateOrder(db, { id: guestCash.id, op: "cancel" }, now, admin);
  const guest = await place(db, onlineCheckout(first.id), now);

  // Offline orders accept ONLY Cash at stall or UPI; Razorpay is rejected.
  const hOffline = await reserve(db, basket(), now, cashier);
  await assert.rejects(
    place(db, { ...checkout(hOffline.id), method: "online" }, now, cashier),
    /Offline orders only accept Cash at stall or UPI/,
  );

  // Admin can disable online orders while keeping offline orders open.
  await manage(db, admin, "settings", { ...cfg, open: false, offlineOpen: true }, now, async () => "");
  await assert.rejects(reserve(db, basket(), now), /Online orders are paused/);
  await assert.rejects(
    reserve(db, { ...basket(), walkIn: true }, now),
    /Online orders are paused/,
  );
  await assert.rejects(reserve(db, basket(), now, chef), /Cashier/);
  await assert.rejects(
    reserve(db, basket(), now, { ...cashier, active: false }),
    /Cashier/,
  );
  await assert.rejects(
    reserve(db, { ...basket(), total: 1 }, now, cashier),
    /Prices changed/,
  );
  const hold = await reserve(db, basket(), now, cashier);
  const input = { ...checkout(hold.id), name: "", mobile: "", walkIn: true };
  await assert.rejects(
    place(db, { ...checkout(hold.id), walkIn: false }, now),
    /counter order/,
  );
  await assert.rejects(place(db, input, now), /Staff only/);
  await assert.rejects(place(db, input, now, chef), /Staff only/);
  const counter = await place(db, input, now, cashier);
  assert.equal(counter.name, "Walk-in");
  assert.equal(counter.walkIn, true);
  assert.equal(counter.orderId, undefined);
  const approve = (id: string) =>
    updateOrder(db, { id, op: "approve" }, now + 1, cashier);
  const [paid, retry] = await Promise.all([
    approve(counter.id),
    approve(counter.id),
  ]);
  assert.equal(paid.orderId, "LP-0001");
  assert.equal(retry.orderId, paid.orderId);
  assert.equal(guest.method, "online");
  assert.equal((await catalog(db)).config.open, false);

  // Admin can disable offline orders as well.
  await manage(db, admin, "settings", { ...cfg, open: false, offlineOpen: false }, now, async () => "");
  await assert.rejects(
    reserve(db, basket(), now, cashier),
    /Offline orders are paused/,
  );
});

test("staff can reconcile an online Razorpay payment idempotently, and callbacks verify signatures", async (t) => {
  const db = { ...(await setup()), demo: false };
  const prev = process.env;
  process.env = { ...prev, RAZORPAY_KEY_ID: "mock", RAZORPAY_KEY_SECRET: "mock" };
  t.after(() => {
    process.env = prev;
  });
  await manage(db, admin, "enableRazorpay", {}, now, async () => "");
  const h = await reserve(db, basket(), now);
  const o = await place(db, onlineCheckout(h.id), now);
  const req = { id: o.id, key: h.id };
  for (const actor of [undefined, chef, { ...cashier, active: false }]) {
    await assert.rejects(gateway(db, "reconcile", { id: o.id }, actor), /Cashier/);
  }
  await assert.rejects(gateway(db, "gateway", { id: o.id }), /Invalid order/);
  await assert.rejects(gateway(db, "verify", { id: o.id }), /Invalid order/);
  let createCalls = 0;
  t.mock.method(razorpayTransport, "createClient", () => ({
    orders: {
      create: async (args: { amount: number; currency: string; receipt: string }) => {
        createCalls++;
        assert.equal(args.amount, h.total);
        return { id: "order_mock", amount: args.amount, currency: args.currency };
      },
      fetchPayments: async (orderId: string) => {
        assert.equal(orderId, "order_mock");
        return {
          items: [
            {
              id: "pay_mock",
              order_id: "order_mock",
              currency: "INR",
              amount: h.total,
              status: "captured",
              captured: true,
              amount_refunded: 0,
            },
          ],
        };
      },
    },
    payments: { fetch: async () => ({}) },
  }) as never);
  const start = () => gateway(db, "gateway", req);
  assert.deepEqual(await start(), {
    key: "mock",
    order_id: "order_mock",
    amount: h.total,
    currency: "INR",
  });
  await start();
  assert.equal(createCalls, 1);
  await assert.rejects(
    gateway(db, "verify", {
      ...req,
      razorpay_payment_id: "pay_mock",
      razorpay_signature: "0".repeat(64),
    }),
    /Invalid payment signature/,
  );
  assert.equal((await db.list("order_ids")).length, 0);
  const reconcile = () => gateway(db, "reconcile", { id: o.id }, cashier);
  const paid = await reconcile();
  assert("orderId" in paid && paid.orderId === "LP-0001");
  assert.deepEqual(await reconcile(), paid);
  assert.equal((await db.list("order_ids")).length, 1);
});

test("online payment callbacks issue one ID only after verified capture", async (t) => {
  const db = { ...(await setup()), demo: false };
  const previous = process.env;
  process.env = {
    ...previous,
    RAZORPAY_KEY_ID: "mock",
    RAZORPAY_KEY_SECRET: "mock",
  };
  t.after(() => {
    process.env = previous;
  });
  const config = (await catalog(db)).config;
  await db.tx(async (tx) =>
    tx.put("settings/store", { ...config, online: true }),
  );
  const hold = await reserve(db, basket(), now);
  const o = await place(db, onlineCheckout(hold.id), now);
  assert.equal(o.orderId, undefined);
  await assert.rejects(
    updateOrder(db, { id: o.id, op: "approve" }, now, admin),
  );
  let captured = false;
  let fetchCalls = 0;
  t.mock.method(razorpayTransport, "createClient", () => ({
    orders: {
      create: async (args: { amount: number; currency: string }) => ({
        id: "order_mock",
        amount: args.amount,
        currency: args.currency,
      }),
    },
    payments: {
      fetch: async (paymentId: string) => {
        fetchCalls++;
        assert.equal(paymentId, "pay_mock");
        return {
          id: "pay_mock",
          order_id: "order_mock",
          currency: "INR",
          amount: hold.total,
          status: captured ? "captured" : "authorized",
          captured,
          amount_refunded: 0,
        };
      },
    },
  }) as never);
  const request = { id: o.id, key: hold.id };
  await gateway(db, "gateway", request);
  const callback = {
    ...request,
    razorpay_payment_id: "pay_mock",
    razorpay_signature: createHmac("sha256", "mock")
      .update("order_mock|pay_mock")
      .digest("hex"),
  };
  const verify = () => gateway(db, "verify", callback);
  await assert.rejects(verify(), /No matching captured/);
  assert.equal((await db.list("order_ids")).length, 0);
  captured = true;
  const [first, retry] = await Promise.all([verify(), verify()]);
  assert("orderId" in first);
  assert.equal(first.orderId, "LP-0001");
  assert.deepEqual(retry, first);
  const calls = fetchCalls;
  assert.deepEqual(await verify(), first);
  assert.equal(fetchCalls, calls);
  await assert.rejects(
    gateway(db, "verify", { ...callback, razorpay_signature: "0".repeat(64) }),
    /Invalid payment signature/,
  );
  assert.equal((await db.list("order_ids")).length, 1);
});

test("Razorpay strips accidental quotes in keys and surfaces actionable API errors", async (t) => {
  const db = { ...(await setup()), demo: false };
  const previous = process.env;
  process.env = {
    ...previous,
    RAZORPAY_KEY_ID: ' "rzp_live_mock" ',
    RAZORPAY_KEY_SECRET: "'secret_mock'",
  };
  t.after(() => {
    process.env = previous;
  });
  await manage(db, admin, "enableRazorpay", {}, now, async () => "");
  const hold = await reserve(db, basket(), now);
  const o = await place(db, onlineCheckout(hold.id), now);
  const log = t.mock.method(console, "error", () => {});
  let sdkError = {
    statusCode: 401,
    error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" },
  };
  t.mock.method(razorpayTransport, "createClient", () => ({
    orders: {
      create: async () => {
        throw sdkError;
      },
    },
  }) as never);
  await assert.rejects(
    gateway(db, "gateway", { id: o.id, key: hold.id }),
    /Razorpay authentication failed/,
  );
  sdkError = {
    statusCode: 400,
    error: {
      code: "BAD_REQUEST_ERROR",
      description: "Account is not activated yet",
    },
  };
  await assert.rejects(
    gateway(db, "gateway", { id: o.id, key: hold.id }),
    /Razorpay error: Account is not activated yet/,
  );
  assert.equal(log.mock.callCount(), 2);
});
