import { randomUUID } from "node:crypto";
import type {
  Config,
  Hold,
  Item,
  Line,
  Order,
  Staff,
} from "../src/model.js";
import {
  menuCategory,
  receiptNumber,
  hasVegPair,
  itemLabel,
  unit,
} from "../src/model.js";
import type { Tx, Db, Read } from "./store.js";
import { gatewayEnabled, razorpayConfig } from "./paymentConfig.js";
import { resolveProductId } from "./menu.js";
import {
  ensureOrderCollectionCode,
  issueCollectionCodeTx,
  recordFailedCollectionAttempt,
  verifyCollectionHash,
  type CollectionRecord,
} from "./collection.js";
import { sendCollectionCodeNotification } from "./notifications.js";
import * as v from "./validation.js";

export class Problem extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export function check(
  value: unknown,
  message: string,
  status = 409,
): asserts value {
  if (!value) throw new Problem(message, status);
}
export const itemPath = (id: string, addon: boolean) =>
  (addon ? "addons/" : "menu_items/") + id;
type Booking = Hold & { order?: string; walkIn?: boolean };
function canSell(actor?: Staff) {
  return actor?.active && (actor.role === "admin" || actor.role === "cashier");
}
export const readConfig = async (t: Read) => {
  const s = await t.get<Config>("settings/store");
  check(s, "Stall setup is incomplete.", 503);
  return { ...s, offlineOpen: s.offlineOpen ?? true };
};
export function signal(t: Tx, topic = "store") {
  t.put("signals/" + topic, { revision: randomUUID() });
}
export function audit(
  t: Tx,
  actor: string,
  action: string,
  detail: string,
  created: number,
) {
  const id = randomUUID();
  t.put("audit_logs/" + id, { actor, action, detail, id, created });
  signal(t, "staff");
}
export function setItem(t: Tx, item: Item) {
  t.put(itemPath(item.id, item.addon), item);
  t.put("inventory/" + item.id, { id: item.id, stock: item.stock });
}
export function record(t: Tx, o: Order, actor: string, event: string) {
  const id = randomUUID();
  t.put("orders/" + o.id, o);
  t.put("payments/" + o.id, {
    order: o.id,
    ...(o.orderId && { orderId: o.orderId }),
    ...(o.mode && { mode: o.mode }),
    ...(o.isTest !== undefined && { isTest: o.isTest }),
    ...(o.razorpayOrderId && { razorpayOrderId: o.razorpayOrderId }),
    ...(o.razorpayPaymentId && { razorpayPaymentId: o.razorpayPaymentId }),
    customerId: o.mobile || o.id,
    customerName: o.name,
    method: o.method,
    paymentMethod: o.paymentMethod || o.method,
    amount: o.total,
    currency: "INR",
    status: o.payment,
    verified: o.payment === "Paid" || o.payment === "Refunded",
    reference: o.reference,
    receipt: o.orderId ?? o.id,
    fee: o.fee ?? 0,
    tax: o.tax ?? 0,
    netAmount: Math.max(0, o.total - (o.fee ?? 0) - (o.tax ?? 0)),
    refundAmount: o.refundAmount ?? (o.payment === "Refunded" ? o.total : 0),
    refundStatus: o.payment === "Refunded" ? "processed" : undefined,
    ...(o.settlementId && { settlementId: o.settlementId }),
    ...(o.settlementStatus && { settlementStatus: o.settlementStatus }),
    paidAt: o.paidAt,
    refundedAt: o.refundedAt,
    created: o.created,
    updated: o.updated,
  });
  t.put("order_events/" + id, {
    id,
    order: o.id,
    actor,
    event,
    stage: o.stage,
    payment: o.payment,
    created: o.updated,
  });
  audit(t, actor, event, receiptNumber(o), o.updated);
  signal(t, "receipt_" + o.id);
}

// Both counters and the records they identify are written in the same transaction.
// Keep the original LP sequence for existing receipts, including unpaid ones.
async function nextNumber(t: Tx, prefix: "PAY" | "LP") {
  const path = prefix === "LP" ? "settings/sequence" : "settings/checkouts";
  const counter = await t.get<{ n: number }>(path);
  let n = counter?.n ?? 0;
  check(Number.isSafeInteger(n) && n >= 0, "Invalid receipt counter.", 503);
  while (n < Number.MAX_SAFE_INTEGER) {
    const seq = String(++n).padStart(4, "0");
    const id = prefix + seq;
    const legacy = prefix + "-" + seq;
    if ((await t.get("orders/" + id)) || (await t.get("orders/" + legacy)))
      continue;
    if (
      prefix === "LP" &&
      ((await t.get("order_ids/" + id)) ||
        (await t.get("order_ids/" + legacy)))
    )
      continue;
    t.put(path, { n });
    return id;
  }
  throw new Problem("Receipt counter exhausted.", 503);
}
export async function checkoutId(db: Read, reference: string) {
  const legacy = reference.replace(/^(LP|PAY)(\d+)$/, "$1-$2");
  if (reference.startsWith("LP")) {
    const link =
      (await db.get<{ order: string }>("order_ids/" + reference)) ??
      (legacy !== reference
        ? await db.get<{ order: string }>("order_ids/" + legacy)
        : undefined);
    if (link?.order) return link.order;
  }
  if (await db.get("orders/" + reference)) return reference;
  if (legacy !== reference && (await db.get("orders/" + legacy)))
    return legacy;
  return reference;
}
async function restock(t: Tx, lines: Line[]) {
  await Promise.all(
    lines.map(async (line) => {
      const i = await t.get<Item>(itemPath(line.id, line.addon));
      if (i) setItem(t, { ...i, stock: i.stock + line.qty });
    }),
  );
}
export async function reserve(
  db: Db,
  input: unknown,
  now: number,
  actor?: Staff,
) {
  const walkIn = !!actor;
  check(!walkIn || canSell(actor), "Cashier access required.", 403);
  const b = v.reserve.parse(input);
  const items = b.items;
  return db.tx(async (t) => {
    const prior = await t.get<Booking>("holds/" + b.key);
    check(
      !(await t.get("receipts/" + b.key)),
      "This checkout was already submitted.",
    );
    if (prior) {
      check(
        !!prior.walkIn === walkIn &&
          prior.lines.length === items.length &&
          items.every(
            (i, k) => i.id === prior.lines[k].id && i.qty === prior.lines[k].qty,
          ) &&
          prior.total === b.total,
        "Checkout details changed. Please start again.",
      );
      check(
        !prior.order && prior.expires > now,
        "This checkout has ended. Reopen your cart.",
      );
      return prior;
    }
    const s = await readConfig(t);
    check(
      walkIn ? s.offlineOpen : s.open,
      walkIn ? "Offline orders are paused." : "Online orders are paused.",
    );
    const expires = now + 600000;
    check(
      new Set(items.map((i) => i.id)).size === items.length,
      "Duplicate item",
    );
    check(
      items.reduce((sum, i) => sum + i.qty, 0) <= s.maxQty,
      "Order limit is " + s.maxQty + " items.",
    );
    let menuItemsCache: Item[] | undefined;
    const lines: Line[] = await Promise.all(
      items.map(async ({ id, qty }) => {
        const item =
          (await t.get<Item>(itemPath(id, false))) ??
          (await t.get<Item>(itemPath(id, true)));
        check(
          item?.enabled && menuCategory(item.category),
          "An item is no longer available.",
        );
        if (!item.addon && !item.curry && !menuItemsCache) {
          menuItemsCache = (await db.list<Item>("menu_items")).map((m) => ({
            ...m,
            productId: resolveProductId(m),
          }));
        }
        const label = itemLabel(
          item,
          menuItemsCache ? hasVegPair(menuItemsCache, item) : false,
        );
        check(
          item.stock >= qty,
          item.stock
            ? "Please reduce the quantity of " + label + "."
            : label + " is sold out.",
        );
        setItem(t, { ...item, stock: item.stock - qty });
        return {
          id,
          qty,
          name: label,
          price: unit(item),
          addon: item.addon,
        };
      }),
    );
    check(
      lines.some((l) => !l.addon),
      "Add a menu item first.",
    );
    const total = lines.reduce((sum, i) => sum + i.price * i.qty, 0);
    check(total === b.total, "Prices changed. Please review your cart.");
    const hold: Booking = {
      ...(walkIn && { walkIn }),
      lines,
      id: b.key,
      total,
      expires,
    };
    t.put("holds/" + b.key, hold);
    signal(t);
    return hold;
  });
}
export async function release(db: Db, key: string, now: number, force = false) {
  return db.tx(async (t) => {
    const hold = await t.get<Booking>("holds/" + key);
    if (!hold || (!force && hold.expires > now) || (force && hold.order))
      return;
    if (hold.order) {
      const order = await t.get<Order>("orders/" + hold.order);
      if (!order || order.payment === "Paid" || order.payment === "Refunded")
        return;
      if (order.method === "cash") {
        await restock(t, order.lines);
        order.stage = "Cancelled";
        order.payment = "Failed";
      }
      order.updated = now;
      record(t, order, "system", "Reservation expired");
    } else await restock(t, hold.lines);
    t.remove("holds/" + key);
    signal(t);
  });
}
export async function expire(db: Db, now: number) {
  const due = await db.list<Booking>("holds", ["expires", "<=", now], 30);
  for (const h of due) await release(db, h.id, now);
}
export async function place(
  db: Db,
  input: unknown,
  now: number,
  actor?: Staff,
) {
  const b = v.place.parse(input);
  check(!b.walkIn || canSell(actor), "Staff only.", 403);
  return db.tx(async (t) => {
    const prior = await t.get<{ order: string }>("receipts/" + b.key);
    if (prior) {
      const existing = await t.get<Order>("orders/" + prior.order);
      check(
        existing,
        "Unable to load this receipt. Please ask staff for help.",
        503,
      );
      return existing;
    }
    const [s, h] = await Promise.all([
      readConfig(t),
      t.get<Booking>("holds/" + b.key),
    ]);
    check(
      h && !h.order && h.expires > now,
      "Checkout expired. Please review your cart.",
    );
    check(!h.walkIn || b.walkIn, "This is a counter order.", 403);
    check(
      b.walkIn ? s.offlineOpen : s.open,
      b.walkIn ? "Offline orders are paused." : "Online orders are paused.",
    );
    if (b.walkIn) {
      check(
        (b.method === "cash" || b.method === "upi") && s[b.method],
        "Offline orders only accept Cash at stall or UPI.",
      );
    } else {
      check(
        (b.method === "online" && s.online && gatewayEnabled(db)) ||
          (b.method === "cash" && s.cash),
        "Online orders only accept Razorpay or Cash at stall.",
      );
    }
    check(!s.pickupRequired || b.pickup, "Choose a pickup time.");
    const id = await nextNumber(t, "PAY");
    const upi = b.method === "upi";
    if (upi) {
      check(
        /^[a-zA-Z0-9]{6,35}$/.test(b.reference),
        "Enter the transaction reference from your UPI app.",
      );
      const ref = "upi_references/" + b.reference.toUpperCase();
      check(!(await t.get(ref)), "That reference has already been submitted.");
      t.put(ref, { order: id });
      if (b.proof) t.put("proofs/" + id, { image: b.proof });
    }
    const expires = b.method === "cash" ? now + 1800000 : 0;
    const rzpCfg = b.method === "online" ? razorpayConfig() : undefined;
    const isTestOrder =
      b.method === "online" && rzpCfg?.mode === "test" ? true : undefined;
    const o: Order = {
      id,
      name: b.name,
      mobile: b.mobile,
      pickup: b.pickup,
      instructions: b.instructions,
      total: h.total,
      lines: h.lines,
      method: b.method,
      ...(b.method === "online" &&
        rzpCfg &&
        (rzpCfg.mode === "test" || rzpCfg.mode === "live") && {
          mode: rzpCfg.mode,
        }),
      ...(isTestOrder && { isTest: true }),
      proof: upi && !!b.proof,
      reference: upi ? b.reference : "",
      stage: "Pending payment",
      payment: upi ? "Under verification" : "Pending",
      created: now,
      updated: now,
      paidAt: 0,
      refundedAt: 0,
      collection: "",
      walkIn: b.walkIn,
      expiresAt: expires,
    };
    if (expires) t.put("holds/" + b.key, { ...h, order: id, expires });
    else t.remove("holds/" + b.key);
    t.put("receipts/" + b.key, { order: id });
    t.put("keys/" + id, { key: b.key });
    h.lines.forEach((line) =>
      t.put("order_items/" + id + "_" + line.id, { ...line, order: id }),
    );
    record(t, o, b.walkIn ? actor!.email : "guest", "Order placed");
    return o;
  });
}
export async function updateOrder(
  db: Db,
  input: unknown,
  now: number,
  actor: Staff,
  verifiedGateway?: {
    gateway: string;
    reference: string;
    razorpayOrderId?: string;
    razorpayPaymentId?: string;
    paymentMethod?: string;
    fee?: number;
    tax?: number;
    settlementId?: string;
    settlementStatus?: string;
  },
) {
  const { id: reference, op, code } = v.change.parse(input);
  const kitchen = ["start", "ready", "complete", "collect"].includes(op);
  check(
    actor.active && (actor.role !== "kitchen" || kitchen),
    "Access denied.",
    403,
  );
  const result = await db.tx(async (t) => {
    const id = await checkoutId(t, reference);
    const order = await t.get<Order>("orders/" + id);
    check(order, "Order not found.", 404);
    const o = { ...order, updated: now };
    const key = (await t.get<{ key: string }>("keys/" + id))?.key;
    check(key, "This receipt needs review before updating it.", 409);
    if (verifiedGateway) {
      check(
        o.method === "online" && o.gateway === verifiedGateway.gateway,
        "Gateway mismatch.",
      );
      if (o.payment === "Paid" && o.reference === verifiedGateway.reference)
        return { kind: "ok" as const, order, notify: false };
      o.reference = verifiedGateway.reference;
      if (verifiedGateway.razorpayOrderId)
        o.razorpayOrderId = verifiedGateway.razorpayOrderId;
      if (verifiedGateway.razorpayPaymentId)
        o.razorpayPaymentId = verifiedGateway.razorpayPaymentId;
      if (verifiedGateway.paymentMethod)
        o.paymentMethod = verifiedGateway.paymentMethod;
      if (typeof verifiedGateway.fee === "number") o.fee = verifiedGateway.fee;
      if (typeof verifiedGateway.tax === "number") o.tax = verifiedGateway.tax;
      if (verifiedGateway.settlementId)
        o.settlementId = verifiedGateway.settlementId;
      if (verifiedGateway.settlementStatus)
        o.settlementStatus = verifiedGateway.settlementStatus;
    }
    let notify = false;
    if (op === "approve") {
      if (o.payment === "Paid" && o.method !== "online")
        return { kind: "ok" as const, order, notify: false };
      check(
        o.stage === "Pending payment" &&
          (o.method !== "online" || verifiedGateway),
        "Cannot verify this payment.",
      );
      check(o.method !== "cash" || o.expiresAt > now, "Cash order expired.");
      if (id.startsWith("PAY")) {
        o.orderId = await nextNumber(t, "LP");
        t.put("order_ids/" + o.orderId, { order: id });
      } else {
        o.orderId = id;
      }
      o.payment = "Paid";
      o.stage = "Confirmed";
      o.paidAt = now;
      await issueCollectionCodeTx(t, o, now, actor, false);
      notify = true;
    } else if (op === "reject" || op === "cancel" || op === "refund") {
      if (op === "refund") {
        check(
          actor.role === "admin" && o.payment === "Paid",
          "Only an administrator can record a paid refund.",
        );
        o.payment = "Refunded";
        o.refundedAt = now;
        t.put("refunds/" + id, {
          order: id,
          amount: o.total,
          created: now,
          actor: actor.email,
        });
      } else {
        check(
          o.stage === "Pending payment",
          "Only unpaid orders can be cancelled. Record a refund for paid orders.",
        );
        o.payment = "Failed";
      }
      if (o.stage === "Pending payment" || o.stage === "Confirmed")
        await restock(t, o.lines);
      if (o.stage !== "Completed") o.stage = "Cancelled";
    } else {
      const next = {
        start: ["Confirmed", "Preparing"],
        ready: ["Preparing", "Ready for pickup"],
        complete: ["Ready for pickup", "Completed"],
        collect: ["Ready for pickup", "Completed"],
      } as const;
      const [from, to] = next[op];
      check(
        o.stage === from && o.payment === "Paid",
        "Order must be " + from.toLowerCase() + " and paid.",
      );
      if (to === "Completed") {
        if (!/^[0-9]{8}$/.test(o.collection || "") && !(await t.get<CollectionRecord>("collection_codes/" + id))) {
          throw new Problem("Collection code has not been issued for this order.", 409);
        }
        await issueCollectionCodeTx(t, o, now, actor, false);
        const rec = await t.get<CollectionRecord>("collection_codes/" + id);
        check(rec, "Collection verification record missing.", 409);
        check(
          !rec.lockedUntil || rec.lockedUntil <= now,
          "Too many invalid collection attempts. Wait 5 minutes or regenerate the code.",
          429,
        );
        check(!rec.usedAt, "Collection code has already been used.", 409);
        const supplied = (code || "").trim();
        if (!verifyCollectionHash(rec, supplied)) {
          return { kind: "bad_code" as const, orderId: id };
        }
        t.put("collection_codes/" + id, {
          ...rec,
          usedAt: now,
          completedBy: actor.id,
          completedByEmail: actor.email,
          failedAttempts: 0,
          lockedUntil: 0,
        });
        o.collection = "";
        o.collectionUsedAt = now;
        o.completedAt = now;
        o.completedBy = actor.id;
        o.completedByEmail = actor.email;
      } else {
        await issueCollectionCodeTx(t, o, now, actor, false);
      }
      o.stage = to;
    }
    if (!kitchen) {
      t.remove("holds/" + key);
      signal(t);
    }
    record(t, o, actor.email, op);
    return { kind: "ok" as const, order: o, notify };
  });

  if (result.kind === "bad_code") {
    const attempt = await recordFailedCollectionAttempt(db, result.orderId, now, actor);
    throw new Problem(
      attempt.locked
        ? "Too many invalid collection attempts. Wait 5 minutes or regenerate the code."
        : "Invalid collection code.",
      attempt.locked ? 429 : 403,
    );
  }
  if (result.notify) {
    void sendCollectionCodeNotification(db, result.order, now).catch(() => undefined);
  }
  return result.order;
}

export async function regenerateCollectionCode(
  db: Db,
  input: unknown,
  now: number,
  actor: Staff,
) {
  check(
    actor.active && (actor.role === "admin" || actor.role === "cashier"),
    "Cashier or administrator access required.",
    403,
  );
  const { id: reference } = v.getId.parse(input);
  const order = await db.tx(async (t) => {
    const id = await checkoutId(t, reference);
    const current = await t.get<Order>("orders/" + id);
    check(current, "Order not found.", 404);
    check(current.payment === "Paid", "Order must be paid to regenerate a collection code.", 409);
    check(
      current.stage !== "Completed" && current.stage !== "Cancelled",
      "Completed or cancelled orders cannot regenerate a collection code.",
      409,
    );
    const updated: Order = { ...current, updated: now };
    await issueCollectionCodeTx(t, updated, now, actor, true);
    record(t, updated, actor.email, "Collection code regenerated");
    return updated;
  });
  void sendCollectionCodeNotification(db, order, now).catch(() => undefined);
  return { ok: true, id: order.id, orderId: order.orderId, collection: order.collection };
}

export async function backfillCollectionCodes(
  db: Db,
  now: number,
  actor: Staff,
) {
  check(actor.active && actor.role === "admin", "Administrator access required.", 403);
  const orders = await db.list<Order>("orders");
  const eligible = orders.filter(
    (o) =>
      o.payment === "Paid" &&
      o.stage !== "Completed" &&
      o.stage !== "Cancelled",
  );
  let updatedCount = 0;
  for (const o of eligible) {
    const hadCode = /^[0-9]{8}$/.test(o.collection || "");
    await ensureOrderCollectionCode(db, o, now);
    if (!hadCode) updatedCount++;
  }
  return { checked: eligible.length, updatedCount };
}
