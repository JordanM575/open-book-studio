import {
  bookSchema,
  chapterMetaSchema,
  SCHEMA_VERSION,
  type BookChanges,
  type BookDetail,
  type BookEditResult,
  type BookListing,
  type BookMeta,
  type BookReadIssue,
  type BookSummary,
  type Chapter,
  type ChapterReadIssue,
  type ChapterReadIssueReason,
  type ChapterConflict,
  type ChapterMeta,
  type ReorderChapterResult,
  type ReorderDirection,
  type SearchHit,
  type SaveChapterResult
} from "../schema";
import {
  bookStudioMetadataSchema,
  bookTagsEditSchema,
  chapterPortableEditSchema,
  readBookStudioMetadata,
  readChapterStudioMetadata,
  type BookStudioMetadata,
  type BookPortableMetadataSnapshot,
  type BookTagsEdit,
  type ChapterPortableEdit,
  type ChapterPortableMetadataSnapshot,
  type PortableMetadataWriteResult
} from "../portable-metadata";
import {
  FormatError,
  chapterFileName,
  compareChapterFileNames,
  countWords,
  isConflictCopyName,
  normalizeBody,
  parseChapterFile,
  parseOrderFromFileName,
  serializeChapter,
  serializeChapterEnvelope,
  serializeChapterMetadataOnly
} from "../markdown";
import {
  matterHash,
  matterSchema,
  orderSections,
  readMatter,
  type BookMatter,
  type SaveMatterResult
} from "../matter";
import { isWellFormedScalarText } from "../unicode";
import { INCOMPLETE_CHAPTER_CHARACTER, LibraryError, LibraryPortError } from "./errors";
import { atomicOverlaps, mergeValue, rewrite, sameValue } from "./book-merge";
import { assertBookWritable, assertSchemaVersion } from "./schema-guard";
import { planMove } from "./order";
import { libraryPathFromArchivePath, libraryPathToArchivePath, toLibraryFilePath } from "./path";
import type { LibraryPath } from "./path";
import {
  bookFilePath,
  bookPath,
  bookTrashPath,
  booksPath,
  chapterDisplayPath,
  chapterPath,
  chaptersPath,
  checkpointsPath,
  conflictDisplayPath,
  conflictPath,
  conflictsPath,
  libraryIndexPath,
  stagingBookFilePath,
  stagingChapterPath,
  stagingPath,
  studioPath,
  syncJournalPath,
  threadsPath,
  trashPath
} from "./paths";
import type {
  CommitFileResult,
  FileExpectation,
  LibraryDeviceInfo,
  LibraryEnvironment,
  LibraryFileSnapshot,
  LibraryPort,
  LibraryWriteHost
} from "./port";
import { locationHealth, type LocationHealth } from "../sync/health";
import {
  acceptDriftPaths,
  journalForScan,
  noteMovedPrefix,
  notePlannedWrite,
  noteRemovedFiles,
  noteWrittenFiles,
  readSyncJournal,
  supersedePlannedWriteNotes,
  updateSyncJournal,
  writeSyncJournal,
  type PlannedWriteOutcome
} from "../sync/journal";
import { scanLibrary } from "../sync/scan";
import { detectDrift } from "../sync/detector";
import type { DriftReport } from "../sync/types";
import { ChapterHistoryStore } from "./history-store";
import { ChapterHistoryRestore, type HistoryChapterWrite, type HistoryMutationResult, type HistoryRecovery } from "./history-restore";
import { PlanningService } from "../planning/service";
import { PlanningRecovery } from "./planning-recovery";
import { ReviewRecordStore } from "../review/record-store";
import { CampaignContinuationStore } from "../review/campaign-continuation-store";
import { WorkflowRecordStore } from "../workflow/record-store";
import {
  AdoptionReceiptStore,
  type AdoptionRecordingResult
} from "../workflow/adoption-receipt-store";
import { WorkflowRecordError } from "../workflow/record-error";
import type { Owner, Reference } from "../authoring/contracts";
import type { EffectPhase } from "../authoring/lifecycle";
import { GoalService, type GoalHost } from "../organization/goals";
import { AnnotationService } from "../organization/annotations";
import { CollectionService, type CollectionHost } from "../organization/collections";
import {
  HistoryError,
  historyDirectory,
  historyFilePath,
  readHistoryEnvelope,
  sameHistoryBase,
  type HistoryDeleteInput,
  type HistoryRestoreInput,
  type HistoryUndoInput,
  type HistoryCaptureInput,
  type HistoryComparison,
  type HistoryListing,
  type HistoryReadInput,
  type HistoryScope,
  type StoredHistoryRecord
} from "./history";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

/**
 * The product's library rules, independent of where the bytes live.
 *
 * A host supplies a `LibraryPort` (filesystem, folder handle, origin storage) and runtime
 * primitives. Everything promised about the format — checked saves, conflict copies, trash,
 * the derived catalog — is implemented here once.
 */
/**
 * A chapter field change where "leave it alone" and "clear it" are different things.
 *
 * `Partial<Pick<…>>` says a key may be missing; this says a key may also be present and
 * undefined, which is what a parsed request body actually produces.
 */
export type ChapterMetaPatch = {
  [K in "title" | "synopsis" | "purpose" | "notes" | "arc" | "order" | "isPrologue" | "color"]?:
    | ChapterMeta[K]
    | undefined;
};

/** A book field change where a key may be missing *or* present and undefined. */
export type BookPatch = { [K in keyof BookMeta]?: BookMeta[K] | undefined };

/** Where a kept conflict copy went, or that the chapter was no longer the version read. */
export type KeepConflictCopyResult = { status: "kept"; savedAs: string } | { status: "changed" };

export class LibraryService {
  private readonly writes = new Map<string, Promise<unknown>>();
  /** Library-root records. A book id is never a key here, so a book schema cannot block them. */
  private readonly rootWrites = new Map<string, Promise<unknown>>();
  readonly planning: PlanningService;
  readonly goals: GoalService;
  readonly collections: CollectionService;
  readonly annotations: AnnotationService;
  readonly planningRecovery: PlanningRecovery;
  /** Explicit saved review records (039 T014). Leaf APIs only; no IPC/UI mounting here. */
  readonly reviewRecords: ReviewRecordStore;
  /** Checked workflow records (037 T023). Leaf APIs only; no scheduler/execution/publication here. */
  readonly workflowRecords: WorkflowRecordStore;
  /** Checked campaign continuation storage (039 T014/T015). Leaf APIs only; no host execution here. */
  readonly campaignContinuations: CampaignContinuationStore;
  /** Recorded adoption receipts (037 FR-017/T032). Only `recordConfirmedAdoptionReceipt` writes them. */
  readonly adoptionReceipts: AdoptionReceiptStore;

  private constructor(
    private readonly env: LibraryEnvironment,
    private readonly device: LibraryDeviceInfo
  ) {
    const host: GoalHost = {
      storage: env.storage, runtime: env.runtime, deviceId: device.id,
      withBook: (bookId, work) => this.serializeWrite(bookId, work),
      commitFile: (path, bytes, expected) => this.commitBytes(path, bytes, expected),
      // Already inside the shared queue: never acquire it again here.
      readSavedBook: async (bookId) => {
        const { book } = await this.readBookFile(bookId);
        const { chapters, chapterReadIssues, copies } = await this.readChaptersWithIssues(bookId, true);
        return { book, chapters, chapterReadIssues: [...chapterReadIssues, ...copies.map((copy) => ({
          fileName: copy.path, order: copy.order, reason: "invalid-format" as const
        }))] };
      }
    };
    this.planning = new PlanningService(host);
    this.goals = new GoalService(host);
    this.annotations = new AnnotationService(host);
    const collections: CollectionHost = {
      storage: env.storage, runtime: env.runtime, deviceId: device.id,
      withCollections: (work) => this.serializeRoot("collections", work),
      commitFile: (path, bytes, expected) => this.commitBytes(path, bytes, expected)
    };
    this.collections = new CollectionService(collections);
    this.planningRecovery = new PlanningRecovery(host, env.storage);
    this.reviewRecords = new ReviewRecordStore({
      ...this.writeHost,
      storage: env.storage,
      runtime: env.runtime,
      deviceId: device.id
    });
    this.workflowRecords = new WorkflowRecordStore({
      ...this.writeHost,
      storage: env.storage,
      runtime: env.runtime,
      deviceId: device.id
    });
    this.adoptionReceipts = new AdoptionReceiptStore({
      ...this.writeHost,
      storage: env.storage,
      runtime: env.runtime,
      deviceId: device.id
    });
    this.campaignContinuations = new CampaignContinuationStore({
      ...this.writeHost,
      storage: env.storage,
      runtime: env.runtime,
      deviceId: device.id,
      ...(typeof env.storage.createImmutableFile === "function"
        ? { createImmutableFile: (path: LibraryPath, bytes: Uint8Array) => this.createImmutableBytes(path, bytes) }
        : {})
    });
  }

  static async open(env: LibraryEnvironment): Promise<LibraryService> {
    await ensureLayout(env.storage);
    const device = await env.storage.deviceInfo();
    const service = new LibraryService(env, device);
    await service.rebuildCatalog();
    return service;
  }

  get deviceId(): string {
    return this.device.id;
  }

  get deviceName(): string {
    return this.device.name;
  }

  /** The storage port this service was opened with, for trusted host capture that must read through the same adapter. */
  get libraryPort(): LibraryPort {
    return this.env.storage;
  }

  /**
   * Checked writes for a core store that owns its files beside the manuscript. Conversations use
   * this so their whole read-modify-write joins the book's existing queue and their commits take the
   * same journal path as prose. Nothing else may construct an equivalent writer.
   */
  get writeHost(): LibraryWriteHost {
    return {
      withBook: (bookId, work) => this.serializeWrite(bookId, work),
      commitFile: (path, bytes, expected, beforePort) => this.commitBytes(path, bytes, expected, beforePort),
      ...(typeof this.env.storage.createImmutableFile === "function"
        ? { createImmutableFile: (path: LibraryPath, bytes: Uint8Array, beforePort?: () => boolean) =>
          this.createImmutableBytes(path, bytes, beforePort) }
        : {}),
      moveFile: (from, to) => this.env.storage.moveFile(from, to)
    };
  }

  /**
   * Record the adoption receipt for one confirmed adoption (037 FR-017 / ADR 0019).
   *
   * The confirmation point is the checked effect record already saved through
   * `workflowRecords.saveEffect`: only a record whose phase is `confirmed`,
   * with a receipt carrying `resultVersion`/`resultHash` and its instant, is
   * an adoption this method will record. That record carries the adopting
   * owner, the exact candidate and the target chapter; it does not carry a
   * grant or direction reference, so the caller supplies those two references
   * from the current host permission and direction — they are never derived
   * from the effect, its policy or its attempt here.
   *
   * A receipt that cannot be recorded never rolls the confirmed effect back:
   * the result reports `confirmed-unrecorded` with the recording failure's
   * code and claims no receipt. Recording itself, including reading the
   * current maximum sequence, happens inside the per-book queue in
   * `AdoptionReceiptStore.recordConfirmedAdoption`; there is no second
   * writer and no new adoption, grant or candidate path here.
   */
  async recordConfirmedAdoptionReceipt(
    bookId: string,
    runId: string,
    effectId: string,
    refs: { grant: Reference<"grant">; direction: Reference<"direction"> }
  ): Promise<AdoptionRecordingResult> {
    const effect = await this.workflowRecords.readEffect(bookId, runId, effectId);
    if (!effect) {
      throw new WorkflowRecordError(
        "not-found",
        "That confirmed effect is unavailable. No adoption receipt was recorded."
      );
    }
    const record = effect.record as unknown as {
      phase?: unknown;
      owner?: unknown;
      candidate?: unknown;
      target?: { chapterId?: unknown } | null;
      receipt?: {
        resultVersion?: unknown;
        resultHash?: unknown;
        at?: unknown;
      } | null;
    };
    return this.adoptionReceipts.recordConfirmedAdoption(bookId, runId, {
      phase: record.phase as EffectPhase,
      owner: record.owner as Owner,
      chapterId: record.target?.chapterId as string,
      candidate: record.candidate as Reference<"artifact">,
      resultVersion: record.receipt?.resultVersion as number,
      resultHash: record.receipt?.resultHash as string,
      grant: refs.grant,
      direction: refs.direction,
      adoptedAt: record.receipt?.at as string
    });
  }

  /**
   * Watch author-owned paths for changes made outside this service. The adapter may not support
   * watching; then this returns a no-op and the studio keeps its save-time conflict checks.
   */
  watch(onChange: (path: string) => void): () => void {
    const storage = this.env.storage;
    if (!storage.watch) return () => {};
    const stops = [booksPath(), trashPath()].map((root) =>
      storage.watch!(root, (changed) => {
        try {
          onChange(libraryPathToArchivePath(changed));
        } catch {
          // A provider event on the root or an unsafe name is not a book file.
        }
      })
    );
    return () => {
      for (const stop of stops) stop();
    };
  }

  /**
   * Derive the location health line from a fresh read-only scan. The scan never
   * reads placeholders as content and never writes; the journal keeps reviewed
   * conflict copies from being reported again.
   */
  async locationHealth(): Promise<LocationHealth> {
    const { files } = await scanLibrary(this.env.storage);
    const journal = await readSyncJournal(this.env.storage, this.device.id);
    return locationHealth(files, journal);
  }

  /**
   * The drift report for the review dialog. Read-only: the scan never writes, placeholders are
   * never mistaken for content, and a second scan reports the same entries until the author
   * accepts them. Chapter ids with unsaved editor text turn an outside edit into `both-changed`.
   */
  /**
   * Record the first baseline for a library that has never been scanned. Only writes when no
   * journal file exists at all: a corrupt, foreign or newer journal is left alone for the author
   * to review and rebuild through `acceptDrift`. Returns whether a baseline was written.
   */
  establishBaseline(): Promise<boolean> {
    const { storage } = this.env;
    return updateSyncJournal(storage, async () => {
      const existing = await storage.readFile(syncJournalPath(this.device.id));
      if (existing) return false;
      const { files } = await scanLibrary(storage);
      const now = this.env.runtime.now();
      supersedePlannedWriteNotes(storage, this.device.id);
      await writeSyncJournal(
        storage,
        journalForScan({ deviceId: this.device.id, previous: null, files, now })
      );
      return true;
    });
  }

  async checkDrift(dirtyChapterIds?: Iterable<string>): Promise<DriftReport> {
    const { files } = await scanLibrary(this.env.storage);
    const journal = await readSyncJournal(this.env.storage, this.device.id);
    const now = this.env.runtime.now();
    if (dirtyChapterIds === undefined) return detectDrift({ journal, files, now });
    return detectDrift({ journal, files, dirtyChapterIds, now });
  }

  /**
   * Fold reviewed paths into this device's baseline and return the fresh report. Only the listed
   * paths change: accepting one change never reviews another. Call after the author has reviewed
   * the report, never during detection.
   */
  acceptDrift(paths: string[]): Promise<DriftReport> {
    return updateSyncJournal(this.env.storage, async () => {
      const { files } = await scanLibrary(this.env.storage);
      const previous = await readSyncJournal(this.env.storage, this.device.id);
      const now = this.env.runtime.now();
      const next = acceptDriftPaths({ deviceId: this.device.id, previous, files, accept: paths, now });
      supersedePlannedWriteNotes(this.env.storage, this.device.id, previous ? paths : undefined);
      await writeSyncJournal(this.env.storage, next);
      return detectDrift({ journal: next, files, now });
    });
  }

  /**
   * Note files this device wrote or removed beside the service, such as an agent turn's undo
   * checkpoints, in its sync baseline, so the next drift scan reads them as its own. Archive-form
   * paths. Best-effort, like every other note: a failed note leaves a reviewable report.
   */
  async noteOwnFiles(files: { written?: string[]; removed?: string[] }): Promise<void> {
    const now = this.env.runtime.now();
    await noteWrittenFiles({ storage: this.env.storage, deviceId: this.device.id, paths: files.written ?? [], now });
    await noteRemovedFiles({ storage: this.env.storage, deviceId: this.device.id, paths: files.removed ?? [], now });
  }

  /* -------------------------------------------------------------------- books */

  async listBooks(): Promise<BookSummary[]> {
    return (await this.listBooksWithIssues()).books;
  }

  /**
   * Every book that opens, newest first, and every book folder that does not, with the reason. A
   * newer, half-synced or damaged book must not hide the rest of the library, and must not vanish
   * either: the grid says why it cannot open. Its folder is never changed or deleted automatically.
   */
  async listBooksWithIssues(): Promise<BookListing> {
    const books: { summary: BookSummary; sortKey: ReturnType<typeof bookUpdateSortKey> }[] = [];
    const bookReadIssues: BookReadIssue[] = [];
    for (const entry of await this.env.storage.listDirectory(booksPath())) {
      if (entry.kind !== "directory" || entry.name.startsWith(".")) continue;
      try {
        const summary = summarize(await this.readBook(entry.name));
        books.push({ summary, sortKey: bookUpdateSortKey(summary.updatedAt) });
      } catch (error: unknown) {
        bookReadIssues.push(await this.bookReadIssue(entry.name, error));
      }
    }
    books.sort(({ sortKey: a }, { sortKey: b }) => {
      if (a.wholeSecondMs !== b.wholeSecondMs) return b.wholeSecondMs - a.wholeSecondMs;
      if (a.fraction === b.fraction) return 0;
      return a.fraction < b.fraction ? 1 : -1;
    });
    bookReadIssues.sort((a, b) => a.folder.localeCompare(b.folder));
    return { books: books.map(({ summary }) => summary), bookReadIssues };
  }

  async createBook(input: {
    title: string;
    description?: string | undefined;
    outline?: string | undefined;
    studioMetadata?: BookStudioMetadata | undefined;
  }): Promise<BookMeta> {
    // Quick Start must never drop unsupported Guided fields and publish an incomplete book.
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Reflect.ownKeys(input).some((key) => typeof key !== "string" || !["title", "description", "outline", "studioMetadata"].includes(key))) {
      throw new LibraryError("invalid", "These book creation details are not supported.");
    }
    // New metadata is validated before allocating an identity or touching the library layout.
    const metadata = input.studioMetadata === undefined ? undefined : bookStudioMetadataSchema.safeParse(input.studioMetadata);
    if (metadata && !metadata.success) throw new LibraryError("invalid", "The book details are not valid.");
    const studioMetadata = metadata?.success ? metadata.data : undefined;
    const now = this.env.runtime.now();
    const id = this.env.runtime.newId("book");
    const book = bookSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      id,
      title: input.title.trim() || "Untitled book",
      description: input.description ?? "",
      outline: input.outline ?? "",
      ...(studioMetadata && (studioMetadata.tags?.length || studioMetadata.narrator) ? { studioMetadata } : {}),
      createdAt: now,
      updatedAt: now
    });
    await this.ensureBookLayout(id);
    const result = await this.commitText(bookFilePath(id), `${JSON.stringify(book, null, 2)}\n`, { kind: "absent" });
    if (result.status !== "written") {
      throw new LibraryError("io", "A book with this identity already exists. Nothing was overwritten.");
    }
    await this.rebuildCatalog();
    return book;
  }

  async readBook(bookId: string): Promise<BookDetail> {
    const { book } = await this.readBookFile(bookId);
    const { chapters, chapterReadIssues } = await this.readChaptersWithIssues(bookId);
    return { book, chapters, chapterReadIssues };
  }

  /**
   * Internal host preparation only: collect saved manuscript bytes from this already-open owner.
   * Start/end membership and byte hashes agree, but this is not a simultaneous snapshot; changes
   * that return to the same bytes between observations cannot be detected. No write, destination,
   * provider or renderer authority is granted by this result. Hashes describe exact saved raw bytes;
   * Chapter.content is the ordinary normalized body, not a raw byte transcript. A chapter without
   * a stored ID uses the ordinary path-derived fallback; it is not a persisted authority token.
   */
  async captureSavedManuscript(bookId: string): Promise<Readonly<{ detail: BookDetail; bookSha256: string }>> {
    const storage = this.env.storage;
    const maxBookBytes = 16 * 1024 * 1024;
    const maxChapterBytes = 16 * 1024 * 1024;
    const maxTotalBytes = 64 * 1024 * 1024;
    const maxChapters = 2_000;
    // The current port returns directory arrays, not a bounded iterator. Reject oversized
    // results before inspecting entries; actual adapter enumeration resource bounds remain separate.
    const maxListingEntries = 4_096;
    const maxFrozenObjects = 100_000;
    let refusal: LibraryError | null = null;
    const refuse = (code: ConstructorParameters<typeof LibraryError>[0], message: string): never => {
      refusal = new LibraryError(code, message);
      throw refusal;
    };
    const changed = (): never => refuse("io", "The saved manuscript changed during collection. Nothing was frozen.");
    const incomplete = (): never => refuse("io", "The complete saved chapter set is unavailable. Nothing was frozen.");
    const oversized = (): never => refuse("io", "The saved manuscript exceeds the collection limit. Nothing was frozen.");
    const unreadable = (): never => refuse("format", "A saved manuscript file could not be read. Nothing was frozen.");
    const candidate = (name: string): boolean =>
      (name.endsWith(".md") && !isConflictCopyName(name)) || /^\..+\.md\.icloud$/.test(name);

    try {
      if (typeof bookId !== "string" || !/^book_[A-Za-z0-9-]{6,}$/.test(bookId)) {
        refuse("invalid", "The saved book identity is invalid. Nothing was frozen.");
      }
      const inspect = storage.inspectDirectory?.bind(storage);
      if (!inspect) return incomplete();

      const read = async (path: LibraryPath, maxBytes: number): Promise<LibraryFileSnapshot> => {
        let snapshot: LibraryFileSnapshot | null;
        try {
          snapshot = await storage.readFile(path, { maxBytes });
        } catch (error) {
          if (error instanceof LibraryPortError && error.code === "too-large") oversized();
          return unreadable();
        }
        if (!snapshot) return unreadable();
        if (snapshot.bytes.byteLength > maxBytes) oversized();
        // Own the observed bytes before an asynchronous digest or parser can use them.
        const own = { ...snapshot, bytes: new Uint8Array(snapshot.bytes) };
        if ((await this.env.runtime.sha256(own.bytes)) !== own.sha256) unreadable();
        return own;
      };

      const chapterNames = async (): Promise<string[]> => {
        const parent = await inspect(bookPath(bookId));
        if (parent.length > maxListingEntries) oversized();
        if (parent.filter((entry) => entry.name === "chapters" && entry.kind === "directory").length !== 1 ||
            parent.filter((entry) => entry.name === "chapters").length !== 1) incomplete();
        const path = chaptersPath(bookId);
        const inspected = await inspect(path);
        const listed = await storage.listDirectory(path);
        if (inspected.length > maxListingEntries || listed.length > maxListingEntries) oversized();
        const names = (entries: ReadonlyArray<{ name: string; kind: string }>): string[] => {
          const result: string[] = [];
          const seen = new Set<string>();
          for (const entry of entries) {
            if (!candidate(entry.name)) continue;
            if (entry.kind !== "file" || entry.name.endsWith(".icloud") || seen.has(entry.name)) incomplete();
            seen.add(entry.name);
            result.push(entry.name);
          }
          return result.sort(compareChapterFileNames);
        };
        const expected = names(inspected);
        const actual = names(listed);
        if (expected.length > maxChapters) oversized();
        if (JSON.stringify(expected) !== JSON.stringify(actual)) incomplete();
        return expected;
      };

      const bookSnapshot = await read(bookFilePath(bookId), maxBookBytes);
      let rawText: string;
      try {
        rawText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bookSnapshot.bytes);
      } catch {
        return unreadable();
      }
      // Bound the raw structure before parsing: even a duplicate key's discarded value must
      // not hide deep or enormous input from the second, quiet lossless parser.
      const collections: number[] = [];
      let structuralTokens = 0;
      let quoted = false;
      for (let index = 0; index < rawText.length; index += 1) {
        const character = rawText[index];
        if (quoted) {
          if (character === "\\") index += 1;
          else if (character === '"') quoted = false;
        } else if (character === '"') {
          quoted = true;
        } else if (character === "{" || character === "[") {
          collections.push(1);
          if (++structuralTokens > maxFrozenObjects || collections.length > 32) oversized();
        } else if (character === "}" || character === "]") {
          if (collections.pop() === undefined) unreadable();
        } else if (character === ",") {
          const current = collections.length - 1;
          if (current < 0) unreadable();
          const count = (collections[current] ?? 0) + 1;
          collections[current] = count;
          if (++structuralTokens > maxFrozenObjects || count > 20_000) oversized();
        }
      }
      if (quoted || collections.length !== 0) unreadable();
      let rawBook: unknown;
      try {
        rawBook = JSON.parse(rawText);
        // JSON.parse accepts duplicate object keys and lossy numbers. The existing quiet,
        // unique-key/lossless value codec must agree before any saved identity is selected.
        if (!sameValue(readHistoryEnvelope(`---\n${rawText.trim()}\n---\n`).metadata, rawBook)) unreadable();
      } catch {
        return unreadable();
      }
      const rawVersion = (rawBook as { schemaVersion?: unknown } | null)?.schemaVersion;
      if (typeof rawVersion !== "number" || !Number.isInteger(rawVersion) || rawVersion < 1) {
        refuse("format", "The saved book schema is invalid. Nothing was frozen.");
      }
      if (typeof rawVersion === "number" && rawVersion > SCHEMA_VERSION) {
        refuse("newer-schema", "This book was saved by a newer version. Nothing was frozen.");
      }
      const parsedBook = bookSchema.safeParse(rawBook);
      if (!parsedBook.success) return unreadable();
      const book = parsedBook.data;
      if (book.id !== bookId) refuse("format", "The saved book identity does not match. Nothing was frozen.");
      if (readMatter(book).issue) refuse("format", "The saved front and back matter could not be read. Nothing was frozen.");

      const initialNames = await chapterNames();
      const chapters: Chapter[] = [];
      const observations = new Map<string, { sha256: string; bytes: number }>();
      const identities = new Set<string>();
      let totalBytes = bookSnapshot.bytes.byteLength;
      for (const fileName of initialNames) {
        const limit = Math.min(maxChapterBytes, maxTotalBytes - totalBytes);
        const snapshot = await read(chapterPath(bookId, fileName), limit);
        totalBytes += snapshot.bytes.byteLength;
        let chapter: Chapter;
        try {
          const raw = new TextDecoder("utf-8", { fatal: true }).decode(snapshot.bytes);
          const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
          if (header) {
            // Same recognized envelope as parseChapterFile, but refuse unsupported/ambiguous YAML
            // without its diagnostic logging path. Keep the ordinary metadata/body projection.
            if (header[0].length > 1_048_576 || textEncoder.encode(header[0]).byteLength > 1_048_576) return oversized();
            // Conservative pre-parse YAML budget: line/indentation and compact/flow nesting.
            // Literal punctuation can also reach these limits; this internal capture refuses
            // rather than handing an unbounded natural-language header to the recursive codec.
            const lines = (header[1] ?? "").split(/\r?\n/);
            if (lines.length > 4_096) return oversized();
            let flowDepth = 0;
            let yamlTokens = lines.length;
            for (const line of lines) {
              const indent = /^ */.exec(line)?.[0].length ?? 0;
              const compact = /^(?:[-?] +)+/.exec(line.slice(indent))?.[0] ?? "";
              if (indent > 128 || compact.length > 64) return oversized();
              for (const character of line) {
                if (character === "[" || character === "{" || character === "," || character === ":") {
                  if (++yamlTokens > maxFrozenObjects) return oversized();
                }
                if (character === "[" || character === "{") {
                  if (++flowDepth > 32) return oversized();
                } else if (character === "]" || character === "}") {
                  flowDepth = Math.max(0, flowDepth - 1);
                }
              }
            }
            const envelope = readHistoryEnvelope(raw);
            const metadata = envelope.metadata;
            if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) return unreadable();
            const fallback = await this.fallbackMeta(fileName, snapshot.createdAt, snapshot.modifiedAt);
            const projected = chapterMetaSchema.safeParse({ ...fallback, ...metadata });
            if (!projected.success) return unreadable();
            chapter = chapterFrom(projected.data, envelope.content, fileName, snapshot.sha256);
          } else {
            // Plain Markdown has a deterministic path-derived fallback identity, not a stored ID.
            chapter = await this.chapterFromSnapshot(bookId, fileName, snapshot, true);
          }
        } catch (error) {
          if (refusal !== null && error === refusal) throw refusal;
          return unreadable();
        }
        if (!/^ch_[A-Za-z0-9-]{6,}$/.test(chapter.id) || identities.has(chapter.id)) {
          refuse("format", "A saved chapter has an invalid or repeated identity. Nothing was frozen.");
        }
        identities.add(chapter.id);
        observations.set(fileName, { sha256: snapshot.sha256, bytes: snapshot.bytes.byteLength });
        chapters.push(chapter);
      }
      chapters.sort((a, b) => a.order - b.order || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

      const closingBook = await read(bookFilePath(bookId), maxBookBytes);
      if (closingBook.sha256 !== bookSnapshot.sha256) changed();
      if (JSON.stringify(await chapterNames()) !== JSON.stringify(initialNames)) changed();
      for (const fileName of initialNames) {
        const observed = observations.get(fileName)!;
        const closing = await read(chapterPath(bookId, fileName), observed.bytes);
        if (closing.sha256 !== observed.sha256) changed();
      }
      if (JSON.stringify(await chapterNames()) !== JSON.stringify(initialNames)) changed();

      const result = { detail: { book, chapters, chapterReadIssues: [] }, bookSha256: bookSnapshot.sha256 };
      // All values are parsed JSON or our own records, not raw byte views. Freeze iteratively to
      // keep deeply nested unknown metadata from consuming the call stack.
      const pending: object[] = [result];
      const seen = new Set<object>();
      while (pending.length) {
        const value = pending.pop()!;
        if (seen.has(value)) continue;
        seen.add(value);
        if (seen.size > maxFrozenObjects) oversized();
        for (const item of Object.values(value)) {
          if (typeof item === "object" && item !== null && !seen.has(item)) pending.push(item);
        }
        Object.freeze(value);
      }
      return result;
    } catch (error) {
      if (refusal !== null && error === refusal) throw refusal;
      throw new LibraryError("io", "The saved manuscript could not be collected. Nothing was frozen.");
    }
  }

  /** `book.json` as stored, and the book it holds. */
  private async readBookFile(bookId: string): Promise<{ snapshot: LibraryFileSnapshot; book: BookMeta }> {
    const path = bookFilePath(bookId);
    const snapshot = await this.env.storage.readFile(path);
    if (!snapshot) throw new LibraryError("not-found", `No book called ${bookId} in this library.`);
    return { snapshot, book: parseBookJson(textDecoder.decode(snapshot.bytes), libraryPathToArchivePath(path)) };
  }

  async updateBook(bookId: string, patch: BookPatch): Promise<BookMeta> {
    // The matter changes only through `saveMatter`, which checks what the author edited.
    const { matter: _matter, ...fields } = patch;
    return this.serializeWrite(bookId, async () => {
      const { snapshot, book: current } = await this.readBookFile(bookId);
      const next = bookSchema.parse({
        ...current,
        ...fields,
        id: current.id,
        schemaVersion: current.schemaVersion,
        createdAt: current.createdAt,
        updatedAt: this.env.runtime.now()
      });
      // Only the parts this patch changed are rewritten; the rest keep the shape another writer gave them.
      const out = rewrite(JSON.parse(textDecoder.decode(snapshot.bytes)), current, next);
      const result = await this.commitText(bookFilePath(bookId), `${JSON.stringify(out, null, 2)}\n`, {
        kind: "sha256",
        value: snapshot.sha256
      });
      if (result.status === "changed") {
        await this.keepBookMetadataCopy(bookId, next);
        throw new LibraryError("io", "The book changed while saving. Your metadata update was kept as a conflict copy.");
      }
      await this.rebuildCatalog();
      return next;
    });
  }

  /**
   * Save the fields an editor changed, each with the value it started from. They are merged onto a
   * fresh read of `book.json`: a field the editor did not change is never written, and the cast and
   * memories merge record by record. Where another writer changed the same thing since the editor's
   * read, the file keeps that writer's value and the editor's whole version goes to `conflicts/`.
   * `updateBook` is for a caller that holds no earlier read, such as the import.
   */
  async editBook(bookId: string, changes: BookChanges): Promise<BookEditResult> {
    return this.serializeWrite(bookId, async () => {
      const overlaps: string[] = [];
      const { book, savedAs } = await this.writeBook(bookId, (fresh) => {
        overlaps.length = 0;
        const next: Record<string, unknown> = { ...fresh };
        const mine: Record<string, unknown> = { ...fresh };
        for (const [key, change] of Object.entries(changes)) {
          if (!change) continue;
          const merged = mergeValue(change.from, change.to, next[key], [key], overlaps);
          next[key] = merged.value;
          mine[key] = merged.mine;
        }
        // A choice made of several fields, such as the default model, comes from one writer: where
        // another writer changed any part of it, the file keeps all of theirs and the copy all of ours.
        for (const key of atomicOverlaps(changes, fresh)) {
          next[key] = (fresh as Record<string, unknown>)[key];
          mine[key] = changes[key as keyof BookChanges]?.to;
          overlaps.push(key);
        }
        return overlaps.length > 0 ? { next, copy: mine } : { next };
      });
      if (savedAs === undefined) return { status: "saved", book };
      return { status: "conflict", book, savedAs, fields: [...new Set(overlaps.map((path) => path.split(".")[0] ?? path))] };
    });
  }

  /**
   * The one writer of `book.json` for `editBook`. It reads the file, builds the next version from that
   * read, and commits only while the file is still the read; if another writer got in between, it
   * builds again from the new read. Only the fields that changed are rewritten. A `copy` is the
   * editor's own version where it overlapped another writer, kept after the commit so a retry never
   * leaves two.
   */
  private async writeBook(
    bookId: string,
    build: (fresh: BookMeta) => { next: Record<string, unknown>; copy?: Record<string, unknown> }
  ): Promise<{ book: BookMeta; savedAs?: string }> {
    const path = bookFilePath(bookId);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { snapshot, book: fresh } = await this.readBookFile(bookId);
      const text = textDecoder.decode(snapshot.bytes);
      const { next, copy } = build(fresh);
      const fixed = { id: fresh.id, schemaVersion: fresh.schemaVersion, createdAt: fresh.createdAt };
      let book = bookSchema.parse({ ...next, ...fixed, updatedAt: fresh.updatedAt });
      const now = this.env.runtime.now();
      // Both versions are checked before anything is written.
      const kept = copy ? bookSchema.parse({ ...copy, ...fixed, updatedAt: now }) : null;
      if (!sameValue(book, fresh)) {
        const out = rewrite(JSON.parse(text), fresh, { ...book, updatedAt: now });
        book = bookSchema.parse(out);
        const result = await this.commitText(path, `${JSON.stringify(out, null, 2)}\n`, { kind: "sha256", value: snapshot.sha256 });
        if (result.status === "changed") continue;
        await this.rebuildCatalog();
      }
      if (!kept) return { book };
      await this.ensureBookLayout(bookId);
      const stamp = now.replace(/[:.]/g, "-");
      const name = await this.writeConflictCopy(
        bookId,
        `book.conflict-external-edit.${this.device.id}.${stamp}`,
        ".json",
        `${JSON.stringify(kept, null, 2)}\n`
      );
      return { book, savedAs: conflictDisplayPath(bookId, name) };
    }
    throw new LibraryError("io", "book.json kept changing while it was being saved. Nothing was written; try again.");
  }

  private async keepBookMetadataCopy(bookId: string, book: BookMeta): Promise<void> {
    await this.ensureBookLayout(bookId);
    const stamp = this.env.runtime.now().replace(/[:.]/g, "-");
    // The shared helper retries an occupied name and verifies the saved bytes, so the copy is only
    // reported as kept when it was written; it throws otherwise.
    await this.writeConflictCopy(
      bookId,
      `book-metadata.conflict-external-edit.${this.device.id}.${stamp}`,
      ".json",
      `${JSON.stringify({ book }, null, 2)}\n`
    );
  }

  /**
   * Saves the book's front and back matter (spec 035, D-169). Like a chapter save it carries the
   * version and hash of the matter the author edited. When the saved matter has moved on since,
   * nothing is written over it: the author's version is kept as a JSON copy in `conflicts/`
   * and the book is returned with the newer matter. Sections are written front first, then back.
   */
  async saveMatter(
    bookId: string,
    matter: BookMatter,
    expected: { baseVersion: number; baseHash: string }
  ): Promise<SaveMatterResult> {
    return this.serializeWrite(bookId, async () => {
      const { snapshot, book: current } = await this.readBookFile(bookId);
      const disk = readMatter(current);
      if (disk.issue) throw new LibraryError("format", `The book's front and back matter could not be read, so nothing was saved over it. ${disk.issue}`);
      const version = disk.matter?.version ?? 0;
      if (version > expected.baseVersion) return this.keepMatterCopy(bookId, matter, "newer-version", current);
      if ((await matterHash(disk.matter)) !== expected.baseHash) {
        return this.keepMatterCopy(bookId, matter, "external-edit", current);
      }
      const next = bookSchema.parse({
        ...current,
        matter: matterSchema.parse({ ...matter, version: version + 1, sections: orderSections(matter.sections) }),
        updatedAt: this.env.runtime.now()
      });
      const result = await this.commitText(bookFilePath(bookId), `${JSON.stringify(next, null, 2)}\n`, {
        kind: "sha256",
        value: snapshot.sha256
      });
      // Another writer replaced book.json between the read and the write. Their change may not touch
      // the matter at all, so the author's edit stays in the dialog and the next save checks again.
      if (result.status === "changed") throw new LibraryError("io", "The book changed while saving. Nothing was saved; try again.");
      await this.rebuildCatalog();
      return { status: "saved", book: next };
    });
  }

  private async keepMatterCopy(
    bookId: string,
    matter: BookMatter,
    reason: "newer-version" | "external-edit",
    book: BookMeta
  ): Promise<SaveMatterResult> {
    await this.ensureBookLayout(bookId);
    const stamp = this.env.runtime.now().replace(/[:.]/g, "-");
    // JSON, as `book.json` holds it, so nothing the author wrote is reshaped on the way.
    const base = `front-and-back-matter.conflict-${reason}.${this.device.id}.${stamp}`;
    const savedName = await this.writeConflictCopy(bookId, base, ".json", `${JSON.stringify({ matter }, null, 2)}\n`);
    return { status: "conflict", reason, savedAs: conflictDisplayPath(bookId, savedName), book };
  }

  /* ------------------------------------------ portable author metadata */

  /** Read the saved author metadata and exact book revision, without a provider or sidecar write. */
  async readBookPortableMetadata(bookId: string): Promise<BookPortableMetadataSnapshot> {
    return (await this.portableBookSource(bookId)).view;
  }

  /** Tags only. Narrator choice and unknown envelope fields are not part of this edit. */
  saveBookTags(input: BookTagsEdit, beforePort?: () => boolean): Promise<PortableMetadataWriteResult<BookPortableMetadataSnapshot>> {
    const checked = bookTagsEditSchema.safeParse(input);
    if (!checked.success) throw new LibraryError("invalid", "The book tag edit is invalid.");
    const edit = checked.data;
    return this.serializeWrite(edit.bookId, async () => {
      const { raw, view } = await this.portableBookSource(edit.bookId);
      if (view.bookHash !== edit.expected.bookHash) return { status: "stale" };
      if (view.metadata.status === "invalid" || view.metadata.status === "unsupported") {
        return { status: "refused", reason: view.metadata.status };
      }
      const studioMetadata = { ...(raw.studioMetadata as Record<string, unknown> | undefined), version: 1, tags: edit.tags };
      if (sameValue(raw.studioMetadata, studioMetadata)) return { status: "unchanged", snapshot: view };
      const next = { ...raw, studioMetadata, updatedAt: this.env.runtime.now() };
      const projection = bookSchema.safeParse(next);
      if (!projection.success || projection.data.id !== edit.bookId) {
        throw new LibraryError("format", "The book metadata cannot be saved safely.");
      }
      const text = `${JSON.stringify(next, null, 2)}\n`;
      const result = await this.commitPortableMetadata(bookFilePath(edit.bookId), text, view.bookHash, beforePort);
      if (result.status !== "saved") return result;
      await this.rebuildCatalog();
      return { status: "saved", snapshot: {
        bookId: edit.bookId, bookHash: result.hash, metadata: readBookStudioMetadata(studioMetadata)
      } };
    });
  }

  async readChapterPortableMetadata(bookId: string, chapterId: string): Promise<ChapterPortableMetadataSnapshot> {
    return (await this.portableChapterSource(bookId, chapterId)).view;
  }

  /**
   * Only selected tags or ordered hidden cues are edited. Each retained cue keeps unknown
   * envelope fields by stable id; the complete stored prose suffix is not reserialized.
   */
  saveChapterPortableMetadata(input: ChapterPortableEdit, beforePort?: () => boolean): Promise<PortableMetadataWriteResult<ChapterPortableMetadataSnapshot>> {
    const checked = chapterPortableEditSchema.safeParse(input);
    if (!checked.success) throw new LibraryError("invalid", "The chapter metadata edit is invalid.");
    const edit = checked.data;
    return this.serializeWrite(edit.bookId, async () => {
      const { raw, source, path, view, characters } = await this.portableChapterSource(edit.bookId, edit.chapterId);
      // The book revision is a preflight, not an atomic cross-file write or a cast authorization.
      if (view.bookHash !== edit.expected.bookHash || view.baseVersion !== edit.expected.baseVersion ||
          view.baseHash !== edit.expected.baseHash) return { status: "stale" };
      if (view.metadata.status === "invalid" || view.metadata.status === "unsupported") {
        return { status: "refused", reason: view.metadata.status };
      }
      const previous = raw.studioMetadata as Record<string, unknown> | undefined;
      const studioMetadata: Record<string, unknown> = { ...previous, version: 1 };
      if (edit.tags !== undefined) studioMetadata.tags = edit.tags;
      if (edit.narration !== undefined) {
        // The supported reader has validated every cue; use raw records so even unknown
        // cue fields that are not in the projected type survive on retained ids.
        const oldCues = (Array.isArray(previous?.narration) ? previous.narration : []) as Array<Record<string, unknown>>;
        const byId = new Map(oldCues.map((cue) => [cue.id, cue]));
        // Existing missing legacy references can survive unchanged, but a new or changed
        // character assignment must address exactly one saved character of this same book.
        for (const cue of edit.narration) {
          if (cue.speaker.kind === "character" && !sameValue(byId.get(cue.id)?.speaker, cue.speaker)) {
            const characterId = cue.speaker.characterId;
            if (characters.filter((character) => character.id === characterId).length !== 1) {
              return { status: "refused", reason: "speaker-unavailable" };
            }
          }
        }
        studioMetadata.narration = edit.narration.map((cue) => ({ ...byId.get(cue.id), ...cue }));
      }
      if (sameValue(previous, studioMetadata)) return { status: "unchanged", snapshot: view };
      const version = view.baseVersion + 1;
      if (!Number.isSafeInteger(version)) throw new LibraryError("invalid", "The chapter version cannot be incremented safely.");
      const next = { ...raw, studioMetadata, version, updatedAt: this.env.runtime.now() };
      const projection = chapterMetaSchema.safeParse(next);
      if (!projection.success || projection.data.id !== edit.chapterId) {
        throw new LibraryError("format", "The chapter metadata cannot be saved safely.");
      }
      const text = serializeChapterMetadataOnly(source, next);
      // The quiet codec refuses non-lossless YAML values; preserve all raw fields, including
      // unknown ones, and do not publish a serialized envelope with a different meaning.
      if (!sameValue(readHistoryEnvelope(text).metadata, next)) {
        throw new LibraryError("format", "The chapter metadata could not be round-tripped safely.");
      }
      const result = await this.commitPortableMetadata(path, text, view.baseHash, beforePort);
      if (result.status !== "saved") return result;
      await this.rebuildCatalog();
      return { status: "saved", snapshot: {
        ...view, baseVersion: version, baseHash: result.hash, metadata: readChapterStudioMetadata(studioMetadata)
      } };
    });
  }

  private async portableBookSource(bookId: string): Promise<{
    raw: Record<string, unknown>; view: BookPortableMetadataSnapshot; characters: readonly { id: string }[]
  }> {
    if (!bookTagsEditSchema.shape.bookId.safeParse(bookId).success) throw new LibraryError("invalid", "The book identity is invalid.");
    const { book, snapshot } = await this.readBookFile(bookId);
    if (book.id !== bookId || await this.env.runtime.sha256(snapshot.bytes) !== snapshot.sha256) {
      throw new LibraryError("format", "The saved book identity or revision could not be verified.");
    }
    const source = new TextDecoder("utf-8", { fatal: true }).decode(snapshot.bytes);
    const raw = JSON.parse(source) as Record<string, unknown>;
    // JSON is a subset of the quiet YAML 1.2 flow codec. In addition to JSON syntax, refuse
    // duplicate mapping keys or already-rounded numbers rather than resaving a changed unknown
    // value. Compare both parses; a book outside the common lossless domain remains untouched.
    try {
      if (!sameValue(readHistoryEnvelope(`---\n${source}\n---\n`).metadata, raw)) throw new Error("Different decoded records");
    } catch {
      throw new LibraryError("format", "The saved book metadata cannot be round-tripped safely.");
    }
    return { raw, characters: book.characters, view: { bookId, bookHash: snapshot.sha256, metadata: readBookStudioMetadata(raw.studioMetadata) } };
  }

  private async portableChapterSource(bookId: string, chapterId: string): Promise<{
    raw: Record<string, unknown>; source: string; path: LibraryPath; view: ChapterPortableMetadataSnapshot;
    characters: readonly { id: string }[]
  }> {
    // The chapter scope is selected by identity, not by a renderer-supplied file name.
    if (!/^ch_[A-Za-z0-9-]{6,}$/.test(chapterId)) throw new LibraryError("invalid", "The chapter identity is invalid.");
    const book = await this.portableBookSource(bookId);
    let found: { raw: Record<string, unknown>; source: string; path: LibraryPath; version: number; hash: string } | null = null;
    const seen = new Set<string>();
    // A first readable file is not sufficient authority for a new metadata editor.
    // Check every listed candidate (and the complete inventory where the port exposes it)
    // so a duplicate or unreadable identity cannot silently select another chapter.
    // This is a preflight only, not an atomic snapshot across chapter files.
    for (const fileName of await this.chapterFileNames(bookId, true)) {
      const path = chapterPath(bookId, fileName);
      const snapshot = await this.env.storage.readFile(path);
      if (!snapshot || await this.env.runtime.sha256(snapshot.bytes) !== snapshot.sha256) {
        throw new LibraryError("format", "The saved chapter set could not be verified.");
      }
      const source = new TextDecoder("utf-8", { fatal: true }).decode(snapshot.bytes);
      const metadata = readHistoryEnvelope(source).metadata;
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
        throw new LibraryError("format", "Saved chapter metadata is not a record.");
      }
      const raw = metadata as Record<string, unknown>;
      if (typeof raw.id !== "string" || !/^ch_[A-Za-z0-9-]{6,}$/.test(raw.id) || seen.has(raw.id)) {
        throw new LibraryError("format", "The saved chapter set has an unknown or duplicate identity.");
      }
      seen.add(raw.id);
      if (raw.id !== chapterId) continue;
      // Never use a fallback version or identity for a checked front-matter write.
      const parsed = chapterMetaSchema.safeParse(raw);
      if (!parsed.success || parsed.data.id !== chapterId || raw.version !== parsed.data.version ||
          !Number.isSafeInteger(parsed.data.version)) {
        throw new LibraryError("format", "The saved chapter identity or version could not be verified.");
      }
      found = { raw, source, path, version: parsed.data.version, hash: snapshot.sha256 };
    }
    if (!found) throw new LibraryError("not-found", "The saved chapter is missing. Check the library folder before trying again.");
    const { raw, source, path, version, hash } = found;
    return { raw, source, path, characters: book.characters, view: {
      bookId, chapterId, bookHash: book.view.bookHash, baseVersion: version,
      baseHash: hash, metadata: readChapterStudioMetadata(raw.studioMetadata)
    } };
  }

  /** Exactly one journal-aware checked publication. Uncertain means retain the draft, never retry automatically. */
  private async commitPortableMetadata(path: LibraryPath, text: string, expectedHash: string, beforePort?: () => boolean): Promise<
    { status: "saved"; hash: string } | { status: "stale" | "unresolved" }
  > {
    const bytes = textEncoder.encode(text);
    const hash = await this.env.runtime.sha256(bytes);
    const matches = (snapshot: LibraryFileSnapshot | null) => snapshot !== null && snapshot.sha256 === hash &&
      snapshot.bytes.byteLength === bytes.byteLength && snapshot.bytes.every((byte, index) => byte === bytes[index]);
    try {
      const result = await this.commitBytes(path, bytes, { kind: "sha256", value: expectedHash }, beforePort);
      if (result.status === "changed") return { status: result.publication === "uncertain" ? "unresolved" : "stale" };
      if (!matches(result.snapshot) || !matches(await this.env.storage.readFile(path))) return { status: "unresolved" };
      return { status: "saved", hash };
    } catch {
      // A lost acknowledgement or failed readback cannot tell us that publication did not happen.
      return { status: "unresolved" };
    }
  }

  /* ----------------------------------------------------------- chapter history */

  captureChapterHistory(input: HistoryCaptureInput): Promise<StoredHistoryRecord> {
    return this.serializeWrite(input.bookId, async () => {
      await this.requireHistoryBook(input);
      return this.chapterHistoryStore(input).capture(input);
    });
  }

  async listChapterHistory(scope: HistoryScope): Promise<HistoryListing> {
    await this.requireHistoryBook(scope);
    return this.chapterHistoryStore(scope).list(scope);
  }

  async readChapterHistory(input: HistoryReadInput): Promise<StoredHistoryRecord> {
    await this.requireHistoryBook(input);
    return this.chapterHistoryStore(input).read(input);
  }

  async compareChapterHistory(input: HistoryReadInput): Promise<HistoryComparison> {
    await this.requireHistoryBook(input);
    return this.chapterHistoryStore(input).compare(input);
  }

  /** Explicit, recoverable deletion: the record moves to this book's trash, never an unlink. */
  deleteChapterHistory(input: HistoryDeleteInput): Promise<{ trashedAt: string }> {
    return this.serializeWrite(input.bookId, async () => {
      await this.requireHistoryBook(input);
      return this.chapterHistoryStore(input).delete(input);
    });
  }

  restoreChapterHistory(input: HistoryRestoreInput, signal?: AbortSignal): Promise<HistoryMutationResult> {
    return this.serializeWrite(input.bookId, async () => {
      await this.requireHistoryBook(input);
      return this.chapterHistoryRestore(input).restore(input, signal);
    });
  }

  undoChapterHistory(input: HistoryUndoInput, signal?: AbortSignal): Promise<HistoryMutationResult> {
    return this.serializeWrite(input.bookId, async () => {
      await this.requireHistoryBook(input);
      return this.chapterHistoryRestore(input).undo(input, signal);
    });
  }

  async reconcileChapterHistory(input: HistoryReadInput): Promise<HistoryRecovery> {
    await this.requireHistoryBook(input);
    return this.chapterHistoryRestore(input).reconcile(input);
  }

  private chapterHistoryRestore(scope: HistoryScope): ChapterHistoryRestore {
    const store = this.chapterHistoryStore(scope);
    return new ChapterHistoryRestore(store, this.env.runtime,
      async (owner, base, content): Promise<HistoryChapterWrite> => {
        const snapshot = await this.env.storage.readFile(chapterPath(owner.bookId, base.path));
        if (!snapshot || snapshot.sha256 !== base.hash || await this.env.runtime.sha256(snapshot.bytes) !== base.hash) {
          throw new HistoryError("stale-source", "The saved chapter changed before restore preparation.");
        }
        if (!Number.isSafeInteger(base.version + 1)) throw new HistoryError("invalid", "The chapter version cannot be incremented safely.");
        // Use raw metadata, not the Chapter view: unknown keys may be named content/path/hash.
        const envelope = readHistoryEnvelope(new TextDecoder("utf-8", { fatal: true }).decode(snapshot.bytes));
        const rawMeta = { ...(envelope.metadata as Record<string, unknown>), version: base.version + 1, updatedAt: this.env.runtime.now() };
        // The on-disk envelope may omit fields supplied by the saved reader. Return a complete
        // validated view while leaving those omissions and unknown raw values intact on disk.
        const projection = chapterMetaSchema.safeParse({ ...base, ...rawMeta });
        if (!projection.success) throw new HistoryError("saved-source-required", "History needs readable saved chapter metadata.");
        const text = serializeChapterEnvelope(rawMeta, content);
        // Keep the quiet, lossless codec domain at the new writer boundary too.
        readHistoryEnvelope(text);
        return { base, meta: projection.data, content, text, result: { version: projection.data.version,
          hash: await this.env.runtime.sha256(textEncoder.encode(text)) } };
      },
      async (owner, prepared) => {
        await this.requireHistoryBook(owner);
        const disk = await store.savedChapter(owner);
        if (!sameHistoryBase(disk, prepared.base)) {
          return this.preserveConflictingVersion(owner.bookId, disk, disk.path, prepared.content,
            disk.version !== prepared.base.version ? "newer-version" : "external-edit", prepared.base.version + 1);
        }
        return this.commitChapterBody(owner.bookId, disk, prepared.meta, prepared.content, prepared.text, true);
      },
      (owner, disk, content, expected) => this.preserveConflictingVersion(owner.bookId, disk, disk.path, content,
        disk.version !== expected.version ? "newer-version" : "external-edit", expected.version + 1)
    );
  }

  private async requireHistoryBook(scope: HistoryScope): Promise<void> {
    historyDirectory({ bookId: scope.bookId, chapterId: scope.chapterId });
    let book: BookMeta;
    try {
      ({ book } = await this.readBookFile(scope.bookId));
    } catch (error) {
      if (error instanceof LibraryError && (error.code === "format" || error.code === "invalid")) {
        throw new HistoryError("corrupt", "The book metadata could not be read for history. Keep the file and resolve its format before trying again.");
      }
      throw error;
    }
    if (book.id !== scope.bookId) throw new HistoryError("identity", "The book file does not match its history folder.");
  }

  private chapterHistoryStore(scope: HistoryScope): ChapterHistoryStore {
    return new ChapterHistoryStore(
      this.env,
      (bookId, chapterId) => this.readChapterForHistory(bookId, chapterId),
      async (path, text, expected) => {
        // Capture may have awaited storage or a filename collision since its initial preflight.
        await this.requireHistoryBook(scope);
        return this.commitText(path, text, expected);
      },
      async (fileName, expectedHash) => this.moveToHistoryTrash(scope.bookId, scope.chapterId, fileName, expectedHash)
    );
  }

  /** The chapter-trash convention: a stamped, collision-suffixed move with a journal note. */
  private async moveToHistoryTrash(bookId: string, chapterId: string, fileName: string, expectedHash: string): Promise<string> {
    await this.ensureBookLayout(bookId);
    const source = historyFilePath({ bookId, chapterId, fileName });
    const stamp = this.stamp();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const suffix = attempt === 0 ? "" : `-${attempt + 1}`;
      const destination = toLibraryFilePath([
        ...trashPath(bookId),
        `${stamp}-${fileName.replace(/\.md$/, "")}${suffix}.md`
      ]);
      try {
        // Another process can replace an ordinary file while the service's own queue is held.
        // Refuse at the move boundary unless the bytes are still the ones the author selected.
        const current = await this.env.storage.readFile(source);
        if (!current || current.sha256 !== expectedHash) {
          throw new HistoryError("stale-source", "This history record changed since it was listed. Refresh history and select the current record; nothing was moved.");
        }
        try {
          await this.env.storage.moveFile(source, destination);
        } catch (error) {
          if (error instanceof LibraryPortError && error.code === "already-exists") continue;
          throw new HistoryError("io", "The record could not be moved to the trash folder. Nothing was deleted. Check access to the library folder and try again.");
        }
        try {
          await noteMovedPrefix({
            storage: this.env.storage,
            deviceId: this.device.id,
            from: libraryPathToArchivePath(source),
            to: libraryPathToArchivePath(destination),
            now: this.env.runtime.now()
          });
        } catch {
          throw new HistoryError("io", "The record was moved to the trash but the move could not be recorded for sync. Review the trash folder; nothing was permanently deleted.");
        }
        return libraryPathToArchivePath(destination);
      } catch (error) {
        if (error instanceof LibraryPortError && error.code === "already-exists") continue;
        throw error;
      }
    }
    throw new HistoryError("io", "Could not move the history record to the trash folder. Nothing was deleted.");
  }

  /** History resolution never routes author front matter through the legacy diagnostic parser. */
  private async readChapterForHistory(bookId: string, chapterId: string): Promise<Chapter> {
    const found = await this.findChapterFile(bookId, chapterId, async (fileName) => {
      const snapshot = await this.env.storage.readFile(chapterPath(bookId, fileName));
      if (!snapshot || await this.env.runtime.sha256(snapshot.bytes) !== snapshot.sha256) {
        throw new HistoryError("saved-source-required", "History needs a verified saved chapter. Check the source file and try again.");
      }
      const envelope = readHistoryEnvelope(new TextDecoder("utf-8", { fatal: true }).decode(snapshot.bytes));
      const fallback = await this.fallbackMeta(fileName, snapshot.createdAt, snapshot.modifiedAt);
      const metadata = envelope.metadata;
      const parsed = chapterMetaSchema.safeParse({
        ...fallback, ...(metadata && typeof metadata === "object" ? metadata : {})
      });
      if (!parsed.success) throw new HistoryError("saved-source-required", "History needs readable saved chapter metadata.");
      return chapterFrom(parsed.data, envelope.content, fileName, snapshot.sha256);
    });
    if ("chapter" in found) return found.chapter;
    if (found.unreadable) {
      throw new HistoryError("saved-source-required", "History needs a readable chapter with a saved identity. Keep the source file and resolve its format before trying again.");
    }
    throw new HistoryError("not-found", "The saved chapter is missing. Check the library folder before trying again.");
  }

  /* ----------------------------------------------------------------- chapters */

  async readChapter(bookId: string, chapterId: string): Promise<Chapter> {
    return (await this.locateChapter(bookId, chapterId)).chapter;
  }

  async createChapter(
    bookId: string,
    input: { title?: string | undefined; content?: string | undefined } = {}
  ): Promise<Chapter> {
    return this.serializeWrite(bookId, async () => {
      if (input.content !== undefined && !isWellFormedScalarText(input.content)) {
        throw new LibraryError("invalid", INCOMPLETE_CHAPTER_CHARACTER);
      }
      const existing = await this.readChapters(bookId);
      const order = existing.reduce((max, chapter) => Math.max(max, chapter.order), 0) + 1;
      const title = input.title?.trim() || `Chapter ${order}`;
      const now = this.env.runtime.now();
      const meta = chapterMetaSchema.parse({
        id: this.env.runtime.newId("ch"),
        title,
        order,
        version: 1,
        createdAt: now,
        updatedAt: now
      });
      await this.ensureBookLayout(bookId);
      const content = normalizeBody(input.content ?? "");
      const text = serializeChapter(meta, content);

      for (let attempt = 0; attempt < 100; attempt += 1) {
        const fileName = this.uniqueChapterFileName(order, title, attempt);
        const result = await this.commitText(chapterPath(bookId, fileName), text, { kind: "absent" });
        if (result.status === "written") {
          await this.rebuildCatalog();
          return chapterFrom(meta, content, fileName, result.snapshot.sha256);
        }
      }
      throw new LibraryError("io", "Could not find a free chapter file name. Nothing was written.");
    });
  }

  async saveChapter(
    bookId: string,
    chapterId: string,
    content: string,
    expected: { baseVersion: number; baseHash: string }
  ): Promise<SaveChapterResult> {
    return this.serializeWrite(bookId, async () => {
      if (!isWellFormedScalarText(content)) {
        throw new LibraryError("invalid", INCOMPLETE_CHAPTER_CHARACTER);
      }
      const normalized = normalizeBody(content);
      const located = await this.locateChapterForWrite(bookId, chapterId);
      if ("unreadableFileName" in located) {
        return this.preserveUnreadableVersion(
          bookId,
          chapterId,
          located.unreadableFileName,
          normalized,
          expected.baseVersion + 1
        );
      }
      const { chapter: disk, fileName } = located;

      if (disk.content === normalized) {
        return { status: "saved", chapter: disk };
      }

      const conflict = (reason: ChapterConflict["reason"], localVersion: number): Promise<SaveChapterResult> =>
        this.preserveConflictingVersion(bookId, disk, fileName, normalized, reason, localVersion);

      if (disk.version > expected.baseVersion) {
        return conflict("newer-version", expected.baseVersion + 1);
      }
      if (disk.hash !== expected.baseHash) {
        return conflict("external-edit", expected.baseVersion + 1);
      }

      const { content: _content, path: _path, wordCount: _wordCount, hash: _hash, ...stored } = disk;
      const meta: ChapterMeta = {
        ...stored,
        version: disk.version + 1,
        updatedAt: this.env.runtime.now()
      };
      return this.commitChapterBody(bookId, disk, meta, normalized, serializeChapter(meta, normalized), false, expected.baseVersion + 1);
    });
  }

  /** Shared unlocked publication path. Callers hold the book queue; history adds exact preflight. */
  private async commitChapterBody(bookId: string, disk: Chapter, meta: ChapterMeta, content: string,
    text: string, history = false, localVersion = meta.version): Promise<SaveChapterResult> {
    const result = await this.commitText(chapterPath(bookId, disk.path), text, { kind: "sha256", value: disk.hash });
    if (result.status === "changed") {
      const current = history ? await this.chapterHistoryStore({ bookId, chapterId: disk.id }).savedChapter({ bookId, chapterId: disk.id })
        : await this.chapterFromSnapshot(bookId, disk.path, result.current);
      return this.preserveConflictingVersion(bookId, current, disk.path, content, "external-edit", localVersion);
    }
    if (history) {
      const bytes = textEncoder.encode(text);
      if (result.snapshot.sha256 !== await this.env.runtime.sha256(bytes) || result.snapshot.bytes.length !== bytes.length ||
          !bytes.every((byte, i) => result.snapshot.bytes[i] === byte)) {
        throw new HistoryError("io", "The chapter write could not be verified. Review the retained restore intent.");
      }
    }
    // Catalog rebuilding scans unrelated chapters through the legacy diagnostic parser.
    // History stays on its quiet path; this disposable catalog is never read as truth.
    if (!history) await this.rebuildCatalog();
    return { status: "saved", chapter: chapterFrom(meta, content, disk.path, result.snapshot.sha256) };
  }

  async updateChapterMeta(
    bookId: string,
    chapterId: string,
    patch: ChapterMetaPatch,
    expected: { baseVersion: number; baseHash: string }
  ): Promise<SaveChapterResult> {
    return this.serializeWrite(bookId, () => this.updateChapterMetaUnlocked(bookId, chapterId, patch, expected));
  }

  /**
   * Move one chapter past its neighbour: the rail's up and down controls and ⌘⌥↑/↓. File names stay
   * as they are: the order field is the source of truth, and renaming would invalidate every open editor.
   */
  async reorderChapter(bookId: string, chapterId: string, direction: ReorderDirection): Promise<ReorderChapterResult> {
    return this.serializeWrite(bookId, async () => {
      const chapters = await this.readChapters(bookId);
      const index = chapters.findIndex((chapter) => chapter.id === chapterId);
      if (index === -1) throw new LibraryError("not-found", "That chapter was not found.");
      return this.moveUnlocked(bookId, chapters, index, direction === "up" ? index - 1 : index + 1);
    });
  }

  /** Move one chapter to a position in the current order: the rail's drag, the agent and undo. */
  async moveChapterTo(bookId: string, chapterId: string, targetIndex: number): Promise<ReorderChapterResult> {
    return this.serializeWrite(bookId, async () => {
      const chapters = await this.readChapters(bookId);
      const from = chapters.findIndex((chapter) => chapter.id === chapterId);
      if (from === -1) throw new LibraryError("not-found", "That chapter was not found.");
      const to = Number.isFinite(targetIndex) ? Math.max(0, Math.min(chapters.length - 1, Math.trunc(targetIndex))) : from;
      return this.moveUnlocked(bookId, chapters, from, to);
    });
  }

  /**
   * Rewrite `order` in the chapter files a move shifts and in no others (`planMove`), each over the
   * file as this move read it, then rebuild the catalog once. A conflict or a failed write puts the
   * earlier writes back; if the app stops part way, the book still reads in one order and the next
   * move repairs it.
   */
  private async moveUnlocked(bookId: string, chapters: Chapter[], from: number, to: number): Promise<ReorderChapterResult> {
    const writes = planMove(chapters, from, to);
    if (writes.length === 0) return { status: "saved", chapters };
    const written: Array<{ before: Chapter; after: Chapter }> = [];
    const putBack = async (): Promise<void> => {
      for (const { before, after } of written.reverse()) {
        await this.commitChapterMeta(bookId, after, { order: before.order }, after.version + 1).catch(() => {});
      }
    };
    try {
      for (const { chapter, order } of writes) {
        const result = await this.commitChapterMeta(bookId, chapter, { order }, chapter.version + 1);
        if (result.status === "conflict") {
          await putBack();
          return result;
        }
        written.push({ before: chapter, after: result.chapter });
      }
    } catch (error) {
      await putBack();
      throw error;
    } finally {
      await this.rebuildCatalog();
    }
    return { status: "saved", chapters: await this.readChapters(bookId) };
  }

  private async updateChapterMetaUnlocked(
    bookId: string,
    chapterId: string,
    patch: ChapterMetaPatch,
    expected: { baseVersion: number; baseHash: string }
  ): Promise<SaveChapterResult> {
    const { chapter: disk, fileName } = await this.locateChapter(bookId, chapterId);
    const conflict = (reason: ChapterConflict["reason"], localVersion: number) =>
      this.preserveConflictingVersion(bookId, disk, fileName, disk.content, reason, localVersion);

    if (disk.version > expected.baseVersion) return conflict("newer-version", expected.baseVersion + 1);
    if (disk.hash !== expected.baseHash) return conflict("external-edit", expected.baseVersion + 1);

    const result = await this.commitChapterMeta(bookId, disk, patch, expected.baseVersion + 1);
    if (result.status === "saved") await this.rebuildCatalog();
    return result;
  }

  /**
   * Write `patch` into the front matter of a chapter file as it was read: one atomic write checked
   * against that file's hash, so a file another writer changed since is kept as a conflict copy and
   * never written over. The catalog is the caller's to rebuild.
   */
  private async commitChapterMeta(
    bookId: string,
    disk: Chapter,
    patch: ChapterMetaPatch,
    localVersion: number
  ): Promise<SaveChapterResult> {
    const { content, path: fileName, wordCount: _wordCount, hash: _hash, ...stored } = disk;
    const meta = chapterMetaSchema.parse({
      ...stored,
      ...patch,
      id: disk.id,
      version: disk.version + 1,
      updatedAt: this.env.runtime.now()
    });
    const result = await this.commitText(chapterPath(bookId, fileName), serializeChapter(meta, content), {
      kind: "sha256",
      value: disk.hash
    });
    if (result.status === "changed") {
      const current = await this.chapterFromSnapshot(bookId, fileName, result.current);
      return this.preserveConflictingVersion(bookId, current, fileName, content, "external-edit", localVersion);
    }
    return { status: "saved", chapter: chapterFrom(meta, content, fileName, result.snapshot.sha256) };
  }

  async deleteChapter(bookId: string, chapterId: string): Promise<{ trashedAt: string }> {
    return this.serializeWrite(bookId, async () => {
      const { fileName } = await this.locateChapter(bookId, chapterId);
      await this.ensureBookLayout(bookId);
      const stamp = this.stamp();

      for (let attempt = 0; attempt < 100; attempt += 1) {
        const suffix = attempt === 0 ? "" : `-${attempt + 1}`;
        const destination = toLibraryFilePath([
          ...trashPath(bookId),
          `${stamp}-${fileName.replace(/\.md$/, "")}${suffix}.md`
        ]);
        try {
          await this.env.storage.moveFile(chapterPath(bookId, fileName), destination);
          await noteMovedPrefix({
            storage: this.env.storage,
            deviceId: this.device.id,
            from: libraryPathToArchivePath(chapterPath(bookId, fileName)),
            to: libraryPathToArchivePath(destination),
            now: this.env.runtime.now()
          });
          await this.rebuildCatalog();
          return { trashedAt: libraryPathToArchivePath(destination) };
        } catch (error) {
          if (error instanceof LibraryPortError && error.code === "already-exists") continue;
          throw error;
        }
      }
      throw new LibraryError("io", "Could not move the chapter to the trash folder. Nothing was deleted.");
    });
  }

  /**
   * Move a chapter back out of the trash: the very file `deleteChapter` moved there, so the chapter
   * keeps its id, front matter and text. `trashedAt` is the path `deleteChapter` returned. It must
   * name a file in this book's trash that holds this chapter, and the chapter must not be in the book
   * already. The file goes back under the name it had, or the next free one.
   */
  async restoreChapter(bookId: string, chapterId: string, trashedAt: string): Promise<Chapter> {
    return this.serializeWrite(bookId, async () => {
      if ((await this.readChapters(bookId)).some((chapter) => chapter.id === chapterId)) {
        throw new LibraryError("invalid", "That chapter is already in the book. Nothing was moved.");
      }
      const source = trashedChapterPath(bookId, trashedAt);
      const trashName = source[source.length - 1] ?? "";
      const snapshot = await this.env.storage.readFile(source);
      if (!snapshot) throw new LibraryError("not-found", "That chapter is no longer in the trash.");
      const trashed = await this.chapterFromSnapshot(bookId, trashName, snapshot);
      if (trashed.id !== chapterId) {
        throw new LibraryError("invalid", "That file in the trash is another chapter. Nothing was moved.");
      }
      await this.ensureBookLayout(bookId);

      // The trash name is `<stamp>-<original name>`; a name that is not a plain chapter file is rebuilt.
      const original = trashName.replace(/^[a-z0-9]+-/, "");
      const base = (
        original.endsWith(".md") && original !== ".md" && !isConflictCopyName(original)
          ? original
          : chapterFileName(trashed.order, trashed.title)
      ).replace(/\.md$/, "");
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const fileName = attempt === 0 ? `${base}.md` : `${base}-${attempt + 1}.md`;
        const destination = chapterPath(bookId, fileName);
        try {
          await this.env.storage.moveFile(source, destination);
        } catch (error) {
          if (error instanceof LibraryPortError && error.code === "already-exists") continue;
          throw error;
        }
        await noteMovedPrefix({
          storage: this.env.storage,
          deviceId: this.device.id,
          from: libraryPathToArchivePath(source),
          to: libraryPathToArchivePath(destination),
          now: this.env.runtime.now()
        });
        await this.rebuildCatalog();
        return this.readChapterFile(bookId, fileName);
      }
      throw new LibraryError("io", "Could not find a free chapter file name. Nothing was moved.");
    });
  }

  /**
   * Keep a chapter's file, exactly as it is now, in `conflicts/`, named like every other conflict
   * copy with the reason `undo`, so its text survives what replaces it next. Nothing is kept when the
   * file is no longer the version the caller read, because the caller has not seen that text.
   */
  async keepConflictCopy(
    bookId: string,
    chapterId: string,
    expected: { baseVersion: number; baseHash: string }
  ): Promise<KeepConflictCopyResult> {
    return this.serializeWrite(bookId, async () => {
      const { fileName } = await this.locateChapter(bookId, chapterId);
      const snapshot = await this.env.storage.readFile(chapterPath(bookId, fileName));
      const disk = await this.chapterFromSnapshot(bookId, fileName, snapshot);
      if (!snapshot || disk.version !== expected.baseVersion || disk.hash !== expected.baseHash) {
        return { status: "changed" };
      }
      await this.ensureBookLayout(bookId);
      const stamp = this.env.runtime.now().replace(/[:.]/g, "-");
      const base = `${fileName.replace(/\.md$/, "")}.conflict-undo.${this.device.id}.${stamp}`;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const savedName = attempt === 0 ? `${base}.md` : `${base}-${attempt + 1}.md`;
        const result = await this.commitText(conflictPath(bookId, savedName), textDecoder.decode(snapshot.bytes), {
          kind: "absent"
        });
        if (result.status === "written") return { status: "kept", savedAs: conflictDisplayPath(bookId, savedName) };
      }
      throw new LibraryError("io", "Could not find a free name for the conflict copy. Nothing was kept.");
    });
  }

  /** Move a whole book folder into the trash. The folder stays readable and restorable. */
  async deleteBook(bookId: string): Promise<{ trashedAt: string }> {
    return this.serializeWrite(bookId, async () => {
      const entries = await this.env.storage.listDirectory(bookPath(bookId));
      if (entries.length === 0) throw new LibraryError("not-found", "That book was not found.");
      const stamp = this.stamp();
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const suffix = attempt === 0 ? "" : `-${attempt + 1}`;
        const destination = bookTrashPath(`${stamp}${suffix}`, bookId);
        try {
          await this.env.storage.moveDirectory(bookPath(bookId), destination);
          await noteMovedPrefix({
            storage: this.env.storage,
            deviceId: this.device.id,
            from: libraryPathToArchivePath(bookPath(bookId)),
            to: libraryPathToArchivePath(destination),
            now: this.env.runtime.now()
          });
          await this.rebuildCatalog();
          return { trashedAt: libraryPathToArchivePath(destination) };
        } catch (error) {
          if (error instanceof LibraryPortError && error.code === "already-exists") continue;
          throw error;
        }
      }
      throw new LibraryError("io", "Could not move the book to the trash folder. Nothing was deleted.");
    });
  }

  async search(bookId: string, query: string, limit = 100): Promise<SearchHit[]> {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const chapters = await this.readChapters(bookId);
    const hits: SearchHit[] = [];
    for (const chapter of chapters) {
      const lines = chapter.content.split("\n");
      for (const [index, line] of lines.entries()) {
        if (!line.toLowerCase().includes(needle)) continue;
        hits.push({
          chapterId: chapter.id,
          chapterTitle: chapter.title,
          order: chapter.order,
          line: index + 1,
          text: snippet(line)
        });
        if (hits.length >= limit) return hits;
      }
    }
    return hits;
  }

  
/* ------------------------------------------------------------------- import */

  /**
   * Publish a complete imported manuscript as one book (spec 029 T009).
   *
   * The book is written under a unique unpublished staging path, read back and
   * checked file by file, then published with a single directory move — never as
   * sequential visible `createBook`/`createChapter` calls. Any failure before the
   * move leaves no visible book; the staging area is removed on the way out.
   */
  async importManuscript(input: {
    bookTitle: string;
    chapters: Array<{ title: string; content: string }>;
  }): Promise<BookDetail> {
    const title = input.bookTitle.trim() || "Untitled book";
    if (input.chapters.length === 0) {
      throw new LibraryError("format", "An import needs at least one chapter. Nothing was written.");
    }
    const now = this.env.runtime.now();
    const bookId = this.env.runtime.newId("book");
    return this.serializeWrite(bookId, () => this.importManuscriptUnlocked(bookId, title, input.chapters, now));
  }

  private async importManuscriptUnlocked(
    bookId: string,
    title: string,
    drafts: Array<{ title: string; content: string }>,
    now: string
  ): Promise<BookDetail> {
    const stagedChapters: Array<{ fileName: string; meta: ChapterMeta; content: string }> = [];
    try {
      const book = bookSchema.parse({
        schemaVersion: SCHEMA_VERSION,
        id: bookId,
        title,
        description: "",
        outline: "",
        createdAt: now,
        updatedAt: now
      });
      await this.env.storage.ensureDirectory(stagingPath(bookId));
      const bookResult = await this.env.storage.commitFile(
        stagingBookFilePath(bookId),
        textEncoder.encode(`${JSON.stringify(book, null, 2)}\n`),
        { kind: "absent" }
      );
      if (bookResult.status !== "written") {
        throw new LibraryError("io", "The import staging area is already in use. Nothing was published.");
      }
      let order = 0;
      for (const draft of drafts) {
        order += 1;
        const meta = chapterMetaSchema.parse({
          id: this.env.runtime.newId("ch"),
          title: draft.title.trim() || `Chapter ${order}`,
          order,
          version: 1,
          createdAt: now,
          updatedAt: now
        });
        const content = normalizeBody(draft.content);
        const text = serializeChapter(meta, content);
        let fileName: string | null = null;
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const candidate = this.uniqueChapterFileName(order, meta.title, attempt);
          const result = await this.env.storage.commitFile(
            stagingChapterPath(bookId, candidate),
            textEncoder.encode(text),
            { kind: "absent" }
          );
          if (result.status === "written") {
            fileName = candidate;
            break;
          }
        }
        if (fileName === null) {
          throw new LibraryError("io", "Could not find a free chapter file name. Nothing was published.");
        }
        stagedChapters.push({ fileName, meta, content });
      }
      await this.verifyStagedImport(bookId, title, stagedChapters);
      await this.env.storage.moveDirectory(stagingPath(bookId), bookPath(bookId));
    } catch (error) {
      throw await this.failStagedImport(bookId, error);
    }
    await this.ensureBookLayout(bookId);
    await this.rebuildCatalog();
    return this.readBook(bookId);
  }

  /** Read the staged book and every staged chapter back; anything unexpected fails the import. */
  private async verifyStagedImport(
    bookId: string,
    title: string,
    stagedChapters: Array<{ fileName: string; meta: ChapterMeta; content: string }>
  ): Promise<void> {
    const stagingId = bookId;
    const fail = (detail: string): LibraryError =>
      new LibraryError("io", `The staged import did not read back ${detail}. Nothing was published.`);
    const bookSnapshot = await this.env.storage.readFile(stagingBookFilePath(stagingId));
    if (!bookSnapshot) throw fail("its book record");
    let stored: unknown;
    try {
      stored = JSON.parse(textDecoder.decode(bookSnapshot.bytes));
    } catch {
      throw fail("its book record as valid JSON");
    }
    const parsed = bookSchema.safeParse(stored);
    if (!parsed.success || parsed.data.id !== bookId || parsed.data.title !== title) {
      throw fail("its book record unchanged");
    }
    for (const staged of stagedChapters) {
      const snapshot = await this.env.storage.readFile(stagingChapterPath(stagingId, staged.fileName));
      if (!snapshot) throw fail(`chapter ${staged.meta.order}`);
      let read: { meta: ChapterMeta; content: string };
      try {
        const file = parseChapterFile(
          textDecoder.decode(snapshot.bytes),
          stagingChapterPath(stagingId, staged.fileName).join("/"),
          staged.meta
        );
        read = { meta: file.meta, content: file.content };
      } catch {
        throw fail(`chapter ${staged.meta.order} in its written form`);
      }
      if (
        read.meta.id !== staged.meta.id ||
        read.meta.order !== staged.meta.order ||
        read.meta.title !== staged.meta.title ||
        read.meta.version !== 1 ||
        read.content !== staged.content
      ) {
        throw fail(`chapter ${staged.meta.order} unchanged`);
      }
    }
  }

  /** Remove unpublished staging after a failure. The original error surfaces unless cleanup fails. */
  private async failStagedImport(stagingId: string, error: unknown): Promise<Error> {
    try {
      await this.env.storage.removeDirectory(stagingPath(stagingId));
    } catch {
      const reason = error instanceof Error ? error.message : String(error);
      const staging = stagingPath(stagingId).join("/");
      return new LibraryError(
        "io",
        `The import failed (${reason}) and its unpublished staging at ${staging} could not be removed. No book was published.`
      );
    }
    return error instanceof Error ? error : new LibraryError("io", "The import failed. No book was published.");
  }

  /* ---------------------------------------------------------------- conflicts */

  async listConflicts(bookId: string): Promise<ChapterConflict[]> {
    const { chapters, copies } = await this.readChaptersWithIssues(bookId);
    const byId = new Map(chapters.map((chapter) => [chapter.id, chapter]));
    // A second file with a chapter's id comes first, so the banner's "Show in folder" opens the
    // chapters folder at the copy, beside the chapter it copies.
    const conflicts: ChapterConflict[] = copies.map((copy) => ({
      bookId,
      chapterId: copy.id,
      chapterTitle: copy.title,
      savedAs: chapterDisplayPath(bookId, copy.path),
      reason: "provider-conflict-copy",
      diskVersion: byId.get(copy.id)?.version ?? 0,
      localVersion: copy.version
    }));

    const directories: Array<{ path: LibraryPath; display: (name: string) => string }> = [
      { path: chaptersPath(bookId), display: (name) => chapterDisplayPath(bookId, name) },
      { path: conflictsPath(bookId), display: (name) => conflictDisplayPath(bookId, name) }
    ];

    for (const directory of directories) {
      for (const entry of await this.env.storage.listDirectory(directory.path)) {
        // A `.json` copy is the Story Bible's: an editor's `book.json` kept beside another writer's.
        if (entry.kind !== "file" || !/\.(md|json)$/.test(entry.name)) continue;
        if (!isConflictCopyName(entry.name)) continue;
        // Never read: a copy named as one is a copy whatever it holds, and is never a chapter.
        conflicts.push({
          bookId,
          chapterId: "",
          chapterTitle: entry.name.replace(/\.(md|json)$/, ""),
          savedAs: directory.display(entry.name),
          reason: "provider-conflict-copy",
          diskVersion: 0,
          localVersion: 0
        });
      }
    }
    return conflicts;
  }

  /** `library.json` is a convenience catalog. It is derived and rebuilt, never read as truth. */
  async rebuildCatalog(): Promise<void> {
    try {
      const summaries = await this.listBooks();
      const catalog = {
        schemaVersion: SCHEMA_VERSION,
        app: "ai-book-studio",
        updatedAt: this.env.runtime.now(),
        books: summaries
      };
      await this.commitText(libraryIndexPath(), `${JSON.stringify(catalog, null, 2)}\n`, { kind: "any" });
    } catch (error) {
      console.warn("[library] Could not refresh library.json:", (error as Error).message);
    }
  }

  /* ------------------------------------------------------------------ private */

  private async ensureBookLayout(bookId: string): Promise<void> {
    for (const path of [
      bookPath(bookId),
      chaptersPath(bookId),
      conflictsPath(bookId),
      threadsPath(bookId),
      checkpointsPath(bookId)
    ]) {
      await this.env.storage.ensureDirectory(path);
    }
  }

  /**
   * Why a book folder did not open, as a stable category with no parser or adapter text. Read only
   * after `readBook` failed, so a healthy library pays nothing for it.
   */
  private async bookReadIssue(folder: string, error: unknown): Promise<BookReadIssue> {
    let snapshot: LibraryFileSnapshot | null;
    let names: string[];
    try {
      snapshot = await this.env.storage.readFile(bookFilePath(folder));
      names = (await this.env.storage.listDirectory(bookPath(folder))).map((entry) => entry.name);
    } catch {
      return { folder, title: null, reason: "unreadable" };
    }
    if (error instanceof LibraryError && error.code === "newer-schema") {
      return { folder, title: snapshot ? titleOf(snapshot.bytes) : null, reason: "newer-schema" };
    }
    // The folder has arrived but its `book.json` has not, or is still an empty or online-only stand-in.
    if (!snapshot || snapshot.bytes.byteLength === 0 || names.includes(".book.json.icloud")) {
      return { folder, title: null, reason: "syncing" };
    }
    return { folder, title: null, reason: "unreadable" };
  }

  /** Journal-aware genuine no-replace creation, for immutable continuation intents/segments. */
  private async createImmutableBytes(path: LibraryPath, bytes: Uint8Array, beforePort?: () => boolean): Promise<CommitFileResult> {
    const create = this.env.storage.createImmutableFile;
    if (!create) {
      throw new LibraryPortError("unsupported", "This storage cannot create immutable files without replacing an existing file.");
    }
    const assertOwner = () => {
      if (beforePort && beforePort() !== true) throw new LibraryError("invalid", "The checked write owner is no longer current.");
    };
    assertOwner();
    const intendedHash = await this.env.runtime.sha256(bytes);
    assertOwner();
    const planned = await notePlannedWrite({
      storage: this.env.storage,
      deviceId: this.device.id,
      paths: [libraryPathToArchivePath(path)],
      sha256: intendedHash,
      now: this.env.runtime.now()
    });
    let publication: PlannedWriteOutcome = "not-published";
    try {
      // No asynchronous work may separate the owner fence from exclusive port entry.
      assertOwner();
      publication = "possible";
      const result = await create.call(this.env.storage, path, bytes);
      if (result.status === "changed" && result.publication !== "uncertain") publication = "not-published";
      if (result.status === "written" && result.snapshot.sha256 === intendedHash &&
          result.snapshot.bytes.byteLength === bytes.byteLength &&
          result.snapshot.bytes.every((byte, index) => byte === bytes[index])) {
        publication = { kind: "verified", size: bytes.byteLength, now: this.env.runtime.now() };
      }
      return result;
    } finally {
      await planned.settle(publication);
    }
  }

  private async commitText(
    path: LibraryPath,
    text: string,
    expected: FileExpectation
  ): Promise<CommitFileResult> {
    return this.commitBytes(path, textEncoder.encode(text), expected);
  }

  private async commitBytes(path: LibraryPath, bytes: Uint8Array, expected: FileExpectation, beforePort?: () => boolean): Promise<CommitFileResult> {
    const assertOwner = () => {
      if (beforePort && beforePort() !== true) throw new LibraryError("invalid", "The checked write owner is no longer current.");
    };
    assertOwner();
    const intendedHash = await this.env.runtime.sha256(bytes);
    assertOwner();
    const planned = await notePlannedWrite({
      storage: this.env.storage,
      deviceId: this.device.id,
      paths: [libraryPathToArchivePath(path)],
      sha256: intendedHash,
      now: this.env.runtime.now()
    });
    let publication: PlannedWriteOutcome = "not-published";
    try {
      // Nothing asynchronous may intervene between this guard and actual port entry.
      assertOwner();
      publication = "possible";
      const result = await this.env.storage.commitFile(path, bytes, expected);
      if (result.status === "changed" && result.publication !== "uncertain") publication = "not-published";
      if (result.status === "written" && result.snapshot.sha256 === intendedHash &&
          result.snapshot.bytes.byteLength === bytes.byteLength &&
          result.snapshot.bytes.every((byte, index) => byte === bytes[index])) {
        // Only this exact adapter readback is attributable to our commit. A later journal
        // observation may already be another writer's bytes; it must not become the baseline.
        publication = { kind: "verified", size: bytes.byteLength, now: this.env.runtime.now() };
      }
      return result;
    } finally {
      await planned.settle(publication);
    }
  }

  /**
   * Locate a chapter's own file, never a copy that carries its id. Another chapter's unreadable file
   * does not stop the search; when no readable file has the id, the first unreadable file's error is
   * the answer, because the chapter may be that file.
   */
  private async locateChapter(bookId: string, chapterId: string): Promise<{ chapter: Chapter; fileName: string }> {
    const found = await this.findChapterFile(bookId, chapterId);
    if ("chapter" in found) return found;
    if (found.unreadable) throw found.unreadable.error;
    throw new LibraryError("not-found", `No chapter ${chapterId} in this book.`);
  }

  /**
   * Locate a chapter for a write. A file that is listed but cannot be read is
   * an online-only placeholder (or an unreadable file): the write must not
   * proceed or fail raw. The caller preserves the author's version as a
   * placeholder conflict copy instead. A genuinely absent chapter keeps the
   * not-found error.
   */
  private async locateChapterForWrite(
    bookId: string,
    chapterId: string
  ): Promise<{ chapter: Chapter; fileName: string } | { unreadableFileName: string }> {
    const found = await this.findChapterFile(bookId, chapterId);
    if ("chapter" in found) return found;
    if (found.unreadable) return { unreadableFileName: found.unreadable.fileName };
    throw new LibraryError("not-found", `No chapter ${chapterId} in this book.`);
  }

  /**
   * The first readable file with this id in ranked order, which is the chapter's own file and never
   * a copy (docs/FORMAT.md, "Copies of a chapter"); otherwise the first file that could not be read.
   */
  private async findChapterFile(
    bookId: string,
    chapterId: string,
    readFile?: (fileName: string) => Promise<Chapter>
  ): Promise<{ chapter: Chapter; fileName: string } | { unreadable: { fileName: string; error: unknown } | null }> {
    let unreadable: { fileName: string; error: unknown } | null = null;
    for (const fileName of await this.chapterFileNames(bookId)) {
      let chapter: Chapter;
      try {
        chapter = await (readFile ? readFile(fileName) : this.readChapterFile(bookId, fileName));
      } catch (error) {
        unreadable ??= { fileName, error };
        continue;
      }
      if (chapter.id === chapterId) return { chapter, fileName };
    }
    return { unreadable };
  }

  /**
   * The book's chapter file names, ranked so that the first readable file with an id is that
   * chapter's file. A name a sync tool gives its copies is never a candidate.
   */
  private async chapterFileNames(bookId: string, complete = false): Promise<string[]> {
    const names: string[] = [];
    const entries = await this.env.storage.listDirectory(chaptersPath(bookId));
    if (complete && this.env.storage.inspectDirectory) {
      const inspected = await this.env.storage.inspectDirectory(chaptersPath(bookId));
      for (const entry of inspected) {
        if ((entry.name.endsWith(".md") && !isConflictCopyName(entry.name)) || /^\..+\.md\.icloud$/.test(entry.name)) {
          if (entry.kind !== "file" || !entries.some((listed) => listed.name === entry.name && listed.kind === "file") || entry.name.endsWith(".icloud")) {
            throw new LibraryError("io", "The complete saved chapter set is unavailable.");
          }
        }
      }
    }
    for (const entry of entries) {
      if (complete && ((entry.name.endsWith(".md") && entry.kind !== "file") || /^\..+\.md\.icloud$/.test(entry.name))) {
        throw new LibraryError("io", "The complete saved chapter set is unavailable.");
      }
      if (entry.kind === "file" && entry.name.endsWith(".md") && !isConflictCopyName(entry.name)) names.push(entry.name);
    }
    return names.sort(compareChapterFileNames);
  }

  /**
   * Preserve the author's version when the chapter on disk cannot be read. The
   * stand-in carries the known identity; the unreadable file name seeds the
   * copy name and the display title, which is best-effort by design.
   */
  private async preserveUnreadableVersion(
    bookId: string,
    chapterId: string,
    unreadableFileName: string,
    localContent: string,
    localVersion: number
  ): Promise<SaveChapterResult> {
    await this.ensureBookLayout(bookId);
    const now = this.env.runtime.now();
    const stamp = now.replace(/[:.]/g, "-");
    const base = unreadableFileName.replace(/\.md$/, "");
    const copyBase = `${base}.conflict-placeholder.${this.device.id}.${stamp}`;
    const title = base.replace(/^\d+-/, "").replace(/[-_]+/g, " ").trim() || "Untitled chapter";
    const text = serializeChapter(
      {
        id: chapterId,
        title,
        order: 1,
        arc: "middle",
        purpose: "",
        synopsis: "",
        notes: "",
        isPrologue: false,
        color: null,
        version: localVersion,
        createdAt: now,
        updatedAt: now
      },
      localContent
    );
    const savedName = await this.writeConflictCopy(bookId, copyBase, ".md", text);

    return {
      status: "conflict",
      conflict: {
        bookId,
        chapterId,
        chapterTitle: title,
        savedAs: conflictDisplayPath(bookId, savedName),
        reason: "placeholder",
        diskVersion: localVersion - 1,
        localVersion
      }
    };
  }

  private async readChapters(bookId: string): Promise<Chapter[]> {
    return (await this.readChaptersWithIssues(bookId)).chapters;
  }

  private async readChaptersWithIssues(
    bookId: string, complete = false
  ): Promise<{ chapters: Chapter[]; chapterReadIssues: ChapterReadIssue[]; copies: Chapter[] }> {
    const chapters: Chapter[] = [];
    const chapterReadIssues: ChapterReadIssue[] = [];
    // Files whose id a higher-ranked file already holds: copies, listed as conflicts and never written.
    const copies: Chapter[] = [];
    const claimed = new Set<string>();
    for (const fileName of await this.chapterFileNames(bookId, complete)) {
      let chapter: Chapter;
      try {
        chapter = await this.readChapterFile(bookId, fileName, true);
      } catch (error: unknown) {
        const issue = chapterReadIssue(fileName, error);
        chapterReadIssues.push(issue);
        console.warn(`[library] Skipping unreadable chapter (${issue.reason}).`);
        continue;
      }
      if (claimed.has(chapter.id)) {
        copies.push(chapter);
        continue;
      }
      claimed.add(chapter.id);
      chapters.push(chapter);
    }
    // Two chapters on one number, which a move cut short can leave, read by file name: the same on
    // every device, and unchanged by a rename (docs/FORMAT.md).
    chapters.sort((a, b) => a.order - b.order || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    chapterReadIssues.sort(
      (a, b) =>
        (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
        a.fileName.localeCompare(b.fileName)
    );
    return { chapters, chapterReadIssues, copies };
  }

  private async readChapterFile(bookId: string, fileName: string, strict = false): Promise<Chapter> {
    const snapshot = await this.env.storage.readFile(chapterPath(bookId, fileName));
    if (!snapshot) throw new LibraryError("not-found", `The chapter file ${fileName} is missing.`);
    return this.chapterFromSnapshot(bookId, fileName, snapshot, strict);
  }

  private async chapterFromSnapshot(
    bookId: string,
    fileName: string,
    snapshot: LibraryFileSnapshot | null,
    strict = false
  ): Promise<Chapter> {
    if (!snapshot) throw new LibraryError("not-found", `The chapter file ${fileName} is missing.`);
    // Compute the library-relative path first so a decode refusal never carries a host path.
    const displayPath = chapterDisplayPath(bookId, fileName);
    let raw: string;
    if (strict) {
      try {
        raw = new TextDecoder("utf-8", { fatal: true }).decode(snapshot.bytes);
      } catch {
        throw new FormatError("The chapter file is not valid UTF-8.", displayPath);
      }
    } else {
      raw = textDecoder.decode(snapshot.bytes);
    }
    const fallback = await this.fallbackMeta(fileName, snapshot.createdAt, snapshot.modifiedAt);
    const parsed = parseChapterFile(raw, displayPath, fallback);
    return chapterFrom(parsed.meta, parsed.content, fileName, snapshot.sha256);
  }

  private async preserveConflictingVersion(
    bookId: string,
    disk: Chapter,
    fileName: string,
    localContent: string,
    reason: ChapterConflict["reason"],
    localVersion: number
  ): Promise<SaveChapterResult> {
    await this.ensureBookLayout(bookId);
    const stamp = this.env.runtime.now().replace(/[:.]/g, "-");
    const base = `${fileName.replace(/\.md$/, "")}.conflict-${reason}.${this.device.id}.${stamp}`;
    const { content: _content, path: _path, wordCount: _wordCount, hash: _hash, ...stored } = disk;
    const text = serializeChapter({ ...stored, version: localVersion, updatedAt: this.env.runtime.now() }, localContent);
    const savedName = await this.writeConflictCopy(bookId, base, ".md", text);

    return {
      status: "conflict",
      conflict: {
        bookId,
        chapterId: disk.id,
        chapterTitle: disk.title,
        savedAs: conflictDisplayPath(bookId, savedName),
        reason,
        diskVersion: disk.version,
        localVersion
      }
    };
  }

  private async writeConflictCopy(bookId: string, base: string, extension: string, text: string): Promise<string> {
    const intended = textEncoder.encode(text);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const name = `${base}${attempt === 0 ? "" : `-${attempt + 1}`}${extension}`;
      const result = await this.commitText(conflictPath(bookId, name), text, { kind: "absent" });
      if (result.status === "written") {
        // Some adapters read back after publication. Do not call a different writer's bytes our
        // saved copy, or remove them. This verifies that snapshot, not any later external change.
        if (result.snapshot.bytes.length !== intended.length || !intended.every((byte, index) => result.snapshot.bytes[index] === byte)) {
          throw new LibraryError("io", "The conflict copy could not be verified. Keep your changes and try again.");
        }
        return name;
      }
    }
    throw new LibraryError("io", "Could not keep a conflict copy. Your changes were not saved; keep them and try again.");
  }

  /**
   * Keeps one writer per book, so two calls cannot interleave a read and a write. Every write first
   * checks the book's schema, so a book another device upgraded is refused before anything is written.
   */
  /** One writer for a library-root file. This does not check or wait on any book. */
  private serializeRoot<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.rootWrites.get(key) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.rootWrites.set(key, next.catch(() => {}));
    return next;
  }

  private serializeWrite<T>(bookId: string, work: () => Promise<T>): Promise<T> {
    const checked = async () => {
      await assertBookWritable(this.env.storage, bookId);
      return work();
    };
    const previous = this.writes.get(bookId) ?? Promise.resolve();
    const next = previous.then(checked, checked);
    this.writes.set(
      bookId,
      next.catch(() => {})
    );
    return next;
  }

  private uniqueChapterFileName(order: number, title: string, attempt: number): string {
    const base = chapterFileName(order, title).replace(/\.md$/, "");
    if (attempt === 0) return `${base}.md`;
    return `${base}-${attempt + 1}.md`;
  }

  private async fallbackMeta(fileName: string, created: string | null, modified: string | null): Promise<ChapterMeta> {
    const now = this.env.runtime.now();
    const order = parseOrderFromFileName(fileName) ?? 1;
    const slug = fileName.replace(/^\d+-/, "").replace(/\.md$/, "");
    const title = slug.replace(/-/g, " ").replace(/^\w/, (character) => character.toUpperCase()) || `Chapter ${order}`;
    const digest = (await this.env.runtime.sha256(textEncoder.encode(fileName))).slice(0, 16);
    return chapterMetaSchema.parse({
      id: `ch_${digest}`,
      title,
      order,
      version: 1,
      createdAt: validDate(created, now),
      updatedAt: validDate(modified, now)
    });
  }

  private stamp(): string {
    const millis = Date.parse(this.env.runtime.now());
    return Number.isFinite(millis) ? millis.toString(36) : this.env.runtime.now().replace(/\D/g, "").slice(-10);
  }
}

/* -------------------------------------------------------------------- helpers */

function bookUpdateSortKey(updatedAt: string) {
  // The book schema has already validated the zoned timestamp. Parse the offset with the
  // whole second and keep the fraction as digits to preserve all of its precision.
  const fraction = /\.\d+/.exec(updatedAt);
  if (!fraction) return { wholeSecondMs: Date.parse(updatedAt), fraction: "" };
  const offsetStart = fraction.index + fraction[0].length;
  // Without trailing zeros, digit strings sort as decimal fractions and ties compare equal.
  let fractionEnd = offsetStart;
  while (updatedAt[fractionEnd - 1] === "0") fractionEnd--;
  return {
    wholeSecondMs: Date.parse(updatedAt.slice(0, fraction.index) + updatedAt.slice(offsetStart)),
    fraction: updatedAt.slice(fraction.index + 1, fractionEnd)
  };
}

function summarize(detail: BookDetail): BookSummary {
  return {
    id: detail.book.id,
    title: detail.book.title,
    description: detail.book.description,
    stage: detail.book.stage,
    chapterCount: detail.chapters.length,
    wordCount: detail.chapters.reduce((total, chapter) => total + chapter.wordCount, 0),
    updatedAt: detail.book.updatedAt
  };
}

function chapterReadIssue(fileName: string, error: unknown): ChapterReadIssue {
  let reason: ChapterReadIssueReason = "unreadable";
  if (error instanceof FormatError || (error instanceof LibraryError && (error.code === "format" || error.code === "invalid"))) {
    reason = "invalid-format";
  } else if (
    (error instanceof LibraryError && error.code === "not-found") ||
    (error instanceof LibraryPortError && error.code === "not-found")
  ) {
    reason = "file-missing";
  } else if (error instanceof LibraryPortError && error.code === "permission-required") {
    reason = "permission-needed";
  }

  return { fileName, order: parseOrderFromFileName(fileName), reason };
}

/**
 * The trash file `deleteChapter` moved a chapter to, from the path it returned. The path comes back
 * from a checkpoint on disk, so anything but a Markdown file directly in this book's trash is refused.
 */
function trashedChapterPath(bookId: string, trashedAt: string): LibraryPath {
  const refused = () => new LibraryError("invalid", "That is not a chapter in this book's trash. Nothing was moved.");
  let path: LibraryPath;
  try {
    path = libraryPathFromArchivePath(trashedAt);
  } catch {
    throw refused();
  }
  const trash = trashPath(bookId);
  const inTrash = path.length === trash.length + 1 && trash.every((segment, index) => path[index] === segment);
  if (!inTrash || !path[trash.length]?.endsWith(".md")) throw refused();
  return path;
}

function chapterFrom(meta: ChapterMeta, content: string, fileName: string, hash: string): Chapter {
  return {
    ...meta,
    content,
    path: fileName,
    wordCount: countWords(content),
    hash
  };
}

/** The title a newer studio wrote, so its card can name the book. Nothing else is read from it. */
function titleOf(bytes: Uint8Array): string | null {
  try {
    const title = (JSON.parse(textDecoder.decode(bytes)) as { title?: unknown } | null)?.title;
    return typeof title === "string" && title.trim() ? title.trim().slice(0, 200) : null;
  } catch {
    return null;
  }
}

function parseBookJson(raw: string, path: string): BookMeta {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new LibraryError("format", `book.json is not valid JSON: ${(error as Error).message}`);
  }
  assertSchemaVersion((data as { schemaVersion?: unknown } | null)?.schemaVersion, path);
  const parsed = bookSchema.safeParse(data);
  if (!parsed.success) {
    throw new LibraryError(
      "format",
      `book.json does not match the book schema: ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`
    );
  }
  return parsed.data;
}

function validDate(value: string | null, fallback: string): string {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : fallback;
}

/** Layout is created through the port, so every target creates the same ordinary folders. */
async function ensureLayout(storage: LibraryEnvironment["storage"]): Promise<void> {
  for (const path of [studioPath(), booksPath(), trashPath()]) {
    await storage.ensureDirectory(path);
  }
}

/** A 240-unit snippet that never ends inside a surrogate pair. */
function snippet(line: string): string {
  if (line.length <= 240) return line;
  const last = line.charCodeAt(239);
  return line.slice(0, last >= 0xd800 && last <= 0xdbff ? 239 : 240);
}
