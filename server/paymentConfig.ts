import type { Db } from "./store.js";

export const cleanEnv = (value?: string) =>
  value?.trim().replace(/^(['"])(.*)\1$/, "$2").trim() ?? "";

export type RazorpayMode = "test" | "live" | "unconfigured";

export const razorpayConfig = () => {
  const requestedMode = cleanEnv(process.env.RAZORPAY_MODE).toLowerCase();
  const baseKeyId = cleanEnv(process.env.RAZORPAY_KEY_ID);
  const baseKeySecret = cleanEnv(process.env.RAZORPAY_KEY_SECRET);
  const baseWebhook = cleanEnv(process.env.RAZORPAY_WEBHOOK_SECRET);

  const testKeyId = cleanEnv(process.env.RAZORPAY_TEST_KEY_ID);
  const testKeySecret = cleanEnv(process.env.RAZORPAY_TEST_KEY_SECRET);
  const testWebhook = cleanEnv(process.env.RAZORPAY_TEST_WEBHOOK_SECRET);

  const liveKeyId = cleanEnv(process.env.RAZORPAY_LIVE_KEY_ID);
  const liveKeySecret = cleanEnv(process.env.RAZORPAY_LIVE_KEY_SECRET);
  const liveWebhook = cleanEnv(process.env.RAZORPAY_LIVE_WEBHOOK_SECRET);

  let keyId = baseKeyId;
  let keySecret = baseKeySecret;
  let webhookSecret = baseWebhook;

  if (requestedMode === "test") {
    keyId = testKeyId || (baseKeyId.startsWith("rzp_test_") ? baseKeyId : "");
    keySecret = testKeySecret || (keyId === baseKeyId ? baseKeySecret : "");
    webhookSecret = testWebhook || (keyId === baseKeyId ? baseWebhook : "");
  } else if (requestedMode === "live") {
    keyId = liveKeyId || (baseKeyId.startsWith("rzp_live_") ? baseKeyId : "");
    keySecret = liveKeySecret || (keyId === baseKeyId ? baseKeySecret : "");
    webhookSecret = liveWebhook || (keyId === baseKeyId ? baseWebhook : "");
  } else if (!keyId && testKeyId && process.env.VERCEL_ENV !== "production") {
    keyId = testKeyId;
    keySecret = testKeySecret;
    webhookSecret = testWebhook;
  } else if (!keyId && liveKeyId && process.env.VERCEL_ENV === "production") {
    keyId = liveKeyId;
    keySecret = liveKeySecret;
    webhookSecret = liveWebhook;
  }

  const currency = (cleanEnv(process.env.PAYMENT_CURRENCY) || "INR").toUpperCase();
  const provider = (cleanEnv(process.env.PAYMENT_PROVIDER) || "razorpay").toLowerCase();
  const appUrl = cleanEnv(process.env.APP_URL) || "https://food-hub-omega-gold.vercel.app/";

  const detectedMode: RazorpayMode = keyId.startsWith("rzp_live_")
    ? "live"
    : keyId.startsWith("rzp_test_")
      ? "test"
      : "unconfigured";

  const modeMismatch =
    (requestedMode === "live" && detectedMode === "test") ||
    (requestedMode === "test" && detectedMode === "live");

  const distinctKeys = !!keyId && !!keySecret && keyId !== keySecret;
  const keyFormatValid =
    !modeMismatch &&
    detectedMode !== "unconfigured" &&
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
    requestedMode: requestedMode || "auto",
    mode: detectedMode,
    modeMismatch,
    distinctKeys,
    keyFormatValid,
    webhookConfigured: webhookSecret.length >= 12,
    testConfigured:
      /^rzp_test_[A-Za-z0-9]+$/.test(testKeyId || (baseKeyId.startsWith("rzp_test_") ? baseKeyId : "")) &&
      (testKeySecret || baseKeySecret).length >= 10,
    liveConfigured:
      /^rzp_live_[A-Za-z0-9]+$/.test(liveKeyId || (baseKeyId.startsWith("rzp_live_") ? baseKeyId : "")) &&
      (liveKeySecret || baseKeySecret).length >= 10,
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
  if (cfg.modeMismatch) {
    throw new Error(
      `RAZORPAY_MODE (${cfg.requestedMode}) does not match configured key prefix.`,
    );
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
