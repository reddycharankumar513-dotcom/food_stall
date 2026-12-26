import { useEffect, useState } from "react";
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
  LayoutGrid,
  Layers,
  CookingPot,
  Soup,
  Flame,
  Phone,
  ShoppingBasket,
  Tag,
  Plus,
  Minus,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import {
  money,
  foodSubtotal,
  choiceLabel,
  itemLabel,
  productKey,
  unit,
  type Item,
  type Catalog,
  type Basket,
} from "./model";
import { api, useLive, useSaved } from "./client";
import {
  Brand,
  ContactLinks,
  Modal,
  Qty,
  StallFooter,
  Switch,
  Notice,
  StallName,
} from "./ui";
import { Cart, Track, type Recent } from "./checkout";

const icons: Record<string, typeof LayoutGrid> = {
  "All Items": LayoutGrid,
  Parottas: Layers,
  Combos: UtensilsCrossed,
  Sides: Soup,
  Saved: Heart,
};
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
// Group same-dish choices (e.g. Veg and Non-Veg) into one card while keeping variant IDs independent.
function groupDishes(items: Item[]) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = productKey(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()].map((group) => {
    const sorted = [...group].sort((a, b) => Number(b.veg) - Number(a.veg));
    const head = {
      ...sorted[0],
      image: sorted.find((i) => i.image)?.image || sorted[0].image,
      description:
        sorted.find((i) => i.description)?.description || sorted[0].description,
      badge: sorted.find((i) => i.badge)?.badge || sorted[0].badge,
    };
    return {
      item: head,
      all: sorted,
      paired: sorted.length > 1 || sorted.some((i) => i.curry),
    };
  });
}
function ProductCard({
  item,
  paired,
  choices,
  index,
  liked,
  toggleSave,
  cart,
  totalCount,
  maxQty,
  open,
  change,
  addBatch,
}: {
  item: Item;
  paired: boolean;
  choices: Item[];
  index: number;
  liked: boolean;
  toggleSave: () => void;
  cart: Basket;
  totalCount: number;
  maxQty: number;
  open: boolean;
  change: (id: string, n: number) => void;
  addBatch: (updates: Record<string, number>) => void;
}) {
  const [draft, setDraft] = useState<Record<string, number>>({});

  if (!choices.length) return null;
  const first = choices[0];
  const photo = item.image || first.image || "/mark.svg";
  const desc = item.description || first.description;
  const badge = item.badge || first.badge;

  if (!paired) {
    const qty = cart[first.id] || 0;
    return (
      <article className="card">
        <div className="photo">
          <img
            src={photo}
            loading={index < 4 ? "eager" : "lazy"}
            alt={item.name}
          />
          {badge && (
            <span
              className={"badge " + (item.category === "Combos" ? "combo" : "")}
            >
              {item.category === "Combos" ? (
                <Tag size={14} />
              ) : (
                <Flame size={14} fill="currentColor" />
              )}
              {badge}
            </span>
          )}
          <button
            className="save"
            aria-pressed={liked}
            aria-label={(liked ? "Unsave " : "Save ") + item.name}
            onClick={toggleSave}
          >
            <Heart size={18} fill={liked ? "currentColor" : "none"} />
          </button>
        </div>
        <div className="card-body">
          <h3>
            <FoodLabel item={first} />
            {item.name}
          </h3>
          <p>{desc}</p>
          <div className="row">
            <div>
              <b className="price">{money(unit(first))}</b>{" "}
              {first.discount > 0 && <del>{money(first.price)}</del>}
            </div>
            {first.stock && open ? (
              <Qty
                count={qty}
                max={Math.min(first.stock, qty + maxQty - totalCount)}
                name={itemLabel(first)}
                change={(n) => change(first.id, n)}
              />
            ) : (
              <span className="muted">{open ? "Sold out" : "Paused"}</span>
            )}
          </div>
        </div>
      </article>
    );
  }

  const draftCount = choices.reduce((sum, c) => sum + (draft[c.id] || 0), 0);
  const draftTotal = choices.reduce(
    (sum, c) => sum + unit(c) * (draft[c.id] || 0),
    0,
  );
  const anyStock = choices.some((c) => c.stock > 0);

  return (
    <article className="card card-unified">
      <div className="photo">
        <img
          src={photo}
          loading={index < 4 ? "eager" : "lazy"}
          alt={item.name}
        />
        {badge && (
          <span
            className={"badge " + (item.category === "Combos" ? "combo" : "")}
          >
            {item.category === "Combos" ? (
              <Tag size={14} />
            ) : (
              <Flame size={14} fill="currentColor" />
            )}
            {badge}
          </span>
        )}
        <button
          className="save"
          aria-pressed={liked}
          aria-label={(liked ? "Unsave " : "Save ") + item.name}
          onClick={toggleSave}
        >
          <Heart size={18} fill={liked ? "currentColor" : "none"} />
        </button>
      </div>
      <div className="card-body">
        <h3>{item.name}</h3>
        <p>{desc}</p>
        <div className="variant-list">
          {choices.map((choice) => {
            const available = open && choice.stock > 0;
            const inCart = cart[choice.id] || 0;
            const qty = available ? Math.min(draft[choice.id] || 0, Math.max(0, choice.stock - inCart)) : 0;
            const canIncrease =
              available &&
              inCart + qty < choice.stock &&
              totalCount + draftCount < maxQty;
            const label = itemLabel(choice, paired);
            return (
              <div
                key={choice.id}
                data-veg={choice.veg ? "true" : "false"}
                className={
                  "variant-row curry-choice" +
                  (!available ? " unavailable" : "") +
                  (qty > 0 ? " selected" : "")
                }
              >
                <div className="variant-row-left">
                  <div className="curry-name">
                    <FoodLabel item={choice} />
                    <span>{choiceLabel(choice)}</span>
                  </div>
                  <div className="variant-price-line">
                    <b className="price">{money(unit(choice))}</b>
                    {choice.discount > 0 && <del>{money(choice.price)}</del>}
                    {inCart > 0 && available && (
                      <small className="variant-stock">{inCart} in cart</small>
                    )}
                  </div>
                </div>
                {available ? (
                  <div className="qty variant-qty">
                    <button
                      type="button"
                      aria-label={"Remove one " + label}
                      disabled={!qty}
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          [choice.id]: Math.max(0, (prev[choice.id] || 0) - 1),
                        }))
                      }
                    >
                      <Minus size={15} />
                    </button>
                    <span>{qty}</span>
                    <button
                      type="button"
                      aria-label={"Add one " + label}
                      disabled={!canIncrease}
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          [choice.id]: (prev[choice.id] || 0) + 1,
                        }))
                      }
                    >
                      <Plus size={15} />
                    </button>
                  </div>
                ) : (
                  <span className="muted">{open ? "Sold out" : "Paused"}</span>
                )}
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="add-to-cart"
          aria-label={"Add " + item.name + " to Cart"}
          disabled={!open || !anyStock || draftCount === 0}
          onClick={() => {
            if (!draftCount) return;
            addBatch(draft);
            setDraft({});
          }}
        >
          {!open
            ? "Paused"
            : !anyStock
              ? "Sold out"
              : draftCount > 0
                ? `Add to Cart · ${money(draftTotal)}`
                : "Add to Cart"}
        </button>
      </div>
    </article>
  );
}
export default function Store() {
  const { data, error, refresh } = useLive<Catalog>("store", () =>
    api("catalog"),
  );
  const [cart, setCart] = useSaved<Basket>("lp.cart", {});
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
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("payu_id")?.trim() || "";
    const key = params.get("payu_key")?.trim() || "";
    const payStatus = params.get("payu_status")?.trim() || "";
    if (!id || !key) return;
    window.history.replaceState(null, "", window.location.pathname);
    track({
      id,
      key,
      ...(payStatus === "success"
        ? { autoVerify: true }
        : payStatus
          ? { payStatus }
          : {}),
    });
  }, []);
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
    .map(({ item, all, paired }) => ({
      item,
      all,
      paired,
      choices: all.filter(
        (i) =>
          (!(veg || vegQuery) || i.veg) &&
          (itemLabel(i, paired) + " " + i.description)
            .toLowerCase()
            .includes(query),
      ),
    }))
    .filter(
      ({ item, all, choices }) =>
        choices.length > 0 &&
        (category === "All Items" ||
          category === item.category ||
          (category === "Saved" && all.some((i) => saved.includes(i.id)))),
    );
  const count = data.items.reduce((sum, i) => sum + (cart[i.id] || 0), 0);
  const foodTotal = foodSubtotal(data.items, cart);
  const change = (id: string, n: number) =>
    setCart((prev) => ({ ...prev, [id]: n }));
  const addBatch = (updates: Record<string, number>) =>
    setCart((prev) => {
      const next = { ...prev };
      for (const [id, add] of Object.entries(updates)) {
        if (add > 0) next[id] = (next[id] || 0) + add;
      }
      return next;
    });
  function menu() {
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
      <div className="top-banner">
        <div className="wrap hero-tag">
          <Flame size={16} strokeWidth={2.4} fill="currentColor" />
          Kerala Specials · Explore different types of Parotta
        </div>
      </div>
      <header className="topbar">
        <div className="wrap flex items-center justify-between">
          <Brand logo={s.logo} />
          <nav>
            <button className="current" onClick={menu}>
              <UtensilsCrossed />
              Menu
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
            Cart <span key={count}>{count}</span>
          </button>
        </div>
      </header>
      <main className="wrap">
        <Notice error={error} />
        {s.announcement && <div className="announcement">{s.announcement}</div>}
        <Hero config={s} go={menu} />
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
                {list.map(({ item, all, paired, choices }, index) => {
                  const allIds = new Set(all.map((i) => i.id));
                  const liked = all.some((i) => saved.includes(i.id));
                  return (
                    <ProductCard
                      key={productKey(item)}
                      item={item}
                      paired={paired}
                      choices={choices}
                      index={index}
                      liked={liked}
                      toggleSave={() =>
                        setSaved(
                          liked
                            ? saved.filter((id) => !allIds.has(id))
                            : [...saved, item.id],
                        )
                      }
                      cart={cart}
                      totalCount={count}
                      maxQty={s.maxQty}
                      open={s.open}
                      change={change}
                      addBatch={addBatch}
                    />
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
      </main>
      <StallFooter config={s} demo={data.demo}>
        <button type="button" className="link" onClick={() => open("stall")}>
          Stall Info
        </button>
        <a href="/admin">Staff sign in</a>
        <a href="/kitchen">Kitchen</a>
      </StallFooter>
      {count > 0 && (
        <button className="floating-cart dark" onClick={() => open("cart")}>
          <ShoppingBag size={18} />
          {count} {count === 1 ? "item" : "items"} · {money(foodTotal)}
          <span>View cart →</span>
        </button>
      )}
      {modal === "cart" && (
        <Cart
          data={data}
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
            <div className="row flex-wrap">
              <Brand logo={s.logo} />
              <span className="stall-pill">Kerala Specials</span>
            </div>
            <StallName />
            <b className={s.open ? "green" : ""}>
              {s.open ? "Open for orders" : "Ordering paused"}
            </b>
            <p>
              <MapPin />
              <strong>{s.location || "Stall No. 16"}</strong>
            </p>
            {s.hours && (
              <p>
                <Clock3 />
                {s.hours}
              </p>
            )}
            <p className="info-contacts">
              <Phone />
              <strong>
                <ContactLinks contact={s.contact} />
              </strong>
            </p>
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
