import { createServer } from "node:http";
import { createServer as vite, preview } from "vite";
import { api } from "./http.js";
import { memory } from "./store.js";
import { seedDemo } from "./demo.js";
import { postgresConfig } from "./postgres.js";
const port = Number(process.env.PORT || 5173);
const mode = process.env.LP_MODE || "demo";
const demo = mode === "demo";
const connection = postgresConfig();
if (!["firebase", "supabase", "prisma", "demo"].includes(mode))
  throw new Error("Unknown LP_MODE.");
if ((mode === "supabase" || mode === "prisma") && !connection)
  throw new Error("Set the database connection for LP_MODE=" + mode + ".");
if (
  demo &&
  (process.env.LP_DATABASE_URL_POOLED ||
    process.env.LP_DATABASE_URL ||
    process.env.SUPABASE_DB_URL ||
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    process.env.VITE_SUPABASE_URL)
)
  throw new Error(
    "Set LP_MODE to the configured provider or remove the cloud configuration for a local demo.",
  );
const db = demo
  ? memory(process.env.LP_EPHEMERAL === "1" ? undefined : ".local/demo.json")
  : undefined;
if (db) {
  await seedDemo(db);
  await db.tx(async (t) =>
    t.put("users/demo", {
      id: "demo",
      active: true,
      role: "admin",
      email: "demo@localhost",
    }),
  );
}
const endpoint = api(db);
const server = createServer();
const ui = process.argv.includes("--preview")
  ? (await preview({ preview: { host: "127.0.0.1", port: 0, open: false } }))
      .middlewares
  : (await vite({ server: { middlewareMode: true, hmr: { server } } }))
      .middlewares;
server.on("request", (req, res) => {
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || "")) {
    res.writeHead(403).end();
    return;
  }
  const path = req.url?.split("?")[0] || "";
  if (
    path === "/api/stall" ||
    path === "/api/create-order" ||
    path === "/api/verify-payment" ||
    path === "/api/health" ||
    path.startsWith("/api/payments/") ||
    path.startsWith("/api/orders/") ||
    path.startsWith("/api/admin/")
  )
    void endpoint(req, res);
  else ui(req, res);
});
server.listen(port, "127.0.0.1", () =>
  console.log(
    "LIVE PAROTO · " +
      (demo ? "LOCAL DEMO" : mode.toUpperCase()) +
      " · http://127.0.0.1:" +
      port,
  ),
);
