import type { Db } from "./store.js";

export const cleanEnv = (value?: string) =>
  value?.trim().replace(/^(['"])(.*)\1$/, "$2").trim() ?? "";

export const payuConfig = () => {
  const env = cleanEnv(process.env.PAYU_ENV).toLowerCase();
  return {
    clientId: cleanEnv(process.env.PAYU_CLIENT_ID),
    clientSecret: cleanEnv(process.env.PAYU_CLIENT_SECRET),
    merchantId: cleanEnv(process.env.PAYU_MERCHANT_ID),
    env: env === "uat" || env === "test" ? ("uat" as const) : ("prod" as const),
  };
};

export const gatewayEnabled = (_db?: Db) => {
  const { clientId, clientSecret, merchantId } = payuConfig();
  return !!clientId && !!clientSecret && !!merchantId;
};
