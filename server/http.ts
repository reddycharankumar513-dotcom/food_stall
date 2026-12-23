import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { ZodError } from "zod";
import type { Db } from "./store.js";
import { firebase } from "./store.js";
import { board, catalog, manage } from "./management.js";
import { closedCatalog } from "./menu.js";
import type { Order, Staff } from "../src/model.js";
import {
  Problem,
  check,
  reserve,
  release,
  expire,
  place,
  updateOrder,
} from "./orders.js";
import { gateway } from "./razorpay.js";
import * as v from "./validation.js";

async function getStaff(db: Db, req: IncomingMessage) {
  let id = "demo";
  if (!db.demo) {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    check(token, "Please sign in.", 401);
    const auth = await firebase().getAuth();
    const decoded = await auth.verifyIdToken(token, true).catch(() => null);
    check(decoded, "Sign in again.", 401);
    id = decoded.uid;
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
    check(item.hits++ < 30, "Please wait a minute and try again.", 429);
    t.put(path, item);
  });
}
async function handle(db: Db, req: IncomingMessage, input: unknown) {
  const now = Date.now();
  const { action } = v.action.parse(input);
  if (
    ["reserve", "place", "gateway", "verify"].includes(action) ||
    (action === "track" && !v.track.parse(input).key)
  )
    await throttle(db, req, action, now);
  if (["catalog", "board", "reserve", "track", "draw"].includes(action))
    await expire(db, now);
  switch (action) {
    case "catalog":
      return catalog(db);
    case "reserve":
      return reserve(db, input, now);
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
      const { id, key, mobile } = v.track.parse(input);
      const [o, receipt] = await Promise.all([
        db.get<Order>("orders/" + id),
        db.get<{ key: string }>("keys/" + id),
      ]);
      check(
        o && (key ? key === receipt?.key : mobile === o.mobile),
        "Check the order ID and mobile number.",
        404,
      );
      return { ...o, key: receipt?.key };
    }
    case "gateway":
    case "verify":
      return gateway(db, action, input);
  }
  const me = await getStaff(db, req);
  if (action === "board")
    return board(db, me, !!(input as { kitchen?: boolean }).kitchen);
  if (action === "change") {
    await updateOrder(db, input, now, me);
    return { ok: true };
  }
  if (action === "proof" || action === "reconcile") {
    check(me.role !== "kitchen", "Access denied.", 403);
    if (action === "reconcile") return gateway(db, action, input, true);
    return db.get("proofs/" + v.getId.parse(input).id);
  }
  return manage(db, me, action, input, now, async (email) => {
    if (db.demo) return createHash("sha256").update(email).digest("hex");
    const auth = await firebase().getAuth();
    const user = await auth.getUserByEmail(email).catch(() => null);
    check(
      user && !user.disabled,
      "Create an active Firebase Authentication account for this email first.",
    );
    return user.uid;
  });
}
export function api(local?: Db) {
  const menuOnly =
    !local && !!process.env.VERCEL && !process.env.FIREBASE_SERVICE_ACCOUNT;
  function database() {
    check(
      !menuOnly,
      "Stall setup is incomplete. Firebase is required for live orders and staff access.",
      503,
    );
    return local ?? firebase().store;
  }
  return async (
    req: IncomingMessage & { body?: unknown },
    res: ServerResponse,
  ) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const photoId = new URL(
        req.url || "/",
        "http://localhost",
      ).searchParams.get("photo");
      if (req.method === "GET" && photoId && /^[0-9a-f]{64}$/.test(photoId)) {
        const value = (
          await database().get<{ value: string }>("photos/" + photoId)
        )?.value;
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
        await expire(database(), Date.now());
        res.end('{"ok":true}');
        return;
      }
      check(
        req.method === "POST" &&
          req.headers["content-type"]?.startsWith("application/json"),
        "Expected a JSON request.",
        405,
      );
      if (req.headers.origin)
        check(
          new URL(req.headers.origin).host === req.headers.host,
          "Invalid origin.",
          403,
        );
      let body = req.body;
      if (!body) {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const data of req) {
          size += data.length;
          check(size <= 850000, "Request too large.", 413);
          chunks.push(data);
        }
        body = JSON.parse(Buffer.concat(chunks).toString());
      }
      const result =
        menuOnly && v.action.parse(body).action === "catalog"
          ? closedCatalog()
          : await handle(database(), req, body);
      res.end(JSON.stringify(result ?? {}));
    } catch (error) {
      const invalid = error instanceof ZodError || error instanceof SyntaxError;
      res.statusCode =
        error instanceof Problem ? error.status : invalid ? 400 : 500;
      if (res.statusCode === 500)
        console.error(
          "LIVE PAROTO API",
          error instanceof Error ? error.name : "Error",
        );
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
