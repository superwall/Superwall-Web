// A purchase a developer `PurchaseController` handed off — typically a
// same-tab redirect to a hosted checkout or billing portal. The page unloads
// mid-purchase, so the paywall, placement and experiment that led to it are
// gone by the time the buyer lands back. This keeps them in storage across
// the navigation so the return page can report the purchase with its
// attribution (`sw.purchases.completePendingPurchase()`).
//
// The record is written when the controller is called and removed when it
// answers anything but `pending`. Writing it up front, not on `pending`,
// covers the controller that navigates away without ever answering.

import {
  STORAGE_KEYS,
  type PaywallInfo,
  type PendingPurchase,
  type Product,
  type StorageAdapter,
} from "../types.ts";

/** How long a hand-off stays completable. A hosted checkout session doesn't
 *  outlive a day, and an older record is more likely a tab that was closed
 *  than a purchase still on its way back. */
export const PENDING_PURCHASE_TTL_MS = 24 * 60 * 60 * 1000;

const KEY = STORAGE_KEYS.pendingPurchase;

/** Drop what only a live presentation needs: the templates and raw product
 *  payloads can run to hundreds of kilobytes, and no event reads them. */
const forStorage = (info: PaywallInfo): PaywallInfo => {
  const {
    rawProducts: _rawProducts,
    paywalljsEvent: _paywalljsEvent,
    productsV2: _productsV2,
    urlEndpoints: _urlEndpoints,
    surveys: _surveys,
    state: _state,
    computedPropertyRequests: _computedPropertyRequests,
    ...kept
  } = info;
  return kept;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

const decode = (raw: string | null, now: number): PendingPurchase | null => {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!isRecord(v) || !isRecord(v.product) || !isRecord(v.paywallInfo)) return null;
    if (typeof v.product.id !== "string" || typeof v.startedAt !== "string") return null;
    if (typeof v.customTransactionId !== "string") return null;
    const startedAt = Date.parse(v.startedAt);
    if (Number.isNaN(startedAt) || now - startedAt > PENDING_PURCHASE_TTL_MS) return null;
    return v as unknown as PendingPurchase;
  } catch {
    return null;
  }
};

export interface PendingPurchaseStore {
  /** Record a purchase that is about to be handed to the controller. A newer
   *  one replaces an older one. */
  save(product: Product, paywallInfo: PaywallInfo, customTransactionId: string): Promise<void>;
  /** Forget the record (the controller settled, or `sw.reset()`). */
  clear(): Promise<void>;
  /** The record, if there is one and it hasn't expired. */
  peek(): Promise<PendingPurchase | null>;
  /** Read and remove in one step, so two callers can't both get it. */
  take(): Promise<PendingPurchase | null>;
}

export const createPendingPurchaseStore = (
  adapter: StorageAdapter,
  now: () => number = Date.now,
): PendingPurchaseStore => {
  // One operation at a time: adapters may be async, and a `save` must not
  // land after the `clear` that follows it, nor two `take`s both read.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(op: () => Promise<T>, fallback: T): Promise<T> => {
    const next = queue.then(op).catch(() => fallback);
    queue = next;
    return next;
  };

  return {
    save: (product, paywallInfo, customTransactionId) =>
      serial(async () => {
        const record: PendingPurchase = {
          product,
          paywallInfo: forStorage(paywallInfo),
          startedAt: new Date(now()).toISOString(),
          customTransactionId,
        };
        await adapter.set(KEY, JSON.stringify(record));
      }, undefined),
    clear: () =>
      serial(async () => {
        await adapter.remove(KEY);
      }, undefined),
    peek: () => serial(async () => decode(await adapter.get(KEY), now()), null),
    take: () =>
      serial(async () => {
        const raw = await adapter.get(KEY);
        if (raw === null) return null;
        // Removed whether or not it decodes: an expired or corrupt record is
        // dead weight either way.
        await adapter.remove(KEY);
        return decode(raw, now());
      }, null),
  };
};
