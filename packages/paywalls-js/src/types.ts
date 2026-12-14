// Public type surface for @superwall/paywalls-js. Pure types — no runtime.

import type { TransactionId, ProductIdentifier } from "./internal/brands.ts";
export type { TransactionId, ProductIdentifier } from "./internal/brands.ts";

// Cross-SDK domain types live in @superwall/core. Imported for in-file
// references and re-exported so the browser SDK's public surface is unchanged.
import type {
  JsonValue,
  SubscriptionStatus,
  ProductStore,
  LatestSubscriptionState,
  LatestSubscriptionOfferType,
  Entitlement,
  Entitlements,
  CustomEnvironmentHosts,
  NetworkEnvironment,
  PaywallPresentationStyle,
} from "@superwall/core";

export type {
  JsonValue,
  SubscriptionStatus,
  ProductStore,
  LatestSubscriptionState,
  LatestSubscriptionOfferType,
  Entitlement,
  Entitlements,
  CustomEnvironmentHosts,
  NetworkEnvironment,
  PaywallPresentationStyle,
};

// Module-augmentation surfaces. Apps extend these via `declare module
// "@superwall/paywalls-js"`. Defaults are `{}` so augmentation closes the shape.
//
// Example:
//   declare module "@superwall/paywalls-js" {
//     interface UserAttributes { email?: string; plan?: "free" | "pro" }
//     interface PlacementParams { screen?: string }
//     interface CustomCallbacks { submitEmail: { input: { email: string }; output: { ok: boolean } } }
//   }

export interface UserAttributes extends Record<string, JsonValue> {}
export interface PlacementParams {}
export interface CustomCallbacks {}

/** Shape of one `CustomCallbacks` entry: the paywall's `variables` and the
 *  `data` you send back. Use inline object types or type aliases — an
 *  `interface` isn't assignable to `Record<string, JsonValue>`, so an entry
 *  using one types its handler as `never`. */
export interface CustomCallbackDefinition {
  input?: Record<string, JsonValue>;
  output?: Record<string, JsonValue>;
}

export type ConfigurationStatus = "pending" | "configured" | "failed";

export type LogLevel = "debug" | "info" | "warn" | "error" | "none";

export type LogScope =
  | "all"
  | "cache"
  | "configManager"
  | "debugManager"
  | "device"
  | "identityManager"
  | "localization"
  | "network"
  | "paywallEvents"
  | "paywallPresentation"
  | "paywallView"
  | "placements"
  | "productsManager"
  | "superwallCore"
  | "transactions";

export interface IdentityOptions {
  /** When true, `identify()` re-fetches the config and re-runs experiment
   *  assignment for the new identity before resolving. `register()` calls
   *  block until the restore completes, so the identified user never sees a
   *  paywall picked from the anonymous identity's stale assignments.
   *  Best-effort — a failed fetch keeps the cached assignments. */
  restorePaywallAssignments?: boolean;
}

export type DeepPartial<T> = T extends object
  ? { [K in keyof T]?: DeepPartial<T[K]> }
  : T;

// Subscription & entitlements types — see @superwall/core for the
// canonical definitions (Entitlement, Entitlements, SubscriptionStatus,
// ProductStore, LatestSubscriptionState, LatestSubscriptionOfferType).
// Imported and re-exported at the top of this file.

// Purchase controller — mirrors Android `PurchaseController`. Implement to
// override SDK purchase + restore handling. SDK ships an automatic
// implementation that drives the standard Stripe-paywall + redemption-code
// flow; consumers can swap it via `createSuperwall({purchaseController})`.

export type PurchaseResult =
  | { type: "purchased" }
  | { type: "cancelled" }
  | { type: "pending" }
  | { type: "failed"; error: Error };

export type RestorationResult =
  | { type: "restored" }
  | { type: "failed"; error: Error };

/** A purchase your `PurchaseController` answered `pending` — or never
 *  answered, because the page navigated away. Kept for 24 hours so the page
 *  the buyer returns to can finish it; see
 *  `sw.purchases.completePendingPurchase()`. */
export interface PendingPurchase {
  product: Product;
  /** The paywall the purchase started from (placement and experiment
   *  included), minus its templates and raw product payloads. */
  paywallInfo: PaywallInfo;
  /** ISO time the controller was called. */
  startedAt: string;
  /** The id your controller was given for this purchase. */
  customTransactionId: string;
}

/** What the SDK tells your `PurchaseController` about one purchase. */
export interface PurchaseContext {
  /**
   * Superwall's id for this purchase: a fresh lowercase UUID per call.
   *
   * Put it on your checkout (for example as Stripe metadata) and send it
   * back as `custom_transaction_id` on the custom store event your server
   * reports for the sale. The SDK reports the same id as the original
   * transaction of the paywall's `transaction_complete`, which is how the
   * revenue gets linked to the paywall, placement and experiment that sold
   * it. Without it the revenue still counts, unattributed.
   */
  customTransactionId: string;
}

/** What your checkout actually sold, passed to
 *  `sw.purchases.completePendingPurchase()`. All optional: the SDK only
 *  knows which buy button was tapped, not what happened on your checkout
 *  page. There is no amount here on purpose — revenue is never taken from
 *  the browser; report it from your server with the purchase's
 *  `customTransactionId`. */
export interface PendingPurchaseCompletion {
  /** The product that was bought, when it isn't the one whose button was
   *  tapped (the buyer changed plan on your checkout or billing portal). */
  productId?: string;
  /** Your payment provider's id for the transaction or subscription. */
  transactionId?: string;
}

export interface PurchaseController {
  purchase(product: Product, context: PurchaseContext): Promise<PurchaseResult>;
  restorePurchases(): Promise<RestorationResult>;
  /** Optional one-shot lifecycle hook called once `configure()` settles.
   *  The default automatic controller uses it to detect a returning
   *  redemption-code redirect and start polling for web entitlements. */
  onConfigured?(): Promise<void>;
  /** Optional teardown called from `sw.dispose()`. The default automatic
   *  controller clears its entitlements-polling interval here so timers
   *  don't leak past the SDK instance's lifetime. */
  dispose?(): void;
}

export interface Product {
  id: string;
  name?: string;
  entitlements: Entitlement[];
  store: ProductStore;
}

export interface CustomerInfo {
  userId: string;
  subscriptions: SubscriptionTransaction[];
  nonSubscriptions: NonSubscriptionTransaction[];
  entitlements: Entitlement[];
}

export interface SubscriptionTransaction {
  transactionId: TransactionId;
  productId: ProductIdentifier;
  purchaseDate: number; // ms since epoch
  willRenew: boolean;
  isRevoked: boolean;
  isInGracePeriod: boolean;
  isInBillingRetryPeriod: boolean;
  isActive: boolean;
  expirationDate?: number;
  offerType?: LatestSubscriptionOfferType;
  subscriptionGroupId?: string;
  store?: ProductStore;
}

export interface NonSubscriptionTransaction {
  transactionId: TransactionId;
  productId: ProductIdentifier;
  purchaseDate: number;
  isConsumable: boolean;
  isRevoked: boolean;
  store?: ProductStore;
}

export interface StoreTransaction {
  configRequestId: string;
  appSessionId: string;
  transactionDate?: string;
  originalTransactionIdentifier: string;
  storeTransactionId?: string;
  originalTransactionDate?: string;
  webOrderLineItemID?: string;
  appBundleId?: string;
  subscriptionGroupId?: string;
  isUpgraded?: boolean;
  expirationDate?: string;
  offerId?: string;
  revocationDate?: string;
}

export type RestoreType =
  | { type: "viaPurchase"; storeTransaction?: StoreTransaction }
  | { type: "viaRestore" };

export interface TransactionProduct {
  id: string;
  store: ProductStore;
  isConsumable?: boolean;
}

export interface PageViewData {
  pageNodeId: string;
  flowPosition: number;
  pageName: string;
  navigationNodeId: string;
  previousPageNodeId?: string;
  previousFlowPosition?: number;
  navigationType: string;
  timeOnPreviousPageMs?: number;
}

// Paywall

// Surveys

/** When a survey should be shown relative to the paywall's outcome. */
export type SurveyShowCondition = "ON_MANUAL_CLOSE" | "ON_PURCHASE";

export interface SurveyOption {
  id: string;
  title: string;
}

/**
 * Post-paywall questionnaire attached to a paywall in the dashboard.
 * Up to one survey is shown per `assignmentKey`; subsequent paywall
 * dismissals dedupe via persisted storage.
 *
 * `presentationProbability` (0–1) is the chance the survey is shown
 * when its `presentationCondition` is met; the remainder is the
 * holdout group.
 */
export interface Survey {
  id: string;
  /** Stable key — once persisted, the SDK never re-shows for the same one. */
  assignmentKey: string;
  title: string;
  message: string;
  options: SurveyOption[];
  presentationCondition: SurveyShowCondition;
  /** 0–1. 0 = always holdout; 1 = always shown. */
  presentationProbability: number;
  /** Append an "Other" option that opens a free-text input. */
  includeOtherOption: boolean;
  /** Append a "Close" option that dismisses without selection. */
  includeCloseOption: boolean;
}

/** Outcome of `SurveyManager.presentSurveyIfAvailable`. */
export type SurveyPresentationResult = "show" | "holdout" | "noShow";

/** Outcome of a redemption-code redeem call. Surfaced on
 *  `SuperwallDelegate.onDidRedeemLink`. */
export type RedemptionResult =
  | {
      type: "success";
      code: string;
      entitlements: Entitlement[];
    }
  | {
      type: "error";
      code: string;
      error: string;
    }
  | {
      type: "expired";
      code: string;
    }
  | {
      type: "invalid";
      code: string;
    };

/** Known reasons a Stripe promotion-code redemption did not apply. The first
 *  five come from the paywall runtime's validation of the code against the
 *  checkout backend; `timeout`, `superseded`, and `paywall_dismissed` are
 *  synthesized by the SDK (no paywall response arrived within the redeem
 *  window, a newer redeem replaced this one, or the paywall went away before a
 *  result arrived). Not exhaustive — the paywall runtime may add reasons the
 *  SDK forwards verbatim (see {@link DiscountRedemptionResult.reason}). */
export type DiscountRedemptionReason =
  | "code_not_found"
  | "code_invalid"
  | "no_valid_products"
  | "no_applicable_products"
  | "error"
  | "timeout"
  | "superseded"
  | "paywall_dismissed";

/** Result of applying a Stripe promotion code to the presented paywall,
 *  returned by `ActivePaywall.redeemDiscount(...)`. Mirrors the paywall
 *  runtime's `discount_redemption_result` message. Observers instead consume
 *  the wire-bound `discount_redeem_complete` / `discount_redeem_fail` events on
 *  `sw.events` (which also fire for in-paywall "Redeem Discount" button
 *  redemptions, not only SDK-initiated ones). */
export interface DiscountRedemptionResult {
  /** The trimmed code the result refers to. */
  code: string;
  valid: boolean;
  /** Present only when `valid` is false. Typed as an open union so a
   *  future paywall-runtime reason the SDK doesn't yet know about still
   *  type-checks — match on {@link DiscountRedemptionReason} for the known
   *  values and treat anything else as an opaque string. */
  reason?: DiscountRedemptionReason | (string & {});
  /** Number of Stripe products re-priced. Present only when `valid` is true. */
  appliedProductCount?: number;
}

/** Why a paywall closed. */
export type PaywallCloseReason =
  | "systemLogic"
  | "forNextPaywall"
  | "webViewFailedToLoad"
  | "manualClose"
  | "none";

/** Whether a given close reason should complete the registration result —
 *  i.e. invoke the feature block / resolve the result handler. `forNextPaywall`
 *  and `none` short-circuit because another paywall is taking over. */
export const closeReasonShouldComplete = (r: PaywallCloseReason): boolean =>
  r !== "forNextPaywall" && r !== "none";

export interface PaywallInfo {
  /** Paywall database id (static config `paywall_responses[].id`). Sent as
   *  `$paywall_id` in analytics; `identifier` is the slug. */
  databaseId?: string;
  identifier: string;
  name: string;
  url: string;
  experiment?: Experiment;
  productIds: string[];
  products: Product[];
  presentedByPlacementWithName?: string;
  presentedByPlacementWithId?: string;
  presentedByPlacementAt?: string;
  presentedBy?: string;
  presentationSourceType?: string;
  responseLoadStartTime?: string;
  responseLoadCompleteTime?: string;
  responseLoadFailTime?: string;
  responseLoadDuration?: number;
  webViewLoadStartTime?: string;
  webViewLoadCompleteTime?: string;
  webViewLoadFailTime?: string;
  webViewLoadDuration?: number;
  productsLoadStartTime?: string;
  productsLoadCompleteTime?: string;
  productsLoadFailTime?: string;
  productsLoadDuration?: number;
  paywalljsVersion?: string;
  isFreeTrialAvailable?: boolean;
  featureGatingBehavior?: "gated" | "nonGated";
  /** Per-paywall product slot mapping from the paywall config. Each entry
   *  carries `product` (slot name like "primary"), `productId`, `product_id`.
   *  Forwarded verbatim into the paywall iframe's templates bundle so the
   *  iframe's checkout-click handler can resolve clicked product slots. */
  rawProducts?: ReadonlyArray<Record<string, JsonValue>>;
  /** Pre-encoded `paywalljs_event` base64 payload (substitutions + page
   *  styles). Sent to the iframe as a separate `accept64` after the main
   *  templates bundle. */
  paywalljsEvent?: string;
  /** Dashboard "web checkout destination" flag from config, for downstream /
   *  analytics use. Every paywall iframes its own editor URL, so the SDK
   *  doesn't branch on this for URL derivation. */
  webCheckoutDestination?: string;
  /** Per-paywall presentation style from `presentation_style_v3`. The
   *  presenter selects dimensions, position, and animation from this.
   *  Defaults to `{ type: "MODAL" }` when the wire omits / sends an
   *  unrecognized value. */
  presentationStyle?: PaywallPresentationStyle;
  /** Post-paywall surveys. The first survey whose `presentationCondition`
   *  matches the paywall outcome wins. The SDK dedupes via
   *  `assignmentKey` so a returning user only sees each survey once. */
  surveys?: Survey[];
  /** Weighted load-balanced editor URLs. When present with >1 entry, the
   *  presenter picks one by cumulative-weight random selection at mount
   *  time. When absent or single-entry, `url` is used. */
  urlEndpoints?: ReadonlyArray<{
    url: string;
    percentage: number;
    timeoutMs?: number;
  }>;
  backgroundColorHex?: string;
  darkBackgroundColorHex?: string;
  /** Raw v2 product list, forwarded verbatim into the iframe `#init=`
   *  payload alongside `resolveVariables: true`. Server resolves the
   *  per-locale `ProductVariables` instead of the SDK. */
  productsV2?: ReadonlyArray<Record<string, JsonValue>>;
  closeReason?: PaywallCloseReason;
  computedPropertyRequests?: ComputedPropertyRequest[];
  state?: Record<string, JsonValue>;
}

export interface Experiment {
  id: string;
  groupId: string;
  variant: Variant;
}

export interface Variant {
  id: string;
  type: "treatment" | "holdout";
  paywallId?: string;
}

export interface ConfirmedAssignment {
  experimentId: string;
  variant: Variant;
}

/** A redemption code from a completed web checkout. */
export interface RedemptionCode {
  /** Prefixed (`redemption_…`) code. Pass it to `sw.redeem(code)` / the
   *  mobile SDK's redeem as-is. */
  code: string;
  /** Whether the server already bound this code's purchase to the buyer. */
  claimed: boolean;
}

/** Payload of a completed web checkout — what the paywall posts once Stripe
 *  checkout AND its server-side post-checkout work are done. Handed to
 *  `handler.onPurchase` (which replaces the SDK's default handling) and
 *  carried on the purchased `PaywallResult` as `checkout`. */
export interface CheckoutCompletion {
  productId: string;
  checkoutContextId: string;
  /** `true`: the server already bound the purchase to this device + app user
   *  id — the SDK's default handling grants the entitlements locally. `false`:
   *  the server minted codes but didn't claim, and the SDK grants nothing.
   *  Either way the SDK never redeems the codes below itself, so they're
   *  still unspent; `sw.redeem(code)` attaches the purchase to the current
   *  web user if that's what you want (idempotent for the same identity). */
  claimed: boolean;
  /** Revenue enrichment. Can be absent on success (e.g. one-time prices). */
  transaction?: {
    transactionId: string;
    productIdentifier: string;
    /** ISO 4217 currency code (e.g. "USD"). */
    currency?: string;
    value?: number;
  };
  /** The checkout's codes, each with whether the server already claimed it.
   *  The SDK never redeems them, so they're unspent: show them, or pass one's
   *  `code` to `sw.redeem(code)` / the mobile SDK's redeem. Empty when the
   *  checkout minted none. */
  redemptionCodes: RedemptionCode[];
  /** Where the checkout suggests the buyer lands next: the purchase button's
   *  redirect, else the app-level redirect, else the redemption page when the
   *  button asked for it. Carries `redemption_code=` + the checkout context
   *  as query params. The SDK never navigates here — follow it yourself if
   *  you want it. */
  redirectUrl?: string;
  /** Deep links into your mobile app for the buy-on-web, redeem-in-app case —
   *  hand one to an "Open in app" button. */
  deepLinks?: { ios?: string; android?: string };
  /** Signed entitlements JWT for offline server-side verification
   *  (`@superwall/verify`). Best-effort — absent when the BE didn't sign. */
  entitlementsToken?: string;
}

export type PaywallResult =
  | {
      type: "purchased";
      productId: string;
      transaction?: StoreTransaction;
      /** The completed web checkout behind this purchase (codes, redirect,
       *  deep links, revenue data). Absent for purchases that didn't go
       *  through the paywall's Stripe checkout (test mode, custom
       *  `PurchaseController`). */
      checkout?: CheckoutCompletion;
    }
  | { type: "declined" }
  | { type: "restored" };

export type PaywallSkippedReason =
  | { type: "holdout"; experiment: Experiment }
  | { type: "noAudienceMatch" }
  | { type: "placementNotFound" }
  | { type: "userSubscribed" };

export type PresentationResult =
  | { type: "paywall"; experiment: Experiment }
  | { type: "holdout"; experiment: Experiment }
  | { type: "noAudienceMatch" }
  | { type: "placementNotFound" }
  | { type: "paywallNotAvailable" };

export type TriggerResult =
  | { type: "placementNotFound" }
  | { type: "noAudienceMatch" }
  | { type: "paywall"; experiment: Experiment }
  | { type: "holdout"; experiment: Experiment }
  | { type: "error"; error: string };

export type PaywallPresentationRequestStatusType =
  | "presentation"
  | "noPresentation"
  | "timeout";

export type PaywallPresentationRequestStatusReason =
  | { type: "debuggerPresented" }
  | { type: "paywallAlreadyPresented" }
  | { type: "holdout"; experiment: Experiment }
  | { type: "noAudienceMatch" }
  | { type: "placementNotFound" }
  | { type: "noPaywallView" }
  | { type: "noPresenter" }
  | { type: "noConfig" }
  | { type: "subsStatusTimeout" };

// Custom callbacks, computed properties, integration attributes

/** A `request_callback` from the paywall, handed to
 *  `PaywallPresentationHandler.onCustomCallback`. */
export interface CustomCallback {
  name: string;
  variables?: Record<string, JsonValue>;
}

/** Sent back to the paywall as `callback_result`. The paywall branches on
 *  `status` (its onSuccess / onFailure actions) and can read `data`. */
export interface CustomCallbackResult {
  status: "success" | "failure";
  data?: Record<string, JsonValue>;
}

type CustomCallbackName = keyof CustomCallbacks & string;
type CustomCallbackDef<K extends CustomCallbackName> =
  CustomCallbacks[K] extends CustomCallbackDefinition ? CustomCallbacks[K] : never;

/** `CustomCallbackResult` whose success `data` is checked against the
 *  callback's declared `output`. */
export type TypedCustomCallbackResult<O> =
  | { status: "success"; data?: O }
  | { status: "failure"; data?: Record<string, JsonValue> };

/** Per-name handlers typed from the `CustomCallbacks` augmentation — each
 *  gets that callback's `input` and must return its `output`. Empty (`{}`)
 *  until `CustomCallbacks` is augmented. */
export type CustomCallbackHandlers = {
  [K in CustomCallbackName]?: (
    variables: CustomCallbackDef<K>["input"],
    callback: { name: K },
  ) =>
    | TypedCustomCallbackResult<CustomCallbackDef<K>["output"]>
    | Promise<TypedCustomCallbackResult<CustomCallbackDef<K>["output"]>>;
};

export interface ComputedPropertyRequest {
  type: ComputedPropertyRequestType;
  eventName: string;
}

export type ComputedPropertyRequestType =
  | "minutesSince"
  | "hoursSince"
  | "daysSince"
  | "monthsSince"
  | "yearsSince"
  | "placementsInHour"
  | "placementsInDay"
  | "placementsInWeek"
  | "placementsInMonth"
  | "placementsSinceInstall";

export type IntegrationAttribute =
  | "adjustId"
  | "amplitudeDeviceId"
  | "amplitudeUserId"
  | "appsflyerId"
  | "brazeAliasName"
  | "brazeAliasLabel"
  | "onesignalId"
  | "fbAnonId"
  | "firebaseAppInstanceId"
  | "iterableUserId"
  | "iterableCampaignId"
  | "iterableTemplateId"
  | "mixpanelDistinctId"
  | "mparticleId"
  | "clevertapId"
  | "airshipChannelId"
  | "kochavaDeviceId"
  | "tenjinId"
  | "posthogUserId"
  | "customerioId"
  | "meta"
  | "amplitude"
  | "mixpanel"
  | "googleAds"
  | "googleAppSetId"
  | "appstackId"
  | "custom";

// Options

// CustomEnvironmentHosts + NetworkEnvironment moved to @superwall/core;
// re-exported at the top of this file.

export interface PaywallOptions {
  container?: HTMLElement | (() => HTMLElement);
  /** Warm the paywalls this user is assigned to in the background once
   *  config loads. Default `true`. Set `false` to warm only what you ask for
   *  via `placements.preloadFor()` / `preloadAll()`. The dashboard's preload
   *  setting (`disable_preload`) overrides both. */
  shouldPreload?: boolean;
  closeOnBackdrop?: boolean;
  zIndex?: number;
  isHapticFeedbackEnabled?: boolean;
  shouldShowPurchaseFailureAlert?: boolean;
  shouldShowWebRestorationAlert?: boolean;
  shouldShowWebPurchaseConfirmationAlert?: boolean;
  automaticallyDismiss?: boolean;
  /** Test-mode override. */
  onTestPurchase?: (product: Product) => Promise<"purchased" | "declined">;
}

export interface SuperwallOptions {
  paywalls?: PaywallOptions;
  networkEnvironment?: NetworkEnvironment;
  /**
   * Reported as `X-Is-Sandbox`: whether purchases on this surface are not
   * real money. The backend routes redemptions and transactions to its test
   * environment when this is true.
   *
   * Defaults to whether the SDK is in test mode
   * (`testModeBehavior: "always"`), which is the only sandbox signal the
   * browser can observe — unlike native, there's no StoreKit receipt or
   * debuggable-build flag to read. Set it explicitly when your checkout runs
   * against Stripe test keys, since that lives server-side and the SDK can't
   * detect it.
   */
  isSandbox?: boolean;
  /**
   * Reported as `X-Platform-Wrapper`. Defaults to `"Web"`; wrapper packages
   * pass their own name (`@superwall/paywalls-react` sends `"React"`).
   */
  platformWrapper?: string;
  localeIdentifier?: string;
  logging?: { level?: LogLevel; scopes?: LogScope[] };
  testModeBehavior?: "automatic" | "whenEnabledForUser" | "never" | "always";
  /** Default 6. */
  maxConfigRetryCount?: number;
  enableExperimentalDeviceVariables?: boolean;
  isExternalDataCollectionEnabled?: boolean;
  identity?: { cookieDomain?: string; cookieSecure?: boolean };
  appVersion?: string;
  appBuild?: string;
  bundleId?: string;
  /** BE/non-browser environments: `location.origin` substitute for `X-URL-Scheme`. */
  urlScheme?: string;
}

export type PartialSuperwallOptions = DeepPartial<SuperwallOptions>;

// Storage adapter — default impls live in /browser and `createMemoryStorage()`.

/**
 * Persistence layer for identity, counters, and computed properties.
 * Methods may return synchronously or as a Promise; the SDK normalizes
 * both internally.
 */
export interface StorageAdapter {
  get(key: string): string | null | Promise<string | null>;
  set(key: string, value: string): void | Promise<void>;
  remove(key: string): void | Promise<void>;
  clear?(): void | Promise<void>;
}

/**
 * Canonical storage keys the SDK reads/writes. Adapter authors who care
 * about cross-tool interop (encrypted-cookie or remote-KV adapters) should
 * treat exactly these keys as the contract.
 */
export const STORAGE_KEYS = {
  aliasId: "superwall.aliasId",
  appUserId: "superwall.appUserId",
  vendorId: "superwall.vendorId",
  deviceId: "superwall.deviceId",
  seed: "superwall.seed",
  userAttributes: "superwall.userAttributes",
  integrationAttributes: "superwall.integrationAttributes",
  firstSeenAt: "superwall.firstSeenAt",
  totalPaywallViews: "superwall.totalPaywallViews",
  lastPaywallViewAt: "superwall.lastPaywallViewAt",
  computedProperties: "superwall.computedProperties",
  /** JSON-encoded `ConfirmedAssignment[]` — replayed when network/config
   *  unavailable so cached experiment assignments survive offline. */
  assignments: "superwall.assignments",
  /** ISO timestamp of the last successful `purchases.restore()`. Used to
   *  dedupe rapid restore calls and surface to the host app. */
  lastRestoreAt: "superwall.lastRestoreAt",
  /** Cached `static_config` payload (JSON-encoded `{buildId, payload}`).
   *  Replayed on configure so offline-first works; revalidated by the next
   *  `static_config` fetch. */
  config: "superwall.config",
  /** Latest redemption response (JSON-encoded). Replayed on configure so
   *  the entitlements granted via web checkout survive page reloads. */
  latestRedemption: "superwall.latestRedemption",
  /** Last known `SubscriptionStatus` (JSON-encoded ACTIVE/INACTIVE only).
   *  Replayed on configure so reopening the page shows the cached status
   *  immediately instead of UNKNOWN until the `/entitlements` refresh lands. */
  subscriptionStatus: "superwall.subscriptionStatus",
  /** Last shown survey's `assignmentKey`. Dedupes survey presentation —
   *  the SDK never re-shows for the same key once it's persisted. */
  surveyAssignmentKey: "superwall.surveyAssignmentKey",
  /** First-touch attribution: JSON-encoded `AttributionAttributes`. UTM
   *  params + ad click IDs + referrer / landing page. Written once on
   *  first configure(); never overwritten (first-touch semantics). */
  attribution: "superwall.attribution",
  /** JSON-encoded `PendingPurchase`: a purchase a custom
   *  `PurchaseController` handed off (e.g. a redirect to a hosted checkout),
   *  kept so the return page can report it with its paywall attribution. */
  pendingPurchase: "superwall.pendingPurchase",
} as const;

export type StorageKeyName = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];
