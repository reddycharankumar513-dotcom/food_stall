import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Legend,
} from "recharts";
import {
  dateIST,
  money,
  hasVegPair,
  itemLabel,
  methods,
  receiptNumber,
  when,
  type Order,
} from "./model";
import { series, summary } from "./accounting";
import { api, apiRest, csv, excel, useTask } from "./client";
import { Field, Notice, Switch } from "./ui";
import type { PanelProps } from "./Staff";

export default function Reports({ data, page, refresh }: PanelProps) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [group, choose] = useState(page === "Overview" ? "Hourly" : "Daily");
  const [txSearch, setTxSearch] = useState("");
  const [txStatus, setTxStatus] = useState("ALL");
  const [txMethod, setTxMethod] = useState("ALL");
  const [syncMessage, setSyncMessage] = useState("");
  const { busy, error, run } = useTask();
  const isAdmin = data.me.role === "admin";

  function toggleChannel(field: "open" | "offlineOpen", value: boolean) {
    void run(async () => {
      await api("settings", {
        ...data.config,
        [field]: value,
        ...(field === "open" && value && data.razorpayConfigured
          ? { online: true }
          : {}),
      });
      await refresh();
    });
  }

  function triggerReconcile() {
    void run(async () => {
      setSyncMessage("");
      const res = await apiRest<{
        checked: number;
        updatedCount: number;
        settlementsSynced: number;
      }>("/api/admin/payments/reconcile", { method: "POST", body: {} });
      setSyncMessage(
        `Reconciled ${res.checked} pending online orders (${res.updatedCount} updated, ${res.settlementsSynced} settlements synced).`,
      );
      await refresh();
    });
  }

  function triggerSettlementSync() {
    void run(async () => {
      setSyncMessage("");
      const res = await apiRest<{ settlements: unknown[]; apiError?: string }>(
        "/api/admin/settlements?sync=1",
      );
      setSyncMessage(
        res.apiError
          ? `Settlement sync note: ${res.apiError}`
          : `Synced ${res.settlements.length} settlement records from Razorpay.`,
      );
      await refresh();
    });
  }

  function issueOrderRefund(order: Order) {
    void run(async () => {
      const num = receiptNumber(order);
      if (
        !window.confirm(
          order.method === "online" && order.razorpayPaymentId
            ? `Issue automatic Razorpay refund for ${num} (${money(order.total)})?`
            : `Record full refund for ${num} (${money(order.total)})?`,
        )
      ) {
        return;
      }
      await apiRest("/api/payments/refund", {
        method: "POST",
        body: { orderId: order.id, reason: "Admin dashboard refund" },
      });
      setSyncMessage(`Refund processed for ${num}.`);
      await refresh();
    });
  }

  function downloadReceiptHtml(order: Order) {
    const num = receiptNumber(order);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Receipt ${num}</title></head><body>
<h2>LIVE PAROTTA · Receipt ${num}</h2>
<p><b>Order Ref:</b> ${order.id}<br><b>Customer:</b> ${order.name} (${order.mobile || "Walk-in"})<br><b>Status:</b> ${order.payment} · ${order.stage}<br><b>Method:</b> ${methods[order.method]} ${order.paymentMethod ? "(" + order.paymentMethod.toUpperCase() + ")" : ""}<br><b>Razorpay Payment ID:</b> ${order.razorpayPaymentId || "—"}<br><b>Total:</b> ${money(order.total)}</p>
</body></html>`;
    const url = URL.createObjectURL(
      new Blob([html], { type: "text/html;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `LIVE-PAROTTA-Receipt-${num}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  const from = start ? Date.parse(start + "T00:00:00+05:30") : 0;
  const to = end ? Date.parse(end + "T00:00:00+05:30") + 86400000 : Infinity;
  const s = summary(data.orders, data.expenses, from, to);
  const rows = series(data.orders, data.expenses, from, to, group);

  const today = dateIST(Date.now());
  const realOrders = data.orders.filter(
    (o) => !o.isTest && o.mode !== "test",
  );
  const testOrders = data.orders.filter(
    (o) => o.isTest || o.mode === "test",
  );
  const paidTestOrders = testOrders.filter((o) => o.payment === "Paid");
  const todayRevenue = realOrders
    .filter(
      (o) => o.payment === "Paid" && dateIST(o.paidAt || o.created) === today,
    )
    .reduce((sum, o) => sum + o.total, 0);
  const paidOrders = realOrders.filter(
    (o) =>
      o.payment === "Paid" &&
      (o.paidAt || o.created) >= from &&
      (o.paidAt || o.created) < to,
  );
  const failedCount = realOrders.filter(
    (o) =>
      o.payment === "Failed" && o.created >= from && o.created < to,
  ).length;
  const gatewayFees = paidOrders.reduce((sum, o) => sum + (o.fee ?? 0), 0);
  const gatewayTax = paidOrders.reduce((sum, o) => sum + (o.tax ?? 0), 0);
  const netAfterFees = Math.max(0, s.verified - s.refunds - gatewayFees - gatewayTax);
  const settlements = data.settlements ?? [];
  const pendingSettlements = settlements
    .filter((st) => st.status !== "processed")
    .reduce((sum, st) => sum + st.amount, 0);
  const completedSettlements = settlements
    .filter((st) => st.status === "processed")
    .reduce((sum, st) => sum + st.amount, 0);

  const methodAnalytics = new Map<string, { count: number; total: number }>();
  for (const o of paidOrders) {
    const label = (o.paymentMethod || o.method).toUpperCase();
    const prev = methodAnalytics.get(label) ?? { count: 0, total: 0 };
    prev.count += 1;
    prev.total += o.total;
    methodAnalytics.set(label, prev);
  }

  const filteredTx = data.orders
    .filter((o) => {
      if (txStatus !== "ALL" && o.payment !== txStatus) return false;
      if (txMethod !== "ALL" && o.method !== txMethod) return false;
      if (!txSearch.trim()) return true;
      const q = txSearch.trim().toLowerCase();
      return (
        receiptNumber(o).toLowerCase().includes(q) ||
        o.id.toLowerCase().includes(q) ||
        (o.razorpayPaymentId || "").toLowerCase().includes(q) ||
        (o.razorpayOrderId || "").toLowerCase().includes(q) ||
        o.name.toLowerCase().includes(q) ||
        o.mobile.includes(q)
      );
    })
    .slice(0, 80);

  const metrics = Object.entries({
    "Total revenue": money(s.verified),
    "Today's revenue": money(todayRevenue),
    "Net revenue (after fees)": money(netAfterFees),
    "Net profit": money(s.profit),
    "Successful transactions": paidOrders.length,
    "Failed transactions": failedCount,
    "Pending payments": s.pendingCount + " (" + money(s.pending) + ")",
    "Total refunds": money(s.refunds),
    "Gateway fees & tax": money(gatewayFees + gatewayTax),
    "Pending settlements": money(pendingSettlements),
    "Completed settlements": money(completedSettlements),
    Expenses: money(s.costs),
    Cash: money(s.income.cash),
    "UPI QR": money(s.income.upi),
    "Razorpay Online": money(s.income.online),
    "Test transactions (isolated)":
      paidTestOrders.length +
      " (" +
      money(paidTestOrders.reduce((sum, o) => sum + o.total, 0)) +
      ")",
    "Best seller": s.top[0]?.[0] || "—",
  });

  function buildExportRows(): (string | number | boolean)[][] {
    return [
      ["LIVE PAROTTA", page, group, start || "Beginning", end || "Present"],
      ...metrics,
      [],
      [
        "Period (IST)",
        "Verified INR",
        "Refunds INR",
        "Expenses INR",
        "Net profit INR",
      ],
      ...rows.map((r) => [
        r.period,
        r.Sales,
        r.Refunds,
        r.Expenses,
        (r.Sales - r.Refunds - r.Expenses).toFixed(2),
      ]),
      [],
      [
        "Order ID",
        "Razorpay Payment ID",
        "Customer",
        "Method",
        "Sub-method",
        "Status",
        "Amount INR",
        "Fee INR",
        "Tax INR",
        "Date (IST)",
      ],
      ...filteredTx.map((o) => [
        receiptNumber(o),
        o.razorpayPaymentId || o.reference || "—",
        o.name,
        methods[o.method],
        o.paymentMethod || o.method,
        o.payment,
        o.total / 100,
        (o.fee ?? 0) / 100,
        (o.tax ?? 0) / 100,
        when(o.paidAt || o.created),
      ]),
      [],
      ["Item", "Quantity sold"],
      ...s.top,
    ];
  }

  const groupChoices = page === "Overview" ? ["Hourly", "Daily", "Weekly", "Monthly"] : ["Daily", "Weekly", "Monthly"];
  // Fix series calculation if Monthly requested
  const chartRows =
    group === "Monthly"
      ? Array.from(
          data.orders.reduce((map, o) => {
            if (o.paidAt && o.paidAt >= from && o.paidAt < to) {
              const m = dateIST(o.paidAt).slice(0, 7);
              const cur = map.get(m) ?? { period: m, Sales: 0, Refunds: 0, Expenses: 0 };
              cur.Sales = Math.round(cur.Sales * 100 + o.total) / 100;
              map.set(m, cur);
            }
            if (o.refundedAt && o.refundedAt >= from && o.refundedAt < to) {
              const m = dateIST(o.refundedAt).slice(0, 7);
              const cur = map.get(m) ?? { period: m, Sales: 0, Refunds: 0, Expenses: 0 };
              cur.Refunds = Math.round(cur.Refunds * 100 + o.total) / 100;
              map.set(m, cur);
            }
            return map;
          }, new Map<string, { period: string; Sales: number; Refunds: number; Expenses: number }>()),
        )
          .map(([, v]) => v)
          .sort((a, b) => a.period.localeCompare(b.period))
      : rows;

  return (
    <div className="stack">
      <div className="toolbar">
        <Field label="From">
          <input
            type="date"
            value={start}
            max={end}
            onChange={(e) => setStart(e.target.value)}
          />
        </Field>
        <Field label="Through">
          <input
            type="date"
            min={start}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </Field>
        <Field label="Group by">
          <select value={group} onChange={(e) => choose(e.target.value)}>
            {groupChoices.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </Field>
        <button
          className="secondary"
          onClick={() => {
            const day = dateIST(Date.now());
            setStart(day);
            setEnd(day);
            choose("Hourly");
          }}
        >
          Today
        </button>
        <button
          className="secondary"
          onClick={() => {
            setStart("");
            setEnd("");
          }}
        >
          All dates
        </button>
        <button className="primary" onClick={() => csv(page, buildExportRows())}>
          Export CSV
        </button>
        <button
          className="secondary"
          onClick={() => excel(page, buildExportRows())}
        >
          Export Excel
        </button>
        {isAdmin && data.razorpayConfigured && (
          <>
            <button
              className="secondary"
              disabled={busy}
              onClick={triggerReconcile}
            >
              Reconcile payments
            </button>
            <button
              className="secondary"
              disabled={busy}
              onClick={triggerSettlementSync}
            >
              Sync settlements
            </button>
          </>
        )}
      </div>

      {syncMessage && <p className="hint">{syncMessage}</p>}
      <Notice error={error} />

      <div className="metrics">
        {(page === "Overview" ? metrics.slice(0, 6) : metrics).map(
          ([name, value]) => (
            <section key={name} className="panel">
              <small>{name}</small>
              <h3>{value}</h3>
            </section>
          ),
        )}
      </div>

      {page === "Overview" && (
        <div className="panel stack">
          <div className="row flex-wrap">
            <h3>Stall right now</h3>
            <div className="toolbar">
              {isAdmin ? (
                <>
                  <Switch
                    label="Online orders"
                    value={data.config.open}
                    onChange={(v) => toggleChannel("open", v)}
                  />
                  <Switch
                    label="Offline orders"
                    value={data.config.offlineOpen}
                    onChange={(v) => toggleChannel("offlineOpen", v)}
                  />
                </>
              ) : (
                <>
                  <span className="status">
                    Online: {data.config.open ? "Open" : "Paused"}
                  </span>
                  <span className="status">
                    Offline: {data.config.offlineOpen ? "Open" : "Paused"}
                  </span>
                </>
              )}
            </div>
          </div>
          <small>
            Online orders accept Razorpay (UPI, Cards, Netbanking, Wallets, EMI)
            and Cash at stall. Offline orders accept Cash at stall and UPI QR.
          </small>
          {busy && <small>Updating order settings…</small>}
          <div className="toolbar">
            {[
              "Pending payment",
              "Confirmed",
              "Preparing",
              "Ready for pickup",
            ].map((stage) => (
              <span key={stage}>
                <b>{data.orders.filter((o) => o.stage === stage).length}</b>{" "}
                {stage.toLowerCase()}
              </span>
            ))}
          </div>
          <p className="muted">
            {data.items
              .filter((i) => i.enabled && i.stock <= 5)
              .map(
                (i) =>
                  itemLabel(i, hasVegPair(data.items, i)) +
                  " (" +
                  i.stock +
                  " left)",
              )
              .join(" · ") || "No items running low"}
          </p>
        </div>
      )}

      <div className="panel stack">
        <h3>{group} activity · INR</h3>
        {chartRows.length ? (
          <ResponsiveContainer width="100%" height={285}>
            <BarChart data={chartRows}>
              <CartesianGrid stroke="#f0e6d7" vertical={false} />
              <XAxis dataKey="period" fontSize={12} />
              <YAxis fontSize={12} />
              <Tooltip />
              <Legend />
              <Bar dataKey="Sales" fill="#ef5318" radius={[6, 6, 0, 0]} />
              <Bar dataKey="Refunds" fill="#6c4027" radius={[6, 6, 0, 0]} />
              <Bar dataKey="Expenses" fill="#ffba38" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="empty">
            No verified sales, refunds or expenses in this period.
          </div>
        )}
        <small>
          All times are IST. Metrics are calculated strictly from verified
          transaction records.
        </small>
      </div>

      {page === "Reports" && (
        <>
          <div className="panel stack">
            <h3>Payment method analytics</h3>
            {[...methodAnalytics.entries()].length ? (
              [...methodAnalytics.entries()].map(([m, stat]) => (
                <div className="row" key={m}>
                  <span>
                    <b>{m}</b> · {stat.count} transaction{stat.count === 1 ? "" : "s"}
                  </span>
                  <b>{money(stat.total)}</b>
                </div>
              ))
            ) : (
              <small>No verified transactions in this period.</small>
            )}
          </div>

          <div className="panel stack">
            <div className="row flex-wrap">
              <h3>Transactions</h3>
              <div className="toolbar">
                <input
                  placeholder="Order ID, payment ID, name…"
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                />
                <select
                  value={txStatus}
                  onChange={(e) => setTxStatus(e.target.value)}
                >
                  <option value="ALL">All statuses</option>
                  <option value="Paid">Paid</option>
                  <option value="Pending">Pending</option>
                  <option value="Under verification">Under verification</option>
                  <option value="Failed">Failed</option>
                  <option value="Refunded">Refunded</option>
                </select>
                <select
                  value={txMethod}
                  onChange={(e) => setTxMethod(e.target.value)}
                >
                  <option value="ALL">All methods</option>
                  <option value="online">Razorpay</option>
                  <option value="cash">Cash</option>
                  <option value="upi">UPI QR</option>
                </select>
              </div>
            </div>
            <div className="overflow-auto">
              <table className="w-full text-left whitespace-nowrap">
                <thead>
                  <tr>
                    {[
                      "Order ID",
                      "Customer",
                      "Method",
                      "Amount",
                      "Fee + Tax",
                      "Status",
                      "Payment ID",
                      "Actions",
                    ].map((h) => (
                      <th className="p-2" key={h}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredTx.map((o) => (
                    <tr key={o.id}>
                      <td className="p-2">
                        {receiptNumber(o)}{" "}
                        {(o.isTest || o.mode === "test") && (
                          <small className="low">[TEST]</small>
                        )}
                      </td>
                      <td className="p-2">{o.name}</td>
                      <td className="p-2">
                        {o.paymentMethod ? o.paymentMethod.toUpperCase() : methods[o.method]}
                      </td>
                      <td className="p-2">{money(o.total)}</td>
                      <td className="p-2">{money((o.fee ?? 0) + (o.tax ?? 0))}</td>
                      <td className="p-2">{o.payment}</td>
                      <td className="p-2">{o.razorpayPaymentId || o.reference || "—"}</td>
                      <td className="p-2">
                        <div className="toolbar">
                          {(o.payment === "Paid" || o.payment === "Refunded") && (
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => downloadReceiptHtml(o)}
                            >
                              Receipt
                            </button>
                          )}
                          {isAdmin && o.payment === "Paid" && (
                            <button
                              type="button"
                              className="danger"
                              disabled={busy}
                              onClick={() => issueOrderRefund(o)}
                            >
                              Refund
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!filteredTx.length && (
                    <tr>
                      <td className="p-3" colSpan={8}>
                        No matching transactions.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel stack">
            <h3>Settlements</h3>
            {settlements.length ? (
              <div className="overflow-auto">
                <table className="w-full text-left whitespace-nowrap">
                  <thead>
                    <tr>
                      {["Settlement ID", "UTR", "Gross", "Fees", "Tax", "Status"].map(
                        (h) => (
                          <th className="p-2" key={h}>
                            {h}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {settlements.map((st) => (
                      <tr key={st.id}>
                        <td className="p-2">{st.id}</td>
                        <td className="p-2">{st.utr || "—"}</td>
                        <td className="p-2">{money(st.amount)}</td>
                        <td className="p-2">{money(st.fees)}</td>
                        <td className="p-2">{money(st.tax)}</td>
                        <td className="p-2">{st.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <small>
                No settlements synced yet. Use “Sync settlements” once live
                transactions settle in Razorpay.
              </small>
            )}
          </div>
        </>
      )}

      <div className="panel stack">
        <h3>Best-selling items</h3>
        {s.top.map(([name, count]) => (
          <div className="row" key={name}>
            {name}
            <b>{count} sold</b>
          </div>
        ))}
        {!s.top.length && <small>Awaiting verified sales</small>}
      </div>
    </div>
  );
}
