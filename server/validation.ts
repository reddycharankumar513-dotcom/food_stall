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
export const reserve = z.object({
  key,
  items,
  total: number,
});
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
  productId: id.optional(),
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
export const verifyCollection = z.object({
  id,
  code: z.string().trim().regex(/^[0-9]{8}$/, "Enter the 8-digit collection code."),
});
export const getId = z.object({ id });
export const verify = z.object({
  id,
  key: text.optional(),
});
export const razorpayVerify = z.object({
  id: id.optional(),
  orderId: id.optional(),
  razorpay_order_id: field.max(80),
  razorpay_payment_id: field.max(80),
  razorpay_signature: z.string().trim().regex(/^[a-fA-F0-9]{64}$/),
  key: text.optional(),
});
export const razorpayRefund = z.object({
  orderId: id,
  amount: number.min(100).optional(),
  reason: text.optional(),
});
export const reconcile = z.object({
  orderId: id.optional(),
});
