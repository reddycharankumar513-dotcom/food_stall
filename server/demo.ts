import {
  categories,
  emptyCampaign,
  emptyConfig,
  type Item,
} from "../src/model.js";
import type { Db } from "./store.js";
export async function seedDemo(db: Db) {
  const rows: [
    string,
    number,
    number,
    boolean,
    number,
    string,
    string,
    string,
  ][] = [
    [
      "Classic Parotta",
      40,
      0,
      true,
      48,
      "parotta",
      "Flaky, golden layers served hot with salna. Two pieces.",
      "Bestseller",
    ],
    [
      "Chicken Kothu Parotta",
      120,
      0,
      false,
      24,
      "kothu",
      "Chopped parotta tossed with chicken, egg and spices.",
      "",
    ],
    [
      "Chicken Curry Combo",
      160,
      1,
      false,
      18,
      "combo",
      "Two parottas, homestyle chicken curry and onions.",
      "Combo",
    ],
    [
      "Egg Parotta",
      70,
      0,
      false,
      32,
      "egg",
      "Parotta folded with a peppery onion omelette.",
      "",
    ],
    [
      "Veg Kothu Parotta",
      90,
      0,
      true,
      26,
      "veg",
      "Hand-chopped parotta with garden vegetables and masala.",
      "",
    ],
    [
      "Chicken 65",
      100,
      2,
      false,
      15,
      "chicken",
      "Crisp, spicy chicken bites with fried curry leaves.",
      "",
    ],
    [
      "Veg Kurma Combo",
      100,
      1,
      true,
      21,
      "kurma",
      "Two parottas with coconut vegetable kurma.",
      "Combo",
    ],
    [
      "Fresh Lime Soda",
      40,
      3,
      true,
      35,
      "lime",
      "Freshly squeezed lime, mint and sparkling water.",
      "",
    ],
    [
      "Filter Coffee",
      30,
      3,
      true,
      30,
      "coffee",
      "South Indian filter coffee with frothy milk.",
      "",
    ],
    [
      "Extra Parotta",
      20,
      0,
      true,
      40,
      "parotta",
      "One extra flaky parotta.",
      "",
    ],
  ];
  await db.tx(async (t) => {
    if (await t.get("settings/store")) return;
    t.put("settings/store", {
      ...emptyConfig,
      open: true,
      location: "Stall 07 · Food Court",
      hours: "5:00 PM – 11:00 PM",
      upi: true,
      upiId: "demo@invalid",
    });
    t.put("lucky_dip_campaigns/current", {
      ...emptyCampaign,
      active: true,
      prize: "Dinner for two",
    });
    categories.forEach((name, position) =>
      t.put("categories/" + position, { name, position }),
    );
    rows.forEach(
      (
        [name, rupees, cat, veg, stock, photo, description, badge],
        position,
      ) => {
        const id = "item" + position,
          addon = position === 9;
        const item: Item = {
          name,
          price: rupees * 100,
          category: categories[cat],
          veg,
          stock,
          image: "/food/" + photo + ".webp",
          description,
          badge,
          position,
          id,
          addon,
          enabled: true,
          discount: position === 2 ? 10 : 0,
        };
        t.put((addon ? "addons/" : "menu_items/") + id, item);
        t.put("inventory/" + id, { stock });
      },
    );
  });
}
