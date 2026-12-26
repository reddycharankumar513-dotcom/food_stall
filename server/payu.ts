import { createHash, timingSafeEqual } from "node:crypto";
import type { Order, Staff } from "../src/model.js";
import type { Db } from "./store.js";
import { Problem, check, updateOrder } from "./orders.js";
import { gatewayEnabled, payuConfig } from "./paymentConfig.js";
import * as v from "./validation.js";

export type PayuTransaction = {
  transactionId?: string;
  mihpayid?: string;
  status?: string;
  amount?: number;
};

export type PayuLinkResult = {
  invoiceNumber: string;
  paymentLink: string;
  totalAmount?: number;
  totalAmountCollected?: number;
  currency?: string;
  status?: string;
  active?: boolean;
  transactions?: PayuTransaction[];
};

export type PayuCreateLinkInput = {
  subAmount: number;
  description: string;
  source: "API";
  invoiceNumber: string;
  expiryDate: string;
  currency: "INR";
  tax?: number;
  shippingCharge?: number;
  discount?: number;
  adjustment?: number;
  maxPaymentsAllowed: number;
  isAmountFilledByCustomer: boolean;
  isPartialPaymentAllowed: boolean;
  viaEmail?: boolean;
  viaSms?: boolean;
  viaWhatsapp?: boolean;
  successURL?: string;
  failureURL?: string;
  customer: {
    name: string;
    phone?: string;
  };
};

const normalizePaymentUrl = (url: string) => {
  const clean = url.trim();
  return /^https?:\/\//i.test(clean)
    ? clean
    : "https://" + clean.replace(/^\/+/, "");
};

const paidStatuses = new Set(["paid", "completed", "captured", "success"]);
const toInr = (paise: number) => Number((paise / 100).toFixed(2));
const toPaise = (inr: number) => Math.round(Number(inr) * 100);

function endpoints() {
  const cfg = payuConfig();
  return {
    ...cfg,
    authUrl:
      cfg.env === "uat"
        ? "https://uat-accounts.payu.in/oauth/token"
        : "https://accounts.payu.in/oauth/token",
    apiBase:
      cfg.env === "uat"
        ? "https://uatoneapi.payu.in"
        : "https://oneapi.payu.in",
  };
}

let cachedToken: { key: string; token: string; expiresAt: number } | null =
  null;

export function clearPayuTokenCache() {
  cachedToken = null;
}

function handlePayuError(err: unknown, statusHint?: number): never {
  if (err instanceof Problem) throw err;
  const rawMessage =
    err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const status =
    statusHint ??
    (typeof (err as { status?: unknown })?.status === "number"
      ? (err as { status: number }).status
      : undefined);
  console.error("LIVE PAROTTA PayU", status ?? "ERR", rawMessage);
  if (
    status === 401 ||
    status === 403 ||
    /invalid_client|unauthorized|authentication/i.test(rawMessage)
  ) {
    throw new Problem(
      "PayU authentication failed. Check PAYU_CLIENT_ID, PAYU_CLIENT_SECRET, and PAYU_MERCHANT_ID.",
      401,
    );
  }
  if (rawMessage && status && status >= 400 && status < 500) {
    throw new Problem("PayU error: " + rawMessage, status);
  }
  throw new Problem(
    "PayU is unavailable. Check the payment at the stall before retrying.",
    502,
  );
}

export const payuTransport = {
  async requestToken(forceRefresh = false): Promise<string> {
    const { clientId, clientSecret, merchantId, env, authUrl } = endpoints();
    check(
      clientId && clientSecret && merchantId,
      "PayU authentication failed. Check PAYU_CLIENT_ID, PAYU_CLIENT_SECRET, and PAYU_MERCHANT_ID.",
      401,
    );
    const cacheKey = `${env}:${merchantId}:${clientId}`;
    if (
      !forceRefresh &&
      cachedToken &&
      cachedToken.key === cacheKey &&
      cachedToken.expiresAt > Date.now()
    ) {
      return cachedToken.token;
    }
    const res = await fetch(authUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "client_credentials",
        scope: "create_payment_links update_payment_links read_payment_links",
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error_description?: string;
      error?: string;
      message?: string;
    };
    if (!res.ok || !data.access_token) {
      handlePayuError(
        new Error(
          data.error_description ||
            data.message ||
            data.error ||
            "OAuth token error",
        ),
        res.status,
      );
    }
    const ttlMs = Math.max(60, Number(data.expires_in ?? 3600) - 60) * 1000;
    cachedToken = {
      key: cacheKey,
      token: data.access_token,
      expiresAt: Date.now() + ttlMs,
    };
    return data.access_token;
  },

  async createLink(input: PayuCreateLinkInput): Promise<PayuLinkResult> {
    const { merchantId, apiBase } = endpoints();
    check(
      merchantId,
      "PayU authentication failed. Check PAYU_CLIENT_ID, PAYU_CLIENT_SECRET, and PAYU_MERCHANT_ID.",
      401,
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.requestToken(attempt > 0);
      const res = await fetch(`${apiBase}/payment-links`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          merchantId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 401 && attempt === 0) {
        clearPayuTokenCache();
        continue;
      }
      const data = (await res.json().catch(() => ({}))) as {
        status?: number;
        message?: string;
        result?: PayuLinkResult;
      };
      if (!res.ok || (data.status !== undefined && data.status !== 0)) {
        handlePayuError(
          new Error(data.message || "Unable to create PayU payment link."),
          res.status || 400,
        );
      }
      const result = data.result;
      check(
        result?.paymentLink && result?.invoiceNumber,
        "Invalid PayU payment link response.",
        502,
      );
      return result;
    }
    throw new Problem("PayU authentication failed.", 401);
  },

  async getLink(invoiceNumber: string): Promise<PayuLinkResult | null> {
    const { merchantId, apiBase } = endpoints();
    check(
      merchantId,
      "PayU authentication failed. Check PAYU_CLIENT_ID, PAYU_CLIENT_SECRET, and PAYU_MERCHANT_ID.",
      401,
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.requestToken(attempt > 0);
      const res = await fetch(
        `${apiBase}/payment-links/${encodeURIComponent(invoiceNumber)}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            merchantId,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(15000),
        },
      );
      if (res.status === 401 && attempt === 0) {
        clearPayuTokenCache();
        continue;
      }
      if (res.status === 404) return null;
      const data = (await res.json().catch(() => ({}))) as {
        status?: number;
        message?: string;
        result?: PayuLinkResult;
      };
      if (!res.ok || (data.status !== undefined && data.status !== 0)) {
        handlePayuError(
          new Error(data.message || "Unable to fetch PayU payment status."),
          res.status || 400,
        );
      }
      return data.result ?? null;
    }
    return null;
  },

  async checkLinkPage(url: string): Promise<boolean> {
    try {
      const res = await fetch(url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(8000),
      });
      return res.status !== 404 && res.status !== 410;
    } catch {
      return true;
    }
  },
};

function istExpiry(now = Date.now()) {
  const ist = new Date(now + 24 * 60 * 60 * 1000 + 5.5 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())} ${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}:${pad(ist.getUTCSeconds())}`;
}

function formatPhone(mobile: string) {
  const digits = mobile.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function linkReference(link: PayuLinkResult): string {
  const tx = link.transactions?.find((item) =>
    paidStatuses.has(String(item.status ?? "").toLowerCase()),
  );
  return tx?.mihpayid || tx?.transactionId || link.invoiceNumber;
}

export const matches = (o: Order, link: PayuLinkResult | null | undefined) => {
  if (!link || !o.gateway || link.invoiceNumber !== o.gateway) return false;
  if (link.currency && link.currency !== "INR") return false;
  const status = String(link.status ?? "").toLowerCase();
  const collected = toPaise(link.totalAmountCollected ?? 0);
  if (collected > 0 && collected < o.total) return false;
  if (collected >= o.total) return true;
  if (!paidStatuses.has(status)) {
    const txPaid = link.transactions?.some(
      (tx) =>
        paidStatuses.has(String(tx.status ?? "").toLowerCase()) &&
        toPaise(tx.amount ?? link.totalAmount ?? toInr(o.total)) >= o.total,
    );
    return !!txPaid;
  }
  const declared = toPaise(link.totalAmount ?? toInr(o.total));
  return declared >= o.total;
};

export function verifyWebhookHash(params: Record<string, string>) {
  const { clientSecret } = payuConfig();
  check(clientSecret, "PayU client secret is not configured.", 503);
  const received = (params.hash || "").trim().toLowerCase();
  check(/^[a-f0-9]{128}$/.test(received), "Invalid PayU webhook signature.", 401);
  // PayU Payment Links reverse hash uses client_secret as salt.
  const sequence = [
    clientSecret,
    params.status || "",
    "",
    "",
    "",
    "",
    "",
    params.udf5 || "",
    params.udf4 || "",
    params.udf3 || "",
    params.udf2 || "",
    params.udf1 || "",
    params.email || "",
    params.firstname || "",
    params.productinfo || "",
    params.amount || "",
    params.txnid || "",
    params.key || "",
  ].join("|");
  const expected = createHash("sha512").update(sequence).digest("hex");
  const valid = timingSafeEqual(
    Buffer.from(received, "hex"),
    Buffer.from(expected, "hex"),
  );
  check(valid, "Invalid PayU webhook signature.", 401);
}

export async function gateway(
  db: Db,
  action: string,
  input: unknown,
  staff?: Staff,
  origin?: string,
) {
  check(gatewayEnabled(db), "PayU is unavailable.", 401);
  const counter = action === "counterGateway" || action === "counterVerify";
  const reconcile = action === "reconcile";
  if (counter || reconcile) {
    check(
      staff?.active && (staff.role === "admin" || staff.role === "cashier"),
      "Cashier or administrator access required.",
      403,
    );
  }
  const parsed = v.track.parse(input);
  const { id, key } = parsed;
  const [order, saved] = await Promise.all([
    db.get<Order>("orders/" + id),
    db.get<{ key: string }>("keys/" + id),
  ]);
  check(order, "Order not found.", 404);
  if (!counter && !reconcile)
    check(key && key === saved?.key, "Order not found.", 404);
  check(order.method === "online", "Order does not use PayU.");
  if (order.orderId) {
    return {
      confirmed: true,
      orderId: order.orderId,
      reference: order.reference || order.gateway,
    };
  }
  if (
    (action === "verify" || action === "counterVerify" || reconcile) &&
    order.stage !== "Pending payment"
  ) {
    check(false, "Order can no longer be confirmed.");
  }

  if (action === "gateway" || action === "counterGateway") {
    let gatewayId = order.gateway;
    let paymentUrl = order.gatewayUrl
      ? normalizePaymentUrl(order.gatewayUrl)
      : undefined;
    if (gatewayId && paymentUrl) {
      const existing = await payuTransport.getLink(gatewayId).catch(() => null);
      if (existing && matches(order, existing)) {
        const reference = linkReference(existing);
        await updateOrder(
          db,
          { id, op: "approve" },
          Date.now(),
          { id: "gateway", email: "PayU", active: true, role: "cashier" },
          { gateway: gatewayId, reference },
        );
        const done = await db.get<Order>("orders/" + id);
        return {
          confirmed: true,
          orderId: done?.orderId,
          reference,
        };
      }
      const inactive =
        existing?.active === false ||
        ["expired", "cancelled"].includes(
          String(existing?.status ?? "").toLowerCase(),
        );
      if (inactive || !(await payuTransport.checkLinkPage(paymentUrl))) {
        gatewayId = undefined;
        paymentUrl = undefined;
      }
    }
    if (!gatewayId || !paymentUrl) {
      const base =
        origin || process.env.APP_ORIGIN?.trim().replace(/\/+$/, "") || "";
      const returnParams = (status: "success" | "failure") => {
        const q = new URLSearchParams({ id, status });
        if (counter) q.set("walkIn", "1");
        else if (key) q.set("key", key);
        return `${base}/api/payu-return?${q.toString()}`;
      };
      const phone = formatPhone(order.mobile);
      // PayU Payment Links rejects hyphens/symbols in invoiceNumber.
      const baseInvoice = order.id.replace(/[^a-zA-Z0-9]/g, "");
      const invoiceNumber = order.gateway
        ? baseInvoice +
          "R" +
          Math.floor(Date.now() / 1000)
            .toString(36)
            .toUpperCase()
            .slice(-4)
        : baseInvoice;
      let created: PayuLinkResult;
      try {
        created = await payuTransport.createLink({
          subAmount: toInr(order.total),
          description: `LIVE PAROTTA Order ${order.id}`,
          source: "API",
          invoiceNumber,
          expiryDate: istExpiry(),
          currency: "INR",
          tax: 0,
          shippingCharge: 0,
          discount: 0,
          adjustment: 0,
          maxPaymentsAllowed: 1,
          isAmountFilledByCustomer: false,
          isPartialPaymentAllowed: false,
          viaEmail: false,
          viaSms: false,
          viaWhatsapp: false,
          ...(base && {
            successURL: returnParams("success"),
            failureURL: returnParams("failure"),
          }),
          customer: {
            name: order.name,
            ...(phone && { phone }),
          },
        });
      } catch (err) {
        handlePayuError(err);
      }
      const normalizedUrl = normalizePaymentUrl(created.paymentLink);
      const reachable = await payuTransport.checkLinkPage(normalizedUrl);
      if (!reachable) {
        console.error(
          "LIVE PAROTTA PayU link 404",
          created.invoiceNumber,
          new URL(normalizedUrl).host,
        );
        throw new Problem(
          "PayU returned an inactive payment link (404). Check PAYU_ENV and Payment Links activation in your PayU dashboard, or pay Cash at stall.",
          502,
        );
      }
      const savedLink = await db.tx(async (t) => {
        const current = await t.get<Order>("orders/" + id);
        if (!current) return null;
        if (
          current.gateway &&
          current.gatewayUrl &&
          !order.gateway
        ) {
          return {
            gateway: current.gateway,
            gatewayUrl: normalizePaymentUrl(current.gatewayUrl),
          };
        }
        t.put("orders/" + id, {
          ...current,
          gateway: created.invoiceNumber,
          gatewayUrl: normalizedUrl,
        });
        return {
          gateway: created.invoiceNumber,
          gatewayUrl: normalizedUrl,
        };
      });
      gatewayId = savedLink?.gateway ?? created.invoiceNumber;
      paymentUrl = savedLink?.gatewayUrl ?? normalizedUrl;
    }
    return {
      invoice_number: gatewayId,
      payment_url: paymentUrl,
      amount: order.total,
      currency: "INR",
    };
  }

  check(order.gateway, "No PayU session.");
  let link: PayuLinkResult | null;
  try {
    link = await payuTransport.getLink(order.gateway);
  } catch (err) {
    handlePayuError(err);
  }
  if (!matches(order, link)) {
    if (reconcile) {
      return {
        confirmed: false,
        status: link?.status || "pending",
      };
    }
    check(false, "Payment not completed yet. Complete payment or try Check PayU.");
  }
  const confirmed = link!;
  const reference = linkReference(confirmed);
  await updateOrder(
    db,
    { id, op: "approve" },
    Date.now(),
    { id: "gateway", email: "PayU", active: true, role: "cashier" },
    { gateway: order.gateway, reference },
  );
  const done = await db.get<Order>("orders/" + id);
  return {
    confirmed: true,
    orderId: done?.orderId,
    reference,
  };
}

export async function handleWebhook(
  db: Db,
  rawBody: string,
  contentType = "",
) {
  let params: Record<string, string> = {};
  if (contentType.includes("application/json")) {
    const json = JSON.parse(rawBody) as Record<string, unknown>;
    for (const [k, value] of Object.entries(json))
      params[k] = value == null ? "" : String(value);
  } else {
    const form = new URLSearchParams(rawBody);
    for (const [k, value] of form.entries()) params[k] = value;
  }
  verifyWebhookHash(params);
  const txnid = (params.txnid || "").trim();
  const status = (params.status || "").trim().toLowerCase();
  if (!txnid || status !== "success") return { ok: true, ignored: true };
  const orders = await db.list<Order>("orders");
  const order = orders.find(
    (o) =>
      o.gateway === txnid ||
      o.id === txnid ||
      o.id.replace(/[^a-zA-Z0-9]/g, "") === txnid,
  );
  if (!order) return { ok: true, ignored: true };
  if (order.orderId) return { ok: true, orderId: order.orderId };
  if (order.method !== "online" || order.stage !== "Pending payment")
    return { ok: true, ignored: true };
  const paidPaise = toPaise(Number(params.amount || 0));
  if (paidPaise < order.total) return { ok: true, ignored: true };
  const reference = (params.mihpayid || txnid).trim();
  await updateOrder(
    db,
    { id: order.id, op: "approve" },
    Date.now(),
    { id: "gateway", email: "PayU", active: true, role: "cashier" },
    { gateway: order.gateway || txnid, reference },
  );
  const done = await db.get<Order>("orders/" + order.id);
  return { ok: true, orderId: done?.orderId, reference };
}
