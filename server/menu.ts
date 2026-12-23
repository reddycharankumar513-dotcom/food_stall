import type { Tx } from "./store.js";
import {
  defaultTokenSales,
  categories,
  emptyCampaign,
  emptyConfig,
  type Catalog,
  type Item,
} from "../src/model.js";
import { setItem } from "./orders.js";

const dishes = [
  {
    id: "bun",
    name: "Bun Parotta",
    veg: 69,
    nonVeg: 79,
    description: "Puffy, golden layers with a soft centre.",
  },
  {
    id: "killi",
    name: "Killi Parotta",
    veg: 199,
    nonVeg: 199,
    description: "Hand-torn parotta soaked in rich gravy.",
  },
  {
    id: "kuthu",
    name: "Kuthu Parotta",
    veg: 149,
    nonVeg: 149,
    description: "Finely chopped parotta tossed on the tawa.",
  },
  {
    id: "nool",
    name: "Nool Poratta",
    veg: 129,
    nonVeg: 129,
    description: "Delicate, thread-like layers with crisp edges.",
  },
];

const base = { category: "Parottas", enabled: true, discount: 0, badge: "" };

// Separate inventory IDs keep both curry choices independent through checkout.
function meals(stock: number) {
  const items: Item[] = [];
  dishes.forEach((dish, index) => {
    for (const veg of [true, false]) {
      items.push({
        ...base,
        id: dish.id + (veg ? "-veg" : "-nonveg"),
        name: dish.name,
        description: dish.description,
        price: (veg ? dish.veg : dish.nonVeg) * 100,
        image: "/food/" + dish.id + ".webp",
        position: index * 2 + (veg ? 0 : 1),
        veg,
        curry: true,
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
    config: { ...emptyConfig, open: false, cash: false },
    items: meals(0),
    categories: [base.category],
    campaign: emptyCampaign,
    tokenSales: { ...defaultTokenSales, active: false },
    tokens: [],
    numberedTokens: [],
    demo: false,
  };
}

export async function installMenu(t: Tx, demo: boolean) {
  for (const item of meals(demo ? 48 : 0)) setItem(t, item);
  if (!(await t.get<Item>("addons/item9"))) {
    setItem(t, {
      ...base,
      id: "item9",
      name: "Extra Parotta",
      price: 2000,
      description: "One extra flaky parotta.",
      image: "/food/parotta.webp",
      position: 9,
      veg: true,
      addon: true,
      stock: demo ? 40 : 0,
    });
  }
  t.put("settings/menu_version", { version: 1 });
}

export async function initializeStall(t: Tx) {
  t.put("settings/store", emptyConfig);
  t.put("settings/token_sales", defaultTokenSales);
  t.put("lucky_dip_campaigns/current", emptyCampaign);
  await installMenu(t, false);
  categories.forEach((name, position) =>
    t.put("categories/" + position, { name, position }),
  );
}
