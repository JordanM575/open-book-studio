import { canonicalJson, textSchema, utf8Bytes } from "./contract";
import type { Citation } from "./findings";

/**
 * 039 T016 / design r4 — the compact, synchronous citation key.
 *
 * The key deliberately omits the quote: the quote is a function of the verified revision and the
 * exact span, which are already in the identity. It is a canonical JSON tuple so the writer, the
 * saved-report schema, the panel and Apply resolve the same value without a digest or an await.
 * The algorithm is fixed for schema 1; changing it requires a new record schema version.
 */
export const CITATION_KEY_BYTES = 1_024;

export const citationKeySchema = textSchema
  .min(1)
  .refine((value) => utf8Bytes(value) <= CITATION_KEY_BYTES, "A citation key is at most 1,024 UTF-8 bytes.");

/** The compact identity the key is derived from. Never includes the quote, labels or capture time. */
export function compactCitationIdentity(citation: Citation): unknown {
  if (citation.kind === "chapter") {
    return [
      "chapter",
      citation.sourceId,
      citation.start,
      citation.end,
      citation.identity.bookId,
      citation.identity.chapterId,
      citation.identity.version,
      citation.identity.hash
    ];
  }
  return [
    "story-bible",
    citation.sourceId,
    citation.start,
    citation.end,
    citation.bookId,
    citation.field,
    citation.valueDigest,
    citation.containingFileHash
  ];
}

/** Synchronous and digest-free. Exact verified citation in, stable key out. */
export function citationKeyOf(citation: Citation): string {
  return canonicalJson(compactCitationIdentity(citation));
}
