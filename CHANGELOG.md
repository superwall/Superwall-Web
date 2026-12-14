# Changelog

All notable changes to the `@superwall/*` web SDK packages are documented here.
Versions apply to every published package in lockstep (see `scripts/version.ts`).

## Unreleased

### Added

- `sw.purchases.completePendingPurchase()`, `abandonPendingPurchase()` and `getPendingPurchase()`, for a custom `purchaseController` that redirects the buyer to its own checkout. The page unloads mid-purchase, so the SDK now keeps the product and the paywall, placement and experiment it was bought from in storage (`superwall.pendingPurchase`, 24 hours) whenever the controller answers `pending` or the page navigates away before it answers. Call `completePendingPurchase()` on your success page to fire `transaction_complete` and `subscription_start` with that attribution and the purchase's `customTransactionId` (pass `{ productId }` if the buyer left your checkout with a different product), or `abandonPendingPurchase()` on your cancel page to fire `transaction_abandon`. Without this a redirected purchase was never reported and the paywall showed no conversion. Neither call grants access or reports an amount; `sw.reset()` discards the record
- `purchaseController.purchase` now receives a second argument, `{ customTransactionId }`: a fresh id per purchase. Put it on your checkout and send it back as `custom_transaction_id` on the custom store event your server reports. The SDK sends the same id as `$original_transaction_identifier` on `transaction_complete`, which is what links server-reported revenue to the paywall, placement and experiment. Revenue is never read from the browser

### Changed

- A custom `purchaseController` now replaces the hosted paywall's checkout entirely. Before, it was only called for paywalls you render yourself (`register({ paywall })`); a Superwall paywall ignored it and ran Stripe regardless. Now the paywall's buy button calls your `purchase(product)`, with the real product from config (store and entitlements), and its restore button calls your `restorePurchases()` instead of closing the paywall as restored without asking. `purchased` closes the paywall and resolves `register()` as purchased; `cancelled` and `failed` keep it up; `pending` keeps it up and reports nothing, for a redirect to your own checkout or billing portal. The SDK advertises this to the paywall as the `external_purchase_controller` device capability and answers a purchase with `transaction_complete` or `transaction_abandon`. **The paywall runtime must honour that capability before this is relied on** — an older runtime still opens its own Stripe checkout and never calls your controller. Nothing changes without a `purchaseController`

### Fixed

- Every request now sends `X-App-Install-Date`, the ISO time of the browser's first `configure()` (the same value as the `$appInstallDate` device attribute). Ingest reads install dates only from this header, so web apps had no install cohorts and install-cohorted dashboard charts, such as Paywall rate, read 0%. The paywall iframe reports its own `paywall_open` through the paywall worker, so its events carry the same date as `x-app-install-date`. The header is left out until the first-seen time is known and only goes to Superwall's own hosts (or a custom environment's). Events sent by earlier versions still have no install date

## 0.3.5 — 2026-11-24

### Fixed

- Web purchases on framework (headless) paywalls carry the paywall's attribution again. The SDK never sent these paywalls `paywall_open`, and sent `experiment` after the templates that start the checkout prefetch, so the checkout context they post said paywall `0` and sometimes experiment `0`. The server builds `transaction_complete` from that context, so revenue counted but paywall, campaign and experiment conversions read 0. A framework paywall now gets `experiment` and then `paywall_open` (database id, identifier and name) before its templates. paywall.js paywalls get the same messages as before. Purchases made with earlier versions keep `0`

## 0.3.4 — 2026-10-19

### Added

- Custom callbacks from the paywall. A paywall `request_callback` now runs `handler.onCustomCallback` from `register()` (or `usePlacement`) and sends the result back as `callback_result`. This is the same contract the iOS and Android SDKs use, and like them it's per presentation (on the handler), not on the delegate. If no handler is supplied, or the handler throws or returns something that isn't a `{ status }` result, the paywall gets `failure`. Before this change the request was ignored and the paywall never got an answer. Custom presenters receive the handler as `ctx.onCustomCallback`
- Typed custom callbacks. Declare callbacks on the `CustomCallbacks` interface (`declare module "@superwall/paywalls-js"`) and answer them with `handler.customCallbacks`, a map from callback name to handler. Each handler gets that callback's `input` as its variables, and its success `data` is checked against `output`. The map is checked first, and `onCustomCallback` handles any name that isn't in it. The types aren't runtime validation, since callback names and variables come from the paywall editor
- `register({ stripeMetadata })` attaches your own metadata to the Stripe Checkout Session and subscription a paywall creates, on every payment path (hosted Checkout, embedded, card form, Apple Pay). It's sent as `checkoutContext.stripeMetadata` in the `#init=` payload (web-checkout apps) and as the `_sw_stripe_metadata` paywall URL param (Stripe apps). The SDK checks the server's limits first — at most 10 keys, keys 1–40 characters and not starting with `_sw_`, string values up to 500 characters — and returns `{ type: "error", error: InvalidStripeMetadataError }` instead of presenting, so a mistake shows up straight away rather than as a refused checkout or silently dropped metadata. `<SuperwallPaywall>` takes it as a `stripeMetadata` prop. Buyers can edit it, so don't grant access based on it
### Changed

- `CustomCallbackDefinition`'s `input` and `output` are now optional `Record<string, JsonValue>` (previously required `unknown`). Entries must use inline object types or type aliases: an `interface` isn't assignable to `Record<string, JsonValue>`, so its handler is typed as `never`

## 0.3.3 — 2026-10-16

### Fixed

- The paywall a `register()` is about to present is no longer downloaded twice. Background cache warming used to mount a hidden preload iframe for it while the presented iframe requested the same document, and the two URLs differ, so both downloaded in full. Warming now waits until `sw.ready` has settled plus one task, so a `register()` issued right after `await sw.ready` starts first. While any `register()` is in flight, including while its paywall is on screen, warming waits and resumes once the last one finishes. The browser presenter cancels preload iframes that are still loading when it presents, and ignores preloads while a paywall is up. A cancelled preload isn't counted as warmed, so a later pass or `preloadFor()` can warm it again. In `example/preload-bench` (an 875 KB paywall plus two other live campaigns, cold loads), `register()` to paywall loaded drops from 11.65 s to 6.37 s on Slow 4G and from 2.83 s to 1.28 s on Fast 4G
- `paywalls.shouldPreload: false` now turns automatic preloading off. It was declared but never read
- The static config's `disable_preload` is honored: `all: true` turns off every preload, and `triggers` lists placements whose paywalls are never preloaded. It applies to automatic and explicit preloads alike
- `placements.preloadFor(names)` and `placements.preloadAll()` now preload. Both were no-ops. They ignore `shouldPreload`, so with `shouldPreload: false` a site warms only the placements it names. Like automatic warming, they wait while a `register()` is in flight, so their promise can stay pending until the paywall on screen closes

### Fixed

- `register()` no longer waits forever when startup fails. Any `configure()` failure — or a `reset()` that failed partway — left a pending marker that `register()` waits on, so every call hung (busy-polling) instead of settling. It now settles — e.g. with no config, it rejects with `PaywallNotAvailableError` (`no_config`)
- The SDK starts in more environments where it used to reject `sw.ready`:
  - in an iframe sandboxed without `allow-same-origin`, where `localStorage` and `document.cookie` both throw (it now runs on in-memory storage there)
  - on `http://` pages and older browsers (before Safari 15.4 / Chrome 92), which lack `crypto.randomUUID` and `crypto.subtle`. Ids fall back to `crypto.getRandomValues`, and the device id to a stable non-cryptographic hash of the vendor id
  - when the enrichment host returns a 200 that isn't `{ user, device }`; it's now an enrichment failure (`enrichment_fail`), as a non-200 already was
  - when `identity.vendorIdProvider` throws or returns a non-string; a generated vendor id is used instead
  - when the cached config (`superwall.config`) is valid JSON but not an object, e.g. `null`. That used to fail every page load, since the bad value was never replaced
  - with a custom `StorageAdapter` whose `get` or `set` fails. Startup reads that fail read as empty, and identity write-back is best effort

### Changed

- Automatic preloading only warms paywalls that a placement can present, and only the variant this user is assigned to, up to 6 per pass. Holdouts, and paywalls that no placement references, are no longer warmed. Each preload runs the whole paywall (scripts, images, Stripe.js), so a site with several live campaigns should set `shouldPreload: false` and call `preloadFor()` for the placements it expects next
- `refreshConfiguration()` no longer waits for paywall warming to finish
- `PaywallPresenter.preload()` may resolve `false` to say the paywall wasn't warmed (cancelled or timed out), so the SDK can try it again later. Any other value still counts as warmed, so existing custom presenters are unaffected

## 0.3.2 — 2026-10-05

### Fixed

- The SDK no longer breaks for the whole page session when `localStorage.getItem` throws. Firefox does this when a profile's storage is corrupt (`NS_ERROR_FILE_CORRUPTED`): the failed read during startup rejected `sw.ready`, and every later call (`identify`, `setAttributes`, `register`, …) rejected with the same `StorageGetError` until reload. The browser storage adapter now treats a failed read as empty and falls back to the cookie mirror ([#17](https://github.com/superwall/Superwall-Web/issues/17))
- A corrupt stored first-touch attribution (`superwall.attribution`) no longer rejects `sw.ready` with a `SyntaxError`. It reads as empty and is overwritten with this visit's attribution
- Storage errors that aren't `Error` instances (Firefox's storage exceptions) are now described by their `name` / `message` instead of printing as `{}`

## 0.3.1 — 2026-10-01

### Fixed

- Redemption codes from a completed web checkout reach the developer again. Since paywall-next ebeb6a1c9d the paywall sends `post_checkout_complete.redemption_codes` as `{ code, claimed }` objects, and 0.3.0 kept only bare strings, so `checkout.redemptionCodes` was always `[]` and `redemptionCodesReceived` / `onRedemptionCodesReceived` never fired
- `identify()` with a different user while someone is already identified now resets first — fresh alias, vendor and device ids, subscription status, entitlements, attributes and assignments — exactly as the mobile SDKs do (iOS `reset(duringIdentify:)`). It used to keep the previous user's alias, and since subscriptions resolve through aliases, the next account signed in on a shared browser inherited the last one's subscription. Anonymous → identified still keeps the visitor's alias, and identifying the same user again changes nothing

### Changed

- **Breaking:** redemption codes are now `RedemptionCode` objects — `{ code, claimed }`, `claimed` saying per code whether the server already bound it to the buyer — wherever the SDK hands them out: `CheckoutCompletion.redemptionCodes`, the `redemptionCodesReceived` event's `codes`, and `onRedemptionCodesReceived(codes, info)`. They were `string[]`; read `.code` where you used the string

### Added

- The SDK now hosts framework (headless) paywalls the way the web paywall app's controller hosts paywall.js ones. A framework paywall's iframe has no controller around it, so when its `ping` carries `host_controlled: true` the presenter does the controller's three jobs for that presentation, with the controller's payloads: sends `experiment` and `template_variables` with the user's identity and the products priced from `/api/products/variables` (kept 24 h, so a reopened paywall prices on its first frame); reports the lifecycle to the collector (the open batch, `paywall_close`, `user_attributes`, `paywall_page_view`, `stripeCheckout_*`, `transaction_start` for a prefetched session, `transaction_abandon`); and turns `stripe_checkout_complete` into `post_checkout_complete` through `/api/post-checkout-redirect`. paywall.js paywalls are untouched

## 0.3.0 — 2026-09-25

### Added

- `post_checkout_complete` is now the single end of a web checkout, and the SDK owns everything after it — the paywall no longer posts `close` after a purchase and no longer sends `post_purchase_behavior`. Default handling switches on the payload's `claimed` flag: `true` ⇒ apply `entitlements_token` + grant / refresh entitlements; `false` ⇒ grant nothing (the grant is the server's job). Either way the SDK never redeems the checkout's redemption codes itself — they stay unspent for the buyer's mobile app and are handed to the developer on the payload. Then the SDK closes the paywall and fires `onDismiss`. It never navigates: `redirect_url` is surfaced as `checkout.redirectUrl` for the developer to follow. This runs whichever `PurchaseController` is installed. **This release must be live before the paywall change ships** — older SDKs wait for a `close` that never comes
- `handler.onPurchase(info, checkout)` on `register()` — replaces the default post-checkout handling entirely (no entitlements, redeem or teardown; call `sw.dismiss()` yourself, after which `register()` resolves `purchased`). Built for buy-on-web, redeem-in-app: show `checkout.redemptionCodes`, or hand `checkout.deepLinks.ios` / `.android` to an "Open in app" button
- New `CheckoutCompletion` type — `productId`, `checkoutContextId`, `claimed`, `transaction`, `redemptionCodes`, `redirectUrl`, `deepLinks`, `entitlementsToken` — passed to `onPurchase` and carried on the purchased `PaywallResult` as `checkout` (`handler.onDismiss` / `register()`'s return value)
- Local-only `checkoutCompleted` event, bridged to `SuperwallDelegate.onCheckoutCompleted(checkout, info)` — notification-only view of the same payload for logging / analytics; fires for every completed checkout (default handling or `onPurchase` override) before either acts on it
- Local-only `redemptionCodesReceived` event with purchase context, bridged to `SuperwallDelegate.onRedemptionCodesReceived`. Fires for claimed and unclaimed codes alike; `claimed` on the detail says which
- Public `sw.redeem(code)` — redeem a `redemption_…` code for the current user; seeds `customerInfo`, flips `subscriptionStatus` on success, fires `onWillRedeemLink` / `onDidRedeemLink`, and now also works with a custom `PurchaseController`
- Four request headers the native SDKs already send: `X-Static-Config-Build-Id` (build id of the config in hand), `X-Request-Id` (fresh per request, for tracing a report back to one call), `X-Retry-Count` (config-fetch attempt), and `X-Entitlements` (comma-joined active entitlement ids)

### Fixed

- The paywall init payload now sends the paywall's database id (parsed from `paywall_responses[].id`, exposed as `PaywallInfo.databaseId`) as `paywallId`, keeping `paywallIdentifier` as the slug — matching what the native SDKs send; configs without the field fall back to the slug
- Request headers now match the native SDKs, so backend audience filters actually match web traffic: `X-Device-Interface-Style` sends `Light`/`Dark` (was lowercase), `X-Device-Locale` sends the POSIX form `en_US` (was BCP-47 `en-US`), and `X-Platform` sends `web` (was `Web`, which also disagreed with the `web` the paywall iframe sent)
- `X-Is-Sandbox` no longer reports which API host is configured. It now reports whether purchases are non-real — defaulting to the SDK's test-mode state and overridable via `options.isSandbox` for apps on Stripe test keys
- `X-Platform-Wrapper` is configurable via `options.platformWrapper` (default `"Web"`); `@superwall/paywalls-react` now identifies itself as `"React"`
- `post_checkout_complete` field names now match the wire (`transaction_data` / `redirect_url`, snake_case inner keys), so transaction enrichment is actually read
- `sw.redeem()` resolves an INVALID code as `{ type: "invalid", code }` instead of stuffing an `error` field into the invalid variant

## 0.2.9 — 2026-09-18

### Fixed

- Allow SDK readiness to complete without waiting for analytics uploads or paywall preloading. Analytics remain ordered and support page-exit delivery.
- Apply user attributes set inside a paywall to the SDK user object, React state, delegate callbacks, and local `user_attributes` events without sending duplicate analytics.
- Persist user attributes across page reloads. Reset clears stored attributes, and switching from one identified user to another clears the previous user's attributes.

## 0.2.8 — 2026-09-16

### Changed

- Bump `@superwall/superscript` to 1.0.16.

### Added

- `PaywallInfo.databaseId`: the paywall's numeric database id from the static config, alongside the `identifier` slug.
- `PaywallPresenter.tracksLifecycleEvents`: set by the browser presenter so the SDK doesn't report lifecycle events the paywall iframe already sends.

### Fixed

- Send analytics attribution in the fields the dashboard reads (`$experiment_id`, `$variant_id`, `$paywall_id`, `$presented_by_event_name`, vendor id), for both SDK events and events from the paywall iframe. Campaign matched users, audience/placement charts and flow analytics were empty for Web SDK paywalls.
- Stop sending `trigger_fire`, `paywall_open`, `paywall_close` and checkout `transaction_start` / `transaction_abandon` twice when the paywall iframe already reports them.
- Fill `vendorId` / `deviceId` in the device attributes handed to the paywall iframe, so its `device_attributes` event carries them like the native SDKs do.

## 0.2.7 — 2026-08-25

### Fixed

- Fix CORS issues by pointing to direct worker route
- Send the real SDK version as `sdkVersion` / `sdkVersionPadded` (was a hardcoded `0.0.0`), padded to the platform's 3-digit convention

## 0.2.6 — 2026-08-19

### Fixed

- Ensure that in release builds no-cache is used to ensure config invalidation occurs

## 0.2.5

- Fix rejections, update README.
