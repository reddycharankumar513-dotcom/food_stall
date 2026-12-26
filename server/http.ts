import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { ZodError } from "zod";
import type { Db } from "./store.js";
import { firebase } from "./store.js";
import { postgres, postgresConfig } from "./postgres.js";
import { board, catalog, manage } from "./management.js";
import { closedCatalog } from "./menu.js";
import type { Order, Staff } from "../src/model.js";
import {
  Problem,
  check,
  reserve,
  release,
  expire,
  checkoutId,
  place,
  updateOrder,
} from "./orders.js";
import { gateway, handleWebhook } from "./payu.js";
import { ownerRequest, ownerSession } from "./owner.js";
import * as v from "./validation.js";

// Log only known diagnostic codes. Driver messages can contain credentials.
const safeCodes = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "ERR_INVALID_URL",
  "ENOTFOUND",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "28P01", // Invalid password
  "42501", // Insufficient privilege
  "42P01", // Missing table
]);

async function getStaff(db: Db, req: IncomingMessage) {
  let id = "demo";
  if (!db.demo) {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const uid = token
      ? await db.staffAuth?.verify(token)
      : await ownerSession(db, req);
    check(uid, token ? "Sign in again." : "Please sign in.", 401);
    id = uid;
  }
  const me = await db.get<Staff>("users/" + id);
  check(me?.active, "No active staff access.", 403);
  return me;
}
async function throttle(
  db: Db,
  req: IncomingMessage,
  action: string,
  now: number,
) {
  if (db.demo) return;
  const host =
    req.headers["x-vercel-forwarded-for"] || req.socket.remoteAddress;
  const key = createHash("sha256")
    .update(action + "-" + host)
    .digest("hex");
  await db.tx(async (t) => {
    const path = "limits/" + key;
    const counter = await t.get<{ start: number; hits: number }>(path);
    const item =
      counter && now - counter.start < 60000
        ? counter
        : { start: now, hits: 0 };
    check(
      item.hits++ < (action === "owner" ? 6 : 30),
      "Please wait a minute and try again.",
      429,
    );
    t.put(path, item);
  });
}
async function handle(
  db: Db,
  req: IncomingMessage,
  res: ServerResponse,
  input: unknown,
) {
  const now = Date.now();
  const { action } = v.action.parse(input);
  if (
    [
      "staffSession",
      "ownerLogin",
      "ownerActivate",
      "ownerChangePassword",
      "ownerLogout",
    ].includes(action)
  ) {
    if (
      action === "ownerLogin" ||
      action === "ownerActivate" ||
      action === "ownerChangePassword"
    )
      await throttle(db, req, "owner", now);
    return ownerRequest(db, req, res, action, input);
  }
  if (
    [
      "reserve",
      "counterReserve",
      "place",
      "gateway",
      "verify",
      "counterGateway",
      "counterVerify",
    ].includes(action) ||
    (action === "track" && !v.track.parse(input).key)
  )
    await throttle(db, req, action, now);
  if (
    ["catalog", "board", "reserve", "counterReserve", "track"].includes(
      action,
    )
  )
    await expire(db, now);
  switch (action) {
    case "catalog":
      return catalog(db);
    case "reserve":
      return reserve(db, input, now);
    case "counterReserve":
      return reserve(db, input, now, await getStaff(db, req));
    case "release":
      await release(db, v.release.parse(input).key, now, true);
      return { ok: true };
    case "place":
      return place(
        db,
        input,
        now,
        v.place.parse(input).walkIn ? await getStaff(db, req) : undefined,
      );
    case "track": {
      const { id: reference, key, mobile } = v.track.parse(input);
      const id = await checkoutId(db, reference);
      const [o, receipt] = await Promise.all([
        db.get<Order>("orders/" + id),
        db.get<{ key: string }>("keys/" + id),
      ]);
      check(
        o && (key ? key === receipt?.key : mobile && mobile === o.mobile),
        "Check your order ID or payment reference and mobile number.",
        404,
      );
      return { ...o, key: receipt?.key };
    }
    case "gateway":
    case "verify":
      return gateway(db, action, input, undefined, requestOrigin(req));
  }
  const me = await getStaff(db, req);
  if (action === "board")
    return board(db, me, !!(input as { kitchen?: boolean }).kitchen);
  if (action === "change") {
    await updateOrder(db, input, now, me);
    return { ok: true };
  }
  if (["counterGateway", "counterVerify", "reconcile"].includes(action))
    return gateway(db, action, input, me, requestOrigin(req));
  if (action === "proof") {
    check(me.role !== "kitchen", "Access denied.", 403);
    return db.get("proofs/" + v.getId.parse(input).id);
  }
  return manage(db, me, action, input, now, async (email) => {
    if (db.demo) return createHash("sha256").update(email).digest("hex");
    const uid = await db.staffAuth?.find(email);
    check(
      uid,
      "Have this staff member confirm their email and sign in once first.",
    );
    return uid;
  });
}
function requestOrigin(req: IncomingMessage) {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "")
    .split(",")[0]
    .trim();
  if (!host) return "";
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim();
  const proto =
    forwardedProto ||
    (/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

export type ApiRoute =
  | "create-order"
  | "verify-payment"
  | "payu-webhook"
  | "payu-return";
export function api(local?: Db, fixedRoute?: ApiRoute) {
  const connection = postgresConfig();
  const menuOnly =
    !local &&
    !connection &&
    !!process.env.VERCEL &&
    !process.env.FIREBASE_SERVICE_ACCOUNT;
  async function database() {
    check(
      !menuOnly,
      "Stall setup is incomplete. Connect a database to enable orders and staff access.",
      503,
    );
    if (local) return local;
    if (connection) return postgres(connection);
    return firebase().store;
  }
  return async (
    req: IncomingMessage & { body?: unknown },
    res: ServerResponse,
  ) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const url = new URL(req.url || "/", "http://localhost");
      const photoId = url.searchParams.get("photo");
      const route =
        fixedRoute ??
        (url.pathname === "/api/create-order"
          ? "create-order"
          : url.pathname === "/api/verify-payment"
            ? "verify-payment"
            : url.pathname === "/api/payu-webhook"
              ? "payu-webhook"
              : url.pathname === "/api/payu-return"
                ? "payu-return"
                : undefined);
      if (route === "payu-return") {
        const id = url.searchParams.get("id") || "";
        const key = url.searchParams.get("key") || "";
        const status = url.searchParams.get("status") || "";
        const walkIn = url.searchParams.get("walkIn") === "1";
        const q = new URLSearchParams();
        if (v.getId.safeParse({ id }).success) q.set("payu_id", id);
        if (!walkIn && key) q.set("payu_key", key);
        if (status) q.set("payu_status", status);
        const dest = (walkIn ? "/admin" : "/") + (q.toString() ? "?" + q.toString() : "");
        res.statusCode = 302;
        res.setHeader("Location", dest);
        res.end();
        return;
      }
      if (req.method === "GET" && photoId && /^[0-9a-f]{64}$/.test(photoId)) {
        const db = await database();
        const value = (await db.get<{ value: string }>("photos/" + photoId))
          ?.value;
        check(value, "Photo unavailable.", 404);
        const [type, bytes] = value.split(";base64,");
        res.setHeader("Content-Type", type.slice(5));
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        res.end(Buffer.from(bytes, "base64"));
        return;
      }
      if (
        req.method === "GET" &&
        process.env.CRON_SECRET &&
        req.headers.authorization === "Bearer " + process.env.CRON_SECRET
      ) {
        await expire(await database(), Date.now());
        res.end('{"ok":true}');
        return;
      }
      const contentType = String(req.headers["content-type"] || "");
      check(
        req.method === "POST" &&
          (route === "payu-webhook" ||
            contentType.startsWith("application/json")),
        "Expected a JSON request.",
        405,
      );
      if (req.headers.origin && route !== "payu-webhook")
        check(
          new URL(req.headers.origin).host === req.headers.host,
          "Invalid origin.",
          403,
        );
      let rawBody = "";
      let body = req.body;
      if (!body) {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const data of req) {
          size += data.length;
          check(size <= 850000, "Request too large.", 413);
          chunks.push(data);
        }
        rawBody = Buffer.concat(chunks).toString();
        if (route !== "payu-webhook") body = JSON.parse(rawBody);
      } else if (route === "payu-webhook") {
        rawBody =
          typeof body === "string"
            ? body
            : new URLSearchParams(
                Object.entries(body as Record<string, string>),
              ).toString();
      }
      let result: unknown;
      if (route === "payu-webhook") {
        result = await handleWebhook(await database(), rawBody, contentType);
      } else if (route === "create-order") {
        const db = await database();
        await throttle(db, req, "gateway", Date.now());
        result = await gateway(
          db,
          "gateway",
          body,
          undefined,
          requestOrigin(req),
        );
      } else if (route === "verify-payment") {
        const db = await database();
        await throttle(db, req, "verify", Date.now());
        const order = await gateway(db, "verify", body);
        result = { ok: true, verified: true, order };
      } else {
        result =
          menuOnly && v.action.parse(body).action === "catalog"
            ? closedCatalog()
            : await handle(await database(), req, res, body);
      }
      res.end(JSON.stringify(result ?? {}));
    } catch (error) {
      const invalid = error instanceof ZodError || error instanceof SyntaxError;
      res.statusCode =
        error instanceof Problem ? error.status : invalid ? 400 : 500;
      if (res.statusCode === 500) {
        const code =
          error instanceof Error && "code" in error ? error.code : null;
        console.error(
          "LIVE PAROTO API",
          typeof code === "string" && safeCodes.has(code) ? code : "Error",
        );
      }
      res.end(
        JSON.stringify({
          error:
            error instanceof Problem
              ? error.message
              : error instanceof ZodError
                ? error.issues[0].message
                : invalid
                  ? "Invalid request."
                  : "The stall service is unavailable. Please try again.",
        }),
      );
    }
  };
}
