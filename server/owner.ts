import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { audit, check } from "./orders.js";
import type { Db } from "./store.js";
import type { Staff } from "../src/model.js";

export const ownerId = "stall-owner";
const path = "admin_login/owner";
const lifetime = 12 * 60 * 60;
const cookieName = "__Host-lp-staff";
const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const secret = z.string().min(15, "Use at least 15 characters.").max(256);
const login = z.object({ email, password: z.string().min(1).max(256) });
const activation = login.extend({
  code: z.string().trim().min(1).max(128),
  password: secret,
});
const passwordChange = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: secret,
});
const invite = z.object({
  email,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  expires: z.int(),
});
type Account = {
  email: string;
  salt: string;
  hash: string;
  sessions: { digest: string; expires: number }[];
};
const digest = (secret: string) =>
  createHash("sha256").update(secret).digest("hex");
const matches = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
function invitation() {
  try {
    const result = invite.safeParse(
      JSON.parse(process.env.LP_ADMIN_SETUP || "null"),
    );
    if (result.success && result.data.expires > Date.now()) return result.data;
  } catch {
    /* Missing or invalid configuration disables first use. */
  }
}
function derive(password: string, salt: string) {
  return new Promise<string>((resolve, reject) => {
    scrypt(
      password,
      salt,
      32,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (err, hash) => {
        if (err) reject(err);
        else resolve(hash.toString("hex"));
      },
    );
  });
}
function sessionDigest(req: IncomingMessage) {
  const match = req.headers.cookie
    ?.split(/;\s*/)
    .find((item) => item.startsWith(cookieName + "="));
  const raw = match?.slice(cookieName.length + 1);
  return raw && /^[\w-]{43}$/.test(raw) ? digest(raw) : undefined;
}
function cookie(res: ServerResponse, raw: string) {
  res.setHeader(
    "Set-Cookie",
    cookieName +
      "=" +
      raw +
      "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=" +
      (raw ? lifetime : 0),
  );
}
export async function ownerSession(db: Db, req: IncomingMessage) {
  if (!db.ownerLogin) return;
  const key = sessionDigest(req);
  if (!key) return;
  const owner = await db.get<Account>(path);
  if (
    owner?.sessions.some(
      (s) => s.expires > Date.now() && matches(key, s.digest),
    )
  )
    return ownerId;
}

export async function ownerRequest(
  db: Db,
  req: IncomingMessage,
  res: ServerResponse,
  action: string,
  input: unknown,
) {
  if (action === "staffSession") {
    if (db.demo) return { mode: "demo" };
    if (!db.ownerLogin) return { mode: "unavailable" };
    if (await ownerSession(db, req)) return { mode: "signed" };
    if (await db.get(path)) return { mode: "login" };
    const ready =
      invitation() && !(await db.list("users", undefined, 1)).length;
    return { mode: ready ? "activate" : "unavailable" };
  }
  check(db.ownerLogin && !db.demo, "Admin sign-in is unavailable.", 403);
  if (action === "ownerLogout") {
    const key = sessionDigest(req);
    if (key)
      await db.tx(async (t) => {
        const owner = await t.get<Account>(path);
        if (owner)
          t.put(path, {
            ...owner,
            sessions: owner.sessions.filter((s) => s.digest !== key),
          });
      });
    cookie(res, "");
    return { ok: true };
  }
  // Only a server-configured, high-entropy, single-use invitation can
  // initialize the first admin. No public registration or email recovery.
  const raw = randomBytes(32).toString("base64url");
  const session = {
    digest: digest(raw),
    expires: Date.now() + lifetime * 1000,
  };
  if (action === "ownerActivate") {
    const b = activation.parse(input);
    const configured = invitation();
    check(
      configured &&
        matches(digest(b.code), configured.digest) &&
        configured.email === b.email,
      "Check your admin email and setup code.",
      401,
    );
    const salt = randomBytes(16).toString("hex");
    const hash = await derive(b.password, salt);
    await db.tx(async (t) => {
      check(
        configured.expires > Date.now() &&
          !(await t.get(path)) &&
          !(await t.list("users", undefined, 1)).length,
        "This setup code is no longer available.",
        409,
      );
      const staff: Staff = {
        id: ownerId,
        email: b.email,
        active: true,
        role: "admin",
      };
      t.put("users/" + ownerId, staff);
      t.put(path, { email: b.email, salt, hash, sessions: [session] });
      audit(t, b.email, "Admin activated", "First sign-in", Date.now());
    });
  } else if (action === "ownerChangePassword") {
    const uid = await ownerSession(db, req);
    check(uid === ownerId, "Please sign in.", 401);
    const b = passwordChange.parse(input);
    check(
      b.newPassword !== b.currentPassword,
      "Choose a different new password.",
      400,
    );
    const owner = await db.get<Account>(path);
    check(owner, "Admin setup is required.", 401);
    const currentHash = await derive(b.currentPassword, owner.salt);
    check(
      matches(currentHash, owner.hash),
      "Current password is incorrect.",
      401,
    );
    const salt = randomBytes(16).toString("hex");
    const hash = await derive(b.newPassword, salt);
    await db.tx(async (t) => {
      const current = await t.get<Account>(path);
      const staff = await t.get<Staff>("users/" + ownerId);
      check(
        current?.hash === owner.hash && staff?.active && staff.role === "admin",
        "No active admin access.",
        403,
      );
      t.put(path, { ...current, salt, hash, sessions: [session] });
      audit(t, current.email, "Admin password changed", "Password updated", Date.now());
    });
  } else {
    check(action === "ownerLogin", "Unknown operation.", 400);
    const b = login.parse(input);
    const owner = await db.get<Account>(path);
    check(owner, "Admin setup is required.", 401);
    const hash = await derive(b.password, owner.salt);
    check(
      matches(hash, owner.hash) && b.email === owner.email,
      "Check your email and password.",
      401,
    );
    await db.tx(async (t) => {
      const current = await t.get<Account>(path);
      const staff = await t.get<Staff>("users/" + ownerId);
      check(
        current?.hash === owner.hash && staff?.active && staff.role === "admin",
        "No active admin access.",
        403,
      );
      const sessions = current.sessions
        .filter((s) => s.expires > Date.now())
        .slice(-7);
      t.put(path, { ...current, sessions: [...sessions, session] });
    });
  }
  cookie(res, raw);
  return { ok: true };
}
