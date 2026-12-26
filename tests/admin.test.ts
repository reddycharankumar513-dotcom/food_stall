import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { api } from "../server/http.js";
import { memory } from "../server/store.js";
import { seedDemo } from "../server/demo.js";
import { board, manage } from "../server/management.js";
import { shareSummary } from "../src/partnerLedger.js";
import type {
  Order,
  PartnerEntry,
  Partner,
  Expense,
  Staff,
} from "../src/model.js";

test("first admin must have the one-time code, then a valid session, and sign-out revokes it", async (t) => {
  const db = { ...memory(), ownerLogin: true, demo: false };
  await seedDemo(db);
  const code = randomUUID();
  const email = "owner@example.test";
  const password = randomUUID();
  const invitation = {
    email,
    digest: createHash("sha256").update(code).digest("hex"),
    expires: Date.now() + 60000,
  };
  process.env.LP_ADMIN_SETUP = JSON.stringify(invitation);
  t.after(() => {
    delete process.env.LP_ADMIN_SETUP;
  });
  const server = createServer(api(db));
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const post = (action: string, fields: object = {}, cookie = "") =>
    fetch("http://127.0.0.1:" + addr.port + "/api/stall", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ action, ...fields }),
    });
  const activation = { email, password, code };
  const session = await (await post("staffSession")).json();
  assert.deepEqual(session, { mode: "activate" });
  assert.equal((await post("board")).status, 401);
  assert.equal(
    (await post("ownerActivate", { ...activation, code: "invalid" })).status,
    401,
  );
  assert.equal(
    (
      await post("ownerActivate", {
        ...activation,
        email: "other@example.test",
      })
    ).status,
    401,
  );
  assert.equal((await db.list("users")).length, 0);
  const pair = await Promise.all([
    post("ownerActivate", activation),
    post("ownerActivate", activation),
  ]);
  const ok = pair.find((r) => r.ok);
  assert(ok);
  assert.equal(pair.filter((r) => r.status === 409).length, 1);
  const header = ok.headers.get("set-cookie")!;
  for (const flag of [
    "__Host-",
    "HttpOnly",
    "Secure",
    "SameSite=Strict",
    "Path=/",
  ])
    assert(header.includes(flag));
  const cookie = header.split(";")[0];
  const result = await (await post("board", {}, cookie)).json();
  assert.equal(result.me.role, "admin");
  const record = await db.get<{ hash: string; salt: string }>(
    "admin_login/owner",
  );
  assert(record);
  for (const secret of [
    code,
    password,
    record.hash,
    record.salt,
    cookie.split("=")[1],
  ])
    assert(!JSON.stringify(result).includes(secret));
  for (const secret of [code, password, cookie.split("=")[1]])
    assert(!JSON.stringify(record).includes(secret));
  assert.equal((await post("ownerLogout", {}, cookie)).status, 200);
  assert.equal((await post("board", {}, cookie)).status, 401);
  delete process.env.LP_ADMIN_SETUP;
  assert.deepEqual(await (await post("staffSession")).json(), {
    mode: "login",
  });
  assert.equal(
    (await post("ownerLogin", { email, password: randomUUID() })).status,
    401,
  );
  assert.equal((await post("ownerLogin", { email, password })).status, 200);
  assert.equal((await post("ownerLogin", { email, password })).status, 429);
});

test("owner can change password, rotating session and revoking prior sessions", async (t) => {
  const db = { ...memory(), ownerLogin: true, demo: false };
  await seedDemo(db);
  const code = randomUUID();
  const email = "owner@example.test";
  const password = "initial-password-123";
  const nextPassword = "updated-password-456";
  process.env.LP_ADMIN_SETUP = JSON.stringify({
    email,
    digest: createHash("sha256").update(code).digest("hex"),
    expires: Date.now() + 60000,
  });
  t.after(() => {
    delete process.env.LP_ADMIN_SETUP;
  });
  const server = createServer(api(db));
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const post = (action: string, fields: object = {}, cookie = "") =>
    fetch("http://127.0.0.1:" + addr.port + "/api/stall", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ action, ...fields }),
    });

  const activated = await post("ownerActivate", { email, password, code });
  assert.equal(activated.status, 200);
  const oldCookie = activated.headers.get("set-cookie")!.split(";")[0];

  assert.equal(
    (
      await post(
        "ownerChangePassword",
        { currentPassword: "wrong-password-123", newPassword: nextPassword },
        oldCookie,
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await post(
        "ownerChangePassword",
        { currentPassword: password, newPassword: "short" },
        oldCookie,
      )
    ).status,
    400,
  );
  const changed = await post(
    "ownerChangePassword",
    { currentPassword: password, newPassword: nextPassword },
    oldCookie,
  );
  assert.equal(changed.status, 200);
  const newCookie = changed.headers.get("set-cookie")!.split(";")[0];
  assert.notEqual(newCookie, oldCookie);

  assert.equal((await post("board", {}, oldCookie)).status, 401);
  const boardRes = await post("board", {}, newCookie);
  assert.equal(boardRes.status, 200);
  const boardJson = await boardRes.json();
  assert.equal(boardJson.ownerLogin, true);
  assert(!JSON.stringify(boardJson).includes(nextPassword));

  assert.equal((await post("ownerLogin", { email, password })).status, 401);
  assert.equal(
    (await post("ownerLogin", { email, password: nextPassword })).status,
    200,
  );
});

test("ownerChangePassword rejects unauthenticated callers", async (t) => {
  const db = { ...memory(), ownerLogin: true, demo: false };
  await seedDemo(db);
  const server = createServer(api(db));
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const response = await fetch("http://127.0.0.1:" + addr.port + "/api/stall", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "ownerChangePassword",
      currentPassword: "initial-password-123",
      newPassword: "updated-password-456",
    }),
  });
  assert.equal(response.status, 401);
});

test("investments weight profit and shared costs, with atomic reimbursement and payout limits", async () => {
  const db = memory();
  await seedDemo(db);
  const admin: Staff = {
    id: "admin",
    role: "admin",
    email: "staff@example.test",
    active: true,
  };
  const cashier: Staff = { ...admin, role: "cashier" };
  const write = (action: string, body: object, user = admin) =>
    manage(db, user, action, body, Date.now(), async () => "");
  const a = randomUUID(),
    b = randomUUID();
  const initial = { key: a, name: "Partner A", amount: 30000 };
  await assert.rejects(write("partner", initial, cashier), /Administrator/);
  await write("partner", initial);
  await write("partner", initial);
  await write("partner", { key: b, name: "Partner B", amount: 10000 });
  const expense = {
    key: randomUUID(),
    category: "Gas",
    partnerId: a,
    amount: 2000,
    note: "Test",
  };
  await write("expense", expense);
  await write("expense", expense);
  const balances = async () =>
    shareSummary(
      await db.list<Order>("orders"),
      await db.list<Expense>("expenses"),
      await db.list<Partner>("partners"),
      await db.list<PartnerEntry>("partner_entries"),
    );
  const payout = () => ({
    partnerId: b,
    key: randomUUID(),
    kind: "payout",
    amount: 2000,
    note: "Recorded",
  });
  await assert.rejects(write("partnerEntry", payout()), /profit/);
  await db.tx(async (tx) => {
    tx.put("orders/test", {
      total: 10001,
      paidAt: 1,
      lines: [],
      method: "cash",
    });
    tx.put("orders/refund", {
      total: 5000,
      paidAt: 1,
      refundedAt: 2,
      lines: [],
      method: "cash",
    });
  });
  let x = await balances();
  assert.equal(x.invested, 40000);
  assert.equal(x.profit, 8001);
  const first = x.rows.find((p) => p.id === a)!;
  assert.equal(first.due, 2000);
  assert.equal(first.percent, 75);
  assert.equal(first.expenseShare, 1500);
  assert.equal(first.earned, 6001);
  assert.equal(
    x.rows.reduce((s, p) => s + p.earned, 0),
    8001,
  );
  const refund = { ...payout(), partnerId: a, kind: "reimbursement" };
  await write("partnerEntry", refund);
  await write("partnerEntry", refund);
  await assert.rejects(
    write("partnerEntry", { ...refund, key: randomUUID() }),
    /expense balance/,
  );
  const attempts = await Promise.allSettled([
    write("partnerEntry", payout()),
    write("partnerEntry", payout()),
  ]);
  assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
  x = await balances();
  assert.equal(x.due, 0);
  assert.equal(x.paid, 2000);
  assert.equal(x.profit, 8001);
  await write("partnerEntry", {
    ...payout(),
    kind: "investment",
    amount: 20000,
  });
  assert.equal((await balances()).rows.find((p) => p.id === b)?.percent, 50);
  await write("editPartner", { id: b, name: "Partner Beta" });
  await assert.rejects(
    write("editPartner", { id: b, name: "partner a" }),
    /already on the list/,
  );
  assert.equal(
    (await balances()).rows.find((p) => p.id === b)?.name,
    "Partner Beta",
  );
  await write("editPartnerEntry", {
    id: a,
    amount: 40000,
    note: "Updated opening",
  });
  assert.equal(
    (await balances()).rows.find((p) => p.id === a)?.investment,
    40000,
  );
  await write("expense", {
    key: randomUUID(),
    category: "Custom Stall Repair",
    partnerId: "",
    amount: 100,
    note: "Free-text category",
  });
  const limited = await board(db, cashier);
  assert("partners" in limited);
  assert.deepEqual(limited.partners, []);
  assert.deepEqual(limited.partnerEntries, []);
  assert.deepEqual(limited.expenses, []);
});
