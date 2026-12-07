import {
  DEFAULT_MANUSCRIPT_SETTINGS,
  manuscriptSettingsSchema,
  type Character,
  type ManuscriptSettings,
  type Memory,
  type StoryArc
} from "@ai-book-studio/core/schema";
import { DEFAULT_AGENT_SETTINGS, DEFAULT_CACHE_SETTINGS } from "@ai-book-studio/core/agent/settings";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  LEGACY_EXPORT_MAX_BYTES,
  LegacyImportError,
  legacyImageSchema,
  parseLegacyExport,
  unsupportedLegacyData,
  type LegacyBook,
  type LegacyImagePage,
  type LegacyImportReport,
  type LegacySkippedItem
} from "@ai-book-studio/core/legacy";
import { inspectImage } from "@ai-book-studio/core/images";
import {
  legacyConversationArchivePath,
  legacyManuscriptArchivePath,
  migrationsPath
} from "@ai-book-studio/core/library/paths";
import type { Library } from "./library/store";
import { writeFileAtomic } from "./library/atomic";
import { newId } from "./library/paths";

type LegacyRecord = Record<string, unknown>;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function joined(value: unknown): string {
  return typeof value === "string" ? value : list(value).join("\n");
}

function section(value: unknown): { overview: string; keyMoments: string; openQuestions: string } {
  if (typeof value === "string") {
    return { overview: value, keyMoments: "", openQuestions: "" };
  }
  const record = (value ?? {}) as LegacyRecord;
  return {
    overview: text(record.overview),
    keyMoments: joined(record.keyMoments),
    openQuestions: joined(record.openQuestions)
  };
}

function storyArc(value: unknown): StoryArc {
  const record = (value ?? {}) as LegacyRecord;
  return {
    beginning: section(record.beginning),
    middle: section(record.middle),
    end: section(record.end)
  };
}

function arcValue(value: unknown): "beginning" | "middle" | "end" | undefined {
  return value === "beginning" || value === "middle" || value === "end" ? value : undefined;
}

function charactersOf(book: { characters?: unknown }): Character[] {
  const entries = Array.isArray(book.characters) ? (book.characters as LegacyRecord[]) : [];
  return entries
    .filter((entry) => text(entry.name).trim().length > 0)
    .map((entry) => ({
      id: newId("char"),
      name: text(entry.name).trim(),
      role: text(entry.role),
      description: text(entry.description),
      motivations: joined(entry.motivations),
      notes: text(entry.notes)
    }));
}

function memoriesOf(book: { memories?: unknown }): Memory[] {
  const entries = Array.isArray(book.memories) ? (book.memories as LegacyRecord[]) : [];
  const now = new Date().toISOString();
  return entries
    .filter((entry) => text(entry.text).trim().length > 0)
    .map((entry) => ({
      id: newId("mem"),
      text: text(entry.text).trim(),
      importance: entry.importance === "low" || entry.importance === "high" ? entry.importance : "medium",
      createdAt: now,
      updatedAt: now
    }));
}

interface MigrationEntry {
  bookId: string;
  title: string;
  importedAt: string;
}

interface MigrationEntries {
  [fingerprint: string]: MigrationEntry;
}

/** A migration-record hit whose book still exists, else undefined. */
function recognisedEntry(
  entries: MigrationEntries,
  fingerprint: string,
  existingIds: Set<string>
): MigrationEntry | undefined {
  const entry = entries[fingerprint];
  return entry && existingIds.has(entry.bookId) ? entry : undefined;
}

function migrationFile(library: Library): string {
  return join(library.root, ...migrationsPath());
}

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalize(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function pageVersions(page: LegacyImagePage): string[] {
  return page.versions ?? (page.currentVersion ? [page.currentVersion] : []);
}

function fingerprintBook(
  book: LegacyBook,
  imageMap: Record<string, unknown>,
  exportConversation?: unknown
): string {
  // The referenced picture bytes are part of the fingerprint: the same pages pointing at
  // different bytes are a different book, while an unrelated book's new picture changes nothing.
  const referenced = new Set<string>();
  for (const page of book.imagePages ?? []) {
    for (const version of pageVersions(page)) referenced.add(version);
  }
  const images: Record<string, unknown> = {};
  for (const version of [...referenced].sort()) {
    if (version in imageMap) images[version] = imageMap[version];
  }
  // The archived export-level conversation is part of the fingerprint under the
  // exact canonical key "conversation". Absent is `undefined`, never `null`, so
  // canonicalize's undefined filter keeps every other book's input byte-identical.
  return createHash("sha256").update(canonicalize({ book, images, conversation: exportConversation })).digest("hex");
}

function pictureLabel(page: LegacyImagePage, version: string): string {
  const caption = (page.caption ?? "").trim();
  return caption === "" ? version : caption;
}

async function importLegacyImages(
  library: Library,
  bookId: string,
  legacy: LegacyBook,
  imageMap: Record<string, unknown>,
  warnings: string[]
): Promise<number> {
  let count = 0;
  for (const page of legacy.imagePages ?? []) {
    const versions = pageVersions(page);
    if (versions.length === 0) {
      warnings.push(
        `“${legacy.title}” kept a picture page with no picture in it, so nothing was imported for “${pictureLabel(page, "that page")}”.`
      );
      continue;
    }
    for (const version of versions) {
      const label = pictureLabel(page, version);
      const parsed = version in imageMap ? legacyImageSchema.safeParse(imageMap[version]) : null;
      if (!parsed?.success) {
        warnings.push(
          `“${legacy.title}” named the picture “${label}” but it was missing from the file, so it was not imported.`
        );
        continue;
      }
      const bytes = Buffer.from(typeof parsed.data.data === "string" ? parsed.data.data : "", "base64");
      const inspection = inspectImage(bytes);
      if (!inspection) {
        warnings.push(
          `“${legacy.title}” could not read the picture “${label}” as a picture, so it was not imported.`
        );
        continue;
      }
      if (parsed.data.mimeType && parsed.data.mimeType !== inspection.mimeType) {
        warnings.push(
          `“${legacy.title}” said the picture “${label}” was ${parsed.data.mimeType} but it decoded as ${inspection.mimeType}; the file's bytes were kept.`
        );
      }
      try {
        await library.addImage(bookId, {
          bytes,
          kind: page.cover ? "cover" : "other",
          prompt: parsed.data.prompt ?? page.caption ?? "",
          provider: "legacy-import",
          model: parsed.data.model ?? "legacy-export",
          costUsd: parsed.data.costUsd ?? null,
          source: "imported"
        });
        count += 1;
      } catch (error) {
        warnings.push(
          `“${legacy.title}” could not import the picture “${label}”: ${error instanceof Error ? error.message : "unknown error"}`
        );
      }
    }
  }
  return count;
}

async function readMigrationRecord(
  library: Library
): Promise<{ entries: MigrationEntries; unreadable: boolean }> {
  try {
    const parsed: unknown = JSON.parse(await readFile(migrationFile(library), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return { entries: {}, unreadable: true };
    const books = (parsed as { books?: unknown }).books;
    if (typeof books !== "object" || books === null) return { entries: {}, unreadable: true };
    const entries: MigrationEntries = {};
    for (const [fingerprint, entry] of Object.entries(books as Record<string, unknown>)) {
      if (typeof entry !== "object" || entry === null) continue;
      const { bookId, title, importedAt } = entry as Record<string, unknown>;
      if (typeof bookId === "string" && typeof title === "string" && typeof importedAt === "string") {
        entries[fingerprint] = { bookId, title, importedAt };
      }
    }
    return { entries, unreadable: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { entries: {}, unreadable: false };
    return { entries: {}, unreadable: true };
  }
}

async function writeMigrationRecord(library: Library, entries: MigrationEntries): Promise<void> {
  const path = migrationFile(library);
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, `${JSON.stringify({ version: 1, books: entries }, null, 2)}\n`);
}

const MANUSCRIPT_SETTING_FIELDS = [
  "bodyFont",
  "bodyFontSize",
  "firstLineIndent",
  "lineSpacing",
  "chapterTitleAlignment",
  "includeTableOfContents",
  "preserveLineBreaks"
] as const;

type ManuscriptSettingField = (typeof MANUSCRIPT_SETTING_FIELDS)[number];

/** Author words for each setting, matching the Format dialog labels where they fit a sentence. */
const MANUSCRIPT_SETTING_LABELS: Record<ManuscriptSettingField, string> = {
  bodyFont: "font",
  bodyFontSize: "font size",
  firstLineIndent: "first-line indent",
  lineSpacing: "line spacing",
  chapterTitleAlignment: "chapter title alignment",
  includeTableOfContents: "table of contents setting",
  preserveLineBreaks: "line break setting"
};

export interface ManuscriptSettingsMapping {
  settings: ManuscriptSettings;
  warnings: string[];
}

/**
 * Map old manuscript settings field by field against the studio's own schema (FR-009).
 * Each known field is validated on its own: absent stays the default silently, valid is
 * kept exactly, and unknown falls back to that field's default with a warning naming the
 * book and the field. Extra keys are reported, never adopted, and a value that is not an
 * object at all keeps every default with one warning. Warnings never repeat raw values.
 */
export function mapLegacyManuscriptSettings(value: unknown, bookTitle: string): ManuscriptSettingsMapping {
  if (value === undefined) {
    return { settings: { ...DEFAULT_MANUSCRIPT_SETTINGS }, warnings: [] };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {
      settings: { ...DEFAULT_MANUSCRIPT_SETTINGS },
      warnings: [
        `“${bookTitle}” had manuscript settings in a form the studio could not read, so the usual settings were used.`
      ]
    };
  }
  const record = value as Record<string, unknown>;
  const settings: ManuscriptSettings = { ...DEFAULT_MANUSCRIPT_SETTINGS };
  const warnings: string[] = [];
  for (const field of MANUSCRIPT_SETTING_FIELDS) {
    const candidate = record[field];
    if (candidate === undefined) continue;
    const parsed = manuscriptSettingsSchema.safeParse({ [field]: candidate });
    if (parsed.success) {
      (settings as Record<string, unknown>)[field] = parsed.data[field];
    } else {
      const label = MANUSCRIPT_SETTING_LABELS[field];
      warnings.push(`“${bookTitle}” had an unknown ${label}, so the usual ${label} was kept.`);
    }
  }
  const extras = Object.keys(record)
    .filter((key) => !(MANUSCRIPT_SETTING_FIELDS as readonly string[]).includes(key))
    .sort();
  if (extras.length > 0) {
    warnings.push(`“${bookTitle}” had extra manuscript settings (${extras.join(", ")}) that were not carried across.`);
  }
  return { settings, warnings };
}

/** Plain refusal for text that is not a readable backup, shared with the IPC handler. */
export const UNREADABLE_LEGACY_BACKUP_MESSAGE =
  "This file could not be read as a backup, so nothing was imported. It may be damaged or incomplete; export it again from the old app, then choose the new file.";

/** The codebase's size rule: MiB at or above one mebibyte, bytes below it. */
function sizeText(limit: number): string {
  return limit >= 1024 * 1024 ? `${Math.round(limit / (1024 * 1024))} MiB` : `${limit} bytes`;
}

/**
 * Plain refusal for a backup over the size limit, used by both the bounded
 * file read and the pre-parse check so the author reads one message.
 */
export function oversizedLegacyBackupMessage(maxBytes: number): string {
  return `This backup is larger than the ${sizeText(maxBytes)} import limit, so nothing was imported. Export a smaller backup from the old app (for example one book at a time), then choose the new file.`;
}

/**
 * The export as the old app wrote it. The import dialog hands over the file's text; a caller that
 * already holds the parsed export passes it as it is. Text that does not parse is refused in plain
 * words, never with the parser's own message.
 */
function exportFrom(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    throw new LegacyImportError(UNREADABLE_LEGACY_BACKUP_MESSAGE);
  }
}

export interface ImportLegacyBackupOptions {
  /**
   * Test seam for the size limit. Production callers use the default; tests
   * inject a small limit to exercise the boundary without allocating 256 MiB.
   */
  maxBytes?: number;
}

/** Provenance envelope for the read-only legacy conversation archive (docs/FORMAT.md). */
interface LegacyConversationArchive {
  schemaVersion: 1;
  kind: "legacy-conversation-archive";
  archivedAt: string;
  source: "Earlier studio backup";
  bookTitle: string;
  conversation: unknown;
}

/** Best-effort, like every baseline note: a failed note leaves a reviewable report, never a failed import. */
async function noteOwn(library: Library, files: { written?: string[] }): Promise<void> {
  try {
    await library.noteOwnFiles(files);
  } catch {
    // The next scan lists the archive, and the author can keep it.
  }
}

/** One skipped book or chapter in the author's own words (FR-031). */
function skipWarning(skip: LegacySkippedItem): string {
  if (skip.kind === "book") {
    return skip.title !== undefined
      ? `“${skip.title}” was damaged and was not imported.`
      : `Book ${skip.index + 1} was damaged and was not imported.`;
  }
  return skip.title !== undefined
    ? `“${skip.title}” in “${skip.bookTitle}” was damaged and was not imported.`
    : `A chapter in “${skip.bookTitle}” was damaged and was not imported.`;
}

export async function importLegacyBackup(
  library: Library,
  raw: unknown,
  options?: ImportLegacyBackupOptions
): Promise<LegacyImportReport> {
  const limit = options?.maxBytes ?? LEGACY_EXPORT_MAX_BYTES;
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new TypeError("Expected maxBytes to be a non-negative safe integer.");
  }
  if (typeof raw === "string" && Buffer.byteLength(raw, "utf8") > limit) {
    throw new LegacyImportError(oversizedLegacyBackupMessage(limit));
  }
  const exported = exportFrom(raw);
  const parsed = parseLegacyExport(exported);
  const unsupported = unsupportedLegacyData(exported);
  const books: LegacyImportReport["books"] = [];
  const recognised: LegacyImportReport["recognised"] = [];
  const warnings: string[] = [];
  for (const skip of parsed.skipped) {
    warnings.push(skipWarning(skip));
  }

  const record = await readMigrationRecord(library);
  if (record.unreadable) {
    warnings.push("The previous import record could not be read, so every book was imported again.");
  }
  const existingIds = new Set((await library.listBooks()).map((book) => book.id));
  let changed = false;
  const conversationByIndex = new Map(parsed.conversations.map((entry) => [entry.bookIndex, entry]));
  const displacedIndices = new Set(parsed.displacedBookIndices);

  for (const [parsedIndex, legacy] of parsed.books.entries()) {
    try {
      const archived = conversationByIndex.get(parsedIndex);
      const exportConversation = archived?.source === "export" ? archived.value : undefined;
      const fingerprint = fingerprintBook(legacy, parsed.imageMap ?? {}, exportConversation);
      // A book imported before the conversation fingerprint existed is recognised
      // by its old key: try the new with-conversation fingerprint first, then the
      // pre-T025 fingerprint computed exactly as before. Either hit recognises the
      // book and writes nothing — no duplicate, and no archive backfill.
      const prior =
        recognisedEntry(record.entries, fingerprint, existingIds) ??
        (archived?.source === "export"
          ? recognisedEntry(record.entries, fingerprintBook(legacy, parsed.imageMap ?? {}), existingIds)
          : undefined);
      if (prior) {
        recognised.push({ title: legacy.title, bookId: prior.bookId });
        continue;
      }
      const created = await library.createBook({
        title: legacy.title,
        description: legacy.description,
        outline: legacy.outline
      });
      const characters = charactersOf(legacy);
      const memories = memoriesOf(legacy);
      const mappedSettings = mapLegacyManuscriptSettings(legacy.manuscriptSettings, legacy.title);
      warnings.push(...mappedSettings.warnings);

      await library.updateBook(created.id, {
        title: legacy.title,
        description: legacy.description,
        genres: legacy.genres,
        influences: legacy.influences,
        isErotica: legacy.isErotica,
        chapterRange: legacy.chapterRange,
        outline: legacy.outline,
        storyArc: storyArc(legacy.storyArc),
        characters,
        memories,
        stage: legacy.stage === "drafting" ? "drafting" : "onboarding",
        settings: {
          manuscript: mappedSettings.settings,
          agent: DEFAULT_AGENT_SETTINGS,
          cache: DEFAULT_CACHE_SETTINGS
        },
        frontMatter: legacy.frontMatter
      });

      let chapterCount = 0;
      for (const [index, scene] of (legacy.scenes ?? []).entries()) {
        const chapter = await library.createChapter(created.id, {
          title: text(scene.title).trim() || `Chapter ${index + 1}`,
          content: text(scene.draftContent)
        });
        const meta: Record<string, unknown> = {};
        const arc = arcValue(scene.arc);
        if (arc) meta.arc = arc;
        if (text(scene.purpose)) meta.purpose = text(scene.purpose);
        if (text(scene.synopsis)) meta.synopsis = text(scene.synopsis);
        if (text(scene.notes)) meta.notes = text(scene.notes);
        if (scene.isPrologue) meta.isPrologue = true;
        if (typeof scene.color === "string") meta.color = scene.color;
        if (Object.keys(meta).length > 0) {
          await library.updateChapterMeta(created.id, chapter.id, meta, {
            baseVersion: chapter.version,
            baseHash: chapter.hash
          });
        }
        chapterCount += 1;
      }

      const manuscript = text(legacy.manuscript).trim();
      if (chapterCount === 0 && manuscript) {
        await library.createChapter(created.id, { title: "Manuscript", content: manuscript });
        chapterCount = 1;
      } else if (chapterCount > 0 && manuscript) {
        // The earlier text is prose, so the archive keeps it verbatim — the
        // exact backup string, untrimmed — beside the service in the fresh book
        // folder, then noted as this device's own write so a baselined library
        // stays drift-clean. A local failure falls back to the extra chapter so
        // the prose still lands inside the library; it never fails the book.
        try {
          const archiveSegments = legacyManuscriptArchivePath(created.id);
          const archiveFsPath = join(library.root, ...archiveSegments);
          await mkdir(dirname(archiveFsPath), { recursive: true });
          await writeFileAtomic(archiveFsPath, text(legacy.manuscript));
          await noteOwn(library, { written: [archiveSegments.join("/")] });
          warnings.push(
            `“${legacy.title}” kept its earlier whole-book manuscript as a read-only archive in the book folder.`
          );
        } catch (error) {
          await library.createChapter(created.id, { title: "Earlier manuscript", content: manuscript });
          chapterCount += 1;
          warnings.push(
            `“${legacy.title}” kept an earlier whole-book manuscript as an extra chapter because its archive could not be written: ${error instanceof Error ? error.message : "unknown error"}`
          );
        }
      }

      if (chapterCount === 0) {
        warnings.push(`“${legacy.title}” had no chapters or manuscript, so it was imported empty.`);
      }

      const imageCount = await importLegacyImages(
        library,
        created.id,
        legacy,
        parsed.imageMap ?? {},
        warnings
      );

      if (archived) {
        // The archive is written beside the service into the fresh book folder —
        // no-clobber rests on createBook minting a new id — then noted as this
        // device's own write so a baselined library stays drift-clean. A local
        // failure keeps the imported book and warns; it never fails the book.
        try {
          const archiveSegments = legacyConversationArchivePath(created.id);
          const archiveFsPath = join(library.root, ...archiveSegments);
          await mkdir(dirname(archiveFsPath), { recursive: true });
          const envelope: LegacyConversationArchive = {
            schemaVersion: 1,
            kind: "legacy-conversation-archive",
            archivedAt: new Date().toISOString(),
            source: "Earlier studio backup",
            bookTitle: legacy.title,
            conversation: archived.value
          };
          await writeFileAtomic(archiveFsPath, `${JSON.stringify(envelope, null, 2)}\n`);
          await noteOwn(library, { written: [archiveSegments.join("/")] });
          warnings.push(
            `“${legacy.title}” kept its old conversation as a read-only archive in the book folder. It was not added to agent history.`
          );
          if (displacedIndices.has(parsedIndex)) {
            warnings.push(
              `A second conversation for “${legacy.title}” in the backup was not archived separately; the first one found was kept as the archive.`
            );
          }
        } catch (error) {
          warnings.push(
            `“${legacy.title}” could not keep its old conversation archive: ${error instanceof Error ? error.message : "unknown error"}`
          );
        }
      }

      books.push({
        title: legacy.title,
        chapters: chapterCount,
        characters: characters.length,
        memories: memories.length,
        images: imageCount
      });
      record.entries[fingerprint] = {
        bookId: created.id,
        title: legacy.title,
        importedAt: new Date().toISOString()
      };
      existingIds.add(created.id);
      changed = true;
    } catch (error) {
      warnings.push(
        `“${legacy.title}” could not be imported: ${error instanceof Error ? error.message : "unknown error"}`
      );
    }
  }

  if (changed) {
    await writeMigrationRecord(library, record.entries);
  }
  return {
    imported: books.length,
    books,
    recognised,
    warnings,
    notImported: parsed.unmatchedConversation
      ? [
          ...unsupported.notImported,
          "A conversation in the backup could not be matched to a book, so it was not carried across."
        ]
      : unsupported.notImported,
    oldModelId: unsupported.oldModelId
  };
}
