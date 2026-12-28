import { describe, expect, test } from "bun:test";
import {
  advanceNativeMarkdownFiles,
  NATIVE_MARKDOWN_MAX_BYTES,
  prepareNativeMarkdownFiles,
  type NativeMarkdownFilesIntent,
  type NativeMarkdownFilesState
} from "../../../packages/core/src/native-markdown-files-contract";

const binding = {
  attemptId: "attempt_fixture",
  sceneId: "scene_fixture",
  libraryRegistration: "library_fixture",
  visitId: "visit_fixture",
  bookId: "book_fixture",
  captureId: "capture_fixture"
};
const output = { sha256: "c".repeat(64), bytes: 42 };
const intent: NativeMarkdownFilesIntent = {
  format: "markdown",
  mode: "files",
  binding,
  bookSha256: "a".repeat(64),
  chapters: [{ id: "ch_fixture1", sha256: "b".repeat(64) }, { id: "ch_fixture2", sha256: "d".repeat(64) }],
  output
};
const directory = {
  selectionId: "selection_fixture",
  directoryId: "directory_fixture",
  fingerprint: "e".repeat(64),
  fileName: "manuscript.md",
  qualification: "local-exclusive-no-replace",
  outsideSelectedLibrary: true
} as const;
const stage = {
  stageId: "stage_fixture",
  selectionId: directory.selectionId,
  directoryId: directory.directoryId,
  fingerprint: directory.fingerprint,
  regularFile: true,
  output
};

function prepared(input: unknown = intent): NativeMarkdownFilesState {
  const result = prepareNativeMarkdownFiles(input);
  if (result.status !== "prepared") throw new Error("fixture intent refused");
  return result.state;
}

const hostEvent = (kind: string, fields: object = {}) => ({ kind, binding, ...fields });
const liveEvent = (kind: string, fields: object = {}) => hostEvent(kind, { live: binding, ...fields });

function advance(state: NativeMarkdownFilesState, event: unknown): NativeMarkdownFilesState {
  const result = advanceNativeMarkdownFiles(state, event);
  if (result.status !== "advanced") throw new Error("fixture advance refused");
  return result.state;
}

function stateFrom(result: ReturnType<typeof advanceNativeMarkdownFiles>): NativeMarkdownFilesState {
  if (!result.state) throw new Error("fixture state refused");
  return result.state;
}

function confirmed(): NativeMarkdownFilesState {
  return advance(advance(prepared(), liveEvent("select-directory", { directory })),
    liveEvent("confirm-directory", { directory, decision: "approve" }));
}

function staging(): NativeMarkdownFilesState {
  return advance(confirmed(), liveEvent("begin-stage", { directory }));
}

function staged(): NativeMarkdownFilesState {
  return advance(staging(), liveEvent("stage-verified", { stage }));
}

function committing(): NativeMarkdownFilesState {
  return advance(staged(), liveEvent("begin-commit", { directory, stage }));
}

function readbackRequired(): NativeMarkdownFilesState {
  return advance(committing(), hostEvent("commit-published"));
}

describe("disconnected native Markdown Files acceptance contract (synthetic)", () => {
  test("bounded intent accepts zero chapters and rejects arbitrary content, paths, Share and duplicate identity", () => {
    expect(prepared({ ...intent, chapters: [] }).intent.chapters).toEqual([]);
    const invalid = [
      { ...intent, mode: "share" },
      { ...intent, path: "/synthetic/forbidden" },
      { ...intent, content: "renderer supplied body" },
      { ...intent, output: { ...output, bytes: 0 } },
      { ...intent, output: { ...output, bytes: NATIVE_MARKDOWN_MAX_BYTES + 1 } },
      { ...intent, chapters: [intent.chapters[0], intent.chapters[0]] },
      { ...intent, chapters: Array.from({ length: 2_001 }, (_, index) => ({ id: `ch_fixture${index}`, sha256: "b".repeat(64) })) }
    ];
    for (const value of invalid) expect(prepareNativeMarkdownFiles(value)).toEqual({ status: "refused", reason: "invalid-intent" });
    const caller = { ...intent, binding: { ...binding }, output: { ...output } };
    const state = prepared(caller);
    caller.binding.visitId = "visit_mutated";
    caller.output.sha256 = "f".repeat(64);
    expect(state.intent.binding.visitId).toBe(binding.visitId);
    expect(state.intent.output).toEqual(output);
    expect(Object.isFrozen(state.intent.chapters)).toBe(true);
    expect(Object.isFrozen(state.intent.output)).toBe(true);
  });

  test("forged, cloned and superseded state never advances, including a fabricated readback phase", () => {
    const initial = prepared();
    const chosen = advance(initial, liveEvent("select-directory", { directory }));
    expect(advanceNativeMarkdownFiles(initial, liveEvent("select-directory", { directory })))
      .toEqual({ status: "refused", reason: "superseded-state", state: null });
    const cloned = JSON.parse(JSON.stringify(chosen));
    expect(advanceNativeMarkdownFiles(cloned, liveEvent("confirm-directory", { directory, decision: "approve" })))
      .toEqual({ status: "refused", reason: "invalid-state", state: null });
    const forged = { ...chosen, phase: "readback-required", directory };
    expect(advanceNativeMarkdownFiles(forged, hostEvent("readback", { directory, regularFile: true, output })))
      .toEqual({ status: "refused", reason: "invalid-state", state: null });
    let getterRead = false;
    const hostileShape = Object.defineProperty({}, "phase", { get: () => { getterRead = true; throw new Error("fixture"); } });
    expect(advanceNativeMarkdownFiles(hostileShape, hostEvent("cancel")))
      .toEqual({ status: "refused", reason: "invalid-state", state: null });
    expect(getterRead).toBe(false);
    expect(advance(chosen, liveEvent("confirm-directory", { directory, decision: "approve" })).phase).toBe("confirmed");
    const pendingReadback = readbackRequired();
    const completed = advance(pendingReadback, hostEvent("readback", { directory, regularFile: true, output }));
    expect(advanceNativeMarkdownFiles(pendingReadback, hostEvent("readback", { directory, regularFile: true, output })))
      .toEqual({ status: "refused", reason: "superseded-state", state: null });
    expect(advanceNativeMarkdownFiles(completed, hostEvent("uncertain", { reason: "interrupted" })))
      .toEqual({ status: "already-settled", state: completed });
  });

  test("only exact destination confirmation, stage, commit and full readback produce a local Files receipt", () => {
    const state = readbackRequired();
    expect(state.phase).toBe("readback-required");
    expect(state.receipt).toBeNull();
    const completed = advance(state, hostEvent("readback", { directory, regularFile: true, output }));
    expect(completed.phase).toBe("settled");
    expect(completed.receipt).toEqual({
      mode: "files", attemptId: binding.attemptId, status: "saved-verified", output,
      bookSha256: intent.bookSha256, chapterCount: 2, destination: directory
    });
    expect(Object.hasOwn(completed.receipt!, "path")).toBe(false);
    expect(Object.isFrozen(completed.receipt)).toBe(true);
    expect(advanceNativeMarkdownFiles(completed, hostEvent("uncertain", { reason: "interrupted" })))
      .toEqual({ status: "already-settled", state: completed });
  });

  test("unqualified directory and destination replacement cannot become a selected or consented Files destination", () => {
    const state = prepared();
    for (const invalid of [
      { ...directory, outsideSelectedLibrary: false },
      { ...directory, qualification: "cloud-unknown" },
      { ...directory, fileName: "../book.json" },
      { ...directory, path: "/synthetic/library" }
    ]) expect(advanceNativeMarkdownFiles(state, liveEvent("select-directory", { directory: invalid })))
      .toEqual({ status: "refused", reason: "invalid-event", state });
    const refused = advance(prepared(), hostEvent("refuse", { reason: "destination-unqualified", cleanup: "none-created" }));
    expect(refused.receipt).toMatchObject({ status: "refused-before-publication", reason: "destination-unqualified" });
    const chosen = advance(state, liveEvent("select-directory", { directory }));
    expect(advanceNativeMarkdownFiles(chosen, liveEvent("confirm-directory", {
      directory: { ...directory, fingerprint: "f".repeat(64) }, decision: "approve"
    }))).toEqual({ status: "refused", reason: "destination-changed", state: chosen });
    const declined = advance(chosen, liveEvent("confirm-directory", { directory, decision: "deny" }));
    expect(declined.receipt).toMatchObject({ status: "refused-before-publication", reason: "consent-declined" });
  });

  test("no staging, commit, or fabricated readback before the exact required phase", () => {
    const state = prepared();
    for (const event of [
      liveEvent("begin-stage", { directory }),
      liveEvent("stage-verified", { stage }),
      liveEvent("begin-commit", { directory, stage }),
      hostEvent("commit-published"),
      hostEvent("readback", { directory, regularFile: true, output })
    ]) expect(advanceNativeMarkdownFiles(state, event)).toEqual({ status: "refused", reason: "wrong-phase", state });
    expect(state.receipt).toBeNull();
  });

  test("stale scene, visit ABA, capture, owner or book and foreign attempt never advance a prepublication state", () => {
    const state = staged();
    for (const patch of [
      { sceneId: "scene_other" }, { libraryRegistration: "library_other" }, { visitId: "visit_new_A" },
      { bookId: "book_other01" }, { captureId: "capture_other" }
    ]) expect(advanceNativeMarkdownFiles(state, liveEvent("begin-commit", {
      directory, stage, live: { ...binding, ...patch }
    }))).toEqual({ status: "refused", reason: "stale-owner", state });
    // A malformed identity is refused at the event schema before ownership is compared.
    expect(advanceNativeMarkdownFiles(state, liveEvent("begin-commit", {
      directory, stage, live: { ...binding, bookId: "book_other" }
    }))).toEqual({ status: "refused", reason: "invalid-event", state });
    expect(advanceNativeMarkdownFiles(state, hostEvent("cancel", { binding: { ...binding, attemptId: "attempt_other" } })))
      .toEqual({ status: "refused", reason: "foreign-attempt", state });
    const refused = advance(state, hostEvent("refuse", { reason: "owner-revoked", cleanup: "removed" }));
    expect(refused.receipt).toMatchObject({ status: "refused-before-publication", reason: "owner-revoked", cleanup: "removed" });
  });

  test("stage digest, length and anchored directory must match before commit and refusal preserves cleanup truth", () => {
    const state = staging();
    for (const changed of [
      { ...stage, output: { ...output, bytes: output.bytes + 1 } },
      { ...stage, output: { ...output, sha256: "f".repeat(64) } },
      { ...stage, directoryId: "directory_other" },
      { ...stage, selectionId: "selection_other" },
      { ...stage, fingerprint: "f".repeat(64) }
    ]) expect(advanceNativeMarkdownFiles(state, liveEvent("stage-verified", { stage: changed })))
      .toEqual({ status: "refused", reason: "stage-mismatch", state });
    const refused = advance(state, hostEvent("refuse", { reason: "stage-verification", cleanup: "leftover" }));
    expect(refused.receipt).toMatchObject({ status: "refused-before-publication", cleanup: "leftover" });
    const ready = staged();
    expect(advanceNativeMarkdownFiles(ready, liveEvent("begin-commit", { directory, stage: { ...stage, stageId: "stage_other" } })))
      .toEqual({ status: "refused", reason: "stage-mismatch", state: ready });
    expect(advanceNativeMarkdownFiles(ready, liveEvent("begin-commit", { directory: { ...directory, directoryId: "directory_other" }, stage })))
      .toEqual({ status: "refused", reason: "destination-changed", state: ready });
  });

  test("cancel before staging settles immediately and late picker events cannot reopen it", () => {
    const result = advanceNativeMarkdownFiles(prepared(), hostEvent("cancel"));
    expect(result.status).toBe("cancel-accepted");
    const terminal = stateFrom(result);
    expect(terminal.receipt).toEqual({ mode: "files", attemptId: binding.attemptId,
      status: "cancelled-before-publication", cleanup: "none-created" });
    expect(advanceNativeMarkdownFiles(terminal, liveEvent("select-directory", { directory })))
      .toEqual({ status: "already-settled", state: terminal });
  });

  test("cancel after temporary creation waits for cleanup and refuses late stage or commit", () => {
    const initial = staged();
    const result = advanceNativeMarkdownFiles(initial, hostEvent("cancel"));
    expect(result.status).toBe("cancel-accepted");
    const cancelling = stateFrom(result);
    expect(cancelling.phase).toBe("cancelling");
    expect(cancelling.receipt).toBeNull();
    expect(advanceNativeMarkdownFiles(cancelling, hostEvent("cancel")))
      .toEqual({ status: "cancel-accepted", state: cancelling });
    expect(advanceNativeMarkdownFiles(cancelling, liveEvent("begin-commit", { stage, directory })))
      .toEqual({ status: "refused", reason: "wrong-phase", state: cancelling });
    expect(advanceNativeMarkdownFiles(cancelling, hostEvent("cancel-settlement", { cleanup: "none-created" })))
      .toEqual({ status: "refused", reason: "invalid-cleanup", state: cancelling });
    const cancelled = advance(cancelling, hostEvent("cancel-settlement", { cleanup: "unknown" }));
    expect(cancelled.receipt).toMatchObject({ status: "cancelled-before-publication", cleanup: "unknown" });
    const inFlight = stateFrom(advanceNativeMarkdownFiles(staging(), hostEvent("cancel")));
    expect(advanceNativeMarkdownFiles(inFlight, liveEvent("stage-verified", { stage })))
      .toEqual({ status: "refused", reason: "wrong-phase", state: inFlight });
    expect(advance(inFlight, hostEvent("cancel-settlement", { cleanup: "removed" })).receipt)
      .toMatchObject({ status: "cancelled-before-publication", cleanup: "removed" });
  });

  test("commit gate makes cancellation too late; affirmative nonpublication is distinct from uncertain delivery", () => {
    const state = committing();
    expect(advanceNativeMarkdownFiles(state, hostEvent("cancel"))).toEqual({ status: "cancel-too-late", state });
    expect(advanceNativeMarkdownFiles(state, hostEvent("refuse", { reason: "owner-revoked", cleanup: "removed" })))
      .toEqual({ status: "refused", reason: "wrong-phase", state });
    const conflict = advance(state, hostEvent("commit-not-published", { reason: "name-conflict", cleanup: "removed" }));
    expect(conflict.receipt).toMatchObject({ status: "refused-before-publication", reason: "name-conflict" });
    const unknown = advance(committing(), hostEvent("uncertain", { reason: "commit-unknown" }));
    expect(unknown.receipt).toEqual({ mode: "files", attemptId: binding.attemptId,
      status: "publication-uncertain", reason: "commit-unknown", expected: output });
    expect(advanceNativeMarkdownFiles(unknown, liveEvent("begin-commit", { directory, stage })))
      .toEqual({ status: "already-settled", state: unknown });
  });

  test("postpublication readback unavailable, changed bytes or wrong directory never become a verified Files save", () => {
    const state = readbackRequired();
    expect(advanceNativeMarkdownFiles(state, hostEvent("cancel"))).toEqual({ status: "cancel-too-late", state });
    const unavailable = advance(readbackRequired(), hostEvent("uncertain", { reason: "readback-unavailable" }));
    expect(unavailable.receipt).toMatchObject({ status: "publication-uncertain", reason: "readback-unavailable" });
    for (const facts of [
      { directory, regularFile: true, output: { ...output, bytes: output.bytes + 1 } },
      { directory, regularFile: true, output: { ...output, sha256: "f".repeat(64) } },
      { directory: { ...directory, selectionId: "selection_other" }, regularFile: true, output }
    ]) {
      const mismatch = advance(readbackRequired(), hostEvent("readback", facts));
      expect(mismatch.receipt).toMatchObject({ status: "publication-uncertain", reason: "readback-mismatch" });
      expect(Object.hasOwn(mismatch.receipt!, "path")).toBe(false);
    }
    expect(advanceNativeMarkdownFiles(state, hostEvent("readback", { directory, regularFile: false, output })))
      .toEqual({ status: "refused", reason: "invalid-event", state });
    expect(advance(state, hostEvent("uncertain", { reason: "interrupted" })).receipt)
      .toMatchObject({ status: "publication-uncertain", reason: "interrupted" });
  });
});
