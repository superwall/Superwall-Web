import { expect, it } from "bun:test";
import type { PaywallInfo, Product, StorageAdapter } from "../types.ts";
import { STORAGE_KEYS } from "../types.ts";
import { createPendingPurchaseStore, PENDING_PURCHASE_TTL_MS } from "./pendingPurchase.ts";

const memory = () => {
  const m = new Map<string, string>();
  const adapter: StorageAdapter = {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
  };
  return { adapter, m };
};

const product: Product = { id: "pro_yearly", store: "stripe", entitlements: [] };
const info: PaywallInfo = {
  identifier: "pw_pro",
  name: "Pro",
  url: "https://paywalls.superwall.test/pw_pro",
  productIds: ["pro_yearly"],
  products: [product],
  presentedByPlacementWithName: "upgrade",
  experiment: { id: "exp_1", groupId: "grp_1", variant: { id: "var_1", type: "treatment" } },
  paywalljsEvent: "x".repeat(10_000),
  rawProducts: [{ product: "primary" }],
  productsV2: [{ reference_name: "primary" }],
};

it("keeps the attribution and drops the bulky presentation payloads", async () => {
  const { adapter, m } = memory();
  const store = createPendingPurchaseStore(adapter, () => Date.parse("2026-12-10T10:00:00Z"));
  await store.save(product, info, "txn-1");

  const pending = await store.peek();
  expect(pending).toEqual({
    product,
    startedAt: "2026-12-10T10:00:00.000Z",
    customTransactionId: "txn-1",
    paywallInfo: {
      identifier: "pw_pro",
      name: "Pro",
      url: "https://paywalls.superwall.test/pw_pro",
      productIds: ["pro_yearly"],
      products: [product],
      presentedByPlacementWithName: "upgrade",
      experiment: info.experiment!,
    },
  });
  expect(m.get(STORAGE_KEYS.pendingPurchase)!.length).toBeLessThan(1_000);
});

it("take hands the record out once", async () => {
  const store = createPendingPurchaseStore(memory().adapter);
  await store.save(product, info, "txn-1");
  const [a, b] = await Promise.all([store.take(), store.take()]);
  expect(a?.product.id).toBe("pro_yearly");
  expect(b).toBeNull();
  expect(await store.peek()).toBeNull();
});

it("a clear issued right after a save wins, even on a slow adapter", async () => {
  const { adapter } = memory();
  const slow: StorageAdapter = {
    get: async (k) => adapter.get(k),
    set: async (k, v) => {
      await new Promise((r) => setTimeout(r, 10));
      await adapter.set(k, v);
    },
    remove: async (k) => adapter.remove(k),
  };
  const store = createPendingPurchaseStore(slow);
  void store.save(product, info, "txn-1");
  void store.clear();
  expect(await store.peek()).toBeNull();
});

it("expires after a day and is removed on take", async () => {
  const { adapter, m } = memory();
  let now = Date.parse("2026-12-10T10:00:00Z");
  const store = createPendingPurchaseStore(adapter, () => now);
  await store.save(product, info, "txn-1");

  now += PENDING_PURCHASE_TTL_MS;
  expect((await store.peek())?.product.id).toBe("pro_yearly");
  now += 1;
  expect(await store.peek()).toBeNull();
  expect(await store.take()).toBeNull();
  expect(m.has(STORAGE_KEYS.pendingPurchase)).toBe(false);
});

it("ignores a corrupt record and survives a throwing adapter", async () => {
  const { adapter, m } = memory();
  m.set(STORAGE_KEYS.pendingPurchase, "{not json");
  expect(await createPendingPurchaseStore(adapter).peek()).toBeNull();
  m.set(STORAGE_KEYS.pendingPurchase, JSON.stringify({ product: {}, startedAt: 1 }));
  expect(await createPendingPurchaseStore(adapter).take()).toBeNull();
  // A record from before purchases carried an id can't be attributed.
  m.set(
    STORAGE_KEYS.pendingPurchase,
    JSON.stringify({ product, paywallInfo: info, startedAt: new Date().toISOString() }),
  );
  expect(await createPendingPurchaseStore(adapter).take()).toBeNull();

  const broken: StorageAdapter = {
    get: () => {
      throw new Error("blocked");
    },
    set: () => {
      throw new Error("blocked");
    },
    remove: () => {
      throw new Error("blocked");
    },
  };
  const store = createPendingPurchaseStore(broken);
  await store.save(product, info, "txn-1");
  await store.clear();
  expect(await store.peek()).toBeNull();
  expect(await store.take()).toBeNull();
});
