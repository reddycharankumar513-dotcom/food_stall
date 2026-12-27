import { Brand, StallFooter, StallName } from "./ui";

export type PolicyPath =
  | "/privacy"
  | "/terms"
  | "/refunds"
  | "/shipping"
  | "/contact";

const CONTACTS = "8500282097, 6300192136, 9515319643";
const ADDRESS = "Stall No. 16, LIVE PAROTTA (Oru Parotta · Kerala Specials)";

export const policyPaths: readonly PolicyPath[] = [
  "/privacy",
  "/terms",
  "/refunds",
  "/shipping",
  "/contact",
];

export function isPolicyPath(path: string): path is PolicyPath {
  const clean = path.replace(/\/+$/, "") || "/";
  return (policyPaths as readonly string[]).includes(clean);
}

export default function Policies({ path }: { path: string }) {
  const clean = (path.replace(/\/+$/, "") || "/privacy") as PolicyPath;
  const titles: Record<PolicyPath, string> = {
    "/privacy": "Privacy Policy",
    "/terms": "Terms & Conditions",
    "/refunds": "Cancellation & Refund Policy",
    "/shipping": "Pickup & Delivery Policy",
    "/contact": "Contact Us",
  };
  const title = titles[clean] || "Privacy Policy";

  return (
    <>
      <header className="topbar">
        <a href="/">
          <Brand />
        </a>
        <div className="top-actions">
          <a className="secondary" href="/">
            Back to Menu
          </a>
        </div>
      </header>
      <main className="wrap stack" style={{ maxWidth: 820, paddingBlock: 32 }}>
        <div className="stack">
          <StallName />
          <h1>{title}</h1>
          <small>
            Effective Date: December 27, 2026 · Merchant: LIVE PAROTTA / Oru
            Parotta (Kerala Specials) · {ADDRESS}
          </small>
        </div>

        <section className="panel stack" style={{ padding: 24, lineHeight: 1.65 }}>
          {clean === "/privacy" && (
            <>
              <p>
                <strong>LIVE PAROTTA (Oru Parotta · Kerala Specials)</strong>{" "}
                values your privacy. When you place a food pre-order or counter
                order, we collect only the minimum details needed to prepare and
                hand over your order: your <strong>name</strong>,{" "}
                <strong>10-digit mobile number</strong>, optional pickup time,
                and kitchen notes.
              </p>
              <h3>Payments & Card Security</h3>
              <p>
                Online payments are processed through{" "}
                <strong>Razorpay Software Private Limited</strong> using
                encrypted HTTPS connections. LIVE PAROTTA never collects, reads,
                logs, or stores card numbers, CVV codes, banking passwords, or
                UPI PINs.
              </p>
              <h3>How We Use Information</h3>
              <p>
                Your contact information is used strictly for order confirmation,
                pickup verification, receipt lookup, and customer support. We do
                not sell or rent customer details to third parties.
              </p>
              <h3>Contact Privacy Support</h3>
              <p>
                For privacy or data inquiries, call us at{" "}
                <strong>{CONTACTS}</strong> or visit{" "}
                <strong>Stall No. 16</strong>.
              </p>
            </>
          )}

          {clean === "/terms" && (
            <>
              <p>
                By placing an order on <strong>LIVE PAROTTA</strong> (
                https://food-hub-omega-gold.vercel.app/), you agree to the
                following terms:
              </p>
              <ul>
                <li>
                  All menu prices are listed in{" "}
                  <strong>Indian Rupees (INR ₹)</strong>.
                </li>
                <li>
                  Orders are prepared fresh at <strong>Stall No. 16</strong>{" "}
                  after payment confirmation (via online payment or counter Cash
                  / UPI approval).
                </li>
                <li>
                  Unpaid <strong>Cash at stall</strong> pre-orders remain
                  reserved for up to <strong>30 minutes</strong>, after which
                  unpaid holds automatically expire.
                </li>
                <li>
                  Show your confirmed <strong>Order ID (LP series)</strong> or
                  collection QR code at the stall counter to collect your food.
                </li>
                <li>
                  Menu availability depends on live stall inventory and stock
                  counts per Veg / Non-Veg variant.
                </li>
              </ul>
            </>
          )}

          {clean === "/refunds" && (
            <>
              <h3>Order Cancellation</h3>
              <p>
                Unpaid pending orders may be cancelled anytime before payment.
                Once an order enters kitchen preparation (stage:{" "}
                <em>Preparing</em> or <em>Ready for pickup</em>), fresh food
                orders cannot be cancelled except in cases of item unavailability
                or stall closure.
              </p>
              <h3>Refund Processing</h3>
              <p>
                Approved refunds for verified online payments are initiated back
                to the original payment source through <strong>Razorpay</strong>{" "}
                (typically credited within <strong>5–7 business days</strong>{" "}
                depending on your bank or UPI provider). Counter cash orders are
                refunded directly at Stall No. 16 upon verification.
              </p>
              <p>
                If an amount is debited while an order still shows{" "}
                <em>Pending</em>, use <strong>Track Order → Check payment status</strong>{" "}
                or contact us at <strong>{CONTACTS}</strong> with your Order
                Reference / Razorpay Payment ID.
              </p>
            </>
          )}

          {clean === "/shipping" && (
            <>
              <h3>Self-Pickup at Food Stall</h3>
              <p>
                <strong>LIVE PAROTTA</strong> is an in-person fresh food stall
                service operating at <strong>Stall No. 16</strong>. We do not
                ship physical goods via courier or postal carriers.
              </p>
              <h3>Collection Process</h3>
              <ul>
                <li>
                  All orders are fulfilled via{" "}
                  <strong>direct counter pickup</strong> at{" "}
                  <strong>Stall No. 16</strong>.
                </li>
                <li>
                  Orders move sequentially through{" "}
                  <em>Confirmed → Preparing → Ready for pickup → Completed</em>.
                </li>
                <li>
                  Present your <strong>Order ID (LPxxxx)</strong> and QR
                  collection code at the counter when your status is{" "}
                  <strong>Ready for pickup</strong>.
                </li>
              </ul>
            </>
          )}

          {clean === "/contact" && (
            <>
              <h3>Merchant Details</h3>
              <p>
                <strong>Brand Name:</strong> LIVE PAROTTA · Oru Parotta (Kerala
                Specials)
                <br />
                <strong>Pickup Location:</strong> Stall No. 16
                <br />
                <strong>Phone Numbers:</strong> {CONTACTS}
                <br />
                <strong>Website:</strong> https://food-hub-omega-gold.vercel.app/
              </p>
              <h3>Customer & Order Support</h3>
              <p>
                Please keep your <strong>Order ID (e.g. LP0001)</strong> or{" "}
                <strong>Payment Reference</strong> handy when calling about
                active orders, cancellations, or refund status.
              </p>
            </>
          )}
        </section>

        <nav className="toolbar" aria-label="Business policy pages">
          <a className="secondary" href="/privacy">
            Privacy Policy
          </a>
          <a className="secondary" href="/terms">
            Terms &amp; Conditions
          </a>
          <a className="secondary" href="/refunds">
            Cancellation &amp; Refunds
          </a>
          <a className="secondary" href="/shipping">
            Pickup Policy
          </a>
          <a className="secondary" href="/contact">
            Contact Us
          </a>
        </nav>
      </main>
      <StallFooter
        config={{ location: "Stall No. 16", contact: CONTACTS }}
      >
        <a href="/">Menu</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
        <a href="/refunds">Refunds</a>
        <a href="/shipping">Pickup</a>
        <a href="/contact">Contact</a>
      </StallFooter>
    </>
  );
}
