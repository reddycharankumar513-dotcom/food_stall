import { Banknote, ShoppingBag, Ticket } from "lucide-react";
import { Qty } from "./ui";
import {
  dateIST,
  foodSubtotal,
  itemLabel,
  money,
  tokenPrice,
  unit,
  type Basket,
  type Board,
  type Order,
} from "./model";

export function Counter({
  data,
  orders,
  cart,
  change,
  tokens,
  review,
  chooseTokens,
  clear,
}: {
  data: Board;
  orders: Order[];
  cart: Basket;
  change: (id: string, n: number) => void;
  tokens: number;
  review: () => void;
  chooseTokens: () => void;
  clear: () => void;
}) {
  const today = dateIST(Date.now());
  const paid = orders.filter(
    (o) => o.payment === "Paid" && dateIST(o.paidAt) === today,
  );
  const stats = [
    ["Sales today", money(paid.reduce((sum, o) => sum + o.total, 0))],
    ["Paid today", paid.length],
    [
      "Awaiting payment",
      orders.filter((o) => o.stage === "Pending payment").length,
    ],
    [
      "Ready for pickup",
      orders.filter((o) => o.stage === "Ready for pickup").length,
    ],
  ];
  const food = data.items.filter((i) => !i.addon && i.enabled);
  const qty = Object.values(cart).reduce((sum, n) => sum + n, 0);
  const total = foodSubtotal(data.items, cart) + tokens * tokenPrice;
  const payment = data.config.cash || data.config.upi || data.config.online;
  return (
    <section className="counter stack no-print" aria-label="Counter sales">
      <div className="metrics">
        {stats.map(([title, value]) => (
          <div className="panel" key={title}>
            <small>{title}</small>
            <h3>{value}</h3>
          </div>
        ))}
      </div>
      <div className="panel stack">
        <div className="row flex-wrap">
          <h3>New counter order</h3>
          <small>
            {data.config.open
              ? "Online ordering is open"
              : "Counter only · online ordering paused"}
          </small>
        </div>
        <div className="counter-menu">
          {food.map((i) => {
            const count = cart[i.id] || 0;
            return (
              <div className="counter-item" key={i.id}>
                <img src={i.image || "/mark.svg"} alt="" />
                <div>
                  <b>{i.name}</b>
                  <small>
                    {i.curry && (i.veg ? "Veg curry · " : "Non-veg curry · ")}
                    {money(unit(i))}
                  </small>
                </div>
                {i.stock || count ? (
                  <Qty
                    name={itemLabel(i)}
                    max={Math.min(i.stock, data.config.maxQty - qty + count)}
                    count={count}
                    change={(n) => change(i.id, n)}
                  />
                ) : (
                  <small>Sold out</small>
                )}
              </div>
            );
          })}
        </div>
        {!food.length && <p>No food items are enabled.</p>}
        {!payment && (
          <p className="warning">
            Enable a payment method in Website settings before selling.
          </p>
        )}
        <div className="toolbar counter-total">
          {data.tokenSales.active && (
            <button className="secondary" onClick={chooseTokens}>
              <Ticket size={17} />
              Tokens{tokens > 0 && " · " + tokens}
            </button>
          )}
          {qty + tokens > 0 && (
            <button className="link" onClick={clear}>
              Clear
            </button>
          )}
          <button
            className="primary"
            disabled={!payment || !total}
            onClick={review}
          >
            <ShoppingBag size={18} />
            Review order · {money(total)}
          </button>
        </div>
      </div>
      <h3>Counter orders</h3>
    </section>
  );
}

export function PaymentStatus({
  data,
  enable,
  busy,
}: {
  data: Board;
  enable: () => void;
  busy: boolean;
}) {
  const ready = data.razorpayConfigured;
  const active = ready && data.config.online;
  const admin = data.me.role === "admin";
  return (
    <section className="panel gateway-status no-print">
      <Banknote aria-hidden="true" />
      <div>
        <b>
          Razorpay · {active ? "Enabled" : ready ? "Off" : "Setup required"}
        </b>
        <p>
          {active
            ? "Choose Razorpay at checkout. For a walk-in, open payment here or on the receipt."
            : !admin
              ? "Ask the stall owner to enable Razorpay."
              : data.demo
                ? "Live payments are unavailable in the demo."
                : ready
                  ? "Enable Razorpay for both counter and customer orders."
                  : "Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Vercel and redeploy. Keep the secret private."}
        </p>
        <small>
          Confirmed payments receive the next order ID in the LP series.
        </small>
      </div>
      {admin && ready && !active && (
        <button className="primary" disabled={busy} onClick={enable}>
          Enable Razorpay
        </button>
      )}
    </section>
  );
}
