import type { Db } from "./store.js";

export const gatewayEnabled = (_db?: Db) =>
  !!process.env.RAZORPAY_KEY_ID?.trim() &&
  !!process.env.RAZORPAY_KEY_SECRET?.trim();
