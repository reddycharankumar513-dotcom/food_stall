import { useState, useEffect, useRef, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  ArrowRight,
  ShoppingBag,
  Printer,
  Clock,
  Copy,
  Check,
} from "lucide-react";
import {
  availableMethods,
  methods,
  receiptNumber,
  foodSubtotal,
  hasVegPair,
  itemLabel,
  money,
  stages,
  unit,
  when,
  type Basket,
  type Catalog,
  type Config,
  type Hold,
  type Line,
  type Method,
  type Order,
} from "./model";
import { Field, Modal, Notice, Qty, Upload, Brand, StallName } from "./ui";
import { api, pad, useLive, useTask } from "./client";
export type Recent = {
  id: string;
  key: string;
  orderId?: string;
  autoPay?: boolean;
  autoVerify?: boolean;
  payStatus?: string;
};
type CartProps = {
  data: Catalog;
  refresh: () => Promise<void>;
  cart: Basket;
  change: (id: string, n: number) => void;
  close: () => void;
  complete: (recent: Recent) => void;
  walkIn?: boolean;
};
function useTime() {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
function Lines({ lines, total }: { lines: Line[]; total: number }) {
  return (
    <div className="lines">
      {lines.map((l) => (
        <p className="row" key={l.id}>
          <span>
            {l.qty} × {l.name}
          </span>
          <b>{money(l.qty * l.price)}</b>
        </p>
      ))}
      <strong className="row">
        <span>Total</span>
        {money(total)}
      </strong>
    </div>
  );
}

export function Cart({
  cart,
  data,
  refresh,
  close,
  change,
  complete,
  walkIn = false,
}: CartProps) {
  const { config: s } = data;
  const [hold, setHold] = useState<Hold>();
  const key = useRef(crypto.randomUUID());
  const { error, busy, run } = useTask();
  const items = data.items.filter((i) => i.enabled && cart[i.id] > 0);
  const total = foodSubtotal(items, cart);
  const addonsOnly = items.length > 0 && items.every((i) => i.addon);
  const channelOpen = walkIn ? s.offlineOpen : s.open;
  const available = availableMethods(s, walkIn);
  const canCheckout =
    channelOpen && available.length > 0 && !busy && !addonsOnly;
  const count = items.reduce((a, i) => a + cart[i.id], 0);
  function back() {
    if (busy) return;
    if (hold) {
      setHold(undefined);
      key.current = crypto.randomUUID();
      void run(async () => {
        await api("release", { key: hold.id });
        await refresh();
      });
    } else close();
  }
  function checkout() {
    if (!canCheckout) return;
    void run(async () => {
      const result = await api<Hold>(walkIn ? "counterReserve" : "reserve", {
        key: key.current,
        items: items.map((i) => ({ id: i.id, qty: cart[i.id] })),
        total,
      });
      setHold(result);
    });
  }
  if (hold)
    return (
      <Checkout
        hold={hold}
        data={data}
        walkIn={walkIn}
        complete={(row) => {
          void refresh();
          complete(row);
        }}
        back={back}
      />
    );
  return (
    <Modal title={walkIn ? "Walk-in order" : "Your cart"} close={back}>
      <fieldset className="stack min-w-0" disabled={busy}>
        {!items.length && (
          <div className="empty">
            <ShoppingBag />
            <h3>Your cart is empty</h3>
            <button className="primary" onClick={close}>
              Browse menu
            </button>
          </div>
        )}
        {items.map((i) => {
          const label = itemLabel(i, hasVegPair(data.items, i));
          return (
            <div className="row" key={i.id}>
              <img className="thumb" src={i.image || "/mark.svg"} alt="" />
              <div className="grow">
                <b>{label}</b>
                <p>{money(unit(i) * cart[i.id])}</p>
                {i.stock < cart[i.id] && (
                  <small className="low">
                    {i.stock ? "Reduce the quantity to continue." : "Sold out"}
                  </small>
                )}
              </div>
              <Qty
                name={label}
                count={cart[i.id]}
                max={Math.min(i.stock, s.maxQty - count + cart[i.id])}
                change={(n) => change(i.id, n)}
              />
            </div>
          );
        })}
        {!!items.length &&
          data.items
            .filter((i) => i.addon && !cart[i.id] && i.stock > 0)
            .map((i) => (
              <div className="row soft" key={i.id}>
                <b>
                  {i.name} · {money(unit(i))}
                </b>
                <Qty
                  name={i.name}
                  count={0}
                  max={s.maxQty - count}
                  change={(n) => change(i.id, n)}
                />
              </div>
            ))}
        {!!items.length && (
          <>
            <strong className="row text-xl" aria-live="polite">
              Total <span>{money(total)}</span>
            </strong>
            <Notice error={error} />
            {addonsOnly && <small>Add a menu item to check out.</small>}
            {channelOpen && !available.length && (
              <small>
                {walkIn
                  ? "Enable Cash at stall or UPI QR in Website settings."
                  : "Enable Razorpay or Cash at stall in Website settings."}
              </small>
            )}
            <button
              className="primary"
              disabled={!canCheckout}
              onClick={checkout}
            >
              {!channelOpen
                ? walkIn
                  ? "Offline orders paused"
                  : "Ordering paused"
                : !available.length
                  ? "Payment unavailable"
                  : "Checkout"}{" "}
              <ArrowRight size={18} />
            </button>
            <button className="link" onClick={close}>
              Continue shopping
            </button>
          </>
        )}
      </fieldset>
    </Modal>
  );
}
export function Checkout({
  hold,
  data,
  walkIn = false,
  complete,
  back,
}: Pick<CartProps, "data" | "walkIn" | "complete"> & {
  hold: Hold;
  back: () => void;
}) {
  const s = data.config;
  const now = useTime();
  const { error, busy, run } = useTask();
  const channelOpen = walkIn ? s.offlineOpen : s.open;
  const available = availableMethods(s, walkIn);
  const [selectedMethod, setMethod] = useState<Method>(
    () => available[0] ?? (walkIn ? "cash" : "online"),
  );
  const method = available.includes(selectedMethod)
    ? selectedMethod
    : (available[0] ?? selectedMethod);
  const [proof, upload] = useState("");
  function place(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    void run(async () => {
      const order = await api<Order>("place", {
        name: "",
        mobile: "",
        pickup: "",
        instructions: "",
        reference: "",
        ...fields,
        method,
        walkIn,
        key: hold.id,
        proof: method === "upi" ? proof : "",
      });
      complete({
        id: order.id,
        key: hold.id,
        orderId: order.orderId,
        autoPay: method === "online",
      });
    });
  }
  const time = Math.min(
    600,
    Math.max(0, Math.ceil((hold.expires - now) / 1000)),
  );
  const uri =
    "upi://pay?" +
    new URLSearchParams({
      pa: s.upiId,
      pn: "LIVE PAROTTA",
      am: (hold.total / 100).toFixed(2),
      cu: "INR",
    }).toString();
  return (
    <Modal
      title="Checkout"
      close={() => {
        if (!busy) back();
      }}
    >
      <form className="stack" onSubmit={place}>
        <div className="hint">
          <Clock size={17} />
          {time
            ? "Reserved for " +
              pad(Math.floor(time / 60)) +
              ":" +
              pad(time % 60)
            : "Hold expired. Go back to start again."}
        </div>
        <Lines lines={hold.lines} total={hold.total} />
        <div className="pair">
          <Field label={walkIn ? "Customer name (optional)" : "Your name"}>
            <input
              name="name"
              required={!walkIn}
              placeholder={walkIn ? "Walk-in" : undefined}
              autoComplete={walkIn ? "off" : "given-name"}
              maxLength={70}
            />
          </Field>
          <Field label={walkIn ? "Mobile number (optional)" : "Mobile number"}>
            <input
              name="mobile"
              required={!walkIn}
              autoComplete={walkIn ? "off" : "tel-national"}
              inputMode="tel"
              pattern="[6-9][0-9]{9}"
              placeholder="10 digits"
            />
          </Field>
        </div>
        <div className="pair">
          <Field
            label={
              s.pickupRequired ? "Pickup time" : "Pickup time (optional)"
            }
          >
            <input type="time" name="pickup" required={s.pickupRequired} />
          </Field>
          <Field label="Kitchen note (optional)">
            <input
              name="instructions"
              maxLength={140}
              placeholder="Less spicy, for example"
            />
          </Field>
        </div>
        <fieldset>
          <legend>Payment method</legend>
          <div className="choices">
            {available.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={method === m}
                onClick={() => setMethod(m)}
              >
                {methods[m]}
              </button>
            ))}
          </div>
          {!available.length && (
            <small className="low">
              {walkIn
                ? "Enable Cash at stall or UPI QR in Website settings."
                : "Razorpay and Cash at stall are unavailable for online orders right now."}
            </small>
          )}
          {!walkIn && s.onlineUnavailableReason && (
            <small className="low">{s.onlineUnavailableReason}</small>
          )}
        </fieldset>
        {method === "upi" && s.upi && (
          <div className="stack soft">
            <div className="qr">
              {data.demo ? (
                <>
                  <QRCodeSVG value="LIVE PAROTTA DEMO - DO NOT PAY" />
                  <strong>Demo only · Do not send money</strong>
                </>
              ) : s.qr ? (
                <img width={188} src={s.qr} alt="Merchant UPI QR" />
              ) : (
                <QRCodeSVG size={170} value={uri} />
              )}
              <b>
                {money(hold.total)} · {s.upiId}
              </b>
              {!data.demo && (
                <a className="link" href={uri}>
                  Open UPI app
                </a>
              )}
            </div>
            <Field label="UPI transaction reference">
              <input
                required
                name="reference"
                pattern="[a-zA-Z0-9]{6,35}"
                placeholder="Enter the UTR from your payment app"
              />
            </Field>
            <Upload
              value={proof}
              set={upload}
              label="Payment screenshot (optional)"
            />
            <small>
              Staff will verify the transfer before confirming your order.
            </small>
          </div>
        )}
        {method === "cash" && (
          <p className="muted">
            Pay at the counter within 30 minutes. Your order ID will appear here
            once the cashier confirms payment.
          </p>
        )}
        {method === "online" && available.includes("online") && (
          <p>
            Razorpay Checkout (UPI, Cards, Netbanking, Wallets &amp; EMI) will
            open immediately after placing your order.
          </p>
        )}
        <Notice error={error} />
        <button
          disabled={busy || !time || !channelOpen || !available.includes(method)}
          className="primary"
        >
          {busy
            ? "Placing order…"
            : method === "online"
              ? "Pay with Razorpay · " + money(hold.total)
              : "Place order · " + money(hold.total)}
        </button>
        <button type="button" disabled={busy} className="link" onClick={back}>
          Back to cart
        </button>
      </form>
    </Modal>
  );
}
export function Receipt({
  order: o,
  config,
}: {
  order: Order;
  config: Config;
}) {
  const paid = o.payment === "Paid";
  const issued = paid || o.payment === "Refunded";
  const number = receiptNumber(o);
  const [copyMessage, setCopyMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(number);
      setCopyMessage("Copied");
    } catch {
      setCopyMessage("Select and copy the number above.");
    }
  }
  const collect = o.stage !== "Completed" && o.stage !== "Cancelled";
  return (
    <div className="receipt stack">
      <Brand logo={config.logo} />
      <StallName />
      {issued ? (
        <div className="receipt-number" aria-live="polite" aria-atomic="true">
          <small>
            <strong>Order ID</strong>
          </small>
          <div className="row">
            <h3>{number}</h3>
            <button className="link no-print" onClick={copy} type="button">
              <Copy size={16} /> Copy
            </button>
          </div>
          {copyMessage && <small className="no-print">{copyMessage}</small>}
          {paid && (
            <small>
              <strong>
                Payment confirmed · {when(o.paidAt || o.created)} IST
              </strong>
            </small>
          )}
          {!paid && (
            <small>
              <strong>{when(o.created)} IST</strong>
            </small>
          )}
        </div>
      ) : (
        <small>
          <strong>{when(o.created)} IST</strong>
        </small>
      )}
      {!(o.stage === "Pending payment" && o.payment === "Pending") && (
        <div className="soft stack">
          <b>{o.stage}</b>
          {o.stage !== "Cancelled" && (
            <div className="steps">
              {stages.slice(0, 5).map((stage, i) => (
                <span
                  key={stage}
                  className={i <= stages.indexOf(o.stage) ? "done" : ""}
                />
              ))}
            </div>
          )}
          <div className="row">
            <b>{methods[o.method]}</b>
            <b>{o.payment}</b>
          </div>
          {collect && !paid && (
            <small>
              <strong>
                {o.method === "cash"
                  ? "Pay at the counter by " + when(o.expiresAt) + " IST."
                  : o.method === "upi"
                    ? "We’ll confirm your order once staff verify your transfer."
                    : "Payment is pending."}
              </strong>
            </small>
          )}
        </div>
      )}
      <Lines lines={o.lines} total={o.total} />
      <div>
        <strong>{o.name}</strong>
        {o.mobile && <strong> · {o.mobile}</strong>}
        <p>
          <strong>
            Kerala Specials · {config.location || "Stall No. 16"}
            {o.pickup && " · " + o.pickup + " IST"}
          </strong>
        </p>
        <small className="block">
          <strong>
            Contact: {config.contact || "8500282097, 6300192136, 9515319643"}
          </strong>
        </small>
        {o.instructions && <p>{o.instructions}</p>}
      </div>
      {collect && paid && o.collection && (
        <div className="qr" aria-live="polite">
          <QRCodeSVG value={number + ":" + o.collection} size={144} />
          <b>Collection code · {o.collection}</b>
          <small>
            Single-use 8-digit code · Show at Stall No. 16 when Ready for pickup
          </small>
        </div>
      )}
      {o.stage === "Completed" && o.completedAt && (
        <small className="block">
          <strong>
            Collected · {when(o.completedAt)} IST
            {o.completedByEmail ? ` · Verified by ${o.completedByEmail}` : ""}
          </strong>
        </small>
      )}
      {o.razorpayPaymentId && (
        <small className="block">
          Payment ID: <strong>{o.razorpayPaymentId}</strong>
          {o.paymentMethod ? ` · ${o.paymentMethod.toUpperCase()}` : ""}
        </small>
      )}
      <div className="toolbar no-print">
        <button onClick={() => window.print()} className="secondary" type="button">
          <Printer size={17} />
          Print receipt
        </button>
        {issued && (
          <button
            onClick={() => downloadReceiptFile(o, config)}
            className="secondary"
            type="button"
          >
            Download receipt
          </button>
        )}
      </div>
    </div>
  );
}
function downloadReceiptFile(o: Order, config: Config) {
  const num = receiptNumber(o);
  const esc = (v: string) =>
    v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Receipt ${esc(num)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:520px;margin:24px auto;padding:20px;border:1px solid #eadfce;border-radius:12px}h2{margin:0 0 6px}table{width:100%;border-collapse:collapse;margin:14px 0}td,th{padding:6px 4px;border-bottom:1px solid #eee;text-align:left}td:last-child,th:last-child{text-align:right}</style></head>
<body><h2>LIVE PAROTTA · Kerala Specials</h2>
<p><strong>Order ID:</strong> ${esc(num)}<br><strong>Ref:</strong> ${esc(o.id)}<br><strong>Status:</strong> ${esc(o.payment)} · ${esc(o.stage)}<br><strong>Date (IST):</strong> ${esc(when(o.paidAt || o.created))}<br><strong>Customer:</strong> ${esc(o.name)}${o.mobile ? " · " + esc(o.mobile) : ""}<br><strong>Method:</strong> ${esc(methods[o.method])}${o.paymentMethod ? " (" + esc(o.paymentMethod.toUpperCase()) + ")" : ""}${o.razorpayPaymentId ? "<br><strong>Razorpay Payment ID:</strong> " + esc(o.razorpayPaymentId) : ""}${o.payment === "Paid" && o.stage !== "Completed" && o.stage !== "Cancelled" && o.collection ? "<br><strong>8-Digit Collection Code:</strong> " + esc(o.collection) : ""}${o.stage === "Completed" && o.completedAt ? "<br><strong>Collected:</strong> " + esc(when(o.completedAt)) + " IST" : ""}</p>
<table><thead><tr><th>Item</th><th>Qty</th><th>Amount</th></tr></thead><tbody>
${o.lines.map((l) => `<tr><td>${esc(l.name)}</td><td>${l.qty}</td><td>${esc(money(l.qty * l.price))}</td></tr>`).join("")}
</tbody><tfoot><tr><th colspan="2">Total (${esc(o.payment)})</th><th>${esc(money(o.total))}</th></tr></tfoot></table>
<p><small>${esc(config.location || "Stall No. 16")} · Contact: ${esc(config.contact || "8500282097, 6300192136, 9515319643")}</small></p></body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `LIVE-PAROTTA-Receipt-${num}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, cb: (resp: { error?: { description?: string } }) => void) => void;
    };
  }
}
async function ensureRazorpayScript() {
  if (window.Razorpay) return;
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    );
    if (existing) {
      const done = () => (window.Razorpay ? resolve() : reject(Error("Unable to load Razorpay Checkout.")));
      existing.addEventListener("load", done, { once: true });
      existing.addEventListener("error", () => reject(Error("Unable to load Razorpay Checkout.")), { once: true });
      setTimeout(() => (window.Razorpay ? resolve() : null), 4000);
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => (window.Razorpay ? resolve() : reject(Error("Unable to load Razorpay Checkout.")));
    script.onerror = () => reject(Error("Unable to load Razorpay Checkout."));
    document.head.appendChild(script);
  });
}
async function postJson<T = unknown>(url: string, body: object): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });
  const unavailable =
    "The stall service is temporarily unavailable. Please try again.";
  const result = await response.json().catch(() => {
    throw Error(unavailable);
  });
  if (!response.ok)
    throw Error(typeof result?.error === "string" ? result.error : unavailable);
  return result;
}
export async function payRazorpay(current: Recent | { id: string }) {
  const counter = !("key" in current);
  const created = counter
    ? await api<{
        paid?: boolean;
        keyId?: string;
        amount?: number;
        currency?: string;
        orderId?: string;
        prefill?: { name?: string; contact?: string };
      }>("counterGateway", current)
    : await postJson<{
        paid?: boolean;
        keyId?: string;
        amount?: number;
        currency?: string;
        orderId?: string;
        prefill?: { name?: string; contact?: string };
      }>("/api/payments/create-order", current);
  if (created.paid) return;
  if (!created.keyId || !created.orderId)
    throw Error("Razorpay checkout could not be initialized.");
  await ensureRazorpayScript();
  if (!window.Razorpay) throw Error("Razorpay script failed to initialize.");
  const RazorpayCtor = window.Razorpay;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    const rzp = new RazorpayCtor({
      key: created.keyId,
      amount: created.amount,
      currency: created.currency || "INR",
      name: "LIVE PAROTTA",
      description: "Kerala Specials · Order " + current.id,
      order_id: created.orderId,
      prefill: created.prefill || {},
      theme: { color: "#ef5318" },
      modal: {
        ondismiss: () =>
          finish(Error("Payment window closed before completion. You can retry below.")),
      },
      handler: (response: {
        razorpay_order_id: string;
        razorpay_payment_id: string;
        razorpay_signature: string;
      }) => {
        void (async () => {
          try {
            if (counter) {
              await api("counterVerify", {
                id: current.id,
                ...response,
              });
            } else {
              await postJson("/api/payments/verify", {
                ...current,
                ...response,
              });
            }
            finish();
          } catch (e) {
            finish(e instanceof Error ? e : Error("Payment verification failed."));
          }
        })();
      },
    });
    rzp.on("payment.failed", (resp) => {
      finish(
        Error(
          resp?.error?.description ||
            "Payment failed on Razorpay. Please retry.",
        ),
      );
    });
    rzp.open();
  });
}
export function Track({
  history,
  current,
  select,
  close,
  config,
}: {
  history: Recent[];
  current?: Recent;
  select: (r?: Recent) => void;
  close: () => void;
  config: Config;
}) {
  const { error, busy, run } = useTask();
  const [paying, setPaying] = useState(false);
  const autoPaid = useRef("");
  const autoVerified = useRef("");
  const {
    data,
    refresh,
    error: loadError,
  } = useLive<Order>(current ? "receipt_" + current.id : "", () =>
    api("track", current),
  );
  useEffect(() => {
    if (
      current &&
      data?.id === current.id &&
      data.orderId &&
      current.orderId !== data.orderId
    )
      select({ ...current, orderId: data.orderId });
  }, [current, data, select]);
  useEffect(() => {
    if (
      !current?.autoPay ||
      autoPaid.current === current.id ||
      data?.id !== current.id ||
      data.method !== "online" ||
      data.stage !== "Pending payment"
    )
      return;
    autoPaid.current = current.id;
    void run(async () => {
      setPaying(true);
      try {
        await payRazorpay(current);
      } finally {
        setPaying(false);
        await refresh();
      }
    });
  }, [current, data, refresh]);
  useEffect(() => {
    if (
      !current?.autoVerify ||
      autoVerified.current === current.id ||
      data?.id !== current.id ||
      data.method !== "online" ||
      data.stage !== "Pending payment"
    )
      return;
    autoVerified.current = current.id;
    void run(async () => {
      await postJson("/api/verify-payment", {
        id: current.id,
        key: current.key,
      });
      await refresh();
    });
  }, [current, data, refresh]);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void run(async () => {
      const r = await api<Recent>("track", {
        id: form.get("id"),
        mobile: form.get("mobile"),
      });
      select({ id: r.id, key: r.key, orderId: r.orderId });
    });
  }
  return (
    <Modal title={current ? "Order receipt" : "Track Order"} close={close}>
      {current ? (
        <div className="stack">
          {data?.id === current.id ? (
            <>
              <Receipt key={receiptNumber(data)} order={data} config={config} />
              {data.method === "online" && data.stage === "Pending payment" && (
                <>
                  {current.payStatus === "failure" && !error && (
                    <Notice error="Payment was not completed on Razorpay. Retry payment below." />
                  )}
                  <button
                    className="primary"
                    disabled={busy || paying}
                    onClick={() =>
                      void run(async () => {
                        setPaying(true);
                        try {
                          await payRazorpay(current);
                        } finally {
                          setPaying(false);
                          await refresh();
                        }
                      })
                    }
                  >
                    {paying
                      ? "Opening Razorpay…"
                      : `Pay ${money(data.total)} with Razorpay`}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || paying}
                    onClick={() =>
                      void run(async () => {
                        const res = await fetch(
                          `/api/payments/status/${encodeURIComponent(current.id)}?key=${encodeURIComponent(current.key)}`,
                        );
                        if (!res.ok) {
                          const err = await res.json().catch(() => ({}));
                          throw Error(err?.error || "Unable to check payment status.");
                        }
                        await refresh();
                      })
                    }
                  >
                    Check payment status
                  </button>
                </>
              )}
            </>
          ) : loadError ? (
            <div className="stack">
              <b>
                {current.orderId
                  ? "Track with " + current.orderId
                  : "Receipt unavailable"}
              </b>
              <button className="secondary" onClick={refresh}>
                Retry receipt
              </button>
            </div>
          ) : (
            <p>Loading receipt…</p>
          )}
          <Notice
            error={
              loadError || (data?.stage === "Pending payment" ? error : "")
            }
          />
          <button className="link" onClick={() => select()}>
            Track another order
          </button>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <Field label="Order ID">
            <input
              required
              name="id"
              maxLength={64}
              placeholder="LP0001"
            />
          </Field>
          <Field label="Mobile number">
            <input
              required
              name="mobile"
              placeholder="10 digits"
              inputMode="tel"
              pattern="[6-9][0-9]{9}"
            />
          </Field>
          <Notice error={error} />
          <button disabled={busy} className="primary">
            Track order
          </button>
          {history.length > 0 && <b>Recent orders on this device</b>}
          {history.map((r) => (
            <button
              key={r.id}
              type="button"
              className="secondary"
              onClick={() => select(r)}
            >
              <Check size={17} />
              {r.orderId || "Pending order"}
            </button>
          ))}
        </form>
      )}
    </Modal>
  );
}
