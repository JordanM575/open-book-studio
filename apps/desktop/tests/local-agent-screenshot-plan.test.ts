import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_LIVE_FIXTURE_BOOK_JSON, LOCAL_LIVE_FIXTURE_CHAPTER_MD,
  LOCAL_LIVE_FIXTURE_MANIFEST_SHA256
} from "./support/local-live-agent-shape";
import { inspectLocalScreenshotFixture, inspectLocalRuntimeClosure, localBuildPinShape, localBuildScope, sha256, type LocalBuildPin } from "./support/local-agent-screenshot-plan";

function fixture(): { scratch: string; profile: string; chapter: string; book: string } {
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), "studio-local-agent-shot-"));
  const profile = join(scratch, "profile");
  const library = join(scratch, "library");
  const books = join(library, "books");
  const bookRoot = join(books, "book_localagentqa");
  const chapters = join(bookRoot, "chapters");
  for (const path of [profile, library, books, bookRoot, chapters]) mkdirSync(path, { mode: 0o700 });
  const chapter = join(chapters, "0001-the-light.md");
  const book = join(bookRoot, "book.json");
  const options = { mode: 0o600, flag: "wx" } as const;
  writeFileSync(join(profile, "studio.json"), JSON.stringify({ libraryRoot: library }) + "\n", options);
  writeFileSync(book, LOCAL_LIVE_FIXTURE_BOOK_JSON, options);
  writeFileSync(chapter, LOCAL_LIVE_FIXTURE_CHAPTER_MD, options);
  return { scratch, profile, chapter, book };
}

test("the exact synthetic file tree has shape only, never dispatch authority", () => {
  const f = fixture();
  try {
    expect(inspectLocalScreenshotFixture(f.scratch)).toEqual({ shapeMatched: true, dispatchAllowed: false });
    expect(LOCAL_LIVE_FIXTURE_MANIFEST_SHA256).toMatch(/^[a-f0-9]{64}$/);
    expect(sha256(LOCAL_LIVE_FIXTURE_BOOK_JSON)).toBe("2bf49f01f9869a80cf8988d63441d8c8a350ed08802cf0b32a804912cc001bf7");
    expect(sha256(LOCAL_LIVE_FIXTURE_CHAPTER_MD)).toBe("73560be1ec6564c7c7ca84b2c827d65d0db8135e804f8138ab23c9d87dd6b0a6");
  } finally { rmSync(f.scratch, { recursive: true, force: true }); }
});

test("profile refuses even a synthetic credentials file and altered mode/bytes", () => {
  const f = fixture();
  try {
    const unexpected = join(f.profile, "credentials.json");
    writeFileSync(unexpected, "synthetic sentinel, not credentials", { mode: 0o600, flag: "wx" });
    expect(inspectLocalScreenshotFixture(f.scratch)).toEqual({ shapeMatched: false, dispatchAllowed: false });
    rmSync(unexpected);
    chmodSync(f.profile, 0o755);
    expect(inspectLocalScreenshotFixture(f.scratch).shapeMatched).toBe(false);
    chmodSync(f.profile, 0o700);
    chmodSync(f.chapter, 0o644);
    expect(inspectLocalScreenshotFixture(f.scratch).shapeMatched).toBe(false);
    chmodSync(f.chapter, 0o600);
    writeFileSync(f.chapter, LOCAL_LIVE_FIXTURE_CHAPTER_MD + "unapproved synthetic bytes");
    expect(inspectLocalScreenshotFixture(f.scratch).shapeMatched).toBe(false);
    writeFileSync(f.chapter, LOCAL_LIVE_FIXTURE_CHAPTER_MD);
    expect(inspectLocalScreenshotFixture(f.scratch).shapeMatched).toBe(true);
    rmSync(f.chapter);
    symlinkSync(f.book, f.chapter);
    expect(inspectLocalScreenshotFixture(f.scratch)).toEqual({ shapeMatched: false, dispatchAllowed: false });
  } finally { rmSync(f.scratch, { recursive: true, force: true }); }
});

test("build shape does not accept unknown, stale short stamp or unpinned executable", () => {
  const pin: LocalBuildPin = {
    sourceRoot: "/synthetic-source", commit: "a".repeat(40), tree: "b".repeat(40),
    version: "0.1.0", renderedCommit: "a".repeat(12), buildOutputSha256: "c".repeat(64),
    lockSha256: "e".repeat(64), runtimeClosureSha256: "f".repeat(64),
    electronExecutable: "/synthetic-electron", electronSha256: "d".repeat(64)
  };
  expect(localBuildPinShape(pin)).toBe(true);
  expect(localBuildScope(pin)).toMatch(/^[a-f0-9]{64}$/);
  expect(localBuildScope({ ...pin, tree: "e".repeat(40) })).not.toBe(localBuildScope(pin));
  expect(localBuildPinShape({ ...pin, unintended: "synthetic extra field" } as LocalBuildPin)).toBe(false);
  expect(localBuildPinShape({ ...pin, renderedCommit: "unknown" })).toBe(false);
  expect(localBuildPinShape({ ...pin, renderedCommit: "b".repeat(12) })).toBe(false);
  expect(localBuildPinShape({ ...pin, tree: "" })).toBe(false);
  expect(localBuildPinShape({ ...pin, electronSha256: "" })).toBe(false);
  expect(localBuildPinShape({ ...pin, lockSha256: "" })).toBe(false);
  expect(localBuildPinShape({ ...pin, runtimeClosureSha256: "" })).toBe(false);
  expect(localBuildScope({ ...pin, lockSha256: "1".repeat(64) })).not.toBe(localBuildScope(pin));
  expect(localBuildScope({ ...pin, runtimeClosureSha256: "2".repeat(64) })).not.toBe(localBuildScope(pin));
  expect(localBuildPinShape({ ...pin, sourceRoot: "relative" })).toBe(false);
});

test("runtime closure inventories linked workspace bytes and refuses external or private paths", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "studio-runtime-shape-"));
  try {
    const modules = join(root, "node_modules");
    const packages = join(root, "packages");
    const core = join(packages, "core");
    mkdirSync(modules, { mode: 0o700 });
    mkdirSync(packages, { mode: 0o700 });
    mkdirSync(core, { mode: 0o700 });
    const executable = join(modules, "synthetic-electron");
    const source = join(core, "synthetic-source.js");
    writeFileSync(executable, "inert executable-shaped bytes", { mode: 0o600 });
    writeFileSync(source, "synthetic dependency", { mode: 0o600 });
    symlinkSync("../packages/core", join(modules, "workspace-core"));
    const first = inspectLocalRuntimeClosure(root, executable);
    expect(first.shapeMatched).toBe(true);
    expect(first.dispatchAllowed).toBe(false);
    writeFileSync(source, "changed synthetic dependency");
    const after = inspectLocalRuntimeClosure(root, executable);
    expect(after.shapeMatched).toBe(true);
    if (first.shapeMatched && after.shapeMatched) expect(after.sha256).not.toBe(first.sha256);
    const outside = join(modules, "escape");
    symlinkSync(realpathSync(tmpdir()), outside);
    expect(inspectLocalRuntimeClosure(root, executable)).toEqual({ shapeMatched: false, dispatchAllowed: false });
    rmSync(outside);
    writeFileSync(join(modules, ".env"), "inert synthetic sentinel", { mode: 0o600 });
    expect(inspectLocalRuntimeClosure(root, executable)).toEqual({ shapeMatched: false, dispatchAllowed: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
