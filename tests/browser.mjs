// Test the production bundle with an isolated in-memory stall.
import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { memory } from "../server/store.ts";
import { seedDemo } from "../server/demo.ts";
import { api } from "../server/http.ts";
const db = memory();
await seedDemo(db);
await db.tx(async (t) =>
  t.put("users/demo", {
    id: "demo",
    email: "demo@localhost",
    role: "admin",
    active: true,
  }),
);
const endpoint = api(db);
const server = await preview({
  configFile: false,
  preview: { host: "127.0.0.1", port: 5187, strictPort: true },
  plugins: [
    {
      name: "test-stall",
      configurePreviewServer(s) {
        s.middlewares.use((req, res, next) =>
          req.url.startsWith("/api/stall") ? void endpoint(req, res) : next(),
        );
      },
    },
  ],
});
let browser;
const errors = [];
async function setup(path, width = 1300) {
  const p = await browser.newPage({ viewport: { width, height: 900 } });
  p.setDefaultTimeout(20000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("dialog", async (d) => d.accept());
  await p.goto("http://127.0.0.1:5187" + path);
  return p;
}
const click = (p, name) =>
  p.getByRole("button", { name, exact: true }).last().click();
const input = (p, name, value) =>
  p
    .locator('input[name="' + name + '"]')
    .last()
    .fill(value);
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const store = await setup("/", 390);
  const admin = await setup("/admin");
  const kitchen = await setup("/kitchen");
  await store.locator(".card").first().waitFor();
  assert.doesNotMatch(
    await store.locator("#menu").innerText(),
    /Drinks|Filter Coffee|Fresh Lime Soda|\d+ available/i,
  );
  await click(store, "Save Classic Parotta");
  await click(store, "Saved");
  assert.equal(await store.locator(".card").count(), 1);
  await click(store, "Unsave Classic Parotta");
  await click(store, "All Items");
  await click(store, "Add Classic Parotta");
  await store.locator(".cart-toggle").click();
  await click(store, "Checkout");
  await input(store, "name", "Demo Customer");
  await input(store, "mobile", "9000000000");
  await store.locator("dialog .primary").click();
  const id = await store.locator(".receipt h3").innerText();
  const code = (await store.locator(".receipt .qr b").innerText()).slice(-8);
  const collectionQR = await store.locator(".receipt .qr").screenshot();
  assert.equal(id, "LP-0001");
  await click(admin, "Live orders");
  const order = admin.locator("article").filter({ hasText: id });
  await order.getByText("Accept cash & confirm").click();
  const ticket = kitchen.locator("article").filter({ hasText: id });
  await ticket.getByText("Start preparation").click();
  await ticket.getByText("Mark ready").click();
  await ticket.getByText("Complete order").click();
  await kitchen.locator("dialog input[type=file]").setInputFiles({
    name: "collection.png",
    mimeType: "image/png",
    buffer: collectionQR,
  });
  await kitchen.waitForFunction(
    (expected) =>
      document.querySelector("dialog input[inputmode]")?.value === expected,
    code,
  );
  await click(kitchen, "Verify & complete");
  await store.getByText("Completed", { exact: true }).waitFor();
  await click(store, "Close");
  console.log("Cash checkout without tokens, kitchen and collection passed");
  await click(store, "Add Egg Parotta");
  await store.locator(".cart-toggle").click();
  const cart = store.getByRole("dialog", { name: "Your cart" });
  const tokenRow = cart.getByRole("group", { name: "Tokens" });
  assert.doesNotMatch(await cart.innerText(), /Lucky Dip/i);
  assert.match(await tokenRow.innerText(), /Tokens · ₹50 each/);
  assert.match(
    await tokenRow.locator("xpath=preceding-sibling::*[1]").innerText(),
    /Extra Parotta/,
  );
  assert.ok(await tokenRow.getByLabel("Remove one token").isDisabled());
  await click(store, "Add one token");
  await click(store, "Add one token");
  await click(store, "Remove one token");
  assert.equal(await tokenRow.locator(".qty").innerText(), "1");
  await click(store, "Checkout tokens · ₹50");
  await store.getByText("Token numbers · #1303", { exact: true }).waitFor();
  assert.doesNotMatch(
    await store.locator("dialog").innerText(),
    /Egg Parotta|Kitchen note/,
  );
  await click(store, "Back to cart");
  await cart.getByText("Egg Parotta").waitFor();
  await click(store, "Close");
  await click(store, "Tokens");
  await store.locator(".tokens button").first().waitFor();
  assert.equal(new URL(store.url()).pathname, "/tokens");
  const numbers = Array.from({ length: 98 }, (_, i) => String(1303 + i));
  assert.deepEqual(
    await store.locator(".tokens button").allTextContents(),
    numbers,
  );
  assert.equal(
    await store
      .getByRole("button", { name: "1303", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  await click(store, "1400");
  assert.equal(await store.locator(".token-sum strong").innerText(), "₹100");
  await click(store, "Checkout");
  await store
    .locator("dialog")
    .getByText("₹100", { exact: true })
    .first()
    .waitFor();
  assert.doesNotMatch(
    await store.locator("dialog").innerText(),
    /Egg Parotta|Kitchen note|Pickup time/,
  );
  await input(store, "name", "Test Guest");
  await input(store, "mobile", "9000000000");
  await click(store, "UPI QR");
  await input(store, "reference", "DEMO1000001");
  await store.locator("dialog .primary").click();
  await store.getByText("Under verification", { exact: true }).waitFor();
  const id2 = await store.locator(".receipt h3").innerText();
  await admin
    .locator("article")
    .filter({ hasText: id2 })
    .getByText("Verify & confirm")
    .click();
  await store.getByText(/Tokens · Issued · #1303, #1400/).waitFor();
  await click(store, "Close");
  await store.locator(".cart-toggle").click();
  await store.locator("dialog").getByText("Egg Parotta").waitFor();
  assert.equal(
    await kitchen.locator("article").filter({ hasText: id2 }).count(),
    0,
  );
  console.log(
    "Separate token order, UPI verification and food cart isolation passed",
  );
  await click(store, "Add one token");
  await tokenRow.getByText("#1304", { exact: true }).waitFor();
  for (let i = 1; i < 10; i++) await click(store, "Add one token");
  assert.ok(await tokenRow.getByLabel("Add one token").isDisabled());
  await tokenRow.getByText("#1304–#1313", { exact: true }).waitFor();
  await click(store, "Checkout tokens · ₹500");
  await store.getByText("10 × Tokens", { exact: true }).waitFor();
  await store.getByText(/Token numbers · #1304, #1305, .*#1313/).waitFor();
  await input(store, "name", "Token Customer");
  await input(store, "mobile", "9000000000");
  await click(store, "Place order · ₹500");
  await store
    .locator(".receipt")
    .getByText(/Tokens · Reserved until/)
    .waitFor();
  await click(store, "Close");
  await store.locator(".cart-toggle").click();
  await cart.getByText("Egg Parotta").waitFor();
  assert.equal(await tokenRow.locator(".qty").innerText(), "0");
  await click(store, "Add one token");
  await click(store, "Checkout food");
  await store.locator("dialog").getByText("1 × Egg Parotta").waitFor();
  assert.doesNotMatch(await store.locator("dialog").innerText(), /tokens/i);
  await click(store, "Back to cart");
  await click(store, "Remove one Egg Parotta");
  await click(store, "Checkout tokens · ₹50");
  await store.getByText("Token numbers · #1314", { exact: true }).waitFor();
  await click(store, "Back to cart");
  await click(store, "Remove one token");
  await cart.getByText("Your cart is empty").waitFor();
  console.log(
    "Cart token controls, availability, limits and separate checkouts passed",
  );
  // Load the released numbers before the next walk-in, independent of polling.
  await admin.reload();
  await click(admin, "Live orders");
  await click(admin, "+ Walk-in order");
  await click(admin, "Add Classic Parotta");
  await click(admin, "Review cart");
  await click(admin, "Add one token");
  await click(admin, "Checkout tokens · ₹50");
  await admin.getByText("Token numbers · #1314", { exact: true }).waitFor();
  await click(admin, "Back to cart");
  await click(admin, "Remove one token");
  await click(admin, "Close");
  await click(admin, "Close");
  await click(admin, "Tokens");
  await admin.locator(".tokens span").first().waitFor();
  assert.deepEqual(
    await admin.locator(".tokens span").allTextContents(),
    numbers,
  );
  assert.equal(await admin.locator("input[name=start]").inputValue(), "1303");
  assert.equal(await admin.locator("input[name=end]").inputValue(), "1400");
  await click(admin, "Food items");
  await click(admin, "+ Add item");
  await input(admin, "name", "Demo Special");
  await input(admin, "price", "19.50");
  await input(admin, "stock", "8");
  await admin
    .locator("dialog input[type=file]")
    .setInputFiles("public/food/coffee.webp");
  await admin.locator("dialog img.thumb").waitFor();
  await click(admin, "Save item");
  const row = admin
    .locator(".record")
    .filter({ hasText: "Demo Special" })
    .last();
  await row.locator("img").waitFor();
  assert(
    (await row.locator("img").getAttribute("src")).startsWith(
      "/api/stall?photo=",
    ),
  );
  await row.getByText("Edit").click();
  await input(admin, "price", "25");
  await click(admin, "Save item");
  await row.getByText(/₹25/).waitFor();
  await row.getByText("Mark sold out").click();
  await row.getByText(/0 available/).waitFor();
  await row.getByText("Remove").click();
  await row.waitFor({ state: "detached" });
  await click(admin, "Expenses");
  await input(admin, "amount", "2.50");
  await input(admin, "note", "Test packaging");
  await click(admin, "Record expense");
  await admin.getByText("Test packaging").last().waitFor();
  await click(admin, "Reports");
  await admin
    .locator(".metrics")
    .getByText("₹137.50", { exact: true })
    .waitFor();
  await click(admin, "Website settings");
  await admin.locator(".qr").waitFor();
  await admin.setViewportSize({ width: 375, height: 800 });
  assert.equal(
    await admin.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    ),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Menu photos, stock, prices, expenses, net profit and mobile settings passed",
  );
} finally {
  await browser?.close();
  await server.close();
}
