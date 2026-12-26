import type { Db } from "./store.js";

export const cleanEnv = (value?: string) =>
  value?.trim().replace(/^(['"])(.*)\1$/, "$2").trim() ?? "";

export const razorpayKeys = () => ({
  keyId: cleanEnv(process.env.RAZORPAY_KEY_ID),
  keySecret: cleanEnv(process.env.RAZORPAY_KEY_SECRET),
});

export const gatewayEnabled = (_db?: Db) => {
  const { keyId, keySecret } = razorpayKeys();
  return !!keyId && !!keySecret;
};
