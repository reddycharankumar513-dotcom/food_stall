import { z } from "zod";
import { categories, normalizeReference } from "../src/model.js";
const bool = z.boolean();
const text = z.string().trim().max(140);
const field = text.min(1);
const number = z.int().nonnegative().max(100000000);
const proof = z
  .string()
  .max(310000)
  .regex(
    /^(?:|data:image\/(?:jpeg;base64,\/9j\/|png;base64,iVBOR|webp;base64,UklG)[a-zA-Z0-9+/=]+)$/,
    "Upload a smaller JPEG, PNG or WebP image",
  );
const image = z.union([
  proof,
  z.string().regex(/^\/food\/[a-z]+\.webp$/),
  z.string().regex(/^\/api\/stall\?photo=[a-f0-9]{64}$/),
]);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const key = z.uuid();
const mobile = z
  .string()
  .trim()
  .regex(/^[6-9][0-9]{9}$/, "Enter a 10-digit Indian mobile number");
export const action = z.object({ action: z.string() });
const items = z
  .array(z.object({ id, qty: number.min(1).max(100) }))
  .min(1)
  .max(50);
const foodReservation = z.object({
  kind: z.literal("food").optional(),
  key,
  items,
  tokens: z.array(number.min(1)).max(10),
  total: number,
  campaign: id,
});
const numberedReservation = z.object({
  key,
  total: number,
  tokens: z.array(number.min(1)).min(1).max(10),
  campaign: z.never().optional(),
});
export const reserve = z.union([
  foodReservation,
  numberedReservation.extend({
    kind: z.literal("tokens"),
    items: z.array(z.never()).max(0).optional(),
  }),
  numberedReservation.extend({ kind: z.literal("mixed"), items }),
]);
export const tokenSales = z
  .object({
    active: bool,
    start: number.min(1).max(999999),
    count: z
      .int()
      .min(1, "Enter the last number after the first.")
      .max(1000, "Use up to 1,000 numbers."),
    limit: number.min(1).max(10),
  })
  .refine(
    (s) => s.start + s.count - 1 <= 999999 && s.limit <= s.count,
    "Check the range and per-order limit.",
  );
export const release = z.object({ key });
const checkout = z.object({
  key,
  pickup: z.union([
    z.literal(""),
    z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  ]),
  instructions: text,
  method: z.enum(["cash", "upi", "online"]),
  reference: text,
  proof,
});
export const place = z.discriminatedUnion("walkIn", [
  checkout.extend({ walkIn: z.literal(false), name: field.max(70), mobile }),
  checkout.extend({
    walkIn: z.literal(true),
    name: text.max(70).transform((value) => value || "Walk-in"),
    mobile: z.union([mobile, z.literal("")]),
  }),
]);
export const track = z.object({
  id: z
    .string()
    .max(64)
    .transform(normalizeReference)
    .refine(Boolean, "Enter an order ID or payment reference."),
  key: key.optional(),
  mobile: mobile.optional(),
});
export const item = z.object({
  id: id.optional(),
  name: field.max(60),
  description: text,
  price: number.min(100),
  discount: number.max(90),
  category: z.enum(categories),
  curry: bool.optional(),
  stock: number.max(100000),
  enabled: bool,
  veg: bool,
  image,
  badge: text.max(24),
  addon: bool,
  position: number,
  previousStock: number.optional(),
});
export const itemId = z.object({ id, addon: bool });
export const config = z.object({
  logo: image,
  location: text,
  hours: text,
  contact: text,
  announcement: text,
  open: bool,
  offlineOpen: bool.default(true),
  maxQty: number.min(1).max(100),
  upiId: text,
  qr: image,
  cash: bool,
  upi: bool,
  online: bool,
  pickupRequired: bool,
});
export const campaign = z
  .object({
    active: bool,
    start: number.min(1).max(999999),
    count: z
      .int()
      .min(1, "Last token must be at least the first token.")
      .max(1000, "Use up to 1,000 numbers per campaign."),
    limit: number.min(1).max(10),
    minimum: number,
    prize: text,
    drawAt: z.int().nonnegative().max(8640000000000000),
    reset: bool,
  })
  .refine(
    (c) => c.start + c.count - 1 <= 999999,
    "Last token cannot exceed 999999.",
  );
export const expense = z.object({
  partnerId: z.union([z.uuid(), z.literal("")]).optional(),
  key: z.uuid().optional(),
  category: field.max(60),
  amount: number.min(1),
  note: text,
});
export const partner = z.object({
  name: field.max(70),
  amount: number,
  key: z.uuid(),
});
export const editPartner = z.object({
  id: z.uuid(),
  name: field.max(70),
});
export const partnerEntry = z.object({
  partnerId: z.uuid(),
  kind: z.enum(["investment", "reimbursement", "payout"]),
  amount: number.min(1),
  note: text,
  key: z.uuid(),
});
export const editPartnerEntry = z.object({
  id: z.uuid(),
  amount: number.min(1),
  note: text,
});
export const staff = z.object({
  email: z.email(),
  role: z.enum(["admin", "kitchen", "cashier"]),
  active: bool,
});
export const change = z.object({
  id,
  op: z.enum([
    "approve",
    "reject",
    "cancel",
    "refund",
    "start",
    "ready",
    "complete",
    "collect",
  ]),
  code: text.optional(),
});
export const getId = z.object({ id });
export const verify = z.object({
  id,
  razorpay_payment_id: id,
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/),
});
