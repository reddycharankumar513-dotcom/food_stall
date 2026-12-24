import { Pool, type PoolClient, type QueryResult } from "pg";
import { supabaseRoot } from "./supabase-root.js";
import type { Db, Read, Tx } from "./store.js";
import { initializeStall } from "./menu.js";
import { check } from "./orders.js";
import type { Staff } from "../src/model.js";

// The Supabase Vercel integration supplies POSTGRES_URL and SUPABASE_URL.
export function supabaseUrl() {
  return (
    process.env.SUPABASE_DB_URL ||
    (process.env.SUPABASE_URL && process.env.POSTGRES_URL)
  );
}

export function createPool(connectionString: string) {
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw Error("Use the Supabase PostgreSQL connection string.");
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
function reads(query: Query): Read {
  return {
    async get<T>(path: string) {
      const result = await query(
        "select data from live_paroto.documents where path = $1",
        [path],
      );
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
        "select data from live_paroto.documents where split_part(path, '/', 1) = $1" +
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
  try {
    await client.query("begin");
    await client.query("set local lock_timeout = '8s'");
    await client.query("select pg_advisory_xact_lock(127935, 1)");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {
      failed = true;
    });
    throw error;
  } finally {
    client.release(failed);
  }
}

async function changes<T>(client: PoolClient, work: (t: Tx) => Promise<T>) {
  const writes = new Map<string, object | null>();
  // Some order operations read several documents in parallel. A transaction
  // owns one pg connection, so queue those reads on that same connection.
  let queue = Promise.resolve();
  const read = reads((sql, args) => {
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
    await client.query(
      "delete from live_paroto.documents where path = any($1::text[])",
      [removed],
    );
  if (writes.size > removed.length)
    await client.query(
      `insert into live_paroto.documents (path, data)
       select key, value from jsonb_each($1::jsonb)
       on conflict (path) do update set data = excluded.data`,
      [JSON.stringify(upserts)],
    );
  return result;
}

export async function postgresStore(pool: Pool): Promise<Db> {
  await transaction(pool, async (client) => {
    const existing = await client.query(
      "select to_regclass('live_paroto.documents') as name",
    );
    if (!existing.rows[0].name) {
      await client.query(`
        create schema if not exists live_paroto;
        create table live_paroto.documents (
          path text primary key,
          data jsonb not null check (jsonb_typeof(data) = 'object')
        );
        create index documents_collection on live_paroto.documents (split_part(path, '/', 1));
        alter table live_paroto.documents enable row level security;
        revoke all on live_paroto.documents from public;
      `);
      await changes(client, initializeStall);
    }
    // Bootstrap only an explicitly selected, confirmed Auth user. A public
    // signup can never grant itself staff privileges.
    const uid = process.env.SUPABASE_ADMIN_UID;
    if (uid) {
      await changes(client, async (t) => {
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
  return {
    demo: false,
    ...reads((sql, args) => pool.query(sql, args)),
    tx: (work) => transaction(pool, (client) => changes(client, work)),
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
        return !error && data.user.email_confirmed_at
          ? data.user.id
          : undefined;
      },
      async find(email) {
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
}

let database: Promise<Db> | undefined;
export function supabase(connectionString: string) {
  if (!database) {
    const pool = createPool(connectionString);
    database = postgresStore(pool).catch(async (error) => {
      database = undefined;
      await pool.end();
      throw error;
    });
  }
  return database;
}
