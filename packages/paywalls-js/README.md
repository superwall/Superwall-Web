# @superwall/paywalls-js

Superwall SDK for the web — present paywalls, run placements, and track
subscription status from the browser. Framework-agnostic (vanilla TS/JS). For
React, use [`@superwall/paywalls-react`](https://www.npmjs.com/package/@superwall/paywalls-react).

```sh
bun add @superwall/paywalls-js   # or npm / pnpm / yarn
```

## Quick start

```ts
import { createSuperwall } from "@superwall/paywalls-js";

const sw = createSuperwall({ apiKey: "pk_your_public_key" });

await sw.ready;

// Show the paywall configured for this placement (if the user matches).
await sw.register({ placement: "campaign_trigger" });
```

`register()` runs the full pipeline — audience rules, holdouts, assignments,
feature gating, analytics — and presents the paywall only when the user matches
a treatment variant. Checkout is handled for you inside the paywall.

## Configuration

```ts
createSuperwall({
  apiKey: "pk_...",                  // required — your public API key
  storage,                           // optional — defaults to localStorage in browser
  delegate,                          // optional — lifecycle callbacks (below)
  identity: { appUserId, aliasId },  // optional — seed identity
  options: {
    testModeBehavior: "always",      // "automatic" | "always" | "never"
    logging: { level: "info" },
    networkEnvironment: "release",   // or { custom: { base, collector, ... } }
    isSandbox: true,                 // purchases aren't real money — see below
  },
});
```

`isSandbox` tells the backend to route this surface's transactions and
redemptions to its test environment. It defaults to whether the SDK is in test
mode (`testModeBehavior: "always"`). Set it yourself when your checkout runs on
Stripe **test keys** — that lives server-side, so the SDK can't detect it.

`platformWrapper` (default `"Web"`) identifies a wrapper SDK built on this one;
`@superwall/paywalls-react` sets it to `"React"`. Apps using the SDK directly
don't need it.

## Placements

```ts
const result = await sw.register({
  placement: "campaign_trigger",
  params: { source: "home" },                 // audience-rule inputs
  feature: () => unlockProFeature(),          // runs when entitled / non-gated
  handler: {
    onPresent: (info) => {},
    onDismiss: (info, result) => {},
    onSkip: (reason) => {},                    // no match / holdout / subscribed
    onError: (err) => {},
  },
});
// result.type: "presented" | "skipped" | "error"
```
### Stripe metadata

Attach your own metadata to the Stripe Checkout Session and subscription a
paywall creates:

  stripeMetadata: { campaign: "spring_sale", referrer: "newsletter" },
});
```

It applies on every payment path (hosted Checkout, embedded, card form,
Apple Pay). Limits: at most 10 keys; keys 1–40 characters and not starting
with `_sw_`; string values up to 500 characters. Anything else returns
`{ type: "error", error: InvalidStripeMetadataError }` (and calls
`handler.onError`) before the paywall is shown.

On a key clash, Superwall's own `_sw_*` keys and your app's user-ID metadata
field win, then `stripeMetadata`, then a checkout config's metadata or the
paywall editor's custom metadata.

> The metadata travels through the browser, so a buyer can change it. Use it
> for attribution and bookkeeping, not to decide who gets access.


### Custom callbacks

A paywall action can call into your app and wait for the answer, e.g. to
check a code or look something up. Answer it with `handler.onCustomCallback`.
Resolve `{ status: "success" | "failure", data? }`. The paywall runs its
onSuccess or onFailure branch and can read `data`:

```ts
await sw.register({
  placement: "campaign_trigger",
  handler: {
    onCustomCallback: async ({ name, variables }) => {
      if (name !== "validateCode") return { status: "failure" };
      const ok = await api.validate(variables?.code);
      return { status: ok ? "success" : "failure", data: { ok } };
    },
  },
});
```

If you don't supply a handler, or it throws, the paywall gets `failure`. This
works the same way as `onCustomCallback` in the iOS and Android SDKs. In React,
pass `onCustomCallback` to `usePlacement({ ... })`.

For type-checked handlers, declare your callbacks and answer them by name with
`customCallbacks`. Names that aren't in the map fall through to
`onCustomCallback`:

```ts
declare module "@superwall/paywalls-js" {
  interface CustomCallbacks {
    validateCode: { input: { code: string }; output: { ok: boolean } };
  }
}

await sw.register({
  placement: "campaign_trigger",
  handler: {
    customCallbacks: {
      validateCode: async ({ code }) => ({          // code: string
        status: "success",
        data: { ok: await api.validate(code) },     // checked against output
      }),
    },
  },
});
```

Use inline object types or type aliases for `input` and `output`, not
interfaces. The types are a promise you make, not runtime validation: callback
names and variables come from the paywall editor.

## Subscription status & entitlements

Status is reactive and persists across reloads — gate your UI on it.

```ts
sw.subscriptionStatus.value;                  // { status: "ACTIVE" | "INACTIVE" | "UNKNOWN", ... }
sw.subscriptionStatus.subscribe((s) => { ... });
sw.entitlements.active.value;                 // Entitlement[]

if (sw.subscriptionStatus.value.status === "ACTIVE") showPro();
```

> Client-side status is for UX only — it's editable from devtools. Gate real
> server resources with [`@superwall/server`](https://www.npmjs.com/package/@superwall/server)
> or [`@superwall/verify`](https://www.npmjs.com/package/@superwall/verify).

## Discounts (Stripe promotion codes)

While a paywall is presented, `sw.activePaywall` is a reactive handle
(`null` when nothing is up) that lets the host page apply a Stripe promotion
code programmatically — e.g. from a `?promo=SUMMER20` URL param or your own
redemption UI. (Paywall designers can also build fully in-paywall redemption
with a text input + a "Redeem Discount" action, which needs no SDK code.)

```ts
const paywall = sw.activePaywall.value;         // null when no paywall is presented
if (paywall) {
  const result = await paywall.redeemDiscount("SUMMER20");
  // { code, valid, reason?, appliedProductCount? }
  if (result.valid) showDiscountApplied(result.appliedProductCount);

  paywall.clearDiscount();                       // remove it (fire-and-forget)
}

// React to results — including in-paywall "Redeem Discount" button redemptions:
sw.activePaywall.subscribe((p) => { /* present / dismiss */ });
sw.events.addEventListener("discount_redeem_complete", (e) => {
  console.log(e.detail);                         // { code, appliedProductCount?, paywall_info }
});
sw.events.addEventListener("discount_redeem_fail", (e) => {
  console.log(e.detail);                         // { code, reason?, paywall_info }
});
```

Redemptions surface as the wire-bound `discount_redeem_complete` /
`discount_redeem_fail` events (mirroring `transaction_complete` /
`transaction_fail`) — they POST to the collector for analytics, hit the
`onEvent` delegate firehose, and carry `$presentation_id` auto-context so you
can correlate a redemption to its paywall session. They fire for SDK-initiated
redeems **and** in-paywall button redemptions, including failed attempts.

- **`redeemDiscount(code)`** validates the code against the checkout backend,
  re-prices the paywall's Stripe products, and forwards the code to every
  subsequent Stripe **web** checkout session. Resolves with the result, or after
  ~10s with `{ valid: false, reason: "timeout" }`. A second call supersedes an
  in-flight one (`reason: "superseded"`); dismissing the paywall settles a
  pending redeem as `reason: "paywall_dismissed"`. Rejects with a `DiscountError`
  on an empty code (use `clearDiscount()`), when no paywall is presented, or when
  a custom presenter has no message channel. Invalid `reason`s from the paywall:
  `code_not_found`, `code_invalid`, `no_valid_products`,
  `no_applicable_products`, `error` (the `reason` field is an open string union,
  so future paywall-runtime reasons pass through unchanged).
- **`clearDiscount()`** removes an applied discount (restores prices, re-enables
  Apple Pay). Fire-and-forget — the paywall doesn't acknowledge the clear.

**Scope:** Stripe web checkout only — native/StoreKit purchases are never
affected, and Apple Pay is automatically bypassed while a discount is applied
(the deferred Apple Pay quote flow can't carry a promotion code). The discount
does **not** survive dismissal — re-call `redeemDiscount(...)` after each
presentation (subscribe to `sw.activePaywall` or the `paywall_open` event).

For paywall designers, discount state is exposed to templates as
`products.{ref}.discountedPrice`, `originalPrice`, `hasDiscount`,
`discountDuration` (`"forever" | "once" | "repeating"`),
`discountDurationInMonths`, `discountPercentOff`, plus paywall-level
`state.hasAppliedDiscount` / `state.appliedDiscountCode`. Note `price`/`rawPrice`
are only rewritten for `forever` coupons — `once`/`repeating` keep the recurring
price and expose `discountedPrice` separately so templates don't overstate the
discount.

## After a purchase

When a web checkout completes, the paywall hands the SDK one payload and then
does nothing else — the SDK owns everything that follows, including closing the
paywall. Out of the box:

1. **Entitlements.** If the server already bound the purchase to this device and
   user (`claimed: true`), the SDK applies the signed `entitlementsToken` and
   grants / refreshes entitlements. If it didn't (`claimed: false`), the SDK
   grants nothing — that's the server's call.
2. **Close** the paywall and fire `handler.onDismiss` / resolve `register()`.

The SDK never redeems the purchase's redemption codes itself, claimed or not —
they stay unspent, so the buyer can use one in your mobile app. They're on the
payload if you want them (`sw.redeem(code)` attaches the purchase to the current
web user).

The SDK never navigates the page. If the checkout has a `redirectUrl` — the
purchase button's redirect, else your app-level redirect, else the redemption
page, carrying `redemption_code=` and the checkout context as query params —
it's on the payload for you to follow:

```ts
handler: {
  onDismiss: (info, result) => {
    if (result.type === "purchased" && result.checkout?.redirectUrl) {
      location.assign(result.checkout.redirectUrl); // or router.push(...)
    }
  },
}
```

The purchased result carries the whole payload as `checkout`:

```ts
const result = await sw.register({ placement: "upgrade" });
if (result.type === "presented" && result.result.type === "purchased") {
  const { transaction, redemptionCodes, claimed } = result.result.checkout ?? {};
  // transaction: { transactionId, productIdentifier, currency?, value? }
}
```

### Taking over: `handler.onPurchase`

Supply `onPurchase` to **replace the default entirely** — the SDK won't touch
entitlements, redeem codes, or close the paywall. It's built for
buy-on-web, redeem-in-app: the codes are fresh and unclaimed, so show them, or
hand a deep link to an "Open in app" button.

```ts
sw.register({
  placement: "upgrade",
  handler: {
    onPurchase: (info, checkout) => {
      // checkout: { productId, checkoutContextId, claimed, transaction?,
      //   redemptionCodes, redirectUrl?, deepLinks?, entitlementsToken? }
      sw.dismiss(); // the paywall is inert after checkout — closing is on you
      showOpenInApp({
        ios: checkout.deepLinks?.ios,
        android: checkout.deepLinks?.android,
        // [{ code: "redemption_…", claimed }] — pass `code` along as-is
        codes: checkout.redemptionCodes.map((c) => c.code),
      });
    },
  },
});
```

`register()` stays pending until you call `sw.dismiss()` — right there inside
`onPurchase` is fine — and then resolves as `purchased` (not `declined`). To
also grant access on the web, call
`sw.redeem(code)` when `checkout.claimed` is `false`, or
`sw.purchases.refreshCustomerInfo()` when it's `true`.

To just observe completed checkouts — logging, analytics — without changing
what the SDK does, use the `onCheckoutCompleted` delegate method (or the
`checkoutCompleted` event). It gets the same payload, fires before the default
handling or your `onPurchase` runs, and is never sent to Superwall's collector:

```ts
sw.setDelegate({
  onCheckoutCompleted: (checkout, info) =>
    console.log("checkout completed", info.identifier, checkout),
});
```

Codes also arrive through the `redemptionCodesReceived` event and the
`onRedemptionCodesReceived` delegate method, for claimed and unclaimed
purchases alike — useful for logging, or when you don't own the `register()`
call:

```ts
sw.events.addEventListener("redemptionCodesReceived", (e) => {
  const { codes, claimed, productId, checkoutContextId, paywallInfo } = e.detail;
  // codes: [{ code: "redemption_…", claimed }]
});
```

The event is local-only — it's never sent to Superwall's collector, since the
backend already records the redemption.

### Redeeming a code

`sw.redeem(code)` redeems a `redemption_…` code for the current user — for codes
you received from a completed checkout, from another device, or from your own
backend (the SDK never redeems a checkout's codes on its own):

```ts
const r = await sw.redeem("redemption_abc123");
// { type: "success", code, entitlements }
// { type: "expired" | "invalid", code }
// { type: "error", code, error }
```

On success, `customerInfo` updates from the response and `subscriptionStatus`
flips to `ACTIVE` if the code granted entitlements. It never throws — failures
resolve with the types above — and it fires the `onWillRedeemLink` /
`onDidRedeemLink` delegate methods. It works whether or not you supply a custom
`purchaseController`.

With the default purchase controller, a page loaded with a `?code=redemption_…`
URL param is redeemed automatically at startup, so you only need `sw.redeem()`
for codes that reach you some other way. A custom `purchaseController` skips the
automatic redeem — call `sw.redeem()` yourself in that case.

## Your own checkout: `purchaseController`

Pass a `purchaseController` to run purchases and restores yourself — your own
Stripe Checkout, a billing portal, Paddle, anything. It **replaces the
paywall's built-in Stripe checkout entirely**: the paywall's buy button calls
your `purchase(product, context)` and its restore button calls your
`restorePurchases()`.

```ts
const sw = createSuperwall({
  apiKey: "pk_…",
  purchaseController: {
    async purchase(product, { customTransactionId }) {
      // e.g. existing subscribers manage their plan, everyone else checks out.
      // Your backend puts customTransactionId on the checkout it creates.
      const { url } = await myBackend.checkoutOrPortalUrl(product.id, customTransactionId);
      location.assign(url);
      return { type: "pending" };              // handed off — see below
    },
    async restorePurchases() {
      const active = await myBackend.activeEntitlements();
      sw.purchases.setSubscriptionStatus(
        active.length > 0
          ? { status: "ACTIVE", entitlements: active }
          : { status: "INACTIVE" },
      );
      return { type: "restored" };
    },
  },
});
```

What `purchase` returns decides what happens next:

| Result | Paywall | Events |
| --- | --- | --- |
| `{ type: "purchased" }` | closes; `register()` resolves `purchased` and runs `feature` | `transaction_complete`, `subscription_start` |
| `{ type: "cancelled" }` | stays up | `transaction_abandon` |
| `{ type: "pending" }` | stays up | none yet — you handed the purchase off; finish it as below |
| `{ type: "failed", error }` (or a throw) | stays up | `transaction_fail` |

`restorePurchases` closes the paywall on `restored` and keeps it up on
`failed`; the SDK fires `restore_start` and `restore_complete` / `restore_fail`.

### Revenue and attribution: `customTransactionId`

Superwall never takes revenue from the browser — anyone can run code there.
It comes from your billing provider or your server. `customTransactionId` is
what ties that revenue to the paywall that sold it: the SDK gives your
controller a fresh one for every purchase and reports the same id on the
paywall's `transaction_complete`. How the revenue side carries it back depends
on your checkout:

**Your own Stripe checkout, on the Stripe account connected to Superwall** (with
outside purchase tracking on). Put the id on the subscription's metadata; Stripe's
webhooks bring the revenue, renewals and refunds, with nothing else to send:

```ts
// your server, creating the Checkout Session the controller redirects to
await stripe.checkout.sessions.create({
  mode: "subscription",
  // ...your existing options
  subscription_data: {
    metadata: {
      superwall_custom_transaction_id: customTransactionId,
      // plus the user id field your outside purchase tracking reads
    },
  },
});
```

Use `subscription_data.metadata`: the Checkout Session's own `metadata` is not
copied onto the subscription. One-time payments are not tracked this way.

**Paddle, Polar or any other billing system.** Report the sale from your server
as custom store events (`POST /v2/custom-stores/:custom_store_id/events`, with a
secret key), sending the id back as `custom_transaction_id` on the
`initial_purchase` (or `non_renewing_purchase`) event.

Either way the revenue, renewals included, is credited to the paywall,
placement and experiment that sold it. Leave the id out and the revenue still
counts, but unattributed.

### Redirecting to your checkout

When `purchase` sends the buyer to another page in the same tab, the page
unloads and the paywall goes with it: `register()` never resolves and its
`feature` never runs. The SDK keeps the purchase — product, paywall,
placement, experiment — in storage for 24 hours so the page they come back to
can finish it:

```ts
// your checkout's success page, once you've confirmed the payment
const purchase = await sw.purchases.completePendingPurchase({
  productId: session.productId,   // optional: only if it differs from the button tapped
});
if (purchase) {
  sw.purchases.setSubscriptionStatus({ status: "ACTIVE", entitlements });
  // purchase.product, purchase.paywallInfo, purchase.customTransactionId —
  // redo what `feature` would have
}

// your checkout's cancel page
await sw.purchases.abandonPendingPurchase();
```

`completePendingPurchase()` fires `transaction_complete` and
`subscription_start` with the original paywall's attribution and the
purchase's `customTransactionId`. Skip it and the paywall records an open with
no conversion, and your server's revenue has nothing to attach to. It reports
a conversion, not money: it takes no amount, and calling it without a real
sale behind it adds a conversion with no revenue. `abandonPendingPurchase()` fires
`transaction_abandon`. Each resolves `null` when there is nothing waiting, so
calling them on every load of those pages is safe;
`sw.purchases.getPendingPurchase()` reads the purchase without settling it.

The record is kept whenever your controller answers `pending`, and also when
the page navigates away before it answers — so `location.assign(url)` with no
`return` works too.

If you can open checkout in a new tab or a popup instead, don't answer
`pending`: keep the `purchase` promise open until your backend confirms the
payment, then resolve `{ type: "purchased" }`. The page never unloads, so the
paywall closes, the events fire and `feature` runs with no return-page code.

### Access

With your own controller, **access is yours to report**. The SDK doesn't grant
entitlements after `purchased`, doesn't poll for them, and doesn't redeem a
`?code=redemption_…` URL param at startup. Call
`sw.purchases.setSubscriptionStatus(...)` when you know the user's state —
after a purchase, and on page load when they come back from a redirect.

It also applies to paywalls you render yourself (`register({ paywall })`),
where `controller.buy(product)` calls the same `purchase`.

> Needs a paywall runtime that honours the `external_purchase_controller`
> capability the SDK advertises. On an older one, a Stripe paywall still opens
> its own checkout and never calls your controller.

## Identity

```ts
await sw.user.identify("app_user_123");
sw.user.setAttributes({ plan: "pro", email: "a@b.co" });
await sw.user.signOut();
await sw.reset();                             // clear user state (keeps config)
```

## Delegate methods

Pass `delegate` to `createSuperwall` (or `sw.setDelegate(...)`). All optional:

```ts
const delegate = {
  // subscription / customer
  onSubscriptionStatusChange(from, to) {},
  onCustomerInfoChange(from, to) {},
  onUserAttributesChange(attrs) {},

  // paywall lifecycle
  onPaywallWillPresent(info) {},
  onPaywallDidPresent(info) {},
  onPaywallWillDismiss(info) {},
  onPaywallDidDismiss(info) {},
  onPaywallWillOpenURL(url) {},               // paywall asked to open a URL
  onPaywallWillOpenDeepLink(url) {},          // you route it into your app

  // checkout + redemption
  onCheckoutCompleted(checkout, info) {},     // web checkout completed — full payload, notification only
  onRedemptionCodesReceived(codes, info) {},  // a completed checkout carried codes: [{ code, claimed }]
  onWillRedeemLink() {},                      // about to redeem a code
  onDidRedeemLink(result) {},                 // { type: "success" | "expired" | "invalid" | "error", code, … }

  // misc
  onCustomPaywallAction(name) {},
  onEvent(name, detail) {},                   // every event sent to Superwall
  onLog(level, scope, message, info, error) {},
};
```

`onWillRedeemLink` / `onDidRedeemLink` fire for both a `sw.redeem(code)` call
and the automatic `?code=redemption_…` redeem at startup (default controller
only). `onEvent` receives
every event that's sent to Superwall's collector, including your own
`sw.track(...)` calls. It skips local-only events — `checkoutCompleted`,
`redemptionCodesReceived`, `paywallWillOpenURL`, `paywallWillOpenDeepLink`,
`customPaywallAction` — which have their own delegate methods above.

Or subscribe to the typed event bus directly:

```ts
sw.events.addEventListener("transaction_complete", (e) => { ... });
// paywall_open, paywall_close, transaction_start/complete/abandon/fail,
// subscription_start, trigger_fire, restore_*,
// discount_redeem_complete/fail, redemptionCodesReceived, …
```

## License

MIT
