import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "framer-motion";
import "@fontsource-variable/dm-sans/index.css";
import "@fontsource/lilita-one/400.css";
import "@fontsource/noto-sans-telugu";
import "./style.css";
import Store from "./Store";
import Policies, { isPolicyPath } from "./Policies";
const Staff = lazy(() => import("./Staff"));
const path = location.pathname;
createRoot(document.getElementById("root")!).render(
  <MotionConfig reducedMotion="user">
    <Suspense fallback={<p className="loading">Loading LIVE PAROTTA…</p>}>
      {/^\/(admin|kitchen)\/?$/.test(path) ? (
        <Staff kitchen={path.startsWith("/kitchen")} />
      ) : isPolicyPath(path) ? (
        <Policies path={path} />
      ) : (
        <Store />
      )}
    </Suspense>
  </MotionConfig>,
);
