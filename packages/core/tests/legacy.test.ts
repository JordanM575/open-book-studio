import { describe, expect, test } from "bun:test";
import { LEGACY_APP_ID, LegacyImportError, parseLegacyExport } from "../src/legacy";

/**
 * Spec 003 T002 / FR-002: the old app's marker and schema version are checked on
 * every input, before the export's shape is recognised or any book is mapped.
 * These are pure tests: parsing never touches a library or the file on disk.
 */

function marked(value: Record<string, unknown>): Record<string, unknown> {
  return { app: LEGACY_APP_ID, version: 1, ...value };
}

function refuses(value: unknown, reason: RegExp): void {
  try {
    parseLegacyExport(value);
    throw new Error("expected parseLegacyExport to refuse the input");
  } catch (error) {
    expect(error).toBeInstanceOf(LegacyImportError);
    expect((error as LegacyImportError).message).toMatch(reason);
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("legacy export identity", () => {
  test("accepts all three real export shapes when marker and version are present", () => {
    const wrapped = marked({ books: [{ title: "Wrapped", manuscript: "Text." }] });
    expect(parseLegacyExport(wrapped).books.map((book) => book.title)).toEqual(["Wrapped"]);

    const bareState = marked({ books: [{ title: "Bare", scenes: [{ title: "One", draftContent: "Text." }] }] });
    expect(parseLegacyExport(bareState).books.map((book) => book.title)).toEqual(["Bare"]);

    const singleBook = marked({ title: "Single", manuscript: "Text." });
    expect(parseLegacyExport(singleBook).books.map((book) => book.title)).toEqual(["Single"]);
  });

  test("accepts a frozen input without mutating the export", () => {
    const input = deepFreeze(
      marked({
        exportedAt: "2026-01-02T03:04:05.000Z",
        books: [{ title: "Untouched", manuscript: "Line one.\nLine two." }]
      })
    );
    const before = structuredClone(input);
    const parsed = parseLegacyExport(input);
    expect(parsed.books[0]?.title).toBe("Untouched");
    expect(parsed.exportedAt).toBe("2026-01-02T03:04:05.000Z");
    expect(input).toEqual(before);
  });

  test("refuses a file with no app marker before recognising its books", () => {
    refuses({ books: [{ title: "Unmarked", manuscript: "Text." }] }, /no recognised old-app marker/i);
    refuses({ version: 1, books: [] }, /no recognised old-app marker/i);
    refuses({ app: "", version: 1, books: [] }, /no recognised old-app marker/i);
    refuses({ app: 42, version: 1, books: [] }, /no recognised old-app marker/i);
  });

  test("refuses another app's marker even when the rest looks like a backup", () => {
    refuses({ app: "another-app", version: 1, books: [{ title: "Foreign", manuscript: "Text." }] }, /another app/i);
  });

  test("checks the marker before the version", () => {
    refuses({ app: "another-app", version: 99, books: [] }, /another app/i);
  });

  test("refuses a missing or unusable schema version", () => {
    refuses({ app: LEGACY_APP_ID, books: [{ title: "No version", manuscript: "Text." }] }, /no recognised schema version/i);
    refuses({ app: LEGACY_APP_ID, version: "1", books: [] }, /no recognised schema version/i);
    refuses({ app: LEGACY_APP_ID, version: 1.5, books: [] }, /no recognised schema version/i);
    refuses({ app: LEGACY_APP_ID, version: 0, books: [] }, /no recognised schema version/i);
    refuses({ app: LEGACY_APP_ID, version: -1, books: [] }, /no recognised schema version/i);
    refuses({ app: LEGACY_APP_ID, version: Number.NaN, books: [] }, /no recognised schema version/i);
  });

  test("refuses a newer schema version so the importer is not guessed", () => {
    refuses({ app: LEGACY_APP_ID, version: 2, books: [{ title: "Future", manuscript: "Text." }] }, /newer version/i);
  });

  test("refuses a non-object file with a plain message", () => {
    refuses("not json", /not a backup/i);
    refuses(null, /not a backup/i);
  });
});
