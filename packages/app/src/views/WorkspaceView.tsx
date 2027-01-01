import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { BookOpen, Bot, ChevronLeft, Cpu, Download, FileSearch, FileText, History, Image as ImageIcon, List, Menu as MenuIcon, MessageSquare, Monitor, Moon, MoreHorizontal, Plus, Search, Settings2, Sun, TriangleAlert, Type, Volume2, type LucideIcon } from "lucide-react";
import type {
  BookDetail,
  Chapter,
  ChapterConflict,
  ChapterReadIssueReason,
  ReorderChapterResult
} from "@ai-book-studio/core/schema";
import type { ImageRecord } from "@ai-book-studio/core/images/schema";
import type { ManuscriptExportOutcome, RecoveredDraft, Result } from "@ai-book-studio/core/ipc";
import { INCOMPLETE_CHAPTER_CHARACTER, plainSaveReason } from "@ai-book-studio/core/library/errors";
import { modelDisplayName } from "@ai-book-studio/core/providers/compatibility";
import type { StorageSummary } from "@ai-book-studio/core/library/storage";
import { findModel, canRunAgent } from "@ai-book-studio/core/providers/models";
import type { ProviderId } from "@ai-book-studio/core/providers/types";
import { WRITING_TASK_PROFILES } from "@ai-book-studio/core/routing";
import { Button } from "@ai-book-studio/ui/button";
import { NoticeOutsideDialog } from "@ai-book-studio/ui/notice";
import { Dialog, DialogContent, DialogFooter } from "@ai-book-studio/ui/dialog";
import { ChapterRail } from "../components/ChapterRail";
import { ModelPickerDialog, type TurnHandoff } from "../components/ModelPickerDialog";
import { TaskPreviewDialog } from "../components/TaskPreviewDialog";
import { previewCatalogues, usableConnectionsFor, type PreviewCatalogueCache } from "../lib/task-preview-cache";
import { IllustrationDialog } from "../components/IllustrationDialog";
import { AgentDialog } from "../components/AgentDialog";
import { AmbientPanel, type AmbientLandscapeIdleFailure, type AmbientLandscapeIdleObservation } from "../components/AmbientPanel";
import { checkedAmbientExposedTarget, type AmbientIdleMoreOffer, type AmbientShortMoreHandoff } from "../lib/ambient-idle-more";
import { createWorkspaceAmbientMoreOwner, type WorkspaceAmbientMoreOwner } from "../lib/workspace-ambient-more";
import { StoryBibleDialog } from "../components/StoryBibleDialog";
import { SearchDialog } from "../components/SearchDialog";
import { FormatDialog, type FormatChange } from "../components/FormatDialog";
import { ChatPanel, type AgentTurnOptionsOrigin } from "../components/ChatPanel";
import { SettingsDialog, type SettingsSection } from "../components/SettingsDialog";
import {
  buildReviewReport,
  revalidateReviewEvidence,
  reviewNoSourceResult,
  reviewReportFreshness,
  reviewSourceSnapshotFromBookDetail,
  runReviewWork
} from "@ai-book-studio/core/review";
import {
  ManuscriptEditor,
  saveProblem,
  statusLabel,
  type EditorHandle,
  type EditorSelection,
  type SaveStatus
} from "../components/ManuscriptEditor";
import { RecoveryPanel } from "../components/RecoveryPanel";
import { RetainedConflictSummary } from "../components/RetainedConflictSummary";
import { ReviewGateDialog, type ReviewGateView } from "../components/ReviewGateDialog";
import { ReviewReportDialog, type ReviewDisplayFreshness, type ReviewRunView } from "../components/ReviewReportDialog";
import type { EditorialMetricsRequest } from "@ai-book-studio/core/review/editorial-metrics";
import {
  EditorialPreparationGate, retainsEditorialMetricsOutcome, transitionEditorialMetricsSource,
  type EditorialMetricsSourceCheck, type EditorialPreparationOwner, type EditorialPreparationTicket
} from "../lib/review-editorial-run";
import { reviewFailureCoverage } from "../lib/review-worker-validation";
import { exportBlockedMessage, exportReceipt, isCancelledOutcome, type ManuscriptExportReceipt } from "../lib/export-save";
import { runAfterReviewSave } from "../lib/review-save-gate";
import { analyzeEditorialMetricsInWorker, analyzeReviewInWorker, verifyRepetitionInWorker } from "../lib/review-worker";
import { REPETITION_VERSION } from "@ai-book-studio/core/review/repetition";
import { readerCurrentSources, reviewCitationNavigation, type Citation, type ReaderRun } from "@ai-book-studio/core/review/findings";
import { savedCitationNavigation } from "@ai-book-studio/core/review/saved-navigation";
import { citationKeyOf } from "@ai-book-studio/core/review/citation-key";
import {
  prepareSuggestion, settleSuggestion, type SuggestionPreview, type SuggestionRefusal
} from "@ai-book-studio/core/review/suggestion";
import { inlineSpanKey } from "@ai-book-studio/core/review/inline/overlap";
import type { ReviewApplyExpectation } from "../components/inline-editor/contracts";
import { suggestionRefusalMessage } from "../components/saved-review/suggestion-copy";
import type { ReviewRecordApi, ReviewRecordScope, SavedReview } from "@ai-book-studio/core/library/review-record-api";
import { mustCompatible, SchemaRefusalError } from "../lib/schema-refusal";
import { clearEditorHistory } from "../lib/editor-history";
import { ChapterNavigationGate, type ChapterNavigationRefusal, type ChapterNavigationSnapshot, type ChapterNavigationTicket } from "../lib/chapter-navigation";
import { createChapterHistoryApi, type BoundChapterHistoryApi, type ChapterHistoryClient } from "../lib/chapter-history-host";
import { ChapterHistoryDialog } from "../components/chapter-history/ChapterHistoryDialog";
import type { ChapterHistoryState } from "../components/chapter-history/types";
import { editBook, formatCount, formatWords, keptCopyText, must, pluralize } from "../lib/utils";
import type { ThemeChoice } from "../hooks/use-theme";
import { PlanningPanel } from "../components/planning/PlanningPanel";
import { PlanningNavigation } from "../components/planning/navigation";
import { SavedReviewsPanel } from "../components/saved-review/SavedReviewsPanel";
import { ReaderReviewHost } from "../components/reader-review/ReaderReviewHost";
import { ContinuationCheckinPanel } from "../components/continuation-checkin/ContinuationCheckinPanel";
import { WorkspaceToolWindow } from "../components/WorkspaceToolWindow";

export interface ChapterRequest {
  bookId: string;
  chapterId?: string | undefined;
  nonce: number;
  /** Drop unsent text and reload the chapter from disk instead of just selecting it. */
  revert: boolean;
}

/** Keep optional metrics on the exact report; ordinary freshness is not a
 * substitute for their independent saved-source check. */
function withReviewDisplayFreshness(
  view: Extract<ReviewRunView, { kind: "report" }>,
  freshness: ReviewDisplayFreshness,
  metricsCheck: EditorialMetricsSourceCheck
): Extract<ReviewRunView, { kind: "report" }> {
  const editorialMetrics = transitionEditorialMetricsSource(view.report, view.editorialMetrics, metricsCheck);
  return editorialMetrics === undefined ? { ...view, freshness } : { ...view, freshness, editorialMetrics };
}

type ReaderNavigationResult = "selected" | "stale" | "unavailable";

type ChapterActionsTicket = {
  workspace: object;
  identity: string;
  epoch: number;
  key: string;
  serial: number;
  chapterId: string;
  launcher: HTMLButtonElement;
  rail: HTMLElement;
  compact: boolean;
};
type ChapterActionsIntent = "up" | "down" | "delete";
type ChapterDeleteFocus = { ticket: ChapterActionsTicket; confirmation: number; outcome: "pending" | "cancel" | "deleted" };

type StructuralChapterAttempt = {
  key: string;
  epoch: number;
  identity: string;
  bookId: string;
  selectedId: string | null;
  origin: EditorHandle | null;
  editGeneration: number | null;
  detail: BookDetail;
};

type StructuralChapterCommit = {
  attempt: StructuralChapterAttempt;
  apply: () => void;
  resolve: () => void;
};

function structuralChapterReceipt(a: Chapter, b: Chapter): boolean {
  return a.id === b.id && a.path === b.path && a.order === b.order && a.title === b.title &&
    a.version === b.version && a.hash === b.hash && a.content === b.content;
}

const STRUCTURAL_SAVE_REFUSAL = "The chapter change was not made. Save or resolve the current draft, then try again.";

type OrdinaryChapterSource = "wide-rail" | "compact-rail" | "search" | "ambient" | "request";
interface OrdinaryChapterAttempt {
  readonly ticket: ChapterNavigationTicket;
  readonly origin: EditorHandle;
  readonly key: string;
  readonly source: OrdinaryChapterSource;
  readonly target: Chapter;
  readonly request: ChapterRequest | null;
  resolve: (selected: boolean) => void;
}

function sameChapterReceipt(a: Chapter, b: Chapter): boolean {
  return a.id === b.id && a.path === b.path && a.order === b.order && a.title === b.title &&
    Number.isSafeInteger(b.version) && b.version >= 0 && a.version === b.version &&
    /^[a-f0-9]{64}$/.test(b.hash) && a.hash === b.hash && typeof b.content === "string" && a.content === b.content;
}

function ordinaryChapterRefusal(reason: ChapterNavigationRefusal): string {
  switch (reason) {
    case "busy": return "Wait for the current chapter check before choosing another chapter.";
    case "save-not-confirmed": return "The current chapter was not confirmed saved. Resolve the save problem before switching chapters.";
    case "editor-busy": return "Finish the current editor action before switching chapters.";
    case "readback-mismatch":
    case "target-unavailable": return "The saved chapter could not be confirmed. Refresh the book before switching chapters.";
    default: return "The chapter visit changed before the switch was confirmed. Choose the chapter again.";
  }
}

/** The preview-time expectation and exact facts the dialog retains until Apply. */
type SuggestionDialog = {
  report: SavedReview;
  scope: ReviewRecordScope;
  api: ReviewRecordApi;
  findingId: string;
  citationKey: string;
  replacement: string;
  preview: SuggestionPreview;
  expectation: {
    version: number;
    hash: string;
    viewGeneration: number;
    sourceEpoch: number;
    evidenceKey: string;
    reportHash: string;
  };
  editorExpected: ReviewApplyExpectation;
  reportHash: string;
  chapterId: string;
  chapterOrdinal: number;
};

type SuggestionPreparation =
  | { status: "ready"; dialog: SuggestionDialog }
  | { status: "refused"; code: SuggestionRefusal };

async function suggestionDigest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Open the writing agent on one conversation, as a window reopened after a background turn does. */
export interface ConversationRequest {
  bookId: string;
  threadId: string;
  nonce: number;
}

interface Props {
  planningNavigation?: PlanningNavigation;
  bookId: string;
  theme: { choice: ThemeChoice; set: (choice: ThemeChoice) => void; cycle: () => void };
  libraryRoot: string;
  libraryStorage?: StorageSummary | undefined;
  deviceName?: string | null | undefined;
  chapterRequest?: ChapterRequest | null | undefined;
  onChapterRequestHandled?: ((request: ChapterRequest) => void) | undefined;
  conversationRequest?: ConversationRequest | null | undefined;
  onConversationRequestHandled?: (() => void) | undefined;
  onCheckForChanges?: (() => Promise<{ dirty: boolean }>) | undefined;
  onBack: () => void;
  onNotice: (error: unknown) => void;
  onSchemaRefusal: (refusal: { detectedSchema: number | null }) => void;
}

type MoreDialogDestination = "settings" | "bible";

const EMPTY_STATUS: SaveStatus = { kind: "saved", at: Date.now() };

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]"
].join(",");

/** True when the element is actually painted, so a breakpoint-hidden copy never traps the keyboard. */
/** Extra position context only when more than one chapter has the same spoken title. */
function repeatedChapterActionContext(chapter: Chapter, index: number, chapters: readonly Chapter[]): { line: string; action: string } | null {
  // Keep the same spoken-title normalization as the rail's action labels.
  const titleOf = (item: Chapter) => item.title.trim() || "Untitled chapter";
  const keyOf = (item: Chapter) => titleOf(item).normalize("NFC").replace(/\s+/g, " ").toLowerCase();
  const key = keyOf(chapter);
  if (!chapters.some((item) => item.id !== chapter.id && keyOf(item) === key)) return null;
  const position = chapter.isPrologue ? `Prologue (position ${index + 1})` : `Chapter ${index + 1}`;
  const title = titleOf(chapter);
  return { line: `${position} · ${title}`, action: `${position}, ${title}` };
}

const SHORT_LANDSCAPE_WORKSPACE = "(min-width: 480px) and (max-width: 999px) and (max-height: 480px) and (orientation: landscape)";
function shortLandscapeWorkspace(): boolean {
  try {
    return window.innerWidth >= 480 && window.innerWidth <= 999 && window.innerWidth > window.innerHeight &&
      window.matchMedia?.(SHORT_LANDSCAPE_WORKSPACE).matches === true;
  }
  catch { return false; }
}

type LandscapeDestination = "chapters" | "search" | "agent" | "more";
interface LandscapeMenuFrame { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
interface LandscapeSafetyRegistration {
  readonly identity: string;
  readonly chapterId: string | null;
  readonly read: (observation?: AmbientLandscapeIdleObservation) => boolean;
  readonly readCheckedEmptyOwner: (() => object | null) | undefined;
}

type LandscapeCancelSignal = "explicit-close" | "escape" | "outside-pointer" | "outside-focus";
type LandscapeCloseReason = LandscapeCancelSignal | "scope" | "initial-frame" | "initial-target" |
  "refresh-frame" | "refresh-target" | "base-orientation" | "base-bounds" | "base-safety" |
  "action-safety" | "action-paint" | "accepted" | "generic" | "unknown";

interface LandscapeMenuTicket {
  readonly epoch: number;
  readonly identity: string;
  readonly chapterId: string | null;
  readonly safetyOwner: LandscapeSafetyRegistration | null;
  readonly launcher: HTMLButtonElement;
  readonly provisional?: ProvisionalLandscapeOwner;
  readonly provisionalViewportVisit?: object;
  readonly provisionalAvatar?: ProvisionalIdleAvatar;
  readonly provisionalMoreEpoch?: number;
  disposition: { kind: "open" } | { kind: "accepted-close"; destination: LandscapeDestination; menu: HTMLDivElement;
    control: HTMLButtonElement; frame: LandscapeMenuFrame; shortViewport: ShortLandscapeViewport | null; provisionalViewportVisit?: object } |
    { kind: "cancelled-close" };
  readonly diagnosticRoot: HTMLElement | null;
  readonly pendingCancelSignals: LandscapeCancelSignal[];
  readonly closeReasons: LandscapeCloseReason[];
  closeReasonOverflow: boolean;
  frameObservations?: Partial<Record<"refresh" | "base", string>>;
  interacted: boolean;
  adjustedFrame: boolean;
  pendingAdjustment: { menu: HTMLDivElement; targets: readonly HTMLButtonElement[]; focus: HTMLElement; frame: LandscapeMenuFrame } | null;
}

interface ShortLandscapeViewport {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly layoutWidth: number;
  readonly layoutHeight: number;
}
function readShortLandscapeViewport(view: Window | null | undefined): ShortLandscapeViewport | null {
  const viewport = view?.visualViewport;
  if (!view || !viewport || viewport.scale !== 1 || viewport.offsetLeft !== 0 || viewport.offsetTop !== 0 ||
      ![viewport.width, viewport.height, view.innerWidth, view.innerHeight].every(n => Number.isFinite(n) && n > 0)) return null;
  return { viewportWidth: viewport.width, viewportHeight: viewport.height, layoutWidth: view.innerWidth, layoutHeight: view.innerHeight };
}
function sameShortLandscapeViewport(a: ShortLandscapeViewport | null, b: ShortLandscapeViewport | null): boolean {
  return !!a && !!b && a.viewportWidth === b.viewportWidth && a.viewportHeight === b.viewportHeight &&
    a.layoutWidth === b.layoutWidth && a.layoutHeight === b.layoutHeight;
}
interface ProvisionalLandscapeOwner {
  readonly viewport: ShortLandscapeViewport;
  readonly nav: HTMLElement;
  readonly targets: readonly HTMLButtonElement[];
}
interface ProvisionalLandscapeRequest {
  readonly epoch: number;
  readonly focusEpoch: number;
  readonly identity: string;
  readonly chapterId: string | null;
  readonly safetyOwner: LandscapeSafetyRegistration;
  readonly workspace: HTMLElement;
  readonly more: HTMLElement;
  readonly owner: ProvisionalLandscapeOwner;
  readonly viewportVisit: object;
  readonly avatarAnchor: HTMLElement | null;
}
type ProvisionalRefusalCode =
  "return-current" | "return-focus" | "return-nav" | "return-idle" | "return-avatar-timeout" |
  "return-frame" | "return-nav-overlap" | "return-avatar-changed" | "return-frame-changed" | "return-expired" |
  "menu-owner" | "menu-viewport" | "menu-nav" | "menu-nav-overlap" | "menu-avatar" | "menu-idle" | "initial-frame" |
  "paint-owner" | "paint-box" | "paint-native" | "paint-targets" | "paint-overlap" | "paint-title" | "paint-heading" | "paint-row" | "paint-label" |
  "refresh-frame" | "refresh-target" | "action-safety" | "action-paint" | "destination-safety" | "destination-return";
type ProvisionalPaintTarget = "title" | "close" | "chapters" | "search" | "agent" | "more";
type ProvisionalPaintDetail = "native-count" | "native-hit" | "target-identity" | "target-overlap" |
  "text-structure" | "range-count" | "range-bounds" | "text-box" | "ancestor-unsafe" | "ancestor-clip" | "text-hit" | "text-error" |
  "heading-identity" | "heading-nonfinite" | "title-outside-heading" | "close-outside-heading" | "heading-outside-menu" | "row-bounds";
interface ProvisionalRefusal {
  readonly identity: string;
  readonly chapterId: string | null;
  readonly moreEpoch: number;
  readonly workspace: HTMLElement;
  readonly visit: object;
  readonly code: ProvisionalRefusalCode;
  readonly target: ProvisionalPaintTarget | null;
  readonly detail: ProvisionalPaintDetail | null;
}
interface ProvisionalPaintObservation {
  failure: ProvisionalRefusalCode | null;
  target: ProvisionalPaintTarget | null;
  detail: ProvisionalPaintDetail | null;
}
interface ProvisionalTextObservation { detail: ProvisionalPaintDetail | null }
function provisionalPaintTarget(id: string | null): ProvisionalPaintTarget | null {
  if (id === "landscape-menu-chapters") return "chapters";
  if (id === "landscape-menu-search") return "search";
  if (id === "landscape-menu-agent") return "agent";
  if (id === "landscape-menu-more") return "more";
  return null;
}
function provisionalRefusalMessage(code: ProvisionalRefusalCode): string {
  if (code === "return-idle" || code === "menu-idle" || code === "action-safety" || code === "destination-safety")
    return "Finish or resolve current hands-free controls and microphone activity before opening another workspace window.";
  if (code.startsWith("paint-") || code === "initial-frame" || code === "refresh-frame" || code === "refresh-target" || code === "action-paint")
    return "Compact navigation could not fit without covering current controls. Use the ordinary workspace actions.";
  return "Compact navigation could not be opened. Use the ordinary workspace actions.";
}
interface ProvisionalIdleAvatar {
  readonly anchor: HTMLElement;
  readonly button: HTMLButtonElement;
}
interface ProvisionalMoreOrigin {
  readonly epoch: number;
  readonly workspace: HTMLElement;
  readonly anchor: HTMLElement;
  readonly avatar: "required" | "not-required" | "unknown";
}
function currentProvisionalAvatarAnchor(workspace: HTMLElement): HTMLElement | null {
  const anchors = workspace.querySelectorAll<HTMLElement>('[data-testid="ambient-panel"]');
  return anchors.length === 1 && anchors[0]?.isConnected ? anchors[0] : null;
}
/** Independent physical observation only; the existing Ambient hook alone owns
 * its committed-hidden receipt. Never mint or hide an idle control here. */
function readProvisionalIdleAvatar(workspace: HTMLElement, anchor: HTMLElement): ProvisionalIdleAvatar | null {
  try {
    if (currentProvisionalAvatarAnchor(workspace) !== anchor || !anchor.hidden ||
        anchor.getAttribute("data-ambient-presentation") !== "floating-avatar") return null;
    const anchorBox = anchor.getBoundingClientRect();
    if (anchor.getClientRects().length !== 0 || anchorBox.width !== 0 || anchorBox.height !== 0 ||
        anchor.clientWidth !== 0 || anchor.clientHeight !== 0) return null;
    const header = workspace.querySelector<HTMLElement>(':scope > [data-testid="workspace-header"]');
    const slots = header?.querySelectorAll<HTMLElement>('[data-testid="workspace-ambient-avatar-slot"]');
    const mics = header?.querySelectorAll<HTMLButtonElement>('[data-testid="workspace-dictation-target"] > button[aria-label="Start dictation"]');
    const portals = workspace.ownerDocument.querySelectorAll<HTMLElement>('[data-testid="ambient-idle-avatar-portal"]');
    const buttons = portals.length === 1 ? portals[0]?.querySelectorAll<HTMLButtonElement>('[data-testid="floating-voice-avatar-open"]') : null;
    if (slots?.length !== 1 || mics?.length !== 1 || buttons?.length !== 1 || !buttons[0] || !mics[0] || !slots[0]) return null;
    const avatar = checkedAmbientExposedTarget(buttons[0]), mic = checkedAmbientExposedTarget(mics[0]);
    const slot = slots[0].getBoundingClientRect();
    if (!avatar || !mic || avatar.width !== 44 || avatar.height !== 44 || mic.width !== 44 || mic.height !== 44 ||
        ![slot.left, slot.top, slot.right, slot.bottom].every(Number.isFinite) ||
        avatar.left < slot.left || avatar.right > slot.right || avatar.top < slot.top || avatar.bottom > slot.bottom ||
        avatar.left - mic.right < 8 || avatar.left - mic.right > 9 || Math.abs(avatar.top - mic.top) > 0.5) return null;
    return { anchor, button: buttons[0] };
  } catch { return null; }
}
function sameProvisionalIdleAvatar(workspace: HTMLElement, avatar: ProvisionalIdleAvatar | undefined): boolean {
  return !avatar || readProvisionalIdleAvatar(workspace, avatar.anchor)?.button === avatar.button;
}
const PROVISIONAL_NAV_IDS = ["mobile-chapters", "mobile-search", "mobile-agent", "mobile-more"];
/** Identity only during the existing modal. No hidden target grants action authority. */
function provisionalLandscapeOwner(workspace: HTMLElement): ProvisionalLandscapeOwner | null {
  const viewport = readShortLandscapeViewport(workspace.ownerDocument.defaultView);
  if (!viewport || viewport.layoutWidth < 480 || viewport.layoutWidth >= 700 ||
      !shortLandscapeWorkspace() || !workspace.isConnected) return null;
  const navs = workspace.querySelectorAll<HTMLElement>(':scope > nav[aria-label="Workspace actions"]');
  const nav = navs.length === 1 ? navs[0] : null;
  if (!nav?.isConnected) return null;
  const targets: HTMLButtonElement[] = [];
  for (const id of PROVISIONAL_NAV_IDS) {
    const nodes = nav.querySelectorAll<HTMLButtonElement>(`button[data-testid="${id}"]`);
    if (nodes.length !== 1 || !nodes[0]?.isConnected) return null;
    targets.push(nodes[0]);
  }
  return { viewport, nav, targets };
}
/** The ordinary navigation remains the physical owner even while the optional
 * one-row disclosure is open. Refuse any resize or replacement, never adopt. */
function checkedProvisionalLandscapeOwner(workspace: HTMLElement, owner: ProvisionalLandscapeOwner): boolean {
  const current = provisionalLandscapeOwner(workspace);
  if (!current || current.nav !== owner.nav || !sameLandscapeTargets(current.targets, owner.targets) ||
      !sameShortLandscapeViewport(current.viewport, owner.viewport)) return false;
  const observation = newLandscapeFrameObservation();
  return !landscapeWorkspaceBounds(workspace, observation) && observation.bounds === "height" &&
    current.targets.every(target => !!checkedAmbientExposedTarget(target));
}
function provisionalFrameDisjoint(owner: ProvisionalLandscapeOwner, frame: LandscapeMenuFrame | null): boolean {
  if (!frame) return false;
  return [owner.nav, ...owner.targets].every(node => {
    const box = node.getBoundingClientRect();
    return [box.left, box.top, box.right, box.bottom].every(Number.isFinite) && box.width > 0 && box.height > 0 &&
      (box.right <= frame.x || box.left >= frame.x + frame.width ||
        box.bottom <= frame.y || box.top >= frame.y + frame.height);
  });
}
interface ShortLandscapeMoreLink extends ShortLandscapeViewport {
  readonly ticket: LandscapeMenuTicket;
  readonly frame: LandscapeMenuFrame;
  readonly acceptedControl: HTMLButtonElement;
  handoff: AmbientShortMoreHandoff;
  menu: HTMLDivElement | null;
  retired: boolean;
  closingMenu: HTMLDivElement | null;
  acceptedReadingFocusEpoch: number | null;
}

type ShortMoreRouteCode = "mint-linked" | "mint-viewport" | "mint-launcher" | "mint-frame-null" | "mint-frame-alternate" |
  "read-missing" | "read-retired" | "read-workspace" | "read-ticket" | "read-scope" | "read-launcher" | "read-epoch" |
  "read-action" | "read-viewport" | "read-menu" | "read-frame-null" | "read-frame-alternate" |
  "attach-menu" | "attach-replaced" | "detach-menu" | "read-own-closing" | "reading-no-offer" | "reading-no-receipt" | "reading-link" |
  "reading-first-return" | "reading-no-short" | "reading-accepted" | "close-no-reading" | "close-link" |
  "return-scope" | "return-link" | "return-dialog" | "return-launcher" | "return-foreign-focus" | "return-focus" |
  "return-no-receipt" | "return-receipt" | "return-open-refused" | "return-opened" |
  `read-idle-${LandscapeActionSafetyFailure}` | `return-idle-${LandscapeActionSafetyFailure}` |
  `${"read" | "mint"}-frame-${LandscapeFrameObservation["bounds"]}-${LandscapeFrameObservation["frame"]}-${LandscapeFrameObservation["fit"]}`;
interface ShortMoreRouteTrace {
  readonly epoch: number;
  readonly root: HTMLElement;
  readonly codes: ShortMoreRouteCode[];
}
interface ShortMoreReadObservation { failure: ShortMoreRouteCode | null }
const SHORT_MORE_ROUTE_RECEIPT = "data-short-reading-route-receipt";
/** Diagnostic only. Same exact epoch/root, bounded distinct enum codes; no raw
 * node identity, manuscript, geometry, extra safety read or action authority. */
function recordShortMoreRoute(trace: ShortMoreRouteTrace | null, epoch: number, code: ShortMoreRouteCode): void {
  try {
    if (!trace || trace.epoch !== epoch || !trace.root.isConnected ||
        !trace.root.getAttribute(SHORT_MORE_ROUTE_RECEIPT)?.startsWith(`${epoch}:`) ||
        trace.codes.includes(code) || trace.codes.length >= 20) return;
    trace.codes.push(code);
    trace.root.setAttribute(SHORT_MORE_ROUTE_RECEIPT, `${epoch}:${trace.codes.join(",")}`);
  } catch { /* diagnostic only */ }
}

const LANDSCAPE_CLOSE_RECEIPT = "data-landscape-close-receipt";
const LANDSCAPE_FRAME_RECEIPT = "data-landscape-frame-receipt";
const LANDSCAPE_ACTION_SAFETY_RECEIPT = "data-landscape-action-safety-receipt";
type LandscapeActionSafetyFailure =
  "ticket-owner-missing" | "ticket-owner-changed" | "ticket-chapter-changed" |
  "reader-missing" | "workspace-detached" | "reader-identity" | "reader-chapter" |
  "detail-identity" | "busy" | "chat-open" | "chat-rendered" |
  "editor-missing" | "dictation-not-idle" | "editor-snapshot-missing" |
  "editor-book" | "editor-chapter" | "editor-composing" | "editor-held" |
  "editor-conflict" | "editor-error" | "empty-book-unchecked" | "unexpected-editor" |
  "ambient-not-idle" | `ambient-${AmbientLandscapeIdleFailure}` | "reader-error" | "unknown";
type LandscapeActionSafetyObservation = { failure: LandscapeActionSafetyFailure | null };
/** The first actual failed action guard only, never a new safety read or authority. */
function recordLandscapeActionSafety(ticket: LandscapeMenuTicket, failure: LandscapeActionSafetyFailure): void {
  if (!Number.isSafeInteger(ticket.epoch) || ticket.epoch < 1) return;
  try {
    const root = ticket.diagnosticRoot, prefix = `${ticket.epoch}:`;
    if (!root?.isConnected || !root.getAttribute(LANDSCAPE_CLOSE_RECEIPT)?.startsWith(prefix) ||
        root.getAttribute(LANDSCAPE_ACTION_SAFETY_RECEIPT) !== prefix) return;
    root.setAttribute(LANDSCAPE_ACTION_SAFETY_RECEIPT, prefix + failure);
  } catch { /* diagnostic only */ }
}
type LandscapeFrameObservation = {
  bounds: "unchecked" | "capability" | "nonfinite" | "width" | "height" | "width-height" | "ready";
  frame: "unchecked" | "foreign-dialog" | "critical-count" | "critical-nonfinite" | "preferred-invalid" |
    "preferred-outside" | "preferred-obstacle" | "preferred-fit" | "new-frame";
  fit: "unchecked" | "same" | "alternate" | "none";
  collisions: number;
  skipCollisionCategories?: true;
};
function newLandscapeFrameObservation(): LandscapeFrameObservation {
  return { bounds: "unchecked", frame: "unchecked", fit: "unchecked", collisions: 0 };
}
/** Diagnostic only. The mask describes existing scanned protected boxes, never new geometry or authority. */
function landscapeObstacleCategory(control: HTMLElement): number {
  if (control.matches('[data-testid="ambient-panel"]') || control.closest('[data-testid="ambient-panel"]')) return 1;
  if (control.matches('[data-testid="floating-voice-avatar"]') || control.closest('[data-testid="ambient-idle-avatar-portal"]')) return 2;
  if (control.matches('[role="alert"],[role="status"],[aria-live="assertive"],[data-testid="app-notice"]')) return 4;
  if (control.matches('button[aria-label^="Stop"],button[aria-label="Start dictation"],[data-testid="ambient-action-stop"],[data-testid="ambient-pause"],[data-testid="ambient-stop-speaking"],[data-testid="chat-stop"],[data-testid="hands-free-stop"],[data-testid="hands-free-stop-turn"],[data-voice-layer-target$="stop"]')) return 8;
  if (control.matches('[data-testid="floating-voice-conversation-card"],[data-testid="ambient-floating-conversation-fallback"],[data-testid="chat-panel"],[data-voice-layer-target]')) return 16;
  return 32;
}
function recordLandscapeFrameObservation(ticket: LandscapeMenuTicket, phase: "refresh" | "base", observation: LandscapeFrameObservation): void {
  try {
    const root = ticket.diagnosticRoot, prefix = `${ticket.epoch}:`;
    if (!root?.isConnected || !root.getAttribute(LANDSCAPE_CLOSE_RECEIPT)?.startsWith(prefix)) return;
    const prior = root.getAttribute(LANDSCAPE_FRAME_RECEIPT);
    if (!prior?.startsWith(prefix)) return;
    ticket.frameObservations ??= {};
    const entries = ticket.frameObservations;
    if (entries[phase]) return;
    const anchors = root.querySelectorAll<HTMLElement>('[data-testid="ambient-panel"]');
    const anchor = anchors.length === 1 ? anchors[0] : null;
    const raw = anchor?.getAttribute("data-ambient-presentation");
    const presentation = raw === "launcher" || raw === "strip" || raw === "floating-avatar" || raw === "more-fallback" || raw === "floating-conversation" || raw === "floating-conversation-fallback" ? raw : "unknown";
    // DOM state only; not a private hook receipt or independent paint qualification.
    const hidden = !anchor ? "unknown" : anchor.hidden === true ? "hidden" : anchor.hidden === false ? "visible" : "unknown";
    const portals = root.ownerDocument.querySelectorAll('[data-testid="ambient-idle-avatar-portal"]');
    const portalCount = Math.min(2, portals.length);
    const portal = portals.length === 1 ? portals[0] : null;
    const avatarCount = portal ? Math.min(2, portal.querySelectorAll('[data-testid="floating-voice-avatar"]').length) : 0;
    entries[phase] = [phase, observation.bounds, observation.frame, observation.fit, observation.collisions, presentation, hidden, portalCount, avatarCount].join(",");
    root.setAttribute(LANDSCAPE_FRAME_RECEIPT, prefix + Object.values(entries).join(";"));
  } catch { /* diagnostic only */ }
}

/** Finite diagnostic only. No state update, focus action, geometry read or dispatch gate.
 * The current ticket's original workspace root retains the reason after its menu disappears.
 * A superseding ticket's marker is never overwritten. Preserve the first recorded close
 * source and at most two distinct later sources; overflow means there were additional sources.
 */
function resetLandscapeCloseReceipt(ticket: LandscapeMenuTicket): void {
  if (!Number.isSafeInteger(ticket.epoch) || ticket.epoch < 1) return;
  try {
    ticket.diagnosticRoot?.setAttribute(LANDSCAPE_CLOSE_RECEIPT, `${ticket.epoch}:open`);
    ticket.diagnosticRoot?.setAttribute(LANDSCAPE_FRAME_RECEIPT, `${ticket.epoch}:`);
    ticket.diagnosticRoot?.setAttribute(LANDSCAPE_ACTION_SAFETY_RECEIPT, `${ticket.epoch}:`);
  } catch { /* diagnostic only */ }
}

function recordLandscapeClose(ticket: LandscapeMenuTicket, reason: LandscapeCloseReason): void {
  if (!ticket.closeReasons.includes(reason)) {
    if (ticket.closeReasons.length < 3) ticket.closeReasons.push(reason);
    else ticket.closeReasonOverflow = true;
  }
  if (!Number.isSafeInteger(ticket.epoch) || ticket.epoch < 1) return;
  try {
    const root = ticket.diagnosticRoot;
    const prefix = `${ticket.epoch}:`;
    if (!root || !root.getAttribute(LANDSCAPE_CLOSE_RECEIPT)?.startsWith(prefix)) return;
    const receipt = prefix + ticket.closeReasons.join(",") + (ticket.closeReasonOverflow ? "!" : "");
    if (root.getAttribute(LANDSCAPE_CLOSE_RECEIPT) !== receipt) root.setAttribute(LANDSCAPE_CLOSE_RECEIPT, receipt);
  } catch { /* diagnostic only */ }
}

// Reserve room for two native target rows, the Close/header and dialog spacing.
// The actual post-paint check remains authoritative at any text size.
const LANDSCAPE_MENU_MIN_HEIGHT = 176;
// Separate opt-in one-action-row disclosure; the ordinary two-row gate above is unchanged.
const PROVISIONAL_LANDSCAPE_WIDTH = 280;
const PROVISIONAL_LANDSCAPE_MIN_HEIGHT = 120;
const LANDSCAPE_PROTECTED_SELECTOR = [
  '[role="alert"]', '[role="status"]', '[aria-live="assertive"]', '[data-testid="app-notice"]',
  '[data-testid="agent-approval"]', '[data-testid="workspace-export-cancel"]',
  'button[aria-label^="Stop"]', 'button[aria-label="Start dictation"]', '[data-testid="ambient-action-stop"]',
  '[data-testid="ambient-pause"]', '[data-testid="ambient-stop-speaking"]', '[data-testid="chat-stop"]',
  '[data-testid="hands-free-stop"]', '[data-testid="hands-free-stop-turn"]', '[data-voice-layer-target$="stop"]',
  '[data-testid="floating-voice-avatar"]', '[data-testid="floating-voice-conversation-card"]',
  '[data-testid="ambient-floating-conversation-fallback"]', '[data-testid="ambient-panel"]', '[data-testid="chat-panel"]',
  '[data-voice-layer-target="status"]', '[data-voice-layer-target="composer"]',
  '[data-voice-layer-target="move"]', '[data-voice-layer-target="close"]', '[data-voice-layer-target="collapse-blocked"]'
].join(",");

/** Positive base capability only; a missing host/viewport/minimum safe frame retains the
 * ordinary existing navigation rather than replacing it with a permanently unusable button. */
function landscapeWorkspaceBounds(workspace: HTMLElement, observation?: LandscapeFrameObservation, provisional = false): LandscapeMenuFrame | null {
  const view = workspace.ownerDocument.defaultView;
  const main = workspace.querySelector<HTMLElement>("main.workspace-main");
  const viewport = view?.visualViewport;
  if (window.studio.platform !== "web" || !view || !viewport || viewport.scale !== 1 || !main?.isConnected ||
      !view.ResizeObserver || !view.MutationObserver || !view.requestAnimationFrame) {
    if (observation) observation.bounds = "capability";
    return null;
  }
  const rect = main.getBoundingClientRect();
  const left = Math.max(rect.left, viewport.offsetLeft, 0);
  const top = Math.max(rect.top, viewport.offsetTop, 0);
  const right = Math.min(rect.right, viewport.offsetLeft + viewport.width, view.innerWidth);
  const bottom = Math.min(rect.bottom, viewport.offsetTop + viewport.height, view.innerHeight);
  if (![left, top, right, bottom].every(Number.isFinite)) {
    if (observation) observation.bounds = "nonfinite";
    return null;
  }
  const minWidth = provisional ? PROVISIONAL_LANDSCAPE_WIDTH : 196;
  const minHeight = provisional ? PROVISIONAL_LANDSCAPE_MIN_HEIGHT : LANDSCAPE_MENU_MIN_HEIGHT;
  if (right - left < minWidth || bottom - top < minHeight) {
    if (observation) observation.bounds = right - left < minWidth ? bottom - top < minHeight ? "width-height" : "width" : "height";
    return null;
  }
  if (observation) observation.bounds = "ready";
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The explicit nonmodal drawer lives only in actual manuscript space. Keep independently
 * actionable Stop, mic, approval and critical notices outside its painted box. */
function measureLandscapeMenuFrame(
  workspace: HTMLElement, ownMenu: HTMLElement | null = null, preferred: LandscapeMenuFrame | null = null,
  observation?: LandscapeFrameObservation, retainPreferredClosed = false, provisional = false
): LandscapeMenuFrame | null {
  const doc = workspace.ownerDocument, view = doc.defaultView;
  const minWidth = provisional ? PROVISIONAL_LANDSCAPE_WIDTH : 196;
  const minHeight = provisional ? PROVISIONAL_LANDSCAPE_MIN_HEIGHT : LANDSCAPE_MENU_MIN_HEIGHT;
  const bounds = landscapeWorkspaceBounds(workspace, observation, provisional);
  if (!view || !bounds) return null;
  for (const modal of doc.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]')) {
    if (modal === ownMenu) continue;
    const style = view.getComputedStyle(modal);
    if (modal.isConnected && !modal.closest("[hidden],[inert]") && style.display !== "none" &&
        style.visibility !== "hidden" && style.visibility !== "collapse" && modal.getClientRects().length > 0) {
      if (observation) observation.frame = "foreign-dialog";
      return null;
    }
  }
  const left = bounds.x, top = bounds.y, right = bounds.x + bounds.width, bottom = bounds.y + bounds.height;
  const width = Math.min(280, bounds.width);
  const critical = doc.querySelectorAll<HTMLElement>(LANDSCAPE_PROTECTED_SELECTOR);
  if (critical.length > 256) {
    if (observation) observation.frame = "critical-count";
    return null;
  }
  const protectedBoxes: DOMRect[] = [];
  for (const control of critical) {
    if (ownMenu?.contains(control) || control.closest("[hidden],[inert]")) continue;
    const style = view.getComputedStyle(control);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
        control.getClientRects().length === 0) continue;
    const box = control.getBoundingClientRect();
    if (![box.left, box.top, box.right, box.bottom].every(Number.isFinite)) {
      if (observation) observation.frame = "critical-nonfinite";
      return null;
    }
    if (box.width > 0 && box.height > 0 && box.right > left && box.left < right && box.bottom > top && box.top < bottom) {
      protectedBoxes.push(box);
      if (observation && !observation.skipCollisionCategories && preferred && !(box.right + 4 <= preferred.x || box.left - 4 >= preferred.x + preferred.width ||
          box.bottom + 4 <= preferred.y || box.top - 4 >= preferred.y + preferred.height)) {
        try { observation.collisions |= landscapeObstacleCategory(control); } catch { observation.collisions |= 32; }
      }
    }
  }
  // Ranking a new slot is not a reason to retire the current physical menu.
  // Retain only its whole original frame when freshly inside the same actual safe
  // bounds and disjoint from every protected box using the existing 4px clearance.
  // The caller still independently checks actual paint and every required hit.
  if ((ownMenu || retainPreferredClosed) && preferred && [preferred.x, preferred.y, preferred.width, preferred.height].every(Number.isFinite) &&
      preferred.width >= minWidth && preferred.width <= 280 && preferred.height >= minHeight &&
      preferred.x >= left && preferred.y >= top && preferred.x + preferred.width <= right &&
      preferred.y + preferred.height <= bottom &&
      protectedBoxes.every(box => box.right + 4 <= preferred.x || box.left - 4 >= preferred.x + preferred.width ||
        box.bottom + 4 <= preferred.y || box.top - 4 >= preferred.y + preferred.height)) {
    if (observation) { observation.frame = "preferred-fit"; observation.fit = "same"; }
    return preferred;
  }
  if (observation) {
    observation.frame = !preferred ? "new-frame" : !ownMenu ||
      ![preferred.x, preferred.y, preferred.width, preferred.height].every(Number.isFinite) || preferred.width < minWidth ||
      preferred.width > 280 || preferred.height < minHeight ? "preferred-invalid" :
      preferred.x < left || preferred.y < top || preferred.x + preferred.width > right || preferred.y + preferred.height > bottom
        ? "preferred-outside" : "preferred-obstacle";
  }
  let best: LandscapeMenuFrame | null = null;
  for (const x of [left, right - width]) {
    let segments = [{ top, bottom }];
    for (const box of protectedBoxes) {
      if (box.right + 4 <= x || box.left - 4 >= x + width) continue;
      segments = segments.flatMap(segment => {
        if (box.bottom + 4 <= segment.top || box.top - 4 >= segment.bottom) return [segment];
        return [
          { top: segment.top, bottom: Math.min(segment.bottom, box.top - 4) },
          { top: Math.max(segment.top, box.bottom + 4), bottom: segment.bottom }
        ].filter(part => part.bottom - part.top >= minHeight);
      });
    }
    for (const segment of segments) {
      const height = segment.bottom - segment.top;
      if (height >= minHeight && (!best || height > best.height)) best = { x, y: segment.top, width, height };
    }
  }
  if (observation) observation.fit = best ? "alternate" : "none";
  return best;
}

function sameLandscapeFrame(a: LandscapeMenuFrame | null, b: LandscapeMenuFrame | null): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function checkedLandscapeMenuPaint(menu: HTMLElement, frame: LandscapeMenuFrame, ticket: LandscapeMenuTicket, observation?: ProvisionalPaintObservation): boolean {
  const fail = (code: ProvisionalRefusalCode, target: ProvisionalPaintTarget | null = null, detail: ProvisionalPaintDetail | null = null): false => {
    if (observation) { observation.failure = code; observation.target = target; observation.detail = detail; }
    return false;
  };
  if (!menu.isConnected || menu.getAttribute("data-landscape-menu-epoch") !== String(ticket.epoch) ||
      menu.getAttribute("data-state") !== "open" || menu.closest("[hidden],[inert],[aria-hidden=true]")) return fail("paint-owner");
  const box = menu.getBoundingClientRect();
  const minWidth = ticket.provisional ? PROVISIONAL_LANDSCAPE_WIDTH : 196;
  const minHeight = ticket.provisional ? PROVISIONAL_LANDSCAPE_MIN_HEIGHT : LANDSCAPE_MENU_MIN_HEIGHT;
  if (![box.left, box.top, box.right, box.bottom, box.width, box.height].every(Number.isFinite) ||
      box.width < minWidth || box.height < minHeight || box.left < frame.x - 0.5 || box.top < frame.y - 0.5 ||
      box.right > frame.x + frame.width + 0.5 || box.bottom > frame.y + frame.height + 0.5) return fail("paint-box");
  const close = menu.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
  const controls = [...menu.querySelectorAll<HTMLButtonElement>('button[data-testid^="landscape-menu-"]')];
  const expected = ["landscape-menu-chapters", "landscape-menu-search", "landscape-menu-agent", "landscape-menu-more"];
  const closeExposed = !!close && !!checkedAmbientExposedTarget(close);
  if (!closeExposed) return fail("paint-native", "close", close ? "native-hit" : "native-count");
  if (controls.length !== expected.length) return fail("paint-native", null, "native-count");
  for (const id of expected) {
    if (controls.filter(control => control.getAttribute("data-testid") === id).length !== 1)
      return fail("paint-native", provisionalPaintTarget(id), "native-count");
  }
  for (const control of controls) {
    if (!checkedAmbientExposedTarget(control)) return fail("paint-native", provisionalPaintTarget(control.getAttribute("data-testid")), "native-hit");
  }
  if (!ticket.provisional) return true;
  const targets = landscapeMenuTargetNodes(menu);
  if (!targets || !targets.every(target => menu.contains(target))) return fail("paint-targets", null, "target-identity");
  const boxes = targets.map(target => checkedAmbientExposedTarget(target));
  const missing = boxes.findIndex(rect => !rect);
  if (missing >= 0) return fail("paint-native", missing === 0 ? "close" : provisionalPaintTarget(targets[missing]?.getAttribute("data-testid") ?? null), "native-hit");
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i]!, b = boxes[j]!;
    if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)
      return fail("paint-overlap", i === 0 ? "close" : provisionalPaintTarget(targets[i]?.getAttribute("data-testid") ?? null), "target-overlap");
  }
  const heading = menu.querySelectorAll<HTMLElement>('[data-slot="dialog-heading-row"]');
  const title = menu.querySelectorAll<HTMLElement>('[data-slot="dialog-title"]');
  const row = heading.length === 1 ? heading[0] : null;
  const label = title.length === 1 ? title[0] : null;
  if (!row || !label || !row.contains(label) || !row.contains(targets[0]!)) return fail("paint-title", "title", "heading-identity");
  const titleObservation: ProvisionalTextObservation | undefined = observation ? { detail: null } : undefined;
  if (!checkedProvisionalText(label, label, label.getBoundingClientRect(), "Workspace menu", titleObservation))
    return fail("paint-title", "title", titleObservation?.detail ?? null);
  const rowBox = row.getBoundingClientRect(), titleBox = label.getBoundingClientRect(), closeBox = boxes[0]!;
  if (![rowBox.left, rowBox.right, rowBox.top, rowBox.bottom, titleBox.left, titleBox.right, titleBox.top, titleBox.bottom].every(Number.isFinite))
    return fail("paint-heading", "title", "heading-nonfinite");
  if (titleBox.width <= 0 || titleBox.height <= 0 || titleBox.left < rowBox.left || titleBox.right > closeBox.left ||
      titleBox.top < rowBox.top || titleBox.bottom > rowBox.bottom) return fail("paint-heading", "title", "title-outside-heading");
  if (closeBox.top < rowBox.top || closeBox.bottom > rowBox.bottom || closeBox.right > rowBox.right)
    return fail("paint-heading", "close", "close-outside-heading");
  if (rowBox.left < box.left || rowBox.right > box.right || rowBox.top < box.top || rowBox.bottom > box.bottom)
    return fail("paint-heading", null, "heading-outside-menu");
  const first = boxes[1]!;
  const rowFailure = boxes.slice(1).findIndex((box, index) => !(!!box && box.top >= rowBox.bottom &&
    box.top === first.top && box.bottom === first.bottom && (index === 0 || box.left >= boxes[index]!.right)));
  if (rowFailure >= 0) return fail("paint-row", provisionalPaintTarget(targets[rowFailure + 1]?.getAttribute("data-testid") ?? null), "row-bounds");
  for (const control of controls) {
    const id = control.getAttribute("data-testid") ?? "";
    const textObservation: ProvisionalTextObservation | undefined = observation ? { detail: null } : undefined;
    if (!checkedProvisionalLabel(control, ["Chapters", "Search", "Agent", "More"][expected.indexOf(id)] ?? "", textObservation))
      return fail("paint-label", provisionalPaintTarget(id), textObservation?.detail ?? null);
  }
  return true;
}

/** A fully exposed native target alone does not prove its label fits. Check the
 * complete direct label Range inside that target, and all nine painted samples. */
function checkedProvisionalLabel(control: HTMLButtonElement, expected: string, observation?: ProvisionalTextObservation): boolean {
  const label = control.querySelectorAll<HTMLElement>(":scope > [data-provisional-label]");
  const box = checkedAmbientExposedTarget(control);
  if (label.length !== 1 || !label[0]) { if (observation) observation.detail = "text-structure"; return false; }
  if (!box) { if (observation) observation.detail = "native-hit"; return false; }
  return checkedProvisionalText(label[0], control, box, expected, observation);
}
function checkedProvisionalText(node: HTMLElement, target: HTMLElement, box: DOMRect, expected: string, observation?: ProvisionalTextObservation): boolean {
  const fail = (detail: ProvisionalPaintDetail): false => { if (observation) observation.detail = detail; return false; };
  try {
    if (node.childNodes.length !== 1 || node.firstChild?.nodeType !== Node.TEXT_NODE || !expected || node.textContent !== expected) return fail("text-structure");
    const doc = target.ownerDocument, view = doc.defaultView;
    if (!view) return fail("ancestor-unsafe");
    const range = doc.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()];
    if (rects.length !== 1) return fail("range-count");
    const text = rects[0]!;
    if (![text.left, text.right, text.top, text.bottom].every(Number.isFinite) || text.width <= 2 || text.height <= 2 ||
        text.left < box.left || text.right > box.right || text.top < box.top || text.bottom > box.bottom) return fail("range-bounds");
    const labelBox = node.getBoundingClientRect();
    if (text.left < labelBox.left || text.right > labelBox.right || text.top < labelBox.top || text.bottom > labelBox.bottom) return fail("text-box");
    // Border boxes alone do not prove painted text. Independently protect the
    // complete Range against each actual clipping client box, including self.
    const clipping = new Set(["auto", "scroll", "hidden", "clip", "overlay"]);
    let depth = 0;
    for (let ancestor: HTMLElement | null = node; ancestor; ancestor = ancestor.parentElement) {
      if (++depth > 64 || !ancestor.isConnected || ancestor.matches('[hidden],[inert],[aria-hidden="true"]')) return fail("ancestor-unsafe");
      const style = view.getComputedStyle(ancestor);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
          (style.opacity && (!Number.isFinite(Number(style.opacity)) || Number(style.opacity) <= 0)) ||
          [style.transform, style.scale, style.rotate, style.translate, style.clipPath, style.maskImage]
            .some(value => !!value && value !== "none")) return fail("ancestor-unsafe");
      const overflowX = style.overflowX || style.overflow, overflowY = style.overflowY || style.overflow;
      if (![overflowX, overflowY].every(value => value === "visible" || clipping.has(value))) return fail("ancestor-unsafe");
      if (!clipping.has(overflowX) && !clipping.has(overflowY)) continue;
      const outer = ancestor.getBoundingClientRect();
      const left = outer.left + ancestor.clientLeft, top = outer.top + ancestor.clientTop;
      const width = ancestor.clientWidth, height = ancestor.clientHeight;
      if (![left, top, width, height].every(Number.isFinite) ||
          (clipping.has(overflowX) && (width <= 0 || text.left < left || text.right > left + width)) ||
          (clipping.has(overflowY) && (height <= 0 || text.top < top || text.bottom > top + height))) return fail("ancestor-clip");
    }
    for (const x of [text.left + 1, (text.left + text.right) / 2, text.right - 1])
      for (const y of [text.top + 1, (text.top + text.bottom) / 2, text.bottom - 1]) {
        const hit = doc.elementFromPoint(x, y);
        if (!hit || !target.contains(hit)) return fail("text-hit");
      }
    return true;
  } catch { return fail("text-error"); }
}

/** Identity only. The existing complete painted target check remains authoritative. */
function landscapeMenuTargetNodes(menu: HTMLElement): readonly HTMLButtonElement[] | null {
  const close = menu.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"]');
  const actions = menu.querySelectorAll<HTMLButtonElement>('button[data-testid^="landscape-menu-"]');
  return close.length === 1 && actions.length === 4 ? [close[0]!, ...actions] : null;
}

function sameLandscapeTargets(a: readonly HTMLButtonElement[] | null, b: readonly HTMLButtonElement[] | null): boolean {
  return !!a && !!b && a.length === b.length && a.every((target, index) => target === b[index]);
}

function isRendered(element: HTMLElement): boolean {
  if (element.hidden) return false;
  const check = (element as HTMLElement & { checkVisibility?: (options?: { checkVisibilityCSS?: boolean }) => boolean }).checkVisibility;
  if (typeof check !== "function") return true;
  try {
    return check.call(element, { checkVisibilityCSS: true });
  } catch {
    return true;
  }
}

/** Native tab stops inside one container, in DOM order; nothing outside it is considered. */
function focusableControls(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.tabIndex >= 0 && element.getAttribute("aria-hidden") !== "true" && isRendered(element)
  );
}

/**
 * A modal drawer keeps focus on a real control. A pointer on its heading, padding or empty rail
 * must not drop the keyboard to the body. The pointer's native default still runs, so scrolling,
 * selection and drag behave normally; only a body result is repaired on the next task.
 */
function keepDrawerPointerFocus(event: ReactMouseEvent<HTMLDivElement>): void {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.matches(FOCUSABLE_SELECTOR) || target.closest('[draggable="true"]')) return;
  const overlay = event.currentTarget;
  window.setTimeout(() => {
    if (!overlay.isConnected) return;
    if (document.querySelector('[role="dialog"]:not([data-compact-rail="true"])')) return;
    const active = document.activeElement;
    if (active && active !== document.body && overlay.contains(active)) return;
    (overlay.querySelector<HTMLElement>('button[aria-label="Close chapters"]') ?? overlay).focus();
  }, 0);
}

/** Static note for the shipped profile set; the dialog stays silent unless the host passes it. */
const PROFILE_SET_NOTE = "All three tasks share the same requirements in this version, so they may show the same matches.";

/** A short, always-visible label. The full label (with time) stays in aria-label. */
function compactStatus(status: SaveStatus): string {
  switch (status.kind) {
    case "saved":
      return status.afterRetry ? "Saved after retrying" : "Saved";
    case "dirty":
      return "Unsaved";
    case "saving":
      return "Saving…";
    case "conflict":
    case "error":
      return "Not saved";
  }
}

/** A new value for every navigation lifetime, including a return to the same chapter. */
let historyViewSerial = 0;
function newHistoryViewId(): string {
  historyViewSerial += 1;
  return `chapter-history-${historyViewSerial}`;
}

/**
 * The dialog's save picture. A selected chapter keeps its confirmed saved version and hash.
 * Only a confirmed saved status, with none of the four flags, is clean.
 */
function chapterHistoryState(chapter: Chapter, status: SaveStatus, revision: number): ChapterHistoryState {
  return {
    revision,
    saved: { version: chapter.version, hash: chapter.hash },
    dirty: status.kind === "dirty",
    pending: status.kind === "saving",
    conflict: status.kind === "conflict",
    failed: status.kind === "error"
  };
}

const readIssueReasonCopy: Record<ChapterReadIssueReason, string> = {
  "file-missing": "missing",
  "permission-needed": "needs permission",
  "invalid-format": "invalid format",
  unreadable: "unreadable"
};

/** Plain sentence-case account of the chapter files the saved read had to skip. */
function readIssueCopy(issues: BookDetail["chapterReadIssues"]): string {
  if (issues.length === 1) {
    const issue = issues[0]!;
    return `Chapter file ${issue.fileName} was skipped (${readIssueReasonCopy[issue.reason]}). The rest of the book is unchanged.`;
  }
  const names = issues.map((issue) => `${issue.fileName} (${readIssueReasonCopy[issue.reason]})`);
  return `${issues.length} chapter files were skipped (${names.join(", ")}). The rest of the book is unchanged.`;
}

function revealMoreAction(dialog: HTMLDivElement) {
  const { ownerDocument } = dialog;
  const button = ownerDocument.activeElement;
  if (!ownerDocument.hasFocus() || !(button instanceof HTMLButtonElement) || !button.matches(":focus-visible")) return;
  const scrollport = button.closest<HTMLElement>(".thin-scroll");
  if (!scrollport || !dialog.contains(scrollport) || scrollport.scrollHeight <= scrollport.clientHeight) return;

  // Radix wraps focus with preventScroll. Move only the dialog body, allowing room for the outline.
  const { top, bottom } = button.getBoundingClientRect();
  const { outlineWidth, outlineOffset } = getComputedStyle(button);
  const outset = Math.max(0, Number.parseFloat(outlineWidth) + Number.parseFloat(outlineOffset));
  const visibleTop = scrollport.getBoundingClientRect().top + scrollport.clientTop;
  const visibleBottom = visibleTop + scrollport.clientHeight;
  if (top - outset < visibleTop) {
    scrollport.scrollBy({ top: top - outset - visibleTop, behavior: "instant" });
  } else if (bottom + outset > visibleBottom) {
    scrollport.scrollBy({ top: bottom + outset - visibleBottom, behavior: "instant" });
  }
}

function observeMoreActionList(dialog: HTMLDivElement | null) {
  const scrollport = dialog?.querySelector<HTMLElement>(":scope > .thin-scroll");
  if (!dialog || !scrollport || typeof ResizeObserver === "undefined") return;

  // The first notification can arrive without a size change. Leave wheel scrolling alone until the list resizes.
  let { clientWidth: width, clientHeight: height } = scrollport;
  const observer = new ResizeObserver(() => {
    const { clientWidth, clientHeight } = scrollport;
    if (width === clientWidth && height === clientHeight) return;
    width = clientWidth;
    height = clientHeight;
    revealMoreAction(dialog);
  });
  observer.observe(scrollport);
  return () => observer.disconnect();
}

export function WorkspaceView({
  planningNavigation,
  bookId,
  theme,
  libraryRoot,
  libraryStorage,
  deviceName,
  chapterRequest,
  onChapterRequestHandled,
  conversationRequest,
  onConversationRequestHandled,
  onCheckForChanges,
  onBack,
  onNotice,
  onSchemaRefusal
}: Props) {
  const [localPlanningNavigation] = useState(() => new PlanningNavigation());
  const navigation = planningNavigation ?? localPlanningNavigation;
  const loadGeneration = useRef(0);
  useEffect(() => {
    const blockClose = (event: BeforeUnloadEvent) => {
      if (!navigation.allow()) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", blockClose);
    return () => window.removeEventListener("beforeunload", blockClose);
  }, [navigation]);
  const handledRequest = useRef<ChapterRequest | null>(null);
  const chapterRequestLive = useRef(chapterRequest);
  chapterRequestLive.current = chapterRequest;
  const chapterHandledLive = useRef(onChapterRequestHandled);
  chapterHandledLive.current = onChapterRequestHandled;
  const [ordinaryEditorReadyEpoch, setOrdinaryEditorReadyEpoch] = useState(0);
  const noteOrdinaryEditorReady = useCallback((editor: unknown) => {
    if (editor) setOrdinaryEditorReadyEpoch((epoch) => epoch + 1);
  }, []);
  const requestWorkspaceVisit = useRef<object | null>(null);
  const handledConversation = useRef<number | null>(null);
  const [detail, setDetail] = useState<BookDetail | null>(null);
  /**
   * The newest copy this view knows of each book it has shown, so a save that was waiting starts from what
   * the one before it returned. The workspace can move to another book without remounting, so a book's
   * baseline is kept apart from the others'.
   */
  const latestBooks = useRef<Map<string, BookDetail["book"]>>(new Map());
  if (detail) latestBooks.current.set(detail.book.id, detail.book);
  /** The book on screen now, which a save that finishes later checks before it touches the screen. */
  const shownBookId = useRef(bookId);
  shownBookId.current = bookId;
  /** Format saves run one at a time: the dialog sends a change per control change, without waiting for the last. */
  const formatSaves = useRef<Promise<unknown>>(Promise.resolve());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState<SaveStatus>(EMPTY_STATUS);
  const [conflicts, setConflicts] = useState<ChapterConflict[]>([]);
  const [recovered, setRecovered] = useState<RecoveredDraft[]>([]);
  const [recovering, setRecovering] = useState(false);
  const [externalChange, setExternalChange] = useState<{ paths: string[]; at: string } | null>(null);
  const [issuesDismissed, setIssuesDismissed] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Chapter | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // Restore-scoped editor remounts only. Unlike reloadKey this is never part of the history
  // visit key, so a restore resyncs the editor while its dialog stays open on the same visit.
  const [editorReloadKey, setEditorReloadKey] = useState(0);
  const [modelOpen, setModelOpen] = useState(false);
  type AgentDialogReceipt = { readonly epoch: number; readonly destination: "model" | "settings"; readonly origin: AgentTurnOptionsOrigin };
  const agentDialogEpoch = useRef(0);
  const agentDialogReceipt = useRef<AgentDialogReceipt | null>(null);
  const [agentDialogTag, setAgentDialogTag] = useState<Pick<AgentDialogReceipt, "epoch" | "destination"> | null>(null);
  const retireAgentDialog = useCallback(() => {
    agentDialogEpoch.current++;
    agentDialogReceipt.current = null;
    setAgentDialogTag(null);
  }, []);
  const [modelMode, setModelMode] = useState<"book" | "turn">("book");
  const [turnModel, setTurnModel] = useState<{ connectionId: string; modelId: string } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewHandoff, setPreviewHandoff] = useState<TurnHandoff | null>(null);
  const [previewStatus, setPreviewStatus] = useState<string | undefined>(undefined);
  const [catalogueCache, setCatalogueCache] = useState<PreviewCatalogueCache>({ connections: [], loads: [] });
  const handoffConfirmed = useRef(false);
  const [bibleOpen, setBibleOpen] = useState(false);
  const [illustrationOpen, setIllustrationOpen] = useState(false);
  const [illustration, setIllustration] = useState<ImageRecord | null>(null);
  const [illustrationData, setIllustrationData] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const restoreChatLauncher = useRef(false);
  // The conversation the agent opens on when a request asked for one; otherwise the newest.
  const [chatThreadId, setChatThreadId] = useState<string | null>(null);
  const chatWasOpen = useRef(chatOpen);
  const [agentOpen, setAgentOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [chapterSelectionGate] = useState(() => new ChapterNavigationGate());
  const chapterSelectionAttempt = useRef<OrdinaryChapterAttempt | null>(null);
  const [pendingOrdinarySwitch, setPendingOrdinarySwitch] = useState<OrdinaryChapterAttempt | null>(null);
  const [ordinaryChapterNotice, setOrdinaryChapterNotice] = useState<{ source: OrdinaryChapterSource; message: string } | null>(null);
  const railOverlay = useRef<HTMLDivElement>(null);
  const railLauncher = useRef<HTMLElement | null>(null);
  const railRestoreAfterDelete = useRef(false);
  // Which delete attempt currently owns the confirmation. Opening or dismissing a confirmation starts
  // a new attempt, so a delete that settles after its confirmation was dismissed cannot arm the
  // launcher restore that a later confirmation cancel would consume.
  const deleteAttempt = useRef(0);
  const [chapterActions, setChapterActions] = useState<{ ticket: ChapterActionsTicket; open: boolean } | null>(null);
  const chapterActionsTicket = useRef<ChapterActionsTicket | null>(null);
  const chapterActionsClosing = useRef<ChapterActionsTicket | null>(null);
  const chapterActionsSerial = useRef(0);
  const chapterActionsIntent = useRef<{ ticket: ChapterActionsTicket; action: ChapterActionsIntent } | null>(null);
  const chapterDeleteFocus = useRef<ChapterDeleteFocus | null>(null);
  const [shortLandscape, setShortLandscape] = useState(false);
  const [ultrashortCountsCandidate, setUltrashortCountsCandidate] = useState(false);
  const ultrashortCountsCurrent = useRef(ultrashortCountsCandidate);
  ultrashortCountsCurrent.current = ultrashortCountsCandidate;
  const shortLandscapeCurrent = useRef(shortLandscape);
  shortLandscapeCurrent.current = shortLandscape;
  const landscapeSafetyReader = useRef<LandscapeSafetyRegistration | null>(null);
  const [landscapeSafetyEpoch, setLandscapeSafetyEpoch] = useState(0);
  const landscapeSafetyLast = useRef(false);
  const landscapeOrientation = useRef<{ width: number; orientation: string | null; eligible: boolean } | null>(null);
  const isShortLandscapeActive = useCallback(() => shortLandscapeCurrent.current && shortLandscapeWorkspace(), []);
  const [landscapeMenuOpen, setLandscapeMenuOpen] = useState(false);
  const [landscapeMenuFrame, setLandscapeMenuFrame] = useState<LandscapeMenuFrame | null>(null);
  const [landscapeMenuQualified, setLandscapeMenuQualified] = useState(false);
  const landscapeMenuPaint = useRef<{ ticket: LandscapeMenuTicket; menu: HTMLDivElement; frame: LandscapeMenuFrame;
    targets: readonly HTMLButtonElement[] | null } | null>(null);
  const landscapeAdjustmentSafetyRead = useRef<(() => boolean) | null>(null);
  const landscapeMenuContent = useRef<HTMLDivElement>(null);
  const [landscapeMenuNode, setLandscapeMenuNode] = useState<HTMLDivElement | null>(null);
  const attachLandscapeMenuContent = useCallback((node: HTMLDivElement | null) => {
    landscapeMenuContent.current = node;
    setLandscapeMenuNode(node);
  }, []);
  const landscapeMenuLauncher = useRef<HTMLButtonElement>(null);
  const landscapeMenuEpoch = useRef(0);
  const landscapeMenuTicket = useRef<LandscapeMenuTicket | null>(null);
  const provisionalLandscapeRequest = useRef<ProvisionalLandscapeRequest | null>(null);
  const provisionalViewportVisit = useRef<object | null>(null);
  const provisionalMoreOrigin = useRef<ProvisionalMoreOrigin | null>(null);
  const provisionalAdmissionCancel = useRef<(() => void) | null>(null);
  const [provisionalRefusal, setProvisionalRefusal] = useState<ProvisionalRefusal | null>(null);
  const provisionalRefusalId = useId();
  const reportProvisionalRefusal = useCallback((code: ProvisionalRefusalCode, epoch: number | undefined,
    source: { identity: string; chapterId: string | null }, workspace: HTMLElement | null | undefined, visit: object | undefined,
    paint?: ProvisionalPaintObservation) => {
    const { identity, chapterId } = landscapeSafetyScope.current;
    if (epoch === undefined || epoch !== moreMenuEpoch.current || source.identity !== identity || source.chapterId !== chapterId ||
        !visit || visit !== provisionalViewportVisit.current || !workspace?.isConnected ||
        workspaceHeader.current?.closest('[data-testid="workspace-view"]') !== workspace ||
        !ultrashortCountsCurrent.current || isShortLandscapeActive()) return;
    setProvisionalRefusal({ identity, chapterId, moreEpoch: epoch, workspace, visit, code,
      target: paint?.failure && (paint.failure === code || code === "action-paint") ? paint.target : null,
      detail: paint?.failure && (paint.failure === code || code === "action-paint") ? paint.detail : null });
  }, [isShortLandscapeActive]);
  const returnProvisionalWarningFocus = useCallback((trigger?: HTMLButtonElement): boolean => {
    const more = ambientMoreMenu.current;
    if (!more?.isConnected || more.getAttribute("data-state") !== "open" || more.getAttribute("role") !== "dialog" ||
        more.closest('[hidden],[inert],[aria-hidden="true"]') || !isRendered(more) ||
        more.getAttribute("data-more-menu-epoch") !== String(moreMenuEpoch.current)) return !trigger;
    const dismissals = more.querySelectorAll<HTMLButtonElement>('button[data-testid="dismiss-provisional-warning"]');
    const dismissal = dismissals.length === 1 ? dismissals[0] : null;
    if (trigger && dismissal !== trigger) return false;
    if (!dismissal || more.ownerDocument.activeElement !== dismissal) return true;
    const closes = more.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"]');
    const close = closes.length === 1 ? closes[0] : null;
    if (close && checkedAmbientExposedTarget(close)) close.focus({ preventScroll: true });
    if ((more.ownerDocument.activeElement === dismissal || more.ownerDocument.activeElement === more.ownerDocument.body) &&
        more.isConnected && ambientMoreMenu.current === more && more.getAttribute("data-state") === "open" &&
        more.getAttribute("data-more-menu-epoch") === String(moreMenuEpoch.current)) more.focus({ preventScroll: true });
    const active = more.ownerDocument.activeElement;
    return more.isConnected && ambientMoreMenu.current === more &&
      more.getAttribute("data-more-menu-epoch") === String(moreMenuEpoch.current) && (!!close && active === close || active === more);
  }, []);
  const retireProvisionalRefusal = useCallback(() => {
    returnProvisionalWarningFocus();
    setProvisionalRefusal(null);
  }, [returnProvisionalWarningFocus]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [ambientMoreUnavailable, setAmbientMoreUnavailable] = useState(false);
  const ambientMoreMenu = useRef<HTMLDivElement | null>(null);
  const shortMoreLink = useRef<ShortLandscapeMoreLink | null>(null);
  const shortMoreTrace = useRef<ShortMoreRouteTrace | null>(null);
  const shortMoreOriginEpoch = useRef<number | null>(null);
  const ambientMoreCurrent = useRef<WorkspaceAmbientMoreOwner | null>(null);
  const pendingAmbientMore = useRef<{ owner: WorkspaceAmbientMoreOwner; offer: AmbientIdleMoreOffer; menuEpoch: number; focusEpoch: number; identity: string } | null>(null);
  const [ambientMoreRegistration, setAmbientMoreRegistration] = useState<{ owner: WorkspaceAmbientMoreOwner; offer: AmbientIdleMoreOffer } | null>(null);
  const [toolWindow, setToolWindow] = useState<"reader" | "saved" | "planning" | "continuation" | null>(null);
  const currentTool = useRef(toolWindow);
  currentTool.current = toolWindow;
  const pendingTool = useRef<{ destination: NonNullable<typeof toolWindow> | MoreDialogDestination; identity: string; menuEpoch: number } | null>(null);
  const moreMenuEpoch = useRef(0);
  const moreFocusEpoch = useRef(0);
  const moreDialogFocus = useRef<{ destination: MoreDialogDestination; identity: string; epoch: number } | null>(null);
  const [settingsMoreEpoch, setSettingsMoreEpoch] = useState<number | undefined>(undefined);
  const [bibleMoreEpoch, setBibleMoreEpoch] = useState<number | undefined>(undefined);
  const toolEpoch = useRef(0);
  const toolCloseEpoch = useRef<number | null>(null);
  const toolCloseKind = useRef<"ordinary" | "evidence" | "receipt" | null>(null);
  const bookToolsLauncher = useRef<HTMLButtonElement>(null);
  const [readerReviewOpen, setReaderReviewOpen] = useState(false);
  const toolEditorFocus = useRef<{ editor: EditorHandle; snapshot: NonNullable<ReturnType<EditorHandle["getEvidenceSnapshot"]>> } | null>(null);
  const suggestionEditorFocus = useRef<(NonNullable<typeof toolEditorFocus.current> & { epoch: number }) | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [voiceStatusRevision, setVoiceStatusRevision] = useState(0);
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(undefined);
  const [exporting, setExporting] = useState(false);
  const [exportingTarget, setExportingTarget] = useState<string | null>(null);
  const [exportAttemptActive, setExportAttemptActive] = useState(false);
  const [exportCancelling, setExportCancelling] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportNote, setExportNote] = useState<(ManuscriptExportReceipt & {
    bookId: string;
    message: string;
    target: string;
    announcement: string;
    keepVisible: boolean;
  }) | null>(null);
  const [exportAnnouncement, setExportAnnouncement] = useState<string | null>(null);
  const exportReceiptRef = useRef<HTMLElement>(null);
  const exportGeneration = useRef(0);
  const exportPending = useRef(false);
  const exportAttemptId = useRef<string | null>(null);
  const workspaceHeader = useRef<HTMLElement>(null);
  const [dictationHeaderTarget, setDictationHeaderTarget] = useState<HTMLSpanElement | null>(null);
  const [chapterCountsHeaderTarget, setChapterCountsHeaderTarget] = useState<HTMLParagraphElement | null>(null);
  const closeChatPanel = () => {
    restoreChatLauncher.current = true;
    setChatOpen(false);
  };
  useLayoutEffect(() => {
    if (chatOpen || !restoreChatLauncher.current) return;
    restoreChatLauncher.current = false;
    const workspace = workspaceHeader.current?.closest('[data-testid="workspace-view"]');
    const wide = window.matchMedia?.("(min-width: 700px)").matches ?? true;
    const desktop = workspace?.querySelector<HTMLElement>('[data-testid="toggle-chat"]');
    const compact = workspace?.querySelector<HTMLElement>('[data-testid="mobile-agent"]');
    const target = (isShortLandscapeActive() ? [landscapeMenuLauncher.current] : wide ? [desktop, compact] : [compact, desktop]).find(
      (control) => control?.isConnected && isRendered(control)
    );
    (target ?? workspaceHeader.current)?.focus({ preventScroll: true });
  }, [chatOpen, isShortLandscapeActive]);
  const exportCancelButton = useRef<HTMLButtonElement>(null);
  const formatExportPreflight = useRef<(() => Promise<void>) | null>(null);
  const registerExportPreflight = useCallback((check: () => Promise<void>) => {
    formatExportPreflight.current = check;
    return () => { if (formatExportPreflight.current === check) formatExportPreflight.current = null; };
  }, []);
  // Cleared on unmount, so the note's timer never fires into a workspace that is gone.
  const exportNoteTimer = useRef<number | undefined>(undefined);
  const [formatOpen, setFormatOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewView, setReviewView] = useState<ReviewGateView | ReviewRunView>({ kind: "choice" });
  const [evidenceSelection, setEvidenceSelection] = useState<(EditorSelection & { chapterId: string }) | null>(null);
  const [readerCitationSelection, setReaderCitationSelection] = useState<(EditorSelection & { chapterId: string }) | null>(null);
  const [pendingEvidenceSwitch, setPendingEvidenceSwitch] = useState<{
    origin: EditorHandle;
    visit: NonNullable<ReturnType<EditorHandle["getEvidenceSnapshot"]>>;
    chapter: Chapter;
    selection: EditorSelection & { chapterId: string };
    unavailable: () => void;
  } | null>(null);
  const [pendingReaderCitationSwitch, setPendingReaderCitationSwitch] = useState<{
    origin: EditorHandle;
    visit: NonNullable<ReturnType<EditorHandle["getEvidenceSnapshot"]>>;
    chapter: Chapter;
    selection: EditorSelection & { chapterId: string };
    settle: (result: ReaderNavigationResult) => void;
  } | null>(null);
  const readerNavigationGeneration = useRef(0);
  const readerNavigation = useRef<{ finish: (result: ReaderNavigationResult) => void; saved?: boolean } | null>(null);
  const [suggestionDialog, setSuggestionDialog] = useState<SuggestionDialog | null>(null);
  const [suggestionPhase, setSuggestionPhase] = useState<"preview" | "applying" | "saving" | "receipt" | "conflict" | "error" | "refused">("preview");
  const [suggestionMessage, setSuggestionMessage] = useState("");
  const suggestionGeneration = useRef(0);
  const suggestionBusy = useRef(false);
  const pendingSuggestionReceipt = useRef<{
    generation: number;
    visit: string;
    editGeneration: number;
    bookId: string;
    origin: EditorHandle;
    dialog: SuggestionDialog;
    priorUseKeys: string[];
    checking: boolean;
  } | null>(null);
  const reviewApplyEpoch = useRef(1);
  /** In-memory prepared/applied/settled ledger; not durable and not a second writer. */
  const settlementLedger = useRef(new Map<string, "prepared" | "applied" | "settled" | "uncertain">());
  const runController = useRef<AbortController | null>(null);
  const reviewGeneration = useRef(0);
  // A navigation supersedes another read, but does not replace the report that owns its pages.
  const reportLifetime = useRef(0);
  const identity = JSON.stringify([libraryRoot, bookId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new writing visit discards window/focus ownership; tool owners are keyed by this exact identity.
  useLayoutEffect(() => {
    toolEpoch.current++;
    toolCloseEpoch.current = null;
    toolCloseKind.current = null;
    pendingTool.current = null;
    pendingAmbientMore.current = null;
    shortMoreLink.current = null;
    shortMoreOriginEpoch.current = null;
    shortMoreTrace.current = null;
    toolEditorFocus.current = null;
    suggestionEditorFocus.current = null;
    provisionalLandscapeRequest.current = null;
    provisionalMoreOrigin.current = null;
    provisionalAdmissionCancel.current?.();
    setProvisionalRefusal(null);
    setToolWindow(null);
    setReaderReviewOpen(false);
    moreMenuEpoch.current++;
    moreFocusEpoch.current++;
    moreDialogFocus.current = null;
    if (landscapeMenuTicket.current) recordLandscapeClose(landscapeMenuTicket.current, "scope");
    landscapeMenuEpoch.current++;
    landscapeMenuTicket.current = null;
    setLandscapeMenuOpen(false);
    return () => {
      if (landscapeMenuTicket.current) recordLandscapeClose(landscapeMenuTicket.current, "scope");
      landscapeMenuEpoch.current++;
      landscapeMenuTicket.current = null;
      provisionalLandscapeRequest.current = null;
      provisionalMoreOrigin.current = null;
      provisionalAdmissionCancel.current?.();
      pendingTool.current = null;
      pendingAmbientMore.current = null;
      shortMoreLink.current = null;
      shortMoreOriginEpoch.current = null;
      shortMoreTrace.current = null;
      moreMenuEpoch.current++;
      moreFocusEpoch.current++;
      moreDialogFocus.current = null;
    };
  }, [identity]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each workspace identity owns its request lifetime.
  useLayoutEffect(() => {
    const visit = {};
    requestWorkspaceVisit.current = visit;
    return () => { if (requestWorkspaceVisit.current === visit) requestWorkspaceVisit.current = null; };
  }, [identity]);
  const renderedIdentity = useRef(identity);
  // Invalidate even before effect cleanup, including an A → B → A prop transition.
  if (renderedIdentity.current !== identity) {
    renderedIdentity.current = identity;
    reviewGeneration.current++;
    reportLifetime.current++;
    loadGeneration.current++;
  }
  // The landscape capability subscription follows the actual current Ambient owner below.
  useLayoutEffect(() => {
    landscapeMenuPaint.current = null;
    setLandscapeMenuQualified(false);
    if (!landscapeMenuOpen) return;
    const ticket = landscapeMenuTicket.current;
    const menu = landscapeMenuNode;
    const workspace = ticket?.launcher.closest<HTMLElement>('[data-testid="workspace-view"]');
    const doc = workspace?.ownerDocument, view = doc?.defaultView;
    if (!ticket || ticket.disposition.kind !== "open" || !menu || !workspace || !doc || !view || !landscapeMenuFrame) return;
    // An alternate frame may only continue the same exact local owner and physical menu.
    const provisionalFailure = (): ProvisionalRefusalCode | null => {
      if (!ticket.provisional) return null;
      if (ticket.identity !== renderedIdentity.current || ticket.chapterId !== landscapeSafetyScope.current.chapterId ||
          !ticket.safetyOwner || ticket.safetyOwner !== landscapeSafetyReader.current ||
          ticket.diagnosticRoot !== workspace || ticket.launcher !== ticket.provisional.targets[3]) return "menu-owner";
      if (ticket.provisionalViewportVisit !== provisionalViewportVisit.current || isShortLandscapeActive()) return "menu-viewport";
      if (!checkedProvisionalLandscapeOwner(workspace, ticket.provisional)) return "menu-nav";
      if (!provisionalFrameDisjoint(ticket.provisional, landscapeMenuFrame)) return "menu-nav-overlap";
      if (!sameProvisionalIdleAvatar(workspace, ticket.provisionalAvatar)) return "menu-avatar";
      return landscapeAdjustmentSafetyRead.current?.() === true ? null : "menu-idle";
    };
    const adjustmentOwnerCurrent = () => !ticket.provisional && landscapeMenuTicket.current === ticket && ticket.disposition.kind === "open" &&
      ticket.epoch === landscapeMenuEpoch.current && ticket.identity === renderedIdentity.current &&
      ticket.chapterId === landscapeSafetyScope.current.chapterId && !!ticket.safetyOwner &&
      ticket.safetyOwner === landscapeSafetyReader.current && ticket.diagnosticRoot === workspace && workspace.isConnected &&
      ticket.launcher === landscapeMenuLauncher.current && ticket.launcher.isConnected && menu === landscapeMenuContent.current &&
      menu.isConnected && menu.getAttribute("data-landscape-menu-epoch") === String(ticket.epoch) &&
      menu.getAttribute("data-state") === "open" && isShortLandscapeActive() && landscapeAdjustmentSafetyRead.current?.() === true;
    // This synchronous post-mount check runs before browser paint or user interaction.
    // The actual Radix content, not its desired style, must be contained by the fresh
    // unobstructed frame with an independently reachable Close and every real menu action.
    const pending = ticket.pendingAdjustment;
    const targets = landscapeMenuTargetNodes(menu);
    const adjustmentCurrent = () => !pending || (ticket.pendingAdjustment === pending && !ticket.interacted &&
      adjustmentOwnerCurrent() && pending.menu === menu && sameLandscapeTargets(pending.targets, targets) &&
      sameLandscapeTargets(pending.targets, landscapeMenuTargetNodes(menu)) && doc.activeElement === pending.focus &&
      sameLandscapeFrame(pending.frame, landscapeMenuFrame));
    const actualFrame = measureLandscapeMenuFrame(workspace, menu, landscapeMenuFrame, undefined, false, !!ticket.provisional);
    const frameMatches = sameLandscapeFrame(actualFrame, landscapeMenuFrame);
    const paintObservation: ProvisionalPaintObservation | undefined = ticket.provisional ? { failure: null, target: null, detail: null } : undefined;
    const paintMatches = frameMatches && checkedLandscapeMenuPaint(menu, landscapeMenuFrame, ticket, paintObservation);
    // A genuine cancellation can retire the pending physical menu during a reentrant
    // geometry/paint read. Its existing controlled close owns retirement; never republish.
    if ((pending || ticket.provisional) && (landscapeMenuTicket.current !== ticket || ticket.disposition.kind !== "open")) return;
    const provisionalReason = provisionalFailure();
    if (provisionalReason || !adjustmentCurrent() || !frameMatches || !paintMatches) {
      recordLandscapeClose(ticket, frameMatches ? "initial-target" : "initial-frame");
      ticket.disposition = { kind: "cancelled-close" };
      setLandscapeMenuOpen(false);
      if (ticket.provisional) reportProvisionalRefusal(provisionalReason ?? (!frameMatches ? "initial-frame" : paintObservation?.failure ?? "paint-owner"), ticket.provisionalMoreEpoch, ticket, ticket.diagnosticRoot, ticket.provisionalViewportVisit, paintObservation);
      else onNotice(new Error("The workspace menu did not fit without covering current controls."));
      return;
    }
    landscapeMenuPaint.current = { ticket, menu, frame: landscapeMenuFrame, targets };
    ticket.pendingAdjustment = null;
    setLandscapeMenuQualified(true);
    // Requalification keeps the exact prior focus, not a second auto-focus action.
    if (!pending && (doc.activeElement === ticket.launcher || doc.activeElement === doc.body)) {
      menu.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.focus({ preventScroll: true });
    }
    // Sticky per-ticket input observation, including an unfinished pointer gesture.
    // No interaction is blocked or replayed by these passive observers.
    const markInput = () => { if (landscapeMenuTicket.current === ticket) ticket.interacted = true; };
    const markFocus = (event: FocusEvent) => {
      if (event.target !== targets?.[0] && event.target !== ticket.launcher) markInput();
    };
    const markHover = (event: PointerEvent) => {
      // Moving onto the actual menu is already an author interaction, even before
      // press. Do not move another target under the pointer afterward.
      if (event.target instanceof Node && menu.contains(event.target)) markInput();
    };
    const inputEvents = ["pointerdown", "pointerup", "click", "keydown", "keyup", "wheel", "touchstart"] as const;
    for (const name of inputEvents) doc.addEventListener(name, markInput, { capture: true, passive: true });
    doc.addEventListener("pointermove", markHover, { capture: true, passive: true });
    doc.addEventListener("focusin", markFocus, true);
    let frame = 0;
    const observed = new WeakSet<Element>();
    const refresh = () => {
      frame = 0;
      // A positively accepted click closes this menu. Its disappearing paint is
      // not a new geometry failure; scope, focus and safety are checked again at handoff.
      if (landscapeMenuTicket.current !== ticket || ticket.disposition.kind !== "open") return;
      const controls = doc.querySelectorAll<HTMLElement>(LANDSCAPE_PROTECTED_SELECTOR);
      if (controls.length <= 256) for (const control of controls) {
        if (!observed.has(control)) { resize.observe(control); observed.add(control); }
      }
      const observation = newLandscapeFrameObservation();
      const next = measureLandscapeMenuFrame(workspace, menu, landscapeMenuFrame, observation, false, !!ticket.provisional);
      const frameMatches = sameLandscapeFrame(next, landscapeMenuFrame);
      // The fixed drawer initially uses the largest safe segment. A small real bounds
      // contraction can leave a different safe segment before any author interaction.
      // One same-node adjustment is allowed only for that specific outside-bounds case,
      // not an obstacle or changed owner. Revoke the old proof before changing geometry.
      const proof = landscapeMenuPaint.current;
      const focus = doc.activeElement;
      if (!frameMatches && next && observation.frame === "preferred-outside" && observation.fit === "alternate" &&
          observation.collisions === 0 && !ticket.adjustedFrame && !ticket.interacted && adjustmentOwnerCurrent() &&
          proof?.ticket === ticket && proof.menu === menu && sameLandscapeFrame(proof.frame, landscapeMenuFrame) &&
          proof.targets && sameLandscapeTargets(proof.targets, landscapeMenuTargetNodes(menu)) &&
          focus instanceof HTMLElement && (focus === proof.targets[0] || focus === ticket.launcher)) {
        ticket.adjustedFrame = true;
        ticket.pendingAdjustment = { menu, targets: proof.targets, focus, frame: next };
        landscapeMenuPaint.current = null;
        setLandscapeMenuQualified(false);
        setLandscapeMenuFrame(next);
        return;
      }
      const provisionalReason = provisionalFailure();
      if (provisionalReason || !frameMatches ||
          (ticket.provisional && (!proof || proof.ticket !== ticket || proof.menu !== menu || !sameLandscapeTargets(proof.targets, landscapeMenuTargetNodes(menu)))) ||
          !checkedLandscapeMenuPaint(menu, landscapeMenuFrame, ticket)) {
        recordLandscapeClose(ticket, frameMatches ? "refresh-target" : "refresh-frame");
        if (!frameMatches) recordLandscapeFrameObservation(ticket, "refresh", observation);
        landscapeMenuPaint.current = null;
        setLandscapeMenuQualified(false);
        ticket.disposition = { kind: "cancelled-close" };
        setLandscapeMenuOpen(false);
        if (ticket.provisional) reportProvisionalRefusal(provisionalReason ?? (frameMatches ? "refresh-target" : "refresh-frame"), ticket.provisionalMoreEpoch, ticket, ticket.diagnosticRoot, ticket.provisionalViewportVisit);
        else onNotice(new Error("The workspace menu no longer fits without covering current controls."));
      }
    };
    const schedule = () => { if (!frame) frame = view.requestAnimationFrame(refresh); };
    const resize = new view.ResizeObserver(schedule);
    resize.observe(workspace);
    resize.observe(menu);
    const main = workspace.querySelector("main.workspace-main");
    if (main) resize.observe(main);
    const mutation = new view.MutationObserver(schedule);
    mutation.observe(doc.documentElement, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "role", "aria-label", "aria-live", "aria-hidden", "aria-modal", "inert",
        "disabled", "aria-disabled", "tabindex", "data-state", "data-testid", "data-voice-layer-target", "data-paint-qualified"] });
    view.addEventListener("resize", schedule);
    view.addEventListener("scroll", schedule, true);
    view.visualViewport?.addEventListener("resize", schedule);
    view.visualViewport?.addEventListener("scroll", schedule);
    schedule();
    return () => {
      landscapeMenuPaint.current = null;
      if (frame) view.cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      for (const name of inputEvents) doc.removeEventListener(name, markInput, true);
      doc.removeEventListener("pointermove", markHover, true);
      doc.removeEventListener("focusin", markFocus, true);
      view.removeEventListener("resize", schedule);
      view.removeEventListener("scroll", schedule, true);
      view.visualViewport?.removeEventListener("resize", schedule);
      view.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [landscapeMenuOpen, landscapeMenuFrame, landscapeMenuNode, onNotice, isShortLandscapeActive, reportProvisionalRefusal]);
  const detailIdentity = useRef<string | null>(null);
  const shownLibraryRoot = useRef(libraryRoot);
  shownLibraryRoot.current = libraryRoot;
  const editorialOwner = useRef<EditorialPreparationOwner | null>(null);
  const editorialTicket = useRef<EditorialPreparationTicket | null>(null);
  const committedEditorialReport = useRef<{
    view: Extract<ReviewRunView, { kind: "report" }>;
    owner: EditorialPreparationOwner;
  } | null>(null);
  const readEditorialOwner = useCallback((): EditorialPreparationOwner | null => {
    const owner = editorialOwner.current;
    return owner && owner.visit === requestWorkspaceVisit.current && owner.bridge === window.studio &&
      owner.generation === reviewGeneration.current && owner.bookId === shownBookId.current &&
      owner.libraryRoot === shownLibraryRoot.current ? owner : null;
  }, []);
  const [editorialGate] = useState(() => new EditorialPreparationGate(readEditorialOwner));
  const retireEditorial = useCallback(() => {
    editorialOwner.current = null;
    editorialTicket.current = null;
    editorialGate.retire();
  }, [editorialGate]);
  useLayoutEffect(() => {
    const visit = requestWorkspaceVisit.current;
    if (!reviewOpen || reviewView.kind !== "report" || reviewView.freshness.status === "checking" || !visit) {
      committedEditorialReport.current = null;
      return;
    }
    const entry = { view: reviewView, owner: Object.freeze({
      visit, bridge: window.studio, report: reviewView.report, generation: reviewGeneration.current, bookId, libraryRoot
    }) };
    committedEditorialReport.current = entry;
    return () => { if (committedEditorialReport.current === entry) committedEditorialReport.current = null; };
  }, [reviewOpen, reviewView, bookId, libraryRoot]);
  const editorRef = useRef<EditorHandle>(null);
  const selected = detailIdentity.current === identity ? detail?.chapters.find((chapter) => chapter.id === selectedId) ?? null : null;
  const ambientMoreChapterId = selected?.id ?? null;
  const activeProvisionalRefusal = provisionalRefusal?.identity === identity && provisionalRefusal.chapterId === ambientMoreChapterId &&
    provisionalRefusal.visit === provisionalViewportVisit.current && provisionalRefusal.workspace.isConnected &&
    workspaceHeader.current?.closest('[data-testid="workspace-view"]') === provisionalRefusal.workspace &&
    ultrashortCountsCandidate && !shortLandscape ? provisionalRefusal : null;
  useLayoutEffect(() => {
    setProvisionalRefusal(current => current && (current.identity !== identity || current.chapterId !== ambientMoreChapterId) ? null : current);
  }, [identity, ambientMoreChapterId]);
  const landscapeSafetyScope = useRef({ identity, chapterId: ambientMoreChapterId, bookId, busy, chatOpen,
    emptyCheckedBook: !!detail && detailIdentity.current === identity && detail.chapters.length === 0 });
  landscapeSafetyScope.current = { identity, chapterId: ambientMoreChapterId, bookId, busy, chatOpen,
    emptyCheckedBook: !!detail && detailIdentity.current === identity && detail.chapters.length === 0 };
  const readLandscapeModalSafety = useCallback((observation?: LandscapeActionSafetyObservation, linkedModalPhase = false) => {
    const refuse = (failure: LandscapeActionSafetyFailure): false => {
      if (observation) observation.failure = failure;
      return false;
    };
    const current = landscapeSafetyReader.current, scope = landscapeSafetyScope.current;
    const workspace = workspaceHeader.current?.closest<HTMLElement>('[data-testid="workspace-view"]');
    if (!current) return refuse("reader-missing");
    if (!workspace?.isConnected) return refuse("workspace-detached");
    if (current.identity !== renderedIdentity.current || current.identity !== scope.identity) return refuse("reader-identity");
    if (current.chapterId !== scope.chapterId) return refuse("reader-chapter");
    if (detailIdentity.current !== scope.identity) return refuse("detail-identity");
    if (scope.busy) return refuse("busy");
    if (scope.chatOpen) return refuse("chat-open");
    // This is a current presentation gate, not a global/background Agent settlement.
    // The writing Chat panel must not be open, and a current editor's actual source
    // must be positively readable, unheld and non-composing. Do not infer from its absence.
    const chat = workspace.querySelector<HTMLElement>('[data-testid="chat-panel"]');
    if (chat?.isConnected && isRendered(chat)) return refuse("chat-rendered");
    try {
      const editor = editorRef.current;
      if (scope.chapterId) {
        if (!editor) return refuse("editor-missing");
        if ((linkedModalPhase ? editor.readLocalDictationLifecycleIdle?.() : editor.readLocalDictationIdle?.()) !== true)
          return refuse("dictation-not-idle");
        const live = editor.getReviewSnapshot();
        const save = editor.getStatus().kind;
        if (!live) return refuse("editor-snapshot-missing");
        if (live.identity.bookId !== scope.bookId) return refuse("editor-book");
        if (live.identity.chapterId !== scope.chapterId) return refuse("editor-chapter");
        if (live.composing) return refuse("editor-composing");
        if (live.held) return refuse("editor-held");
        if (save === "conflict") return refuse("editor-conflict");
        if (save === "error") return refuse("editor-error");
      } else {
        if (!scope.emptyCheckedBook) return refuse("empty-book-unchecked");
        if (editor) return refuse("unexpected-editor");
      }
      const ambientObservation: AmbientLandscapeIdleObservation | undefined = observation ? { failure: null } : undefined;
      return current.read(ambientObservation) === true ? true : refuse(ambientObservation?.failure ? `ambient-${ambientObservation.failure}` : "ambient-not-idle");
    } catch { return refuse("reader-error"); }
  }, []);
  landscapeAdjustmentSafetyRead.current = readLandscapeModalSafety;
  const notifyLandscapeSafety = useCallback(() => {
    const next = readLandscapeModalSafety();
    if (next === landscapeSafetyLast.current) return;
    landscapeSafetyLast.current = next;
    setLandscapeSafetyEpoch(epoch => epoch + 1);
  }, [readLandscapeModalSafety]);
  const registerLandscapeModalSafety = useCallback((read: (observation?: AmbientLandscapeIdleObservation) => boolean,
    readCheckedEmptyOwner?: () => object | null) => {
    const { identity: scopeIdentity, chapterId } = landscapeSafetyScope.current;
    const registration = { identity: scopeIdentity, chapterId, read, readCheckedEmptyOwner };
    landscapeSafetyReader.current = registration;
    notifyLandscapeSafety();
    return () => {
      if (landscapeSafetyReader.current !== registration) return;
      landscapeSafetyReader.current = null;
      notifyLandscapeSafety();
    };
  }, [notifyLandscapeSafety]);
  // A layout notification retires the exact provisional visit, even if dimensions
  // return to their old numbers before an ordinary deferred close. Keep the old
  // two-row route untouched. Event callbacks only replace an opaque local token.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new workspace visit retires the prior token.
  useLayoutEffect(() => {
    const workspace = workspaceHeader.current?.closest<HTMLElement>('[data-testid="workspace-view"]');
    const view = workspace?.ownerDocument.defaultView;
    const viewport = view?.visualViewport, media = view?.matchMedia?.(SHORT_LANDSCAPE_WORKSPACE);
    const orientation = view?.screen.orientation;
    provisionalViewportVisit.current = null;
    if (!workspace || !view || !viewport || !media || typeof viewport.addEventListener !== "function" ||
        typeof viewport.removeEventListener !== "function" || typeof media.addEventListener !== "function" ||
        typeof media.removeEventListener !== "function") return;
    const retire = () => { retireProvisionalRefusal(); provisionalViewportVisit.current = {}; provisionalAdmissionCancel.current?.(); };
    retire();
    view.addEventListener("resize", retire);
    view.addEventListener("orientationchange", retire);
    orientation?.addEventListener("change", retire);
    viewport.addEventListener("resize", retire);
    viewport.addEventListener("scroll", retire);
    media.addEventListener("change", retire);
    return () => {
      provisionalViewportVisit.current = null;
      provisionalAdmissionCancel.current?.();
      view.removeEventListener("resize", retire);
      view.removeEventListener("orientationchange", retire);
      orientation?.removeEventListener("change", retire);
      viewport.removeEventListener("resize", retire);
      viewport.removeEventListener("scroll", retire);
      media.removeEventListener("change", retire);
    };
  }, [identity, retireProvisionalRefusal]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: exact editor, workspace and panel transitions retry a previously unqualified layout.
  useLayoutEffect(() => {
    const media = window.matchMedia?.(SHORT_LANDSCAPE_WORKSPACE);
    const workspace = workspaceHeader.current?.closest<HTMLElement>('[data-testid="workspace-view"]');
    const view = workspace?.ownerDocument.defaultView;
    if (!media || !workspace || !view) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const width = view.innerWidth;
      const orientation = view.screen.orientation?.type ?? null;
      const previous = landscapeOrientation.current;
      // A height-only keyboard contraction must not switch the navigation owner. A
      // current landscape layout can continue; first entrance from portrait requires
      // a changed layout width or an actual reported landscape orientation transition.
      const orientationChanged = !!previous && orientation !== previous.orientation && orientation?.startsWith("landscape");
      const eligible = shortLandscapeWorkspace() && (!previous || previous.eligible || width !== previous.width || orientationChanged === true);
      landscapeOrientation.current = { width, orientation, eligible };
      const observation = newLandscapeFrameObservation();
      const capable = eligible && landscapeWorkspaceBounds(workspace, observation) !== null;
      // Count projection does not replace navigation. When the actual ordinary
      // mobile nav leaves too little main height for the existing two-row menu,
      // the editor may independently prove its header count text while that nav stays visible.
      const nav = workspace.querySelectorAll<HTMLElement>(':scope > nav[aria-label="Workspace actions"]');
      const ordinaryNav = nav.length === 1 ? nav[0] : null;
      const nextUltrashort = eligible && !capable && observation.bounds === "height" && width < 700 &&
        !!ordinaryNav?.isConnected && isRendered(ordinaryNav);
      if (!nextUltrashort && ultrashortCountsCurrent.current) retireProvisionalRefusal();
      ultrashortCountsCurrent.current = nextUltrashort;
      setUltrashortCountsCandidate(nextUltrashort);
      // Initial short presentation requires a positive actual current local Ambient owner.
      // Later active/unknown work retains the current layout but refuses modal destinations.
      const provisional = landscapeMenuTicket.current?.provisional;
      const next = !provisional && capable && (shortLandscapeCurrent.current || readLandscapeModalSafety());
      const provisionalReady = !!provisional && eligible && !capable &&
        landscapeMenuTicket.current?.provisionalViewportVisit === provisionalViewportVisit.current &&
        checkedProvisionalLandscapeOwner(workspace, provisional) && readLandscapeModalSafety();
      if (!next && !provisionalReady && landscapeMenuTicket.current) {
        // Rotation or loss of base capability must not dispatch an action for a disappearing launcher.
        recordLandscapeClose(landscapeMenuTicket.current, !eligible ? "base-orientation" : !capable ? "base-bounds" : "base-safety");
        if (eligible && !capable) recordLandscapeFrameObservation(landscapeMenuTicket.current, "base", observation);
        landscapeMenuTicket.current.disposition = { kind: "cancelled-close" };
        setLandscapeMenuOpen(false);
      }
      setShortLandscape(next);
    };
    const schedule = () => {
      if (view.requestAnimationFrame && !frame) frame = view.requestAnimationFrame(update);
    };
    const observer = view.ResizeObserver ? new view.ResizeObserver(schedule) : null;
    observer?.observe(workspace);
    const main = workspace.querySelector("main.workspace-main");
    if (main) observer?.observe(main);
    media.addEventListener?.("change", update);
    view.addEventListener("resize", update);
    view.addEventListener("orientationchange", update);
    view.screen.orientation?.addEventListener("change", update);
    view.visualViewport?.addEventListener("resize", schedule);
    update();
    return () => {
      if (frame) view.cancelAnimationFrame(frame);
      observer?.disconnect();
      media.removeEventListener?.("change", update);
      view.removeEventListener("resize", update);
      view.removeEventListener("orientationchange", update);
      view.screen.orientation?.removeEventListener("change", update);
      view.visualViewport?.removeEventListener("resize", schedule);
    };
  }, [landscapeSafetyEpoch, readLandscapeModalSafety, ordinaryEditorReadyEpoch, identity, ambientMoreChapterId, busy, chatOpen, retireProvisionalRefusal]);
  // This observation licenses only continued paint of the already exposed idle avatar
  // alongside this exact nonmodal navigation owner. It is not a modal admission or action receipt.
  const readCheckedLandscapeMenu = useCallback((): HTMLElement | null => {
    const proof = landscapeMenuPaint.current, ticket = landscapeMenuTicket.current;
    const workspace = workspaceHeader.current?.closest<HTMLElement>('[data-testid="workspace-view"]');
    const menu = landscapeMenuContent.current;
    if (!proof || !ticket || proof.ticket !== ticket || proof.menu !== menu || !menu?.isConnected ||
        ticket.disposition.kind !== "open" || ticket.epoch !== landscapeMenuEpoch.current ||
        ticket.identity !== renderedIdentity.current || ticket.chapterId !== landscapeSafetyScope.current.chapterId ||
        !ticket.safetyOwner || ticket.safetyOwner !== landscapeSafetyReader.current ||
        !workspace || ticket.diagnosticRoot !== workspace ||
        (ticket.provisional ? isShortLandscapeActive() || ticket.launcher !== ticket.provisional.targets[3] :
          ticket.launcher !== landscapeMenuLauncher.current || !isShortLandscapeActive()) ||
        !ticket.launcher.isConnected || !readLandscapeModalSafety() ||
        menu.getAttribute("role") !== "dialog" ||
        (menu.hasAttribute("aria-modal") && menu.getAttribute("aria-modal") !== "false")) return null;
    if (ticket.provisional) {
      // This read is only the existing Ambient avatar's continuity observation.
      // Its hook independently requires an already committed hidden receipt and
      // same physical slot. No provisional menu can grant a Reading/More receipt.
      if (ticket.provisionalViewportVisit !== provisionalViewportVisit.current ||
          !checkedProvisionalLandscapeOwner(workspace, ticket.provisional) ||
          !provisionalFrameDisjoint(ticket.provisional, proof.frame) || !sameProvisionalIdleAvatar(workspace, ticket.provisionalAvatar) ||
          !sameLandscapeTargets(proof.targets, landscapeMenuTargetNodes(menu))) return null;
      const frame = measureLandscapeMenuFrame(workspace, menu, proof.frame, undefined, false, true);
      return sameLandscapeFrame(frame, proof.frame) && checkedLandscapeMenuPaint(menu, proof.frame, ticket) &&
        landscapeMenuTicket.current === ticket && landscapeMenuPaint.current === proof &&
        ticket.disposition.kind === "open" && ticket.provisionalViewportVisit === provisionalViewportVisit.current ? menu : null;
    }
    const frame = measureLandscapeMenuFrame(workspace, menu, proof.frame);
    return sameLandscapeFrame(frame, proof.frame) && checkedLandscapeMenuPaint(menu, proof.frame, ticket) ? menu : null;
  }, [isShortLandscapeActive, readLandscapeModalSafety]);
  const readShortMoreHandoff = useCallback((retire = true, observation?: ShortMoreReadObservation): AmbientShortMoreHandoff | null => {
    const linked = shortMoreLink.current;
    const refuse = (code: ShortMoreRouteCode): null => {
      if (observation) observation.failure = code;
      if (retire && shortMoreLink.current === linked) {
        if (linked) linked.retired = true;
        recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, code);
      }
      return null;
    };
    if (!linked || linked.retired) return refuse(linked ? "read-retired" : "read-missing");
    const { ticket, handoff } = linked;
    const workspace = ticket.launcher.closest<HTMLElement>('[data-testid="workspace-view"]');
    const view = workspace?.ownerDocument.defaultView, viewport = view?.visualViewport;
    const accepted = ticket.disposition;
    const currentMenu = ambientMoreMenu.current;
    if (!workspace || !view || !viewport || !workspace.isConnected || window.studio.platform !== "web") return refuse("read-workspace");
    if (ticket.epoch !== landscapeMenuEpoch.current || landscapeMenuTicket.current) return refuse("read-ticket");
    if (ticket.identity !== renderedIdentity.current || ticket.chapterId !== landscapeSafetyScope.current.chapterId ||
        ticket.safetyOwner !== landscapeSafetyReader.current || !ticket.safetyOwner) return refuse("read-scope");
    if (ticket.diagnosticRoot !== workspace || ticket.launcher !== landscapeMenuLauncher.current ||
        handoff.launcher !== ticket.launcher || !ticket.launcher.isConnected) return refuse("read-launcher");
    if (shortMoreOriginEpoch.current !== moreMenuEpoch.current || handoff.menuEpoch !== String(moreMenuEpoch.current) || !isShortLandscapeActive()) return refuse("read-epoch");
    if (accepted.kind !== "accepted-close" || accepted.destination !== "more" ||
        accepted.control !== linked.acceptedControl || accepted.control.getAttribute("data-testid") !== "landscape-menu-more" ||
        !sameLandscapeFrame(accepted.frame, linked.frame)) return refuse("read-action");
    if (!sameShortLandscapeViewport(linked, readShortLandscapeViewport(view))) return refuse("read-viewport");
    if (linked.menu && currentMenu && linked.menu !== currentMenu || linked.menu?.isConnected &&
        linked.menu.getAttribute("data-more-menu-epoch") !== handoff.menuEpoch) return refuse("read-menu");
    // The exact accepted More modal can put aria-hidden on the sibling native
    // microphone while local lifecycle is still known idle. During only this
    // same linked modal/accepted close transition read the physical registration's
    // non-authorizing phase; the final ordinary-close action rechecks full idle.
    const acceptedTransition = !!linked.menu && (currentMenu === linked.menu ||
      handoff.phase === "return" && !currentMenu);
    const safety: LandscapeActionSafetyObservation = { failure: null };
    if (!readLandscapeModalSafety(safety, acceptedTransition)) return refuse(`read-idle-${safety.failure ?? "unknown"}`);
    // The former physical frame must remain inside the current real workspace
    // while the ordinary More modal is present or closing. A layout change or
    // another dialog cannot turn the linked receipt into a closed-route shortcut.
    const frameObservation = newLandscapeFrameObservation();
    frameObservation.skipCollisionCategories = true;
    // React may detach the ref before the exact accepted More dialog leaves the DOM.
    // Exclude only that pinned closing node as an own obstacle, never a foreign or
    // replacement dialog. The independent owner cannot mint a launcher while it is connected.
    const ownClosing = !currentMenu && linked.handoff.phase === "return" && linked.closingMenu === linked.menu &&
      linked.acceptedReadingFocusEpoch === moreFocusEpoch.current &&
      linked.menu?.isConnected && linked.menu.getAttribute("data-more-menu-epoch") === handoff.menuEpoch &&
      linked.menu.getAttribute("role") === "dialog" && linked.menu.getAttribute("data-slot") === "dialog-content" &&
      linked.menu.ownerDocument === workspace.ownerDocument ? linked.menu : null;
    if (retire && ownClosing) recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "read-own-closing");
    const frame = measureLandscapeMenuFrame(workspace, currentMenu ?? ownClosing, linked.frame, frameObservation, !currentMenu && !ownClosing);
    if (!sameLandscapeFrame(frame, linked.frame))
      return refuse(`read-frame-${frameObservation.bounds}-${frameObservation.frame}-${frameObservation.fit}`);
    return handoff;
  }, [isShortLandscapeActive, readLandscapeModalSafety]);
  const ambientMoreAccess = useMemo(() => {
    const owner: WorkspaceAmbientMoreOwner = createWorkspaceAmbientMoreOwner(bookId, ambientMoreChapterId, () => {
      const workspace = workspaceHeader.current?.closest<HTMLElement>('[data-testid="workspace-view"]') ?? null;
      const wide = window.matchMedia?.("(min-width: 700px)").matches ?? true;
      // No closed or unaccepted short hamburger is a direct More launcher.
      // Only the linked accepted physical More handoff below supplies this route.
      const shortOrigin = shortMoreOriginEpoch.current === moreMenuEpoch.current;
      const shortHandoff = shortOrigin ? readShortMoreHandoff() : null;
      const launcher = shortOrigin || isShortLandscapeActive() ? shortHandoff?.launcher ?? null : wide ? bookToolsLauncher.current
        : workspace?.querySelector<HTMLButtonElement>('button[data-testid="mobile-more"]') ?? null;
      return {
        workspace, launcher, menu: ambientMoreMenu.current ?? (shortHandoff?.phase === "return" &&
          shortMoreLink.current?.closingMenu?.isConnected ? shortMoreLink.current.closingMenu : null), shortHandoff,
        menuEpoch: String(moreMenuEpoch.current),
        current: ambientMoreCurrent.current === owner && renderedIdentity.current === identity,
        // Native titlebar hit geometry requires a separate actual platform receipt.
        platformQualified: window.studio.platform === "web"
      };
    }, (source, offer) => {
      // Child layout effects can register before the parent commit. Publish only for the
      // actual current mounted owner after that commit; an old cleanup cannot evict a new one.
      queueMicrotask(() => {
        if (ambientMoreCurrent.current !== source) return;
        setAmbientMoreRegistration(current => offer ? { owner: source, offer }
          : current?.owner === source ? null : current);
      });
    });
    return owner;
  }, [bookId, ambientMoreChapterId, identity, isShortLandscapeActive, readShortMoreHandoff]);
  // A floating card may overlap only inactive prose. Use the exact current mounted editor's
  // own live composition receipt; a stale or absent editor is unknown, not inferred idle.
  const ambientReadEditorComposing = useCallback((): boolean | null => {
    const owner = editorRef.current;
    if (!owner || !ambientMoreChapterId || renderedIdentity.current !== identity ||
        detailIdentity.current !== identity || shownBookId.current !== bookId ||
        shownLibraryRoot.current !== libraryRoot || typeof owner.getReviewSnapshot !== "function") return null;
    try {
      const live = owner.getReviewSnapshot();
      if (!live || editorRef.current !== owner || renderedIdentity.current !== identity ||
          detailIdentity.current !== identity || shownBookId.current !== bookId ||
          shownLibraryRoot.current !== libraryRoot || live.identity.bookId !== bookId ||
          live.identity.chapterId !== ambientMoreChapterId || typeof live.composing !== "boolean") return null;
      return live.composing;
    } catch { return null; }
  }, [identity, bookId, libraryRoot, ambientMoreChapterId]);
  const shortMoreOrigin = shortMoreOriginEpoch.current === moreMenuEpoch.current;
  const shortRenderObservation: ShortMoreReadObservation = { failure: null };
  const renderedShortHandoff = shortMoreOrigin ? readShortMoreHandoff(false, shortRenderObservation) : null;
  const ambientRouteOffer = window.studio.platform === "web" && ambientMoreRegistration?.owner === ambientMoreAccess &&
    (shortMoreOrigin ? !!renderedShortHandoff : !shortLandscape)
    ? ambientMoreRegistration.offer : null;
  const shortRenderCode = shortMoreOrigin ? `${moreMenuEpoch.current}:${shortRenderObservation.failure ??
    (ambientRouteOffer ? "offer-present" : "offer-absent")}` : undefined;
  useLayoutEffect(() => {
    ambientMoreCurrent.current = ambientMoreAccess;
    ambientMoreAccess.refresh();
    return () => {
      if (ambientMoreCurrent.current === ambientMoreAccess) ambientMoreCurrent.current = null;
      ambientMoreAccess.dispose();
    };
  }, [ambientMoreAccess]);
  useLayoutEffect(() => {
    ambientMoreAccess.commit(ambientRouteOffer);
  }, [ambientMoreAccess, ambientRouteOffer]);
  useLayoutEffect(() => {
    if (!ambientRouteOffer) return;
    // Coalesce painted geometry changes, including modal inertness and breakpoint/keyboard resize.
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => { frame = null; ambientMoreAccess.refresh(); });
    };
    const root = workspaceHeader.current?.closest('[data-testid="workspace-view"]');
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (root) resize?.observe(root);
    if (workspaceHeader.current) resize?.observe(workspaceHeader.current);
    const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(schedule);
    mutation?.observe(document.documentElement, { attributes: true, attributeFilter: ["aria-hidden", "aria-disabled", "aria-modal", "inert", "style", "class", "data-state", "disabled", "tabindex", "hidden", "role", "data-slot", "data-testid", "data-more-menu-epoch"],
      childList: true, characterData: true, subtree: true });
    const viewport = window.visualViewport;
    const media = window.matchMedia?.("(min-width: 700px)");
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    document.addEventListener("focusin", schedule);
    document.addEventListener("transitionend", schedule, true);
    document.addEventListener("transitioncancel", schedule, true);
    document.addEventListener("animationend", schedule, true);
    document.addEventListener("animationcancel", schedule, true);
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    media?.addEventListener?.("change", schedule);
    schedule();
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      resize?.disconnect();
      mutation?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("transitionend", schedule, true);
      document.removeEventListener("transitioncancel", schedule, true);
      document.removeEventListener("animationend", schedule, true);
      document.removeEventListener("animationcancel", schedule, true);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      media?.removeEventListener?.("change", schedule);
    };
  }, [ambientMoreAccess, ambientRouteOffer]);
  const observeAmbientMoreDialog = useCallback((node: HTMLDivElement | null) => {
    ambientMoreMenu.current = node;
    const linked = shortMoreLink.current;
    if (linked && node?.getAttribute("data-more-menu-epoch") === linked.handoff.menuEpoch) {
      if (!linked.menu) {
        linked.menu = node;
        recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "attach-menu");
      } else if (linked.menu !== node) {
        recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "attach-replaced");
        shortMoreLink.current = null;
      }
    }
    const stop = observeMoreActionList(node);
    ambientMoreAccess.refresh();
    return () => {
      stop?.();
      if (ambientMoreMenu.current === node) {
        if (linked && shortMoreLink.current === linked && linked.menu === node && linked.handoff.phase === "return" &&
            node?.getAttribute("data-more-menu-epoch") === linked.handoff.menuEpoch &&
            linked.acceptedReadingFocusEpoch === moreFocusEpoch.current &&
            linked.handoff.menuEpoch === String(moreMenuEpoch.current) &&
            ambientMoreCurrent.current === ambientMoreAccess) linked.closingMenu = node;
        ambientMoreMenu.current = null;
      }
      if (linked && shortMoreLink.current === linked && linked.menu === node && linked.handoff.phase === "menu") {
        recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "detach-menu");
        shortMoreLink.current = null;
      }
      ambientMoreAccess.refresh();
    };
  }, [ambientMoreAccess]);
  const suggestionVisit = JSON.stringify([libraryRoot, bookId, selected?.id, reloadKey, editorReloadKey]);
  const structuralAttempt = useRef<StructuralChapterAttempt | null>(null);
  const chapterRevertAttempt = useRef<{ visit: object; request: ChapterRequest } | null>(null);
  const [structuralRequestEpoch, setStructuralRequestEpoch] = useState(0);
  const revertRequestInFlight = useCallback((): boolean => {
    const attempt = chapterRevertAttempt.current;
    return attempt !== null && attempt.visit === requestWorkspaceVisit.current;
  }, []);
  const structuralCommit = useRef<StructuralChapterCommit | null>(null);
  const [pendingStructuralCommit, setPendingStructuralCommit] = useState<StructuralChapterCommit | null>(null);
  const [deletedDraftVisit, setDeletedDraftVisit] = useState<{
    key: string; epoch: number; outcome: "deleted" | "unconfirmed" | "source-unconfirmed";
  } | null>(null);
  const retainedStructuralDraft = useRef<typeof deletedDraftVisit>(null);
  const retainStructuralDraft = useCallback((retained: NonNullable<typeof deletedDraftVisit>) => {
    // Ref authority closes the interval before React can paint the retained-draft state.
    retainedStructuralDraft.current = retained;
    setDeletedDraftVisit(retained);
  }, []);
  const structuralEpoch = useRef({ key: suggestionVisit, value: 0 });
  if (structuralEpoch.current.key !== suggestionVisit) {
    structuralEpoch.current = { key: suggestionVisit, value: structuralEpoch.current.value + 1 };
  }
  const deletedDraftCurrent = deletedDraftVisit && deletedDraftVisit.key === suggestionVisit &&
    deletedDraftVisit.epoch === structuralEpoch.current.value ? deletedDraftVisit : null;
  const structuralLive = useRef({ key: suggestionVisit, epoch: structuralEpoch.current.value, identity, bookId,
    selectedId: selected?.id ?? null, detail, busy, deletedDraftVisit: deletedDraftCurrent });
  structuralLive.current = { key: suggestionVisit, epoch: structuralEpoch.current.value, identity, bookId,
    selectedId: selected?.id ?? null, detail, busy, deletedDraftVisit: deletedDraftCurrent };
  const chapterActionTarget = useCallback((ticket: ChapterActionsTicket) => {
    const live = structuralLive.current;
    if (requestWorkspaceVisit.current !== ticket.workspace || renderedIdentity.current !== ticket.identity ||
        live.identity !== ticket.identity || live.epoch !== ticket.epoch || live.key !== ticket.key ||
        detailIdentity.current !== ticket.identity || !ticket.rail.isConnected || !ticket.launcher.isConnected ||
        !isRendered(ticket.launcher)) return null;
    const chapters = live.detail?.chapters ?? [];
    const matches = chapters.filter((chapter) => chapter.id === ticket.chapterId);
    if (matches.length !== 1 || !matches[0]) return null;
    return { chapter: matches[0], index: chapters.findIndex((chapter) => chapter.id === ticket.chapterId), length: chapters.length };
  }, []);
  useLayoutEffect(() => {
    if (!chapterActions?.open) return;
    const ticket = chapterActions.ticket;
    if (ticket.identity === identity && ticket.key === suggestionVisit && (!ticket.compact || railOpen) &&
        detail?.chapters.some((chapter) => chapter.id === ticket.chapterId) && chapterActionTarget(ticket)) return;
    // An altered workspace/rail must not leave a hidden menu or a queued structural action.
    if (chapterActionsTicket.current === ticket) chapterActionsTicket.current = null;
    chapterActionsClosing.current = ticket;
    chapterActionsIntent.current = null;
    setChapterActions({ ticket, open: false });
  }, [chapterActions, identity, suggestionVisit, railOpen, detail, chapterActionTarget]);
  // A structural owner or an unconfirmed retained manuscript is not an ordinary selection
  // opportunity. All entry points use this live fence, including stale rendered callbacks.
  const structuralNavigationBlocked = useCallback((): boolean => {
    const live = structuralLive.current;
    const retained = retainedStructuralDraft.current;
    return structuralAttempt.current !== null || !!(retained && retained.key === live.key && retained.epoch === live.epoch);
  }, []);
  const structuralNavigationAllowed = useCallback((): boolean => {
    if (!structuralNavigationBlocked()) return true;
    onNotice(new Error("Finish the current chapter change or copy the retained draft before switching."));
    return false;
  }, [structuralNavigationBlocked, onNotice]);
  // A saved empty book still has an exact committed Workspace request owner. Publish no
  // observation while detail is unknown, structurally busy, detached or has a manuscript.
  // This receipt is not a geometry or launcher-suppression decision.
  const emptyParent = useRef<{ visit: object; requestVisit: object; identity: string; detail: BookDetail; retired: boolean } | null>(null);
  const emptyDiskEpoch = useRef<object>(Object.freeze({}));
  const emptyDisk = useRef<{ epoch: object; requestVisit: object; bridge: typeof window.studio; identity: string; detail: BookDetail } | null>(null);
  const [emptyParentVisit, setEmptyParentVisit] = useState<object | null>(null);
  // Reject a newer rendered child/owner even before this parent's layout effect. These
  // current facts can invalidate an earlier committed receipt; never mint from render.
  const emptyParentLive = useRef({ identity, bookId, libraryRoot, selectedId, chatOpen, externalChange });
  emptyParentLive.current = { identity, bookId, libraryRoot, selectedId, chatOpen, externalChange };
  const readEmptyParentCandidate = useCallback(() => {
    const live = emptyParentLive.current, structural = structuralLive.current;
    const requestVisit = requestWorkspaceVisit.current, header = workspaceHeader.current;
    const workspace = header?.closest<HTMLElement>('[data-testid="workspace-view"]');
    const detail = structural.detail, disk = emptyDisk.current;
    if (disk && (disk.epoch !== emptyDiskEpoch.current || disk.bridge !== window.studio ||
        disk.requestVisit !== requestVisit || disk.identity !== live.identity)) emptyDisk.current = null;
    if (!disk || emptyDisk.current !== disk || disk.detail !== detail || !requestVisit || !detail ||
        !header?.isConnected || !workspace?.isConnected ||
        header.parentElement !== workspace || workspace.querySelector('[data-testid="chat-panel"]') ||
        live.identity !== renderedIdentity.current || live.identity !== detailIdentity.current ||
        structural.identity !== live.identity || structural.bookId !== live.bookId ||
        shownBookId.current !== live.bookId || shownLibraryRoot.current !== live.libraryRoot ||
        detail.book.id !== live.bookId || detail.chapters.length !== 0 || detail.chapterReadIssues.length !== 0 ||
        live.selectedId !== null || structural.selectedId !== null || editorRef.current || structural.busy ||
        live.chatOpen || live.externalChange || structuralNavigationBlocked()) return null;
    return { requestVisit, identity: live.identity, detail };
  }, [structuralNavigationBlocked]);
  const readCheckedEmptyParentVisit = useCallback((): object | null => {
    const current = emptyParent.current;
    if (!current || current.retired) return null;
    const candidate = readEmptyParentCandidate();
    if (!candidate || current.requestVisit !== candidate.requestVisit ||
        current.identity !== candidate.identity || current.detail !== candidate.detail) {
      current.retired = true;
      return null;
    }
    return current.visit;
  }, [readEmptyParentCandidate]);
  useLayoutEffect(() => {
    const candidate = readEmptyParentCandidate();
    const previous = emptyParent.current;
    if (candidate) {
      if (previous && !previous.retired && previous.requestVisit === candidate.requestVisit &&
          previous.identity === candidate.identity && previous.detail === candidate.detail) return;
      if (previous) previous.retired = true;
      const visit = Object.freeze({});
      emptyParent.current = { ...candidate, visit, retired: false };
      setEmptyParentVisit(visit);
    } else if (previous) {
      previous.retired = true;
      emptyParent.current = null;
      setEmptyParentVisit(null);
    }
  });
  const structuralOwnerCurrent = useCallback((attempt: StructuralChapterAttempt): boolean => {
    const live = structuralLive.current;
    return structuralAttempt.current === attempt && live.key === attempt.key && live.epoch === attempt.epoch && live.identity === attempt.identity &&
      live.bookId === attempt.bookId && live.selectedId === attempt.selectedId && detailIdentity.current === attempt.identity &&
      editorRef.current === attempt.origin;
  }, []);
  const commitStructural = useCallback((attempt: StructuralChapterAttempt, apply: () => void): Promise<void> =>
    new Promise((resolve) => {
      if (!structuralOwnerCurrent(attempt)) { resolve(); return; }
      const pending = { attempt, apply, resolve };
      structuralCommit.current = pending;
      setPendingStructuralCommit(pending);
    }), [structuralOwnerCurrent]);
  useLayoutEffect(() => {
    if (!pendingStructuralCommit || structuralCommit.current !== pendingStructuralCommit) return;
    structuralCommit.current = null;
    setPendingStructuralCommit(null);
    try {
      if (structuralOwnerCurrent(pendingStructuralCommit.attempt)) pendingStructuralCommit.apply();
    } finally {
      pendingStructuralCommit.resolve();
    }
  }, [pendingStructuralCommit, structuralOwnerCurrent]);
  useLayoutEffect(() => () => {
    structuralAttempt.current = null;
    chapterRevertAttempt.current = null;
    structuralCommit.current?.resolve();
    structuralCommit.current = null;
  }, []);
  const ordinaryNavigationLive = useRef({
    key: suggestionVisit, identity, libraryRoot, bookId, selectedId: selected?.id ?? null,
    detail, reloadKey, busy, railOpen, searchOpen
  });
  ordinaryNavigationLive.current = {
    key: suggestionVisit, identity, libraryRoot, bookId, selectedId: selected?.id ?? null,
    detail, reloadKey, busy, railOpen, searchOpen
  };
  const finishOrdinaryAttempt = useCallback((attempt: OrdinaryChapterAttempt, selected: boolean): boolean => {
    if (chapterSelectionAttempt.current !== attempt) return false;
    chapterSelectionGate.leave(attempt.ticket.visit);
    chapterSelectionAttempt.current = null;
    attempt.resolve(selected);
    return true;
  }, [chapterSelectionGate]);
  const retireOrdinaryAttempt = useCallback((source?: OrdinaryChapterSource) => {
    const attempt = chapterSelectionAttempt.current;
    if (attempt && (!source || source === attempt.source)) {
      chapterSelectionGate.cancel(attempt.ticket);
      finishOrdinaryAttempt(attempt, false);
    }
  }, [chapterSelectionGate, finishOrdinaryAttempt]);
  useLayoutEffect(() => {
    // A wide-source navigation attempt must not survive removal of the wide rail.
    if (shortLandscape) retireOrdinaryAttempt("wide-rail");
  }, [shortLandscape, retireOrdinaryAttempt]);
  const closeChapterRail = useCallback(() => {
    retireOrdinaryAttempt("compact-rail");
    setRailOpen(false);
    setOrdinaryChapterNotice((current) => current?.source === "compact-rail" ? null : current);
  }, [retireOrdinaryAttempt]);
  const retireChapterSearchChoice = useCallback(() => {
    retireOrdinaryAttempt("search");
    setOrdinaryChapterNotice((current) => current?.source === "search" ? null : current);
  }, [retireOrdinaryAttempt]);
  const closeChapterSearch = useCallback(() => {
    retireChapterSearchChoice();
    setSearchOpen(false);
  }, [retireChapterSearchChoice]);
  // A new chapter, workspace, reload or editor remount retires outstanding chooser work.
  // biome-ignore lint/correctness/useExhaustiveDependencies: suggestionVisit deliberately triggers lifetime cleanup.
  useLayoutEffect(() => {
    setOrdinaryChapterNotice(null);
    return () => retireOrdinaryAttempt();
  }, [suggestionVisit, retireOrdinaryAttempt]);
  const readOrdinaryOrigin = useCallback((origin: EditorHandle, key: string): ChapterNavigationSnapshot | null => {
    const live = ordinaryNavigationLive.current;
    if (structuralNavigationBlocked() || revertRequestInFlight() ||
        live.key !== key || live.busy || editorRef.current !== origin ||
        detailIdentity.current !== live.identity || !live.selectedId) return null;
    const facts = origin.getReviewSnapshot();
    if (!facts || facts.identity.bookId !== live.bookId || facts.identity.chapterId !== live.selectedId) return null;
    return {
      scope: {
        libraryId: live.libraryRoot, bookId: live.bookId, chapterId: live.selectedId,
        viewGeneration: facts.viewGeneration, reloadEpoch: live.reloadKey
      },
      owner: origin, editGeneration: origin.getTextEditGeneration(), version: facts.identity.version,
      hash: facts.identity.hash, body: facts.body, status: origin.getStatus().kind,
      clean: facts.clean, pending: facts.pending, composing: facts.composing,
      held: facts.held, draftPresent: facts.draftPresent
    };
  }, [structuralNavigationBlocked, revertRequestInFlight]);
  const showOrdinaryRefusal = useCallback((source: OrdinaryChapterSource, reason: ChapterNavigationRefusal) => {
    const message = ordinaryChapterRefusal(reason);
    if (source === "wide-rail" || source === "compact-rail" || source === "search") {
      setOrdinaryChapterNotice({ source, message });
    } else {
      onNotice(new Error(message));
    }
  }, [onNotice]);
  const refuseOrdinaryAttempt = useCallback((attempt: OrdinaryChapterAttempt, reason: ChapterNavigationRefusal) => {
    if (finishOrdinaryAttempt(attempt, false) && ordinaryNavigationLive.current.key === attempt.key) {
      showOrdinaryRefusal(attempt.source, reason);
    }
  }, [finishOrdinaryAttempt, showOrdinaryRefusal]);
  const closeCommittedChooser = useCallback((source: OrdinaryChapterSource) => {
    setOrdinaryChapterNotice(null);
    if (source === "compact-rail") setRailOpen(false);
    if (source === "search") setSearchOpen(false);
  }, []);
  const renderedSuggestionVisit = useRef(suggestionVisit);
  if (renderedSuggestionVisit.current !== suggestionVisit) {
    renderedSuggestionVisit.current = suggestionVisit;
    suggestionGeneration.current += 1;
    reviewApplyEpoch.current += 1;
    pendingSuggestionReceipt.current = null;
  }
  const pendingSuggestionIsCurrent = useCallback((pending: NonNullable<typeof pendingSuggestionReceipt.current>) =>
    pendingSuggestionReceipt.current === pending && pending.generation === suggestionGeneration.current &&
    pending.visit === renderedSuggestionVisit.current && pending.origin === editorRef.current, []);
  // A mounted-editor identity change retires the preview, its generation and the settlement ledger.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each listed identity is an intentional lifetime trigger
  useEffect(() => {
    reviewApplyEpoch.current += 1;
    settlementLedger.current.clear();
    suggestionGeneration.current += 1;
    pendingSuggestionReceipt.current = null;
    suggestionBusy.current = false;
    setSuggestionDialog(null);
    setSuggestionPhase("preview");
    setSuggestionMessage("");
  }, [libraryRoot, bookId, selected?.id, reloadKey, editorReloadKey]);
  useEffect(() => () => {
    suggestionGeneration.current += 1;
    pendingSuggestionReceipt.current = null;
  }, []);
  // One id per navigation lifetime. A return to the same chapter, or a reload, is a new visit.
  const historyVisitKey = JSON.stringify([libraryRoot, bookId, selected?.id ?? null, reloadKey]);
  const historyVisit = useRef({ key: historyVisitKey, viewId: newHistoryViewId() });
  if (historyVisit.current.key !== historyVisitKey) {
    historyVisit.current = { key: historyVisitKey, viewId: newHistoryViewId() };
    // The open dialog belonged to the visit that just ended.
    if (historyOpen) setHistoryOpen(false);
  }
  const historyViewId = historyVisit.current.viewId;
  const historyLive = useRef({ key: historyVisitKey, viewId: historyViewId });
  historyLive.current = { key: historyVisitKey, viewId: historyViewId };
  // Counts every saved, draft, and save-state transition of this visit, including a batched
  // intermediate. It starts again only when the visit itself changes, never for a status change.
  const historyRevision = useRef({ viewId: historyViewId, value: 0 });
  if (historyRevision.current.viewId !== historyViewId) historyRevision.current = { viewId: historyViewId, value: 0 };
  const noteHistoryTransition = useCallback(() => {
    historyRevision.current = { viewId: historyRevision.current.viewId, value: historyRevision.current.value + 1 };
  }, []);
  const historyClient: ChapterHistoryClient | null = window.studio.history ?? null;
  // One adapter for this client and visit. A new object on an ordinary re-render would replace
  // api.list, and the open dialog would list again and clear the record it is showing.
  const historyAdapter = useRef<{ client: ChapterHistoryClient; viewId: string; api: BoundChapterHistoryApi } | null>(null);
  if (!historyClient) historyAdapter.current = null;
  else if (historyAdapter.current?.client !== historyClient || historyAdapter.current.viewId !== historyViewId) {
    historyAdapter.current = {
      client: historyClient,
      viewId: historyViewId,
      api: createChapterHistoryApi(historyClient, {
        viewId: historyViewId,
        current: () => historyLive.current.viewId === historyViewId && historyLive.current.key === historyVisitKey
      })
    };
  }
  const historyApi = historyAdapter.current?.api ?? null;
  // Fresh handles for the history restore handoff, which the dialog calls from an async
  // continuation that may outlive its render's closure.
  const historyOpenLive = useRef(historyOpen);
  historyOpenLive.current = historyOpen;
  const restoredSelectedId = useRef(selectedId);
  restoredSelectedId.current = selectedId;
  const restoredDetail = useRef(detail);
  restoredDetail.current = detail;
  const committedVisit = useRef({ identity, chapterId: selected?.id ?? null, reloadKey });
  const approvedEvidenceSwitch = useRef<{ identity: string; reloadKey: number; selection: EditorSelection & { chapterId: string } } | null>(null);
  const readerApprovedSwitch = useRef<{ identity: string; reloadKey: number; selection: EditorSelection & { chapterId: string } } | null>(null);
  const isMac = window.studio.platform === "darwin";

  const openSettings = useCallback((next?: SettingsSection, agentOrigin?: AgentDialogReceipt) => {
    if (agentOrigin) {
      if (agentDialogReceipt.current !== agentOrigin || agentOrigin.destination !== "settings" || !agentOrigin.origin.isCurrent()) return;
    } else retireAgentDialog();
    // Direct and provider-origin openings keep their existing dialog focus owner.
    moreFocusEpoch.current++;
    moreDialogFocus.current = null;
    setSettingsMoreEpoch(undefined);
    setSettingsSection(next);
    setSettingsOpen(true);
  }, [retireAgentDialog]);

  const openRail = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    railLauncher.current = event.currentTarget;
    setRailOpen(true);
  }, []);

  const openModelPicker = useCallback((mode: "book" | "turn" = "book") => {
    retireAgentDialog();
    setModelMode(mode);
    setModelOpen(true);
  }, [retireAgentDialog]);

  const openAgentTurnModel = useCallback((origin: AgentTurnOptionsOrigin) => {
    if (!origin.isCurrent()) return;
    const receipt: AgentDialogReceipt = { epoch: ++agentDialogEpoch.current, destination: "model", origin };
    agentDialogReceipt.current = receipt;
    setAgentDialogTag({ epoch: receipt.epoch, destination: receipt.destination });
    setModelMode("turn");
    setModelOpen(true);
  }, []);

  const restoreAgentDialogFocus = (destination: AgentDialogReceipt["destination"], event: Event) => {
    if (event.defaultPrevented) return;
    const closing = event.currentTarget;
    const epoch = closing instanceof HTMLElement ? closing.getAttribute("data-agent-dialog-epoch") : null;
    if (epoch === null) return;
    // A retired model must never restore focus over its successor Settings window.
    event.preventDefault();
    const receipt = agentDialogReceipt.current;
    if (!receipt || receipt.destination !== destination || epoch !== String(receipt.epoch) ||
        receipt.epoch !== agentDialogEpoch.current) return;
    agentDialogReceipt.current = null;
    setAgentDialogTag(null);
    window.setTimeout(() => {
      if (agentDialogEpoch.current !== receipt.epoch || agentDialogReceipt.current !== null) return;
      receipt.origin.restore(closing);
    }, 0);
  };

  const openPreview = useCallback(() => {
    setPreviewStatus(undefined);
    setPreviewOpen(true);
  }, []);

  const closePreview = useCallback(() => {
    setPreviewOpen(false);
    setPreviewHandoff(null);
    handoffConfirmed.current = false;
  }, []);

  const previewCatalogueList = useMemo(() => previewCatalogues(catalogueCache), [catalogueCache]);
  const previewData = useMemo(
    () => ({
      profiles: WRITING_TASK_PROFILES,
      catalogues: previewCatalogueList,
      connections: catalogueCache.connections,
      build: (window.studio.platform === "web" ? "web" : "desktop") as "web" | "desktop"
    }),
    [previewCatalogueList, catalogueCache.connections]
  );

  const handleUseForNextMessage = useCallback(
    (candidate: { provider: ProviderId; modelId: string }) => {
      const entry = previewCatalogues(catalogueCache).find((item) => item.provider === candidate.provider);
      const model = entry ? findModel(entry.catalogue, candidate.modelId) : null;
      const usable = usableConnectionsFor(catalogueCache.connections, candidate.provider);
      if (!model || !canRunAgent(model) || usable.length === 0) {
        setPreviewStatus("This model is no longer a known capability match. Nothing has changed.");
        return;
      }
      handoffConfirmed.current = false;
      setPreviewStatus(undefined);
      setPreviewHandoff({
        provider: candidate.provider,
        modelId: candidate.modelId,
        connectionId: usable.length === 1 ? usable[0]?.id ?? null : null
      });
      openModelPicker("turn");
    },
    [catalogueCache, openModelPicker]
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: bookId is the trigger, not a closure value — the panel resets in place when the author switches books without a remount
  useEffect(() => {
    setTurnModel(null);
    setIssuesDismissed(false);
    // A book switch drops the model picker and any pending candidate handoff; nothing persists.
    setModelOpen(false);
    setPreviewHandoff(null);
    handoffConfirmed.current = false;
  }, [bookId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: book/library identity invalidates run-local work even if the view stays mounted
  useLayoutEffect(() => {
    // Terminate owned work on book/library change and unmount (including Strict Mode cleanup).
    retireEditorial();
    reviewGeneration.current++;
    reportLifetime.current++;
    runController.current?.abort();
    runController.current = null;
    setReviewOpen(false);
    setReviewView({ kind: "choice" });
    setEvidenceSelection(null);
    setPendingEvidenceSwitch(null);
    readerNavigationGeneration.current++;
    readerApprovedSwitch.current = null;
    setReaderCitationSelection(null);
    setPendingReaderCitationSwitch(null);
    readerNavigation.current?.finish("unavailable");
    readerNavigation.current = null;
    return () => {
      retireEditorial();
      reviewGeneration.current++;
      reportLifetime.current++;
      runController.current?.abort();
      runController.current = null;
    };
  }, [bookId, libraryRoot, retireEditorial]);

  const settleReaderNavigation = useCallback((result: ReaderNavigationResult, dirtyEdit = false) => {
    readerNavigationGeneration.current++;
    const pending = readerNavigation.current;
    readerNavigation.current = null;
    // A dirty edit retires a saved-review read as stale; the 039 reader path keeps its unavailable result.
    pending?.finish(dirtyEdit && pending.saved ? "stale" : result);
  }, []);

  const invalidateReview = useCallback((keepReportLifetime = false, preserveOrdinarySelection = false) => {
    // A competing author action retires a pending ordinary selection. Passively reopening
    // an existing saved report is only a read; it does not replace the selected editor.
    if (!preserveOrdinarySelection) retireOrdinaryAttempt();
    retireEditorial();
    reviewApplyEpoch.current += 1;
    reviewGeneration.current++;
    if (!keepReportLifetime) reportLifetime.current++;
    const hadRun = runController.current !== null;
    setReviewView((current) => {
      if (current.kind === "report" && (current.freshness.status === "checking" || current.editorialMetrics !== undefined)) {
        return withReviewDisplayFreshness(current, current.freshness.status === "checking"
          ? { status: "unavailable", reason: "read" } : current.freshness, { kind: "unavailable", reason: "read" });
      }
      return hadRun && current.kind === "running" ? { kind: "stopped" } : current;
    });
    runController.current?.abort();
    runController.current = null;
    approvedEvidenceSwitch.current = null;
    setEvidenceSelection(null);
    setPendingEvidenceSwitch(null);
    readerApprovedSwitch.current = null;
    setReaderCitationSelection(null);
    setPendingReaderCitationSwitch(null);
    settleReaderNavigation("unavailable");
  }, [settleReaderNavigation, retireOrdinaryAttempt, retireEditorial]);

  // A queued React update may wait after the read. Recheck the still-mounted origin in a layout
  // effect and schedule the switch from there: React commits layout-effect updates before paint,
  // so input cannot land in the origin between this check and its replacement.
  useLayoutEffect(() => {
    if (!pendingEvidenceSwitch) return;
    const { origin, visit, chapter, selection, unavailable } = pendingEvidenceSwitch;
    setPendingEvidenceSwitch(null);
    if (!selection.isCurrent()) return;
    if (editorRef.current !== origin || !origin.isEvidenceCurrent(visit) ||
        detailIdentity.current !== identity || !detail?.chapters.some((item) => item.id === chapter.id)) {
      unavailable();
      return;
    }
    retireOrdinaryAttempt();
    approvedEvidenceSwitch.current = { identity, reloadKey, selection };
    setDetail({ ...detail, chapters: detail.chapters.map((item) => item.id === chapter.id ? chapter : item) });
    setSelectedId(chapter.id);
    setEvidenceSelection(selection);
  }, [pendingEvidenceSwitch, detail, identity, reloadKey, retireOrdinaryAttempt]);

  // The reader-citation chapter switch follows the same layout-effect pattern as 034 evidence. It
  // never writes; the newly mounted editor applies the exact selection and reports its own result.
  useLayoutEffect(() => {
    if (!pendingReaderCitationSwitch) return;
    const { origin, visit, chapter, selection, settle } = pendingReaderCitationSwitch;
    setPendingReaderCitationSwitch(null);
    if (!selection.isCurrent()) { settle("unavailable"); return; }
    if (editorRef.current !== origin || !origin.isEvidenceCurrent(visit)) { settle("stale"); return; }
    if (detailIdentity.current !== identity || !detail?.chapters.some((item) => item.id === chapter.id)) {
      settle("unavailable");
      return;
    }
    retireOrdinaryAttempt();
    readerApprovedSwitch.current = { identity, reloadKey, selection };
    setEvidenceSelection(null);
    setDetail({ ...detail, chapters: detail.chapters.map((item) => item.id === chapter.id ? chapter : item) });
    setSelectedId(chapter.id);
    setReaderCitationSelection(selection);
  }, [pendingReaderCitationSwitch, detail, identity, reloadKey, retireOrdinaryAttempt]);

  // A chapter/reload action can itself await a save or read. Invalidate again when its visit
  // actually changes, even if a newer report read began while that earlier action was waiting.
  // The guarded evidence switch above is the sole transition that carries its own selection on.
  useLayoutEffect(() => {
    const previous = committedVisit.current;
    const chapterId = selected?.id ?? null;
    if (previous.identity === identity && previous.chapterId === chapterId && previous.reloadKey === reloadKey) return;
    committedVisit.current = { identity, chapterId, reloadKey };
    const approved = approvedEvidenceSwitch.current;
    const readerApproved = readerApprovedSwitch.current;
    approvedEvidenceSwitch.current = null;
    readerApprovedSwitch.current = null;
    if (approved && approved.identity === identity && approved.reloadKey === reloadKey &&
        approved.selection === evidenceSelection && approved.selection.chapterId === chapterId && approved.selection.isCurrent()) return;
    if (readerApproved && readerApproved.identity === identity && readerApproved.reloadKey === reloadKey &&
        readerApproved.selection === readerCitationSelection && readerApproved.selection.chapterId === chapterId &&
        readerApproved.selection.isCurrent()) {
      setEvidenceSelection(null);
      return;
    }
    invalidateReview();
  }, [identity, selected?.id, reloadKey, evidenceSelection, readerCitationSelection, invalidateReview]);

  useEffect(() => {
    // New keystrokes supersede a highlighted evidence span.
    if (status.kind === "dirty") {
      setEvidenceSelection(null);
      setReaderCitationSelection(null);
      settleReaderNavigation("unavailable", true);
    }
  }, [status, settleReaderNavigation]);

  const load = useCallback(
    async (preferId?: string, initial = false, guard: () => boolean = () => true): Promise<BookDetail | null> => {
      const generation = ++loadGeneration.current;
      const firstSelection = initial && detailIdentity.current !== identity;
      const current = () => generation === loadGeneration.current && guard();
      const emptyEpoch = emptyDiskEpoch.current, requestVisit = requestWorkspaceVisit.current, bridge = window.studio;
      emptyDisk.current = null;
      if (emptyParent.current) emptyParent.current.retired = true;
      try {
        const next = await mustCompatible(bridge.books.open(bookId));
        if (!current()) return null;
        // Only this actual successful disk read can replace the invalidated saved-empty fact.
        // A dismissed external-change notice is not a read or a fresh source receipt.
        if (requestVisit && requestVisit === requestWorkspaceVisit.current && emptyEpoch === emptyDiskEpoch.current &&
            bridge === window.studio && renderedIdentity.current === identity && next.book.id === bookId &&
            next.chapters.length === 0 && next.chapterReadIssues.length === 0) {
          emptyDisk.current = { epoch: emptyEpoch, requestVisit, bridge, identity, detail: next };
        }
        detailIdentity.current = identity;
        setDetail(next);
        const copies = await must(window.studio.conflicts.list(bookId));
        if (!current()) return null;
        setConflicts(copies);
        // Opening a workspace with a background conversation/drift request has no old editor
        // to flush. Select its exact requested saved chapter from this initial authoritative read.
        const request = firstSelection && !editorRef.current ? chapterRequestLive.current : null;
        if (request && request.bookId === bookId && !request.revert && request.chapterId &&
            handledRequest.current !== request) {
          const targets = next.book.id === bookId ? next.chapters.filter((chapter) => chapter.id === request.chapterId) : [];
          const target = targets.length === 1 ? targets[0] : undefined;
          handledRequest.current = request;
          if (target && sameChapterReceipt(target, target)) {
            setSelectedId(target.id);
            chapterHandledLive.current?.(request);
            return next;
          }
          onNotice(new Error("The requested saved chapter could not be confirmed. The book opened without that selection."));
          chapterHandledLive.current?.(request);
        }
        setSelectedId((selected) => {
          const wanted = preferId ?? selected;
          return next.chapters.some((chapter) => chapter.id === wanted) ? (wanted ?? null) : (next.chapters[0]?.id ?? null);
        });
        return next;
      } catch (error) {
        if (!current()) return null;
        // A newer-schema refusal opens the recovery journey instead of a toast: the
        // library stays open, the book stays unread, and nothing is written.
        if (error instanceof SchemaRefusalError) {
          onSchemaRefusal({ detectedSchema: error.detectedSchema });
          return null;
        }
        onNotice(error);
        return null;
      }
    },
    [bookId, identity, onNotice, onSchemaRefusal]
  );

  useEffect(() => {
    void load(undefined, true);
    return () => { loadGeneration.current++; };
  }, [load]);

  /** List the conflict copies again after the editor or an agent tool kept one, so the banner counts what is on disk. */
  const refreshConflicts = useCallback(async () => {
    try {
      setConflicts(await must(window.studio.conflicts.list(bookId)));
    } catch (error) {
      onNotice(error);
    }
  }, [bookId, onNotice]);

  useEffect(() => {
    if (status.kind === "conflict") void refreshConflicts();
  }, [status, refreshConflicts]);

  // Words a close or quit could not save to this book are offered as soon as it opens.
  const loadRecovered = useCallback(async () => {
    try {
      setRecovered(await must(window.studio.recovery.list(bookId)));
    } catch (error) {
      onNotice(error);
    }
  }, [bookId, onNotice]);

  useEffect(() => {
    void loadRecovered();
  }, [loadRecovered]);

  useEffect(() => {
    // The main process reports only another writer's changes: it recognises the studio's own saves,
    // Story Bible, image and agent writes by their bytes, so every change that arrives is announced,
    // however soon it follows a local save.
    return window.studio.library.onChange((change) => {
      emptyDiskEpoch.current = Object.freeze({});
      emptyDisk.current = null;
      if (emptyParent.current) emptyParent.current.retired = true;
      setExternalChange(change);
    });
  }, []);

  const readIssues = detail?.chapterReadIssues ?? [];
  const ordinal = selected ? detail!.chapters.filter((chapter) => chapter.order <= selected.order).length : 0;

  const loadIllustration = useCallback(
    async (chapterId: string | null) => {
      if (!chapterId) {
        setIllustration(null);
        setIllustrationData(null);
        return;
      }
      try {
        const listed = await must(window.studio.images.list(bookId));
        const attached = listed.manifest.images.find((image) => image.chapterId === chapterId) ?? null;
        if (!attached) {
          setIllustration(null);
          setIllustrationData(null);
          return;
        }
        const stored = await must(window.studio.images.read(bookId, attached.id));
        setIllustration(attached);
        setIllustrationData(stored?.dataUrl ?? null);
      } catch {
        setIllustration(null);
        setIllustrationData(null);
      }
    },
    [bookId]
  );

  useEffect(() => {
    void loadIllustration(selectedId);
  }, [selectedId, loadIllustration]);

  // No ordinary route switches until the mounted editor has actually settled and the selected
  // owner's saved body/version/hash have been independently observed. A read is not a write.
  const select = useCallback(async (chapterId: string, source: OrdinaryChapterSource): Promise<boolean> => {
    const live = ordinaryNavigationLive.current;
    if ((source === "compact-rail" && !live.railOpen) || (source === "search" && !live.searchOpen)) return false;
    if (!structuralNavigationAllowed()) return false;
    if (revertRequestInFlight() || chapterSelectionAttempt.current) {
      showOrdinaryRefusal(source, "busy");
      return false;
    }
    const origin = editorRef.current;
    const snapshot = origin ? readOrdinaryOrigin(origin, live.key) : null;
    if (!origin || !snapshot || !live.detail || live.detail.book.id !== live.bookId) {
      showOrdinaryRefusal(source, "origin-unavailable");
      return false;
    }
    const chapterIds = live.detail.chapters.map((chapter) => chapter.id);
    const target = live.detail.chapters.find((chapter) => chapter.id === chapterId);
    const visit = chapterSelectionGate.enter(snapshot.scope, origin);
    if (!visit) {
      showOrdinaryRefusal(source, "origin-unavailable");
      return false;
    }
    const started = chapterSelectionGate.begin(visit, chapterId, snapshot, chapterIds);
    if (started.state === "already-current") {
      chapterSelectionGate.leave(visit);
      closeCommittedChooser(source);
      return true;
    }
    if (started.state !== "flush" || !target) {
      chapterSelectionGate.leave(visit);
      showOrdinaryRefusal(source, started.state === "flush" ? "target-unavailable" : started.state);
      return false;
    }
    const request = source === "request" ? chapterRequestLive.current ?? null : null;
    if (source === "request" && (!request || request.bookId !== live.bookId || request.chapterId !== chapterId)) {
      chapterSelectionGate.leave(visit);
      return false;
    }
    invalidateReview();
    let resolve!: OrdinaryChapterAttempt["resolve"];
    const settled = new Promise<boolean>((finish) => { resolve = finish; });
    const attempt: OrdinaryChapterAttempt = { ticket: started.ticket, origin, key: live.key, source, target, request, resolve };
    chapterSelectionAttempt.current = attempt;
    setOrdinaryChapterNotice(null);
    void (async () => {
      try {
        const outcome = await origin.flush();
        if (chapterSelectionAttempt.current !== attempt) return;
        if (attempt.request && chapterRequestLive.current !== attempt.request) {
          retireOrdinaryAttempt("request");
          return;
        }
        const afterFlush = chapterSelectionGate.afterFlush(attempt.ticket, outcome, readOrdinaryOrigin(origin, attempt.key));
        if (afterFlush.state !== "read") {
          refuseOrdinaryAttempt(attempt, afterFlush.state === "ready" ? "stale" : afterFlush.state);
          return;
        }
        const result = await window.studio.books.open(visit.bookId);
        if (chapterSelectionAttempt.current !== attempt) return;
        if (attempt.request && chapterRequestLive.current !== attempt.request) {
          retireOrdinaryAttempt("request");
          return;
        }
        const saved = result.ok && result.data.book.id === visit.bookId ? result.data.chapters : [];
        const origins = saved.filter((chapter) => chapter.id === visit.chapterId);
        const targets = saved.filter((chapter) => chapter.id === chapterId);
        const checked = origins.length === 1 ? origins[0] : undefined;
        const checkedTarget = targets.length === 1 ? targets[0] : undefined;
        if (!checked || !checkedTarget || !sameChapterReceipt(attempt.target, checkedTarget)) {
          refuseOrdinaryAttempt(attempt, "readback-mismatch");
          return;
        }
        const afterRead = chapterSelectionGate.afterReadback(attempt.ticket, {
          libraryId: visit.libraryId, bookId: visit.bookId, chapterId: checked.id,
          version: checked.version, hash: checked.hash, body: checked.content
        }, readOrdinaryOrigin(origin, attempt.key));
        if (afterRead.state !== "ready") {
          refuseOrdinaryAttempt(attempt, afterRead.state === "read" ? "stale" : afterRead.state);
          return;
        }
        setPendingOrdinarySwitch(attempt);
      } catch {
        refuseOrdinaryAttempt(attempt, "save-not-confirmed");
      }
    })();
    return settled;
  }, [chapterSelectionGate, readOrdinaryOrigin, showOrdinaryRefusal, refuseOrdinaryAttempt,
    closeCommittedChooser, invalidateReview, retireOrdinaryAttempt, structuralNavigationAllowed, revertRequestInFlight]);

  // As with citation navigation, check immediately before replacing the mounted editor. React
  // commits layout-effect updates before paint; no input event can land between check and switch.
  useLayoutEffect(() => {
    if (!pendingOrdinarySwitch) return;
    setPendingOrdinarySwitch(null);
    const attempt = pendingOrdinarySwitch;
    if (chapterSelectionAttempt.current !== attempt) return;
    const live = ordinaryNavigationLive.current;
    if ((attempt.source === "compact-rail" && !live.railOpen) || (attempt.source === "search" && !live.searchOpen) ||
        (attempt.request && chapterRequestLive.current !== attempt.request)) {
      retireOrdinaryAttempt(attempt.source);
      return;
    }
    if (!structuralNavigationAllowed()) {
      retireOrdinaryAttempt(attempt.source);
      return;
    }
    if (revertRequestInFlight()) {
      refuseOrdinaryAttempt(attempt, "busy");
      return;
    }
    const chapters = live.detail?.chapters ?? [];
    const target = chapters.find((chapter) => chapter.id === attempt.ticket.target);
    if (!target || !sameChapterReceipt(attempt.target, target)) {
      refuseOrdinaryAttempt(attempt, "target-unavailable");
      return;
    }
    const committed = chapterSelectionGate.commit(attempt.ticket,
      readOrdinaryOrigin(attempt.origin, attempt.key), chapters.map((chapter) => chapter.id));
    if (committed.state !== "commit") {
      refuseOrdinaryAttempt(attempt, committed.state);
      return;
    }
    finishOrdinaryAttempt(attempt, true);
    invalidateReview();
    setSelectedId(committed.target);
    closeCommittedChooser(attempt.source);
  }, [pendingOrdinarySwitch, chapterSelectionGate, readOrdinaryOrigin, refuseOrdinaryAttempt,
    retireOrdinaryAttempt, finishOrdinaryAttempt, invalidateReview, closeCommittedChooser,
    structuralNavigationAllowed, revertRequestInFlight]);

  /** The next chapter, for the agent's "next chapter" action. */
  const nextChapter = useCallback(() => {
    const live = ordinaryNavigationLive.current;
    const chapters = live.detail?.chapters ?? [];
    if (chapters.length === 0) return;
    const index = chapters.findIndex((chapter) => chapter.id === live.selectedId);
    const next = chapters[(index + 1) % chapters.length];
    if (next) void select(next.id, "ambient");
  }, [select]);

  // A request after mounting uses the same checked ordinary route. Fresh initial load handles
  // its exact target before mounting an editor. A request racing an editor remount waits for it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: detail, selectedId and ready/structural epochs intentionally retry a pending request once its owner is ready.
  useEffect(() => {
    if (!chapterRequest || chapterRequest.bookId !== bookId || handledRequest.current === chapterRequest) return;
    // Leave the exact latest request unhandled while the structural owner or existing explicit
    // revert holds the editor. Never clear or switch a retained, unconfirmed manuscript.
    if (structuralAttempt.current || revertRequestInFlight()) return;
    if (!structuralNavigationAllowed()) {
      handledRequest.current = chapterRequest;
      chapterHandledLive.current?.(chapterRequest);
      return;
    }
    const { chapterId, revert } = chapterRequest;
    if (!revert && chapterId) {
      if (!detail || detailIdentity.current !== identity) return;
      if (detail.book.id !== bookId || detail.chapters.filter((chapter) => chapter.id === chapterId).length !== 1) {
        handledRequest.current = chapterRequest;
        showOrdinaryRefusal("request", "target-unavailable");
        chapterHandledLive.current?.(chapterRequest);
        return;
      }
      if (!selectedId || !editorRef.current?.getReviewSnapshot()) return;
    }
    const request = chapterRequest;
    const visit = requestWorkspaceVisit.current;
    if (!visit) return;
    const current = () => requestWorkspaceVisit.current === visit &&
      chapterRequestLive.current === request && renderedIdentity.current === identity;
    const revertOwner = revert && chapterId ? { visit, request } : null;
    if (revertOwner) chapterRevertAttempt.current = revertOwner;
    invalidateReview();
    handledRequest.current = request;
    void (async () => {
      try {
        if (revertOwner && chapterId) {
          const stillReverting = () => current() && chapterRevertAttempt.current === revertOwner && !structuralNavigationBlocked();
          await must(window.studio.drafts.clear(bookId, chapterId));
          if (!stillReverting()) return;
          clearEditorHistory(chapterId);
          const loaded = await load(chapterId, false, stillReverting);
          if (stillReverting() && loaded) setReloadKey((key) => key + 1);
        } else if (chapterId) {
          await select(chapterId, "request");
        }
      } catch (error) {
        if (current()) onNotice(error);
      } finally {
        if (revertOwner && chapterRevertAttempt.current === revertOwner) {
          chapterRevertAttempt.current = null;
          if (requestWorkspaceVisit.current !== null) setStructuralRequestEpoch((epoch) => epoch + 1);
        }
        if (current()) chapterHandledLive.current?.(request);
      }
    })();
  }, [chapterRequest, bookId, detail, selectedId, ordinaryEditorReadyEpoch, structuralRequestEpoch, identity, load, onNotice,
    invalidateReview, select, showOrdinaryRefusal, structuralNavigationAllowed, structuralNavigationBlocked, revertRequestInFlight]);

  // A window reopened after a background turn opens the agent on that turn's conversation. Runs once
  // per request; once the author closes the panel, opening it again shows the newest conversation.
  useEffect(() => {
    if (!conversationRequest || conversationRequest.bookId !== bookId) return;
    if (handledConversation.current === conversationRequest.nonce) return;
    handledConversation.current = conversationRequest.nonce;
    setChatThreadId(conversationRequest.threadId);
    setChatOpen(true);
    onConversationRequestHandled?.();
  }, [conversationRequest, bookId, onConversationRequestHandled]);

  useEffect(() => {
    if (chatWasOpen.current && !chatOpen) setChatThreadId(null);
    chatWasOpen.current = chatOpen;
  }, [chatOpen]);

  // A structural action may save the current draft, but must not mutate the chapter list unless
  // the exact mounted owner and the authoritative saved source agree at admission.
  const checkedStructuralOrigin = useCallback((attempt: StructuralChapterAttempt, held: boolean) => {
    const origin = attempt.origin;
    if (!origin || !structuralOwnerCurrent(attempt) || origin.getStatus().kind !== "saved") return null;
    const facts = origin.getReviewSnapshot();
    return facts && facts.identity.bookId === attempt.bookId && facts.identity.chapterId === attempt.selectedId &&
      facts.clean && !facts.pending && !facts.composing && facts.held === held && !facts.draftPresent ? facts : null;
  }, [structuralOwnerCurrent]);
  const runStructural = useCallback(async (
    targetId: string | null,
    write: (attempt: StructuralChapterAttempt) => Promise<void | (() => Promise<void>)>,
    confirmationCurrent: () => boolean = () => true
  ): Promise<void> => {
    const live = structuralLive.current;
    if (live.busy || structuralAttempt.current) return;
    if (!structuralNavigationAllowed()) return;
    if (revertRequestInFlight()) {
      onNotice(new Error("Wait for the current chapter restore before changing the chapter list."));
      return;
    }
    const origin = editorRef.current;
    const detail = live.detail;
    const start = origin?.getReviewSnapshot();
    if (live.deletedDraftVisit || !detail || detailIdentity.current !== live.identity ||
        detail.book.id !== live.bookId || (targetId !== null && !detail.chapters.some((item) => item.id === targetId)) ||
        (origin ? !start || start.identity.bookId !== live.bookId || start.identity.chapterId !== live.selectedId ||
          start.composing || start.held : targetId !== null || live.selectedId !== null || detail.chapters.length !== 0)) {
      onNotice(new Error(STRUCTURAL_SAVE_REFUSAL));
      return;
    }
    const attempt: StructuralChapterAttempt = { key: live.key, epoch: live.epoch, identity: live.identity, bookId: live.bookId,
      selectedId: live.selectedId, origin, editGeneration: origin?.getTextEditGeneration() ?? null, detail };
    structuralAttempt.current = attempt;
    invalidateReview();
    setBusy(true);
    const current = () => structuralOwnerCurrent(attempt) && confirmationCurrent();
    const unchangedEdit = () => !origin || origin.getTextEditGeneration() === attempt.editGeneration;
    try {
      if (origin && (await origin.flush()).kind !== "saved") throw new Error(STRUCTURAL_SAVE_REFUSAL);
      if (!current() || !unchangedEdit()) throw new Error(STRUCTURAL_SAVE_REFUSAL);
      const admit = async () => {
        const facts = origin ? checkedStructuralOrigin(attempt, true) : null;
        if (!current() || !unchangedEdit() || (origin && !facts)) throw new Error(STRUCTURAL_SAVE_REFUSAL);
        const checked = await mustCompatible(window.studio.books.open(attempt.bookId));
        const after = origin ? checkedStructuralOrigin(attempt, true) : null;
        if (!current() || !unchangedEdit() || checked.book.id !== attempt.bookId || checked.chapterReadIssues.length > 0 ||
            checked.chapters.length !== detail.chapters.length || (origin && (!facts || !after ||
            after.viewGeneration !== facts.viewGeneration || after.sourceEpoch !== facts.sourceEpoch || after.revision !== facts.revision))) {
          throw new Error(STRUCTURAL_SAVE_REFUSAL);
        }
        for (let index = 0; index < detail.chapters.length; index++) {
          const shown = detail.chapters[index];
          const saved = checked.chapters[index];
          if (!shown || !saved || shown.id !== saved.id || shown.order !== saved.order || shown.path !== saved.path ||
              shown.title !== saved.title || (shown.id === attempt.selectedId ?
                !after || saved.version !== after.identity.version || saved.hash !== after.identity.hash || saved.content !== after.body :
                !structuralChapterReceipt(shown, saved))) throw new Error(STRUCTURAL_SAVE_REFUSAL);
        }
        // This is the last check before invoking the mutation. A dismissed confirmation cannot
        // authorize a late delete. The leaf hold does not prevent later native typing.
        return write(attempt);
      };
      const finish = await (origin ? origin.hold(admit) : admit());
      if (finish && structuralOwnerCurrent(attempt)) await finish();
    } catch (error) {
      if (structuralOwnerCurrent(attempt) && confirmationCurrent()) onNotice(error);
    } finally {
      if (structuralAttempt.current === attempt) {
        structuralAttempt.current = null;
        setBusy(false);
        setStructuralRequestEpoch((epoch) => epoch + 1);
      }
    }
  }, [checkedStructuralOrigin, invalidateReview, onNotice, structuralOwnerCurrent, structuralNavigationAllowed, revertRequestInFlight]);

  // Add and a move to another chapter may have been issued before new typing. Do not replace
  // that editor until its latest draft is checked again after the held operation has settled.
  const switchAfterStructural = useCallback(async (attempt: StructuralChapterAttempt, target: Chapter): Promise<void> => {
    const origin = attempt.origin;
    const refuse = () => {
      if (structuralOwnerCurrent(attempt)) onNotice(new Error("The chapter change completed, but the current draft is still open. Save or resolve it before switching."));
    };
    try {
      if (target.id === attempt.selectedId) return;
      if (origin && (await origin.flush()).kind !== "saved") { refuse(); return; }
      if (!structuralOwnerCurrent(attempt)) return;
      const edit = origin?.getTextEditGeneration() ?? null;
      const facts = origin ? checkedStructuralOrigin(attempt, false) : null;
      if (origin && !facts) { refuse(); return; }
      const checked = await mustCompatible(window.studio.books.open(attempt.bookId));
      const savedTarget = checked.chapters.filter((chapter) => chapter.id === target.id);
      const source = checked.chapters.filter((chapter) => chapter.id === attempt.selectedId);
      const stillChecked = () => {
        if (!structuralOwnerCurrent(attempt) || checked.book.id !== attempt.bookId || checked.chapterReadIssues.length > 0 ||
            savedTarget.length !== 1 || !savedTarget[0] || !structuralChapterReceipt(target, savedTarget[0])) return false;
        if (!origin) return true;
        const now = checkedStructuralOrigin(attempt, false);
        const saved = source.length === 1 ? source[0] : undefined;
        return !!facts && !!now && !!saved && origin.getTextEditGeneration() === edit &&
          now.viewGeneration === facts.viewGeneration && now.sourceEpoch === facts.sourceEpoch && now.revision === facts.revision &&
          saved.version === now.identity.version && saved.hash === now.identity.hash && saved.content === now.body;
      };
      await commitStructural(attempt, () => {
        if (!stillChecked()) { refuse(); return; }
        setSelectedId(target.id);
        setEvidenceSelection(null);
        setStatus(EMPTY_STATUS);
      });
    } catch {
      if (structuralOwnerCurrent(attempt)) refuse();
    }
  }, [checkedStructuralOrigin, commitStructural, onNotice, structuralOwnerCurrent]);

  const addChapter = (): Promise<void> => runStructural(null, async (attempt) => {
    const chapter = await must(window.studio.chapters.create(attempt.bookId, {}));
    if (!structuralOwnerCurrent(attempt)) return;
    setDetail((current) =>
      current ? { ...current, chapters: [...current.chapters, chapter].sort((a, b) => a.order - b.order) } : current
    );
    return () => switchAfterStructural(attempt, chapter);
  });

  /**
   * A move from the rail, the keyboard or a drag. It rewrites `order` in every chapter file it shifts,
   * the open one's included, without touching their words (QA D5). The newest words save first, and
   * the editor's saves wait while the move runs; the open chapter's new file then becomes the editor's
   * base, so the author's next words save normally and the caret, focus and undo stay. This is the
   * turn reload's rule below for a file whose front matter alone changed: no remount is needed.
   */
  const runMove = useCallback(
    async (chapter: Chapter, write: (bookId: string) => Promise<ReorderChapterResult>): Promise<void> => {
      await runStructural(chapter.id, async (attempt) => {
        const editor = attempt.origin;
        const result = await write(attempt.bookId);
        if (!structuralOwnerCurrent(attempt)) return;
        const message = result.status === "conflict"
          ? `The chapter order changed outside the studio. ${result.conflict.savedAs ? `Your version is in ${result.conflict.savedAs}.` : "Reopen the book and try again."}`
          : "The chapter move was acknowledged.";
        // Neither a saved order reply nor a refusal grants authority to replace the mounted
        // manuscript. A move's chapter projection can omit an unreadable or disappeared file.
        let checked: BookDetail | null = null;
        let copies: ChapterConflict[] | null = null;
        try {
          checked = await mustCompatible(window.studio.books.open(attempt.bookId));
          if (!structuralOwnerCurrent(attempt)) return;
          copies = await must(window.studio.conflicts.list(attempt.bookId));
        } catch {
          // A failed book read cannot establish the chapter identity. A failed list read
          // leaves the prior conflict summary alone, without granting a selection.
        }
        const exactSource = checked?.chapters.filter((item) => item.id === attempt.selectedId) ?? [];
        if (!structuralOwnerCurrent(attempt)) return;
        if (!checked || checked.book.id !== attempt.bookId || checked.chapterReadIssues.length > 0 ||
            exactSource.length !== 1 || !editor?.rebase(checked.chapters)) {
          retainStructuralDraft({ key: attempt.key, epoch: attempt.epoch, outcome: "source-unconfirmed" });
          const draft = editor?.getReviewSnapshot();
          if (draft && draft.identity.bookId === attempt.bookId && draft.identity.chapterId === attempt.selectedId) {
            void window.studio.drafts.set({ bookId: attempt.bookId, chapterId: draft.identity.chapterId,
              content: draft.body, baseVersion: draft.identity.version, baseHash: draft.identity.hash }).catch(() => {});
          }
          onNotice(new Error(message + " The open chapter could not be confirmed. Copy your draft before leaving; no saved copy is confirmed."));
          return;
        }
        // Rebase while the leaf is held, then update only this still-mounted workspace. No
        // general load, fallback, editor reload, or history reset is allowed here.
        setDetail(checked);
        if (copies) setConflicts(copies);
        if (result.status === "conflict") {
          onNotice(new Error(copies ? message : message + " The saved conflict list could not be refreshed."));
          return;
        }
        const targets = result.chapters.filter((item) => item.id === chapter.id);
        const confirmedTargets = checked.chapters.filter((item) => item.id === chapter.id);
        const target = targets[0];
        const confirmedTarget = confirmedTargets[0];
        if (targets.length !== 1 || confirmedTargets.length !== 1 || !target || !confirmedTarget ||
            !structuralChapterReceipt(target, confirmedTarget)) {
          onNotice(new Error(message + " The destination chapter could not be confirmed. The current editor remains open."));
          return;
        }
        if (!copies) onNotice(new Error(message + " The saved conflict list could not be refreshed."));
        return () => switchAfterStructural(attempt, target);
      });
    },
    [onNotice, runStructural, structuralOwnerCurrent, switchAfterStructural, retainStructuralDraft]
  );

  const moveChapter = useCallback(
    (chapter: Chapter, direction: "up" | "down") =>
      runMove(chapter, (ownerBookId) => must(window.studio.chapters.reorder(ownerBookId, chapter.id, direction))),
    [runMove]
  );

  const moveChapterTo = (chapter: Chapter, targetIndex: number): Promise<void> =>
    runMove(chapter, (ownerBookId) => must(window.studio.chapters.move(ownerBookId, chapter.id, targetIndex)));

  /**
   * Show the chapter as it is on disk: Refresh on the outside-change banner, and "Load the version on
   * disk" on the conflict banner. The flush comes first, so words typed since a conflict get their own
   * copy and the copies are listed after every write; words a copy already holds are not saved again.
   */
  const refreshFromDisk = async (): Promise<void> => {
    invalidateReview();
    try {
      await editorRef.current?.flush();
      setExternalChange(null);
      // The disk version is the new baseline; undo must not jump back across an external edit.
      if (selectedId) clearEditorHistory(selectedId);
      await load(selectedId ?? undefined);
      // Remount after the new detail is in state; remounting first would seed the editor with the
      // old chapter and leave it there when the hash arrives.
      setReloadKey((key) => key + 1);
    } catch (error) {
      onNotice(error);
    }
  };

  /**
   * Put kept words back through the checked save. The editor saves its own text first, so kept words
   * for the open chapter land as a conflict copy rather than replacing what the author typed since;
   * then the workspace reloads what is on disk, as refreshFromDisk does. A failed restore keeps them.
   */
  const restoreRecovered = async (entry: RecoveredDraft): Promise<void> => {
    if (recovering) return;
    invalidateReview();
    setRecovering(true);
    const title = detail?.chapters.find((chapter) => chapter.id === entry.chapterId)?.title.trim() || "the chapter";
    try {
      await editorRef.current?.flush();
      const result = await must(window.studio.recovery.restore(entry.id));
      clearEditorHistory(entry.chapterId);
      await load(result.status === "saved" ? entry.chapterId : (selectedId ?? undefined));
      setReloadKey((key) => key + 1);
      onNotice(
        result.status === "saved"
          ? `Your words are back in “${title}”.`
          : `“${title}” changed after you typed these words, so they were kept as a separate copy instead of replacing it.`
      );
    } catch (error) {
      onNotice(
        `Your words are still kept, because they could not be restored. ${plainSaveReason(error instanceof Error ? error.message : String(error))}`
      );
    } finally {
      await loadRecovered();
      setRecovering(false);
    }
  };

  /** Let kept words go, once the author has confirmed it in the panel. */
  const discardRecovered = async (entry: RecoveredDraft): Promise<void> => {
    if (recovering) return;
    setRecovering(true);
    try {
      await must(window.studio.recovery.discard(entry.id));
    } catch (error) {
      onNotice(error);
    } finally {
      await loadRecovered();
      setRecovering(false);
    }
  };

  /**
   * After an agent turn or its undo, from the chat or the ambient strip. The turn may have rewritten
   * the open chapter, and the library watcher stays quiet for the studio's own writes, so the
   * workspace reloads itself, with the editor's saves held. A file whose words and title are still the
   * editor's, such as one a move renumbered, becomes its base; then the author's unsaved words are
   * kept, saved against it. The editor remounts only when the file's words or title changed, and only
   * once the new text is in state, as refreshFromDisk does: remounting first would seed it with the old
   * chapter and its old hash. A turn that changed no words keeps the caret and the undo history.
   */
  const reloadAfterAgent = useCallback(async () => {
    invalidateReview();
    const editor = editorRef.current;
    const reload = async (): Promise<Chapter | null> => {
      const next = await load(selectedId ?? undefined);
      const open = next?.chapters.find((chapter) => chapter.id === selectedId);
      return open && !editor?.rebase(next?.chapters ?? []) ? open : null;
    };
    const changed = await (editor ? editor.hold(reload) : reload());
    await editor?.flush();
    if (!changed) return;
    clearEditorHistory(changed.id);
    setReloadKey((key) => key + 1);
  }, [load, selectedId, invalidateReview]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!selected || busy) return;
      if (!(event.metaKey || event.ctrlKey) || !event.altKey) return;
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      // The compact chapter drawer is not a blocking dialog for the rail's own advertised shortcut;
      // a confirmation or any other dialog on top is.
      if (document.querySelector('[role="dialog"]:not([data-compact-rail="true"])')) return;
      event.preventDefault();
      void moveChapter(selected, event.key === "ArrowUp" ? "up" : "down");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected, busy, moveChapter]);

  // The compact chapter drawer closes if the viewport crosses back to the wide rail, so a hidden
  // copy can never keep the dialog role or the trap.
  useEffect(() => {
    if (!railOpen) return;
    const media = window.matchMedia?.("(min-width: 700px)");
    if (!media) return;
    const leaveCompact = (): void => {
      if (media.matches && !isShortLandscapeActive()) closeChapterRail();
    };
    media.addEventListener?.("change", leaveCompact);
    const landscape = window.matchMedia?.(SHORT_LANDSCAPE_WORKSPACE);
    landscape?.addEventListener?.("change", leaveCompact);
    // Requalify on committed route transitions, but skip a stale render's immediate check.
    if (shortLandscape === shortLandscapeCurrent.current) leaveCompact();
    return () => {
      media.removeEventListener?.("change", leaveCompact);
      landscape?.removeEventListener?.("change", leaveCompact);
    };
  }, [railOpen, closeChapterRail, shortLandscape, isShortLandscapeActive]);

  // The compact chapter drawer is a modal surface: focus enters it, native Tab and Shift+Tab wrap
  // inside it, and every close path returns focus to the launcher that opened it.
  useLayoutEffect(() => {
    if (!railOpen) return;
    const overlay = railOverlay.current;
    if (!overlay) return;
    const launcher = railLauncher.current;
    overlay.querySelector<HTMLElement>('[data-testid="chapter-rail"] button[aria-label="Close chapters"]')?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      // A confirmation or other dialog on top owns the keyboard until it closes: its events do not
      // target this overlay, and it may already have handled Escape and dropped focus to the body.
      if (event.defaultPrevented) return;
      if (!isRendered(overlay)) return;
      const active = document.activeElement;
      const bodyHasFocus = active === null || active === document.body;
      const targetInside = event.target instanceof Node && overlay.contains(event.target);
      if (!targetInside && !bodyHasFocus) return;
      if (!targetInside && document.querySelector('[role="dialog"]:not([data-compact-rail="true"])')) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeChapterRail();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = focusableControls(overlay);
      if (controls.length === 0) {
        event.preventDefault();
        return;
      }
      const index = active instanceof HTMLElement ? controls.indexOf(active) : -1;
      if (event.shiftKey) {
        if (index <= 0) {
          event.preventDefault();
          controls[controls.length - 1]?.focus();
        }
      } else if (index === -1 || index === controls.length - 1) {
        event.preventDefault();
        controls[0]?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      // Crossing to the wide rail hides the launcher; focusing a hidden control would be a no-op
      // that strands the caret, so restore focus only while the launcher is still painted.
      const restoreLauncher = (): void => {
        if (railOverlay.current) return;
        if (launcher?.isConnected && isRendered(launcher)) { launcher.focus(); return; }
        // The compact rail can survive rotation between portrait and short landscape.
        // Only map its original compact launcher when that physical control disappeared.
        if (!launcher || document.activeElement !== document.body ||
            document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        const workspace = workspaceHeader.current?.closest('[data-testid="workspace-view"]');
        const target = isShortLandscapeActive() ? landscapeMenuLauncher.current :
          (window.matchMedia?.("(min-width: 700px)").matches ? null : workspace?.querySelector<HTMLElement>('[data-testid="mobile-chapters"]'));
        if (target?.isConnected && isRendered(target)) target.focus({ preventScroll: true });
      };
      restoreLauncher();
      // React restores the commit-time focus target after this cleanup. When that target was the
      // page body (a pointer press on non-focusable drawer chrome), it would override the restore.
      queueMicrotask(restoreLauncher);
    };
  }, [railOpen, closeChapterRail, isShortLandscapeActive]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each book view invalidates its prior export UI, including A → B → A
  useEffect(() => {
    exportGeneration.current++;
    exportPending.current = false;
    exportAttemptId.current = null;
    setExporting(false);
    setExportingTarget(null);
    setExportAttemptActive(false);
    setExportCancelling(false);
    setExportStatus(null);
    setExportNote(null);
    window.clearTimeout(exportNoteTimer.current);
    return () => {
      exportGeneration.current++;
      window.clearTimeout(exportNoteTimer.current);
    };
  }, [bookId]);

  const exportProgress = exporting && exportingTarget
    ? (exportCancelling ? "Cancelling…" : `Exporting ${exportingTarget}…`)
    : null;
  const activeExportNote = exportNote?.bookId === bookId ? exportNote : null;
  const visibleExportStatus = !activeExportNote && detail?.book.id === bookId ? exportStatus ?? exportProgress : null;
  const announcedExportStatus = exportAnnouncement === visibleExportStatus ? exportAnnouncement : null;
  const announcedCompletion = exportAnnouncement === activeExportNote?.announcement ? exportAnnouncement : null;
  const exportStatusTestId = exportStatus ? "workspace-export-note" : "workspace-export-progress";
  useEffect(() => {
    setExportAnnouncement(null);
    const announcement = activeExportNote?.announcement ?? visibleExportStatus;
    if (!announcement) return;
    const generation = exportGeneration.current;
    // Let the controls and focus settle before updating the persistent live text.
    const timer = window.setTimeout(() => {
      if (exportGeneration.current === generation && shownBookId.current === bookId) {
        setExportAnnouncement(announcement);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [activeExportNote, bookId, visibleExportStatus]);

  const retainWorkspaceFocus = (control: HTMLButtonElement | null): void => {
    const header = workspaceHeader.current;
    if (!header || !control || document.activeElement !== control) return;
    header.focus({ preventScroll: true });
    header.scrollIntoView({ block: "start", inline: "start", behavior: "instant" });
  };

  const currentMoreLauncher = (): HTMLElement | null => {
    const desktop = bookToolsLauncher.current;
    const compact = workspaceHeader.current?.closest('[data-testid="workspace-view"]')?.querySelector<HTMLButtonElement>('[data-testid="mobile-more"]');
    const wide = window.matchMedia?.("(min-width: 700px)").matches ?? true;
    return (isShortLandscapeActive() ? [landscapeMenuLauncher.current] : wide ? [desktop, compact] : [compact, desktop]).find(
      (control) => control?.isConnected && isRendered(control)
    ) ?? workspaceHeader.current;
  };

  const beginMore = (linked?: Omit<ShortLandscapeMoreLink, "handoff" | "menu" | "retired" | "closingMenu" | "acceptedReadingFocusEpoch">,
    diagnostic?: { root: HTMLElement | null; code: ShortMoreRouteCode }) => {
    pendingTool.current = null;
    pendingAmbientMore.current = null;
    provisionalLandscapeRequest.current = null;
    provisionalMoreOrigin.current = null;
    provisionalAdmissionCancel.current?.();
    shortMoreLink.current = null;
    shortMoreOriginEpoch.current = null;
    setAmbientMoreUnavailable(false);
    moreMenuEpoch.current++;
    moreFocusEpoch.current++;
    moreDialogFocus.current = null;
    if (!linked && ultrashortCountsCandidate && !isShortLandscapeActive()) {
      const workspace = workspaceHeader.current?.closest<HTMLElement>('[data-testid="workspace-view"]');
      const anchor = workspace && currentProvisionalAvatarAnchor(workspace);
      if (workspace && anchor) {
        const claimedAvatar = anchor.getAttribute("data-ambient-presentation") === "floating-avatar";
        provisionalMoreOrigin.current = { epoch: moreMenuEpoch.current, workspace, anchor,
          avatar: readProvisionalIdleAvatar(workspace, anchor) ? "required" : claimedAvatar ? "unknown" : "not-required" };
      }
    }
    shortMoreTrace.current = null;
    const diagnosticRoot = linked?.ticket.diagnosticRoot ?? diagnostic?.root;
    const diagnosticCode = linked ? "mint-linked" : diagnostic?.code;
    if (diagnosticRoot && diagnosticCode) {
      try {
        shortMoreTrace.current = { epoch: moreMenuEpoch.current, root: diagnosticRoot, codes: [] };
        diagnosticRoot.setAttribute(SHORT_MORE_ROUTE_RECEIPT, `${moreMenuEpoch.current}:`);
        recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, diagnosticCode);
      } catch { /* diagnostic only */ }
    }
    if (linked) {
      const handoff: AmbientShortMoreHandoff = Object.freeze({ link: Object.freeze({}), phase: "menu",
        launcher: linked.ticket.launcher, menuEpoch: String(moreMenuEpoch.current) });
      shortMoreOriginEpoch.current = moreMenuEpoch.current;
      shortMoreLink.current = { ...linked, handoff, menu: null, retired: false, closingMenu: null, acceptedReadingFocusEpoch: null };
    }
    setMoreOpen(true);
  };
  const openMore = () => beginMore();
  const openLandscapeMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const launcher = event.currentTarget;
    if (!isShortLandscapeActive() || launcher !== landscapeMenuLauncher.current || !launcher.isConnected ||
        !isRendered(launcher) || landscapeMenuTicket.current) return;
    const workspace = launcher.closest<HTMLElement>('[data-testid="workspace-view"]');
    const frame = workspace ? measureLandscapeMenuFrame(workspace) : null;
    if (!frame) {
      onNotice(new Error("The workspace menu cannot fit without covering current controls. Close or resolve the current window, then try again."));
      return;
    }
    shortMoreLink.current = null;
    setLandscapeMenuFrame(frame);
    const ticket: LandscapeMenuTicket = { epoch: ++landscapeMenuEpoch.current, identity: renderedIdentity.current,
      chapterId: landscapeSafetyScope.current.chapterId, safetyOwner: landscapeSafetyReader.current,
      launcher, disposition: { kind: "open" }, diagnosticRoot: workspace,
      pendingCancelSignals: [], closeReasons: [], closeReasonOverflow: false,
      interacted: false, adjustedFrame: false, pendingAdjustment: null };
    landscapeMenuTicket.current = ticket;
    resetLandscapeCloseReceipt(ticket);
    setLandscapeMenuOpen(true);
  };
  const chooseProvisionalLandscape = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const workspace = workspaceHeader.current?.closest<HTMLElement>('[data-testid="workspace-view"]');
    const more = ambientMoreMenu.current, safetyOwner = landscapeSafetyReader.current;
    const owner = workspace && provisionalLandscapeOwner(workspace);
    const viewportVisit = provisionalViewportVisit.current, origin = provisionalMoreOrigin.current;
    if (!viewportVisit || !origin || origin.epoch !== moreMenuEpoch.current || origin.workspace !== workspace ||
        origin.avatar === "unknown" || !workspace || currentProvisionalAvatarAnchor(workspace) !== origin.anchor || !moreOpen || provisionalLandscapeRequest.current || !ultrashortCountsCandidate || isShortLandscapeActive() || !workspace || !owner || !safetyOwner ||
        !more?.isConnected || more.getAttribute("data-state") !== "open" || more.getAttribute("role") !== "dialog" ||
        more.querySelectorAll('button[data-testid="more-provisional-navigation"]').length !== 1 ||
        more.querySelector('button[data-testid="more-provisional-navigation"]') !== event.currentTarget ||
        more.getAttribute("data-more-menu-epoch") !== String(moreMenuEpoch.current) ||
        event.currentTarget.getAttribute("data-testid") !== "more-provisional-navigation" ||
        !checkedAmbientExposedTarget(event.currentTarget) || pendingTool.current || pendingAmbientMore.current ||
        shortMoreLink.current || landscapeMenuTicket.current) return;
    setProvisionalRefusal(null);
    provisionalLandscapeRequest.current = { epoch: moreMenuEpoch.current, focusEpoch: moreFocusEpoch.current,
      identity: renderedIdentity.current, chapterId: landscapeSafetyScope.current.chapterId,
      safetyOwner, workspace, more, owner, viewportVisit, avatarAnchor: origin.avatar === "required" ? origin.anchor : null };
    setMoreOpen(false);
  };
  const chooseLandscapeDestination = (destination: LandscapeDestination, event: ReactMouseEvent<HTMLButtonElement>) => {
    const ticket = landscapeMenuTicket.current;
    if (!ticket || ticket.disposition.kind !== "open" || ticket.epoch !== landscapeMenuEpoch.current ||
        ticket.identity !== renderedIdentity.current ||
        (ticket.provisional ? isShortLandscapeActive() || ticket.launcher !== ticket.provisional.targets[3] :
          ticket.launcher !== landscapeMenuLauncher.current || !isShortLandscapeActive())) return;
    const safetyObservation: LandscapeActionSafetyObservation = { failure: null };
    const refuseAction = (failure: LandscapeActionSafetyFailure): false => {
      safetyObservation.failure = failure;
      return false;
    };
    const safetyReady = (ticket.safetyOwner ? true : refuseAction("ticket-owner-missing")) &&
      (ticket.safetyOwner === landscapeSafetyReader.current ? true : refuseAction("ticket-owner-changed")) &&
      (ticket.chapterId === landscapeSafetyScope.current.chapterId ? true : refuseAction("ticket-chapter-changed")) &&
      readLandscapeModalSafety(safetyObservation);
    if (!safetyReady) {
      recordLandscapeClose(ticket, "action-safety");
      recordLandscapeActionSafety(ticket, safetyObservation.failure ?? "unknown");
      ticket.disposition = { kind: "cancelled-close" };
      setLandscapeMenuOpen(false);
      if (ticket.provisional) reportProvisionalRefusal("action-safety", ticket.provisionalMoreEpoch, ticket, ticket.diagnosticRoot, ticket.provisionalViewportVisit);
      else onNotice(new Error("Finish or resolve the current hands-free controls and microphone activity before opening another workspace window."));
      return;
    }
    const workspace = ticket.launcher.closest<HTMLElement>('[data-testid="workspace-view"]');
    const menu = landscapeMenuContent.current;
    const frame = workspace && menu ? measureLandscapeMenuFrame(workspace, menu, landscapeMenuFrame, undefined, false, !!ticket.provisional) : null;
    const proof = landscapeMenuPaint.current;
    const paintObservation: ProvisionalPaintObservation | undefined = ticket.provisional ? { failure: null, target: null, detail: null } : undefined;
    if ((ticket.provisional && (ticket.provisionalViewportVisit !== provisionalViewportVisit.current || !workspace || !checkedProvisionalLandscapeOwner(workspace, ticket.provisional) ||
        !provisionalFrameDisjoint(ticket.provisional, frame) || !sameProvisionalIdleAvatar(workspace, ticket.provisionalAvatar))) || !frame || !sameLandscapeFrame(frame, landscapeMenuFrame) || !menu || !proof ||
        proof.ticket !== ticket || proof.menu !== menu || !sameLandscapeFrame(proof.frame, frame) ||
        !menu.contains(event.currentTarget) ||
        (ticket.provisional && !sameLandscapeTargets(proof.targets, landscapeMenuTargetNodes(menu))) ||
        !checkedLandscapeMenuPaint(menu, frame, ticket, paintObservation) ||
        !checkedAmbientExposedTarget(event.currentTarget)) {
      recordLandscapeClose(ticket, "action-paint");
      ticket.disposition = { kind: "cancelled-close" };
      setLandscapeMenuOpen(false);
      if (ticket.provisional) reportProvisionalRefusal("action-paint", ticket.provisionalMoreEpoch, ticket, ticket.diagnosticRoot, ticket.provisionalViewportVisit, paintObservation);
      else onNotice(new Error("The workspace menu moved or is no longer reachable. Open it again to continue."));
      return;
    }
    const shortViewport = destination === "more" && !ticket.provisional ? readShortLandscapeViewport(workspace?.ownerDocument.defaultView) : null;
    if (ticket.provisional && (!ticket.provisionalViewportVisit || ticket.provisionalViewportVisit !== provisionalViewportVisit.current)) {
      recordLandscapeClose(ticket, "action-paint");
      ticket.disposition = { kind: "cancelled-close" };
      setLandscapeMenuOpen(false);
      return;
    }
    ticket.disposition = { kind: "accepted-close", destination, menu, control: event.currentTarget, frame, shortViewport,
      ...(ticket.provisional && ticket.provisionalViewportVisit ? { provisionalViewportVisit: ticket.provisionalViewportVisit } : {}) };
    recordLandscapeClose(ticket, "accepted");
    setLandscapeMenuOpen(false);
  };
  const landscapeRenderedTicket = landscapeMenuTicket.current;
  const cancelLandscapeInteraction = (signal: LandscapeCancelSignal) => {
    const ticket = landscapeRenderedTicket;
    const menu = landscapeMenuContent.current;
    if (!ticket || landscapeMenuTicket.current !== ticket || !menu?.isConnected ||
        menu.getAttribute("data-landscape-menu-epoch") !== String(ticket.epoch)) return;
    const pendingPhysicalClose = ticket.disposition.kind === "open" && ticket.pendingAdjustment?.menu === menu &&
      !landscapeMenuPaint.current && ticket.epoch === landscapeMenuEpoch.current && ticket.identity === renderedIdentity.current;
    if (!ticket.pendingCancelSignals.includes(signal)) ticket.pendingCancelSignals.push(signal);
    ticket.disposition = { kind: "cancelled-close" };
    // The old action proof is intentionally absent during an adjustment. A genuine
    // same-ticket cancellation must still close immediately, even if Radix's generic
    // close is later suppressed (e.g. the native Close click capture has no paint).
    if (pendingPhysicalClose) closeLandscapeMenu(false);
  };
  const closeLandscapeMenu = (open: boolean) => {
    if (open) return;
    const ticket = landscapeRenderedTicket;
    if (!ticket || landscapeMenuTicket.current !== ticket) return;
    // The controlled close may be acknowledged more than once by the dialog.
    // Only a checked action can mint accepted-close; actual cancellation signals
    // retire it explicitly before the generic closure notification.
    if (ticket.disposition.kind === "accepted-close") recordLandscapeClose(ticket, "accepted");
    else if (ticket.pendingCancelSignals.length > 0) {
      for (const signal of ticket.pendingCancelSignals) recordLandscapeClose(ticket, signal);
    } else if (ticket.closeReasons.length === 0) recordLandscapeClose(ticket, "generic");
    if (ticket.disposition.kind === "open") ticket.disposition = { kind: "cancelled-close" };
    setLandscapeMenuOpen(false);
  };
  const finishLandscapeMenu = (event: Event) => {
    const closing = event.currentTarget;
    const ticket = landscapeMenuTicket.current;
    event.preventDefault();
    if (!(closing instanceof HTMLElement) || !ticket ||
        closing.getAttribute("data-landscape-menu-epoch") !== String(ticket.epoch) ||
        ticket.epoch !== landscapeMenuEpoch.current || ticket.identity !== renderedIdentity.current) return;
    const accepted = ticket.disposition.kind === "accepted-close" && ticket.disposition.menu === closing
      ? ticket.disposition : null;
    if (ticket.closeReasons.length === 0) recordLandscapeClose(ticket, "unknown");
    landscapeMenuTicket.current = null;
    window.setTimeout(() => {
      if (ticket.epoch !== landscapeMenuEpoch.current || ticket.identity !== renderedIdentity.current ||
          ticket.chapterId !== landscapeSafetyScope.current.chapterId ||
          (accepted && ticket.safetyOwner !== landscapeSafetyReader.current) ||
          landscapeMenuTicket.current || document.querySelector('[data-slot="dialog-content"][data-state="open"], [role="dialog"][aria-modal="true"]:not([data-slot="dialog-content"])')) return;
      const stillLandscape = isShortLandscapeActive();
      const launcher = stillLandscape ? landscapeMenuLauncher.current : currentMoreLauncher();
      if (!(launcher instanceof HTMLButtonElement) || !launcher.isConnected || !isRendered(launcher) ||
          ((stillLandscape || ticket.provisional) && launcher !== ticket.launcher)) return;
      const landed = launcher.ownerDocument.activeElement;
      const insideClosing = landed !== null && closing.contains(landed);
      if (landed instanceof HTMLElement && landed !== launcher.ownerDocument.body && landed !== launcher &&
          landed.isConnected && isRendered(landed) && !insideClosing) return;
      launcher.focus({ preventScroll: true });
      if (launcher.ownerDocument.activeElement !== launcher || !accepted || (!stillLandscape && !ticket.provisional)) return;
      if (ticket.provisional && (stillLandscape || closing.isConnected || launcher !== ticket.launcher || !ticket.diagnosticRoot ||
          ticket.provisionalViewportVisit !== provisionalViewportVisit.current || accepted.provisionalViewportVisit !== provisionalViewportVisit.current ||
          !checkedProvisionalLandscapeOwner(ticket.diagnosticRoot, ticket.provisional) ||
          !provisionalFrameDisjoint(ticket.provisional, accepted.frame) || !sameProvisionalIdleAvatar(ticket.diagnosticRoot, ticket.provisionalAvatar) || !sameLandscapeFrame(measureLandscapeMenuFrame(ticket.diagnosticRoot, null, accepted.frame, undefined, true, true), accepted.frame))) {
        reportProvisionalRefusal("destination-return", ticket.provisionalMoreEpoch, ticket, ticket.diagnosticRoot, ticket.provisionalViewportVisit);
        return;
      }
      if (!ticket.safetyOwner || ticket.safetyOwner !== landscapeSafetyReader.current ||
          ticket.chapterId !== landscapeSafetyScope.current.chapterId || !readLandscapeModalSafety()) {
        if (ticket.provisional) reportProvisionalRefusal("destination-safety", ticket.provisionalMoreEpoch, ticket, ticket.diagnosticRoot, ticket.provisionalViewportVisit);
        else onNotice(new Error("Finish or resolve the current hands-free controls and microphone activity before opening another workspace window."));
        return;
      }
      if (ticket.provisional && (ticket.provisionalViewportVisit !== provisionalViewportVisit.current ||
          accepted.provisionalViewportVisit !== provisionalViewportVisit.current || launcher.ownerDocument.activeElement !== launcher)) return;
      if (accepted.destination === "chapters") {
        railLauncher.current = launcher;
        setRailOpen(true);
      } else if (accepted.destination === "search") setSearchOpen(true);
      else if (accepted.destination === "agent") setChatOpen(open => !open);
      else if (accepted.destination === "more") {
        if (ticket.provisional) { beginMore(); return; }
        const workspace = ticket.diagnosticRoot, view = workspace?.ownerDocument.defaultView;
        const clickViewport = accepted.shortViewport;
        if (!workspace || !clickViewport || !sameShortLandscapeViewport(clickViewport, readShortLandscapeViewport(view))) {
          beginMore(undefined, { root: workspace, code: "mint-viewport" });
          return;
        }
        if (accepted.control.getAttribute("data-testid") !== "landscape-menu-more" || !checkedAmbientExposedTarget(launcher)) {
          beginMore(undefined, { root: workspace, code: "mint-launcher" });
          return;
        }
        const frameObservation = newLandscapeFrameObservation();
        frameObservation.skipCollisionCategories = true;
        const formerFrame = measureLandscapeMenuFrame(workspace, null, accepted.frame, frameObservation, true);
        if (!sameLandscapeFrame(formerFrame, accepted.frame)) {
          // Preserve ordinary More navigation when the extra short-route proof is absent.
          beginMore(undefined, { root: workspace, code: `mint-frame-${frameObservation.bounds}-${frameObservation.frame}-${frameObservation.fit}` });
          return;
        }
        beginMore({ ticket, acceptedControl: accepted.control, frame: accepted.frame, ...clickViewport });
      }
    }, 0);
  };
  const chooseWorkspaceTool = (tool: NonNullable<typeof toolWindow> | MoreDialogDestination) => {
    pendingAmbientMore.current = null;
    shortMoreLink.current = null;
    moreFocusEpoch.current++;
    moreDialogFocus.current = null;
    pendingTool.current = { destination: tool, identity, menuEpoch: moreMenuEpoch.current };
    setMoreOpen(false);
  };
  const chooseAmbientReadingActions = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const offer = ambientRouteOffer;
    if (!offer || ambientMoreCurrent.current !== ambientMoreAccess) {
      recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "reading-no-offer");
      return;
    }
    ambientMoreAccess.refresh();
    const receipt = ambientMoreAccess.read(offer);
    if (!receipt || receipt.mode !== "menu" || receipt.control !== event.currentTarget ||
        receipt.menuEpoch !== String(moreMenuEpoch.current)) {
      recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "reading-no-receipt");
      setAmbientMoreUnavailable(true);
      return;
    }
    const linked = shortMoreLink.current;
    if (receipt.shortHandoff) {
      if (!linked || receipt.shortHandoff !== linked.handoff || linked.handoff.phase !== "menu" ||
          readShortMoreHandoff() !== linked.handoff || linked.menu !== ambientMoreMenu.current ||
          !linked.menu?.contains(event.currentTarget)) {
        recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "reading-link");
        setAmbientMoreUnavailable(true);
        return;
      }
      linked.handoff = Object.freeze({ ...linked.handoff, phase: "return" });
      // Observe the first accepted return while the exact menu and native action
      // still exist. The separate owner refuses a phase first seen after close.
      ambientMoreAccess.refresh();
      if (readShortMoreHandoff() !== linked.handoff ||
          ambientMoreAccess.readShortHandoff?.(offer) !== linked.handoff) {
        recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "reading-first-return");
        linked.retired = true;
        ambientMoreAccess.refresh();
        setAmbientMoreUnavailable(true);
        return;
      }
    } else if (isShortLandscapeActive() || shortMoreOriginEpoch.current === moreMenuEpoch.current) {
      recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "reading-no-short");
      setAmbientMoreUnavailable(true);
      return;
    }
    setAmbientMoreUnavailable(false);
    pendingTool.current = null;
    pendingAmbientMore.current = { owner: ambientMoreAccess, offer, identity,
      menuEpoch: moreMenuEpoch.current, focusEpoch: ++moreFocusEpoch.current };
    moreDialogFocus.current = null;
    // The accepted menu receipt and the fresh return handoff are different
    // frozen objects; bind the exact shared link only after both checks passed.
    if (linked && shortMoreLink.current === linked && linked.handoff.phase === "return" &&
        receipt.shortHandoff?.link === linked.handoff.link) linked.acceptedReadingFocusEpoch = moreFocusEpoch.current;
    recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "reading-accepted");
    setMoreOpen(false);
  };
  const openChosenWorkspaceTool = (event: Event) => {
    const scopeEpoch = event.currentTarget instanceof HTMLElement ? event.currentTarget.getAttribute("data-more-menu-epoch") : null;
    if (scopeEpoch !== String(moreMenuEpoch.current)) {
      if (scopeEpoch !== null) event.preventDefault();
      return;
    }
    const provisional = provisionalLandscapeRequest.current;
    if (provisional && provisional.epoch === moreMenuEpoch.current && provisional.more === event.currentTarget) {
      provisionalLandscapeRequest.current = null;
      event.preventDefault();
      window.setTimeout(() => {
        const { workspace, owner, more } = provisional;
        const launcher = owner.targets[3];
        // Return ordinary More focus independently of whether the optional
        // disclosure can still qualify. An invalidated frame is not permission
        // to abandon the current surviving opener or take foreign focus.
        if (!launcher || more.isConnected || provisional.epoch !== moreMenuEpoch.current ||
            provisional.focusEpoch !== moreFocusEpoch.current || provisional.identity !== renderedIdentity.current ||
            workspaceHeader.current?.closest('[data-testid="workspace-view"]') !== workspace ||
            launcher.closest('[data-testid="workspace-view"]') !== workspace ||
            currentMoreLauncher() !== launcher || !checkedAmbientExposedTarget(launcher)) return;
        const doc = launcher.ownerDocument, landed = doc.activeElement;
        if (landed instanceof HTMLElement && landed !== doc.body && landed !== launcher &&
            landed.isConnected && isRendered(landed) && !more.contains(landed)) return;
        launcher.focus({ preventScroll: true });
        if (doc.activeElement !== launcher) return;
        const unavailable = (code: ProvisionalRefusalCode) => reportProvisionalRefusal(code, provisional.epoch, provisional, workspace, provisional.viewportVisit);
        const routeCurrent = () => provisional.epoch === moreMenuEpoch.current && provisional.focusEpoch === moreFocusEpoch.current &&
          provisional.identity === renderedIdentity.current && provisional.chapterId === landscapeSafetyScope.current.chapterId &&
          provisional.safetyOwner === landscapeSafetyReader.current && provisional.viewportVisit === provisionalViewportVisit.current &&
          !landscapeMenuTicket.current && !isShortLandscapeActive() &&
          currentMoreLauncher() === launcher && workspaceHeader.current?.closest('[data-testid="workspace-view"]') === workspace;
        const ownerFailure = (): ProvisionalRefusalCode | null => {
          if (!routeCurrent()) return "return-current";
          if (doc.activeElement !== launcher) return "return-focus";
          if (!checkedProvisionalLandscapeOwner(workspace, owner)) return "return-nav";
          return readLandscapeModalSafety() ? null : "return-idle";
        };
        const initialFailure = ownerFailure();
        if (initialFailure) { unavailable(initialFailure); return; }
        const view = doc.defaultView;
        if (!view) { unavailable("return-current"); return; }
        // The ordinary modal legitimately revokes an idle avatar's old paint.
        // If one was physically exposed before More, observe its new current
        // committed presentation before opening Preview. This is one accepted
        // request, not a repeated menu action; no layout or owner is changed here.
        let live = true, raf = 0, timeout = 0, samples = 0;
        const started = view.performance.now();
        const inputEvents = ["pointerdown", "pointerup", "click", "keydown", "keyup", "wheel", "touchstart"] as const;
        const cancel = () => {
          if (!live) return;
          live = false;
          if (provisionalAdmissionCancel.current === cancel) provisionalAdmissionCancel.current = null;
          if (raf) view.cancelAnimationFrame(raf);
          if (timeout) view.clearTimeout(timeout);
          for (const name of inputEvents) doc.removeEventListener(name, cancel, true);
          doc.removeEventListener("focusin", focusChanged, true);
        };
        const focusChanged = (event: FocusEvent) => { if (event.target !== launcher) cancel(); };
        const refuse = (code: ProvisionalRefusalCode) => {
          const notify = live && doc.activeElement === launcher && provisional.epoch === moreMenuEpoch.current &&
            provisional.identity === renderedIdentity.current;
          cancel();
          if (notify) unavailable(code);
        };
        const observeAdmission = () => {
          raf = 0;
          if (!live) return;
          const currentFailure = ownerFailure();
          if (currentFailure) { refuse(currentFailure); return; }
          if (!live) return;
          const avatar = provisional.avatarAnchor ? readProvisionalIdleAvatar(workspace, provisional.avatarAnchor) : null;
          if (!live) return;
          if (provisional.avatarAnchor && !avatar) {
            if (++samples >= 8 || view.performance.now() - started >= 1000) { refuse("return-avatar-timeout"); return; }
            raf = view.requestAnimationFrame(observeAdmission);
            return;
          }
          const frame = measureLandscapeMenuFrame(workspace, null, null, undefined, false, true);
          if (!frame) { refuse("return-frame"); return; }
          if (!provisionalFrameDisjoint(owner, frame)) { refuse("return-nav-overlap"); return; }
          if (!sameProvisionalIdleAvatar(workspace, avatar ?? undefined)) { refuse("return-avatar-changed"); return; }
          const recheckFailure = ownerFailure();
          if (recheckFailure) { refuse(recheckFailure); return; }
          if (!sameLandscapeFrame(measureLandscapeMenuFrame(workspace, null, null, undefined, false, true), frame)) { refuse("return-frame-changed"); return; }
          if (!routeCurrent() || doc.activeElement !== launcher) { refuse("return-current"); return; }
          if (!live || provisionalAdmissionCancel.current !== cancel || view.performance.now() - started >= 1000) { refuse("return-expired"); return; }
          cancel();
          const ticket: LandscapeMenuTicket = { epoch: ++landscapeMenuEpoch.current, identity: provisional.identity,
            chapterId: provisional.chapterId, safetyOwner: provisional.safetyOwner, launcher, provisional: owner,
            provisionalViewportVisit: provisional.viewportVisit, provisionalMoreEpoch: provisional.epoch, ...(avatar ? { provisionalAvatar: avatar } : {}),
            disposition: { kind: "open" }, diagnosticRoot: workspace, pendingCancelSignals: [], closeReasons: [],
            closeReasonOverflow: false, interacted: false, adjustedFrame: false, pendingAdjustment: null };
          landscapeMenuTicket.current = ticket;
          resetLandscapeCloseReceipt(ticket);
          setLandscapeMenuFrame(frame);
          setLandscapeMenuOpen(true);
        };
        provisionalAdmissionCancel.current?.();
        provisionalAdmissionCancel.current = cancel;
        for (const name of inputEvents) doc.addEventListener(name, cancel, { capture: true, passive: true });
        doc.addEventListener("focusin", focusChanged, true);
        timeout = view.setTimeout(() => refuse("return-avatar-timeout"), 1000);
        observeAdmission();
      }, 0);
      return;
    }
    const reading = pendingAmbientMore.current;
    if (reading && reading.menuEpoch === moreMenuEpoch.current && reading.identity === renderedIdentity.current) {
      pendingAmbientMore.current = null;
      event.preventDefault();
      const closing = event.currentTarget;
      const linked = shortMoreLink.current;
      if (linked && (linked.handoff.phase !== "return" || linked.menu !== closing)) {
        recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, "close-link");
        shortMoreLink.current = null;
        return;
      }
      // The menu has its own focus scope. Wait for ordinary close before checking the current launcher.
      window.setTimeout(() => {
        try {
          if (ambientMoreCurrent.current !== reading.owner || reading.identity !== renderedIdentity.current ||
              reading.menuEpoch !== moreMenuEpoch.current || reading.focusEpoch !== moreFocusEpoch.current) {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, "return-scope");
            return;
          }
          if (linked && (shortMoreLink.current !== linked || readShortMoreHandoff() !== linked.handoff)) {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, "return-link");
            return;
          }
          if (linked?.menu?.isConnected || document.querySelector('[data-slot="dialog-content"][data-state="open"], [role="dialog"][aria-modal="true"]:not([data-slot="dialog-content"])')) {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, "return-dialog");
            return;
          }
          const launcher = currentMoreLauncher();
          if (!(launcher instanceof HTMLButtonElement) || !launcher.isConnected || !isRendered(launcher)) {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, "return-launcher");
            reading.owner.refresh();
            onNotice(new Error("Reading controls could not be opened from More. Use the local reading controls when visible."));
            return;
          }
          const landed = document.activeElement;
          const insideClosing = closing instanceof Node && landed !== null && closing.contains(landed);
          if (landed instanceof HTMLElement && landed !== document.body && landed !== launcher && landed.isConnected &&
              isRendered(landed) && !landed.closest('[aria-hidden="true"]') && !insideClosing) {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, "return-foreign-focus");
            return;
          }
          launcher.focus({ preventScroll: true });
          if (document.activeElement !== launcher) {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, "return-focus");
            reading.owner.refresh();
            onNotice(new Error("Reading controls could not be opened from More. Use the local reading controls when visible."));
            return;
          }
          // Phase-only idle while the exact accepted modal closes cannot
          // authorize a new visible action. Require full current microphone and
          // Ambient idle again after ordinary focus return.
          const safety: LandscapeActionSafetyObservation = { failure: null };
          if (linked && !readLandscapeModalSafety(safety)) {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, `return-idle-${safety.failure ?? "unknown"}`);
            return;
          }
          reading.owner.refresh();
          const receipt = reading.owner.read(reading.offer);
          if (receipt?.mode !== "launcher" || receipt.launcher !== launcher ||
              (linked ? receipt.shortHandoff !== linked.handoff : !!receipt.shortHandoff)) {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, receipt ? "return-receipt" : "return-no-receipt");
            onNotice(new Error("Reading controls could not be opened from More. Use the local reading controls when visible."));
          } else if (!reading.offer.open(receipt)) {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, "return-open-refused");
            onNotice(new Error("Reading controls could not be opened from More. Use the local reading controls when visible."));
          } else {
            recordShortMoreRoute(shortMoreTrace.current, reading.menuEpoch, "return-opened");
          }
        } finally {
          if (linked && shortMoreLink.current === linked) {
            shortMoreLink.current = null;
            if (shortMoreOriginEpoch.current === reading.menuEpoch) shortMoreOriginEpoch.current = null;
            reading.owner.refresh();
          }
        }
      }, 0);
      return;
    }
    if (shortMoreOriginEpoch.current === moreMenuEpoch.current) {
      recordShortMoreRoute(shortMoreTrace.current, moreMenuEpoch.current, "close-no-reading");
      shortMoreLink.current = null;
      shortMoreOriginEpoch.current = null;
      ambientMoreAccess.refresh();
    }
    const pending = pendingTool.current;
    if (!pending || pending.menuEpoch !== moreMenuEpoch.current || pending.identity !== renderedIdentity.current) return;
    pendingTool.current = null;
    const tool = pending.destination;
    if (renderedIdentity.current !== identity || !workspaceHeader.current?.isConnected) return;
    event.preventDefault();
    if (tool === "settings" || tool === "bible") {
      // The menu item is about to disappear. Establish a surviving opener before rendering the destination.
      moreDialogFocus.current = { destination: tool, identity, epoch: moreFocusEpoch.current };
      currentMoreLauncher()?.focus({ preventScroll: true });
      if (tool === "settings") {
        retireAgentDialog();
        setSettingsMoreEpoch(moreFocusEpoch.current);
        setSettingsSection(undefined);
        setSettingsOpen(true);
      } else {
        setBibleMoreEpoch(moreFocusEpoch.current);
        setBibleOpen(true);
      }
      return;
    }
    toolEpoch.current++;
    toolCloseEpoch.current = null;
    toolCloseKind.current = null;
    toolEditorFocus.current = null;
    setToolWindow(tool);
  };
  const restoreMoreDialogFocus = (destination: MoreDialogDestination, event: Event) => {
    if (event.defaultPrevented) return;
    const scopeEpoch = event.currentTarget instanceof HTMLElement ? event.currentTarget.getAttribute("data-more-dialog-epoch") : null;
    // Untagged direct/provider dialogs retain the shared opener behavior.
    if (scopeEpoch === null) return;
    const receipt = moreDialogFocus.current;
    if (!receipt || receipt.destination !== destination || receipt.identity !== renderedIdentity.current ||
        receipt.epoch !== moreFocusEpoch.current || scopeEpoch !== String(receipt.epoch)) {
      event.preventDefault();
      return;
    }
    moreDialogFocus.current = null;
    event.preventDefault();
    const closing = event.currentTarget;
    // Wait for the dialog focus scope to detach, but do not overrule a later focus choice or another modal.
    window.setTimeout(() => {
      if (receipt.identity !== renderedIdentity.current || receipt.epoch !== moreFocusEpoch.current) return;
      if (document.querySelector('[data-slot="dialog-content"][data-state="open"], [role="dialog"][aria-modal="true"]:not([data-slot="dialog-content"])')) return;
      const landed = document.activeElement;
      const insideClosing = closing instanceof Node && landed !== null && closing.contains(landed);
      const landedOnLauncher = landed === bookToolsLauncher.current || landed === landscapeMenuLauncher.current || landed?.getAttribute("data-testid") === "mobile-more";
      if (landed instanceof HTMLElement && landed !== document.body && landed.isConnected &&
          isRendered(landed) && !landed.closest('[aria-hidden="true"]') && !insideClosing && !landedOnLauncher) return;
      const target = currentMoreLauncher();
      if (target?.isConnected && isRendered(target)) target.focus({ preventScroll: true });
    }, 0);
  };
  const closeWorkspaceTool = (tool: NonNullable<typeof toolWindow>) => {
    if (currentTool.current !== tool) return;
    if (tool === "reader" && readerReviewOpen) return;
    if (tool === "saved" && suggestionDialog !== null) return;
    if (tool === "planning" && !navigation.allow()) return;
    toolCloseKind.current = "ordinary";
    toolCloseEpoch.current = ++toolEpoch.current;
    setToolWindow(null);
  };
  const restoreWorkspaceToolFocus = (event: Event) => {
    event.preventDefault();
    const closingEpoch = toolCloseEpoch.current;
    toolCloseEpoch.current = null;
    toolCloseKind.current = null;
    if (closingEpoch === null || closingEpoch !== toolEpoch.current || currentTool.current !== null) return;
    const selected = toolEditorFocus.current;
    toolEditorFocus.current = null;
    if (selected && editorRef.current === selected.editor && selected.editor.focusEvidence(selected.snapshot)) return;
    currentMoreLauncher()?.focus({ preventScroll: true });
  };

  /** Saves the open chapter, runs one export and shows the confirmed receipt. */
  const runExport = async (
    target: string,
    request: (attemptId: string) => Promise<Result<ManuscriptExportOutcome | null>>,
    launcher: HTMLButtonElement | null
  ): Promise<void> => {
    if (exportPending.current || detail?.book.id !== bookId) return;
    retainWorkspaceFocus(launcher);
    const generation = ++exportGeneration.current;
    const originId = bookId;
    const current = () => exportGeneration.current === generation && shownBookId.current === originId;
    const preflight = formatExportPreflight.current;
    const attemptId = crypto.randomUUID();
    exportPending.current = true;
    exportAttemptId.current = attemptId;
    setExporting(true);
    setExportingTarget(target);
    setExportAttemptActive(false);
    setExportCancelling(false);
    setExportStatus(null);
    setExportNote(null);
    setExportAnnouncement(null);
    window.clearTimeout(exportNoteTimer.current);
    try {
      // An export reads the saved files, so a chapter whose latest text did not save would leave the
      // author's newest words out without a word. Stop and say so instead.
      const flushed = await editorRef.current?.flush();
      if (!current()) return;
      if (flushed && flushed.kind !== "saved") {
        onNotice(new Error(exportBlockedMessage(flushed)));
        return;
      }
      await preflight?.();
      if (!current()) return;
      setExportAttemptActive(true);
      const outcome = await must(request(attemptId));
      // An already-published old-book export stays published; only its obsolete UI reply is ignored.
      if (!current()) return;
      if (isCancelledOutcome(outcome)) {
        setExportStatus(outcome.message);
        return;
      }
      const receipt = exportReceipt(outcome);
      if (!receipt) {
        setExportStatus(null);
        return;
      }
      setExportStatus(null);
      const separator = window.studio.platform === "win32" ? /[\\/]/u : "/";
      const name = receipt.path.split(separator).at(-1) ?? receipt.path;
      const message = `Saved ${name}`;
      const fullAnnouncement = `${message}. Destination ${receipt.path}`;
      // Screen readers can drop large text insertions. Keep the complete path in the named receipt.
      const longAnnouncement = fullAnnouncement.length > 512;
      const announcement = longAnnouncement
        ? `${target} saved. Find the full destination in the export receipt.`
        : fullAnnouncement;
      const keepVisible = longAnnouncement || receipt.warnings.length > 0;
      setExportNote({ ...receipt, bookId: originId, message, target, announcement, keepVisible });
      if (!keepVisible) exportNoteTimer.current = window.setTimeout(() => {
        if (current() && !exportReceiptRef.current?.contains(document.activeElement)) setExportNote(null);
      }, 8000);
    } catch (error) {
      if (current()) {
        setExportStatus(null);
        onNotice(error);
      }
    } finally {
      if (current()) {
        retainWorkspaceFocus(exportCancelButton.current);
        exportPending.current = false;
        exportAttemptId.current = null;
        setExporting(false);
        setExportingTarget(null);
        setExportAttemptActive(false);
        setExportCancelling(false);
      }
    }
  };

  /** Ask the main process to stop this header export before publication. */
  const cancelExport = async (): Promise<void> => {
    const attemptId = exportAttemptId.current;
    if (!attemptId || exportCancelling) return;
    const generation = exportGeneration.current;
    const current = () => exportAttemptId.current === attemptId && exportGeneration.current === generation &&
      shownBookId.current === bookId;
    retainWorkspaceFocus(exportCancelButton.current);
    setExportCancelling(true);
    try {
      const reply = await must(window.studio.books.exportCancel({ bookId, attemptId }));
      if (!current()) return;
      if (reply.status === "too-late") {
        setExportStatus(
          "Cancellation arrived after publication began. The export is finishing; it will report whether the file was published."
        );
      }
    } catch (error) {
      if (!current()) return;
      // A failed cancel request claims nothing; the export reply settles the real outcome.
      setExportStatus(error instanceof Error ? error.message : String(error));
    }
  };

  const exportDocx = (launcher: HTMLButtonElement | null = null): Promise<void> =>
    runExport("Word document", (attemptId) => window.studio.books.exportDocx(bookId, attemptId), launcher);
  const exportMarkdown = (launcher: HTMLButtonElement | null = null): Promise<void> =>
    runExport("Markdown", (attemptId) => window.studio.books.exportMarkdown(bookId, attemptId), launcher);

  const saveFormatSettings = ({ patch, from }: FormatChange): Promise<void> => {
    // The book the author changed the setting in, which the save belongs to even if the workspace has
    // moved to another book by the time it runs.
    const originId = bookId;
    const run = async (): Promise<void> => {
      // Each save applies only the fields its control changed, to the book the one before it returned,
      // so a field changed outside meanwhile is not put back to what the dialog showed. Those fields
      // start from the value the author saw, not the returned one: if another writer changed the same
      // field, it is a clash and the author's choice becomes a copy.
      const base = latestBooks.current.get(originId);
      if (!base) return;
      try {
        // Merged with the settings as they are on disk, so an agent setting changed meanwhile is kept.
        const startedFrom = { ...base, settings: { ...base.settings, manuscript: { ...base.settings.manuscript, ...from } } };
        const manuscript = { ...base.settings.manuscript, ...patch };
        const result = await editBook(startedFrom, { settings: { ...base.settings, manuscript } });
        latestBooks.current.set(originId, result.book);
        // Only the book on screen changes on screen; another book's save leaves the one shown alone.
        setDetail((current) => (current && current.book.id === result.book.id ? { ...current, book: result.book } : current));
        if (result.status === "conflict") {
          // The author's version is on disk: list it so the saved-copies banner can show it.
          if (shownBookId.current === originId) await refreshConflicts();
          throw new Error(keptCopyText("The format settings"));
        }
      } catch (error) {
        onNotice(error);
        throw error;
      }
    };
    const next = formatSaves.current.then(run, run);
    formatSaves.current = next.catch(() => {});
    return next;
  };

  // A restore armed for a completed delete belongs to that attempt only. Opening or dismissing the
  // confirmation bumps the generation and clears the flag, so an attempt whose confirmation closed
  // first can never hand focus to the launcher from a later confirmation.
  const resetDeleteFocusRestore = (): void => {
    deleteAttempt.current += 1;
    railRestoreAfterDelete.current = false;
    chapterDeleteFocus.current = null;
  };

  const restoreChapterActionsFocus = (ticket: ChapterActionsTicket, closing: EventTarget | null, deleted = false): boolean => {
    if (requestWorkspaceVisit.current !== ticket.workspace || renderedIdentity.current !== ticket.identity ||
        chapterActionsSerial.current !== ticket.serial || (!deleted && !chapterActionTarget(ticket))) return false;
    let target: HTMLElement | null = ticket.launcher;
    if (deleted) {
      if (ticket.compact) target = railLauncher.current;
      else {
        const selected = structuralLive.current.selectedId;
        const rows = Array.from(ticket.rail.querySelectorAll<HTMLElement>('[data-testid="chapter-row"]'));
        target = rows.find((row) => row.dataset.chapterId === selected) ??
          ticket.rail.querySelector<HTMLElement>('button[aria-label="Add chapter"]');
      }
    }
    if (!target?.isConnected || !isRendered(target)) return false;
    const dialogs = Array.from(document.querySelectorAll('[data-slot="dialog-content"][data-state="open"], [role="dialog"][aria-modal="true"]:not([data-slot="dialog-content"])'));
    if (dialogs.some((dialog) => dialog !== closing && !(dialog === railOverlay.current && dialog.contains(target)))) return false;
    const landed = document.activeElement;
    const insideClosing = closing instanceof Node && landed !== null && closing.contains(landed);
    if (landed instanceof HTMLElement && landed !== document.body && landed !== target &&
        landed.isConnected && !landed.closest('[aria-hidden="true"]') && isRendered(landed) && !insideClosing) return false;
    target.focus({ preventScroll: true });
    if (document.activeElement !== target) return false;
    // The exact surviving row or action may be above or below a long chapter list's viewport.
    // Reveal it only within the rail's own scrollport, never the editor or other ancestor windows.
    const scrollport = ticket.rail.querySelector<HTMLElement>('[data-testid="chapter-list-scroll"]');
    if (scrollport?.contains(target) && scrollport.clientHeight > 0) {
      const top = scrollport.getBoundingClientRect().top + scrollport.clientTop;
      const bottom = top + scrollport.clientHeight;
      const bounds = target.getBoundingClientRect();
      if (bounds.height > 0) {
        // If an enlarged control spans both edges, it is already as visible as the viewport allows.
        if (bounds.top < top && bounds.bottom <= bottom) scrollport.scrollTop += bounds.top - top;
        else if (bounds.bottom > bottom && bounds.top >= top) scrollport.scrollTop += bounds.bottom - bottom;
      }
    }
    return true;
  };

  const openChapterActions = (chapterId: string, launcher: HTMLButtonElement): void => {
    const workspace = requestWorkspaceVisit.current;
    const live = structuralLive.current;
    const rail = launcher.closest<HTMLElement>('[data-testid="chapter-rail"]');
    if (!workspace || !rail || live.busy || structuralAttempt.current || pendingDelete || chapterActions?.open) return;
    // A background rail cannot open a second tool over the current modal. The compact rail
    // itself is the only permitted underlying dialog, and must own this exact launcher.
    const dialogs = Array.from(document.querySelectorAll('[data-slot="dialog-content"][data-state="open"], [role="dialog"][aria-modal="true"]:not([data-slot="dialog-content"])'));
    if (dialogs.some((dialog) => dialog !== railOverlay.current || !dialog.contains(launcher))) return;
    const ticket: ChapterActionsTicket = {
      workspace, identity: live.identity, epoch: live.epoch, key: live.key,
      serial: ++chapterActionsSerial.current, chapterId, launcher, rail,
      compact: !!rail.closest('[data-compact-rail="true"]')
    };
    if (!chapterActionTarget(ticket)) return;
    chapterActionsTicket.current = ticket;
    chapterActionsClosing.current = null;
    chapterActionsIntent.current = null;
    setChapterActions({ ticket, open: true });
  };

  const closeChapterActions = (ticket: ChapterActionsTicket, action?: ChapterActionsIntent): void => {
    if (chapterActionsTicket.current !== ticket || chapterActionsClosing.current === ticket || !chapterActions?.open || chapterActions.ticket !== ticket) return;
    if (action) {
      const target = chapterActionTarget(ticket);
      if (!target || structuralLive.current.busy || structuralAttempt.current ||
          (action === "up" && target.index === 0) || (action === "down" && target.index === target.length - 1)) return;
    }
    chapterActionsClosing.current = ticket;
    chapterActionsIntent.current = action ? { ticket, action } : null;
    setChapterActions({ ticket, open: false });
  };

  const openDeleteConfirmation = (chapter: Chapter, ticket: ChapterActionsTicket): void => {
    if (structuralAttempt.current || !chapterActionTarget(ticket)) return;
    resetDeleteFocusRestore();
    chapterDeleteFocus.current = { ticket, confirmation: deleteAttempt.current, outcome: "pending" };
    setPendingDelete(chapter);
  };

  // Presentation only: disambiguate a duplicate in the existing confirmation text when
  // the captured deletion receipt still owns this exact saved chapter and live position.
  const pendingDeleteContext = (() => {
    const receipt = chapterDeleteFocus.current;
    if (!pendingDelete || !receipt || receipt.outcome !== "pending" || receipt.confirmation !== deleteAttempt.current ||
        receipt.ticket.serial !== chapterActionsSerial.current || receipt.ticket.chapterId !== pendingDelete.id) return null;
    const target = chapterActionTarget(receipt.ticket);
    if (!target || !structuralChapterReceipt(target.chapter, pendingDelete) ||
        target.chapter.isPrologue !== pendingDelete.isPrologue) return null;
    return repeatedChapterActionContext(target.chapter, target.index, structuralLive.current.detail?.chapters ?? []);
  })();

  const dismissDeleteConfirmation = (): void => {
    const origin = chapterDeleteFocus.current;
    const current = origin?.confirmation === deleteAttempt.current;
    resetDeleteFocusRestore();
    if (origin && current) chapterDeleteFocus.current = { ticket: origin.ticket, confirmation: deleteAttempt.current, outcome: "cancel" };
    setPendingDelete(null);
  };

  const confirmDelete = async (): Promise<void> => {
    if (!pendingDelete || busy) return;
    const confirmation = deleteAttempt.current;
    const receipt = chapterDeleteFocus.current;
    const currentTarget = receipt?.confirmation === confirmation ? chapterActionTarget(receipt.ticket) : null;
    if (!currentTarget || !structuralChapterReceipt(currentTarget.chapter, pendingDelete)) {
      onNotice(new Error("The chapter changed. Close this confirmation and open its current actions before deleting."));
      return;
    }
    const deleting = pendingDelete;
    await runStructural(deleting.id, async (attempt) => {
      const retainDeletedDraft = (outcome: "deleted" | "unconfirmed") => {
        retainStructuralDraft({ key: attempt.key, epoch: attempt.epoch, outcome });
        if (deleteAttempt.current === confirmation) {
          if (chapterDeleteFocus.current?.confirmation === confirmation) chapterDeleteFocus.current.outcome = "cancel";
          setPendingDelete(null);
        }
        if (railOpen) closeChapterRail();
        const draft = attempt.origin?.getReviewSnapshot();
        if (draft && draft.identity.bookId === attempt.bookId && draft.identity.chapterId === deleting.id) {
          // Keep the latest observed text in the existing draft buffer as an extra recovery
          // opportunity. This is not a durable kept-copy receipt; the editor remains mounted.
          void window.studio.drafts.set({ bookId: attempt.bookId, chapterId: deleting.id,
            content: draft.body, baseVersion: draft.identity.version, baseHash: draft.identity.hash }).catch(() => {});
        }
        onNotice(new Error(outcome === "deleted" ?
          "The chapter was deleted, but newer words remain in the editor. Copy them before leaving; no saved copy is confirmed." :
          "The delete outcome is unconfirmed. Your editor remains open. Copy the draft before leaving; do not retry until the book is checked."));
      };
      try {
        await must(window.studio.chapters.delete(attempt.bookId, deleting.id));
      } catch {
        // A bridge error is not a no-write receipt: the library may have deleted the chapter
        // before the acknowledgement was lost. Never retry the mutation or replace this editor.
        if (!structuralOwnerCurrent(attempt)) return;
        return () => commitStructural(attempt, () => {
          if (attempt.selectedId === deleting.id && attempt.origin) retainDeletedDraft("unconfirmed");
          else {
            if (deleteAttempt.current === confirmation) {
              if (chapterDeleteFocus.current?.confirmation === confirmation) chapterDeleteFocus.current.outcome = "cancel";
              setPendingDelete(null);
            }
            onNotice(new Error("The delete outcome is unconfirmed. Your editor remains open. Reopen the book before another delete."));
          }
        });
      }
      if (!structuralOwnerCurrent(attempt)) return;
      return () => commitStructural(attempt, () => {
        if (attempt.selectedId === deleting.id && attempt.origin &&
            (attempt.origin.getTextEditGeneration() !== attempt.editGeneration || !checkedStructuralOrigin(attempt, false))) {
          // The confirmed deletion was already issued. New words typed before its answer must
          // remain mounted; the deleted file is not a confirmed home for those words.
          retainDeletedDraft("deleted");
          return;
        }
        clearEditorHistory(deleting.id);
        const remaining = structuralLive.current.detail?.chapters.filter((chapter) => chapter.id !== deleting.id) ?? [];
        setDetail((current) => (current ? { ...current, chapters: remaining } : current));
        if (attempt.selectedId === deleting.id) setSelectedId(remaining[0]?.id ?? null);
        if (chapterDeleteFocus.current?.confirmation === confirmation && deleteAttempt.current === confirmation) chapterDeleteFocus.current.outcome = "deleted";
        setPendingDelete(null);
        // The confirmation's opener leaves with the row, so close the compact drawer. Its close
        // auto-focus puts focus back on the launcher, which is a stable target below 700 px. A
        // confirmation dismissed while the request ran must not arm that restore: nothing is left to
        // consume it, and a later confirmation cancel would move focus behind the still-open drawer.
        if (railOpen) {
          if (deleteAttempt.current === confirmation) railRestoreAfterDelete.current = true;
          closeChapterRail();
        }
        // Another chapter leaves this visit in place. A synthetic saved status would hide a dirty,
        // saving, conflict, or failed editor. Ending the open visit may still clear the status.
        if (attempt.selectedId === deleting.id) setStatus(EMPTY_STATUS);
      });
    }, () => deleteAttempt.current === confirmation);
  };

  const closeReview = useCallback(() => {
    invalidateReview();
    setReviewOpen(false);
    setReviewView((current) =>
      current.kind === "report" || current.kind === "stopped" || current.kind === "failed"
        ? current
        : { kind: "choice" }
    );
  }, [invalidateReview]);

  /**
   * Spec 034 T011–T014: read the current saved chapters and analyze them in memory, keeping the
   * report run-local. The read itself is cancellable: an abort before or during it lands the
   * stopped state instead of starting analysis. A changed source marks the report stale instead
   * of navigating to an unverified span.
   */
  const startAnalysis = useCallback(
    async (owner: { visit: object; bridge: typeof window.studio }) => {
      const { visit, bridge } = owner;
      const requestedAt = new Date().toISOString();
      runController.current?.abort();
      const controller = new AbortController();
      runController.current = controller;
      const generation = reviewGeneration.current;
      const sameRun = () => generation === reviewGeneration.current && runController.current === controller &&
        shownBookId.current === bookId && shownLibraryRoot.current === libraryRoot;
      const current = () => {
        if (!sameRun()) return false;
        if (!controller.signal.aborted && requestWorkspaceVisit.current === visit && window.studio === bridge) return true;
        // Do not leave this still-displayed run waiting forever if an exact bridge
        // or committed visit changed. Never touch a newer generation/controller.
        runController.current = null;
        controller.abort();
        setReviewView({ kind: "stopped" });
        return false;
      };
      if (!current()) return;
      setReviewView({ kind: "running" });
      let snapshotDetail: BookDetail;
      try {
        snapshotDetail = await must(bridge.books.open(bookId));
        if (snapshotDetail.book.id !== bookId) throw new Error("The saved review could not confirm the current book.");
      } catch (error) {
        if (!current()) return;
        runController.current = null;
        onNotice(error);
        setReviewView({
          kind: "failed",
          message: "The saved chapters could not be read. Your manuscript was not changed.",
          guidance: "Check access to the library folder, then run again."
        });
        return;
      }
      if (!current()) return;
      const snapshot = reviewSourceSnapshotFromBookDetail(snapshotDetail, requestedAt);
      // The source helper creates owned new reference rows. Freeze this exact
      // run-local snapshot without copying the immutable manuscript strings.
      Object.freeze(snapshot.scope);
      for (const chapter of snapshot.chapters) Object.freeze(chapter);
      Object.freeze(snapshot.chapters);
      Object.freeze(snapshot);
      // Native NFC may be non-cooperative. Cancel terminates this run's dedicated worker.
      const analysisOutcome = await analyzeReviewInWorker(snapshot, controller.signal);
      if (!current()) return;
      if (analysisOutcome.status !== "complete") {
        runController.current = null;
        setReviewView(analysisOutcome.status === "failed"
          ? { kind: "failed", message: analysisOutcome.message,
            guidance: "Try running the review again. If it still fails, reopen the studio and try again.",
            coverage: reviewFailureCoverage(snapshot) }
          : { kind: "stopped" });
        return;
      }
      const analysis = analysisOutcome.value;
      if (analysis.status === "failed") {
        runController.current = null;
        const failure = reviewNoSourceResult(snapshot.scope, requestedAt, analysis.coverage);
        const coverage = reviewFailureCoverage(snapshot, analysis);
        const workerClaims = coverage.some((entry) => entry.origin === "worker");
        setReviewView({ kind: "failed", coverage,
          message: workerClaims
            ? "Unverified result · The local review worker reported every chapter skipped. This does not confirm that the saved chapters are unreadable. Your manuscript was not changed."
            : failure.message,
          guidance: workerClaims
            ? "Check the listed source-read issues and saved text, then run again. If the worker keeps failing, reopen the studio and try again."
            : "Check the file details below. Restore folder access or fix the indicated file problem, then run again."
        });
        return;
      }
      const outcome = await runReviewWork({ requestedAt, source: snapshot }, controller.signal, async () =>
        buildReviewReport(snapshot, analysis, { requestedAt, completedAt: new Date().toISOString() })
      );
      if (!current()) return;
      if (outcome.status === "complete") {
        const report = outcome.value;
        // The analysis used an earlier snapshot. Do not claim current until a new saved read
        // has completed; keep the run cancellable and never replace the live editor from it.
        setReviewView({ kind: "report", report, freshness: { status: "checking", cancellableRun: true } });
        try {
          const fresh = await must(bridge.books.open(bookId));
          if (!current()) return;
          if (fresh.book.id !== bookId) throw new Error("The saved review could not confirm the current book.");
          const snapshot = reviewSourceSnapshotFromBookDetail(fresh, new Date().toISOString());
          const freshness = reviewReportFreshness(report, snapshot);
          runController.current = null;
          setReviewView({ kind: "report", report, freshness });
        } catch (error) {
          if (!current()) return;
          runController.current = null;
          onNotice(error);
          setReviewView({ kind: "report", report, freshness: { status: "unavailable", reason: "read" } });
        }
      } else if (outcome.status === "cancelled") {
        runController.current = null;
        setReviewView({ kind: "stopped" });
      } else {
        runController.current = null;
        setReviewView({ kind: "failed", message: outcome.message,
          guidance: "Try running the review again. If it still fails, reopen the studio and try again.",
          coverage: reviewFailureCoverage(snapshot) });
      }
    },
    [bookId, libraryRoot, onNotice]
  );

  // Optional local statistics are an explicit request from one committed report visit.
  // The existing save gate is the only writer; all worker reads share the exact fresh saved snapshot.
  const confirmEditorialSave = useCallback(async (decision: "save" | "cancel", live: SaveStatus) => {
    const ticket = editorialTicket.current, owner = readEditorialOwner();
    if (!ticket) return;
    if (owner !== ticket.owner) {
      if (editorialTicket.current === ticket) { retireEditorial(); setReviewView({ kind: "stopped" }); }
      return;
    }
    if (decision === "cancel") { closeReview(); return; }
    const bridge = window.studio;
    if (bridge !== owner.bridge || runController.current !== null) return;
    const controller = new AbortController();
    runController.current = controller;
    const current = () => {
      if (runController.current !== controller || controller.signal.aborted) return false;
      if (readEditorialOwner() === owner && editorialTicket.current === ticket) return true;
      // Only retire this still-owned display, never a replacement ordinary or editorial run.
      runController.current = null;
      controller.abort();
      retireEditorial();
      setReviewView({ kind: "stopped" });
      return false;
    };
    setReviewView({ kind: live.kind === "saved" ? "running" : "saving" });
    let snapshotForFailure: ReturnType<typeof reviewSourceSnapshotFromBookDetail> | null = null;
    try {
      const result = await editorialGate.confirm(ticket, live, decision, {
        flush: () => editorRef.current?.flush() ?? Promise.resolve(live),
        readSaved: async () => {
          const fresh = await must(bridge.books.open(bookId));
          if (fresh.book.id !== bookId) throw new Error("The saved review could not confirm the current book.");
          const snapshot = reviewSourceSnapshotFromBookDetail(fresh, new Date().toISOString());
          snapshotForFailure = snapshot;
          if (current()) setReviewView({ kind: "running" });
          return snapshot;
        },
        ordinary: async (snapshot, signal) => {
          const analysis = await analyzeReviewInWorker(snapshot, signal);
          if (analysis.status !== "complete") return analysis;
          if (analysis.value.status === "failed") return {
            status: "failed", scope: snapshot.scope, requestedAt: snapshot.capturedAt,
            message: "The local review could not calculate a report from the saved chapters. Your manuscript was not changed."
          };
          const value = analysis.value;
          return runReviewWork({ requestedAt: snapshot.capturedAt, source: snapshot }, signal, async () =>
            buildReviewReport(snapshot, value, { requestedAt: snapshot.capturedAt, completedAt: new Date().toISOString() }));
        },
        optional: analyzeEditorialMetricsInWorker
      });
      if (!current()) return;
      if (result.status === "blocked") {
        // The existing blocked gate only offers Close. Retire the frozen request;
        // a later run must explicitly request optional statistics again.
        runController.current = null;
        retireEditorial();
        setReviewView({ kind: "blocked", saveStatus: result.saveStatus });
        return;
      }
      if (result.status !== "report") {
        runController.current = null;
        retireEditorial();
        if (result.status === "ordinary-incomplete" && result.outcome.status === "failed") {
          setReviewView({ kind: "failed", message: result.outcome.message,
            guidance: "Try running the review again.", coverage: snapshotForFailure ? reviewFailureCoverage(snapshotForFailure) : [] });
        } else if (result.status === "ordinary-mismatch") {
          setReviewView({ kind: "failed", message: "The local review returned an unmatched saved source. Your manuscript was not changed.",
            guidance: "Try running the review again." });
        } else setReviewView({ kind: "stopped" });
        return;
      }
      const displayed: Extract<ReviewRunView, { kind: "report" }> = {
        kind: "report", report: result.report, freshness: { status: "checking", cancellableRun: true },
        editorialMetrics: { outcome: result.editorialMetrics, freshness: { status: "checking" } }
      };
      setReviewView(displayed);
      try {
        const fresh = await must(bridge.books.open(bookId));
        if (!current()) return;
        if (fresh.book.id !== bookId) throw new Error("The saved review could not confirm the current book.");
        const snapshot = reviewSourceSnapshotFromBookDetail(fresh, new Date().toISOString());
        runController.current = null;
        retireEditorial();
        setReviewView(withReviewDisplayFreshness(displayed, reviewReportFreshness(result.report, snapshot),
          { kind: "checked", source: snapshot, expectedOutcome: result.editorialMetrics }));
      } catch {
        if (!current()) return;
        runController.current = null;
        retireEditorial();
        setReviewView(withReviewDisplayFreshness(displayed, { status: "unavailable", reason: "read" },
          { kind: "unavailable", reason: "read" }));
      }
    } catch {
      if (!current()) return;
      runController.current = null;
      retireEditorial();
      setReviewView({ kind: "failed", message: "The saved local review could not finish. Your manuscript was not changed.",
        guidance: "Try running the review again." });
    }
  }, [bookId, closeReview, editorialGate, readEditorialOwner, retireEditorial]);

  const requestEditorialMetrics = useCallback((view: Extract<ReviewRunView, { kind: "report" }>, request: Readonly<EditorialMetricsRequest>) => {
    const committed = committedEditorialReport.current;
    if (!committed || committed.view !== view || committed.owner.generation !== reviewGeneration.current ||
      committed.owner.visit !== requestWorkspaceVisit.current || committed.owner.bridge !== window.studio ||
      committed.owner.bookId !== shownBookId.current || committed.owner.libraryRoot !== shownLibraryRoot.current ||
      view.freshness.status === "checking" || view.editorialMetrics?.freshness.status === "checking") return;
    invalidateReview();
    const owner = Object.freeze({ ...committed.owner, generation: reviewGeneration.current });
    editorialOwner.current = owner;
    const ticket = editorialGate.begin(owner, request);
    if (!ticket) { retireEditorial(); return; }
    editorialTicket.current = ticket;
    const live = editorRef.current?.getStatus() ?? status;
    if (live.kind === "saved") void confirmEditorialSave("save", live);
    else setReviewView({ kind: "choice" });
  }, [confirmEditorialSave, editorialGate, invalidateReview, retireEditorial, status]);

  /**
   * Spec 034 T006: a review reads only saved chapter text. The dialog offers the normal save
   * path or cancel; analysis starts only after a confirmed save and a fresh snapshot re-read.
   * Cancel leaves pending text untouched and never flushes.
   */
  const confirmReviewSave = useCallback(
    async (decision: "save" | "cancel", currentStatus: SaveStatus) => {
      if (decision === "cancel") {
        closeReview();
        return;
      }
      invalidateReview();
      const visit = requestWorkspaceVisit.current, bridge = window.studio;
      if (!visit) { setReviewView({ kind: "stopped" }); return; }
      setReviewView({ kind: "saving" });
      const generation = reviewGeneration.current;
      const current = () => {
        if (generation !== reviewGeneration.current || shownBookId.current !== bookId || shownLibraryRoot.current !== libraryRoot)
          return false;
        if (requestWorkspaceVisit.current === visit && window.studio === bridge) return true;
        setReviewView({ kind: "stopped" });
        return false;
      };
      try {
        // The gate confirms the save; the cancellable analysis reads its own fresh snapshot.
        const result = await runAfterReviewSave(
          currentStatus,
          decision,
          () => editorRef.current?.flush() ?? Promise.resolve(currentStatus),
          async () => {}
        );
        if (!current()) return;
        if (result.status === "ready") await startAnalysis({ visit, bridge });
        else if (result.status === "blocked") setReviewView({ kind: "blocked", saveStatus: result.saveStatus });
        else closeReview();
      } catch (error) {
        if (!current()) return;
        onNotice(error);
        closeReview();
      }
    },
    [bookId, libraryRoot, onNotice, closeReview, startAnalysis, invalidateReview]
  );

  const openReview = useCallback(() => {
    invalidateReview(false, reviewView.kind === "report");
    setReviewOpen(true);
    // Read the live buffer status: the mirrored state can lag a fast keystroke by an effect.
    const live = editorRef.current?.getStatus() ?? status;
    if (reviewView.kind === "report") {
      // A source read cannot repair a worker's invalid occurrence. Keep the result unavailable
      // until a new run, including across close/reopen.
      if (reviewView.freshness.status === "unavailable" && reviewView.freshness.reason === "evidence") return;
      const generation = reviewGeneration.current;
      const visit = requestWorkspaceVisit.current, bridge = window.studio;
      const expectedOutcome = reviewView.editorialMetrics?.outcome;
      const retainsMetrics = expectedOutcome !== undefined;
      const sameRun = () => generation === reviewGeneration.current &&
        shownBookId.current === bookId && shownLibraryRoot.current === libraryRoot;
      const belongsToCheck = (view: ReviewGateView | ReviewRunView): view is Extract<ReviewRunView, { kind: "report" }> =>
        sameRun() && view.kind === "report" && view.report === reviewView.report &&
        retainsEditorialMetricsOutcome(view.editorialMetrics, expectedOutcome);
      const ownerCurrent = () => sameRun() && (!retainsMetrics ||
        (visit !== null && requestWorkspaceVisit.current === visit && window.studio === bridge));
      const current = () => {
        if (ownerCurrent()) return true;
        if (sameRun()) {
          // A retained metric check must not borrow a replacement bridge or leave
          // its checking indicator waiting after owner loss.
          setReviewView((view) => belongsToCheck(view)
            ? withReviewDisplayFreshness(view, { status: "unavailable", reason: "read" }, { kind: "unavailable", reason: "read" }) : view);
        }
        return false;
      };
      // The report is run-local; re-check it against the current saved chapters on every open.
      setReviewView((view) => belongsToCheck(view)
        ? ownerCurrent()
          ? withReviewDisplayFreshness(view, { status: "checking", cancellableRun: false }, { kind: "checking" })
          : withReviewDisplayFreshness(view, { status: "unavailable", reason: "read" }, { kind: "unavailable", reason: "read" })
        : view);
      void (async () => {
        try {
          if (!current()) return;
          const fresh = await must(bridge.books.open(bookId));
          if (!current()) return;
          if (retainsMetrics && fresh.book.id !== bookId) throw new Error("The saved review could not confirm the current book.");
          const snapshot = reviewSourceSnapshotFromBookDetail(fresh, new Date().toISOString());
          const freshness = reviewReportFreshness(reviewView.report, snapshot);
          setReviewView((view) => belongsToCheck(view)
            ? ownerCurrent()
              ? withReviewDisplayFreshness(view, freshness, { kind: "checked", source: snapshot, expectedOutcome })
              : withReviewDisplayFreshness(view, { status: "unavailable", reason: "read" }, { kind: "unavailable", reason: "read" })
            : view);
        } catch (error) {
          if (!current()) return;
          onNotice(error);
          setReviewView((view) => belongsToCheck(view)
            ? withReviewDisplayFreshness(view, { status: "unavailable", reason: "read" }, { kind: "unavailable", reason: "read" }) : view);
        }
      })();
      return;
    }
    // A clean buffer skips the choice and goes straight to the save confirmation.
    if (live.kind === "saved") void confirmReviewSave("save", live);
    else setReviewView({ kind: "choice" });
  }, [status, reviewView, bookId, libraryRoot, onNotice, confirmReviewSave, invalidateReview]);

  /** Start over the current saved chapters, keeping the previous report until the new run lands. */
  const runAgain = useCallback(() => {
    invalidateReview();
    const live = editorRef.current?.getStatus() ?? status;
    if (live.kind === "saved") void confirmReviewSave("save", live);
    else setReviewView({ kind: "choice" });
  }, [status, confirmReviewSave, invalidateReview]);

  const cancelRun = useCallback(() => {
    invalidateReview();
    setReviewView({ kind: "stopped" });
  }, [invalidateReview]);

  const malformedEvidence = useCallback((lifetime: number) => {
    // A deferred effect from an old report must not hide a newer run's Cancel control.
    if (lifetime !== reportLifetime.current) return;
    invalidateReview();
    setReviewView((current) => ({ kind: "failed", message: "The local review worker returned an invalid result. Your saved manuscript was not changed.",
      guidance: "Try running the review again. If it still fails, reopen the studio and try again.",
      coverage: current.kind === "report" ? reviewFailureCoverage(current.report.source) : [] }));
  }, [invalidateReview]);

  /**
   * Spec 034 T012: open a finding's exact saved span only while the report is current. A
   * changed source marks the report stale instead of selecting a different passage.
   */
  const navigateToEvidence = useCallback(
    async (findingId: string, evidenceIndex: number) => {
      if (reviewView.kind !== "report" || reviewView.freshness.status !== "current") return;
      const previousEditorial = committedEditorialReport.current;
      const workspaceVisit = requestWorkspaceVisit.current, reviewBridge = window.studio;
      invalidateReview(true);
      const controller = new AbortController();
      const generation = reviewGeneration.current;
      const isCurrent = () => !controller.signal.aborted && generation === reviewGeneration.current &&
        shownBookId.current === bookId && shownLibraryRoot.current === libraryRoot;
      const report = reviewView.report;
      const origin = editorRef.current;
      const visit = origin?.getEvidenceSnapshot();
      const unavailable = () => onNotice(new Error("That passage cannot be selected while the editor has unsaved changes or is busy. Save or finish editing and try again."));
      if (!origin || !visit) {
        // The refused navigation may leave the exact same visible report object.
        // Commit a replacement display identity so the owner effect can capture
        // the new generation, without reusing the retired callback/owner.
        if (previousEditorial?.view === reviewView &&
          previousEditorial.owner.generation + 1 === generation &&
          previousEditorial.owner.visit === workspaceVisit && previousEditorial.owner.bridge === reviewBridge &&
          previousEditorial.owner.bookId === bookId && previousEditorial.owner.libraryRoot === libraryRoot) {
          setReviewView((displayed) => isCurrent() && committedEditorialReport.current === previousEditorial &&
            requestWorkspaceVisit.current === workspaceVisit && window.studio === reviewBridge &&
            displayed === reviewView ? { ...displayed } : displayed);
        }
        unavailable();
        return;
      }
      runController.current = controller;
      // The ordinary occurrence check cannot verify the optional metric source.
      // Retain its run-local outcome but withhold freshness until a checked reopen.
      setReviewView(withReviewDisplayFreshness(reviewView, { status: "checking", cancellableRun: false }, { kind: "unavailable", reason: "evidence" }));
      const evidenceUnavailable = () => {
        setReviewView((view) => isCurrent() && view.kind === "report" && view.report === report
          ? withReviewDisplayFreshness(view, { status: "unavailable", reason: "evidence" }, { kind: "unavailable", reason: "evidence" }) : view);
        onNotice(new Error("That passage could not be verified for this finding. Run the review again for current results."));
      };
      try {
        let fresh = await must(window.studio.books.open(bookId));
        if (!isCurrent()) return;
        let snapshot = reviewSourceSnapshotFromBookDetail(fresh, new Date().toISOString());
        let navigation = revalidateReviewEvidence(report, snapshot, findingId, evidenceIndex);
        if (navigation.status === "ready") {
          const finding = report.findings.find((item) => item.id === findingId);
          const span = navigation.evidence;
          const source = snapshot.chapters.find((item) => item.status === "saved" && item.chapterId === span.chapterId);
          if (!finding || finding.metricId !== REPETITION_VERSION || source?.status !== "saved") { evidenceUnavailable(); return; }
          // Only this selected claim is normalized, in a disposable worker. No whole-report
          // occurrence traversal or native NFC is allowed on the UI thread.
          const verified = await verifyRepetitionInWorker({ body: source.body, label: finding.label,
            startOffset: span.startOffset, endOffset: span.endOffset }, controller.signal);
          if (!isCurrent()) return;
          if (verified.status !== "complete" || !verified.value) { evidenceUnavailable(); return; }
          // Normalization can take arbitrarily long. Re-read after it, before touching the editor;
          // the worker's answer confers neither current saved-source nor live-editor authority.
          fresh = await must(window.studio.books.open(bookId));
          if (!isCurrent()) return;
          snapshot = reviewSourceSnapshotFromBookDetail(fresh, new Date().toISOString());
          navigation = revalidateReviewEvidence(report, snapshot, findingId, evidenceIndex);
          if (navigation.status === "ready" && fresh.chapters.find((item) => item.id === span.chapterId)?.content !== source.body) {
            evidenceUnavailable(); return;
          }
        }
        if (navigation.status === "ready") {
          setReviewView((view) => isCurrent() && view.kind === "report" && view.report === report
            ? withReviewDisplayFreshness(view, { status: "current" }, { kind: "unavailable", reason: "evidence" }) : view);
          const chapter = fresh.chapters.find((item) => item.id === navigation.evidence.chapterId);
          if (!chapter || editorRef.current !== origin || !origin.isEvidenceCurrent(visit)) { unavailable(); return; }
          const sameChapter = visit.chapterId === chapter.id;
          const selection: EditorSelection & { chapterId: string } = {
            chapterId: chapter.id,
            start: navigation.evidence.startOffset,
            end: navigation.evidence.endOffset,
            source: { libraryId: libraryRoot, bookId, chapterId: chapter.id, version: chapter.version,
              rawHash: chapter.hash, savedBody: chapter.content },
            ...(sameChapter ? { visit } : {}),
            isCurrent,
            onResult: (applied) => {
              if (!isCurrent()) return;
              setEvidenceSelection(null);
              if (applied) { setReviewOpen(false); reviewGeneration.current++; reportLifetime.current++; }
              else unavailable();
            }
          };
          if (sameChapter) setEvidenceSelection(selection);
          else setPendingEvidenceSwitch({ origin, visit, chapter, selection, unavailable });
          return;
        }
        if (navigation.status === "stale") {
          setReviewView((view) => isCurrent() && view.kind === "report" && view.report === report
            ? withReviewDisplayFreshness(view, navigation, { kind: "unavailable", reason: "evidence" }) : view);
          return;
        }
        evidenceUnavailable();
      } catch (error) {
        if (!isCurrent()) return;
        setReviewView((view) => isCurrent() && view.kind === "report" && view.report === report
          ? withReviewDisplayFreshness(view, { status: "unavailable", reason: "read" }, { kind: "unavailable", reason: "read" }) : view);
        onNotice(error);
      } finally {
        if (runController.current === controller) runController.current = null;
      }
    },
    [reviewView, bookId, libraryRoot, onNotice, invalidateReview]
  );

  /**
   * Spec 039 T004: re-read the exact saved chapter, compare the checked current source, then select
   * only the citation's exact current UTF-16 span through the existing editor seam. No write, flush,
   * save, provider retry or provider start is reachable here.
   */
  const navigateToReaderEvidence = useCallback(
    async ({ run, citation, signal }: { run: ReaderRun; citation: Citation; signal: AbortSignal }): Promise<ReaderNavigationResult> => {
      if (signal.aborted) return "unavailable";
      const generation = ++readerNavigationGeneration.current;
      let done = false;
      let resolve!: (result: ReaderNavigationResult) => void;
      let abort: (() => void) | null = null;
      const outcome = new Promise<ReaderNavigationResult>((yes) => { resolve = yes; });
      const finish = (result: ReaderNavigationResult) => {
        if (done) return;
        done = true;
        if (abort) signal.removeEventListener("abort", abort);
        if (readerNavigation.current?.finish === finish) readerNavigation.current = null;
        resolve(result);
      };
      readerNavigation.current = { finish };
      abort = () => {
        if (generation !== readerNavigationGeneration.current) return;
        setReaderCitationSelection(null);
        setPendingReaderCitationSwitch((current) => current?.settle === finish ? null : current);
        finish("unavailable");
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      const isCurrent = () => !signal.aborted && generation === readerNavigationGeneration.current &&
        shownBookId.current === bookId && shownLibraryRoot.current === libraryRoot;
      setEvidenceSelection(null);
      setPendingEvidenceSwitch(null);
      approvedEvidenceSwitch.current = null;
      const origin = editorRef.current;
      const visit = origin?.getEvidenceSnapshot();
      if (!origin) { finish("unavailable"); return outcome; }
      if (!visit) { finish("stale"); return outcome; }
      try {
        const fresh = await must(window.studio.books.open(bookId));
        if (!isCurrent()) { finish("unavailable"); return outcome; }
        const sources = readerCurrentSources(run.envelope, fresh, new Date().toISOString());
        const navigation = reviewCitationNavigation(run.envelope, citation, sources);
        if (navigation.status === "stale") { finish("stale"); return outcome; }
        if (navigation.status !== "ready") { finish("unavailable"); return outcome; }
        if (citation.kind !== "chapter") { finish("unavailable"); return outcome; }
        const chapter = fresh.chapters.find((item) => item.id === citation.identity.chapterId);
        if (!chapter) { finish("unavailable"); return outcome; }
        if (chapter.version !== citation.identity.version || chapter.hash !== citation.identity.hash ||
            chapter.content.slice(citation.start, citation.end) !== citation.quote) {
          finish("stale");
          return outcome;
        }
        if (editorRef.current !== origin || !origin.isEvidenceCurrent(visit)) { finish("stale"); return outcome; }
        const sameChapter = visit.chapterId === chapter.id;
        const selection: EditorSelection & { chapterId: string } = {
          chapterId: chapter.id,
          start: citation.start,
          end: citation.end,
          source: { libraryId: libraryRoot, bookId, chapterId: chapter.id, version: chapter.version,
            rawHash: chapter.hash, savedBody: chapter.content },
          ...(sameChapter ? { visit } : {}),
          isCurrent,
          onResult: (applied) => {
            if (!isCurrent()) {
              setReaderCitationSelection((current) => current === selection ? null : current);
              finish("unavailable");
              return;
            }
            setReaderCitationSelection(null);
            finish(applied ? "selected" : "stale");
          }
        };
        if (sameChapter) setReaderCitationSelection(selection);
        else setPendingReaderCitationSwitch({ origin, visit, chapter, selection, settle: finish });
        return outcome;
      } catch {
        finish("unavailable");
        return outcome;
      }
    },
    [bookId, libraryRoot]
  );

  /**
   * 034 T019: re-read the exact book once, prove the retained citation still names the same saved
   * chapter version/raw hash and exact quote, then select that UTF-16 span through the existing
   * 039 reader-citation seam. A changed source, cross-book citation or dirty editor refuses; this
   * path never flushes, saves, writes a record or calls a provider.
   */
  const navigateToSavedEvidence = useCallback(
    async ({ report, findingId, evidenceIndex, signal }: {
      report: SavedReview; findingId: string; evidenceIndex: number; signal: AbortSignal;
    }): Promise<ReaderNavigationResult> => {
      if (signal.aborted) return "unavailable";
      if (report.record.owner.bookId !== bookId) return "unavailable";
      if (shownBookId.current !== bookId || shownLibraryRoot.current !== libraryRoot) return "unavailable";
      // Last click wins: retire any in-flight reader navigation and competing 034 selection.
      settleReaderNavigation("unavailable");
      setEvidenceSelection(null);
      setPendingEvidenceSwitch(null);
      approvedEvidenceSwitch.current = null;
      const generation = ++readerNavigationGeneration.current;
      let done = false;
      let resolve!: (result: ReaderNavigationResult) => void;
      let abort: (() => void) | null = null;
      const outcome = new Promise<ReaderNavigationResult>((yes) => { resolve = yes; });
      const finish = (result: ReaderNavigationResult) => {
        if (done) return;
        done = true;
        if (abort) signal.removeEventListener("abort", abort);
        if (readerNavigation.current?.finish === finish) readerNavigation.current = null;
        resolve(result);
      };
      readerNavigation.current = { finish, saved: true };
      abort = () => {
        if (generation !== readerNavigationGeneration.current) return;
        setReaderCitationSelection(null);
        setPendingReaderCitationSwitch((current) => current?.settle === finish ? null : current);
        finish("unavailable");
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      const isCurrent = () => !signal.aborted && generation === readerNavigationGeneration.current &&
        shownBookId.current === bookId && shownLibraryRoot.current === libraryRoot;
      const origin = editorRef.current;
      const visit = origin?.getEvidenceSnapshot();
      // Dirty, busy or unmounted editor: refuse without flushing, saving or switching chapters.
      if (!origin || !visit) { finish("stale"); return outcome; }
      try {
        const fresh = await must(window.studio.books.open(bookId));
        if (!isCurrent()) { finish("unavailable"); return outcome; }
        const navigation = savedCitationNavigation({
          report: report.record, findingId, evidenceIndex, openBookId: bookId, current: fresh
        });
        if (navigation.status === "stale") { finish("stale"); return outcome; }
        const evidence = navigation.evidence;
        if (navigation.status !== "ready" || !evidence || evidence.citation.kind !== "chapter") {
          finish("unavailable");
          return outcome;
        }
        const citation = evidence.citation;
        const chapter = fresh.chapters.find((item) => item.id === citation.identity.chapterId);
        if (!chapter) { finish("unavailable"); return outcome; }
        if (editorRef.current !== origin || !origin.isEvidenceCurrent(visit)) { finish("stale"); return outcome; }
        const sameChapter = visit.chapterId === chapter.id;
        const selection: EditorSelection & { chapterId: string } = {
          chapterId: chapter.id,
          start: citation.start,
          end: citation.end,
          source: { libraryId: libraryRoot, bookId, chapterId: chapter.id, version: chapter.version,
            rawHash: chapter.hash, savedBody: chapter.content },
          ...(sameChapter ? { visit } : {}),
          isCurrent,
          onResult: (applied) => {
            if (!isCurrent()) {
              setReaderCitationSelection((current) => current === selection ? null : current);
              finish("unavailable");
              return;
            }
            setReaderCitationSelection(null);
            finish(applied ? "selected" : "stale");
          }
        };
        if (sameChapter) setReaderCitationSelection(selection);
        else setPendingReaderCitationSwitch({ origin, visit, chapter, selection, settle: finish });
        return outcome;
      } catch {
        finish("unavailable");
        return outcome;
      }
    },
    [bookId, libraryRoot, settleReaderNavigation]
  );

  /**
   * 039 T016: resolve one stored suggestion into the pure contract's preview. The local editor check
   * runs before any report read; the report is re-read and must equal the panel snapshot; the stored
   * key is matched against the fresh evidence; the chapter is re-read and must equal the captured
   * base; then `prepareSuggestion` is the only readiness decision. No write happens here.
   */
  const resolveSuggestionPreview = useCallback(
    async (
      input: {
        report: SavedReview;
        scope: ReviewRecordScope;
        api: ReviewRecordApi;
        findingId: string;
        citationKey: string;
        replacement: string;
        signal: AbortSignal;
        epoch: number;
      },
      retained?: { expectation: SuggestionDialog["expectation"]; editorExpected: ReviewApplyExpectation }
    ): Promise<SuggestionPreparation> => {
      const refused = (code: SuggestionRefusal): SuggestionPreparation => ({ status: "refused", code });
      const stillCurrent = () => !input.signal.aborted && input.epoch === reviewApplyEpoch.current;
      if (!stillCurrent()) return refused("citation-unavailable");
      if (!retained && suggestionBusy.current) return refused("target-pending");
      const origin = editorRef.current;
      const facts = origin?.getReviewSnapshot();
      if (!origin || !facts) return refused("target-unmounted");
      if (facts.identity.bookId !== bookId) return refused("target-unmounted");
      if (facts.composing) return refused("target-composing");
      if (facts.held) return refused("target-held");
      if (facts.pending || facts.clean !== true || facts.draftPresent || status.kind === "conflict") {
        return refused("target-pending");
      }
      let read: Awaited<ReturnType<ReviewRecordApi["read"]>>;
      try { read = await input.api.read(input.scope, input.report.record.id, input.report.hash); }
      catch { return refused("citation-unavailable"); }
      if (!stillCurrent()) return refused("stale-source");
      if (!read.ok) return refused("report-mismatch");
      if (read.data.hash !== input.report.hash || read.data.rawJson !== input.report.rawJson) {
        return refused("report-mismatch");
      }
      const report = read.data;
      const finding = report.record.findings.find((item) => item.findingId === input.findingId);
      if (!finding || !finding.suggestion ||
          finding.suggestion.citationKey !== input.citationKey ||
          finding.suggestion.replacement !== input.replacement) {
        return refused("citation-unavailable");
      }
      const matches = finding.evidence
        .map((item, evidenceIndex) => ({ item, evidenceIndex }))
        .filter(({ item }) => citationKeyOf(item.citation) === input.citationKey);
      if (matches.length === 0) return refused("citation-unavailable");
      if (matches.length > 1) {
        const first = JSON.stringify(matches[0]?.item.citation);
        if (matches.some(({ item }) => JSON.stringify(item.citation) !== first)) return refused("ambiguous-match");
      }
      const match = matches[0];
      if (!match) return refused("citation-unavailable");
      const citation = match.item.citation;
      if (citation.kind !== "chapter") return refused("chapter-not-open");
      if (citation.identity.bookId !== bookId) return refused("report-foreign");
      if (citation.identity.chapterId !== facts.identity.chapterId) return refused("chapter-not-open");
      if (citation.identity.version !== facts.identity.version || citation.identity.hash !== facts.identity.hash) {
        return refused("stale-source");
      }
      let detail: Awaited<ReturnType<typeof window.studio.books.open>>;
      try { detail = await window.studio.books.open(bookId); }
      catch { return refused("citation-unavailable"); }
      if (!stillCurrent()) return refused("stale-source");
      if (!detail.ok) return refused("citation-unavailable");
      const chapter = detail.data.chapters.find((item) => item.id === citation.identity.chapterId);
      if (!chapter || chapter.version !== facts.identity.version || chapter.hash !== facts.identity.hash ||
          chapter.content !== facts.body) {
        return refused("stale-source");
      }
      const span = {
        runId: report.record.id,
        findingId: finding.findingId,
        evidenceId: `e${match.evidenceIndex}`,
        spanId: "full",
        category: finding.category,
        from: citation.start,
        to: citation.end,
        quote: citation.quote
      };
      const source = {
        bookId,
        chapterId: facts.identity.chapterId,
        version: facts.identity.version,
        hash: facts.identity.hash,
        body: facts.body,
        state: "clean" as const,
        viewGeneration: input.epoch,
        sourceEpoch: facts.sourceEpoch,
        draftPresent: facts.draftPresent
      };
      const expectation = retained?.expectation ?? {
        version: citation.identity.version,
        hash: citation.identity.hash,
        viewGeneration: input.epoch,
        sourceEpoch: facts.sourceEpoch,
        evidenceKey: inlineSpanKey(span),
        reportHash: report.hash
      };
      const findingDigest = await suggestionDigest(finding.findingId);
      if (!stillCurrent()) return refused("stale-source");
      const useKey = `saved:${report.hash.slice(0, 16)}:${findingDigest.slice(0, 24)}`;
      const prepared = prepareSuggestion({ source, span, replacement: input.replacement, expectation, useKey });
      if (prepared.status !== "prepared") return refused(prepared.code);
      return {
        status: "ready",
        dialog: {
          report,
          scope: input.scope,
          api: input.api,
          findingId: finding.findingId,
          citationKey: input.citationKey,
          replacement: input.replacement,
          preview: prepared.preview,
          expectation,
          editorExpected: retained?.editorExpected ?? {
            body: facts.body,
            revision: facts.revision,
            version: facts.identity.version,
            rawHash: facts.identity.hash,
            viewGeneration: facts.viewGeneration,
            sourceEpoch: facts.sourceEpoch
          },
          reportHash: report.hash,
          chapterId: facts.identity.chapterId,
          chapterOrdinal: chapter.order
        }
      };
    },
    [bookId, status.kind]
  );

  const closeWindowOnSelectedEvidence = useCallback((tool: "reader" | "saved", epoch: number, result: ReaderNavigationResult): ReaderNavigationResult => {
    if (result !== "selected" || currentTool.current !== tool || toolEpoch.current !== epoch) return result;
    const editor = editorRef.current;
    const snapshot = editor?.getEvidenceSnapshot();
    if (!editor || !snapshot) return result;
    toolEditorFocus.current = { editor, snapshot };
    toolCloseKind.current = "evidence";
    toolCloseEpoch.current = ++toolEpoch.current;
    setToolWindow(null);
    return result;
  }, []);
  const navigateFromReaderWindow: typeof navigateToReaderEvidence = useCallback(async (input) => {
    if (currentTool.current !== "reader") return "unavailable";
    const epoch = toolEpoch.current;
    const result = await navigateToReaderEvidence(input);
    return closeWindowOnSelectedEvidence("reader", epoch, result);
  }, [navigateToReaderEvidence, closeWindowOnSelectedEvidence]);
  const navigateFromSavedWindow: typeof navigateToSavedEvidence = useCallback(async (input) => {
    if (currentTool.current !== "saved") return "unavailable";
    const epoch = toolEpoch.current;
    const result = await navigateToSavedEvidence(input);
    return closeWindowOnSelectedEvidence("saved", epoch, result);
  }, [navigateToSavedEvidence, closeWindowOnSelectedEvidence]);

  const previewReviewSuggestion = useCallback(
    async (input: {
      report: SavedReview;
      scope: ReviewRecordScope;
      api: ReviewRecordApi;
      findingId: string;
      citationKey: string;
      replacement: string;
      signal: AbortSignal;
    }): Promise<{ status: "opened" } | { status: "refused"; code: SuggestionRefusal }> => {
      if (input.signal.aborted || currentTool.current !== "saved") return { status: "refused", code: "citation-unavailable" };
      const windowEpoch = toolEpoch.current;
      if (suggestionBusy.current) return { status: "refused", code: "target-pending" };
      const epoch = reviewApplyEpoch.current + 1;
      reviewApplyEpoch.current = epoch;
      const prepared = await resolveSuggestionPreview({ ...input, epoch });
      if (input.signal.aborted || currentTool.current !== "saved" || toolEpoch.current !== windowEpoch) return { status: "refused", code: "citation-unavailable" };
      if (epoch !== reviewApplyEpoch.current) return { status: "refused", code: "stale-source" };
      if (prepared.status === "refused") return prepared;
      const prior = settlementLedger.current.get(prepared.dialog.preview.useKey);
      if (prior === undefined || prior === "prepared") {
        settlementLedger.current.set(prepared.dialog.preview.useKey, "prepared");
      }
      suggestionGeneration.current += 1;
      pendingSuggestionReceipt.current = null;
      setSuggestionDialog(prepared.dialog);
      setSuggestionPhase("preview");
      setSuggestionMessage("");
      return { status: "opened" };
    },
    [resolveSuggestionPreview]
  );

  const closeSuggestion = useCallback(() => {
    if (suggestionPhase === "applying" || suggestionPhase === "saving") return;
    suggestionGeneration.current += 1;
    pendingSuggestionReceipt.current = null;
    suggestionBusy.current = false;
    const editor = editorRef.current;
    const snapshot = editor?.getEvidenceSnapshot();
    const caret = suggestionDialog ? suggestionDialog.preview.edit.from + suggestionDialog.replacement.length : null;
    suggestionEditorFocus.current = suggestionPhase === "receipt" && currentTool.current === "saved" && editor && snapshot &&
      suggestionDialog && snapshot.chapterId === suggestionDialog.chapterId && snapshot.body === suggestionDialog.preview.resultingBody &&
      snapshot.selection.anchor === caret && snapshot.selection.head === caret ? { editor, snapshot, epoch: toolEpoch.current } : null;
    setSuggestionDialog(null);
    setSuggestionPhase("preview");
    setSuggestionMessage("");
  }, [suggestionPhase, suggestionDialog]);

  const applySuggestion = useCallback(async () => {
    const dialog = suggestionDialog;
    if (!dialog || suggestionBusy.current || suggestionPhase === "applying" || suggestionPhase === "saving") return;
    const generation = ++suggestionGeneration.current;
    const isCurrent = () => generation === suggestionGeneration.current && renderedSuggestionVisit.current === suggestionVisit;
    suggestionBusy.current = true;
    setSuggestionPhase("applying");
    setSuggestionMessage("Applying the exact replacement…");
    try {
      const ledgerState = settlementLedger.current.get(dialog.preview.useKey);
      if (ledgerState === "applied" || ledgerState === "settled") {
        setSuggestionPhase("refused");
        setSuggestionMessage(suggestionRefusalMessage("duplicate-apply"));
        return;
      }
      if (ledgerState === "uncertain") {
        setSuggestionPhase("refused");
        setSuggestionMessage(suggestionRefusalMessage("invalid-outcome"));
        return;
      }
      const controller = new AbortController();
      const prepared = await resolveSuggestionPreview({
        report: dialog.report,
        scope: dialog.scope,
        api: dialog.api,
        findingId: dialog.findingId,
        citationKey: dialog.citationKey,
        replacement: dialog.replacement,
        signal: controller.signal,
        epoch: dialog.expectation.viewGeneration
      }, { expectation: dialog.expectation, editorExpected: dialog.editorExpected });
      if (!isCurrent()) return;
      if (prepared.status === "refused") {
        setSuggestionPhase("refused");
        setSuggestionMessage(suggestionRefusalMessage(prepared.code));
        return;
      }
      const origin = editorRef.current;
      if (!origin) {
        setSuggestionPhase("refused");
        setSuggestionMessage(suggestionRefusalMessage("target-unmounted"));
        return;
      }
      const caret = {
        anchor: prepared.dialog.preview.edit.from + prepared.dialog.replacement.length,
        head: prepared.dialog.preview.edit.from + prepared.dialog.replacement.length
      };
      const applied = origin.applyExactReplacement(
        dialog.editorExpected, prepared.dialog.preview.resultingBody, caret
      );
      if (!isCurrent()) return;
      if (!applied) {
        const latest = origin.getReviewSnapshot();
        const code: SuggestionRefusal = latest?.composing ? "target-composing"
          : latest?.held ? "target-held"
            : latest && (latest.pending || latest.clean !== true || latest.draftPresent) ? "target-pending"
              : "stale-source";
        setSuggestionPhase("refused");
        setSuggestionMessage(suggestionRefusalMessage(code));
        return;
      }
      const editGeneration = origin.getTextEditGeneration();
      settlementLedger.current.set(dialog.preview.useKey, "applied");
      setSuggestionPhase("saving");
      setSuggestionMessage("Saving the replacement through the ordinary chapter save…");
      const flushResult = await origin.flush();
      if (!isCurrent()) return;
      const priorUseKeys = [...settlementLedger.current.entries()]
        .filter(([key, state]) => key !== dialog.preview.useKey && state !== "prepared")
        .map(([key]) => key);
      let outcome: unknown;
      if (flushResult.kind === "conflict") outcome = { kind: "conflict" };
      else if (flushResult.kind === "error") outcome = { kind: "failed" };
      else if (flushResult.kind !== "saved") outcome = { kind: "uncertain" };
      else {
        let read: Awaited<ReturnType<typeof window.studio.books.open>> | null = null;
        try { read = await window.studio.books.open(bookId); } catch { read = null; }
        const chapter = read?.ok ? read.data.chapters.find((item) => item.id === dialog.chapterId) : undefined;
        outcome = chapter
          ? { kind: "saved", version: chapter.version, hash: chapter.hash, body: chapter.content }
          : { kind: "uncertain" };
      }
      if (!isCurrent()) return;
      const receipt = settleSuggestion(dialog.preview, outcome, priorUseKeys);
      settlementLedger.current.set(
        dialog.preview.useKey, receipt.claim === "text-saved" ? "settled" : "uncertain"
      );
      if (receipt.claim === "text-saved") {
        setSuggestionPhase("receipt");
        setSuggestionMessage(`Replacement saved · Chapter ${dialog.chapterOrdinal} · version ${receipt.version} · review report is unchanged.`);
      } else if (receipt.status === "conflict") {
        setSuggestionPhase("conflict");
        setSuggestionMessage("The chapter changed during save. The replacement was not saved to the chapter; your text was kept as a separate copy.");
      } else if (receipt.status === "uncertain") {
        setSuggestionPhase("error");
        setSuggestionMessage("The replacement may not have been saved. Reload the chapter to confirm before Undo or another save. Undo returns the editor to your pre-apply text and can overwrite a replacement that actually landed if you save. The ordinary editor may retry while text remains unsaved.");
      } else if (receipt.status === "failed") {
        setSuggestionPhase("error");
        if (flushResult.kind === "error" && origin === editorRef.current &&
            origin.getTextEditGeneration() === editGeneration && origin.getStatus().kind !== "conflict") {
          pendingSuggestionReceipt.current = { generation, visit: suggestionVisit, editGeneration, bookId, origin, dialog, priorUseKeys, checking: false };
        }
        setSuggestionMessage("The replacement save failed. Your text was kept. The ordinary editor may retry while text remains unsaved. Reload the chapter to confirm before Undo or another save.");
      } else {
        setSuggestionPhase("refused");
        setSuggestionMessage(suggestionRefusalMessage(receipt.code));
      }
    } catch {
      if (isCurrent()) {
        setSuggestionPhase("error");
        setSuggestionMessage("The replacement outcome could not be confirmed. The ordinary editor may retry while text remains unsaved. Reload the chapter to confirm before Undo or another save.");
      }
    } finally {
      if (isCurrent()) suggestionBusy.current = false;
    }
  }, [bookId, suggestionDialog, suggestionPhase, resolveSuggestionPreview, suggestionVisit]);

  const onSaved = useCallback((saved: Chapter) => {
    noteHistoryTransition();
    setDetail((current) =>
      current
        ? {
            ...current,
            chapters: current.chapters
              .map((chapter) => (chapter.id === saved.id ? saved : chapter))
              .sort((a, b) => a.order - b.order)
          }
        : current
    );
  }, [noteHistoryTransition]);

  const onSuggestionTextSaved = useCallback((saved: Chapter, submission: { submitted: string; viewGeneration: string; editGeneration: number }) => {
    const pending = pendingSuggestionReceipt.current;
    if (!pending || pending.checking || !pendingSuggestionIsCurrent(pending) ||
        submission.viewGeneration !== pending.dialog.editorExpected.viewGeneration) return;
    pending.checking = true;
    const unconfirmed = () => {
      if (!pendingSuggestionIsCurrent(pending)) return;
      pendingSuggestionReceipt.current = null;
      setSuggestionPhase("error");
      setSuggestionMessage("The replacement outcome remains unconfirmed. Reload the chapter to confirm before Undo or another save.");
    };
    if (submission.editGeneration !== pending.editGeneration ||
        pending.origin.getTextEditGeneration() !== pending.editGeneration || pending.origin.getStatus().kind === "conflict" ||
        saved.id !== pending.dialog.chapterId || saved.content !== pending.dialog.preview.resultingBody ||
        submission.submitted !== pending.dialog.preview.resultingBody) {
      unconfirmed();
      return;
    }
    const exact = { id: saved.id, version: saved.version, hash: saved.hash, content: saved.content };
    setSuggestionMessage("Checking the ordinary save against the saved chapter…");
    void (async () => {
      try {
        const read = await window.studio.books.open(pending.bookId);
        if (!pendingSuggestionIsCurrent(pending)) return;
        const chapter = read.ok && read.data.book.id === pending.bookId ? read.data.chapters.find((item) => item.id === exact.id) : undefined;
        if (pending.origin.getTextEditGeneration() !== pending.editGeneration || pending.origin.getStatus().kind === "conflict" ||
            !chapter || chapter.version !== exact.version || chapter.hash !== exact.hash || chapter.content !== exact.content) {
          unconfirmed();
          return;
        }
        const receipt = settleSuggestion(pending.dialog.preview, { kind: "saved", version: chapter.version, hash: chapter.hash, body: chapter.content }, pending.priorUseKeys);
        if (receipt.claim !== "text-saved") {
          unconfirmed();
          return;
        }
        settlementLedger.current.set(pending.dialog.preview.useKey, "settled");
        pendingSuggestionReceipt.current = null;
        setSuggestionPhase("receipt");
        setSuggestionMessage(`Replacement saved · Chapter ${pending.dialog.chapterOrdinal} · version ${receipt.version} · review report is unchanged.`);
      } catch {
        unconfirmed();
      }
    })();
  }, [pendingSuggestionIsCurrent]);

  const onEditorStatus = useCallback((next: SaveStatus) => {
    noteHistoryTransition();
    setStatus(next);
  }, [noteHistoryTransition]);

  const onEditorStatusProvenance = useCallback((next: SaveStatus, provenance: { viewGeneration: string; editGeneration: number }) => {
    const pending = pendingSuggestionReceipt.current;
    if (pending && pendingSuggestionIsCurrent(pending) &&
        provenance.viewGeneration === pending.dialog.editorExpected.viewGeneration &&
        (next.kind === "conflict" || provenance.editGeneration !== pending.editGeneration)) {
      pendingSuggestionReceipt.current = null;
      setSuggestionPhase("error");
      setSuggestionMessage("The replacement outcome remains unconfirmed. Reload the chapter to confirm before Undo or another save.");
    }
  }, [pendingSuggestionIsCurrent]);

  /**
   * Restore-scoped editor handoff (032 T010). Unlike reloadAfterAgent this never flushes, never
   * holds, and never touches reloadKey — the history visit survives, so the dialog stays open on
   * its status and Undo control. The restored chapter always lands in detail first, in both
   * branches; only a clean editor still based on the pre-restore chapter is remounted onto it.
   * A racing draft keeps its buffer and its undo stack, and its next autosave takes the
   * ordinary conflict path against its pre-restore base.
   */
  const handleHistoryRestored = useCallback((chapter: Chapter) => {
    if (!historyOpenLive.current) return;
    if (chapter.id !== restoredSelectedId.current) return;
    if (historyAdapter.current?.viewId !== historyLive.current.viewId) return;
    const preHash = restoredDetail.current?.chapters.find((entry) => entry.id === chapter.id)?.hash;
    noteHistoryTransition();
    setDetail((current) =>
      current ? { ...current, chapters: current.chapters.map((entry) => (entry.id === chapter.id ? chapter : entry)) } : current
    );
    const editor = editorRef.current;
    if (editor && editor.getStatus().kind === "saved" && editor.getBaseHash() === preHash) {
      clearEditorHistory(chapter.id);
      setEditorReloadKey((key) => key + 1);
    }
  }, [noteHistoryTransition]);

  const displayedReportLifetime = reportLifetime.current;
  const displayedEditorialTicket = editorialTicket.current;
  const wordTotal = detail?.chapters.reduce((total, chapter) => total + chapter.wordCount, 0) ?? 0;
  const conflict = status.kind === "conflict" ? status.conflict : null;
  const incompleteCharacter = status.kind === "error" && status.message === INCOMPLETE_CHAPTER_CHARACTER;
  const visibleStatus: SaveStatus = deletedDraftCurrent ?
    { kind: "error", message: deletedDraftCurrent.outcome === "deleted" ?
      "The chapter was deleted; no saved copy of this draft is confirmed." :
      deletedDraftCurrent.outcome === "unconfirmed" ? "The delete outcome is unconfirmed; no saved copy of this draft is confirmed." :
        "The open chapter could not be confirmed; no saved copy of this draft is confirmed." } : status;

  return (
    <div
      className="window-wash flex h-full flex-col"
      data-testid="workspace-view"
      data-history-view={historyViewId}
      data-short-reading-render={shortRenderCode}
      {...(historyOpen && selected ? { "data-history-revision": historyRevision.current.value } : {})}
      ref={(node) => {
        if (node && historyApi) (node as HTMLElement & { historyApi?: BoundChapterHistoryApi }).historyApi = historyApi;
      }}
    >
      <header
        ref={workspaceHeader}
        tabIndex={-1}
        data-testid="workspace-header"
        className={`titlebar-drag flex h-14 shrink-0 items-center justify-between gap-3 pr-2 pl-3 ${shortLandscape ? "" : "min-[700px]:h-auto min-[700px]:min-h-16 min-[700px]:flex-wrap min-[700px]:gap-x-4 min-[700px]:gap-y-1 min-[700px]:py-1 min-[700px]:pr-4"} ${isMac ? "min-[700px]:pl-[92px]" : "min-[700px]:pl-5"}`}
      >
        <div className={shortLandscape ? "flex min-w-0 flex-1 items-center gap-2" : "flex min-w-0 items-center gap-2 min-[700px]:flex-1"}>
          <Button variant="ghost" size="icon" onClick={() => { if (navigation.allow()) { invalidateReview(); onBack(); } }} aria-label="Back to library" title="Back to library" className="titlebar-no-drag size-11 shrink-0">
            <ChevronLeft size={18} aria-hidden="true" />
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-(length:--text-headline-size) leading-tight font-semibold">{detail?.book.title || "Loading…"}</h1>
            {(shortLandscape || ultrashortCountsCandidate) && selected ? (
              <section className={`tabular truncate text-[11px] text-muted-foreground min-[700px]:text-(length:--text-caption-size) ${!shortLandscape ? "workspace-ultrashort-counts-probe" : ""}`}
                data-testid="workspace-chapter-summary"
                aria-label={detail ? `Saved book total: ${formatCount(detail.chapters.length)} ${pluralize(detail.chapters.length, "chapter")} · ${formatWords(wordTotal)}` : undefined}>
                <p ref={setChapterCountsHeaderTarget} className="truncate" data-testid="workspace-chapter-counts-target" />
                {!shortLandscape && <p className="truncate" data-testid="workspace-chapter-summary-fallback">
                  {detail ? `${formatCount(detail.chapters.length)} ${pluralize(detail.chapters.length, "chapter")} · ${formatWords(wordTotal)}` : "Opening book…"}
                </p>}
              </section>
            ) : (
              <p className="tabular truncate text-[11px] text-muted-foreground min-[700px]:text-(length:--text-caption-size)" data-testid="workspace-chapter-summary">
                {detail ? `${formatCount(detail.chapters.length)} ${pluralize(detail.chapters.length, "chapter")} · ${formatWords(wordTotal)}` : "Opening book…"}
              </p>
            )}
          </div>
        </div>

        <div className={shortLandscape ? "titlebar-no-drag flex shrink-0 items-center gap-2" : "titlebar-no-drag flex shrink-0 items-center gap-2 min-[700px]:max-w-full min-[700px]:flex-wrap min-[700px]:max-[1000px]:contents"}>
          {shortLandscape ? <Button ref={landscapeMenuLauncher} type="button" variant="ghost" size="icon"
            className="titlebar-no-drag min-h-11 min-w-11 shrink-0" aria-label="Open workspace menu"
            aria-haspopup="dialog" aria-expanded={landscapeMenuOpen} data-testid="mobile-workspace-menu"
            onClick={openLandscapeMenu}><MenuIcon size={20} aria-hidden="true" /></Button> : null}
          <span className="titlebar-no-drag workspace-voice-rail flex shrink-0 items-center" data-testid="workspace-voice-rail">
            <span ref={setDictationHeaderTarget} className="flex size-11 shrink-0 items-center justify-center" data-testid="workspace-dictation-target" />
            <span className="size-[52px] shrink-0" data-testid="workspace-ambient-avatar-slot" aria-hidden="true" />
          </span>
          <span
            className="titlebar-no-drag flex min-w-0 items-center gap-1.5 text-(length:--text-caption-size) text-muted-foreground"
            role="status"
            aria-label={statusLabel(visibleStatus)}
            title={visibleStatus.kind === "error" ? statusLabel(visibleStatus) : undefined}
            data-testid="save-status"
          >
            <span
              className={`size-1.5 shrink-0 rounded-full ${
                visibleStatus.kind === "saved"
                  ? "bg-[var(--success)]"
                  : visibleStatus.kind === "conflict" || visibleStatus.kind === "error"
                    ? "bg-[var(--destructive)]"
                    : "bg-[var(--warning)]"
              }`}
              aria-hidden
            />
            <span className="shrink-0 text-(length:--text-caption-2-size) min-[700px]:text-(length:--text-caption-size)">
              {compactStatus(visibleStatus)}
            </span>
            {visibleStatus.kind === "error" && (!incompleteCharacter || deletedDraftCurrent) ? (
              // The reason the library gave; the full sentence, with the retry, is the status's label.
              <span
                className="max-w-[8ch] truncate text-(length:--text-caption-2-size) min-[480px]:max-w-[16ch] min-[700px]:max-w-[34ch] min-[700px]:text-(length:--text-caption-size)"
                data-testid="save-problem"
              >
                · {saveProblem(visibleStatus.message)}
              </span>
            ) : null}
          </span>

          <div
            data-testid="workspace-tool-strip" hidden={shortLandscape}
            className={shortLandscape ? "hidden" : "titlebar-no-drag hidden min-w-0 flex-wrap items-center gap-2 min-[700px]:flex min-[700px]:max-[1000px]:basis-full min-[700px]:max-[1000px]:gap-0! min-[700px]:max-[1000px]:[&>button]:shrink-0 min-[700px]:max-[1000px]:[&>button]:min-h-[var(--touch-target)] min-[700px]:max-[1000px]:[&>button]:min-w-[var(--touch-target)]"}
          >
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSearchOpen(true)}
              aria-label="Search the book"
              title="Search the book"
              data-testid="open-search"
            >
              <Search size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => {
                moreFocusEpoch.current++;
                moreDialogFocus.current = null;
                setBibleMoreEpoch(undefined);
                setBibleOpen(true);
              }}
              aria-label="Notebook"
              title="Notebook"
              data-testid="open-story-bible"
            >
              <BookOpen size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setIllustrationOpen(true)}
              aria-label="Illustration"
              title="Illustration"
              data-testid="open-illustration"
            >
              <ImageIcon size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={openReview}
              aria-label="Review manuscript"
              title="Review manuscript"
              data-testid="review-manuscript"
            >
              <FileSearch size={16} />
            </Button>
            {historyApi && selected ? (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setHistoryOpen(true)}
                aria-label="Chapter history"
                title="Chapter history"
                data-testid="open-chapter-history"
              >
                <History size={16} aria-hidden />
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setFormatOpen(true)}
              aria-label="Format book"
              title="Format book"
              data-testid="format-book"
            >
              <Type size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={(event) => void exportDocx(event.currentTarget)}
              aria-label="Export Word document"
              title="Export Word document"
              data-testid="export-docx"
              disabled={exporting}
            >
              <Download size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={(event) => void exportMarkdown(event.currentTarget)}
              aria-label="Export Markdown"
              title="Export Markdown"
              data-testid="export-markdown"
              disabled={exporting}
            >
              <FileText size={16} />
            </Button>
            <Button variant="ghost" size="icon" onClick={theme.cycle} aria-label={`Theme: ${theme.choice}`} title={`Theme: ${theme.choice}`}>
              {theme.choice === "light" ? <Sun size={16} /> : theme.choice === "dark" ? <Moon size={16} /> : <Monitor size={16} />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => openSettings()}
              aria-label="Settings"
              title="Settings"
              data-testid="open-settings"
            >
              <Settings2 size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setChatOpen((open) => !open)}
              aria-label={chatOpen ? "Hide the writing agent" : "Show the writing agent"}
              title="Writing agent"
              data-testid="toggle-chat"
            >
              <MessageSquare size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setAgentOpen(true)}
              aria-label="Agent settings"
              title="Agent settings"
              data-testid="open-agent"
            >
              <Bot size={16} />
            </Button>
            <Button
              ref={bookToolsLauncher}
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11"
              onClick={openMore}
              aria-label="Book tools"
              title="Book tools"
              data-testid="open-book-tools"
            >
              <MoreHorizontal size={16} />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="min-[700px]:max-[1000px]:w-[88px] min-[700px]:max-[1000px]:gap-1 min-[700px]:max-[1000px]:px-2"
              onClick={() => openModelPicker("book")}
              aria-label={
                detail?.book.defaultModelId
                  ? `${modelDisplayName(detail.book.defaultModelId)}. Choose the model for this book`
                  : "Choose a model"
              }
              title={
                detail?.book.defaultModelId
                  ? `${modelDisplayName(detail.book.defaultModelId)}. Choose the model for this book`
                  : "Choose the model for this book"
              }
              data-testid="open-model-picker"
            >
              <Cpu size={15} />
              <span className="max-w-[208px] truncate min-[700px]:max-[1000px]:sr-only">{detail?.book.defaultModelId ? modelDisplayName(detail.book.defaultModelId) : "Choose a model"}</span>
              <span aria-hidden="true" className="hidden min-[700px]:max-[1000px]:inline">Model</span>
            </Button>
          </div>
        </div>
      </header>

      <div className={`flex min-w-0 shrink-0 flex-wrap items-center gap-2 px-3 min-[700px]:px-4 ${exporting || exportStatus ? "mb-3" : ""}`}>
        <div className="min-w-0 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground">
          {visibleExportStatus && !announcedExportStatus ? (
            <p data-testid={exportStatusTestId}>{visibleExportStatus}</p>
          ) : null}
          <div role="status" aria-live="polite" aria-atomic="true" className={announcedExportStatus ? undefined : "sr-only"} data-testid="workspace-export-announcement">
            {/* Keep the live text mounted. Announced progress replaces its first-render text. */}
            <p className="whitespace-break-spaces" data-testid={announcedExportStatus ? exportStatusTestId : undefined}>
              {announcedExportStatus ?? announcedCompletion ?? "\u200B"}
            </p>
          </div>
        </div>
        {exporting && exportAttemptActive ? (
          <Button
            ref={exportCancelButton}
            className="max-[699px]:h-11"
            data-testid="workspace-export-cancel"
            disabled={exportCancelling}
            onClick={() => void cancelExport()}
          >
            Cancel export
          </Button>
        ) : null}
      </div>

      {activeExportNote ? (
        <section
          ref={exportReceiptRef}
          aria-label="Export receipt"
          tabIndex={activeExportNote.keepVisible ? 0 : undefined}
          className="thin-scroll mx-3 mb-3 max-h-[40%] shrink-0 overflow-y-auto rounded-[var(--corner-md)] bg-[var(--secondary)] px-3 py-2 wrap-anywhere text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground min-[700px]:mx-4"
          data-testid="workspace-export-details"
        >
          <p className="font-medium whitespace-break-spaces text-foreground">{activeExportNote.message}</p>
          <p className="whitespace-break-spaces">{`${activeExportNote.target} · Saved version captured when export began · ${activeExportNote.path}`}</p>
          <p>Saved data collected for this export. Changes made while collecting can mix observations, and edits after collection are not included.</p>
          {activeExportNote.warnings.length > 0 ? <ul aria-label="Export warnings" className="list-disc pl-4">
            {[...new Set(activeExportNote.warnings)].map((warning) => <li key={warning}>{warning}</li>)}
          </ul> : null}
        </section>
      ) : null}

      {incompleteCharacter ? (
        <p className="shrink-0 px-3 pb-2 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-destructive-text min-[700px]:px-4">
          {INCOMPLETE_CHAPTER_CHARACTER}
        </p>
      ) : null}

      {readIssues.length > 0 && !issuesDismissed ? (
        <p
          role="status"
          data-testid="chapter-read-issues"
          className="mx-3 mt-3 rounded-[var(--corner-md)] bg-[var(--secondary)] px-3 py-2 text-(length:--text-subheadline-size) text-muted-foreground min-[700px]:mx-4"
        >
          {readIssueCopy(readIssues)}{" "}
          <button
            type="button"
            onClick={() => setIssuesDismissed(true)}
            data-testid="dismiss-read-issues"
            className="font-medium text-foreground underline underline-offset-2"
          >
            Dismiss
          </button>
        </p>
      ) : null}

      <main className="workspace-main relative flex min-h-0 flex-1 gap-3 px-3 pb-3 min-[700px]:gap-4 min-[700px]:px-4 min-[700px]:pb-4">
        <div hidden={shortLandscape} className={shortLandscape ? "hidden" : "hidden min-[700px]:flex"}>
          <ChapterRail
            chapters={detail?.chapters ?? []}
            selectedId={selectedId}
            busy={busy}
            onSelect={(chapterId) => { void select(chapterId, "wide-rail"); }}
            navigationNotice={ordinaryChapterNotice?.source === "wide-rail" ? ordinaryChapterNotice.message : undefined}
            onAdd={addChapter}
            onMoveTo={moveChapterTo}
            onActions={openChapterActions}
          />
        </div>

        {railOpen ? (
          <div
            ref={railOverlay}
            role="dialog"
            aria-modal="true"
            aria-label="Chapters"
            data-compact-rail="true"
            tabIndex={-1}
            className={shortLandscape ? "chapter-drawer-safe-frame fixed inset-0 z-30 flex" : "chapter-drawer-safe-frame fixed inset-0 z-30 flex min-[700px]:hidden"}
            onMouseDown={keepDrawerPointerFocus}
          >
            <button
              type="button"
              tabIndex={-1}
              className="absolute inset-0 bg-black/25 backdrop-blur-[2px]"
              aria-label="Close chapters"
              onClick={closeChapterRail}
            />
            <ChapterRail
              className="relative z-10 min-h-0 min-w-0 w-[280px] max-w-full"
              chapters={detail?.chapters ?? []}
              selectedId={selectedId}
              busy={busy}
              onSelect={(chapterId) => { void select(chapterId, "compact-rail"); }}
              navigationNotice={ordinaryChapterNotice?.source === "compact-rail" ? ordinaryChapterNotice.message : undefined}
              onAdd={addChapter}
              onMoveTo={moveChapterTo}
              onActions={openChapterActions}
              onClose={closeChapterRail}
            />
          </div>
        ) : null}

        <section className="thin-scroll min-w-0 flex-1 overflow-y-auto">
          {deletedDraftCurrent ? (
            <div role="alert" data-testid="deleted-chapter-draft" className="mb-3 rounded-[var(--corner-md)] bg-[var(--secondary)] p-3 text-destructive-text">
              <p>{deletedDraftCurrent.outcome === "deleted" ?
                "This chapter was deleted while newer words were in the editor." :
                deletedDraftCurrent.outcome === "unconfirmed" ? "The delete outcome is unconfirmed. Do not retry until the book is checked." :
                  "The open chapter could not be confirmed after the move."} Copy your draft before leaving. No saved copy is confirmed.</p>
              <Button type="button" variant="ghost" size="sm" onClick={() => {
                const draft = editorRef.current?.getReviewSnapshot();
                if (draft && !draft.composing && draft.identity.bookId === bookId &&
                    draft.identity.chapterId === selectedId && navigator.clipboard) {
                  void navigator.clipboard.writeText(draft.body).then(
                    () => onNotice("Draft copied to the clipboard. Paste it somewhere safe."),
                    () => onNotice(new Error("The draft could not be copied automatically. Select and copy the text in the editor."))
                  );
                } else onNotice(new Error("Select and copy the text in the editor; no saved copy is confirmed."));
              }}>Copy draft</Button>
            </div>
          ) : null}
          <RecoveryPanel
            entries={recovered}
            chapters={detail?.chapters ?? []}
            busy={recovering}
            onRestore={(entry) => void restoreRecovered(entry)}
            onDiscard={(entry) => void discardRecovered(entry)}
          />

          {conflict ? (
            <div className="glass mb-4 rounded-[var(--corner-lg)] p-4">
              <p className="text-(length:--text-callout-size) font-semibold text-[var(--destructive-text)]">
                {conflict.reason === "placeholder" ? "This chapter is not downloaded yet" : "This chapter was saved somewhere else"}
              </p>
              <p className="mt-1 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
                {conflict.reason === "placeholder"
                  ? "The file on disk could not be read. It may still be downloading, so your text was kept as a separate copy instead of overwriting it."
                  : conflict.reason === "external-edit"
                    ? "The file changed on disk while you were writing, so your text was kept as a separate copy instead of overwriting the change."
                    : "A newer version of this chapter exists on disk, so your text was kept as a separate copy instead of overwriting it."}
              </p>
              <p className="mt-2 truncate font-mono text-[11px] text-muted-foreground" title={conflict.savedAs}>
                {conflict.savedAs}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    void must(window.studio.conflicts.reveal(bookId, conflict.savedAs)).catch((error) => onNotice(error))
                  }
                >
                  Show the saved copy
                </Button>
                <Button variant="primary" size="sm" onClick={() => void refreshFromDisk()}>
                  Load the version on disk
                </Button>
              </div>
            </div>
          ) : null}

          {conflicts.length > 0 && !conflict ? (
            <RetainedConflictSummary
              key={JSON.stringify([identity, conflicts.length, conflicts[0]!.savedAs])}
              count={conflicts.length}
              onReveal={() => void must(window.studio.conflicts.reveal(bookId, conflicts[0]!.savedAs)).catch((error) => onNotice(error))}
            />
          ) : null}

          {externalChange ? (
            <div
              className="glass mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--corner-lg)] px-4 py-3"
              data-testid="external-change"
              role="status"
            >
              <div className="min-w-0">
                <p className="text-(length:--text-subheadline-size) font-medium">The library changed outside the studio</p>
                <p className="mt-0.5 truncate text-(length:--text-caption-size) text-muted-foreground" title={externalChange.paths.join(", ")}>
                  {externalChange.paths.length === 1
                    ? externalChange.paths[0]
                    : `${formatCount(externalChange.paths.length)} files changed`}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button variant="secondary" size="sm" onClick={() => void refreshFromDisk()}>
                  Refresh
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setExternalChange(null)}>
                  Dismiss
                </Button>
              </div>
            </div>
          ) : null}

          {!detail ? (
            <div className="mx-auto w-full max-w-[760px] animate-pulse rounded-[var(--corner-xl)] bg-[var(--manuscript-bg)] p-14 shadow-[var(--elevation-2)]">
              <div className="h-6 w-1/3 rounded bg-[var(--secondary)]" />
              <div className="mt-10 space-y-3">
                {[0, 1, 2, 3, 4, 5].map((n) => (
                  <div key={n} className="h-4 rounded bg-[var(--secondary)]" style={{ width: `${88 - n * 6}%` }} />
                ))}
              </div>
            </div>
          ) : selected ? (
            <ManuscriptEditor
              key={JSON.stringify([libraryRoot, bookId, selected.id, reloadKey, editorReloadKey])}
              ref={editorRef}
              bookId={bookId}
              libraryId={libraryRoot}
              chapter={selected}
              ordinal={ordinal}
              onSaved={onSaved}
              onEditorReady={noteOrdinaryEditorReady}
              onLocalDictationIdleChange={notifyLandscapeSafety}
              dictationHeaderTarget={dictationHeaderTarget}
              chapterCountsHeaderTarget={shortLandscape || ultrashortCountsCandidate ? chapterCountsHeaderTarget : null}
              requireChapterCountsHeaderFit={!shortLandscape && ultrashortCountsCandidate}
              suspendChapterCountsHeaderFit={!shortLandscape && ultrashortCountsCandidate && (railOpen || chatOpen)}
              onTextSaved={onSuggestionTextSaved}
              onStatus={onEditorStatus}
              onStatusProvenance={onEditorStatusProvenance}
              illustration={illustration}
              illustrationData={illustrationData}
              voiceStatusRevision={voiceStatusRevision}
              selection={
                readerCitationSelection && readerCitationSelection.chapterId === selected.id
                  ? readerCitationSelection
                  : evidenceSelection && evidenceSelection.chapterId === selected.id
                    ? evidenceSelection
                    : null
              }
            />
          ) : (
            <div className="workspace-empty-book glass mx-auto mt-10 max-w-[520px] rounded-[var(--corner-xl)] px-8 py-12 text-center">
              <h2 className="text-(length:--text-title-3-size) leading-[var(--text-title-3-leading)] font-semibold">An empty book</h2>
              <p className="mx-auto mt-2 max-w-[34ch] text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
                Add the first chapter and start writing. Each chapter is its own file in your library.
              </p>
              <Button type="button" variant="primary" className="workspace-empty-book-add mt-5 min-h-11" disabled={busy}
                data-testid="workspace-empty-add-chapter" onClick={() => void addChapter()}>
                <Plus size={15} />
                Add chapter
              </Button>
            </div>
          )}
        </section>

        {chatOpen ? (
          <ChatPanel
            className="chat-sheet"
            notice={<NoticeOutsideDialog placement="inline" />}
            bookId={bookId}
            chapterId={selectedId}
            chapters={detail?.chapters ?? []}
            openThreadId={chatThreadId}
            onClose={closeChatPanel}
            onBeforeSend={async () => {
              await editorRef.current?.flush();
            }}
            onReconnect={() => openSettings("providers")}
            onChooseModel={() => openModelPicker("book")}
            onChooseTurnModel={openAgentTurnModel}
            turnModel={turnModel}
            onTurnModelUsed={() => setTurnModel(null)}
            onPreviewModels={detail ? openPreview : undefined}
            onChanged={reloadAfterAgent}
            onConflictCopy={refreshConflicts}
            onNotice={onNotice}
          />
        ) : null}
      </main>

      {!chatOpen ? <NoticeOutsideDialog placement="workspace" /> : null}

      <AmbientPanel
        registerLandscapeModalSafety={registerLandscapeModalSafety}
        emptyParentVisit={emptyParentVisit}
        readCheckedEmptyParentVisit={readCheckedEmptyParentVisit}
        onLandscapeModalSafetyChange={notifyLandscapeSafety}
        moreAccess={ambientMoreAccess}
        readCheckedLandscapeMenu={readCheckedLandscapeMenu}
        readEditorComposing={ambientReadEditorComposing}
        bookId={bookId}
        chapterId={selected?.id ?? null}
        chapterTitle={selected?.title ?? ""}
        chapterContent={selected?.content ?? ""}
        voiceStatusRevision={voiceStatusRevision}
        onNextChapter={nextChapter}
        onChanged={reloadAfterAgent}
        onNotice={onNotice}
      />

      {/* Optional compact-preview refusal is announced without adding a visible
          manuscript row. The existing More button carries the visible warning;
          the complete message is also shown in its ordinary dialog on reopen. */}
      <span id={provisionalRefusalId} role="status" aria-live="polite" aria-atomic="true" className="sr-only top-0 left-0"
        data-testid="provisional-navigation-status" data-provisional-refusal={activeProvisionalRefusal?.code}
        data-provisional-more-epoch={activeProvisionalRefusal?.moreEpoch}
        data-provisional-target={activeProvisionalRefusal?.target ?? undefined} data-provisional-detail={activeProvisionalRefusal?.detail ?? undefined}>
        {activeProvisionalRefusal ? provisionalRefusalMessage(activeProvisionalRefusal.code) : ""}
      </span>
      {!shortLandscape ? <nav
        className="workspace-mobile-actions glass mx-3 mb-3 flex items-center justify-around gap-2 rounded-[var(--corner-xl)] px-1.5 py-1.5 min-[700px]:hidden"
        aria-label="Workspace actions"
      >
        <MobileTab icon={List} label="Chapters" testid="mobile-chapters" onClick={openRail} />
        <MobileTab icon={Search} label="Search" testid="mobile-search" onClick={() => setSearchOpen(true)} />
        <MobileTab icon={MessageSquare} label="Agent" testid="mobile-agent" active={chatOpen} onClick={() => setChatOpen((open) => !open)} />
        <MobileTab icon={MoreHorizontal} label="More" testid="mobile-more" onClick={openMore}
          warning={activeProvisionalRefusal ? { id: provisionalRefusalId, message: provisionalRefusalMessage(activeProvisionalRefusal.code) } : undefined} />
      </nav> : null}

      <Dialog modal={false} open={landscapeMenuOpen} onOpenChange={closeLandscapeMenu}>
        <DialogContent title="Workspace menu" description="Chapters, search, writing agent, and more tools."
          ref={attachLandscapeMenuContent} data-testid="landscape-workspace-menu" data-landscape-menu-epoch={landscapeMenuTicket.current?.epoch}
          data-landscape-menu-qualified={landscapeMenuQualified ? "true" : "false"}
          data-landscape-provisional={landscapeRenderedTicket?.provisional ? "true" : undefined}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={() => cancelLandscapeInteraction("escape")}
          onInteractOutside={(event) => {
            const original = event.detail.originalEvent;
            const target = original.target;
            // A real outside pointer or a connected outside focus destination is
            // cancellation. Focus disappearing to the document during closure is not.
            if (original.type === "pointerdown") cancelLandscapeInteraction("outside-pointer");
            else if (original.type === "focusin" && target instanceof HTMLElement && target.isConnected &&
                     target !== target.ownerDocument.body && isRendered(target)) cancelLandscapeInteraction("outside-focus");
          }}
          onClickCapture={(event) => {
            const menu = landscapeMenuContent.current;
            const target = event.target;
            const close = menu?.querySelector('button[aria-label="Close"]');
            const explicitClose = menu === event.currentTarget && close && target instanceof Element &&
              target.closest('button[aria-label="Close"]') === close;
            if (landscapeRenderedTicket?.pendingAdjustment?.menu === menu && landscapeMenuTicket.current === landscapeRenderedTicket &&
                !landscapeMenuPaint.current) landscapeRenderedTicket.interacted = true;
            if (explicitClose) cancelLandscapeInteraction("explicit-close");
            if (!landscapeMenuPaint.current || landscapeMenuTicket.current !== landscapeRenderedTicket ||
                (!explicitClose && landscapeRenderedTicket?.disposition.kind !== "open")) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          style={landscapeMenuFrame ? { position: "fixed", left: landscapeMenuFrame.x, top: landscapeMenuFrame.y,
            width: landscapeMenuFrame.width, height: landscapeMenuFrame.height, maxHeight: landscapeMenuFrame.height } : undefined}
          className={`w-[280px] max-w-full max-h-full p-3 [&>[data-slot=dialog-scroll-body]]:mt-2 [&_[data-slot=dialog-description]]:sr-only [&_[data-slot=dialog-heading-row]>button]:min-h-11 [&_[data-slot=dialog-heading-row]>button]:min-w-11${landscapeRenderedTicket?.provisional ? " [&_[data-slot=dialog-title]]:whitespace-nowrap [&_[data-slot=dialog-title]]:text-(length:--text-headline-size) [&_[data-slot=dialog-title]]:leading-[var(--text-headline-leading)]" : ""}`}
          onCloseAutoFocus={finishLandscapeMenu}>
          <div className={landscapeRenderedTicket?.provisional ? "grid grid-cols-4 gap-1" : "grid grid-cols-2 gap-1"}>
            <Button type="button" variant="ghost" className={landscapeRenderedTicket?.provisional ? "min-h-11 min-w-11 h-auto px-1 py-1 text-xs text-center whitespace-nowrap" : "min-h-11 min-w-11 h-auto flex-col gap-0.5 px-1 py-1 text-center whitespace-normal"} data-testid="landscape-menu-chapters"
              onClick={(event) => chooseLandscapeDestination("chapters", event)}>{landscapeRenderedTicket?.provisional ? <span data-provisional-label="">Chapters</span> : <><List size={18} aria-hidden="true" /> Chapters</>}</Button>
            <Button type="button" variant="ghost" className={landscapeRenderedTicket?.provisional ? "min-h-11 min-w-11 h-auto px-1 py-1 text-xs text-center whitespace-nowrap" : "min-h-11 min-w-11 h-auto flex-col gap-0.5 px-1 py-1 text-center whitespace-normal"} data-testid="landscape-menu-search"
              onClick={(event) => chooseLandscapeDestination("search", event)}>{landscapeRenderedTicket?.provisional ? <span data-provisional-label="">Search</span> : <><Search size={18} aria-hidden="true" /> Search</>}</Button>
            <Button type="button" variant="ghost" className={landscapeRenderedTicket?.provisional ? "min-h-11 min-w-11 h-auto px-1 py-1 text-xs text-center whitespace-nowrap" : "min-h-11 min-w-11 h-auto flex-col gap-0.5 px-1 py-1 text-center whitespace-normal"} data-testid="landscape-menu-agent" aria-pressed={chatOpen}
              onClick={(event) => chooseLandscapeDestination("agent", event)}>{landscapeRenderedTicket?.provisional ? <span data-provisional-label="">Agent</span> : <><MessageSquare size={18} aria-hidden="true" /> Agent</>}</Button>
            <Button type="button" variant="ghost" className={landscapeRenderedTicket?.provisional ? "min-h-11 min-w-11 h-auto px-1 py-1 text-xs text-center whitespace-nowrap" : "min-h-11 min-w-11 h-auto flex-col gap-0.5 px-1 py-1 text-center whitespace-normal"} data-testid="landscape-menu-more"
              onClick={(event) => chooseLandscapeDestination("more", event)}>{landscapeRenderedTicket?.provisional ? <span data-provisional-label="">More</span> : <><MoreHorizontal size={18} aria-hidden="true" /> More</>}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <WorkspaceToolWindow key={`${identity}:reader`} open={toolWindow === "reader"} title="Reader review"
        description="Structured feedback on your selected saved chapters." testId="reader-review-window"
        closeBlocked={readerReviewOpen ? "Close the reader review inside this window before dismissing it." : undefined}
        onRequestClose={() => closeWorkspaceTool("reader")} onCloseAutoFocus={restoreWorkspaceToolFocus}>
        <ReaderReviewHost bookId={bookId} onNavigate={navigateFromReaderWindow} onOpenChange={setReaderReviewOpen} />
      </WorkspaceToolWindow>
      <WorkspaceToolWindow key={`${identity}:saved`} open={toolWindow === "saved"} title="Saved reviews"
        description="Inspect retained feedback and local author choices." testId="saved-reviews-window"
        closeBlocked={suggestionDialog !== null ? "Finish the replacement preview before closing this window." : undefined}
        onRequestClose={() => closeWorkspaceTool("saved")} onCloseAutoFocus={restoreWorkspaceToolFocus}>
        <SavedReviewsPanel bookId={bookId} libraryKey={libraryRoot} api={window.studio.reviewRecords} onNavigate={navigateFromSavedWindow}
          onPreviewSuggestion={previewReviewSuggestion} windowOpen={toolWindow === "saved"}
          windowClosingForEvidence={toolWindow !== "saved" && toolCloseKind.current === "evidence" && toolEditorFocus.current !== null} />
      </WorkspaceToolWindow>
      <WorkspaceToolWindow key={`${identity}:planning`} open={toolWindow === "planning"} title="Planning"
        description="Saved-word goals, world details and story planning." testId="planning-window"
        onRequestClose={() => closeWorkspaceTool("planning")} onCloseAutoFocus={restoreWorkspaceToolFocus}>
        {detail?.book.id === bookId && <PlanningPanel bookId={bookId} bookTitle={detail.book.title}
          api={window.studio.planning} navigation={navigation}
          sourceGeneration={JSON.stringify([detail.chapters.map((chapter) => [chapter.id, chapter.path, chapter.version, chapter.hash]), detail.chapterReadIssues, externalChange])}
          manuscriptState={visibleStatus.kind === "saved" ? "clean" : visibleStatus.kind === "saving" ? "pending" : visibleStatus.kind === "error" ? "failed" : visibleStatus.kind} />}
      </WorkspaceToolWindow>
      <WorkspaceToolWindow key={`${identity}:continuation`} open={toolWindow === "continuation"} title="Continuation check-in"
        description="Read the checked counts from a saved continuation campaign." testId="continuation-window"
        onRequestClose={() => closeWorkspaceTool("continuation")} onCloseAutoFocus={restoreWorkspaceToolFocus}>
        <ContinuationCheckinPanel bookId={bookId} />
      </WorkspaceToolWindow>

      {detail ? (
        <TaskPreviewDialog
          open={previewOpen}
          data={previewData}
          profileSetNote={PROFILE_SET_NOTE}
          status={previewStatus}
          onClose={closePreview}
          onOpenModelPicker={() => openModelPicker("book")}
          onUseForNextMessage={window.studio.platform === "web" ? undefined : handleUseForNextMessage}
        />
      ) : null}

      {detail ? (
        <ModelPickerDialog
          open={modelOpen}
          agentFocusEpoch={agentDialogTag?.destination === "model" ? agentDialogTag.epoch : undefined}
          onCloseAutoFocus={(event) => restoreAgentDialogFocus("model", event)}
          book={detail.book}
          initial={modelMode === "turn" ? turnModel : null}
          onPick={
            modelMode === "turn"
              ? (choice) => {
                  setTurnModel(choice);
                  if (previewHandoff) {
                    handoffConfirmed.current = true;
                    setPreviewStatus("Model set for the next message.");
                  }
                }
              : undefined
          }
          handoff={modelMode === "turn" ? previewHandoff ?? undefined : undefined}
          onCataloguesLoaded={setCatalogueCache}
          onSaved={
            modelMode === "book"
              ? (book) => {
                  setTurnModel(null);
                  setDetail((current) => (current ? { ...current, book } : current));
                }
              : undefined
          }
          onClose={() => {
            setModelOpen(false);
            if (previewHandoff) {
              if (!handoffConfirmed.current) setPreviewStatus("No model was chosen. Nothing changed.");
              setPreviewHandoff(null);
            }
            handoffConfirmed.current = false;
          }}
          onConflictCopy={refreshConflicts}
          onOpenSettings={() => {
            const tag = agentDialogTag?.destination === "model" ? agentDialogTag : null;
            let next: AgentDialogReceipt | undefined;
            if (tag) {
              const current = agentDialogReceipt.current;
              if (!current || current.destination !== "model" || current.epoch !== tag.epoch ||
                  current.epoch !== agentDialogEpoch.current || !current.origin.isCurrent()) return;
              // Preserve the original exact Agent opener, not the disappearing model button.
              next = { ...current, destination: "settings" };
              agentDialogReceipt.current = next;
              setAgentDialogTag({ epoch: next.epoch, destination: next.destination });
            }
            setModelOpen(false);
            if (previewHandoff) {
              setPreviewStatus("No model was chosen. Nothing changed.");
              setPreviewHandoff(null);
            }
            handoffConfirmed.current = false;
            openSettings("providers", next);
          }}
        />
      ) : null}

      {detail ? (
        <>
          <SearchDialog
            open={searchOpen}
            bookId={bookId}
            onClose={closeChapterSearch}
            onRetireNavigation={retireChapterSearchChoice}
            onOpenChapter={(chapterId) => { void select(chapterId, "search"); }}
            navigationNotice={ordinaryChapterNotice?.source === "search" ? ordinaryChapterNotice.message : undefined}
          />
          <StoryBibleDialog
            open={bibleOpen}
            book={detail.book}
            onClose={() => setBibleOpen(false)}
            moreFocusEpoch={bibleMoreEpoch}
            onCloseAutoFocus={(event) => restoreMoreDialogFocus("bible", event)}
            onSaved={(book) => setDetail((current) => (current ? { ...current, book } : current))}
            onConflictCopy={refreshConflicts}
            onNotice={onNotice}
          />
          <FormatDialog
            // One dialog per loaded book: its saved matter and waiting edits never cross to another.
            key={detail.book.id}
            open={formatOpen}
            onClose={() => setFormatOpen(false)}
            bookId={bookId}
            bookTitle={detail.book.title}
            book={detail.book}
            onBookSaved={(book) => setDetail((current) => (current?.book.id === book.id ? { ...current, book } : current))}
            onNotice={onNotice}
            settings={detail.book.settings.manuscript}
            chapters={detail.chapters}
            onSaveSettings={saveFormatSettings}
            onFlush={() => editorRef.current?.flush() ?? Promise.resolve(null)}
            onExportPreflight={registerExportPreflight}
          />
        </>
      ) : null}

      <IllustrationDialog
        open={illustrationOpen}
        bookId={bookId}
        chapter={selected}
        onClose={() => setIllustrationOpen(false)}
        onChanged={() => loadIllustration(selectedId)}
        onOpenSettings={() => openSettings("providers")}
      />

      <AgentDialog
        open={agentOpen}
        bookId={bookId}
        onClose={() => setAgentOpen(false)}
        onNotice={onNotice}
      />

      <Dialog open={moreOpen} onOpenChange={(open) => {
        if (!open && shortMoreOriginEpoch.current === moreMenuEpoch.current && shortMoreLink.current?.handoff.phase !== "return") {
          shortMoreLink.current = null;
          ambientMoreAccess.refresh();
        }
        setMoreOpen(open);
      }}>
        <DialogContent
          title="More"
          description="Book tools, settings, and appearance."
          className={[
            // Share the available space between the dialog margins, padding and action list.
            "[--more-inline-space:clamp(var(--space-2),6vw,var(--space-6))]",
            "[--more-block-space:clamp(var(--space-1),4dvh,var(--space-6))]",
            "max-w-[calc(100vw-2*var(--more-inline-space))] px-[var(--more-inline-space)]",
            "max-h-[calc(100dvh-2*var(--more-block-space))] py-[max(var(--space-2),var(--more-block-space))]",
            "[&>.thin-scroll]:mt-[min(var(--more-block-space),var(--space-5))] [&>.thin-scroll]:py-[var(--space-1)]",
            "[&_[data-slot=dialog-description]]:sr-only"
          ].join(" ")}
          ref={observeAmbientMoreDialog}
          onFocus={(event) => revealMoreAction(event.currentTarget)}
          data-more-menu-epoch={moreMenuEpoch.current}
          onEscapeKeyDown={() => { provisionalLandscapeRequest.current = null; }}
          onInteractOutside={() => { provisionalLandscapeRequest.current = null; }}
          onCloseAutoFocus={openChosenWorkspaceTool}
        >
          {/* These buttons fill the scroll viewport, so keep their focus outlines inside the buttons. */}
          <div className="grid grid-cols-1 gap-1 [&>button]:h-auto [&>button]:min-h-[var(--touch-target)] [&>button]:py-[var(--space-1)] [&>button]:text-left [&>button]:whitespace-normal [&>button]:wrap-anywhere">
            <Button
              variant="ghost"
              className="justify-start"
              data-testid="more-settings"
              onClick={() => chooseWorkspaceTool("settings")}
            >
              <Settings2 size={16} />
              Settings
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              data-testid="more-agent"
              onClick={() => {
                setMoreOpen(false);
                setAgentOpen(true);
              }}
            >
              <Bot size={16} />
              Agent
            </Button>
            {activeProvisionalRefusal ? <div className="rounded-md bg-secondary px-2 py-1" data-testid="more-provisional-refusal">
              <p className="text-sm text-foreground">{provisionalRefusalMessage(activeProvisionalRefusal.code)}</p>
              <Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal wrap-anywhere px-1 text-left"
                data-testid="dismiss-provisional-warning" onClick={(event) => {
                  if (returnProvisionalWarningFocus(event.currentTarget))
                    setProvisionalRefusal(current => current === activeProvisionalRefusal ? null : current);
                }}>
                Dismiss compact navigation warning
              </Button>
            </div> : null}
            {ultrashortCountsCandidate && !shortLandscape ? (
              <Button variant="ghost" className="justify-start" data-testid="more-provisional-navigation" onClick={chooseProvisionalLandscape}>
                <MenuIcon size={16} aria-hidden="true" /> Preview compact navigation
              </Button>
            ) : null}
            {ambientRouteOffer ? (
              <Button variant="ghost" className="justify-start" data-testid="more-reading-actions" onClick={chooseAmbientReadingActions}>
                <Volume2 size={16} aria-hidden="true" /> Reading &amp; quick actions
              </Button>
            ) : null}
            {ambientRouteOffer && ambientMoreUnavailable ? (
              <p role="status" className="px-3 py-1 text-sm text-muted-foreground">Reading controls are not available through More in this layout. Close More and use the local reading controls when visible.</p>
            ) : null}
            <Button variant="ghost" className="justify-start" data-testid="more-reader-review" onClick={() => chooseWorkspaceTool("reader")}>
              <FileSearch size={16} /> Reader review
            </Button>
            <Button variant="ghost" className="justify-start" data-testid="more-saved-reviews" onClick={() => chooseWorkspaceTool("saved")}>
              <BookOpen size={16} /> Saved reviews
            </Button>
            <Button variant="ghost" className="justify-start" data-testid="more-planning" onClick={() => chooseWorkspaceTool("planning")}>
              <List size={16} /> Planning
            </Button>
            <Button variant="ghost" className="justify-start" data-testid="more-continuation" onClick={() => chooseWorkspaceTool("continuation")}>
              <History size={16} /> Continuation check-in
            </Button>
            {historyClient && selected ? (
              <Button
                variant="ghost"
                className="justify-start"
                data-testid="more-chapter-history"
                onClick={() => {
                  setMoreOpen(false);
                  setHistoryOpen(true);
                }}
              >
                <History size={16} />
                Chapter history
              </Button>
            ) : null}
            <Button
              variant="ghost"
              className="justify-start"
              data-testid="more-story-bible"
              onClick={() => chooseWorkspaceTool("bible")}
            >
              <BookOpen size={16} />
              Notebook
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              data-testid="more-illustration"
              onClick={() => {
                setMoreOpen(false);
                setIllustrationOpen(true);
              }}
            >
              <ImageIcon size={16} />
              Illustration
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              data-testid="more-search"
              onClick={() => {
                setMoreOpen(false);
                setSearchOpen(true);
              }}
            >
              <Search size={16} />
              Search the book
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              data-testid="more-review"
              onClick={() => {
                setMoreOpen(false);
                openReview();
              }}
            >
              <FileSearch size={16} />
              Review manuscript
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              disabled={exporting}
              data-testid="more-export"
              onClick={() => {
                setMoreOpen(false);
                void exportDocx();
              }}
            >
              <Download size={16} />
              Export Word document
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              disabled={exporting}
              data-testid="more-export-markdown"
              onClick={() => {
                setMoreOpen(false);
                void exportMarkdown();
              }}
            >
              <FileText size={16} />
              Export Markdown
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              data-testid="more-format"
              onClick={() => {
                setMoreOpen(false);
                setFormatOpen(true);
              }}
            >
              <Type size={16} />
              Format book
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              data-testid="more-model-picker"
              onClick={() => {
                setMoreOpen(false);
                openModelPicker("book");
              }}
            >
              <Cpu size={16} />
              Choose a model
            </Button>
            <Button variant="ghost" className="justify-start" onClick={theme.cycle}>
              {theme.choice === "light" ? <Sun size={16} /> : theme.choice === "dark" ? <Moon size={16} /> : <Monitor size={16} />}
              Theme: {theme.choice}
            </Button>
            <Button
              variant="ghost"
              className="justify-start"
              data-testid="more-back"
              onClick={() => {
                setMoreOpen(false);
                if (navigation.allow()) { invalidateReview(); onBack(); }
              }}
            >
              <ChevronLeft size={16} />
              Back to library
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {historyApi && selected ? (
        <ChapterHistoryDialog
          open={historyOpen}
          target={{ libraryId: libraryRoot, bookId, chapterId: selected.id, viewId: historyViewId }}
          chapterTitle={selected.title}
          state={chapterHistoryState(selected, status, historyRevision.current.value)}
          api={historyApi}
          onClose={() => setHistoryOpen(false)}
          onRestored={handleHistoryRestored}
        />
      ) : null}

      <SettingsDialog
        key={agentDialogTag?.destination === "settings" ? `agent-settings:${agentDialogTag.epoch}` : "ordinary-settings"}
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) setSettingsSection(undefined);
        }}
        onNotice={onNotice}
        theme={theme}
        libraryRoot={libraryRoot}
        storage={libraryStorage}
        deviceName={deviceName}
        onCheckForChanges={onCheckForChanges}
        section={settingsSection}
        moreFocusEpoch={settingsMoreEpoch}
        agentFocusEpoch={agentDialogTag?.destination === "settings" ? agentDialogTag.epoch : undefined}
        onCloseAutoFocus={(event) => {
          restoreAgentDialogFocus("settings", event);
          restoreMoreDialogFocus("settings", event);
        }}
        onVoiceConfigurationChanged={() => setVoiceStatusRevision((revision) => revision + 1)}
      />

      {reviewView.kind === "choice" || reviewView.kind === "saving" || reviewView.kind === "blocked" ? (
        <ReviewGateDialog
          open={reviewOpen}
          view={reviewView}
          onSave={() => {
            if (editorialTicket.current !== displayedEditorialTicket) return;
            const live = editorRef.current?.getStatus() ?? status;
            if (displayedEditorialTicket) void confirmEditorialSave("save", live);
            else void confirmReviewSave("save", live);
          }}
          onCancel={() => {
            if (editorialTicket.current !== displayedEditorialTicket) return;
            const live = editorRef.current?.getStatus() ?? status;
            if (displayedEditorialTicket) void confirmEditorialSave("cancel", live);
            else void confirmReviewSave("cancel", live);
          }}
          onClose={closeReview}
          onOpenChange={(open) => {
            if (!open) closeReview();
          }}
        />
      ) : (
        <ReviewReportDialog
          open={reviewOpen}
          view={reviewView}
          bookTitle={detail?.book.title || "Manuscript"}
          onCancelRun={cancelRun}
          onRunAgain={runAgain}
          {...(reviewView.kind === "report" ? {
            onRunWithEditorialMetrics: (request: Readonly<EditorialMetricsRequest>) => requestEditorialMetrics(reviewView, request)
          } : {})}
          onClose={closeReview}
          onNavigate={(findingId, evidenceIndex) => void navigateToEvidence(findingId, evidenceIndex)}
          onMalformedEvidence={() => malformedEvidence(displayedReportLifetime)}
          onRetryFreshness={openReview}
          onOpenChange={(open) => {
            if (!open) closeReview();
          }}
        />
      )}

      {chapterActions ? (
        <Dialog key={`chapter-actions:${chapterActions.ticket.serial}`} open={chapterActions.open}
          onOpenChange={(open) => { if (!open) closeChapterActions(chapterActions.ticket); }}>
          <DialogContent
            title="Chapter actions"
            description="Choose an action for this chapter. Moving checks the current draft first; deleting requires a separate confirmation."
            className="[&_[aria-label=Close]]:min-h-11 [&_[aria-label=Close]]:min-w-11"
            data-testid="chapter-actions-window"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const ticket = chapterActions.ticket;
              if (chapterActionsTicket.current !== ticket || chapterActionsClosing.current !== ticket) return;
              const intent = chapterActionsIntent.current;
              chapterActionsIntent.current = null;
              const closing = event.currentTarget;
              window.setTimeout(() => {
                if (chapterActionsTicket.current !== ticket || chapterActionsClosing.current !== ticket) return;
                chapterActionsTicket.current = null;
                chapterActionsClosing.current = null;
                const target = chapterActionTarget(ticket);
                if (!target || !restoreChapterActionsFocus(ticket, closing) || intent?.ticket !== ticket ||
                    structuralLive.current.busy || structuralAttempt.current) return;
                if (intent.action === "delete") openDeleteConfirmation(target.chapter, ticket);
                else if ((intent.action === "up" && target.index > 0) ||
                    (intent.action === "down" && target.index < target.length - 1)) void moveChapter(target.chapter, intent.action);
              }, 0);
            }}
            footer={<DialogFooter className="mt-0">
              <Button variant="secondary" className="min-h-11 min-w-11" onClick={() => closeChapterActions(chapterActions.ticket)}>Done</Button>
            </DialogFooter>}
          >
            {(() => {
              const target = chapterActionTarget(chapterActions.ticket);
              if (!target) return <p role="status">This chapter is no longer available in this view. Close and choose again.</p>;
              const title = target.chapter.title || "Untitled chapter";
              const context = repeatedChapterActionContext(target.chapter, target.index, structuralLive.current.detail?.chapters ?? []);
              const actionTitle = context?.action ?? title;
              return <div className="min-w-0 space-y-2">
                <p className="wrap-anywhere text-(length:--text-subheadline-size) font-medium">{context?.line ?? title}</p>
                <div className="flex min-w-0 flex-wrap gap-2">
                  <Button variant="secondary" className="min-h-11 min-w-11" data-testid="move-chapter-up"
                    aria-label={`Move ${actionTitle} up`} disabled={busy || target.index === 0}
                    onClick={() => closeChapterActions(chapterActions.ticket, "up")}>Move up</Button>
                  <Button variant="secondary" className="min-h-11 min-w-11" data-testid="move-chapter-down"
                    aria-label={`Move ${actionTitle} down`} disabled={busy || target.index === target.length - 1}
                    onClick={() => closeChapterActions(chapterActions.ticket, "down")}>Move down</Button>
                  <Button variant="danger" className="min-h-11 min-w-11" data-testid="delete-chapter"
                    aria-label={`Delete ${actionTitle}`} disabled={busy}
                    onClick={() => closeChapterActions(chapterActions.ticket, "delete")}>Delete chapter…</Button>
                </div>
              </div>;
            })()}
          </DialogContent>
        </Dialog>
      ) : null}

      <Dialog open={pendingDelete !== null} onOpenChange={(open) => (open ? undefined : dismissDeleteConfirmation())}>
        <DialogContent
          title="Delete this chapter?"
          description="The chapter file moves to the library's trash folder. You can bring it back by moving it into the chapters folder again."
          onCloseAutoFocus={(event) => {
            const receipt = chapterDeleteFocus.current;
            chapterDeleteFocus.current = null;
            if (receipt && receipt.confirmation === deleteAttempt.current) {
              event.preventDefault();
              railRestoreAfterDelete.current = false;
              const closing = event.currentTarget;
              window.setTimeout(() => {
                if (deleteAttempt.current !== receipt.confirmation) return;
                restoreChapterActionsFocus(receipt.ticket, closing, receipt.outcome === "deleted");
              }, 0);
              return;
            }
            const launcher = railLauncher.current;
            if (!railRestoreAfterDelete.current) return;
            railRestoreAfterDelete.current = false;
            if (!launcher?.isConnected || !isRendered(launcher)) return;
            event.preventDefault();
            launcher.focus();
          }}
        >
          <p id={pendingDeleteContext ? "chapter-delete-duplicate-context" : undefined} className="rounded-[var(--corner-md)] bg-[var(--secondary)] px-3 py-2 text-(length:--text-subheadline-size)">
            {pendingDeleteContext?.line ?? (pendingDelete?.title || "Untitled chapter")}
            <span className="tabular text-muted-foreground"> · {formatWords(pendingDelete?.wordCount ?? 0)}</span>
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={dismissDeleteConfirmation}>
              Keep chapter
            </Button>
            <Button variant="danger" disabled={busy} aria-describedby={pendingDeleteContext ? "chapter-delete-duplicate-context" : undefined} onClick={() => void confirmDelete()}>
              Delete chapter
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={suggestionDialog !== null} onOpenChange={(open) => { if (!open) closeSuggestion(); }}>
        <DialogContent
          title="Preview suggested replacement"
          description="One exact replacement for one verified quotation. Nothing changes until you choose Apply replacement."
          onCloseAutoFocus={(event) => {
            const target = suggestionEditorFocus.current;
            suggestionEditorFocus.current = null;
            if (!target || currentTool.current !== "saved" || target.epoch !== toolEpoch.current) return;
            event.preventDefault();
            toolEditorFocus.current = target;
            toolCloseKind.current = "receipt";
            toolCloseEpoch.current = ++toolEpoch.current;
            setToolWindow(null);
          }}
          onEscapeKeyDown={(event) => {
            if (suggestionPhase === "applying" || suggestionPhase === "saving") event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (suggestionPhase === "applying" || suggestionPhase === "saving") event.preventDefault();
          }}
          footer={suggestionDialog ? (
            suggestionPhase === "preview" ? <>
              <Button variant="ghost" onClick={closeSuggestion}>Cancel</Button>
              <Button variant="primary" onClick={() => void applySuggestion()}>Apply replacement</Button>
            </> : <Button variant="ghost" disabled={suggestionPhase === "applying" || suggestionPhase === "saving"} onClick={closeSuggestion}>Close</Button>
          ) : null}
        >
          {suggestionDialog ? <div className="space-y-3">
            <p className="text-muted-foreground">
              Finding {suggestionDialog.findingId} · Report {suggestionDialog.report.record.id} · Report hash {suggestionDialog.report.hash.slice(0, 12)}…
            </p>
            <div>
              <p className="font-medium">Before</p>
              <pre className="whitespace-pre-wrap break-words rounded-[var(--corner-md)] bg-[var(--secondary)] p-2">{suggestionDialog.preview.before || "(empty)"}</pre>
            </div>
            <div>
              <p className="font-medium">After</p>
              <pre className="whitespace-pre-wrap break-words rounded-[var(--corner-md)] bg-[var(--secondary)] p-2">{suggestionDialog.preview.after || "(delete the quotation)"}</pre>
            </div>
            <p role="status" aria-live="polite">{suggestionMessage}</p>
          </div> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function MobileTab({
  icon: Icon,
  label,
  onClick,
  active = false,
  testid,
  warning
}: {
  icon: LucideIcon;
  label: string;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  active?: boolean;
  testid?: string;
  warning?: { id: string; message: string } | undefined;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-describedby={warning?.id}
      title={warning?.message}
      data-testid={testid}
      className={`flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-[var(--corner-md)] px-1 py-1.5 text-[10px] font-medium transition-colors duration-[var(--duration-fast)] ${
        active ? "bg-[var(--rail-item-selected)] text-[var(--primary)]" : "text-muted-foreground hover:bg-[var(--accent)]"
      }`}
    >
      {warning ? <TriangleAlert size={19} aria-hidden="true" className="text-[var(--warning)]" data-testid="provisional-navigation-warning" /> : <Icon size={19} />}
      <span className="truncate">{label}</span>
    </button>
  );
}
