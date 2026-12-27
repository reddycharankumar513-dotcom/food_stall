# Security Report — Razorpay Payment System

## Verified Security Controls

| Control | Implementation | Location |
| --- | --- | --- |
| **Server-side pricing** | Order totals are computed strictly from persisted menu/reservation prices (`reserve()` + `order.total`), never trusted from client request bodies. | `server/orders.ts`, `server/razorpay.ts` |
| **Payment signature verification** | Verifies `HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)` using `crypto.timingSafeEqual`. | `server/razorpay.ts` (`signCheckoutPayload`, `timingSafeHexMatch`) |
| **Authoritative gateway fetch** | After signature pass, `verifyRazorpayPayment` fetches payment details via Razorpay API and validates `order_id`, `amount === order.total`, `currency === "INR"`, and `status === "captured"`. | `server/razorpay.ts` (`verifyRazorpayPayment`, `applyCapturedPayment`) |
| **Raw-body webhook verification** | `api/payments-webhook.ts` disables automatic body parsing (`bodyParser: false`) and checks `X-Razorpay-Signature` over raw request bytes via `timingSafeEqual`. | `api/payments-webhook.ts`, `server/razorpay.ts` |
| **Idempotency & duplicate guard** | `webhook_events/<eventId>` deduplicates webhook replays; `order_ids` & `updateOrder` ensure only one sequential `LPxxxx` ID is ever issued and stock is never double-deducted or double-confirmed. | `server/razorpay.ts`, `server/orders.ts` |
| **Secret isolation** | `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` are strictly server-only (never exposed via `VITE_*`, responses, receipts, or gitignored `.env*`). Only `RAZORPAY_KEY_ID` reaches Checkout. | `server/paymentConfig.ts`, `.gitignore` |
| **No sensitive card/UPI storage** | Card numbers, CVV, expiry, bank credentials, and UPI PINs are never collected, logged, or stored in database documents. | `server/razorpay.ts` |
| **Role-based access control** | Refunds (`/api/payments/refund`), settlement sync (`/api/admin/settlements`), financial reports (`/api/admin/revenue`, `/api/admin/payments`), and manual reconciliation require active `admin` staff authentication; `receipt` and `status` require browser key ownership (`keys/<id>`) or active staff auth. | `server/http.ts`, `server/razorpay.ts` |
| **Rate limiting & CORS** | Per-IP SHA-256 hashed rate throttling on `create-order`, `verify`, `refund`, `reconcile`, `webhook`, and `reserve`; strict same-host / `APP_URL` `Origin` validation (webhook exempted). | `server/http.ts` |
| **Database atomic locking** | PostgreSQL transactions acquire `pg_advisory_xact_lock(127935, 1)` to serialize inventory holds, payment confirmation, and counter increments. | `server/postgres.ts` |
| **Security headers** | `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Strict-Transport-Security` enforced on all responses. | `vercel.json` |
