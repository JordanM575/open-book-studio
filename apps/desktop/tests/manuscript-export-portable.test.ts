import { describe, expect, test } from "bun:test";
import { LibraryError } from "@ai-book-studio/core/library/errors";
import {
  assertNoUnreadableChapters,
  buildMarkdown,
  encodeMarkdownManuscript,
  exportPlan,
  UNREADABLE_CHAPTERS_EXPORT_MESSAGE
} from "@ai-book-studio/core/manuscript-export";
import { newMatterSection, readMatter, type BookMatter } from "@ai-book-studio/core/matter";
import { countWords, parseChapterFile, serializeChapter } from "@ai-book-studio/core/markdown";
import { readChapterStudioMetadata } from "@ai-book-studio/core/portable-metadata";
import { bookSchema, chapterMetaSchema, type BookDetail, type Chapter } from "@ai-book-studio/core/schema";
import {
  assertNoUnreadableChapters as desktopAssertNoUnreadableChapters,
  buildMarkdown as desktopBuildMarkdown,
  UNREADABLE_CHAPTERS_EXPORT_MESSAGE as desktopUnreadableMessage
} from "../src/main/export";
import { buildManuscriptHtml, exportPlan as desktopExportPlan } from "../src/main/manuscript-html";

const NOW = "2026-11-04T09:00:00.000Z";

function chapter(order: number, title: string, content: string): Chapter {
  return {
    ...chapterMetaSchema.parse({
      id: `ch_native000${order}`, order, title, createdAt: NOW, updatedAt: NOW, version: order + 2
    }),
    content,
    path: `000${order}-chapter.md`,
    wordCount: 4,
    hash: String(order).repeat(64)
  };
}

function detail(matter?: unknown): BookDetail {
  return {
    book: bookSchema.parse({
      id: "book_native01",
      title: " 岛 — Island ",
      description: " The original description. ",
      createdAt: NOW,
      updatedAt: NOW,
      frontMatter: { dedication: "Legacy, not exported." },
      ...(matter === undefined ? {} : { matter })
    }),
    chapters: [
      chapter(2, "", "\n\r\nשלום — مرحبا 🌙\r\n\r\n"),
      chapter(1, "First", "Cafe\u0301 / café\r\nTwo **lines**.  \n\n")
    ],
    chapterReadIssues: []
  };
}

const MATTER: BookMatter = {
  version: 3,
  titlePage: true,
  author: "  Ana  ",
  subtitle: "  A voyage  ",
  sections: [
    newMatterSection("acknowledgements", "mat_native001", "Merci.\r\n"),
    { ...newMatterSection("other", "mat_native002", "\nBefore & <after>."), title: " Prologue " }
  ]
};

describe("portable single-file Markdown manuscript preparation", () => {
  test("the original desktop public preparation exports resolve to the shared implementation", () => {
    expect(desktopBuildMarkdown).toBe(buildMarkdown);
    expect(desktopExportPlan).toBe(exportPlan);
    expect(desktopAssertNoUnreadableChapters).toBe(assertNoUnreadableChapters);
    expect(desktopUnreadableMessage).toBe(UNREADABLE_CHAPTERS_EXPORT_MESSAGE);
  });

  test("emits the existing exact Unicode, chapter order, line endings and front/back matter bytes", () => {
    const book = detail(MATTER);
    const original = structuredClone(book);
    const expected = "# 岛 — Island\n\n_A voyage_\n\nAna\n\n## Prologue\n\nBefore & <after>.\n\n"
      + "## First\n\nCafe\u0301 / café\nTwo **lines**.\n\n## Chapter 2\n\nשלום — مرحبا 🌙\n\n"
      + "## Acknowledgements\n\nMerci.\n";

    expect(buildMarkdown(book)).toBe(expected);
    expect(encodeMarkdownManuscript(book)).toEqual(new TextEncoder().encode(expected));
    expect(book).toEqual(original);
  });

  test("reader manuscript preparation never emits hidden chapter narration or tags, including unreadable and newer metadata", () => {
    const source = detail(MATTER);
    const first = source.chapters.find((chapter) => chapter.order === 1);
    if (!first) throw new Error("Missing synthetic visible chapter");
    const { content, path, hash, wordCount: _wordCount, ...meta } = first;
    const baseline = parseChapterFile(serializeChapter(meta, content), path, meta);
    const visible = { ...baseline.meta, content: baseline.content, path, hash, wordCount: countWords(baseline.content) };
    const ordinary = { ...source, chapters: source.chapters.map((chapter) => chapter.id === first.id ? visible : chapter) };
    const expectedMarkdown = encodeMarkdownManuscript(ordinary);
    const expectedHtml = buildManuscriptHtml(ordinary);
    const expectedPlan = exportPlan(ordinary);

    const hidden = "HIDDEN_READER_CUE\n---\n# synthetic heading\n<!-- author cue -->\nשלום 🌊";
    const cue = { id: "cue_reader0001", speaker: { kind: "narrator" }, text: hidden } as const;
    const fixtures = [
      { status: "supported", metadata: { version: 1, tags: ["HIDDEN_READER_TAG"], narration: [cue], futureEnvelope: { kept: true } } },
      { status: "invalid", metadata: { version: 1, tags: ["HIDDEN_READER_TAG"], narration: [cue, cue] } },
      { status: "unsupported", metadata: { version: 9, tags: ["HIDDEN_READER_TAG"], narration: [cue] } }
    ] as const;
    for (const fixture of fixtures) {
      const parsed = parseChapterFile(serializeChapter({ ...meta, studioMetadata: fixture.metadata }, content), path, meta);
      expect(parsed.hadFrontMatter).toBe(true);
      expect(parsed.meta.studioMetadata).toEqual(fixture.metadata);
      expect(readChapterStudioMetadata(parsed.meta.studioMetadata).status).toBe(fixture.status);
      expect(parsed.content).toBe(baseline.content);
      expect(countWords(parsed.content)).toBe(visible.wordCount);
      const chapter = { ...parsed.meta, content: parsed.content, path, hash, wordCount: countWords(parsed.content) };
      const candidate = { ...source, chapters: source.chapters.map((item) => item.id === first.id ? chapter : item) };
      const original = structuredClone(candidate);
      expect(exportPlan(candidate)).toEqual(expectedPlan);
      expect(encodeMarkdownManuscript(candidate)).toEqual(expectedMarkdown);
      expect(buildManuscriptHtml(candidate)).toBe(expectedHtml);
      expect(buildMarkdown(candidate)).not.toContain("HIDDEN_READER_CUE");
      expect(buildMarkdown(candidate)).not.toContain("HIDDEN_READER_TAG");
      expect(buildManuscriptHtml(candidate)).not.toContain("HIDDEN_READER_CUE");
      expect(buildManuscriptHtml(candidate)).not.toContain("HIDDEN_READER_TAG");
      expect(candidate).toEqual(original);
    }
  });

  test("legacy description title page and omitted title page keep their existing exact form", () => {
    const legacy = detail();
    const empty = chapter(1, "", "\r\n\n ");
    legacy.chapters = [empty];
    const expected = "# 岛 — Island\n\n_The original description._\n\n## Chapter 1\n";
    expect(encodeMarkdownManuscript(legacy)).toEqual(new TextEncoder().encode(expected));

    const noTitle = detail({ ...MATTER, titlePage: false, sections: [] });
    noTitle.chapters = [empty];
    expect(buildMarkdown(noTitle)).toBe("## Chapter 1\n");
    expect(exportPlan(noTitle).titlePage).toBe(false);
  });

  test("unreadable chapters fail before encoded output, using the existing policy class and message", () => {
    const book = detail(MATTER);
    book.chapterReadIssues = [{ fileName: "0003-missing.md", order: 3, reason: "file-missing" }];
    const original = structuredClone(book);

    for (const attempt of [() => assertNoUnreadableChapters(book), () => encodeMarkdownManuscript(book)]) {
      expect(attempt).toThrow(LibraryError);
      expect(attempt).toThrow(UNREADABLE_CHAPTERS_EXPORT_MESSAGE);
    }
    expect(book).toEqual(original);
  });

  test("unreadable matter retains the exact existing refusal and never emits a partial encoded result", () => {
    const book = detail({ sections: "invalid" });
    const original = structuredClone(book);
    const { issue } = readMatter(book.book);
    expect(issue).not.toBeNull();
    const message =
      `The front and back matter in book.json could not be read, so nothing was exported. Correct the file, then export again. (${issue})`;
    for (const attempt of [() => exportPlan(book), () => buildMarkdown(book), () => encodeMarkdownManuscript(book)]) {
      expect(attempt).toThrow(LibraryError);
      expect(attempt).toThrow(message);
    }
    expect(book).toEqual(original);
  });
});
