// Test the production bundle with an isolated in-memory stall.
import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { memory } from "../server/store.ts";
import { seedDemo } from "../server/demo.ts";
import { api } from "../server/http.ts";
import { razorpayTransport } from "../server/razorpay.ts";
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
let endpoint = api(db);
const server = await preview({
  configFile: false,
  preview: { host: "127.0.0.1", port: 5187, strictPort: true },
  plugins: [
    {
      name: "test-stall",
      configurePreviewServer(s) {
        s.middlewares.use((req, res, next) =>
          req.url.startsWith("/api/") ? void endpoint(req, res) : next(),
        );
      },
    },
  ],
});
const initialFetch = globalThis.fetch;
const origCreateClient = razorpayTransport.createClient;
let browser;
const errors = [];
async function setup(path, width = 1300, beforeGoto) {
  const p = await browser.newPage({ viewport: { width, height: 900 } });
  p.setDefaultTimeout(20000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("dialog", async (d) => d.accept());
  if (beforeGoto) await beforeGoto(p);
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
  const outage = await browser.newPage();
  await outage.route("**/api/stall", (route) =>
    route.fulfill({
      status: 500,
      contentType: "text/plain",
      body: "A server error has occurred",
    }),
  );
  await outage.goto("http://127.0.0.1:5187/");
  await outage
    .getByText(
      "The stall service is temporarily unavailable. Please try again.",
    )
    .waitFor();
  await outage.unroute("**/api/stall");
  await click(outage, "Try again");
  await outage.locator(".card").first().waitFor();
  await outage.close();
  const unconfigured = await browser.newPage();
  await unconfigured.route("**/api/stall", (route) => {
    assert.equal(route.request().postDataJSON().action, "staffSession");
    return route.fulfill({ json: { mode: "unavailable" } });
  });
  await unconfigured.goto("http://127.0.0.1:5187/admin");
  await unconfigured.getByText("Staff sign-in needs setup").waitFor();
  assert.equal(await unconfigured.getByText("Sign out").count(), 0);
  await unconfigured.close();
  const isolated = { ...memory(), demo: false, ownerLogin: true };
  await seedDemo(isolated);
  const cfg = await isolated.get("settings/store");
  await isolated.tx(async (t) =>
    t.put("settings/store", { ...cfg, open: false, online: false }),
  );
  process.env.RAZORPAY_KEY_ID = "rzp_test_mock";
  process.env.RAZORPAY_KEY_SECRET = randomUUID();
  let mockOrderSeq = 0;
  let mockAmount = 6900;
  razorpayTransport.createClient = () => ({
    orders: {
      create: async (args) => {
        mockAmount = args.amount;
        return {
          id: "order_test_" + ++mockOrderSeq,
          amount: args.amount,
          currency: args.currency,
        };
      },
    },
    payments: {
      fetch: async (paymentId) => ({
        id: paymentId,
        order_id: "order_test_" + mockOrderSeq,
        currency: "INR",
        amount: mockAmount,
        status: "captured",
        captured: true,
        amount_refunded: 0,
      }),
    },
  });
  const setupCode = randomUUID(),
    testPassword = randomUUID();
  const testEmail = "owner@example.test";
  process.env.LP_ADMIN_SETUP = JSON.stringify({
    email: testEmail,
    digest: createHash("sha256").update(setupCode).digest("hex"),
    expires: Date.now() + 60000,
  });
  endpoint = api(isolated);
  const owner = await setup("/admin", 390);
  await owner.getByText("Set up admin login").waitFor();
  await input(owner, "email", testEmail);
  await input(owner, "code", setupCode);
  await input(owner, "password", testPassword);
  await input(owner, "confirm", testPassword);
  await click(owner, "Create password and sign in");
  await owner.getByRole("heading", { name: "Overview" }).waitFor();
  await owner.reload();
  await owner.getByRole("heading", { name: "Overview" }).waitFor();
  await click(owner, "Sign out");
  await owner.getByText("Admin sign in").waitFor();
  await input(owner, "email", testEmail);
  await input(owner, "password", testPassword);
  await click(owner, "Sign in");
  await owner.getByRole("heading", { name: "Overview" }).waitFor();
  await owner.setViewportSize({ width: 1300, height: 900 });
  await click(owner, "Payments");
  await click(owner, "Enable Razorpay");
  await owner.getByText("Razorpay · Enabled").waitFor();
  await click(owner, "Offline orders");
  await owner.getByText("Offline orders · Open · Online orders · Paused").waitFor();
  await click(owner, "Add Bun Parotta · Veg Curry");
  await click(owner, "Review order · ₹69");
  await click(owner, "Checkout");
  await owner.locator("dialog .choices button").first().waitFor();
  assert.deepEqual(
    await owner.locator("dialog .choices button").allTextContents(),
    ["Cash at stall", "UPI QR"],
  );
  await click(owner, "Place order · ₹69");
  await owner.locator(".receipt h3").waitFor();
  assert.match(await owner.locator(".receipt h3").innerText(), /^PAY-/);
  await owner.getByRole("dialog").getByText("Accept cash & confirm").click();
  await owner.locator(".receipt").getByText("LP-0001").waitFor();
  await click(owner, "Close");
  await owner.setViewportSize({ width: 360, height: 800 });
  assert.equal(
    await owner.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await owner.setViewportSize({ width: 1300, height: 900 });
  await click(owner, "Overview");
  await owner.getByRole("switch", { name: "Online orders" }).click();
  await owner.getByText("Online orders", { exact: true }).waitFor();
  assert.equal((await isolated.get("settings/store")).open, true);
  const signature = createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update("order_test_1|pay_test_1")
    .digest("hex");
  const customer = await setup("/", 390, async (p) => {
    await p.route("https://checkout.razorpay.com/v1/checkout.js", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `window.Razorpay=class {
          constructor(options){this.options=options;this.events={}}
          on(ev,cb){this.events[ev]=cb}
          open(){
            const opts=this.options;
            if(document.querySelector("dialog[open]") || opts.order_id!=="order_test_1" || opts.amount!==6900) throw Error("Invalid checkout");
            opts.handler({razorpay_payment_id:"pay_test_1",razorpay_order_id:"order_test_1",razorpay_signature:"${signature}"});
          }
        }`,
      }),
    );
  });
  try {
    await click(customer, "Add Bun Parotta · Veg Curry");
    await customer.locator(".cart-toggle").click();
    await click(customer, "Checkout");
    await customer.locator("dialog .choices button").first().waitFor();
    assert.deepEqual(
      await customer.locator("dialog .choices button").allTextContents(),
      ["Razorpay"],
    );
    await input(customer, "name", "Online Buyer");
    await input(customer, "mobile", "9000000000");
    await click(customer, "Pay with Razorpay · ₹69");
    await customer.locator(".receipt").getByText("LP-0002").waitFor();
    assert.equal((await isolated.list("order_ids")).length, 2);
  } finally {
    await customer.close();
  }
  console.log(
    "Offline cash/UPI only, online Razorpay Standard Checkout only, mobile layout and sequential receipts passed",
  );
  await owner.close();
  delete process.env.LP_ADMIN_SETUP;
  const dbCfg = await db.get("settings/store");
  await db.tx(async (t) =>
    t.put("settings/store", { ...dbCfg, online: true }),
  );
  endpoint = api(db);
  console.log("Owner setup, sign-in, session persistence and sign-out passed");
  const store = await setup("/", 390, async (p) => {
    await p.route("https://checkout.razorpay.com/v1/checkout.js", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `window.Razorpay=class {
          constructor(options){this.options=options;this.events={}}
          on(ev,cb){this.events[ev]=cb}
          open(){
            const opts=this.options;
            if(window.__dismissRazorpay){ opts.modal?.ondismiss?.(); return; }
            if(window.__failRazorpay){ this.events["payment.failed"]?.({error:{description:"Card declined"}}); return; }
            opts.handler({razorpay_payment_id:"pay_db_" + opts.order_id,razorpay_order_id:opts.order_id,razorpay_signature:""});
          }
        }`,
      }),
    );
  });
  const admin = await setup("/admin");
  const kitchen = await setup("/kitchen");
  await store.locator(".card").first().waitFor();
  const checkStall = async (section) => {
    assert.equal(
      await section.locator(".stall-name > :first-child").innerText(),
      "Oru Parotta",
    );
    assert.equal(
      await section.locator('.stall-name > span[lang="te"]').innerText(),
      "# పరోటా అంటే ఇదే రా",
    );
  };
  assert.equal(
    await store.locator(".topbar .brand").innerText(),
    "LIVE PAROTTA",
  );
  await checkStall(store.locator(".hero"));
  const heroTitle = store.locator(".hero .stall-name h1");
  const heroBoxA = await heroTitle.boundingBox();
  const heroFont = await heroTitle.evaluate((el) =>
    parseFloat(getComputedStyle(el).fontSize),
  );
  assert(heroFont >= 40, `Expected big Oru Parotta title, got ${heroFont}px`);
  await store.waitForTimeout(350);
  const heroBoxB = await heroTitle.boundingBox();
  assert(
    heroBoxA &&
      heroBoxB &&
      (Math.abs(heroBoxA.x - heroBoxB.x) > 0.2 ||
        Math.abs(heroBoxA.y - heroBoxB.y) > 0.2),
    "Expected Oru Parotta title to be moving",
  );
  assert.equal(
    await store.locator(".hero .roman-tagline").innerText(),
    "Parotta anta idhee ra",
  );
  await click(store, "Stall Info");
  await checkStall(store.getByRole("dialog", { name: "Stall Info" }));
  await click(store, "Close");
  const previewTicket = store.getByRole("button", {
    name: "View Colours 2027 Gold Ticket poster",
  });
  const poster = previewTicket.locator("img");
  await poster.evaluate((img) => img.decode());
  const photo = await poster.boundingBox();
  assert(Math.abs(photo.height - (photo.width * 941) / 1672) < 1);
  const banner = await previewTicket.boundingBox();
  const firstDish = await store.locator(".card").first().boundingBox();
  assert(banner.y + banner.height <= firstDish.y);
  await previewTicket.click();
  await store.getByRole("dialog", { name: "Gold Ticket poster" }).waitFor();
  const viewer = store.locator(".ticket-viewer");
  const fits = (el) => el.scrollWidth === el.clientWidth;
  assert(await viewer.evaluate(fits));
  await click(store, "Zoom in");
  assert(!(await viewer.evaluate(fits)));
  await click(store, "Fit to screen");
  assert(await viewer.evaluate(fits));
  await click(store, "Close");
  assert.doesNotMatch(
    await store.locator("#menu").innerText(),
    /Drinks|Filter Coffee|Fresh Lime Soda|Classic Parotta|Combos|Sides|\d+ available/i,
  );
  await store.locator(".hero-tag").getByText("Explore different types of Parotta").waitFor();
  assert.deepEqual(await store.locator(".card h3").allTextContents(), [
    "Bun Parotta",
    "Killi Parotta",
    "Kuthu Parotta",
    "Nool Parotta",
    "Gopi Parotta",
    "Formal Parotta",
  ]);
  assert.deepEqual(
    await store.locator(".curry-choice .price").allTextContents(),
    ["₹69", "₹79", "₹199", "₹199", "₹149", "₹149", "₹129", "₹129"],
  );
  assert.deepEqual(
    await store.locator(".card-body > .row .price").allTextContents(),
    ["₹89", "₹89"],
  );
  const vegSwitch = store.getByRole("switch", { name: "Veg only" });
  await vegSwitch.click();
  assert.equal(await store.locator(".curry-choice").count(), 4);
  assert.equal(
    await store.getByText("Non-Veg Curry", { exact: true }).count(),
    0,
  );
  await vegSwitch.click();
  const search = store.getByRole("searchbox");
  await search.fill("non veg");
  assert.equal(await store.locator(".curry-choice").count(), 4);
  assert.equal(await store.getByText("Veg Curry", { exact: true }).count(), 0);
  await search.fill("veg curry");
  assert.equal(await store.locator(".curry-choice").count(), 4);
  assert.equal(
    await store.getByText("Non-Veg Curry", { exact: true }).count(),
    0,
  );
  await search.clear();
  await click(store, "Add Killi Parotta · Veg Curry");
  await click(store, "Add Killi Parotta · Non-Veg Curry");
  await store.locator(".cart-toggle").click();
  assert.equal(await store.locator("dialog strong span").innerText(), "₹398");
  await click(store, "Remove one Killi Parotta · Veg Curry");
  await click(store, "Remove one Killi Parotta · Non-Veg Curry");
  await click(store, "Close");
  await click(store, "Save Bun Parotta");
  await click(store, "Saved");
  assert.equal(await store.locator(".card").count(), 1);
  await click(store, "Unsave Bun Parotta");
  await click(store, "All Items");
  await click(store, "Add Bun Parotta · Veg Curry");
  await store.locator(".cart-toggle").click();
  await click(store, "Checkout");
  await store.locator("dialog .choices button").first().waitFor();
  assert.deepEqual(
    await store.locator("dialog .choices button").allTextContents(),
    ["Razorpay"],
  );
  await input(store, "name", "Demo Customer");
  await input(store, "mobile", "9000000000");
  await store.route("**/api/create-order", async (route) => {
    const response = await route.fetch();
    const opts = await response.json();
    const sig = createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(opts.order_id + "|pay_db_" + opts.order_id)
      .digest("hex");
    await store.evaluate((s) => {
      window.__sig = s;
    }, sig);
    return route.fulfill({ json: opts });
  });
  await store.route("**/api/verify-payment", async (route) => {
    const req = route.request().postDataJSON();
    const sig = await store.evaluate(() => window.__sig);
    return route.continue({
      postData: JSON.stringify({ ...req, razorpay_signature: sig }),
    });
  });
  await store.evaluate(() => {
    window.__dismissRazorpay = true;
  });
  await store.locator("dialog .primary").click();
  await store.getByText("Pay ₹69 with Razorpay").waitFor();
  await store.getByText("Payment cancelled. You can retry payment below.").waitFor();
  const pending = await store.locator(".receipt h3").innerText();
  await checkStall(store.locator(".receipt"));
  assert.equal(pending, "PAY-0001");
  assert.equal(await store.locator(".receipt .qr").count(), 0);
  await store.evaluate(() => {
    window.__dismissRazorpay = false;
    window.__failRazorpay = true;
  });
  await click(store, "Pay ₹69 with Razorpay");
  await store.getByText("Card declined").waitFor();
  await store.evaluate(() => {
    window.__failRazorpay = false;
  });
  await click(store, "Pay ₹69 with Razorpay");
  await store.getByText("Order ID", { exact: true }).waitFor();
  const id = await store.locator(".receipt h3").innerText();
  const code = (await store.locator(".receipt .qr b").innerText()).slice(-8);
  const collectionQR = await store.locator(".receipt .qr").screenshot();
  assert.equal(id, "LP-0001");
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
  assert.equal(await store.locator(".receipt .qr").count(), 0);
  await click(store, "Track another order");
  await store.getByRole("button", { name: id }).waitFor();
  await input(store, "id", "#lp - 1");
  await input(store, "mobile", "9000000001");
  await click(store, "Track order");
  await store.getByText(/Check your order ID/).waitFor();
  assert.equal(await store.locator(".receipt").count(), 0);
  await input(store, "mobile", "9000000000");
  await click(store, "Track order");
  await store.getByText("Completed", { exact: true }).waitFor();
  assert.equal(await store.locator(".receipt h3").innerText(), id);
  await click(store, "Close");
  console.log("Online Razorpay checkout, kitchen and collection passed");
  await click(store, "Add Bun Parotta · Non-Veg Curry");
  await store.locator(".cart-toggle").click();
  const cart = store.getByRole("dialog", { name: "Your cart" });
  const tokenRow = cart.getByRole("group", { name: "Lucky Dip Tokens" });
  assert.doesNotMatch(
    await cart.innerText(),
    /Lucky Dip · Free|Add Lucky Dip/i,
  );
  assert.match(await tokenRow.innerText(), /Lucky Dip Tokens · ₹50 each/);
  assert.match(
    await tokenRow.locator("xpath=preceding-sibling::*[1]").innerText(),
    /Extra Parotta/,
  );
  assert.ok(
    await tokenRow.getByLabel("Remove one Lucky Dip Token").isDisabled(),
  );
  await click(store, "Add one Lucky Dip Token");
  await click(store, "Add one Lucky Dip Token");
  await click(store, "Remove one Lucky Dip Token");
  assert.equal(await tokenRow.locator(".qty").innerText(), "1");
  assert.equal(await cart.locator("strong span").innerText(), "₹129");
  assert.equal(
    await cart.getByRole("button", { name: /checkout/i }).count(),
    1,
  );
  await click(store, "Checkout");
  await store.getByText("Lucky Dip Token · #1303", { exact: true }).waitFor();
  await store
    .locator("dialog")
    .getByText("1 × Bun Parotta · Non-Veg Curry")
    .waitFor();
  await store
    .locator("dialog")
    .getByText("1 × Lucky Dip Token", { exact: true })
    .waitFor();
  await store
    .getByText("Pay with Razorpay · ₹129", { exact: true })
    .waitFor();
  await click(store, "Back to cart");
  await cart.getByText("Bun Parotta · Non-Veg Curry").waitFor();
  await click(store, "Remove one Lucky Dip Token");
  await click(store, "Remove one Bun Parotta · Non-Veg Curry");
  await click(store, "Close");
  // Place combined food + token offline order via UPI QR in Offline orders.
  await click(admin, "Offline orders");
  await click(admin, "Add Bun Parotta · Non-Veg Curry");
  await click(admin, "Tokens");
  await admin
    .getByRole("heading", { name: "Sell Lucky Dip Tokens", exact: true })
    .waitFor();
  const numbers = Array.from({ length: 98 }, (_, i) => String(1303 + i));
  assert.deepEqual(
    await admin.locator(".tokens button").allTextContents(),
    numbers,
  );
  await click(admin, "1303");
  await click(admin, "1400");
  assert.equal(await admin.locator(".token-sum strong").innerText(), "₹100");
  await click(admin, "Review cart · ₹179");
  await click(admin, "Checkout");
  await admin
    .getByRole("dialog", { name: "Checkout", exact: true })
    .getByText("₹100", { exact: true })
    .first()
    .waitFor();
  assert.deepEqual(
    await admin.locator("dialog .choices button").allTextContents(),
    ["Cash at stall", "UPI QR"],
  );
  await admin.getByText("Lucky Dip Tokens · #1303, #1400").waitFor();
  await click(admin, "UPI QR");
  await admin.locator("dialog .qr").getByText(/₹179/).waitFor();
  await input(admin, "reference", "DEMO1000001");
  await click(admin, "Place order · ₹179");
  await admin
    .locator(".receipt")
    .getByText("Under verification", { exact: true })
    .waitFor();
  const ref2 = await admin.locator(".receipt h3").innerText();
  assert.equal(ref2, "PAY-0002");
  await click(admin, "Close");
  await admin
    .locator("article")
    .filter({ hasText: ref2 })
    .getByText(/₹179/)
    .waitFor();
  await admin
    .locator("article")
    .filter({ hasText: ref2 })
    .getByText("Verify & confirm")
    .click();
  const id2 = "LP-0002";
  await admin.locator("article").filter({ hasText: id2 }).waitFor();
  const mixedTicket = kitchen.locator("article").filter({ hasText: id2 });
  await mixedTicket.getByText("1 × Bun Parotta · Non-Veg Curry").waitFor();
  assert.doesNotMatch(await mixedTicket.innerText(), /Token|1303|1400|₹/);
  console.log(
    "Combined food and token offline UPI payment and food-only kitchen ticket passed",
  );
  // Customer token-only online checkout via Razorpay (dismissed -> pending reservation).
  await click(store, "Lucky Dip Tokens");
  await store
    .getByRole("heading", { name: "Lucky Dip Tokens", exact: true })
    .waitFor();
  await store.locator(".tokens button").first().waitFor();
  assert.equal(await previewTicket.count(), 0);
  assert.equal(new URL(store.url()).pathname, "/tokens");
  await click(store, "1304");
  for (let i = 1; i < 10; i++) await click(store, "Next available");
  await click(store, "Review cart · ₹500");
  await store.evaluate(() => {
    window.__dismissRazorpay = true;
  });
  await click(store, "Checkout");
  await store.getByText("10 × Lucky Dip Tokens", { exact: true }).waitFor();
  assert.doesNotMatch(
    await store.locator("dialog").innerText(),
    /Bun Parotta · Non-Veg Curry|Kitchen note|Pickup time/,
  );
  await store.getByText(/Lucky Dip Tokens · #1304, #1305, .*#1313/).waitFor();
  await input(store, "name", "Token Customer");
  await input(store, "mobile", "9000000000");
  await click(store, "Pay with Razorpay · ₹500");
  await store
    .locator(".receipt")
    .getByText(/Lucky Dip Tokens · Reserved for verification/)
    .waitFor();
  await click(store, "Close");
  await store.locator(".cart-toggle").click();
  await cart.getByText("Your cart is empty").waitFor();
  assert.equal(await tokenRow.locator(".qty").innerText(), "0");
  await click(store, "Add one Lucky Dip Token");
  await click(store, "Checkout");
  await store.getByText("Lucky Dip Token · #1314", { exact: true }).waitFor();
  await click(store, "Back to cart");
  await click(store, "Remove one Lucky Dip Token");
  await cart.getByText("Your cart is empty").waitFor();
  console.log("Token-only checkout, quantity limits and availability passed");
  // Load the released numbers before the next walk-in, independent of polling.
  await admin.reload();
  await click(admin, "Live orders");
  await admin.getByRole("tablist", { name: "Live order views" }).waitFor();
  await click(admin, "Offline orders");
  await click(admin, "Add Bun Parotta · Veg Curry");
  await click(admin, "Tokens");
  await click(admin, "1314");
  await click(admin, "Review cart · ₹119");
  await click(admin, "Checkout");
  await admin.getByText("Lucky Dip Token · #1314", { exact: true }).waitFor();
  await admin.getByText("Place order · ₹119", { exact: true }).waitFor();
  await click(admin, "Back to cart");
  await click(admin, "Remove one Lucky Dip Token");
  await click(admin, "Remove one Bun Parotta · Veg Curry");
  await click(admin, "Close");
  await click(admin, "Close");
  await click(admin, "Lucky Dip Tokens");
  await admin
    .getByRole("heading", { name: "Lucky Dip Tokens · ₹50 each" })
    .waitFor();
  await admin.locator(".tokens span").first().waitFor();
  await admin.getByText("Collected after refunds · ₹100").waitFor();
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
  await click(admin, "Share management");
  for (const [name, amount] of [
    ["Partner A", "300"],
    ["Partner B", "100"],
  ]) {
    await click(admin, "Add partner");
    await input(admin, "name", name);
    await input(admin, "amount", amount);
    await click(admin, "Save partner");
    await admin.locator(".partner-row").filter({ hasText: name }).waitFor();
  }
  const partnerA = admin
    .locator(".partner-row")
    .filter({ hasText: "Partner A" });
  await partnerA.getByText("75.00% share").waitFor();
  await partnerA.getByRole("button", { name: "Edit", exact: true }).click();
  await input(admin, "name", "Partner Alpha");
  await click(admin, "Save partner");
  await admin.locator(".partner-row").filter({ hasText: "Partner Alpha" }).waitFor();
  await admin
    .locator(".partner-row")
    .filter({ hasText: "Partner Alpha" })
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await input(admin, "name", "Partner A");
  await click(admin, "Save partner");
  await partnerA.getByText("75.00% share").waitFor();
  await click(admin, "Expenses");
  await input(admin, "category", "Packaging Tape");
  await admin
    .locator('select[name="partnerId"]')
    .selectOption({ label: "Partner A" });
  await input(admin, "amount", "2.50");
  await input(admin, "note", "Test packaging");
  await click(admin, "Record expense");
  await admin.getByText("Packaging Tape").last().waitFor();
  await admin.getByText("Test packaging").last().waitFor();
  await admin.getByText("Paid by Partner A").waitFor();
  await click(admin, "Share management");
  await partnerA.getByText("Record reimbursement").click();
  await input(admin, "amount", "2.50");
  await click(admin, "Save entry");
  await admin.getByText("Expense reimbursement recorded").waitFor();
  await partnerA.getByText("Record payout").click();
  await input(admin, "amount", "10");
  await click(admin, "Save entry");
  await admin.getByText("Profit payout recorded").waitFor();
  await admin.setViewportSize({ width: 375, height: 800 });
  assert.equal(
    await admin.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    ),
    false,
  );
  await admin.setViewportSize({ width: 1300, height: 900 });
  console.log(
    "Mobile share management, investment ratios, partner expenses, reimbursement and payout passed",
  );
  await click(admin, "Reports");
  await admin
    .locator(".metrics")
    .getByText("₹245.50", { exact: true })
    .waitFor();
  await click(admin, "Website settings");
  await admin.locator(".qr").waitFor();
  await checkStall(admin.locator(".qr"));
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
  razorpayTransport.createClient = origCreateClient;
  globalThis.fetch = initialFetch;
  delete process.env.RAZORPAY_KEY_SECRET;
  delete process.env.RAZORPAY_KEY_ID;
  await browser?.close();
  await server.close();
}
