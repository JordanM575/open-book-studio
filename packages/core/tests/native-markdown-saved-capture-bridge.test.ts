import { describe, expect, test } from "bun:test";
import { LibraryService } from "../src/library/service";
import { bookFilePath, chapterPath } from "../src/library/paths";
import type { LibraryPath } from "../src/library/port";
import { encodeMarkdownManuscript } from "../src/manuscript-export";
import {
  advanceNativeMarkdownFiles, prepareNativeMarkdownFiles,
  type NativeMarkdownFilesIntent, type NativeMarkdownFilesState
} from "../src/native-markdown-files-contract";
import { InMemoryLibraryPort } from "./support/in-memory-port";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// An entirely synthetic bridge, not a production adapter. Only the selected in-memory
// LibraryService reads author files. The following directory, stage and commit observations
// are invented fixture facts; a real native owner/picker/writer/readback is still mandatory.
async function fixture() {
  const port = new InMemoryLibraryPort();
  const service = await LibraryService.open({ storage: port, runtime: port });
  const book = await service.createBook({ title: "Synthetic 世界" });
  const first = await service.createChapter(book.id, { title: "First", content: "Café 海 🌙" });
  const second = await service.createChapter(book.id, { title: "Second", content: "مرحبا" });
  const record = bookFilePath(book.id);
  const firstPath = chapterPath(book.id, first.path);
  const secondPath = chapterPath(book.id, second.path);
  const snapshot = await requireSnapshot(port, record);
  const raw: object = JSON.parse(decoder.decode(snapshot.bytes));
  const saved = await port.commitFile(record, encoder.encode(JSON.stringify({
    ...raw,
    matter: {
      titlePage: true, subtitle: "Synthetic winter", author: "Fixture author",
      sections: [
        { id: "mat_fixture02", kind: "other", position: "back", title: "Notes", text: "End." },
        { id: "mat_fixture01", kind: "dedication", position: "front", text: "For the tide." }
      ]
    }
  })), { kind: "sha256", value: snapshot.sha256 });
  if (saved.status !== "written") throw new Error("Synthetic matter fixture was not saved");
  return { port, service, book, first, second, record, firstPath, secondPath };
}

async function requireSnapshot(port: InMemoryLibraryPort, path: LibraryPath) {
  const value = await port.readFile(path);
  if (!value) throw new Error("Missing synthetic saved file");
  return value;
}

async function outputOf(port: InMemoryLibraryPort, bytes: Uint8Array) {
  return { sha256: await port.sha256(bytes), bytes: bytes.byteLength };
}

async function assembleFixtureIntent(
  port: InMemoryLibraryPort,
  service: LibraryService,
  bookId: string,
  serial: string
) {
  // No caller-supplied manuscript/bytes/hash enters the preparation.
  const capture = await service.captureSavedManuscript(bookId);
  const bytes = encodeMarkdownManuscript(capture.detail);
  const output = await outputOf(port, bytes);
  const intent: NativeMarkdownFilesIntent = {
    format: "markdown", mode: "files",
    binding: {
      attemptId: "attempt_" + serial, sceneId: "scene_fixture",
      libraryRegistration: "library_fixture", visitId: "visit_fixture",
      bookId: capture.detail.book.id, captureId: "capture_" + serial
    },
    bookSha256: capture.bookSha256,
    chapters: capture.detail.chapters.map(({ id, hash }) => ({ id, sha256: hash })),
    output
  };
  return { capture, bytes, intent };
}

function prepared(intent: NativeMarkdownFilesIntent): NativeMarkdownFilesState {
  const result = prepareNativeMarkdownFiles(intent);
  if (result.status !== "prepared") throw new Error("Synthetic Files intent was refused");
  return result.state;
}

function advance(state: NativeMarkdownFilesState, event: unknown): NativeMarkdownFilesState {
  const decision = advanceNativeMarkdownFiles(state, event);
  if (decision.status !== "advanced") throw new Error("Synthetic Files observation was refused");
  return decision.state;
}

const directory = {
  selectionId: "selection_fixture", directoryId: "directory_fixture",
  fingerprint: "a".repeat(64), fileName: "manuscript.md",
  qualification: "local-exclusive-no-replace", outsideSelectedLibrary: true
} as const;

async function toReadback(
  port: InMemoryLibraryPort, intent: NativeMarkdownFilesIntent, rendered: Uint8Array
): Promise<{ state: NativeMarkdownFilesState; fixtureStageBytes: Uint8Array }> {
  // The "stage" is just a detached memory copy. No path or physical port is touched.
  const fixtureStageBytes = new Uint8Array(rendered);
  const stage = {
    stageId: "stage_" + intent.binding.attemptId, selectionId: directory.selectionId,
    directoryId: directory.directoryId, fingerprint: directory.fingerprint,
    regularFile: true, output: await outputOf(port, fixtureStageBytes)
  };
  const binding = intent.binding;
  const live = { binding, live: binding };
  let state = prepared(intent);
  state = advance(state, { kind: "select-directory", ...live, directory });
  state = advance(state, { kind: "confirm-directory", ...live, directory, decision: "approve" });
  state = advance(state, { kind: "begin-stage", ...live, directory });
  state = advance(state, { kind: "stage-verified", ...live, stage });
  state = advance(state, { kind: "begin-commit", ...live, directory, stage });
  state = advance(state, { kind: "commit-published", binding });
  expect(state.phase).toBe("readback-required");
  expect(state.receipt).toBeNull();
  return { state, fixtureStageBytes };
}

describe("saved capture to Markdown Files disposition (synthetic, no native authority)", () => {
  test("ties ordered raw saved hashes to byte-exact Unicode Markdown and exact simulated readback, with no source write", async () => {
    const f = await fixture();
    const paths = [f.record, f.firstPath, f.secondPath];
    const raw = await Promise.all(paths.map((path) => requireSnapshot(f.port, path)));
    const commit = f.port.commitFile;
    const create = f.port.createImmutableFile;
    const remove = f.port.removeFile;
    const move = f.port.moveFile;
    const ensure = f.port.ensureDirectory;
    let mutations = 0;
    const unexpectedMutation = async (): Promise<never> => {
      mutations++;
      throw new Error("Unexpected synthetic library mutation");
    };
    f.port.commitFile = unexpectedMutation;
    f.port.createImmutableFile = unexpectedMutation;
    f.port.removeFile = unexpectedMutation;
    f.port.moveFile = unexpectedMutation;
    f.port.ensureDirectory = unexpectedMutation;
    try {
      const { capture, bytes, intent } = await assembleFixtureIntent(f.port, f.service, f.book.id, "exact");
      const golden = [
        "# Synthetic 世界", "_Synthetic winter_", "Fixture author",
        "## Dedication", "For the tide.", "## First", "Café 海 🌙",
        "## Second", "مرحبا", "## Notes", "End."
      ].join("\n\n") + "\n";
      expect(bytes).toEqual(encoder.encode(golden));
      expect(intent.output).toEqual(await outputOf(f.port, encoder.encode(golden)));
      expect(intent.output.bytes).toBeGreaterThan(golden.length);
      expect(intent.bookSha256).toBe(raw[0]!.sha256);
      expect(intent.chapters).toEqual([
        { id: f.first.id, sha256: raw[1]!.sha256 },
        { id: f.second.id, sha256: raw[2]!.sha256 }
      ]);
      for (const value of raw) expect(value.sha256).toBe(await f.port.sha256(value.bytes));
      // Stored Markdown includes raw front matter. Hashing normalized prose is not equivalent.
      expect(intent.chapters[0]?.sha256).not.toBe(await f.port.sha256(encoder.encode(f.first.content)));
      expect(Object.isFrozen(capture.detail)).toBe(true);
      expect(Object.isFrozen(capture.detail.chapters[0])).toBe(true);
      expect(capture.detail.chapterReadIssues).toEqual([]);
      const { state, fixtureStageBytes } = await toReadback(f.port, intent, bytes);
      const readback = await outputOf(f.port, new Uint8Array(fixtureStageBytes));
      const finished = advance(state, { kind: "readback", binding: intent.binding,
        directory, regularFile: true, output: readback });
      expect(finished.receipt).toEqual({
        mode: "files", attemptId: intent.binding.attemptId, status: "saved-verified",
        output: intent.output, bookSha256: intent.bookSha256, chapterCount: 2, destination: directory
      });
      expect(Object.hasOwn(finished.receipt!, "path")).toBe(false);
      expect(mutations).toBe(0);
      expect(await Promise.all(paths.map((path) => requireSnapshot(f.port, path)))).toEqual(raw);
    } finally {
      f.port.commitFile = commit;
      f.port.createImmutableFile = create;
      f.port.removeFile = remove;
      f.port.moveFile = move;
      f.port.ensureDirectory = ensure;
    }
  });

  test("a real saved edit leaves the old capture frozen, and a changed live binding refuses before staging", async () => {
    const f = await fixture();
    const old = await assembleFixtureIntent(f.port, f.service, f.book.id, "old");
    const oldBytes = new Uint8Array(old.bytes);
    const state = advance(prepared(old.intent), { kind: "select-directory",
      binding: old.intent.binding, live: old.intent.binding, directory });
    const changed = await f.service.saveChapter(f.book.id, f.first.id, "Later synthetic words.", {
      baseVersion: f.first.version, baseHash: f.first.hash
    });
    if (changed.status !== "saved") throw new Error("Synthetic edit was not saved");
    const fresh = await assembleFixtureIntent(f.port, f.service, f.book.id, "fresh");
    expect(encodeMarkdownManuscript(old.capture.detail)).toEqual(oldBytes);
    expect(fresh.intent.chapters[0]?.sha256).toBe(changed.chapter.hash);
    expect(fresh.intent.chapters[0]?.sha256).not.toBe(old.intent.chapters[0]?.sha256);
    expect(fresh.intent.output.sha256).not.toBe(old.intent.output.sha256);
    expect(fresh.bytes).not.toEqual(oldBytes);
    // The synthetic host explicitly observed a new capture for this visit, not inferred it
    // from a mutable renderer identifier. Do not silently replace the old intent.
    const decision = advanceNativeMarkdownFiles(state, {
      kind: "confirm-directory", binding: old.intent.binding,
      live: { ...old.intent.binding, captureId: fresh.intent.binding.captureId },
      directory, decision: "approve"
    });
    expect(decision).toMatchObject({ status: "refused", reason: "stale-owner" });
    expect(decision.state).toBe(state);
    expect(state.phase).toBe("directory-selected");
    expect(state.stage).toBeNull();
    expect(state.receipt).toBeNull();
  });

  test("different actual readback bytes (even the same length) and a truncated copy are uncertain", async () => {
    const f = await fixture();
    for (const cut of ["tamper", "truncate"] as const) {
      const { intent, bytes } = await assembleFixtureIntent(f.port, f.service, f.book.id, cut);
      const { state, fixtureStageBytes } = await toReadback(f.port, intent, bytes);
      const received = cut === "tamper" ? new Uint8Array(fixtureStageBytes) : fixtureStageBytes.slice(0, -1);
      if (cut === "tamper") received[0] = received[0]! ^ 1;
      const output = await outputOf(f.port, received);
      expect(output.sha256).not.toBe(intent.output.sha256);
      expect(output.bytes).toBe(cut === "tamper" ? intent.output.bytes : intent.output.bytes - 1);
      const finished = advance(state, { kind: "readback", binding: intent.binding,
        directory, regularFile: true, output });
      expect(finished.receipt).toEqual({
        mode: "files", attemptId: intent.binding.attemptId, status: "publication-uncertain",
        reason: "readback-mismatch", expected: intent.output
      });
    }
  });

  test("a genuine zero-chapter book and headerless saved Markdown are captured, but fallback identity is not stored authority", async () => {
    const port = new InMemoryLibraryPort();
    const service = await LibraryService.open({ storage: port, runtime: port });
    const book = await service.createBook({ title: "Synthetic empty" });
    const empty = await assembleFixtureIntent(port, service, book.id, "empty");
    expect(empty.intent.chapters).toEqual([]);
    expect(decoder.decode(empty.bytes)).toBe("# Synthetic empty\n");
    expect(prepared(empty.intent).intent.chapters).toEqual([]);
    const path = chapterPath(book.id, "001-plain.md");
    const raw = encoder.encode("Plain text.\r\nSynthetic line.\n");
    const wrote = await port.commitFile(path, raw, { kind: "absent" });
    if (wrote.status !== "written") throw new Error("Synthetic headerless file was not saved");
    const plain = await assembleFixtureIntent(port, service, book.id, "plain");
    const chapter = plain.capture.detail.chapters[0]!;
    expect(chapter.path).toBe("001-plain.md");
    expect(chapter.id).toBe("ch_" + (await port.sha256(encoder.encode(chapter.path))).slice(0, 16));
    expect(plain.intent.chapters).toEqual([{ id: chapter.id, sha256: await port.sha256(raw) }]);
    expect(decoder.decode(plain.bytes)).toBe("# Synthetic empty\n\n## Plain\n\nPlain text.\nSynthetic line.\n");
    expect((await requireSnapshot(port, path)).bytes).toEqual(raw);
  });

  test("malformed saved matter or an unreadable saved chapter refuses before an intent can be assembled", async () => {
    const f = await fixture();
    const original = await requireSnapshot(f.port, f.record);
    const raw: object = JSON.parse(decoder.decode(original.bytes));
    await f.port.commitFile(f.record, encoder.encode(JSON.stringify({ ...raw, matter: { titlePage: "invalid" } })), { kind: "any" });
    await expect(assembleFixtureIntent(f.port, f.service, f.book.id, "bad_matter")).rejects.toThrow("front and back matter");
    await f.port.commitFile(f.record, original.bytes, { kind: "any" });
    await f.port.commitFile(f.firstPath, new Uint8Array([0xff]), { kind: "any" });
    const damaged = await requireSnapshot(f.port, f.firstPath);
    await expect(assembleFixtureIntent(f.port, f.service, f.book.id, "bad_utf8")).rejects.toThrow("could not be read");
    expect(await requireSnapshot(f.port, f.firstPath)).toEqual(damaged);
  });
});
