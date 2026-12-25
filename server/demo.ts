import {
  categories,
  emptyCampaign,
  emptyConfig,
  defaultTokenSales,
  type Item,
} from "../src/model.js";
import type { Db } from "./store.js";
import { campaignPath, readCampaign, salesPath, setItem } from "./orders.js";
import { defaultItemDescription, defaultMeals, installMenu } from "./menu.js";

export async function seedDemo(db: Db) {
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
      if (!(await t.get("settings/menu_version"))) {
        // Retire only the old demo dishes. Keep their IDs for existing receipts.
        for (const item of await t.list<Item>("menu_items")) {
          if (/^item[0-6]$/.test(item.id) && item.enabled)
            t.put("menu_items/" + item.id, { ...item, enabled: false });
        }
        await installMenu(t, true);
      }
      for (const id of ["nool-veg", "nool-nonveg"]) {
        const item = await t.get<Item>("menu_items/" + id);
        if (item?.name === "Nool Poratta")
          t.put("menu_items/" + id, { ...item, name: "Nool Parotta" });
      }
      for (const item of defaultMeals(48)) {
        const currentItem = await t.get<Item>("menu_items/" + item.id);
        if (!currentItem) setItem(t, item);
        else {
          const nextDesc = defaultItemDescription(currentItem);
          if (nextDesc !== currentItem.description)
            t.put("menu_items/" + item.id, { ...currentItem, description: nextDesc });
        }
      }
      const extra = await t.get<Item>("addons/item9");
      if (extra) {
        const nextDesc = defaultItemDescription(extra);
        if (nextDesc !== extra.description)
          t.put("addons/item9", { ...extra, description: nextDesc });
      }
      return;
    }
    t.put("settings/store", {
      ...emptyConfig,
      open: true,
      offlineOpen: true,
      online: true,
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
    await installMenu(t, true);
  });
}
