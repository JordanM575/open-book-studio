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

describe("legacy damaged-book salvage", () => {
  test("passes over a damaged second book and records the book skip", () => {
    const damaged = marked({
      books: [
        { title: "The Salt Road", manuscript: "Mara crosses the salt road." },
        { description: "No title on this one.", manuscript: "Lost words." }
      ]
    });
    const parsed = parseLegacyExport(damaged);
    expect(parsed.books.map((book) => book.title)).toEqual(["The Salt Road"]);
    expect(parsed.skipped).toEqual([{ kind: "book", index: 1, field: "title" }]);

    const validOnly = parseLegacyExport(
      marked({ books: [{ title: "The Salt Road", manuscript: "Mara crosses the salt road." }] })
    );
    expect(parsed.books[0]).toEqual(validOnly.books[0]);
  });

  test("salvages valid scenes in order and records each damaged scene", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          {
            title: "The Salt Road",
            scenes: [
              { title: "The Door", draftContent: "The hall was cold.", keptAside: "unknown fields survive" },
              { title: "The Storm", draftContent: 42 },
              { title: "The Gate", draftContent: "Morning came slowly." }
            ]
          }
        ]
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["The Salt Road"]);
    expect(parsed.books[0]?.scenes?.map((scene) => scene.title)).toEqual(["The Door", "The Gate"]);
    expect((parsed.books[0]?.scenes?.[0] as Record<string, unknown> | undefined)?.keptAside).toBe(
      "unknown fields survive"
    );
    expect(parsed.skipped).toEqual([
      {
        kind: "scene",
        bookIndex: 0,
        bookTitle: "The Salt Road",
        sceneIndex: 1,
        title: "The Storm",
        field: "draftContent"
      }
    ]);
  });

  test("skips the whole book when the damage is outside its scenes", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { title: "The Salt Road", manuscript: "Mara crosses the salt road." },
          {
            title: "The Sunken Bell",
            genres: "not an array",
            scenes: [{ title: "The Dive", draftContent: "Down they went." }]
          }
        ]
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["The Salt Road"]);
    expect(parsed.skipped).toEqual([{ kind: "book", index: 1, title: "The Sunken Bell", field: "genres" }]);
  });

  test("names the decisive non-scene field when scenes and the book are both damaged", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { title: "The Salt Road", manuscript: "Mara crosses the salt road." },
          {
            title: "The Sunken Bell",
            scenes: [{ title: "The Dive", draftContent: 7 }],
            characters: "not an array"
          }
        ]
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["The Salt Road"]);
    // The full parse would name scenes.0.draftContent first; the scenes-removed
    // parse names the field that actually decided the book skip.
    expect(parsed.skipped).toEqual([{ kind: "book", index: 1, title: "The Sunken Bell", field: "characters" }]);
  });

  test("skips non-record candidates with an unknown field and no title", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ title: "The Salt Road", manuscript: "Mara crosses the salt road." }, ["nope"], null]
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["The Salt Road"]);
    expect(parsed.skipped).toEqual([
      { kind: "book", index: 1, field: "unknown field" },
      { kind: "book", index: 2, field: "unknown field" }
    ]);
    for (const skip of parsed.skipped) {
      expect("title" in skip).toBe(false);
    }
  });

  test("skips a book whose scenes are present but not an array", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { title: "The Salt Road", manuscript: "Mara crosses the salt road." },
          { title: "The Sunken Bell", scenes: "lots" }
        ]
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["The Salt Road"]);
    expect(parsed.skipped).toEqual([{ kind: "book", index: 1, title: "The Sunken Bell", field: "scenes" }]);
  });

  test("treats null scenes as empty, not damage", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { title: "The Salt Road", manuscript: "Mara crosses the salt road." },
          { title: "The Sunken Bell", scenes: null, manuscript: "A new shore." }
        ]
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["The Salt Road", "The Sunken Bell"]);
    expect(parsed.books[1]?.scenes ?? []).toEqual([]);
    expect(parsed.skipped).toEqual([]);
  });

  test("refuses a backup where every recognised book is damaged", () => {
    refuses(
      marked({ books: [{ title: "" }, { title: "The Sunken Bell", genres: 7 }] }),
      /^Every book in this backup is damaged, so nothing was imported\.$/
    );
  });

  test("keeps the empty, unrecognised and identity refusals ahead of salvage", () => {
    refuses(marked({ books: [] }), /^This backup does not contain any books\.$/);
    refuses(
      marked({ manuscript: "A book with no title key." }),
      /^This file does not contain any books this importer recognises\.$/
    );
    refuses(
      marked({ title: 7, manuscript: "A book with a non-string title." }),
      /^This file does not contain any books this importer recognises\.$/
    );
    refuses({ app: "another-app", version: 1, books: [{ title: "" }] }, /another app/i);
    refuses({ app: LEGACY_APP_ID, version: 2, books: [{ title: "" }] }, /newer version/i);
  });

  test("salvages a damaged scene in a single-book export", () => {
    const parsed = parseLegacyExport(
      marked({
        title: "Solo",
        scenes: [
          { title: "The Door", draftContent: "The hall was cold." },
          { title: "The Storm", draftContent: 9 }
        ]
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["Solo"]);
    expect(parsed.books[0]?.scenes?.map((scene) => scene.title)).toEqual(["The Door"]);
    expect(parsed.skipped).toEqual([
      {
        kind: "scene",
        bookIndex: 0,
        bookTitle: "Solo",
        sceneIndex: 1,
        title: "The Storm",
        field: "draftContent"
      }
    ]);
  });

  test("refuses a single-book export with book-level damage as all damaged", () => {
    refuses(
      marked({ title: "", manuscript: "Recognised by shape, damaged as a book." }),
      /^Every book in this backup is damaged, so nothing was imported\.$/
    );
  });

  test("records no skips for a clean export", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { title: "The Salt Road", manuscript: "Mara crosses the salt road." },
          {
            title: "The Sunken Bell",
            scenes: [{ title: "The Dive", draftContent: "Down they went." }]
          }
        ]
      })
    );
    expect(parsed.skipped).toEqual([]);
    expect(parsed.books.map((book) => book.title)).toEqual(["The Salt Road", "The Sunken Bell"]);
    expect(parsed.books[1]?.scenes?.map((scene) => scene.title)).toEqual(["The Dive"]);
  });

  test("skip records carry no source field values", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { title: "The Salt Road", manuscript: "Mara crosses the salt road." },
          {
            title: "Scene damage",
            scenes: [{ title: "The Storm", draftContent: { nested: "SENTINEL_no_echo_7f3a" } }]
          },
          { title: "Book damage", outline: ["SENTINEL_no_echo_7f3a"], manuscript: "A new shore." }
        ]
      })
    );
    expect(parsed.skipped).toHaveLength(2);
    expect(JSON.stringify(parsed.skipped)).not.toContain("SENTINEL_no_echo_7f3a");
  });

  test("salvage never mutates the input", () => {
    const input = deepFreeze(
      marked({
        books: [
          { title: "The Salt Road", manuscript: "Mara crosses the salt road." },
          {
            title: "The Sunken Bell",
            scenes: [
              { title: "The Dive", draftContent: "Down they went." },
              { title: "The Storm", draftContent: 42 }
            ]
          },
          { title: "" }
        ]
      })
    );
    const before = structuredClone(input);
    const parsed = parseLegacyExport(input);
    expect(parsed.books.map((book) => book.title)).toEqual(["The Salt Road", "The Sunken Bell"]);
    expect(parsed.skipped).toHaveLength(2);
    expect(input).toEqual(before);
  });
});

describe("legacy conversation discovery", () => {
  test("attributes top-level chatState to a lone book and leaves it unmatched between two", () => {
    const solo = parseLegacyExport(
      marked({ books: [{ title: "Solo", manuscript: "Text." }], chatState: { messages: ["Earlier."] } })
    );
    expect(solo.conversations).toEqual([{ bookIndex: 0, value: { messages: ["Earlier."] }, source: "export" }]);
    expect(solo.unmatchedConversation).toBe(false);
    expect(solo.displacedBookIndices).toEqual([]);

    const pair = parseLegacyExport(
      marked({
        books: [
          { title: "Alpha", manuscript: "First." },
          { title: "Beta", manuscript: "Second." }
        ],
        chatState: { messages: ["Earlier."] }
      })
    );
    expect(pair.conversations).toEqual([]);
    expect(pair.unmatchedConversation).toBe(true);
    expect(pair.displacedBookIndices).toEqual([]);
  });

  test("finds a book-level conversation under each spelling", () => {
    for (const key of ["chatState", "conversation", "conversations", "chatHistory", "chat"]) {
      const parsed = parseLegacyExport(
        marked({ books: [{ title: "Solo", manuscript: "Text.", [key]: { kept: true } }] })
      );
      expect(parsed.conversations).toEqual([{ bookIndex: 0, value: { kept: true }, source: "book" }]);
      expect(parsed.unmatchedConversation).toBe(false);
      expect(parsed.displacedBookIndices).toEqual([]);
    }
  });

  test("treats empty conversation values as absent and keeps 0 and true verbatim", () => {
    for (const empty of [[], {}, null, "", false]) {
      const parsed = parseLegacyExport(
        marked({ books: [{ title: "Solo", manuscript: "Text.", chatState: empty }] })
      );
      expect(parsed.conversations).toEqual([]);
      expect(parsed.unmatchedConversation).toBe(false);
      expect(parsed.displacedBookIndices).toEqual([]);
    }
    for (const kept of [0, true]) {
      const parsed = parseLegacyExport(
        marked({ books: [{ title: "Solo", manuscript: "Text.", chatState: kept }] })
      );
      expect(parsed.conversations).toEqual([{ bookIndex: 0, value: kept, source: "book" }]);
      expect(parsed.unmatchedConversation).toBe(false);
    }
  });

  test("archives the first present book-level key and marks a second as displaced", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ title: "Solo", manuscript: "Text.", chat: { second: true }, chatState: { first: true } }]
      })
    );
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: { first: true }, source: "book" }]);
    expect(parsed.displacedBookIndices).toEqual([0]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("leaves two present unkeyed export values unmatched rather than first-wins", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ title: "Solo", manuscript: "Text." }],
        chatState: { first: true },
        chat: { second: true }
      })
    );
    expect(parsed.conversations).toEqual([]);
    expect(parsed.unmatchedConversation).toBe(true);
    expect(parsed.displacedBookIndices).toEqual([]);
  });

  test("discards an all-absent export record before attribution", () => {
    const dropped = parseLegacyExport(
      marked({ books: [{ title: "Solo", manuscript: "Text." }], chatState: { foo: {} } })
    );
    expect(dropped.conversations).toEqual([]);
    expect(dropped.unmatchedConversation).toBe(false);

    const kept = parseLegacyExport(
      marked({
        books: [{ title: "Solo", manuscript: "Text." }],
        chatState: { foo: {} },
        agent: { chat: { messages: ["Earlier."] } }
      })
    );
    expect(kept.conversations).toEqual([{ bookIndex: 0, value: { messages: ["Earlier."] }, source: "export" }]);
    expect(kept.unmatchedConversation).toBe(false);
  });

  test("attributes id-keyed export entries to the book each names", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { id: "alpha", title: "Alpha", manuscript: "First." },
          { id: "beta", title: "Beta", manuscript: "Second." }
        ],
        chatState: { alpha: { messages: ["Alpha words."] }, beta: { messages: ["Beta words."] } }
      })
    );
    expect(parsed.conversations).toEqual([
      { bookIndex: 0, value: { messages: ["Alpha words."] }, source: "export" },
      { bookIndex: 1, value: { messages: ["Beta words."] }, source: "export" }
    ]);
    expect(parsed.unmatchedConversation).toBe(false);
    expect(parsed.displacedBookIndices).toEqual([]);
  });

  test("never attributes through a __proto__ book id", () => {
    const raw = JSON.parse(
      `{"app":"${LEGACY_APP_ID}","version":1,"books":[{"id":"__proto__","title":"Proto","manuscript":"Text."}],"chatState":{"__proto__":{"messages":["Earlier."]}}}`
    );
    // The pin is genuine only when the entry is an own data property, which
    // JSON.parse creates; the assignment form would set no own property at all.
    expect(Object.hasOwn(raw.chatState, "__proto__")).toBe(true);
    const parsed = parseLegacyExport(raw);
    expect(parsed.conversations).toEqual([]);
    // Excluded from matching, but the key still names no book.
    expect(parsed.unmatchedConversation).toBe(true);
  });

  test("attributes a shared id to the first book only", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { id: "dup", title: "Alpha", manuscript: "First." },
          { id: "dup", title: "Beta", manuscript: "Second." }
        ],
        chatState: { dup: { messages: ["Shared words."] } }
      })
    );
    expect(parsed.conversations).toEqual([
      { bookIndex: 0, value: { messages: ["Shared words."] }, source: "export" }
    ]);
    expect(parsed.displacedBookIndices).toEqual([]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("an empty id-keyed entry archives and flags nothing", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ id: "mine", title: "Solo", manuscript: "Text." }],
        chatState: { mine: {} }
      })
    );
    expect(parsed.conversations).toEqual([]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("a mixed id-keyed record archives its match and flags its stranger", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ id: "mine", title: "Solo", manuscript: "Text." }],
        chatState: { mine: { messages: ["Mine."] }, stranger: { messages: ["Whose?"] } }
      })
    );
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: { messages: ["Mine."] }, source: "export" }]);
    expect(parsed.unmatchedConversation).toBe(true);
  });

  test("a keyed record naming no book stays unmatched even for a lone id-carrying book", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ id: "mine", title: "Solo", manuscript: "Text." }],
        chatState: { stranger: { messages: ["Whose?"] } }
      })
    );
    expect(parsed.conversations).toEqual([]);
    expect(parsed.unmatchedConversation).toBe(true);
  });

  test("a non-record export value still reaches a lone id-carrying book", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ id: "mine", title: "Solo", manuscript: "Text." }],
        chatState: ["Earlier words."]
      })
    );
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: ["Earlier words."], source: "export" }]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("equal primitives under two keys gather as one value", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ title: "Solo", manuscript: "Text." }],
        chatState: true,
        chat: true
      })
    );
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: true, source: "export" }]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("an id-keyed entry for a damaged book drops with the book", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { id: "kept", title: "Kept", manuscript: "Kept words." },
          { id: "lost", description: "No title, so damaged." }
        ],
        chatState: { lost: { messages: ["Lost words."] } }
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["Kept"]);
    expect(parsed.conversations).toEqual([]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("a second id-keyed entry for a served book displaces", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ id: "mine", title: "Solo", manuscript: "Text." }],
        chatState: { mine: { messages: ["First."] } },
        settings: { chat: { mine: { messages: ["Second."] } } }
      })
    );
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: { messages: ["First."] }, source: "export" }]);
    expect(parsed.displacedBookIndices).toEqual([0]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("a book-level conversation beats export attributions and dedups displacement", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [{ id: "mine", title: "Solo", manuscript: "Text.", chatState: { messages: ["Book words."] } }],
        chatState: { mine: { messages: ["First aside."] } },
        settings: { chat: { mine: { messages: ["Second aside."] } } }
      })
    );
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: { messages: ["Book words."] }, source: "book" }]);
    expect(parsed.displacedBookIndices).toEqual([0]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("aligns conversations to parsed books past a damaged first book", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { description: "No title, so damaged." },
          { title: "Kept", manuscript: "Kept words.", chatState: { messages: ["Kept."] } }
        ]
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["Kept"]);
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: { messages: ["Kept."] }, source: "book" }]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("drops a damaged book's conversation with the book", () => {
    const parsed = parseLegacyExport(
      marked({
        books: [
          { title: "Kept", manuscript: "Kept words." },
          { manuscript: "No title, so damaged.", chatState: { messages: ["Lost."] } }
        ]
      })
    );
    expect(parsed.books.map((book) => book.title)).toEqual(["Kept"]);
    expect(parsed.conversations).toEqual([]);
    expect(parsed.unmatchedConversation).toBe(false);
    expect(parsed.skipped).toEqual([{ kind: "book", index: 1, field: "title" }]);
  });

  test("counts raw candidates for export attribution through damage", () => {
    const unmatched = parseLegacyExport(
      marked({
        books: [{ title: "Kept", manuscript: "Kept words." }, { manuscript: "No title, so damaged." }],
        chatState: { messages: ["Whose?"] }
      })
    );
    expect(unmatched.books.map((book) => book.title)).toEqual(["Kept"]);
    expect(unmatched.conversations).toEqual([]);
    expect(unmatched.unmatchedConversation).toBe(true);

    refuses(
      marked({ books: [{ manuscript: "No title, so damaged." }], chatState: { messages: ["Lost."] } }),
      /^Every book in this backup is damaged, so nothing was imported\.$/
    );
  });

  test("reads a single-book root conversation as book-level", () => {
    const parsed = parseLegacyExport(
      marked({ title: "Solo", manuscript: "Text.", chatState: { messages: ["Solo."] } })
    );
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: { messages: ["Solo."] }, source: "book" }]);
    expect(parsed.unmatchedConversation).toBe(false);
    expect(parsed.displacedBookIndices).toEqual([]);
  });

  test("attributes a single-book nested conversation through the lone-book rule", () => {
    const parsed = parseLegacyExport(
      marked({ title: "Solo", manuscript: "Text.", agent: { chatState: { messages: ["Nested."] } } })
    );
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: { messages: ["Nested."] }, source: "export" }]);
    expect(parsed.unmatchedConversation).toBe(false);
    expect(parsed.displacedBookIndices).toEqual([]);
  });

  test("a single-book root conversation beats its one nested value", () => {
    const parsed = parseLegacyExport(
      marked({
        title: "Solo",
        manuscript: "Text.",
        chatState: { messages: ["Root."] },
        agent: { chatState: { messages: ["Nested."] } }
      })
    );
    expect(parsed.conversations).toEqual([{ bookIndex: 0, value: { messages: ["Root."] }, source: "book" }]);
    expect(parsed.displacedBookIndices).toEqual([0]);
    expect(parsed.unmatchedConversation).toBe(false);
  });

  test("a bare library state attributes like the wrapped shape", () => {
    const bare = parseLegacyExport(
      marked({
        books: [{ title: "Bare", scenes: [{ title: "One", draftContent: "Text." }] }],
        chatState: { messages: ["Earlier."] }
      })
    );
    const wrapped = parseLegacyExport(
      marked({
        kind: "library",
        books: [{ title: "Bare", scenes: [{ title: "One", draftContent: "Text." }] }],
        chatState: { messages: ["Earlier."] }
      })
    );
    expect(bare.conversations).toEqual(wrapped.conversations);
    expect(bare.conversations).toEqual([{ bookIndex: 0, value: { messages: ["Earlier."] }, source: "export" }]);
  });
});
