import { tokenNumbers, tokenPrice, type Catalog } from "./model";

export type TokenSelection = readonly [number[], (numbers: number[]) => void];

// Both pickers edit the same cart. Only checkout reserves the numbers.
export function tokenOptions(
  data: Catalog,
  [selected, setSelected]: TokenSelection,
  walkIn = false,
) {
  const settings = data.tokenSales;
  const numbers = tokenNumbers(settings);
  const blocked = new Map(data.numberedTokens.map((t) => [t.number, t.state]));
  const canSell =
    settings.active &&
    (walkIn ? data.config.offlineOpen : data.config.open);
  const total = selected.length * tokenPrice;
  const next = numbers.find((n) => !blocked.has(n) && !selected.includes(n));
  const conflict = selected.find((n) => blocked.has(n) || !numbers.includes(n));
  const full = selected.length >= settings.limit;
  const warning =
    conflict !== undefined
      ? "Lucky Dip Token #" + conflict + " is unavailable. Remove it to continue."
      : selected.length > settings.limit
        ? "Choose up to " + settings.limit + " Lucky Dip Tokens."
        : "";

  function pick(n: number) {
    if (selected.includes(n)) setSelected(selected.filter((v) => v !== n));
    else if (canSell && !blocked.has(n) && !full) setSelected([...selected, n]);
  }
  return {
    numbers,
    blocked,
    selected,
    next,
    conflict,
    full,
    total,
    canSell,
    error: warning,
    pick,
    clear: () => setSelected([]),
  };
}
