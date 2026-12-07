import { z } from "zod";

/**
 * Reading an old backup is deliberately separate from the studio's own schema.
 *
 * The old app wrote one JSON file for the whole library. We accept the shapes it
 * actually produced, keep the fields we can carry across, and report the rest.
 * Nothing here writes to a library; the importer in the desktop app does that.
 */

export const LEGACY_APP_ID = "moms-ai-book-studio";
export const LEGACY_SCHEMA_VERSION = 1;

/**
 * Largest legacy backup accepted for import, in bytes. A backup is a
 * whole-library JSON with base64-embedded pictures, so it needs a larger
 * ceiling than a single manuscript file; 256 MiB bounds the worst-case memory
 * (text plus parsed object) well below typical desktop RAM.
 */
export const LEGACY_EXPORT_MAX_BYTES = 256 * 1024 * 1024;

export class LegacyImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LegacyImportError";
  }
}

const sceneSchema = z.looseObject({
  title: z.string().optional(),
  arc: z.string().optional(),
  purpose: z.string().optional(),
  synopsis: z.string().optional(),
  draftContent: z.string().optional(),
  notes: z.string().optional(),
  isPrologue: z.boolean().optional(),
  color: z.string().nullable().optional()
});

const characterSchema = z.looseObject({
  name: z.string().min(1),
  role: z.string().optional(),
  description: z.string().optional(),
  motivations: z.array(z.string()).optional(),
  notes: z.string().optional()
});

const memorySchema = z.looseObject({
  text: z.string().min(1),
  importance: z.enum(["low", "medium", "high"]).optional()
});

const manuscriptSettingsSchema = z.looseObject({
  bodyFont: z.string().optional(),
  bodyFontSize: z.number().optional(),
  firstLineIndent: z.number().optional(),
  lineSpacing: z.string().optional(),
  chapterTitleAlignment: z.string().optional(),
  includeTableOfContents: z.boolean().optional(),
  preserveLineBreaks: z.boolean().optional()
});

export const legacyImageSchema = z.looseObject({
  mimeType: z.string().optional(),
  data: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  prompt: z.string().optional(),
  model: z.string().optional(),
  costUsd: z.number().optional()
});

export const legacyImagePageSchema = z.looseObject({
  id: z.string().optional(),
  anchor: z.string().optional(),
  caption: z.string().optional(),
  altText: z.string().optional(),
  currentVersion: z.string().optional(),
  versions: z.array(z.string()).optional(),
  cover: z.boolean().optional()
});

const bookSchema = z.looseObject({
  title: z.string().min(1),
  description: z.string().optional(),
  imagePages: z.array(legacyImagePageSchema).optional(),
  genres: z.array(z.string()).optional(),
  influences: z.array(z.string()).optional(),
  isErotica: z.boolean().optional(),
  chapterRange: z.object({ minimum: z.number(), maximum: z.number() }).optional(),
  outline: z.string().optional(),
  storyArc: z.unknown().optional(),
  scenes: z.array(sceneSchema).optional(),
  characters: z.array(characterSchema).optional(),
  memories: z.array(memorySchema).optional(),
  stage: z.string().optional(),
  manuscript: z.string().optional(),
  manuscriptSettings: manuscriptSettingsSchema.optional(),
  frontMatter: z.record(z.string(), z.string()).optional()
});

export type LegacyScene = z.infer<typeof sceneSchema>;
export type LegacyCharacter = z.infer<typeof characterSchema>;
export type LegacyMemory = z.infer<typeof memorySchema>;
export type LegacyBook = z.infer<typeof bookSchema>;
export type LegacyImage = z.infer<typeof legacyImageSchema>;
export type LegacyImagePage = z.infer<typeof legacyImagePageSchema>;
export type LegacyManuscriptSettings = z.infer<typeof manuscriptSettingsSchema>;

/**
 * One book or chapter the parser passed over because it was damaged. Indices
 * are zero-based positions in the source arrays; `title` is carried only when
 * the raw candidate is a plain record with a non-empty string title, so the
 * author can recognise the skip. `field` names schema path segments only,
 * never source values.
 */
export type LegacySkippedItem =
  | { kind: "book"; index: number; title?: string; field: string }
  | {
      kind: "scene";
      bookIndex: number;
      bookTitle: string;
      sceneIndex: number;
      title?: string;
      field: string;
    };

/**
 * One old conversation the parser attributed to a parsed book. `bookIndex`
 * indexes the parsed `books` array; `value` is the discovered value verbatim —
 * for an id-keyed export record, the matched entry's value, not the record —
 * and `source` names which scan found it. Each parsed book archives at most one
 * value; anything further addressed to it is reported as displaced.
 */
export interface LegacyConversationAttribution {
  bookIndex: number;
  value: unknown;
  source: "book" | "export";
}

export interface LegacyExport {
  books: LegacyBook[];
  skipped: LegacySkippedItem[];
  conversations: LegacyConversationAttribution[];
  unmatchedConversation: boolean;
  displacedBookIndices: number[];
  imageMap?: Record<string, unknown>;
  exportedAt?: string;
}

function looksLikeBook(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.title === "string" && (Array.isArray(candidate.scenes) || typeof candidate.manuscript === "string");
}

/**
 * Every shape the old app produced carries its marker and schema version at the
 * top level. Both are required before an object is treated as a backup: accepting
 * an unmarked file by implication would let an arbitrary JSON file into a
 * library. Shape recognition happens only after identity is established (FR-002).
 */
function assertExportIdentity(payload: Record<string, unknown>): void {
  const app = payload.app;
  if (typeof app !== "string" || app.length === 0) {
    throw new LegacyImportError(
      "This file has no recognised old-app marker, so nothing was imported. Choose a backup exported by the old app."
    );
  }
  if (app !== LEGACY_APP_ID) {
    throw new LegacyImportError("This backup was written by another app.");
  }
  const version = payload.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    throw new LegacyImportError(
      "This backup has no recognised schema version, so nothing was imported. Export it again from the old app."
    );
  }
  if (version > LEGACY_SCHEMA_VERSION) {
    throw new LegacyImportError("This backup comes from a newer version of the old app. Update the importer first.");
  }
}

/** A source title the author can recognise, read only from a plain record. */
function sourceTitle(value: unknown): string | undefined {
  const record = asRecord(value);
  const title = record?.title;
  return typeof title === "string" && title.length > 0 ? title : undefined;
}

/** The first Zod issue path of a failed parse, joined — never a field value. */
function issueField(error: z.ZodError): string {
  return error.issues[0]?.path.join(".") || "unknown field";
}

/**
 * Accept the shapes the old app exported: a wrapped library, a bare library
 * state, or a single book object.
 *
 * A damaged book or chapter is passed over and recorded in `skipped` while the
 * valid remainder still parses (FR-031). When the damage is not scene-local —
 * the candidate still fails with `scenes` removed — the whole book is skipped;
 * a book skip's field then comes from the scenes-removed parse, which names
 * the decisive field rather than the first scene issue of the full parse.
 */
export function parseLegacyExport(raw: unknown): LegacyExport {
  if (typeof raw !== "object" || raw === null) {
    throw new LegacyImportError("This file is not a backup from the old app.");
  }
  const payload = raw as Record<string, unknown>;
  assertExportIdentity(payload);

  const candidates = Array.isArray(payload.books) ? payload.books : looksLikeBook(payload) ? [payload] : null;
  if (!candidates) {
    throw new LegacyImportError("This file does not contain any books this importer recognises.");
  }
  const attributed = attributeConversations(payload, candidates, !Array.isArray(payload.books));

  const books: LegacyBook[] = [];
  const skipped: LegacySkippedItem[] = [];
  const candidateParsedIndex = new Map<number, number>();
  const keepBook = (candidateIndex: number, book: LegacyBook): void => {
    candidateParsedIndex.set(candidateIndex, books.length);
    books.push(book);
  };
  candidates.forEach((candidate, index) => {
    const parsed = bookSchema.safeParse(candidate);
    if (parsed.success) {
      keepBook(index, parsed.data);
      return;
    }
    const record = asRecord(candidate);
    if (!record) {
      skipped.push({ kind: "book", index, field: issueField(parsed.error) });
      return;
    }
    // The scenes-removed copy is a fresh object; the input is never mutated.
    const withoutScenes: Record<string, unknown> = { ...record };
    delete withoutScenes.scenes;
    const scenesRemoved = bookSchema.safeParse(withoutScenes);
    if (!scenesRemoved.success) {
      const title = sourceTitle(candidate);
      skipped.push({
        kind: "book",
        index,
        ...(title !== undefined ? { title } : {}),
        field: issueField(scenesRemoved.error)
      });
      return;
    }
    const sourceScenes = record.scenes;
    if (sourceScenes === null) {
      // Null marks emptiness, not damage: the book imports with no scenes.
      keepBook(index, scenesRemoved.data);
      return;
    }
    if (!Array.isArray(sourceScenes)) {
      const title = sourceTitle(candidate);
      skipped.push({
        kind: "book",
        index,
        ...(title !== undefined ? { title } : {}),
        field: issueField(parsed.error)
      });
      return;
    }
    const scenes: LegacyScene[] = [];
    sourceScenes.forEach((scene, sceneIndex) => {
      const sceneParsed = sceneSchema.safeParse(scene);
      if (sceneParsed.success) {
        scenes.push(sceneParsed.data);
        return;
      }
      const title = sourceTitle(scene);
      skipped.push({
        kind: "scene",
        bookIndex: index,
        bookTitle: scenesRemoved.data.title,
        sceneIndex,
        ...(title !== undefined ? { title } : {}),
        field: issueField(sceneParsed.error)
      });
    });
    keepBook(index, { ...scenesRemoved.data, scenes });
  });

  if (books.length === 0) {
    if (skipped.length > 0) {
      throw new LegacyImportError("Every book in this backup is damaged, so nothing was imported.");
    }
    throw new LegacyImportError("This backup does not contain any books.");
  }

  // Each parsed book archives exactly one value: its first present book-level
  // key when it has one, else its first export-level attribution in gather
  // order. A further present value addressed to the same book marks it
  // displaced, once. Whatever addressed a skipped candidate drops with it.
  const conversations: LegacyConversationAttribution[] = [];
  const displacedBookIndices: number[] = [];
  const displacedSeen = new Set<number>();
  const markDisplaced = (parsedIndex: number): void => {
    if (!displacedSeen.has(parsedIndex)) {
      displacedSeen.add(parsedIndex);
      displacedBookIndices.push(parsedIndex);
    }
  };
  candidates.forEach((_candidate, index) => {
    const parsedIndex = candidateParsedIndex.get(index);
    if (parsedIndex === undefined) return;
    const book = attributed.bookValues[index] ?? [];
    const exported = attributed.exportValues[index] ?? [];
    if (book.length > 0) {
      conversations.push({ bookIndex: parsedIndex, value: book[0], source: "book" });
      if (book.length > 1 || exported.length > 0) markDisplaced(parsedIndex);
    } else if (exported.length > 0) {
      conversations.push({ bookIndex: parsedIndex, value: exported[0], source: "export" });
      if (exported.length > 1) markDisplaced(parsedIndex);
    }
  });

  const imageMap = payload.imageMap;
  return {
    books,
    skipped,
    conversations,
    unmatchedConversation: attributed.unmatched,
    displacedBookIndices,
    ...(typeof payload.exportedAt === "string" ? { exportedAt: payload.exportedAt } : {}),
    ...(typeof imageMap === "object" && imageMap !== null && !Array.isArray(imageMap)
      ? { imageMap: imageMap as Record<string, unknown> }
      : {})
  };
}

/**
 * Data the old format held but the studio deliberately does not carry across.
 * The labels are author-facing sentences, not internal field names: a migration
 * report has to say what was left behind in words the author can act on.
 */
export const LEGACY_NOT_IMPORTED_LABELS = {
  checkpoints: "Browser checkpoints were not carried across.",
  undoHistory: "Undo history was not carried across.",
  tourProgress: "Tour progress was not carried across.",
  storageRelief: "Storage relief markers were not carried across.",
  providerKeys: "Provider keys were not carried across."
} as const;

export type LegacyNotImportedCategory = keyof typeof LEGACY_NOT_IMPORTED_LABELS;

/** Alternative spellings seen in different versions of the old app's single blob. */
const CATEGORY_KEYS: Record<LegacyNotImportedCategory, readonly string[]> = {
  checkpoints: ["checkpoints", "browserCheckpoints", "agentCheckpoints"],
  undoHistory: ["undoHistory", "undoRecords", "undoStack", "undos"],
  tourProgress: ["tourProgress", "tour", "onboardingProgress"],
  storageRelief: ["storageRelief", "storageReliefMarkers", "reliefMarkers"],
  providerKeys: ["providerKeys", "apiKeys", "keys", "credentials"]
};

const MODEL_ID_KEYS = ["modelId", "defaultModelId"] as const;

/**
 * Keys that may hold an old conversation, in the order they win. `chatState` is
 * the documented export-level key (ADR 0008); the rest are defensive
 * alternative spellings in the `CATEGORY_KEYS` tradition.
 */
const CONVERSATION_KEYS: readonly string[] = ["chatState", "conversation", "conversations", "chatHistory", "chat"];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Whether a legacy value is present enough to keep or name. Absent is exactly
 * `undefined`, `null`, `false`, `""`, an empty array, or an object with no own
 * keys; everything else — including `0` and `true` — is present.
 */
function hasPresentValue(value: unknown): boolean {
  if (value === undefined || value === null || value === false || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/**
 * Containers where the old app kept export-level data: the blob root first,
 * then its nested settings in a fixed order. Record-filtered; a non-record
 * nested value contributes no container.
 */
function nonBookContainersOf(payload: Record<string, unknown>): Record<string, unknown>[] {
  const containers: Record<string, unknown>[] = [payload];
  for (const key of ["settings", "agent", "state", "studio"]) {
    const nested = asRecord(payload[key]);
    if (nested) containers.push(nested);
  }
  return containers;
}

/** Containers where the old app kept data: the blob root, its settings and every book. */
function containersOf(payload: Record<string, unknown>): Record<string, unknown>[] {
  const containers = nonBookContainersOf(payload);
  for (const book of Array.isArray(payload.books) ? payload.books : []) {
    const record = asRecord(book);
    if (record) containers.push(record);
  }
  return containers;
}

function hasCategory(payload: Record<string, unknown>, category: LegacyNotImportedCategory): boolean {
  return containersOf(payload).some((container) =>
    CATEGORY_KEYS[category].some((key) => hasPresentValue(container[key]))
  );
}

function findModelId(payload: Record<string, unknown>): string | null {
  for (const container of containersOf(payload)) {
    for (const key of MODEL_ID_KEYS) {
      const value = container[key];
      if (typeof value === "string" && value.trim().length > 0) return value.trim();
    }
  }
  return null;
}

interface AttributedConversations {
  /** Per raw candidate: present book-level values in key order. */
  bookValues: unknown[][];
  /** Per raw candidate: export-level attributions in gather order. */
  exportValues: unknown[][];
  /** True when an export-level value or record key matched no candidate. */
  unmatched: boolean;
}

/**
 * Attribute old conversations to raw candidates (spec 003 T025 / FR-025).
 *
 * Book-level, each raw candidate record contributes its present conversation
 * keys in key order. Export-level, present values are gathered from the
 * non-book containers in container then key order, de-duplicated by
 * SameValueZero, and records with no present own entry are discarded before
 * attribution. A gathered record attributes per own key when any candidate
 * carries a legacy book id — archive the matched entry's value, flag present
 * keys that name no candidate, and never fall through to the lone-book rule —
 * while any other value attributes only to a lone candidate with a lone
 * gathered value. Anything else is unmatched: never guessed by title or
 * position. Attribution is computed from the raw candidates; the caller drops
 * whatever addressed a candidate that salvage skipped.
 */
function attributeConversations(
  payload: Record<string, unknown>,
  candidates: unknown[],
  singleBookRoot: boolean
): AttributedConversations {
  const bookValues: unknown[][] = candidates.map(() => []);
  const exportValues: unknown[][] = candidates.map(() => []);
  candidates.forEach((candidate, index) => {
    const record = asRecord(candidate);
    if (!record) return;
    for (const key of CONVERSATION_KEYS) {
      const value = record[key];
      if (hasPresentValue(value)) bookValues[index]?.push(value);
    }
  });

  // In single-book shape the payload root *is* the candidate, so its keys are
  // the book-level scan's; only the nested containers are gathered here.
  const containers = nonBookContainersOf(payload);
  const exportContainers = singleBookRoot ? containers.slice(1) : containers;
  const gathered: unknown[] = [];
  const seen = new Set<unknown>();
  for (const container of exportContainers) {
    for (const key of CONVERSATION_KEYS) {
      const value = container[key];
      if (hasPresentValue(value) && !seen.has(value)) {
        seen.add(value);
        gathered.push(value);
      }
    }
  }
  const live = gathered.filter((value) => {
    const record = asRecord(value);
    return !record || Object.values(record).some((entry) => hasPresentValue(entry));
  });

  const candidateIds = candidates.map((candidate) => {
    const id = asRecord(candidate)?.id;
    return typeof id === "string" && id.length > 0 ? id : null;
  });
  // Any non-empty raw id makes a record keyed — `__proto__` included, so a lone
  // `__proto__`-id candidate cannot inherit a keyed record through the rule below.
  const carriesIds = candidateIds.some((id) => id !== null);

  let unmatched = false;
  for (const value of live) {
    const record = asRecord(value);
    if (record && carriesIds) {
      for (const key of Object.keys(record)) {
        const entry = record[key];
        if (!hasPresentValue(entry)) continue;
        // `__proto__` is excluded from matching in both directions: a candidate
        // id of `__proto__` never matches, and an own `__proto__` entry — which
        // JSON.parse creates as a genuine data property — never attributes. The
        // key still names no book, so it flags the remainder as unmatched.
        if (key === "__proto__") {
          unmatched = true;
          continue;
        }
        const target = candidateIds.indexOf(key);
        if (target < 0) {
          unmatched = true;
        } else {
          exportValues[target]?.push(entry);
        }
      }
      continue;
    }
    if (candidates.length === 1 && live.length === 1) {
      exportValues[0]?.push(value);
    } else {
      unmatched = true;
    }
  }
  return { bookValues, exportValues, unmatched };
}

export interface LegacyUnsupportedData {
  /** Plain-language sentences naming categories the importer never carries across. */
  notImported: string[];
  /** An old model identifier, reported for visibility and never adopted or called. */
  oldModelId: string | null;
}

/**
 * Read-only description of the data that has no equivalent in the studio. This
 * never writes to a library and never selects, opens or calls a model: it only
 * names what the import will leave behind.
 */
export function unsupportedLegacyData(raw: unknown): LegacyUnsupportedData {
  const payload = asRecord(raw);
  if (!payload) return { notImported: [], oldModelId: null };

  const notImported: string[] = (Object.keys(LEGACY_NOT_IMPORTED_LABELS) as LegacyNotImportedCategory[])
    .filter((category) => hasCategory(payload, category))
    .map((category) => LEGACY_NOT_IMPORTED_LABELS[category]);
  const oldModelId = findModelId(payload);
  if (oldModelId) {
    notImported.push(`The old model “${oldModelId}” was reported but not adopted; the book keeps your current default model.`);
  }
  return { notImported, oldModelId };
}

export interface LegacyImportReport {
  imported: number;
  books: Array<{ title: string; chapters: number; characters: number; memories: number; images: number }>;
  recognised: Array<{ title: string; bookId: string }>;
  warnings: string[];
  /** Unsupported categories present in the source, named in plain words. */
  notImported: string[];
  /** Old model identifier, reported only — never adopted or called. */
  oldModelId: string | null;
}
