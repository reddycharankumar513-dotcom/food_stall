import { ArrowRight, Ticket, X, PlusCircle } from "lucide-react";
import { money, tokenPrice, tokenTitle, type Catalog } from "./model";
import { Modal, Notice } from "./ui";
import { tokenOptions, type TokenSelection } from "./tokenOrder";
import "./tokens.css";

type Props = {
  data: Catalog;
  selection: TokenSelection;
  foodTotal: number;
  review: () => void;
  close?: () => void;
  walkIn?: boolean;
};

export function TokenShop({
  data,
  selection,
  foodTotal,
  review,
  close,
  walkIn = false,
}: Props) {
  const settings = data.tokenSales;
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
    error,
  } = tokenOptions(data, selection, walkIn);
  const content = (
    <div className={"token-shop" + (close ? " counter-mode" : "")}>
      <div className="token-heading">
        <div>
          {!close && <h1>{tokenTitle}</h1>}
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
              disabled={full || !canSell || next === undefined}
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
          <div className="tokens" aria-label={tokenTitle}>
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
                  disabled={!isSelected && (!canSell || blocked.has(n) || full)}
                  onClick={() => pick(n)}
                >
                  {n}
                </button>
              );
            })}
          </div>
        </div>
        <section className="token-summary" aria-label="Lucky Dip Token order">
          <div className="row">
            <h3>Your {tokenTitle}</h3>
            {selected.length > 0 && (
              <button className="link" onClick={clear}>
                Clear all
              </button>
            )}
          </div>
          <div className="token-chips">
            {selected.length ? (
              selected.map((n) => (
                <button
                  type="button"
                  className={blocked.has(n) ? "low" : ""}
                  key={n}
                  onClick={() => pick(n)}
                  aria-label={"Remove Lucky Dip Token " + n}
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
          {foodTotal > 0 && (
            <div className="row">
              <span>Food in cart</span>
              <strong>{money(foodTotal)}</strong>
            </div>
          )}
          <Notice error={error} />
          <button
            className="primary"
            onClick={review}
            disabled={!canSell || !selected.length || !!error}
          >
            {!canSell
              ? "Sales paused"
              : next === undefined && !selected.length
                ? "Sold out"
                : "Review cart · " + money(total + foodTotal)}{" "}
            <ArrowRight size={18} />
          </button>
          <small>Numbers are held for 10 minutes at checkout.</small>
        </section>
      </div>
    </div>
  );
  return close ? (
    <Modal wide title={"Sell " + tokenTitle} close={close}>
      {content}
    </Modal>
  ) : (
    content
  );
}
