import { describe, expect, test } from "bun:test";
import { launchMode, legacyImportForcedPath, legacyImportPathSet } from "../src/main/launch-mode";

describe("launch mode", () => {
  test("a test run is hidden unless it asks to be seen", () => {
    expect(launchMode({ STUDIO_TEST: "1" })).toEqual({ isTest: true, headless: true });
    expect(launchMode({ STUDIO_TEST: "1", STUDIO_VISIBLE: "1" })).toEqual({ isTest: true, headless: false });
  });

  test("a visible test run stays on screen even with the headless flag", () => {
    expect(launchMode({ STUDIO_TEST: "1", STUDIO_VISIBLE: "1", STUDIO_HEADLESS: "1" })).toEqual({
      isTest: true,
      headless: false
    });
  });

  test("the app is on screen unless the headless flag hides it", () => {
    expect(launchMode({})).toEqual({ isTest: false, headless: false });
    expect(launchMode({ STUDIO_VISIBLE: "1" })).toEqual({ isTest: false, headless: false });
    expect(launchMode({ STUDIO_TEST: "0", STUDIO_HEADLESS: "0" })).toEqual({ isTest: false, headless: false });
    expect(launchMode({ STUDIO_HEADLESS: "1" })).toEqual({ isTest: false, headless: true });
  });
});

describe("legacy import test seam", () => {
  const file = "/tmp/smoke-legacy-backup.json";

  test("the forced file is the value verbatim on a test run, and undefined otherwise", () => {
    expect(legacyImportForcedPath({ STUDIO_TEST: "1", STUDIO_LEGACY_IMPORT_PATH: file })).toBe(file);
    expect(legacyImportForcedPath({ STUDIO_TEST: "1", STUDIO_LEGACY_IMPORT_PATH: `  ${file}  ` })).toBe(`  ${file}  `);
    expect(legacyImportForcedPath({ STUDIO_TEST: "1" })).toBeUndefined();
    expect(legacyImportForcedPath({ STUDIO_TEST: "1", STUDIO_LEGACY_IMPORT_PATH: "" })).toBeUndefined();
    expect(legacyImportForcedPath({ STUDIO_TEST: "1", STUDIO_LEGACY_IMPORT_PATH: "   " })).toBeUndefined();
    expect(legacyImportForcedPath({ STUDIO_LEGACY_IMPORT_PATH: file })).toBeUndefined();
    expect(legacyImportForcedPath({ STUDIO_TEST: "0", STUDIO_LEGACY_IMPORT_PATH: file })).toBeUndefined();
    expect(legacyImportForcedPath({})).toBeUndefined();
  });

  test("the set flag is true for any non-blank value, whatever the gate", () => {
    expect(legacyImportPathSet({ STUDIO_TEST: "1", STUDIO_LEGACY_IMPORT_PATH: file })).toBe(true);
    expect(legacyImportPathSet({ STUDIO_LEGACY_IMPORT_PATH: file })).toBe(true);
    expect(legacyImportPathSet({ STUDIO_TEST: "0", STUDIO_LEGACY_IMPORT_PATH: file })).toBe(true);
    expect(legacyImportPathSet({ STUDIO_TEST: "1" })).toBe(false);
    expect(legacyImportPathSet({ STUDIO_TEST: "1", STUDIO_LEGACY_IMPORT_PATH: "" })).toBe(false);
    expect(legacyImportPathSet({ STUDIO_TEST: "1", STUDIO_LEGACY_IMPORT_PATH: "   " })).toBe(false);
    expect(legacyImportPathSet({ STUDIO_LEGACY_IMPORT_PATH: "  " })).toBe(false);
    expect(legacyImportPathSet({})).toBe(false);
  });
});
