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
  backfillCollectionCodes,
  check,
  reserve,
  release,
  expire,
  checkoutId,
  place,
  regenerateCollectionCode,
  updateOrder,
} from "./orders.js";
import { ensureOrderCollectionCode } from "./collection.js";
import {
  createRazorpayOrder,
  getAdminPaymentDiagnostics,
  getAdminPayments,
  getAdminRevenue,
  getAdminSettlements,
  getPaymentHistory,
  getPaymentReceipt,
  getPaymentStatus,
  handleRazorpayWebhook,
  healthCheck,
  issueRefund,
  reconcilePayments,
  verifyRazorpayPayment,
  type RazorpayTransport,
} from "./razorpay.js";
import { razorpayConfig } from "./paymentConfig.js";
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

async function maybeStaff(db: Db, req: IncomingMessage): Promise<Staff | undefined> {
  if (db.demo) {
    const me = await db.get<Staff>("users/demo");
    return me?.active ? me : undefined;
  }
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  const uid = token ? await db.staffAuth?.verify(token) : await ownerSession(db, req);
  if (!uid) return undefined;
  const me = await db.get<Staff>("users/" + uid);
  return me?.active ? me : undefined;
}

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
  maxHits = action === "owner" ? 6 : 30,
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
      item.hits++ < maxHits,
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
  transport?: RazorpayTransport,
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
      return catalog(db, false, transport);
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
      const [rawOrder, receipt] = await Promise.all([
        db.get<Order>("orders/" + id),
        db.get<{ key: string }>("keys/" + id),
      ]);
      check(
        rawOrder && (key ? key === receipt?.key : mobile && mobile === rawOrder.mobile),
        "Check your order ID or payment reference and mobile number.",
        404,
      );
      const ensured =
        rawOrder.payment === "Paid" &&
        rawOrder.stage !== "Completed" &&
        rawOrder.stage !== "Cancelled"
          ? await ensureOrderCollectionCode(db, rawOrder, now)
          : rawOrder;
      return { ...(ensured ?? rawOrder), key: receipt?.key };
    }
    case "gateway":
      return createRazorpayOrder(db, input, now, undefined, transport);
    case "verify":
      return verifyRazorpayPayment(db, input, now, undefined, transport);
  }
  const me = await getStaff(db, req);
  if (action === "board")
    return board(db, me, !!(input as { kitchen?: boolean }).kitchen, transport);
  if (action === "change") {
    const parsed = v.change.parse(input);
    if (parsed.op === "refund") {
      return (await issueRefund(db, { orderId: parsed.id }, now, me, transport)).order;
    }
    if (parsed.op === "collect" || parsed.op === "complete") {
      await throttle(db, req, "collect:" + parsed.id, now, 5);
    }
    await updateOrder(db, input, now, me);
    return { ok: true };
  }
  if (action === "regenerateCollection") {
    await throttle(db, req, "regenerateCollection", now, 10);
    return regenerateCollectionCode(db, input, now, me);
  }
  if (action === "backfillCollectionCodes") {
    return backfillCollectionCodes(db, now, me);
  }
  if (action === "counterGateway")
    return createRazorpayOrder(db, input, now, me, transport);
  if (action === "counterVerify")
    return verifyRazorpayPayment(db, input, now, me, transport);
  if (action === "reconcile")
    return reconcilePayments(db, input, now, me, transport);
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

function allowedOrigin(req: IncomingMessage) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host;
    if (originHost === req.headers.host) return true;
    const cfg = razorpayConfig();
    if (cfg.appUrl && new URL(cfg.appUrl).host === originHost) return true;
  } catch {
    return false;
  }
  return false;
}

async function readBody(
  req: IncomingMessage & { body?: unknown },
  rawOnly: boolean,
) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string") {
      return { rawBody: req.body, body: rawOnly ? undefined : JSON.parse(req.body) };
    }
    if (Buffer.isBuffer(req.body)) {
      const str = req.body.toString("utf8");
      return { rawBody: str, body: rawOnly ? undefined : JSON.parse(str) };
    }
    return {
      rawBody: JSON.stringify(req.body),
      body: req.body,
    };
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const data of req) {
    size += data.length;
    check(size <= 850000, "Request too large.", 413);
    chunks.push(data);
  }
  const rawBody = Buffer.concat(chunks).toString("utf8");
  return {
    rawBody,
    body: rawOnly ? undefined : rawBody ? JSON.parse(rawBody) : {},
  };
}

export type ApiRoute =
  | "create-order"
  | "verify-payment"
  | "payments-webhook";

export function api(
  local?: Db,
  fixedRoute?: ApiRoute,
  transport?: RazorpayTransport,
) {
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
      const rewritten = url.searchParams.get("__route");
      const routePath = rewritten || url.pathname;
      const isWebhook =
        fixedRoute === "payments-webhook" ||
        routePath === "/api/payments/webhook";

      if (req.headers.origin && !isWebhook) {
        check(allowedOrigin(req), "Invalid origin.", 403);
        res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
        res.setHeader("Vary", "Origin");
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
        routePath === "/api/stall" &&
        process.env.CRON_SECRET &&
        req.headers.authorization === "Bearer " + process.env.CRON_SECRET
      ) {
        const db = await database();
        await expire(db, Date.now());
        res.end('{"ok":true}');
        return;
      }

      const now = Date.now();

      // GET /api/health
      if (req.method === "GET" && routePath === "/api/health") {
        if (menuOnly) {
          res.statusCode = 503;
          res.end(
            JSON.stringify({
              ok: false,
              timestamp: now,
              database: { ok: false, error: "Stall database not configured." },
              gateway: {
                provider: razorpayConfig().provider,
                mode: razorpayConfig().mode,
                configured: razorpayConfig().keyFormatValid,
                webhookConfigured: razorpayConfig().webhookConfigured,
                apiReachable: false,
              },
            }),
          );
          return;
        }
        const db = await database();
        const report = await healthCheck(db, now, transport);
        if (!report.ok) res.statusCode = 503;
        res.end(JSON.stringify(report));
        return;
      }

      // GET /api/payments/status/:orderId
      const statusMatch = /^\/api\/payments\/status\/([a-zA-Z0-9_-]{1,128})$/.exec(
        routePath,
      );
      if (req.method === "GET" && statusMatch) {
        const db = await database();
        const me = await maybeStaff(db, req);
        const key = url.searchParams.get("key") || undefined;
        const result = await getPaymentStatus(
          db,
          statusMatch[1],
          key,
          me,
          transport,
        );
        res.end(JSON.stringify(result));
        return;
      }

      // GET /api/payments/history
      if (req.method === "GET" && routePath === "/api/payments/history") {
        const db = await database();
        const me = await maybeStaff(db, req);
        const key = url.searchParams.get("key") || undefined;
        const mobile = url.searchParams.get("mobile") || undefined;
        if (!me && !key && !mobile) {
          throw new Problem("Provide key, mobile, or staff sign-in.", 401);
        }
        const result = await getPaymentHistory(db, { key, mobile, actor: me });
        res.end(JSON.stringify({ payments: result }));
        return;
      }

      // GET /api/payments/receipt/:paymentId
      const receiptMatch = /^\/api\/payments\/receipt\/([a-zA-Z0-9_-]{1,128})$/.exec(
        routePath,
      );
      if (req.method === "GET" && receiptMatch) {
        const db = await database();
        const me = await maybeStaff(db, req);
        const key = url.searchParams.get("key") || undefined;
        const result = await getPaymentReceipt(db, receiptMatch[1], key, me);
        res.end(JSON.stringify(result));
        return;
      }

      // Admin GET routes
      if (req.method === "GET" && routePath === "/api/admin/payments") {
        const db = await database();
        const me = await getStaff(db, req);
        res.end(JSON.stringify(await getAdminPayments(db, me)));
        return;
      }
      if (req.method === "GET" && routePath === "/api/admin/revenue") {
        const db = await database();
        const me = await getStaff(db, req);
        res.end(JSON.stringify(await getAdminRevenue(db, now, me)));
        return;
      }
      if (req.method === "GET" && routePath === "/api/admin/settlements") {
        const db = await database();
        const me = await getStaff(db, req);
        const sync = url.searchParams.get("sync") === "1";
        res.end(JSON.stringify(await getAdminSettlements(db, me, sync, transport)));
        return;
      }
      if (req.method === "GET" && routePath === "/api/admin/payment-diagnostics") {
        const db = await database();
        const me = await getStaff(db, req);
        res.end(JSON.stringify(await getAdminPaymentDiagnostics(me, now, transport)));
        return;
      }

      // POST routes
      const contentType = String(req.headers["content-type"] || "");
      check(
        req.method === "POST" &&
          (isWebhook || contentType.startsWith("application/json")),
        "Expected a JSON request.",
        405,
      );

      const { rawBody, body } = await readBody(req, isWebhook);
      let result: unknown;

      if (isWebhook) {
        const db = await database();
        await throttle(db, req, "webhook", now, 120);
        const signature = String(req.headers["x-razorpay-signature"] || "");
        const eventId = String(req.headers["x-razorpay-event-id"] || "");
        result = await handleRazorpayWebhook(
          db,
          rawBody,
          signature,
          eventId,
          now,
          transport,
        );
      } else if (
        fixedRoute === "create-order" ||
        routePath === "/api/create-order" ||
        routePath === "/api/payments/create-order"
      ) {
        const db = await database();
        await throttle(db, req, "gateway", now);
        const me = await maybeStaff(db, req);
        result = await createRazorpayOrder(db, body, now, me, transport);
      } else if (
        fixedRoute === "verify-payment" ||
        routePath === "/api/verify-payment" ||
        routePath === "/api/payments/verify"
      ) {
        const db = await database();
        await throttle(db, req, "verify", now);
        const me = await maybeStaff(db, req);
        const order = await verifyRazorpayPayment(db, body, now, me, transport);
        result = { ok: true, verified: true, order };
      } else if (routePath === "/api/payments/refund") {
        const db = await database();
        await throttle(db, req, "refund", now);
        const me = await getStaff(db, req);
        result = await issueRefund(db, body, now, me, transport);
      } else if (routePath === "/api/admin/payments/reconcile") {
        const db = await database();
        await throttle(db, req, "reconcile", now);
        const me = await getStaff(db, req);
        result = await reconcilePayments(db, body, now, me, transport);
      } else if (routePath === "/api/orders/verify-collection") {
        const db = await database();
        const me = await getStaff(db, req);
        const parsed = v.verifyCollection.parse(body);
        await throttle(db, req, "collect:" + parsed.id, now, 5);
        const order = await updateOrder(
          db,
          { id: parsed.id, op: "collect", code: parsed.code },
          now,
          me,
        );
        result = { ok: true, order };
      } else if (routePath === "/api/orders/regenerate-collection") {
        const db = await database();
        const me = await getStaff(db, req);
        await throttle(db, req, "regenerateCollection", now, 10);
        result = await regenerateCollectionCode(db, body, now, me);
      } else if (routePath === "/api/admin/backfill-collection-codes") {
        const db = await database();
        const me = await getStaff(db, req);
        result = await backfillCollectionCodes(db, now, me);
      } else {
        result =
          menuOnly && v.action.parse(body).action === "catalog"
            ? closedCatalog()
            : await handle(await database(), req, res, body, transport);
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
              : invalid
                ? "Please check what you entered and try again."
                : "Something went wrong on our end. Please try again.",
        }),
      );
    }
  };
}
