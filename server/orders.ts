import { randomUUID, randomInt } from "node:crypto";
import type {
  Campaign,
  Config,
  Hold,
  Item,
  Line,
  Order,
  Staff,
  Token,
  TokenSales,
} from "../src/model.js";
import {
  emptyCampaign,
  defaultTokenSales,
  foodLines,
  hasPaidTokens,
  tokenLineId,
  tokenLabel,
  tokenPrice,
  inTokenRange,
  menuCategory,
  receiptNumber,
  itemLabel,
  unit,
} from "../src/model.js";
import type { Tx, Db, Read } from "./store.js";
import { gatewayEnabled } from "./paymentConfig.js";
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
export const campaignPath = "lucky_dip_campaigns/current";
export const salesPath = "settings/token_sales";
export const readTokenSales = async (t: Read) =>
  (await t.get<TokenSales>(salesPath)) ?? defaultTokenSales;
export async function readCampaign(t: Read) {
  const c = await t.get<Campaign>(campaignPath);
  if (!c || c.start != null) return c;
  // Preserve any numbers already issued by an older, one-based campaign.
  const issued = await t.list<Token>(
    "lucky_dip_tokens",
    ["campaign", "==", c.id],
    1,
  );
  return issued.length || c.winner
    ? { ...c, start: 1 }
    : { ...c, start: emptyCampaign.start, count: emptyCampaign.count };
}
export const tokenPath = (id: string, n: number) =>
  "lucky_dip_tokens/" + id + "_" + n;
type Ticket = Token & { campaign: string; owner: string };
type SaleToken = Token & { owner: string };
const salePath = (n: number) => "numbered_tokens/" + n;
const numberPath = (o: Hold | Order, n: number) =>
  hasPaidTokens(o) ? salePath(n) : tokenPath(o.campaign, n);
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
function record(t: Tx, o: Order, actor: string, event: string) {
  const id = randomUUID();
  t.put("orders/" + o.id, o);
  t.put("payments/" + o.id, {
    order: o.id,
    ...(o.orderId && { orderId: o.orderId }),
    method: o.method,
    amount: o.total,
    status: o.payment,
    reference: o.reference,
    paidAt: o.paidAt,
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
    const id = prefix + "-" + String(++n).padStart(4, "0");
    if (await t.get("orders/" + id)) continue;
    if (prefix === "LP" && (await t.get("order_ids/" + id))) continue;
    t.put(path, { n });
    return id;
  }
  throw new Problem("Receipt counter exhausted.", 503);
}
export async function checkoutId(db: Read, reference: string) {
  if (!reference.startsWith("LP-")) return reference;
  const link = await db.get<{ order: string }>("order_ids/" + reference);
  return link?.order ?? reference;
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
  const items = b.items ?? [];
  const kind = b.kind === "food" ? undefined : b.kind;
  return db.tx(async (t) => {
    const prior = await t.get<Booking>("holds/" + b.key);
    check(
      !(await t.get("receipts/" + b.key)),
      "This checkout was already submitted.",
    );
    if (prior) {
      const food = foodLines(prior);
      check(
        !!prior.walkIn === walkIn &&
          prior.kind === kind &&
          prior.campaign === (b.campaign ?? "") &&
          food.length === items.length &&
          items.every((i, k) => i.id === food[k].id && i.qty === food[k].qty) &&
          prior.total === b.total &&
          prior.tokens.join() === b.tokens.join(),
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
    const lines: Line[] = await Promise.all(
      items.map(async ({ id, qty }) => {
        check(id !== tokenLineId, "Choose tokens using the token selector.");
        const item =
          (await t.get<Item>(itemPath(id, false))) ??
          (await t.get<Item>(itemPath(id, true)));
        check(
          item?.enabled && menuCategory(item.category),
          "An item is no longer available.",
        );
        check(
          item.stock >= qty,
          item.stock
            ? "Please reduce the quantity of " + itemLabel(item) + "."
            : itemLabel(item) + " is sold out.",
        );
        setItem(t, { ...item, stock: item.stock - qty });
        return {
          id,
          qty,
          name: itemLabel(item),
          price: unit(item),
          addon: item.addon,
        };
      }),
    );
    check(
      kind === "tokens" || lines.some((l) => !l.addon),
      "Add a menu item first.",
    );
    if (kind === "mixed" || kind === "tokens") {
      const sales = await readTokenSales(t);
      check(sales.active, "Lucky Dip Token sales are paused.");
      const qty = b.tokens.length;
      check(
        qty <= sales.limit && new Set(b.tokens).size === qty,
        "Check the selected Lucky Dip Token numbers.",
      );
      for (const number of b.tokens) {
        const path = salePath(number);
        check(
          inTokenRange(sales, number) && !(await t.get(path)),
          "Lucky Dip Token " + number + " is unavailable. Choose another.",
        );
        t.put(path, { number, owner: b.key, expires, state: "Reserved" });
      }
      lines.push({
        id: tokenLineId,
        name: tokenLabel(qty),
        qty,
        price: tokenPrice,
        addon: false,
      });
    }
    const total = lines.reduce((sum, i) => sum + i.price * i.qty, 0);
    check(total === b.total, "Prices changed. Please review your cart.");
    if (!kind && b.tokens.length) {
      const c = await readCampaign(t);
      check(
        c?.active &&
          c.id === b.campaign &&
          !c.winner &&
          (!c.drawAt || c.drawAt > now),
        "The Lucky Dip is closed.",
      );
      check(
        b.tokens.length <= c.limit &&
          total >= c.minimum &&
          new Set(b.tokens).size === b.tokens.length,
        "Check your token eligibility.",
      );
      for (const number of b.tokens) {
        const path = tokenPath(c.id, number);
        check(
          inTokenRange(c, number) && !(await t.get(path)),
          "Token " + number + " is unavailable. Choose another.",
        );
        t.put(path, {
          campaign: c.id,
          owner: b.key,
          number,
          state: "Reserved",
          expires,
        });
      }
    }
    const hold: Booking = {
      ...(walkIn && { walkIn }),
      ...(kind && { kind }),
      lines,
      tokens: b.tokens,
      campaign: b.campaign ?? "",
      id: b.key,
      total,
      expires,
    };
    t.put("holds/" + b.key, hold);
    signal(t);
    if (hasPaidTokens(hold)) signal(t, "staff");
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
        await restock(t, foodLines(order));
        order.stage = "Cancelled";
        order.payment = "Failed";
      }
      order.tokensExpired = !!order.tokens.length;
      order.updated = now;
      record(t, order, "system", "Reservation expired");
    } else await restock(t, foodLines(hold));
    for (const n of hold.tokens) {
      const path = numberPath(hold, n);
      const ticket = await t.get<SaleToken>(path);
      if (ticket?.owner === key && ticket.state === "Reserved") t.remove(path);
    }
    t.remove("holds/" + key);
    if (hasPaidTokens(hold)) signal(t, "staff");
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
        b.method === "online" && s.online && gatewayEnabled(db),
        "Online orders only accept Razorpay.",
      );
    }
    const tokensOnly = h.kind === "tokens";
    check(tokensOnly || !s.pickupRequired || b.pickup, "Choose a pickup time.");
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
    // A submitted transfer must be reconciled before its numbers can be resold.
    const expires = hasPaidTokens(h) && b.method !== "cash" ? 0 : now + 1800000;
    const o: Order = {
      ...(h.kind && { kind: h.kind }),
      id,
      name: b.name,
      mobile: b.mobile,
      pickup: tokensOnly ? "" : b.pickup,
      instructions: tokensOnly ? "" : b.instructions,
      total: h.total,
      lines: h.lines,
      tokens: h.tokens,
      campaign: h.campaign,
      method: b.method,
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
      tokenExpiry: expires,
      tokensExpired: false,
    };
    for (const number of h.tokens) {
      const path = numberPath(h, number);
      const ticket = await t.get<SaleToken>(path);
      check(
        ticket?.owner === b.key && ticket.state === "Reserved",
        "Token hold expired.",
      );
      t.put(path, { ...ticket, order: id, expires });
    }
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
  verifiedGateway?: { gateway: string; reference: string },
) {
  const { id: reference, op, code } = v.change.parse(input);
  const kitchen = ["start", "ready", "complete", "collect"].includes(op);
  check(
    actor.active && (actor.role !== "kitchen" || kitchen),
    "Access denied.",
    403,
  );
  return db.tx(async (t) => {
    const id = await checkoutId(t, reference);
    const order = await t.get<Order>("orders/" + id);
    check(order, "Order not found.", 404);
    const o = { ...order, updated: now };
    const tokensOnly = o.kind === "tokens";
    check(
      !tokensOnly || actor.role !== "kitchen",
      "Cashier access required.",
      403,
    );
    const key = (await t.get<{ key: string }>("keys/" + id))?.key;
    check(key, "This receipt needs review before updating it.", 409);
    if (verifiedGateway) {
      check(
        o.method === "online" && o.gateway === verifiedGateway.gateway,
        "Gateway mismatch.",
      );
      if (o.payment === "Paid" && o.reference === verifiedGateway.reference)
        return order;
      o.reference = verifiedGateway.reference;
    }
    if (op === "approve") {
      if (o.payment === "Paid" && o.method !== "online") return order;
      check(
        o.stage === "Pending payment" &&
          (o.method !== "online" || verifiedGateway),
        "Cannot verify this payment.",
      );
      check(o.method !== "cash" || o.tokenExpiry > now, "Cash order expired.");
      if (id.startsWith("PAY-")) {
        o.orderId = await nextNumber(t, "LP");
        t.put("order_ids/" + o.orderId, { order: id });
      } else {
        o.orderId = id;
      }
      o.collection ||= String(randomInt(10000000, 100000000));
      o.payment = "Paid";
      o.stage = tokensOnly ? "Ready for pickup" : "Confirmed";
      o.paidAt = now;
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
        await restock(t, foodLines(o));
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
      if (to === "Completed")
        check(
          o.collection && code === o.collection,
          "Invalid collection code.",
          403,
        );
      o.stage = to;
    }
    if (!kitchen && hasPaidTokens(o)) {
      for (const n of o.tokens) {
        const path = salePath(n);
        const ticket = await t.get<SaleToken>(path);
        check(
          ticket?.owner === key && ticket.order === receiptNumber(order),
          "Token reservation does not match this order.",
        );
        if (op === "approve") {
          check(ticket.state === "Reserved", "Token already allocated.");
          t.put(path, {
            ...ticket,
            order: receiptNumber(o),
            state: "Allocated",
            expires: 0,
          });
        } else if (order.stage !== "Completed") t.remove(path);
      }
      t.remove("holds/" + key);
      signal(t);
    } else if (!kitchen) {
      const campaign = await t.get<Campaign>(campaignPath);
      for (const n of o.tokens) {
        const path = tokenPath(o.campaign, n);
        const ticket = await t.get<Ticket>(path);
        if (
          op === "approve" &&
          (!ticket ||
            ticket.owner !== key ||
            o.tokenExpiry <= now ||
            campaign?.id !== o.campaign ||
            campaign.winner)
        ) {
          o.tokensExpired = true;
        }
        if (ticket?.owner !== key) continue;
        if (op === "approve" && !o.tokensExpired)
          t.put(path, {
            ...ticket,
            order: receiptNumber(o),
            state: "Allocated",
            expires: 0,
          });
        else if (!(campaign?.winner && campaign.id === o.campaign))
          t.remove(path);
      }
      t.remove("holds/" + key);
      signal(t);
    }
    record(t, o, actor.email, op);
    return o;
  });
}
