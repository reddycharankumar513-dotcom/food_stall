import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { receiptNumber, type Order, type Staff } from "../src/model.js";
import type { Db, Tx } from "./store.js";

export type CollectionRecord = {
  orderId: string;
  orderNumber: string;
  codeHash: string;
  salt: string;
  issuedAt: number;
  issuedBy: string;
  usedAt: number;
  completedBy: string;
  completedByEmail?: string;
  failedAttempts: number;
  lockedUntil: number;
  regeneratedCount: number;
};

export const COLLECTION_MAX_FAILED_ATTEMPTS = 5;
export const COLLECTION_LOCKOUT_MS = 5 * 60 * 1000;

export function generateCollectionCode() {
  return String(randomInt(10000000, 100000000));
}

export function hashCollectionCode(salt: string, code: string) {
  return createHash("sha256").update(`${salt}:${code}`).digest("hex");
}

export function verifyCollectionHash(
  record: Pick<CollectionRecord, "salt" | "codeHash">,
  suppliedCode: string,
) {
  if (!/^[0-9]{8}$/.test(suppliedCode) || !record.codeHash || !record.salt) {
    return false;
  }
  const expected = Buffer.from(record.codeHash, "hex");
  const actual = Buffer.from(
    hashCollectionCode(record.salt, suppliedCode),
    "hex",
  );
  if (expected.length === 0 || expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

export function buildCollectionRecord(
  order: Order,
  code: string,
  now: number,
  actorId: string,
  prior?: CollectionRecord,
): CollectionRecord {
  const salt = randomBytes(16).toString("hex");
  return {
    orderId: order.id,
    orderNumber: receiptNumber(order),
    codeHash: hashCollectionCode(salt, code),
    salt,
    issuedAt: now,
    issuedBy: actorId,
    usedAt: 0,
    completedBy: "",
    failedAttempts: 0,
    lockedUntil: 0,
    regeneratedCount: prior ? (prior.regeneratedCount || 0) + 1 : 0,
  };
}

export async function issueCollectionCodeTx(
  t: Tx,
  order: Order,
  now: number,
  actor: Pick<Staff, "id" | "email">,
  forceRotate = false,
) {
  const existing = await t.get<CollectionRecord>(
    "collection_codes/" + order.id,
  );
  if (!forceRotate && order.collection && existing?.codeHash) {
    return order.collection;
  }
  const code =
    !forceRotate && /^[0-9]{8}$/.test(order.collection || "")
      ? order.collection
      : generateCollectionCode();
  const record = buildCollectionRecord(order, code, now, actor.id, forceRotate ? existing : undefined);
  t.put("collection_codes/" + order.id, record);
  order.collection = code;
  order.collectionIssuedAt = record.issuedAt;
  order.collectionUsedAt = 0;
  return code;
}

export async function ensureOrderCollectionCode(
  db: Db,
  order: Order | undefined,
  now = Date.now(),
): Promise<Order | undefined> {
  if (!order) return undefined;
  if (
    order.payment !== "Paid" ||
    order.stage === "Completed" ||
    order.stage === "Cancelled"
  ) {
    return order;
  }
  const existing = await db.get<CollectionRecord>(
    "collection_codes/" + order.id,
  );
  if (/^[0-9]{8}$/.test(order.collection || "") && existing?.codeHash) {
    return order;
  }
  return db.tx(async (t) => {
    const fresh = await t.get<Order>("orders/" + order.id);
    if (
      !fresh ||
      fresh.payment !== "Paid" ||
      fresh.stage === "Completed" ||
      fresh.stage === "Cancelled"
    ) {
      return fresh ?? order;
    }
    const existingRec = await t.get<CollectionRecord>(
      "collection_codes/" + fresh.id,
    );
    if (/^[0-9]{8}$/.test(fresh.collection || "") && existingRec?.codeHash) {
      return fresh;
    }
    const hadCode = /^[0-9]{8}$/.test(fresh.collection || "");
    const nextOrder = { ...fresh };
    await issueCollectionCodeTx(
      t,
      nextOrder,
      now,
      { id: "system", email: "system" },
      false,
    );
    t.put("orders/" + fresh.id, nextOrder);
    if (!hadCode) {
      const eventId = randomUUID();
      t.put("order_events/" + eventId, {
        id: eventId,
        order: fresh.id,
        actor: "system",
        event: "Collection code backfilled",
        stage: nextOrder.stage,
        payment: nextOrder.payment,
        created: now,
      });
      t.put("audit_logs/" + randomUUID(), {
        id: randomUUID(),
        actor: "system",
        action: "collectionBackfill",
        detail: receiptNumber(nextOrder),
        created: now,
      });
      t.put("signals/receipt_" + fresh.id, { revision: randomUUID() });
      t.put("signals/staff", { revision: randomUUID() });
    }
    return nextOrder;
  });
}

export async function recordFailedCollectionAttempt(
  db: Db,
  orderId: string,
  now: number,
  actor: Staff,
) {
  return db.tx(async (t) => {
    const rec = await t.get<CollectionRecord>("collection_codes/" + orderId);
    if (!rec) return { locked: false, attempts: 0 };
    const failedAttempts = (rec.failedAttempts || 0) + 1;
    const lockedUntil =
      failedAttempts >= COLLECTION_MAX_FAILED_ATTEMPTS
        ? now + COLLECTION_LOCKOUT_MS
        : rec.lockedUntil || 0;
    t.put("collection_codes/" + orderId, {
      ...rec,
      failedAttempts,
      lockedUntil,
    });
    t.put("audit_logs/" + randomUUID(), {
      id: randomUUID(),
      actor: actor.email,
      action:
        lockedUntil > now
          ? "collectionLocked"
          : "collectionFailedAttempt",
      detail: `${rec.orderNumber} (attempt ${failedAttempts})`,
      created: now,
    });
    return { locked: lockedUntil > now, attempts: failedAttempts };
  });
}
