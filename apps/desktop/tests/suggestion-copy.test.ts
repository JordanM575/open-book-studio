import { describe, expect, test } from "bun:test";
import {
  suggestionRefusalCopy, suggestionRefusalFallback, suggestionRefusalMessage,
  suggestionWithheldCopy, suggestionWithheldMessage
} from "../../../packages/app/src/components/saved-review/suggestion-copy";

const pureCodes = [
  "invalid-request", "stale-source", "target-pending", "target-composing", "target-held",
  "source-limit", "invalid-span", "quote-mismatch", "ambiguous-match", "identity-mismatch",
  "report-mismatch", "replacement-limit", "noncanonical-body", "no-change", "duplicate-apply",
  "invalid-outcome", "saved-body-mismatch", "version-mismatch", "hash-mismatch"
] as const;
const hostCodes = ["report-foreign", "chapter-not-open", "target-unmounted", "citation-unavailable"] as const;
const withheldReasons = ["malformed", "replacement-limit", "unverified-evidence", "ambiguous-evidence", "report-budget"] as const;

describe("suggestion copy is total", () => {
  test("every pure and host refusal has one non-empty truthful sentence", () => {
    expect(Object.keys(suggestionRefusalCopy).sort()).toEqual([...pureCodes, ...hostCodes].sort());
    for (const code of [...pureCodes, ...hostCodes]) {
      expect(suggestionRefusalCopy[code].length).toBeGreaterThan(20);
      expect(suggestionRefusalMessage(code)).toBe(suggestionRefusalCopy[code]);
    }
  });

  test("every withheld reason has its own sentence and unknown values use the fallback", () => {
    expect(Object.keys(suggestionWithheldCopy).sort()).toEqual([...withheldReasons].sort());
    for (const reason of withheldReasons) {
      expect(suggestionWithheldCopy[reason].length).toBeGreaterThan(20);
      expect(suggestionWithheldMessage(reason)).toBe(suggestionWithheldCopy[reason]);
    }
    expect(suggestionRefusalMessage("not-a-code")).toBe(suggestionRefusalFallback);
    expect(suggestionRefusalMessage(undefined)).toBe(suggestionRefusalFallback);
    expect(suggestionWithheldMessage("future-reason")).toBe(suggestionRefusalFallback);
  });

  test("the malformed sentence does not call a non-object suggestion incomplete or empty", () => {
    expect(suggestionWithheldCopy.malformed).not.toMatch(/incomplete or empty/i);
    expect(suggestionWithheldCopy["replacement-limit"]).not.toMatch(/incomplete or empty/i);
  });
});
