export const methods = {
  cash: "Cash at stall",
  upi: "UPI QR",
  online: "Razorpay",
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
export function baseDishName(name: string) {
  const normalized = (
    name === "Nool Poratta" ? "Nool Parotta" : name
  )
    .trim()
    .replace(/\s+/g, " ");
  return normalized
    .replace(
      /\s*(?:[-·|]\s*|\(\s*)(?:non[\s-]*veg(?:\s*curry)?|veg(?:\s*curry)?)\s*\)?$/i,
      "",
    )
    .trim();
}
export const productKey = (
  item: Pick<Item, "productId" | "category" | "name" | "addon">,
) => {
  if (item.productId?.trim()) return item.productId.trim();
  const base = baseDishName(item.name).toLowerCase();
  return (
    (item.addon ? "addon:" : "") +
    item.category.trim().toLowerCase() +
    ":" +
    base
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
  const raw = item.name === "Nool Poratta" ? "Nool Parotta" : item.name;
  const base = baseDishName(raw) || raw;
  const display = base.toLowerCase() === raw.trim().toLowerCase() ? raw : base;
  return item.curry || paired
    ? display + " · " + choiceLabel(item)
    : raw;
};
export function groupDishes(items: Item[]) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = productKey(item);
    const group = groups.get(key);
    // Avoid merging ambiguous duplicate records of the same dietary type unless explicitly linked.
    if (group && (item.productId?.trim() || !group.some((other) => other.veg === item.veg))) {
      group.push(item);
    } else if (group) {
      groups.set(key + ":" + item.id, [item]);
    } else {
      groups.set(key, [item]);
    }
  }
  return [...groups.values()].map((group) => {
    // Always order Veg before Non-Veg regardless of database order.
    const sorted = [...group].sort(
      (a, b) => Number(b.veg) - Number(a.veg) || a.position - b.position,
    );
    const name =
      sorted.length > 1
        ? baseDishName(sorted[0].name) || sorted[0].name
        : sorted[0].name;
    const head: Item = {
      ...sorted[0],
      name,
      image: sorted.find((i) => i.image)?.image || sorted[0].image,
      description:
        sorted.find((i) => i.description)?.description || sorted[0].description,
      badge: sorted.find((i) => i.badge)?.badge || sorted[0].badge,
    };
    return {
      item: head,
      all: sorted,
      paired: sorted.length > 1,
    };
  });
}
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
  onlineUnavailableReason?: string;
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
  collectionIssuedAt?: number;
  collectionUsedAt?: number;
  completedAt?: number;
  completedBy?: string;
  completedByEmail?: string;
  walkIn: boolean;
  gateway?: string;
  gatewayUrl?: string;
  mode?: "test" | "live";
  isTest?: boolean;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  paymentMethod?: string;
  fee?: number;
  tax?: number;
  settlementId?: string;
  settlementStatus?: string;
  refundId?: string;
  refundAmount?: number;
  expiresAt: number;
};

export type PaymentRecord = {
  order: string;
  orderId?: string;
  mode?: "test" | "live";
  isTest?: boolean;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  customerId?: string;
  customerName?: string;
  method: Method;
  paymentMethod?: string;
  amount: number;
  currency: string;
  status: Payment;
  verified: boolean;
  reference: string;
  receipt?: string;
  fee?: number;
  tax?: number;
  netAmount?: number;
  refundAmount?: number;
  refundStatus?: string;
  settlementId?: string;
  settlementStatus?: string;
  paidAt: number;
  refundedAt?: number;
  created: number;
  updated: number;
};

export type TransactionRecord = {
  id: string;
  orderId: string;
  mode?: "test" | "live";
  isTest?: boolean;
  orderNumber?: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  refundId?: string;
  type: "order_created" | "authorized" | "captured" | "failed" | "refund";
  method: string;
  amount: number;
  currency: string;
  fee?: number;
  tax?: number;
  status: string;
  created: number;
};

export type RefundRecord = {
  id: string;
  order: string;
  orderId?: string;
  paymentId?: string;
  razorpayOrderId?: string;
  amount: number;
  currency: string;
  status: string;
  reason?: string;
  created: number;
  processedAt?: number;
  actor: string;
};

export type SettlementRecord = {
  id: string;
  utr: string;
  amount: number;
  fees: number;
  tax: number;
  status: string;
  created: number;
  settledAt?: number;
};

export type RevenueSummary = {
  currency: string;
  totalRevenue: number;
  todayRevenue: number;
  testTransactions: number;
  testRevenue: number;
  successfulTransactions: number;
  failedTransactions: number;
  pendingPayments: number;
  totalRefunds: number;
  gatewayFees: number;
  gatewayTax: number;
  netRevenue: number;
  pendingSettlements: number;
  completedSettlements: number;
  methodBreakdown: { method: string; count: number; amount: number }[];
  dailySeries: { key: string; label: string; revenue: number; count: number }[];
  weeklySeries: { key: string; label: string; revenue: number; count: number }[];
  monthlySeries: { key: string; label: string; revenue: number; count: number }[];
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
export type GatewayDiagnostic = {
  provider: string;
  mode: "test" | "live" | "unconfigured";
  requestedMode: string;
  currency: string;
  keyIdPrefix: string;
  configured: boolean;
  webhookConfigured: boolean;
  testConfigured: boolean;
  liveConfigured: boolean;
  apiReachable: boolean;
  authStatus:
    | "authenticated"
    | "authenticated_access_denied"
    | "invalid_credentials"
    | "unconfigured";
  httpStatus?: number;
  errorCode?: string;
  source?: string;
  step?: string;
  reason?: string;
  error?: string;
  checkedAt: number;
};
export type Board = Catalog & {
  razorpayConfigured: boolean;
  razorpayMode?: "test" | "live" | "unconfigured";
  gatewayDiagnostic?: GatewayDiagnostic;
  ownerLogin?: boolean;
  me: Staff;
  staff: Staff[];
  orders: Order[];
  payments?: PaymentRecord[];
  refunds?: RefundRecord[];
  settlements?: SettlementRecord[];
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
