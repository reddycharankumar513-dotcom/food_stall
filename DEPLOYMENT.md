# Deployment Guide (GitHub + Vercel + Razorpay)

## 1. Environment Variables Checklist (Server-Only Unless Prefixed `VITE_`)

Configure these in **Vercel -> Project Settings -> Environment Variables** (never commit secrets or `.env` files to GitHub):

- `RAZORPAY_KEY_ID` — Razorpay key ID (`rzp_test_...` for Preview/Staging, `rzp_live_...` for Production)
- `RAZORPAY_KEY_SECRET` — Razorpay key secret (server-only, never `VITE_*`)
- `RAZORPAY_WEBHOOK_SECRET` — Cryptographically random webhook secret matching Razorpay Dashboard Webhook configuration
- `PAYMENT_CURRENCY=INR`
- `PAYMENT_PROVIDER=razorpay`
- `APP_URL=https://food-hub-omega-gold.vercel.app/`
- Database & Auth variables (preserved untouched):
  - `LP_MODE` (`supabase` or `prisma`)
  - `SUPABASE_DB_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (or `LP_DATABASE_URL*` for Prisma)
  - `CRON_SECRET`

## 2. Vercel Serverless Architecture & Rewrites

To respect Vercel Hobby function limits while supporting clean REST URLs:
- `api/stall.ts` serves `/api/stall` and handles rewritten REST paths via `?__route=...`:
  - `/api/payments/create-order`
  - `/api/payments/verify`
  - `/api/payments/status/:orderId`
  - `/api/payments/history`
  - `/api/payments/receipt/:paymentId`
  - `/api/payments/refund`
  - `/api/admin/payments`
  - `/api/admin/revenue`
  - `/api/admin/settlements`
  - `/api/admin/payments/reconcile`
  - `/api/health`
- `api/payments-webhook.ts` handles `/api/payments/webhook` directly with `bodyParser: false` so exact raw JSON bytes are preserved for `X-Razorpay-Signature` HMAC-SHA256 verification.
- `vercel.json` sets security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Strict-Transport-Security`) and daily expiry cron (`/api/stall`).

## 3. Build, Test, and Deploy Steps

```sh
npm ci
npm run build
npm test
npm run test:browser
vercel --prod
```

## 4. Post-Deploy Verification

1. `GET https://food-hub-omega-gold.vercel.app/api/health` — confirms `database.ok === true` and `gateway` status.
2. `POST https://food-hub-omega-gold.vercel.app/api/payments/webhook` with an invalid signature — must return HTTP `401`.
3. `POST https://food-hub-omega-gold.vercel.app/api/stall` `{ "action": "catalog" }` — confirms live menu items (including unified Veg/Non-Veg product cards) load intact.
4. Confirm in Razorpay Dashboard that Webhook URL `https://food-hub-omega-gold.vercel.app/api/payments/webhook` is active and live API keys are enabled before turning **Online orders / Razorpay** on in Production.

## 5. Rollback Instructions

- Instant Vercel alias rollback: promote the previous known-good deployment (e.g. `vercel promote <previous-deployment-url>`).
- Instant online payment circuit-breaker without redeploy: sign in to `/admin -> Website settings`, disable **Razorpay (Online orders)** while keeping **Cash at stall** or **Offline orders** active.
