import { describe, expect, test } from "bun:test";
import {
  LONG_NOTEBOOK_LIMITS,
  decodeLongNotebook,
  encodeNewLongNotebook,
  projectLongNotebookEntry,
  projectLongNotebookIndex,
  type LongNotebookDocument,
  type LongNotebookEntry
} from "../src/long-notebook";

const BOOK = "book_notebook001";
const OTHER = "book_notebook002";
const NOW = "2026-12-28T04:00:00.000Z";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const authored = "  Research — العربية\r\n日本語 and café 😀\n\tKeep the exact spacing.  ";
const reference: LongNotebookEntry = {
  id: "note_reference001", kind: "reference", title: " Sources / المراجع ", date: "2024-02-29",
  body: authored, createdAt: NOW, updatedAt: NOW
};
const journal: LongNotebookEntry = {
  id: "note_journal001", kind: "journal", body: "Private journal entry.\n\nNot manuscript content.",
  createdAt: NOW, updatedAt: NOW
};
const document = (entries: LongNotebookEntry[] = [reference, journal]): LongNotebookDocument => ({
  version: 1, bookId: BOOK, entries
});
const json = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value));
function ready(value: LongNotebookDocument): Uint8Array {
  const result = encodeNewLongNotebook(value);
  if (result.status !== "ready") throw new Error("Synthetic new notebook encoding refused");
  return result.bytes;
}

describe("long Notebook codec and known-field projection", () => {
  test("missing sidecar is absent and never synthesizes a file or short memory", () => {
    const missing = decodeLongNotebook(null, BOOK);
    expect(missing).toEqual({ status: "absent" });
    expect(projectLongNotebookIndex(missing)).toEqual({ status: "absent" });
    expect(projectLongNotebookEntry(missing, reference.id)).toBeNull();
    expect(decodeLongNotebook(new Uint8Array(), BOOK)).toEqual({ status: "invalid" });
    expect(decodeLongNotebook(null, "../foreign")).toEqual({ status: "invalid" });
  });

  test("new document round-trips exact multiline scalar Unicode, stable IDs, kinds and optional title/date", () => {
    const bytes = ready(document());
    const read = decodeLongNotebook(bytes, BOOK);
    expect(read.status).toBe("supported");
    if (read.status !== "supported") throw new Error("Missing synthetic decoded document");
    expect(read.document).toEqual(document());
    expect(projectLongNotebookEntry(read, reference.id)).toEqual(reference);
    expect(projectLongNotebookEntry(read, journal.id)).toEqual(journal);
    expect(projectLongNotebookEntry(read, "note_missing001")).toBeNull();
    expect(projectLongNotebookIndex(read)).toEqual({
      status: "supported", bookId: BOOK, entries: [
        { id: reference.id, kind: reference.kind, title: reference.title, date: reference.date,
          createdAt: NOW, updatedAt: NOW, bodyBytes: encoder.encode(authored).byteLength },
        { id: journal.id, kind: journal.kind, createdAt: NOW, updatedAt: NOW,
          bodyBytes: encoder.encode(journal.body).byteLength }
      ]
    });
    expect(JSON.stringify(projectLongNotebookIndex(read))).not.toContain("Private journal entry");
    expect(decoder.decode(bytes)).toContain("\\r\\n");
    expect(decoder.decode(bytes)).toBe(`${JSON.stringify(document(), null, 2)}\n`);
    expect(decodeLongNotebook(bytes, OTHER)).toEqual({ status: "invalid" });
  });

  test("stored unknown envelope and entry fields are retained internally, never projected or rewritten", () => {
    const raw = {
      ...document(), futureDocument: { marker: "PRIVATE_SENTINEL", nested: ["one", { data: 2 }] },
      entries: [{ ...reference, futureEntry: { marker: "PRIVATE_SENTINEL" } }, journal]
    };
    const source = encoder.encode(JSON.stringify(raw, null, 2) + "\n \t");
    const before = source.slice();
    const read = decodeLongNotebook(source, BOOK);
    if (read.status !== "supported") throw new Error("Unknown fields should be retained internally");
    expect(read.raw).toEqual(raw);
    expect(read.document).toEqual(document());
    const selected = projectLongNotebookEntry(read, reference.id);
    expect(selected).toEqual(reference);
    expect(JSON.stringify(projectLongNotebookIndex(read))).not.toContain("PRIVATE_SENTINEL");
    expect(JSON.stringify(selected)).not.toContain("PRIVATE_SENTINEL");
    expect(JSON.stringify(selected)).not.toContain(journal.body);
    expect(source).toEqual(before);
    // The new-document encoder must not be a generic existing-record replacement path.
    expect(encodeNewLongNotebook(raw)).toEqual({ status: "invalid" });
  });

  test("future, foreign, duplicate-key, malformed, unsafe-number and trailing data never become writable", () => {
    const future = json({ version: 2, bookId: BOOK, future: { text: "PRIVATE_SENTINEL" } });
    const snapshot = future.slice();
    const unsupported = decodeLongNotebook(future, BOOK);
    expect(unsupported).toEqual({ status: "unsupported", version: 2 });
    expect(projectLongNotebookIndex(unsupported)).toEqual({ status: "unsupported", version: 2 });
    expect(projectLongNotebookEntry(unsupported, reference.id)).toBeNull();
    expect(future).toEqual(snapshot);
    const invalid = [
      encoder.encode('{"version":1,"version":1,"bookId":"book_notebook001","entries":[]}'),
      encoder.encode('{"version":1,"bookId":"book_notebook001","entries":[],"unknown":9007199254740993}'),
      encoder.encode(JSON.stringify(document()) + " not JSON"),
      encoder.encode("\uFEFF" + JSON.stringify(document())),
      new Uint8Array([0xff, 0xfe]),
      json({ version: 1, bookId: BOOK, entries: null }),
      json({ version: 1, bookId: OTHER, entries: [] }),
      json(document([reference, { ...reference, body: "Duplicate id" }])),
      json({ version: 1, bookId: BOOK, entries: [], nested: JSON.parse("[".repeat(40) + "0" + "]".repeat(40)) })
    ];
    for (const input of invalid) {
      const before = input.slice();
      const read = decodeLongNotebook(input, BOOK);
      expect(read).toEqual({ status: "invalid" });
      expect(projectLongNotebookIndex(read)).toEqual({ status: "invalid" });
      expect(projectLongNotebookEntry(read, reference.id)).toBeNull();
      expect(input).toEqual(before);
    }
  });

  test("new entry admission rejects blank, invalid scalar/control, wrong IDs/kinds and impossible dates", () => {
    for (const entry of [
      { ...reference, body: " \t\n" },
      { ...reference, body: "broken\ud800" },
      { ...reference, body: "hidden\u0000control" },
      { ...reference, title: "two\nlines" },
      { ...reference, id: "mem_wrong001" },
      { ...reference, date: "2026-02-29" },
      { ...reference, updatedAt: `2026-12-28T04:00:00.${"1".repeat(10_000)}Z` },
      { ...reference, kind: "character" as LongNotebookEntry["kind"] }
    ]) {
      expect(encodeNewLongNotebook(document([entry]))).toEqual({ status: "invalid" });
      expect(decodeLongNotebook(json(document([entry])), BOOK)).toEqual({ status: "invalid" });
    }
    expect(encodeNewLongNotebook(document([reference, reference]))).toEqual({ status: "invalid" });
    expect(encodeNewLongNotebook({ ...document(), bookId: "../foreign" })).toEqual({ status: "invalid" });
  });

  test("exact UTF-8 byte limits distinguish multibyte text from JS length and never truncate", () => {
    const body = "😀".repeat(LONG_NOTEBOOK_LIMITS.bodyBytes / 4);
    const title = "é".repeat(LONG_NOTEBOOK_LIMITS.titleBytes / 2);
    const entry = { ...reference, title, body };
    const encoded = ready(document([entry]));
    expect(projectLongNotebookEntry(decodeLongNotebook(encoded, BOOK), entry.id)).toEqual(entry);
    for (const invalid of [
      { ...entry, body: body + "x" }, { ...entry, title: title + "x" },
      { ...entry, body: "x".repeat(LONG_NOTEBOOK_LIMITS.bodyBytes + 1) },
      { ...entry, title: "x".repeat(LONG_NOTEBOOK_LIMITS.titleBytes + 1) }
    ]) {
      expect(encodeNewLongNotebook(document([invalid]))).toEqual({ status: "invalid" });
      expect(decodeLongNotebook(json(document([invalid])), BOOK)).toEqual({ status: "invalid" });
    }
  });

  test("file and entry ceilings fail before decoding or writing, not silently reducing notes", () => {
    const oversized = new Uint8Array(LONG_NOTEBOOK_LIMITS.documentBytes + 1);
    expect(decodeLongNotebook(oversized, BOOK)).toEqual({ status: "too-large" });
    const many = Array.from({ length: LONG_NOTEBOOK_LIMITS.entries + 1 }, (_, index) => ({
      ...reference, id: `note_entry${String(index).padStart(6, "0")}`, body: "One line."
    }));
    expect(encodeNewLongNotebook(document(many))).toEqual({ status: "invalid" });
    const first = many[0];
    if (!first) throw new Error("Missing synthetic oversized entry");
    Object.defineProperty(first, "body", {
      get() { throw new Error("An oversized array must not visit its entries"); }
    });
    expect(encodeNewLongNotebook(document(many))).toEqual({ status: "invalid" });
    const long = Array.from({ length: 65 }, (_, index) => ({
      ...reference, id: `note_entry${String(index).padStart(6, "0")}`, body: "x".repeat(LONG_NOTEBOOK_LIMITS.bodyBytes)
    }));
    expect(encodeNewLongNotebook(document(long))).toEqual({ status: "too-large" });
    const escaped = long.slice(0, 33).map((entry) => ({
      ...entry, body: "\\".repeat(LONG_NOTEBOOK_LIMITS.bodyBytes)
    }));
    expect(encodeNewLongNotebook(document(escaped))).toEqual({ status: "too-large" });
  });
});
