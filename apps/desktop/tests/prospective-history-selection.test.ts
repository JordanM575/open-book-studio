import { describe, expect, test } from "bun:test";
import { agentThreadSchema, type AgentThread } from "@ai-book-studio/core/agent/messages";
import { HISTORY_INPUT_HARD_LIMITS } from "@ai-book-studio/core/agent/history-input-budget";
import { projectProspectiveHistory, PROSPECTIVE_HISTORY_VERSION } from "@ai-book-studio/core/agent/prospective-history-selection";

const at = "2026-12-29T00:00:00.000Z";
const bookId = "book_project0001";
const threadId = "thread_project0001";
const limits = HISTORY_INPUT_HARD_LIMITS;
const request = { bookId, threadId, prompt: "  Synthetic request  ", mode: "edit" as const, guidance: "Synthetic guidance" };
function saved(attempt: "none" | "failed" | "stopped" | "answered" | "mixed" = "none"): AgentThread {
  const attempts = attempt === "none" ? [] : [
    { id: "msg_attempt0001", role: "assistant", createdAt: at, parts: attempt === "answered"
      ? [{ type: "text", text: "Synthetic reply" }]
      : [{ type: "error", code: attempt === "stopped" ? "stopped" : "provider-error", message: "Synthetic failure" }] },
    ...(attempt === "mixed" ? [{ id: "msg_attempt0002", role: "assistant", createdAt: at,
      parts: [{ type: "text", text: "Synthetic reply" }] }] : [])
  ];
  return agentThreadSchema.parse({
    schemaVersion: 1, id: threadId, bookId, title: "Synthetic thread", createdAt: at, updatedAt: at,
    messages: [{ id: "msg_request0001", role: "user", mode: "edit", createdAt: at, parts: [
      { type: "text", text: "Synthetic request" }, { type: "guidance", text: "Synthetic guidance" }
    ] }, ...attempts]
  });
}

describe("prospective raw history selection diagnostic", () => {
  test("exact retry reuses the stored user request and all failed attempts, never supplied seed", () => {
    for (const kind of ["none", "failed"] as const) {
      const current = saved(kind);
      const before = JSON.stringify(current);
      const projected = projectProspectiveHistory({ ...request, history: [{ role: "user", text: "Ignored seed" }] }, current, limits);
      if (projected.status !== "projected") throw new Error("Expected projected saved history");
      expect(projected.selection === "reuse").toBe(true);
      expect(projected.source === "saved").toBe(true);
      expect(projected.before).toEqual(projected.after);
      expect(projected.before.messages).toBe(current.messages.length);
      expect(projected.before.parts).toBe(kind === "none" ? 2 : 3);
      expect(projected.before.rawTextBytes).toBe(Buffer.byteLength("Synthetic request", "utf8"));
      expect(projected.dispatchAllowed).toBe(false);
      expect(projected.writesAllowed).toBe(false);
      expect(JSON.stringify(current)).toBe(before);
      for (const privateValue of [bookId, threadId, "Synthetic request", "Synthetic guidance", "Ignored seed"])
        expect(JSON.stringify(projected)).not.toContain(privateValue);
      expect(Object.isFrozen(projected) && Object.isFrozen(projected.after)).toBe(true);
    }
  });

  test("stopped, completed or mixed assistant attempts and changed request identity append", () => {
    const changed = [
      { input: request, current: saved("stopped"), forceNew: false },
      { input: request, current: saved("answered"), forceNew: false },
      { input: request, current: saved("mixed"), forceNew: false },
      { input: { ...request, prompt: "Other prompt" }, current: saved("failed"), forceNew: false },
      { input: { ...request, mode: "discuss" as const }, current: saved("failed"), forceNew: false },
      { input: { ...request, guidance: "Other guidance" }, current: saved("failed"), forceNew: false },
      { input: { ...request, guidance: undefined }, current: saved("failed"), forceNew: false },
      { input: { bookId, threadId, prompt: request.prompt, guidance: request.guidance }, current: saved("failed"), forceNew: false },
      { input: request, current: saved("failed"), forceNew: true }
    ];
    for (const item of changed) {
      const projected = projectProspectiveHistory(item.input, item.current, limits, { forceNew: item.forceNew });
      if (projected.status !== "projected") throw new Error("Expected projected append");
      expect(projected.selection === "append").toBe(true);
      expect(projected.after.messages).toBe(projected.before.messages + 1);
      expect(projected.after.parts).toBe(projected.before.parts + (item.input.guidance === undefined ? 1 : 2));
      expect(projected.after.rawTextBytes).toBe(projected.before.rawTextBytes + Buffer.byteLength(item.input.prompt.trim(), "utf8"));
    }
  });

  test("new threads use only trimmed nonempty seed, preserving legacy mode-absent reuse", () => {
    const history = [{ role: "assistant" as const, text: "  earlier 🚢  " },
      { role: "user" as const, text: " " }, { role: "user" as const, text: "  Synthetic request  " }];
    const legacy = { bookId, prompt: request.prompt, history };
    const reused = projectProspectiveHistory(legacy, null, limits);
    if (reused.status !== "projected") throw new Error("Expected legacy seed projection");
    expect(reused.source === "seed" && reused.selection === "reuse").toBe(true);
    expect(reused.before.messages).toBe(2);
    expect(reused.before).toEqual(reused.after);
    expect(reused.before.rawTextBytes).toBe(Buffer.byteLength("earlier 🚢Synthetic request", "utf8"));
    const ordinary = projectProspectiveHistory({ ...legacy, mode: "edit" }, null, limits);
    const force = projectProspectiveHistory(legacy, null, limits, { forceNew: true });
    const empty = projectProspectiveHistory({ bookId, prompt: "New", mode: "discuss" }, null, limits);
    for (const projection of [ordinary, force, empty]) {
      if (projection.status !== "projected") throw new Error("Expected projected seed append");
      expect(projection.source === "seed" && projection.selection === "append").toBe(true);
      expect(projection.after.messages).toBe(projection.before.messages + 1);
    }
    if (empty.status !== "projected") throw new Error("Expected projected empty seed");
    expect(empty.before.messages).toBe(0);
    expect(empty.after.rawTextBytes).toBe(3);
  });

  test("unknown source, wrong owner identity and bounded refusal never return partial counts", () => {
    const current = saved("failed");
    const cases = [
      [projectProspectiveHistory(request, null, limits), "source-unavailable"],
      [projectProspectiveHistory({ ...request, bookId: "book_project0002" }, current, limits), "source-mismatch"],
      [projectProspectiveHistory({ ...request, threadId: "thread_project0002" }, current, limits), "source-mismatch"],
      [projectProspectiveHistory({ ...request, threadId: null }, current, limits), "source-mismatch"],
      [projectProspectiveHistory({ ...request, prompt: " " }, current, limits), "invalid-request"],
      [projectProspectiveHistory({ ...request, guidance: "a".repeat(2001) }, current, limits), "invalid-request"],
      [projectProspectiveHistory({ bookId, prompt: "New", history: [{ role: "user", text: " ".repeat(200001) }] }, null, limits), "seed-limit"],
      [projectProspectiveHistory(request, current, { ...limits, textBytes: 1 }), "history-refused"],
      [projectProspectiveHistory(request, current, { ...limits, messages: 2 }, { forceNew: true }), "history-refused"]
    ] as const;
    for (const [receipt, reason] of cases) {
      if (receipt.status !== "refused") throw new Error("Expected bounded refusal");
      expect<string>(receipt.reason).toBe(reason);
      expect(receipt.version).toBe(PROSPECTIVE_HISTORY_VERSION);
      expect(receipt.dispatchAllowed || receipt.writesAllowed).toBe(false);
      expect(Object.keys(receipt).sort()).toEqual(["dispatchAllowed", "reason", "status", "version", "writesAllowed"]);
    }
  });
});
