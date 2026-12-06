import { describe, expect, test } from "bun:test";
import { LEGACY_NOT_IMPORTED_LABELS, unsupportedLegacyData } from "../src/legacy";

describe("unsupported legacy data", () => {
  test("names every unsupported category present in the old export", () => {
    const report = unsupportedLegacyData({
      app: "moms-ai-book-studio",
      version: 1,
      checkpoints: [{ id: "c1" }],
      undoHistory: [{ id: "u1" }],
      tourProgress: { step: 3 },
      storageRelief: true,
      providerKeys: ["should-not-be-imported"],
      books: [{ title: "A book", manuscript: "Text." }]
    });

    expect(report.notImported).toEqual(Object.values(LEGACY_NOT_IMPORTED_LABELS));
    expect(report.oldModelId).toBeNull();
  });

  test("reports an old model id without selecting or calling it", () => {
    const report = unsupportedLegacyData({
      books: [{ title: "A book", manuscript: "Text.", modelId: "old-provider/retired-model" }]
    });

    expect(report.oldModelId).toBe("old-provider/retired-model");
    expect(report.notImported.join(" ")).toContain("reported but not adopted");
    expect(report.notImported.join(" ")).toContain("old-provider/retired-model");
  });

  test("finds categories nested in the old settings and state records", () => {
    const report = unsupportedLegacyData({
      settings: { tourProgress: { done: true } },
      agent: { modelId: "  legacy/model  " },
      books: [{ title: "A book", manuscript: "Text.", undoStack: ["edit"] }]
    });

    expect(report.notImported).toContain(LEGACY_NOT_IMPORTED_LABELS.tourProgress);
    expect(report.notImported).toContain(LEGACY_NOT_IMPORTED_LABELS.undoHistory);
    expect(report.oldModelId).toBe("legacy/model");
  });

  test("says nothing when none of the unsupported data is present", () => {
    expect(unsupportedLegacyData({ books: [{ title: "A book", manuscript: "Text." }] })).toEqual({
      notImported: [],
      oldModelId: null
    });
    expect(unsupportedLegacyData(null)).toEqual({ notImported: [], oldModelId: null });
  });

  test("treats empty and false markers as absent rather than as data", () => {
    const report = unsupportedLegacyData({
      checkpoints: [],
      undoHistory: false,
      tourProgress: "",
      storageRelief: null,
      providerKeys: undefined
    });

    expect(report.notImported).toEqual([]);
  });
});
