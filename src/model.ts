export const methods = {
  cash: "Cash at stall",
  upi: "UPI QR",
  online: "Razorpay",
};
export type Method = keyof typeof methods;
export const onlineMethods: readonly Method[] = ["online"];
export const offlineMethods: readonly Method[] = ["cash", "upi"];
export function availableMethods(config: Config, walkIn: boolean): Method[] {
  const allowed = walkIn ? offlineMethods : onlineMethods;
  return allowed.filter((m) => config[m]);
}
export type Role = "admin" | "cashier" | "kitchen";
export type Staff = { id: string; email: string; role: Role; active: boolean };
export const stages = [
  "Pending payment",
  "Confirmed",
  "Preparing",
  "Ready for pickup",
  "Completed",
  "Cancelled",
] as const;
export type Stage = (typeof stages)[number];
export type Payment =
  "Pending" | "Under verification" | "Paid" | "Failed" | "Refunded";
export const categories = ["Parottas", "Combos", "Sides"] as const;
export const menuCategory = (name: string) =>
  categories.some((c) => c === name);
export type Item = {
  id: string;
  name: string;
  description: string;
  category: string;
  price: number;
  curry?: boolean;
  discount: number;
  stock: number;
  enabled: boolean;
  veg: boolean;
  image: string;
  badge: string;
  addon: boolean;
  position: number;
};
export const curryLabel = (item: Pick<Item, "veg">) =>
  item.veg ? "Veg Curry" : "Non-Veg Curry";
export const itemLabel = (item: Pick<Item, "name" | "veg" | "curry">) => {
  const name = item.name === "Nool Poratta" ? "Nool Parotta" : item.name;
  return item.curry ? name + " · " + curryLabel(item) : name;
};
export type Config = {
  logo: string;
  location: string;
  hours: string;
  contact: string;
  announcement: string;
  open: boolean;
  offlineOpen: boolean;
  maxQty: number;
  upiId: string;
  qr: string;
  cash: boolean;
  upi: boolean;
  online: boolean;
  pickupRequired: boolean;
};
export type Campaign = {
  id: string;
  active: boolean;
  start: number;
  count: number;
  limit: number;
  minimum: number;
  prize: string;
  drawAt: number;
  winner: number;
  published: boolean;
};
type TokenRange = Pick<Campaign, "start" | "count">;
export type TokenSales = TokenRange & { active: boolean; limit: number };
export const tokenPrice = 5000; // Paise per numbered token
export const tokenLineId = "numbered-token";
export const tokenTitle = "Lucky Dip Tokens";
export const tokenLabel = (qty: number) =>
  qty === 1 ? "Lucky Dip Token" : tokenTitle;
export const defaultTokenSales: TokenSales = {
  active: true,
  start: 1303,
  count: 98,
  limit: 10,
};
export const tokenNumbers = ({ start, count }: TokenRange) =>
  Array.from({ length: count }, (_, i) => start + i);
export const inTokenRange = ({ start, count }: TokenRange, n: number) =>
  n >= start && n < start + count;
export type Token = {
  number: number;
  state: "Available" | "Reserved" | "Allocated";
  order?: string;
  expires?: number;
};
export type Catalog = {
  tokenSales: TokenSales;
  numberedTokens: Token[];
  items: Item[];
  categories: string[];
  config: Config;
  campaign: Campaign;
  tokens: Token[];
  demo: boolean;
};
export type Line = {
  id: string;
  name: string;
  price: number;
  qty: number;
  addon: boolean;
};
// Show the current product name on older receipts without rewriting order history.
export const lineLabel = (line: Line) =>
  line.id === tokenLineId ? tokenLabel(line.qty) : line.name;
export type Basket = Record<string, number>;
// Older food orders may carry free promotional numbers, never paid tokens.
type OrderKind = "tokens" | "mixed";
export type Hold = {
  kind?: OrderKind;
  id: string;
  expires: number;
  total: number;
  lines: Line[];
  tokens: number[];
  campaign: string;
};
export type Order = {
  kind?: OrderKind;
  // The checkout reference stays stable across retries and payment callbacks.
  id: string;
  orderId?: string;
  name: string;
  mobile: string;
  pickup: string;
  instructions: string;
  total: number;
  lines: Line[];
  tokens: number[];
  campaign: string;
  method: Method;
  reference: string;
  proof: boolean;
  payment: Payment;
  stage: Stage;
  created: number;
  updated: number;
  paidAt: number;
  refundedAt: number;
  collection: string;
  walkIn: boolean;
  gateway?: string;
  tokenExpiry: number;
  tokensExpired: boolean;
};
export const receiptNumber = (order: Pick<Order, "id" | "orderId">) =>
  order.orderId ?? order.id;
export function normalizeReference(value: string) {
  const match = /^#?\s*(?:(LP|PAY)\s*-?\s*)?(\d{1,16})$/i.exec(value.trim());
  if (!match) return "";
  const digits = match[2].replace(/^0+(?=\d)/, "");
  return (match[1]?.toUpperCase() ?? "LP") + "-" + digits.padStart(4, "0");
}
export const hasPaidTokens = (order: Pick<Order, "kind">) =>
  order.kind === "tokens" || order.kind === "mixed";
export const foodLines = (order: Pick<Order, "kind" | "lines">) =>
  hasPaidTokens(order)
    ? order.lines.filter((line) => line.id !== tokenLineId)
    : order.lines;
export function tokenSubtotal(order: Order) {
  const line =
    hasPaidTokens(order) && order.lines.find((l) => l.id === tokenLineId);
  return line ? line.qty * line.price : 0;
}
export type KitchenOrder = Pick<
  Order,
  "id" | "orderId" | "pickup" | "instructions" | "lines" | "created" | "stage"
>;
export type Expense = {
  partnerId?: string;
  id: string;
  category: string;
  amount: number;
  note: string;
  created: number;
};
export type Partner = { id: string; name: string; created: number };
export type PartnerEntry = {
  id: string;
  partnerId: string;
  kind: "investment" | "reimbursement" | "payout";
  amount: number;
  note: string;
  created: number;
};
export const expenseTypes = [
  "Ingredients",
  "Cooking oil",
  "Gas",
  "Packaging",
  "Transportation",
  "Staff expenses",
  "Stall expenses",
  "Promotional prizes",
  "Miscellaneous expenses",
] as const;
export type Entry = {
  id: string;
  actor: string;
  action: string;
  detail: string;
  created: number;
};
export type Board = Catalog & {
  razorpayConfigured: boolean;
  me: Staff;
  staff: Staff[];
  orders: Order[];
  expenses: Expense[];
  partners: Partner[];
  partnerEntries: PartnerEntry[];
  logs: Entry[];
  winners: (Campaign & { created: number })[];
};
export const unit = (i: Item) =>
  Math.round((i.price * (100 - i.discount)) / 100);
export const foodSubtotal = (items: Item[], cart: Basket) =>
  items.reduce(
    (sum, i) => sum + (i.enabled ? unit(i) * (cart[i.id] || 0) : 0),
    0,
  );
export const money = (n: number) =>
  "₹" +
  (n / 100).toLocaleString("en-IN", {
    minimumFractionDigits: n % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  });
export const when = (n: number) =>
  new Date(n).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });
export const dateIST = (n: number) =>
  new Date(n + 19800000).toISOString().slice(0, 10);
export const emptyConfig: Config = {
  logo: "",
  location: "",
  hours: "",
  contact: "",
  announcement: "",
  open: false,
  offlineOpen: false,
  maxQty: 12,
  upiId: "",
  qr: "",
  cash: true,
  upi: false,
  online: false,
  pickupRequired: false,
};
export const emptyCampaign: Campaign = {
  id: "first",
  active: false,
  start: 1303,
  count: 98,
  limit: 2,
  minimum: 0,
  prize: "",
  drawAt: 0,
  winner: 0,
  published: false,
};
