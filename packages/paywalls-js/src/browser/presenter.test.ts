import { it, expect, beforeEach, vi } from "@effect/vitest";
import type {
  CheckoutCompletion,
  PaywallInfo,
  PaywallResult,
} from "../types.ts";
import type { PresentationContext } from "../presenter.ts";
import { createBrowserPresenter } from "./presenter.ts";

const tick = () => new Promise<void>((r) => queueMicrotask(r));
// Allow happy-dom to flush its message queue (postMessage is async).
const flushMessages = async () => {
  await new Promise<void>((r) => setTimeout(r, 0));
  await tick();
};

const stubInfo = (id = "pw_1"): PaywallInfo => ({
  identifier: id,
  name: id,
  url: `https://paywalls.superwall.test/${id}`,
  productIds: [],
  products: [],
});

const newCtx = (
  overrides: Partial<PresentationContext> = {},
): PresentationContext => ({
  placement: "checkout",
  params: {},
  signal: new AbortController().signal,
  emit: () => {},
  ...overrides,
});

beforeEach(() => {
  // Strip any stray overlays from a previous test (just in case).
  document.body.innerHTML = "";
});

// ---------------------------------------------------------------------------
// mount / dismiss / overlay structure
// ---------------------------------------------------------------------------

it("present mounts an iframe overlay into document.body", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo("pw_x"), newCtx());
  await tick();

  const overlay = document.querySelector('[data-sw-presenter="overlay"]');
  const iframe = document.querySelector(
    'iframe[data-sw-presenter="iframe"]',
  ) as HTMLIFrameElement | null;
  expect(overlay).not.toBeNull();
  expect(iframe).not.toBeNull();
  expect(iframe!.src).toContain("paywalls.superwall.test/pw_x");

  presenter.dismiss();
  await presentation;
  expect(document.querySelector('[data-sw-presenter="overlay"]')).toBeNull();
});

it("iframe URL has platform=web&transport=web&debug=false appended (§7.3)", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo("pw_a"), newCtx());
  await tick();

  const iframe = document.querySelector(
    "iframe",
  ) as HTMLIFrameElement;
  const url = new URL(iframe.src);
  expect(url.searchParams.get("platform")).toBe("web");
  expect(url.searchParams.get("transport")).toBe("web");
  expect(url.searchParams.get("debug")).toBe("false");

  presenter.dismiss();
  await presentation;
});

it("test mode flips debug=true in the iframe URL", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo("pw_a"), newCtx({ testMode: true }));
  await tick();

  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const url = new URL(iframe.src);
  expect(url.searchParams.get("debug")).toBe("true");

  presenter.dismiss();
  await presentation;
});

it("iframe URL carries #init=<base64> hash with placementSessionToken + identity + apiBase + collector", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_init"),
    newCtx({
      bootstrap: {
        apiKey: "pk_test_abc",
        appUserId: "user_1",
        aliasId: "alias_1",
        email: "u@example.test",
        deviceId: "11111111-1111-1111-1111-111111111111",
        hostOrigin: "https://merchant.test",
        cancelUrl: "https://merchant.test/checkout",
        apiBase: "https://api.superwall.me",
        collector: "https://collector.superwall.me",
        sdkVersion: "1.2.3",
        clientSurface: "web-sdk",
      },
    }),
  );
  await tick();

  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const url = new URL(iframe.src);
  expect(url.hash).toMatch(/^#init=/);
  // Hash carries standard base64 (controller decodes with plain atob).
  const json = JSON.parse(atob(url.hash.slice("#init=".length)));
  expect(json.placementSessionToken).toBe("pk_test_abc");
  expect(json.apiBase).toBe("https://api.superwall.me");
  expect(json.hostOrigin).toBe("https://merchant.test");
  expect(json.cancelUrl).toBe("https://merchant.test/checkout");
  // collector.identity carries the discriminated userId + deviceId UUID;
  // top-level identity is gone (lived under collector now to match the
  // controller's destructure).
  expect(json.collector).toEqual({
    url: "https://collector.superwall.me",
    identity: {
      userId: { type: "appUserId", appUserId: "user_1" },
      deviceId: "11111111-1111-1111-1111-111111111111",
    },
  });

  presenter.dismiss();
  await presentation;
});

it("anonymous user → collector.identity.userId is the aliasId variant", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_anon"),
    newCtx({
      bootstrap: {
        apiKey: "pk_anon",
        // appUserId omitted (anonymous).
        aliasId: "$SuperwallAlias:abc",
        deviceId: "11111111-1111-1111-1111-111111111111",
        hostOrigin: "https://merchant.test",
        apiBase: "https://api.superwall.me",
        collector: "https://collector.superwall.me",
        sdkVersion: "1.0.0",
        clientSurface: "web-sdk",
      },
    }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const json = JSON.parse(
    atob(new URL(iframe.src).hash.slice("#init=".length)),
  );
  expect(json.collector.identity.userId).toEqual({
    type: "aliasId",
    aliasId: "$SuperwallAlias:abc",
  });
  expect(json.collector.identity.deviceId).toBe(
    "11111111-1111-1111-1111-111111111111",
  );
  presenter.dismiss();
  await presentation;
});

it("weighted endpoint pick uses urlEndpoints when present", async () => {
  // Single endpoint = always picked, regardless of weight.
  const presenter = createBrowserPresenter();
  const info: PaywallInfo = {
    ...stubInfo("pw_ep"),
    url: "https://default.test/fallback",
    urlEndpoints: [
      { url: "https://endpoint-a.test/x", percentage: 100 },
    ],
  };
  const presentation = presenter.present(info, newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  expect(iframe.src).toContain("endpoint-a.test/x");
  expect(iframe.src).not.toContain("default.test/fallback");
  presenter.dismiss();
  await presentation;
});

it("iframe URL carries bootstrap params + client_surface=web-sdk when ctx.bootstrap is set", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_b"),
    newCtx({
      bootstrap: {
        apiKey: "pk_test_123",
        appUserId: "user_42",
        aliasId: "alias_xyz",
        email: "u@example.test",
        deviceId: "11111111-1111-1111-1111-111111111111",
        hostOrigin: "https://merchant.test",
        apiBase: "https://api.superwall.me",
        collector: "https://collector.superwall.me",
        sdkVersion: "1.2.3",
        clientSurface: "web-sdk",
      },
    }),
  );
  await tick();

  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const url = new URL(iframe.src);
  expect(url.searchParams.get("api_key")).toBe("pk_test_123");
  expect(url.searchParams.get("app_user_id")).toBe("user_42");
  expect(url.searchParams.get("alias_id")).toBe("alias_xyz");
  expect(url.searchParams.get("email")).toBe("u@example.test");
  expect(url.searchParams.get("device_id")).toBe(
    "11111111-1111-1111-1111-111111111111",
  );
  expect(url.searchParams.get("host_origin")).toBe("https://merchant.test");
  expect(url.searchParams.get("sdk_version")).toBe("1.2.3");
  expect(url.searchParams.get("client_surface")).toBe("web-sdk");

  // iframe `allow` attr enables Apple/Google Pay inside the nested Stripe iframe.
  expect(iframe.allow).toContain("payment *");
  expect(iframe.allow).toContain("publickey-credentials-get *");

  presenter.dismiss();
  await presentation;
});

it("iframe URL carries _sw_stripe_metadata as JSON when bootstrap has stripeMetadata", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_meta"),
    newCtx({
      bootstrap: {
        apiKey: "pk_test_123",
        apiBase: "https://api.superwall.me",
        collector: "https://collector.superwall.me",
        sdkVersion: "1.2.3",
        clientSurface: "web-sdk",
        stripeMetadata: { campaign: "spring & summer", ref: "a=b" },
      },
    }),
  );
  await tick();

  const url = new URL((document.querySelector("iframe") as HTMLIFrameElement).src);
  expect(JSON.parse(url.searchParams.get("_sw_stripe_metadata") ?? "null")).toEqual({
    campaign: "spring & summer",
    ref: "a=b",
  });

  presenter.dismiss();
  await presentation;
});

it("iframe URL omits _sw_stripe_metadata without stripeMetadata", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_nometa"),
    newCtx({
      bootstrap: {
        apiKey: "pk_test_123",
        apiBase: "https://api.superwall.me",
        collector: "https://collector.superwall.me",
        sdkVersion: "1.2.3",
        clientSurface: "web-sdk",
      },
    }),
  );
  await tick();

  const url = new URL((document.querySelector("iframe") as HTMLIFrameElement).src);
  expect(url.searchParams.has("_sw_stripe_metadata")).toBe(false);

  presenter.dismiss();
  await presentation;
});

it("post_checkout_complete (flat shape from controller's postMessageToHost) resolves purchased", async () => {
  // The in-iframe controller posts a flat `{event_name, ...}` message — NOT
  // the v1 envelope. Our handler accepts both shapes.
  const presenter = createBrowserPresenter();
  const info = stubInfo("pw_flat");
  const ctx = newCtx();
  const presentation = presenter.present(info, ctx);
  await tick();

  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const origin = new URL(iframe.src).origin;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        event_name: "post_checkout_complete",
        checkout_context_id: "ckctx_flat",
        product_identifier: "pro_yearly",
        transaction_data: undefined,
        redirect_url: undefined,
      },
      origin,
      source: iframe.contentWindow,
    } as MessageEventInit),
  );
  const r = await presentation;
  expect(r.type).toBe("purchased");
  if (r.type === "purchased") expect(r.productId).toBe("pro_yearly");
});

it("post_checkout_complete resolves purchased + routes via onPurchaseEvent + does NOT emit transaction_complete (BE does it)", async () => {
  const emitted: Array<[string, unknown]> = [];
  const purchaseEvents: unknown[] = [];
  const presenter = createBrowserPresenter();
  const info = stubInfo("pw_pc");
  const ctx = newCtx({
    emit: (name, detail) => emitted.push([name as string, detail]),
    onPurchaseEvent: (ev) => purchaseEvents.push(ev),
  });
  const presentation = presenter.present(info, ctx);
  await tick();

  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const origin = new URL(iframe.src).origin;
  // Flat shape — what the controller's `postMessageToHost` actually sends.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        event_name: "post_checkout_complete",
        checkout_context_id: "ckctx_42",
        product_identifier: "pro_yearly",
        transaction_data: undefined,
        redirect_url: undefined,
      },
      origin,
      source: iframe.contentWindow,
    } as MessageEventInit),
  );

  const r = await presentation;
  expect(r.type).toBe("purchased");
  if (r.type === "purchased") {
    expect(r.productId).toBe("pro_yearly");
  }
  // BE emits transaction_complete server-side before sending this event —
  // local emission would duplicate consumer callbacks.
  expect(emitted.map(([n]) => n)).not.toContain("transaction_complete");
  expect(emitted.map(([n]) => n)).not.toContain("subscription_start");
  // Internal channel still routes the postCheckout signal to APC.
  const pc = purchaseEvents.find(
    (e) => (e as { type: string }).type === "postCheckout",
  ) as undefined | { type: string; productId: string; checkout: CheckoutCompletion };
  expect(pc).toBeDefined();
  expect(pc!.productId).toBe("pro_yearly");
  expect(pc!.checkout.checkoutContextId).toBe("ckctx_42");
  // A paywall that predates `claimed` granted access server-side — only an
  // explicit `false` may ever lead to the codes being redeemed here.
  expect(pc!.checkout.claimed).toBe(true);
  expect(pc!.checkout.redemptionCodes).toEqual([]);
});

const postCheckoutComplete = (
  iframe: HTMLIFrameElement,
  fields: Record<string, unknown>,
): void => {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        event_name: "post_checkout_complete",
        product_identifier: "pro_yearly",
        status: "completed",
        ...fields,
      },
      origin: new URL(iframe.src).origin,
      source: iframe.contentWindow,
    } as MessageEventInit),
  );
};

it("post_checkout_complete parses the full payload onto the result, the postCheckout event and redemptionCodesReceived — and never follows redirect_url itself", async () => {
  const emitted: Array<[string, unknown]> = [];
  const purchaseEvents: unknown[] = [];
  const opens: string[] = [];
  const assigns: string[] = [];
  const originalOpen = globalThis.open;
  const originalAssign = location.assign.bind(location);
  (globalThis as { open?: unknown }).open = (url: string) => {
    opens.push(url);
    return null;
  };
  (location as { assign: (url: string) => void }).assign = (url: string) => {
    assigns.push(String(url));
  };
  try {
    const presenter = createBrowserPresenter();
    const info = stubInfo("pw_pc_payload");
    const ctx = newCtx({
      emit: (name, detail) => emitted.push([name as string, detail]),
      onPurchaseEvent: (ev) => purchaseEvents.push(ev),
    });
    const presentation = presenter.present(info, ctx);
    await tick();

    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    postCheckoutComplete(iframe, {
      checkout_context_id: "ckctx_full",
      claimed: false,
      transaction_data: {
        transaction_id: "txn_1",
        product_identifier: "pro_yearly",
        currency: "USD",
        value: 49.99,
      },
      redemption_codes: [{ code: "redemption_abc123", claimed: false }],
      redirect_url: "https://merchant.test/thanks?redemption_code=redemption_abc123",
      deep_links: { ios: "myapp://redeem?code=redemption_abc123" },
      entitlements_token: "jwt.token.sig",
      // Gone from the wire — must be ignored, not surfaced.
      post_purchase_behavior: "REDEEM",
    });

    const expected: CheckoutCompletion = {
      productId: "pro_yearly",
      checkoutContextId: "ckctx_full",
      claimed: false,
      transaction: {
        transactionId: "txn_1",
        productIdentifier: "pro_yearly",
        currency: "USD",
        value: 49.99,
      },
      redemptionCodes: [{ code: "redemption_abc123", claimed: false }],
      redirectUrl: "https://merchant.test/thanks?redemption_code=redemption_abc123",
      deepLinks: { ios: "myapp://redeem?code=redemption_abc123" },
      entitlementsToken: "jwt.token.sig",
    };
    const r = await presentation;
    expect(r).toEqual({
      type: "purchased",
      productId: "pro_yearly",
      checkout: expected,
    });
    const pc = purchaseEvents.find(
      (e) => (e as { type: string }).type === "postCheckout",
    ) as undefined | { checkout: CheckoutCompletion };
    expect(pc?.checkout).toEqual(expected);
    // The notification event carries the parsed payload, and lands before
    // the postCheckout routing kicks off any handling.
    const completedEvt = emitted.find(([n]) => n === "checkoutCompleted");
    expect(completedEvt?.[1]).toEqual({ checkout: expected, paywallInfo: info });
    // The codes event fires for unclaimed codes…
    const codesEvt = emitted.find(([n]) => n === "redemptionCodesReceived");
    expect(codesEvt?.[1]).toEqual({
      codes: [{ code: "redemption_abc123", claimed: false }],
      claimed: false,
      productId: "pro_yearly",
      checkoutContextId: "ckctx_full",
      paywallInfo: info,
    });
    // redirect_url is surfaced on the payload only — nothing in the SDK
    // navigates there.
    await flushMessages();
    expect(opens).toEqual([]);
    expect(assigns).toEqual([]);
    expect(emitted.map(([n]) => n)).not.toContain("paywallWillOpenURL");
  } finally {
    (globalThis as { open?: unknown }).open = originalOpen;
    (location as { assign: (url: string) => void }).assign = originalAssign;
  }
});

it("redemptionCodesReceived also fires for claimed codes, flagged claimed: true", async () => {
  const emitted: Array<[string, unknown]> = [];
  const presenter = createBrowserPresenter();
  const ctx = newCtx({
    emit: (name, detail) => emitted.push([name as string, detail]),
  });
  const presentation = presenter.present(stubInfo("pw_pc_claimed"), ctx);
  await tick();

  postCheckoutComplete(document.querySelector("iframe") as HTMLIFrameElement, {
    checkout_context_id: "ckctx_claimed",
    claimed: true,
    redemption_codes: [{ code: "redemption_fresh", claimed: true }],
  });
  await presentation;
  const codesEvt = emitted.find(([n]) => n === "redemptionCodesReceived");
  expect(codesEvt?.[1]).toMatchObject({
    codes: [{ code: "redemption_fresh", claimed: true }],
    claimed: true,
  });
});

it("post_checkout_complete reads each code's own claim and drops malformed entries", async () => {
  const emitted: Array<[string, unknown]> = [];
  const presenter = createBrowserPresenter();
  const ctx = newCtx({
    emit: (name, detail) => emitted.push([name as string, detail]),
  });
  const presentation = presenter.present(stubInfo("pw_pc_codes"), ctx);
  await tick();

  postCheckoutComplete(document.querySelector("iframe") as HTMLIFrameElement, {
    checkout_context_id: "ckctx_codes",
    claimed: true,
    redemption_codes: [
      { code: "redemption_claimed", claimed: true },
      { code: "redemption_unclaimed", claimed: false },
      { claimed: true },
      "redemption_bare_string",
      42,
      null,
    ],
  });
  const r = await presentation;
  if (r.type !== "purchased") throw new Error(`expected purchased, got ${r.type}`);
  const codes = [
    { code: "redemption_claimed", claimed: true },
    { code: "redemption_unclaimed", claimed: false },
  ];
  expect(r.checkout?.redemptionCodes).toEqual(codes);
  const codesEvt = emitted.find(([n]) => n === "redemptionCodesReceived");
  expect(codesEvt?.[1]).toMatchObject({ codes });
});

it("ownsCheckoutTeardown: the paywall stays up after post_checkout_complete and dismiss() resolves purchased, not declined", async () => {
  const presenter = createBrowserPresenter();
  const ctx = newCtx({ ownsCheckoutTeardown: true });
  let settled: PaywallResult | null = null;
  const presentation = presenter
    .present(stubInfo("pw_pc_owned"), ctx)
    .then((r) => (settled = r));
  await tick();

  postCheckoutComplete(document.querySelector("iframe") as HTMLIFrameElement, {
    checkout_context_id: "ckctx_owned",
    claimed: true,
  });
  await flushMessages();
  // The paywall no longer posts `close` after a purchase and the presenter
  // doesn't close itself — the SDK (or the developer's onPurchase) does.
  expect(settled).toBeNull();
  expect(document.querySelector("iframe")).not.toBeNull();

  presenter.dismiss();
  const r = await presentation;
  expect(r.type).toBe("purchased");
  if (r.type === "purchased") {
    expect(r.checkout?.checkoutContextId).toBe("ckctx_owned");
  }
  expect(document.querySelector("iframe")).toBeNull();
});

it("ownsCheckoutTeardown: a `close` from an older paywall after post_checkout_complete resolves purchased", async () => {
  const presenter = createBrowserPresenter();
  const ctx = newCtx({ ownsCheckoutTeardown: true });
  const presentation = presenter.present(stubInfo("pw_pc_legacy_close"), ctx);
  await tick();

  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  postCheckoutComplete(iframe, { checkout_context_id: "ckctx_legacy" });
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { event_name: "close" },
      origin: new URL(iframe.src).origin,
      source: iframe.contentWindow,
    } as MessageEventInit),
  );
  const r = await presentation;
  expect(r.type).toBe("purchased");
});

it("custom container option mounts the overlay there instead of body", async () => {
  const host = document.createElement("section");
  host.id = "custom-host";
  document.body.appendChild(host);

  const presenter = createBrowserPresenter({ container: host });
  const presentation = presenter.present(stubInfo(), newCtx());
  await tick();

  expect(host.querySelector('[data-sw-presenter="overlay"]')).not.toBeNull();
  expect(
    document.body.querySelector(':scope > [data-sw-presenter="overlay"]'),
  ).toBeNull();

  presenter.dismiss();
  await presentation;
});

it("calling present while one is active rejects", async () => {
  const presenter = createBrowserPresenter();
  const first = presenter.present(stubInfo(), newCtx());
  await tick();
  await expect(presenter.present(stubInfo(), newCtx())).rejects.toThrow(
    /already presenting/i,
  );
  presenter.dismiss();
  await first;
});

it("dismiss before any present is a no-op", () => {
  const presenter = createBrowserPresenter();
  expect(() => presenter.dismiss()).not.toThrow();
});

// ---------------------------------------------------------------------------
// AbortSignal-driven dismissal (sw.dismiss / sw.dispose)
// ---------------------------------------------------------------------------

it("aborting the context's signal tears down the overlay + resolves declined", async () => {
  const ac = new AbortController();
  const presenter = createBrowserPresenter();
  const result = presenter.present(stubInfo(), newCtx({ signal: ac.signal }));
  await tick();
  expect(document.querySelector("iframe")).not.toBeNull();
  ac.abort();
  await expect(result).resolves.toEqual({ type: "declined" });
  expect(document.querySelector("iframe")).toBeNull();
});

// ---------------------------------------------------------------------------
// Inbound message handling — synthetic postMessage simulating the paywall
// ---------------------------------------------------------------------------

const dispatchFromPaywall = (
  iframe: HTMLIFrameElement,
  events: ReadonlyArray<Record<string, unknown>>,
) => {
  const event = new MessageEvent("message", {
    data: { version: 1, payload: { events } },
    source: iframe.contentWindow,
    origin: new URL(iframe.src).origin,
  });
  globalThis.dispatchEvent(event);
};

it("close message resolves the presentation as declined", async () => {
  const presenter = createBrowserPresenter();
  const result = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  dispatchFromPaywall(iframe, [{ event_name: "close" }]);
  await expect(result).resolves.toEqual({ type: "declined" });
});

it("stripe_checkout_start/abandon/fail surface public transaction_* events", async () => {
  const emitted: Array<[string, Record<string, unknown>]> = [];
  const purchaseEvents: unknown[] = [];
  const presenter = createBrowserPresenter();
  const result = presenter.present(
    stubInfo(),
    newCtx({
      emit: (name, detail) => emitted.push([name, detail as Record<string, unknown>]),
      onPurchaseEvent: (ev) => purchaseEvents.push(ev),
    }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  dispatchFromPaywall(iframe, [
    { event_name: "stripe_checkout_start", product_identifier: "pro_yearly" },
    { event_name: "stripe_checkout_abandon", product_identifier: "pro_yearly" },
  ]);
  await flushMessages();

  const start = emitted.find(([n]) => n === "transaction_start");
  const abandon = emitted.find(([n]) => n === "transaction_abandon");
  expect(start).toBeDefined();
  expect((start![1].product as { id: string }).id).toBe("pro_yearly");
  expect(abandon).toBeDefined();
  expect((abandon![1].product as { id: string }).id).toBe("pro_yearly");
  // Internal channel still routed (controller needs it).
  expect(purchaseEvents.some((e) => (e as { type: string }).type === "abandon")).toBe(true);
  // Paywall stays open on abandon — not resolved.
  presenter.dismiss();
  await result;
});

it("stripe_checkout_fail surfaces transaction_fail with the error message", async () => {
  const emitted: Array<[string, Record<string, unknown>]> = [];
  const presenter = createBrowserPresenter();
  const result = presenter.present(
    stubInfo(),
    newCtx({ emit: (name, detail) => emitted.push([name, detail as Record<string, unknown>]) }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  dispatchFromPaywall(iframe, [
    { event_name: "stripe_checkout_fail", product_identifier: "pro", error: "card_declined" },
  ]);
  await flushMessages();
  const fail = emitted.find(([n]) => n === "transaction_fail");
  expect(fail).toBeDefined();
  expect(fail![1].error).toBe("card_declined");
  presenter.dismiss();
  await result;
});

it("restore message fires lifecycle events and resolves restored", async () => {
  const emitted: Array<[string, unknown]> = [];
  const presenter = createBrowserPresenter();
  const result = presenter.present(
    stubInfo(),
    newCtx({ emit: (name, detail) => emitted.push([name, detail]) }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  dispatchFromPaywall(iframe, [{ event_name: "restore" }]);
  await expect(result).resolves.toEqual({ type: "restored" });

  const names = emitted.map(([n]) => n);
  expect(names).toContain("restore_start");
  expect(names).toContain("restore_complete");
});

it("origin filter drops messages from the wrong origin", async () => {
  const presenter = createBrowserPresenter();
  const result = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  // Wrong origin — must be dropped (presentation stays open).
  globalThis.dispatchEvent(
    new MessageEvent("message", {
      data: { version: 1, payload: { events: [{ event_name: "close" }] } },
      source: iframe.contentWindow,
      origin: "https://attacker.example.test",
    }),
  );
  await flushMessages();
  expect(document.querySelector("iframe")).not.toBeNull();

  // Right origin — closes.
  dispatchFromPaywall(iframe, [{ event_name: "close" }]);
  await expect(result).resolves.toEqual({ type: "declined" });
});

it("source filter drops messages whose source isn't the iframe", async () => {
  const presenter = createBrowserPresenter();
  const result = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  globalThis.dispatchEvent(
    new MessageEvent("message", {
      data: { version: 1, payload: { events: [{ event_name: "close" }] } },
      source: globalThis as unknown as MessageEventSource,
      origin: new URL(iframe.src).origin,
    }),
  );
  await flushMessages();
  expect(document.querySelector("iframe")).not.toBeNull();

  dispatchFromPaywall(iframe, [{ event_name: "close" }]);
  await expect(result).resolves.toEqual({ type: "declined" });
});

it("unknown version is dropped", async () => {
  const presenter = createBrowserPresenter();
  const result = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  globalThis.dispatchEvent(
    new MessageEvent("message", {
      data: { version: 99, payload: { events: [{ event_name: "close" }] } },
      source: iframe.contentWindow,
      origin: new URL(iframe.src).origin,
    }),
  );
  await flushMessages();
  expect(document.querySelector("iframe")).not.toBeNull();

  dispatchFromPaywall(iframe, [{ event_name: "close" }]);
  await result;
});

// ---------------------------------------------------------------------------
// Test mode purchase flow
// ---------------------------------------------------------------------------

it("test mode purchase with onTestPurchase=purchased resolves as purchased", async () => {
  const presenter = createBrowserPresenter({
    onTestPurchase: async () => "purchased",
  });
  const result = presenter.present(stubInfo(), newCtx({ testMode: true }));
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  dispatchFromPaywall(iframe, [
    {
      event_name: "purchase",
      product_identifier: "pro_yearly",
      should_dismiss: true,
    },
  ]);

  const r = await result;
  expect(r).toEqual({ type: "purchased", productId: "pro_yearly" });
});

it("test mode purchase with onTestPurchase=declined keeps paywall open", async () => {
  let abandonCount = 0;
  const presenter = createBrowserPresenter({
    onTestPurchase: async () => "declined",
  });
  const presentation = presenter.present(
    stubInfo(),
    newCtx({
      testMode: true,
      emit: (name) => {
        if (name === "transaction_abandon") abandonCount++;
      },
    }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  dispatchFromPaywall(iframe, [
    { event_name: "purchase", product_identifier: "p1", should_dismiss: true },
  ]);
  await flushMessages();

  // Still presented.
  expect(document.querySelector("iframe")).not.toBeNull();
  expect(abandonCount).toBe(1);

  // Dismiss to clean up.
  presenter.dismiss();
  await presentation;
});

it("test mode purchase with should_dismiss=false stays open after purchase resolves", async () => {
  const purchases: string[] = [];
  const presenter = createBrowserPresenter({
    onTestPurchase: async () => "purchased",
  });
  const presentation = presenter.present(
    stubInfo(),
    newCtx({
      testMode: true,
      emit: (name, detail) => {
        if (name === "transaction_complete") {
          purchases.push((detail as { product_identifier: string }).product_identifier);
        }
      },
    }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  dispatchFromPaywall(iframe, [
    { event_name: "purchase", product_identifier: "addon", should_dismiss: false },
  ]);
  await flushMessages();

  expect(purchases).toEqual(["addon"]);
  expect(document.querySelector("iframe")).not.toBeNull(); // still open

  presenter.dismiss();
  await presentation;
});

// ---------------------------------------------------------------------------
// open_url_external — opens a new tab via window.open
// ---------------------------------------------------------------------------

it("custom_placement is forwarded via ctx.emit (P1)", async () => {
  const emitted: Array<{ name: string; detail: unknown }> = [];
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_a"),
    newCtx({
      emit: (name, detail) => emitted.push({ name, detail }),
    }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  dispatchFromPaywall(iframe, [
    {
      event_name: "custom_placement",
      name: "upsell_clicked",
      params: { upgrade: "yearly" },
    },
  ]);
  await flushMessages();

  const cp = emitted.find((e) => e.name === "custom_placement");
  expect(cp).toBeDefined();
  const detail = cp!.detail as {
    placementName: string;
    paywall_info: { identifier: string };
    params: Record<string, unknown>;
  };
  expect(detail.placementName).toBe("upsell_clicked");
  expect(detail.paywall_info.identifier).toBe("pw_a");
  expect(detail.params).toEqual({ upgrade: "yearly" });

  presenter.dismiss();
  await presentation;
});

it("legacy `custom` message is forwarded via ctx.emit as customPaywallAction", async () => {
  const emitted: Array<{ name: string; detail: unknown }> = [];
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_a"),
    newCtx({
      emit: (name, detail) => emitted.push({ name, detail }),
    }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  dispatchFromPaywall(iframe, [
    { event_name: "custom", data: "help_center_tapped" },
  ]);
  // Empty payload must be ignored, not emitted with an empty name.
  dispatchFromPaywall(iframe, [{ event_name: "custom" }]);
  await flushMessages();

  const actions = emitted.filter((e) => e.name === "customPaywallAction");
  expect(actions).toHaveLength(1);
  expect(actions[0]!.detail).toEqual({ name: "help_center_tapped" });

  presenter.dismiss();
  await presentation;
});

it("request_callback runs ctx.onCustomCallback and replies callback_result with the request_id", async () => {
  const calls: unknown[] = [];
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_a"),
    newCtx({
      onCustomCallback: async (callback) => {
        calls.push(callback);
        return { status: "success", data: { valid: true } };
      },
    }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const captured = captureOutbound(iframe);
  dispatchFromPaywall(iframe, [
    {
      event_name: "request_callback",
      request_id: "checkCode-blocking-1",
      name: "checkCode",
      behavior: "blocking",
      variables: { code: "ABC" },
    },
  ]);
  await flushMessages();

  expect(calls).toEqual([{ name: "checkCode", variables: { code: "ABC" } }]);
  const reply = captured.flat().find((e) => e.event_name === "callback_result");
  expect(reply).toEqual({
    event_name: "callback_result",
    request_id: "checkCode-blocking-1",
    name: "checkCode",
    status: "success",
    data: { valid: true },
  });

  presenter.dismiss();
  await presentation;
});

it("request_callback without ctx.onCustomCallback replies failure", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo("pw_a"), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const captured = captureOutbound(iframe);
  dispatchFromPaywall(iframe, [
    { event_name: "request_callback", request_id: "r1", name: "x", behavior: "non-blocking" },
    // Missing request_id: nothing to correlate a reply with — ignored.
    { event_name: "request_callback", name: "y", behavior: "blocking" },
  ]);
  await flushMessages();

  const replies = captured.flat().filter((e) => e.event_name === "callback_result");
  expect(replies).toEqual([
    { event_name: "callback_result", request_id: "r1", name: "x", status: "failure" },
  ]);

  presenter.dismiss();
  await presentation;
});

it("request_callback drops the reply when the paywall closed before the handler resolved", async () => {
  let finish!: (r: { status: "success" }) => void;
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_a"),
    newCtx({ onCustomCallback: () => new Promise((r) => (finish = r)) }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const captured = captureOutbound(iframe);
  dispatchFromPaywall(iframe, [
    { event_name: "request_callback", request_id: "r1", name: "slow", behavior: "blocking" },
  ]);
  await flushMessages();
  presenter.dismiss();
  await presentation;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  finish({ status: "success" });
  await flushMessages();

  expect(captured.flat().filter((e) => e.event_name === "callback_result")).toEqual([]);
  // No attempt to post into the removed iframe.
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
});

it("user_attribute_updated (flat + envelope) reaches ctx.onUserAttributesUpdate", async () => {
  const updates: unknown[] = [];
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_a"),
    newCtx({ onUserAttributesUpdate: (attrs) => updates.push(attrs) }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  globalThis.dispatchEvent(
    new MessageEvent("message", {
      data: {
        event_name: "user_attribute_updated",
        attributes: [{ key: "answer", value: "flat" }],
      },
      source: iframe.contentWindow,
      origin: new URL(iframe.src).origin,
    }),
  );
  dispatchFromPaywall(iframe, [
    {
      event_name: "user_attribute_updated",
      attributes: [{ key: "answer", value: "envelope" }, { key: 1 }, null],
    },
  ]);
  // Malformed payloads must be ignored.
  dispatchFromPaywall(iframe, [
    { event_name: "user_attribute_updated", attributes: "nope" },
    { event_name: "user_attribute_updated", attributes: [{ value: "no-key" }] },
  ]);
  await flushMessages();

  expect(updates).toEqual([{ answer: "flat" }, { answer: "envelope" }]);

  presenter.dismiss();
  await presentation;
});

it("open_url_external calls globalThis.open with the url", async () => {
  const opened: Array<[string, string | undefined, string | undefined]> = [];
  const originalOpen = globalThis.open;
  // happy-dom's open returns a Window proxy; replace with a recorder.
  (globalThis as { open: typeof open }).open = ((
    url: string,
    target?: string,
    features?: string,
  ) => {
    opened.push([url, target, features]);
    return null as unknown as Window;
  }) as typeof open;

  try {
    const presenter = createBrowserPresenter();
    const presentation = presenter.present(stubInfo(), newCtx());
    await tick();
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;

    dispatchFromPaywall(iframe, [
      { event_name: "open_url_external", url: "https://help.example.com" },
    ]);
    await flushMessages();

    expect(opened).toEqual([
      ["https://help.example.com", "_blank", "noopener"],
    ]);

    presenter.dismiss();
    await presentation;
  } finally {
    (globalThis as { open: typeof open }).open = originalOpen;
  }
});

// ---------------------------------------------------------------------------
// Backdrop click closes (modal mode default)
// ---------------------------------------------------------------------------

it("modal backdrop click resolves declined when closeOnBackdrop is true (default)", async () => {
  const presenter = createBrowserPresenter();
  const result = presenter.present(stubInfo(), newCtx());
  await tick();
  const overlay = document.querySelector(
    '[data-sw-presenter="overlay"]',
  ) as HTMLDivElement;
  // Click the overlay itself (not the iframe inside).
  overlay.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  await expect(result).resolves.toEqual({ type: "declined" });
});

it("closeOnBackdrop=false does NOT dismiss on backdrop click", async () => {
  const presenter = createBrowserPresenter({ closeOnBackdrop: false });
  const presentation = presenter.present(stubInfo(), newCtx());
  await tick();
  const overlay = document.querySelector(
    '[data-sw-presenter="overlay"]',
  ) as HTMLDivElement;
  overlay.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  await flushMessages();
  expect(document.querySelector("iframe")).not.toBeNull();
  presenter.dismiss();
  await presentation;
});

// ---------------------------------------------------------------------------
// Stripe discount (promotion code) bridge
// ---------------------------------------------------------------------------

/** Decode the accept64 payloads posted to the iframe into flat event arrays.
 *  Mirrors `base64UrlOfJson` inverse (URL-safe alphabet, no padding). */
const decodeAccept64 = (payload: string): Array<Record<string, unknown>> => {
  const b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
  const json = new TextDecoder().decode(
    Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
  );
  return JSON.parse(json);
};

/** Capture accept64 messages the presenter posts into the iframe. happy-dom's
 *  contentWindow.postMessage is a no-op recorder here. */
const captureOutbound = (iframe: HTMLIFrameElement): Array<Record<string, unknown>[]> => {
  const captured: Array<Record<string, unknown>[]> = [];
  const cw = iframe.contentWindow as unknown as { postMessage: (m: unknown) => void };
  cw.postMessage = (message: unknown) => {
    const m = message as { channel?: string; payload?: string };
    if (m?.channel === "paywall.accept64" && typeof m.payload === "string") {
      captured.push(decodeAccept64(m.payload));
    }
  };
  return captured;
};

/** Drive the iframe to "ready" by simulating its template request. */
const markReady = (iframe: HTMLIFrameElement) =>
  dispatchFromPaywall(iframe, [
    { event_name: "template_params_and_user_attributes" },
  ]);

it("redeemDiscount posts a redeem_discount accept64 message once the iframe is ready", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  markReady(iframe);
  await flushMessages();

  const captured = captureOutbound(iframe);
  presenter.redeemDiscount!("SUMMER20");

  const redeem = captured
    .flat()
    .find((e) => e.event_name === "redeem_discount");
  expect(redeem).toEqual({ event_name: "redeem_discount", code: "SUMMER20" });

  presenter.dismiss();
  await presentation;
});

it("redeemDiscount fires onPosted synchronously when the iframe is already ready", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  markReady(iframe);
  await flushMessages();

  let posted = 0;
  presenter.redeemDiscount!("SUMMER20", () => posted++);
  expect(posted).toBe(1);

  presenter.dismiss();
  await presentation;
});

it("redeemDiscount defers onPosted until flush when queued pre-ready", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  let posted = 0;
  presenter.redeemDiscount!("EARLY10", () => posted++);
  // Not ready yet — onPosted must NOT have fired.
  expect(posted).toBe(0);

  markReady(iframe);
  await flushMessages();
  // Flushed → onPosted fires exactly once.
  expect(posted).toBe(1);

  presenter.dismiss();
  await presentation;
});

it("redeemDiscount issued before ready is queued and flushed on the template request", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const captured = captureOutbound(iframe);

  // Not ready yet — should NOT post immediately.
  presenter.redeemDiscount!("EARLY10");
  expect(captured.flat().find((e) => e.event_name === "redeem_discount")).toBeUndefined();

  // Iframe requests templates → ready → queued code flushes.
  markReady(iframe);
  await flushMessages();
  const redeem = captured.flat().find((e) => e.event_name === "redeem_discount");
  expect(redeem).toEqual({ event_name: "redeem_discount", code: "EARLY10" });

  presenter.dismiss();
  await presentation;
});

it("only the most recent pre-ready redeem is flushed (latest wins)", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const captured = captureOutbound(iframe);

  presenter.redeemDiscount!("A");
  presenter.redeemDiscount!("B");
  markReady(iframe);
  await flushMessages();

  const redeems = captured.flat().filter((e) => e.event_name === "redeem_discount");
  expect(redeems).toEqual([{ event_name: "redeem_discount", code: "B" }]);

  presenter.dismiss();
  await presentation;
});

it("clearDiscount (empty code) posts a redeem_discount with an empty code", async () => {
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(stubInfo(), newCtx());
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  markReady(iframe);
  await flushMessages();
  const captured = captureOutbound(iframe);

  presenter.redeemDiscount!("");
  const redeem = captured.flat().find((e) => e.event_name === "redeem_discount");
  expect(redeem).toEqual({ event_name: "redeem_discount", code: "" });

  presenter.dismiss();
  await presentation;
});

it("discount_redemption_result (valid) emits discount_redeem_complete with paywall_info", async () => {
  const emitted: Array<[string, Record<string, unknown>]> = [];
  const info = stubInfo("pw_disc");
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    info,
    newCtx({ emit: (name, detail) => emitted.push([name, detail as Record<string, unknown>]) }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  dispatchFromPaywall(iframe, [
    {
      event_name: "discount_redemption_result",
      code: "SUMMER20",
      valid: true,
      appliedProductCount: 2,
    },
  ]);
  await flushMessages();

  const result = emitted.find(([n]) => n === "discount_redeem_complete");
  expect(result).toBeDefined();
  expect(result![1]).toEqual({
    code: "SUMMER20",
    appliedProductCount: 2,
    paywall_info: info,
  });
  // No fail event on success.
  expect(emitted.map(([n]) => n)).not.toContain("discount_redeem_fail");

  presenter.dismiss();
  await presentation;
});

it("discount_redemption_result (invalid) emits discount_redeem_fail with code + reason", async () => {
  const emitted: Array<[string, Record<string, unknown>]> = [];
  const info = stubInfo("pw_disc");
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    info,
    newCtx({ emit: (name, detail) => emitted.push([name, detail as Record<string, unknown>]) }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;

  dispatchFromPaywall(iframe, [
    {
      event_name: "discount_redemption_result",
      code: "NOPE",
      valid: false,
      reason: "code_not_found",
      appliedProductCount: 5, // must be ignored on the fail path
    },
  ]);
  await flushMessages();

  const result = emitted.find(([n]) => n === "discount_redeem_fail");
  expect(result![1]).toEqual({
    code: "NOPE",
    reason: "code_not_found",
    paywall_info: info,
  });
  expect(emitted.map(([n]) => n)).not.toContain("discount_redeem_complete");

  presenter.dismiss();
  await presentation;
});

it("preload(): mounts a hidden iframe and removes it after load", async () => {
  const presenter = createBrowserPresenter();
  const info = {
    ...stubInfo("pw_warm"),
  };
  const done = presenter.preload!(info);
  const preloadFrame = document.querySelector(
    'iframe[data-sw-preload="pw_warm"]',
  ) as HTMLIFrameElement | null;
  expect(preloadFrame).not.toBeNull();
  expect(preloadFrame!.style.opacity).toBe("0");
  // Simulate load → cleanup runs.
  preloadFrame!.dispatchEvent(new Event("load"));
  await done;
  expect(
    document.querySelector('iframe[data-sw-preload="pw_warm"]'),
  ).toBeNull();
});

it("present() cancels a preload still loading, and preload() is a no-op while presenting", async () => {
  const presenter = createBrowserPresenter();
  const warming = presenter.preload!(stubInfo("pw_race"));
  expect(document.querySelector('iframe[data-sw-preload="pw_race"]')).not.toBeNull();

  const presentation = presenter.present(stubInfo("pw_race"), newCtx());
  await warming;
  expect(document.querySelector("iframe[data-sw-preload]")).toBeNull();

  await presenter.preload!(stubInfo("pw_other"));
  expect(document.querySelector("iframe[data-sw-preload]")).toBeNull();

  presenter.dismiss();
  await presentation;
});

// ---------------------------------------------------------------------------
// Events the iframe controller already sends to the collector (SW-5975)
// ---------------------------------------------------------------------------

it("close from the paywall reports that the iframe tracked paywall_close", async () => {
  let tracked = 0;
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_close_tracked"),
    newCtx({ onPaywallTrackedClose: () => tracked++ }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  dispatchFromPaywall(iframe, [{ event_name: "close" }]);
  await presentation;
  expect(tracked).toBe(1);
});

it("host-side dismiss does not report an iframe-tracked close", async () => {
  let tracked = 0;
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_close_host"),
    newCtx({ onPaywallTrackedClose: () => tracked++ }),
  );
  await tick();
  presenter.dismiss();
  await presentation;
  expect(tracked).toBe(0);
});

it("stripe checkout start / abandon are emitted locally only (iframe tracks them)", async () => {
  const emitted: Array<[string, { wireEmit?: boolean } | undefined]> = [];
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    stubInfo("pw_stripe_wire"),
    newCtx({ emit: (name, _detail, opts) => emitted.push([name, opts]) }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  dispatchFromPaywall(iframe, [
    { event_name: "stripe_checkout_start", product_identifier: "price_1", checkout_context_id: "cc_1" },
    { event_name: "stripe_checkout_abandon", product_identifier: "price_1", checkout_context_id: "cc_1" },
    { event_name: "stripe_checkout_fail", product_identifier: "price_1", checkout_context_id: "cc_1" },
  ]);
  await flushMessages();
  expect(emitted.find(([n]) => n === "transaction_start")?.[1]).toEqual({ wireEmit: false });
  expect(emitted.find(([n]) => n === "transaction_abandon")?.[1]).toEqual({ wireEmit: false });
  // The iframe only sends stripeCheckout_fail, so transaction_fail stays wire-bound.
  expect(emitted.find(([n]) => n === "transaction_fail")?.[1]).toBeUndefined();
  presenter.dismiss();
  await presentation;
});

it("declares that the paywall iframe tracks its own lifecycle events", () => {
  expect(createBrowserPresenter().tracksLifecycleEvents).toBe(true);
});

// ---------------------------------------------------------------------------
// Hosting a framework paywall (browser/host.ts)
// ---------------------------------------------------------------------------

it("a framework paywall's host_controlled ping makes the SDK its host: priced templates, events, and the post-checkout lookup", async () => {
  const collector = {
    url: "https://web-api.superwall.test/api/proxy/events",
    headers: { "x-public-api-key": "pk_test_abc" },
    placementEventId: "pe_1",
    identity: { userId: { type: "appUserId", appUserId: "user_1" }, deviceId: "d1" },
    userAttributes: {},
    deviceAttributes: {},
    experimentSlice: {},
    paywallSlice: { $paywall_identifier: "pw_framework" },
    productSlice: {},
    presentmentSlice: { $presented_by_event_name: "checkout" },
    placementParamsSlice: {},
  };
  const calls: string[] = [];
  const events: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/api/proxy/events")) {
      const batch = JSON.parse(String(init?.body)) as { events: Array<{ event_name: string }> };
      events.push(...batch.events.map((event) => event.event_name));
    }
    if (url.endsWith("/api/products/variables")) {
      return Response.json({ products: { "stripe|test:price_1:no-trial": { price: "$9.99" } } });
    }
    if (url.includes("/api/post-checkout-redirect")) {
      return Response.json({ behavior: "redeem", redirectUrl: "https://x.test/app-link" });
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    const presenter = createBrowserPresenter();
    const presentation = presenter.present(
      stubInfo("pw_framework"),
      newCtx({
        bootstrap: {
          apiKey: "pk_test_abc",
          apiBase: "https://web-api.superwall.test",
          collector: "https://collector.superwall.test",
          sdkVersion: "1.2.3",
          clientSurface: "web-sdk",
        },
        initPayload: {
          apiBase: "https://web-api.superwall.test",
          clientSurface: "web-sdk",
          products: [
            {
              reference_name: "primary",
              sw_composite_product_id: "test:price_1:no-trial",
              store_product: { store: "STRIPE" },
            },
          ],
          checkoutContext: {
            identity: { appUserId: "user_1" },
            experiment: { experimentId: "207076", variantId: "711240", campaignId: "c1" },
            paywall: { paywallId: "295780", paywallIdentifier: "pw_framework", paywallName: "Framework" },
          },
          collector,
        },
      }),
    );
    await tick();
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    const origin = new URL(iframe.src).origin;
    const toIframe: unknown[] = [];
    iframe.contentWindow!.postMessage = ((message: { payload?: string }) => {
      if (typeof message?.payload === "string") {
        const json = atob(message.payload.replace(/-/g, "+").replace(/_/g, "/"));
        toIframe.push(...(JSON.parse(json) as unknown[]));
      }
    }) as Window["postMessage"];
    const fromIframe = (data: unknown) =>
      window.dispatchEvent(
        new MessageEvent("message", { data, origin, source: iframe.contentWindow } as MessageEventInit),
      );

    fromIframe({
      version: 1,
      payload: {
        events: [
          { event_name: "page_view", type: "entry", page_node_id: "p1", flow_position: 0, page_name: "Plans" },
        ],
      },
    });
    await flushMessages();
    fromIframe({ version: 1, payload: { events: [{ event_name: "ping", host_controlled: true }] } });
    await flushMessages();
    await flushMessages();

    const names = toIframe.map((message) => (message as { event_name: string }).event_name);
    // Attribution goes first: the products in the templates start the
    // paywall's checkout prefetch, whose context must already carry it.
    expect(names.slice(0, 3)).toEqual(["experiment", "paywall_open", "products"]);
    expect(toIframe[0]).toEqual({
      event_name: "experiment",
      experimentId: "207076",
      variantId: "711240",
      campaignId: "c1",
    });
    expect(toIframe[1]).toEqual({
      event_name: "paywall_open",
      paywall_id: "295780",
      paywall_identifier: "pw_framework",
      paywall_name: "Framework",
    });
    expect(names.filter((name) => name === "paywall_open")).toHaveLength(1);
    expect(toIframe).toContainEqual(
      expect.objectContaining({
        event_name: "template_variables",
        variables: expect.objectContaining({ products: [{ primary: { price: "$9.99" } }] }),
      }),
    );
    expect(calls).toContain("https://web-api.superwall.test/api/proxy/events");
    expect(events).toContain("paywall_page_view");

    fromIframe({
      event_name: "stripe_checkout_complete",
      checkout_context_id: "ctx_1",
      product_identifier: "primary",
      claimed: true,
      entitlements_token: "ent_1",
    });
    const result = await presentation;

    expect(result.type).toBe("purchased");
    if (result.type === "purchased") {
      expect(result.checkout).toMatchObject({ claimed: true, checkoutContextId: "ctx_1" });
    }
    expect(calls.some((url) => url.includes("/api/post-checkout-redirect"))).toBe(true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

it("a paywall.js ping (no host_controlled) leaves hosting to its controller", async () => {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    const presenter = createBrowserPresenter();
    const presentation = presenter.present(
      stubInfo("pw_classic"),
      newCtx({ initPayload: { apiBase: "https://web-api.superwall.test", collector: {} } }),
    );
    await tick();
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    const toIframe: Array<{ event_name: string }> = [];
    iframe.contentWindow!.postMessage = ((message: { payload?: string }) => {
      if (typeof message?.payload === "string") {
        const json = atob(message.payload.replace(/-/g, "+").replace(/_/g, "/"));
        toIframe.push(...(JSON.parse(json) as Array<{ event_name: string }>));
      }
    }) as Window["postMessage"];
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { version: 1, payload: { events: [{ event_name: "ping" }] } },
        origin: new URL(iframe.src).origin,
        source: iframe.contentWindow,
      } as MessageEventInit),
    );
    await flushMessages();
    expect(calls).toEqual([]);
    // Exactly the templates it always got: its controller sends the
    // attribution itself.
    expect(toIframe.map((message) => message.event_name)).toEqual([
      "products",
      "template_variables",
      "template_substitutions_prefix",
      "template_substitutions",
      "page_styles",
    ]);
    presenter.dismiss();
    await presentation;
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------------------------------------------------------------------------
// Developer PurchaseController — replaces the paywall's built-in checkout
// ---------------------------------------------------------------------------

const infoWithProduct = (): PaywallInfo => ({
  ...stubInfo(),
  // The paywall's slot mapping: slot name → product id.
  rawProducts: [{ product: "primary", productId: "pro_yearly" }],
  products: [
    {
      id: "pro_yearly",
      name: "Pro yearly",
      store: "paddle",
      entitlements: [{ id: "pro", type: "SERVICE_LEVEL", isActive: false }] as never,
    },
  ],
});

/** Present with a controller wired in, with outbound messages recorded. */
const presentWithController = async (
  overrides: Partial<PresentationContext>,
  info: PaywallInfo = infoWithProduct(),
) => {
  const emitted: string[] = [];
  const presenter = createBrowserPresenter();
  const presentation = presenter.present(
    info,
    newCtx({ emit: (name) => void emitted.push(name), ...overrides }),
  );
  await tick();
  const iframe = document.querySelector("iframe") as HTMLIFrameElement;
  const outbound = captureOutbound(iframe);
  const sent = () => outbound.flat().map((e) => e.event_name);
  return { presenter, presentation, iframe, emitted, sent, outbound };
};

it("purchase message runs the developer's controller with the product from config", async () => {
  const seen: unknown[] = [];
  const completes: unknown[] = [];
  const { presentation, iframe, emitted, outbound } = await presentWithController({
    purchase: async (product) => {
      seen.push(product);
      return { type: "purchased", customTransactionId: "txn-1" };
    },
    emit: (name, detail) => {
      emitted.push(name);
      if (name === "transaction_complete") completes.push(detail);
    },
  });

  // As the paywall sends it on web: the slot, and a store-prefixed id that
  // matches no config product.
  dispatchFromPaywall(iframe, [
    { event_name: "purchase", product: "primary", product_identifier: "stripe:pro_yearly" },
  ]);

  await expect(presentation).resolves.toEqual({ type: "purchased", productId: "pro_yearly" });
  expect(seen).toEqual([infoWithProduct().products[0]]);
  expect(emitted).toEqual(
    expect.arrayContaining(["transaction_start", "transaction_complete", "subscription_start"]),
  );
  // Reported with the id the controller was given, for server-side attribution.
  expect(completes).toHaveLength(1);
  expect(completes[0]).toMatchObject({
    product_identifier: "pro_yearly",
    original_transaction_identifier: "txn-1",
  });
  // The paywall is told in its own terms, and only what it acts on.
  expect(outbound.flat()).toEqual([
    { event_name: "transaction_complete", product: "primary", product_identifier: "stripe:pro_yearly" },
  ]);
});

it("controller purchase with should_dismiss=false keeps the paywall up", async () => {
  const { presenter, presentation, iframe, emitted } = await presentWithController({
    purchase: async () => ({ type: "purchased" }),
  });
  dispatchFromPaywall(iframe, [
    { event_name: "purchase", product_identifier: "pro_yearly", should_dismiss: false },
  ]);
  await flushMessages();

  expect(emitted).toContain("transaction_complete");
  expect(document.querySelector("iframe")).not.toBeNull();
  presenter.dismiss();
  await presentation;
});

it("controller cancelled reports an abandon and keeps the paywall up", async () => {
  const { presenter, presentation, iframe, emitted, sent } = await presentWithController({
    purchase: async () => ({ type: "cancelled" }),
  });
  dispatchFromPaywall(iframe, [{ event_name: "purchase", product_identifier: "pro_yearly" }]);
  await flushMessages();

  expect(emitted).toContain("transaction_abandon");
  expect(emitted).not.toContain("transaction_complete");
  expect(sent()).toEqual(["transaction_abandon"]);
  expect(document.querySelector("iframe")).not.toBeNull();
  presenter.dismiss();
  await expect(presentation).resolves.toEqual({ type: "declined" });
});

it("controller pending (a redirect hand-off) is neither an abandon nor a failure", async () => {
  const { presenter, presentation, iframe, emitted, sent } = await presentWithController({
    purchase: async () => ({ type: "pending" }),
  });
  dispatchFromPaywall(iframe, [{ event_name: "purchase", product_identifier: "pro_yearly" }]);
  await flushMessages();

  expect(emitted).toEqual(["transaction_start"]);
  expect(sent()).toEqual([]);
  expect(document.querySelector("iframe")).not.toBeNull();
  presenter.dismiss();
  await presentation;
});

it("controller failure (returned or thrown) reports transaction_fail and keeps the paywall up", async () => {
  for (const purchase of [
    async () => ({ type: "failed" as const, error: new Error("card declined") }),
    async () => {
      throw new Error("card declined");
    },
  ]) {
    document.body.innerHTML = "";
    const fails: unknown[] = [];
    const { presenter, presentation, iframe, sent } = await presentWithController({
      purchase,
      emit: (name, detail) => {
        if (name === "transaction_fail") fails.push((detail as { error: string }).error);
      },
    });
    dispatchFromPaywall(iframe, [{ event_name: "purchase", product_identifier: "pro_yearly" }]);
    await flushMessages();

    expect(fails).toEqual(["card declined"]);
    // The paywall has no message for a failure.
    expect(sent()).toEqual([]);
    expect(document.querySelector("iframe")).not.toBeNull();
    presenter.dismiss();
    await presentation;
  }
});

it("a second purchase tap while the controller runs is dropped", async () => {
  let calls = 0;
  let settle!: (r: { type: "cancelled" }) => void;
  const { presenter, presentation, iframe, emitted } = await presentWithController({
    purchase: () => {
      calls++;
      return new Promise((r) => (settle = r));
    },
  });
  const tap = [{ event_name: "purchase", product_identifier: "pro_yearly" }];
  dispatchFromPaywall(iframe, tap);
  dispatchFromPaywall(iframe, tap);
  await flushMessages();
  expect(calls).toBe(1);
  expect(emitted.filter((n) => n === "transaction_start")).toHaveLength(1);

  // Once it settles, the button works again.
  settle({ type: "cancelled" });
  await flushMessages();
  dispatchFromPaywall(iframe, tap);
  await flushMessages();
  expect(calls).toBe(2);

  presenter.dismiss();
  await presentation;
});

it("a controller that settles after the paywall is dismissed still reports the purchase", async () => {
  let settle!: (r: { type: "purchased" }) => void;
  const { presenter, presentation, iframe, emitted, sent } = await presentWithController({
    purchase: () => new Promise((r) => (settle = r)),
  });
  dispatchFromPaywall(iframe, [{ event_name: "purchase", product_identifier: "pro_yearly" }]);
  await flushMessages();
  presenter.dismiss();
  await expect(presentation).resolves.toEqual({ type: "declined" });

  settle({ type: "purchased" });
  await flushMessages();
  expect(emitted).toContain("transaction_complete");
  // Nothing is posted into a paywall that's gone.
  expect(sent()).toEqual([]);
});

it("without a controller, a bare purchase message still does nothing outside test mode", async () => {
  const { presenter, presentation, iframe, emitted, sent } = await presentWithController({});
  dispatchFromPaywall(iframe, [{ event_name: "purchase", product_identifier: "pro_yearly" }]);
  await flushMessages();

  expect(emitted).toEqual(["transaction_start"]);
  expect(sent()).toEqual([]);
  expect(document.querySelector("iframe")).not.toBeNull();
  presenter.dismiss();
  await presentation;
});

it("restore message runs the developer's controller; the SDK, not the presenter, reports it", async () => {
  let calls = 0;
  const { presentation, iframe, emitted, sent } = await presentWithController({
    restore: async () => {
      calls++;
      return { type: "restored" };
    },
  });
  dispatchFromPaywall(iframe, [{ event_name: "restore" }]);

  await expect(presentation).resolves.toEqual({ type: "restored" });
  expect(calls).toBe(1);
  expect(emitted).toEqual([]);
  expect(sent()).toEqual([]);
});

it("a failed controller restore keeps the paywall up", async () => {
  const { presenter, presentation, iframe } = await presentWithController({
    restore: async () => ({ type: "failed", error: new Error("nothing to restore") }),
  });
  dispatchFromPaywall(iframe, [{ event_name: "restore" }]);
  await flushMessages();

  expect(document.querySelector("iframe")).not.toBeNull();
  presenter.dismiss();
  await expect(presentation).resolves.toEqual({ type: "declined" });
});
