import { summary } from "./accounting.js";
import type { Expense, Order, Partner, PartnerEntry } from "./model.js";

export const entryLabels = {
  investment: "Investment",
  reimbursement: "Expense reimbursement",
  payout: "Profit payout",
};
// Work in whole paise. Assign remaining paise by largest fractional remainder
// with a stable tie-breaker, so every share adds back to the full amount.
function allocate(amount: number, weights: number[]) {
  const total = weights.reduce((a, b) => a + BigInt(b), 0n);
  if (!total) return weights.map(() => 0);
  const scaled = weights.map((n) => BigInt(n) * BigInt(Math.abs(amount)));
  const parts = scaled.map((n) => Number(n / total));
  const remainder = Math.abs(amount) - parts.reduce((a, b) => a + b, 0);
  const rank = scaled
    .map((n, i) => ({ i, rest: n % total }))
    .sort((a, b) => (a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1));
  for (const { i } of rank.slice(0, remainder)) parts[i]++;
  return parts.map((n) => (amount < 0 ? -n : n));
}
export function shareSummary(
  orders: Order[],
  expenses: Expense[],
  partners: Partner[],
  entries: PartnerEntry[],
) {
  const { profit, costs } = summary(orders, expenses);
  const rows = [...partners]
    .sort((a, b) => a.created - b.created || a.id.localeCompare(b.id))
    .map((p) => ({
      ...p,
      investment: 0,
      reimbursement: 0,
      payout: 0,
      advanced: 0,
    }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const entry of entries) {
    const row = byId.get(entry.partnerId);
    if (row) row[entry.kind] += entry.amount;
  }
  for (const expense of expenses) {
    const row = expense.partnerId && byId.get(expense.partnerId);
    if (row) row.advanced += expense.amount;
  }
  const investments = rows.map((row) => row.investment);
  const invested = investments.reduce((a, b) => a + b, 0);
  const paid = rows.reduce((n, row) => n + row.payout, 0);
  const remaining = Math.max(profit - paid, 0);
  const earnings = allocate(profit, investments);
  const shares = allocate(10000, investments);
  const expensesByPartner = allocate(costs, investments);
  const partnersWithShares = rows.map((row, i) => ({
    ...row,
    percent: shares[i] / 100,
    expenseShare: expensesByPartner[i],
    due: row.advanced - row.reimbursement,
    earned: earnings[i],
    balance: earnings[i] - row.payout,
    payable: Math.min(remaining, Math.max(0, earnings[i] - row.payout)),
  }));
  return {
    rows: partnersWithShares,
    profit,
    costs,
    invested,
    paid,
    remaining,
    due: partnersWithShares.reduce((n, p) => n + p.due, 0),
  };
}
