import type { SuggestionRefusal } from "@ai-book-studio/core/review/suggestion";
import type { SuggestionWithheldReason } from "@ai-book-studio/core/review/findings";

/**
 * One truthful author-facing sentence per refusal and withheld reason. Every pure and host member
 * is named; `suggestionRefusalMessage` supplies a truthful fallback for an unmapped value.
 */
export const suggestionRefusalCopy: Record<SuggestionRefusal, string> = {
  "invalid-request": "The saved review or preview request could not be read. Inspect the review again. Nothing was replaced.",
  "stale-source": "The chapter changed since this review was saved. Inspect the review again. Nothing was replaced.",
  "target-pending": "The chapter has unsaved edits or is still settling. Save or finish editing, then preview again. Nothing was replaced.",
  "target-composing": "The chapter is still composing text. Finish composing, then preview again. Nothing was replaced.",
  "target-held": "The chapter is busy with another operation. Try again when it finishes. Nothing was replaced.",
  "source-limit": "This chapter is larger than the suggestion contract can verify. Nothing was replaced.",
  "invalid-span": "The stored quotation range is not valid for this chapter. Nothing was replaced.",
  "quote-mismatch": "The saved quotation no longer matches the chapter text at that exact range. Nothing was replaced.",
  "ambiguous-match": "The quotation appears more than once in this finding or chapter, so studio cannot prove the exact span. Nothing was replaced.",
  "identity-mismatch": "The saved quotation identity does not match the chapter. Inspect the review again. Nothing was replaced.",
  "report-mismatch": "The saved review changed. Inspect the report again. Nothing was replaced.",
  "replacement-limit": "The model's suggested replacement was over the 2,000-character or UTF-8 limit, so studio withheld it. Nothing was replaced.",
  "noncanonical-body": "The replacement would change the chapter's canonical line endings or whitespace, which the ordinary save would rewrite. Nothing was replaced.",
  "no-change": "The suggested replacement is identical to the saved text, so there is nothing to apply. Nothing was replaced.",
  "duplicate-apply": "This replacement was already applied or is being applied. Nothing else was replaced.",
  "invalid-outcome": "The save outcome could not be verified. No applied claim is made.",
  "saved-body-mismatch": "The saved chapter did not contain the exact replacement text. No applied claim is made.",
  "version-mismatch": "The saved chapter version did not advance. No applied claim is made.",
  "hash-mismatch": "The saved chapter hash did not change. No applied claim is made.",
  "report-foreign": "The saved report or citation changed. Inspect the report again. Nothing was replaced.",
  "chapter-not-open": "This quotation is in a chapter that is not the open editor. Open that chapter and preview again. Nothing was replaced.",
  "target-unmounted": "This quotation is in a chapter that is not the open editor. Open that chapter and preview again. Nothing was replaced.",
  "citation-unavailable": "The saved report or citation changed. Inspect the report again. Nothing was replaced."
};

export const suggestionWithheldCopy: Record<SuggestionWithheldReason, string> = {
  malformed: "The model's suggested replacement was malformed, so studio withheld it. Nothing was replaced.",
  "replacement-limit": "The model's suggested replacement was over the 2,000-character or UTF-8 limit, so studio withheld it. Nothing was replaced.",
  "unverified-evidence": "The suggestion could not be tied to a verified quotation in the saved review, so studio withheld it. Nothing was replaced.",
  "ambiguous-evidence": "The quotation appears more than once in this finding or chapter, so studio cannot prove the exact span. Nothing was replaced.",
  "report-budget": "The saved review kept its bounded suggestion prefix; this suggestion was not stored because the bounded suggestion budget was reached. Nothing was replaced."
};

export const suggestionRefusalFallback =
  "The replacement could not be applied. Nothing was replaced.";

export function suggestionRefusalMessage(code: string | undefined): string {
  return typeof code === "string" && Object.hasOwn(suggestionRefusalCopy, code)
    ? suggestionRefusalCopy[code as SuggestionRefusal] ?? suggestionRefusalFallback
    : suggestionRefusalFallback;
}

export function suggestionWithheldMessage(reason: string): string {
  return Object.hasOwn(suggestionWithheldCopy, reason)
    ? suggestionWithheldCopy[reason as SuggestionWithheldReason] ?? suggestionRefusalFallback
    : suggestionRefusalFallback;
}
