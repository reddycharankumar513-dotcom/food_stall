import {
  dateIST,
  foodLines,
  hasPaidTokens,
  tokenSubtotal,
  type Expense,
  type Order,
} from "./model.js";
export function summary(
  orders: Order[],
  expenses: Expense[],
  from = 0,
  to = Infinity,
) {
  const inside = (n: number) => n > 0 && n >= from && n < to;
  const placed = orders.filter((o) => inside(o.created));
  const paid = orders.filter((o) => inside(o.paidAt));
  const verified = paid.reduce((n, o) => n + o.total, 0);
  const refunds = orders.reduce(
    (n, o) => n + (inside(o.refundedAt) ? o.total : 0),
    0,
  );
  const costs = expenses.reduce(
    (n, e) => n + (inside(e.created) ? e.amount : 0),
    0,
  );
  const income = { cash: 0, upi: 0, online: 0 };
  let food = 0,
    extras = 0;
  let tokenSales = 0,
    tokensSold = 0;
  const sold = new Map<string, number>();
  for (const order of paid) {
    income[order.method] += order.total;
    if (hasPaidTokens(order)) {
      tokenSales += tokenSubtotal(order);
      tokensSold += order.tokens.length;
    }
    for (const l of foodLines(order)) {
      if (l.addon) extras += l.qty * l.price;
      else food += l.qty * l.price;
      sold.set(l.name, (sold.get(l.name) ?? 0) + l.qty);
    }
  }
  const pending = placed.filter(
    (o) => o.payment === "Pending" || o.payment === "Under verification",
  );
  return {
    verified,
    refunds,
    costs,
    net: verified - refunds,
    profit: verified - refunds - costs,
    income,
    food,
    extras,
    tokenSales,
    tokensSold,
    pending: pending.reduce((n, o) => n + o.total, 0),
    pendingCount: pending.length,
    orders: placed.length,
    completed: placed.filter((o) => o.stage === "Completed").length,
    average: paid.length ? Math.round(verified / paid.length) : 0,
    top: [...sold].sort((a, b) => b[1] - a[1]),
    participation: paid.filter(
      (o) =>
        !hasPaidTokens(o) &&
        o.tokens.length &&
        !o.tokensExpired &&
        o.payment === "Paid",
    ).length,
  };
}
export function series(
  orders: Order[],
  expenses: Expense[],
  from: number,
  to: number,
  group: string,
) {
  const map = new Map<
    string,
    { period: string; Sales: number; Refunds: number; Expenses: number }
  >();
  function add(
    n: number,
    field: "Sales" | "Refunds" | "Expenses",
    value: number,
  ) {
    if (!n || n < from || n >= to) return;
    const d = new Date(n + 19800000);
    const week = n - ((d.getUTCDay() + 6) % 7) * 86400000;
    const period =
      group === "Hourly"
        ? d.toISOString().slice(0, 13).replace("T", " ") + ":00"
        : dateIST(group === "Weekly" ? week : n);
    const row = map.get(period) || {
      period,
      Sales: 0,
      Refunds: 0,
      Expenses: 0,
    };
    row[field] = Math.round(row[field] * 100 + value) / 100;
    map.set(period, row);
  }
  orders.forEach((o) => {
    add(o.paidAt, "Sales", o.total);
    add(o.refundedAt, "Refunds", o.total);
  });
  expenses.forEach((e) => add(e.created, "Expenses", e.amount));
  return Array.from(map.values()).sort((a, b) =>
    a.period.localeCompare(b.period),
  );
}
