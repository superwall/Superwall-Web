// Public event surface — wire-bound + local-only event maps, the typed
// EventTarget, and the global delegate interface.

import type {
  CheckoutCompletion,
  ConfirmedAssignment,
  CustomerInfo,
  DiscountRedemptionReason,
  IntegrationAttribute,
  JsonValue,
  PaywallCloseReason,
  PaywallInfo,
  PaywallPresentationRequestStatusReason,
  PaywallPresentationRequestStatusType,
  PaywallResult,
  Product,
  RedemptionCode,
  RedemptionResult,
  RestoreType,
  StoreTransaction,
  Survey,
  SubscriptionStatus,
  TransactionProduct,
  TriggerResult,
  UserAttributes,
} from "./types.ts";

// Wire-bound events — POSTed to the collector.
export interface SuperwallEventMap {
  // lifecycle
  first_seen: {};
  app_open: {};
  app_close: {};
  app_launch: {};
  app_install: {};
  session_start: {};
  reset: {};
  config_refresh: {};
  config_fail: {};
  config_attributes: {};
  confirm_all_assignments: { assignments?: ConfirmedAssignment[] };
  device_attributes: { attributes: Record<string, JsonValue> };
  user_attributes: { attributes: Partial<UserAttributes> };
  integration_attributes: {
    audienceFilterParams: Partial<Record<IntegrationAttribute, string>>;
  };
  identity_alias: {};
  deepLink_open: { uri: string };

  // subscription / customer
  subscriptionStatus_didChange: {};
  customerInfo_didChange: { from: CustomerInfo; to: CustomerInfo };

  // placements
  trigger_fire: { placementName: string; result: TriggerResult };
  paywallPresentationRequest: {
    status: PaywallPresentationRequestStatusType;
    reason?: PaywallPresentationRequestStatusReason;
  };

  // paywall lifecycle
  paywall_open: { paywall_info: PaywallInfo };
  paywall_page_view: { paywallInfo: PaywallInfo };
  paywall_close: { paywall_info: PaywallInfo; close_reason: PaywallCloseReason };
  paywall_decline: { paywall_info: PaywallInfo };
  paywallPreload_start: { paywallCount: number };
  paywallPreload_complete: { paywallCount: number };
  paywallResponseLoad_start: { triggeredPlacementName?: string };
  paywallResponseLoad_notFound: { triggeredPlacementName?: string };
  paywallResponseLoad_complete: {
    triggeredPlacementName?: string;
    paywall_info: PaywallInfo;
  };
  paywallResponseLoad_fail: { triggeredPlacementName?: string };
  paywallWebviewLoad_start: { paywall_info: PaywallInfo };
  paywallWebviewLoad_complete: { paywall_info: PaywallInfo };
  paywallWebviewLoad_fail: { paywall_info: PaywallInfo; errorMessage?: string };
  paywallWebviewLoad_timeout: { paywall_info: PaywallInfo };
  paywallProductsLoad_start: {
    triggeredPlacementName?: string;
    paywall_info: PaywallInfo;
  };
  paywallProductsLoad_complete: {
    triggeredPlacementName?: string;
    paywall_info: PaywallInfo;
  };
  paywallProductsLoad_fail: {
    errorMessage?: string;
    triggeredPlacementName?: string;
    paywall_info: PaywallInfo;
  };
  paywallResourceLoad_fail: { url: string; error: string };
  shimmerView_start: {};
  shimmerView_complete: { duration: number };

  // surveys
  survey_response: {
    survey: Survey;
    selected_option: { id: string; title: string };
    custom_response: string | null;
    paywall_info: PaywallInfo;
  };
  survey_close: { survey: Survey; paywall_info: PaywallInfo };

  // transactions
  transaction_start: { product: Product; paywall_info: PaywallInfo };
  transaction_complete: {
    transaction?: StoreTransaction;
    product: Product;
    paywall_info: PaywallInfo;
    product_identifier: string;
    /** Stripe transaction id (from the paywall's post_checkout_complete
     *  payload). Web-specific — the StoreKit-shaped `transaction` field
     *  doesn't carry it. Absent on test-mode paywalls and any flow that
     *  doesn't produce a Stripe Checkout Session. */
    transaction_id?: string;
    /** The `customTransactionId` a custom `PurchaseController` was given
     *  for this purchase. Sent as `$original_transaction_identifier`, the key
     *  server-reported custom store revenue is attributed by. */
    original_transaction_identifier?: string;
    /** ISO 4217 currency code (e.g. "USD"). Web-specific revenue data. */
    currency?: string;
    /** Transaction value in `currency` units. Web-specific revenue data. */
    value?: number;
  };
  transaction_fail: { error: string; paywall_info: PaywallInfo };
  transaction_abandon: { product: Product; paywall_info: PaywallInfo };
  transaction_timeout: { paywall_info: PaywallInfo };
  transaction_restore: { restoreType: RestoreType; paywall_info: PaywallInfo };
  restore_start: {};
  restore_complete: {};
  restore_fail: { reason: string };
  /** First-time non-trial activation. Emitted alongside `transaction_complete`
   *  for recurring subscriptions without a free-trial offer (free trials
   *  emit `freeTrial_start` instead). */
  subscription_start: { product: Product; paywall_info: PaywallInfo };
  freeTrial_start: {
    product: Product;
    paywall_info: PaywallInfo;
    trial_end_date: string;
  };
  nonRecurringProduct_purchase: {
    product: TransactionProduct;
    paywall_info: PaywallInfo;
  };

  // analytics
  /** SPA / full-page navigation event. Auto-populated with page context;
   *  caller may supply additional `properties`. */
  page_view: {
    name?: string;
    url: string;
    path: string;
    referrer: string;
    title: string;
    search: string;
    properties: Record<string, JsonValue>;
  };

  // enrichment
  enrichment_start: {};
  enrichment_complete: {
    userEnrichment: Record<string, JsonValue | null>;
    deviceEnrichment: Record<string, JsonValue | null>;
  };
  enrichment_fail: {};

  // discounts (Stripe promotion codes)
  /** A Stripe promotion code was successfully applied to the presented paywall.
   *  Fires for SDK-initiated `redeemDiscount(...)` calls AND in-paywall "Redeem
   *  Discount" button redemptions. Wire-bound for analytics; correlate to the
   *  paywall session via the `$presentation_id` auto-context. */
  discount_redeem_complete: {
    code: string;
    /** Number of Stripe products re-priced. */
    appliedProductCount?: number;
    paywall_info: PaywallInfo;
  };
  /** A Stripe promotion-code redemption was rejected (invalid/unknown code, no
   *  applicable products, backend error). Sibling to `discount_redeem_complete`;
   *  wire-bound for analytics on failed redemption attempts. */
  discount_redeem_fail: {
    code: string;
    /** Why it was rejected. Open union — see {@link DiscountRedemptionReason}. */
    reason?: DiscountRedemptionReason | (string & {});
    paywall_info: PaywallInfo;
  };

  // custom
  custom_placement: {
    placementName: string;
    paywall_info: PaywallInfo;
    params: Record<string, JsonValue>;
  };

  // misc
  review_requested: { count: number };
  permission_requested: { permissionName: string; paywallIdentifier: string };
  permission_granted: { permissionName: string; paywallIdentifier: string };
  permission_denied: { permissionName: string; paywallIdentifier: string };
}

// Local-only events — never POSTed to the collector.
export interface LocalSuperwallEventMap {
  /** Paywall asked to navigate to an in-app URL. Bridged to
   *  `SuperwallDelegate.onPaywallWillOpenURL`. */
  paywallWillOpenURL: {
    url: string;
    /** Paywall meant the URL to open in a payment sheet rather than a
     *  generic in-app browser. */
    browserType?: "payment_sheet";
  };
  /** Paywall asked to follow a deep link. Bridged to
   *  `SuperwallDelegate.onPaywallWillOpenDeepLink`. */
  paywallWillOpenDeepLink: { url: string };
  /** Paywall fired a legacy `custom` postMessage
   *  (`{ event_name: "custom", data: "<name>" }` — same contract as the
   *  mobile SDKs' paywall.js bridge). Bridged to
   *  `SuperwallDelegate.onCustomPaywallAction`. */
  customPaywallAction: { name: string };
  /** A web checkout completed — the parsed `post_checkout_complete` payload,
   *  exactly as `handler.onPurchase` / the purchased `PaywallResult` see it.
   *  Notification only: fires for every completed checkout, whether the SDK's
   *  default handling or a `handler.onPurchase` override takes it from there,
   *  and before either runs. Bridged to
   *  `SuperwallDelegate.onCheckoutCompleted`. Local-only. */
  checkoutCompleted: { checkout: CheckoutCompletion; paywallInfo: PaywallInfo };
  /** A completed checkout carried redemption codes. Fires whether or not
   *  the server already claimed the purchase (`claimed` says which). The SDK
   *  never redeems them itself, so they're yours to show, deep-link into
   *  your app, or `sw.redeem()`. The same codes also arrive on
   *  `handler.onPurchase` and on the purchased `PaywallResult`'s `checkout`.
   *  Bridged to `SuperwallDelegate.onRedemptionCodesReceived`. Local-only —
   *  the backend already records the redemption server-side. */
  redemptionCodesReceived: {
    codes: RedemptionCode[];
    /** Whether the server already bound the purchase to this device + user.
     *  See `CheckoutCompletion.claimed`. */
    claimed: boolean;
    productId: string;
    checkoutContextId: string;
    paywallInfo: PaywallInfo;
  };
}

export type AllSuperwallEvents = SuperwallEventMap & LocalSuperwallEventMap;

export type SuperwallCustomEvent<K extends keyof AllSuperwallEvents> =
  CustomEvent<AllSuperwallEvents[K]>;

/**
 * `EventTarget` subclass with typed `addEventListener` / `removeEventListener`
 * over the union of wire-bound and local-only events. Listener cleanup uses
 * the standard `AbortSignal` option.
 */
export class SuperwallEventTarget extends EventTarget {
  override addEventListener<K extends keyof AllSuperwallEvents>(
    type: K,
    listener: (event: SuperwallCustomEvent<K>) => void,
    options?: AddEventListenerOptions | boolean,
  ): void;
  override addEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: AddEventListenerOptions | boolean,
  ): void;
  override addEventListener(
    type: string,
    callback:
      | EventListenerOrEventListenerObject
      | ((event: SuperwallCustomEvent<keyof AllSuperwallEvents>) => void)
      | null,
    options?: AddEventListenerOptions | boolean,
  ): void {
    if (callback === null) return;
    // happy-dom (and older runtimes) silently ignore `{ signal }`, so we
    // wire abort-driven removal manually for cross-runtime parity.
    const handler = callback as EventListener;
    if (typeof options === "object" && options !== null && options.signal) {
      const signal = options.signal;
      if (signal.aborted) return;
      const stripped: AddEventListenerOptions = {
        ...(options.capture !== undefined && { capture: options.capture }),
        ...(options.once !== undefined && { once: options.once }),
        ...(options.passive !== undefined && { passive: options.passive }),
      };
      super.addEventListener(type, handler, stripped);
      const onAbort = () => super.removeEventListener(type, handler, stripped);
      signal.addEventListener("abort", onAbort, { once: true });
      return;
    }
    super.addEventListener(type, handler, options);
  }

  override removeEventListener<K extends keyof AllSuperwallEvents>(
    type: K,
    listener: (event: SuperwallCustomEvent<K>) => void,
    options?: EventListenerOptions | boolean,
  ): void;
  override removeEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: EventListenerOptions | boolean,
  ): void;
  override removeEventListener(
    type: string,
    callback:
      | EventListenerOrEventListenerObject
      | ((event: SuperwallCustomEvent<keyof AllSuperwallEvents>) => void)
      | null,
    options?: EventListenerOptions | boolean,
  ): void {
    super.removeEventListener(type, callback as EventListener | null, options);
  }
}

// Global delegate — sibling to per-listener and per-placement callbacks.
export interface SuperwallDelegate {
  // subscription / customer
  onSubscriptionStatusChange?(
    from: SubscriptionStatus,
    to: SubscriptionStatus,
  ): void;
  onCustomerInfoChange?(from: CustomerInfo, to: CustomerInfo): void;
  onUserAttributesChange?(newAttributes: Partial<UserAttributes>): void;

  // paywall lifecycle (typed convenience around the wire events)
  onPaywallWillPresent?(info: PaywallInfo): void;
  onPaywallDidPresent?(info: PaywallInfo): void;
  onPaywallWillDismiss?(info: PaywallInfo): void;
  onPaywallDidDismiss?(info: PaywallInfo): void;
  onPaywallWillOpenURL?(url: string): void;
  /** Consumer is responsible for routing the URL into the host app
   *  (e.g. `next/navigation` push, React Router navigate). */
  onPaywallWillOpenDeepLink?(url: string): void;

  // legacy `custom` postMessage
  onCustomPaywallAction?(name: string): void;

  // redemption — fires when a `?code=` (web entitlement) redirect arrives
  // or `sw.redeem(code)` is called, and the SDK is about to POST it / has
  // finished POSTing it.
  onWillRedeemLink?(): void;
  onDidRedeemLink?(result: RedemptionResult): void;
  /** A web checkout completed. Notification only — log it, forward it to
   *  analytics; to change what the SDK does next, use `handler.onPurchase` on
   *  the `register()` call instead. Typed convenience around the local-only
   *  `checkoutCompleted` event. */
  onCheckoutCompleted?(checkout: CheckoutCompletion, info: PaywallInfo): void;
  /** A completed checkout carried redemption codes (claimed or not). Typed
   *  convenience around the local-only `redemptionCodesReceived` event. */
  onRedemptionCodesReceived?(codes: RedemptionCode[], info: PaywallInfo): void;

  // logging
  onLog?(
    level: "debug" | "info" | "warn" | "error" | "none",
    scope: string,
    message: string | null,
    info: Record<string, JsonValue> | null,
    error: string | null,
  ): void;

  /** Catch-all that receives every dispatched event in EventTarget order.
   *  Useful for analytics / logging forwarders. */
  onEvent?<K extends keyof SuperwallEventMap>(
    name: K,
    detail: SuperwallEventMap[K],
  ): void;
}

/** Event names the wire emitter MUST NOT POST to the collector. */
export const LOCAL_ONLY: ReadonlySet<string> = new Set<keyof LocalSuperwallEventMap>([
  "paywallWillOpenURL",
  "paywallWillOpenDeepLink",
  "customPaywallAction",
  "checkoutCompleted",
  "redemptionCodesReceived",
]);
