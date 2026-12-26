import type { Db, Tx } from "./store.js";
import {
  baseDishName,
  categories,
  emptyConfig,
  type Catalog,
  type Config,
  type Item,
} from "../src/model.js";
import { setItem } from "./orders.js";

const dishes: {
  id: string;
  name: string;
  veg: number;
  nonVeg?: number;
  category?: string;
  description: string;
}[] = [
  {
    id: "bun",
    name: "Bun Parotta",
    veg: 69,
    nonVeg: 79,
    description:
      "Thick, puffy Madurai-style bun parotta with crisp golden swirls outside, soft airy layers inside, served with rich curry.",
  },
  {
    id: "killi",
    name: "Killi Parotta",
    veg: 199,
    nonVeg: 199,
    description:
      "Hand-torn flaky parotta soaked in slow-simmered spicy salna gravy, sealed and steamed in a fragrant banana leaf.",
  },
  {
    id: "kuthu",
    name: "Kuthu Parotta",
    veg: 149,
    nonVeg: 149,
    description:
      "Finely minced parotta tossed hot on the iron tawa with onions, curry leaves, crushed spices, and hearty curry.",
  },
  {
    id: "nool",
    name: "Nool Parotta",
    veg: 129,
    nonVeg: 129,
    description:
      "Delicate, thread-like string parotta coiled into crisp golden layers with a melt-in-mouth centre and warm curry.",
  },
  {
    id: "gopi",
    name: "Gopi Parotta",
    veg: 89,
    description:
      "Flaky layered parotta paired with crispy cauliflower gobi tossed in bold, tangy South Indian masala.",
  },
  {
    id: "formal",
    name: "Formal Parotta",
    veg: 89,
    nonVeg: 89,
    description:
      "Classic soft and flaky Malabar parotta folded fresh off the tawa, served with rich, comforting curry.",
  },
  {
    id: "kaju",
    name: "Masala Roasted Kaju",
    veg: 99,
    category: "Sides",
    description:
      "Crispy golden-roasted whole cashews tossed in bold South Indian masala, crushed pepper, and fragrant curry leaves.",
  },
];

const extraDescription =
  "One freshly griddled, flaky Malabar parotta to pair with extra curry or your favourite dish.";

const legacyDescriptions = new Set([
  "",
  "Puffy, golden layers with a soft centre.",
  "Hand-torn parotta soaked in rich gravy.",
  "Finely chopped parotta tossed on the tawa.",
  "Delicate, thread-like layers with crisp edges.",
  "Flaky parotta tossed with spiced cauliflower gobi masala.",
  "Classic layered parotta served with vegetable kurma.",
  "Classic soft and flaky Malabar parotta folded fresh off the tawa, served with creamy vegetable kurma.",
  "One extra flaky parotta.",
]);

export function defaultItemDescription(item: Pick<Item, "id" | "description">) {
  if (!legacyDescriptions.has(item.description.trim())) return item.description;
  if (item.id === "item9") return extraDescription;
  return defaultMeals(0).find((m) => m.id === item.id)?.description ?? item.description;
}

const base = { category: "Parottas", enabled: true, discount: 0, badge: "" };

// Separate inventory IDs keep both curry choices independent through checkout.
export function defaultMeals(stock: number) {
  const items: Item[] = [];
  let pos = 0;
  dishes.forEach((dish) => {
    const choices = dish.nonVeg != null ? [true, false] : [true];
    for (const veg of choices) {
      items.push({
        ...base,
        category: dish.category ?? base.category,
        id: dish.category ? dish.id : dish.id + (veg ? "-veg" : "-nonveg"),
        productId: dish.id,
        name: dish.name,
        description: dish.description,
        price: (veg ? dish.veg : dish.nonVeg!) * 100,
        image: "/food/" + dish.id + ".webp",
        position: pos++,
        veg,
        curry: choices.length > 1,
        addon: false,
        stock,
      });
    }
  });
  return items;
}

// A new deployment can show the published dishes without simulating a database.
export function closedCatalog(): Catalog {
  return {
    config: { ...emptyConfig, open: false, cash: false, online: false },
    items: defaultMeals(0),
    categories: [base.category, "Sides"],
    demo: false,
  };
}

const defaultProductIds = new Map(
  defaultMeals(0).map((m) => [m.id, m.productId!]),
);
const defaultByBaseName = new Map(
  defaultMeals(0).map((m) => [
    m.category.trim().toLowerCase() + ":" + baseDishName(m.name).toLowerCase(),
    m.productId!,
  ]),
);

export function resolveProductId(
  item: Pick<Item, "id" | "productId" | "name" | "category" | "addon">,
) {
  if (item.addon) return undefined;
  if (item.productId?.trim()) return item.productId.trim();
  const byId = defaultProductIds.get(item.id);
  if (byId) return byId;
  const baseKey =
    item.category.trim().toLowerCase() +
    ":" +
    baseDishName(item.name).toLowerCase();
  return (
    defaultByBaseName.get(baseKey) ??
    (baseKey.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || item.id)
  );
}

export async function installMenu(t: Tx, demo: boolean) {
  for (const item of defaultMeals(demo ? 48 : 0)) setItem(t, item);
  if (!(await t.get<Item>("addons/item9"))) {
    setItem(t, {
      ...base,
      id: "item9",
      name: "Extra Parotta",
      price: 2000,
      description: extraDescription,
      image: "/food/parotta.webp",
      position: 10,
      veg: true,
      addon: true,
      stock: demo ? 40 : 0,
    });
  }
  t.put("settings/menu_version", { version: 5 });
}

export async function backfillProductIdsTx(t: Tx) {
  const existing = await t.list<Item>("menu_items");
  const seen = new Map<string, string>();
  const conflicts: { productId: string; veg: boolean; ids: string[] }[] = [];
  const resolved = new Map<string, string>();
  for (const item of existing) {
    if (item.addon) continue;
    const pid = resolveProductId(item);
    if (!pid) continue;
    resolved.set(item.id, pid);
    const slot = pid + ":" + (item.veg ? "veg" : "nonveg");
    const first = seen.get(slot);
    if (first && first !== item.id) {
      const existingConflict = conflicts.find(
        (c) => c.productId === pid && c.veg === item.veg,
      );
      if (existingConflict) existingConflict.ids.push(item.id);
      else conflicts.push({ productId: pid, veg: item.veg, ids: [first, item.id] });
    } else {
      seen.set(slot, item.id);
    }
  }
  const conflictIds = new Set(conflicts.flatMap((c) => c.ids));
  let updated = 0;
  for (const item of existing) {
    if (item.addon || item.productId?.trim() || conflictIds.has(item.id))
      continue;
    const pid = resolved.get(item.id);
    if (pid) {
      setItem(t, { ...item, productId: pid });
      updated++;
    }
  }
  return { updated, conflicts };
}

export async function syncMenu(t: Tx) {
  const version =
    (await t.get<{ version: number }>("settings/menu_version"))?.version ?? 0;
  if (version >= 5) return;
  if (version < 4) {
    for (const item of defaultMeals(0)) {
      if (!(await t.get<Item>("menu_items/" + item.id))) setItem(t, item);
    }
    categories.forEach((name, position) =>
      t.put("categories/" + position, { name, position }),
    );
    const store = await t.get<Config>("settings/store");
    if (store) {
      const next = {
        ...store,
        location: store.location || emptyConfig.location,
        contact: store.contact || emptyConfig.contact,
      };
      if (next.location !== store.location || next.contact !== store.contact)
        t.put("settings/store", next);
    }
  }
  await backfillProductIdsTx(t);
  t.put("settings/menu_version", { version: 5 });
}

export async function migrateProductIds(db: Db) {
  return db.tx(backfillProductIdsTx);
}

export async function initializeStall(t: Tx) {
  t.put("settings/store", emptyConfig);
  await installMenu(t, false);
  categories.forEach((name, position) =>
    t.put("categories/" + position, { name, position }),
  );
}
