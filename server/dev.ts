import { createServer } from "node:http";
import { createServer as vite, preview } from "vite";
import { api } from "./http.js";
import { memory } from "./store.js";
import { seedDemo } from "./demo.js";
const port = Number(process.env.PORT || 5173);
const demo = process.env.LP_MODE !== "firebase";
if (
  demo &&
  (process.env.FIREBASE_SERVICE_ACCOUNT || process.env.VITE_FIREBASE_PROJECT_ID)
)
  throw new Error(
    "Set LP_MODE=firebase to use the configured project, or remove Firebase configuration for a local demo.",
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
  if (req.url?.split("?")[0] === "/api/stall") void endpoint(req, res);
  else ui(req, res);
});
server.listen(port, "127.0.0.1", () =>
  console.log(
    "LIVE PAROTO · " +
      (demo ? "LOCAL DEMO" : "FIREBASE") +
      " · http://127.0.0.1:" +
      port,
  ),
);
