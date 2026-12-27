import type { Db } from "./store.js";

export const cleanEnv = (value?: string) =>
  value?.trim().replace(/^(['"])(.*)\1$/, "$2").trim() ?? "";

export type RazorpayMode = "test" | "live" | "unconfigured";

export const razorpayConfig = () => {
  const keyId = cleanEnv(process.env.RAZORPAY_KEY_ID);
  const keySecret = cleanEnv(process.env.RAZORPAY_KEY_SECRET);
  const webhookSecret = cleanEnv(process.env.RAZORPAY_WEBHOOK_SECRET);
  const currency = (cleanEnv(process.env.PAYMENT_CURRENCY) || "INR").toUpperCase();
  const provider = (cleanEnv(process.env.PAYMENT_PROVIDER) || "razorpay").toLowerCase();
  const appUrl = cleanEnv(process.env.APP_URL) || "https://food-hub-omega-gold.vercel.app/";
  const mode: RazorpayMode = keyId.startsWith("rzp_live_")
    ? "live"
    : keyId.startsWith("rzp_test_")
      ? "test"
      : "unconfigured";
  const distinctKeys = !!keyId && !!keySecret && keyId !== keySecret;
  const keyFormatValid =
    mode !== "unconfigured" &&
    /^rzp_(?:test|live)_[A-Za-z0-9]+$/.test(keyId) &&
    keySecret.length >= 10 &&
    distinctKeys;

  return {
    keyId,
    keySecret,
    webhookSecret,
    currency,
    provider,
    appUrl,
    mode,
    distinctKeys,
    keyFormatValid,
    webhookConfigured: webhookSecret.length >= 12,
  };
};

export const assertRazorpayEnv = () => {
  const cfg = razorpayConfig();
  const missing: string[] = [];
  if (!cfg.keyId) missing.push("RAZORPAY_KEY_ID");
  if (!cfg.keySecret) missing.push("RAZORPAY_KEY_SECRET");
  if (cfg.provider !== "razorpay") {
    throw new Error(`Unsupported PAYMENT_PROVIDER (${cfg.provider}); expected razorpay.`);
  }
  if (cfg.currency !== "INR") {
    throw new Error(`Unsupported PAYMENT_CURRENCY (${cfg.currency}); expected INR.`);
  }
  if (missing.length > 0) {
    throw new Error(`Missing required Razorpay environment variable(s): ${missing.join(", ")}`);
  }
  if (cfg.keyId === cfg.keySecret) {
    throw new Error("RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be different values.");
  }
  if (!cfg.keyFormatValid) {
    throw new Error(
      "RAZORPAY_KEY_ID must match rzp_test_* or rzp_live_* and RAZORPAY_KEY_SECRET must be valid.",
    );
  }
  return cfg;
};

export const gatewayEnabled = (_db?: Db) => {
  const cfg = razorpayConfig();
  return cfg.provider === "razorpay" && cfg.keyFormatValid;
};
