import { z } from "zod";
import { isWellFormedScalarText } from "./unicode";
import { readHistoryEnvelope } from "./library/history";
import { sameValue } from "./library/book-merge";

/** Private author notes are a distinct bounded sidecar, never the short-memory or manuscript schema. */
export const LONG_NOTEBOOK_LIMITS = {
  documentBytes: 4 * 1024 * 1024,
  bodyBytes: 64 * 1024,
  titleBytes: 512,
  entries: 512,
  jsonDepth: 32,
  jsonNodes: 100_000
} as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const bytes = (value: string): number => encoder.encode(value).byteLength;
const bookIdSchema = z.string().regex(/^book_[A-Za-z0-9-]{6,200}$/);
const entryIdSchema = z.string().regex(/^note_[A-Za-z0-9-]{6,128}$/);
const timestampValueSchema = z.string().datetime({ offset: true });
const timestampSchema = z.string().refine((value) => value.length <= 64 && timestampValueSchema.safeParse(value).success);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});

function plainText(value: string, multiline: boolean): boolean {
  return isWellFormedScalarText(value) && [...value].every((character) => {
    const unit = character.charCodeAt(0);
    return (unit >= 32 && unit !== 127) || (multiline && (unit === 9 || unit === 10 || unit === 13));
  });
}

const entryShape = {
  id: entryIdSchema,
  kind: z.enum(["note", "reference", "journal"]),
  title: z.string().refine((value) =>
    value.length <= LONG_NOTEBOOK_LIMITS.titleBytes && bytes(value) <= LONG_NOTEBOOK_LIMITS.titleBytes && plainText(value, false)
  ).optional(),
  date: dateSchema.optional(),
  body: z.string().refine((value) =>
    value.length <= LONG_NOTEBOOK_LIMITS.bodyBytes && bytes(value) <= LONG_NOTEBOOK_LIMITS.bodyBytes &&
    value.trim().length > 0 && plainText(value, true)
  ),
  createdAt: timestampSchema,
  updatedAt: timestampSchema
};

const entrySchema = z.strictObject(entryShape);
const storedEntrySchema = z.looseObject(entryShape);
const uniqueIds = (entries: readonly { id: string }[]): boolean =>
  new Set(entries.map((entry) => entry.id)).size === entries.length;
const documentShape = {
  version: z.literal(1),
  bookId: bookIdSchema
};
const documentSchema = z.strictObject({
  ...documentShape,
  entries: z.array(entrySchema).max(LONG_NOTEBOOK_LIMITS.entries).refine(uniqueIds)
});
const storedDocumentSchema = z.looseObject({
  ...documentShape,
  entries: z.array(storedEntrySchema).max(LONG_NOTEBOOK_LIMITS.entries).refine(uniqueIds)
});

export type LongNotebookEntry = z.infer<typeof entrySchema>;
export type LongNotebookDocument = z.infer<typeof documentSchema>;

/** Internal decoder only. Raw unknown fields are for a future checked writer, not a view/IPC payload. */
export type LongNotebookRead =
  | { status: "absent" }
  | { status: "invalid" }
  | { status: "too-large" }
  | { status: "unsupported"; version: number }
  | { status: "supported"; document: LongNotebookDocument; raw: Record<string, unknown> };

type LongNotebookFailure = Exclude<LongNotebookRead, { status: "supported" }>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Before the shared lossless check, bound nesting and traversal of the already-decoded JSON. */
function withinJsonBounds(value: unknown): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let count = 0;
  while (pending.length > 0) {
    const next = pending.pop();
    if (!next || ++count > LONG_NOTEBOOK_LIMITS.jsonNodes || next.depth > LONG_NOTEBOOK_LIMITS.jsonDepth) return false;
    if (next.value !== null && typeof next.value === "object") {
      const children = Object.values(next.value);
      if (pending.length + count + children.length > LONG_NOTEBOOK_LIMITS.jsonNodes) return false;
      for (const child of children) pending.push({ value: child, depth: next.depth + 1 });
    }
  }
  return true;
}

function knownEntry(entry: LongNotebookEntry): LongNotebookEntry {
  return {
    id: entry.id, kind: entry.kind,
    ...(entry.title === undefined ? {} : { title: entry.title }),
    ...(entry.date === undefined ? {} : { date: entry.date }),
    body: entry.body, createdAt: entry.createdAt, updatedAt: entry.updatedAt
  };
}

/**
 * Null is the caller's observed absence, not an empty file. Decode never creates, repairs, rewrites,
 * or migrates a sidecar. Owners must keep the original bytes for any future checked publication.
 * Unknown values are retained internally; malformed/future records are read-only refusals.
 */
export function decodeLongNotebook(input: Uint8Array | null, expectedBookId: string): LongNotebookRead {
  if (!bookIdSchema.safeParse(expectedBookId).success) return { status: "invalid" };
  if (input === null) return { status: "absent" };
  if (input.byteLength > LONG_NOTEBOOK_LIMITS.documentBytes) return { status: "too-large" };
  try {
    const text = decoder.decode(input);
    const raw: unknown = JSON.parse(text);
    if (!record(raw) || raw.bookId !== expectedBookId || !withinJsonBounds(raw)) return { status: "invalid" };
    // JSON is part of the existing quiet YAML 1.2 lossless domain. Require both parses to agree;
    // duplicate keys, rounded numbers and unsupported value shapes must not become writable.
    if (!sameValue(readHistoryEnvelope(`---\n${text.trim()}\n---\n`).metadata, raw)) return { status: "invalid" };
    if (typeof raw.version === "number" && Number.isSafeInteger(raw.version) && raw.version > 1) {
      return { status: "unsupported", version: raw.version };
    }
    const checked = storedDocumentSchema.safeParse(raw);
    if (!checked.success) return { status: "invalid" };
    const document: LongNotebookDocument = {
      version: 1, bookId: expectedBookId, entries: checked.data.entries.map(knownEntry)
    };
    return { status: "supported", document, raw };
  } catch {
    // Never expose parser excerpts, paths or author text as an error.
    return { status: "invalid" };
  }
}

export interface LongNotebookIndexEntry {
  id: string;
  kind: LongNotebookEntry["kind"];
  title?: string | undefined;
  date?: string | undefined;
  createdAt: string;
  updatedAt: string;
  bodyBytes: number;
}

export type LongNotebookIndex = LongNotebookFailure |
  { status: "supported"; bookId: string; entries: LongNotebookIndexEntry[] };

/** A view sees only recognized list metadata. Long text is not an automatic agent or list payload. */
export function projectLongNotebookIndex(read: LongNotebookRead): LongNotebookIndex {
  if (read.status !== "supported") {
    return read.status === "unsupported" ? { status: "unsupported", version: read.version } : { status: read.status };
  }
  return {
    status: "supported", bookId: read.document.bookId,
    entries: read.document.entries.map((entry) => ({
      id: entry.id, kind: entry.kind,
      ...(entry.title === undefined ? {} : { title: entry.title }),
      ...(entry.date === undefined ? {} : { date: entry.date }),
      createdAt: entry.createdAt, updatedAt: entry.updatedAt, bodyBytes: bytes(entry.body)
    }))
  };
}

/** Explicit selected entry only; never include raw unknown fields or other entries. */
export function projectLongNotebookEntry(read: LongNotebookRead, id: string): LongNotebookEntry | null {
  if (read.status !== "supported" || !entryIdSchema.safeParse(id).success) return null;
  const entry = read.document.entries.find((candidate) => candidate.id === id);
  return entry ? knownEntry(entry) : null;
}

export type NewLongNotebookEncoding = { status: "ready"; bytes: Uint8Array } |
  { status: "invalid" } | { status: "too-large" };

/**
 * Encode a strictly known NEW document only. Not permission to replace an existing file.
 * The future owner must require exclusive absence/checked CAS and prove independent readback.
 * There is intentionally no encode-existing or auto-migration path in this codec.
 */
export function encodeNewLongNotebook(input: LongNotebookDocument): NewLongNotebookEncoding {
  // Refuse an oversized entry array before Zod visits any of its entries.
  if (!record(input) || !Array.isArray(input.entries) || input.entries.length > LONG_NOTEBOOK_LIMITS.entries) {
    return { status: "invalid" };
  }
  const checked = documentSchema.safeParse(input);
  if (!checked.success) return { status: "invalid" };
  // Reject an oversized aggregate before constructing an encoded document; the final byte check
  // also accounts for JSON escaping, field names and whitespace.
  const contentBytes = checked.data.entries.reduce((total, entry) =>
    total + bytes(entry.body) + (entry.title === undefined ? 0 : bytes(entry.title)), 0);
  if (contentBytes > LONG_NOTEBOOK_LIMITS.documentBytes) return { status: "too-large" };
  // Account the exact pretty-printed JSON bytes entry by entry before constructing the full
  // output. Escapes and delimiters count too; retained fragments never exceed the document cap.
  const prefix = `{\n  "version": 1,\n  "bookId": ${JSON.stringify(checked.data.bookId)},\n  "entries": [`;
  const suffix = checked.data.entries.length ? "\n  ]\n}\n" : "]\n}\n";
  let total = bytes(prefix) + bytes(suffix);
  const fragments: string[] = [];
  for (const entry of checked.data.entries) {
    const indented = JSON.stringify(entry, null, 2).split("\n").map((line) => `    ${line}`).join("\n");
    const fragment = `${fragments.length ? "," : ""}\n${indented}`;
    total += bytes(fragment);
    if (total > LONG_NOTEBOOK_LIMITS.documentBytes) return { status: "too-large" };
    fragments.push(fragment);
  }
  const output = encoder.encode(prefix + fragments.join("") + suffix);
  if (output.byteLength !== total || output.byteLength > LONG_NOTEBOOK_LIMITS.documentBytes) return { status: "invalid" };
  return { status: "ready", bytes: output };
}
