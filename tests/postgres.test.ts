import assert from "node:assert/strict";
import { randomUUID, X509Certificate } from "node:crypto";
import { Client } from "pg";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { api } from "../server/http.js";
import { catalog } from "../server/management.js";
import { place, reserve, updateOrder } from "../server/orders.js";
import {
  createPool,
  postgresConfig,
  postgresStore,
} from "../server/postgres.js";
import { supabaseRoot } from "../server/supabase-root.js";
import type { Staff } from "../src/model.js";

test("Prisma uses the dedicated pool and never falls back to the old database in production", () => {
  const old = {
    SUPABASE_DB_URL: "postgres://example.supabase.co/postgres",
    VERCEL_ENV: "production",
  };
  const direct = "postgres://db.prisma.io/postgres";
  const pooled = "postgres://pooled.db.prisma.io/postgres";
  assert.equal(postgresConfig(old), undefined);
  assert.equal(postgresConfig({ ...old, LP_MODE: "prisma" }), undefined);
  assert.deepEqual(postgresConfig({ ...old, LP_DATABASE_URL: direct }), {
    provider: "prisma",
    url: direct,
  });
  const linked = {
    ...old,
    LP_DATABASE_URL: direct,
    LP_DATABASE_URL_POOLED: pooled,
  };
  assert.deepEqual(postgresConfig(linked), { provider: "prisma", url: pooled });
  assert.deepEqual(postgresConfig({ ...linked, LP_MODE: "supabase" }), {
    provider: "supabase",
    url: old.SUPABASE_DB_URL,
  });
});

test("pg keeps strict TLS and scopes the Supabase CA to database hosts", async () => {
  const root = new X509Certificate(supabaseRoot);
  assert(root.ca);
  assert.equal(
    root.fingerprint256,
    "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA",
  );
  for (const [host, expected] of [
    ["aws-1-eu-west-1.pooler.supabase.com", supabaseRoot],
    ["db.example.supabase.co", supabaseRoot],
    ["pooled.db.prisma.io", undefined],
    ["db.prisma.io", undefined],
    ["aws-1-eu-west-1.pooler.supabase.com.example.org", undefined],
  ] as const) {
    const pool = createPool(
      `postgres://${host}:6543/postgres?ssl=no-verify&sslmode=disable&sslrootcert=ignore`,
    );
    // Exercise pg's URL parsing without opening a network connection.
    const client = new Client(pool.options);
    assert.deepEqual(client.ssl, { rejectUnauthorized: true, ca: expected });
    await pool.end();
  }
  assert.throws(() => createPool("postgres://localhost/db?host=example.org"));
});

const connection = process.env.LP_TEST_DATABASE_URL;
test(
  "Prisma starts fresh, isolates old data, persists orders and serializes concurrent reservations",
  { skip: !connection },
  async (t) => {
    const url = new URL(connection!);
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(url.pathname, "/lp_integration");
    assert.equal(url.search, "");
    const pool = createPool(connection!);
    t.after(async () => {
      await pool.end();
    });
    const uid = randomUUID();
    process.env.SUPABASE_ADMIN_UID = uid;
    await pool.query(`
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz);
  `);
    await pool.query(
      "insert into auth.users values ($1, 'owner@example.test', now(), null, null)",
      [uid],
    );
    const previous = await postgresStore(pool, "supabase");
    const admin = await previous.get<Staff>("users/" + uid);
    assert.equal(admin?.role, "admin");
    assert.equal(await previous.staffAuth!.find("owner@example.test"), uid);
    assert.equal(
      await previous.staffAuth!.find("stranger@example.test"),
      undefined,
    );
    // Separate schemas in the disposable loopback database simulate a cutover.
    await previous.tx(async (tx) => tx.put("settings/sequence", { n: 375 }));
    await pool.query(
      "alter schema live_paroto rename to previous_stall; alter schema auth rename to previous_auth",
    );
    // Only the disposable loopback fixture gets this unprivileged test role.
    await pool.query(
      "create role lp_test_writer nologin; grant usage, create on schema public to lp_test_writer",
    );
    // A failed pool.query discards its connection, so restrict every new session.
    const limited = new URL(connection!);
    limited.searchParams.set("options", "-c role=lp_test_writer");
    const restricted = createPool(limited.toString());
    try {
      await assert.rejects(restricted.query("create schema live_paroto"), {
        code: "42501",
      });
      const fresh = await postgresStore(restricted, "prisma");
      assert.equal((await catalog(fresh)).items.length, 13);
      assert.equal(
        (
          await restricted.query(
            "select tableowner from pg_tables where schemaname='public' and tablename='live_paroto_documents'",
          )
        ).rows[0].tableowner,
        "lp_test_writer",
      );
    } finally {
      await restricted.end();
    }
    const db = await postgresStore(pool, "prisma");
    assert.deepEqual(await db.list("users"), []);
    assert.deepEqual(await db.list("orders"), []);
    assert.equal(await db.get("settings/sequence"), undefined);
    const initial = await catalog(db);
    assert.equal(initial.demo, false);
    assert.equal(initial.config.open, false);
    const bun = initial.items.find((item) => item.id === "bun-veg")!;
    assert.equal(bun.stock, 0);
  await db.tx(async (tx) => {
    tx.put("settings/store", {
      ...initial.config,
      open: true,
      offlineOpen: true,
    });
    tx.put("menu_items/bun-veg", { ...bun, stock: 1 });
  });
  const now = Date.now();
  const orderReq = {
    total: 6900,
    items: [{ id: "bun-veg", qty: 1 }],
  };
  const attempts = await Promise.allSettled(
    [1, 2].map(() => reserve(db, { ...orderReq, key: randomUUID() }, now, admin!)),
  );
  assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
  const success = attempts.find((r) => r.status === "fulfilled");
  assert(success?.status === "fulfilled");
  const hold = success.value;
  assert.equal((await db.list("holds", ["expires", "<=", now])).length, 0);
  assert.equal(
    (await db.list("holds", ["expires", "<=", hold.expires])).length,
    1,
  );
  const order = await place(
    db,
    {
      key: hold.id,
      name: "Test",
      mobile: "9000000000",
      pickup: "",
      instructions: "",
      method: "cash",
      proof: "",
      reference: "",
      walkIn: true,
    },
    now,
    admin!,
  );
    assert.equal(order.orderId, undefined);
    const approved = await Promise.all(
      [1, 2].map(() =>
        updateOrder(db, { id: order.id, op: "approve" }, now, admin!),
      ),
    );
    assert.equal(approved[0].orderId, "LP0001");
    assert.deepEqual(approved[0], approved[1]);
    const again = await postgresStore(pool, "prisma");
    assert.deepEqual(await again.get("order_ids/LP0001"), { order: order.id });
    const data = await catalog(again);
    assert.equal(data.items.find((i) => i.id === bun.id)?.stock, 0);
    assert.equal(
      (await again.list("orders", ["stage", "==", "Confirmed"])).length,
      1,
    );
    assert.equal((await again.list("holds")).length, 0);
    await assert.rejects(
      again.tx(async (tx) => {
        tx.remove("settings/store");
        throw new Error("cancel");
      }),
      /cancel/,
    );
    assert.equal((await catalog(again)).config.open, true);
    assert.equal(
      (
        await pool.query(
          "select relrowsecurity from pg_class where oid='public.live_paroto_documents'::regclass",
        )
      ).rows[0].relrowsecurity,
      true,
    );

    // Run the real HTTP handler and Supabase Auth client with a local identity endpoint.
    const auth = createServer((req, res) => {
      if (
        req.url !== "/auth/v1/user" ||
        req.headers.authorization !== "Bearer confirmed-user"
      ) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Invalid session" }));
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          id: uid,
          email: "owner@example.test",
          email_confirmed_at: new Date().toISOString(),
        }),
      );
    });
    auth.listen(0, "127.0.0.1");
    await once(auth, "listening");
    t.after(() => {
      auth.close();
    });
    const address = auth.address();
    assert(address && typeof address !== "string");
    process.env.SUPABASE_URL = "http://127.0.0.1:" + address.port;
    process.env.SUPABASE_PUBLISHABLE_KEY = "test-public-key";
    process.env.LP_MODE = "prisma";
    process.env.LP_DATABASE_URL_POOLED = connection;
    process.env.SUPABASE_DB_URL = "postgres://127.0.0.1:1/unused";
    delete process.env.LP_ADMIN_UID;
    const app = createServer(api());
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    t.after(() => {
      app.close();
    });
    const local = app.address();
    assert(local && typeof local !== "string");
    const post = (action: string, token = "", fields: object = {}) =>
      fetch("http://127.0.0.1:" + local.port + "/api/stall", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify({ action, ...fields }),
      });
    const menu = await (await post("catalog")).json();
    assert.equal(menu.config.open, true);
    assert.equal((await post("board")).status, 401);
    assert.equal((await post("board", "bad-session")).status, 401);
    assert.equal((await post("board", "confirmed-user")).status, 403);
    assert.deepEqual(await db.list("users"), []);
    assert.equal(await db.staffAuth!.find("OWNER@example.test"), uid);
    process.env.LP_ADMIN_UID = uid;
    const board = await post("board", "confirmed-user");
    assert.equal(board.status, 200);
    const dashboard = await board.json();
    assert.equal(dashboard.me.id, uid);
    assert.equal(dashboard.orders[0].id, order.id);
    assert.equal(dashboard.orders[0].orderId, "LP0001");
    assert.deepEqual(
      (
        await pool.query(
          "select data from previous_stall.documents where path='settings/sequence'",
        )
      ).rows[0].data,
      { n: 375 },
    );
    for (const id of ["LP0001", " #lp - 1 ", "1", "PAY0001", "PAY-0001"]) {
      const result = await post("track", "", { id, mobile: order.mobile });
      assert.equal(result.status, 200);
      const receipt = await result.json();
      assert.equal(receipt.orderId, "LP0001");
      assert.equal(receipt.collection, approved[0].collection);
    }
    assert.equal(
      (await post("track", "", { id: "LP0001", mobile: "9000000001" })).status,
      404,
    );
    assert.equal(
      (await post("track", "", { id: "LP0001", key: randomUUID() })).status,
      404,
    );
    // Two cashiers on separate store instances confirm different receipts.
    const killi = menu.items.find((i: { id: string }) => i.id === "killi-veg")!;
    await db.tx(async (tx) =>
      tx.put("menu_items/killi-veg", { ...killi, stock: 4 }),
    );
    const sales = await Promise.all(
      [db, again].map(async (store) => {
        const h = await reserve(
          store,
          {
            key: randomUUID(),
            total: 19900,
            items: [{ id: "killi-veg", qty: 1 }],
          },
          now,
          admin!,
        );
        return place(
          store,
          {
            key: h.id,
            method: "cash",
            name: "Test",
            mobile: "9000000000",
            pickup: "",
            instructions: "",
            reference: "",
            proof: "",
            walkIn: true,
          },
          now,
          admin!,
        );
      }),
    );
    const confirmations = await Promise.all(
      sales.map((sale, i) =>
        updateOrder(
          i ? db : again,
          { id: sale.id, op: "approve" },
          now,
          admin!,
        ),
      ),
    );
    assert.deepEqual(confirmations.map((o) => o.orderId).sort(), [
      "LP0002",
      "LP0003",
    ]);
    for (const { id, orderId } of confirmations) {
      const response = await post("track", "", {
        id: orderId,
        mobile: "9000000000",
      });
      assert.equal((await response.json()).id, id);
    }
  },
);
