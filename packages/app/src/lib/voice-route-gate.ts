/**
 * Pure voice-presentation transition check. No navigation, host, capture or turn authority.
 * Actual mounted owners supply fresh attributable facts and the independently checked
 * presentation that remains outside the chat after a visual hide. Missing is never absent.
 * A result is not permission to send, stop, change mode or write; the caller still owns action.
 */
export const VOICE_ROUTE_OWNER_ROLES = ["handsFreeSession", "discussTurn", "ambientTurn", "ambientSpeech", "ambientDictation", "editorDictation"] as const;
export type VoiceRouteOwnerRole = typeof VOICE_ROUTE_OWNER_ROLES[number];
export type VoiceRouteIntentKind = "hide-chat" | "change-mode" | "change-scope";
export type VoiceRouteOwnerPhase = "absent" | "settled" | "awaiting-ack" | "active" | "stop-pending" |
  "start-unconfirmed" | "stop-unconfirmed" | "unknown";
export type VoiceRouteTarget = "status" | "stop" | "retry-stop" | "pending-stop" | "retained-details";

export interface VoiceRouteScope {
  readonly libraryId: string;
  readonly bookId: string;
  readonly chapterId: string | null;
  readonly threadId: string | null;
  /** Rotates for each actual route visit, including A→B→A. */
  readonly visit: object;
}

export interface VoiceRouteIntent {
  readonly scope: Readonly<VoiceRouteScope>;
  readonly kind: VoiceRouteIntentKind;
  readonly token: object;
}

export interface VoiceRouteOwnerFact {
  readonly scope: VoiceRouteScope;
  /** Actual controller or authoritative absence/terminal observer. */
  readonly owner: object;
  /** Rotates on phase, retained content, target or geometry change. */
  readonly revision: object;
  readonly phase: VoiceRouteOwnerPhase;
  /** An unacknowledged draft, error, result, recovery or other retained owner data. */
  readonly retained: boolean;
  /** Actual owner-required targets, not invented targets inferred from a display phase. */
  readonly targets: readonly VoiceRouteTarget[];
}

export interface VoiceRouteVisibility {
  readonly intent: VoiceRouteIntent;
  readonly role: VoiceRouteOwnerRole;
  readonly owner: object;
  readonly revision: object;
  /** The checked surface is outside the chat being hidden, not an in-flow legacy strip. */
  readonly presentation: "floating" | "checked-dedicated";
  readonly controllerRetained: true;
  /** Actual independent layout/focus/availability receipt, not merely a React prop. */
  readonly checkedVisible: true;
  readonly visibleTargets: readonly VoiceRouteTarget[];
}

export interface VoiceRouteFacts {
  readonly scope: VoiceRouteScope;
  /** Actual latest explicit intent, synchronously retired on replacement/exit. */
  readonly latestIntent: VoiceRouteIntent | null;
  readonly owners: Readonly<Record<VoiceRouteOwnerRole, VoiceRouteOwnerFact>>;
  /** Empty only when none of the current owners requires visible retained/active controls. */
  readonly afterHide: readonly VoiceRouteVisibility[];
}

export type VoiceRouteRefusal = "stale-scope" | "owner-unknown" | "owner-active" | "owner-unconfirmed" |
  "retained-evidence" | "presentation-unconfirmed";
export type VoiceRouteDecision =
  | Readonly<{ kind: "presentation-safe"; dispatchAllowed: false; intent: VoiceRouteIntent }>
  | Readonly<{ kind: "refused"; dispatchAllowed: false; reason: VoiceRouteRefusal; role?: VoiceRouteOwnerRole }>;

const TARGETS = ["status", "stop", "retry-stop", "pending-stop", "retained-details"] as const;
const INTENTS = ["hide-chat", "change-mode", "change-scope"] as const;
const PHASES = ["absent", "settled", "awaiting-ack", "active", "stop-pending", "start-unconfirmed", "stop-unconfirmed", "unknown"] as const;
const object = (value: unknown): value is object => !!value && typeof value === "object";
const identifier = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function validScope(scope: VoiceRouteScope | null | undefined): scope is VoiceRouteScope {
  return !!scope && object(scope) && identifier(scope.libraryId) && identifier(scope.bookId) &&
    (scope.chapterId === null || identifier(scope.chapterId)) && (scope.threadId === null || identifier(scope.threadId)) &&
    object(scope.visit);
}

function sameScope(a: VoiceRouteScope | null | undefined, b: VoiceRouteScope | null | undefined): boolean {
  return validScope(a) && validScope(b) && a.visit === b.visit && a.libraryId === b.libraryId &&
    a.bookId === b.bookId && a.chapterId === b.chapterId && a.threadId === b.threadId;
}

/** Dense, own data targets only. Sparse arrays cannot stand in for a visible status or Stop. */
function readTargets(value: readonly VoiceRouteTarget[] | null | undefined): readonly VoiceRouteTarget[] | null {
  try {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return null;
    const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0 || length > TARGETS.length ||
        Reflect.ownKeys(value).length !== length + 1) return null;
    const targets: VoiceRouteTarget[] = [];
    for (let index = 0; index < length; index++) {
      const entry = Object.getOwnPropertyDescriptor(value, String(index));
      if (!entry || !("value" in entry) || !entry.enumerable ||
          typeof entry.value !== "string" || !TARGETS.includes(entry.value as VoiceRouteTarget)) return null;
      targets.push(entry.value as VoiceRouteTarget);
    }
    if (new Set(targets).size !== targets.length ||
        targets.filter((target) => target === "stop" || target === "retry-stop" || target === "pending-stop").length > 1) return null;
    return targets;
  } catch {
    return null;
  }
}

function expectedTargets(fact: VoiceRouteOwnerFact): readonly VoiceRouteTarget[] {
  const targets: VoiceRouteTarget[] = [];
  if ((fact.phase !== "absent" && fact.phase !== "settled") || fact.retained) targets.push("status");
  if (fact.phase === "active") targets.push("stop");
  if (fact.phase === "stop-pending") targets.push("pending-stop");
  if (fact.phase === "stop-unconfirmed") targets.push("retry-stop");
  if (fact.retained) targets.push("retained-details");
  return targets;
}

function sameTargets(a: readonly VoiceRouteTarget[], b: readonly VoiceRouteTarget[]): boolean {
  const left = readTargets(a), right = readTargets(b);
  return !!left && !!right && left.length === right.length && left.every((target) => right.includes(target));
}

const intents = new WeakSet<VoiceRouteIntent>();
const consumedIntents = new WeakSet<VoiceRouteIntent>();
/** Capture only known immutable scope fields on a real explicit user intent, before any work. */
export function createVoiceRouteIntent(scope: VoiceRouteScope, kind: VoiceRouteIntentKind): VoiceRouteIntent | null {
  if (!validScope(scope) || !INTENTS.includes(kind)) return null;
  const intent: VoiceRouteIntent = Object.freeze({
    scope: Object.freeze({ libraryId: scope.libraryId, bookId: scope.bookId, chapterId: scope.chapterId,
      threadId: scope.threadId, visit: scope.visit }),
    kind, token: Object.freeze({})
  });
  intents.add(intent);
  return intent;
}

function refusal(reason: VoiceRouteRefusal, role?: VoiceRouteOwnerRole): VoiceRouteDecision {
  return Object.freeze({ kind: "refused", dispatchAllowed: false, reason, ...(role ? { role } : {}) });
}

/**
 * Mode/scope changes must not hide active/uncertain or retained owner evidence. Visual hide alone
 * may retain an exact same owner only if every required status/Stop/recovery target is already
 * checked outside the hidden panel, and that controller is retained. Do not use the return value
 * as a media/host permission. Evaluate only at the action boundary with the latest actual
 * destination and owner facts. One evaluation consumes the intent, even when refused; no queued
 * route opens when a later terminal or layout measurement arrives. A new explicit intent is required.
 */
export function evaluateVoiceRouteIntent(intent: VoiceRouteIntent | null, facts: VoiceRouteFacts | null): VoiceRouteDecision {
  if (!intent || !intents.has(intent) || consumedIntents.has(intent)) return refusal("stale-scope");
  // One final shape evaluation per minted intent, including stale/missing authority. A refusal
  // cannot become a queued navigation when a later terminal, layout or latest-intent fact arrives.
  consumedIntents.add(intent);
  if (!facts || facts.latestIntent !== intent || !sameScope(intent.scope, facts.scope)) return refusal("stale-scope");
  if (!facts.owners || !Array.isArray(facts.afterHide) || facts.afterHide.length > VOICE_ROUTE_OWNER_ROLES.length) {
    return refusal("owner-unknown");
  }
  for (const role of VOICE_ROUTE_OWNER_ROLES) {
    const fact = facts.owners[role];
    if (!fact || !sameScope(intent.scope, fact.scope) || !object(fact.owner) || !object(fact.revision) ||
        !PHASES.includes(fact.phase) || fact.phase === "unknown" || typeof fact.retained !== "boolean" ||
        (fact.phase === "absent" && fact.retained) ||
        !sameTargets(fact.targets, expectedTargets(fact))) return refusal("owner-unknown", role);
    const inFlight = fact.phase !== "absent" && fact.phase !== "settled";
    if (!inFlight && !fact.retained) continue;
    if (intent.kind !== "hide-chat") {
      return refusal(fact.phase === "start-unconfirmed" || fact.phase === "stop-unconfirmed" ? "owner-unconfirmed" :
        inFlight ? "owner-active" : "retained-evidence", role);
    }
    const matching = facts.afterHide.filter((receipt) => receipt?.role === role);
    const receipt = matching[0];
    if (matching.length !== 1 || !receipt || receipt.intent !== intent || receipt.owner !== fact.owner ||
        receipt.revision !== fact.revision || receipt.controllerRetained !== true || receipt.checkedVisible !== true ||
        (receipt.presentation !== "floating" && receipt.presentation !== "checked-dedicated") ||
        !sameTargets(fact.targets, receipt.visibleTargets)) return refusal("presentation-unconfirmed", role);
  }
  return Object.freeze({ kind: "presentation-safe", dispatchAllowed: false, intent });
}
