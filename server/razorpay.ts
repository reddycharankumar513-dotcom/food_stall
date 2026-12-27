import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import Razorpay from "razorpay";
import {
  dateIST,
  receiptNumber,
  type GatewayDiagnostic,
  type Order,
  type PaymentRecord,
  type RefundRecord,
  type RevenueSummary,
  type SettlementRecord,
  type Staff,
  type TransactionRecord,
} from "../src/model.js";
import {
  audit,
  check,
  checkoutId,
  Problem,
  updateOrder,
} from "./orders.js";
import { ensureOrderCollectionCode } from "./collection.js";
import { assertRazorpayEnv, gatewayEnabled, razorpayConfig } from "./paymentConfig.js";
import type { Db, Tx } from "./store.js";
import * as v from "./validation.js";

const SYSTEM: Staff = {
  id: "razorpay",
  email: "razorpay",
  role: "admin",
  active: true,
};

export type RazorpayOrderEntity = {
  id: string;
  amount: number;
  currency: string;
  receipt?: string;
  status: string;
  notes?: Record<string, string>;
};

export type RazorpayPaymentEntity = {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  method?: string;
  captured?: boolean;
  fee?: number;
  tax?: number;
  amount_refunded?: number;
  refund_status?: string | null;
  settlement_id?: string | null;
  error_code?: string | null;
  error_description?: string | null;
  notes?: Record<string, string>;
  created_at?: number;
};

export type RazorpayRefundEntity = {
  id: string;
  payment_id: string;
  amount: number;
  currency: string;
  status: string;
  receipt?: string | null;
  notes?: Record<string, string>;
  created_at?: number;
};

export type RazorpaySettlementEntity = {
  id: string;
  utr?: string | null;
  amount: number;
  fees: number;
  tax: number;
  status: string;
  created_at?: number;
  settled_at?: number | null;
};

export type RazorpayTransport = {
  createOrder: (params: {
    amount: number;
    currency: string;
    receipt: string;
    notes: Record<string, string>;
  }) => Promise<RazorpayOrderEntity>;
  fetchPayment: (paymentId: string) => Promise<RazorpayPaymentEntity>;
  fetchOrderPayments: (razorpayOrderId: string) => Promise<RazorpayPaymentEntity[]>;
  refundPayment: (
    paymentId: string,
    params: { amount?: number; notes?: Record<string, string>; receipt?: string },
  ) => Promise<RazorpayRefundEntity>;
  fetchSettlements: (count?: number) => Promise<RazorpaySettlementEntity[]>;
  checkConnectivity: () => Promise<{
    ok: boolean;
    statusCode?: number;
    errorCode?: string;
    description?: string;
    source?: string;
    step?: string;
    reason?: string;
    error?: string;
  }>;
};

function sdkClient() {
  const { keyId, keySecret } = assertRazorpayEnv();
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

function mapGatewayError(err: unknown): Problem {
  const e = err as {
    statusCode?: number;
    error?: { code?: string; description?: string };
    message?: string;
  };
  const status = typeof e?.statusCode === "number" ? e.statusCode : 502;
  const desc = e?.error?.description || e?.message || "Payment gateway request failed.";
  const code = e?.error?.code ? `${e.error.code}: ` : "";
  if (desc === "Access Denied" && status === 400) {
    return new Problem(
      "Razorpay error (BAD_REQUEST_ERROR: Access Denied) — Key authentication succeeded, but live API access is restricted on this merchant account. Complete KYC/merchant activation, website verification, and API permissions in Razorpay Dashboard, or switch to Test Mode (rzp_test_*) keys.",
      400,
    );
  }
  return new Problem(`Razorpay error (${code}${desc})`, status >= 500 ? 502 : 400);
}

const sdkTransport: RazorpayTransport = {
  async createOrder(params) {
    try {
      const order = await sdkClient().orders.create(params);
      return {
        id: String(order.id),
        amount: Number(order.amount),
        currency: String(order.currency),
        receipt: order.receipt ? String(order.receipt) : undefined,
        status: String(order.status),
      };
    } catch (err) {
      throw mapGatewayError(err);
    }
  },
  async fetchPayment(paymentId) {
    try {
      const p = await sdkClient().payments.fetch(paymentId);
      return {
        id: String(p.id),
        order_id: String(p.order_id || ""),
        amount: Number(p.amount),
        currency: String(p.currency || "INR"),
        status: String(p.status),
        method: p.method ? String(p.method) : undefined,
        captured: Boolean(p.captured),
        fee: typeof p.fee === "number" ? p.fee : 0,
        tax: typeof p.tax === "number" ? p.tax : 0,
        amount_refunded: typeof p.amount_refunded === "number" ? p.amount_refunded : 0,
        refund_status: p.refund_status ? String(p.refund_status) : null,
        settlement_id: (p as { settlement_id?: string | null }).settlement_id
          ? String((p as { settlement_id?: string | null }).settlement_id)
          : null,
        error_code: p.error_code ? String(p.error_code) : null,
        error_description: p.error_description ? String(p.error_description) : null,
        notes: (p.notes as Record<string, string> | undefined) ?? undefined,
        created_at: typeof p.created_at === "number" ? p.created_at : undefined,
      };
    } catch (err) {
      throw mapGatewayError(err);
    }
  },
  async fetchOrderPayments(razorpayOrderId) {
    try {
      const res = await sdkClient().orders.fetchPayments(razorpayOrderId);
      const items = Array.isArray(res?.items) ? res.items : [];
      return items.map((p) => ({
        id: String(p.id),
        order_id: String(p.order_id || razorpayOrderId),
        amount: Number(p.amount),
        currency: String(p.currency || "INR"),
        status: String(p.status),
        method: p.method ? String(p.method) : undefined,
        captured: Boolean(p.captured),
        fee: typeof p.fee === "number" ? p.fee : 0,
        tax: typeof p.tax === "number" ? p.tax : 0,
        amount_refunded: typeof p.amount_refunded === "number" ? p.amount_refunded : 0,
        refund_status: p.refund_status ? String(p.refund_status) : null,
        settlement_id: (p as { settlement_id?: string | null }).settlement_id
          ? String((p as { settlement_id?: string | null }).settlement_id)
          : null,
        error_code: p.error_code ? String(p.error_code) : null,
        error_description: p.error_description ? String(p.error_description) : null,
        created_at: typeof p.created_at === "number" ? p.created_at : undefined,
      }));
    } catch (err) {
      throw mapGatewayError(err);
    }
  },
  async refundPayment(paymentId, params) {
    try {
      const r = await sdkClient().payments.refund(paymentId, params);
      return {
        id: String(r.id),
        payment_id: String(r.payment_id || paymentId),
        amount: Number(r.amount),
        currency: String(r.currency || "INR"),
        status: String(r.status || "processed"),
        receipt: r.receipt ? String(r.receipt) : null,
        created_at: typeof r.created_at === "number" ? r.created_at : undefined,
      };
    } catch (err) {
      throw mapGatewayError(err);
    }
  },
  async fetchSettlements(count = 25) {
    try {
      const res = await sdkClient().settlements.all({ count });
      const items = Array.isArray(res?.items) ? res.items : [];
      return items.map((s) => ({
        id: String(s.id),
        utr: s.utr ? String(s.utr) : null,
        amount: Number(s.amount || 0),
        fees: Number(s.fees || 0),
        tax: Number(s.tax || 0),
        status: String(s.status || "processed"),
        created_at: typeof s.created_at === "number" ? s.created_at : undefined,
        settled_at: typeof (s as { settled_at?: number }).settled_at === "number"
          ? Number((s as { settled_at?: number }).settled_at)
          : undefined,
      }));
    } catch (err) {
      throw mapGatewayError(err);
    }
  },
  async checkConnectivity() {
    try {
      const { keyId, keySecret } = assertRazorpayEnv();
      const res = await fetch("https://api.razorpay.com/v1/orders?count=1", {
        headers: {
          Authorization:
            "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64"),
        },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return { ok: true, statusCode: res.status };
      const text = await res.text();
      let json: {
        error?: {
          code?: string;
          description?: string;
          source?: string;
          step?: string;
          reason?: string;
        };
      } = {};
      try {
        json = JSON.parse(text);
      } catch {
        // non-JSON response
      }
      const errObj = json.error || {};
      const desc = errObj.description || `HTTP ${res.status}`;
      return {
        ok: false,
        statusCode: res.status,
        errorCode: errObj.code,
        description: desc,
        source: errObj.source,
        step: errObj.step,
        reason: errObj.reason,
        error: desc,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Connection failed";
      return {
        ok: false,
        statusCode: 502,
        error: message,
      };
    }
  },
};

let probeCache: { key: string; at: number; value: GatewayDiagnostic } | undefined;
export const clearGatewayProbeCache = () => {
  probeCache = undefined;
};

export async function probeGatewayDiagnostic(
  now = Date.now(),
  transport: RazorpayTransport = sdkTransport,
  forceFresh = false,
): Promise<GatewayDiagnostic> {
  const cfg = razorpayConfig();
  const cacheKey = `${cfg.mode}:${cfg.keyId}:${cfg.keyFormatValid}`;
  if (
    !forceFresh &&
    probeCache &&
    probeCache.key === cacheKey &&
    now - probeCache.at < 60_000
  ) {
    return probeCache.value;
  }

  let apiReachable = false;
  let httpStatus: number | undefined;
  let errorCode: string | undefined;
  let source: string | undefined;
  let step: string | undefined;
  let reason: string | undefined;
  let errorMsg =
    cfg.keyId && cfg.keyId === cfg.keySecret
      ? "RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must not be identical."
      : cfg.modeMismatch
        ? `RAZORPAY_MODE (${cfg.requestedMode}) does not match key prefix.`
        : cfg.keyFormatValid
          ? ""
          : "Razorpay keys missing or malformed.";
  let authStatus: GatewayDiagnostic["authStatus"] = "unconfigured";

  if (cfg.keyFormatValid) {
    const res = await transport.checkConnectivity();
    apiReachable = res.ok;
    httpStatus = res.statusCode;
    errorCode = res.errorCode;
    source = res.source;
    step = res.step;
    reason = res.reason;
    if (res.ok) {
      authStatus = "authenticated";
    } else {
      errorMsg = res.description || res.error || "Razorpay check failed.";
      if (res.statusCode === 400 && errorMsg === "Access Denied") {
        authStatus = "authenticated_access_denied";
      } else {
        authStatus = "invalid_credentials";
      }
    }
  }

  const diag: GatewayDiagnostic = {
    provider: cfg.provider,
    mode: cfg.mode,
    requestedMode: cfg.requestedMode,
    currency: cfg.currency,
    keyIdPrefix: cfg.keyId ? `${cfg.keyId.slice(0, 12)}...` : "",
    configured: cfg.keyFormatValid,
    webhookConfigured: cfg.webhookConfigured,
    testConfigured: cfg.testConfigured,
    liveConfigured: cfg.liveConfigured,
    apiReachable,
    authStatus,
    ...(httpStatus !== undefined && { httpStatus }),
    ...(errorCode && { errorCode }),
    ...(source && { source }),
    ...(step && { step }),
    ...(reason && { reason }),
    ...(errorMsg && { error: errorMsg }),
    checkedAt: now,
  };
  probeCache = { key: cacheKey, at: now, value: diag };
  return diag;
}

export const signCheckoutPayload = (orderId: string, paymentId: string, secret: string) =>
  createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");

export const signWebhookPayload = (rawBody: string | Buffer, secret: string) =>
  createHmac("sha256", secret).update(rawBody).digest("hex");

export function timingSafeHexMatch(expectedHex: string, actualHex: string) {
  const a = Buffer.from(expectedHex.trim().toLowerCase(), "hex");
  const b = Buffer.from(actualHex.trim().toLowerCase(), "hex");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function logPaymentAudit(
  t: Tx,
  entry: {
    actor: string;
    action: string;
    orderId?: string;
    paymentId?: string;
    status: string;
    detail: string;
  },
  now: number,
) {
  const id = randomUUID();
  t.put("payment_audit_logs/" + id, {
    id,
    actor: entry.actor,
    action: entry.action,
    orderId: entry.orderId ?? "",
    paymentId: entry.paymentId ?? "",
    status: entry.status,
    detail: entry.detail,
    created: now,
  });
  audit(t, entry.actor, entry.action, entry.detail, now);
}

function putTransaction(t: Tx, tx: TransactionRecord) {
  t.put("transactions/" + tx.id, tx);
}

async function assertOrderAccess(
  db: Db,
  id: string,
  suppliedKey: string | undefined,
  actor?: Staff,
) {
  if (actor?.active) return;
  const saved = await db.get<{ key: string }>("keys/" + id);
  check(
    saved?.key && suppliedKey && saved.key === suppliedKey,
    "This receipt is only available from the browser that placed the order or by staff sign-in.",
    403,
  );
}

export async function createRazorpayOrder(
  db: Db,
  input: unknown,
  now: number,
  actor?: Staff,
  transport: RazorpayTransport = sdkTransport,
) {
  const body = v.verify.parse(input);
  const cfg = assertRazorpayEnv();
  check(gatewayEnabled(db), "Online Razorpay payments are not configured.", 503);

  const id = await checkoutId(db, body.id);
  const order = await db.get<Order>("orders/" + id);
  check(order, "Order not found.", 404);
  await assertOrderAccess(db, id, body.key, actor);
  check(order.method === "online", "Order is not set up for online payment.");

  if (order.payment === "Paid") {
    return {
      paid: true,
      order,
      keyId: cfg.keyId,
      currency: cfg.currency,
      amount: order.total,
      orderId: order.razorpayOrderId ?? order.reference,
      mode: cfg.mode,
    };
  }
  check(
    order.stage === "Pending payment",
    "This checkout session has expired or is no longer active.",
  );

  // Idempotent reuse of an already-created Razorpay Order for the same checkout.
  if (order.gateway === "Razorpay" && order.razorpayOrderId) {
    return {
      paid: false,
      order,
      keyId: cfg.keyId,
      currency: cfg.currency,
      amount: order.total,
      orderId: order.razorpayOrderId,
      mode: cfg.mode,
      prefill: {
        name: order.name,
        contact: order.mobile,
      },
    };
  }

  check(order.total >= 100 && Number.isInteger(order.total), "Invalid order amount.", 400);

  if (cfg.mode === "live") {
    const diag = await probeGatewayDiagnostic(now, transport);
    if (!diag.apiReachable) {
      throw new Problem(
        diag.authStatus === "authenticated_access_denied"
          ? "Live Razorpay checkout is temporarily paused while merchant account API access is restricted (Access Denied). Please pay using Cash at stall."
          : `Razorpay gateway unavailable (${diag.error || "check configuration"}).`,
        503,
      );
    }
  }

  const isTest = cfg.mode === "test";
  const createdOrder = await transport.createOrder({
    amount: order.total,
    currency: cfg.currency,
    receipt: order.id,
    notes: {
      internalOrderId: order.id,
      stall: "Live Parotta",
      customerName: order.name.slice(0, 60),
      mode: cfg.mode,
    },
  });

  const savedOrder = await db.tx(async (t) => {
    const fresh = await t.get<Order>("orders/" + id);
    check(fresh, "Order not found.", 404);
    if (fresh.payment === "Paid") return fresh;
    if (fresh.razorpayOrderId) return fresh;
    const updated: Order = {
      ...fresh,
      gateway: "Razorpay",
      mode: isTest ? "test" : "live",
      ...(isTest && { isTest: true }),
      razorpayOrderId: createdOrder.id,
      reference: createdOrder.id,
      updated: now,
    };
    t.put("orders/" + id, updated);
    t.put("razorpay_orders/" + createdOrder.id, { order: id });
    t.put("payments/" + id, {
      order: id,
      orderId: updated.orderId,
      mode: updated.mode,
      ...(isTest && { isTest: true }),
      razorpayOrderId: createdOrder.id,
      customerId: updated.mobile || id,
      customerName: updated.name,
      method: updated.method,
      paymentMethod: "razorpay",
      amount: updated.total,
      currency: cfg.currency,
      status: updated.payment,
      verified: false,
      reference: createdOrder.id,
      receipt: id,
      fee: 0,
      tax: 0,
      netAmount: updated.total,
      paidAt: 0,
      created: updated.created,
      updated: now,
    } satisfies PaymentRecord);
    putTransaction(t, {
      id: "ord_" + createdOrder.id,
      orderId: id,
      mode: updated.mode,
      ...(isTest && { isTest: true }),
      razorpayOrderId: createdOrder.id,
      type: "order_created",
      method: "razorpay",
      amount: updated.total,
      currency: cfg.currency,
      status: createdOrder.status,
      created: now,
    });
    logPaymentAudit(
      t,
      {
        actor: actor?.email || "guest",
        action: "Razorpay order created",
        orderId: id,
        status: "created",
        detail: `${id} (${createdOrder.id})`,
      },
      now,
    );
    return updated;
  });

  return {
    paid: savedOrder.payment === "Paid",
    order: savedOrder,
    keyId: cfg.keyId,
    currency: cfg.currency,
    amount: savedOrder.total,
    orderId: savedOrder.razorpayOrderId || createdOrder.id,
    mode: cfg.mode,
    prefill: {
      name: savedOrder.name,
      contact: savedOrder.mobile,
    },
  };
}

async function applyCapturedPayment(
  db: Db,
  order: Order,
  payment: RazorpayPaymentEntity,
  now: number,
  actor: Staff,
  source: "checkout_verify" | "webhook" | "reconcile",
) {
  const cfg = razorpayConfig();
  check(
    payment.amount === order.total,
    "Payment amount mismatch with server order total.",
    409,
  );
  check(
    (payment.currency || "INR").toUpperCase() === cfg.currency,
    "Payment currency mismatch.",
    409,
  );
  check(
    payment.status === "captured",
    `Payment is not captured yet (status: ${payment.status}).`,
    409,
  );
  if (order.razorpayOrderId && payment.order_id && order.razorpayOrderId !== payment.order_id) {
    throw new Problem("Razorpay order ID mismatch.", 409);
  }

  const confirmed = await updateOrder(
    db,
    { id: order.id, op: "approve" },
    now,
    actor,
    {
      gateway: "Razorpay",
      reference: payment.id,
      razorpayOrderId: payment.order_id || order.razorpayOrderId,
      razorpayPaymentId: payment.id,
      paymentMethod: payment.method || "online",
      fee: payment.fee ?? 0,
      tax: payment.tax ?? 0,
      settlementId: payment.settlement_id || undefined,
      settlementStatus: payment.settlement_id ? "settled" : "pending",
    },
  );

  await db.tx(async (t) => {
    putTransaction(t, {
      id: "cap_" + payment.id,
      orderId: order.id,
      ...(order.mode && { mode: order.mode }),
      ...(order.isTest && { isTest: true }),
      orderNumber: confirmed.orderId,
      razorpayOrderId: payment.order_id || order.razorpayOrderId,
      razorpayPaymentId: payment.id,
      type: "captured",
      method: payment.method || "online",
      amount: payment.amount,
      currency: payment.currency || cfg.currency,
      fee: payment.fee ?? 0,
      tax: payment.tax ?? 0,
      status: "captured",
      created: now,
    });
    logPaymentAudit(
      t,
      {
        actor: actor.email,
        action: `Payment verified (${source})`,
        orderId: order.id,
        paymentId: payment.id,
        status: "captured",
        detail: `${receiptNumber(confirmed)} · ${payment.id}`,
      },
      now,
    );
  });

  return confirmed;
}

export async function verifyRazorpayPayment(
  db: Db,
  input: unknown,
  now: number,
  actor?: Staff,
  transport: RazorpayTransport = sdkTransport,
) {
  const body = v.razorpayVerify.parse(input);
  const cfg = assertRazorpayEnv();

  // Resolve internal order from supplied id/orderId or razorpay_order_id mapping
  let internalId = body.id || body.orderId || "";
  if (!internalId) {
    const link = await db.get<{ order: string }>("razorpay_orders/" + body.razorpay_order_id);
    check(link?.order, "Order mapping not found for this payment.", 404);
    internalId = link.order;
  }
  internalId = await checkoutId(db, internalId);
  const order = await db.get<Order>("orders/" + internalId);
  check(order, "Order not found.", 404);
  await assertOrderAccess(db, internalId, body.key, actor);
  check(order.method === "online" && order.gateway === "Razorpay", "Order does not use Razorpay.", 409);

  if (order.razorpayOrderId) {
    check(
      order.razorpayOrderId === body.razorpay_order_id,
      "Razorpay order ID does not match this order.",
      400,
    );
  }

  // Constant-time HMAC-SHA256 verification of razorpay_order_id|razorpay_payment_id
  const expectedSig = signCheckoutPayload(
    body.razorpay_order_id,
    body.razorpay_payment_id,
    cfg.keySecret,
  );
  if (!timingSafeHexMatch(expectedSig, body.razorpay_signature)) {
    await db.tx(async (t) => {
      logPaymentAudit(
        t,
        {
          actor: actor?.email || "guest",
          action: "Invalid payment signature",
          orderId: order.id,
          paymentId: body.razorpay_payment_id,
          status: "rejected",
          detail: `${order.id} · signature mismatch`,
        },
        now,
      );
    });
    throw new Problem("Invalid payment signature.", 400);
  }

  if (order.payment === "Paid" && order.razorpayPaymentId === body.razorpay_payment_id) {
    return order;
  }

  const fetched = await transport.fetchPayment(body.razorpay_payment_id);
  check(
    fetched.order_id === body.razorpay_order_id,
    "Payment does not belong to this Razorpay order.",
    409,
  );

  return applyCapturedPayment(
    db,
    order,
    fetched,
    now,
    actor ?? SYSTEM,
    "checkout_verify",
  );
}

export async function handleRazorpayWebhook(
  db: Db,
  rawBody: string,
  signature: string,
  eventId: string,
  now: number,
  transport: RazorpayTransport = sdkTransport,
) {
  const cfg = razorpayConfig();
  check(cfg.webhookSecret, "RAZORPAY_WEBHOOK_SECRET is not configured.", 503);
  check(signature, "Missing X-Razorpay-Signature header.", 401);

  const expected = signWebhookPayload(rawBody, cfg.webhookSecret);
  if (!timingSafeHexMatch(expected, signature)) {
    await db.tx(async (t) => {
      logPaymentAudit(
        t,
        {
          actor: "webhook",
          action: "Webhook signature rejected",
          status: "rejected",
          detail: eventId || "invalid signature",
        },
        now,
      );
    });
    throw new Problem("Invalid webhook signature.", 401);
  }

  let payload: {
    event?: string;
    created_at?: number;
    payload?: {
      payment?: { entity?: RazorpayPaymentEntity };
      order?: { entity?: RazorpayOrderEntity };
      refund?: { entity?: RazorpayRefundEntity };
      settlement?: { entity?: RazorpaySettlementEntity };
    };
  };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    throw new Problem("Invalid webhook JSON payload.", 400);
  }

  const eventName = String(payload?.event || "");
  const dedupeKey =
    eventId.trim() ||
    createHmac("sha256", "evt").update(rawBody).digest("hex").slice(0, 32);

  const priorEvent = await db.get<{ status: string }>("webhook_events/" + dedupeKey);
  if (priorEvent) {
    return { duplicate: true, event: eventName, eventId: dedupeKey };
  }

  const paymentEntity = payload?.payload?.payment?.entity;
  const orderEntity = payload?.payload?.order?.entity;
  const refundEntity = payload?.payload?.refund?.entity;
  const settlementEntity = payload?.payload?.settlement?.entity;

  if (eventName === "payment.captured" || eventName === "order.paid") {
    const rzpOrderId = paymentEntity?.order_id || orderEntity?.id || "";
    const internalFromNotes =
      paymentEntity?.notes?.internalOrderId || orderEntity?.notes?.internalOrderId;
    const link = rzpOrderId
      ? await db.get<{ order: string }>("razorpay_orders/" + rzpOrderId)
      : undefined;
    const orderId = link?.order || internalFromNotes || "";
    const order = orderId ? await db.get<Order>("orders/" + orderId) : undefined;

    if (order && paymentEntity) {
      if (order.payment !== "Paid") {
        // Fetch live payment details to guarantee authoritative status & fees when possible
        let verifiedEntity = paymentEntity;
        try {
          if (paymentEntity.id) {
            verifiedEntity = await transport.fetchPayment(paymentEntity.id);
          }
        } catch {
          // Webhook signature itself is already HMAC-verified; use verifiedEntity payload if fetch unavailable
        }
        if (verifiedEntity.status === "captured") {
          await applyCapturedPayment(db, order, verifiedEntity, now, SYSTEM, "webhook");
        }
      }
    }
  } else if (eventName === "payment.authorized" && paymentEntity) {
    const link = paymentEntity.order_id
      ? await db.get<{ order: string }>("razorpay_orders/" + paymentEntity.order_id)
      : undefined;
    const order = link?.order ? await db.get<Order>("orders/" + link.order) : undefined;
    if (order) {
      await db.tx(async (t) => {
        putTransaction(t, {
          id: "auth_" + paymentEntity.id,
          orderId: order.id,
          razorpayOrderId: paymentEntity.order_id,
          razorpayPaymentId: paymentEntity.id,
          type: "authorized",
          method: paymentEntity.method || "online",
          amount: paymentEntity.amount,
          currency: paymentEntity.currency || "INR",
          status: "authorized",
          created: now,
        });
      });
    }
  } else if (eventName === "payment.failed" && paymentEntity) {
    const link = paymentEntity.order_id
      ? await db.get<{ order: string }>("razorpay_orders/" + paymentEntity.order_id)
      : undefined;
    const order = link?.order ? await db.get<Order>("orders/" + link.order) : undefined;
    if (order && order.payment !== "Paid" && order.payment !== "Refunded") {
      if (order.stage === "Pending payment") {
        await updateOrder(db, { id: order.id, op: "cancel" }, now, SYSTEM).catch(() => undefined);
      }
      await db.tx(async (t) => {
        putTransaction(t, {
          id: "fail_" + paymentEntity.id,
          orderId: order.id,
          razorpayOrderId: paymentEntity.order_id,
          razorpayPaymentId: paymentEntity.id,
          type: "failed",
          method: paymentEntity.method || "online",
          amount: paymentEntity.amount,
          currency: paymentEntity.currency || "INR",
          status: "failed",
          created: now,
        });
        logPaymentAudit(
          t,
          {
            actor: "webhook",
            action: "Payment failed",
            orderId: order.id,
            paymentId: paymentEntity.id,
            status: "failed",
            detail: `${order.id} · ${paymentEntity.error_code || "failed"}`,
          },
          now,
        );
      });
    }
  } else if (
    (eventName === "refund.created" ||
      eventName === "refund.processed" ||
      eventName === "refund.failed") &&
    refundEntity
  ) {
    const payments = await db.list<PaymentRecord>("payments");
    const match = payments.find(
      (p) => p.razorpayPaymentId === refundEntity.payment_id,
    );
    await db.tx(async (t) => {
      t.put("refunds/" + refundEntity.id, {
        id: refundEntity.id,
        order: match?.order ?? "",
        orderId: match?.orderId,
        paymentId: refundEntity.payment_id,
        razorpayOrderId: match?.razorpayOrderId,
        amount: refundEntity.amount,
        currency: refundEntity.currency || "INR",
        status: refundEntity.status || eventName.split(".")[1] || "processed",
        created: now,
        processedAt: eventName === "refund.processed" ? now : undefined,
        actor: "webhook",
      } satisfies RefundRecord);
      putTransaction(t, {
        id: "ref_" + refundEntity.id + "_" + eventName.split(".")[1],
        orderId: match?.order ?? "",
        orderNumber: match?.orderId,
        razorpayPaymentId: refundEntity.payment_id,
        refundId: refundEntity.id,
        type: "refund",
        method: match?.paymentMethod || "online",
        amount: refundEntity.amount,
        currency: refundEntity.currency || "INR",
        status: refundEntity.status || eventName.split(".")[1],
        created: now,
      });
    });
    if (eventName === "refund.processed" && match?.order) {
      const ord = await db.get<Order>("orders/" + match.order);
      if (ord && ord.payment === "Paid") {
        await updateOrder(db, { id: ord.id, op: "refund" }, now, SYSTEM).catch(() => undefined);
      }
    }
  } else if (eventName === "settlement.processed" && settlementEntity) {
    await db.tx(async (t) => {
      t.put("settlements/" + settlementEntity.id, {
        id: settlementEntity.id,
        utr: settlementEntity.utr || "",
        amount: settlementEntity.amount,
        fees: settlementEntity.fees,
        tax: settlementEntity.tax,
        status: settlementEntity.status || "processed",
        created: (settlementEntity.created_at || Math.floor(now / 1000)) * 1000,
        settledAt: (settlementEntity.settled_at || Math.floor(now / 1000)) * 1000,
      } satisfies SettlementRecord);
      logPaymentAudit(
        t,
        {
          actor: "webhook",
          action: "Settlement processed",
          status: "processed",
          detail: `${settlementEntity.id} · UTR ${settlementEntity.utr || "pending"}`,
        },
        now,
      );
    });
  }

  await db.tx(async (t) => {
    t.put("webhook_events/" + dedupeKey, {
      id: dedupeKey,
      event: eventName,
      status: "processed",
      processedAt: now,
    });
  });

  return { duplicate: false, event: eventName, eventId: dedupeKey };
}

export async function issueRefund(
  db: Db,
  input: unknown,
  now: number,
  actor: Staff,
  transport: RazorpayTransport = sdkTransport,
) {
  check(actor.active && actor.role === "admin", "Administrator access required.", 403);
  const body = v.razorpayRefund.parse(input);
  const id = await checkoutId(db, body.orderId);
  const order = await db.get<Order>("orders/" + id);
  check(order, "Order not found.", 404);
  check(order.payment === "Paid", "Only paid orders can be refunded.", 409);

  const amount = body.amount ?? order.total;
  check(amount <= order.total, "Refund amount cannot exceed the paid order amount.", 400);

  let gatewayRefund: RazorpayRefundEntity | undefined;
  if (order.method === "online" && order.razorpayPaymentId) {
    gatewayRefund = await transport.refundPayment(order.razorpayPaymentId, {
      amount,
      receipt: `ref_${order.id}`,
      notes: {
        orderId: order.id,
        reason: body.reason || "Customer refund",
        actor: actor.email,
      },
    });
  }

  const updated = await updateOrder(db, { id: order.id, op: "refund" }, now, actor);
  await db.tx(async (t) => {
    const refId = gatewayRefund?.id || "manual_" + randomUUID();
    const rec: Order = {
      ...updated,
      refundId: refId,
      refundAmount: amount,
      updated: now,
    };
    t.put("orders/" + order.id, rec);
    t.put("refunds/" + refId, {
      id: refId,
      order: order.id,
      orderId: updated.orderId,
      paymentId: order.razorpayPaymentId,
      razorpayOrderId: order.razorpayOrderId,
      amount,
      currency: "INR",
      status: gatewayRefund?.status || "processed",
      reason: body.reason || "Admin refund",
      created: now,
      processedAt: now,
      actor: actor.email,
    } satisfies RefundRecord);
    putTransaction(t, {
      id: "ref_" + refId,
      orderId: order.id,
      orderNumber: updated.orderId,
      razorpayOrderId: order.razorpayOrderId,
      razorpayPaymentId: order.razorpayPaymentId,
      refundId: refId,
      type: "refund",
      method: order.paymentMethod || order.method,
      amount,
      currency: "INR",
      status: gatewayRefund?.status || "processed",
      created: now,
    });
    logPaymentAudit(
      t,
      {
        actor: actor.email,
        action: "Refund issued",
        orderId: order.id,
        paymentId: order.razorpayPaymentId,
        status: "refunded",
        detail: `${receiptNumber(updated)} · ${refId}`,
      },
      now,
    );
  });

  return { order: updated, refundId: gatewayRefund?.id ?? null };
}

export async function reconcilePayments(
  db: Db,
  input: unknown,
  now: number,
  actor: Staff,
  transport: RazorpayTransport = sdkTransport,
) {
  check(actor.active && actor.role === "admin", "Administrator access required.", 403);
  const { orderId } = v.reconcile.parse(input ?? {});
  const orders = orderId
    ? [await db.get<Order>("orders/" + (await checkoutId(db, orderId)))].filter(
        (x): x is Order => !!x,
      )
    : (await db.list<Order>("orders")).filter(
        (o) =>
          o.method === "online" &&
          o.gateway === "Razorpay" &&
          !!o.razorpayOrderId &&
          (o.payment === "Pending" || o.payment === "Paid"),
      );

  let updatedCount = 0;
  for (const order of orders) {
    if (!order.razorpayOrderId) continue;
    const list = await transport.fetchOrderPayments(order.razorpayOrderId);
    const captured = list.find((p) => p.status === "captured");
    if (captured) {
      await applyCapturedPayment(db, order, captured, now, actor, "reconcile");
      updatedCount++;
    }
  }

  // Also sync settlements best-effort
  let settlementsSynced = 0;
  try {
    const items = await transport.fetchSettlements(25);
    await db.tx(async (t) => {
      for (const s of items) {
        t.put("settlements/" + s.id, {
          id: s.id,
          utr: s.utr || "",
          amount: s.amount,
          fees: s.fees,
          tax: s.tax,
          status: s.status,
          created: (s.created_at || Math.floor(now / 1000)) * 1000,
          settledAt: s.settled_at ? s.settled_at * 1000 : undefined,
        } satisfies SettlementRecord);
        settlementsSynced++;
      }
      logPaymentAudit(
        t,
        {
          actor: actor.email,
          action: "Reconciliation run",
          status: "ok",
          detail: `${updatedCount} orders updated, ${settlementsSynced} settlements synced`,
        },
        now,
      );
    });
  } catch {
    // Settlement API may require additional merchant permissions or test account limits; ignore cleanly
  }

  return { checked: orders.length, updatedCount, settlementsSynced };
}

export async function getPaymentStatus(
  db: Db,
  idInput: string,
  suppliedKey: string | undefined,
  actor?: Staff,
  transport?: RazorpayTransport,
) {
  const cleanId = v.getId.parse({ id: idInput }).id;
  const id = await checkoutId(db, cleanId);
  let order = await db.get<Order>("orders/" + id);
  check(order, "Order not found.", 404);
  await assertOrderAccess(db, id, suppliedKey, actor);

  // If online order is still pending and Razorpay order exists, optionally reconcile live
  if (
    transport &&
    order.method === "online" &&
    order.payment === "Pending" &&
    order.razorpayOrderId &&
    gatewayEnabled(db)
  ) {
    try {
      const list = await transport.fetchOrderPayments(order.razorpayOrderId);
      const captured = list.find((p) => p.status === "captured");
      if (captured) {
        order = await applyCapturedPayment(db, order, captured, Date.now(), SYSTEM, "reconcile");
      }
    } catch {
      // Do not fail status lookup if Razorpay check errors transiently
    }
  }

  const ensured = await ensureOrderCollectionCode(db, order);
  const current = ensured ?? order;
  const payment = await db.get<PaymentRecord>("payments/" + id);
  return {
    orderId: current.id,
    receiptNumber: receiptNumber(current),
    stage: current.stage,
    payment: current.payment,
    method: current.method,
    paymentMethod: current.paymentMethod || payment?.paymentMethod || current.method,
    amount: current.total,
    currency: "INR",
    razorpayOrderId: current.razorpayOrderId,
    razorpayPaymentId: current.razorpayPaymentId,
    ...(current.payment === "Paid" &&
      current.stage !== "Completed" &&
      current.stage !== "Cancelled" &&
      current.collection && { collection: current.collection }),
    paidAt: current.paidAt,
    refundedAt: current.refundedAt,
    completedAt: current.completedAt,
  };
}

export async function getPaymentHistory(
  db: Db,
  filters: { key?: string; mobile?: string; actor?: Staff },
) {
  if (filters.actor?.active && filters.actor.role !== "kitchen") {
    const payments = await db.list<PaymentRecord>("payments");
    return payments.sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0));
  }
  const orders = await db.list<Order>("orders");
  const matched: Order[] = [];
  for (const o of orders) {
    if (filters.mobile && o.mobile === filters.mobile) {
      matched.push(o);
      continue;
    }
    if (filters.key) {
      const k = await db.get<{ key: string }>("keys/" + o.id);
      if (k?.key === filters.key) matched.push(o);
    }
  }
  return matched
    .sort((a, b) => b.created - a.created)
    .map((o) => ({
      order: o.id,
      orderId: o.orderId,
      razorpayOrderId: o.razorpayOrderId,
      razorpayPaymentId: o.razorpayPaymentId,
      customerName: o.name,
      method: o.method,
      paymentMethod: o.paymentMethod || o.method,
      amount: o.total,
      currency: "INR",
      status: o.payment,
      verified: o.payment === "Paid" || o.payment === "Refunded",
      reference: o.reference,
      paidAt: o.paidAt,
      created: o.created,
      updated: o.updated,
    }));
}

export async function getPaymentReceipt(
  db: Db,
  paymentOrOrderId: string,
  suppliedKey: string | undefined,
  actor?: Staff,
) {
  const cleanId = v.getId.parse({ id: paymentOrOrderId }).id;
  const payments = await db.list<PaymentRecord>("payments");
  let match = payments.find(
    (p) =>
      p.razorpayPaymentId === cleanId ||
      p.order === cleanId ||
      p.orderId === cleanId,
  );
  let orderId = match?.order;
  if (!orderId) orderId = await checkoutId(db, cleanId);
  const order = await db.get<Order>("orders/" + orderId);
  check(order, "Receipt not found.", 404);
  await assertOrderAccess(db, order.id, suppliedKey, actor);
  const ensured = await ensureOrderCollectionCode(db, order);
  const current = ensured ?? order;
  if (!match) match = await db.get<PaymentRecord>("payments/" + current.id);

  return {
    receiptNumber: receiptNumber(current),
    internalOrderId: current.id,
    razorpayOrderId: current.razorpayOrderId || "",
    razorpayPaymentId: current.razorpayPaymentId || "",
    customerName: current.name,
    mobile: current.mobile,
    method: current.method,
    paymentMethod: current.paymentMethod || match?.paymentMethod || current.method,
    status: current.payment,
    stage: current.stage,
    amount: current.total,
    fee: current.fee ?? match?.fee ?? 0,
    tax: current.tax ?? match?.tax ?? 0,
    currency: "INR",
    lines: current.lines,
    ...(current.payment === "Paid" &&
      current.stage !== "Completed" &&
      current.stage !== "Cancelled" &&
      current.collection && { collection: current.collection }),
    created: current.created,
    paidAt: current.paidAt,
    refundedAt: current.refundedAt,
    completedAt: current.completedAt,
    settlementStatus: current.settlementStatus || match?.settlementStatus || "pending",
  };
}

export async function getAdminPayments(db: Db, actor: Staff) {
  check(actor.active && actor.role === "admin", "Administrator access required.", 403);
  const [payments, transactions, refunds, auditLogs] = await Promise.all([
    db.list<PaymentRecord>("payments"),
    db.list<TransactionRecord>("transactions"),
    db.list<RefundRecord>("refunds"),
    db.list<{ created?: number }>("payment_audit_logs"),
  ]);
  return {
    payments: payments.sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0)),
    transactions: transactions.sort((a, b) => (b.created || 0) - (a.created || 0)),
    refunds: refunds.sort((a, b) => (b.created || 0) - (a.created || 0)),
    auditLogs: auditLogs.sort((a: { created?: number }, b: { created?: number }) => (b.created || 0) - (a.created || 0)),
  };
}

export async function getAdminRevenue(db: Db, now: number, actor: Staff): Promise<RevenueSummary> {
  check(actor.active && actor.role === "admin", "Administrator access required.", 403);
  const [orders, settlements] = await Promise.all([
    db.list<Order>("orders"),
    db.list<SettlementRecord>("settlements"),
  ]);
  const today = dateIST(now);
  const realOrders = orders.filter((o) => !o.isTest && o.mode !== "test");
  const testOrders = orders.filter((o) => o.isTest || o.mode === "test");
  const paidTest = testOrders.filter((o) => o.payment === "Paid");
  const paid = realOrders.filter((o) => o.payment === "Paid");
  const refunded = realOrders.filter((o) => o.payment === "Refunded");
  const failed = realOrders.filter((o) => o.payment === "Failed");
  const pending = realOrders.filter(
    (o) => o.payment === "Pending" || o.payment === "Under verification",
  );

  const totalRevenue = paid.reduce((s, o) => s + o.total, 0);
  const todayRevenue = paid
    .filter((o) => dateIST(o.paidAt || o.created) === today)
    .reduce((s, o) => s + o.total, 0);
  const totalRefunds = refunded.reduce((s, o) => s + (o.refundAmount ?? o.total), 0);
  const gatewayFees = paid.reduce((s, o) => s + (o.fee ?? 0), 0);
  const gatewayTax = paid.reduce((s, o) => s + (o.tax ?? 0), 0);
  const netRevenue = Math.max(0, totalRevenue - gatewayFees - gatewayTax);

  const pendingSettlements = settlements
    .filter((s) => s.status !== "processed")
    .reduce((sum, s) => sum + s.amount, 0);
  const completedSettlements = settlements
    .filter((s) => s.status === "processed")
    .reduce((sum, s) => sum + s.amount, 0);

  const methodMap = new Map<string, { method: string; count: number; amount: number }>();
  const dailyMap = new Map<string, { key: string; label: string; revenue: number; count: number }>();
  const weeklyMap = new Map<string, { key: string; label: string; revenue: number; count: number }>();
  const monthlyMap = new Map<string, { key: string; label: string; revenue: number; count: number }>();

  for (const o of paid) {
    const mKey = (o.paymentMethod || o.method).toUpperCase();
    const curM = methodMap.get(mKey) ?? { method: mKey, count: 0, amount: 0 };
    curM.count += 1;
    curM.amount += o.total;
    methodMap.set(mKey, curM);

    const ts = o.paidAt || o.created;
    const d = dateIST(ts);
    const curD = dailyMap.get(d) ?? { key: d, label: d.slice(5), revenue: 0, count: 0 };
    curD.revenue += o.total;
    curD.count += 1;
    dailyMap.set(d, curD);

    const dt = new Date(ts + 19800000);
    const mondayOffset = (dt.getUTCDay() + 6) % 7;
    const wkDate = new Date(dt.getTime() - mondayOffset * 86400000).toISOString().slice(0, 10);
    const curW = weeklyMap.get(wkDate) ?? { key: wkDate, label: `Wk ${wkDate.slice(5)}`, revenue: 0, count: 0 };
    curW.revenue += o.total;
    curW.count += 1;
    weeklyMap.set(wkDate, curW);

    const mDate = d.slice(0, 7);
    const curMo = monthlyMap.get(mDate) ?? { key: mDate, label: mDate, revenue: 0, count: 0 };
    curMo.revenue += o.total;
    curMo.count += 1;
    monthlyMap.set(mDate, curMo);
  }

  return {
    currency: "INR",
    totalRevenue,
    todayRevenue,
    testTransactions: paidTest.length,
    testRevenue: paidTest.reduce((s, o) => s + o.total, 0),
    successfulTransactions: paid.length,
    failedTransactions: failed.length,
    pendingPayments: pending.length,
    totalRefunds,
    gatewayFees,
    gatewayTax,
    netRevenue,
    pendingSettlements,
    completedSettlements,
    methodBreakdown: [...methodMap.values()].sort((a, b) => b.amount - a.amount),
    dailySeries: [...dailyMap.values()].sort((a, b) => a.key.localeCompare(b.key)).slice(-14),
    weeklySeries: [...weeklyMap.values()].sort((a, b) => a.key.localeCompare(b.key)).slice(-8),
    monthlySeries: [...monthlyMap.values()].sort((a, b) => a.key.localeCompare(b.key)).slice(-12),
  };
}

export async function getAdminSettlements(
  db: Db,
  actor: Staff,
  sync = false,
  transport: RazorpayTransport = sdkTransport,
) {
  check(actor.active && actor.role === "admin", "Administrator access required.", 403);
  let apiError = "";
  if (sync && gatewayEnabled(db)) {
    try {
      const items = await transport.fetchSettlements(25);
      await db.tx(async (t) => {
        for (const s of items) {
          t.put("settlements/" + s.id, {
            id: s.id,
            utr: s.utr || "",
            amount: s.amount,
            fees: s.fees,
            tax: s.tax,
            status: s.status,
            created: (s.created_at || Math.floor(Date.now() / 1000)) * 1000,
            settledAt: s.settled_at ? s.settled_at * 1000 : undefined,
          } satisfies SettlementRecord);
        }
      });
    } catch (err) {
      apiError = err instanceof Error ? err.message : "Settlement sync failed.";
    }
  }
  const settlements = await db.list<SettlementRecord>("settlements");
  return {
    settlements: settlements.sort((a, b) => (b.created || 0) - (a.created || 0)),
    apiError,
  };
}

export async function getAdminPaymentDiagnostics(
  actor: Staff,
  now = Date.now(),
  transport: RazorpayTransport = sdkTransport,
) {
  check(actor.active && actor.role === "admin", "Administrator access required.", 403);
  return probeGatewayDiagnostic(now, transport, true);
}

export async function healthCheck(
  db: Db,
  now: number,
  transport: RazorpayTransport = sdkTransport,
) {
  let dbOk = false;
  let dbError = "";
  try {
    await db.get("settings/store");
    dbOk = true;
  } catch (err) {
    dbError = err instanceof Error ? err.message : "Database unavailable.";
  }

  const gateway = await probeGatewayDiagnostic(now, transport, true);

  return {
    ok: dbOk,
    timestamp: now,
    database: {
      ok: dbOk,
      ...(dbError && { error: dbError }),
    },
    gateway,
  };
}
