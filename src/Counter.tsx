import { useState } from "react";
import { Banknote, ShoppingBag } from "lucide-react";
import { Qty } from "./ui";
import { apiRest, useTask } from "./client";
import {
  choiceLabel,
  dateIST,
  foodSubtotal,
  hasVegPair,
  itemLabel,
  money,
  unit,
  type Basket,
  type Board,
  type GatewayDiagnostic,
  type Order,
} from "./model";

export function Counter({
  data,
  orders,
  cart,
  change,
  review,
  clear,
}: {
  data: Board;
  orders: Order[];
  cart: Basket;
  change: (id: string, n: number) => void;
  review: () => void;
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
  const total = foodSubtotal(data.items, cart);
  const offlineOpen = data.config.offlineOpen;
  const payment = data.config.cash || data.config.upi;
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
            Offline orders · {offlineOpen ? "Open" : "Paused"} · Online orders
            · {data.config.open ? "Open" : "Paused"}
          </small>
        </div>
        <div className="counter-menu">
          {food.map((i) => {
            const count = cart[i.id] || 0;
            const paired = hasVegPair(food, i);
            const label = itemLabel(i, paired);
            return (
              <div className="counter-item" key={i.id}>
                <img src={i.image || "/mark.svg"} alt="" />
                <div>
                  <b>{i.name}</b>
                  <small>
                    {(i.curry || paired) && choiceLabel(i) + " · "}
                    {money(unit(i))}
                  </small>
                </div>
                {i.stock || count ? (
                  <Qty
                    name={label}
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
        {!offlineOpen && (
          <p className="warning">
            Offline orders are paused. Enable Offline orders in Website settings
            or Overview before selling at the counter.
          </p>
        )}
        {!payment && (
          <p className="warning">
            Enable Cash at stall or UPI QR in Website settings before selling
            offline.
          </p>
        )}
        <div className="toolbar counter-total">
          {qty > 0 && (
            <button className="link" onClick={clear}>
              Clear
            </button>
          )}
          <button
            className="primary"
            disabled={!offlineOpen || !payment || !total}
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
  const [liveDiag, setLiveDiag] = useState<GatewayDiagnostic | undefined>(
    data.gatewayDiagnostic,
  );
  const diag = liveDiag ?? data.gatewayDiagnostic;
  const { busy: probeBusy, error: probeError, run: runProbe } = useTask();
  return (
    <section className="panel gateway-status no-print">
      <Banknote aria-hidden="true" />
      <div className="grow stack">
        <b>
          Razorpay ({data.razorpayMode || "unconfigured"}) ·{" "}
          {active
            ? diag && diag.mode === "live" && !diag.apiReachable
              ? "Auto-paused on storefront (Merchant Access Denied)"
              : "Enabled"
            : ready
              ? "Off"
              : "Setup required"}
        </b>
        <p>
          {active
            ? diag && diag.mode === "live" && !diag.apiReachable
              ? "Live online checkout is hidden gracefully from guests until Razorpay merchant API access is approved; Cash at stall remains available."
              : "Enabled for online orders (UPI, Cards, Netbanking, Wallets, EMI). Offline orders accept Cash at stall and UPI QR."
            : !admin
              ? "Ask the stall owner to enable Razorpay for online orders."
              : ready
                ? "Enable Razorpay to accept online orders."
                : "Set RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET in .env.local or Vercel and restart/redeploy. Keep secrets private."}
        </p>
        {admin && diag && (
          <div className="soft stack">
            <b>
              Payment Diagnostics · Auth:{" "}
              {diag.authStatus === "authenticated"
                ? "Authenticated & Active"
                : diag.authStatus === "authenticated_access_denied"
                  ? "Authenticated, Live Merchant Access Denied"
                  : diag.authStatus === "invalid_credentials"
                    ? "Authentication Failed"
                    : "Unconfigured"}
            </b>
            <small>
              Mode: {diag.mode} (requested: {diag.requestedMode}) · Key:{" "}
              {diag.keyIdPrefix || "none"} · Webhook secret:{" "}
              {diag.webhookConfigured ? "Configured" : "Missing"} · Test keys:{" "}
              {diag.testConfigured ? "Set" : "Unset"} · Live keys:{" "}
              {diag.liveConfigured ? "Set" : "Unset"}
              {diag.httpStatus ? ` · HTTP ${diag.httpStatus}` : ""}
              {diag.errorCode ? ` · ${diag.errorCode}` : ""}
              {diag.source ? ` · Source: ${diag.source}` : ""}
              {diag.step ? ` · Step: ${diag.step}` : ""}
              {diag.reason ? ` · Reason: ${diag.reason}` : ""}
            </small>
            {diag.error && <small className="low">{diag.error}</small>}
            {probeError && <small className="low">{probeError}</small>}
          </div>
        )}
        <small>
          Confirmed payments receive the next order ID in the LP series. Test
          transactions are isolated from production revenue.
        </small>
      </div>
      <div className="toolbar">
        {admin && ready && !active && (
          <button className="primary" disabled={busy} onClick={enable}>
            Enable Razorpay
          </button>
        )}
        {admin && (
          <button
            type="button"
            className="secondary"
            disabled={probeBusy}
            onClick={() =>
              void runProbe(async () => {
                const res = await apiRest<GatewayDiagnostic>(
                  "/api/admin/payment-diagnostics",
                );
                setLiveDiag(res);
              })
            }
          >
            {probeBusy ? "Checking…" : "Run diagnostic"}
          </button>
        )}
      </div>
    </section>
  );
}
