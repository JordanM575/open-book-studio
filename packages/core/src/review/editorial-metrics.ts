import type { ReviewSourceSnapshot } from "./index";
import { NAMED_WORD_FREQUENCY_DEFINITION, scanNamedWordFrequency, type NamedWordFrequency } from "./word-frequency";
import { PARAGRAPH_LENGTH_DEFINITION, scanParagraphLengths, type ParagraphLengthDistribution } from "./paragraph-length";

export const EDITORIAL_METRICS_VERSION = "editorial-metrics-v1";

export interface EditorialMetricsRequest {
  /** Explicit one-token opt-in. Null does not scan named words. */
  namedWord: string | null;
  /** Explicit opt-in for paragraph distribution. */
  paragraphLengths: boolean;
}

type NotRequested = { status: "not-requested" };

export interface EditorialMetricsBundle {
  version: typeof EDITORIAL_METRICS_VERSION;
  scope: ReviewSourceSnapshot["scope"];
  capturedAt: string;
  namedWordFrequency: NotRequested | NamedWordFrequency;
  paragraphLengths: NotRequested | ParagraphLengthDistribution;
  /** Lexical definitions are separate from the Studio whitespace-word definition. */
  metricDefinitions: readonly [typeof NAMED_WORD_FREQUENCY_DEFINITION, typeof PARAGRAPH_LENGTH_DEFINITION];
}

/**
 * Run-local pure bundle for the same trusted saved snapshot used by the ordinary review.
 * Refused or omitted metrics have no fabricated count and never alter ordinary report coverage.
 * Each leaf owns its coverage, counts, bounded evidence and lexical denominator. Does not certify
 * live freshness, worker validation, navigation, persistence, or UI execution.
 */
export function buildEditorialMetrics(source: ReviewSourceSnapshot, request: EditorialMetricsRequest): EditorialMetricsBundle {
  return {
    version: EDITORIAL_METRICS_VERSION,
    scope: { kind: source.scope.kind, bookId: source.scope.bookId },
    capturedAt: source.capturedAt,
    namedWordFrequency: request.namedWord === null
      ? { status: "not-requested" }
      : scanNamedWordFrequency(source, request.namedWord),
    paragraphLengths: request.paragraphLengths
      ? scanParagraphLengths(source)
      : { status: "not-requested" },
    metricDefinitions: [
      { id: NAMED_WORD_FREQUENCY_DEFINITION.id, label: NAMED_WORD_FREQUENCY_DEFINITION.label,
        definition: NAMED_WORD_FREQUENCY_DEFINITION.definition },
      { id: PARAGRAPH_LENGTH_DEFINITION.id, label: PARAGRAPH_LENGTH_DEFINITION.label,
        definition: PARAGRAPH_LENGTH_DEFINITION.definition }
    ]
  };
}
