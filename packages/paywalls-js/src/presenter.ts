// Public PaywallPresenter contract. Core calls into a presenter to display a
// paywall; the default browser presenter renders an iframe overlay, but
// consumers can supply any implementation.

import type {
  JsonValue,
  CheckoutCompletion,
  CustomCallback,
  CustomCallbackResult,
  PaywallInfo,
  PaywallResult,
  PlacementParams,
  Product,
  PurchaseResult,
  RestorationResult,
} from "./types.ts";
import type { AllSuperwallEvents } from "./events.ts";
import type { Readable } from "./signal.ts";

/** Forward an event from inside the presenter into the SDK's event bus.
 *  Covers both wire-bound (SuperwallEventMap) and local-only events
 *  (LocalSuperwallEventMap, e.g. paywallWillOpenURL, paywallWillOpenDeepLink). */
export type SuperwallEventEmit = <K extends keyof AllSuperwallEvents>(
  name: K,
  detail: AllSuperwallEvents[K],
  /** `wireEmit: false` skips the collector POST (listeners + delegate still
   *  fire) — for events the paywall iframe already sends itself. */
  opts?: { wireEmit?: boolean },
) => void;

export interface PresentationContext {
  readonly placement: string;
  readonly params: PlacementParams;
  /** Aborts when the SDK gives up on the presentation (timeout, dismiss,
   *  dispose). Presenters should clean up and reject. */
  readonly signal: AbortSignal;
  /** Forward paywall events into the public bus. */
  readonly emit: SuperwallEventEmit;
  /** Internal: the paywall iframe closed itself and already sent
   *  `paywall_close` to the collector, so the SDK must not send it again. */
  readonly onPaywallTrackedClose?: () => void;
  /** User attributes snapshot at present-time. Forwarded into the paywall's
   *  `template_variables.user`. */
  readonly user?: Record<string, unknown>;
  /** Device attributes snapshot at present-time. Forwarded into
   *  `template_variables.device`. */
  readonly device?: Record<string, unknown>;
  /** Internal: forward `stripe_checkout_*` and `post_checkout_complete`
   *  postMessages from the paywall iframe to the SDK's purchase pipeline.
   *  NOT a public consumer event — the SDK routes these into the active
   *  `PurchaseController`. */
  readonly onPurchaseEvent?: (event: PaywallPurchaseEvent) => void;
  /** Internal: merge attributes set inside the paywall into the host's
   *  user attributes. */
  readonly onUserAttributesUpdate?: (attributes: Record<string, JsonValue>) => void;
  /** Answer a paywall `request_callback`. Set only when the caller passed
   *  `handler.onCustomCallback`; never rejects (a throwing handler resolves
   *  `failure`). When absent, presenters reply `failure` — same as the
   *  mobile SDKs with no handler registered. */
  readonly onCustomCallback?: (callback: CustomCallback) => Promise<CustomCallbackResult>;
  /** Internal: the SDK owns what happens after `post_checkout_complete` —
   *  its default handling, or the developer's `handler.onPurchase` — including
   *  tearing the overlay down (the paywall no longer posts `close` after a
   *  purchase). When set, the presenter keeps the paywall up after forwarding
   *  the `postCheckout` event and resolves `purchased` on the next
   *  `dismiss()` / close. When absent it closes itself. */
  readonly ownsCheckoutTeardown?: boolean;
  /** Set only when the developer installed their own `PurchaseController`
   *  (`createSuperwall({ purchaseController })`): it then replaces the
   *  paywall's built-in checkout entirely. The presenter calls this for the
   *  paywall's `purchase` message and reports the outcome back to the
   *  paywall. Never rejects — a throwing controller resolves `failed`. The
   *  answer carries the `customTransactionId` the controller was given, to
   *  report on `transaction_complete`. */
  readonly purchase?: (
    product: Product,
  ) => Promise<PurchaseResult & { readonly customTransactionId?: string }>;
  /** Set together with `purchase`: the paywall's `restore` message runs the
   *  developer's `restorePurchases()`. The SDK publishes the `restore_*`
   *  events itself, so the presenter must not. Never rejects. */
  readonly restore?: () => Promise<RestorationResult>;
  /** Bootstrap params injected into the iframe URL so the paywall's SSR
   *  loader can mint the placement token + identify the host. Forwarded
   *  verbatim by the default browser presenter; custom presenters can
   *  ignore this. */
  readonly bootstrap?: PaywallBootstrap;
  /** Pre-built payload for the iframe's `#init=<base64>` hash. SDK builds
   *  it in `register()` (where decision + identity + user/device attrs +
   *  placement context are all known); presenter is responsible only for
   *  base64-encoding and appending. When absent, presenter falls back to
   *  building a minimal shape from `bootstrap` (legacy path / tests). */
  readonly initPayload?: Record<string, unknown>;
  /** Whether the SDK is in test mode for this presentation (derived from
   *  `options.testModeBehavior`). The browser presenter uses it to set
   *  `debug=true` on the iframe URL and to intercept purchase clicks with
   *  the test-purchase shim instead of real checkout. */
  readonly testMode?: boolean;
}

// ---------------------------------------------------------------------------
// Custom (developer-rendered) paywall contract
// ---------------------------------------------------------------------------
//
// `register({ paywall })` hands the SDK a renderer instead of using the
// default iframe presenter. The SDK still runs the full trigger pipeline
// (rules / holdout / assignment / gating / analytics) and fires identical
// lifecycle events; the developer only supplies UI + drives a controller.
// The renderer is environment-agnostic — it receives plain data + callbacks,
// so it works from vanilla JS, a framework wrapper (see
// `@superwall/paywalls-react`'s `SuperwallCustomPaywall`), or even a
// server-side log. Mirrors the Android `SuperwallCustomPaywall` composable.

/** Transaction phase surfaced to a custom paywall renderer. */
export type CustomPaywallTransactionPhase =
  | { readonly phase: "idle" }
  | { readonly phase: "purchasing"; readonly product: Product }
  | { readonly phase: "failed"; readonly error: Error; readonly product?: Product };

/** Restoration phase surfaced to a custom paywall renderer. */
export type CustomPaywallRestorationPhase =
  | { readonly phase: "idle" }
  | { readonly phase: "restoring" }
  | { readonly phase: "failed"; readonly error: Error };

/** Reactive state a custom paywall renderer reads. */
export interface CustomPaywallState {
  /** Resolved products for this paywall, from config. */
  readonly products: ReadonlyArray<Product>;
  readonly transaction: CustomPaywallTransactionPhase;
  readonly restoration: CustomPaywallRestorationPhase;
  readonly paywallInfo: PaywallInfo;
}

/** Imperative handle a custom paywall renderer drives. All three converge on
 *  the SDK's single guarded dismiss, so lifecycle events fire exactly once. */
export interface CustomPaywallController {
  /** Start a purchase with full Superwall attribution. Routes through the
   *  active `PurchaseController`. On web there is no native billing, so the
   *  controller must actually initiate checkout (the default iframe flow, or
   *  a consumer-supplied `PurchaseController`); with the default automatic
   *  controller and no iframe, `buy` resolves only once a checkout completes
   *  elsewhere. */
  buy(product: Product): Promise<void>;
  /** Start a restore. Routes through the active `PurchaseController`. */
  restore(): Promise<void>;
  /** Dismiss the paywall. Resolves the in-flight `register()` with the last
   *  result, or `declined` if the user never purchased. */
  close(reason?: string): void;
}

/** What the SDK hands a custom paywall renderer when it decides to present.
 *  `state` is a `Readable` so framework wrappers can subscribe + re-render. */
export interface CustomPaywallMount {
  readonly state: Readable<CustomPaywallState>;
  readonly controller: CustomPaywallController;
}

/** Developer-supplied renderer. Invoked once when the SDK presents; may
 *  return a teardown callback run on dismiss (unmount DOM / React root). */
export type CustomPaywallRenderer = (
  mount: CustomPaywallMount,
) => void | (() => void);

/** Identity + host context passed via iframe URL params to the paywall SSR
 *  loader. `clientSurface=web-sdk` is the switch the paywall server uses to
 *  route us to the new "post_checkout_complete via postMessage" branch
 *  instead of the legacy `window.location.href` redirect. */
export interface PaywallBootstrap {
  readonly apiKey: string;
  /** Defaults to `aliasId` when the user is anonymous so the BE always has a
   *  stable identifier. */
  readonly appUserId?: string;
  readonly aliasId?: string;
  readonly email?: string;
  /** Raw vendor UUID. The BE's `deviceId` field expects the unhashed value. */
  readonly deviceId?: string;
  readonly hostOrigin?: string;
  /** Where the user goes if they bail. Defaults to `window.location.href`.
   *  Validated server-side against the per-app `allowedOrigins` artifact. */
  readonly cancelUrl?: string;
  /** Full origin (scheme + host) of the Superwall API. Threaded into the
   *  iframe's `#init=` hash so the in-iframe controller knows where to POST
   *  `/api/checkout/initiate`. Tracks `networkEnvironment`. */
  readonly apiBase: string;
  /** Full origin of the events collector. Threaded into the same hash. */
  readonly collector: string;
  readonly sdkVersion: string;
  readonly clientSurface: "web-sdk";
  /** Developer Stripe metadata from `register({ stripeMetadata })`, already
   *  validated. STRIPE apps read it from the `_sw_stripe_metadata` URL
   *  param; WEBAPP apps from `checkoutContext.stripeMetadata` in `#init=`. */
  readonly stripeMetadata?: Readonly<Record<string, string>>;
}

/** Purchase lifecycle messages emitted by the paywall iframe's
 *  WebCheckoutController. Routed internally to the PurchaseController; not
 *  surfaced as public SDK events. */
export type PaywallPurchaseEvent =
  | { type: "start"; productId: string }
  | { type: "submit"; productId: string }
  | {
      type: "complete";
      productId: string;
      sessionId?: string;
      entitlements?: ReadonlyArray<{ id: string; productIds?: string[] }>;
    }
  | { type: "fail"; productId: string; error?: string }
  | { type: "abandon"; productId: string }
  /** Terminal "checkout + server-side post-checkout work is done" signal.
   *  Replaces `complete` as the resolution trigger when the paywall is on
   *  the `client_surface=web-sdk` branch. The presenter resolves the
   *  active purchase promise here; `complete` is kept as an in-flight
   *  signal but is NOT terminal. */
  | { type: "postCheckout"; productId: string; checkout: CheckoutCompletion };

export interface PaywallPresenter {
  /** Show the paywall; resolves when the user dismisses it. Single-paywall
   *  invariant: never called while a previous call hasn't resolved. */
  present(
    info: PaywallInfo,
    ctx: PresentationContext,
  ): Promise<PaywallResult>;

  /** Force-dismiss the active paywall; the in-flight `present` should resolve. */
  dismiss(reason?: string): void;

  /** Optional: forward a Stripe promotion-code redeem to the presented paywall
   *  over the message bridge. An empty string clears a previously applied
   *  discount. Fire-and-forget — the paywall replies asynchronously with a
   *  `discount_redemption_result` message, which the presenter surfaces via
   *  `ctx.emit` as `discount_redeem_complete` / `discount_redeem_fail`. The
   *  presenter is responsible for queuing a redeem issued before the paywall
   *  signals it's ready and flushing it once ready. No-op for presenters
   *  without a live message channel (custom renderers, overrides); the SDK
   *  rejects `redeemDiscount()` when this is absent.
   *
   *  `onPosted` (if given) MUST be called at the moment the code is actually
   *  written to the iframe — immediately when already ready, or on flush when
   *  a pre-ready redeem was queued. The SDK arms its redeem timeout from this
   *  callback so a slow iframe load doesn't time out a still-queued code. */
  redeemDiscount?(code: string, onPosted?: () => void): void;

  /** Optional: warm a paywall before it's needed. Resolve `false` when it
   *  wasn't warmed (cancelled, timed out) so the SDK may try it again later;
   *  any other value counts as warmed. */
  preload?(info: PaywallInfo): Promise<boolean | void>;

  /** True when the presented paywall reports its own lifecycle analytics to
   *  the collector — `trigger_fire` (present), `paywall_open`, `paywall_close`
   *  from its close button, and checkout `transaction_start` /
   *  `transaction_abandon`. The SDK then dispatches those events to local
   *  listeners only, so they aren't counted twice. Set by the default browser
   *  presenter; leave unset for custom UIs, which rely on the SDK to report. */
  readonly tracksLifecycleEvents?: boolean;
}

// Re-export for consumers building custom survey UIs.
export type {
  SurveyAnswer,
  SurveyPresenter,
  SurveyPresenterOutcome,
} from "./internal/survey.ts";
