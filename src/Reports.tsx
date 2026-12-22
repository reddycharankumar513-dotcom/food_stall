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
import { dateIST, money, itemLabel } from "./model";
import { series, summary } from "./accounting";
import { csv } from "./client";
import { Field } from "./ui";
import type { PanelProps } from "./Staff";
export default function Reports({ data, page }: PanelProps) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [group, choose] = useState(page === "Overview" ? "Hourly" : "Daily");
  const from = start ? Date.parse(start + "T00:00:00+05:30") : 0;
  const to = end ? Date.parse(end + "T00:00:00+05:30") + 86400000 : Infinity;
  const s = summary(data.orders, data.expenses, from, to);
  const rows = series(data.orders, data.expenses, from, to, group);
  const metrics = Object.entries({
    "Verified revenue": money(s.verified),
    "Net revenue": money(s.net),
    "Net profit": money(s.profit),
    "Total orders": s.orders,
    "Food sales": money(s.food),
    "Lucky Dip Token sales": money(s.tokenSales),
    "Lucky Dip Tokens sold": s.tokensSold,
    "Paid add-ons": money(s.extras),
    Refunds: money(s.refunds),
    Expenses: money(s.costs),
    Cash: money(s.income.cash),
    UPI: money(s.income.upi),
    Online: money(s.income.online),
    ["Pending (" + s.pendingCount + ")"]: money(s.pending),
    Completed: s.completed,
    "Average paid order": money(s.average),
    ...(s.participation ? { "Free promotion orders": s.participation } : {}),
    "Best seller": s.top[0]?.[0] || "—",
  });
  function download() {
    csv(page, [
      ["LIVE PAROTO", page, group, start || "Beginning", end || "Present"],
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
      ["Item", "Quantity sold"],
      ...s.top,
    ]);
  }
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
            {["Hourly", "Daily", "Weekly"].map((v) => (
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
        <button className="primary" onClick={download}>
          Export CSV
        </button>
      </div>
      <div className="metrics">
        {(page === "Overview" ? metrics.slice(0, 4) : metrics).map(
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
          <div className="row">
            <h3>Stall right now</h3>
            <span className="status">
              {data.config.open ? "Open for orders" : "Orders paused"}
            </span>
          </div>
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
              .map((i) => itemLabel(i) + " (" + i.stock + " left)")
              .join(" · ") || "No items running low"}
          </p>
        </div>
      )}
      <div className="panel stack">
        <h3>{group} activity · INR</h3>
        {rows.length ? (
          <ResponsiveContainer width="100%" height={285}>
            <BarChart data={rows}>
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
          All times are IST. Sales use the verification date. Refunds and
          expenses use their recording date. Order counts and outstanding
          amounts use the order date.
        </small>
      </div>
      {page === "Reports" && (
        <div className="panel overflow-auto">
          <table className="w-full text-left whitespace-nowrap">
            <thead>
              <tr>
                {[
                  "Period (IST)",
                  "Verified",
                  "Refunds",
                  "Expenses",
                  "Profit",
                ].map((h) => (
                  <th className="p-3" key={h}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.period}>
                  <td className="p-3">{row.period}</td>
                  {[
                    row.Sales,
                    row.Refunds,
                    row.Expenses,
                    row.Sales - row.Refunds - row.Expenses,
                  ].map((n, i) => (
                    <td className="p-3" key={i}>
                      {money(Math.round(n * 100))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
