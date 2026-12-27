import { useState, useEffect, useCallback, useRef } from "react";
const useSupabase =
  !!import.meta.env.VITE_SUPABASE_URL &&
  !!import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
export const connected =
  useSupabase || !!import.meta.env.VITE_FIREBASE_PROJECT_ID;
export const authClient = () =>
  useSupabase ? import("./supabase") : import("./cloud");
export async function api<T = unknown>(
  action: string,
  data: object = {},
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (connected && action !== "catalog") {
    const token = await (await authClient()).token();
    if (token) headers.Authorization = "Bearer " + token;
  }
  const response = await fetch("/api/stall", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...data, action }),
    signal: AbortSignal.timeout(25000),
  });
  // The hosting platform can return plain text or HTML before the API runs.
  const unavailable =
    "The stall service is temporarily unavailable. Please try again.";
  const result = await response.json().catch(() => {
    throw Error(unavailable);
  });
  if (!response.ok)
    throw Error(typeof result?.error === "string" ? result.error : unavailable);
  return result;
}
export async function apiRest<T = unknown>(
  path: string,
  options: { method?: "GET" | "POST"; body?: object } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body) headers["Content-Type"] = "application/json";
  if (connected) {
    const token = await (await authClient()).token();
    if (token) headers.Authorization = "Bearer " + token;
  }
  const response = await fetch(path, {
    method: options.method ?? "GET",
    headers,
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    signal: AbortSignal.timeout(25000),
  });
  const unavailable =
    "The stall service is temporarily unavailable. Please try again.";
  const result = await response.json().catch(() => {
    throw Error(unavailable);
  });
  if (!response.ok)
    throw Error(typeof result?.error === "string" ? result.error : unavailable);
  return result;
}
export function useLive<T>(topic: string, load: () => Promise<T>) {
  const [data, set] = useState<T>();
  const [error, fail] = useState("");
  const current = useRef(load);
  current.current = load;
  const generation = useRef(0);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    const seq = ++generation.current;
    pending.current = true;
    try {
      const value = await current.current();
      if (seq === generation.current) {
        set(value);
        fail("");
      }
    } catch (e) {
      if (seq === generation.current) fail(message(e));
    } finally {
      if (seq === generation.current) pending.current = false;
    }
  }, []);
  useEffect(() => {
    if (!topic) return;
    let active = true,
      stop: (() => void) | undefined;
    const tick = () => {
      if (active && !pending.current && (!document.hidden || topic === "staff"))
        void refresh();
    };
    void refresh();
    // New payment references are private. Poll the authenticated receipt API
    // instead of adding public Firestore signal permissions for them.
    const watch =
      connected && !useSupabase && !/^receipt_PAY-?/.test(topic);
    if (watch)
      void import("./cloud")
        .then((c) => {
          if (active) stop = c.watch(topic, tick, tick);
        })
        .catch(tick);
    const interval =
      import.meta.env.VITE_STALL_NAMESPACE === "lp.prisma"
        ? topic === "store"
          ? 30000
          : 5000
        : watch
          ? 20000
          : connected
            ? 5000
            : 2800;
    const timer = setInterval(tick, interval);
    document.addEventListener("visibilitychange", tick);
    return () => {
      active = false;
      generation.current++;
      pending.current = false;
      stop?.();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [topic, refresh]);
  return { data, error, refresh };
}
export const message = (e: unknown) =>
  e instanceof Error ? e.message : "Try again.";
export function useTask() {
  const [busy, set] = useState(false);
  const [error, fail] = useState("");
  const lock = useRef(false);
  const run = async (job: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    set(true);
    fail("");
    try {
      await job();
    } catch (e) {
      fail(message(e));
    } finally {
      lock.current = false;
      set(false);
    }
  };
  return { busy, error, fail, run };
}
export function useSaved<T>(key: string, initial: T) {
  const [value, set] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "null") ?? initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* session only */
    }
  }, [key, value]);
  return [value, set] as const;
}
export const pad = (n: number) => String(n).padStart(2, "0");
export function csv(name: string, rows: (string | number | boolean)[][]) {
  const text = rows
    .map((row) =>
      row
        .map((v) => {
          let s = String(v);
          if (typeof v === "string" && /^[\s]*[=+@-]/.test(s)) s = "'" + s;
          return '"' + s.replaceAll('"', '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
  const url = URL.createObjectURL(
    new Blob(["\ufeff", text], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "LIVE PAROTTA " + name + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
export function excel(name: string, rows: (string | number | boolean)[][]) {
  const body = rows
    .map(
      (row) =>
        "<tr>" +
        row
          .map((v) => {
            let s = String(v);
            if (typeof v === "string" && /^[\s]*[=+@-]/.test(s)) s = "'" + s;
            return "<td>" + escapeXml(s) + "</td>";
          })
          .join("") +
        "</tr>",
    )
    .join("");
  const html =
    '<!doctype html><html><head><meta charset="utf-8"></head><body><table>' +
    body +
    "</table></body></html>";
  const url = URL.createObjectURL(
    new Blob(["\ufeff", html], {
      type: "application/vnd.ms-excel;charset=utf-8",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "LIVE PAROTTA " + name + ".xls";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
