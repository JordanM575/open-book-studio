import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChapterFile } from "@ai-book-studio/core/markdown";
import { LEGACY_EXPORT_MAX_BYTES, LegacyImportError, unsupportedLegacyData } from "@ai-book-studio/core/legacy";
import type { DriftReport } from "@ai-book-studio/core/sync/types";
import { parse as parseYaml } from "yaml";
import { Library } from "../src/main/library/store";
import {
  importLegacyBackup,
  mapLegacyManuscriptSettings,
  oversizedLegacyBackupMessage
} from "../src/main/legacy-import";
import { treeFingerprint } from "./support/tree-fingerprint";

const cleanups: string[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(): Promise<Library> {
  const root = await mkdtemp(join(tmpdir(), "abs-legacy-"));
  cleanups.push(root);
  return Library.open(root);
}

function backup(overrides: Record<string, unknown> = {}) {
  return {
    app: "moms-ai-book-studio",
    version: 1,
    exportedAt: "2026-01-02T03:04:05.000Z",
    books: [
      {
        title: "The Salt Road",
        description: "A crossing at low tide.",
        genres: ["Fantasy", "Adventure"],
        influences: ["Ursula K. Le Guin"],
        outline: "Mara crosses the salt road.",
        stage: "drafting",
        manuscriptSettings: { bodyFont: "Georgia", bodyFontSize: 11 },
        characters: [
          {
            name: "Mara",
            role: "Keeper",
            description: "Keeps the light.",
            motivations: ["home", "the sea"],
            notes: "Steady."
          }
        ],
        memories: [{ text: "The sea is grey.", importance: "high" }],
        scenes: [
          {
            title: "The Door",
            draftContent: "The hall was cold.",
            arc: "beginning",
            purpose: "Open the story",
            synopsis: "Mara arrives.",
            notes: "Quiet.",
            isPrologue: true
          },
          { title: "The Gate", draftContent: "Morning came slowly." }
        ],
        ...overrides
      }
    ]
  };
}

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function pictureBackup() {
  return {
    app: "moms-ai-book-studio",
    version: 1,
    books: [
      {
        title: "Harbour Light",
        manuscript: "A new shore.",
        imagePages: [
          { caption: "The lighthouse", currentVersion: "v1", cover: true },
          { caption: "The boats", versions: ["v2"] }
        ]
      }
    ],
    imageMap: {
      v1: {
        mimeType: "image/png",
        data: TINY_PNG_BASE64,
        prompt: "A lighthouse.",
        model: "old-model",
        costUsd: 0.02
      },
      // Declared as JPEG but carrying PNG bytes: the file's bytes win and the report says so.
      v2: { mimeType: "image/jpeg", data: TINY_PNG_BASE64 }
    }
  };
}

/** Reads one imported chapter file back from disk as exact bytes. */
async function chapterFileBytes(library: Library, bookId: string, fileName: string): Promise<string> {
  return readFile(join(library.root, "books", bookId, "chapters", fileName), "utf8");
}

/**
 * The exact body bytes of a chapter file: everything after the front-matter
 * closing fence and its blank line. Throws when the envelope is ambiguous.
 */
function chapterBodyBytes(raw: string): string {
  const separator = "\n---\n\n";
  const first = raw.indexOf(separator);
  if (first < 0 || raw.lastIndexOf(separator) !== first) {
    throw new Error("chapter file has no single front-matter closing fence");
  }
  return raw.slice(first + separator.length);
}

/**
 * A minimal valid backup serialized to exactly totalBytes UTF-8 bytes, by
 * padding one description field. The pad character must encode to one byte
 * per character for the arithmetic to hold; multibyte cases build their own
 * padding and assert both lengths explicitly.
 */
function sizedBackupString(totalBytes: number, padChar = "a"): string {
  const prefix = '{"app":"moms-ai-book-studio","version":1,"books":[{"title":"Sized Book","description":"';
  const suffix = '","manuscript":"A new shore."}]}';
  const padLength = totalBytes - prefix.length - suffix.length;
  if (padLength < 0) throw new Error("sized backup is smaller than its envelope");
  return `${prefix}${padChar.repeat(padLength)}${suffix}`;
}

/** Every file under a root as [relative path, bytes], for unchanged-inventory assertions. */
async function inventory(root: string): Promise<Array<[string, string]>> {
  const entries: Array<[string, string]> = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of (await readdir(dir)).sort()) {
      const full = join(dir, entry);
      if ((await stat(full)).isDirectory()) await walk(full);
      else entries.push([full.slice(root.length + 1), await readFile(full, "utf8")]);
    }
  }
  await walk(root);
  return entries;
}

/**
 * The migration-record key for the conversation-free backup below, captured at
 * the implementation base (7a60f6c7) and corroborated against the canonical
 * string by hand: a conversation-free book's fingerprint must never move.
 */
const CONVERSATION_FREE_MIGRATION_KEY = "1f0fed6d82666a56da87f8dd96b3e2278603e0bcfb0e6751df87c28460875b2a";

function conversationFreeBackup(): Record<string, unknown> {
  return {
    app: "moms-ai-book-studio",
    version: 1,
    books: [{ title: "The Salt Road", manuscript: "Mara crosses the salt road." }]
  };
}

/** The migration-record fingerprints for a library, in record order. */
async function migrationKeys(library: Library): Promise<string[]> {
  const raw = await readFile(join(library.root, ".studio", "migrations.json"), "utf8");
  return Object.keys((JSON.parse(raw) as { books: Record<string, unknown> }).books);
}

/** Every entry the drift review would list, as kind and path. */
function listed(report: DriftReport): Array<[string, string]> {
  return report.entries.map((entry) => [entry.kind, entry.path]);
}

/** The parsed conversation archive for a book, failing when the file is absent. */
async function readArchive(library: Library, bookId: string): Promise<Record<string, unknown>> {
  const raw = await readFile(join(library.root, "books", bookId, "legacy", "conversation.json"), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

/**
 * An earlier whole-book manuscript with leading/trailing whitespace and CRLF,
 * so a byte-identical archive read-back proves the write was verbatim.
 */
const EARLIER_MANUSCRIPT = "  An older draft of the crossing.\r\nMara waited by the gate.  \r\n";

/** The exact bytes of the manuscript archive for a book, failing when the file is absent. */
async function readManuscriptArchive(library: Library, bookId: string): Promise<string> {
  return readFile(join(library.root, "books", bookId, "legacy", "earlier-manuscript.md"), "utf8");
}

/** The thread names for a book, tolerating the folder never having been created. */
async function threadNames(library: Library, bookId: string): Promise<string[]> {
  try {
    return await readdir(join(library.root, "books", bookId, "threads"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw error;
  }
}

describe("legacy import", () => {
  test("imports a book with its chapters, cast and memories", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(library, backup());

    expect(report.imported).toBe(1);
    expect(report.books[0]?.chapters).toBe(2);
    expect(report.books[0]?.characters).toBe(1);
    expect(report.books[0]?.memories).toBe(1);
    expect(report.warnings).toEqual([]);

    const summaries = await library.listBooks();
    const summary = summaries[0];
    expect(summary?.title).toBe("The Salt Road");

    const detail = await library.readBook(summary!.id);
    expect(detail.book.genres).toEqual(["Fantasy", "Adventure"]);
    expect(detail.book.influences).toEqual(["Ursula K. Le Guin"]);
    expect(detail.book.settings.manuscript.bodyFont).toBe("Georgia");
    expect(detail.book.settings.manuscript.bodyFontSize).toBe(11);
    expect(detail.book.characters[0]?.motivations).toBe("home\nthe sea");
    expect(detail.book.memories[0]?.text).toBe("The sea is grey.");

    const first = detail.chapters[0];
    expect(first?.title).toBe("The Door");
    expect(first?.content.trim()).toBe("The hall was cold.");
    expect(first?.isPrologue).toBe(true);
    expect(first?.arc).toBe("beginning");
    expect(first?.synopsis).toBe("Mara arrives.");
    expect(detail.chapters[1]?.title).toBe("The Gate");
  });

  test("maps all seven manuscript settings exactly with no warnings", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        manuscriptSettings: {
          bodyFont: "Garamond",
          bodyFontSize: 14,
          firstLineIndent: 0.5,
          lineSpacing: "1.5",
          chapterTitleAlignment: "Left",
          includeTableOfContents: true,
          preserveLineBreaks: false
        }
      })
    );

    expect(report.imported).toBe(1);
    expect(report.warnings).toEqual([]);
    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    const manuscript = detail.book.settings.manuscript;
    expect(manuscript.bodyFont).toBe("Garamond");
    expect(manuscript.bodyFontSize).toBe(14);
    expect(manuscript.firstLineIndent).toBe(0.5);
    expect(manuscript.lineSpacing).toBe("1.5");
    expect(manuscript.chapterTitleAlignment).toBe("Left");
    expect(manuscript.includeTableOfContents).toBe(true);
    expect(manuscript.preserveLineBreaks).toBe(false);
  });

  test("keeps each valid manuscript setting and reports only the unknown one", async () => {
    // Every invalid value below passes the legacy loose schema (same type, unknown
    // to the studio) so it reaches the per-field mapper. The two on/off settings have
    // no same-type unknown value, and a wrong-typed value is refused by the legacy
    // pre-parse before mapping; those branches are pinned under the mapper instead.
    const valid = {
      bodyFont: "Garamond",
      bodyFontSize: 14,
      firstLineIndent: 0.5,
      lineSpacing: "1.5",
      chapterTitleAlignment: "Left",
      includeTableOfContents: true,
      preserveLineBreaks: false
    };
    const cases: Array<{ field: string; invalid: unknown; fallback: unknown; warning: string }> = [
      {
        field: "bodyFont",
        invalid: "Comic Sans",
        fallback: "Times New Roman",
        warning: "“The Salt Road” had an unknown font, so the usual font was kept."
      },
      {
        field: "bodyFontSize",
        invalid: 9,
        fallback: 12,
        warning: "“The Salt Road” had an unknown font size, so the usual font size was kept."
      },
      {
        field: "firstLineIndent",
        invalid: 0.4,
        fallback: 0.2,
        warning: "“The Salt Road” had an unknown first-line indent, so the usual first-line indent was kept."
      },
      {
        field: "lineSpacing",
        invalid: "Triple",
        fallback: "Double",
        warning: "“The Salt Road” had an unknown line spacing, so the usual line spacing was kept."
      },
      {
        field: "chapterTitleAlignment",
        invalid: "Right",
        fallback: "Center",
        warning:
          "“The Salt Road” had an unknown chapter title alignment, so the usual chapter title alignment was kept."
      }
    ];
    for (const entry of cases) {
      const library = await fixture();
      const report = await importLegacyBackup(
        library,
        backup({ manuscriptSettings: { ...valid, [entry.field]: entry.invalid } })
      );
      expect(report.imported).toBe(1);
      expect(report.warnings).toEqual([entry.warning]);
      const summary = (await library.listBooks())[0];
      const detail = await library.readBook(summary!.id);
      const manuscript = detail.book.settings.manuscript;
      for (const [field, value] of Object.entries(valid)) {
        const stored = manuscript[field as keyof typeof manuscript];
        expect(stored).toBe(field === entry.field ? entry.fallback : value);
      }
    }
  });

  test("reports extra manuscript settings without adopting them", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        manuscriptSettings: {
          bodyFont: "Garamond",
          bodyFontSize: 14,
          firstLineIndent: 0.5,
          lineSpacing: "1.5",
          chapterTitleAlignment: "Left",
          includeTableOfContents: true,
          preserveLineBreaks: false,
          letterSpacing: 2,
          marginNotes: "wide"
        }
      })
    );

    expect(report.imported).toBe(1);
    expect(report.warnings).toEqual([
      "“The Salt Road” had extra manuscript settings (letterSpacing, marginNotes) that were not carried across."
    ]);
    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    const manuscript = detail.book.settings.manuscript;
    expect(manuscript.bodyFont).toBe("Garamond");
    expect(manuscript.bodyFontSize).toBe(14);
    expect(manuscript.firstLineIndent).toBe(0.5);
    expect(manuscript.lineSpacing).toBe("1.5");
    expect(manuscript.chapterTitleAlignment).toBe("Left");
    expect(manuscript.includeTableOfContents).toBe(true);
    expect(manuscript.preserveLineBreaks).toBe(false);
    expect("letterSpacing" in manuscript).toBe(false);
    expect("marginNotes" in manuscript).toBe(false);
  });

  describe("manuscript settings mapping", () => {
    test("keeps every default with one warning for settings that are not an object", () => {
      // A non-object never reaches the mapper through an import: the legacy
      // pre-parse refuses the whole backup first. The mapper still answers the
      // defensive branch, pinned here with hand-written literals.
      for (const value of ["Garamond", ["Garamond"], 12]) {
        const mapped = mapLegacyManuscriptSettings(value, "The Salt Road");
        expect(mapped.settings).toEqual({
          bodyFont: "Times New Roman",
          bodyFontSize: 12,
          firstLineIndent: 0.2,
          lineSpacing: "Double",
          chapterTitleAlignment: "Center",
          includeTableOfContents: false,
          preserveLineBreaks: true
        });
        expect(mapped.warnings).toEqual([
          "“The Salt Road” had manuscript settings in a form the studio could not read, so the usual settings were used."
        ]);
      }
    });

    test("defaults a wrong-typed setting and reports it by name", () => {
      // Wrong-typed values are likewise refused by the legacy pre-parse before
      // mapping; this pins the mapper's branch, including the two on/off
      // settings, which have no same-type unknown value.
      const mapped = mapLegacyManuscriptSettings(
        { bodyFont: "Garamond", includeTableOfContents: "yes", preserveLineBreaks: 1 },
        "The Salt Road"
      );
      expect(mapped.settings.bodyFont).toBe("Garamond");
      expect(mapped.settings.includeTableOfContents).toBe(false);
      expect(mapped.settings.preserveLineBreaks).toBe(true);
      expect(mapped.warnings).toEqual([
        "“The Salt Road” had an unknown table of contents setting, so the usual table of contents setting was kept.",
        "“The Salt Road” had an unknown line break setting, so the usual line break setting was kept."
      ]);
    });

    test("keeps every default silently when settings are absent", () => {
      const mapped = mapLegacyManuscriptSettings(undefined, "The Salt Road");
      expect(mapped.warnings).toEqual([]);
      expect(mapped.settings).toEqual({
        bodyFont: "Times New Roman",
        bodyFontSize: 12,
        firstLineIndent: 0.2,
        lineSpacing: "Double",
        chapterTitleAlignment: "Center",
        includeTableOfContents: false,
        preserveLineBreaks: true
      });
    });
  });

  test("keeps a manuscript-only backup as one chapter", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(library, {
      app: "moms-ai-book-studio",
      version: 1,
      books: [{ title: "Notes", manuscript: "One long draft." }]
    });

    expect(report.books[0]?.chapters).toBe(1);
    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    expect(detail.chapters[0]?.title).toBe("Manuscript");
    expect(detail.chapters[0]?.content.trim()).toBe("One long draft.");
  });

  test("archives an earlier manuscript in the book folder when scenes exist", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(library, backup({ manuscript: EARLIER_MANUSCRIPT }));

    expect(report.books[0]?.chapters).toBe(2);
    expect(report.warnings).toEqual([
      "“The Salt Road” kept its earlier whole-book manuscript as a read-only archive in the book folder."
    ]);
    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    expect(detail.chapters.map((chapter) => chapter.title)).toEqual(["The Door", "The Gate"]);
    expect(await readManuscriptArchive(library, summary!.id)).toBe(EARLIER_MANUSCRIPT);
  });

  test("accepts a bare library state and rejects another app", async () => {
    const library = await fixture();
    const state = { app: "moms-ai-book-studio", version: 1, books: [{ title: "Bare", manuscript: "Text." }] };
    const report = await importLegacyBackup(library, state);
    expect(report.imported).toBe(1);

    await expect(
      importLegacyBackup(library, { app: "another-app", version: 1, books: [] })
    ).rejects.toThrow(/another app/i);
  });

  test("refuses an unmarked file before writing anything to the library", async () => {
    const library = await fixture();
    await expect(importLegacyBackup(library, { books: [{ title: "Unmarked", manuscript: "Text." }] })).rejects.toThrow(
      /no recognised old-app marker/i
    );
    expect(await library.listBooks()).toEqual([]);
  });

  test("refuses a backup with no schema version before writing anything", async () => {
    const library = await fixture();
    await expect(importLegacyBackup(library, { app: "moms-ai-book-studio", books: [] })).rejects.toThrow(
      /no recognised schema version/i
    );
    expect(await library.listBooks()).toEqual([]);
  });

  test("a second run over the same export creates nothing and names what it recognised", async () => {
    const library = await fixture();
    const first = await importLegacyBackup(library, backup());
    expect(first.imported).toBe(1);

    const booksBefore = await library.listBooks();
    const chaptersBefore = (await library.readBook(booksBefore[0]!.id)).chapters.length;

    const second = await importLegacyBackup(library, backup());
    expect(second.imported).toBe(0);
    expect(second.warnings).toEqual([]);
    expect(second.recognised.map((entry) => entry.title)).toEqual(["The Salt Road"]);

    const booksAfter = await library.listBooks();
    expect(booksAfter.map((book) => book.id)).toEqual(booksBefore.map((book) => book.id));
    expect((await library.readBook(booksAfter[0]!.id)).chapters.length).toBe(chaptersBefore);
  });

  test("keeps interleaved duplicate scene ids in source order and recognises an exact repeat", async () => {
    const library = await fixture();
    const title = "Synthetic river survey";
    const rawBackup = JSON.stringify({
      app: "moms-ai-book-studio",
      version: 1,
      kind: "library",
      exportedAt: "2026-03-29T00:00:00.000Z",
      books: [
        {
          id: "earlier-book-test",
          title,
          scenes: [
            { id: "z-old", title: "Zenith", draftContent: "The first lantern glowed." },
            { id: "a-old", title: "Aster", draftContent: "A skiff passed the headland." },
            { id: "z-old", title: "Morrow", draftContent: "The tide fell before dawn." }
          ]
        }
      ]
    });

    const first = await importLegacyBackup(library, rawBackup);
    expect(first.imported).toBe(1);
    expect(first.books).toHaveLength(1);
    expect(first.books[0]?.chapters).toBe(3);
    expect(first.recognised).toEqual([]);
    const summaries = await library.listBooks();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.title).toBe(title);
    const bookId = summaries[0]!.id;

    const chaptersDir = join(library.root, "books", bookId, "chapters");
    const entries = await readdir(chaptersDir, { withFileTypes: true });
    expect(entries).toHaveLength(3);
    const stored = [];
    for (const entry of entries) {
      expect(entry.isFile()).toBe(true);
      expect(entry.name).toMatch(/\.md$/);
      const raw = await chapterFileBytes(library, bookId, entry.name);
      const openingFence = "---\n";
      expect(raw.startsWith(openingFence)).toBe(true);
      const body = chapterBodyBytes(raw);
      const yaml = raw.slice(openingFence.length, raw.indexOf("\n---\n\n") + 1);
      const { id, order, title } = parseYaml(yaml) as { id: string; order: number; title: string };
      expect(id).toMatch(/^ch_[a-f0-9]{16}$/);
      stored.push({ id, order, title, body });
    }
    stored.sort((a, b) => a.order - b.order);
    expect(stored.map(({ order, title, body }) => ({ order, title, body }))).toEqual([
      { order: 1, title: "Zenith", body: "The first lantern glowed.\n" },
      { order: 2, title: "Aster", body: "A skiff passed the headland.\n" },
      { order: 3, title: "Morrow", body: "The tide fell before dawn.\n" }
    ]);
    const storedIds = stored.map(({ id }) => id);
    expect(new Set(storedIds).size).toBe(3);
    expect(storedIds).not.toContain("z-old");
    expect(storedIds).not.toContain("a-old");
    const detail = await library.readBook(bookId);
    expect(detail.chapters.map(({ id }) => id)).toEqual(storedIds);

    const before = await treeFingerprint(library.root);
    const second = await importLegacyBackup(library, rawBackup);
    expect(second.imported).toBe(0);
    expect(second.books).toEqual([]);
    expect(second.recognised).toEqual([{ bookId, title }]);
    expect(await treeFingerprint(library.root)).toEqual(before);
  });

  test("an export with an added book imports only the new one", async () => {
    const library = await fixture();
    const firstExport = backup();
    await importLegacyBackup(library, firstExport);

    const secondExport = {
      ...firstExport,
      books: [...firstExport.books, { title: "Harbour Light", manuscript: "A new shore." }]
    };
    const second = await importLegacyBackup(library, secondExport);
    expect(second.imported).toBe(1);
    expect(second.recognised.map((entry) => entry.title)).toEqual(["The Salt Road"]);

    const titles = (await library.listBooks()).map((book) => book.title).sort();
    expect(titles).toEqual(["Harbour Light", "The Salt Road"]);
  });

  test("an unreadable import record warns and imports everything again", async () => {
    const library = await fixture();
    await importLegacyBackup(library, backup());

    const { mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    await mkdir(join(library.root, ".studio"), { recursive: true });
    await writeFile(join(library.root, ".studio", "migrations.json"), "not json");

    const report = await importLegacyBackup(library, backup());
    expect(report.imported).toBe(1);
    expect(report.recognised).toEqual([]);
    expect(report.warnings.join(" ")).toContain("import record could not be read");
  });

  test("imports pictures byte-identical with their data and counts them", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(library, pictureBackup());

    expect(report.imported).toBe(1);
    expect(report.books[0]?.images).toBe(2);
    expect(report.warnings.join(" ")).toContain("was image/jpeg but it decoded as image/png");

    const summary = (await library.listBooks())[0];
    const listed = await library.listImages(summary!.id);
    expect(listed.manifest.images.length).toBe(2);
    const expected = Buffer.from(TINY_PNG_BASE64, "base64");
    for (const record of listed.manifest.images) {
      expect(record.source).toBe("imported");
      expect(record.mimeType).toBe("image/png");
      expect(record.width).toBe(1);
      expect(record.height).toBe(1);
      expect(record.bytes).toBe(expected.byteLength);
      const stored = await library.readImage(summary!.id, record.id);
      expect(Buffer.from(stored!.bytes).equals(expected)).toBe(true);
    }

    const cover = listed.manifest.images.find((image) => image.kind === "cover");
    expect(cover?.prompt).toBe("A lighthouse.");
    expect(cover?.model).toBe("old-model");
    expect(cover?.costUsd).toBe(0.02);
    expect(cover?.provider).toBe("legacy-import");
  });

  test("missing and unreadable pictures warn and keep the book", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(library, {
      app: "moms-ai-book-studio",
      version: 1,
      books: [
        {
          title: "Harbour Light",
          manuscript: "A new shore.",
          imagePages: [
            { caption: "Lost", currentVersion: "gone" },
            { caption: "Broken", currentVersion: "bad" }
          ]
        }
      ],
      imageMap: { bad: { mimeType: "image/png", data: "not-a-picture" } }
    });

    expect(report.imported).toBe(1);
    expect(report.books[0]?.images).toBe(0);
    const text = report.warnings.join(" ");
    expect(text).toContain("named the picture “Lost” but it was missing from the file");
    expect(text).toContain("could not read the picture “Broken”");
    const summary = (await library.listBooks())[0];
    expect((await library.readBook(summary!.id)).chapters.length).toBe(1);
  });

  test("a second run over pictures recognises the book and adds nothing", async () => {
    const library = await fixture();
    const payload = pictureBackup();
    const first = await importLegacyBackup(library, payload);
    expect(first.books[0]?.images).toBe(2);

    const second = await importLegacyBackup(library, payload);
    expect(second.imported).toBe(0);
    expect(second.recognised.map((entry) => entry.title)).toEqual(["Harbour Light"]);

    const summary = (await library.listBooks())[0];
    expect((await library.listImages(summary!.id)).manifest.images.length).toBe(2);
  });

  test("carries outline, story arc, front matter and scene notes across", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        storyArc: {
          beginning: {
            overview: "Mara leaves.",
            keyMoments: ["The tide turns", "The bell"],
            openQuestions: "Who follows?"
          },
          middle: "The crossing.",
          end: { overview: "Arrival." }
        },
        frontMatter: {
          subtitle: "A tidewater tale",
          dedication: "For those who wait."
        }
      })
    );

    expect(report.imported).toBe(1);
    expect(report.warnings).toEqual([]);
    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);

    expect(detail.book.outline).toBe("Mara crosses the salt road.");
    expect(detail.book.storyArc.beginning.overview).toBe("Mara leaves.");
    expect(detail.book.storyArc.beginning.keyMoments).toBe("The tide turns\nThe bell");
    expect(detail.book.storyArc.beginning.openQuestions).toBe("Who follows?");
    expect(detail.book.storyArc.middle.overview).toBe("The crossing.");
    expect(detail.book.storyArc.end.overview).toBe("Arrival.");
    expect(detail.book.frontMatter).toMatchObject({
      subtitle: "A tidewater tale",
      dedication: "For those who wait."
    });

    const first = detail.chapters[0];
    expect(first?.purpose).toBe("Open the story");
    expect(first?.notes).toBe("Quiet.");
  });

  test("names unsupported old data and never adopts the old model", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(library, {
      ...backup({
        modelId: "retired-provider/old-model",
        checkpoints: [{ id: "c1" }],
        undoHistory: [{ id: "u1" }],
        tourProgress: { step: 2 },
        storageRelief: true,
        providerKeys: ["secret-looking-value"]
      })
    });

    expect(report.imported).toBe(1);
    expect(report.notImported.join("\n")).toContain("Browser checkpoints were not carried across.");
    expect(report.notImported.join("\n")).toContain("Undo history was not carried across.");
    expect(report.notImported.join("\n")).toContain("Tour progress was not carried across.");
    expect(report.notImported.join("\n")).toContain("Storage relief markers were not carried across.");
    expect(report.notImported.join("\n")).toContain("Provider keys were not carried across.");
    expect(report.oldModelId).toBe("retired-provider/old-model");
    expect(report.notImported.join("\n")).toContain("reported but not adopted");

    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    expect(detail.book.defaultModelId).toBeNull();
    expect(detail.book.defaultProvider).toBeNull();
    expect(detail.book.defaultConnectionId).toBeNull();
    expect(JSON.stringify(detail.book)).not.toContain("retired-provider/old-model");
    expect(JSON.stringify(detail.book)).not.toContain("secret-looking-value");
  });

  test("keeps a plain clean report when no unsupported data is present", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(library, backup());
    expect(report.notImported).toEqual([]);
    expect(report.oldModelId).toBeNull();
  });

  test("keeps verse blank lines inside the chapter and trims only the edges byte-exact", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        title: "Verse Book",
        scenes: [
          {
            title: "Verse",
            draftContent:
              "\n\nFirst light on the shingle,\nthe gulls still asleep.\n\nSecond stanza wakes late,\nwith the turning tide.\n\n\n"
          }
        ]
      })
    );

    expect(report.imported).toBe(1);
    expect(report.books[0]?.chapters).toBe(1);
    // The documented rule, stated by hand: interior blank runs survive, leading and
    // trailing blank runs are trimmed, one trailing newline remains. This literal is
    // written out, never generated by calling the importer's own normalizer.
    const expected = "First light on the shingle,\nthe gulls still asleep.\n\nSecond stanza wakes late,\nwith the turning tide.\n";

    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    const chapter = detail.chapters[0];
    expect(chapter?.title).toBe("Verse");
    expect(chapter?.content).toBe(expected);

    const raw = await chapterFileBytes(library, summary!.id, chapter!.path);
    expect(chapterBodyBytes(raw)).toBe(expected);
  });

  test("keeps leading spaces on interior lines byte-exact", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        title: "Spacing Book",
        scenes: [
          {
            title: "Indented Lines",
            draftContent:
              "Mara waited by the gate.\n    Four spaces hold the line.\n  Two spaces answer.\nThe bell rang."
          }
        ]
      })
    );

    expect(report.imported).toBe(1);
    expect(report.books[0]?.chapters).toBe(1);
    // Hand-written expectation: significant leading spaces survive on interior
    // lines, with the single documented trailing newline.
    const expected = "Mara waited by the gate.\n    Four spaces hold the line.\n  Two spaces answer.\nThe bell rang.\n";

    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    const chapter = detail.chapters[0];
    expect(chapter?.content).toBe(expected);

    const raw = await chapterFileBytes(library, summary!.id, chapter!.path);
    expect(chapterBodyBytes(raw)).toBe(expected);
  });

  test("normalises CRLF and CR to LF with every other byte exact", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        title: "Endings Book",
        scenes: [
          {
            title: "Mixed Endings",
            draftContent: "Line one ends here.\r\nLine two ends here.\rLine three ends here.\r\n"
          }
        ]
      })
    );

    expect(report.imported).toBe(1);
    expect(report.books[0]?.chapters).toBe(1);
    // Hand-written expectation: every CRLF and lone CR becomes one LF and
    // nothing else changes, with the single documented trailing newline.
    const expected = "Line one ends here.\nLine two ends here.\nLine three ends here.\n";

    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    const chapter = detail.chapters[0];
    expect(chapter?.content).toBe(expected);

    const raw = await chapterFileBytes(library, summary!.id, chapter!.path);
    expect(chapterBodyBytes(raw)).toBe(expected);
  });

  test("keeps a --- line as body text and still parses front matter", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        title: "Break Book",
        scenes: [
          {
            title: "The Break",
            draftContent: "Before the break the room was quiet.\n---\nAfter the break the door stood open."
          }
        ]
      })
    );

    expect(report.imported).toBe(1);
    expect(report.books[0]?.chapters).toBe(1);
    // Hand-written expectation: the --- line stays body text, with the single
    // documented trailing newline.
    const expected = "Before the break the room was quiet.\n---\nAfter the break the door stood open.\n";

    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    const chapter = detail.chapters[0];
    expect(chapter?.content).toBe(expected);

    const raw = await chapterFileBytes(library, summary!.id, chapter!.path);
    expect(chapterBodyBytes(raw)).toBe(expected);

    // The file still parses against the documented front-matter schema (a
    // mismatch throws) and the read-back body is identical: no phantom meta
    // was swallowed or emitted.
    const { content, path, wordCount, hash, ...fallback } = chapter!;
    const parsed = parseChapterFile(raw, path, fallback);
    expect(parsed.hadFrontMatter).toBe(true);
    expect(parsed.meta.id).toBe(chapter!.id);
    expect(parsed.meta.title).toBe("The Break");
    expect(parsed.content).toBe(expected);
  });

  test("keeps a combined verse, spacing, CRLF and --- scene byte-exact", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        title: "Combined Book",
        scenes: [
          {
            title: "Everything At Once",
            draftContent:
              "Stanza one opens wide.\r\n  An indented verse follows.\r\n\r\n---\r\nStanza two lands here.\r\n"
          }
        ]
      })
    );

    expect(report.imported).toBe(1);
    expect(report.books[0]?.chapters).toBe(1);
    // Hand-written expectation for the documented rule applied to all four
    // properties at once: CRLF becomes LF, the interior blank run and leading
    // spaces survive, the --- line stays body text, one trailing newline.
    const expected = "Stanza one opens wide.\n  An indented verse follows.\n\n---\nStanza two lands here.\n";

    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    const chapter = detail.chapters[0];
    expect(chapter?.content).toBe(expected);

    const raw = await chapterFileBytes(library, summary!.id, chapter!.path);
    expect(chapterBodyBytes(raw)).toBe(expected);
  });

  test("creates an empty chapter with its planning fields when draftContent is missing", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        title: "Planning Book",
        scenes: [
          {
            title: "An Outlined Scene",
            arc: "middle",
            purpose: "Raise the stakes",
            synopsis: "Mara learns the tide turns.",
            notes: "Draft later."
            // No draftContent key at all: the scene was planned but never written.
          },
          { title: "A Written Scene", draftContent: "Mara waited by the gate." }
        ]
      })
    );

    expect(report.imported).toBe(1);
    expect(report.books[0]?.chapters).toBe(2);
    expect(report.warnings).toEqual([]);

    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    expect(detail.chapters.map((chapter) => chapter.title)).toEqual([
      "An Outlined Scene",
      "A Written Scene"
    ]);

    const planned = detail.chapters[0];
    expect(planned?.content).toBe("");
    expect(planned?.arc).toBe("middle");
    expect(planned?.purpose).toBe("Raise the stakes");
    expect(planned?.synopsis).toBe("Mara learns the tide turns.");
    expect(planned?.notes).toBe("Draft later.");

    const raw = await chapterFileBytes(library, summary!.id, planned!.path);
    expect(chapterBodyBytes(raw)).toBe("");

    const written = detail.chapters[1];
    expect(written?.content).toBe("Mara waited by the gate.\n");
  });

  test("keeps hostile titles as titles while writing safe unique chapter file names", async () => {
    const library = await fixture();
    const titles = ["../../escape", "/etc/manifest", "!!! ??? ...", "../../escape"];
    const report = await importLegacyBackup(
      library,
      backup({
        title: "Hostile Book",
        scenes: titles.map((title, index) => ({ title, draftContent: `Scene ${index + 1} stands.` }))
      })
    );

    expect(report.imported).toBe(1);
    expect(report.books[0]?.chapters).toBe(4);
    expect(report.warnings).toEqual([]);

    const summary = (await library.listBooks())[0];
    const detail = await library.readBook(summary!.id);
    // File-name safety must not rewrite the authored titles.
    expect(detail.chapters.map((chapter) => chapter.title)).toEqual(titles);

    const chaptersDir = join(library.root, "books", summary!.id, "chapters");
    const entries = (await readdir(chaptersDir)).sort();
    expect(entries).toHaveLength(titles.length);
    for (const entry of entries) {
      expect(entry).toMatch(/^\d{4}-[a-z0-9-]+\.md$/);
    }
    expect(new Set(entries).size).toBe(entries.length);
    expect(detail.chapters.map((chapter) => chapter.path).sort()).toEqual(entries);

    // Traversal negative control: nothing escaped the chapters directory.
    // chaptersDir is <root>/books/<id>/chapters, so a naive "../../escape"
    // join lands at <root>/books/escape.
    await expect(stat(join(library.root, "books", "escape"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(library.root, "books", "escape.md"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(library.root, "escape.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("a lone surrogate in an imported scene refuses the book with the checked-create copy and writes no U+FFFD", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        title: "Surrogate Book",
        scenes: [
          { title: "Clean Scene", draftContent: "Mara waited by the gate." },
          { title: "Broken Scene", draftContent: "The bell rang \uD800 and fell silent." }
        ]
      })
    );

    // The refusal surfaces as a per-book warning carrying the exact
    // checked-create copy; the import resolves with nothing recorded.
    expect(report.imported).toBe(0);
    expect(report.books).toEqual([]);
    expect(report.warnings).toEqual([
      "“Surrogate Book” could not be imported: The chapter contains an incomplete character. Replace it or undo the edit to save your changes."
    ]);

    // Partial state, pinned as-is: the book and the earlier well-formed chapter
    // were already written when the refusal fired; the offending chapter was not.
    const summaries = await library.listBooks();
    expect(summaries.map((book) => book.title)).toEqual(["Surrogate Book"]);
    const detail = await library.readBook(summaries[0]!.id);
    expect(detail.chapters.map((chapter) => chapter.title)).toEqual(["Clean Scene"]);

    // No chapter file on disk carries a replacement character for the refused scene.
    for (const chapter of detail.chapters) {
      const raw = await chapterFileBytes(library, summaries[0]!.id, chapter.path);
      expect(raw).not.toContain("\uFFFD");
    }
  });

  describe("oversized backup refusal", () => {
    test("an oversized string backup is refused before parsing with the size copy", async () => {
      const library = await fixture();
      // Otherwise valid JSON that imports normally: the refusal is by size alone.
      const raw = JSON.stringify(backup());
      const limit = 64;
      expect(Buffer.byteLength(raw, "utf8")).toBeGreaterThan(limit);
      const before = await inventory(library.root);

      const failure = await importLegacyBackup(library, raw, { maxBytes: limit }).then(
        () => null,
        (error: unknown) => error
      );
      expect(failure).toBeInstanceOf(LegacyImportError);
      expect((failure as LegacyImportError).message).toBe(oversizedLegacyBackupMessage(limit));

      expect(await library.listBooks()).toEqual([]);
      expect(await inventory(library.root)).toEqual(before);
    });

    test("exactly at the limit imports; one byte over refuses", async () => {
      const library = await fixture();
      const limit = 512;
      const exact = sizedBackupString(limit);
      expect(Buffer.byteLength(exact, "utf8")).toBe(limit);

      const report = await importLegacyBackup(library, exact, { maxBytes: limit });
      expect(report.imported).toBe(1);
      expect(report.books).toEqual([
        expect.objectContaining({ title: "Sized Book", chapters: 1 })
      ]);

      const over = sizedBackupString(limit + 1);
      expect(Buffer.byteLength(over, "utf8")).toBe(limit + 1);
      const failure = await importLegacyBackup(library, over, { maxBytes: limit }).then(
        () => null,
        (error: unknown) => error
      );
      expect(failure).toBeInstanceOf(LegacyImportError);
      expect((failure as LegacyImportError).message).toBe(oversizedLegacyBackupMessage(limit));
    });

    test("the limit counts UTF-8 bytes, not UTF-16 length", async () => {
      const library = await fixture();
      const limit = 300;
      const prefix = '{"app":"moms-ai-book-studio","version":1,"books":[{"title":"Sized Book","description":"';
      const suffix = '","manuscript":"A new shore."}]}';
      // é is one UTF-16 unit and two UTF-8 bytes: the multibyte string stays
      // under the limit in length while its bytes run over it.
      const padChars = limit - prefix.length - suffix.length - 10;
      const multibyte = `${prefix}${"é".repeat(padChars)}${suffix}`;
      expect(multibyte.length).toBeLessThan(limit);
      expect(Buffer.byteLength(multibyte, "utf8")).toBeGreaterThan(limit);

      const failure = await importLegacyBackup(library, multibyte, { maxBytes: limit }).then(
        () => null,
        (error: unknown) => error
      );
      expect(failure).toBeInstanceOf(LegacyImportError);
      expect((failure as LegacyImportError).message).toBe(oversizedLegacyBackupMessage(limit));

      // The same length in ASCII is the same number of bytes and sits under
      // the limit: it imports.
      const ascii = sizedBackupString(multibyte.length);
      expect(ascii.length).toBe(multibyte.length);
      const report = await importLegacyBackup(library, ascii, { maxBytes: limit });
      expect(report.imported).toBe(1);
    });

    test("the default limit is 256 MiB and applies when no override is passed", async () => {
      expect(LEGACY_EXPORT_MAX_BYTES).toBe(256 * 1024 * 1024);
      const library = await fixture();
      const raw = JSON.stringify(backup());
      expect(Buffer.byteLength(raw, "utf8")).toBeGreaterThan(100);
      expect(Buffer.byteLength(raw, "utf8")).toBeLessThan(LEGACY_EXPORT_MAX_BYTES);

      const refused = await importLegacyBackup(library, raw, { maxBytes: 100 }).then(
        () => null,
        (error: unknown) => error
      );
      expect(refused).toBeInstanceOf(LegacyImportError);

      const report = await importLegacyBackup(library, raw);
      expect(report.imported).toBe(1);
    });

    test("an already-parsed backup is not size-checked", async () => {
      const library = await fixture();
      // The bytes are already in memory by the caller's choice; there is no
      // faithful byte count to check, so even a one-byte limit does not apply.
      const report = await importLegacyBackup(library, backup(), { maxBytes: 1 });
      expect(report.imported).toBe(1);
    });

    test("a small damaged backup keeps the parse refusal; oversized and damaged gets the size copy", async () => {
      const library = await fixture();
      const damaged = JSON.stringify(backup()).slice(0, 120);
      const small = await importLegacyBackup(library, damaged).then(
        () => null,
        (error: unknown) => error
      );
      expect(small).toBeInstanceOf(LegacyImportError);
      expect((small as LegacyImportError).message).toBe(
        "This file could not be read as a backup, so nothing was imported. It may be damaged or incomplete; export it again from the old app, then choose the new file."
      );

      // Oversized and malformed: the size check runs before parsing, so the
      // author reads the size copy, never the parser's refusal.
      const limit = 64;
      const both = `${damaged}${"!".repeat(limit)}`;
      expect(Buffer.byteLength(both, "utf8")).toBeGreaterThan(limit);
      const failure = await importLegacyBackup(library, both, { maxBytes: limit }).then(
        () => null,
        (error: unknown) => error
      );
      expect(failure).toBeInstanceOf(LegacyImportError);
      expect((failure as LegacyImportError).message).toBe(oversizedLegacyBackupMessage(limit));
      expect(await library.listBooks()).toEqual([]);
    });

    test("an invalid size override throws TypeError before any library call", async () => {
      for (const maxBytes of [Number.NaN, -1, 1.5]) {
        const untouched = new Proxy({} as Library, {
          get() {
            throw new Error("the library must not be touched before the override is validated");
          }
        });
        const failure = await importLegacyBackup(untouched, "{}", { maxBytes }).then(
          () => null,
          (error: unknown) => error
        );
        expect(failure).toBeInstanceOf(TypeError);
      }
    });
  });

  test("imports the valid book past a damaged second book and warns first", async () => {
    const library = await fixture();
    const firstExport = backup({ manuscriptSettings: { bodyFont: "Georgia", unknownKnob: true } });
    const input = {
      ...firstExport,
      books: [...firstExport.books, { title: "The Sunken Bell", genres: "not an array" }]
    };
    const report = await importLegacyBackup(library, input);

    expect(report.imported).toBe(1);
    expect(report.books[0]?.title).toBe("The Salt Road");
    expect(report.warnings).toEqual([
      "“The Sunken Bell” was damaged and was not imported.",
      "“The Salt Road” had extra manuscript settings (unknownKnob) that were not carried across."
    ]);

    const summaries = await library.listBooks();
    expect(summaries.map((summary) => summary.title)).toEqual(["The Salt Road"]);
    const detail = await library.readBook(summaries[0]!.id);
    expect(detail.chapters.map((chapter) => chapter.title)).toEqual(["The Door", "The Gate"]);
  });

  test("imports only the valid chapters past a damaged scene and names it", async () => {
    const library = await fixture();
    const report = await importLegacyBackup(
      library,
      backup({
        scenes: [
          { title: "The Door", draftContent: "The hall was cold." },
          { title: "The Storm", draftContent: 42 },
          { title: "The Gate", draftContent: "Morning came slowly." }
        ]
      })
    );

    expect(report.imported).toBe(1);
    expect(report.books[0]?.chapters).toBe(2);
    expect(report.warnings).toEqual([
      "“The Storm” in “The Salt Road” was damaged and was not imported."
    ]);

    const summaries = await library.listBooks();
    const detail = await library.readBook(summaries[0]!.id);
    expect(detail.chapters.map((chapter) => chapter.title)).toEqual(["The Door", "The Gate"]);
    expect(detail.chapters).toHaveLength(report.books[0]!.chapters);
  });

  test("refuses an all-damaged backup with nothing written", async () => {
    const library = await fixture();
    const failure = await importLegacyBackup(library, {
      app: "moms-ai-book-studio",
      version: 1,
      books: [{ title: "" }, { title: "The Sunken Bell", genres: 7 }]
    }).then(
      () => null,
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(LegacyImportError);
    expect((failure as LegacyImportError).message).toBe(
      "Every book in this backup is damaged, so nothing was imported."
    );
    expect(await library.listBooks()).toEqual([]);
  });

  describe("conversation archive", () => {
    test("archives a book-level conversation beside the imported book", async () => {
      const library = await fixture();
      const conversation = { messages: ["Earlier words.", "Kept aside."] };
      const report = await importLegacyBackup(library, backup({ chatState: conversation }));

      expect(report.imported).toBe(1);
      expect(report.warnings).toEqual([
        "“The Salt Road” kept its old conversation as a read-only archive in the book folder. It was not added to agent history."
      ]);

      const bookId = (await library.listBooks())[0]!.id;
      const archive = await readArchive(library, bookId);
      expect(archive.schemaVersion).toBe(1);
      expect(archive.kind).toBe("legacy-conversation-archive");
      expect(archive.source).toBe("Earlier studio backup");
      expect(archive.bookTitle).toBe("The Salt Road");
      expect(archive.conversation).toEqual(conversation);
      expect(Number.isNaN(Date.parse(archive.archivedAt as string))).toBe(false);
      expect(await threadNames(library, bookId)).toEqual([]);
    });

    test("archives a lone export-level conversation the same way", async () => {
      const library = await fixture();
      const conversation = { messages: ["Export words."] };
      const report = await importLegacyBackup(library, { ...backup(), chatState: conversation });

      expect(report.imported).toBe(1);
      expect(report.warnings).toEqual([
        "“The Salt Road” kept its old conversation as a read-only archive in the book folder. It was not added to agent history."
      ]);

      const bookId = (await library.listBooks())[0]!.id;
      const archive = await readArchive(library, bookId);
      expect(archive.kind).toBe("legacy-conversation-archive");
      expect(archive.bookTitle).toBe("The Salt Road");
      expect(archive.conversation).toEqual(conversation);
      expect(await threadNames(library, bookId)).toEqual([]);
    });

    test("re-importing a conversation backup recognises the book and changes no bytes", async () => {
      const library = await fixture();
      const exported = backup({ chatState: { messages: ["Earlier words."] } });
      const first = await importLegacyBackup(library, exported);
      expect(first.imported).toBe(1);
      expect(first.warnings).toHaveLength(1);

      const before = await inventory(library.root);
      const second = await importLegacyBackup(library, exported);
      expect(second.imported).toBe(0);
      expect(second.recognised.map((entry) => entry.title)).toEqual(["The Salt Road"]);
      expect(second.warnings).toEqual([]);
      expect(await inventory(library.root)).toEqual(before);
    });

    test("the fingerprint follows the archived conversation and nothing else", async () => {
      const bare = await fixture();
      await importLegacyBackup(bare, conversationFreeBackup());
      expect(await migrationKeys(bare)).toEqual([CONVERSATION_FREE_MIGRATION_KEY]);

      const bookLevel = await fixture();
      await importLegacyBackup(bookLevel, {
        ...conversationFreeBackup(),
        books: [
          {
            title: "The Salt Road",
            manuscript: "Mara crosses the salt road.",
            chatState: { messages: ["Book words."] }
          }
        ]
      });
      const bookLevelKeys = await migrationKeys(bookLevel);
      expect(bookLevelKeys).not.toEqual([CONVERSATION_FREE_MIGRATION_KEY]);

      const exportLevel = await fixture();
      await importLegacyBackup(exportLevel, {
        ...conversationFreeBackup(),
        chatState: { messages: ["Export words."] }
      });
      expect(await migrationKeys(exportLevel)).not.toEqual([CONVERSATION_FREE_MIGRATION_KEY]);

      // A displaced export-source value never enters any fingerprint: the
      // book-level value wins the archive, so the key matches the book-level
      // import above whatever the aside value says.
      const displaced = (aside: unknown) => ({
        ...conversationFreeBackup(),
        books: [
          {
            title: "The Salt Road",
            manuscript: "Mara crosses the salt road.",
            chatState: { messages: ["Book words."] }
          }
        ],
        chatState: aside
      });
      const displacedBefore = await fixture();
      const displacedReport = await importLegacyBackup(displacedBefore, displaced({ messages: ["Aside one."] }));
      expect(displacedReport.warnings.join("\n")).toContain("was not archived separately");
      expect(await migrationKeys(displacedBefore)).toEqual(bookLevelKeys);
      const displacedAfter = await fixture();
      await importLegacyBackup(displacedAfter, displaced({ messages: ["Aside two."] }));
      expect(await migrationKeys(displacedAfter)).toEqual(bookLevelKeys);

      // Unmatched export-source values never enter any fingerprint either.
      const unmatched = (second: unknown) => ({ ...conversationFreeBackup(), chatState: { first: true }, chat: second });
      const unmatchedBefore = await fixture();
      const unmatchedReport = await importLegacyBackup(unmatchedBefore, unmatched({ second: true }));
      expect(unmatchedReport.notImported.join("\n")).toContain("could not be matched to a book");
      expect(await migrationKeys(unmatchedBefore)).toEqual([CONVERSATION_FREE_MIGRATION_KEY]);
      const unmatchedAfter = await fixture();
      await importLegacyBackup(unmatchedAfter, unmatched({ changed: true }));
      expect(await migrationKeys(unmatchedAfter)).toEqual([CONVERSATION_FREE_MIGRATION_KEY]);
    });

    test("a pre-T025 import is recognised on re-run and gains no archive", async () => {
      const library = await fixture();
      // The conversation-free import records exactly the key a pre-T025 import
      // of the full export recorded, when export-level conversations were ignored.
      const first = await importLegacyBackup(library, conversationFreeBackup());
      expect(first.imported).toBe(1);
      const bookId = (await library.listBooks())[0]!.id;
      const chaptersBefore = (await library.readBook(bookId)).chapters.length;
      expect(await migrationKeys(library)).toEqual([CONVERSATION_FREE_MIGRATION_KEY]);

      const second = await importLegacyBackup(library, {
        ...conversationFreeBackup(),
        chatState: { messages: ["Words from before the archive existed."] }
      });
      expect(second.imported).toBe(0);
      expect(second.recognised).toEqual([{ title: "The Salt Road", bookId }]);
      expect(await library.listBooks()).toHaveLength(1);
      expect((await library.readBook(bookId)).chapters.length).toBe(chaptersBefore);
      expect(await readdir(join(library.root, "books", bookId))).not.toContain("legacy");
      expect(await migrationKeys(library)).toEqual([CONVERSATION_FREE_MIGRATION_KEY]);
    });

    test("a conversation matching no book is named as not carried across", async () => {
      const library = await fixture();
      const exported = {
        app: "moms-ai-book-studio",
        version: 1,
        books: [
          { title: "Alpha", manuscript: "First words." },
          { title: "Beta", manuscript: "Second words." }
        ],
        chatState: { messages: ["Whose words?"] }
      };
      const report = await importLegacyBackup(library, exported);
      expect(report.imported).toBe(2);

      const unmatchedLine = "A conversation in the backup could not be matched to a book, so it was not carried across.";
      expect(report.notImported.filter((line) => line === unmatchedLine)).toHaveLength(1);
      expect(report.notImported.filter((line) => line !== unmatchedLine)).toEqual(
        unsupportedLegacyData(exported).notImported
      );

      for (const summary of await library.listBooks()) {
        expect(await readdir(join(library.root, "books", summary.id))).not.toContain("legacy");
      }
    });

    test("a second conversation for one book warns with that book's title and stays silent on re-run", async () => {
      const library = await fixture();
      const exported = {
        app: "moms-ai-book-studio",
        version: 1,
        books: [
          { id: "alpha", title: "Alpha", manuscript: "First words.", chatState: { messages: ["Kept words."] } },
          { id: "beta", title: "Beta", manuscript: "Second words." }
        ],
        chatState: { alpha: { messages: ["Aside words."] } }
      };
      const report = await importLegacyBackup(library, exported);
      expect(report.imported).toBe(2);
      expect(report.warnings).toEqual([
        "“Alpha” kept its old conversation as a read-only archive in the book folder. It was not added to agent history.",
        "A second conversation for “Alpha” in the backup was not archived separately; the first one found was kept as the archive."
      ]);

      const alpha = (await library.listBooks()).find((summary) => summary.title === "Alpha")!;
      expect((await readArchive(library, alpha.id)).conversation).toEqual({ messages: ["Kept words."] });

      const rerun = await importLegacyBackup(library, exported);
      expect(rerun.imported).toBe(0);
      expect(rerun.recognised).toHaveLength(2);
      expect(rerun.warnings).toEqual([]);
    });

    test("a conversation import into a baselined library leaves the drift review clean", async () => {
      const library = await fixture();
      expect(await library.establishBaseline()).toBe(true);

      const report = await importLegacyBackup(library, backup({ chatState: { messages: ["Earlier words."] } }));
      expect(report.imported).toBe(1);
      const bookId = (await library.listBooks())[0]!.id;
      expect(await readdir(join(library.root, "books", bookId, "legacy"))).toEqual(["conversation.json"]);

      const clean = await library.checkDrift();
      expect(listed(clean)).toEqual([]);
      expect(clean.clean).toBe(true);

      await writeFile(join(library.root, "books", bookId, "stray.txt"), "words from elsewhere\n");
      const flagged = await library.checkDrift();
      expect(listed(flagged)).toEqual([["new-remote", `books/${bookId}/stray.txt`]]);
    });

    test("an import with no conversation writes no legacy directory", async () => {
      const library = await fixture();
      const report = await importLegacyBackup(library, backup());
      expect(report.imported).toBe(1);
      expect(report.warnings).toEqual([]);
      const bookId = (await library.listBooks())[0]!.id;
      expect(await readdir(join(library.root, "books", bookId))).not.toContain("legacy");
    });
  });

  describe("manuscript archive", () => {
    test("the manuscript archive is not a chapter and not agent data", async () => {
      const library = await fixture();
      const report = await importLegacyBackup(library, backup({ manuscript: EARLIER_MANUSCRIPT }));
      expect(report.books[0]?.chapters).toBe(2);

      const summary = (await library.listBooks())[0];
      expect(summary?.chapterCount).toBe(2);
      expect(summary?.wordCount).toBe(7);
      const detail = await library.readBook(summary!.id);
      expect(detail.chapters.map((chapter) => chapter.title)).toEqual(["The Door", "The Gate"]);
      expect(detail.chapters.map((chapter) => chapter.wordCount)).toEqual([4, 3]);
      expect(await threadNames(library, summary!.id)).toEqual([]);
    });

    test("a manuscript-only backup writes no manuscript archive", async () => {
      const library = await fixture();
      const report = await importLegacyBackup(library, {
        app: "moms-ai-book-studio",
        version: 1,
        books: [{ title: "Notes", manuscript: "One long draft." }]
      });

      expect(report.books[0]?.chapters).toBe(1);
      const summary = (await library.listBooks())[0];
      const detail = await library.readBook(summary!.id);
      expect(detail.chapters.map((chapter) => chapter.title)).toEqual(["Manuscript"]);
      expect(await readdir(join(library.root, "books", summary!.id))).not.toContain("legacy");
    });

    test("a book whose scenes were all damaged keeps its manuscript as one chapter", async () => {
      const library = await fixture();
      const report = await importLegacyBackup(
        library,
        backup({
          manuscript: "The surviving draft.",
          scenes: [{ title: "The Storm", draftContent: 42 }]
        })
      );

      expect(report.imported).toBe(1);
      expect(report.books[0]?.chapters).toBe(1);
      expect(report.warnings).toEqual([
        "“The Storm” in “The Salt Road” was damaged and was not imported."
      ]);
      const summary = (await library.listBooks())[0];
      const detail = await library.readBook(summary!.id);
      expect(detail.chapters.map((chapter) => chapter.title)).toEqual(["Manuscript"]);
      expect(await readdir(join(library.root, "books", summary!.id))).not.toContain("legacy");
    });

    test("a whitespace-only manuscript with scenes archives nothing", async () => {
      const library = await fixture();
      const report = await importLegacyBackup(library, backup({ manuscript: "  \t \r\n  " }));

      expect(report.books[0]?.chapters).toBe(2);
      expect(report.warnings).toEqual([]);
      const summary = (await library.listBooks())[0];
      const detail = await library.readBook(summary!.id);
      expect(detail.chapters.map((chapter) => chapter.title)).toEqual(["The Door", "The Gate"]);
      expect(await readdir(join(library.root, "books", summary!.id))).not.toContain("legacy");
    });

    test("re-importing a manuscript backup recognises the book and changes no bytes", async () => {
      const library = await fixture();
      const exported = backup({ manuscript: EARLIER_MANUSCRIPT });
      const first = await importLegacyBackup(library, exported);
      expect(first.imported).toBe(1);
      expect(first.warnings).toHaveLength(1);

      const before = await inventory(library.root);
      const second = await importLegacyBackup(library, exported);
      expect(second.imported).toBe(0);
      expect(second.recognised.map((entry) => entry.title)).toEqual(["The Salt Road"]);
      expect(second.warnings).toEqual([]);
      expect(await inventory(library.root)).toEqual(before);
    });

    test("a manuscript import into a baselined library leaves the drift review clean", async () => {
      const library = await fixture();
      expect(await library.establishBaseline()).toBe(true);

      const report = await importLegacyBackup(library, backup({ manuscript: EARLIER_MANUSCRIPT }));
      expect(report.imported).toBe(1);
      const bookId = (await library.listBooks())[0]!.id;
      expect(await readdir(join(library.root, "books", bookId, "legacy"))).toEqual(["earlier-manuscript.md"]);

      const clean = await library.checkDrift();
      expect(listed(clean)).toEqual([]);
      expect(clean.clean).toBe(true);

      await writeFile(join(library.root, "books", bookId, "stray.txt"), "words from elsewhere\n");
      const flagged = await library.checkDrift();
      expect(listed(flagged)).toEqual([["new-remote", `books/${bookId}/stray.txt`]]);
    });

    test("scenes, a manuscript and a conversation produce both archives side by side", async () => {
      const library = await fixture();
      const conversation = { messages: ["Earlier words."] };
      const report = await importLegacyBackup(
        library,
        backup({ manuscript: EARLIER_MANUSCRIPT, chatState: conversation })
      );

      expect(report.imported).toBe(1);
      expect(report.warnings).toEqual([
        "“The Salt Road” kept its earlier whole-book manuscript as a read-only archive in the book folder.",
        "“The Salt Road” kept its old conversation as a read-only archive in the book folder. It was not added to agent history."
      ]);

      const bookId = (await library.listBooks())[0]!.id;
      expect((await readdir(join(library.root, "books", bookId, "legacy"))).sort()).toEqual([
        "conversation.json",
        "earlier-manuscript.md"
      ]);
      expect(await readManuscriptArchive(library, bookId)).toBe(EARLIER_MANUSCRIPT);
      expect((await readArchive(library, bookId)).conversation).toEqual(conversation);
    });
  });
});
