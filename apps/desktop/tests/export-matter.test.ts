import { describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { NO_MATTER, newMatterSection, type BookMatter } from "@ai-book-studio/core/matter";
import { bookSchema, chapterMetaSchema, type BookDetail, type Chapter } from "@ai-book-studio/core/schema";
import { buildEpub } from "../src/main/epub";
import { buildDocx, buildMarkdown } from "../src/main/export";
import { LibraryError } from "../src/main/library/errors";
import { buildManuscriptHtml } from "../src/main/manuscript-html";
import { GOLDEN_DIR, noMatterBooks, renderNoMatter, type NoMatterOutput } from "./support/no-matter-books";

/*
 * Spec 035 T013, D-169: every export puts the matter around the chapters in one order — the
 * generated title page, the front sections, the contents when the book asks for one, the chapters,
 * then the back sections. Word gives each its own page and centres the title page; the EPUB gives
 * each its own XHTML document with its structural semantics, in the spine and the navigation; the
 * PDF prints them in that order; Markdown lists them under their headings. Synthetic books only.
 */

const NOW = "2026-11-04T09:00:00.000Z";

function chapter(id: string, title: string, order: number, content: string): Chapter {
  return {
    ...chapterMetaSchema.parse({ id, title, order, createdAt: NOW, updatedAt: NOW }),
    content,
    path: `${String(order).padStart(4, "0")}-x.md`,
    wordCount: content.split(/\s+/u).filter(Boolean).length,
    hash: "d".repeat(64)
  };
}

const MATTER: BookMatter = {
  version: 3,
  titlePage: true,
  author: "Ana Reyes",
  subtitle: "A tidewater tale",
  sections: [
    newMatterSection("copyright", "mat_exp00001", "Copyright © 2026 Ana Reyes\nAll rights reserved."),
    newMatterSection("dedication", "mat_exp00002", "For those who wait."),
    newMatterSection("epigraph", "mat_exp00003", "The sea is patient & <deep>."),
    { ...newMatterSection("other", "mat_exp00004", "Read slowly."), title: "Foreword" },
    newMatterSection("acknowledgements", "mat_exp00005", "Thanks to the keepers."),
    newMatterSection("about-the-author", "mat_exp00006", "Ana lives by the sea.")
  ]
};

function detail(matter: unknown, toc = true): BookDetail {
  return {
    book: bookSchema.parse({
      id: "book_exportm01",
      title: "The Salt Road",
      description: "A premise that stays off a generated title page.",
      createdAt: NOW,
      updatedAt: NOW,
      frontMatter: { dedication: "The old record, never exported." },
      ...(matter === undefined ? {} : { matter }),
      settings: { manuscript: { includeTableOfContents: toc } }
    }),
    chapters: [chapter("ch_exportm02", "The Gate", 2, "Morning came.\n"), chapter("ch_exportm01", "The Door", 1, "The hall was cold.\n")],
    chapterReadIssues: []
  };
}

/** The positions of each needle in the haystack, which must all be present and in order. */
function inOrder(haystack: string, needles: string[]): void {
  const positions = needles.map((needle) => haystack.indexOf(needle));
  expect(positions.filter((position) => position < 0)).toEqual([]);
  expect([...positions].sort((a, b) => a - b)).toEqual(positions);
}

const ORDER = [
  "The Salt Road",
  "A tidewater tale",
  "Ana Reyes",
  "All rights reserved.",
  "For those who wait.",
  "The sea is patient",
  "Foreword",
  "The Door",
  "The Gate",
  "Acknowledgements",
  "Thanks to the keepers.",
  "About the author",
  "Ana lives by the sea."
];

interface WordRun {
  "w:t"?: { "#text": string };
  "w:rPr"?: Record<string, Record<string, string>>;
}

interface WordParagraph {
  "w:pPr"?: Record<string, Record<string, string>>;
  "w:r"?: WordRun[];
  "w:hyperlink"?: unknown;
}

function parseWord(xml: string): { "w:p"?: WordParagraph[]; "w:sectPr": unknown } {
  // The structural validator accepts some literal characters that XML 1.0 forbids.
  assert(!/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(xml),
    "Word XML contains a forbidden literal character");
  expect(XMLValidator.validate(xml)).toBe(true);
  return new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: false,
    isArray: (name) => name === "w:p" || name === "w:r"
  }).parse(xml)["w:document"]["w:body"];
}

async function wordXml(source: BookDetail): Promise<string> {
  const xml = unzipSync(new Uint8Array(await buildDocx(source)))["word/document.xml"];
  assert(xml);
  return strFromU8(xml);
}

function paragraphText(paragraph: WordParagraph): string {
  return paragraph["w:r"]?.map((run) => run["w:t"]?.["#text"] ?? "").join("") ?? "";
}

describe("Word", () => {
  test("the valid fixture parser rejects forbidden literals anywhere in the document", async () => {
    const xml = await wordXml(detail(MATTER));
    const chapterText = "The hall was cold.";
    expect(xml).toContain(chapterText);
    for (const literal of ["\u0007", "\uFFFF"]) {
      const malformed = xml.replace(chapterText, `${chapterText}${literal}`);
      expect(() => parseWord(malformed)).toThrow("Word XML contains a forbidden literal character");
    }
  });

  test("the title page is its own centred section, and every section starts a page in order", async () => {
    const zip = unzipSync(new Uint8Array(await buildDocx(detail(MATTER))));
    const document = strFromU8(zip["word/document.xml"] ?? new Uint8Array());
    const paragraphs = parseWord(document)["w:p"] ?? [];
    expect(paragraphs.map(paragraphText).filter(Boolean)).toEqual([
      "The Salt Road", "A tidewater tale", "Ana Reyes", "Copyright © 2026 Ana Reyes", "All rights reserved.",
      "For those who wait.", "The sea is patient & <deep>.", "Foreword", "Read slowly.",
      "Contents", "The Door", "The Gate", "Acknowledgements", "About the author",
      "The Door", "The hall was cold.", "The Gate", "Morning came.", "Acknowledgements", "Thanks to the keepers.",
      "About the author", "Ana lives by the sea."
    ]);
    expect(document).not.toContain("A premise that stays off");
    expect(document).not.toContain("The old record");
    // The title page ends its own section, which Word centres on the page.
    const sections = document.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sections).toHaveLength(2);
    expect(sections[0]).toContain('<w:vAlign w:val="center"/>');
    expect(sections[1]).not.toContain("w:vAlign");
    // After the first front section: three more front sections, Contents, two chapters and two back sections.
    expect(document.match(/<w:pageBreakBefore\/>/g)?.length).toBe(8);
    // A dedication is centred and unindented.
    const dedication = document.slice(document.lastIndexOf("<w:p>", document.indexOf("For those who wait.")), document.indexOf("For those who wait."));
    expect(dedication).toContain('<w:jc w:val="center"/>');
    expect(dedication).not.toContain("w:firstLine");
    expect(strFromU8(zip["docProps/core.xml"] ?? new Uint8Array())).toContain("<dc:creator>Ana Reyes</dc:creator>");
  });

  test("without the title page, the first section opens the document", async () => {
    const zip = unzipSync(new Uint8Array(await buildDocx(detail({ ...MATTER, titlePage: false }))));
    const document = strFromU8(zip["word/document.xml"] ?? new Uint8Array());
    expect(document).not.toContain("A tidewater tale");
    expect(document.match(/<w:sectPr/g)).toHaveLength(1);
    expect(document.indexOf("All rights reserved.")).toBeLessThan(document.indexOf("<w:pageBreakBefore/>"));
  });

  test("a title page with nothing after it is the whole document", async () => {
    const bare = { ...detail({ ...NO_MATTER, author: "Ana Reyes" }, false), chapters: [] };
    const document = strFromU8(unzipSync(new Uint8Array(await buildDocx(bare)))["word/document.xml"] ?? new Uint8Array());
    expect(document).toContain("Ana Reyes");
    const sections = document.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sections).toHaveLength(1);
    expect(sections[0]).toContain('<w:vAlign w:val="center"/>');
  });

  test("back matter after no chapters does not leave a blank page", async () => {
    const empty = { ...detail({ ...NO_MATTER, titlePage: false, sections: [MATTER.sections[5]] }, false), chapters: [] };
    const document = strFromU8(unzipSync(new Uint8Array(await buildDocx(empty)))["word/document.xml"] ?? new Uint8Array());
    expect(document).toContain("Ana lives by the sea.");
    expect(document).not.toContain("<w:pageBreakBefore/>");
  });

  test("Contents uses saved chapter and back-section order, plain runs and manuscript typography", async () => {
    const source = detail({
      ...NO_MATTER,
      sections: [
        { ...MATTER.sections[4], title: " Back \t\u2028 Notes \u0085 東京 " },
        { ...MATTER.sections[3], text: "Front marker." },
        { ...MATTER.sections[5], title: "" },
        { ...MATTER.sections[4], id: "mat_exp00007", title: "Contents", text: "Back Contents marker." }
      ]
    });
    Object.assign(source.book.settings.manuscript, {
      bodyFont: "Georgia", bodyFontSize: 13, chapterTitleAlignment: "Center", lineSpacing: "1.5", firstLineIndent: 0.25
    });
    source.chapters = [
      chapter("ch_word00004", "Contents", 4, "Chapter Contents marker."),
      chapter("ch_word00003", "  ", 3, "Blank title marker."),
      chapter("ch_word00002", "Café & <星> 🐚", 2, "Duplicate marker."),
      chapter("ch_word00001", " Café\t \r\n&  <星>\u2029 🐚 ", 1, "First chapter marker.")
    ];
    const xml = await wordXml(source);
    const paragraphs = parseWord(xml)["w:p"] ?? [];
    const texts = paragraphs.map(paragraphText);
    const start = texts.indexOf("Front marker.") + 1;
    const firstBody = texts.indexOf("First chapter marker.");
    expect(start).toBeGreaterThan(0);
    const block = paragraphs.slice(start, firstBody - 1);
    expect(block.map(paragraphText)).toEqual([
      "Contents", "Café & <星> 🐚", "Café & <星> 🐚", "Chapter 3", "Contents",
      "Back Notes 東京", "About the author", "Contents"
    ]);
    const [heading, ...entries] = block;
    assert(heading);
    expect(heading["w:pPr"]).toMatchObject({
      "w:pStyle": { "@_w:val": "Heading1" }, "w:jc": { "@_w:val": "center" },
      "w:spacing": { "@_w:after": "240" }
    });
    expect(heading["w:pPr"]).toHaveProperty("w:keepNext");
    expect(heading["w:pPr"]).toHaveProperty("w:pageBreakBefore");
    const headingRun = heading["w:r"]?.[0]?.["w:rPr"];
    expect(headingRun).toMatchObject({
      "w:rFonts": { "@_w:ascii": "Georgia" }, "w:sz": { "@_w:val": "36" }
    });
    expect(headingRun).toEqual(paragraphs[firstBody - 1]?.["w:r"]?.[0]?.["w:rPr"]);
    for (const entry of entries) {
      expect(entry["w:pPr"]).toEqual({
        "w:jc": { "@_w:val": "left" },
        "w:spacing": { "@_w:line": "360", "@_w:lineRule": "auto", "@_w:after": "0" },
        "w:ind": { "@_w:firstLine": "0" }
      });
      expect(entry["w:r"]).toHaveLength(1);
      expect(Object.keys(entry["w:r"]?.[0] ?? {}).sort()).toEqual(["w:rPr", "w:t"]);
      expect(entry["w:r"]?.[0]?.["w:rPr"]).toMatchObject({
        "w:rFonts": { "@_w:ascii": "Georgia" }, "w:sz": { "@_w:val": "26" }
      });
      expect(entry["w:hyperlink"]).toBeUndefined();
    }
    expect(xml).not.toMatch(/<w:(?:hyperlink|fldSimple|fldChar|instrText)\b/);
    expect(paragraphs[firstBody - 1]?.["w:pPr"]).toHaveProperty("w:pageBreakBefore");
    expect(texts.slice(firstBody)).toContain("Chapter Contents marker.");
    expect(texts.slice(firstBody)).toContain("Back Contents marker.");
  });

  test.each([
    ["title and chapters", { ...NO_MATTER, author: "Ana" }, true, ["The Salt Road", "Ana", "Contents", "The Door", "The Gate"], 2, false, true],
    ["chapters only", { ...NO_MATTER, titlePage: false }, true, ["Contents", "The Door", "The Gate"], 0, false, true],
    ["only back matter", { ...NO_MATTER, titlePage: false, sections: [MATTER.sections[5]] }, false, ["Contents", "About the author"], 0, false, true],
    ["front matter only", { ...NO_MATTER, titlePage: false, sections: [MATTER.sections[3]] }, false, ["Foreword", "Read slowly.", "Contents"], 2, true, false],
    ["only title page", { ...NO_MATTER, author: "Ana" }, false, ["The Salt Road", "Ana", "Contents"], 2, false, false],
    ["no title page or entries", { ...NO_MATTER, titlePage: false }, false, ["Contents"], 0, false, false]
  ] as const)("%s places the requested heading and preserves the disabled layout", async (_name, matter, withChapters, prefix, headingIndex, pageBreak, keepNext) => {
    const enabled = detail(matter);
    if (!withChapters) enabled.chapters = [];
    const xml = await wordXml(enabled);
    const paragraphs = parseWord(xml)["w:p"] ?? [];
    expect(paragraphs.map(paragraphText).filter(Boolean).slice(0, prefix.length)).toEqual([...prefix]);
    const heading = paragraphs.filter((p) => paragraphText(p) !== "")[headingIndex];
    assert(heading);
    expect(heading["w:pPr"]).toMatchObject({ "w:pStyle": { "@_w:val": "Heading1" } });
    expect(Object.hasOwn(heading["w:pPr"] ?? {}, "w:pageBreakBefore")).toBe(pageBreak);
    expect(Object.hasOwn(heading["w:pPr"] ?? {}, "w:keepNext")).toBe(keepNext);
    expect(xml).not.toContain("<w:br");
    if (headingIndex === 0) expect(paragraphs[0]).toBe(heading);
    const nextBody = paragraphs[paragraphs.indexOf(heading) + prefix.length - headingIndex];
    if (keepNext) expect(nextBody?.["w:pPr"]).toHaveProperty("w:pageBreakBefore");
    else expect(nextBody).toBeUndefined();
    const disabled = { ...enabled, book: detail(matter, false).book };
    expect((parseWord(await wordXml(disabled))["w:p"] ?? []).map(paragraphText)).not.toContain("Contents");
  });

  test("generated labels replace lone surrogates and fall back after filtering forbidden XML characters", async () => {
    const source = detail({ ...NO_MATTER, titlePage: false, sections: [
      { ...MATTER.sections[5], title: "\u0007" },
      { ...MATTER.sections[4], title: "Back \udc00 🐚" }
    ] });
    source.chapters = [
      chapter("ch_word00001", "Chapter \ud800 🐚", 1, "Body A."),
      chapter("ch_word00002", "\u0007", 2, "Body B.")
    ];
    const xml = await wordXml(source);
    const beforeBody = xml.slice(xml.indexOf("<w:body>"), xml.indexOf("Body A."));
    const generated = [...beforeBody.matchAll(/<w:t xml:space="preserve">([^<]*)<\/w:t>/g)]
      .slice(0, 5).map((match) => match[1]);
    expect(generated).toEqual(["Contents", "Chapter � 🐚", "Chapter 2", "About the author", "Back � 🐚"]);
  });
});

describe("PDF", () => {
  test("prints the title page, front matter, contents, chapters and back matter in order", () => {
    const html = buildManuscriptHtml(detail(MATTER));
    inOrder(html, ['class="title-page generated"', 'id="front-1"', 'id="front-4"', 'class="contents"', 'id="chapter-1"', 'id="chapter-2"', 'id="back-1"', 'id="back-2"']);
    // Without a contents page, so each name appears once.
    const plain = buildManuscriptHtml(detail(MATTER, false));
    inOrder(plain.slice(plain.indexOf("<body>")), ORDER);
    expect(html).toContain('<p class="book-author">Ana Reyes</p>');
    expect(html).toContain("The sea is patient &amp; &lt;deep&gt;.");
    expect(html).toContain('<li><a href="#back-2">About the author</a></li>');
    expect(html).toContain(".book-author {");
    expect(html).toContain(".title-page.generated {");
    expect(html).not.toContain("A premise that stays off");
    expect(html).not.toContain("The old record");
    expect(XMLValidator.validate(html.replace("<!DOCTYPE html>", ""))).toBe(true);
  });
});

describe("EPUB", () => {
  const files = unzipSync(buildEpub(detail(MATTER)));
  const text = (name: string): string => strFromU8(files[name] ?? new Uint8Array());

  test("each section is its own XHTML document with its semantics, in the spine and navigation in order", () => {
    const opf = text("EPUB/package.opf");
    const spine = [...opf.matchAll(/<itemref idref="([^"]+)"\/>/g)].map((match) => match[1]);
    expect(spine).toEqual(["title-page", "front-01", "front-02", "front-03", "front-04", "nav", "chapter-001", "chapter-002", "back-01", "back-02"]);
    const nav = [...text("EPUB/nav.xhtml").matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((match) => `${match[1]} ${match[2]}`);
    expect(nav).toEqual([
      "title.xhtml The Salt Road",
      "front-01.xhtml Copyright",
      "front-02.xhtml Dedication",
      "front-03.xhtml Epigraph",
      "front-04.xhtml Foreword",
      "chapter-001.xhtml The Door",
      "chapter-002.xhtml The Gate",
      "back-01.xhtml Acknowledgements",
      "back-02.xhtml About the author"
    ]);
    expect(text("EPUB/title.xhtml")).toContain('<p class="book-author">Ana Reyes</p>');
    expect(text("EPUB/front-01.xhtml")).toContain('epub:type="copyright-page"');
    expect(text("EPUB/front-02.xhtml")).toContain('epub:type="dedication"');
    expect(text("EPUB/front-03.xhtml")).toContain('epub:type="epigraph"');
    expect(text("EPUB/front-04.xhtml")).toContain('epub:type="frontmatter"');
    expect(text("EPUB/back-01.xhtml")).toContain('epub:type="acknowledgments"');
    expect(text("EPUB/back-02.xhtml")).toContain('epub:type="backmatter"');
    expect(text("EPUB/front-02.xhtml")).not.toContain("<h1");
    expect(text("EPUB/back-02.xhtml")).toContain('<h1 class="chapter-title">About the author</h1>');
    expect(opf).toContain("<dc:creator>Ana Reyes</dc:creator>");
    expect(text("EPUB/styles.css")).toContain(".book-author {");
    for (const [name, bytes] of Object.entries(files)) {
      if (name.endsWith(".xhtml")) expect({ name, valid: XMLValidator.validate(strFromU8(bytes)) }).toEqual({ name, valid: true });
    }
    const everything = Object.values(files).map((bytes) => strFromU8(bytes)).join("\n");
    expect(everything).not.toContain("The old record");
    // The description stays the e-book's metadata; it leaves only the title page.
    expect(text("EPUB/title.xhtml")).not.toContain("A premise that stays off");
    expect(opf).toContain("<dc:description>A premise that stays off a generated title page.</dc:description>");
  });

  test("the same book gives the same bytes, and the reading order is never empty", () => {
    expect(buildEpub(detail(MATTER))).toEqual(buildEpub(detail(MATTER)));
    const bare = unzipSync(buildEpub({ ...detail({ ...NO_MATTER, titlePage: false, author: "Ana" }), chapters: [] }));
    expect(strFromU8(bare["EPUB/package.opf"] ?? new Uint8Array())).toContain('<itemref idref="title-page"/>');
  });
});

describe("Markdown", () => {
  test("lists the title page, front matter, chapters and back matter under their headings", () => {
    const markdown = buildMarkdown(detail(MATTER));
    expect(markdown.startsWith("# The Salt Road\n\n_A tidewater tale_\n\nAna Reyes\n\n## Copyright\n\nCopyright © 2026 Ana Reyes\nAll rights reserved.\n\n## Dedication\n\nFor those who wait.")).toBe(true);
    inOrder(markdown, ["## Epigraph", "## Foreword", "## The Door", "## The Gate", "## Acknowledgements", "## About the author"]);
    expect(markdown.endsWith("## About the author\n\nAna lives by the sea.\n")).toBe(true);
    expect(markdown).not.toContain("The old record");
    expect(buildMarkdown(detail({ ...MATTER, titlePage: false })).startsWith("## Copyright")).toBe(true);
  });
});

describe("matter that changes nothing, and matter that cannot be read", () => {
  test("empty matter exports exactly as no matter", async () => {
    for (const book of noMatterBooks()) {
      const golden = JSON.parse(readFileSync(join(GOLDEN_DIR, `${book.name}.json`), "utf8")) as NoMatterOutput;
      const withEmpty = { ...book, detail: { ...book.detail, book: { ...book.detail.book, matter: { ...NO_MATTER, version: 7 } } } };
      const actual = await renderNoMatter(withEmpty);
      expect({ name: book.name, docx: actual.docx, epub: actual.epub, markdown: actual.markdown, html: actual.pdfHtml }).toEqual({
        name: book.name,
        docx: golden.docx,
        epub: golden.epub,
        markdown: golden.markdown,
        html: golden.pdfHtml
      });
    }
  });

  test("every export stops with a plain reason instead of leaving the matter out", async () => {
    const broken = detail({ sections: [{ id: "mat_broken01", kind: "foreword", position: "front" }] });
    const attempts: Array<() => unknown> = [() => buildMarkdown(broken), () => buildManuscriptHtml(broken), () => buildEpub(broken)];
    for (const attempt of attempts) {
      expect(attempt).toThrow(LibraryError);
      expect(attempt).toThrow(/front and back matter in book.json could not be read, so nothing was exported/);
    }
    await expect(buildDocx(broken)).rejects.toThrow(/could not be read/);
  });
});
