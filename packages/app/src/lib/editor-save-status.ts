import type { ChapterConflict } from "@ai-book-studio/core/schema";

export type SaveStatus =
  /** `afterRetry` marks the save that ended a run of failed ones, so the status can say so. */
  | { kind: "saved"; at: number; afterRetry?: true }
  | { kind: "dirty" }
  | { kind: "saving" }
  | { kind: "conflict"; conflict: ChapterConflict }
  | { kind: "error"; message: string };
