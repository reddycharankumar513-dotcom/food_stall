import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { memory } from "../server/store.js";
import { seedDemo } from "../server/demo.js";
import { migrateProductIds, syncMenu } from "../server/menu.js";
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
import { groupDishes, hasVegPair, itemLabel, type Item } from "../src/model.js";
import {
  clearPayuTokenCache,
  gateway,
  matches,
  type PayuCreateLinkInput,
  type PayuLinkResult,
  payuTransport,
} from "../server/payu.js";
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

  // Two items sharing category and name (one Veg, one Non-Veg) without curry flag pair together.
  const chilliBase = {
    description: "Tossed parotta",
    category: "Parottas",
    badge: "",
    image: "",
    discount: 0,
    stock: 10,
    enabled: true,
    addon: false,
    curry: false,
    position: 20,
  };
  await manage(db, admin, "saveItem", { ...chilliBase, name: "Chilli Parotta", price: 9000, veg: true }, now, async () => "");
  await assert.rejects(
    manage(db, admin, "saveItem", { ...chilliBase, name: "chilli parotta", price: 9500, veg: true }, now, async () => ""),
    /Veg variant for chilli parotta already exists/,
  );
  await manage(db, admin, "saveItem", { ...chilliBase, name: "chilli parotta", price: 11000, veg: false }, now, async () => "");
  const pairedCatalog = (await catalog(db)).items;
  const vegChilli = pairedCatalog.find((i) => i.name === "Chilli Parotta" && i.veg)!;
  const nvChilli = pairedCatalog.find((i) => i.name === "chilli parotta" && !i.veg)!;
  assert.equal(vegChilli.productId, "parottas-chilli-parotta");
  assert.equal(nvChilli.productId, "parottas-chilli-parotta");
  assert.equal(hasVegPair(pairedCatalog, vegChilli), true);
  assert.equal(itemLabel(vegChilli, true), "Chilli Parotta · Veg");
  assert.equal(itemLabel(nvChilli, true), "chilli parotta · Non-Veg");
  const pairHold = await reserve(
    db,
    { key: randomUUID(), items: [{ id: vegChilli.id, qty: 1 }, { id: nvChilli.id, qty: 1 }], total: 20000 },
    now,
    cashier,
  );
  assert.deepEqual(
    pairHold.lines.map((l) => l.name),
    ["Chilli Parotta · Veg", "chilli parotta · Non-Veg"],
  );
});

test("editing variant name, image, description, category or badge preserves productId grouping and Veg-first order", async () => {
  const db = await setup();
  const initial = (await catalog(db)).items;
  const bunVeg = initial.find((i) => i.id === "bun-veg")!;
  const bunNonVeg = initial.find((i) => i.id === "bun-nonveg")!;
  assert.equal(bunVeg.productId, "bun");
  assert.equal(bunNonVeg.productId, "bun");

  // Edit Veg position to be after Non-Veg and edit Non-Veg attributes (name, image, description, category, badge).
  await manage(
    db,
    admin,
    "saveItem",
    { ...bunVeg, position: 5 },
    now,
    async () => "",
  );
  await manage(
    db,
    admin,
    "saveItem",
    {
      ...bunNonVeg,
      name: "Bun Parotta Spicy Salna",
      image: "/food/killi.webp",
      description: "Custom non-veg description",
      category: "Combos",
      badge: "Chef Pick",
      position: 0,
    },
    now,
    async () => "",
  );
  const edited = (await catalog(db)).items.filter((i) => !i.addon);
  const groups = groupDishes(edited);
  const bunGroups = groups.filter((g) => g.all.some((i) => i.id === "bun-veg" || i.id === "bun-nonveg"));
  assert.equal(bunGroups.length, 1);
  assert.equal(bunGroups[0].all.length, 2);
  assert.equal(bunGroups[0].all[0].id, "bun-veg");
  assert.equal(bunGroups[0].all[1].id, "bun-nonveg");
  assert.equal(bunGroups[0].all[1].productId, "bun");
});

test("legacy menus without productId (including variant-suffixed UUID records) and reversed DB order merge safely", async () => {
  const db = memory();
  await seedDemo(db);
  // Replace menu_items with legacy records lacking productId (matching live production pattern).
  await db.tx(async (t) => {
    for (const item of await db.list<Item>("menu_items")) t.remove("menu_items/" + item.id);
    const common = {
      addon: false,
      badge: "",
      curry: true,
      discount: 0,
      enabled: true,
      stock: 25,
      category: "Parottas",
    };
    // Reverse DB position order: Non-Veg at position 0, Veg at position 1.
    t.put("menu_items/deeba733-e175-48c0-8f5a-7858e317b3bd", {
      ...common,
      id: "deeba733-e175-48c0-8f5a-7858e317b3bd",
      name: "Formal Parotta - Non Veg Curry",
      description: "Classic flaky parotta non-veg",
      image: "/api/stall?photo=1111111111111111111111111111111111111111111111111111111111111111",
      price: 8900,
      veg: false,
      position: 0,
    });
    t.put("menu_items/formal-veg", {
      ...common,
      id: "formal-veg",
      name: "Formal Parotta - Veg Curry",
      description: "Classic flaky parotta veg",
      image: "/food/formal.webp",
      price: 6900,
      veg: true,
      position: 1,
    });
    t.put("menu_items/nool-nonveg", {
      ...common,
      id: "nool-nonveg",
      name: "Nool Parotta-Non Veg",
      description: "String parotta",
      image: "/food/nool.webp",
      price: 10900,
      veg: false,
      position: 2,
    });
    t.put("menu_items/nool-veg", {
      ...common,
      id: "nool-veg",
      name: "Nool Parotta-Veg",
      description: "String parotta",
      image: "/food/nool.webp",
      price: 8900,
      veg: true,
      position: 3,
    });
    t.put("menu_items/gopi-veg", {
      ...common,
      id: "gopi-veg",
      name: "Gopi Parotta",
      description: "Gobi parotta",
      image: "/food/gopi.webp",
      price: 11900,
      veg: true,
      curry: false,
      position: 4,
    });
    t.put("menu_items/476fc67c-51b5-41b7-9099-90ca3499662d", {
      ...common,
      id: "476fc67c-51b5-41b7-9099-90ca3499662d",
      name: "Masala Rosted Kaju",
      description: "Roasted kaju",
      image: "/food/kaju.webp",
      price: 9900,
      veg: true,
      curry: false,
      position: 5,
    });
  });

  const beforeMigration = (await catalog(db)).items.filter((i) => !i.addon);
  // Simulate reversed array order directly into groupDishes as well.
  const groups = groupDishes([...beforeMigration].reverse());
  assert.equal(groups.length, 4);

  const formalGroup = groups.find((g) => g.item.productId === "formal")!;
  assert.equal(formalGroup.item.name, "Formal Parotta");
  assert.deepEqual(
    formalGroup.all.map((v) => ({ id: v.id, veg: v.veg, price: v.price })),
    [
      { id: "formal-veg", veg: true, price: 6900 },
      { id: "deeba733-e175-48c0-8f5a-7858e317b3bd", veg: false, price: 8900 },
    ],
  );

  const noolGroup = groups.find((g) => g.item.productId === "nool")!;
  assert.equal(noolGroup.item.name, "Nool Parotta");
  assert.equal(noolGroup.all[0].veg, true);
  assert.equal(noolGroup.all[1].veg, false);

  const gopiGroup = groups.find((g) => g.item.name === "Gopi Parotta")!;
  assert.equal(gopiGroup.all.length, 1);
  const kajuGroup = groups.find((g) => g.item.name === "Masala Rosted Kaju")!;
  assert.equal(kajuGroup.all.length, 1);

  // syncMenu from version 4 automatically backfills legacy UUID records cleanly to version 5.
  await db.tx(async (t) => t.put("settings/menu_version", { version: 4 }));
  await db.tx(syncMenu);
  assert.equal((await db.get<{ version: number }>("settings/menu_version"))?.version, 5);
  assert.deepEqual(await migrateProductIds(db), { updated: 0, conflicts: [] });
  const storedFormalNonVeg = await db.get<Item>("menu_items/deeba733-e175-48c0-8f5a-7858e317b3bd");
  assert.equal(storedFormalNonVeg?.productId, "formal");
  assert.equal(storedFormalNonVeg?.price, 8900);
  assert.equal(storedFormalNonVeg?.stock, 25);
  assert.equal(storedFormalNonVeg?.name, "Formal Parotta - Non Veg Curry");

  // Ambiguous duplicate same-veg record is detected and excluded from silent merging.
  await db.tx(async (t) => {
    t.put("menu_items/dup-1", { ...storedFormalNonVeg!, id: "dup-1", productId: undefined, name: "Mystery Dish", veg: true });
    t.put("menu_items/dup-2", { ...storedFormalNonVeg!, id: "dup-2", productId: undefined, name: "Mystery Dish - Veg", veg: true });
  });
  const dupCheck = await migrateProductIds(db);
  assert.equal(dupCheck.conflicts.length, 1);
  assert.deepEqual(dupCheck.conflicts[0].ids, ["dup-1", "dup-2"]);
  assert.equal((await db.get<Item>("menu_items/dup-1"))?.productId, undefined);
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
  assert.equal(a.id, "PAY0001");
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
  assert.equal(paid[0].orderId, "LP0001");
  assert.equal(new Set(paid.map((o) => o.orderId)).size, pending.length);
  for (const [i, o] of paid.entries()) {
    assert.match(o.orderId!, /^LP\d{4}$/);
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
  assert.equal(last.id, "PAY0013");
  assert.equal((await approve(last.id)).orderId, "LP0013");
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
test("gateway requires matching paid link, invoiceNumber, INR and full amount", async () => {
  const db = await setup(),
    h = await reserve(db, basket(), now, cashier);
  const o = {
    ...(await place(db, checkout(h.id), now, cashier)),
    gateway: "PAY0001",
  };
  const p: PayuLinkResult = {
    invoiceNumber: o.gateway,
    paymentLink: "https://pmny.in/PAY0001",
    currency: "INR",
    status: "paid",
    totalAmount: 69,
    totalAmountCollected: 69,
    transactions: [{ mihpayid: "mih_123", status: "success", amount: 69 }],
  };
  assert(matches(o, p));
  for (const override of [
    { totalAmountCollected: 50, status: "partiallyPaid", transactions: [] },
    { invoiceNumber: "wrong" },
    { currency: "USD" },
    { status: "active", totalAmountCollected: 0, transactions: [] },
    { status: "expired", totalAmountCollected: 0, transactions: [] },
    { totalAmount: 2, totalAmountCollected: 0, transactions: [] },
  ] satisfies Partial<PayuLinkResult>[]) {
    assert(!matches(o, { ...p, ...override }));
  }
});

test("admin toggles online/offline orders and enforces channel-specific payment methods", async (t) => {
  const db = await setup();
  const prev = process.env;
  process.env = {
    ...prev,
    PAYU_CLIENT_ID: "mock_client",
    PAYU_CLIENT_SECRET: "mock_secret",
    PAYU_MERCHANT_ID: "",
  };
  t.after(() => {
    process.env = prev;
  });
  const enable = (me: Staff) =>
    manage(db, me, "enablePayU", {}, now, async () => "");
  await assert.rejects(enable(admin), /Configure PayU/);
  process.env.PAYU_MERCHANT_ID = "mock_merchant";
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
    /Enable PayU or Cash at stall/,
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

  // Online orders accept PayU and Cash at stall; UPI is rejected.
  const first = await reserve(db, basket(), now);
  await assert.rejects(
    place(db, { ...onlineCheckout(first.id), method: "upi", reference: "UTR111222" }, now),
    /Online orders only accept PayU or Cash at stall/,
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

  // Offline orders accept ONLY Cash at stall or UPI; PayU is rejected.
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
  assert.equal(paid.orderId, "LP0001");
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

test("staff can reconcile an online PayU payment idempotently, and matches rejects partial payments", async (t) => {
  const db = { ...(await setup()), demo: false };
  const prev = process.env;
  process.env = {
    ...prev,
    PAYU_CLIENT_ID: "mock_client",
    PAYU_CLIENT_SECRET: "mock_secret",
    PAYU_MERCHANT_ID: "mock_merchant",
  };
  t.after(() => {
    process.env = prev;
    clearPayuTokenCache();
  });
  await manage(db, admin, "enablePayU", {}, now, async () => "");
  const h = await reserve(db, basket(), now);
  const o = await place(db, onlineCheckout(h.id), now);
  const req = { id: o.id, key: h.id };
  for (const actor of [undefined, chef, { ...cashier, active: false }]) {
    await assert.rejects(gateway(db, "reconcile", { id: o.id }, actor), /Cashier/);
  }
  await assert.rejects(gateway(db, "gateway", { id: o.id }), /Order not found/);
  await assert.rejects(gateway(db, "verify", { id: o.id }), /Order not found/);

  assert.equal(
    matches({ ...o, gateway: o.id }, {
      invoiceNumber: o.id,
      paymentLink: "https://pmny.in/test",
      totalAmount: 69,
      totalAmountCollected: 50,
      status: "partiallyPaid",
    }),
    false,
  );

  let createCalls = 0;
  let generatedInvoice = "";
  let linkStatus: "active" | "paid" = "active";
  t.mock.method(payuTransport, "createLink", async (args: PayuCreateLinkInput) => {
    createCalls++;
    assert.equal(args.subAmount, 69);
    assert.match(args.invoiceNumber, /^[A-Za-z0-9]+$/);
    assert.match(args.invoiceNumber, /^PAY0001/);
    generatedInvoice = args.invoiceNumber;
    assert.equal(args.currency, "INR");
    return {
      invoiceNumber: args.invoiceNumber,
      paymentLink: "https://pmny.in/mock_1",
      totalAmount: args.subAmount,
      totalAmountCollected: 0,
      status: "active",
    };
  });
  t.mock.method(payuTransport, "checkLinkPage", async () => true);
  t.mock.method(payuTransport, "getLink", async (invoiceNumber: string) => {
    assert.equal(invoiceNumber, generatedInvoice);
    return {
      invoiceNumber,
      paymentLink: "https://pmny.in/mock_1",
      currency: "INR",
      totalAmount: 69,
      totalAmountCollected: linkStatus === "paid" ? 69 : 0,
      status: linkStatus,
      transactions:
        linkStatus === "paid"
          ? [{ mihpayid: "mih_pay_1", status: "success", amount: 69 }]
          : [],
    };
  });

  const start = () =>
    gateway(db, "gateway", req, undefined, "https://stall.example.test");
  const started = await start();
  assert.deepEqual(started, {
    invoice_number: generatedInvoice,
    payment_url: "https://pmny.in/mock_1",
    amount: h.total,
    currency: "INR",
  });
  await start();
  assert.equal(createCalls, 1);

  const reconcile = () => gateway(db, "reconcile", { id: o.id }, cashier);
  assert.deepEqual(await reconcile(), { confirmed: false, status: "active" });
  assert.equal((await db.list("order_ids")).length, 0);

  linkStatus = "paid";
  const paid = await reconcile();
  assert.deepEqual(paid, {
    confirmed: true,
    orderId: "LP0001",
    reference: "mih_pay_1",
  });
  assert.deepEqual(await reconcile(), paid);
  assert.equal((await db.list("order_ids")).length, 1);
});

test("online payment verification issues one ID only after verified capture", async (t) => {
  const db = { ...(await setup()), demo: false };
  const previous = process.env;
  process.env = {
    ...previous,
    PAYU_CLIENT_ID: "mock_client",
    PAYU_CLIENT_SECRET: "mock_secret",
    PAYU_MERCHANT_ID: "mock_merchant",
  };
  t.after(() => {
    process.env = previous;
    clearPayuTokenCache();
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
  let mockInvoice = "";
  t.mock.method(payuTransport, "createLink", async (args: PayuCreateLinkInput) => {
    mockInvoice = args.invoiceNumber;
    assert.match(args.invoiceNumber, /^[A-Za-z0-9]+$/);
    return {
      invoiceNumber: args.invoiceNumber,
      paymentLink: "https://pmny.in/mock_2",
      totalAmount: args.subAmount,
      status: "active",
    };
  });
  t.mock.method(payuTransport, "checkLinkPage", async () => true);
  t.mock.method(payuTransport, "getLink", async (invoiceNumber: string) => {
    fetchCalls++;
    assert.equal(invoiceNumber, mockInvoice);
    return {
      invoiceNumber,
      paymentLink: "https://pmny.in/mock_2",
      currency: "INR",
      totalAmount: 69,
      totalAmountCollected: captured ? 69 : 0,
      status: captured ? "paid" : "active",
      transactions: captured
        ? [{ transactionId: "tx_pay_2", status: "success", amount: 69 }]
        : [],
    };
  });
  const request = { id: o.id, key: hold.id };
  await gateway(db, "gateway", request);
  const verify = () => gateway(db, "verify", request);
  await assert.rejects(verify(), /Payment not completed yet/);
  assert.equal((await db.list("order_ids")).length, 0);
  captured = true;
  const [first, retry] = await Promise.all([verify(), verify()]);
  assert("orderId" in first);
  assert.equal(first.orderId, "LP0001");
  assert.deepEqual(retry, first);
  const calls = fetchCalls;
  assert.deepEqual(await verify(), first);
  assert.equal(fetchCalls, calls);
  assert.equal((await db.list("order_ids")).length, 1);
});

test("PayU strips accidental quotes in credentials and surfaces actionable API errors", async (t) => {
  const db = { ...(await setup()), demo: false };
  const previous = process.env;
  process.env = {
    ...previous,
    PAYU_CLIENT_ID: ' "client_live_mock" ',
    PAYU_CLIENT_SECRET: "'secret_mock'",
    PAYU_MERCHANT_ID: " 123456 ",
  };
  t.after(() => {
    process.env = previous;
    clearPayuTokenCache();
  });
  await manage(db, admin, "enablePayU", {}, now, async () => "");
  const hold = await reserve(db, basket(), now);
  const o = await place(db, onlineCheckout(hold.id), now);
  const log = t.mock.method(console, "error", () => {});
  let sdkError = Object.assign(new Error("invalid_client"), { status: 401 });
  t.mock.method(payuTransport, "createLink", async () => {
    throw sdkError;
  });
  await assert.rejects(
    gateway(db, "gateway", { id: o.id, key: hold.id }),
    /PayU authentication failed/,
  );
  sdkError = Object.assign(new Error("Account is not activated yet"), {
    status: 400,
  });
  await assert.rejects(
    gateway(db, "gateway", { id: o.id, key: hold.id }),
    /PayU error: Account is not activated yet/,
  );
  let linkAvailable = false;
  t.mock.method(payuTransport, "createLink", async (args: PayuCreateLinkInput) => ({
    invoiceNumber: args.invoiceNumber,
    paymentLink: "https://payu.in/missing_link",
    totalAmount: args.subAmount,
    status: "active",
  }));
  t.mock.method(payuTransport, "checkLinkPage", async () => linkAvailable);
  await assert.rejects(
    gateway(db, "gateway", { id: o.id, key: hold.id }),
    /PayU returned an inactive payment link \(404\)/,
  );
  assert.equal(log.mock.callCount() >= 3, true);
});
