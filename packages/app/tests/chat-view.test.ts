import { describe, expect, test } from "bun:test";
import { agentMessageSchema, type AgentMessage, type AgentPart } from "@ai-book-studio/core/agent/messages";
import { approvalLabel, approvalTarget, keptNote, toolDetailText, toolLabel, toChatMessage, waitWords } from "../src/lib/chat-view";

const AT = "2026-01-01T00:00:00.000Z";

function message(parts: AgentPart[], extra: Record<string, unknown> = {}): AgentMessage {
  return agentMessageSchema.parse({
    id: "msg_test0001",
    role: "assistant",
    parts,
    createdAt: AT,
    ...extra
  });
}

describe("chat view", () => {
  test("turns a stored assistant message into text, tools, model and usage", () => {
    const stored = message(
      [
        { type: "reasoning", text: "Think about the scene." },
        { type: "tool-call", id: "call_1", name: "read_chapter", input: { chapterId: "ch_test0001" } },
        { type: "tool-result", id: "call_1", name: "read_chapter", output: { ok: true, message: "Read it." } },
        { type: "text", text: "I read the chapter." }
      ],
      {
        model: { provider: "openrouter", modelId: "test-model", connectionLabel: "OpenRouter" },
        usage: {
          inputTokens: 120,
          outputTokens: 12,
          cachedInputTokens: 8,
          costUsd: null,
          costBasis: "unknown"
        },
        turnId: "turn_test0001",
        context: {
          estimated: true,
          sections: [
            { id: "instructions", label: "Instructions", characters: 40, estimatedTokens: 10 },
            { id: "chapters", label: "Chapters", characters: 80, estimatedTokens: 20 }
          ],
          conversationTokens: 5,
          totalTokens: 35
        }
      }
    );

    const view = toChatMessage(stored, "turn_test0001");
    expect(view.text).toBe("I read the chapter.");
    expect(view.model).toBe("OpenRouter · test-model");
    expect(view.note).toContain("120 in · 12 out");
    expect(view.context?.totalTokens).toBe(35);
    expect(view.context?.sections).toHaveLength(2);
    expect(view.undoAvailable).toBe(true);
    expect(view.changed).toBe(1);
    expect(view.tools[0]).toMatchObject({
      id: "call_1",
      name: "read_chapter",
      status: "end",
      input: { chapterId: "ch_test0001" },
      output: { ok: true, message: "Read it." }
    });
    expect(toolDetailText(view.tools[0]!)).toContain("Input:");
    expect(toolDetailText(view.tools[0]!)).toContain("Read it.");
  });

  test("shows a provider-reported cost instead of the unknown label", () => {
    const view = toChatMessage(
      message([{ type: "text", text: "Done." }], {
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          cachedInputTokens: 0,
          costUsd: 0.0012,
          costBasis: "reported",
          contextLength: 1_000
        }
      }),
      undefined
    );
    expect(view.note).toContain("$0.0012");
    expect(view.note).toContain("10% of 1,000 context");
    expect(view.note).not.toContain("cost not reported");
  });

  test("marks a provider failure as non-retryable after reload", () => {
    const view = toChatMessage(
      message([
        { type: "text", text: "Partial reply." },
        { type: "error", code: "auth", message: "Reconnect the provider." }
      ]),
      undefined
    );
    expect(view.failed).toBe(true);
    expect(view.retryable).toBe(false);
    expect(view.note).toBe("Reconnect the provider.");
    expect(view.errorCode).toBe("auth");
  });

  test("keeps a provider-named wait on a reloaded failure", () => {
    const view = toChatMessage(
      message([
        {
          type: "error",
          code: "rate-limit",
          message: "The provider asked us to slow down. Try again shortly.",
          retryAfterSeconds: 90
        }
      ]),
      undefined
    );
    expect(view.failed).toBe(true);
    expect(view.errorCode).toBe("rate-limit");
    expect(view.retryAfterSeconds).toBe(90);
  });

  test("names a wait in about-words, never a false precision", () => {
    expect(waitWords(45)).toBe("in about a minute");
    expect(waitWords(90)).toBe("in about 2 minutes");
    expect(waitWords(300)).toBe("in about 5 minutes");
  });

  test("names the model in plain words, falling back to its id", () => {
    const named = toChatMessage(
      message([{ type: "text", text: "Hi." }], {
        model: { provider: "openrouter", modelId: "test-model", connectionLabel: "OpenRouter", name: "Model A" }
      }),
      undefined
    );
    expect(named.model).toBe("OpenRouter · Model A");
    const unnamed = toChatMessage(
      message([{ type: "text", text: "Hi." }], {
        model: { provider: "openrouter", modelId: "test-model", connectionLabel: "OpenRouter" }
      }),
      undefined
    );
    expect(unnamed.model).toBe("OpenRouter · test-model");
  });

  test("shows a stopped turn as stopped, not failed", () => {
    const view = toChatMessage(
      message([{ type: "error", code: "stopped", message: "Stopped by the author." }]),
      undefined
    );
    expect(view.failed).toBeUndefined();
    expect(view.note).toBe("Stopped by the author.");
  });

  test("reloads a pending approval onto its turn message", () => {
    const view = toChatMessage(
      message(
        [
          { type: "text", text: "I can remove that memory." },
          {
            type: "approval",
            approvalId: "appr_test0001",
            turnId: "turn_test0001",
            name: "remove_memory",
            input: { memoryId: "mem_test0001" },
            status: "pending",
            requestedAt: AT
          }
        ],
        { turnId: "turn_test0001" }
      ),
      undefined
    );

    expect(view.approvals).toHaveLength(1);
    expect(view.approvals?.[0]).toMatchObject({
      id: "appr_test0001",
      turnId: "turn_test0001",
      name: "remove_memory",
      status: "pending"
    });
    expect(view.note).toBe("Waiting for your approval.");
  });

  test("keeps an answered approval with the final usage line", () => {
    const view = toChatMessage(
      message(
        [
          { type: "text", text: "The memory is gone." },
          {
            type: "approval",
            approvalId: "appr_test0001",
            turnId: "turn_test0001",
            name: "remove_memory",
            input: { memoryId: "mem_test0001" },
            status: "approved",
            requestedAt: AT,
            resolvedAt: AT
          }
        ],
        {
          turnId: "turn_test0001",
          usage: {
            inputTokens: 10,
            outputTokens: 5,
            cachedInputTokens: 0,
            costUsd: 0.001,
            costBasis: "reported"
          }
        }
      ),
      "turn_test0001"
    );

    expect(view.approvals?.[0]?.status).toBe("approved");
    expect(view.note).toContain("10 in · 5 out");
    expect(view.undoAvailable).toBe(true);
  });

  test("keeps raw detail behind a bounded disclosure", () => {
    const detail = toolDetailText({
      name: "overwrite_chapter",
      status: "end",
      input: { content: "A".repeat(5_000) }
    });
    expect(detail.length).toBeLessThan(4_100);
    expect(detail.endsWith("…")).toBe(true);
    expect(toolLabel("remove_memory")).toBe("Asked to remove a memory");
    expect(toolLabel("read_story_bible")).toBe("Read the Notebook");
    expect(approvalLabel("remove_memory")).toBe("Remove a saved memory?");
  });

  test("names a loaded approval target without exposing its id", () => {
    const approval = {
      id: "approval_test0001",
      turnId: "turn_test0001",
      name: "overwrite_chapter",
      input: { chapterId: "ch_test0001" },
      status: "pending" as const
    };
    const chapters = [
      { id: "ch_test0000", title: "First", order: 1 },
      { id: "ch_test0001", title: "The Painted Door", order: 2 }
    ];
    expect(approvalTarget(approval, chapters)).toEqual({
      id: "approval-target-approval_test0001",
      text: 'Chapter 2: "The Painted Door"'
    });
    expect(approvalTarget(approval, [{ id: "ch_other", title: "Other", order: 1 }])).toBeNull();
    expect(approvalTarget(approval, [])).toBeNull();
    expect(approvalTarget({ ...approval, input: null }, chapters)).toBeNull();
    expect(approvalTarget({ ...approval, input: { content: "No chapter" } }, chapters)).toBeNull();
  });

  test("uses the visible chapter position, not stored order gaps", () => {
    const approval = {
      id: "approval_gap0001",
      turnId: "turn_gap0001",
      name: "overwrite_chapter",
      input: { chapterId: "ch_gap0003" },
      status: "pending" as const
    };
    expect(
      approvalTarget(approval, [
        { id: "ch_gap0001", title: "First", order: 1 },
        { id: "ch_gap0003", title: "Third", order: 3 }
      ])
    ).toEqual({ id: "approval-target-approval_gap0001", text: 'Chapter 2: "Third"' });
  });

  test("names a prologue by its rail label and both merge chapters", () => {
    const prologue = {
      id: "approval_pro0001",
      turnId: "turn_pro0001",
      name: "overwrite_chapter",
      input: { chapterId: "ch_pro0001" },
      status: "pending" as const
    };
    expect(
      approvalTarget(prologue, [{ id: "ch_pro0001", title: "Before", order: 0, isPrologue: true }])
    ).toEqual({ id: "approval-target-approval_pro0001", text: 'Prologue: "Before"' });

    const merge = {
      id: "approval_mrg0001",
      turnId: "turn_mrg0001",
      name: "merge_chapters",
      input: { firstChapterId: "ch_mrg0002", secondChapterId: "ch_mrg0001" },
      status: "pending" as const
    };
    expect(
      approvalTarget(merge, [
        { id: "ch_mrg0001", title: "One", order: 1 },
        { id: "ch_mrg0002", title: "Two", order: 2 }
      ])
    ).toEqual({ id: "approval-target-approval_mrg0001", text: 'Chapter 1: "One" and Chapter 2: "Two"' });
  });

  test("keeps an unbound refusal on the visible step line after reload", () => {
    const refusal = "That chapter was not available when this change was proposed, so nothing was approved and nothing was overwritten. Read the book again.";
    const view = toChatMessage(
      message([
        { type: "tool-call", id: "call_late", name: "overwrite_chapter", input: { chapterId: "ch_late0001" } },
        {
          type: "tool-result",
          id: "call_late",
          name: "overwrite_chapter",
          isError: true,
          output: {
            ok: false,
            message: refusal,
            unavailable: true,
            chapterId: "ch_late0001",
            unboundChapterIds: ["ch_late0001"]
          }
        }
      ]),
      undefined
    );
    expect(keptNote(view.tools[0]!)).toEqual({ text: refusal });
    expect(view.tools[0]?.detail).toBe(refusal);
  });

  test("keeps an equal-body settlement on the visible step line after reload", () => {
    const settled = "“The arrival.” already matches the proposed text; nothing was written.";
    const view = toChatMessage(
      message([
        { type: "tool-call", id: "call_same", name: "overwrite_chapter", input: { chapterId: "ch_same0001" } },
        {
          type: "tool-result",
          id: "call_same",
          name: "overwrite_chapter",
          output: { ok: true, message: settled, alreadyMatched: true, chapterId: "ch_same0001" }
        }
      ]),
      undefined
    );
    expect(keptNote(view.tools[0]!)).toEqual({ text: settled });
    expect(view.tools[0]?.detail).toBe(settled);
  });

  test("keeps the generic failure detail for an unmarked error", () => {
    const view = toChatMessage(
      message([
        { type: "tool-call", id: "call_plain", name: "read_chapter", input: { chapterId: "ch_plain0001" } },
        {
          type: "tool-result",
          id: "call_plain",
          name: "read_chapter",
          isError: true,
          output: { ok: false, message: "The file could not be read." }
        }
      ]),
      undefined
    );
    expect(keptNote(view.tools[0]!)).toBeNull();
    expect(view.tools[0]?.detail).toBe("The tool failed.");
  });
});
