import { createHmac, timingSafeEqual } from "node:crypto";
import Razorpay from "razorpay";
import type { Db } from "./store.js";
import type { Order, Staff } from "../src/model.js";
import { check, Problem, updateOrder } from "./orders.js";
import * as v from "./validation.js";
import { cleanEnv, gatewayEnabled, razorpayKeys } from "./paymentConfig.js";

type Payment = {
  id: string;
  order_id: string;
  currency: string;
  amount: number;
  status: string;
  captured: boolean;
  amount_refunded: number;
};

type RazorpaySdkError = {
  statusCode?: number;
  error?: { code?: string; description?: string };
};

export const razorpayTransport = {
  createClient() {
    const { keyId, keySecret } = razorpayKeys();
    check(
      keyId && keySecret,
      "Razorpay authentication failed. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
      401,
    );
    return new Razorpay({ key_id: keyId, key_secret: keySecret });
  },
};

function handleRazorpayError(err: unknown): never {
  if (err instanceof Problem) throw err;
  const sdk = err as RazorpaySdkError;
  const status = sdk?.statusCode;
  const code = sdk?.error?.code ?? "";
  const description = sdk?.error?.description ?? "";
  console.error("LIVE PAROTTA Razorpay", status ?? "ERR", code, description);
  if (status === 401)
    throw new Problem(
      "Razorpay authentication failed. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
      401,
    );
  if (status && status >= 400 && status < 500 && description)
    throw new Problem("Razorpay error: " + description, status);
  throw new Problem(
    "Razorpay is unavailable. Check the payment at the stall before retrying.",
    500,
  );
}

export async function createOrder(input: {
  amount: number;
  currency?: string;
  receipt?: string;
}) {
  const amount = Number(input.amount);
  const currency = (input.currency || "INR").trim().toUpperCase();
  const receipt = input.receipt?.trim() || "rcpt_" + Date.now();
  check(
    Number.isInteger(amount) && amount >= 100,
    "Amount must be at least 100 paise (₹1).",
    400,
  );
  check(currency === "INR", "Only INR currency is supported.", 400);
  try {
    const client = razorpayTransport.createClient();
    const created = await client.orders.create({
      amount,
      currency,
      receipt,
      notes: { stall: "Kerala Specials · Stall No. 16" },
    });
    return {
      order_id: created.id as string,
      amount: Number(created.amount ?? amount),
      currency: String(created.currency ?? currency),
      key: razorpayKeys().keyId,
    };
  } catch (err) {
    handleRazorpayError(err);
  }
}

export function verifyPaymentSignature(input: unknown) {
  const b = (input ?? {}) as Record<string, unknown>;
  const orderId =
    typeof b.razorpay_order_id === "string"
      ? b.razorpay_order_id.trim()
      : typeof b.order_id === "string"
        ? b.order_id.trim()
        : "";
  const paymentId =
    typeof b.razorpay_payment_id === "string"
      ? b.razorpay_payment_id.trim()
      : typeof b.payment_id === "string"
        ? b.payment_id.trim()
        : "";
  const signature =
    typeof b.razorpay_signature === "string"
      ? b.razorpay_signature.trim()
      : typeof b.signature === "string"
        ? b.signature.trim()
        : "";
  check(
    orderId && paymentId && signature,
    "Missing payment verification fields.",
    400,
  );
  const { keySecret } = razorpayKeys();
  check(
    keySecret,
    "Razorpay authentication failed. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
    401,
  );
  const expected = createHmac("sha256", keySecret)
    .update(orderId + "|" + paymentId)
    .digest();
  const actual = Buffer.from(signature, "hex");
  check(
    actual.length === expected.length && timingSafeEqual(expected, actual),
    "Invalid payment signature.",
    400,
  );
  return { order_id: orderId, payment_id: paymentId };
}

export function matches(o: Order, p: Payment) {
  return (
    !!o.gateway &&
    p.order_id === o.gateway &&
    p.currency === "INR" &&
    p.amount === o.total &&
    p.status === "captured" &&
    p.captured &&
    p.amount_refunded === 0
  );
}

export async function gateway(
  db: Db,
  action: string,
  input: unknown,
  staff?: Staff,
) {
  check(gatewayEnabled(db), "Razorpay is unavailable.", 401);
  const reconcile = action === "reconcile";
  const counter = action === "counterGateway" || action === "counterVerify";
  if (reconcile || counter)
    check(
      staff?.active && (staff.role === "admin" || staff.role === "cashier"),
      "Cashier access required.",
      403,
    );
  const { id, key } = v.track.parse(input);
  const [order, receipt] = await Promise.all([
    db.get<Order>("orders/" + id),
    db.get<{ key: string }>("keys/" + id),
  ]);
  check(
    order?.method === "online" &&
      (reconcile || (counter ? order.walkIn : key && key === receipt?.key)),
    "Invalid order.",
    403,
  );
  const replay =
    (action === "verify" || action === "counterVerify" || reconcile) &&
    order.payment === "Paid";
  if (reconcile && replay) return order;
  check(
    order.stage === "Pending payment" || replay,
    "Payment is no longer pending.",
  );
  if (action === "gateway" || action === "counterGateway") {
    let gatewayId = order.gateway;
    if (!gatewayId) {
      const created = await createOrder({
        amount: order.total,
        currency: "INR",
        receipt: order.id,
      });
      gatewayId = await db.tx(async (t) => {
        const current = await t.get<Order>("orders/" + id);
        check(current?.stage === "Pending payment", "Order closed.");
        if (current.gateway) return current.gateway;
        t.put("orders/" + id, { ...current, gateway: created.order_id });
        return created.order_id;
      });
    }
    return {
      order_id: gatewayId,
      amount: order.total,
      currency: "INR",
      key: razorpayKeys().keyId,
    };
  }
  check(order.gateway, "No Razorpay session.");
  let payment: Payment;
  const client = razorpayTransport.createClient();
  if (reconcile) {
    try {
      const result = (await client.orders.fetchPayments(order.gateway)) as {
        items: Payment[];
      };
      payment = result.items.find((p) => matches(order, p))!;
    } catch (err) {
      handleRazorpayError(err);
    }
  } else {
    const b = v.verify.parse(input);
    verifyPaymentSignature({
      razorpay_order_id: order.gateway,
      razorpay_payment_id: b.razorpay_payment_id,
      razorpay_signature: b.razorpay_signature,
    });
    // A captured payment can already be recorded if its HTTP response was lost.
    if (replay) {
      check(order.reference === b.razorpay_payment_id, "Payment mismatch.");
      return order;
    }
    try {
      payment = (await client.payments.fetch(
        b.razorpay_payment_id,
      )) as unknown as Payment;
    } catch (err) {
      handleRazorpayError(err);
    }
    check(payment.id === b.razorpay_payment_id, "Invalid payment.");
  }
  check(
    payment && matches(order, payment),
    "No matching captured payment yet.",
  );
  return updateOrder(
    db,
    { id, op: "approve" },
    Date.now(),
    { id: "gateway", email: "Razorpay", active: true, role: "cashier" },
    { gateway: order.gateway, reference: payment.id },
  );
}

export async function handleWebhook(
  db: Db,
  rawBody: string,
  signature: string,
) {
  const secret = cleanEnv(process.env.RAZORPAY_WEBHOOK_SECRET);
  check(secret, "Razorpay webhook secret is not configured.", 503);
  const sig = signature.trim();
  check(/^[a-f0-9]{64}$/i.test(sig), "Missing or invalid webhook signature.", 400);
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const actual = Buffer.from(sig, "hex");
  check(
    actual.length === expected.length && timingSafeEqual(expected, actual),
    "Invalid webhook signature.",
    400,
  );
  const payload = JSON.parse(rawBody) as {
    event?: string;
    payload?: {
      payment?: { entity?: Payment };
      order?: { entity?: { id?: string; receipt?: string } };
    };
  };
  if (payload.event !== "payment.captured" && payload.event !== "order.paid")
    return { ok: true, ignored: true };
  const payment = payload.payload?.payment?.entity;
  if (!payment?.order_id || !payment.id) return { ok: true, ignored: true };
  const list = await db.list<Order>(
    "orders",
    ["gateway", "==", payment.order_id],
    1,
  );
  const receiptId = payload.payload?.order?.entity?.receipt;
  const order =
    list[0] ??
    (receiptId ? await db.get<Order>("orders/" + receiptId) : undefined);
  if (!order) return { ok: true, ignored: true };
  if (order.payment === "Paid") return { ok: true, order };
  check(matches(order, payment), "Payment does not match order.", 400);
  const updated = await updateOrder(
    db,
    { id: order.id, op: "approve" },
    Date.now(),
    { id: "gateway", email: "Razorpay", active: true, role: "cashier" },
    { gateway: order.gateway!, reference: payment.id },
  );
  return { ok: true, order: updated };
}
