import { useRef, useState } from "react";
import { api, useTask } from "./client";
import { tokenNumbers, tokenPrice, type Catalog, type Hold } from "./model";
import type { Recent } from "./checkout";

export type TokenOrderProps = {
  data: Catalog;
  selection: readonly [number[], (numbers: number[]) => void];
  refresh: () => Promise<void>;
  complete: (row: Recent) => void;
};

// The number picker and the cart stepper share the same standalone order.
export function useTokenOrder({
  data,
  selection: [selected, setSelected],
  refresh,
  complete,
}: TokenOrderProps) {
  const [hold, setHold] = useState<Hold>();
  const key = useRef(crypto.randomUUID());
  const { error, busy, run, fail } = useTask();
  const settings = data.tokenSales;
  const numbers = tokenNumbers(settings);
  const blocked = new Map(data.numberedTokens.map((t) => [t.number, t.state]));
  const canSell = settings.active && data.config.open;
  const total = selected.length * tokenPrice;
  const next = numbers.find((n) => !blocked.has(n) && !selected.includes(n));
  const conflict = selected.find((n) => blocked.has(n) || !numbers.includes(n));
  const full = selected.length >= settings.limit;
  const warning =
    conflict !== undefined
      ? "Token #" + conflict + " is unavailable. Remove it to continue."
      : selected.length > settings.limit
        ? "Choose up to " + settings.limit + " tokens."
        : "";
  const canCheckout = canSell && !busy && !!selected.length && !warning;

  function update(values: number[]) {
    fail("");
    key.current = crypto.randomUUID();
    setSelected(values);
  }
  function pick(n: number) {
    if (busy) return;
    if (selected.includes(n)) update(selected.filter((v) => v !== n));
    else if (canSell && !blocked.has(n) && !full) update([...selected, n]);
  }
  function checkout() {
    if (!canCheckout) return;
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
  const payment = hold && {
    data,
    hold,
    back: release,
    complete(row: Recent) {
      update([]);
      setHold(undefined);
      void refresh();
      complete(row);
    },
  };
  return {
    numbers,
    blocked,
    selected,
    next,
    conflict,
    full,
    total,
    canSell,
    busy,
    error: warning || error,
    canCheckout,
    pick,
    clear: () => update([]),
    checkout,
    payment,
  };
}
