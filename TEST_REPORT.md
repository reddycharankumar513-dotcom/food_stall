# Test Report — Food Hub (LIVE PAROTTA) Razorpay Payment System

## 1. Automated Unit, API & Security Tests (`npm test`)

Command:
```sh
npm test
```

Result: **PASSED** (`28 passed`, `0 failed`, `2 skipped` requiring external Firebase/Postgres local emulators).

Scenarios verified in Razorpay Test Mode (`rzp_test_...` + mock `RazorpayTransport`, zero real-money transactions):
- **Successful payment flow:** Server-computed INR paise order creation (`/api/payments/create-order`) -> HMAC-SHA256 Checkout signature verification -> Razorpay `payments.fetch` validation -> atomic sequential `LPxxxx` issuance (`LP0001`), receipt lookup (`/api/payments/receipt/:id`), status lookup (`/api/payments/status/:id`), and payment history (`/api/payments/history`).
- **Invalid payment signature:** Tampered `razorpay_signature` rejected with `400` and logged to `payment_audit_logs`.
- **Incorrect amount & currency:** Mismatched `amount` or non-`INR` currency rejected with `409` before marking paid.
- **Un-captured payment:** Payment in `authorized`/`failed` state rejected with `409`.
- **Duplicate order / idempotent verification:** Repeated calls to `/api/payments/create-order` reuse the same `razorpayOrderId`, and repeated verification returns the existing `LP0001` without issuing duplicate IDs or double-deducting inventory.
- **Webhook signature & duplicate protection (`/api/payments/webhook`):** Rejects invalid `X-Razorpay-Signature` with `401`, processes `payment.captured`, `payment.failed` (restoring inventory cleanly), and `settlement.processed`, and deduplicates replayed event IDs via `webhook_events/<id>`.
- **Unauthorized refund & admin endpoints:** Rejects unauthenticated or non-admin callers with `403`.
- **Admin refund & settlement reconciliation:** Authorized admin refund updates `orders/*`, `refunds/*`, `transactions/*`, and releases inventory; `/api/admin/payments/reconcile` and `/api/admin/settlements?sync=1` synchronize settlements and confirmed revenue metrics.
- **Database failure resilience:** Missing database in Vercel mode serves closed catalog cleanly, rejects mutations with `503`, and reports `{ ok: false, database: { ok: false } }` (`503`) on `GET /api/health`.
- **Channel & menu integrity:** Online vs. offline channel guards, unified Veg-before-Non-Veg product grouping, inventory reservation atomicity, and partner ledger ratios all remain intact.

## 2. Production Build & Type Check (`npm run build`)

Command:
```sh
npx tsc --noEmit && npm run build
```

Result: **PASSED** (`0` TypeScript errors; Vite production bundle built cleanly).

## 3. End-to-End Browser Tests (`npm run test:browser`)

Command:
```sh
npm run test:browser
```

Result: **PASSED** (Chromium headless Playwright against Vite production preview):
- Offline Cash & UPI QR checkout + mobile viewport overflow checks (`360px` / `375px` / `390px`)
- Online Razorpay checkout including failed/cancelled attempt -> error display -> retry -> verified `LP0001` receipt -> kitchen preparation -> QR scan collection
- Owner setup, password change, session revocation, enabling Razorpay in Payments dashboard
- Staff menu CRUD, share management, partner expenses/reimbursements/payouts, and Financial Reports

## 4. Live Razorpay Key Connectivity Check (Read-Only)

Read-only check executed against Razorpay API using `orders.all({ count: 1 })` (zero charges):
- Result: HTTP `400`, `BAD_REQUEST_ERROR: Access Denied` for live key `rzp_live_UGXVEbqot8QIZx`.
- Action required by merchant: Confirm live API keys & KYC / Dashboard activation for `rzp_live_UGXVEbqot8QIZx` in Razorpay Dashboard (or generate a fresh live key pair) and configure the Webhook URL (`https://food-hub-omega-gold.vercel.app/api/payments/webhook`) with `RAZORPAY_WEBHOOK_SECRET`.
