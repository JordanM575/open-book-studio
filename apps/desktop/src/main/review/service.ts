import { APICallError } from "ai";
import type { BookDetail } from "@ai-book-studio/core/schema";
import type { Catalogue } from "@ai-book-studio/core/providers/models";
import { normalizeProviderError } from "@ai-book-studio/core/providers/errors";
import type { ConnectionSummary, ProviderId, StoredCredential } from "@ai-book-studio/core/providers/types";
import { ProviderError } from "@ai-book-studio/core/providers/types";
import { canonicalJson, ReviewContractError } from "@ai-book-studio/core/review/contract";
import {
  buildReviewEnvelope, checkReviewStart, reviewResourceUsage, type CurrentSource, type ReviewEnvelope
} from "@ai-book-studio/core/review/envelope";
import { buildReaderRun } from "@ai-book-studio/core/review/findings";
import { deriveReaderHostFacts, type ReaderHostFacts, type ReaderReviewConnection, type ReaderReviewPriceFacts, type ReaderReviewTerms } from "@ai-book-studio/core/review/host-facts";
import { builtinReaderProfile } from "@ai-book-studio/core/review/profiles";
import type {
  ReaderReviewCancelPrepareRequest, ReaderReviewCancelResult, ReaderReviewFailure, ReaderReviewPrepareMultiBookRequest,
  ReaderReviewPrepareRequest,
  ReaderReviewPrepareResult, ReaderReviewRefusal, ReaderReviewService as ReaderReviewServiceContract,
  ReaderReviewStartRequest, ReaderReviewStartResult, ReaderReviewStopRequest, ReaderReviewStopResult, ReaderReviewSupport
} from "@ai-book-studio/core/review/reader-api";
import {
  captureMultiBookReaderSelection, captureReaderSelection, type CapturedMultiBookReaderSelection,
  type CapturedReaderSelection, type MultiBookReaderSelectionRequest, type ReaderSelectionRequest
} from "@ai-book-studio/core/review/selection";
import { ReviewGenerationRefusedError, type ReviewTransport } from "./transport";

/** The only library capability this slice receives. It has no save, create, delete, thread or report method. */
export interface ReviewLibrary {
  readBook(bookId: string): Promise<BookDetail>;
}

/** The existing 011 facts, read-only. Credentials are used only at the transport edge and never stored. */
export interface ReviewProviders {
  list(): Promise<ConnectionSummary[]>;
  credential(connectionId: string): Promise<StoredCredential>;
  models(connectionId: string): Promise<Catalogue>;
}

interface PendingReaderReviewBase {
  readonly prepareId: string;
  readonly requestId: string;
  readonly library: ReviewLibrary;
  readonly prompt: string;
  readonly profileId: "reader-alpha" | "reader-beta";
  readonly envelope: ReviewEnvelope;
  readonly connection: ReaderReviewConnection;
  readonly priceFacts: ReaderReviewPriceFacts;
  readonly capturedAt: string;
}

interface PendingSingleReaderReview extends PendingReaderReviewBase {
  readonly kind: "single";
  readonly bookId: string;
  readonly selection: ReaderSelectionRequest;
  readonly terms: ReaderReviewTerms;
}

interface PendingMultiReaderReview extends PendingReaderReviewBase {
  readonly kind: "multi";
  readonly bookIds: readonly string[];
  readonly selection: MultiBookReaderSelectionRequest;
  readonly terms: readonly ReaderReviewTerms[];
}

type PendingReaderReview = PendingSingleReaderReview | PendingMultiReaderReview;

interface ActiveReaderReview {
  readonly requestId: string;
  readonly controller: AbortController;
}

export interface ReaderReviewServiceOptions {
  readonly library: () => ReviewLibrary;
  readonly providers: ReviewProviders;
  readonly transport: ReviewTransport;
  readonly now?: () => string;
  readonly supported?: boolean;
}

const OVERFLOW_DETAIL: Record<string, string> = {
  "books-limit": "At most 4 books can be reviewed at once.",
  "source-item-limit": "At most 64 source items can be reviewed at once.",
  "source-byte-limit": "The selected source text is over 65,536 bytes.",
  "content-byte-limit": "The selected text, profile and request are over 131,072 bytes.",
  "request-byte-limit": "The complete request is over 262,144 bytes."
};

function contractCode(error: unknown): string | null {
  return error instanceof ReviewContractError ? error.code : null;
}

function preparedRefusal(error: unknown): { kind: "blocked"; reason: ReaderReviewRefusal; detail?: string } {
  const code = contractCode(error);
  if (code && OVERFLOW_DETAIL[code]) return { kind: "blocked", reason: "scope-too-large", detail: OVERFLOW_DETAIL[code] };
  return { kind: "blocked", reason: "invalid-selection" };
}

function startRefusal(reasons: readonly string[], connectionAvailable: boolean): ReaderReviewRefusal {
  if (reasons.includes("consent-missing")) return "consent";
  if (reasons.some((reason) => reason.startsWith("source-"))) return "changed";
  if (reasons.includes("destination-unavailable")) return connectionAvailable ? "unavailable" : "permission";
  return "changed";
}

function failure(error: unknown, signal: AbortSignal, provider: ProviderId): ReaderReviewFailure | null {
  if (signal.aborted) return null;
  const normalized = error instanceof ProviderError
    ? error
    : APICallError.isInstance(error)
      ? normalizeProviderError({
          provider,
          message: error.message,
          ...(error.statusCode !== undefined ? { status: error.statusCode } : {}),
          ...(error.responseBody ? { body: error.responseBody } : {})
        })
      : null;
  if (!normalized) return "provider";
  if (normalized.code === "refusal") return "refused";
  if (normalized.code === "context") return "overflow";
  return "provider";
}

function buildFailure(error: unknown, signal: AbortSignal): ReaderReviewFailure | null {
  if (signal.aborted) return null;
  return contractCode(error) === "output-byte-limit" ? "overflow" : "malformed";
}

/**
 * Volatile, selected-source prepare/start over one explicitly named book, or one review spanning
 * explicitly named books. It holds only the frozen envelope and disclosure facts in memory; there
 * is no writer, store, conversation, report or background reread.
 */
export class ReaderReviewService implements ReaderReviewServiceContract {
  private readonly library: () => ReviewLibrary;
  private readonly providers: ReviewProviders;
  private readonly transport: ReviewTransport;
  private readonly now: () => string;
  private readonly supported: boolean;
  private readonly pendingByRequest = new Map<string, PendingReaderReview>();
  private readonly pendingByPrepare = new Map<string, PendingReaderReview>();
  private readonly starting = new Set<string>();
  private readonly activeRuns = new Map<string, ActiveReaderReview>();

  constructor(options: ReaderReviewServiceOptions) {
    this.library = options.library;
    this.providers = options.providers;
    this.transport = options.transport;
    this.now = options.now ?? (() => new Date().toISOString());
    this.supported = options.supported ?? true;
  }

  async support(): Promise<ReaderReviewSupport> {
    return { supported: this.supported, reason: this.supported ? null : "unsupported-host" };
  }

  async prepare(request: ReaderReviewPrepareRequest): Promise<ReaderReviewPrepareResult> {
    if (!this.supported) return { kind: "blocked", reason: "unavailable" };
    const requestId = `review-${request.prepareId}`;
    if (this.pendingByPrepare.has(request.prepareId) || this.pendingByRequest.has(requestId)) {
      return { kind: "blocked", reason: "changed" };
    }
    let capturedLibrary: ReviewLibrary;
    try {
      capturedLibrary = this.library();
    } catch {
      return { kind: "blocked", reason: "unavailable" };
    }
    let detail: BookDetail;
    try {
      detail = await capturedLibrary.readBook(request.bookId);
    } catch {
      return { kind: "blocked", reason: "unavailable" };
    }
    const connectionId = detail.book.defaultConnectionId;
    const modelId = detail.book.defaultModelId;
    if (!connectionId || !modelId) return { kind: "blocked", reason: "no-model" };
    const lens = request.profileId === "reader-alpha" ? "alpha" : "beta";
    const profile = await builtinReaderProfile(lens);

    let captured: CapturedReaderSelection;
    try {
      captured = captureReaderSelection({
        selection: { bookId: request.bookId, chapters: request.chapters },
        book: detail,
        capturedAt: this.now()
      });
    } catch (error) {
      return preparedRefusal(error);
    }

    let connections: readonly ConnectionSummary[];
    try {
      connections = await this.providers.list();
    } catch {
      return { kind: "blocked", reason: "unavailable" };
    }
    const connection = connections.find((candidate) => candidate.id === connectionId);
    if (!connection) return { kind: "blocked", reason: "unavailable" };
    let catalogue: Catalogue;
    try {
      catalogue = await this.providers.models(connectionId);
    } catch {
      return { kind: "blocked", reason: "unavailable" };
    }
    const host = await deriveReaderHostFacts({
      hostSupported: this.supported,
      book: { bookId: request.bookId, title: detail.book.title, allowContributorTraining: detail.book.allowContributorTraining === true },
      destination: { connectionId, model: modelId },
      connections,
      catalogue
    });
    if (host.kind === "blocked") return { kind: "blocked", reason: host.reason };

    let envelope: ReviewEnvelope;
    try {
      envelope = await buildReviewEnvelope({
        contractVersion: 1,
        kind: "reader-review",
        requestId,
        capturedAt: this.now(),
        destination: host.facts.destination,
        environment: host.facts.environment,
        books: [{
          bookId: request.bookId,
          title: detail.book.title,
          consentSatisfied: host.facts.book.consentSatisfied,
          consentRevision: host.facts.book.consentRevision,
          termsRevision: host.facts.book.termsRevision,
          enabledTools: []
        }],
        prompt: request.prompt,
        profile,
        priorFeedback: [],
        sources: [...captured.sources]
      });
    } catch (error) {
      return preparedRefusal(error);
    }

    const pending: PendingReaderReview = {
      kind: "single",
      prepareId: request.prepareId,
      requestId,
      bookId: request.bookId,
      library: capturedLibrary,
      selection: { bookId: request.bookId, chapters: request.chapters.map((chapter) => ({
        chapterId: chapter.chapterId, ranges: chapter.ranges.map((range) => ({ start: range.start, end: range.end }))
      })) },
      prompt: request.prompt,
      profileId: request.profileId,
      envelope,
      terms: host.facts.terms,
      connection: host.facts.connection,
      priceFacts: host.facts.priceFacts,
      capturedAt: this.now()
    };
    let registrationMatches = false;
    try {
      registrationMatches = this.library() === capturedLibrary;
    } catch {
      registrationMatches = false;
    }
    if (!registrationMatches || this.pendingByPrepare.has(request.prepareId) || this.pendingByRequest.has(requestId) ||
        this.starting.has(requestId) || this.activeRuns.has(requestId)) {
      return { kind: "blocked", reason: "changed" };
    }
    this.pendingByRequest.set(requestId, pending);
    this.pendingByPrepare.set(request.prepareId, pending);
    return {
      kind: "ready",
      prepareId: request.prepareId,
      requestId,
      scopeDigest: envelope.scopeDigest,
      envelope,
      terms: [host.facts.terms],
      connection: host.facts.connection,
      priceFacts: host.facts.priceFacts,
      usage: reviewResourceUsage(envelope)
    };
  }

  async prepareMultiBook(request: ReaderReviewPrepareMultiBookRequest): Promise<ReaderReviewPrepareResult> {
    if (!this.supported) return { kind: "blocked", reason: "unavailable" };
    const requestId = `review-${request.prepareId}`;
    if (this.pendingByPrepare.has(request.prepareId) || this.pendingByRequest.has(requestId)) {
      return { kind: "blocked", reason: "changed" };
    }
    let capturedLibrary: ReviewLibrary;
    try {
      capturedLibrary = this.library();
    } catch {
      return { kind: "blocked", reason: "unavailable" };
    }
    const details: BookDetail[] = [];
    for (const entry of request.books) {
      try {
        details.push(await capturedLibrary.readBook(entry.bookId));
      } catch {
        return { kind: "blocked", reason: "unavailable" };
      }
    }
    // One destination for the whole request: every selected book must name the same connection
    // and model, so no book's text goes to a destination that book never named.
    const destinations = details.map((detail) => ({
      connectionId: detail.book.defaultConnectionId, modelId: detail.book.defaultModelId
    }));
    if (destinations.some((destination) => !destination.connectionId || !destination.modelId)) {
      return { kind: "blocked", reason: "no-model" };
    }
    const connectionId = destinations[0]?.connectionId;
    const modelId = destinations[0]?.modelId;
    if (!connectionId || !modelId ||
        destinations.some((destination) => destination.connectionId !== connectionId || destination.modelId !== modelId)) {
      return { kind: "blocked", reason: "invalid-selection" };
    }
    const lens = request.profileId === "reader-alpha" ? "alpha" : "beta";
    const profile = await builtinReaderProfile(lens);

    let captured: CapturedMultiBookReaderSelection;
    try {
      captured = captureMultiBookReaderSelection({
        selection: { books: request.books },
        books: details,
        capturedAt: this.now()
      });
    } catch (error) {
      return preparedRefusal(error);
    }

    let connections: readonly ConnectionSummary[];
    try {
      connections = await this.providers.list();
    } catch {
      return { kind: "blocked", reason: "unavailable" };
    }
    const connection = connections.find((candidate) => candidate.id === connectionId);
    if (!connection) return { kind: "blocked", reason: "unavailable" };
    let catalogue: Catalogue;
    try {
      catalogue = await this.providers.models(connectionId);
    } catch {
      return { kind: "blocked", reason: "unavailable" };
    }
    const derived: Array<{ bookId: string; title: string; facts: ReaderHostFacts }> = [];
    for (const detail of details) {
      const host = await deriveReaderHostFacts({
        hostSupported: this.supported,
        book: { bookId: detail.book.id, title: detail.book.title, allowContributorTraining: detail.book.allowContributorTraining === true },
        destination: { connectionId, model: modelId },
        connections,
        catalogue
      });
      if (host.kind === "blocked") return { kind: "blocked", reason: host.reason };
      derived.push({ bookId: detail.book.id, title: detail.book.title, facts: host.facts });
    }
    // The shared facts must agree across books; any disagreement fails closed rather than taking
    // one book's values. At this base they are book-independent, so this cannot fire.
    const first = derived[0]?.facts;
    if (!first || derived.some((entry) =>
        canonicalJson(entry.facts.destination) !== canonicalJson(first.destination) ||
        canonicalJson(entry.facts.environment) !== canonicalJson(first.environment) ||
        canonicalJson(entry.facts.connection) !== canonicalJson(first.connection) ||
        canonicalJson(entry.facts.priceFacts) !== canonicalJson(first.priceFacts))) {
      return { kind: "blocked", reason: "unavailable" };
    }

    let envelope: ReviewEnvelope;
    try {
      envelope = await buildReviewEnvelope({
        contractVersion: 1,
        kind: "reader-review",
        requestId,
        capturedAt: this.now(),
        destination: first.destination,
        environment: first.environment,
        books: derived.map((entry) => ({
          bookId: entry.bookId,
          title: entry.title,
          consentSatisfied: entry.facts.book.consentSatisfied,
          consentRevision: entry.facts.book.consentRevision,
          termsRevision: entry.facts.book.termsRevision,
          enabledTools: []
        })),
        prompt: request.prompt,
        profile,
        priorFeedback: [],
        sources: [...captured.sources]
      });
    } catch (error) {
      return preparedRefusal(error);
    }

    const pending: PendingReaderReview = {
      kind: "multi",
      prepareId: request.prepareId,
      requestId,
      library: capturedLibrary,
      bookIds: request.books.map((entry) => entry.bookId),
      selection: { books: request.books.map((entry) => ({
        bookId: entry.bookId, chapters: entry.chapters.map((chapter) => ({
          chapterId: chapter.chapterId, ranges: chapter.ranges.map((range) => ({ start: range.start, end: range.end }))
        }))
      })) },
      prompt: request.prompt,
      profileId: request.profileId,
      envelope,
      terms: derived.map((entry) => entry.facts.terms),
      connection: first.connection,
      priceFacts: first.priceFacts,
      capturedAt: this.now()
    };
    let registrationMatches = false;
    try {
      registrationMatches = this.library() === capturedLibrary;
    } catch {
      registrationMatches = false;
    }
    if (!registrationMatches || this.pendingByPrepare.has(request.prepareId) || this.pendingByRequest.has(requestId) ||
        this.starting.has(requestId) || this.activeRuns.has(requestId)) {
      return { kind: "blocked", reason: "changed" };
    }
    this.pendingByRequest.set(requestId, pending);
    this.pendingByPrepare.set(request.prepareId, pending);
    return {
      kind: "ready",
      prepareId: request.prepareId,
      requestId,
      scopeDigest: envelope.scopeDigest,
      envelope,
      terms: derived.map((entry) => entry.facts.terms),
      connection: first.connection,
      priceFacts: first.priceFacts,
      usage: reviewResourceUsage(envelope)
    };
  }

  async start(request: ReaderReviewStartRequest): Promise<ReaderReviewStartResult> {
    if (!this.supported) return { kind: "blocked", reason: "unavailable" };
    if (this.starting.has(request.requestId)) return { kind: "blocked", reason: "changed" };
    const pending = this.pendingByRequest.get(request.requestId);
    if (!pending || pending.requestId !== request.requestId ||
        pending.envelope.scopeDigest !== request.scopeDigest ||
        pending.envelope.requestId !== request.requestId) {
      return { kind: "blocked", reason: "changed" };
    }
    if (pending.kind === "multi") return this.startMulti(request, pending);
    this.starting.add(request.requestId);
    let active: ActiveReaderReview | null = null;
    try {
      const retirePending = () => {
        if (this.pendingByRequest.get(pending.requestId) === pending) this.pendingByRequest.delete(pending.requestId);
        if (this.pendingByPrepare.get(pending.prepareId) === pending) this.pendingByPrepare.delete(pending.prepareId);
      };
      const pendingGone = () =>
        this.pendingByRequest.get(pending.requestId) !== pending || this.pendingByPrepare.get(pending.prepareId) !== pending;
      const registrationChanged = () => {
        try {
          return this.library() !== pending.library;
        } catch {
          return true;
        }
      };
      const preDispatchSettlement = (): ReaderReviewStartResult | null => {
        if (pendingGone()) return { kind: "stopped" };
        if (registrationChanged()) {
          retirePending();
          return { kind: "blocked", reason: "changed" };
        }
        return null;
      };
      const initialSettlement = preDispatchSettlement();
      if (initialSettlement) return initialSettlement;
      let detail: BookDetail;
      try {
        detail = await pending.library.readBook(pending.bookId);
      } catch {
        return preDispatchSettlement() ?? { kind: "blocked", reason: "unavailable" };
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }

      let captured: CapturedReaderSelection;
      try {
        captured = captureReaderSelection({ selection: pending.selection, book: detail, capturedAt: this.now() });
      } catch {
        return preDispatchSettlement() ?? { kind: "blocked", reason: "changed" };
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }

      let connections: readonly ConnectionSummary[];
      try {
        connections = await this.providers.list();
      } catch {
        return preDispatchSettlement() ?? { kind: "blocked", reason: "unavailable" };
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }
      const connection = connections.find((candidate) => candidate.id === pending.envelope.destination.connectionId);
      if (!connection) return { kind: "blocked", reason: "changed" };

      let catalogue: Catalogue;
      try {
        catalogue = await this.providers.models(connection.id);
      } catch {
        return preDispatchSettlement() ?? { kind: "blocked", reason: "unavailable" };
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }

      let host: Awaited<ReturnType<typeof deriveReaderHostFacts>>;
      try {
        host = await deriveReaderHostFacts({
          hostSupported: this.supported,
          book: { bookId: pending.bookId, title: detail.book.title, allowContributorTraining: detail.book.allowContributorTraining === true },
          destination: { connectionId: pending.envelope.destination.connectionId, model: pending.envelope.destination.model },
          connections,
          catalogue
        });
      } catch (error) {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
        throw error;
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }
      if (host.kind === "blocked") {
        return { kind: "blocked", reason: host.reason === "permission" ? "permission" : host.reason === "no-model" ? "changed" : "unavailable" };
      }

      const currentSources: CurrentSource[] = captured.sources.map((source) => ({
        sourceId: source.sourceId, status: "available", source
      }));
      const currentFacts = {
        destination: host.facts.destination,
        environment: host.facts.environment,
        books: [{
          bookId: pending.bookId,
          title: detail.book.title,
          consentSatisfied: host.facts.book.consentSatisfied,
          consentRevision: host.facts.book.consentRevision,
          termsRevision: host.facts.book.termsRevision,
          enabledTools: [] as string[]
        }],
        profile: pending.envelope.profile
      };
      let reasons: Awaited<ReturnType<typeof checkReviewStart>>;
      try {
        reasons = await checkReviewStart(
          pending.envelope,
          { kind: "start", requestId: request.requestId, scopeDigest: request.scopeDigest },
          currentFacts,
          currentSources
        );
      } catch (error) {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
        throw error;
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }
      if (reasons.length) {
        return { kind: "blocked", reason: startRefusal(reasons, host.facts.environment.connectionAvailable) };
      }

      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }
      // Consume the request once before resolving a credential or making the provider call.
      retirePending();
      active = { requestId: pending.requestId, controller: new AbortController() };
      this.activeRuns.set(pending.requestId, active);
      const stillActive = () => this.activeRuns.get(pending.requestId) === active && !active?.controller.signal.aborted;
      const activeSettlement = (): ReaderReviewStartResult | null => {
        if (!stillActive()) return { kind: "stopped" };
        if (registrationChanged()) return { kind: "blocked", reason: "changed" };
        return null;
      };

      let credential: StoredCredential;
      try {
        credential = await this.providers.credential(pending.envelope.destination.connectionId);
      } catch {
        return activeSettlement() ?? { kind: "blocked", reason: "unavailable" };
      }
      {
        const settlement = activeSettlement();
        if (settlement) return settlement;
      }
      if (!active) return { kind: "stopped" };

      const startedAt = this.now();
      let output: string;
      try {
        output = (await this.transport.run({
          envelope: pending.envelope,
          credential,
          signal: active.controller.signal,
          guard: () => {
            const current = active;
            if (!current) return false;
            try {
              return this.activeRuns.get(pending.requestId) === current && !current.controller.signal.aborted &&
                this.library() === pending.library;
            } catch {
              return false;
            }
          }
        })).output;
      } catch (error) {
        if (!stillActive() || !active) return { kind: "stopped" };
        if (error instanceof ReviewGenerationRefusedError) return { kind: "blocked", reason: "changed" };
        const reason = failure(error, active.controller.signal, credential.provider);
        return reason ? { kind: "failed", reason } : { kind: "stopped" };
      }
      if (!stillActive()) return { kind: "stopped" };

      try {
        const run = await buildReaderRun({
          runId: pending.envelope.requestId,
          startedAt,
          completedAt: this.now(),
          envelope: pending.envelope,
          output
        });
        if (!stillActive()) return { kind: "stopped" };
        return { kind: "completed", run };
      } catch (error) {
        if (!stillActive()) return { kind: "stopped" };
        const reason = buildFailure(error, active.controller.signal);
        return reason ? { kind: "failed", reason } : { kind: "stopped" };
      }
    } finally {
      this.starting.delete(request.requestId);
      if (active && this.activeRuns.get(request.requestId) === active) this.activeRuns.delete(request.requestId);
    }
  }

  private async startMulti(request: ReaderReviewStartRequest, pending: PendingMultiReaderReview): Promise<ReaderReviewStartResult> {
    this.starting.add(request.requestId);
    let active: ActiveReaderReview | null = null;
    try {
      const retirePending = () => {
        if (this.pendingByRequest.get(pending.requestId) === pending) this.pendingByRequest.delete(pending.requestId);
        if (this.pendingByPrepare.get(pending.prepareId) === pending) this.pendingByPrepare.delete(pending.prepareId);
      };
      const pendingGone = () =>
        this.pendingByRequest.get(pending.requestId) !== pending || this.pendingByPrepare.get(pending.prepareId) !== pending;
      const registrationChanged = () => {
        try {
          return this.library() !== pending.library;
        } catch {
          return true;
        }
      };
      const preDispatchSettlement = (): ReaderReviewStartResult | null => {
        if (pendingGone()) return { kind: "stopped" };
        if (registrationChanged()) {
          retirePending();
          return { kind: "blocked", reason: "changed" };
        }
        return null;
      };
      const initialSettlement = preDispatchSettlement();
      if (initialSettlement) return initialSettlement;
      const details: BookDetail[] = [];
      try {
        for (const bookId of pending.bookIds) details.push(await pending.library.readBook(bookId));
      } catch {
        return preDispatchSettlement() ?? { kind: "blocked", reason: "unavailable" };
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }
      // Every book must still name the envelope destination; a defaults change between prepare
      // and start is refused here, before any provider call.
      const destination = pending.envelope.destination;
      if (details.some((detail) => detail.book.defaultConnectionId !== destination.connectionId ||
          detail.book.defaultModelId !== destination.model)) {
        return preDispatchSettlement() ?? { kind: "blocked", reason: "changed" };
      }

      let captured: CapturedMultiBookReaderSelection;
      try {
        captured = captureMultiBookReaderSelection({ selection: pending.selection, books: details, capturedAt: this.now() });
      } catch {
        return preDispatchSettlement() ?? { kind: "blocked", reason: "changed" };
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }

      let connections: readonly ConnectionSummary[];
      try {
        connections = await this.providers.list();
      } catch {
        return preDispatchSettlement() ?? { kind: "blocked", reason: "unavailable" };
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }
      const connection = connections.find((candidate) => candidate.id === pending.envelope.destination.connectionId);
      if (!connection) return { kind: "blocked", reason: "changed" };

      let catalogue: Catalogue;
      try {
        catalogue = await this.providers.models(connection.id);
      } catch {
        return preDispatchSettlement() ?? { kind: "blocked", reason: "unavailable" };
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }

      const derived: Array<{ bookId: string; title: string; facts: ReaderHostFacts }> = [];
      try {
        for (const detail of details) {
          const host = await deriveReaderHostFacts({
            hostSupported: this.supported,
            book: { bookId: detail.book.id, title: detail.book.title, allowContributorTraining: detail.book.allowContributorTraining === true },
            destination: { connectionId: pending.envelope.destination.connectionId, model: pending.envelope.destination.model },
            connections,
            catalogue
          });
          if (host.kind === "blocked") {
            return { kind: "blocked", reason: host.reason === "permission" ? "permission" : host.reason === "no-model" ? "changed" : "unavailable" };
          }
          derived.push({ bookId: detail.book.id, title: detail.book.title, facts: host.facts });
        }
      } catch (error) {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
        throw error;
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }
      const first = derived[0]?.facts;
      if (!first || derived.some((entry) =>
          canonicalJson(entry.facts.destination) !== canonicalJson(first.destination) ||
          canonicalJson(entry.facts.environment) !== canonicalJson(first.environment) ||
          canonicalJson(entry.facts.connection) !== canonicalJson(first.connection) ||
          canonicalJson(entry.facts.priceFacts) !== canonicalJson(first.priceFacts))) {
        return { kind: "blocked", reason: "unavailable" };
      }

      const currentSources: CurrentSource[] = captured.sources.map((source) => ({
        sourceId: source.sourceId, status: "available", source
      }));
      // Request order is envelope order: prepare stored both from the same book list.
      const currentFacts = {
        destination: first.destination,
        environment: first.environment,
        books: derived.map((entry) => ({
          bookId: entry.bookId,
          title: entry.title,
          consentSatisfied: entry.facts.book.consentSatisfied,
          consentRevision: entry.facts.book.consentRevision,
          termsRevision: entry.facts.book.termsRevision,
          enabledTools: [] as string[]
        })),
        profile: pending.envelope.profile
      };
      let reasons: Awaited<ReturnType<typeof checkReviewStart>>;
      try {
        reasons = await checkReviewStart(
          pending.envelope,
          { kind: "start", requestId: request.requestId, scopeDigest: request.scopeDigest },
          currentFacts,
          currentSources
        );
      } catch (error) {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
        throw error;
      }
      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }
      if (reasons.length) {
        return { kind: "blocked", reason: startRefusal(reasons, first.environment.connectionAvailable) };
      }

      {
        const settlement = preDispatchSettlement();
        if (settlement) return settlement;
      }
      // Consume the request once before resolving a credential or making the provider call.
      retirePending();
      active = { requestId: pending.requestId, controller: new AbortController() };
      this.activeRuns.set(pending.requestId, active);
      const stillActive = () => this.activeRuns.get(pending.requestId) === active && !active?.controller.signal.aborted;
      const activeSettlement = (): ReaderReviewStartResult | null => {
        if (!stillActive()) return { kind: "stopped" };
        if (registrationChanged()) return { kind: "blocked", reason: "changed" };
        return null;
      };

      let credential: StoredCredential;
      try {
        credential = await this.providers.credential(pending.envelope.destination.connectionId);
      } catch {
        return activeSettlement() ?? { kind: "blocked", reason: "unavailable" };
      }
      {
        const settlement = activeSettlement();
        if (settlement) return settlement;
      }
      if (!active) return { kind: "stopped" };

      const startedAt = this.now();
      let output: string;
      try {
        output = (await this.transport.run({
          envelope: pending.envelope,
          credential,
          signal: active.controller.signal,
          guard: () => {
            const current = active;
            if (!current) return false;
            try {
              return this.activeRuns.get(pending.requestId) === current && !current.controller.signal.aborted &&
                this.library() === pending.library;
            } catch {
              return false;
            }
          }
        })).output;
      } catch (error) {
        if (!stillActive() || !active) return { kind: "stopped" };
        if (error instanceof ReviewGenerationRefusedError) return { kind: "blocked", reason: "changed" };
        const reason = failure(error, active.controller.signal, credential.provider);
        return reason ? { kind: "failed", reason } : { kind: "stopped" };
      }
      if (!stillActive()) return { kind: "stopped" };

      try {
        const run = await buildReaderRun({
          runId: pending.envelope.requestId,
          startedAt,
          completedAt: this.now(),
          envelope: pending.envelope,
          output
        });
        if (!stillActive()) return { kind: "stopped" };
        return { kind: "completed", run };
      } catch (error) {
        if (!stillActive()) return { kind: "stopped" };
        const reason = buildFailure(error, active.controller.signal);
        return reason ? { kind: "failed", reason } : { kind: "stopped" };
      }
    } finally {
      this.starting.delete(request.requestId);
      if (active && this.activeRuns.get(request.requestId) === active) this.activeRuns.delete(request.requestId);
    }
  }

  async stop(request: ReaderReviewStopRequest): Promise<ReaderReviewStopResult> {
    const active = this.activeRuns.get(request.requestId);
    if (active) {
      active.controller.abort();
      this.activeRuns.delete(request.requestId);
      return "stopped";
    }
    const pending = this.pendingByRequest.get(request.requestId);
    if (pending) {
      this.pendingByRequest.delete(pending.requestId);
      this.pendingByPrepare.delete(pending.prepareId);
      return "not-started";
    }
    return "unconfirmed";
  }

  async cancelPrepare(request: ReaderReviewCancelPrepareRequest): Promise<ReaderReviewCancelResult> {
    const pending = this.pendingByPrepare.get(request.prepareId);
    if (!pending) return "not-found";
    this.pendingByRequest.delete(pending.requestId);
    this.pendingByPrepare.delete(pending.prepareId);
    return "cancelled";
  }
}
