import { useState } from "react";
import { motion } from "framer-motion";
import {
  ArrowDown,
  MapPin,
  Clock3,
  Heart,
  Search,
  UtensilsCrossed,
  ShoppingBag,
  ReceiptText,
  Ticket,
  Expand,
  ZoomIn,
  ZoomOut,
  LayoutGrid,
  Layers,
  CookingPot,
  Soup,
  Flame,
  Phone,
  ShoppingBasket,
  Tag,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import {
  money,
  foodSubtotal,
  curryLabel,
  itemLabel,
  tokenTitle,
  tokenPrice,
  unit,
  type Item,
  type Catalog,
  type Basket,
} from "./model";
import { api, useLive, useSaved } from "./client";
import { Brand, Modal, Qty, Switch, Notice, StallName } from "./ui";
import { Cart, Track, type Recent } from "./checkout";
import { TokenShop } from "./Tokens";

const icons: Record<string, typeof LayoutGrid> = {
  "All Items": LayoutGrid,
  Parottas: Layers,
  Combos: UtensilsCrossed,
  Sides: Soup,
  Saved: Heart,
};
function TicketPoster() {
  return (
    <img
      className="ticket-poster"
      src="/colours-lucky-dip.png?v=gold-2027"
      width={1672}
      height={941}
      alt="Aditya University Colours 2027, 7–9 January. Gold Ticket ₹50. Prizes shown are a Royal Enfield motorcycle, an electric scooter and an electric bicycle."
    />
  );
}
function TicketViewer({ close }: { close: () => void }) {
  const [zoomed, setZoomed] = useState(false);
  return (
    <Modal wide title="Gold Ticket poster" close={close}>
      <div className="ticket-viewer" data-zoomed={zoomed}>
        <TicketPoster />
      </div>
      <button className="link mt-2" onClick={() => setZoomed(!zoomed)}>
        {zoomed ? <ZoomOut size={17} /> : <ZoomIn size={17} />}
        {zoomed ? "Fit to screen" : "Zoom in"}
      </button>
    </Modal>
  );
}
export function FoodLabel({ item }: { item: Item }) {
  return (
    <span
      title={item.veg ? "Vegetarian" : "Non-vegetarian"}
      className={"food-label " + (item.veg ? "veg" : "")}
      role="img"
      aria-label={item.veg ? "Vegetarian" : "Non-vegetarian"}
    />
  );
}
function Hero({
  config: s,
  go,
}: {
  config: Catalog["config"];
  go: () => void;
}) {
  return (
    <section className="hero">
      <motion.img
        initial={{ scale: 1.045 }}
        animate={{ scale: 1 }}
        transition={{ duration: 1, ease: "easeOut" }}
        fetchPriority="high"
        className="hero-bg"
        alt="Layered Malabar parotta with a bowl of curry on a banana leaf"
        src="/food/hero.webp"
      />
      <motion.div
        className="hero-body"
        initial={{ y: 8, opacity: 0.4 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.45 }}
      >
        <div className="hero-tag">
          <Flame size={17} strokeWidth={2.4} fill="currentColor" /> Explore
          different types of Parotta
        </div>
        <StallName hero />
        <button onClick={go} className="dark">
          {s.open ? "Order Now" : "View menu"} <ArrowDown size={18} />
        </button>
      </motion.div>
      <svg
        className="flourish"
        aria-hidden="true"
        viewBox="0 0 120 86"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 61Q43 84 59 54C79 15 39 11 42 37S87 60 109 12M90 19L112 8L114 31" />
      </svg>
      <div className="stamp" aria-hidden="true">
        <svg viewBox="0 0 112 112">
          <defs>
            <path id="top" d="M16 57A40 40 0 0 1 96 57" />
            <path id="bottom" d="M9 55A47 47 0 0 0 103 55" />
          </defs>
          <circle
            cx="56"
            cy="56"
            r="54"
            fill="#fff4d5"
            stroke="#42200d"
            strokeWidth="2"
          />
          <circle cx="56" cy="56" r="35" stroke="#42200d" fill="none" />
          <text>
            <textPath href="#top" startOffset="50%" textAnchor="middle">
              HANDMADE
            </textPath>
          </text>
          <text>
            <textPath href="#bottom" startOffset="50%" textAnchor="middle">
              WITH LOVE
            </textPath>
          </text>
          <text x="9" y="60">
            ✦
          </text>
          <text x="92" y="60">
            ✦
          </text>
        </svg>
        <img src="/mark.svg" alt="" />
      </div>
      {!s.open && <strong className="closed">Orders paused</strong>}
    </section>
  );
}
// Keep each curry orderable by its own ID while sharing a dish photo and title.
function groupDishes(items: Item[]) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = item.curry
      ? JSON.stringify([
          item.category,
          item.name,
          item.image,
          item.description,
          item.badge,
        ])
      : item.id;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}
export default function Store() {
  const tokenPage = /^\/tokens\/?$/.test(location.pathname);
  const { data, error, refresh } = useLive<Catalog>("store", () =>
    api("catalog"),
  );
  const [cart, setCart] = useSaved<Basket>("lp.cart", {});
  const selection = useSaved<number[]>("lp.tokens", []);
  const [saved, setSaved] = useSaved<string[]>("lp.saved", []);
  const [history, setHistory] = useSaved<Recent[]>(
    import.meta.env.VITE_STALL_NAMESPACE + ".receipts",
    [],
  );
  const [receipt, setReceipt] = useState<Recent>();
  const [category, select] = useState("All Items");
  const [search, find] = useState("");
  const [veg, toggle] = useState(false);
  const [modal, open] = useState("");
  if (!data)
    return (
      <main className="loading">
        <Brand />
        <Notice error={error} />
        {error ? (
          <button className="primary" onClick={refresh}>
            Try again
          </button>
        ) : (
          <p>Loading the menu…</p>
        )}
      </main>
    );
  const s = data.config;
  const query = search
    .trim()
    .toLowerCase()
    .replace(/\b(?:nv|non[- ]?veg)\b/g, "non-veg");
  const vegQuery = /\bveg\b/.test(query.replaceAll("non-veg", ""));
  const list = groupDishes(data.items.filter((i) => !i.addon))
    .map((items) => ({
      item: items[0],
      choices: items.filter(
        (i) =>
          (!(veg || vegQuery) || i.veg) &&
          (itemLabel(i) + " " + i.description).toLowerCase().includes(query),
      ),
    }))
    .filter(
      ({ item, choices }) =>
        choices.length > 0 &&
        (category === "All Items" ||
          category === item.category ||
          (category === "Saved" && saved.includes(item.id))),
    );
  const count = data.items.reduce((sum, i) => sum + (cart[i.id] || 0), 0);
  const tokenCount = selection[0].length;
  const foodTotal = foodSubtotal(data.items, cart);
  const total = foodTotal + tokenPrice * tokenCount;
  const cartCount = count + tokenCount;
  const change = (id: string, n: number) =>
    setCart((prev) => ({ ...prev, [id]: n }));
  function menu() {
    if (tokenPage) {
      location.assign("/");
      return;
    }
    document.getElementById("menu")?.scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }
  function track(row?: Recent) {
    setReceipt(row);
    if (row) {
      const savedRow: Recent = {
        id: row.id,
        key: row.key,
        ...(row.orderId && { orderId: row.orderId }),
      };
      setHistory((prev) =>
        [savedRow, ...prev.filter((p) => p.id !== savedRow.id)].slice(0, 8),
      );
    }
    open("track");
  }
  const close = () => open("");
  return (
    <>
      <header className="topbar">
        <div className="wrap flex items-center justify-between">
          <Brand logo={s.logo} />
          <nav>
            <button className={tokenPage ? "" : "current"} onClick={menu}>
              <UtensilsCrossed />
              Menu
            </button>
            <button
              className={tokenPage ? "current" : ""}
              onClick={() => {
                if (!tokenPage) location.assign("/tokens");
                else document.querySelector(".token-heading")?.scrollIntoView();
              }}
            >
              <Ticket />
              {tokenTitle}
            </button>
            <button onClick={() => track()}>
              <ReceiptText />
              Track Order
            </button>
            <button onClick={() => open("stall")}>
              <MapPin />
              Stall Info
            </button>
          </nav>
          <button className="primary cart-toggle" onClick={() => open("cart")}>
            <ShoppingBag size={19} />
            Cart <span key={cartCount}>{cartCount}</span>
          </button>
        </div>
      </header>
      <main className="wrap">
        <Notice error={error} />
        {s.announcement && <div className="announcement">{s.announcement}</div>}
        {tokenPage ? (
          <TokenShop
            data={data}
            selection={selection}
            foodTotal={foodTotal}
            review={() => open("cart")}
          />
        ) : (
          <>
            <Hero config={s} go={menu} />
            <button
              className="ticket-preview"
              onClick={() => open("ticket")}
              aria-label="View Colours 2027 Gold Ticket poster"
              aria-haspopup="dialog"
            >
              <TicketPoster />
              <span className="ticket-caption">
                <span>Aditya University · Colours 2027</span>
                <strong>Gold Ticket</strong>
                <span>7–9 January 2027</span>
              </span>
              <span className="secondary">
                <Expand size={16} /> View poster
              </span>
            </button>
            {data.campaign.published && (
              <p className="announcement">
                Lucky Dip winner · #{data.campaign.winner} ·{" "}
                {data.campaign.prize}
              </p>
            )}
            <section id="menu">
              <div className="menu-head">
                <h2>
                  Our Menu
                  <svg
                    viewBox="0 0 34 32"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M4 14L8 4M14 19L26 9M19 28L31 26" />
                  </svg>
                </h2>
                <div className="tools">
                  <label className="search">
                    <Search size={19} />
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => find(e.target.value)}
                      placeholder="Search menu..."
                      aria-label="Search menu"
                    />
                  </label>
                  <Switch label="Veg only" value={veg} onChange={toggle} />
                </div>
              </div>
              <div className="categories">
                {["All Items", ...data.categories, "Saved"].map((name) => {
                  const Icon = icons[name] || CookingPot;
                  return (
                    <button
                      key={name}
                      aria-pressed={name === category}
                      onClick={() => select(name)}
                    >
                      <Icon
                        size={17}
                        fill={
                          name === "Saved" && saved.length
                            ? "currentColor"
                            : "none"
                        }
                      />
                      {name}
                    </button>
                  );
                })}
              </div>
              <div className="food-grid">
                {list.map(({ item, choices }, index) => {
                  const liked = saved.includes(item.id);
                  return (
                    <article key={item.id} className="card">
                      <div className="photo">
                        <img
                          src={item.image || "/mark.svg"}
                          loading={index < 4 ? "eager" : "lazy"}
                          alt={item.name}
                        />
                        {item.badge && (
                          <span
                            className={
                              "badge " +
                              (item.category === "Combos" ? "combo" : "")
                            }
                          >
                            {item.category === "Combos" ? (
                              <Tag size={14} />
                            ) : (
                              <Flame size={14} fill="currentColor" />
                            )}
                            {item.badge}
                          </span>
                        )}
                        <button
                          className="save"
                          aria-pressed={liked}
                          aria-label={(liked ? "Unsave " : "Save ") + item.name}
                          onClick={() =>
                            setSaved(
                              liked
                                ? saved.filter((id) => id !== item.id)
                                : [...saved, item.id],
                            )
                          }
                        >
                          <Heart
                            size={18}
                            fill={liked ? "currentColor" : "none"}
                          />
                        </button>
                      </div>
                      <div className="card-body">
                        <h3>
                          {!item.curry && <FoodLabel item={item} />}
                          {item.name}
                        </h3>
                        <p>{item.description}</p>
                        {choices.map((choice) => {
                          const qty = cart[choice.id] || 0;
                          return (
                            <div
                              className={choice.curry ? "curry-choice" : "row"}
                              key={choice.id}
                            >
                              {choice.curry && (
                                <span className="curry-name">
                                  <FoodLabel item={choice} />
                                  {curryLabel(choice)}
                                </span>
                              )}
                              <div>
                                <b className="price">{money(unit(choice))}</b>{" "}
                                {choice.discount > 0 && (
                                  <del>{money(choice.price)}</del>
                                )}
                              </div>
                              {choice.stock && s.open ? (
                                <Qty
                                  count={qty}
                                  max={Math.min(
                                    choice.stock,
                                    qty + s.maxQty - count,
                                  )}
                                  name={itemLabel(choice)}
                                  change={(n) => change(choice.id, n)}
                                />
                              ) : (
                                <span className="muted">
                                  {s.open ? "Sold out" : "Paused"}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </article>
                  );
                })}
              </div>
              {!list.length && (
                <div className="empty">
                  <ShoppingBasket />
                  <h3>
                    {category === "Saved" && !saved.length
                      ? "Save dishes with the heart icon"
                      : "No matching dishes"}
                  </h3>
                  <button
                    className="link"
                    onClick={() => {
                      find("");
                      toggle(false);
                      select("All Items");
                    }}
                  >
                    Show all items
                  </button>
                </div>
              )}
            </section>
          </>
        )}
      </main>
      <footer className="wrap">
        <Brand logo={s.logo} />
        <div className="flex gap-5">
          <a href="/admin">Staff sign in</a>
          <a href="/kitchen">Kitchen</a>
        </div>
        {data.demo && <small>Local demo</small>}
      </footer>
      {!tokenPage && cartCount > 0 && (
        <button className="floating-cart dark" onClick={() => open("cart")}>
          <ShoppingBag size={18} />
          {cartCount} {cartCount === 1 ? "item" : "items"} · {money(total)}
          <span>View cart →</span>
        </button>
      )}
      {modal === "ticket" && <TicketViewer close={close} />}
      {modal === "cart" && (
        <Cart
          data={data}
          selection={selection}
          refresh={refresh}
          cart={cart}
          change={change}
          close={close}
          complete={(row) => {
            setCart({});
            track(row);
          }}
        />
      )}
      {modal === "track" && (
        <Track
          key={receipt?.key ?? "lookup"}
          history={history}
          current={receipt}
          select={track}
          close={close}
          config={s}
        />
      )}
      {modal === "stall" && (
        <Modal title="Stall Info" close={close}>
          <div className="stack info">
            <Brand logo={s.logo} />
            <StallName />
            <b className={s.open ? "green" : ""}>
              {s.open ? "Open for orders" : "Ordering paused"}
            </b>
            <p>
              <MapPin />
              {s.location || "Pickup at LIVE PAROTTA"}
            </p>
            {s.hours && (
              <p>
                <Clock3 />
                {s.hours}
              </p>
            )}
            {s.contact && (
              <p>
                <Phone />
                {s.contact}
              </p>
            )}
            {s.announcement && <p>{s.announcement}</p>}
            <div className="qr">
              <QRCodeSVG value={location.origin} size={148} />
              <b>Scan to open the menu</b>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
