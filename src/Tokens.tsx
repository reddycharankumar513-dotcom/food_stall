import { ArrowRight, Ticket, X, PlusCircle } from "lucide-react";
import { money, tokenPrice } from "./model";
import { Modal, Notice } from "./ui";
import { Checkout } from "./checkout";
import { useTokenOrder, type TokenOrderProps } from "./tokenOrder";
import "./tokens.css";

type Props = TokenOrderProps & { close?: () => void };

export function TokenShop({ close, ...props }: Props) {
  const settings = props.data.tokenSales;
  const {
    selected,
    numbers,
    blocked,
    canSell,
    total,
    next,
    full,
    pick,
    clear,
    busy,
    error,
    canCheckout,
    checkout,
    payment: reservation,
  } = useTokenOrder(props);
  const payment = reservation && <Checkout {...reservation} walkIn={!!close} />;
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
              disabled={busy || full || !canSell || next === undefined}
              onClick={() => next !== undefined && pick(next)}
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
              <button className="link" disabled={busy} onClick={clear}>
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
          <Notice error={error} />
          <button
            className="primary"
            onClick={checkout}
            disabled={!canCheckout}
          >
            {!canSell
              ? "Sales paused"
              : next === undefined && !selected.length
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
