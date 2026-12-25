import { createHmac, timingSafeEqual } from "node:crypto";
import type { Db } from "./store.js";
import type { Order, Staff } from "../src/model.js";
import { check, Problem, updateOrder } from "./orders.js";
import * as v from "./validation.js";
import { gatewayEnabled, razorpayKeys } from "./paymentConfig.js";
type Payment = {
  id: string;
  order_id: string;
  currency: string;
  amount: number;
  status: string;
  captured: boolean;
  amount_refunded: number;
};
async function request(path: string, data?: object) {
  const { keyId, keySecret } = razorpayKeys();
  const auth = Buffer.from(keyId + ":" + keySecret).toString("base64");
  let res: Response;
  try {
    res = await fetch("https://api.razorpay.com/v1/" + path, {
      method: data ? "POST" : "GET",
      headers: {
        Authorization: "Basic " + auth,
        "Content-Type": "application/json",
      },
      ...(data !== undefined && { body: JSON.stringify(data) }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Problem(
      "Unable to reach Razorpay. Check the payment at the stall before retrying.",
      502,
    );
  }
  if (!res.ok) {
    let code = "";
    let description = "";
    try {
      const err = (await res.json()) as {
        error?: { code?: string; description?: string };
      };
      code = err?.error?.code ?? "";
      description = err?.error?.description ?? "";
    } catch {
      /* ignore non-JSON error body */
    }
    console.error("LIVE PAROTO Razorpay", res.status, code, description);
    if (res.status === 401)
      throw new Problem(
        "Razorpay authentication failed. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
        502,
      );
    if (res.status >= 400 && res.status < 500 && description)
      throw new Problem("Razorpay error: " + description, 502);
    throw new Problem(
      "Razorpay is unavailable. Check the payment at the stall before retrying.",
      502,
    );
  }
  return res.json();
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
  check(gatewayEnabled(db), "Razorpay is unavailable.");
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
    let gateway = order.gateway;
    if (!gateway) {
      const created = await request("orders", {
        amount: order.total,
        currency: "INR",
        receipt: order.id,
      });
      gateway = await db.tx(async (t) => {
        const current = await t.get<Order>("orders/" + id);
        check(current?.stage === "Pending payment", "Order closed.");
        if (current.gateway) return current.gateway;
        t.put("orders/" + id, { ...current, gateway: created.id });
        return created.id as string;
      });
    }
    return {
      order_id: gateway,
      amount: order.total,
      key: razorpayKeys().keyId,
    };
  }
  check(order.gateway, "No Razorpay session.");
  let payment: Payment;
  if (reconcile) {
    const result = await request("orders/" + order.gateway + "/payments");
    payment = result.items.find((p: Payment) => matches(order, p));
  } else {
    const b = v.verify.parse(input);
    const expected = createHmac("sha256", razorpayKeys().keySecret)
      .update(order.gateway + "|" + b.razorpay_payment_id)
      .digest();
    check(
      timingSafeEqual(expected, Buffer.from(b.razorpay_signature, "hex")),
      "Invalid payment signature.",
      403,
    );
    // A captured payment can already be recorded if its HTTP response was lost.
    if (replay) {
      check(order.reference === b.razorpay_payment_id, "Payment mismatch.");
      return order;
    }
    payment = await request("payments/" + b.razorpay_payment_id);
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
