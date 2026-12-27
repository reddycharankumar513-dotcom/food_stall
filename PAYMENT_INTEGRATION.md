# Razorpay Payment Gateway Integration

This project (**LIVE PAROTTA · Food Hub**) integrates the official `razorpay` Node.js SDK alongside Razorpay Standard Checkout (`https://checkout.razorpay.com/v1/checkout.js`) for online customer and walk-in counter payments, while preserving **Cash at stall**, **UPI QR**, unified Veg/Non-Veg menu cards, kitchen tickets, inventory holds, and partner revenue shares.

## Architecture

- **Frontend (`src/checkout.tsx`, `index.html`)**:
  - Creates a server-reserved checkout hold (`POST /api/stall` `reserve` -> `place`) so prices and stock are locked server-side.
  - Calls `POST /api/payments/create-order` (or `counterGateway` for counter orders) to obtain an authoritative `razorpayOrderId`, server-calculated `amount` (paise), and `keyId`.
  - Launches Razorpay Standard Checkout supporting **UPI, RuPay credit on UPI, Credit/Debit Cards, Netbanking, Wallets, and EMI** (according to merchant activation).
  - Sends `(razorpay_order_id, razorpay_payment_id, razorpay_signature)` to `POST /api/payments/verify` for HMAC-SHA256 verification and live Razorpay `payments.fetch()` confirmation before issuing sequential `LPxxxx` order numbers.
  - Supports **Retry**, **`Check payment status`** (`GET /api/payments/status/:orderId`), **Print receipt**, and **Download receipt**.
- **Backend (`server/razorpay.ts`, `server/paymentConfig.ts`, `server/http.ts`)**:
  - `server/paymentConfig.ts`: Validates `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `PAYMENT_CURRENCY=INR`, `PAYMENT_PROVIDER=razorpay`, and `APP_URL`. Automatically classifies `test` (`rzp_test_`) vs `live` (`rzp_live_`) mode.
  - **API Endpoints**:
    - `POST /api/payments/create-order` — Idempotent Razorpay order creation with server-calculated INR amount.
    - `POST /api/payments/verify` — Constant-time HMAC-SHA256 signature verification (`razorpay_order_id|razorpay_payment_id`) + live `payments.fetch()` check (amount, currency, `captured` status) + atomic DB confirmation.
    - `POST /api/payments/webhook` (`api/payments-webhook.ts`, raw body parser disabled) — Verifies `X-Razorpay-Signature` over raw JSON bytes, deduplicates by `webhook_events/<eventId>`, and handles:
      - `payment.authorized`
      - `payment.captured`
      - `payment.failed`
      - `order.paid`
      - `refund.created`
      - `refund.processed`
      - `refund.failed`
      - `settlement.processed`
    - `GET /api/payments/status/:orderId` — Customer key or staff status check with pending payment reconciliation.
    - `GET /api/payments/history` — Scoped by browser checkout key, mobile, or staff auth.
    - `GET /api/payments/receipt/:paymentId` — Structured receipt lookup.
    - `POST /api/payments/refund` — Admin-only refund initiation via Razorpay Refunds API (`rzp.payments.refund`) + stock/order update.
    - `GET /api/admin/payments` — Admin transaction, refund, and payment audit logs.
    - `GET /api/admin/revenue` — Verified financial summary (excludes `isTest` / Test Mode transactions from real revenue and reports `testTransactions` / `testRevenue` separately).
    - `GET /api/admin/payment-diagnostics` — Admin-only diagnostic probe returning `authStatus`, `mode`, `httpStatus`, `errorCode`, `source`, `step`, `reason`, and webhook readiness without revealing secrets.
    - `GET /api/admin/settlements?sync=1` — Settlement history and optional Razorpay settlement sync.
    - `POST /api/admin/payments/reconcile` — Admin-only manual reconciliation + settlement sync.
    - `GET /api/health` — Reports PostgreSQL/store connectivity and Razorpay gateway configuration/API reachability.

## Business Policy Pages (Razorpay Compliance)

Accessible on the storefront and footer:
- `/privacy` — Privacy Policy
- `/terms` — Terms & Conditions
- `/refunds` — Cancellation & Refund Policy
- `/shipping` — Pickup & Delivery Policy
- `/contact` — Contact Us

## Database Collections (`live_paroto.documents` / Document Store)

| Prefix | Purpose |
| --- | --- |
| `orders/<id>` | Customer & walk-in orders enriched with `razorpayOrderId`, `razorpayPaymentId`, `paymentMethod`, `fee`, `tax`, `settlementId`, `refundId` |
| `payments/<orderId>` | Verified payment records including net amount, fee/tax, method, and settlement status |
| `transactions/<txId>` | Ledger entries (`order_created`, `authorized`, `captured`, `failed`, `refund`) |
| `refunds/<refundId>` | Full refund records linked to internal order ID & Razorpay payment ID |
| `settlements/<settlementId>` | Razorpay settlements with UTR, gross amount, fees, tax, status |
| `webhook_events/<eventId>` | Idempotency log preventing duplicate webhook processing |
| `payment_audit_logs/<id>` | Financial audit trail (never stores card numbers, CVV, UPI PINs, or secrets) |

## Razorpay Webhook Setup Instructions

1. Open **Razorpay Dashboard -> Settings -> Webhooks -> + Add New Webhook**.
2. Set **Webhook URL** to:
   `https://food-hub-omega-gold.vercel.app/api/payments/webhook`
3. Set **Secret** to the exact `RAZORPAY_WEBHOOK_SECRET` configured in Vercel Production Environment Variables.
4. Enable events:
   - `payment.authorized`
   - `payment.captured`
   - `payment.failed`
   - `order.paid`
   - `refund.created`
   - `refund.processed`
   - `refund.failed`
   - `settlement.processed`
5. Ensure your live merchant keys (`RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET`) are active in Razorpay Dashboard (API Keys settings / KYC). If `/api/health` reports `Access Denied`, activate or regenerate live API keys in Razorpay Dashboard and update Vercel env vars cleanly.
