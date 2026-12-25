import { useState, useEffect, useRef, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  ArrowRight,
  Ticket,
  Gift,
  Shuffle,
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
  itemLabel,
  hasPaidTokens,
  lineLabel,
  tokenTitle,
  tokenLabel,
  money,
  stages,
  tokenNumbers,
  tokenPrice,
  inTokenRange,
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
import { tokenOptions, type TokenSelection } from "./tokenOrder";
export type Recent = {
  id: string;
  key: string;
  orderId?: string;
  autoPay?: boolean;
};
type CartProps = {
  data: Catalog;
  selection: TokenSelection;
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
            {l.qty} × {lineLabel(l)}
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
function CartTokenRow({
  sale,
  limit,
}: {
  sale: ReturnType<typeof tokenOptions>;
  limit: number;
}) {
  const { selected, next, conflict, canSell } = sale;
  const qty = selected.length;
  const consecutive =
    qty > 2 && selected.every((n, i) => n === selected[0] + i);
  let detail = "";
  if (!canSell) detail = "Sales paused";
  else if (!qty && next === undefined) detail = "Sold out";
  else if (consecutive) detail = "#" + selected[0] + "–#" + selected.at(-1);
  else if (qty) detail = selected.map((n) => "#" + n).join(", ");

  return (
    <fieldset className="soft stack min-w-0" aria-label={tokenTitle}>
      <div className="row">
        <div>
          <b>
            {tokenTitle} ·{" "}
            <span className="whitespace-nowrap">
              {qty > 0 ? money(sale.total) : money(tokenPrice) + " each"}
            </span>
          </b>
          <small className="block" aria-live="polite">
            {detail}
          </small>
        </div>
        <Qty
          name={tokenLabel(1)}
          showZero
          count={qty}
          max={canSell && next !== undefined ? limit : 0}
          change={(n) => {
            const number = n > qty ? next : (conflict ?? selected.at(-1));
            if (number !== undefined) sale.pick(number);
          }}
        />
      </div>
      <Notice error={sale.error} />
    </fieldset>
  );
}

export function Cart({
  cart,
  data,
  selection,
  refresh,
  close,
  change,
  complete,
  walkIn = false,
}: CartProps) {
  const { config: s, campaign: c } = data;
  const [hold, setHold] = useState<Hold>();
  const [dip, show] = useState(false);
  const [selected, choose] = useState<number[]>([]);
  const key = useRef(crypto.randomUUID());
  const { error, busy, run } = useTask();
  const sale = tokenOptions(data, selection, walkIn);
  const qty = sale.selected.length;
  const now = useTime();
  const items = data.items.filter((i) => i.enabled && cart[i.id] > 0);
  const total = foodSubtotal(items, cart) + sale.total;
  const addonsOnly = items.length > 0 && items.every((i) => i.addon);
  const channelOpen = walkIn ? s.offlineOpen : s.open;
  const available = availableMethods(s, walkIn);
  const canCheckout =
    channelOpen &&
    available.length > 0 &&
    !busy &&
    !addonsOnly &&
    (!qty || (sale.canSell && !sale.error));
  const count = items.reduce((a, i) => a + cart[i.id], 0);
  const eligible =
    !qty && c.active && (!c.drawAt || now < c.drawAt) && total >= c.minimum;
  const tokens = eligible ? selected.filter((n) => inTokenRange(c, n)) : [];
  const blocked = new Map(data.tokens.map((t) => [t.number, t.state]));
  const numbers = tokenNumbers(c);
  function random() {
    const available = numbers.filter(
      (n) => !blocked.has(n) && !tokens.includes(n),
    );
    if (available.length)
      choose([
        ...tokens,
        available[Math.floor(Math.random() * available.length)],
      ]);
  }
  function back() {
    if (busy) return;
    if (hold) {
      setHold(undefined);
      key.current = crypto.randomUUID();
      choose([]);
      show(false);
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
        ...(qty
          ? { kind: items.length ? "mixed" : "tokens", tokens: sale.selected }
          : { tokens, campaign: c.id }),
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
          sale.clear();
          void refresh();
          complete(row);
        }}
        back={back}
      />
    );
  return (
    <Modal title={walkIn ? "Walk-in order" : "Your cart"} close={back}>
      <fieldset className="stack min-w-0" disabled={busy}>
        {!items.length && !qty && (
          <div className="empty">
            <ShoppingBag />
            <h3>Your cart is empty</h3>
            <button className="primary" onClick={close}>
              Browse menu
            </button>
          </div>
        )}
        {items.map((i) => (
          <div className="row" key={i.id}>
            <img className="thumb" src={i.image || "/mark.svg"} alt="" />
            <div className="grow">
              <b>{itemLabel(i)}</b>
              <p>{money(unit(i) * cart[i.id])}</p>
              {i.stock < cart[i.id] && (
                <small className="low">
                  {i.stock ? "Reduce the quantity to continue." : "Sold out"}
                </small>
              )}
            </div>
            <Qty
              name={itemLabel(i)}
              count={cart[i.id]}
              max={Math.min(i.stock, s.maxQty - count + cart[i.id])}
              change={(n) => change(i.id, n)}
            />
          </div>
        ))}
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
        {(data.tokenSales.active || qty > 0) && (
          <CartTokenRow sale={sale} limit={data.tokenSales.limit} />
        )}
        {(!!items.length || !!qty) && (
          <>
            {!qty && c.active && (!c.drawAt || c.drawAt > now) && (
              <div className="stack promotion">
                <div className="row">
                  <Gift />
                  <div className="grow">
                    <b>Lucky Dip · Free</b>
                    <p>{c.prize || "Optional promotion"}</p>
                  </div>
                  {eligible && (
                    <button
                      className="link"
                      onClick={() => {
                        show(!dip);
                        choose([]);
                      }}
                    >
                      {dip ? "Remove" : "Add Lucky Dip"}
                    </button>
                  )}
                </div>
                {!eligible && (
                  <small>
                    Available on orders of {money(c.minimum)} or more.
                  </small>
                )}
                {dip && eligible && (
                  <>
                    <div className="row">
                      <small>
                        Choose up to {c.limit} ·{" "}
                        {tokens.length
                          ? tokens.map((n) => "#" + n).join(", ")
                          : numbers[0] + "–" + numbers.at(-1)}
                      </small>
                      <button
                        className="secondary"
                        disabled={
                          tokens.length >= c.limit ||
                          blocked.size + tokens.length >= c.count
                        }
                        onClick={random}
                      >
                        <Shuffle size={15} />
                        Random
                      </button>
                    </div>
                    <div className="tokens">
                      {numbers.map((n) => {
                        const has = tokens.includes(n);
                        return (
                          <button
                            key={n}
                            className={
                              has ? "Selected" : blocked.get(n) || "Available"
                            }
                            disabled={
                              !has &&
                              (blocked.has(n) || tokens.length >= c.limit)
                            }
                            aria-pressed={has}
                            onClick={() =>
                              choose(
                                has
                                  ? tokens.filter((x) => x !== n)
                                  : [...tokens, n],
                              )
                            }
                          >
                            {pad(n)}
                          </button>
                        );
                      })}
                    </div>
                    <div className="legend">
                      {["Available", "Selected", "Reserved", "Allocated"].map(
                        (t) => (
                          <small key={t}>
                            <i className={t} />
                            {t}
                          </small>
                        ),
                      )}
                    </div>
                    <small>
                      Numbers are held at checkout. Tap a selected number to
                      remove it.{" "}
                      {c.drawAt ? "Draw " + when(c.drawAt) + " IST" : ""}
                    </small>
                  </>
                )}
              </div>
            )}
            <strong className="row text-xl" aria-live="polite">
              Total <span>{money(total)}</span>
            </strong>
            <Notice error={error} />
            {addonsOnly && <small>Add a menu item to check out.</small>}
            {channelOpen && !available.length && (
              <small>
                {walkIn
                  ? "Enable Cash at stall or UPI QR in Website settings."
                  : "Online Razorpay payments are currently unavailable."}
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
  const sale = hold.kind === "tokens";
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
      title={sale ? tokenTitle : "Checkout"}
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
        {!!hold.tokens.length && (
          <p>
            {hasPaidTokens(hold)
              ? tokenLabel(hold.tokens.length)
              : "Free Lucky Dip"}{" "}
            · {hold.tokens.map((n) => "#" + n).join(", ")}
          </p>
        )}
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
        {!sale && (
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
        )}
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
                : "Razorpay is unavailable for online orders right now."}
            </small>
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
          <p>Razorpay checkout will open immediately after placing your order.</p>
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
  const sale = hasPaidTokens(o);
  const collect = o.stage !== "Completed" && o.stage !== "Cancelled";
  return (
    <div className="receipt stack">
      <Brand logo={config.logo} />
      <StallName />
      <div className="receipt-number" aria-live="polite" aria-atomic="true">
        <small>{issued ? "Order ID" : "Payment reference"}</small>
        <div className="row">
          <h3>{number}</h3>
          <button className="link no-print" onClick={copy} type="button">
            <Copy size={16} /> Copy
          </button>
        </div>
        {copyMessage && <small className="no-print">{copyMessage}</small>}
        {o.stage === "Pending payment" && (
          <p>
            Keep this reference. Your order ID and pickup QR will appear here
            after payment is confirmed.
          </p>
        )}
        {paid && (
          <small>Payment confirmed · {when(o.paidAt || o.created)} IST</small>
        )}
        {!paid && <small>{when(o.created)} IST</small>}
      </div>
      <div className="soft stack">
        <b>{o.stage}</b>
        {o.kind !== "tokens" && o.stage !== "Cancelled" && (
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
          <span>{methods[o.method]}</span>
          <b>{o.payment}</b>
        </div>
        {collect && !paid && (
          <small>
            {o.method === "cash"
              ? "Pay at the counter by " + when(o.tokenExpiry) + " IST."
              : o.method === "upi"
                ? "We’ll confirm your order once staff verify your transfer."
                : "Payment is pending."}
          </small>
        )}
      </div>
      <Lines lines={o.lines} total={o.total} />
      {!!o.tokens.length && (
        <div className="hint">
          {sale ? <Ticket size={18} /> : <Gift size={18} />}
          {sale ? tokenLabel(o.tokens.length) : "Free Lucky Dip"} ·{" "}
          {o.tokensExpired ||
          o.stage === "Cancelled" ||
          o.payment === "Refunded"
            ? "Released"
            : paid
              ? sale
                ? "Issued"
                : "Allocated"
              : o.tokenExpiry
                ? "Reserved until " + when(o.tokenExpiry)
                : "Reserved for verification"}{" "}
          · {o.tokens.map((n) => "#" + n).join(", ")}
        </div>
      )}
      <div>
        {o.name}
        {o.mobile && " · " + o.mobile}
        <p>
          {config.location} {o.pickup && "· " + o.pickup + " IST"}
        </p>
        <p>{o.instructions}</p>
      </div>
      {collect && paid && o.collection && (
        <div className="qr">
          <QRCodeSVG value={number + ":" + o.collection} size={136} />
          <b>Collection code · {o.collection}</b>
          <small>Show at pickup</small>
        </div>
      )}
      <button onClick={() => window.print()} className="secondary no-print">
        <Printer size={17} />
        Print receipt
      </button>
    </div>
  );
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
  const options = counter
    ? await api<{ order_id: string; amount: number; currency?: string; key?: string }>(
        "counterGateway",
        current,
      )
    : await postJson<{
        order_id: string;
        amount: number;
        currency?: string;
        key?: string;
      }>("/api/create-order", current);
  type Widget = new (opts: object) => {
    open: () => void;
    on?: (event: string, cb: (res: { error?: { description?: string } }) => void) => void;
  };
  const w = window as Window & { Razorpay?: Widget };
  if (!w.Razorpay)
    await new Promise<void>((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = "https://checkout.razorpay.com/v1/checkout.js";
      tag.onload = () => resolve();
      tag.onerror = () => reject(Error("Unable to load Razorpay."));
      document.head.appendChild(tag);
    });
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let verifying = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    const rzp = new w.Razorpay!({
      ...options,
      key: import.meta.env.VITE_RAZORPAY_KEY_ID || options.key,
      currency: options.currency || "INR",
      name: "LIVE PAROTTA",
      modal: {
        ondismiss: () => {
          if (!verifying)
            finish(Error("Payment cancelled. You can retry payment below."));
        },
      },
      handler: async (response: object) => {
        if (verifying) return;
        verifying = true;
        try {
          if (counter) {
            await api("counterVerify", { ...response, ...current });
          } else {
            await postJson("/api/verify-payment", { ...response, ...current });
          }
          finish();
        } catch (err) {
          finish(
            err instanceof Error
              ? err
              : Error(
                  counter
                    ? "Use Check Razorpay before collecting another payment."
                    : "Ask staff to check Razorpay before retrying payment.",
                ),
          );
        }
      },
    });
    rzp.on?.("payment.failed", (resp) => {
      if (!verifying)
        finish(
          Error(
            resp?.error?.description ||
              "Payment failed. Please try again or use another method.",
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
  // A native modal makes the rest of the page, including Razorpay's iframe, inert.
  if (paying) return null;
  return (
    <Modal title={current ? "Order receipt" : "Track Order"} close={close}>
      {current ? (
        <div className="stack">
          {data?.id === current.id ? (
            <>
              <Receipt key={receiptNumber(data)} order={data} config={config} />
              {data.method === "online" && data.stage === "Pending payment" && (
                <button
                  className="primary"
                  disabled={busy}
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
                  Pay {money(data.total)} with Razorpay
                </button>
              )}
            </>
          ) : loadError ? (
            <div className="stack">
              <b>Track with {receiptNumber(current)}</b>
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
          <Field label="Order ID or payment reference">
            <input
              required
              name="id"
              maxLength={64}
              placeholder="LP-0001 or PAY-0001"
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
              {receiptNumber(r)}
            </button>
          ))}
        </form>
      )}
    </Modal>
  );
}
