// Public Superwall instance + factory. Internals run on Effect (services +
// Layer + ManagedRuntime); one ManagedRuntime per instance so service state
// is shared across method calls. Public methods are thin Promise façades.

import { Array as Arr, Effect, Layer, ManagedRuntime, Match, Option, Stream } from "effect";
import { _clearDefault, _registerDefault } from "./default.ts";
import { SDK_VERSION } from "./version.ts";
import {
  DiscountError,
  NoPresenterRegisteredError,
  PaywallAlreadyPresentedError,
  PaywallNotAvailableError,
  PresenterError,
} from "./errors.ts";
import {
  SuperwallEventTarget,
  type AllSuperwallEvents,
  type SuperwallDelegate,
} from "./events.ts";
import type {
  CustomPaywallRenderer,
  PaywallPresenter,
  PresentationContext,
  SurveyPresenter,
} from "./presenter.ts";
import { createCustomPaywallPresenter } from "./internal/customPaywallPresenter.ts";
import { createPendingPurchaseStore } from "./internal/pendingPurchase.ts";
import { validateStripeMetadata, type StripeMetadata } from "./internal/stripeMetadata.ts";
import { presentSurveyIfAvailable } from "./internal/survey.ts";
import { asReadable, createSignal, type Readable } from "./signal.ts";
import {
  STORAGE_KEYS,
  type ConfigurationStatus,
  type ConfirmedAssignment,
  type DiscountRedemptionResult,
  type Entitlement,
  type RedemptionResult,
  type Experiment,
  type IdentityOptions,
  type IntegrationAttribute,
  type JsonValue,
  type LogLevel,
  type LogScope,
  type PartialSuperwallOptions,
  closeReasonShouldComplete,
  type PaywallCloseReason,
  type CheckoutCompletion,
  type CustomCallback,
  type CustomCallbackHandlers,
  type CustomCallbackResult,
  type PaywallInfo,
  type PaywallPresentationStyle,
  type PaywallResult,
  type PaywallSkippedReason,
  type PlacementParams,
  type PendingPurchase,
  type PendingPurchaseCompletion,
  type PurchaseContext,
  type PurchaseController,
  type PurchaseResult,
  type RestorationResult,
  type PresentationResult,
  type Product,
  type StorageAdapter,
  type SubscriptionStatus,
  type TriggerResult,
  type UserAttributes,
  type CustomerInfo,
} from "./types.ts";
import { asPresentationId, asStorageKey, type PresentationId } from "./internal/brands.ts";
import {
  EventBus,
  eventBusLayerWithTarget,
  type EventBusImpl,
} from "./internal/eventBus.ts";
import { Logger, loggerLayer } from "./internal/logger.ts";
import {
  ComputedProperties,
  computedPropertiesLayer,
} from "./internal/computed.ts";
import {
  ConfigService,
  configServiceLayer,
  extractEntitlementsByProductId,
  extractEntitlementsByReferenceName,
  type ConfigServiceImpl,
  type ConfigState,
} from "./internal/config.ts";
import {
  AudienceEvaluator,
  audienceEvaluatorLayer,
} from "./internal/audience.ts";
import {
  AssignmentService,
  assignmentServiceLayer,
  type AssignmentServiceImpl,
} from "./internal/assignments.ts";
import {
  IdentityPending,
  IdentityService,
  identityWithStorage,
  type IdentitySnapshot,
  type IdentitySeed,
} from "./internal/identity.ts";
import {
  isSandbox,
  networkServiceLayer,
  NetworkService,
  resolveHosts,
  type NetworkConfig,
} from "./internal/network.ts";
import {
  buildDeviceAttributes,
  type DeviceAttributesInput,
} from "./internal/deviceAttributes.ts";
import {
  attributionToRecord,
  collectCurrentAttribution,
  mergeFirstTouch,
  parseStoredAttribution,
} from "./internal/attributionAttributes.ts";
import { randomUuid } from "./internal/uuid.ts";
import {
  encodeSlice,
  experimentSliceFields,
  PAYWALL_AUDIENCE_KEYS,
  paywallSliceFields,
  PLACEMENT_PARAMS_AUDIENCE_KEYS,
  PRESENTMENT_AUDIENCE_KEYS,
} from "./internal/analyticsParams.ts";
import { createMemoryStorage, StorageService } from "./internal/storage.ts";
// Safe to import statically — DOM access is `typeof`-guarded, no top-level use.
import { createBrowserStorage } from "./browser/storage.ts";
import { translateInternalError } from "./internal/translate.ts";
import {
  RedemptionService,
  redemptionServiceLayer,
  RedeemType,
  subscriptionStatusFromEntitlements,
  type RedemptionServiceImpl,
} from "./internal/redemption.ts";
import {
  createAutomaticPurchaseController,
  type RedemptionOutcome,
} from "./internal/automaticPurchaseController.ts";
import {
  applyCheckoutEntitlements,
  type PostCheckoutDeps,
} from "./internal/postCheckout.ts";
import type { PaywallPurchaseEvent } from "./presenter.ts";

// ---------------------------------------------------------------------------
// Paywall worker hosts
// ---------------------------------------------------------------------------

// The iframe controller resolves every WEBAPP endpoint against `apiBase`
// (`/api/checkout/*`, `/api/proxy/events`, `/api/products/variables`,
// `/api/post-checkout-redirect`). Those routes exist only on the
// web-paywall-app worker's zones — the config API (`hosts.base`) does not
// serve or CORS-allow them — so the worker host is fixed per environment
// rather than configurable through NetworkEnvironment. Custom environments
// use the production worker, consistent with isSandbox treating them as
// production.
const PAYWALL_WORKER_HOSTS = {
  release: "web-api.superwall.app",
  releaseCandidate: "web-api.superwallbeta.app",
  developer: "web-api.superwallapp.dev",
} as const;

export const resolvePaywallWorkerHost = (
  env: import("./types.ts").NetworkEnvironment,
): string => (typeof env === "string" ? PAYWALL_WORKER_HOSTS[env] : PAYWALL_WORKER_HOSTS.release);

// ---------------------------------------------------------------------------
// Public namespace shapes
// ---------------------------------------------------------------------------

export interface UserNamespace {
  readonly id: Readable<string>;
  readonly aliasId: Readable<string>;
  readonly effectiveId: Readable<string>;
  readonly isLoggedIn: Readable<boolean>;
  readonly attributes: Readable<UserAttributes>;
  readonly integrationAttributes: Readable<
    Partial<Record<IntegrationAttribute, string>>
  >;
  identify(userId: string, opts?: IdentityOptions): Promise<void>;
  signOut(): Promise<void>;
  setAttributes(attrs: Partial<UserAttributes>): void;
  setIntegrationAttribute(
    attr: IntegrationAttribute,
    value: string | null,
  ): void;
  setIntegrationAttributes(
    attrs: Partial<Record<IntegrationAttribute, string | null>>,
  ): void;
}

/** Per-call callbacks for `register` — fire only for this one call. */
export interface PaywallPresentationHandler {
  onPresent?(info: PaywallInfo): void;
  onDismiss?(info: PaywallInfo, result: PaywallResult): void;
  /**
   * Take over what happens when a web checkout completes. Supplying this
   * REPLACES the SDK's default handling entirely — the SDK will not apply
   * entitlements, redeem codes or close the paywall.
   * The paywall itself is inert after checkout, so the overlay stays up (and
   * `register()` stays pending) until you call `sw.dismiss()`; the result
   * then resolves as `purchased`, carrying the same `checkout`.
   *
   * Built for buy-on-web, redeem-in-app: `checkout.redemptionCodes` are
   * unspent (`{ code, claimed }`), so show them, or hand `checkout.deepLinks.ios` / `.android`
   * to an "Open in app" button. To grant access on the web yourself, call
   * `sw.redeem(code)` when `checkout.claimed` is `false`, or
   * `sw.purchases.refreshCustomerInfo()` when it's `true`.
   *
   * Calling `sw.dismiss()` right here, synchronously, is fine.
   *
   * Without it, the default: when `claimed`, apply `entitlementsToken` +
   * grant / refresh entitlements; then close the paywall and fire
   * `onDismiss`. The SDK never redeems the codes and never navigates — the
   * codes and `checkout.redirectUrl` are yours, here or from `onDismiss`.
   */
  onPurchase?(info: PaywallInfo, checkout: CheckoutCompletion): void | Promise<void>;
  onError?(error: Error): void;
  onSkip?(reason: PaywallSkippedReason): void;
  /**
   * Answer custom callbacks the paywall requests (a paywall action that waits
   * on your app, e.g. validating a code). Resolve `{ status, data? }`; the
   * paywall runs its onSuccess / onFailure branch and can read `data`.
   * Without this, or if it throws, the paywall receives `failure`. Same
   * contract as the mobile SDKs' `onCustomCallback`. Callbacks with an
   * entry in `customCallbacks` go there instead.
   */
  onCustomCallback?(
    callback: CustomCallback,
  ): CustomCallbackResult | Promise<CustomCallbackResult>;
  /**
   * Typed per-name handlers for the callbacks declared on the
   * `CustomCallbacks` augmentation. Checked before `onCustomCallback`, which
   * stays the catch-all for names not listed here. Types aren't runtime
   * validation: the paywall's callback names and variables come from the
   * editor and can drift from your declaration.
   */
  customCallbacks?: CustomCallbackHandlers;
}

export interface RegisterPlacementArgs {
  placement: string;
  params?: PlacementParams;
  handler?: PaywallPresentationHandler;
  /** Runs when the user is entitled OR the resolved paywall was non-gated
   *  and skipped/dismissed without purchase. */
  feature?: () => void | Promise<void>;
  /** Per-call overrides applied before the presenter mounts the iframe.
   *  Fields are individually optional; unset ones fall back to the
   *  paywall's config. */
  overrides?: PaywallOverrides;
  /** Full presenter override for this call. Bypasses the default browser
   *  iframe presenter entirely. Highest precedence. */
  presenter?: PaywallPresenter;
  /** Render your own paywall UI instead of the default iframe. The SDK
   *  still runs the full trigger pipeline + fires identical lifecycle
   *  events; you supply UI and drive `controller.buy/restore/close`.
   *  Mirrors Android's `SuperwallCustomPaywall`. Ignored when `presenter`
   *  is also set. See `@superwall/paywalls-react`'s `SuperwallCustomPaywall`
   *  for the React wrapper. */
  paywall?: CustomPaywallRenderer;
  /**
   * Your own Stripe metadata for a checkout started from this paywall. It
   * lands on the Checkout Session and the subscription, on every payment
   * path (hosted Checkout, embedded, card form, Apple Pay).
   *
   * Limits: at most 10 keys; keys 1–40 characters and not starting with
   * `_sw_`; string values up to 500 characters. A violation returns
   * `{ type: "error", error: InvalidStripeMetadataError }` (and calls
   * `handler.onError`) before anything is presented.
   *
   * On a key clash, Superwall's `_sw_*` keys and the app's user-ID metadata
   * field win over these, and these win over a checkout config's metadata
   * or the paywall editor's custom metadata.
   *
   * It travels through the browser, so a buyer can edit it — don't grant
   * access based on it.
   */
  stripeMetadata?: StripeMetadata;
}

export interface PaywallOverrides {
  /** Replace the paywall's `presentation_style_v3` for this call. */
  presentationStyle?: PaywallPresentationStyle;
}

export type RegisterPlacementResult =
  | { type: "presented"; info: PaywallInfo; result: PaywallResult }
  | { type: "skipped"; reason: PaywallSkippedReason }
  | { type: "error"; error: Error };

export interface PlacementsNamespace {
  getPresentationResult(
    placement: string,
    params?: PlacementParams,
  ): Promise<PresentationResult>;
  /** Returns the locally-cached `ConfirmedAssignment[]`. Pure read; no
   *  network. Useful for analytics integrations that want to observe
   *  variant rollout without forcing a confirm round-trip. */
  getAssignments(): Promise<ConfirmedAssignment[]>;
  /** POST every cached assignment to the backend (idempotent) and return
   *  the same set. Use when you want the BE's view of `confirmed_at` to
   *  catch up — analytics pipelines often gate on that. */
  confirmAllAssignments(): Promise<ConfirmedAssignment[]>;
  preloadAll(): Promise<void>;
  preloadFor(placementNames: string[]): Promise<void>;
}

export interface PurchasesNamespace {
  restore(): Promise<void>;
  /** Force a `/entitlements` read and reconcile `customerInfo`,
   *  `entitlementsToken` and `subscriptionStatus` from it. Resolves with the
   *  updated `CustomerInfo` snapshot; a failed read leaves prior state intact
   *  (resolves with the existing snapshot, `null` if none yet). */
  refreshCustomerInfo(): Promise<CustomerInfo | null>;
  setSubscriptionStatus(s: SubscriptionStatus): void;
  /** Catalog products from the parsed config. Empty array pre-configure
   *  or when the static_config carries no products. */
  getProducts(): Promise<Product[]>;
  /** Snapshot of the current customer info signal value. Convenience for
   *  consumers that prefer Promise/method calls over signal subscription. */
  getCustomerInfo(): Promise<CustomerInfo | null>;
  /** Current Superwall-signed entitlements token (`null` if none yet). Send it
   *  to your backend and verify with `@superwall/verify`'s `verifyEntitlements`
   *  for a stateless, offline entitlement check. Refreshed from each
   *  `/entitlements` read — every ~10 min of foreground time, on tab refocus,
   *  and after purchase / restore / identify — comfortably inside the token's
   *  1h `exp`. Best-effort: `null` when the backend isn't issuing tokens. For
   *  reactive reads, see `sw.entitlementsToken`. */
  getEntitlementsToken(): string | null;
  /**
   * The purchase your `PurchaseController` handed off, if one is waiting:
   * it answered `pending`, or the page navigated away (a redirect to a hosted
   * checkout or billing portal) before it answered. `null` when there is
   * none, or it is older than 24 hours. Survives the navigation, so call it
   * on the page the buyer returns to.
   */
  getPendingPurchase(): Promise<PendingPurchase | null>;
  /**
   * Report the handed-off purchase as paid: fires `transaction_complete` and
   * `subscription_start` with the paywall, placement and experiment it
   * started from, then forgets it. Call it on your checkout's success page,
   * once you know the payment went through. Resolves with the purchase, or
   * `null` when there was none (so calling it twice reports once).
   *
   * The event carries the purchase's `customTransactionId` as its original
   * transaction, so the sale your server reports with that id is attributed
   * to this paywall. It carries no amount: revenue only ever comes from your
   * server. Pass `details` if the buyer ended up with a different product
   * than the one whose button was tapped.
   *
   * It doesn't grant access — report that with `setSubscriptionStatus`.
   */
  completePendingPurchase(
    details?: PendingPurchaseCompletion,
  ): Promise<PendingPurchase | null>;
  /**
   * Report the handed-off purchase as given up: fires `transaction_abandon`,
   * then forgets it. Call it on your checkout's cancel page. Resolves with
   * the purchase, or `null` when there was none.
   */
  abandonPendingPurchase(): Promise<PendingPurchase | null>;
  // `purchase(product)` is deliberately absent: under the default
  // automaticPurchaseController it only resolves while a paywall is presenting
  // and the user completes Stripe checkout in parallel, so standalone it does
  // nothing useful. The internal `directPurchase` serves the custom-paywall
  // render path.
}

export interface EntitlementsNamespace {
  /** Currently-active entitlements — derived from `subscriptionStatus`. */
  readonly active: Readable<Entitlement[]>;
  /** Lapsed/expired entitlements the server still knows about — derived from
   *  the last `/entitlements` read (`customerInfo`). Empty until the first
   *  read lands. */
  readonly inactive: Readable<Entitlement[]>;
  /** Union of `active` + `inactive` (active wins on id collisions). */
  readonly all: Readable<Entitlement[]>;
  byProductIds(ids: string[]): Entitlement[];
}

/** Handle to the paywall currently on screen. Obtained via `sw.activePaywall`
 *  (a `Readable`; `null` when nothing is presented, so a null check is the
 *  natural "is a paywall up?" guard). Carries the presented paywall's `info`
 *  plus Stripe promotion-code controls. */
export interface ActivePaywall {
  /** The presented paywall's info, captured at present time. */
  readonly info: PaywallInfo;
  /**
   * Apply a Stripe promotion code to the presented paywall. Validates the code
   * against the checkout backend, re-prices the paywall's Stripe products, and
   * forwards the code to every subsequently created Stripe **web** checkout
   * session (cached/prefetched sessions are rebuilt automatically).
   *
   * Resolves when the paywall replies with a matching result, or after ~10s
   * with `{ valid: false, reason: "timeout" }` (the paywall does not reply when
   * it has no Stripe products loaded). Issuing a second `redeemDiscount` while
   * one is in flight supersedes the older call, which settles with
   * `{ valid: false, reason: "superseded" }` rather than hanging.
   *
   * Rejects with a `DiscountError` for an empty code (use `clearDiscount()`),
   * when no paywall is presented, or when the active presenter has no message
   * channel (only the default browser paywall supports discounts).
   *
   * Scope: Stripe web checkout only — native/StoreKit purchases are never
   * affected, and Apple Pay is automatically bypassed while a discount is
   * applied. The discount does NOT survive dismissal: re-call after each
   * presentation.
   */
  redeemDiscount(code: string): Promise<DiscountRedemptionResult>;
  /** Remove an applied discount (restores prices, re-enables Apple Pay).
   *  Fire-and-forget: the paywall sends no acknowledgment for the clear path,
   *  so this returns immediately and settles any in-flight `redeemDiscount()`
   *  as superseded. */
  clearDiscount(): void;
}

export interface Superwall {
  readonly apiKey: string;
  readonly ready: Promise<void>;
  readonly isConfigured: Readable<boolean>;
  readonly configurationStatus: Readable<ConfigurationStatus>;

  readonly user: UserNamespace;
  readonly placements: PlacementsNamespace;

  /** Evaluate a placement against current config + audience rules and, if
   *  the user matches a paywall variant, present the paywall. Top-level
   *  primary entry point — mirrors `Superwall.shared.register(...)` on
   *  iOS / Android. Skipped reasons (no audience match, holdout, already
   *  entitled, etc.) surface in the return value without throwing. */
  register(args: RegisterPlacementArgs): Promise<RegisterPlacementResult>;
  readonly purchases: PurchasesNamespace;
  readonly entitlements: EntitlementsNamespace;

  /**
   * Redeem a Superwall redemption code (`redemption_…`) for the current user.
   * Codes come from a completed web checkout — via `handler.onPurchase`, the
   * purchased `PaywallResult`'s `checkout`, the `redemptionCodesReceived`
   * event, or your own channel — and from web checkout links. Pass the code
   * verbatim, prefix included. The SDK never redeems a checkout's codes on
   * its own — this is how you do it.
   *
   * On success the code's purchase attaches to the current user:
   * `customerInfo` is seeded from the response and `subscriptionStatus`
   * flips to ACTIVE when entitlements were granted. Fires the
   * `onWillRedeemLink` / `onDidRedeemLink` delegate callbacks; never throws —
   * failures resolve as `{ type: "error" | "expired" | "invalid" }`.
   *
   * A returning `?code=redemption_…` URL is still redeemed automatically at
   * configure time; call this only for codes you receive some other way.
   */
  redeem(code: string): Promise<RedemptionResult>;

  readonly subscriptionStatus: Readable<SubscriptionStatus>;
  readonly customerInfo: Readable<CustomerInfo | null>;
  /** Reactive view of the current Superwall-signed entitlements token (`null`
   *  until one is issued). Forward it to your backend and verify offline with
   *  `@superwall/verify`. See `purchases.getEntitlementsToken()` for a snapshot
   *  read. */
  readonly entitlementsToken: Readable<string | null>;
  readonly latestPaywallInfo: Readable<PaywallInfo | null>;
  readonly isPaywallPresented: Readable<boolean>;
  /** The paywall currently on screen, or `null` when none is presented.
   *  Reactive — subscribe to observe present/dismiss. Carries the paywall's
   *  `info` plus Stripe discount controls (`redeemDiscount` / `clearDiscount`). */
  readonly activePaywall: Readable<ActivePaywall | null>;

  readonly events: SuperwallEventTarget;

  readonly logLevel: Readable<LogLevel>;
  readonly locale: Readable<string | null>;

  setLogLevel(level: LogLevel): void;
  setLocale(locale: string | null): void;
  setDelegate(delegate: SuperwallDelegate | null): void;
  /**
   * Force the SDK's reported interface style to `"light"` or `"dark"`,
   * overriding the automatic `prefers-color-scheme` detection used for the
   * `X-Device-Interface-Style` header and threaded into paywall templates.
   * Pass `null` to clear the override and revert to system.
   */
  setInterfaceStyle(style: "light" | "dark" | null): void;

  /**
   * Track a custom analytics event. Mirrors the Segment `track()` API — the
   * event name is sent as-is to the collector and dispatched on `sw.events`
   * so listeners can subscribe by name directly.
   */
  track(event: string, properties?: Record<string, JsonValue>): void;

  /**
   * Track a page or screen view. Automatically captures `url`, `path`,
   * `referrer`, `title`, and `search` from the browser; merge extra data
   * via `properties`. Call on every SPA route change to drive page-level
   * audience rules.
   */
  page(name?: string, properties?: Record<string, JsonValue>): void;

  reset(): Promise<void>;
  /**
   * Force-close the active paywall. Optionally record *why* — surfaces on
   * `paywall_close` event params + `PaywallInfo.closeReason`.
   *
   * Default: `"systemLogic"` (programmatic close after some app event).
   * Use `"manualClose"` when the user dismissed via your own UI affordance.
   * `"forNextPaywall"` short-circuits the feature block because another
   * paywall is queued. `"webViewFailedToLoad"` is for iframe load errors.
   */
  dismiss(reason?: PaywallCloseReason): void;

  /** Re-fetch static config and re-run eager assignment. Re-entrancy-safe:
   *  concurrent calls share the in-flight transition. */
  refreshConfiguration(): Promise<void>;

  /** Tear down the runtime. Idempotent; the instance is unusable after. */
  dispose(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Factory options
// ---------------------------------------------------------------------------

export interface CreateSuperwallOptions {
  apiKey: string;
  options?: PartialSuperwallOptions;
  delegate?: SuperwallDelegate;
  storage?: StorageAdapter;
  /** Optional renderer for post-paywall surveys. Absent ⇒ the SDK skips
   *  survey presentation (the assignment key is still consumed so the
   *  user isn't pestered with the same survey twice on revisit). The
   *  browser default lives in `@superwall/paywalls-js/browser`
   *  (`createBrowserSurveyPresenter`). */
  surveyPresenter?: SurveyPresenter;
  identity?: {
    aliasId?: string;
    appUserId?: string;
    vendorId?: string;
    vendorIdProvider?: () => Promise<string> | string;
  };
  /** Test override for `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Override the default Stripe + redemption controller. Absent ⇒ SDK
   *  uses `automaticPurchaseController()` which handles the standard
   *  paywall checkout flow + ?code= redemption + web_entitlements polling. */
  purchaseController?: PurchaseController;
}

// ---------------------------------------------------------------------------
// Subscription status equality — dedupes `subscriptionStatus_didChange`
// when nothing actually changed (e.g. the 60s entitlements poll re-applies
// the same set). Compares status tag + sorted active entitlement ids.
// ---------------------------------------------------------------------------

const subscriptionStatusEqual = (
  a: import("./types.ts").SubscriptionStatus,
  b: import("./types.ts").SubscriptionStatus,
): boolean => {
  if (a.status !== b.status) return false;
  if (a.status !== "ACTIVE" || b.status !== "ACTIVE") return true;
  if (a.entitlements.length !== b.entitlements.length) return false;
  const idsA = a.entitlements.map((e) => `${e.id}:${e.isActive ? 1 : 0}`).sort();
  const idsB = b.entitlements.map((e) => `${e.id}:${e.isActive ? 1 : 0}`).sort();
  for (let i = 0; i < idsA.length; i++) {
    if (idsA[i] !== idsB[i]) return false;
  }
  return true;
};

/** Advertised in the device `capabilities` when the developer installed
 *  their own `PurchaseController`. */
export const EXTERNAL_PURCHASE_CONTROLLER_CAPABILITY = "external_purchase_controller";

// ---------------------------------------------------------------------------
// Iframe init payload builder
// ---------------------------------------------------------------------------

interface InitPayloadInput {
  info: PaywallInfo;
  placement: string;
  params: PlacementParams;
  decision: {
    kind: "paywall";
    experiment: Experiment;
  };
  application: { name?: string; iconUrl?: string } | undefined;
  bootstrap: {
    apiKey: string;
    sdkVersion: string;
    collector: string;
    apiBase: string;
    clientSurface: "web-sdk";
    hostOrigin?: string;
    cancelUrl?: string;
  };
  /** Already validated (see `validateStripeMetadata`); omitted when empty. */
  stripeMetadata?: Record<string, string>;
  aliasId: string | undefined;
  appUserId: string | undefined;
  deviceId: string | undefined;
  vendorId: string | undefined;
  email: string | undefined;
  userAttributes: Record<string, unknown>;
  deviceAttributes: Record<string, unknown>;
}


/** Build the `#init=` payload for the paywall iframe. Shape per
 *  `packages/web-paywalls/src/schema/controller.ts` +
 *  `apps/subscriptions-api/src/schema/CheckoutContext.ts:InitializationPropsSchema`.
 *  Many fields are optional with `?? null` / `?? ""` fallbacks because the
 *  controller's destructure is non-defensive (missing required fields
 *  crash on boot). Products are forwarded raw with `resolveVariables: true`
 *  so the server resolves per-locale `ProductVariables` instead of the SDK. */
export const buildInitPayload = (input: InitPayloadInput): Record<string, unknown> => {
  const {
    info,
    placement,
    params,
    decision,
    application,
    bootstrap,
    aliasId,
    appUserId,
    deviceId,
    vendorId,
    email,
    userAttributes,
    deviceAttributes,
    stripeMetadata,
  } = input;
  const placementEventId = randomUuid();
  const presentedByEventId = randomUuid();
  const userId =
    appUserId !== undefined
      ? ({ type: "appUserId" as const, appUserId })
      : ({ type: "aliasId" as const, aliasId: aliasId ?? "" });
  const identity = {
    userId,
    deviceId: deviceId ?? "",
    ...(email && { email }),
    ...(aliasId && { aliasId }),
    ...(appUserId && { appUserId }),
  };
  const products = info.productsV2 ?? [];
  const paywallSlice = paywallSliceFields(info);
  const experimentSlice = experimentSliceFields(decision.experiment);
  const presentmentSlice = {
    // Free-trial availability defaults to false when no v2 product
    // declares `trial_days`; refined once product variables resolve.
    isFreeTrialAvailable: products.some((p) => {
      const sp = (p as { store_product?: Record<string, unknown>; storeProduct?: Record<string, unknown> })
        .store_product ?? (p as { storeProduct?: Record<string, unknown> }).storeProduct;
      return typeof sp === "object" && sp !== null && (sp as { trial_days?: unknown; trialDays?: unknown })["trial_days"] != null;
    }),
    presentationSourceType: "register" as const,
    presentedBy: "placement" as const,
    presentedByEventId,
    presentedByEventName: placement,
    presentedByEventTimestamp: new Date().toISOString(),
  };
  const placementParamsSlice = { placementParams: params };
  const collector: Record<string, unknown> = {
    // Events route through the paywall app's CORS-enabled proxy at
    // `/api/proxy/events` (paywall-next: `MainResolver.ts:75`). Absolute
    // against `apiBase` so it points at the paywall worker regardless of
    // where the iframe itself is loaded from.
    url: `${bootstrap.apiBase}/api/proxy/events`,
    headers: {
      "x-public-api-key": bootstrap.apiKey,
      "x-alias-id": aliasId ?? "",
      "x-device-id": deviceId ?? "",
      // The collector derives `meta.vendorId` from this header only.
      "x-vendor-id": vendorId ?? "",
      "x-platform": "web",
      "x-sdk-version": bootstrap.sdkVersion,
      ...(typeof deviceAttributes.appInstallDate === "string" &&
        deviceAttributes.appInstallDate !== "" && {
          "x-app-install-date": deviceAttributes.appInstallDate,
        }),
    },
    placementEventId,
    identity: { userId, deviceId: deviceId ?? "" },
    userAttributes,
    // The iframe spreads these slices into events as-is, so they must already
    // be in the collector's `$snake_case` shape (paywall-next `EventSlice`).
    // `checkoutContext` below keeps the camelCase objects.
    deviceAttributes: Object.fromEntries(
      Object.entries(deviceAttributes).map(([k, v]) => [`$${k}`, v]),
    ),
    experimentSlice: encodeSlice(experimentSlice),
    paywallSlice: encodeSlice(paywallSlice, PAYWALL_AUDIENCE_KEYS),
    productSlice: {},
    presentmentSlice: encodeSlice(presentmentSlice, PRESENTMENT_AUDIENCE_KEYS),
    placementParamsSlice: encodeSlice(placementParamsSlice, PLACEMENT_PARAMS_AUDIENCE_KEYS),
  };
  const checkoutContext: Record<string, unknown> = {
    paywall: paywallSlice,
    experiment: experimentSlice,
    presentment: presentmentSlice,
    placementParams: placementParamsSlice,
    identity,
    device: {
      publicApiKey: bootstrap.apiKey,
      platform: "web",
      appVersion: (deviceAttributes["appVersion"] as string) ?? "",
      osVersion: (deviceAttributes["osVersion"] as string) ?? "",
      deviceModel: (deviceAttributes["deviceModel"] as string) ?? "",
      deviceLocale: (deviceAttributes["deviceLocale"] as string) ?? "",
      deviceLanguageCode: (deviceAttributes["deviceLanguageCode"] as string) ?? "",
      deviceCurrencyCode: (deviceAttributes["deviceCurrencyCode"] as string) ?? "",
      deviceCurrencySymbol: (deviceAttributes["deviceCurrencySymbol"] as string) ?? "",
      timezoneOffset: (deviceAttributes["timezoneOffset"] as number) ?? 0,
    },
    products: {},
    // WEBAPP apps read developer Stripe metadata from here.
    ...(stripeMetadata && { stripeMetadata }),
  };
  return {
    placementSessionToken: bootstrap.apiKey,
    clientSurface: bootstrap.clientSurface,
    hostOrigin: bootstrap.hostOrigin ?? "",
    cancelUrl: bootstrap.cancelUrl ?? bootstrap.hostOrigin ?? "",
    apiBase: bootstrap.apiBase,
    // Server-side ProductVariables resolution. SDK ships raw products from
    // static_config + this flag instead of computing variables locally
    // (would need the schema-next decoder + per-locale price logic).
    resolveVariables: true,
    products,
    application: {
      name: application?.name ?? "",
      iconUrl: application?.iconUrl ?? "",
    },
    backgroundColorHex: {
      light: info.backgroundColorHex ?? null,
      dark: info.darkBackgroundColorHex ?? null,
    },
    variables: {
      deviceProperties: deviceAttributes,
      // Controller iterates `variables.products` via `.reduce` — array, not
      // record (despite the dev's "Record<refName, ProductVariables>" note;
      // the controller's `acceptVariables` is the source of truth and it
      // calls `.reduce`). Server fills with resolved variables via
      // `resolveVariables: true`; ship empty array as a safe seed.
      products: [],
      params,
    },
    checkoutContext,
    transactionAbandon: null,
    isFirstAssignment: false,
    integrations: [],
    collector,
  };
};

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/** Browser → localStorage (persists across reloads); elsewhere → in-memory. */
const createDefaultStorage = (): StorageAdapter => {
  try {
    // Inside the try: even `typeof localStorage` runs the getter, which
    // throws a SecurityError in an iframe sandboxed without
    // `allow-same-origin`. Storage is unavailable there, so use memory.
    if (typeof localStorage !== "undefined") return createBrowserStorage();
  } catch {
    // localStorage present but unusable (e.g. Safari private mode).
  }
  return createMemoryStorage();
};

export const createSuperwall = (opts: CreateSuperwallOptions): Superwall => {
  const target = new SuperwallEventTarget();

  // Layer composition: storage → identity → network → eventBus
  // Capture the raw adapter too — the survey path bypasses Effect since
  // it's invoked from an async handler, not an Effect.gen scope.
  const rawStorageAdapter = opts.storage ?? createDefaultStorage();
  const storageLayer = StorageService.fromAdapter(rawStorageAdapter);
  const identityLayer = identityWithStorage(storageLayer);
  // Mutable interface-style override. Closure-read per request by the
  // network layer so `sw.setInterfaceStyle(...)` takes effect immediately.
  let interfaceStyleOverride: "light" | "dark" | null = null;
  // PartialSuperwallOptions deeply-partializes the `{ custom: ... }` shape of
  // networkEnvironment. The runtime value is always a valid NetworkEnvironment;
  // narrow at this single typed boundary rather than casting inline everywhere.
  const resolveNetworkEnvironment = (
    env: PartialSuperwallOptions["networkEnvironment"],
  ): NetworkConfig["environment"] =>
    (env ?? "release") as NetworkConfig["environment"];

  // Config metadata mirrored out of ConfigService for the header set. The
  // network layer is built before ConfigService (which depends on it), so
  // these are kept current by a subscription to `config.stateRef` in
  // `configure` rather than read through the service.
  let staticConfigBuildId = "";
  let configRetryCount = 0;

  const networkConfig: NetworkConfig = {
    apiKey: opts.apiKey,
    environment: resolveNetworkEnvironment(opts.options?.networkEnvironment),
    ...(opts.options?.appVersion !== undefined && { appVersion: opts.options.appVersion }),
    ...(opts.options?.bundleId !== undefined && { bundleId: opts.options.bundleId }),
    ...(opts.fetch !== undefined && { fetch: opts.fetch }),
    ...(opts.options?.platformWrapper !== undefined && {
      platformWrapper: opts.options.platformWrapper,
    }),
    interfaceStyleOverride: () => interfaceStyleOverride,
    // Test mode is the only sandbox signal available in a browser; an app on
    // Stripe test keys sets `options.isSandbox` explicitly.
    isSandbox: () => opts.options?.isSandbox ?? isTestMode(),
    staticConfigBuildId: () => staticConfigBuildId,
    configRetryCount: () => configRetryCount,
    activeEntitlementIds: () => {
      const s = subStatusSig.value;
      return s.status === "ACTIVE" ? s.entitlements.map((e) => e.id) : [];
    },
    // Same value as `$appInstallDate` in the device attributes.
    appInstallDate: () => {
      const ms = firstSeenAtSig.value;
      return ms != null ? new Date(ms).toISOString() : undefined;
    },
  };
  const networkLayer = networkServiceLayer(networkConfig, identityLayer);
  const computedLayer = computedPropertiesLayer(storageLayer);
  // Build configUpstream explicitly: `networkLayer`'s declared type narrows
  // away StorageService even though it's there at runtime.
  const configUpstream = Layer.merge(networkLayer, storageLayer);
  const configLayer = configServiceLayer(opts.apiKey, configUpstream);
  const assignmentLayer = assignmentServiceLayer(storageLayer);
  const upstreamForBus = Layer.merge(networkLayer, computedLayer);
  const busLayer = eventBusLayerWithTarget(target, upstreamForBus);
  const layerWithConfig = Layer.mergeAll(
    busLayer,
    configLayer,
    assignmentLayer,
    identityLayer,
  );
  const baseLayer = loggerLayer(
    opts.options?.logging?.level ?? "warn",
    layerWithConfig,
  );
  const audienceLayer = audienceEvaluatorLayer(baseLayer);
  const fullLayer = redemptionServiceLayer(audienceLayer);
  const runtime = ManagedRuntime.make(fullLayer);

  // Public-facing signals. Driven by background subscriptions in configure().
  const idSig = createSignal<string>("");
  const aliasSig = createSignal<string>("");
  const effectiveSig = createSignal<string>("");
  const loggedInSig = createSignal<boolean>(false);
  // Empty object is a valid UserAttributes baseline (Record<string, JsonValue> with no keys).
  // UserAttributes extends Record<string,JsonValue>; empty object is always valid.
  const attrsSig = createSignal<UserAttributes>({} as UserAttributes);
  const intAttrsSig = createSignal<
    Partial<Record<IntegrationAttribute, string>>
  >({});
  const subStatusSig = createSignal<SubscriptionStatus>({ status: "UNKNOWN" });
  const customerSig = createSignal<CustomerInfo | null>(null);
  // Latest Superwall-signed entitlements JWT, refreshed from every
  // `/entitlements` read (steady-state poll, post-purchase reconcile, restore).
  // The host forwards it to their backend for offline verification via
  // `@superwall/verify`. `null` until the first read returns one — best-effort:
  // the backend omits it when signing is unavailable. We never downgrade a
  // good token to `null` on a transient refresh failure.
  const entitlementsTokenSig = createSignal<string | null>(null);
  // Config-derived `productId → entitlementIds` map. Populated on every
  // applyConfig so `entitlements.byProductIds()` can answer pre-purchase.
  const entitlementsByProductIdSig = createSignal<Map<string, string[]>>(
    new Map(),
  );
  // Persisted counters feed the deviceAttributes builder so audience CEL
  // can read time-since-install + paywall-view bucket fields.
  // firstSeenAt is written once on first configure() and survives sw.reset()
  // (mirrors install-date semantics).
  const firstSeenAtSig = createSignal<number | null>(null);
  const totalPaywallViewsSig = createSignal<number>(0);
  const lastPaywallViewAtSig = createSignal<number | null>(null);
  const latestPaywallSig = createSignal<PaywallInfo | null>(null);
  const presentedSig = createSignal<boolean>(false);
  const activePaywallSig = createSignal<ActivePaywall | null>(null);
  const configuredSig = createSignal<boolean>(false);
  const statusSig = createSignal<ConfigurationStatus>("pending");
  const logLevelSig = createSignal<LogLevel>(opts.options?.logging?.level ?? "warn");
  const localeSig = createSignal<string | null>(
    opts.options?.localeIdentifier ?? null,
  );
  /** ms-since-epoch of the last successful restore. */
  const lastRestoreAtSig = createSignal<number | null>(null);

  // Internal analytics collection gate. Name TBD — hardcoded until the
  // public opt-out API is finalized. When true, track/page/attribution
  // collection are all suppressed.
  const _isOptedOut = false;

  // configure() — runs once, drives sw.ready

  const seed: IdentitySeed | undefined = opts.identity
    ? {
        ...(opts.identity.aliasId !== undefined && { aliasId: opts.identity.aliasId }),
        ...(opts.identity.appUserId !== undefined && {
          appUserId: opts.identity.appUserId,
        }),
        ...(opts.identity.vendorId !== undefined && { vendorId: opts.identity.vendorId }),
        ...(opts.identity.vendorIdProvider !== undefined && {
          vendorIdProvider: opts.identity.vendorIdProvider,
        }),
      }
    : undefined;

  const configure = Effect.gen(function* () {
    yield* Effect.annotateCurrentSpan("sdk.version", SDK_VERSION);
    const bus = yield* EventBus;

    if (opts.delegate) {
      yield* bus.setDelegate(opts.delegate);
    }

    yield* IdentityService.hydrate(seed);

    const storage = yield* StorageService;
    const storedAttrs = yield* storage.getOrNull(
      asStorageKey(STORAGE_KEYS.userAttributes),
    );
    if (storedAttrs !== null) {
      try {
        const parsed: unknown = JSON.parse(storedAttrs);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          attrsSig.set(parsed as UserAttributes);
        }
      } catch {}
    }

    // Bridge identity changes onto the public signals. forkDaemon so it
    // outlives configure() and keeps propagating across the runtime.
    const identityStream = yield* IdentityService.observe();
    yield* Effect.forkDaemon(
      identityStream.pipe(
        Stream.runForEach((snap: IdentitySnapshot | null) =>
          Effect.sync(() => {
            if (snap === null) return;
            idSig.set(snap.appUserId);
            aliasSig.set(snap.aliasId);
            effectiveSig.set(snap.appUserId === "" ? snap.aliasId : snap.appUserId);
            loggedInSig.set(snap.appUserId !== "");
          }),
        ),
      ),
    );

    // Delegate bridges: signal changes → typed delegate callbacks. We track
    // previous values to skip the sync-on-attach fire so consumers only see
    // real transitions.

    let prevAttrs = attrsSig.value;
    attrsSig.subscribe((next) => {
      if (next === prevAttrs) return;
      const changed = next;
      prevAttrs = next;
      runFireAndForget(
        "superwallCore",
        "userAttributes persist failed",
        storage.set(
          asStorageKey(STORAGE_KEYS.userAttributes),
          JSON.stringify(next),
        ),
      );
      runFireAndForget(
        "superwallCore",
        "userAttributes bridge effect failed",
        bus.withDelegate(
          (d) => d.onUserAttributesChange?.(changed),
          (cause) =>
            logViaRuntime(
              "superwallCore",
              "delegate.onUserAttributesChange threw",
              cause,
            ),
        ),
      );
    });

    // Bridge presenter-emitted URL/deep-link events to the typed delegate.
    target.addEventListener("paywallWillOpenURL", (e) => {
      runFireAndForget(
        "paywallEvents",
        "paywallWillOpenURL bridge effect failed",
        bus.withDelegate(
          (d) => d.onPaywallWillOpenURL?.(e.detail.url),
          (cause) =>
            logViaRuntime(
              "paywallEvents",
              "delegate.onPaywallWillOpenURL threw",
              cause,
            ),
        ),
      );
    });
    target.addEventListener("paywallWillOpenDeepLink", (e) => {
      runFireAndForget(
        "paywallEvents",
        "paywallWillOpenDeepLink bridge effect failed",
        bus.withDelegate(
          (d) => d.onPaywallWillOpenDeepLink?.(e.detail.url),
          (cause) =>
            logViaRuntime(
              "paywallEvents",
              "delegate.onPaywallWillOpenDeepLink threw",
              cause,
            ),
        ),
      );
    });
    // Legacy `custom` postMessage from the paywall iframe, surfaced by the
    // presenter as `customPaywallAction`.
    target.addEventListener("customPaywallAction", (e) => {
      runFireAndForget(
        "paywallEvents",
        "customPaywallAction bridge effect failed",
        bus.withDelegate(
          (d) => d.onCustomPaywallAction?.(e.detail.name),
          (cause) =>
            logViaRuntime(
              "paywallEvents",
              "delegate.onCustomPaywallAction threw",
              cause,
            ),
        ),
      );
    });
    // Completed web checkout — the parsed `post_checkout_complete` payload.
    target.addEventListener("checkoutCompleted", (e) => {
      runFireAndForget(
        "paywallEvents",
        "checkoutCompleted bridge effect failed",
        bus.withDelegate(
          (d) => d.onCheckoutCompleted?.(e.detail.checkout, e.detail.paywallInfo),
          (cause) =>
            logViaRuntime(
              "paywallEvents",
              "delegate.onCheckoutCompleted threw",
              cause,
            ),
        ),
      );
    });
    // Redemption codes carried by a completed checkout, surfaced by the
    // presenter alongside `checkoutCompleted`.
    target.addEventListener("redemptionCodesReceived", (e) => {
      runFireAndForget(
        "paywallEvents",
        "redemptionCodesReceived bridge effect failed",
        bus.withDelegate(
          (d) => d.onRedemptionCodesReceived?.(e.detail.codes, e.detail.paywallInfo),
          (cause) =>
            logViaRuntime(
              "paywallEvents",
              "delegate.onRedemptionCodesReceived threw",
              cause,
            ),
        ),
      );
    });

    // Discount redemption results: resolve a matching in-flight
    // redeemDiscount(). The paywall's `discount_redemption_result` postMessage
    // is split into `discount_redeem_complete` / `discount_redeem_fail` public
    // events by the presenter; both fire for SDK-initiated redemptions AND
    // in-paywall "Redeem Discount" button redemptions. We reconstruct the
    // result and settle the pending call only when the code matches — the rest
    // are informational (observers use the events / `onEvent` firehose).
    const settleMatchingDiscount = (result: DiscountRedemptionResult) => {
      if (
        pendingDiscountRedeem &&
        result.code.trim() === pendingDiscountRedeem.code
      ) {
        settlePendingDiscount(result);
      }
    };
    target.addEventListener("discount_redeem_complete", (e) => {
      settleMatchingDiscount({
        code: e.detail.code,
        valid: true,
        ...(e.detail.appliedProductCount !== undefined && {
          appliedProductCount: e.detail.appliedProductCount,
        }),
      });
    });
    target.addEventListener("discount_redeem_fail", (e) => {
      settleMatchingDiscount({
        code: e.detail.code,
        valid: false,
        ...(e.detail.reason !== undefined && { reason: e.detail.reason }),
      });
    });

    let prevCustomerInfo = customerSig.value;
    customerSig.subscribe((next) => {
      if (next === prevCustomerInfo) return;
      const from = prevCustomerInfo;
      prevCustomerInfo = next;
      if (from === null || next === null) return; // need both for from/to delegate signature
      runFireAndForget(
        "superwallCore",
        "customerInfo bridge effect failed",
        bus.withDelegate(
          (d) => d.onCustomerInfoChange?.(from, next),
          (cause) =>
            logViaRuntime(
              "superwallCore",
              "delegate.onCustomerInfoChange threw",
              cause,
            ),
        ),
      );
    });

    // Replay last-restore timestamp so consumers can read it pre-restore.
    const cachedRestoreAt = yield* storage.getOrNull(
      asStorageKey(STORAGE_KEYS.lastRestoreAt),
    );
    if (cachedRestoreAt !== null) {
      const ms = Number.parseInt(cachedRestoreAt, 10);
      if (!Number.isNaN(ms)) lastRestoreAtSig.set(ms);
    }

    yield* hydrateCounters();
    yield* hydrateSubscriptionStatus();

    // Attribution collection: UTM params + ad click IDs + referrer/landing page.
    // Persisted with first-touch semantics — stored values always win so the
    // original acquisition source is preserved across sessions. Skipped when
    // the internal opt-out flag is set.
    if (!_isOptedOut) {
      yield* Effect.gen(function* () {
        const storedRaw = yield* storage.get(
          asStorageKey(STORAGE_KEYS.attribution),
        );
        const stored = parseStoredAttribution(storedRaw);
        const current = collectCurrentAttribution();
        const merged = mergeFirstTouch(stored, current);
        yield* storage
          .set(asStorageKey(STORAGE_KEYS.attribution), JSON.stringify(merged))
          .pipe(Effect.catchAll(() => Effect.void));
        const attrs = attributionToRecord(merged);
        if (Object.keys(attrs).length > 0) {
          attrsSig.update((prev) => ({ ...attrs, ...prev }) as UserAttributes);
        }
      }).pipe(
        Effect.tapError((e) =>
          Effect.logDebug("Attribution collection failed", { error: String(e) }),
        ),
        Effect.catchAll(() => Effect.void),
      );
    }

    // Auto-context for every wire-emitted event. Merged under caller params
    // so explicit keys always win. `$presentation_id` is empty between
    // register() calls — analytics consumers can filter on its presence.
    yield* bus.setContextProvider(() => {
      const ctx: Record<string, JsonValue> = {
        $client_surface: "web-sdk",
      };
      try {
        const loc = (globalThis as { location?: { origin?: string } }).location;
        if (typeof loc?.origin === "string") ctx.$host_origin = loc.origin;
      } catch {}
      if (currentPresentationId) {
        ctx.$presentation_id = currentPresentationId;
      }
      return ctx;
    });

    yield* bus.publish("first_seen", {});
    yield* bus.publish("session_start", {});
    yield* bus.publish("app_launch", {});

    // Replay cached config from storage for offline-first; subsequent
    // network fetch revalidates.
    const config = yield* ConfigService;
    const assignments = yield* AssignmentService;

    // Mirror config state onto the plain closure vars the network layer reads
    // for `X-Static-Config-Build-Id` / `X-Retry-Count`. forkDaemon so it keeps
    // tracking past configure(), including background revalidation.
    yield* Effect.forkDaemon(
      config.stateRef.changes.pipe(
        Stream.runForEach((state: ConfigState) =>
          Effect.sync(() => {
            if (state._tag === "Retrieved") {
              staticConfigBuildId = state.config.buildId;
              configRetryCount = 0;
            } else if (state._tag === "Failed") {
              configRetryCount = state.retryCount;
            }
          }),
        ),
      ),
    );
    yield* config.hydrateFromStorage().pipe(
      Effect.tapError((e) => Effect.logDebug("Config hydration from storage failed", { error: String(e) })),
      Effect.catchAll(() => Effect.void),
    );
    // Eager assignment over the cached config so first register() is fast
    // and confirmAllAssignments returns a complete snapshot.
    yield* eagerAssign(config, assignments);
    yield* applyEntitlementsByProductId(config);
    yield* config.preload();
    // Cache warming is speculative — never hold readiness on it.
    yield* Effect.forkDaemon(warmPaywalls(config));

    const hydrated = yield* config.current();
    const enrichmentEffect = runEnrichment(bus).pipe(
      Effect.tapError((e) => Effect.logDebug("Enrichment failed", { error: String(e) })),
      Effect.catchAll(() => Effect.void),
    );

    // Cache-hot fast path: if hydrate produced a config, flip `configured`
    // immediately and revalidate in the background. register() can fire
    // against the cached config without waiting for the network round-trip.
    // No cache → block on the network fetch (consumer needs config to
    // do anything meaningful).
    const applyFreshConfig = () =>
      Effect.gen(function* () {
        yield* eagerAssign(config, assignments);
        yield* applyEntitlementsByProductId(config);
        yield* config.preload();
        // Best-effort work stays off the readiness path: the local assignment
        // cache is authoritative and warming is speculative.
        yield* Effect.forkDaemon(confirmAssignments(assignments));
        yield* Effect.forkDaemon(warmPaywalls(config));
      });

    // Track whether we have a usable config (cache OR fresh). Status flips
    // to "failed" if neither lands — register() against `null` config is
    // a misconfiguration we should signal clearly, not pretend to succeed.
    let haveConfig = hydrated !== null;

    if (hydrated) {
      // Fire revalidation + enrichment in the background — don't await.
      yield* Effect.forkDaemon(
        Effect.gen(function* () {
          yield* Effect.all(
            [
              config.fetch().pipe(
                Effect.tapError((e) => Effect.logDebug("Background config revalidation failed", { error: String(e) })),
                Effect.catchAll(() => Effect.void),
                Effect.tap(() => applyFreshConfig()),
              ),
              enrichmentEffect,
            ],
            { concurrency: "unbounded" },
          );
        }),
      );
    } else {
      // First-ever load — must await the network so register() has data.
      yield* Effect.all(
        [
          config
            .fetch()
            .pipe(
              Effect.tap(() => Effect.sync(() => { haveConfig = true; })),
              Effect.tapError((e) => Effect.logDebug("Initial config fetch failed", { error: String(e) })),
              Effect.catchAll(() => Effect.void),
            ),
          enrichmentEffect,
        ],
        { concurrency: "unbounded" },
      );
      if (haveConfig) {
        yield* applyFreshConfig();
      }
    }

    configuredSig.set(haveConfig);
    statusSig.set(haveConfig ? "configured" : "failed");
  }).pipe(
    // Drain the initial Configuration pending item — register() blocks on
    // phase=Ready until this clears. `ensuring` so a configure() that fails
    // partway still drains it: register() then rejects (no config / identity)
    // instead of waiting forever.
    Effect.ensuring(IdentityService.endPending(IdentityPending.Configuration)),
    Effect.withSpan("Superwall.configure"),
  );

  /** Hand every trigger experiment to AssignmentService.chooseAllVariants. */
  const eagerAssign = Effect.fn("Superwall.eagerAssign")(function*(
    config: ConfigServiceImpl,
    assignments: AssignmentServiceImpl,
  ) {
      const cfg = yield* config.current();
      if (!cfg) return;
      const experiments = Arr.flatMap(cfg.triggerOptions, (t) =>
        Arr.map(t.rules, (r) => r.experiment),
      );
      yield* assignments.chooseAllVariants(experiments);
    });

  /** Read persisted counters into signals; bootstrap firstSeenAt on first run. */
  const hydrateCounters = () =>
    Effect.gen(function* () {
      const storage = yield* StorageService;
      const firstSeenKey = asStorageKey(STORAGE_KEYS.firstSeenAt);
      const totalKey = asStorageKey(STORAGE_KEYS.totalPaywallViews);
      const lastViewKey = asStorageKey(STORAGE_KEYS.lastPaywallViewAt);

      const stored = yield* storage.getOrNull(firstSeenKey);
      if (stored !== null) {
        const ms = Number.parseInt(stored, 10);
        if (!Number.isNaN(ms)) firstSeenAtSig.set(ms);
      } else {
        const now = Date.now();
        firstSeenAtSig.set(now);
        yield* storage
          .set(firstSeenKey, String(now))
          .pipe(Effect.catchAll(() => Effect.void));
      }

      const total = yield* storage.getOrNull(totalKey);
      if (total !== null) {
        const n = Number.parseInt(total, 10);
        if (!Number.isNaN(n)) totalPaywallViewsSig.set(n);
      }
      const lastView = yield* storage.getOrNull(lastViewKey);
      if (lastView !== null) {
        const ms = Number.parseInt(lastView, 10);
        if (!Number.isNaN(ms)) lastPaywallViewAtSig.set(ms);
      }
    });

  /** Replay the last cached `SubscriptionStatus` so a page reopen shows it
   *  immediately instead of UNKNOWN. The `/entitlements` refresh (APC
   *  onConfigured) reconciles it shortly after. Only ACTIVE/INACTIVE are
   *  cached — UNKNOWN is the un-set placeholder, never persisted. */
  const hydrateSubscriptionStatus = () =>
    Effect.gen(function* () {
      const storage = yield* StorageService;
      const raw = yield* storage
        .get(asStorageKey(STORAGE_KEYS.subscriptionStatus))
        .pipe(Effect.catchAll(() => Effect.succeed(null as string | null)));
      if (raw === null) return;
      const parsed = yield* Effect.try({
        try: () => JSON.parse(raw) as SubscriptionStatus,
        catch: () => null,
      }).pipe(Effect.option);
      if (Option.isSome(parsed) && parsed.value !== null) {
        const s = parsed.value;
        if (s.status === "ACTIVE" || s.status === "INACTIVE") {
          subStatusSig.set(s);
        }
      }
    });

  /** Persist the resolved subscription status so it survives reloads. Called
   *  from the single setter path. Skips UNKNOWN (the placeholder). */
  const persistSubscriptionStatus = (s: SubscriptionStatus): void => {
    if (s.status === "UNKNOWN") return;
    runFireAndForget(
      "transactions",
      "persist subscriptionStatus failed",
      Effect.gen(function* () {
        const storage = yield* StorageService;
        yield* storage.set(
          asStorageKey(STORAGE_KEYS.subscriptionStatus),
          JSON.stringify(s),
        );
      }),
    );
  };

  /** Increment paywall-view counters and persist. Called after every
   *  successful `paywall_open`. */
  const recordPaywallView = () =>
    Effect.gen(function* () {
      const storage = yield* StorageService;
      const now = Date.now();
      const next = totalPaywallViewsSig.value + 1;
      totalPaywallViewsSig.set(next);
      lastPaywallViewAtSig.set(now);
      yield* storage
        .set(asStorageKey(STORAGE_KEYS.totalPaywallViews), String(next))
        .pipe(Effect.catchAll(() => Effect.void));
      yield* storage
        .set(asStorageKey(STORAGE_KEYS.lastPaywallViewAt), String(now))
        .pipe(Effect.catchAll(() => Effect.void));
    });

  /** Sync productId→entitlementIds from config.products into the signal. */
  const applyEntitlementsByProductId = (config: ConfigServiceImpl) =>
    Effect.gen(function* () {
      const cfg = yield* config.current();
      if (!cfg) return;
      entitlementsByProductIdSig.set(
        extractEntitlementsByProductId(cfg.products),
      );
    });

  /** Best-effort POST of cached assignments — local cache is authoritative. */
  const confirmAssignments = Effect.fn("Superwall.confirmAssignments")(function* (
    assignments: AssignmentServiceImpl,
  ) {
      const all = yield* assignments.getAll();
      if (all.length === 0) return;
      const network = yield* NetworkService;
      // Flat snake_case, digit-string ids, max 100 per call (BE contract).
      yield* network
        .postConfirmAssignments({
          assignments: Arr.map(Arr.take(all, 100), (a) => ({
            experiment_id: a.experimentId,
            variant_id: a.variant.id,
          })),
        })
        .pipe(
          Effect.tapError((e) => Effect.logDebug("Assignment confirmation failed", { error: String(e) })),
          Effect.catchAll(() => Effect.void),
        );
    });

  const warmedPaywallUrls = new Set<string>();
  /** `register()` calls in flight (deciding or presenting). Warming waits
   *  while any is open: a preload iframe for the paywall about to be
   *  presented downloads the same document in parallel (its URL differs, so
   *  the two can't share a response), and warming others steals bandwidth
   *  from the one the user is waiting on. */
  let registersInFlight = 0;
  /** Settles whenever `registersInFlight` drops back to 0. */
  let registersIdle: Promise<void> = Promise.resolve();
  let markRegistersIdle: () => void = () => {};
  /** Resolves once no `register()` is in flight. Re-checks after waking, as
   *  another call may have started in between. */
  const whenNoRegisterInFlight = async (): Promise<void> => {
    while (registersInFlight > 0) await registersIdle;
  };
  /** Resolves once `ready` settles. Automatic warming waits on it plus one
   *  macrotask, so a `register()` issued right after `await sw.ready` is
   *  counted in `registersInFlight` before any preload iframe mounts. */
  let markReadySettled!: () => void;
  const readySettled = new Promise<void>((r) => (markReadySettled = r));
  /** Automatic warming cap — each preload runs the whole paywall (scripts,
   *  images, Stripe.js), so keep it small. */
  const AUTO_WARM_LIMIT = 6;

  /** Which placements to warm: `auto` is the background pass after config
   *  loads (honors `paywalls.shouldPreload`); `all` / `placements` back the
   *  explicit `preloadAll()` / `preloadFor()`. */
  type WarmScope =
    | { readonly kind: "auto" }
    | { readonly kind: "all" }
    | { readonly kind: "placements"; readonly names: ReadonlyArray<string> };

  /** Hand the paywalls reachable from the scoped placements to the
   *  presenter's optional preload hook so the browser warms its cache
   *  before first present. Only the variant this user is assigned to is
   *  warmed (holdouts and paywalls no placement references are skipped), and
   *  the dashboard's `disable_preload` always wins. Best-effort, bounded
   *  concurrency to avoid hammering on large catalogs. */
  const warmPaywalls = Effect.fn("Superwall.warmPaywalls")(function* (
    config: ConfigServiceImpl,
    scope: WarmScope = { kind: "auto" },
  ) {
      if (scope.kind === "auto") {
        if (opts.options?.paywalls?.shouldPreload === false) return;
        yield* Effect.promise(() =>
          readySettled.then(() => new Promise<void>((r) => setTimeout(r, 0))),
        );
      }
      yield* Effect.promise(whenNoRegisterInFlight);
      if (disposed) return;
      const presenter = yield* Effect.promise(() => getDefaultPresenter());
      if (!presenter?.preload) return;
      const cfg = yield* config.current();
      if (!cfg) return;
      const disabled = cfg.preloadingDisabled;
      if (disabled?.all) return;
      const blocked = new Set(disabled?.triggers ?? []);
      const wanted = scope.kind === "placements" ? new Set(scope.names) : null;
      const triggers = Arr.filter(
        cfg.triggerOptions,
        (t) => !blocked.has(t.placementName) && (wanted === null || wanted.has(t.placementName)),
      );
      // eagerAssign has already picked a variant per experiment; warm only
      // that one. Unassigned experiments fall back to every treatment.
      const assignments = yield* AssignmentService;
      const assigned = new Map(
        Arr.map(yield* assignments.getAll(), (a) => [a.experimentId, a.variant] as const),
      );
      const paywallIds = new Set<string>();
      for (const t of triggers) {
        for (const rule of t.rules) {
          const pick = assigned.get(rule.experiment.id);
          const variants = pick ? [pick] : rule.experiment.variants;
          for (const v of variants) {
            if (v.type === "treatment" && v.paywallId) paywallIds.add(v.paywallId);
          }
        }
      }
      const candidates = Arr.filter(
        cfg.paywallResponses,
        (p) => Boolean(p.url) && paywallIds.has(p.identifier),
      );
      // Skip URLs already warmed — the cached-config pass and the fresh-config
      // pass overlap now that neither is awaited.
      const unwarmed = Arr.filter(candidates, (p) => !warmedPaywallUrls.has(p.url));
      const fresh = scope.kind === "auto" ? Arr.take(unwarmed, AUTO_WARM_LIMIT) : unwarmed;
      const infos = Arr.map(
        fresh,
        (p): PaywallInfo => ({
          identifier: p.identifier,
          ...(p.databaseId && { databaseId: p.databaseId }),
          name: p.name,
          url: p.url,
          productIds: [...p.productIds],
          products: [],
          ...(p.featureGatingBehavior !== undefined && {
            featureGatingBehavior: p.featureGatingBehavior,
          }),
        }));
      // Run with concurrency 2 — iOS Safari throttles hidden iframes, no
      // point queuing more than a couple at a time.
      yield* Effect.all(
        Arr.map(infos, (info) =>
          Effect.tryPromise({
            // Runs in the background, so it can outlive the instance — don't
            // mount iframes for a disposed SDK, and wait out any register()
            // that started meanwhile. Check-and-mark right before mounting:
            // overlapping passes computed their lists before either mounted.
            try: async () => {
              await whenNoRegisterInFlight();
              if (disposed || warmedPaywallUrls.has(info.url)) return;
              warmedPaywallUrls.add(info.url);
              // `false` = not warmed (cancelled by a present, timed out):
              // leave it for a later pass or preloadFor().
              if ((await presenter.preload!(info)) === false) {
                warmedPaywallUrls.delete(info.url);
              }
            },
            catch: () => undefined,
          }).pipe(Effect.catchAll(() => Effect.void)),
        ),
        { concurrency: 2 },
      );
    });

  /** Snapshot device attributes from current identity + sub state. Called
   *  by enrichment and audience eval. */
  /** Pass the identity snapshot to fill `vendorId` / `deviceId`; they live in
   *  the identity service rather than in signals, so they're blank otherwise. */
  const snapshotDeviceAttributes = (
    identity: IdentitySnapshot | null = null,
  ): Record<string, JsonValue> => {
    const id = idSig.value;
    const alias = aliasSig.value;
    const customer = customerSig.value;
    const activeEntitlements =
      customer?.entitlements
        ?.filter((e) => e.isActive)
        .map((e) => ({ id: e.id, type: "SERVICE_LEVEL" })) ?? [];
    // Product ids of the customer's active subscriptions. `CustomerInfo` has
    // no `activeSubscriptions` field — derive from `subscriptions` filtered by
    // `isActive` (the prior `customer?.activeSubscriptions` always read
    // `undefined`, so `activeProducts` was always empty in enrichment).
    const activeProducts =
      customer?.subscriptions
        ?.filter((s) => s.isActive)
        .map((s) => s.productId) ?? [];
    const env = (opts.options?.networkEnvironment ?? "release") as
      | "release"
      | "developer";
    const input: DeviceAttributesInput = {
      publicApiKey: opts.apiKey,
      aliasId: alias,
      appUserId: id,
      vendorId: identity?.vendorId ?? "",
      deviceId: identity?.deviceId ?? "",
      bundleId: opts.options?.bundleId ?? "",
      appVersion: opts.options?.appVersion ?? "",
      isSandbox: isSandbox(env),
      // Approximation — inferred from "no prior counter increments".
      isFirstAppOpen: totalPaywallViewsSig.value === 0,
      ...(firstSeenAtSig.value != null ? { firstSeenAtMs: firstSeenAtSig.value } : {}),
      ...(lastPaywallViewAtSig.value != null ? { lastPaywallViewAtMs: lastPaywallViewAtSig.value } : {}),
      totalPaywallViews: totalPaywallViewsSig.value,
      reviewRequestCount: 0,
      subscriptionStatus: subStatusSig.value.status,
      activeEntitlements,
      activeProducts,
    };
    const attributes = buildDeviceAttributes(input);
    // How a paywall learns the developer runs purchases: a capability, as
    // for every other "this SDK can do X". The paywall must then leave
    // checkout alone and post `purchase` / `restore` to the SDK instead.
    if (opts.purchaseController !== undefined && Array.isArray(attributes.capabilities)) {
      attributes.capabilities = [
        ...attributes.capabilities,
        EXTERNAL_PURCHASE_CONTROLLER_CAPABILITY,
      ];
    }
    return attributes;
  };

  const runEnrichment = Effect.fn("Superwall.runEnrichment")(function* (
    bus: EventBusImpl,
  ) {
      const network = yield* NetworkService;
      yield* bus.publish("enrichment_start", {});
      // vendorId / deviceId aren't mirrored to signals — pull from the service.
      const idSnap = yield* IdentityService.current().pipe(
        Effect.catchAll(() => Effect.succeed(null as IdentitySnapshot | null)),
      );
      const device = snapshotDeviceAttributes(idSnap);
      const result = yield* network
        .postEnrichment({
          user: attrsSig.value,
          device,
        })
        .pipe(Effect.tapError(() => bus.publish("enrichment_fail", {})));

      // Server values override client values for the user attribute merge.
      const merged: Record<string, JsonValue> = {
        ...(attrsSig.value),
      };
      for (const [k, v] of Object.entries(result.user)) {
        if (v !== null) merged[k] = v;
      }
      // UserAttributes extends Record<string, JsonValue>; merged satisfies the same shape.
      attrsSig.set(merged as UserAttributes);

      yield* bus.publish("enrichment_complete", {
        userEnrichment: result.user,
        deviceEnrichment: result.device,
      });
    });

  // Public façades

  // RuntimeServices = the union of all services the ManagedRuntime provides.
  // Typed explicitly so runPublic can accept effects that use any subset
  // without suppressing their R channel with `as never` casts.
  type RuntimeServices =
    | Logger
    | EventBus
    | NetworkService
    | ComputedProperties
    | ConfigService
    | IdentityService
    | StorageService
    | AudienceEvaluator
    | AssignmentService
    | RedemptionService;

  const runPublic = <A>(
    eff: Effect.Effect<A, unknown, RuntimeServices | never>,
  ): Promise<A> =>
    runtime
      .runPromise(eff as Effect.Effect<A, unknown, RuntimeServices>)
      .catch((cause: unknown) => {
        throw translateInternalError(cause);
      });

  /** Push a warning through the internal Logger. Used to surface failures
   *  that would otherwise be silently swallowed. Logger errors themselves
   *  are dropped — logging must not break the caller. */
  const logViaRuntime = (
    scope: LogScope,
    label: string,
    cause: unknown,
  ): void => {
    const msg = cause instanceof Error ? cause.message : String(cause);
    void runtime
      .runPromise(
        Effect.gen(function* () {
          const logger = yield* Logger;
          yield* logger.warn(scope, label, null, msg);
        }),
      )
      .catch(() => {});
  };

  /** Answer a paywall custom callback from `handler.customCallbacks[name]`,
   *  else `handler.onCustomCallback`. A missing handler, a throw or a
   *  malformed result becomes `failure` so the paywall always gets a reply. */
  const runCustomCallback = async (
    handler: PaywallPresentationHandler,
    callback: CustomCallback,
  ): Promise<CustomCallbackResult> => {
    // Own-property lookup: a paywall-supplied name like "toString" must not
    // reach Object.prototype.
    const named = Object.prototype.hasOwnProperty.call(
      handler.customCallbacks ?? {},
      callback.name,
    )
      ? (handler.customCallbacks as Record<
          string,
          (
            variables: Record<string, JsonValue>,
            callback: { name: string },
          ) => CustomCallbackResult | Promise<CustomCallbackResult>
        >)[callback.name]
      : undefined;
    try {
      const result = named
        ? await named(callback.variables ?? {}, { name: callback.name })
        : handler.onCustomCallback
          ? await handler.onCustomCallback(callback)
          : ({ status: "failure" } as const);
      if (result?.status === "success" || result?.status === "failure") {
        return result;
      }
      logViaRuntime(
        "paywallView",
        `handler.onCustomCallback(${callback.name}) returned an invalid result`,
        JSON.stringify(result),
      );
    } catch (cause) {
      logViaRuntime(
        "paywallView",
        `handler.onCustomCallback(${callback.name}) threw`,
        cause,
      );
    }
    return { status: "failure" };
  };

  /** Fire-and-forget runner for internal effects whose failures should
   *  surface via Logger.warn (delegate `onLog`) rather than disappearing. */
  const runFireAndForget = (
    scope: LogScope,
    label: string,
    eff: Effect.Effect<unknown, unknown, RuntimeServices>,
  ): void => {
    void runtime
      .runPromise(eff)
      .catch((cause: unknown) => logViaRuntime(scope, label, cause));
  };

  const mergeAttributes = (
    next: Partial<UserAttributes>,
    wireEmit: boolean,
  ): void => {
    attrsSig.update((prev) => ({ ...prev, ...next }) as UserAttributes);
    runFireAndForget(
      "identityManager",
      "setAttributes(): user_attributes publish failed",
      Effect.gen(function* () {
        const bus = yield* EventBus;
        yield* bus.publish(
          "user_attributes",
          { attributes: attrsSig.value },
          { wireEmit },
        );
      }),
    );
  };

  /** Everything `sw.reset()` wipes: a fresh alias, vendor and device, and
   *  every per-user signal and stored value. `identify()` runs it first
   *  when a signed-in user becomes another one, as the mobile SDKs do
   *  (iOS `IdentityManager.identify` → `reset(duringIdentify:)`), so the
   *  new user never inherits the last one's alias, and with it their
   *  subscription, attribution and assignments. */
  const resetState = () =>
    Effect.gen(function* () {
      yield* IdentityService.beginPending(IdentityPending.Reset);
      yield* IdentityService.reset();
      subStatusSig.set({ status: "UNKNOWN" });
      customerSig.set(null);
      entitlementsTokenSig.set(null);
      entitlementsByProductIdSig.set(new Map());
      // firstSeenAt persists across reset (install-date semantics).
      totalPaywallViewsSig.set(0);
      lastPaywallViewAtSig.set(null);
      latestPaywallSig.set(null);
      presentedSig.set(false);
      attrsSig.set({} as UserAttributes);
      intAttrsSig.set({});
      lastRestoreAtSig.set(null);
      // A hand-off belongs to the user who started it.
      yield* Effect.promise(() => pendingPurchases.clear());
      const assignments = yield* AssignmentService;
      yield* assignments.reset();
      const storage = yield* StorageService;
      yield* storage.remove(asStorageKey(STORAGE_KEYS.lastRestoreAt));
      yield* storage.remove(
        asStorageKey(STORAGE_KEYS.totalPaywallViews),
      );
      yield* storage.remove(
        asStorageKey(STORAGE_KEYS.lastPaywallViewAt),
      );
      // Clear cached sub status so a stale ACTIVE doesn't re-hydrate on
      // the next configure() (reset just flipped it to UNKNOWN).
      yield* storage.remove(
        asStorageKey(STORAGE_KEYS.subscriptionStatus),
      );
      const computed = yield* ComputedProperties;
      yield* computed.reset();
      const bus = yield* EventBus;
      yield* bus.publish("reset", {});
    }).pipe(
      // A reset that fails partway must still drain Reset, or every later
      // register() waits on it forever.
      Effect.ensuring(IdentityService.endPending(IdentityPending.Reset)),
    );

  const user: UserNamespace = {
    id: asReadable(idSig),
    aliasId: asReadable(aliasSig),
    effectiveId: asReadable(effectiveSig),
    isLoggedIn: asReadable(loggedInSig),
    attributes: asReadable(attrsSig),
    integrationAttributes: asReadable(intAttrsSig),

    identify: (userId, identityOpts) =>
      runPublic(
        Effect.gen(function* () {
          // Capture the appUserId before the identity mutation so we can detect
          // whether the user actually changed (empty = anonymous).
          const prevAppUserId = idSig.value;
          if (prevAppUserId !== "" && userId !== prevAppUserId) {
            yield* resetState();
          }

          // Pending bracket — register() blocks on phase=Ready until both
          // Identification and Seed clear. Closes the race where an in-flight
          // identify() lets audience eval read stale attributes.
          yield* IdentityService.beginPending(
            IdentityPending.Identification(userId),
          );
          yield* IdentityService.beginPending(IdentityPending.Seed);
          yield* IdentityService.identify(userId).pipe(
            Effect.ensuring(
              Effect.all([
                IdentityService.endPending(IdentityPending.Seed),
                IdentityService.endPending(IdentityPending.Identification(userId)),
              ], { discard: true }),
            ),
          );
          // Mirrors Android `IdentityChanged` action — emits identity_alias
          // + user_attributes after the snapshot mutation lands.
          const bus = yield* EventBus;
          yield* bus.publish("identity_alias", {});
          yield* bus.publish("user_attributes", {
            attributes: attrsSig.value,
          });
          // If the user ID changed (anonymous → identified, or account switch),
          // trigger a background /entitlements refresh so subscriptionStatus
          // reflects the new identity immediately rather than waiting for the
          // next periodic poll (~10 min).
          if (userId !== prevAppUserId && purchaseController.onConfigured) {
            purchaseController.onConfigured().catch((cause: unknown) =>
              logViaRuntime(
                "identityManager",
                "entitlements refresh on identify failed",
                cause,
              ),
            );
          }
          // restorePaywallAssignments — re-fetch config + re-run experiment
          // assignment for the new identity under the Assignments pending
          // gate, so register() blocks until fresh assignments land (mirrors
          // the mobile SDKs' IdentityOptions semantics). Best-effort: a
          // failed fetch keeps the cached assignments and never fails
          // identify() itself.
          if (identityOpts?.restorePaywallAssignments) {
            yield* IdentityService.beginPending(IdentityPending.Assignments);
            yield* Effect.gen(function* () {
              const config = yield* ConfigService;
              const assignments = yield* AssignmentService;
              yield* config.fetch();
              yield* eagerAssign(config, assignments);
              yield* confirmAssignments(assignments);
            }).pipe(
              Effect.tapError((e) =>
                Effect.logDebug("identify: assignment restore failed", {
                  error: String(e),
                }),
              ),
              Effect.catchAll(() => Effect.void),
              Effect.ensuring(
                IdentityService.endPending(IdentityPending.Assignments),
              ),
            );
          }
        }),
      ),

    signOut: () =>
      runPublic(
        Effect.gen(function* () {
          yield* IdentityService.signOut();
          // Sign-out is an identity transition too — fire the same wire
          // events Android does so analytics consumers see the change.
          const bus = yield* EventBus;
          yield* bus.publish("identity_alias", {});
          yield* bus.publish("user_attributes", {
            attributes: attrsSig.value,
          });
        }),
      ),

    // Wire-emit user_attributes so analytics + paywall templates see
    // the change (Android `MergeAttributes` action).
    setAttributes: (next) => mergeAttributes(next, true),

    setIntegrationAttribute: (attr, value) => {
      intAttrsSig.update((prev) => {
        const next = { ...prev };
        if (value === null) {
          delete next[attr];
        } else {
          next[attr] = value;
        }
        return next;
      });
    },

    setIntegrationAttributes: (next) => {
      intAttrsSig.update((prev) => {
        const merged = { ...prev };
        for (const [k, v] of Object.entries(next) as Array<
          [IntegrationAttribute, string | null]
        >) {
          if (v === null) {
            delete merged[k];
          } else {
            merged[k] = v;
          }
        }
        return merged;
      });
    },
  };


  /** Look up a paywall by id in the loaded config + project to PaywallInfo.
   *  Returns null when (a) no config is loaded, or (b) the paywallId isn't
   *  in the config. Caller decides what to do — register() throws
   *  PaywallNotAvailableError, getPresentationResult returns a skipped
   *  result. No more silent stub fallback. */
  const buildPaywallInfo = async (
    paywallId: string,
    experiment: Experiment,
  ): Promise<PaywallInfo | null> => {
    const result = await runtime.runPromise(
      Effect.gen(function* () {
        const config = yield* ConfigService;
        const paywall = yield* config.getPaywall(paywallId);
        const products = yield* config.getProducts();
        return { paywall, products };
      }),
    );
    if (!result.paywall) return null;
    const productMap = new Map(result.products.map((p) => [p.id, p]));
    const products: Product[] = [];
    for (const id of result.paywall.productIds) {
      const item = productMap.get(id);
      if (!item) continue;
      const ents: Entitlement[] = (item.entitlements ?? []).map((e) => ({
        id: e.id,
        type: "SERVICE_LEVEL",
        isActive: false,
        productIds: [item.id],
      }));
      const product: Product = {
        id: item.id,
        ...(item.name !== undefined && { name: item.name }),
        entitlements: ents,
        store: ((): "appStore" | "stripe" | "paddle" | "playStore" | "superwall" | "other" => {
          const s = item.store;
          return s === "appStore" || s === "stripe" || s === "paddle" ||
            s === "playStore" || s === "superwall" || s === "other"
            ? s
            : "stripe";
        })(),
      };
      products.push(product);
    }
    return {
      ...(result.paywall.databaseId !== undefined && {
        databaseId: result.paywall.databaseId,
      }),
      identifier: result.paywall.identifier,
      ...(result.paywall.databaseId && { databaseId: result.paywall.databaseId }),
      name: result.paywall.name,
      url: result.paywall.url,
      experiment,
      productIds: [...result.paywall.productIds],
      products,
      ...(result.paywall.featureGatingBehavior !== undefined && {
        featureGatingBehavior: result.paywall.featureGatingBehavior,
      }),
      // Forward the per-paywall slot mapping + paywalljs_event verbatim so
      // the presenter can hand them to the iframe's checkout handler.
      ...(result.paywall.products && { rawProducts: result.paywall.products }),
      ...(result.paywall.paywalljsEvent && {
        paywalljsEvent: result.paywall.paywalljsEvent,
      }),
      ...(result.paywall.webCheckoutDestination && {
        webCheckoutDestination: result.paywall.webCheckoutDestination,
      }),
      ...(result.paywall.presentationStyle && {
        presentationStyle: result.paywall.presentationStyle,
      }),
      ...(result.paywall.surveys &&
        result.paywall.surveys.length > 0 && {
          surveys: [...result.paywall.surveys],
        }),
      ...(result.paywall.urlEndpoints && {
        urlEndpoints: result.paywall.urlEndpoints,
      }),
      ...(result.paywall.backgroundColorHex && {
        backgroundColorHex: result.paywall.backgroundColorHex,
      }),
      ...(result.paywall.darkBackgroundColorHex && {
        darkBackgroundColorHex: result.paywall.darkBackgroundColorHex,
      }),
      ...(result.paywall.productsV2 && { productsV2: result.paywall.productsV2 }),
    };
  };

  // Shared placement decision pipeline — consumed by both
  // getPresentationResult and register so eval logic stays in one place.
  type PlacementDecision =
    | { kind: "placementNotFound" }
    | { kind: "noAudienceMatch" }
    | { kind: "holdout"; experiment: Experiment }
    | { kind: "paywall"; experiment: Experiment };

  const evaluatePlacement = Effect.fn("Superwall.evaluatePlacement")(function* (
    placementName: string,
    params: PlacementParams,
  ) {
      const config = yield* ConfigService;
      const trigger = yield* config.getPlacement(placementName);
      if (trigger === null) return { kind: "placementNotFound" } as const;

      const evaluator = yield* AudienceEvaluator;
      const assignments = yield* AssignmentService;
      const aliasId = aliasSig.value;
      const ctx = {
        user: attrsSig.value,
        params: params as Record<string, JsonValue>,
        device: snapshotDeviceAttributes(),
      };

      // Find the first rule whose audience expression matches the current user.
      const matchedRule = yield* Effect.findFirst(trigger.rules, (rule) =>
        evaluator.evaluate(rule.expression, ctx).pipe(Effect.map((r) => r === "match")),
      );

      if (Option.isNone(matchedRule)) return { kind: "noAudienceMatch" } as const;

      // Sticky variant pick — cached per (alias, experiment).
      const confirmed = yield* assignments.getOrAssign(
        matchedRule.value.experiment,
        aliasId,
      );
      const experiment: Experiment = {
        id: matchedRule.value.experiment.id,
        groupId: matchedRule.value.experiment.groupId,
        variant: confirmed.variant,
      };
      if (experiment.variant.type === "holdout") {
        return { kind: "holdout", experiment } as const;
      }
      return { kind: "paywall", experiment } as const;
    });

  const runFeature = async (
    feature: RegisterPlacementArgs["feature"],
  ): Promise<void> => {
    if (!feature) return;
    try {
      await feature();
    } catch {
      // feature errors stay scoped to the consumer's callback
    }
  };

  const register: Superwall["register"] = async (args) => {
    // Counted for the whole call so cache warming stays out of the way of
    // the paywall this call is about to present.
    if (registersInFlight++ === 0) {
      registersIdle = new Promise<void>((r) => (markRegistersIdle = r));
    }
    try {
      return await registerPlacement(args);
    } finally {
      if (--registersInFlight === 0) markRegistersIdle();
    }
  };

  const registerPlacement: Superwall["register"] = async (args) => {
      const { placement, params, handler, feature } = args;
      currentPresentationId = asPresentationId(randomUuid());
      try {
        // Validate up front so a bad value fails before any work or events,
        // and snapshot it so later mutation can't change what is sent.
        const stripeMetadata = validateStripeMetadata(args.stripeMetadata);
        // Block until identity is Ready — closes the race where an
        // in-flight identify/reset/configure lets audience eval read stale data.
        await runtime.runPromise(IdentityService.awaitReady());
        // Single-paywall invariant — reject before invoking the presenter.
        if (presentedSig.value) {
          const current = latestPaywallSig.value;
          if (!current) {
            // Shouldn't happen — presentedSig=true implies latestPaywallSig
            // is set. Defensive: throw a generic error so we don't fabricate
            // a fake PaywallInfo.
            throw new PaywallNotAvailableError(placement, "no_paywall_in_config");
          }
          throw new PaywallAlreadyPresentedError(placement, current);
        }

        // Active subscription → skip the paywall and run the feature
        // immediately. Mirrors Android `PaywallSkippedReason.UserIsSubscribed`.
        if (subStatusSig.value.status === "ACTIVE") {
          const reason: PaywallSkippedReason = { type: "userSubscribed" };
          try {
            handler?.onSkip?.(reason);
          } catch {}
          await runFeature(feature);
          return { type: "skipped", reason };
        }

        // Decision pipeline:
        //   placementNotFound / noAudienceMatch / holdout / userSubscribed → skipped
        //   paywall → look up real paywall info from config; present
        // The awaitReady() gate above already blocked until the initial
        // configure pass finished, so a null config here means configuration
        // actually FAILED (offline with no cache, bad key) — throw rather
        // than evaluate against nothing. Awaiting sw.ready wouldn't help;
        // it surfaces the same failure earlier.
        const configLoaded = await runtime.runPromise(
          Effect.gen(function* () {
            const config = yield* ConfigService;
            return (yield* config.current()) !== null;
          }),
        );
        if (!configLoaded) {
          throw new PaywallNotAvailableError(placement, "no_config");
        }

        const decision = await runtime.runPromise(
          evaluatePlacement(placement, (params ?? {}) as PlacementParams),
        );

        // Resolve the presenter for THIS call before any event goes out:
        //   args.presenter (full override) > args.paywall (custom renderer)
        //   > default browser iframe presenter (lazy-loaded singleton).
        // A presenter that tracks lifecycle events itself (the browser
        // iframe, however it was wired in) means the SDK publishes
        // trigger_fire (present) and paywall_open to local listeners only.
        const presenter =
          decision.kind === "paywall" ? await resolvePresenter(args) : null;
        const paywallTracksLifecycle = presenter?.tracksLifecycleEvents === true;

        if (decision.kind !== "placementNotFound") {
          const triggerResult: TriggerResult =
            decision.kind === "paywall"
              ? { type: "paywall", experiment: decision.experiment }
              : decision.kind === "holdout"
                ? { type: "holdout", experiment: decision.experiment }
                : { type: "noAudienceMatch" };
          runFireAndForget(
            "placements",
            "trigger_fire publish failed",
            Effect.gen(function* () {
              const bus = yield* EventBus;
              yield* bus.publish(
                "trigger_fire",
                { placementName: placement, result: triggerResult },
                paywallTracksLifecycle ? { wireEmit: false } : undefined,
              );
            }),
          );
        }

        if (
          decision.kind === "placementNotFound" ||
          decision.kind === "noAudienceMatch" ||
          decision.kind === "holdout"
        ) {
          const reason: PaywallSkippedReason =
            decision.kind === "holdout"
              ? { type: "holdout", experiment: decision.experiment }
              : decision.kind === "noAudienceMatch"
                ? { type: "noAudienceMatch" }
                : { type: "placementNotFound" };
          try {
            handler?.onSkip?.(reason);
          } catch {}
          await runFeature(feature);
          return { type: "skipped", reason };
        }

        if (!presenter) {
          throw new NoPresenterRegisteredError(placement);
        }
        const variantPaywallId = decision.experiment.variant.paywallId;
        if (!variantPaywallId) {
          throw new PaywallNotAvailableError(
            placement,
            "no_paywall_id_on_variant",
          );
        }
        const infoResult = await buildPaywallInfo(
          variantPaywallId,
          decision.experiment,
        );
        if (!infoResult) {
          throw new PaywallNotAvailableError(
            placement,
            "no_paywall_in_config",
          );
        }
        let info: PaywallInfo = {
          ...infoResult,
          presentedByPlacementWithName: placement,
          presentedBy: "placement",
          presentationSourceType: "register",
        };

        // No URL derivation — every paywall iframes its own editor URL
        // (`paywall_responses[].url` / `url_config.endpoints`). The
        // presenter picks an endpoint, appends bootstrap query params,
        // and adds the `#init=...` hash with identity + apiBase /
        // collector / hostOrigin / cancelUrl.

        const openWireOpts = paywallTracksLifecycle ? { wireEmit: false } : undefined;

        // Try/finally so a failure here (e.g. collector outage during
        // `paywall_open`) doesn't leave presentedSig stuck true and lock
        // out every subsequent register() with PaywallAlreadyPresented.
        latestPaywallSig.set(info);
        presentedSig.set(true);
        let openSucceeded = false;
        try {
          await runtime.runPromise(
            Effect.gen(function* () {
              yield* Effect.annotateCurrentSpan({
                "superwall.paywall_id": info.identifier,
                "superwall.placement": placement,
                "superwall.experiment_id": decision.experiment.id,
                "superwall.variant_id": decision.experiment.variant.id,
                "superwall.variant_type": decision.experiment.variant.type,
              });
              const bus = yield* EventBus;
              yield* bus.withDelegate((d) => d.onPaywallWillPresent?.(info));
              yield* bus.publish("paywall_open", { paywall_info: info }, openWireOpts);
              yield* bus.withDelegate((d) => d.onPaywallDidPresent?.(info));
              yield* recordPaywallView();
            }).pipe(Effect.withSpan("Superwall.register.open")),
          );
          openSucceeded = true;
        } finally {
          if (!openSucceeded) {
            presentedSig.set(false);
            latestPaywallSig.set(null);
          }
        }
        try {
          handler?.onPresent?.(info);
        } catch {}

        // AbortController lets `dismiss()` interrupt the in-flight presentation.
        const ac = new AbortController();
        currentAbort = ac;

        // Identity bootstrap for the iframe URL — lets the paywall SSR loader
        // mint the placement token, and `client_surface=web-sdk` flips the
        // post-checkout redirect to a postMessage.
        const { idSnap, application } = await runtime.runPromise(
          Effect.gen(function* () {
            const id = yield* IdentityService.current().pipe(
              Effect.catchAll(() => Effect.succeed(null as IdentitySnapshot | null)),
            );
            const cfg = yield* ConfigService.pipe(
              Effect.flatMap((c) => c.current()),
              Effect.catchAll(() => Effect.succeed(null)),
            );
            return {
              idSnap: id,
              application: cfg?.application ?? undefined,
            };
          }),
        );
        const userAttrs = attrsSig.value as Record<string, unknown>;
        const emailAttr = typeof userAttrs["email"] === "string"
          ? (userAttrs["email"] as string)
          : undefined;
        const loc = (globalThis as { location?: { origin?: string; href?: string } })
          .location;
        const hostOrigin =
          typeof loc?.origin === "string" ? loc.origin : undefined;
        // Cancel URL = the current merchant page; defensive default to origin.
        // Per BE contract, validated against `allowedOrigins` on /checkout/initiate.
        const cancelUrl =
          (typeof loc?.href === "string" ? loc.href : undefined) ??
          hostOrigin;
        const env = (opts.options?.networkEnvironment ?? "release") as
          import("./types.ts").NetworkEnvironment;
        const hosts = resolveHosts(env);
        // appUserId stays empty/undefined when anonymous — the iframe
        // controller uses it as the discriminator for userId.type
        // ("appUserId" vs "aliasId"). Falling back to alias here would
        // misreport every anonymous session as a logged-in user.
        const appUserIdRaw =
          idSnap?.appUserId && idSnap.appUserId !== ""
            ? (idSnap.appUserId as string)
            : undefined;
        const bootstrap = {
          apiKey: opts.apiKey,
          ...(appUserIdRaw && { appUserId: appUserIdRaw }),
          ...(idSnap?.aliasId && { aliasId: idSnap.aliasId as string }),
          ...(emailAttr && { email: emailAttr }),
          ...(idSnap?.vendorId && {
            deviceId: `$SuperwallDevice:${idSnap.vendorId as string}`,
          }),
          ...(hostOrigin && { hostOrigin }),
          ...(cancelUrl && { cancelUrl }),
          // Worker host, not `hosts.base` — see PAYWALL_WORKER_HOSTS.
          apiBase: `https://${resolvePaywallWorkerHost(env)}`,
          collector: `https://${hosts.collector}`,
          sdkVersion: SDK_VERSION,
          clientSurface: "web-sdk" as const,
          ...(stripeMetadata && { stripeMetadata }),
        };

        const initPayload = buildInitPayload({
          info,
          placement,
          params: params ?? {},
          // At this point `decision.kind === "paywall"` (other kinds returned
          // above), but TS can't narrow through the closure — cast.
          decision: decision as { kind: "paywall"; experiment: Experiment },
          application,
          bootstrap,
          ...(stripeMetadata && { stripeMetadata }),
          aliasId: idSnap?.aliasId as string | undefined,
          appUserId: appUserIdRaw,
          deviceId: idSnap?.vendorId as string | undefined,
          vendorId: idSnap?.vendorId as string | undefined,
          email: emailAttr,
          userAttributes: userAttrs,
          deviceAttributes: snapshotDeviceAttributes(idSnap) as Record<string, unknown>,
        });

        let closeTrackedByPaywall = false;
        const ctx: PresentationContext = {
          placement,
          params: (params ?? ({} as PlacementParams)),
          signal: ac.signal,
          emit: <K extends keyof AllSuperwallEvents>(
            name: K,
            detail: AllSuperwallEvents[K],
            emitOpts?: { wireEmit?: boolean },
          ) => {
            // Fire-and-forget — presenter shouldn't block on event delivery.
            runFireAndForget(
              "paywallEvents",
              `bus.publish(${String(name)}) failed`,
              Effect.gen(function* () {
                const bus = yield* EventBus;
                yield* bus.publish(name, detail, emitOpts);
              }),
            );
          },
          onPaywallTrackedClose: () => {
            closeTrackedByPaywall = true;
          },
          user: attrsSig.value as Record<string, unknown>,
          device: snapshotDeviceAttributes(idSnap),
          ...(hasExternalPurchaseController && {
            purchase: (product: Product) =>
              withPendingRecord(product, info, (context) =>
                purchaseViaController(product, context),
              ),
            restore: () =>
              runRestore().then(
                (r): RestorationResult => r,
                (cause: unknown): RestorationResult => ({
                  type: "failed",
                  error: cause instanceof Error ? cause : new Error(String(cause)),
                }),
              ),
          }),
          onPurchaseEvent: (ev) => {
            paywallPurchaseEventHandlers.forEach((h) => {
              try { h(ev); } catch {}
            });
            if (ev.type !== "postCheckout") return;
            const { checkout } = ev;
            const onPurchase = handler?.onPurchase;
            if (onPurchase) {
              // Developer override replaces the default entirely — including
              // teardown: the paywall stays up until they call `sw.dismiss()`.
              void (async () => onPurchase(info, checkout))().catch(
                (cause: unknown) =>
                  logViaRuntime("transactions", "handler.onPurchase threw", cause),
              );
              return;
            }
            // Default: grant entitlements when the server claimed the
            // purchase for this user, then close the overlay — the paywall no
            // longer posts `close` itself. The SDK never redeems the codes and
            // never navigates: both are the developer's, on the payload.
            applyCheckoutEntitlements(checkout, postCheckoutDeps);
            try {
              presenter.dismiss();
            } catch {}
          },
          // The iframe already sends `user_attributes` to the collector.
          onUserAttributesUpdate: (attrs) => mergeAttributes(attrs, false),
          ...((handler?.onCustomCallback || handler?.customCallbacks) && {
            onCustomCallback: (callback: CustomCallback) =>
              runCustomCallback(handler, callback),
          }),
          ownsCheckoutTeardown: true,
          bootstrap,
          initPayload,
          testMode: isTestMode(),
        };

        // Per-call presentation-style override wins over the paywall config.
        if (args.overrides?.presentationStyle) {
          info = { ...info, presentationStyle: args.overrides.presentationStyle };
        }

        // Track the active presenter so sw.dismiss() can force-close it.
        activePresenter = presenter;
        // Publish the active-paywall handle (null while nothing is presented).
        // Discount controls delegate to the shared impls, which re-check
        // presentation state so a stale handle can't act after dismissal.
        activePaywallSig.set({
          info,
          redeemDiscount: (code) => redeemDiscountViaPaywall(code),
          clearDiscount: () => clearDiscountViaPaywall(),
        });
        let result: PaywallResult;
        try {
          result = await presenter.present(info, ctx);
        } catch (cause) {
          const err =
            cause instanceof Error
              ? new PresenterError(cause.message, cause)
              : new PresenterError(String(cause));
          presentedSig.set(false);
          const reason: PaywallCloseReason =
            pendingCloseReason ?? "webViewFailedToLoad";
          info = { ...info, closeReason: reason };
          await runtime.runPromise(
            Effect.gen(function* () {
              yield* Effect.annotateCurrentSpan({ "superwall.close_reason": reason });
              const bus = yield* EventBus;
              yield* bus.withDelegate((d) => d.onPaywallWillDismiss?.(info));
              yield* bus.publish("paywall_close", {
                paywall_info: info,
                close_reason: reason,
              });
              yield* bus.withDelegate((d) => d.onPaywallDidDismiss?.(info));
            }).pipe(Effect.withSpan("Superwall.register.close")),
          );
          try {
            handler?.onError?.(err);
          } catch {}
          return { type: "error", error: err };
        } finally {
          currentAbort = null;
          activePresenter = null;
          activePaywallSig.set(null);
          // A dangling redeem can't get a result once the paywall is gone —
          // settle it as dismissed (not "superseded": nothing replaced it).
          if (pendingDiscountRedeem) {
            settlePendingDiscount({
              code: pendingDiscountRedeem.code,
              valid: false,
              reason: "paywall_dismissed",
            });
          }
          pendingCloseReason = null;
        }

        // Emit paywall_decline alongside paywall_close on explicit decline.
        presentedSig.set(false);
        const closeReason: PaywallCloseReason =
          pendingCloseReason ??
          (result.type === "declined" ? "manualClose" : "systemLogic");
        info = { ...info, closeReason: closeReason };
        await runtime.runPromise(
          Effect.gen(function* () {
            yield* Effect.annotateCurrentSpan({
              "superwall.close_reason": closeReason,
              "superwall.result_type": result.type,
            });
            const bus = yield* EventBus;
            yield* bus.withDelegate((d) => d.onPaywallWillDismiss?.(info));
            if (result.type === "declined") {
              yield* bus.publish("paywall_decline", { paywall_info: info });
            }
            yield* bus.publish(
              "paywall_close",
              { paywall_info: info, close_reason: closeReason },
              // Only the paywall's own close button is tracked by the iframe;
              // closes from the host (sw.dismiss, backdrop, Escape, purchase)
              // are still reported here.
              closeTrackedByPaywall ? { wireEmit: false } : undefined,
            );
            yield* bus.withDelegate((d) => d.onPaywallDidDismiss?.(info));
          }).pipe(Effect.withSpan("Superwall.register.close")),
        );
        try {
          handler?.onDismiss?.(info, result);
        } catch {}

        // Survey gate — blocks completion until the user answers / closes.
        // Skipped when there's no `surveyPresenter` wired (rather than
        // burning the assignment key for nothing).
        if (
          opts.surveyPresenter &&
          info.surveys &&
          info.surveys.length > 0 &&
          closeReasonShouldComplete(closeReason)
        ) {
          await presentSurveyIfAvailable({
            surveys: info.surveys,
            result,
            closeReason,
            storage: {
              get: (k) => rawStorageAdapter.get(k),
              set: (k, v) => rawStorageAdapter.set(k, v),
            },
            storageKey: STORAGE_KEYS.surveyAssignmentKey,
            presenter: opts.surveyPresenter,
            onResponse: (answer) => {
              runFireAndForget(
                "paywallEvents",
                "survey_response publish failed",
                Effect.gen(function* () {
                  const bus = yield* EventBus;
                  yield* bus.publish("survey_response", {
                    survey: answer.survey,
                    selected_option: answer.selectedOption,
                    custom_response: answer.customResponse,
                    paywall_info: info,
                  });
                }),
              );
            },
            onClose: (survey) => {
              runFireAndForget(
                "paywallEvents",
                "survey_close publish failed",
                Effect.gen(function* () {
                  const bus = yield* EventBus;
                  yield* bus.publish("survey_close", {
                    survey,
                    paywall_info: info,
                  });
                }),
              );
            },
          });
        }

        // Run feature on purchased/restored, or when paywall is non-gated.
        // ForNextPaywall short-circuits because another paywall is taking over.
        // Undefined featureGatingBehavior is treated as gated.
        const nonGated = info.featureGatingBehavior === "nonGated";
        if (
          closeReasonShouldComplete(closeReason) &&
          (result.type === "purchased" || result.type === "restored" || nonGated)
        ) {
          await runFeature(feature);
        }

        return { type: "presented", info, result };
      } catch (cause) {
        const err = translateInternalError(cause);
        if (err instanceof Error) {
          try {
            handler?.onError?.(err);
          } catch {}
          return { type: "error", error: err };
        }
        throw err;
      } finally {
        // Always clear so subsequent non-register events don't leak the id.
        currentPresentationId = null;
      }
    };

  const placements: PlacementsNamespace = {
    getPresentationResult: async (placement, params) => {
      try {
        const decision = await runtime.runPromise(
          evaluatePlacement(placement, (params ?? {}) as PlacementParams),
        );
        return Match.value(decision).pipe(
          Match.when({ kind: "placementNotFound" }, (): PresentationResult => ({ type: "placementNotFound" })),
          Match.when({ kind: "noAudienceMatch" }, (): PresentationResult => ({ type: "noAudienceMatch" })),
          Match.when({ kind: "holdout" }, (d): PresentationResult => ({ type: "holdout", experiment: d.experiment })),
          Match.when({ kind: "paywall" }, (d): PresentationResult => ({ type: "paywall", experiment: d.experiment })),
          Match.exhaustive,
        );
      } catch (e) {
        logViaRuntime("placements", "getPresentationResult failed", e);
        return { type: "paywallNotAvailable" };
      }
    },

    getAssignments: () =>
      runPublic(
        Effect.gen(function* () {
          const a = yield* AssignmentService;
          return yield* a.getAll();
        }),
      ),

    confirmAllAssignments: () =>
      runPublic(
        Effect.gen(function* () {
          const a = yield* AssignmentService;
          yield* confirmAssignments(a);
          return yield* a.getAll();
        }),
      ),

    // Explicit preloads ignore `paywalls.shouldPreload` (that only gates the
    // automatic pass) but still honor the dashboard's `disable_preload`.
    // No config → nothing to preload.
    preloadAll: async () => {
      await readySettled;
      await runPublic(
        Effect.gen(function* () {
          yield* warmPaywalls(yield* ConfigService, { kind: "all" });
        }),
      );
    },

    preloadFor: async (placementNames) => {
      await readySettled;
      await runPublic(
        Effect.gen(function* () {
          yield* warmPaywalls(yield* ConfigService, {
            kind: "placements",
            names: placementNames,
          });
        }),
      );
    },
  };

  /** AbortController for the in-flight presentation. dismiss() triggers it. */
  let currentAbort: AbortController | null = null;
  /** Presenter handling the in-flight presentation — so dismiss() can
   *  force-close whichever presenter (default / custom / override) is up. */
  let activePresenter: PaywallPresenter | null = null;
  /** Lazy default browser presenter (singleton). Loaded on first use via
   *  dynamic import so the headless core never statically pulls in DOM code.
   *  Null in non-browser environments. */
  let defaultPresenterPromise: Promise<PaywallPresenter | null> | null = null;
  const getDefaultPresenter = (): Promise<PaywallPresenter | null> => {
    if (typeof document === "undefined") return Promise.resolve(null);
    if (!defaultPresenterPromise) {
      defaultPresenterPromise = import("./browser/presenter.ts")
        .then((m) => m.createBrowserPresenter() as PaywallPresenter)
        .catch((cause: unknown) => {
          logViaRuntime(
            "superwallCore",
            "default browser presenter failed to load",
            cause,
          );
          return null;
        });
    }
    return defaultPresenterPromise;
  };
  /** Per-call presenter precedence: explicit override > custom renderer >
   *  default browser presenter. */
  const resolvePresenter = (
    args: RegisterPlacementArgs,
  ): Promise<PaywallPresenter | null> => {
    if (args.presenter) return Promise.resolve(args.presenter);
    if (args.paywall) {
      return Promise.resolve(
        createCustomPaywallPresenter(args.paywall, {
          purchase: (product, info) => directPurchase(product, info),
          restore: () => runRestore(),
        }),
      );
    }
    return getDefaultPresenter();
  };
  /** `testModeBehavior` defaults to `"automatic"`. Simulated (test-mode)
   *  purchases are strictly opt-in: only `"always"` turns them on. `automatic`
   *  never simulates — real checkout runs, including in production. */
  const isTestMode = (): boolean =>
    opts.options?.testModeBehavior === "always";
  /** Restore through the active PurchaseController + fire restore lifecycle
   *  events. Returns the outcome so callers (custom paywall controller) can
   *  branch on it; `purchases.restore()` ignores the return. */
  const runRestore = async (): Promise<
    { type: "restored" } | { type: "failed"; error: Error }
  > => {
    await runtime
      .runPromise(
        Effect.gen(function* () {
          const bus = yield* EventBus;
          yield* bus.publish("restore_start", {});
        }),
      )
      .catch(() => {});
    let result: RestorationResult;
    try {
      result = await purchaseController.restorePurchases();
    } catch (cause) {
      result = {
        type: "failed",
        error: cause instanceof Error ? cause : new Error(String(cause)),
      };
    }
    const now = Date.now();
    await runtime
      .runPromise(
        Effect.gen(function* () {
          const bus = yield* EventBus;
          const storage = yield* StorageService;
          yield* storage.set(
            asStorageKey(STORAGE_KEYS.lastRestoreAt),
            String(now),
          );
          lastRestoreAtSig.set(now);
          if (result.type === "restored") {
            yield* bus.publish("restore_complete", {});
          } else {
            yield* bus.publish("restore_fail", { reason: result.error.message });
          }
        }),
      )
      .catch((cause: unknown) =>
        logViaRuntime("transactions", "restore() lifecycle effect failed", cause),
      );
    return result.type === "restored"
      ? { type: "restored" }
      : { type: "failed", error: result.error };
  };
  /** Reason set by `dismiss(reason)`; read by the register() finally-block
   *  to populate `PaywallInfo.closeReason` + `paywall_close` params. */
  let pendingCloseReason: PaywallCloseReason | null = null;
  /** Per-`register()` presentation id. Threaded into every event's
   *  `$presentation_id` auto-context so an analytics consumer can correlate
   *  `register → paywall_open → transaction_complete` as one session. */
  let currentPresentationId: PresentationId | null = null;

  // Internal pub-sub for paywall stripe_checkout_* postMessages. The
  // PurchaseController subscribes to these to await checkout completion.
  // NOT exposed as public events.
  const paywallPurchaseEventHandlers = new Set<
    (ev: PaywallPurchaseEvent) => void
  >();
  const subscribeToPaywallPurchaseEvents = (
    handler: (ev: PaywallPurchaseEvent) => void,
  ): (() => void) => {
    paywallPurchaseEventHandlers.add(handler);
    return () => paywallPurchaseEventHandlers.delete(handler);
  };

  // ---- Stripe discount (promotion code) redemption ---------------------
  // How long a `redeemDiscount()` waits for the paywall's
  // `discount_redemption_result` before resolving as `timeout`. The paywall's
  // backend call has its own retry/backoff inside this budget. A timeout also
  // covers the paywall-side gap where a paywall with no Stripe products loaded
  // warns and returns WITHOUT posting a result.
  const DISCOUNT_REDEEM_TIMEOUT_MS = 10_000;
  /** The single in-flight `redeemDiscount()` awaiting a matching result. Only
   *  one slot: a newer redeem supersedes the older (the paywall discards the
   *  stale request via its own generation counter, so the old promise would
   *  otherwise hang). Keyed by trimmed code for result matching. `timer` is
   *  null until the presenter reports the code was actually posted to the
   *  iframe — a pre-ready redeem stays queued in the presenter, and arming the
   *  timeout at enqueue time would let a slow load time out a code that then
   *  applies late. */
  interface PendingDiscount {
    code: string;
    resolve: (r: DiscountRedemptionResult) => void;
    timer: ReturnType<typeof setTimeout> | null;
  }
  let pendingDiscountRedeem: PendingDiscount | null = null;

  const settlePendingDiscount = (result: DiscountRedemptionResult): void => {
    const pending = pendingDiscountRedeem;
    if (!pending) return;
    pendingDiscountRedeem = null;
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.resolve(result);
  };

  const redeemDiscountViaPaywall = (
    code: string,
  ): Promise<DiscountRedemptionResult> => {
    const trimmed = code.trim();
    if (trimmed === "") {
      return Promise.reject(
        new DiscountError(
          "empty_code",
          "redeemDiscount() requires a non-empty code; call clearDiscount() to remove an applied discount.",
        ),
      );
    }
    if (!presentedSig.value || !activePresenter) {
      return Promise.reject(
        new DiscountError(
          "no_paywall_presented",
          "No paywall is presented; redeemDiscount() requires an active paywall.",
        ),
      );
    }
    if (!activePresenter.redeemDiscount) {
      return Promise.reject(
        new DiscountError(
          "unsupported_presenter",
          "The active presenter does not support discounts (only the default browser paywall does).",
        ),
      );
    }
    // Supersede any in-flight redeem so its promise settles instead of hanging
    // (the paywall will discard that stale request's result).
    if (pendingDiscountRedeem) {
      settlePendingDiscount({
        code: pendingDiscountRedeem.code,
        valid: false,
        reason: "superseded",
      });
    }
    const presenter = activePresenter;
    return new Promise<DiscountRedemptionResult>((resolve) => {
      const entry: PendingDiscount = { code: trimmed, resolve, timer: null };
      pendingDiscountRedeem = entry;
      // Arm the timeout only once the presenter actually posts the code to the
      // iframe (immediately if ready, or on flush for a pre-ready redeem). This
      // closes the race where a slow iframe load times out a still-queued code
      // that then applies late. Guard on identity so a stale onPosted (from a
      // superseded/cleared redeem) can't arm a timer for the wrong entry.
      const armTimeout = () => {
        if (pendingDiscountRedeem !== entry) return;
        entry.timer = setTimeout(() => {
          if (pendingDiscountRedeem === entry) {
            settlePendingDiscount({ code: trimmed, valid: false, reason: "timeout" });
          }
        }, DISCOUNT_REDEEM_TIMEOUT_MS);
      };
      presenter.redeemDiscount!(trimmed, armTimeout);
    });
  };

  const clearDiscountViaPaywall = (): void => {
    // Fire-and-forget: the paywall sends NO ack for the clear path, so we never
    // await one. Settle any in-flight redeem — its result won't arrive now.
    if (pendingDiscountRedeem) {
      settlePendingDiscount({
        code: pendingDiscountRedeem.code,
        valid: false,
        reason: "superseded",
      });
    }
    activePresenter?.redeemDiscount?.("");
  };

  /** Publish a CustomerInfo snapshot derived from an entitlement set.
   *  The `/entitlements` wire response carries no transaction history, so
   *  `subscriptions` / `nonSubscriptions` stay empty on web.
   *  Structural dedupe — the 10-min poll re-applying an identical set must
   *  not re-fire `onCustomerInfoChange`. */
  const applyCustomerInfo = (ents: Entitlement[]): void => {
    const next: CustomerInfo = {
      userId: effectiveSig.value,
      subscriptions: [],
      nonSubscriptions: [],
      entitlements: ents,
    };
    const prev = customerSig.value;
    if (
      prev !== null &&
      prev.userId === next.userId &&
      prev.entitlements.length === next.entitlements.length &&
      prev.entitlements.every((e, i) => {
        const n = next.entitlements[i]!;
        return e.id === n.id && e.isActive === n.isActive;
      })
    ) {
      return;
    }
    customerSig.set(next);
  };

  /** One-shot `/entitlements` read. Shared by the automatic purchase
   *  controller's poll and the public `purchases.refreshCustomerInfo()`.
   *  On success updates the signed-token + customerInfo signals and returns
   *  the parsed set; on failure returns `null` leaving prior state intact. */
  const refreshWebEntitlements = async (): Promise<Entitlement[] | null> => {
    // An answer for a user who is no longer the effective one (a read
    // started before `reset()` / `identify()` landing after it) must not
    // overwrite the new user's state: that is how the next account on a
    // browser read as subscribed and skipped its paywall.
    const requestedFor = effectiveSig.value;
    const res = await runtime
      .runPromise(
        Effect.gen(function* () {
          const r = yield* RedemptionService;
          return yield* r.refreshWebEntitlements();
        }),
      )
      .catch(() => null);
    if (!res || effectiveSig.value !== requestedFor) return null;
    // Surface the signed token to the host (best-effort). Only set when the
    // read succeeded — a null `res` above leaves the prior token intact.
    if (res.entitlementsToken !== undefined) {
      entitlementsTokenSig.set(res.entitlementsToken);
    }
    // Prefer customerInfo.entitlements; the top-level array is often an
    // empty `[]` (not nullish) so `??` alone would pick it and drop the
    // real ones. BE wire uses `identifier`, tolerate `id`.
    const ci = res.customerInfo?.entitlements;
    const list = ci && ci.length > 0 ? ci : (res.entitlements ?? ci ?? []);
    const ents = list.map((e) => {
      const ent = typeof e === "object" && e !== null
        ? (e as { id?: string; identifier?: string; isActive?: boolean; productIds?: string[] })
        : {};
      return {
        id: ent.identifier ?? ent.id ?? "",
        type: "SERVICE_LEVEL" as const,
        isActive: ent.isActive ?? true,
        productIds: ent.productIds ?? [],
      };
    });
    applyCustomerInfo(ents);
    return ents;
  };

  /** Shared redemption-code POST behind both the automatic controller's
   *  `?code=` auto-redeem and the public `sw.redeem()`. Fires the
   *  `onWillRedeemLink` / `onDidRedeemLink` delegate pair and seeds the
   *  `customerInfo` snapshot from a successful response. */
  const redeemCode = async (
    code: string,
  ): Promise<{ outcome: RedemptionOutcome; result: RedemptionResult }> => {
    runFireAndForget(
      "transactions",
      "delegate.onWillRedeemLink threw",
      Effect.gen(function* () {
        const bus = yield* EventBus;
        yield* bus.withDelegate((d) => d.onWillRedeemLink?.());
      }),
    );
    const res = await runtime
      .runPromise(
        Effect.gen(function* () {
          const r = yield* RedemptionService;
          return yield* r.redeem(RedeemType.Code(code));
        }),
      )
      .catch((cause: unknown) => {
        logViaRuntime("transactions", "redemption.redeem failed", cause);
        return null;
      });
    const emitDidRedeem = (result: RedemptionResult): void => {
      runFireAndForget(
        "transactions",
        "delegate.onDidRedeemLink threw",
        Effect.gen(function* () {
          const bus = yield* EventBus;
          yield* bus.withDelegate((d) => d.onDidRedeemLink?.(result));
        }),
      );
    };
    if (!res) {
      const result: RedemptionResult = {
        type: "error",
        code,
        error: "redemption request failed",
      };
      emitDidRedeem(result);
      return { outcome: { status: "error", entitlements: [] }, result };
    }
    const codeResult = res.codes?.find((c) => c.code === code);
    const ents: Entitlement[] = (res.customerInfo?.entitlements ?? [])
      .filter((e) => e.isActive ?? true)
      .map((e) => ({
        id: e.id,
        type: "SERVICE_LEVEL" as const,
        isActive: e.isActive ?? true,
        productIds: e.productIds ?? [],
      }));
    // A successful redeem carries the authoritative customerInfo — seed
    // the public snapshot without waiting for the next /entitlements read.
    if (res.customerInfo?.entitlements) {
      applyCustomerInfo(ents);
    }
    const status =
      codeResult?.status === "EXPIRED"
        ? ("expired" as const)
        : codeResult?.status === "INVALID"
          ? ("invalid" as const)
          : codeResult?.status === "ERROR"
            ? ("error" as const)
            : ("success" as const);
    const result: RedemptionResult =
      status === "success"
        ? { type: "success", code, entitlements: ents }
        : status === "expired"
          ? { type: "expired", code }
          : codeResult?.status === "INVALID"
            ? { type: "invalid", code }
            : {
                type: "error",
                code,
                error: codeResult?.error?.message ?? "redemption failed",
              };
    emitDidRedeem(result);
    return { outcome: { status, entitlements: ents }, result };
  };

  // Deps shared by the automatic PurchaseController and the default
  // post-checkout handler (`internal/postCheckout.ts`).
  const entitlementDeps: Pick<
    PostCheckoutDeps,
    "setSubscriptionStatus" | "logWarn" | "resolveEntitlementsForProduct"
  > = {
    setSubscriptionStatus: (s) => {
      // Reuse the public-facing setter so delegate / event chain fires.
      const prev = subStatusSig.value;
      if (subscriptionStatusEqual(prev, s)) return;
      subStatusSig.set(s);
      persistSubscriptionStatus(s);
      runFireAndForget(
        "transactions",
        "controller.setSubscriptionStatus delegate/publish failed",
        Effect.gen(function* () {
          const bus = yield* EventBus;
          yield* bus.withDelegate(
            (d) => d.onSubscriptionStatusChange?.(prev, s),
            (cause) =>
              logViaRuntime(
                "transactions",
                "delegate.onSubscriptionStatusChange threw",
                cause,
              ),
          );
          yield* bus.publish("subscriptionStatus_didChange", {});
        }),
      );
    },
    logWarn: (message, error) => {
      void runtime
        .runPromise(
          Effect.gen(function* () {
            const logger = yield* Logger;
            yield* logger.warn("transactions", message, null, error ?? null);
          }),
        )
        .catch(() => {});
    },
    resolveEntitlementsForProduct: (productId) => {
      // `productId` here is what arrived in `post_checkout_complete.product_identifier`
      // — by BE contract that's the slot reference_name (e.g. "primary"),
      // NOT the Stripe product id. Look it up against the per-paywall
      // `products_v2` map; fall back to the Stripe-id-keyed top-level
      // products in case a caller (sw.purchases.purchase) passed a real
      // product id. Synchronous Ref read — safe under runSync.
      const cfg = runtime.runSync(
        Effect.gen(function* () {
          const config = yield* ConfigService;
          return yield* config.current();
        }).pipe(Effect.catchAll(() => Effect.succeed(null))),
      );
      if (!cfg) return [];
      const byRef = extractEntitlementsByReferenceName(cfg.paywallResponses);
      const fromRef = byRef.get(productId);
      if (fromRef && fromRef.length > 0) return fromRef;
      return (
        extractEntitlementsByProductId(cfg.products).get(productId) ?? []
      );
    },
  };

  /** Default `post_checkout_complete` handling — runs for every completed
   *  web checkout unless `handler.onPurchase` overrides it, whichever
   *  `PurchaseController` is installed (same as the public `sw.redeem()`). */
  const postCheckoutDeps: PostCheckoutDeps = {
    ...entitlementDeps,
    refreshEntitlements: refreshWebEntitlements,
    setEntitlementsToken: (token) => entitlementsTokenSig.set(token),
  };

  // Build the PurchaseController. Default = automatic (handles standard
  // Stripe paywall flow + ?code= redemption + web_entitlements polling).
  // Consumer-provided controllers take over fully.
  const purchaseController: PurchaseController =
    opts.purchaseController ??
    createAutomaticPurchaseController({
      subscribe: subscribeToPaywallPurchaseEvents,
      redeem: async (code) => (await redeemCode(code)).outcome,
      refreshEntitlements: refreshWebEntitlements,
      setSubscriptionStatus: entitlementDeps.setSubscriptionStatus,
      logWarn: entitlementDeps.logWarn,
    });

  /** The developer passed their own controller: it replaces the hosted
   *  paywall's built-in checkout, not just the custom-paywall `buy()`. */
  const hasExternalPurchaseController = opts.purchaseController !== undefined;

  const pendingPurchases = createPendingPurchaseStore(rawStorageAdapter);

  /** Run a developer-controller purchase with a record of it in storage, so
   *  it can still be reported if it is handed off: kept when the controller
   *  answers `pending` or the page unloads before it answers, removed on any
   *  other answer. The built-in controller never hands off, so it's skipped. */
  const withPendingRecord = async (
    product: Product,
    info: PaywallInfo | undefined,
    run: (context: PurchaseContext) => Promise<PurchaseResult>,
  ): Promise<PurchaseResult & { readonly customTransactionId?: string }> => {
    // The purchase's id for server-side attribution (`PurchaseContext`).
    // The backend stores it lowercased.
    const customTransactionId = randomUuid().toLowerCase();
    const context: PurchaseContext = { customTransactionId };
    // The built-in controller has no use for the id, and nothing reports it.
    if (!hasExternalPurchaseController) return run(context);
    if (!info) return { ...(await run(context)), customTransactionId };
    // Not awaited, so a slow adapter can't delay the checkout. The write is
    // queued as a microtask, which still runs before the page can unload if
    // the controller navigates straight away, and the store keeps the later
    // `clear` behind it.
    void pendingPurchases.save(product, info, customTransactionId);
    let handedOff = false;
    try {
      const result = await run(context);
      handedOff = result.type === "pending";
      return { ...result, customTransactionId };
    } finally {
      if (!handedOff) void pendingPurchases.clear();
    }
  };

  /** Settle the stored hand-off: take it (so a second call finds nothing)
   *  and publish what became of it. */
  const settlePendingPurchase = async (
    outcome: "completed" | "abandoned",
    details: PendingPurchaseCompletion = {},
  ): Promise<PendingPurchase | null> => {
    const taken = await pendingPurchases.take();
    if (!taken) return null;
    // The buyer may have left the checkout with a different product than the
    // one they tapped. Prefer the paywall's own entry for it (entitlements).
    const bought =
      details.productId !== undefined && details.productId !== taken.product.id
        ? (taken.paywallInfo.products.find(
            (p) => p.id === details.productId || p.name === details.productId,
          ) ?? { id: details.productId, store: taken.product.store, entitlements: [] })
        : taken.product;
    const pending: PendingPurchase = { ...taken, product: bought };
    const { product, paywallInfo: paywall_info } = pending;
    runFireAndForget(
      "transactions",
      `pending purchase ${outcome}: publish failed`,
      Effect.gen(function* () {
        const bus = yield* EventBus;
        if (outcome === "completed") {
          yield* bus.publish("transaction_complete", {
            product,
            paywall_info,
            product_identifier: product.id,
            // The key the server-reported sale is attributed by.
            original_transaction_identifier: pending.customTransactionId,
            ...(details.transactionId !== undefined && {
              transaction_id: details.transactionId,
            }),
          });
          yield* bus.publish("subscription_start", { product, paywall_info });
        } else {
          yield* bus.publish("transaction_abandon", { product, paywall_info });
        }
      }),
    );
    return pending;
  };

  /** The hosted paywall's `purchase` message, routed to the developer's
   *  controller. Never rejects. The presenter reports the transaction events
   *  (with `paywall_info`), so this doesn't. */
  const purchaseViaController = async (
    product: Product,
    context: PurchaseContext,
  ): Promise<PurchaseResult> => {
    try {
      return await purchaseController.purchase(product, context);
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      logViaRuntime("transactions", "controller.purchase threw", error);
      return { type: "failed", error };
    }
  };

  /** One-shot purchase through the active `PurchaseController`. Internal for
   *  now (see the note on `PurchasesNamespace`): the default controller only
   *  resolves this while a paywall is presenting, so it isn't exposed publicly.
   *  Kept alive because the custom-paywall render path (`args.paywall`) wires
   *  its purchase button through here. */
  const directPurchase = async (
    product: Product,
    /** The custom paywall it was bought from, when there is one. */
    info?: PaywallInfo,
  ): Promise<
    { type: "purchased" } | { type: "declined" } | { type: "error"; error: Error }
  > => {
    // Runs outside a register() call, so there's no PaywallInfo to attach —
    // the cast emits the transaction events with `paywall_info` absent, even
    // though the event types declare it required.
    const emit = (
      name: "transaction_start" | "transaction_complete" | "transaction_abandon" | "transaction_fail" | "subscription_start",
      detail: Record<string, unknown>,
    ) =>
      runtime
        .runPromise(
          Effect.gen(function* () {
            const bus = yield* EventBus;
            yield* bus.publish(name as keyof AllSuperwallEvents, detail as AllSuperwallEvents[keyof AllSuperwallEvents]);
          }),
        )
        .catch((cause: unknown) =>
          logViaRuntime("transactions", `bus.publish(${name}) failed`, cause),
        );

    emit("transaction_start", { product });
    let result: PurchaseResult & { readonly customTransactionId?: string };
    try {
      result = await withPendingRecord(product, info, (context) =>
        purchaseController.purchase(product, context),
      );
    } catch (cause) {
      const err = cause instanceof Error ? cause : new Error(String(cause));
      logViaRuntime("transactions", "controller.purchase threw", err);
      emit("transaction_fail", { product, reason: err.message });
      return { type: "error", error: err };
    }

    if (result.type === "purchased") {
      emit("transaction_complete", {
        product,
        product_identifier: product.id,
        ...(result.customTransactionId !== undefined && {
          original_transaction_identifier: result.customTransactionId,
        }),
      });
      emit("subscription_start", { product });
      return { type: "purchased" };
    }
    if (result.type === "cancelled") {
      emit("transaction_abandon", { product });
      return { type: "declined" };
    }
    if (result.type === "pending") {
      // Handed off: the paywall goes back to idle with nothing reported. The
      // purchase is finished later through `completePendingPurchase()`.
      return { type: "declined" };
    }
    // failed
    emit("transaction_fail", { product, reason: result.error.message });
    return { type: "error", error: result.error };
  };

  const purchases: PurchasesNamespace = {
    restore: async () => {
      await runRestore();
    },
    refreshCustomerInfo: async () => {
      const ents = await refreshWebEntitlements();
      if (ents !== null) {
        // The /entitlements read is authoritative server state — reconcile
        // subscriptionStatus through the public setter so the delegate +
        // event chain fires (dedupe inside makes a no-change call silent).
        purchases.setSubscriptionStatus(subscriptionStatusFromEntitlements(ents));
      }
      return customerSig.value;
    },
    setSubscriptionStatus: (s) => {
      const prev = subStatusSig.value;
      if (subscriptionStatusEqual(prev, s)) return;
      subStatusSig.set(s);
      persistSubscriptionStatus(s);
      runFireAndForget(
        "superwallCore",
        "setSubscriptionStatus(): delegate/publish failed",
        Effect.gen(function* () {
          const bus = yield* EventBus;
          yield* bus.withDelegate((d) => d.onSubscriptionStatusChange?.(prev, s));
          yield* bus.publish("subscriptionStatus_didChange", {});
        }),
      );
    },
    getProducts: () =>
      runtime
        .runPromise(
          Effect.gen(function* () {
            const config = yield* ConfigService;
            const items = yield* config.getProducts();
            return items.map<Product>((item) => ({
              id: item.id,
              ...(item.name !== undefined && { name: item.name }),
              entitlements: (item.entitlements ?? []).map((e) => ({
                id: e.id,
                type: "SERVICE_LEVEL",
                isActive: false,
                productIds: [item.id],
              })),
              store: ((): Product["store"] => {
                const s = item.store;
                return s === "appStore" ||
                  s === "stripe" ||
                  s === "paddle" ||
                  s === "playStore" ||
                  s === "superwall" ||
                  s === "other"
                  ? s
                  : "stripe";
              })(),
            }));
          }),
        )
        .catch((cause: unknown) => {
          logViaRuntime("productsManager", "getProducts() failed", cause);
          return [] as Product[];
        }),
    getCustomerInfo: () => Promise.resolve(customerSig.value),
    getEntitlementsToken: () => entitlementsTokenSig.value,
    getPendingPurchase: () => pendingPurchases.peek(),
    completePendingPurchase: (details) => settlePendingPurchase("completed", details),
    abandonPendingPurchase: () => settlePendingPurchase("abandoned"),
  };

  const entitlements: EntitlementsNamespace = (() => {
    // `active` derives from subscriptionStatus (authoritative for the active
    // set — includes optimistic post-checkout flips the customerInfo read
    // hasn't reconciled yet). `inactive` derives from the customerInfo
    // snapshot, which carries the full /entitlements set including lapsed
    // ones. `all` is the union, active winning on id collisions.
    const activeSig = createSignal<Entitlement[]>([]);
    const inactiveSig = createSignal<Entitlement[]>([]);
    const allSig = createSignal<Entitlement[]>([]);
    const recompute = () => {
      const s = subStatusSig.value;
      const active = s.status === "ACTIVE" ? s.entitlements : [];
      const activeIds = new Set(active.map((e) => e.id));
      const inactive = (customerSig.value?.entitlements ?? []).filter(
        (e) => !e.isActive && !activeIds.has(e.id),
      );
      activeSig.set(active);
      inactiveSig.set(inactive);
      allSig.set([...active, ...inactive]);
    };
    subStatusSig.subscribe(recompute);
    customerSig.subscribe(recompute);
    return {
      active: asReadable(activeSig),
      inactive: asReadable(inactiveSig),
      all: asReadable(allSig),
      byProductIds: (ids) => {
        // Active entitlements carry full state (renewedAt, expiresAt, …).
        const active = activeSig.value.filter((e) =>
          e.productIds.some((p) => ids.includes(p)),
        );
        const seen = new Set(active.map((e) => e.id));

        // Real inactive state from the last /entitlements read — richer
        // than a config stub (the server actually knows it lapsed).
        const inactive = inactiveSig.value.filter(
          (e) => !seen.has(e.id) && e.productIds.some((p) => ids.includes(p)),
        );
        for (const e of inactive) seen.add(e.id);

        // Config-derived stubs (isActive=false) — purchase events upgrade
        // them later.
        const fromConfig: Entitlement[] = [];
        const map = entitlementsByProductIdSig.value;
        for (const productId of ids) {
          for (const entId of map.get(productId) ?? []) {
            if (seen.has(entId)) continue;
            seen.add(entId);
            fromConfig.push({
              id: entId,
              type: "SERVICE_LEVEL",
              isActive: false,
              productIds: [productId],
            });
          }
        }
        return [...active, ...inactive, ...fromConfig];
      },
    };
  })();

  let disposed = false;

  const ready: Promise<void> = runtime
    .runPromise(configure)
    .then(() => {
      // Fire controller.onConfigured() AFTER configure completes so the
      // controller can detect a returning ?code=… redirect, redeem it,
      // and start web_entitlements polling. Best-effort.
      if (purchaseController.onConfigured) {
        purchaseController.onConfigured().catch((cause: unknown) =>
          logViaRuntime(
            "transactions",
            "purchaseController.onConfigured failed",
            cause,
          ),
        );
      }
    })
    .catch((cause: unknown) => {
      if (disposed) return;
      statusSig.set("failed");
      throw translateInternalError(cause);
    });
  void ready.catch(() => {});
  void ready.then(markReadySettled, markReadySettled);

  const sw: Superwall = {
    apiKey: opts.apiKey,
    ready,
    isConfigured: asReadable(configuredSig),
    configurationStatus: asReadable(statusSig),

    user,
    placements,
    register,
    purchases,
    entitlements,

    redeem: async (code) => {
      const { outcome, result } = await redeemCode(code);
      // Mirror the automatic `?code=` path: a successful redeem that granted
      // entitlements flips subscription status through the public setter so
      // the delegate / event chain fires.
      if (outcome.status === "success" && outcome.entitlements.length > 0) {
        purchases.setSubscriptionStatus({
          status: "ACTIVE",
          entitlements: outcome.entitlements,
        });
      }
      return result;
    },

    subscriptionStatus: asReadable(subStatusSig),
    customerInfo: asReadable(customerSig),
    entitlementsToken: asReadable(entitlementsTokenSig),
    latestPaywallInfo: asReadable(latestPaywallSig),
    isPaywallPresented: asReadable(presentedSig),
    activePaywall: asReadable(activePaywallSig),

    events: target,

    logLevel: asReadable(logLevelSig),
    locale: asReadable(localeSig),

    setLogLevel: (level) => {
      logLevelSig.set(level);
      runFireAndForget(
        "superwallCore",
        "setLogLevel(): logger update failed",
        Effect.gen(function* () {
          const logger = yield* Logger;
          yield* logger.setLevel(level);
        }),
      );
    },
    setLocale: (locale) => localeSig.set(locale),
    setInterfaceStyle: (style) => {
      interfaceStyleOverride = style;
    },
    setDelegate: (delegate) => {
      runFireAndForget(
        "superwallCore",
        "setDelegate(): bus.setDelegate failed",
        Effect.gen(function* () {
          const bus = yield* EventBus;
          yield* bus.setDelegate(delegate);
        }),
      );
    },

    reset: async () => {
      await runPublic(
        resetState(),
      );
      // Identity changed → re-run the post-configure entitlements check for
      // the new (anonymous) identity. Reset left status at UNKNOWN; this
      // resolves it to INACTIVE (no entitlements) or ACTIVE (device-scoped
      // ones) instead of waiting for the next poll. Best-effort.
      if (purchaseController.onConfigured) {
        await purchaseController
          .onConfigured()
          .catch((cause: unknown) =>
            logViaRuntime(
              "transactions",
              "purchaseController.onConfigured (post-reset) failed",
              cause,
            ),
          );
      }
    },

    dismiss: (reason: PaywallCloseReason = "systemLogic") => {
      // Stash the reason so the register() finally-block can read it and
      // surface it on `paywall_close` event params + `PaywallInfo`.
      pendingCloseReason = reason;
      currentAbort?.abort();
      try {
        activePresenter?.dismiss(reason);
      } catch {}
    },

    track: (event, properties = {}) => {
      if (_isOptedOut) return;
      runFireAndForget(
        "superwallCore",
        `track(${event}): publishCustom failed`,
        Effect.gen(function* () {
          const bus = yield* EventBus;
          yield* bus.publishCustom(event, properties);
        }),
      );
    },

    page: (name, properties = {}) => {
      if (_isOptedOut) return;
      const pageCtx: Record<string, JsonValue> = {};
      try {
        if (typeof location !== "undefined") {
          pageCtx.url = location.href;
          pageCtx.path = location.pathname;
          pageCtx.search = location.search;
        }
      } catch {}
      try {
        if (typeof document !== "undefined") {
          pageCtx.referrer = document.referrer;
          pageCtx.title = document.title;
        }
      } catch {}
      runFireAndForget(
        "superwallCore",
        "page(): page_view publish failed",
        Effect.gen(function* () {
          const bus = yield* EventBus;
          yield* bus.publish("page_view", {
            ...(name !== undefined && { name }),
            url: (pageCtx.url as string) ?? "",
            path: (pageCtx.path as string) ?? "",
            referrer: (pageCtx.referrer as string) ?? "",
            title: (pageCtx.title as string) ?? "",
            search: (pageCtx.search as string) ?? "",
            properties,
          });
        }),
      );
    },

    refreshConfiguration: () =>
      runPublic(
        Effect.gen(function* () {
          const config = yield* ConfigService;
          const assignments = yield* AssignmentService;
          // ConfigService.fetch is serialized by its actor — concurrent
          // refresh calls share the in-flight transition.
          yield* config.fetch();
          yield* eagerAssign(config, assignments);
          yield* applyEntitlementsByProductId(config);
          yield* confirmAssignments(assignments);
          yield* config.preload();
          // Background, like every other pass: it may wait out a presented
          // paywall, which must not hold refreshConfiguration() open.
          yield* Effect.forkDaemon(warmPaywalls(config));
        }),
      ),

    dispose: async () => {
      if (disposed) return;
      disposed = true;
      try {
        purchaseController.dispose?.();
      } catch {}
      _clearDefault(sw);
      await runtime.dispose();
    },
  };

  _registerDefault(sw);

  return sw;
};
