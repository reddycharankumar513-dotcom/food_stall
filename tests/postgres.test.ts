import assert from "node:assert/strict";
import { randomUUID, X509Certificate } from "node:crypto";
import { Client } from "pg";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { api } from "../server/http.js";
import { catalog } from "../server/management.js";
import { place, reserve, updateOrder } from "../server/orders.js";
import { createPool, postgresStore } from "../server/supabase.js";
import { supabaseRoot } from "../server/supabase-root.js";
import type { Staff } from "../src/model.js";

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
  "Supabase storage persists orders and serializes concurrent reservations",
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
    const db = await postgresStore(pool);
    const admin = await db.get<Staff>("users/" + uid);
    assert.equal(admin?.role, "admin");
    assert.equal(await db.staffAuth!.find("owner@example.test"), uid);
    assert.equal(await db.staffAuth!.find("stranger@example.test"), undefined);
    const initial = await catalog(db);
    assert.equal(initial.demo, false);
    assert.equal(initial.config.open, false);
    const bun = initial.items.find((item) => item.id === "bun-veg")!;
    assert.equal(bun.stock, 0);
    await db.tx(async (tx) => {
      tx.put("settings/store", { ...initial.config, open: true });
      tx.put("menu_items/bun-veg", { ...bun, stock: 2 });
    });
    const now = Date.now();
    const mixed = {
      kind: "mixed",
      tokens: [1303],
      total: 11900,
      items: [{ id: "bun-veg", qty: 1 }],
    };
    const attempts = await Promise.allSettled(
      [1, 2].map(() => reserve(db, { ...mixed, key: randomUUID() }, now)),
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
        walkIn: false,
      },
      now,
    );
    assert.equal(order.orderId, undefined);
    const approved = await Promise.all(
      [1, 2].map(() =>
        updateOrder(db, { id: order.id, op: "approve" }, now, admin!),
      ),
    );
    assert.equal(approved[0].orderId, "LP-0001");
    assert.deepEqual(approved[0], approved[1]);
    const again = await postgresStore(pool);
    assert.deepEqual(await again.get("order_ids/LP-0001"), { order: order.id });
    const data = await catalog(again);
    assert.equal(data.items.find((i) => i.id === bun.id)?.stock, 1);
    assert.equal(data.numberedTokens[0].state, "Allocated");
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
          "select relrowsecurity from pg_class where oid='live_paroto.documents'::regclass",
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
    process.env.SUPABASE_DB_URL = connection;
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
    assert.equal(menu.numberedTokens[0].state, "Allocated");
    assert.equal((await post("board")).status, 401);
    assert.equal((await post("board", "bad-session")).status, 401);
    const board = await post("board", "confirmed-user");
    assert.equal(board.status, 200);
    const dashboard = await board.json();
    assert.equal(dashboard.me.id, uid);
    assert.equal(dashboard.orders[0].id, order.id);
    assert.equal(dashboard.orders[0].orderId, "LP-0001");
    for (const id of ["LP-0001", " #lp - 1 ", "1", "PAY-0001"]) {
      const result = await post("track", "", { id, mobile: order.mobile });
      assert.equal(result.status, 200);
      const receipt = await result.json();
      assert.equal(receipt.orderId, "LP-0001");
      assert.equal(receipt.collection, approved[0].collection);
    }
    assert.equal(
      (await post("track", "", { id: "LP-0001", mobile: "9000000001" })).status,
      404,
    );
    assert.equal(
      (await post("track", "", { id: "LP-0001", key: randomUUID() })).status,
      404,
    );
    // Two cashiers on separate store instances confirm different receipts.
    const sales = await Promise.all(
      [db, again].map(async (store, i) => {
        const h = await reserve(
          store,
          {
            kind: "tokens",
            key: randomUUID(),
            total: 5000,
            tokens: [1304 + i],
          },
          now,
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
            walkIn: false,
          },
          now,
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
      "LP-0002",
      "LP-0003",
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
