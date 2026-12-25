import { useState, type FormEvent } from "react";
import { ArrowDownToLine, Pencil, Plus, Wallet } from "lucide-react";
import { api, csv, useTask } from "./client";
import { money, when, type PartnerEntry } from "./model";
import { shareSummary, entryLabels } from "./partnerLedger";
import { Modal, Field, Notice } from "./ui";
import type { PanelProps } from "./Staff";

type Kind = PartnerEntry["kind"] | "partner" | "editPartner" | "editEntry";
type Editor = {
  kind: Kind;
  partnerId?: string;
  entry?: PartnerEntry;
  name?: string;
  key: string;
};
const inr = (amount: number) => (amount / 100).toFixed(2);
export default function Shares({ data, refresh }: PanelProps) {
  const { busy, run, error, fail } = useTask();
  const [editor, setEditor] = useState<Editor>();
  const [message, setMessage] = useState("");
  const [filter, setFilter] = useState("");
  const summary = shareSummary(
    data.orders,
    data.expenses,
    data.partners,
    data.partnerEntries,
  );
  const { rows, invested, profit, paid, due } = summary;
  const selected = rows.find((p) => p.id === editor?.partnerId);
  const capKind =
    editor?.kind === "editEntry" ? editor.entry?.kind : editor?.kind;
  const cap =
    capKind === "payout"
      ? (selected?.payable ?? 0) +
        (editor?.kind === "editEntry" ? (editor.entry?.amount ?? 0) : 0)
      : capKind === "reimbursement"
        ? (selected?.due ?? 0) +
          (editor?.kind === "editEntry" ? (editor.entry?.amount ?? 0) : 0)
        : undefined;
  const open = (
    kind: Kind,
    partnerId?: string,
    extra?: { entry?: PartnerEntry; name?: string },
  ) => {
    setMessage("");
    fail("");
    setEditor({ kind, partnerId, ...extra, key: crypto.randomUUID() });
  };
  const records = [
    ...data.partnerEntries.map((e) => ({
      ...e,
      label: entryLabels[e.kind],
      editableEntry: e as PartnerEntry | undefined,
    })),
    ...data.expenses.map((e) => ({
      ...e,
      label: "Expense · " + e.category,
      editableEntry: undefined as PartnerEntry | undefined,
    })),
  ]
    .filter((e) => !filter || filter === e.partnerId)
    .sort((a, b) => b.created - a.created);
  const who = (id?: string) => rows.find((p) => p.id === id)?.name ?? "Stall";
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editor) return;
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    const amount = Math.round(Number(fields.amount) * 100);
    void run(async () => {
      if (editor.kind === "editPartner") {
        await api("editPartner", { id: editor.partnerId, name: fields.name });
        setMessage("Partner updated");
      } else if (editor.kind === "editEntry" && editor.entry) {
        await api("editPartnerEntry", {
          id: editor.entry.id,
          amount,
          note: fields.note,
        });
        setMessage(entryLabels[editor.entry.kind] + " updated");
      } else {
        await api(editor.kind === "partner" ? "partner" : "partnerEntry", {
          ...fields,
          ...editor,
          amount,
        });
        setMessage(
          editor.kind === "partner"
            ? "Partner added"
            : entryLabels[editor.kind as PartnerEntry["kind"]] + " recorded",
        );
      }
      setEditor(undefined);
      await refresh();
    });
  }
  return (
    <div className="stack shares">
      <div className="metrics">
        {Object.entries({
          "Total investment": invested,
          "Net profit": profit,
          "Profit paid": paid,
          "Expenses owed": due,
        }).map(([label, amount]) => (
          <div className="panel" key={label}>
            <small>{label}</small>
            <h3>{money(amount)}</h3>
          </div>
        ))}
      </div>
      <section className="panel stack">
        <div className="row flex-wrap">
          <div>
            <h3>Partner shares</h3>
            <small>All time · Based on each partner’s total investment</small>
          </div>
          <div className="toolbar">
            {!!rows.length && (
              <button
                className="secondary"
                onClick={() =>
                  csv("partner balances", [
                    [
                      "Partner",
                      "Investment INR",
                      "Share %",
                      "Shared costs INR",
                      "Profit share INR",
                      "Profit paid INR",
                      "Profit balance INR",
                      "Expenses advanced INR",
                      "Reimbursed INR",
                      "Expenses owed INR",
                    ],
                    ...rows.map((p) => [
                      p.name,
                      inr(p.investment),
                      p.percent,
                      inr(p.expenseShare),
                      inr(p.earned),
                      inr(p.payout),
                      inr(p.balance),
                      inr(p.advanced),
                      inr(p.reimbursement),
                      inr(p.due),
                    ]),
                  ])
                }
              >
                <ArrowDownToLine size={16} />
                Export shares
              </button>
            )}
            <button className="primary" onClick={() => open("partner")}>
              <Plus size={17} />
              Add partner
            </button>
          </div>
        </div>
        {message && (
          <p className="hint" role="status">
            {message}
          </p>
        )}
        {invested > 0 && (
          <div className="share-bar" aria-hidden="true">
            {rows.map((p, i) => (
              <span
                key={p.id}
                style={{
                  width: p.percent + "%",
                  background: colors[i % colors.length],
                }}
              />
            ))}
          </div>
        )}
        {!rows.length && (
          <div className="empty">
            <Wallet size={36} />
            <b>Add your first partner</b>
            <p>Record each investment to calculate shares automatically.</p>
          </div>
        )}
        {rows.map((p, i) => (
          <article className="partner-row stack" key={p.id}>
            <div className="row flex-wrap">
              <h3>
                <span
                  className="partner-dot"
                  style={{ background: colors[i % colors.length] }}
                />
                {p.name}
              </h3>
              <span className="status">{p.percent.toFixed(2)}% share</span>
            </div>
            <dl className="partner-figures">
              {Object.entries({
                Invested: p.investment,
                "Share of costs": p.expenseShare,
                "Net profit share": p.earned,
                "Profit paid": p.payout,
                "Profit balance": p.balance,
                "Paid for stall": p.advanced,
                Reimbursed: p.reimbursement,
                "Expenses owed": p.due,
              }).map(([label, amount]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{money(amount)}</dd>
                </div>
              ))}
            </dl>
            <div className="toolbar">
              <button
                className="secondary"
                onClick={() => open("editPartner", p.id, { name: p.name })}
              >
                <Pencil size={15} />
                Edit
              </button>
              <button
                className="secondary"
                onClick={() => open("investment", p.id)}
              >
                Add investment
              </button>
              <button
                className="secondary"
                disabled={!p.due}
                onClick={() => open("reimbursement", p.id)}
              >
                Record reimbursement
              </button>
              <button
                className="primary"
                disabled={!p.payable}
                onClick={() => open("payout", p.id)}
              >
                Record payout
              </button>
            </div>
          </article>
        ))}
        <div className="soft stack">
          <b>How balances work</b>
          <p>
            Verified sales minus refunds and expenses give net profit. Each
            investment changes the split for the full period. Past payouts stay
            recorded. A negative balance shows a loss or an overpayment.
          </p>
          <p>
            Use Expenses to record who paid a stall cost. Reimbursements repay
            that partner without counting the expense twice. These records do
            not transfer money.
          </p>
        </div>
      </section>
      <section className="panel">
        <div className="row flex-wrap">
          <h3>Activity</h3>
          <div className="toolbar">
            <select
              className="control"
              aria-label="Filter by partner"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">All partners and stall</option>
              {rows.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              className="secondary"
              disabled={!records.length}
              onClick={() =>
                csv("partner activity", [
                  ["Date (IST)", "Partner", "Entry", "Amount INR", "Note"],
                  ...records.map((r) => [
                    when(r.created),
                    who(r.partnerId),
                    r.label,
                    inr(r.amount),
                    r.note,
                  ]),
                ])
              }
            >
              Export activity
            </button>
          </div>
        </div>
        {!records.length && <p className="muted py-4">No activity yet.</p>}
        {records.map((r) => (
          <div className="record" key={r.id}>
            <small>{when(r.created)}</small>
            <b>{who(r.partnerId)}</b>
            <span>{r.label}</span>
            <span className="grow">{r.note}</span>
            <b>{money(r.amount)}</b>
            {r.editableEntry && (
              <button
                className="secondary"
                onClick={() =>
                  open("editEntry", r.partnerId, { entry: r.editableEntry })
                }
              >
                <Pencil size={14} />
                Edit
              </button>
            )}
          </div>
        ))}
      </section>
      {editor && (
        <Modal
          title={
            editor.kind === "partner"
              ? "Add partner"
              : editor.kind === "editPartner"
                ? "Edit partner"
                : editor.kind === "editEntry" && editor.entry
                  ? "Edit " + entryLabels[editor.entry.kind].toLowerCase()
                  : entryLabels[editor.kind as PartnerEntry["kind"]]
          }
          close={() => {
            if (!busy) setEditor(undefined);
          }}
        >
          <form className="stack" key={editor.key} onSubmit={save}>
            {editor.kind === "partner" || editor.kind === "editPartner" ? (
              <Field label="Partner name">
                <input
                  name="name"
                  defaultValue={editor.name ?? ""}
                  required
                  maxLength={70}
                />
              </Field>
            ) : (
              <b>{selected?.name}</b>
            )}
            {cap !== undefined && (
              <p className="hint">
                Available · {money(cap)}. Record only money already paid.
              </p>
            )}
            {editor.kind !== "editPartner" && (
              <Field
                label={
                  editor.kind === "partner"
                    ? "Opening investment (₹)"
                    : "Amount (₹)"
                }
              >
                <input
                  name="amount"
                  type="number"
                  inputMode="decimal"
                  defaultValue={
                    editor.kind === "editEntry" && editor.entry
                      ? inr(editor.entry.amount)
                      : ""
                  }
                  min={editor.kind === "partner" ? 0 : 0.01}
                  step="0.01"
                  max={Math.min(1000000, (cap ?? 100000000) / 100)}
                  required
                />
              </Field>
            )}
            {editor.kind !== "partner" && editor.kind !== "editPartner" && (
              <Field label="Details">
                <input
                  name="note"
                  defaultValue={editor.entry?.note ?? ""}
                  maxLength={140}
                />
              </Field>
            )}
            <Notice error={error} />
            <button className="primary" disabled={busy}>
              {editor.kind === "partner" || editor.kind === "editPartner"
                ? "Save partner"
                : "Save entry"}
            </button>
          </form>
        </Modal>
      )}
    </div>
  );
}
const colors = [
  "#e44b14",
  "#456743",
  "#e8ac41",
  "#6a568a",
  "#317584",
  "#8b4d3b",
];
