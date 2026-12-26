export const methods = {
  cash: "Cash at stall",
  upi: "UPI QR",
  online: "PayU",
};
export type Method = keyof typeof methods;
export const onlineMethods: readonly Method[] = ["online", "cash"];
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
  productId?: string;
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
export const choiceLabel = (item: Pick<Item, "veg" | "curry">) =>
  item.curry ? curryLabel(item) : item.veg ? "Veg" : "Non-Veg";
export const productKey = (
  item: Pick<Item, "productId" | "category" | "name" | "addon">,
) => {
  if (item.productId?.trim()) return item.productId.trim();
  const normalizedName = (
    item.name === "Nool Poratta" ? "Nool Parotta" : item.name
  )
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  return (
    (item.addon ? "addon:" : "") +
    item.category.trim().toLowerCase() +
    ":" +
    normalizedName
  );
};
export const hasVegPair = (
  items: Pick<Item, "productId" | "name" | "category" | "veg" | "addon">[],
  item: Pick<Item, "productId" | "name" | "category" | "veg" | "addon">,
) =>
  !item.addon &&
  items.some(
    (other) =>
      !other.addon &&
      productKey(other) === productKey(item) &&
      other.veg !== item.veg,
  );
export const itemLabel = (
  item: Pick<Item, "name" | "veg" | "curry">,
  paired = false,
) => {
  const name = item.name === "Nool Poratta" ? "Nool Parotta" : item.name;
  return item.curry || paired ? name + " · " + choiceLabel(item) : name;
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
export type Catalog = {
  items: Item[];
  categories: string[];
  config: Config;
  demo: boolean;
};
export type Line = {
  id: string;
  name: string;
  price: number;
  qty: number;
  addon: boolean;
};
export type Basket = Record<string, number>;
export type Hold = {
  id: string;
  expires: number;
  total: number;
  lines: Line[];
};
export type Order = {
  // The checkout reference stays stable across retries and payment callbacks.
  id: string;
  orderId?: string;
  name: string;
  mobile: string;
  pickup: string;
  instructions: string;
  total: number;
  lines: Line[];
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
  gatewayUrl?: string;
  expiresAt: number;
};
export const receiptNumber = (order: Pick<Order, "id" | "orderId">) =>
  order.orderId ?? order.id;
export function normalizeReference(value: string) {
  const match = /^#?\s*(?:(LP|PAY)\s*-?\s*)?(\d{1,16})$/i.exec(value.trim());
  if (!match) return "";
  const digits = match[2].replace(/^0+(?=\d)/, "");
  return (match[1]?.toUpperCase() ?? "LP") + digits.padStart(4, "0");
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
  payuConfigured: boolean;
  ownerLogin?: boolean;
  me: Staff;
  staff: Staff[];
  orders: Order[];
  expenses: Expense[];
  partners: Partner[];
  partnerEntries: PartnerEntry[];
  logs: Entry[];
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
  location: "Stall No. 16",
  hours: "",
  contact: "8500282097, 6300192136, 9515319643",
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
