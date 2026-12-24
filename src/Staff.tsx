import { useEffect, useState, lazy, Suspense, type FormEvent } from "react";
import { ArrowLeft, ChefHat, LogOut, PanelLeft, RefreshCw } from "lucide-react";
import { api, authClient, connected, useLive, useTask } from "./client";
import { Brand, Field, Notice } from "./ui";
import { tokenTitle, type Board } from "./model";
import "./staff.css";
const Operations = lazy(() => import("./Operations"));
const Settings = lazy(() => import("./Settings"));
const Reports = lazy(() => import("./Reports"));
export type PanelProps = {
  data: Board;
  page: string;
  refresh: () => Promise<void>;
};
const pages = [
  "Overview",
  "Live orders",
  "Food items",
  "Add-ons",
  tokenTitle,
  "Inventory",
  "Payments",
  "Revenue",
  "Expenses",
  "Customers",
  "Staff",
  "Reports",
  "Website settings",
  "Audit logs",
];
export default function Staff({ kitchen }: { kitchen: boolean }) {
  const [signed, set] = useState(false);
  const [demo, setDemo] = useState<boolean>();
  const { run, error, busy } = useTask();
  useEffect(() => {
    let off: (() => void) | undefined,
      active = true;
    void run(async () => {
      if (!connected) {
        const catalog = await api<{ demo: boolean }>("catalog");
        if (active) setDemo(catalog.demo);
      } else {
        const client = await authClient();
        if (active) off = client.observe(set);
      }
    });
    return () => {
      active = false;
      off?.();
    };
  }, []);
  if (!connected && !demo)
    return (
      <main className="loading">
        <div className="panel stack">
          <Brand />
          {error ? (
            <>
              <Notice error={error} />
              <button className="primary" onClick={() => location.reload()}>
                Retry
              </button>
            </>
          ) : demo === false ? (
            <>
              <h2>Staff sign-in needs setup</h2>
              <p>
                Ask the stall owner to connect staff sign-in before taking
                orders or confirming payments.
              </p>
              <a className="secondary" href="/">
                Back to menu
              </a>
            </>
          ) : (
            <p>Loading stall…</p>
          )}
        </div>
      </main>
    );
  function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void run(async () => {
      try {
        await (
          await authClient()
        ).login(String(form.get("email")), String(form.get("password")));
      } catch {
        throw Error("Unable to sign in. Check your email and password.");
      }
    });
  }
  return signed || demo ? (
    <Dashboard kitchen={kitchen} />
  ) : (
    <main className="loading">
      <form className="panel stack text-left" onSubmit={login}>
        <Brand />
        <h2>Staff sign in</h2>
        <Field label="Email">
          <input type="email" name="email" autoComplete="email" required />
        </Field>
        <Field label="Password">
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </Field>
        <Notice error={error} />
        <button className="primary" disabled={busy}>
          Sign in
        </button>
      </form>
    </main>
  );
}
function Dashboard({ kitchen }: { kitchen: boolean }) {
  const { data, error, refresh } = useLive<Board>("staff", () =>
    api("board", { kitchen }),
  );
  const [view, go] = useState("");
  const [mobile, show] = useState(false);
  const logout = () =>
    connected
      ? void authClient().then((c) => c.logout())
      : location.assign("/");
  if (!data || error)
    return (
      <div className="loading">
        <Brand />
        <Notice error={error} />
        {error ? (
          <>
            <button className="primary" onClick={refresh}>
              Retry
            </button>
            <button onClick={logout}>Sign out</button>
          </>
        ) : (
          <p>Loading stall…</p>
        )}
      </div>
    );
  const kitchenOnly = data.me.role === "kitchen";
  const allowed =
    data.me.role === "admin"
      ? data.campaign?.active || data.tokens?.length || data.winners?.length
        ? [...pages, "Lucky Dip"]
        : pages
      : ["Live orders", "Payments"];
  const page =
    kitchen || kitchenOnly
      ? "Kitchen"
      : allowed.includes(view)
        ? view
        : allowed[0];
  const Panel = ["Kitchen", "Live orders", "Payments"].includes(page)
    ? Operations
    : ["Revenue", "Reports", "Overview"].includes(page)
      ? Reports
      : Settings;
  return (
    <div className={"dashboard " + (page === "Kitchen" ? "kds" : "")}>
      {page !== "Kitchen" && (
        <aside className={mobile ? "expanded" : ""}>
          <Brand logo={data.config.logo} />
          <nav>
            {allowed.map((p) => (
              <button
                key={p}
                aria-pressed={page === p}
                onClick={() => {
                  go(p);
                  show(false);
                }}
              >
                {p}
              </button>
            ))}
          </nav>
        </aside>
      )}
      <main className="workspace">
        <div className="row staff-title">
          <div className="flex gap-3 items-center">
            {page !== "Kitchen" ? (
              <button
                className="icon open-nav"
                aria-label="Toggle navigation"
                onClick={() => show(!mobile)}
              >
                <PanelLeft />
              </button>
            ) : (
              <Brand />
            )}
            <h2>{page}</h2>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {data.demo && <small>Local demo</small>}
            <a href="/" className="link">
              Menu
            </a>
            {!kitchenOnly && (
              <a className="secondary" href={kitchen ? "/admin" : "/kitchen"}>
                {kitchen ? <ArrowLeft size={16} /> : <ChefHat size={16} />}
                {kitchen ? "Dashboard" : "Kitchen"}
              </a>
            )}
            <button title="Refresh" className="icon" onClick={refresh}>
              <RefreshCw size={17} />
            </button>
            <button
              title={connected ? "Sign out" : "Exit demo"}
              className="icon"
              onClick={logout}
            >
              <LogOut size={18} />
            </button>
          </div>
        </div>
        {mobile && (
          <button
            className="scrim"
            onClick={() => show(false)}
            aria-label="Close navigation"
          />
        )}
        <Suspense fallback={<p>Loading…</p>}>
          <Panel key={page} data={data} page={page} refresh={refresh} />
        </Suspense>
      </main>
    </div>
  );
}
