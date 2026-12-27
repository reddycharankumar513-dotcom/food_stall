import { useState, useRef, useEffect } from "react";
import { Camera, Printer, RefreshCw, ScanLine, Volume2, VolumeX } from "lucide-react";
import { Cart, Receipt, payRazorpay } from "./checkout";
import { Counter, PaymentStatus } from "./Counter";
import { api, csv, useTask } from "./client";
import { Field, Modal, Notice, Qty } from "./ui";
import {
  methods,
  receiptNumber,
  normalizeReference,
  hasVegPair,
  itemLabel,
  money,
  stages,
  unit,
  when,
  type Basket,
  type Order,
} from "./model";
import type { PanelProps } from "./Staff";

export function exportOrders(rows: Order[]) {
  csv("orders", [
    [
      "Order ID",
      "Payment reference",
      "Date (IST)",
      "Name",
      "Mobile",
      "Items",
      "Total INR",
      "Method",
      "Payment",
      "Status",
      "Reference",
    ],
    ...rows.map((o) => [
      o.orderId ?? (/^LP/.test(o.id) ? o.id : ""),
      o.id,
      new Date(o.created).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
      o.name,
      o.mobile,
      o.lines.map((l) => l.qty + " x " + l.name).join(", "),
      o.total / 100,
      o.method,
      o.payment,
      o.stage,
      o.reference,
    ]),
  ]);
}
function play(ctx: AudioContext) {
  const tone = ctx.createOscillator(),
    gain = ctx.createGain();
  tone.frequency.value = 880;
  gain.gain.setValueAtTime(0.15, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.65);
  tone.connect(gain).connect(ctx.destination);
  tone.start();
  tone.stop(ctx.currentTime + 0.7);
}
export default function Operations({ data, page, refresh }: PanelProps) {
  const kitchen = page === "Kitchen";
  const live = page === "Live orders";
  const offline = page === "Offline orders";
  const payments = page === "Payments";
  const [method, setMethod] = useState("");
  const [search, set] = useState("");
  const [filter, choose] = useState("");
  const [liveTab, setLiveTab] = useState<
    "Active" | "Pending" | "Kitchen" | "Ready" | "Done" | "All"
  >("Active");
  const [cart, count] = useState<Basket>({});
  const [modal, open] = useState("");
  const [selected, pick] = useState("");
  const [code, enter] = useState("");
  const [proof, show] = useState("");
  const [now, tick] = useState(Date.now);
  const [sound, toggle] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const seen = useRef(new Set<string>());
  const { run, busy, error, fail } = useTask();
  const walkIns = data.orders.filter((o) => o.walkIn);
  const counterData = data;
  const changeQty = (id: string, n: number) =>
    count((current) => ({ ...current, [id]: n }));
  const active = data.orders.filter((o) =>
    ["Confirmed", "Preparing", "Ready for pickup"].includes(o.stage),
  );
  useEffect(() => {
    if (!kitchen) return;
    const timer = setInterval(() => tick(Date.now()), 10000);
    return () => {
      clearInterval(timer);
      void audio.current?.close();
    };
  }, [kitchen]);
  useEffect(() => {
    if (!kitchen) return;
    const current = new Set(active.map((o) => o.id));
    if (sound && audio.current && active.some((o) => !seen.current.has(o.id)))
      play(audio.current);
    seen.current = current;
  }, [kitchen, sound, active]);
  const query = search.trim().toLowerCase();
  const reference = normalizeReference(query);
  const liveTabs = {
    Active: (o: Order) =>
      ["Pending payment", "Confirmed", "Preparing", "Ready for pickup"].includes(
        o.stage,
      ),
    Pending: (o: Order) => o.stage === "Pending payment",
    Kitchen: (o: Order) =>
      o.stage === "Confirmed" || o.stage === "Preparing",
    Ready: (o: Order) => o.stage === "Ready for pickup",
    Done: (o: Order) =>
      o.stage === "Completed" || o.stage === "Cancelled",
    All: () => true,
  } as const;
  const orders = (
    kitchen ? [...active].reverse() : offline ? walkIns : data.orders
  ).filter(
    (o) =>
      (!method || method === o.method) &&
      (reference === receiptNumber(o) ||
        reference === o.id ||
        (
          o.id +
          " " +
          receiptNumber(o) +
          " " +
          (o.mobile || "") +
          " " +
          (o.name || "") +
          " " +
          (o.reference || "")
        )
          .toLowerCase()
          .includes(query)) &&
      (live ? liveTabs[liveTab](o) : !filter || o.stage === filter || o.payment === filter),
  );
  const selectedOrder = data.orders.find((o) => o.id === selected);
  useEffect(() => {
    if (!cameraOpen || modal !== "collect" || !selectedOrder) return;
    let active = true;
    let stream: MediaStream | undefined;
    let frame = 0;
    const expectedNum = receiptNumber(selectedOrder);
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw Error("Camera access is unavailable in this browser.");
        }
        const [{ default: read }, media] = await Promise.all([
          import("jsqr"),
          navigator.mediaDevices.getUserMedia({
            video: { facingMode: "environment" },
          }),
        ]);
        if (!active) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = media;
        if (videoRef.current) {
          videoRef.current.srcObject = media;
          await videoRef.current.play();
        }
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        const scanFrame = () => {
          if (!active || !videoRef.current || !ctx) return;
          const v = videoRef.current;
          if (v.readyState >= 2 && v.videoWidth > 0) {
            canvas.width = v.videoWidth;
            canvas.height = v.videoHeight;
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const raw = read(img.data, img.width, img.height)?.data;
            if (raw) {
              const parts = raw.split(":");
              if (parts[0] === expectedNum && /^[0-9]{8}$/.test(parts[1] || "")) {
                enter(parts[1]);
                setCameraOpen(false);
                return;
              }
            }
          }
          frame = requestAnimationFrame(scanFrame);
        };
        frame = requestAnimationFrame(scanFrame);
      } catch (err) {
        fail(
          err instanceof Error
            ? err.message
            : "Unable to access device camera. Upload a QR photo or type the 8-digit code.",
        );
        setCameraOpen(false);
      }
    })();
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [cameraOpen, modal, selectedOrder, fail]);
  const close = () => {
    if (!busy) {
      setCameraOpen(false);
      open("");
      fail("");
      enter("");
    }
  };
  const change = (id: string, op: string) =>
    void run(async () => {
      if (["reject", "cancel", "refund", "approve"].includes(op)) {
        const order = data.orders.find((o) => o.id === id);
        const prompt =
          op === "approve"
            ? "Confirm you verified the transfer in the merchant account or received cash for "
            : op === "refund"
              ? order?.method === "online" && order.razorpayPaymentId
                ? "Issue an automatic Razorpay refund and cancel stock for "
                : "Confirm you returned the full payment for "
              : "Cancel this order and release its stock for ";
        if (!window.confirm(prompt + (order ? receiptNumber(order) : id) + "?"))
          return;
      }
      if (op === "reconcile") {
        await api("reconcile", { orderId: id });
      } else {
        await api("change", {
          id,
          op,
          code: code.trim(),
        });
      }
      const showPaid =
        (op === "approve" || op === "reconcile") &&
        (modal === "receipt" || offline || payments);
      if (showPaid) pick(id);
      open(showPaid ? "receipt" : "");
      enter("");
      await refresh();
    });
  const collectOnline = (id: string) =>
    void run(async () => {
      pick(id);
      open("");
      try {
        await payRazorpay({ id });
      } finally {
        await refresh();
        open("receipt");
      }
    });
  const regenerateCode = (id: string) =>
    void run(async () => {
      const order = data.orders.find((o) => o.id === id);
      if (
        !window.confirm(
          "Generate a new 8-digit collection code and invalidate the previous code for " +
            (order ? receiptNumber(order) : id) +
            "?",
        )
      ) {
        return;
      }
      await api("regenerateCollection", { id });
      await refresh();
    });
  const controls = (o: Order) => (
    <div className="actions">
      {o.stage === "Pending payment" && (
        <>
          {o.method === "online" ? (
            <>
              {o.walkIn && data.razorpayConfigured && (
                <button
                  className="razorpay"
                  onClick={() => collectOnline(o.id)}
                >
                  Pay {money(o.total)} with Razorpay
                </button>
              )}
              {(!o.walkIn || o.gateway) && (
                <button onClick={() => change(o.id, "reconcile")}>
                  Reconcile Razorpay
                </button>
              )}
            </>
          ) : (
            <button onClick={() => change(o.id, "approve")}>
              {o.method === "cash"
                ? "Accept cash & confirm"
                : "Verify & confirm"}
            </button>
          )}
          <button
            className="danger"
            onClick={() =>
              change(o.id, o.method === "upi" ? "reject" : "cancel")
            }
          >
            {o.method === "upi" ? "Reject payment" : "Cancel"}
          </button>
        </>
      )}
      {o.stage === "Confirmed" && (
        <button onClick={() => change(o.id, "start")}>Start preparation</button>
      )}
      {o.stage === "Preparing" && (
        <button onClick={() => change(o.id, "ready")}>Mark ready</button>
      )}
      {o.stage === "Ready for pickup" && (
        <button
          onClick={() => {
            pick(o.id);
            open("collect");
          }}
        >
          Complete order
        </button>
      )}
      {!kitchen &&
        (data.me.role === "admin" || data.me.role === "cashier") &&
        o.payment === "Paid" &&
        o.stage !== "Completed" &&
        o.stage !== "Cancelled" && (
          <button
            type="button"
            className="secondary"
            onClick={() => regenerateCode(o.id)}
          >
            <RefreshCw size={15} /> Regenerate code
          </button>
        )}
      {!kitchen && data.me.role === "admin" && o.payment === "Paid" && (
        <button className="danger" onClick={() => change(o.id, "refund")}>
          Record refund
        </button>
      )}
    </div>
  );
  async function scan(file?: File) {
    if (!file) return;
    void run(async () => {
      const [{ default: read }, photo] = await Promise.all([
        import("jsqr"),
        createImageBitmap(file),
      ]);
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1400 / Math.max(photo.width, photo.height));
      canvas.width = photo.width * scale;
      canvas.height = photo.height * scale;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
      photo.close();
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const value = read(image.data, image.width, image.height)?.data.split(
        ":",
      );
      if (
        !value ||
        !selectedOrder ||
        value[0] !== receiptNumber(selectedOrder) ||
        !value[1]
      )
        throw Error("Scan this order’s collection QR or enter the code.");
      enter(value[1]);
    });
  }
  return (
    <div className="stack">
      {offline && (
        <Counter
          data={data}
          orders={walkIns}
          cart={cart}
          change={changeQty}
          review={() => open("cart")}
          clear={() => count({})}
        />
      )}
      {payments && (
        <PaymentStatus
          data={data}
          busy={busy}
          enable={() =>
            void run(async () => {
              if (
                !window.confirm(
                  "Enable Razorpay for online orders?",
                )
              )
                return;
              await api("enableRazorpay");
              await refresh();
            })
          }
        />
      )}
      {live && (
        <div className="categories" role="tablist" aria-label="Live order views">
          {(Object.keys(liveTabs) as (keyof typeof liveTabs)[]).map((tab) => (
            <button
              key={tab}
              type="button"
              aria-pressed={liveTab === tab}
              onClick={() => setLiveTab(tab)}
            >
              {tab} ({data.orders.filter(liveTabs[tab]).length})
            </button>
          ))}
        </div>
      )}
      <div className="toolbar">
        <input
          className="control"
          placeholder={
            kitchen ? "Search order ID" : "Order ID, name, phone or reference"
          }
          value={search}
          onChange={(e) => set(e.target.value)}
        />
        {!live && (
          <select
            aria-label="Filter orders"
            className="control"
            value={filter}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">All statuses</option>
            {(payments
              ? ["Pending", "Under verification", "Paid", "Failed", "Refunded"]
              : kitchen
                ? stages.slice(1, 4)
                : stages
            ).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        )}
        {(payments || offline) && (
          <select
            aria-label="Payment method"
            className="control"
            value={method}
            onChange={(e) => setMethod(e.target.value)}
          >
            <option value="">All methods</option>
            {Object.entries(methods).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        )}
        {kitchen ? (
          <button
            className="secondary"
            onClick={() => {
              if (!sound) {
                audio.current ??= new AudioContext();
                void audio.current.resume();
                play(audio.current);
              }
              toggle(!sound);
            }}
          >
            {sound ? <Volume2 /> : <VolumeX />}Sound {sound ? "on" : "off"}
          </button>
        ) : (
          <button className="secondary" onClick={() => exportOrders(orders)}>
            Export CSV
          </button>
        )}
      </div>
      {!modal && <Notice error={error} />}
      {!orders.length && (
        <div className="panel empty">
          <h3>
            {kitchen
              ? "No orders in the kitchen"
              : offline && !walkIns.length
                ? "No counter orders yet"
                : "No matching orders"}
          </h3>
          <p>
            {offline
              ? "Only orders placed by staff appear here."
              : "New orders appear here automatically."}
          </p>
        </div>
      )}
      <div className="order-grid">
        {orders.map((o) => (
          <article key={o.id} className="panel stack">
            <div className="row">
              <h3>{receiptNumber(o)}</h3>
              <span className="status">{o.stage}</span>
            </div>
            <p>
              {kitchen ? (
                Math.max(0, Math.floor((now - o.created) / 60000)) +
                " min elapsed"
              ) : (
                <>
                  {when(o.created)}
                  {o.name && (
                    <>
                      {" · "}
                      <strong>{o.name}</strong>
                    </>
                  )}
                  {o.mobile && (
                    <>
                      {" · "}
                      <strong>{o.mobile}</strong>
                    </>
                  )}
                  {o.walkIn && o.name !== "Walk-in" && " · Walk-in"}
                </>
              )}
            </p>
            <b>Pickup · {o.pickup || "As soon as ready"}</b>
            <div>
              {o.lines.map((l) => (
                <p key={l.id} className="order-line">
                  {l.qty} × {l.name}
                </p>
              ))}
            </div>
            {o.instructions && <p className="hint">{o.instructions}</p>}
            {!kitchen && (
              <>
                <div className="row">
                  <b>
                    {money(o.total)} · {methods[o.method]}{" "}
                    {(o.isTest || o.mode === "test") && "[TEST]"}
                  </b>
                  <strong>
                    {o.payment === "Paid" && o.paidAt
                      ? `Paid · ${when(o.paidAt)} IST`
                      : o.payment}
                  </strong>
                </div>
                {o.reference && (
                  <p>
                    <strong>Ref. {o.reference}</strong>
                  </p>
                )}
                {o.stage === "Completed" && o.completedAt && (
                  <small className="block">
                    Collected · {when(o.completedAt)} IST
                    {o.completedByEmail
                      ? ` · Verified by ${o.completedByEmail}`
                      : o.completedBy
                        ? ` · Staff ${o.completedBy}`
                        : ""}
                  </small>
                )}
                <div className="flex items-center gap-4">
                  {o.proof && (
                    <button
                      className="link"
                      onClick={() =>
                        void run(async () => {
                          show(
                            (
                              await api<{ image: string }>("proof", {
                                id: o.id,
                              })
                            ).image,
                          );
                          open("proof");
                        })
                      }
                    >
                      View screenshot
                    </button>
                  )}
                  <button
                    className="link"
                    onClick={() => {
                      pick(o.id);
                      open("receipt");
                    }}
                  >
                    <Printer size={16} />
                    Receipt
                  </button>
                </div>
              </>
            )}
            <fieldset disabled={busy}>{controls(o)}</fieldset>
          </article>
        ))}
      </div>
      {modal === "collect" && selectedOrder && (
        <Modal title={"Collect " + receiptNumber(selectedOrder)} close={close}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              change(selected, "collect");
            }}
          >
            <div className="toolbar">
              <button
                type="button"
                className="secondary"
                onClick={() => setCameraOpen((v) => !v)}
              >
                <Camera size={16} />
                {cameraOpen ? "Stop camera" : "Use device camera"}
              </button>
              <label className="secondary relative">
                <ScanLine />
                Scan collection QR
                <input
                  className="absolute inset-0 opacity-0"
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => void scan(e.target.files?.[0])}
                />
              </label>
            </div>
            {cameraOpen && (
              <div className="stack soft">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  style={{ width: "100%", borderRadius: 12, maxHeight: 260, background: "#000" }}
                />
                <small>
                  Point the camera at the customer’s collection QR code for{" "}
                  {receiptNumber(selectedOrder)}.
                </small>
              </div>
            )}
            <Field label="8-digit collection code">
              <input
                required
                inputMode="numeric"
                value={code}
                onChange={(e) => enter(e.target.value)}
                pattern="[0-9]{8}"
                placeholder="8 digits"
              />
            </Field>
            <Notice error={error} />
            <button disabled={busy} className="primary">
              Verify & complete
            </button>
          </form>
        </Modal>
      )}
      {modal === "proof" && (
        <Modal title="Payment screenshot" close={close}>
          <p className="warning">
            Check your merchant statement before approving.
          </p>
          <img className="w-full" alt="UPI proof" src={proof} />
        </Modal>
      )}
      {modal === "receipt" && selectedOrder && (
        <Modal title="Order receipt" close={close}>
          {selectedOrder.stage === "Pending payment" &&
            selectedOrder.walkIn && (
              <fieldset disabled={busy} className="no-print mb-4">
                {controls(selectedOrder)}
              </fieldset>
            )}
          <Notice error={error} />
          <Receipt order={selectedOrder} config={data.config} />
        </Modal>
      )}
      {modal === "new" && (
        <Modal title="Walk-in order" close={close}>
          <div className="stack">
            {data.items
              .filter((i) => !i.addon && i.enabled && i.stock)
              .map((i) => {
                const label = itemLabel(i, hasVegPair(data.items, i));
                return (
                  <div className="row" key={i.id}>
                    {label} · {money(unit(i))}
                    <Qty
                      name={label}
                      max={i.stock}
                      count={cart[i.id] || 0}
                      change={(n) => count({ ...cart, [i.id]: n })}
                    />
                  </div>
                );
              })}
            <button
              disabled={!Object.values(cart).some(Boolean)}
              className="primary"
              onClick={() => open("cart")}
            >
              Review cart
            </button>
          </div>
        </Modal>
      )}
      {modal === "cart" && (
        <Cart
          walkIn
          data={counterData}
          refresh={refresh}
          cart={cart}
          change={changeQty}
          close={() => open(offline ? "" : "new")}
          complete={(r) => {
            count({});
            pick(r.id);
            open("receipt");
          }}
        />
      )}
    </div>
  );
}
