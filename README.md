# LIVE PAROTTA

**Explore different types of Parotta.**

A pickup ordering site for a single stall. Customers order as guests. The kitchen sees confirmed food tickets, quantities, notes and pickup times. Staff verify payments and collection. Lucky Dip Tokens cost ₹50 each. They can be bought alone or paid for with food in a single checkout.

| Route | Audience | What it does |
| --- | --- | --- |
| `/` | Customers | Browse, save dishes, pre-order, submit payment details, track and print a receipt |
| [`/tokens`](http://127.0.0.1:5173/tokens) | Customers | Choose Lucky Dip Tokens and review the shared cart |
| `/admin` | Administrators and cashiers | Process orders, run the stall, manage stock and review finances |
| `/kitchen` | Kitchen and authorized staff | Prepare and release paid orders |
| `/api/stall` | Application | Validated Node API, public menu images and authenticated maintenance |

## Menu

| Dish | Veg Curry | Non-Veg Curry |
| --- | ---: | ---: |
| Bun Parotta | ₹69 | ₹79 |
| Killi Parotta | ₹199 | ₹199 |
| Kuthu Parotta | ₹149 | ₹149 |
| Nool Parotta | ₹129 | ₹129 |
| Gopi Parotta | ₹89 | — |
| Formal Parotta | ₹89 | — |

Use **Food items** to edit each combination and its stock separately. Matching curry options share one menu card when the name, category, description, photo and badge match. Keep **Serve with curry** checked and select **Vegetarian** for the veg option only. Extra Parotta remains a ₹20 cart add-on.

## Run the local demo

Use Node 24 and npm. From the project root run

```sh
npm ci
npm run dev
```

Open [the menu](http://127.0.0.1:5173/), [staff dashboard](http://127.0.0.1:5173/admin) and [kitchen](http://127.0.0.1:5173/kitchen). The server listens on loopback. The demo uses local administrator access and sample stock counts. It cannot process real payments. Demo UPI codes contain a warning. Use a unique test reference such as DEMO100001.

The demo persists in the ignored file `.local/demo.json`. For a clean session, stop the server and rename that file or set `LP_EPHEMERAL=1` before launching. The API deployed to Vercel has no demo fallback. Never expose the development server to a public network.

## Connect a real stall

### Prisma Postgres on Vercel

Production uses a fresh Prisma Postgres database. Connect the [Prisma Postgres integration](https://www.prisma.io/docs/guides/postgres/vercel) to **Production** with the prefix `LP`. Vercel supplies the server-only connection variables automatically. The API prefers `LP_DATABASE_URL_POOLED` and also accepts `LP_DATABASE_URL`. Keep these out of the client and source control. For local development use `LP_MODE=prisma` with a separate development database.

The first API request creates the private stall table and seeds the four dishes and Extra Parotta. Stock starts at zero and ordering stays paused. Prior orders, payment records, staff roles and counters are not imported. A missing Prisma link cannot reactivate the old database. An intentional rollback to Supabase requires setting `LP_MODE=supabase` and redeploying. Keep orders paused during any switch. The databases have independent histories and order numbers.

**Owner login.** For a fresh Prisma stall without an external sign-in provider, configure `LP_ADMIN_SETUP` as a sensitive, production-only JSON object. Use the intended administrator's lowercase email in `email`, the lowercase SHA-256 hex digest of a cryptographically random one-time code in `digest`, and its expiry in Unix milliseconds in `expires`. Keep the code outside the repository and provide it privately to the owner. The email is a login identifier. No mail is sent. The owner visits `/admin`, enters the code and sets a password of at least 15 characters. This works only while no account or staff role exists. The setup variable can be removed after activation. The password is stored as a salted scrypt hash. Sign out to revoke the browser session.

**External staff login alternative.** Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and the first confirmed administrator's UUID in `LP_ADMIN_UID`, then redeploy. External auth replaces the owner login screen. The administrator must sign in at `/admin` to initialize the first role on an empty stall. Remove `LP_ADMIN_UID` after setup. Other confirmed staff must sign in once before an administrator can assign their role by email. Verified identities alone grant no access.

Set inventory and payment options before enabling **Accept orders**.

#### Expenses and partner shares

Add partners under **Share management** and record opening and later investments. Under **Expenses**, choose the stall or the partner who paid. Net profit equals confirmed sales less refunds and expenses. Current total investments determine how all-time profit and expenses are divided. Any remaining paise go to the largest fractional shares. New investments recalculate those shares while previous payouts remain recorded.

Record reimbursements and profit payouts only after paying the partner separately. The ledger does not send funds. Reimbursements settle out-of-pocket costs and do not deduct expenses again. Export partner balances, activity and expenses from the admin dashboard.

### Supabase database alternative

Set `LP_MODE=supabase` to select this backend explicitly in production.

1. In the existing Supabase project, use **Connect → Transaction pooler** to copy the [PostgreSQL connection string](https://supabase.com/docs/guides/database/connecting-to-postgres) on port 6543. Replace the password placeholder with the URL-encoded database password. In Vercel, set the server-only Production variable `SUPABASE_DB_URL`. The Supabase integration's `POSTGRES_URL` also works when `SUPABASE_URL` is set. Use a separate database for previews.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` to the same project's URL and publishable key. Vercel integration variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (or legacy `SUPABASE_ANON_KEY`) also work. Never expose the database URL, a service-role key or a secret key to the browser.
3. In **Authentication → Users**, create or select the confirmed email/password user who will administer the stall. Copy that user's UUID to the server-only `SUPABASE_ADMIN_UID` in Vercel. Redeploy and visit the homepage. Only the first administrator is provisioned this way. Once verified, remove the variable and manage staff from the dashboard.
4. In the Supabase SQL editor, run `select path from live_paroto.documents where path = 'settings/store';` to verify the connection. Sign in at `/admin`, enter stock and payment settings, then enable orders when ready. Create and confirm additional users in Supabase Auth before assigning roles in Staff.

The API creates its private `live_paroto.documents` table with row-level security and seeds the four dishes once, with zero stock and orders paused. It needs permission to create the schema and read staff identities in `auth.users`. It does not import local demo orders. Only the Node API reads and writes the table. PostgreSQL transactions serialize reservations and order updates. Staff tokens are verified through [Supabase Auth](https://supabase.com/docs/reference/javascript/auth-getuser).

For local development, copy `.env.example` to `.env.local`, use `LP_MODE=supabase` with a development database, then run `npm run dev`. To run the PostgreSQL integration test, set `LP_TEST_DATABASE_URL` to a fresh, disposable database named `lp_integration` on `127.0.0.1`. Never use a real project for that test.

### Firebase alternative

1. Create a dedicated Firebase project. Enable Firestore in Native mode and Email/Password in Firebase Authentication. Register a web app. Create the first administrator in Authentication and note the UID. Use separate Firebase projects for previews and production.
2. Deploy the included rules and indexes using `firebase deploy --only firestore:rules,firestore:indexes --project YOUR_PROJECT_ID` with an authenticated Firebase CLI. The app's Admin SDK identity needs the project permissions to read Firebase Auth users and read/write stall data. Keep its service account private.
3. Copy `.env.example` to ignored `.env.local` for local use. Set the public Firebase Web SDK values and server secrets below. Use the same project for both SDKs. Put the single-line service account JSON inside single quotes in the local env file. In Vercel's environment editor enter the JSON value without outer quotes.
4. Set `ADMIN_UID` locally and run `npm run bootstrap` once. This initializes a closed stall with the four parottas, Extra Parotta, categories and an authorized administrator. Stock starts at zero. It refuses to overwrite an existing stall. Remove the bootstrap UID afterward. Never run the demo seed against a live project.
5. Restart `npm run dev`. Sign in at `/admin`. Enter the available stock for each curry option and Extra Parotta, then review photos and prices. Each combo is a separately stocked sellable item. Add paid extras in Add-ons. Set location, contact information, timings, pickup requirements, methods and the order limit in Website settings. Check the merchant QR and turn on ordering. Displayed opening hours are informational. The Accept orders switch controls availability.
6. Create staff accounts in Firebase Authentication before assigning their emails under Staff. Cashiers handle orders, verification and walk-ins. Kitchen users receive a restricted ticket view. Administrators alone manage staff, expenses, menus, draws and refunds. Deactivate a staff record to remove access. Protect the Firebase console and rotate compromised credentials immediately.

| Variable | Purpose |
| --- | --- |
| `LP_MODE=firebase` | Select Firestore for the local Node server |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID` | Public Web SDK configuration included at build time |
| `FIREBASE_SERVICE_ACCOUNT` | Server-only Firebase Admin service account JSON |
| `ADMIN_UID` | Local one-time bootstrap |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Optional matching gateway keys. Only the publishable ID reaches checkout |
| `CRON_SECRET` | Random server-only bearer secret for Vercel cleanup. Use at least 32 random bytes |

Do not put private credentials in `VITE_*`, source files, screenshots or issue reports. Do not set emulator variables in production.

## Deploy from GitHub to Vercel

Set `NODE_OPTIONS` to `--experimental-require-module` for Production and Preview in the [Vercel project environment](https://vercel.com/docs/functions/runtimes/node-js/advanced-node-configuration). This lets the Firebase Admin authentication dependency load its ES module. Redeploy after updating the setting.

Until a database is configured, Vercel serves only the four built-in dishes with ordering paused. It accepts no reservations, payments, orders or staff requests in this state. A configured database failure never switches to the built-in menu. Configure one backend per environment. Supabase takes precedence when a Supabase database connection string is present.

Use a private GitHub repository and push the committed project including the lockfile and `.github/workflows/checks.yml`. Import it in Vercel with this directory as the project root, the Vite preset and Node 24. Set production and preview environment variables separately. Add the intended domains to Firebase Auth authorized domains. Redeploy after changing public configuration.

`npm run build` checks TypeScript and builds `dist/`. The Node function in `api/stall.ts` must also be deployed. `vercel.json` supplies staff rewrites, response headers and the daily housekeeping schedule. Locally, `npm run preview` serves a production build alongside the local API. Set `PORT` to change the default port, 5173.

On the final domain, print the menu QR from Website settings and scan it on a phone. Scan the **customer collection QR** under Complete order or enter its eight-digit code. The collection QR is specific to the receipt. The menu QR opens the storefront. Confirm cashier access, guest tracking, device audio, UPI verification and the full collection flow in a staging project before going live.

## Operations and accounting

- **Offline orders** is the admin and cashier screen for in-person sales. It needs a network connection to reserve shared stock and issue the next receipt. Pausing public ordering leaves the counter available. Staff can omit customer details and print the receipt with its collection code after payment. A customer needs a mobile number on the order to look it up on a different device.
- Use **Payments** to filter by payment method, confirm cash received or check a Razorpay payment. After the server keys are configured and deployed, an administrator can select **Enable Razorpay** here for both website and counter checkout. For a walk-in, choose Razorpay during checkout and use **Pay with Razorpay** on the receipt or payment card. Check any uncertain payment with the provider before taking payment again.
- The server recalculates prices and discounts in integer paise. A transaction reserves stock and optional numbers for ten minutes. Going back from checkout releases that hold. Order submission is idempotent per checkout key.
- A pending checkout has a payment reference such as `PAY-0001`. Once the cashier confirms cash or UPI, or the gateway verifies a captured payment, the receipt shows a unique order ID such as `LP-0001` and the pickup QR. IDs follow payment confirmation order. The original reference keeps working. Customers can use **Track Order** with either number and their original mobile number. Recent receipt keys and cart selections remain on that browser. Use a private session on shared devices.
- The database keeps the checkout reference in `orders.id` and indexes the paid `orders.orderId` in `order_ids` in the same transaction as payment confirmation. Existing LP receipts keep their numbers. Preserve both counters in `settings` and the ID index when backing up the stall.
- A pending cash order expires after 30 minutes and releases reserved food and token numbers together. Submitted UPI and online token orders keep their numbers reserved until staff confirm or reject payment. Staff must resolve abandoned electronic orders after checking the merchant ledger. Expired holds are reclaimed on active reads and before reservations. The scheduled endpoint also runs during idle periods.
- Manual UPI requires a unique transaction reference. A screenshot is optional and private. Compare the actual incoming amount and reference in the merchant account before approving. A screenshot never settles an order. Record cash only after receiving it.
- Razorpay is optional. Set the two server keys, configure capture at the provider, and enable the method. Start with test keys in staging. Checkout verifies the returned signature and fetches the matching captured INR payment server-side. If the buyer closes the page, staff can use **Check Razorpay** to reconcile the provider order. Check the provider before cancelling an unresolved order. There is no automatic refund initiation. Return the full amount through the original payment channel first, then use **Record refund** once.
- Paid orders move from Confirmed to Preparing to Ready for pickup. Collection checks the code and order state in one transaction. Only unprepared cancellations or refunds return stock. The kitchen sound button needs a tap to enable browser audio.
- Use **+** and **−** in the cart to add the next available token or remove one. **Checkout** charges the combined total for food, extras and tokens. Orders have one payment, receipt and pickup code. The **Lucky Dip Tokens** page lets you choose specific numbers from 1303 through 1400. Each costs ₹50, with a limit of 10 per token order. Cashiers can use the walk-in cart or **Sell Lucky Dip Tokens** in Live orders. After payment, token-only orders go directly to counter pickup. A combined order sends just the food and extras to the kitchen. The token register counts only the token portion of each payment. Staff can scan the collection QR once. Refunds before pickup return numbers for resale. Collected numbers remain used.
- Administrators can pause sales, edit the range and limit, or export the register in **Lucky Dip Tokens**. The server keeps these purchases in `numbered_tokens` with configuration in `settings/token_sales`. They never enter a prize draw. Legacy free promotions have separate records and are disabled on fresh installations.
- Finance uses Asia/Kolkata time. Gross verified revenue includes payments on their verification dates. Net revenue subtracts refunds on their recording dates. Net profit also subtracts recorded expenses. Average order value divides gross by verified orders. Pending amounts never enter collected revenue. Promotional participation is counted separately from food and paid add-ons.

## Data and access

Database writes are server-only. The Supabase client refreshes authorized API data every five seconds. With Firestore, browser listeners receive opaque change signals and the application also refreshes periodically. The local demo uses short polling. The backend checks the configured provider's staff sessions and active roles, rejects unexpected origins and rate-limits guest checkout and manual lookups.

Domain collections are `users`, `menu_items`, `categories`, `addons`, `orders`, `order_items`, `order_events`, `payments`, `refunds`, `lucky_dip_tokens`, `lucky_dip_campaigns`, `lucky_dip_winners`, `inventory`, `expenses`, `settings` and `audit_logs`. Other collections store holds, receipt keys, transaction references, public photos, private proofs, rate limits and change signals. Empty collections appear on first write. A missing token document within the current range means the number is available.

Size and test the service for your actual event. The admin board reads the stall's order history, expenses and logs for live client-side reports. Archive closed events under an appropriate retention policy before reusing a large database. Monitor Firestore reads, function payloads and latency. Define who can see receipts and when to remove old customer details, screenshots and redundant photos. Keep production data out of development.

## Verification

```sh
npm run build
npm test
npm run test:browser
npm audit
```

The Chrome tests start an isolated in-memory API with the built frontend at port 5187. Use a demo build without Firebase environment variables and install Google Chrome locally. The Firestore test skips when there is no emulator. To include it, run the following with a Firebase CLI and a supported Java runtime.

```sh
firebase emulators:exec --only firestore --project demo-live-paroto "npm test"
```

The integration suite clears only the named local demo database. It refuses external emulator hosts and live service credentials. The browser suite verifies food-only, token-only and combined checkouts, staff and kitchen synchronization, photo uploads, pricing, inventory, expenses and report totals. Live merchant transfers, real account provisioning and Vercel deployment require the operator's configured services.

The [food assets](public/food) were generated with the built-in image generation tool. [Photography prompts](docs/photography.md) are included. The typefaces ship locally through Fontsource. Rollup uses its WebAssembly distribution for compatibility with Windows application control.

### Implementation references

- [Firestore transaction semantics](https://firebase.google.com/docs/firestore/manage-data/transactions)
- [Firebase Admin ID token verification](https://firebase.google.com/docs/auth/admin/verify-id-tokens)
- [Razorpay Standard Checkout integration](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/)
- [Razorpay payment lookup](https://razorpay.com/docs/api/payments/fetch-with-id/)
