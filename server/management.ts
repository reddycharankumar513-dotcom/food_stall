import { createHash, randomInt, randomUUID } from "node:crypto";
import { shareSummary, entryLabels } from "../src/partnerLedger.js";
import {
  foodLines,
  inTokenRange,
  menuCategory,
  itemLabel,
} from "../src/model.js";
import type {
  Campaign,
  Catalog,
  Entry,
  Expense,
  Item,
  Order,
  Partner,
  PartnerEntry,
  Staff,
  Token,
} from "../src/model.js";
import {
  audit,
  campaignPath,
  check,
  itemPath,
  readCampaign,
  readConfig,
  readTokenSales,
  salesPath,
  setItem,
  signal,
} from "./orders.js";
import type { Db, Tx } from "./store.js";
import * as v from "./validation.js";
import { defaultItemDescription } from "./menu.js";
import { gatewayEnabled } from "./paymentConfig.js";

// Keep catalog snapshots small. Payment screenshots never use this public path.
function photo(t: Tx, value: string) {
  if (!value.startsWith("data:")) return value;
  const id = createHash("sha256").update(value).digest("hex");
  t.put("photos/" + id, { value });
  return "/api/stall?photo=" + id;
}

export async function catalog(store: Db, staff = false): Promise<Catalog> {
  const db = store.catalogRead ? await store.catalogRead() : store;
  const [config, c, food, addons, cats, tokenSales, numbered] =
    await Promise.all([
      readConfig(db),
      readCampaign(db),
      db.list<Item>("menu_items"),
      db.list<Item>("addons"),
      db.list<{ name: string; position: number }>("categories"),
      readTokenSales(db),
      db.list<Token>("numbered_tokens"),
    ]);
  check(c, "Configure the stall first.", 503);
  const tickets = await db.list<Token>("lucky_dip_tokens", [
    "campaign",
    "==",
    c.id,
  ]);
  const tokens = tickets.map(({ number, state, order }) =>
    staff && order ? { number, state, order } : { number, state },
  );
  const items = food
    .concat(addons)
    .filter((i) => menuCategory(i.category) && (staff || i.enabled))
    .map((i) => ({
      ...i,
      name: i.name === "Nool Poratta" ? "Nool Parotta" : i.name,
      description: defaultItemDescription(i),
    }))
    .sort((a, b) => a.position - b.position);
  const campaign = staff || c.published ? c : { ...c, winner: 0 };
  return {
    tokenSales,
    numberedTokens: numbered.map(({ number, state, order }) =>
      staff && order ? { number, state, order } : { number, state },
    ),
    items,
    config: {
      ...config,
      offlineOpen: config.offlineOpen ?? true,
      online: config.online && gatewayEnabled(store),
    },
    campaign,
    tokens,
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
export async function board(db: Db, me: Staff, kitchen = false) {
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
        .filter(
          (o) =>
            o.kind !== "tokens" &&
            ["Confirmed", "Preparing", "Ready for pickup"].includes(o.stage),
        )
        .map((order) => ({
          id: order.id,
          orderId: order.orderId,
          lines: foodLines(order),
          pickup: order.pickup,
          instructions: order.instructions,
          created: order.created,
          stage: order.stage,
        })),
    };
  const admin = me.role === "admin";
  const [data, expenses, logs, staff, winners, partners, partnerEntries] =
    await Promise.all([
      catalog(db, true),
      admin ? db.list<Expense>("expenses") : [],
      admin ? db.list<Entry>("audit_logs") : [],
      admin ? db.list<Staff>("users") : [],
      admin ? db.list<Campaign>("lucky_dip_winners") : [],
      admin ? db.list<Partner>("partners") : [],
      admin ? db.list<PartnerEntry>("partner_entries") : [],
    ]);
  return {
    ...data,
    razorpayConfigured: gatewayEnabled(db),
    me,
    orders,
    expenses,
    partners,
    partnerEntries,
    logs: logs.sort((a, b) => b.created - a.created),
    staff,
    winners,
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
  return db.tx(async (t) => {
    let detail = "";
    if (action === "saveItem") {
      const { previousStock, ...item } = v.item.parse(input);
      const id = item.id || randomUUID();
      const prior = await t.get<Item>(itemPath(id, item.addon));
      check(!item.id || prior, "Item removed.");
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
      setItem(t, { ...item, id, image: photo(t, item.image) });
      detail = itemLabel(item) + " · " + item.stock + " in stock";
    } else if (action === "deleteItem") {
      const { id, addon } = v.itemId.parse(input);
      const path = itemPath(id, addon);
      const item = await t.get<Item>(path);
      check(item, "Item removed.");
      t.remove(path);
      t.remove("inventory/" + id);
      detail = itemLabel(item);
    } else if (action === "enableRazorpay") {
      check(gatewayEnabled(db), "Configure Razorpay server keys first.");
      const cfg = await readConfig(t);
      t.put("settings/store", { ...cfg, online: true });
      detail = "Razorpay enabled for online orders";
    } else if (action === "settings") {
      const cfg = v.config.parse(input);
      check(
        !cfg.online || gatewayEnabled(db),
        "Configure Razorpay server keys first.",
      );
      check(
        !cfg.open || cfg.online,
        "Enable Razorpay to accept online orders.",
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
    } else if (action === "tokenSales") {
      const settings = v.tokenSales.parse(input);
      const issued = await t.list<Token>("numbered_tokens");
      check(
        issued.every((i) => inTokenRange(settings, i.number)),
        "The range must include all reserved and sold numbers.",
      );
      t.put(salesPath, settings);
      detail =
        settings.start +
        "–" +
        (settings.start + settings.count - 1) +
        " · " +
        (settings.active ? "enabled" : "paused");
    } else if (["campaign", "draw", "publish"].includes(action)) {
      const c = await readCampaign(t);
      check(c, "Campaign unavailable.");
      const tickets = await t.list<Token>("lucky_dip_tokens", [
        "campaign",
        "==",
        c.id,
      ]);
      if (action === "campaign") {
        const { reset, ...changes } = v.campaign.parse(input);
        check(changes.limit <= changes.count, "Limit exceeds token count.");
        if (reset)
          check(
            !tickets.length || c.published,
            "Publish the current result before starting a new campaign.",
          );
        else {
          check(!c.winner, "Start a new campaign after publishing the result.");
          check(
            tickets.every((t) => inTokenRange(changes, t.number)),
            "Cannot remove a held or allocated number.",
          );
        }
        const id = reset ? randomUUID() : c.id;
        t.put(campaignPath, { ...changes, id, winner: 0, published: false });
        detail = id + " · " + changes.count + " tokens";
      } else if (action === "draw") {
        check(
          !c.winner && c.drawAt <= now,
          "Draw is scheduled or already complete.",
        );
        check(
          !tickets.some((i) => i.state === "Reserved"),
          "Resolve pending reservations before drawing.",
        );
        const pool = tickets.filter((i) => i.state === "Allocated");
        check(pool.length, "No allocated tokens yet.");
        const winner = pool[randomInt(pool.length)].number;
        const result = { ...c, winner, active: false };
        t.put(campaignPath, result);
        t.put("lucky_dip_winners/" + c.id, {
          ...result,
          created: now,
          actor: me.email,
          eligible: pool.map((p) => p.number),
        });
        detail =
          c.id + " · winner #" + winner + " of " + pool.length + " entries";
      } else {
        check(c.winner && !c.published, "Draw a winner first.");
        const previous = await t.get<Campaign>("lucky_dip_winners/" + c.id);
        t.put(campaignPath, { ...c, published: true });
        t.put("lucky_dip_winners/" + c.id, { ...previous, published: true });
        detail = c.id + " · #" + c.winner;
      }
    } else check(false, "Unknown operation.", 400);
    audit(t, me.email, action, detail, now);
    if (!["expense", "staff", "partner", "partnerEntry"].includes(action))
      signal(t);
    return { ok: true };
  });
}
