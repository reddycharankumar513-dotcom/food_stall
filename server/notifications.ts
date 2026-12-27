import { randomUUID } from "node:crypto";
import { receiptNumber, type Order } from "../src/model.js";
import type { Db } from "./store.js";

const clean = (v?: string) =>
  v?.trim().replace(/^(['"])(.*)\1$/, "$2").trim() ?? "";

function formatIndianPhone(mobile: string) {
  const digits = mobile.replace(/\D/g, "");
  if (digits.length === 10 && /^[6-9]/.test(digits)) return "+91" + digits;
  if (digits.length >= 11 && mobile.trim().startsWith("+")) return "+" + digits;
  return "";
}

export type NotificationResult = {
  sent: boolean;
  channel: "whatsapp" | "sms" | "none";
  reason?: string;
};

export async function sendCollectionCodeNotification(
  db: Db,
  order: Order,
  now: number,
  fetchImpl: typeof fetch = fetch,
): Promise<NotificationResult> {
  if (
    db.demo ||
    order.isTest ||
    order.mode === "test" ||
    !order.collection ||
    !order.mobile
  ) {
    return { sent: false, channel: "none", reason: "not_applicable" };
  }
  const to = formatIndianPhone(order.mobile);
  if (!to) return { sent: false, channel: "none", reason: "invalid_mobile" };

  const num = receiptNumber(order);
  const body = `LIVE PAROTTA: Order ${num} is confirmed! Your 8-digit collection code is ${order.collection}. Show this code or QR at Stall No. 16 when Ready for pickup.`;

  const waPhoneId = clean(process.env.WHATSAPP_PHONE_NUMBER_ID);
  const waToken = clean(process.env.WHATSAPP_ACCESS_TOKEN);
  const twSid = clean(process.env.TWILIO_ACCOUNT_SID);
  const twAuth = clean(process.env.TWILIO_AUTH_TOKEN);
  const twWaFrom = clean(process.env.TWILIO_WHATSAPP_FROM);
  const twSmsFrom = clean(process.env.TWILIO_FROM_NUMBER);
  const webhookUrl = clean(process.env.SMS_WEBHOOK_URL);
  const webhookToken = clean(process.env.SMS_WEBHOOK_TOKEN);

  let channel: NotificationResult["channel"] = "none";
  let sent = false;
  let errorReason = "";

  try {
    if (waPhoneId && waToken) {
      channel = "whatsapp";
      const res = await fetchImpl(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(waPhoneId)}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${waToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: to.replace(/^\+/, ""),
            type: "text",
            text: { body },
          }),
          signal: AbortSignal.timeout(6000),
        },
      );
      sent = res.ok;
      if (!res.ok) errorReason = `whatsapp_http_${res.status}`;
    } else if (twSid && twAuth && (twWaFrom || twSmsFrom)) {
      channel = twWaFrom ? "whatsapp" : "sms";
      const fromVal = twWaFrom
        ? twWaFrom.startsWith("whatsapp:")
          ? twWaFrom
          : `whatsapp:${twWaFrom}`
        : twSmsFrom;
      const toVal = twWaFrom ? `whatsapp:${to}` : to;
      const auth = Buffer.from(`${twSid}:${twAuth}`).toString("base64");
      const res = await fetchImpl(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twSid)}/Messages.json`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            From: fromVal,
            To: toVal,
            Body: body,
          }).toString(),
          signal: AbortSignal.timeout(6000),
        },
      );
      sent = res.ok;
      if (!res.ok) errorReason = `twilio_http_${res.status}`;
    } else if (webhookUrl) {
      channel = "sms";
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (webhookToken) headers.Authorization = `Bearer ${webhookToken}`;
      const res = await fetchImpl(webhookUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          to,
          orderId: order.id,
          orderNumber: num,
          message: body,
        }),
        signal: AbortSignal.timeout(6000),
      });
      sent = res.ok;
      if (!res.ok) errorReason = `webhook_http_${res.status}`;
    } else {
      return { sent: false, channel: "none", reason: "unconfigured" };
    }
  } catch (err) {
    sent = false;
    errorReason = err instanceof Error ? err.message : "network_error";
  }

  await db
    .tx(async (t) => {
      const id = randomUUID();
      t.put("notifications_log/" + id, {
        id,
        orderId: order.id,
        orderNumber: num,
        channel,
        sent,
        ...(errorReason && { error: errorReason }),
        created: now,
      });
    })
    .catch(() => undefined);

  return {
    sent,
    channel,
    ...(errorReason && { reason: errorReason }),
  };
}
