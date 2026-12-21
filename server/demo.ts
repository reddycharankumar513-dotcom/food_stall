import {
  categories,
  emptyCampaign,
  emptyConfig,
  defaultTokenSales,
  type Item,
} from "../src/model.js";
import type { Db } from "./store.js";
import { campaignPath, readCampaign, salesPath } from "./orders.js";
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
    boolean?,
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
      "Extra Parotta",
      20,
      0,
      true,
      40,
      "parotta",
      "One extra flaky parotta.",
      "",
      true,
    ],
  ];
  await db.tx(async (t) => {
    if (await t.get("settings/store")) {
      const current = await readCampaign(t);
      if (!(await t.get(salesPath))) {
        t.put(salesPath, defaultTokenSales);
        // Retain previously issued free promotions and their original receipts.
        if (
          current &&
          !current.winner &&
          !(await t.list("lucky_dip_tokens", ["campaign", "==", current.id], 1))
            .length
        )
          t.put(campaignPath, { ...current, active: false });
      }
      return;
    }
    t.put("settings/store", {
      ...emptyConfig,
      open: true,
      location: "Stall 07 · Food Court",
      hours: "5:00 PM – 11:00 PM",
      upi: true,
      upiId: "demo@invalid",
    });
    t.put(campaignPath, emptyCampaign);
    t.put(salesPath, defaultTokenSales);
    categories.forEach((name, position) =>
      t.put("categories/" + position, { name, position }),
    );
    rows.forEach(
      (
        [
          name,
          rupees,
          cat,
          veg,
          stock,
          photo,
          description,
          badge,
          addon = false,
        ],
        position,
      ) => {
        // Keep the existing add-on ID so saved carts and receipts still match.
        const id = addon ? "item9" : "item" + position;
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
