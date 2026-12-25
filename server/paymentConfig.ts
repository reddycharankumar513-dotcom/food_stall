import type { Db } from "./store.js";

export const gatewayEnabled = (db: Db) =>
  !db.demo &&
  !!process.env.RAZORPAY_KEY_ID?.trim() &&
  !!process.env.RAZORPAY_KEY_SECRET?.trim();
