import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chapterToolCatalog, createChapterTools } from "../src/main/agent/tools";
import { buildPrompt } from "../src/main/agent/prompt";
import { Library } from "../src/main/library/store";
import { bookSchema, chapterMetaSchema, type Chapter } from "@ai-book-studio/core/schema";

/**
 * Spec 002 FR-022: every tool enforces its own stated limit in one place, and the
 * prompt and tool descriptions state exactly those limits and no others.
 *
 * Tool descriptions interpolate the enforced constants and the JSON Schema the
 * model receives carries every exact bound, so the prose agrees by
 * construction - these tests pin that contract three ways: every stated limit
 * phrase resolves to an enforced input maximum or a proven execute cap, the
 * execute caps the schema cannot see are proven at and past their boundaries, and
 * the system prompt policy sections state no numeric limits of their own.
 */

/** The phrasings the tool texts use for limits (anything else is prose, not a stated limit). */
const LIMIT_PHRASE = /(?:at most|up to)\s+([\d,]+)|([\d,]+)\s+characters or less/gi;

function statedLimitNumbers(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(LIMIT_PHRASE)) {
    found.push(Number((match[1] ?? match[2] ?? "").replace(/,/g, "")));
  }
  return found;
}

/** Every `maximum`/`maxLength` the tool's JSON Schema input enforces. */
function enforcedMaxima(schema: unknown): number[] {
  const found: number[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    if (typeof record["maximum"] === "number") found.push(record["maximum"]);
    if (typeof record["maxLength"] === "number") found.push(record["maxLength"]);
    for (const value of Object.values(record)) visit(value);
  };
  visit(schema);
  return found;
}

/**
 * Result and cross-field caps enforced in `execute` rather than the input schema.
 * Each entry is proven by a boundary/truncation test below; stating a cap here
 * without proving it there (or vice versa) fails the suite.
 */
const EXECUTE_ENFORCED_MAXIMA: Record<string, number[]> = {
  table_of_contents: [2_000, 240, 200, 1_200_000],
  read_chapter: [120, 16_384],
  find_in_chapter: [200],
  find_in_chapters: [200]
};

/** The tool text plus every input property description. */
function toolTexts(description: string, schema: unknown): string {
  const texts = [description];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    if (typeof record["description"] === "string") texts.push(record["description"]);
    for (const value of Object.values(record)) visit(value);
  };
  visit(schema);
  return texts.join("\n");
}

const cleanups: string[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("tool limits contract", () => {
  test("every stated limit is enforced by the input schema or a proven execute cap", () => {
    const catalog = chapterToolCatalog();
    expect(catalog.length).toBeGreaterThan(0);
    for (const tool of catalog) {
      // The JSON Schema the model receives carries every exact bound, so prose
      // only restates the planning limits — but anything it states must hold.
      const enforced = [...enforcedMaxima(tool.inputSchema), ...(EXECUTE_ENFORCED_MAXIMA[tool.name] ?? [])];
      for (const stated of statedLimitNumbers(toolTexts(tool.description, tool.inputSchema))) {
        expect(enforced.includes(stated), `${tool.name} states a limit of ${stated} it does not enforce`).toBe(true);
      }
    }
  });

  test("the stated 200-match caps truncate instead of returning everything", async () => {
    const root = await mkdtemp(join(tmpdir(), "studio-limits-"));
    cleanups.push(root);
    const library = await Library.open(root);
    const book = await library.createBook({ title: "The Salt Road", description: "A keeper keeps light." });
    const lines = Array.from({ length: 205 }, (_, index) => `needle line ${index}`);
    const chapter = await library.createChapter(book.id, { title: "Haystack", content: `${lines.join("\n")}\n` });
    const tools = createChapterTools(library, book.id) as unknown as Record<
      string,
      { execute?: (input: unknown, options?: unknown) => Promise<unknown> }
    >;
    const run = async (name: string, input: unknown): Promise<Record<string, unknown>> => {
      const execute = tools[name]?.execute;
      if (!execute) throw new Error(`${name} has no handler`);
      return (await execute(input, {})) as Record<string, unknown>;
    };

    const [findCap] = EXECUTE_ENFORCED_MAXIMA["find_in_chapter"] ?? [];
    const [searchCap] = EXECUTE_ENFORCED_MAXIMA["find_in_chapters"] ?? [];
    if (findCap === undefined || searchCap === undefined) throw new Error("Execute caps must be listed with their tests.");
    const single = await run("find_in_chapter", { chapterId: chapter.id, query: "needle" });
    expect(single["ok"]).toBe(true);
    expect((single["matches"] as unknown[]).length).toBe(findCap);
    expect(single["total"]).toBe(205);
    expect(single["truncated"]).toBe(true);

    const all = await run("find_in_chapters", { query: "needle" });
    expect(all["ok"]).toBe(true);
    expect((all["matches"] as unknown[]).length).toBe(searchCap);
    expect(all["truncated"]).toBe(true);
    expect(all["message"]).toMatch(new RegExp(`${searchCap}\\+ matches`));
  });

  test("the stated chapter excerpt caps are enforced at and past both boundaries without partial or full fallback", async () => {
    const [lineCap, unitCap] = EXECUTE_ENFORCED_MAXIMA["read_chapter"] ?? [];
    if (lineCap === undefined || unitCap === undefined) throw new Error("Excerpt execute caps must be listed with their tests.");
    const read = chapterToolCatalog().find((tool) => tool.name === "read_chapter");
    // The generic phrase parser recognizes the leading “at most” number; pin
    // the second conjunct too without weakening the generic numeric contract.
    expect(read?.description).toContain(`at most ${lineCap} lines and ${unitCap} UTF-16 units`);
    const root = await mkdtemp(join(tmpdir(), "studio-limits-excerpt-"));
    cleanups.push(root);
    const library = await Library.open(root);
    const book = await library.createBook({ title: "Synthetic excerpt limits" });
    const shortLines = "line\n".repeat(lineCap + 1);
    const exactLine = "x".repeat(unitCap - 3) + "🌊\n";
    const longLine = "x".repeat(unitCap - 2) + "🐋\n";
    const chapter = await library.createChapter(book.id, { title: "Boundaries", content: shortLines + exactLine + longLine });
    const before = await library.readChapter(book.id, chapter.id);
    const tools = createChapterTools(library, book.id) as unknown as Record<
      string,
      { execute?: (input: unknown, options?: unknown) => Promise<unknown> }
    >;
    const run = async (startLine: number, endLine: number): Promise<Record<string, unknown>> => {
      const execute = tools["read_chapter"]?.execute;
      if (!execute) throw new Error("read_chapter has no handler");
      return (await execute({ chapterId: chapter.id, lineRange: { startLine, endLine } }, {})) as Record<string, unknown>;
    };

    const exactLines = await run(1, lineCap);
    expect(exactLines["ok"]).toBe(true);
    expect(exactLines["fullChapter"]).toBe(false);
    expect(exactLines["excerpt"]).toBe("line\n".repeat(lineCap));
    expect(exactLines["text"]).toBeUndefined();
    const overLines = await run(1, lineCap + 1);
    expect(overLines).toEqual({ ok: false, message: `Choose a valid inclusive line range of at most ${lineCap} lines.` });

    const exactUnits = await run(lineCap + 2, lineCap + 2);
    expect(exactLine.length).toBe(unitCap);
    expect(exactUnits["ok"]).toBe(true);
    expect(exactUnits["fullChapter"]).toBe(false);
    expect(exactUnits["excerpt"]).toBe(exactLine);
    expect(exactUnits["text"]).toBeUndefined();
    const overUnits = await run(lineCap + 3, lineCap + 3);
    expect(longLine.length).toBe(unitCap + 1);
    expect(overUnits).toEqual({
      ok: false, message: `That line range exceeds ${unitCap} UTF-16 units. Choose a smaller range; no excerpt was returned.`
    });
    const reopened = await Library.open(root);
    expect(await reopened.readChapter(book.id, chapter.id)).toEqual(before);
  });

  test("chapter listing pages enforce every stated metadata, row and projection bound on the actual tool handler", async () => {
    const [listCap, titleCap, idCap, projectionCap] = EXECUTE_ENFORCED_MAXIMA["table_of_contents"] ?? [];
    if (listCap === undefined || titleCap === undefined || idCap === undefined || projectionCap === undefined) {
      throw new Error("Listing execute caps must be listed with their tests.");
    }
    const descriptor = chapterToolCatalog().find((tool) => tool.name === "table_of_contents");
    expect(descriptor?.tier).toBe("read");
    expect(statedLimitNumbers(descriptor?.description ?? "")).toEqual([50, listCap, titleCap, idCap, projectionCap]);
    expect(descriptor?.inputSchema).toMatchObject({
      type: "object",
      properties: { page: { type: "object", required: ["start", "limit"],
        properties: { start: { type: "integer", minimum: 0, maximum: listCap },
          limit: { type: "integer", minimum: 1, maximum: 50 } } } }
    });
    const root = await mkdtemp(join(tmpdir(), "studio-limits-listing-"));
    cleanups.push(root);
    const library = await Library.open(root);
    const book = await library.createBook({ title: "Synthetic listing" });
    await library.createChapter(book.id, { title: "Chapter", content: "two words.\n" });
    const detail = await library.readBook(book.id);
    const source = detail.chapters[0];
    if (!source) throw new Error("Missing synthetic chapter");
    const maxTitle = "x".repeat(titleCap - 2) + "🌊";
    const maxId = (index: number) => `ch_${String(index).padStart(idCap - 3, "0")}`;
    // A bounded synthetic readBook response tests the production handler limits
    // without creating thousands of physical chapters. Duplicate order is valid
    // and must retain the returned logical order rather than be resorted.
    const rows = Array.from({ length: listCap }, (_, index) => ({
      ...source, id: maxId(index), title: maxTitle, order: 1
    }));
    const firstRow = rows[0], secondRow = rows[1];
    if (!firstRow || !secondRow) throw new Error("Need two synthetic listing rows");
    const listing = { ...detail, book: { ...detail.book, title: maxTitle }, chapters: rows };
    const read = spyOn(library, "readBook").mockResolvedValue(listing);
    const tools = createChapterTools(library, book.id) as unknown as Record<
      string,
      { execute?: (input: unknown, options?: unknown) => Promise<unknown> }
    >;
    const run = async (page: unknown): Promise<Record<string, unknown>> => {
      const execute = tools["table_of_contents"]?.execute;
      if (!execute) throw new Error("table_of_contents has no handler");
      return (await execute({ page }, {})) as Record<string, unknown>;
    };
    const unavailable = { ok: false, message: "The current chapter listing is unreadable or exceeds paging safety limits. No page was returned." };
    const fields = ({ id, title, order, wordCount, version, hash }: Chapter) => ({ id, title, order, wordCount, version, fileHash: hash });
    const projectionLength = (chapters: Chapter[]) => JSON.stringify([
      "table-of-contents-page-v1", listing.book.id, listing.book.title, chapters.map(fields)
    ]).length;
    try {
      const first = await run({ start: 0, limit: 50 });
      expect(maxTitle.length).toBe(titleCap);
      expect(maxId(0).length).toBe(idCap);
      expect(first["ok"]).toBe(true);
      expect(first["fullTableOfContents"]).toBe(false);
      expect(first["chapterPage"]).toMatchObject({ total: listCap, nextStart: 50, endExclusive: 50, rows: rows.slice(0, 50).map(fields) });
      expect(first["outline"]).toBeUndefined();
      expect(await run({ start: 0, limit: 51 })).toEqual({ ok: false, message: "Choose a valid chapter page; continuing requires its listing fingerprint." });

      for (const chapters of [
        [...rows, { ...source, id: maxId(listCap) }],
        [{ ...firstRow, title: maxTitle + "x" }],
        [{ ...firstRow, id: maxId(0) + "x" }],
        [firstRow, firstRow],
        [{ ...firstRow, order: 2 }, secondRow]
      ]) {
        read.mockResolvedValue({ ...listing, chapters });
        expect(await run({ start: 0, limit: 1 })).toEqual(unavailable);
      }
      read.mockResolvedValue({ ...listing, book: { ...listing.book, title: maxTitle + "x" } });
      expect(await run({ start: 0, limit: 1 })).toEqual(unavailable);
      read.mockResolvedValue({ ...listing, book: { ...listing.book, id: "book_foreign000001" } });
      expect(await run({ start: 0, limit: 1 })).toEqual(unavailable);
      read.mockResolvedValue({ ...listing, chapterReadIssues: [{ fileName: "synthetic.md", order: 1, reason: "invalid-format" }] });
      expect(await run({ start: 0, limit: 1 })).toEqual(unavailable);

      // Per-row limits alone do not bound escaping. Grow the exact serialized
      // UTF-16 projection to the boundary with five-unit and one-unit escapes
      // while preserving each title's length and the supplementary scalar.
      let remaining = projectionCap - projectionLength(rows);
      expect(remaining).toBeGreaterThan(0);
      const exactProjection = rows.map((row) => {
        const wide = Math.min(titleCap - 2, Math.floor(remaining / 5));
        remaining -= wide * 5;
        const narrow = remaining > 0 && remaining < 5 ? Math.min(titleCap - 2 - wide, remaining) : 0;
        remaining -= narrow;
        return { ...row, title: "\u0001".repeat(wide) + '"'.repeat(narrow) + row.title.slice(wide + narrow) };
      });
      expect(remaining).toBe(0);
      expect(projectionLength(exactProjection)).toBe(projectionCap);
      read.mockResolvedValue({ ...listing, chapters: exactProjection });
      const exact = await run({ start: 0, limit: 1 });
      expect(exact["ok"]).toBe(true);
      expect(exact["chapterPage"]).toMatchObject({ total: listCap, rows: exactProjection.slice(0, 1).map(fields) });
      const overflow = exactProjection.map((row, index) => index === exactProjection.length - 1
        ? { ...row, title: '"' + row.title.slice(1) } : row);
      expect(projectionLength(overflow)).toBe(projectionCap + 1);
      read.mockResolvedValue({ ...listing, chapters: overflow });
      expect(await run({ start: 0, limit: 1 })).toEqual(unavailable);
    } finally {
      read.mockRestore();
    }
    const reopened = await Library.open(root);
    expect(await reopened.readBook(book.id)).toEqual(detail);
  });

  test("the system prompt states no numeric limits of its own", () => {
    const book = bookSchema.parse({
      id: "book_limits000001",
      title: "The Salt Road",
      createdAt: "2026-11-02T00:00:00.000Z",
      updatedAt: "2026-11-02T00:00:00.000Z"
    });
    const chapter = (id: string, title: string, order: number): Chapter => ({
      ...chapterMetaSchema.parse({
        id,
        title,
        order,
        createdAt: "2026-11-02T00:00:00.000Z",
        updatedAt: "2026-11-02T00:00:00.000Z"
      }),
      content: "The hall was cold.\n",
      path: `000${order}-chapter.md`,
      wordCount: 4,
      hash: order.toString().repeat(64).slice(0, 64)
    });
    const { sections } = buildPrompt({
      book,
      chapters: [chapter("ch_limits000001", "The Door", 1), chapter("ch_limits000002", "The Gate", 2)],
      activeChapter: null
    });
    const policy = sections
      .filter((section) => section.id === "instructions" || section.id === "guard")
      .map((section) => section.text)
      .join("\n");
    expect(policy.length).toBeGreaterThan(0);
    expect(statedLimitNumbers(policy)).toEqual([]);
  });
});
