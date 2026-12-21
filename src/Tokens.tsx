import { useRef, useState } from "react";
import { ArrowRight, Ticket, X, PlusCircle } from "lucide-react";
import { api, useTask } from "./client";
import {
  money,
  tokenPrice,
  tokenNumbers,
  type Catalog,
  type Hold,
} from "./model";
import { Modal, Notice } from "./ui";
import { Checkout, type Recent } from "./checkout";
import "./tokens.css";

type Props = {
  data: Catalog;
  complete: (row: Recent) => void;
  refresh: () => Promise<void>;
  close?: () => void;
};
export function TokenShop({ data, complete, refresh, close }: Props) {
  const [selected, setSelected] = useState<number[]>([]);
  const [hold, setHold] = useState<Hold>();
  const key = useRef(crypto.randomUUID());
  const { error, busy, run, fail } = useTask();
  const settings = data.tokenSales;
  const numbers = tokenNumbers(settings);
  const blocked = new Map(data.numberedTokens.map((t) => [t.number, t.state]));
  const canSell = settings.active && data.config.open;
  const total = selected.length * tokenPrice;
  const available = numbers.filter(
    (n) => !blocked.has(n) && !selected.includes(n),
  );
  const conflict = selected.some((n) => blocked.has(n) || !numbers.includes(n));
  const full = selected.length >= settings.limit;
  function pick(n: number) {
    fail("");
    key.current = crypto.randomUUID();
    setSelected(
      selected.includes(n)
        ? selected.filter((v) => v !== n)
        : [...selected, n].sort((a, b) => a - b),
    );
  }
  function checkout() {
    void run(async () => {
      const result = await api<Hold>("reserve", {
        kind: "tokens",
        key: key.current,
        tokens: selected,
        total,
      });
      setHold(result);
    });
  }
  function release() {
    if (!hold || busy) return;
    setHold(undefined);
    key.current = crypto.randomUUID();
    void run(async () => {
      await api("release", { key: hold.id });
      await refresh();
    });
  }
  const payment = hold && (
    <Checkout
      data={data}
      hold={hold}
      back={release}
      walkIn={!!close}
      complete={(row) => {
        setSelected([]);
        setHold(undefined);
        key.current = crypto.randomUUID();
        void refresh();
        complete(row);
      }}
    />
  );
  const content = (
    <div className={"token-shop" + (close ? " counter-mode" : "")}>
      <div className="token-heading">
        <div>
          {!close && <h1>Choose your tokens</h1>}
          <p>
            Pick up to {settings.limit} numbers per order. No food purchase
            needed.
          </p>
        </div>
        <div className="token-price">
          <Ticket size={23} />
          <span>
            {money(tokenPrice)} <small>each</small>
          </span>
        </div>
      </div>
      <div className="token-layout">
        <div className="number-panel">
          <div className="row">
            <h3>
              {numbers[0]} – {numbers.at(-1)}
            </h3>
            <button
              className="link"
              disabled={busy || full || !canSell || !available.length}
              onClick={() => pick(available[0])}
            >
              <PlusCircle size={16} />
              Next available
            </button>
          </div>
          <div className="legend">
            {["Available", "Selected", "Reserved", "Allocated"].map((state) => (
              <small key={state}>
                <i className={state} />
                {state === "Allocated" ? "Sold" : state}
              </small>
            ))}
          </div>
          <div className="tokens" aria-label="Numbered tokens">
            {numbers.map((n) => {
              const isSelected = selected.includes(n);
              const state =
                blocked.get(n) || (isSelected ? "Selected" : "Available");
              return (
                <button
                  key={n}
                  type="button"
                  aria-pressed={isSelected}
                  title={state === "Allocated" ? "Sold" : state}
                  className={state}
                  disabled={
                    busy ||
                    (!isSelected && (!canSell || blocked.has(n) || full))
                  }
                  onClick={() => pick(n)}
                >
                  {n}
                </button>
              );
            })}
          </div>
        </div>
        <section className="token-summary" aria-label="Token order">
          <div className="row">
            <h3>Your tokens</h3>
            {selected.length > 0 && (
              <button
                className="link"
                disabled={busy}
                onClick={() => {
                  setSelected([]);
                  fail("");
                  key.current = crypto.randomUUID();
                }}
              >
                Clear all
              </button>
            )}
          </div>
          <div className="token-chips">
            {selected.length ? (
              selected.map((n) => (
                <button
                  disabled={busy}
                  type="button"
                  className={blocked.has(n) ? "low" : ""}
                  key={n}
                  onClick={() => pick(n)}
                  aria-label={"Remove token " + n}
                >
                  #{n}
                  <X size={14} />
                </button>
              ))
            ) : (
              <p className="muted">Select a number to get started.</p>
            )}
          </div>
          <div className="token-sum row" aria-live="polite">
            <span>
              {selected.length} × {money(tokenPrice)}
            </span>
            <strong>{money(total)}</strong>
          </div>
          <Notice
            error={
              error ||
              (conflict
                ? "A selected number is unavailable. Remove it to continue."
                : "")
            }
          />
          <button
            className="primary"
            onClick={checkout}
            disabled={
              busy ||
              conflict ||
              !selected.length ||
              !canSell ||
              selected.length > settings.limit
            }
          >
            {!canSell
              ? "Sales paused"
              : !available.length && !selected.length
                ? "Sold out"
                : "Checkout"}{" "}
            <ArrowRight size={18} />
          </button>
          <small>Numbers are held for 10 minutes at checkout.</small>
        </section>
      </div>
    </div>
  );
  if (close)
    return (
      payment || (
        <Modal
          wide
          title="Sell tokens"
          close={() => {
            if (!busy) close();
          }}
        >
          {content}
        </Modal>
      )
    );
  return (
    <>
      {content}
      {payment}
    </>
  );
}
