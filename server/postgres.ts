import { Pool, type PoolClient, type QueryResult } from "pg";
import { supabaseRoot } from "./supabase-root.js";
import { mapReads, type Db, type Read, type Tx } from "./store.js";
import { initializeStall } from "./menu.js";
import { check } from "./orders.js";
import type { Staff } from "../src/model.js";

type Provider = "prisma" | "supabase";
type Connection = { provider: Provider; url: string };

// Production is pinned to the new store. A broken or removed Prisma link
// must never silently resume writing orders to the previous Supabase database.
export function postgresConfig(
  env: NodeJS.ProcessEnv = process.env,
): Connection | undefined {
  const prisma = env.LP_DATABASE_URL_POOLED || env.LP_DATABASE_URL;
  const mode =
    env.LP_MODE ||
    (prisma || env.VERCEL_ENV === "production" ? "prisma" : undefined);
  if (mode === "prisma") {
    if (!prisma) return;
    return { provider: "prisma", url: prisma };
  }
  if (mode && mode !== "supabase") return;
  const url = env.SUPABASE_DB_URL || (env.SUPABASE_URL && env.POSTGRES_URL);
  if (url) return { provider: "supabase", url };
}

export function createPool(connectionString: string) {
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw Error("Use a PostgreSQL connection string.");
  // pg accepts a query-string host override. Select trust for the actual host only.
  if (!url.hostname || url.searchParams.has("host"))
    throw Error("Specify the database host in the URL authority.");
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (local && process.env.VERCEL) throw Error("Use a hosted database.");
  const supabaseHost =
    /^(?:[a-z0-9-]+\.pooler\.supabase\.com|db\.[a-z0-9]+\.supabase\.co)$/i.test(
      url.hostname,
    );
  // Do not allow a URL option to override certificate verification.
  for (const key of [...url.searchParams.keys()])
    if (key.startsWith("ssl") || key === "uselibpqcompat")
      url.searchParams.delete(key);
  const pool = new Pool({
    connectionString: url.toString(),
    ssl: local
      ? false
      : {
          rejectUnauthorized: true,
          ca: supabaseHost ? supabaseRoot : undefined,
        },
    max: 3,
    connectionTimeoutMillis: 8000,
    idleTimeoutMillis: 10000,
    allowExitOnIdle: true,
  });
  pool.on("error", () =>
    console.error("LIVE PAROTO database connection closed"),
  );
  return pool;
}

type Query = (sql: string, params?: unknown[]) => Promise<QueryResult>;
// Identifiers come only from this fixed list, never the environment or a request.
type Table = "live_paroto.documents" | "public.live_paroto_documents";
function reads(table: Table, query: Query): Read {
  return {
    async get<T>(path: string) {
      const result = await query(`select data from ${table} where path = $1`, [
        path,
      ]);
      return result.rows[0]?.data as T | undefined;
    },
    async list<T>(
      collection: string,
      filter?: [string, "==" | "<=", string | number],
      limit?: number,
    ) {
      const condition = filter
        ? " and (data -> $3::text) " +
          (filter[1] === "==" ? "=" : "<=") +
          " $4::jsonb"
        : "";
      const result = await query(
        `select data from ${table} where split_part(path, '/', 1) = $1` +
          condition +
          " limit $2",
        [
          collection,
          limit ?? null,
          ...(filter ? [filter[0], JSON.stringify(filter[2])] : []),
        ],
      );
      return result.rows.map((row) => row.data as T);
    },
  };
}

// All writes use a transaction-scoped lock, including reservations for numbers
// that don't yet have a row. The lock is released on commit or rollback.
async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
) {
  const client = await pool.connect();
  let failed = false;
  let step = "begin";
  try {
    await client.query("begin");
    step = "timeout";
    await client.query("set local lock_timeout = '8s'");
    step = "lock";
    await client.query("select pg_advisory_xact_lock(127935, 1)");
    step = "work";
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "42501")
      console.error("LIVE PAROTO database permission denied at", step);
    await client.query("rollback").catch(() => {
      failed = true;
    });
    throw error;
  } finally {
    client.release(failed);
  }
}

async function changes<T>(
  table: Table,
  client: PoolClient,
  work: (t: Tx) => Promise<T>,
) {
  const writes = new Map<string, object | null>();
  // Some order operations read several documents in parallel. A transaction
  // owns one pg connection, so queue those reads on that same connection.
  let queue = Promise.resolve();
  const read = reads(table, (sql, args) => {
    const next = queue.then(() => client.query(sql, args));
    queue = next.then(
      () => {},
      () => {},
    );
    return next;
  });
  const result = await work({
    ...read,
    async get<R>(path: string) {
      if (writes.has(path))
        return (writes.get(path) ?? undefined) as R | undefined;
      return read.get<R>(path);
    },
    put: (path, data) => writes.set(path, data),
    remove: (path) => writes.set(path, null),
  }).finally(() => queue);
  const removed: string[] = [];
  const upserts: Record<string, object> = {};
  for (const [path, data] of writes)
    if (data === null) removed.push(path);
    else upserts[path] = data;
  if (removed.length)
    await client.query(`delete from ${table} where path = any($1::text[])`, [
      removed,
    ]);
  if (writes.size > removed.length)
    await client.query(
      `insert into ${table} (path, data)
       select key, value from jsonb_each($1::jsonb)
       on conflict (path) do update set data = excluded.data`,
      [JSON.stringify(upserts)],
    );
  return result;
}

export async function postgresStore(
  pool: Pool,
  provider: Provider,
): Promise<Db> {
  const prisma = provider === "prisma";
  // Use the existing Prisma schema without requesting database-wide CREATE.
  const table: Table = prisma
    ? "public.live_paroto_documents"
    : "live_paroto.documents";
  await transaction(pool, async (client) => {
    const existing = await client.query("select to_regclass($1) as name", [
      table,
    ]);
    if (!existing.rows[0].name) {
      if (!prisma)
        await client.query("create schema if not exists live_paroto");
      await client.query(`
        create table ${table} (
          path text primary key,
          data jsonb not null check (jsonb_typeof(data) = 'object')
        );
        create index live_paroto_documents_collection on ${table} (split_part(path, '/', 1));
        alter table ${table} enable row level security;
      `);
      if (!prisma)
        await client.query("revoke all on live_paroto.documents from public");
    }
    // The managed Prisma role cannot issue REVOKE. Verify the actual table
    // ACL instead, before seeding or opening even an existing stall.
    if (prisma) {
      const access = await client.query(
        `select c.relrowsecurity and not exists (
           select 1 from pg_catalog.aclexplode(
             coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))
           ) a where a.grantee = 0
         ) as private from pg_catalog.pg_class c where c.oid = to_regclass($1)`,
        [table],
      );
      if (access.rows[0]?.private !== true)
        throw new Error("Stall table must be private with row-level security.");
    }
    if (!existing.rows[0].name) await changes(table, client, initializeStall);
    // Bootstrap only an explicitly selected, confirmed Auth user. A public
    // signup can never grant itself staff privileges.
    const uid = !prisma && process.env.SUPABASE_ADMIN_UID;
    if (uid) {
      await changes(table, client, async (t) => {
        if ((await t.list("users", undefined, 1)).length) return;
        const result = await client.query(
          "select email from auth.users where id=$1 and email_confirmed_at is not null and deleted_at is null",
          [uid],
        );
        const email = result.rows[0]?.email;
        if (!email) throw Error("Invalid Supabase staff account");
        const admin: Staff = { id: uid, email, role: "admin", active: true };
        t.put("users/" + uid, admin);
      });
    }
  });
  if (prisma && process.env.VERCEL)
    console.info("LIVE PAROTO Prisma Postgres ready");
  const db: Db = {
    demo: false,
    ownerLogin: prisma,
    ...reads(table, (sql, args) => pool.query(sql, args)),
    tx: (work) => transaction(pool, (client) => changes(table, client, work)),
    async catalogRead() {
      // One consistent menu snapshot per refresh. No customer or staff records.
      const { rows } = await pool.query(
        `select path, data from ${table}
         where path in ('settings/store','settings/token_sales','lucky_dip_campaigns/current')
         or split_part(path, '/', 1) in ('menu_items','addons','categories','numbered_tokens','lucky_dip_tokens')`,
      );
      const docs = new Map<string, object>(rows.map((r) => [r.path, r.data]));
      return mapReads(() => docs);
    },
    staffAuth: {
      async verify(token) {
        const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
        const key =
          process.env.SUPABASE_PUBLISHABLE_KEY ||
          process.env.SUPABASE_ANON_KEY ||
          process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
        check(url && key, "Staff sign-in is not configured.", 503);
        const { createClient } = await import("@supabase/supabase-js");
        const client = createClient(url, key, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { data, error } = await client.auth.getUser(token);
        if (error || !data.user.email_confirmed_at || !data.user.email) return;
        const { id, email } = data.user;
        // Prisma has no Supabase auth.users table. Use the identity verified by
        // the Auth API, never client-supplied email or role claims.
        if (prisma) {
          const path = "staff_identities/" + id;
          const known = await db.get<{ email: string }>(path);
          const bootstrap = id === process.env.LP_ADMIN_UID;
          if (
            known?.email !== email ||
            (bootstrap && !(await db.get("users/" + id)))
          ) {
            await db.tx(async (t) => {
              t.put(path, { id, email });
              if (bootstrap && !(await t.list("users", undefined, 1)).length)
                t.put("users/" + id, {
                  id,
                  email,
                  active: true,
                  role: "admin",
                });
            });
          }
        }
        return id;
      },
      async find(email) {
        if (prisma) {
          const { rows } = await pool.query(
            `select data->>'id' as id from public.live_paroto_documents
             where split_part(path, '/', 1) = 'staff_identities'
             and lower(data->>'email') = lower($1) limit 2`,
            [email],
          );
          return rows.length === 1 ? rows[0].id : undefined;
        }
        const result = await pool.query(
          `select id from auth.users where lower(email) = lower($1)
           and email_confirmed_at is not null and deleted_at is null
           and (banned_until is null or banned_until < now())`,
          [email],
        );
        return result.rows.length === 1 ? result.rows[0].id : undefined;
      },
    },
  };
  return db;
}

let database: Promise<Db> | undefined;
export function postgres({ url, provider }: Connection) {
  if (!database) {
    if (
      provider === "prisma" &&
      process.env.VERCEL &&
      !["pooled.db.prisma.io", "db.prisma.io"].includes(new URL(url).hostname)
    )
      throw Error("Expected the Prisma Postgres integration.");
    const pool = createPool(url);
    database = postgresStore(pool, provider).catch(async (error) => {
      database = undefined;
      await pool.end();
      throw error;
    });
  }
  return database;
}
