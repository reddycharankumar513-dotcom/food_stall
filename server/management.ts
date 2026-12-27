import { createHash, randomUUID } from "node:crypto";
import { shareSummary, entryLabels } from "../src/partnerLedger.js";
import { baseDishName, menuCategory, itemLabel, productKey } from "../src/model.js";
import type {
  Catalog,
  Entry,
  Expense,
  Item,
  Order,
  Partner,
  PartnerEntry,
  Staff,
} from "../src/model.js";
import {
  audit,
  check,
  itemPath,
  readConfig,
  setItem,
  signal,
} from "./orders.js";
import type { Db, Tx } from "./store.js";
import * as v from "./validation.js";
import { defaultItemDescription, resolveProductId } from "./menu.js";
import { gatewayEnabled, razorpayConfig } from "./paymentConfig.js";
import { probeGatewayDiagnostic, type RazorpayTransport } from "./razorpay.js";
import { ensureOrderCollectionCode } from "./collection.js";
import { ownerId } from "./owner.js";

// Keep catalog snapshots small. Payment screenshots never use this public path.
function photo(t: Tx, value: string) {
  if (!value.startsWith("data:")) return value;
  const id = createHash("sha256").update(value).digest("hex");
  t.put("photos/" + id, { value });
  return "/api/stall?photo=" + id;
}

export async function catalog(
  store: Db,
  staff = false,
  transport?: RazorpayTransport,
): Promise<Catalog> {
  const db = store.catalogRead ? await store.catalogRead() : store;
  const [config, food, addons, cats] = await Promise.all([
    readConfig(db),
    db.list<Item>("menu_items"),
    db.list<Item>("addons"),
    db.list<{ name: string; position: number }>("categories"),
  ]);
  const rzp = razorpayConfig();
  let onlineActive = config.online && gatewayEnabled(store);
  let onlineUnavailableReason = "";
  if (onlineActive && !staff && rzp.mode === "live") {
    const diag = await probeGatewayDiagnostic(Date.now(), transport);
    if (!diag.apiReachable) {
      onlineActive = false;
      onlineUnavailableReason =
        diag.authStatus === "authenticated_access_denied"
          ? "Online Razorpay payments are temporarily unavailable while merchant account verification completes. Please choose Cash at stall."
          : "Online payment is temporarily unavailable. Please choose Cash at stall.";
    }
  }
  const items = food
    .concat(addons)
    .filter((i) => menuCategory(i.category) && (staff || i.enabled))
    .map((i) => ({
      ...i,
      productId: resolveProductId(i),
      name: i.name === "Nool Poratta" ? "Nool Parotta" : i.name,
      description: defaultItemDescription(i),
    }))
    .sort((a, b) => a.position - b.position);
  return {
    items,
    config: {
      ...config,
      offlineOpen: config.offlineOpen ?? true,
      online: onlineActive,
      ...(onlineUnavailableReason && { onlineUnavailableReason }),
    },
    categories: cats
      .sort((a, b) => a.position - b.position)
      .map((i) => i.name)
      .filter(
        (name) =>
          menuCategory(name) &&
          items.some((i) => !i.addon && i.category === name),
      ),
    demo: store.demo,
  };
}
export async function board(
  db: Db,
  me: Staff,
  kitchen = false,
  transport?: RazorpayTransport,
) {
  const orders = (
    kitchen || me.role === "kitchen"
      ? (
          await Promise.all(
            ["Confirmed", "Preparing", "Ready for pickup"].map((stage) =>
              db.list<Order>("orders", ["stage", "==", stage]),
            ),
          )
        ).flat()
      : await db.list<Order>("orders")
  ).sort((a, b) => b.created - a.created);
  if (kitchen || me.role === "kitchen")
    return {
      me,
      orders: orders
        .filter((o) =>
          ["Confirmed", "Preparing", "Ready for pickup"].includes(o.stage),
        )
        .map((order) => ({
          id: order.id,
          orderId: order.orderId,
          lines: order.lines,
          pickup: order.pickup,
          instructions: order.instructions,
          created: order.created,
          stage: order.stage,
        })),
    };
  const reconciledOrders = await Promise.all(
    orders.map(async (o) =>
      o.payment === "Paid" &&
      o.stage !== "Completed" &&
      o.stage !== "Cancelled" &&
      !/^[0-9]{8}$/.test(o.collection || "")
        ? (await ensureOrderCollectionCode(db, o)) ?? o
        : o,
    ),
  );
  const admin = me.role === "admin";
  const [data, payments, refunds, settlements, expenses, logs, staff, partners, partnerEntries, gatewayDiagnostic] =
    await Promise.all([
      catalog(db, true, transport),
      admin ? db.list<import("../src/model.js").PaymentRecord>("payments") : [],
      admin ? db.list<import("../src/model.js").RefundRecord>("refunds") : [],
      admin ? db.list<import("../src/model.js").SettlementRecord>("settlements") : [],
      admin ? db.list<Expense>("expenses") : [],
      admin ? db.list<Entry>("audit_logs") : [],
      admin ? db.list<Staff>("users") : [],
      admin ? db.list<Partner>("partners") : [],
      admin ? db.list<PartnerEntry>("partner_entries") : [],
      admin ? probeGatewayDiagnostic(Date.now(), transport) : undefined,
    ]);
  const rzp = razorpayConfig();
  return {
    ...data,
    razorpayConfigured: gatewayEnabled(db),
    razorpayMode: rzp.mode,
    ...(gatewayDiagnostic && { gatewayDiagnostic }),
    ownerLogin: !!db.ownerLogin && !db.demo && me.id === ownerId,
    me,
    orders: reconciledOrders,
    payments: payments.sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0)),
    refunds: refunds.sort((a, b) => (b.created || 0) - (a.created || 0)),
    settlements: settlements.sort((a, b) => (b.created || 0) - (a.created || 0)),
    expenses,
    partners,
    partnerEntries,
    logs: logs.sort((a, b) => b.created - a.created),
    staff,
  };
}
export async function manage(
  db: Db,
  me: Staff,
  action: string,
  input: unknown,
  now: number,
  resolveUser: (email: string) => Promise<string>,
) {
  check(me.role === "admin", "Administrator access required.", 403);
  const userId =
    action === "staff" ? await resolveUser(v.staff.parse(input).email) : "";
  const existingMenu =
    action === "saveItem" ? await db.list<Item>("menu_items") : [];
  return db.tx(async (t) => {
    let detail = "";
    if (action === "saveItem") {
      const { previousStock, ...item } = v.item.parse(input);
      const id = item.id || randomUUID();
      const prior = await t.get<Item>(itemPath(id, item.addon));
      check(!item.id || prior, "Item removed.");
      const matchingProductId = !item.addon
        ? existingMenu.find(
            (other) =>
              other.id !== id &&
              other.category === item.category &&
              baseDishName(other.name).toLowerCase() ===
                baseDishName(item.name).toLowerCase() &&
              other.productId,
          )?.productId
        : undefined;
      const productId =
        prior?.productId ||
        item.productId ||
        matchingProductId ||
        resolveProductId({ ...item, id });
      if (!item.addon) {
        const key = productKey({ ...item, productId });
        const duplicate = existingMenu.find(
          (other) =>
            other.id !== id &&
            productKey(other) === key &&
            other.veg === item.veg,
        );
        check(
          !duplicate,
          "A " +
            (item.veg ? "Veg" : "Non-Veg") +
            " variant for " +
            item.name +
            " already exists.",
        );
      }
      if (
        prior &&
        previousStock !== undefined &&
        previousStock !== prior.stock
      ) {
        check(
          item.stock === previousStock,
          "Stock has changed. Reopen the item to update stock.",
        );
        item.stock = prior.stock;
      }
      setItem(t, {
        ...item,
        id,
        ...(productId && { productId }),
        image: photo(t, item.image),
      });
      detail = itemLabel(item) + " · " + item.stock + " in stock";
    } else if (action === "deleteItem") {
      const { id, addon } = v.itemId.parse(input);
      const path = itemPath(id, addon);
      const item = await t.get<Item>(path);
      check(item, "Item removed.");
      t.remove(path);
      t.remove("inventory/" + id);
      detail = itemLabel(item);
    } else if (action === "enableRazorpay" || action === "enablePayU") {
      check(gatewayEnabled(db), "Configure Razorpay server credentials first.");
      const cfg = await readConfig(t);
      t.put("settings/store", { ...cfg, online: true });
      detail = "Razorpay enabled for online orders";
    } else if (action === "settings") {
      const cfg = v.config.parse(input);
      check(
        !cfg.online || gatewayEnabled(db),
        "Configure Razorpay server credentials first.",
      );
      check(
        !cfg.open || cfg.online || cfg.cash,
        "Enable Razorpay or Cash at stall to accept online orders.",
      );
      check(
        !cfg.offlineOpen || cfg.cash || cfg.upi,
        "Enable Cash at stall or UPI QR to accept offline orders.",
      );
      check(
        !cfg.upi || /^[\w.-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(cfg.upiId),
        "Enter a valid UPI ID.",
      );
      t.put("settings/store", {
        ...cfg,
        logo: photo(t, cfg.logo),
        qr: photo(t, cfg.qr),
      });
      detail = [
        cfg.open ? "Online open" : "Online paused",
        cfg.offlineOpen ? "Offline open" : "Offline paused",
      ].join(" · ");
    } else if (action === "partner") {
      const { key: id, name, amount } = v.partner.parse(input);
      if (await t.get("partners/" + id)) return { ok: true };
      const partners = await t.list<Partner>("partners");
      check(
        !partners.some((p) => p.name.toLowerCase() === name.toLowerCase()),
        "That partner is already on the list.",
      );
      t.put("partners/" + id, { id, name, created: now });
      if (amount)
        t.put("partner_entries/" + id, {
          id,
          partnerId: id,
          amount,
          kind: "investment",
          note: "Opening investment",
          created: now,
        });
      detail = name + " · " + amount / 100 + " INR invested";
    } else if (action === "partnerEntry") {
      const { key: id, ...entry } = v.partnerEntry.parse(input);
      if (await t.get("partner_entries/" + id)) return { ok: true };
      const partner = await t.get<Partner>("partners/" + entry.partnerId);
      check(partner, "Choose a partner.");
      if (entry.kind !== "investment") {
        const [orders, expenses, partners, entries] = await Promise.all([
          t.list<Order>("orders"),
          t.list<Expense>("expenses"),
          t.list<Partner>("partners"),
          t.list<PartnerEntry>("partner_entries"),
        ]);
        const row = shareSummary(orders, expenses, partners, entries).rows.find(
          (p) => p.id === entry.partnerId,
        );
        check(row, "Choose a partner.");
        if (entry.kind === "reimbursement")
          check(
            entry.amount <= row.due,
            "Amount exceeds the unpaid expense balance.",
          );
        else
          check(
            entry.amount <= row.payable,
            "Amount exceeds the available profit share.",
          );
      }
      t.put("partner_entries/" + id, { ...entry, id, created: now });
      detail =
        entryLabels[entry.kind] +
        " · " +
        partner.name +
        " · " +
        entry.amount / 100 +
        " INR";
    } else if (action === "editPartner") {
      const { id, name } = v.editPartner.parse(input);
      const partner = await t.get<Partner>("partners/" + id);
      check(partner, "Partner not found.", 404);
      const partners = await t.list<Partner>("partners");
      check(
        !partners.some(
          (p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase(),
        ),
        "That partner is already on the list.",
      );
      t.put("partners/" + id, { ...partner, name });
      detail = partner.name + " → " + name;
    } else if (action === "editPartnerEntry") {
      const { id, amount, note } = v.editPartnerEntry.parse(input);
      const entry = await t.get<PartnerEntry>("partner_entries/" + id);
      check(entry, "Entry not found.", 404);
      const partner = await t.get<Partner>("partners/" + entry.partnerId);
      check(partner, "Partner not found.", 404);
      if (entry.kind !== "investment") {
        const [orders, expenses, partners, entries] = await Promise.all([
          t.list<Order>("orders"),
          t.list<Expense>("expenses"),
          t.list<Partner>("partners"),
          t.list<PartnerEntry>("partner_entries"),
        ]);
        const row = shareSummary(
          orders,
          expenses,
          partners,
          entries.filter((e) => e.id !== id),
        ).rows.find((p) => p.id === entry.partnerId);
        check(row, "Partner not found.");
        if (entry.kind === "reimbursement")
          check(
            amount <= row.due,
            "Amount exceeds the unpaid expense balance.",
          );
        else
          check(
            amount <= row.payable,
            "Amount exceeds the available profit share.",
          );
      }
      t.put("partner_entries/" + id, { ...entry, amount, note });
      detail =
        entryLabels[entry.kind] +
        " updated · " +
        partner.name +
        " · " +
        amount / 100 +
        " INR";
    } else if (action === "expense") {
      const { key, ...data } = v.expense.parse(input);
      const id = key ?? randomUUID();
      if (key && (await t.get("expenses/" + id))) return { ok: true };
      if (data.partnerId)
        check(
          await t.get("partners/" + data.partnerId),
          "Choose who paid this expense.",
        );
      t.put("expenses/" + id, { ...data, id, created: now });
      detail = data.category + " ₹" + data.amount / 100;
    } else if (action === "staff") {
      const user = v.staff.parse(input);
      check(userId !== me.id, "Use another admin to change your own role.");
      t.put("users/" + userId, { ...user, id: userId });
      detail =
        user.email + " " + user.role + (user.active ? " enabled" : " disabled");
    } else check(false, "Unknown operation.", 400);
    audit(t, me.email, action, detail, now);
    if (!["expense", "staff", "partner", "partnerEntry"].includes(action))
      signal(t);
    return { ok: true };
  });
}
