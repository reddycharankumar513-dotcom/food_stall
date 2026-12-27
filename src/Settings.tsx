import { useState, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  categories,
  hasVegPair,
  itemLabel,
  money,
  productKey,
  unit,
  when,
  type Config,
  type Item,
  type Staff,
} from "./model";
import { api, csv, useTask } from "./client";
import { Field, Modal, Notice, StallName, Switch, Upload } from "./ui";
import type { PanelProps } from "./Staff";
const blank: Item = {
  id: "",
  name: "",
  description: "",
  stock: 0,
  price: 0,
  category: "Parottas",
  addon: false,
  discount: 0,
  badge: "",
  position: 0,
  image: "",
  veg: true,
  enabled: true,
};
function values(e: FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<
    string,
    string
  >;
}
function rupees(v: string) {
  return Math.round(Number(v) * 100);
}
function NumberInput({
  label,
  name,
  amount,
  min = 0,
  max = 100000,
  decimal = false,
}: {
  label: string;
  name: string;
  amount?: number;
  min?: number;
  max?: number;
  decimal?: boolean;
}) {
  return (
    <Field label={label}>
      <input
        name={name}
        type="number"
        min={min}
        max={max}
        step={decimal ? ".01" : "1"}
        required
        defaultValue={amount}
      />
    </Field>
  );
}
type Save = (action: string, data: object) => void;
function ItemForm({
  item,
  save,
  busy,
}: {
  item: Item;
  save: Save;
  busy: boolean;
}) {
  const [image, set] = useState(item.image);
  const [vegetarian, setVegetarian] = useState(item.veg);
  function submit(e: FormEvent<HTMLFormElement>) {
    const f = values(e);
    save("saveItem", {
      ...f,
      id: item.id || undefined,
      ...(item.productId && { productId: item.productId }),
      addon: item.addon,
      image,
      stock: +f.stock,
      previousStock: item.stock,
      enabled: !!f.enabled,
      veg: !!f.veg,
      curry: !item.addon && !!f.curry,
      position: +f.position,
      price: rupees(f.price),
      discount: +f.discount,
    });
  }
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Name">
        <input name="name" defaultValue={item.name} required maxLength={60} />
      </Field>
      <Field label="Description">
        <textarea
          name="description"
          defaultValue={item.description}
          maxLength={140}
        />
      </Field>
      <div className="pair">
        <Field label="Category">
          <select name="category" defaultValue={item.category}>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="Badge">
          <input
            name="badge"
            maxLength={24}
            defaultValue={item.badge}
            placeholder="Bestseller"
          />
        </Field>
        <NumberInput
          label="Price (₹)"
          name="price"
          amount={item.price / 100}
          decimal
          min={1}
        />
        <NumberInput
          label="Discount (%)"
          name="discount"
          amount={item.discount}
          max={90}
        />
        <NumberInput label="Available stock" name="stock" amount={item.stock} />
        <NumberInput
          label="Menu position"
          name="position"
          amount={item.position}
        />
        <label>
          <input name="enabled" type="checkbox" defaultChecked={item.enabled} />{" "}
          Enabled
        </label>
        <label>
          <input
            name="veg"
            type="checkbox"
            checked={vegetarian}
            onChange={(e) => setVegetarian(e.target.checked)}
          />{" "}
          Vegetarian
        </label>
        {!item.addon && (
          <label>
            <input name="curry" type="checkbox" defaultChecked={item.curry} />{" "}
            Serve with {vegetarian ? "Veg" : "Non-Veg"} Curry
          </label>
        )}
      </div>
      <Upload value={image} set={set} label="Item photo" />
      <button className="primary" disabled={busy}>
        Save item
      </button>
    </form>
  );
}
function Website({
  config,
  razorpayConfigured,
  save,
  busy,
}: {
  config: Config;
  razorpayConfigured: boolean;
  save: Save;
  busy: boolean;
}) {
  const [s, set] = useState(config);
  const fields = {
    location: "Stall location",
    hours: "Opening hours",
    contact: "Contact details",
    announcement: "Announcement",
    upiId: "Merchant UPI ID",
  };
  const switches = {
    open: "Online orders",
    offlineOpen: "Offline orders",
    pickupRequired: "Require pickup time",
    online: "Razorpay (Online orders)",
    cash: "Cash at stall",
    upi: "UPI QR (Offline orders)",
  };
  return (
    <form
      className="panel stack"
      onSubmit={(e) => {
        e.preventDefault();
        save("settings", s);
      }}
    >
      <div className="toolbar">
        {(Object.keys(switches) as (keyof typeof switches)[]).map((k) => (
          <Switch
            key={k}
            value={s[k]}
            label={switches[k]}
            onChange={(value) => set({ ...s, [k]: value })}
          />
        ))}
      </div>
      <small>
        Online orders accept Razorpay and Cash at stall. Offline (counter)
        orders accept Cash at stall and UPI QR.
        {!razorpayConfigured &&
          " Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET on the server to enable Razorpay."}
      </small>
      <div className="pair">
        {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
          <Field label={fields[k]} key={k}>
            <input
              value={s[k]}
              maxLength={140}
              onChange={(e) => set({ ...s, [k]: e.target.value })}
            />
          </Field>
        ))}
        <Field label="Maximum items per order">
          <input
            type="number"
            value={s.maxQty}
            required
            min={1}
            max={100}
            onChange={(e) => set({ ...s, maxQty: Number(e.target.value) })}
          />
        </Field>
      </div>
      <Upload
        value={s.logo}
        set={(logo) => set({ ...s, logo })}
        label="Stall logo"
      />
      <Upload
        value={s.qr}
        set={(qr) => set({ ...s, qr })}
        label="Merchant QR (optional)"
      />
      <small>
        Leave the QR blank to generate an amount-specific code from the UPI ID.
        Check the merchant and amount before opening orders.
      </small>
      <button className="primary self-start" disabled={busy}>
        Save settings
      </button>
      <div className="qr">
        <h3>LIVE PAROTTA</h3>
        <StallName />
        <QRCodeSVG value={location.origin} size={222} level="M" />
        <p>{location.origin}</p>
        <button
          type="button"
          className="secondary"
          onClick={() => window.print()}
        >
          Print menu QR
        </button>
      </div>
    </form>
  );
}
export default function Settings({ page, data, refresh }: PanelProps) {
  const { busy, run, fail, error } = useTask();
  const [edit, setEdit] = useState<Item>();
  const [staff, assign] = useState<Partial<Staff>>();
  const [q, search] = useState("");
  const [success, notice] = useState("");
  const [revision, reset] = useState(0);
  const [expenseKey, setExpenseKey] = useState(() => crypto.randomUUID());
  const close = () => {
    setEdit(undefined);
    assign(undefined);
    fail("");
  };
  function save(action: string, body: object) {
    notice("");
    void run(async () => {
      await api(action, body);
      if (action === "expense") setExpenseKey(crypto.randomUUID());
      close();
      await refresh();
      reset((r) => r + 1);
      notice("Saved");
    });
  }
  const addon = page === "Add-ons";
  const match = (value: string) =>
    value.toLowerCase().includes(q.trim().toLowerCase());
  const payer = (id?: string) =>
    data.partners.find((p) => p.id === id)?.name ?? "Stall";
  const expenses =
    page === "Expenses"
      ? data.expenses
          .filter((e) =>
            match([e.category, e.note, payer(e.partnerId)].join(" ")),
          )
          .sort((a, b) => b.created - a.created)
      : [];
  const customers = new Map<
    string,
    { name: string; count: number; paid: number }
  >();
  for (const o of data.orders) {
    if (!o.mobile) continue;
    const customer = customers.get(o.mobile) || {
      name: o.name,
      count: 0,
      paid: 0,
    };
    customer.count++;
    if (o.payment === "Paid") customer.paid += o.total;
    customers.set(o.mobile, customer);
  }
  const inventory = page === "Inventory";
  return (
    <div className="stack">
      {!edit && !staff && <Notice error={error} />}
      {success && (
        <div role="status" className="hint">
          {success}
        </div>
      )}
      {page !== "Website settings" && (
        <div className="toolbar">
          <input
            className="control"
            type="search"
            placeholder={"Search " + page.toLowerCase()}
            value={q}
            onChange={(e) => search(e.target.value)}
          />
          {["Add-ons", "Food items"].includes(page) && (
            <button
              className="primary"
              onClick={() =>
                setEdit({ ...blank, addon, position: data.items.length })
              }
            >
              + {addon ? "Add extra" : "Add item"}
            </button>
          )}
          {page === "Staff" && (
            <button
              className="primary"
              onClick={() => assign({ active: true })}
            >
              + Add staff
            </button>
          )}
        </div>
      )}
      {["Food items", "Inventory", "Add-ons"].includes(page) && (
        <section className="panel">
          {data.items
            .filter(
              (i) =>
                (inventory || i.addon === addon) &&
                match(itemLabel(i, hasVegPair(data.items, i)) + " " + i.category),
            )
            .map((i) => {
              const label = itemLabel(i, hasVegPair(data.items, i));
              return (
                <div className="record" key={i.id}>
                  <img className="thumb" src={i.image || "/mark.svg"} alt="" />
                  <div className="grow">
                    <b>{label}</b>
                    <p>
                      {money(unit(i))} · {i.stock} available ·{" "}
                      {i.enabled ? (i.stock ? "Active" : "Sold out") : "Hidden"}
                    </p>
                    {i.description && (
                      <small className="block muted">{i.description}</small>
                    )}
                  </div>
                  <button className="secondary" onClick={() => setEdit(i)}>
                    Edit
                  </button>
                  {!inventory && !addon && !hasVegPair(data.items, i) && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        setEdit({
                          ...i,
                          id: "",
                          veg: !i.veg,
                          productId:
                            i.productId ||
                            productKey(i)
                              .replace(/[^a-z0-9]+/g, "-")
                              .replace(/^-|-$/g, ""),
                        })
                      }
                    >
                      + {i.veg ? "Non-Veg" : "Veg"} variant
                    </button>
                  )}
                <button
                  disabled={busy}
                  className="secondary"
                  onClick={() =>
                    save("saveItem", {
                      ...i,
                      enabled: !i.enabled,
                      previousStock: i.stock,
                    })
                  }
                >
                  {i.enabled ? "Disable" : "Enable"}
                </button>
                {i.stock > 0 && (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      save("saveItem", {
                        ...i,
                        stock: 0,
                        previousStock: i.stock,
                      })
                    }
                  >
                    Mark sold out
                  </button>
                )}
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm(
                        "Remove " +
                          itemLabel(i, hasVegPair(data.items, i)) +
                          " from the menu?",
                      )
                    )
                      save("deleteItem", i);
                  }}
                >
                  Remove
                </button>
              </div>
              );
            })}
          {!data.items.some((i) => inventory || i.addon === addon) && (
            <p>No items yet.</p>
          )}
        </section>
      )}
      {edit && (
        <Modal title={edit.id ? "Edit item" : "New item"} close={close}>
          <Notice error={error} />
          <ItemForm item={edit} save={save} busy={busy} />
        </Modal>
      )}
      {page === "Website settings" && (
        <Website
          key={revision}
          config={data.config}
          razorpayConfigured={data.razorpayConfigured}
          save={save}
          busy={busy}
        />
      )}
      {page === "Expenses" && (
        <>
          <div className="panel row flex-wrap">
            <div>
              <small>
                {q ? "Matching expenses" : "Total expenditure"} ·{" "}
                {expenses.length} entries
              </small>
              <h3>{money(expenses.reduce((n, e) => n + e.amount, 0))}</h3>
            </div>
            <button
              className="secondary"
              disabled={!expenses.length}
              onClick={() =>
                csv("expenses", [
                  [
                    "Date (IST)",
                    "Category",
                    "Paid by",
                    "Amount INR",
                    "Details",
                  ],
                  ...expenses.map((e) => [
                    when(e.created),
                    e.category,
                    payer(e.partnerId),
                    (e.amount / 100).toFixed(2),
                    e.note,
                  ]),
                ])
              }
            >
              Export expenses
            </button>
          </div>
          <form
            key={revision}
            className="panel toolbar"
            onSubmit={(e) => {
              const f = values(e);
              save("expense", {
                ...f,
                key: expenseKey,
                amount: rupees(f.amount),
              });
            }}
          >
            <Field label="Category">
              <input
                name="category"
                required
                maxLength={60}
                placeholder="Type expense category"
              />
            </Field>
            <NumberInput label="Amount (₹)" name="amount" min={0.01} decimal />
            <Field label="Paid by">
              <select name="partnerId">
                <option value="">Stall</option>
                {data.partners.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Details">
              <input name="note" maxLength={140} />
            </Field>
            <button disabled={busy} className="primary">
              Record expense
            </button>
          </form>
          <div className="panel">
            {!expenses.length && <p className="muted">No expenses found.</p>}
            {expenses.map((e) => (
              <div className="record" key={e.id}>
                <small>{when(e.created)}</small>
                <b>{e.category}</b>
                <span className="status">Paid by {payer(e.partnerId)}</span>
                <span className="grow">{e.note}</span>
                <b>{money(e.amount)}</b>
              </div>
            ))}
          </div>
        </>
      )}
      {page === "Audit logs" && (
        <div className="panel">
          {data.logs
            .filter((e) => match(e.actor + e.detail + e.action))
            .map((e) => (
              <div key={e.id} className="record">
                <small>{when(e.created)}</small>
                <b>{e.actor}</b>
                {e.action} · {e.detail}
              </div>
            ))}
        </div>
      )}
      {page === "Customers" && (
        <div className="panel">
          {[...customers]
            .filter(([phone, c]) => match(phone + c.name))
            .map(([phone, c]) => (
              <div className="record" key={phone}>
                <b>{c.name}</b>
                <span className="grow">{phone}</span>
                <span>{c.count} orders</span>
                <b>{money(c.paid)} paid</b>
              </div>
            ))}
        </div>
      )}
      {page === "Staff" && (
        <>
          <div className="panel">
            {data.staff
              .filter((u) => match(u.email + u.role))
              .map((u) => (
                <div className="record" key={u.id}>
                  <b className="grow">{u.email}</b>
                  <span>
                    {u.role} · {u.active ? "Enabled" : "Disabled"}
                  </span>
                  {u.id !== data.me.id && (
                    <button className="secondary" onClick={() => assign(u)}>
                      Manage
                    </button>
                  )}
                </div>
              ))}
          </div>
          {data.ownerLogin && (
            <form
              key={revision}
              className="panel stack"
              onSubmit={(e) => {
                const form = e.currentTarget;
                const f = values(e);
                notice("");
                void run(async () => {
                  if (f.newPassword !== f.confirmPassword)
                    throw Error("New passwords do not match.");
                  if (f.newPassword === f.currentPassword)
                    throw Error("Choose a different new password.");
                  await api("ownerChangePassword", {
                    currentPassword: f.currentPassword,
                    newPassword: f.newPassword,
                  });
                  form.reset();
                  await refresh();
                  reset((r) => r + 1);
                  notice("Password updated");
                });
              }}
            >
              <h3>Admin password</h3>
              <small>
                Use at least 15 characters. Changing the password signs out
                other sessions.
              </small>
              <div className="pair">
                <Field label="Current password">
                  <input
                    name="currentPassword"
                    type="password"
                    required
                    maxLength={256}
                    autoComplete="current-password"
                  />
                </Field>
                <Field label="New password">
                  <input
                    name="newPassword"
                    type="password"
                    required
                    minLength={15}
                    maxLength={256}
                    autoComplete="new-password"
                  />
                </Field>
                <Field label="Confirm new password">
                  <input
                    name="confirmPassword"
                    type="password"
                    required
                    minLength={15}
                    maxLength={256}
                    autoComplete="new-password"
                  />
                </Field>
              </div>
              <button disabled={busy} className="primary self-start">
                Update password
              </button>
            </form>
          )}
        </>
      )}
      {staff && (
        <Modal title="Staff access" close={close}>
          <form
            className="stack"
            onSubmit={(e) => {
              const f = values(e);
              save("staff", { ...f, active: !!f.active });
            }}
          >
            <small>
              {data.demo
                ? "Demo roles stay on this device."
                : "Use an existing, confirmed staff login email."}
            </small>
            <Field label="Email">
              <input
                type="email"
                name="email"
                required
                readOnly={!!staff.email}
                defaultValue={staff.email}
              />
            </Field>
            <Field label="Role">
              <select name="role" defaultValue={staff.role || "kitchen"}>
                <option>admin</option>
                <option>cashier</option>
                <option>kitchen</option>
              </select>
            </Field>
            <label>
              <input
                type="checkbox"
                name="active"
                defaultChecked={staff.active}
              />{" "}
              Enabled
            </label>
            <Notice error={error} />
            <button disabled={busy} className="primary">
              Save access
            </button>
          </form>
        </Modal>
      )}
    </div>
  );
}
