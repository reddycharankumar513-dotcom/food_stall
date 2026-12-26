import { useEffect, useState, lazy, Suspense, type FormEvent } from "react";
import { ArrowLeft, ChefHat, LogOut, PanelLeft, RefreshCw } from "lucide-react";
import { api, authClient, connected, useLive, useTask } from "./client";
import { Brand, Field, Notice, StallFooter } from "./ui";
import type { Board } from "./model";
import "./staff.css";
const Operations = lazy(() => import("./Operations"));
const Shares = lazy(() => import("./Shares"));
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
  "Offline orders",
  "Food items",
  "Add-ons",
  "Inventory",
  "Payments",
  "Revenue",
  "Expenses",
  "Share management",
  "Customers",
  "Staff",
  "Reports",
  "Website settings",
  "Audit logs",
];
export default function Staff({ kitchen }: { kitchen: boolean }) {
  const [signed, set] = useState(false);
  type Mode = "activate" | "login" | "demo" | "signed" | "unavailable";
  const [mode, setMode] = useState<Mode>();
  const { run, error, busy } = useTask();
  useEffect(() => {
    let off: (() => void) | undefined,
      active = true;
    void run(async () => {
      if (!connected) {
        const state = await api<{ mode: Mode }>("staffSession");
        if (active) setMode(state.mode);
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
  if (!connected && (!mode || mode === "unavailable"))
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
          ) : mode === "unavailable" ? (
            <>
              <h2>Staff sign-in needs setup</h2>
              <p>
                The admin setup code is missing or expired. Request a new code
                from the stall owner.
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
  const activate = mode === "activate";
  function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void run(async () => {
      if (!connected) {
        if (activate && form.get("password") !== form.get("confirm"))
          throw Error("Passwords do not match.");
        await api(activate ? "ownerActivate" : "ownerLogin", {
          email: form.get("email"),
          password: form.get("password"),
          code: form.get("code"),
        });
        setMode("signed");
        return;
      }
      try {
        await (
          await authClient()
        ).login(String(form.get("email")), String(form.get("password")));
      } catch {
        throw Error("Unable to sign in. Check your email and password.");
      }
    });
  }
  return signed || mode === "demo" || mode === "signed" ? (
    <Dashboard
      kitchen={kitchen}
      demo={mode === "demo"}
      signOut={() => setMode("login")}
    />
  ) : (
    <main className="loading staff-login">
      <form className="panel stack text-left" onSubmit={login}>
        <Brand />
        <div>
          <h2>
            {activate
              ? "Set up admin login"
              : connected
                ? "Staff sign in"
                : "Admin sign in"}
          </h2>
          {activate && (
            <p>
              Use your one-time setup code to create a password for this stall.
            </p>
          )}
        </div>
        <Field label="Email">
          <input type="email" name="email" autoComplete="email" required />
        </Field>
        {activate && (
          <Field label="One-time setup code">
            <input
              name="code"
              type="password"
              required
              autoComplete="one-time-code"
              maxLength={128}
            />
          </Field>
        )}
        <Field label={activate ? "New password" : "Password"}>
          <input
            name="password"
            type="password"
            minLength={activate ? 15 : undefined}
            maxLength={256}
            autoComplete={activate ? "new-password" : "current-password"}
            required
          />
        </Field>
        {activate && (
          <>
            <small>Use at least 15 characters. A passphrase works well.</small>
            <Field label="Confirm password">
              <input
                name="confirm"
                type="password"
                required
                autoComplete="new-password"
                maxLength={256}
              />
            </Field>
          </>
        )}
        <Notice error={error} />
        <button className="primary" disabled={busy}>
          {busy
            ? "Please wait…"
            : activate
              ? "Create password and sign in"
              : "Sign in"}
        </button>
        <a className="link text-center" href="/">
          Back to menu
        </a>
      </form>
    </main>
  );
}
function Dashboard({
  kitchen,
  demo,
  signOut,
}: {
  kitchen: boolean;
  demo: boolean;
  signOut: () => void;
}) {
  const { data, error, refresh } = useLive<Board>("staff", () =>
    api("board", { kitchen }),
  );
  const [view, go] = useState("");
  const [mobile, show] = useState(false);
  const { run, error: logoutError, busy } = useTask();
  const logout = () =>
    void run(async () => {
      if (demo) location.assign("/");
      else if (connected) await (await authClient()).logout();
      else {
        await api("ownerLogout");
        signOut();
      }
    });
  if (!data || error)
    return (
      <div className="loading">
        <Brand />
        <Notice error={error} />
        <Notice error={logoutError} />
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
      ? pages
      : ["Live orders", "Offline orders", "Payments"];
  const page =
    kitchen || kitchenOnly
      ? "Kitchen"
      : allowed.includes(view)
        ? view
        : allowed[0];
  const Panel = [
    "Kitchen",
    "Live orders",
    "Offline orders",
    "Payments",
  ].includes(page)
    ? Operations
    : ["Revenue", "Reports", "Overview"].includes(page)
      ? Reports
      : page === "Share management"
        ? Shares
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
              title={demo ? "Exit demo" : "Sign out"}
              disabled={busy}
              className="icon"
              onClick={logout}
            >
              <LogOut size={18} />
            </button>
          </div>
        </div>
        <Notice error={logoutError} />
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
        <StallFooter
          config={data.config}
          demo={data.demo}
          className="staff-footer no-print"
        >
          <a href="/">Menu</a>
          {!kitchenOnly && (
            <a href={kitchen ? "/admin" : "/kitchen"}>
              {kitchen ? "Dashboard" : "Kitchen"}
            </a>
          )}
        </StallFooter>
      </main>
    </div>
  );
}
