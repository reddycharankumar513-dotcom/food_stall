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
  Check,
} from "lucide-react";
import {
  methods,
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
import { Field, Modal, Notice, Qty, Upload, Brand } from "./ui";
import { api, pad, useLive, useTask } from "./client";
import { useTokenOrder, type TokenOrderProps } from "./tokenOrder";
export type Recent = { id: string; key: string };
type CartProps = {
  data: Catalog;
  tokenOrder: Omit<TokenOrderProps, "data">;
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
function CartTokenRow({
  sale,
  limit,
  pending,
}: {
  sale: ReturnType<typeof useTokenOrder>;
  limit: number;
  pending: boolean;
}) {
  const { selected, next, conflict, canSell } = sale;
  const qty = selected.length;
  const consecutive =
    qty > 2 && selected.every((n, i) => n === selected[0] + i);
  let detail = "Separate checkout";
  if (!canSell) detail = "Sales paused";
  else if (!qty && next === undefined) detail = "Sold out";
  else if (consecutive) detail = "#" + selected[0] + "–#" + selected.at(-1);
  else if (qty) detail = selected.map((n) => "#" + n).join(", ");

  return (
    <fieldset
      className="soft stack min-w-0"
      disabled={pending}
      aria-label="Tokens"
    >
      <div className="row">
        <div>
          <b>
            Tokens ·{" "}
            <span className="whitespace-nowrap">{money(tokenPrice)} each</span>
          </b>
          <small className="block" aria-live="polite">
            {detail}
          </small>
        </div>
        <Qty
          name="token"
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
      {qty > 0 && (
        <button
          className="secondary"
          disabled={!sale.canCheckout}
          onClick={sale.checkout}
        >
          Checkout tokens · {money(sale.total)} <ArrowRight size={16} />
        </button>
      )}
    </fieldset>
  );
}

export function Cart({
  cart,
  data,
  tokenOrder,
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
  const { error, busy, run, fail } = useTask();
  const sale = useTokenOrder({ data, ...tokenOrder });
  const qty = sale.selected.length;
  const pending = busy || sale.busy;
  const now = useTime();
  const items = data.items.filter((i) => i.enabled && cart[i.id] > 0);
  const total = items.reduce((a, i) => a + unit(i) * cart[i.id], 0);
  const count = items.reduce((a, i) => a + cart[i.id], 0);
  const eligible =
    c.active && (!c.drawAt || now < c.drawAt) && total >= c.minimum;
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
    if (pending) return;
    if (hold) {
      void api("release", { key: hold.id }).catch(() => {});
      setHold(undefined);
      key.current = crypto.randomUUID();
      choose([]);
      show(false);
      fail("");
    } else close();
  }
  function checkout() {
    void run(async () => {
      const result = await api<Hold>("reserve", {
        key: key.current,
        items: items.map((i) => ({ id: i.id, qty: cart[i.id] })),
        total,
        tokens,
        campaign: c.id,
      });
      setHold(result);
    });
  }
  if (sale.payment)
    return (
      <Checkout {...sale.payment} walkIn={walkIn} backLabel="Back to cart" />
    );
  if (hold)
    return (
      <Checkout
        hold={hold}
        data={data}
        walkIn={walkIn}
        complete={complete}
        back={back}
      />
    );
  return (
    <Modal title={walkIn ? "Walk-in order" : "Your cart"} close={back}>
      <div className="stack">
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
              <b>{i.name}</b>
              <p>{money(unit(i) * cart[i.id])}</p>
              {i.stock < cart[i.id] && (
                <small className="low">
                  {i.stock ? "Reduce the quantity to continue." : "Sold out"}
                </small>
              )}
            </div>
            <Qty
              name={i.name}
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
          <CartTokenRow
            sale={sale}
            limit={data.tokenSales.limit}
            pending={pending}
          />
        )}
        {!!items.length && (
          <>
            {c.active && (!c.drawAt || c.drawAt > now) && (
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
            <strong className="row text-xl">
              {qty ? "Food total" : "Total"} <span>{money(total)}</span>
            </strong>
            <Notice error={error} />
            {!items.some((i) => !i.addon) && (
              <small>Add a menu item to check out.</small>
            )}
            <button
              className="primary"
              disabled={pending || !s.open || !items.some((i) => !i.addon)}
              onClick={checkout}
            >
              {!s.open ? "Ordering paused" : qty ? "Checkout food" : "Checkout"}{" "}
              <ArrowRight size={18} />
            </button>
          </>
        )}
        {(!!items.length || !!qty) && (
          <button className="link" disabled={pending} onClick={close}>
            Continue shopping
          </button>
        )}
      </div>
    </Modal>
  );
}
export function Checkout({
  hold,
  data,
  walkIn = false,
  complete,
  back,
  backLabel,
}: Pick<CartProps, "data" | "walkIn" | "complete"> & {
  hold: Hold;
  back: () => void;
  backLabel?: string;
}) {
  const s = data.config;
  const sale = hold.kind === "tokens";
  const now = useTime();
  const { error, busy, run } = useTask();
  const [method, setMethod] = useState<Method>(
    s.cash ? "cash" : s.upi ? "upi" : "online",
  );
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
      complete({ id: order.id, key: hold.id });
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
      pn: "LIVE PAROTO",
      am: (hold.total / 100).toFixed(2),
      cu: "INR",
    }).toString();
  return (
    <Modal
      title={sale ? "Token checkout" : "Checkout"}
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
            {sale ? "Token numbers" : "Free Lucky Dip"} ·{" "}
            {hold.tokens.map((n) => "#" + n).join(", ")}
          </p>
        )}
        <div className="pair">
          <Field label="Your name">
            <input
              name="name"
              required
              autoComplete="given-name"
              maxLength={70}
            />
          </Field>
          <Field label="Mobile number">
            <input
              name="mobile"
              required
              autoComplete="tel-national"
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
            {(Object.keys(methods) as Method[])
              .filter((m) => s[m])
              .map((m) => (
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
        </fieldset>
        {method === "upi" && s.upi && (
          <div className="stack soft">
            <div className="qr">
              {data.demo ? (
                <>
                  <QRCodeSVG value="LIVE PAROTO DEMO - DO NOT PAY" />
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
            Pay at the counter within 30 minutes to confirm your order.
          </p>
        )}
        {method === "online" && (
          <p>Continue to secure payment from your receipt.</p>
        )}
        <Notice error={error} />
        <button disabled={busy || !time || !s[method]} className="primary">
          {busy ? "Placing order…" : "Place order · " + money(hold.total)}
        </button>
        <button type="button" disabled={busy} className="link" onClick={back}>
          {backLabel ?? (sale ? "Back to tokens" : "Back to cart")}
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
  const sale = o.kind === "tokens";
  const collect = o.stage !== "Completed" && o.stage !== "Cancelled";
  return (
    <div className="receipt stack">
      <Brand logo={config.logo} />
      <div className="row">
        <h3>{o.id}</h3>
        <small>{when(o.created)} IST</small>
      </div>
      <div className="soft stack">
        <b>{o.stage}</b>
        {!sale && o.stage !== "Cancelled" && (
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
          {sale ? "Tokens" : "Lucky Dip"} ·{" "}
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
        {o.name} · {o.mobile}
        <p>
          {config.location} {o.pickup && "· " + o.pickup + " IST"}
        </p>
        <p>{o.instructions}</p>
      </div>
      {collect && (
        <div className="qr">
          <QRCodeSVG value={o.id + ":" + o.collection} size={136} />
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
async function pay(
  current: Recent,
  refresh: () => void,
  onError: (s: string) => void,
) {
  const options = await api<object>("gateway", current);
  type Widget = new (opts: object) => { open: () => void };
  const w = window as Window & { Razorpay?: Widget };
  if (!w.Razorpay)
    await new Promise<void>((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = "https://checkout.razorpay.com/v1/checkout.js";
      tag.onload = () => resolve();
      tag.onerror = () => reject(Error("Unable to load Razorpay."));
      document.head.appendChild(tag);
    });
  new w.Razorpay!({
    ...options,
    currency: "INR",
    name: "LIVE PAROTO",
    handler: async (response: object) => {
      try {
        await api("verify", { ...response, ...current });
        refresh();
      } catch {
        onError("Ask staff to check Razorpay before retrying payment.");
      }
    },
  }).open();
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
  const { error, busy, run, fail } = useTask();
  const {
    data,
    refresh,
    error: loadError,
  } = useLive<Order>(current ? "receipt_" + current.id : "", () =>
    api("track", current),
  );
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const id = String(form.get("id"))
      .trim()
      .toUpperCase()
      .replace(/^([0-9]+)$/, (_, n) => "LP-" + n.padStart(4, "0"));
    void run(async () => {
      const r = await api<Recent>("track", { id, mobile: form.get("mobile") });
      select({ id: r.id, key: r.key });
    });
  }
  return (
    <Modal title={current ? "Order receipt" : "Track Order"} close={close}>
      {current ? (
        <div className="stack">
          {data?.id === current.id ? (
            <>
              <Receipt order={data} config={config} />
              {data.method === "online" && data.stage === "Pending payment" && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => void run(() => pay(current, refresh, fail))}
                >
                  Pay {money(data.total)} with Razorpay
                </button>
              )}
            </>
          ) : (
            !loadError && <p>Loading receipt…</p>
          )}
          <Notice error={loadError || error} />
          <button className="link" onClick={() => select()}>
            Track another order
          </button>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <Field label="Order ID">
            <input required name="id" placeholder="LP-0001" />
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
              {r.id}
            </button>
          ))}
        </form>
      )}
    </Modal>
  );
}
