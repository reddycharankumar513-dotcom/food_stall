import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
} from "node:fs";
import { dirname } from "node:path";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

export type Read = {
  get: <T>(path: string) => Promise<T | undefined>;
  list: <T>(
    collection: string,
    filter?: [string, "==" | "<=", string | number],
    limit?: number,
  ) => Promise<T[]>;
};
export type Tx = Read & {
  put: (path: string, data: object) => void;
  remove: (path: string) => void;
};
export interface Db extends Read {
  tx: <T>(work: (t: Tx) => Promise<T>) => Promise<T>;
  catalogRead?: () => Promise<Read>;
  demo: boolean;
  ownerLogin?: boolean;
  staffAuth?: {
    verify: (token: string) => Promise<string | undefined>;
    find: (email: string) => Promise<string | undefined>;
  };
}
export function mapReads(source: () => Map<string, object>): Read {
  return {
    async get<T>(path: string) {
      return structuredClone(source().get(path)) as T | undefined;
    },
    async list<T>(
      name: string,
      filter?: [string, "==" | "<=", string | number],
      limit?: number,
    ) {
      return Array.from(source())
        .filter(([path, val]) => {
          if (!path.startsWith(name + "/")) return false;
          if (!filter) return true;
          const v = (val as Record<string, number | string>)[filter[0]];
          return filter[1] === "==" ? v === filter[2] : v <= filter[2];
        })
        .slice(0, limit)
        .map(([, v]) => structuredClone(v) as T);
    },
  };
}
export function memory(file?: string): Db {
  let data = new Map<string, object>(
    file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [],
  );
  let queue = Promise.resolve();
  return {
    demo: true,
    ...mapReads(() => data),
    tx(work) {
      const result = queue.then(async () => {
        const next = new Map(data);
        const value = await work({
          ...mapReads(() => next),
          put: (p, v) => next.set(p, structuredClone(v)),
          remove: (p) => next.delete(p),
        });
        if (file) {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file + ".tmp", JSON.stringify([...next]));
          renameSync(file + ".tmp", file);
        }
        data = next;
        return value;
      });
      queue = result.then(
        () => {},
        () => {},
      );
      return result;
    },
  };
}
export function firebase() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw && (!process.env.FIRESTORE_EMULATOR_HOST || process.env.VERCEL))
    throw new Error("Missing Firebase service account");
  const app =
    getApps()[0] ??
    initializeApp(
      raw
        ? { credential: cert(JSON.parse(raw)) }
        : { projectId: "demo-live-paroto" },
    );
  const db = getFirestore(app);
  function reads(tx?: FirebaseFirestore.Transaction): Read {
    return {
      async get<T>(path: string) {
        const doc = db.doc(path);
        return (tx ? await tx.get(doc) : await doc.get()).data() as
          T | undefined;
      },
      async list<T>(
        collection: string,
        filter?: [string, "==" | "<=", string | number],
        limit?: number,
      ) {
        let query: FirebaseFirestore.Query = db.collection(collection);
        if (filter) query = query.where(...filter);
        if (limit) query = query.limit(limit);
        return (tx ? await tx.get(query) : await query.get()).docs.map(
          (d) => d.data() as T,
        );
      },
    };
  }
  const store: Db = {
    demo: false,
    ...reads(),
    tx: (work) =>
      db.runTransaction(async (tx) => {
        // Flush only after all reads so Firestore can safely retry the entire operation.
        const writes = new Map<string, object | null>();
        const read = reads(tx);
        const result = await work({
          ...read,
          async get<T>(path: string) {
            if (writes.has(path))
              return (writes.get(path) ?? undefined) as T | undefined;
            return read.get<T>(path);
          },
          put: (p, v) => writes.set(p, v),
          remove: (p) => writes.set(p, null),
        });
        for (const [path, value] of writes) {
          if (value) tx.set(db.doc(path), value);
          else tx.delete(db.doc(path));
        }
        return result;
      }),
  };
  // Keep the staff authentication dependency out of the public menu startup.
  const getAuth = async () =>
    (await import("firebase-admin/auth")).getAuth(app);
  store.staffAuth = {
    async verify(token) {
      const auth = await getAuth();
      return (await auth.verifyIdToken(token, true).catch(() => null))?.uid;
    },
    async find(email) {
      const auth = await getAuth();
      const user = await auth.getUserByEmail(email).catch(() => null);
      return user && !user.disabled ? user.uid : undefined;
    },
  };
  return { store, getAuth };
}
