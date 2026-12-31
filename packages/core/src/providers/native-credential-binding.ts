import { add, copyValue, digest, freeze, id, integer, sameValue, text, type Immutable } from "../authoring/value";
import { connectionIdSchema, providerIdSchema, type ProviderId } from "./types";

/**
 * Internal, unmounted host-binding probe for JMC-54. Not a renderer API or package export.
 * A future qualified native ingress must establish its own caller, selected LibraryService and
 * explicit native consent event. The injected observations are synthetic until that work lands.
 * No secret access, provider transport, persistent grant, credential migration or admission opens.
 */
export interface NativeBindingContext {
  sceneId: string;
  libraryRegistration: string;
  bookId: string;
  threadId: string;
  chapterId: string;
  sourceHash: string;
  sourceVersion: number;
  mode: "discuss" | "edit";
  connectionId: string;
  providerId: ProviderId;
  modelId: string;
  accountKey: string;
  /** Host digest of the canonical provider endpoint/transport selection; never a renderer URL. */
  endpointDigest: string;
  /** Host revision of protected credential binding; replacement/removal invalidates the visit. */
  credentialGeneration: number;
  policyDigest: string;
  requestDigest: string;
}

export interface NativeBindingObservations {
  /** Host reads actual current selected owner, saved source and destination. No renderer arguments. */
  readCurrent(): Promise<unknown>;
  /** Metadata-only protected-store observation. Never call CredentialVault.get here. */
  readCredentialStatus(connectionId: string): Promise<unknown>;
  /** Host-session monotonic clock; a regression refuses and invalidates the visit. */
  nowMs(): number;
}

type ClosedReason = "invalid-host-facts" | "stale-visit" | "superseded" | "selection-or-route-changed" |
  "credential-unavailable" | "credential-changed" | "expired" | "consent-denied" |
  "unknown-or-used-consent" | "unknown-or-used-grant" | "provider-admission-unqualified";
type Closed = Readonly<{ status: "closed"; reason: ClosedReason }>;
type Visit = Readonly<{ token: object; context: Immutable<NativeBindingContext> }>;
type Review = {
  visit: Visit;
  expiry: number;
  phase: "collecting" | "pending" | "grant" | "consuming";
  token: object | null;
};
type Prepared = Readonly<{
  status: "consent-required";
  consent: object;
  /** Host-only descriptor for the native consent view; not a credential or transport grant. */
  review: Immutable<NativeBindingContext>;
  expiresAtMs: number;
}>;
type Granted = Readonly<{ status: "probe-grant"; grant: object }>;

const CONTEXT_KEYS = [
  "sceneId", "libraryRegistration", "bookId", "threadId", "chapterId", "sourceHash", "sourceVersion", "mode",
  "connectionId", "providerId", "modelId", "accountKey", "endpointDigest", "credentialGeneration", "policyDigest",
  "requestDigest"
] as const;
const CREDENTIAL_KEYS = ["status", "connectionId", "providerId", "accountKey", "endpointDigest", "credentialGeneration"] as const;
const CONSENT_TTL_MS = 120_000;
const closed = (reason: ClosedReason): Closed => Object.freeze({ status: "closed", reason });
const token = (): object => Object.freeze({});

/** Normal injected host data only, not a hostile-wire/Proxy decoder. Check the closed shape before
 * copying values, so a foreign field is never read or retained. */
function exactRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const own = Reflect.ownKeys(value);
  return own.length === keys.length && own.every((key) => {
    if (typeof key !== "string" || !keys.includes(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && descriptor.enumerable === true && "value" in descriptor;
  });
}

function checkedContext(input: unknown): Immutable<NativeBindingContext> | null {
  try {
    if (!exactRecord(input, CONTEXT_KEYS)) return null;
    const value = copyValue(input, 8_192);
    for (const key of ["sceneId", "libraryRegistration", "bookId", "threadId", "chapterId", "accountKey"]) id(value[key]);
    for (const key of ["sourceHash", "endpointDigest", "policyDigest", "requestDigest"]) digest(value[key]);
    integer(value.sourceVersion, 1);
    integer(value.credentialGeneration, 1);
    if (!connectionIdSchema.safeParse(value.connectionId).success || !providerIdSchema.safeParse(value.providerId).success ||
        (value.mode !== "discuss" && value.mode !== "edit")) return null;
    const model = value.modelId;
    text(model, 512, 2_048);
    if (model.trim().length === 0 || [...model].some((character) => {
      const unit = character.charCodeAt(0);
      return unit < 32 || unit === 127;
    })) return null;
    return freeze(value as unknown as NativeBindingContext);
  } catch {
    return null;
  }
}

function credentialMatches(input: unknown, context: Immutable<NativeBindingContext>): Closed | null {
  try {
    if (exactRecord(input, ["status"]) && input.status === "unavailable") return closed("credential-unavailable");
    if (!exactRecord(input, CREDENTIAL_KEYS)) return closed("invalid-host-facts");
    const value = copyValue(input, 2_048);
    if (value.status !== "present" || !connectionIdSchema.safeParse(value.connectionId).success ||
        !providerIdSchema.safeParse(value.providerId).success) return closed("invalid-host-facts");
    digest(value.endpointDigest);
    id(value.accountKey);
    integer(value.credentialGeneration, 1);
    return value.connectionId === context.connectionId && value.providerId === context.providerId &&
      value.accountKey === context.accountKey && value.endpointDigest === context.endpointDigest && value.credentialGeneration === context.credentialGeneration
      ? null : closed("credential-changed");
  } catch {
    return closed("invalid-host-facts");
  }
}

/**
 * Keeps at most one visit and one review/grant. Token object identity is the authority inside
 * this probe; a serialized/copy token is never accepted. This is not native caller attestation.
 * Explicit reselect/revoke synchronously invalidates the old visit even for A → B → A.
 */
export class NativeCredentialBindingProbe {
  #visit: Visit | null = null;
  #review: Review | null = null;
  #lastClock: number | null = null;

  constructor(private readonly host: NativeBindingObservations) {}

  /** Must be called only by the qualified host owner, never by a renderer selection claim. */
  selectHostVisit(input: unknown): Readonly<{ status: "visit-open"; visit: object }> | Closed {
    this.revokeHostVisit();
    const context = checkedContext(input);
    if (!context) return closed("invalid-host-facts");
    const visit = Object.freeze({ token: token(), context });
    this.#visit = visit;
    return Object.freeze({ status: "visit-open", visit: visit.token });
  }

  revokeHostVisit(): void {
    this.#visit = null;
    this.#review = null;
  }

  async prepareConsent(visit: object): Promise<Prepared | Closed> {
    const selected = this.#visit;
    if (!selected || selected.token !== visit) return closed("stale-visit");
    let expiry: number;
    try {
      expiry = add(this.#clock(), CONSENT_TTL_MS);
    } catch {
      this.revokeHostVisit();
      return closed("invalid-host-facts");
    }
    if (this.#visit !== selected) return closed("stale-visit");
    // A new review supersedes pending consent, a grant and in-flight work, even for the same visit.
    const review: Review = { visit: selected, expiry, phase: "collecting", token: null };
    this.#review = review;
    const refusal = await this.#observe(review);
    // Recheck after the promise returns; an intervening native event may have invalidated this review.
    const guard = this.#guard(review);
    if (refusal || guard) {
      this.#clear(review);
      return guard ?? refusal!;
    }
    const consent = token();
    review.phase = "pending";
    review.token = consent;
    return Object.freeze({ status: "consent-required", consent, review: selected.context, expiresAtMs: expiry });
  }

  /** Host-only explicit native decision. A probe-grant still does not permit dispatch. */
  recordNativeDecision(visit: object, consent: object, decision: "approve" | "deny"): Granted | Closed {
    const review = this.#review;
    if (!review || review.visit.token !== visit || review.phase !== "pending" || review.token !== consent) {
      return closed("unknown-or-used-consent");
    }
    const guard = this.#guard(review);
    review.token = null; // The pending consent is one-use, including denial.
    if (guard || decision !== "approve") {
      this.#clear(review);
      return guard ?? closed("consent-denied");
    }
    const grant = token();
    review.phase = "grant";
    review.token = grant;
    return Object.freeze({ status: "probe-grant", grant });
  }

  /**
   * Consumes a one-use synthetic grant prior to any awaited check. Even matching live facts
   * always settle CLOSED. No zero-price label, zero-looking value or caller boolean opens it.
   * Actual durable reservation/settlement and provider all-charge enforcement remain external.
   */
  async consumeProbeGrant(visit: object, grant: object): Promise<Closed> {
    const review = this.#review;
    if (!review || review.visit.token !== visit || review.phase !== "grant" || review.token !== grant) {
      return closed("unknown-or-used-grant");
    }
    review.phase = "consuming";
    review.token = null;
    const refusal = await this.#observe(review);
    const guard = this.#guard(review);
    this.#clear(review);
    return guard ?? refusal ?? closed("provider-admission-unqualified");
  }

  #clock(): number {
    const now = integer(this.host.nowMs());
    if (this.#lastClock !== null && now < this.#lastClock) throw new Error("clock-regression");
    this.#lastClock = now;
    return now;
  }

  #clear(review: Review): void {
    if (this.#review === review) this.#review = null;
  }

  #guard(review: Review): Closed | null {
    if (this.#visit !== review.visit) return closed("stale-visit");
    if (this.#review !== review) return closed("superseded");
    try {
      const now = this.#clock();
      if (this.#visit !== review.visit) return closed("stale-visit");
      if (this.#review !== review) return closed("superseded");
      return now >= review.expiry ? closed("expired") : null;
    } catch {
      this.revokeHostVisit();
      return closed("invalid-host-facts");
    }
  }

  /**
   * Every awaited host observation is fenced before interpreting its result. Current selection
   * is sampled on both sides of the credential-status read, not an atomic cross-store snapshot.
   */
  async #observe(review: Review): Promise<Closed | null> {
    const context = review.visit.context;
    let guard = this.#guard(review);
    if (guard) return guard;
    let current: unknown;
    try { current = await this.host.readCurrent(); } catch {
      return this.#guard(review) ?? closed("invalid-host-facts");
    }
    guard = this.#guard(review);
    if (guard) return guard;
    const opening = checkedContext(current);
    if (!opening) return closed("invalid-host-facts");
    if (!sameValue(opening, context)) return closed("selection-or-route-changed");
    guard = this.#guard(review);
    if (guard) return guard;

    let credential: unknown;
    try { credential = await this.host.readCredentialStatus(context.connectionId); } catch {
      return this.#guard(review) ?? closed("credential-unavailable");
    }
    guard = this.#guard(review);
    if (guard) return guard;
    const refusal = credentialMatches(credential, context);
    if (refusal) return refusal;
    guard = this.#guard(review);
    if (guard) return guard;

    try { current = await this.host.readCurrent(); } catch {
      return this.#guard(review) ?? closed("invalid-host-facts");
    }
    guard = this.#guard(review);
    if (guard) return guard;
    const closing = checkedContext(current);
    if (!closing) return closed("invalid-host-facts");
    return sameValue(closing, context) ? null : closed("selection-or-route-changed");
  }
}
