import { expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, opendir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simulateReadableStream, wrapLanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { AgentEvent } from "@ai-book-studio/core/agent";
import { measureSdkContextEnvelope, type SdkContextEnvelopeInput } from "@ai-book-studio/core/agent/context";
import type { StoredCredential } from "@ai-book-studio/core/providers/types";
import { AgentRuntime } from "../src/main/agent/runtime";
import { Library } from "../src/main/library/store";
import type { ProviderService } from "../src/main/providers";
import type { Studio } from "../src/main/studio";

const MODEL_ID = "synthetic-context-model";
const CALL_ID = "synthetic-context-read";
const WINDOW = 1_000;
const OUTPUT = 200;
const INPUT_RESERVE = 20;
const USAGE = {
  inputTokens: { total: 700, noCache: 700, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 12, text: 12, reasoning: undefined }
};

type Terminal = Extract<AgentEvent, { type: "done" | "error" | "stopped" }>;
type Attempt = { bytes: number; toolMessageBytes: number; estimate: number; total: number; requestDigest: string };

/** Fingerprint only this synthetic SDK prompt/tool/cap fixture, not an actual provider payload. */
function fixtureDigest(input: SdkContextEnvelopeInput): string {
  return createHash("sha256").update(JSON.stringify({
    prompt: input.prompt, tools: input.tools ?? [], maxOutputTokens: input.maxOutputTokens
  }), "utf8").digest("hex");
}

/** Inspect at most one raw entry; absence, empty and nonempty are distinct. */
async function checkpointDirectoryState(root: string, bookId: string): Promise<"absent" | "empty" | "nonempty"> {
  const path = join(root, "books", bookId, ".studio", "checkpoints");
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Unexpected synthetic checkpoint directory.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw error;
  }
  const directory = await opendir(path);
  try {
    return await directory.read() === null ? "empty" : "nonempty";
  } finally {
    await directory.close();
  }
}

test("synthetic SDK boundary refuses the enlarged tool-result request before a second model send", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-context-boundary-"));
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const library = await Library.open(root);
    const book = await library.createBook({ title: "Synthetic context fixture" });
    const credential: StoredCredential = {
      id: "conn_test0001", provider: "openrouter", label: "Synthetic connection", kind: "api-key",
      createdAt: "2026-12-29T00:00:00Z", secret: "sk-test"
    };
    await library.updateBook(book.id, {
      defaultProvider: "openrouter", defaultConnectionId: credential.id, defaultModelId: MODEL_ID
    });
    const chapter = await library.createChapter(book.id, {
      title: "Synthetic chapter", content: "Synthetic harbor lantern. ".repeat(40).trim() + "\n"
    });
    const before = await library.readChapter(book.id, chapter.id);
    const checkpointBefore = await checkpointDirectoryState(root, book.id);
    expect(["absent", "empty"]).toContain(checkpointBefore);
    const studio = { library, requireLibrary: () => library } as unknown as Studio;
    const providers = {
      credential: async () => credential,
      models: async () => ({
        models: [{ id: MODEL_ID, name: "Synthetic model", contextLength: WINDOW, supportsTools: true,
          supportsImages: false, inputPricePerMillion: null, outputPricePerMillion: null }],
        fetchedAt: "2026-12-29T00:00:00Z"
      })
    } as unknown as ProviderService;

    // The second scripted stream is a canary: it must never reach the underlying mock.
    const model = new MockLanguageModelV4({
      provider: "synthetic-context",
      modelId: MODEL_ID,
      doStream: [
        { stream: simulateReadableStream({ chunks: [
          { type: "stream-start", warnings: [] },
          { type: "tool-call", toolCallId: CALL_ID, toolName: "read_chapter", input: JSON.stringify({ chapterId: chapter.id }) },
          { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, logprobs: undefined, usage: USAGE }
        ] }) },
        { stream: simulateReadableStream({ chunks: [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "blocked" },
          { type: "text-delta", id: "blocked", delta: "Synthetic second send must never occur." },
          { type: "text-end", id: "blocked" },
          { type: "finish", finishReason: { unified: "stop", raw: undefined }, logprobs: undefined, usage: USAGE }
        ] }) }
      ]
    });
    const attempts: Attempt[] = [];
    // Test-only middleware injected at the real SDK model edge. The estimates
    // are explicit synthetic facts matched to the fixture result, not byte-to-token
    // conversions or a production model tokenizer. No production host is unlocked.
    const wrapped = wrapLanguageModel({
      model,
      middleware: {
        specificationVersion: "v4",
        transformParams: async ({ type, params }) => {
          if (type !== "stream") throw new Error("Unexpected synthetic generate transform.");
          return { ...params, maxOutputTokens: OUTPUT };
        },
        wrapGenerate: async () => { throw new Error("Unexpected synthetic generate path."); },
        wrapStream: async ({ model: actualModel, params, doStream }) => {
          params.abortSignal?.throwIfAborted();
          if (actualModel !== model || actualModel.modelId !== MODEL_ID ||
              actualModel.provider !== "synthetic-context" || params.maxOutputTokens !== OUTPUT) {
            throw new Error("Unexpected synthetic route or output reserve.");
          }
          const envelope = measureSdkContextEnvelope(params, WINDOW);
          if (!envelope.bytes || envelope.requestedOutputTokens !== OUTPUT || envelope.contextWindowTokens !== WINDOW) {
            throw new Error("Unqualified synthetic SDK envelope.");
          }
          if (!params.prompt.some((message) => message.role === "system") ||
              !params.prompt.some((message) => message.role === "user" &&
                message.content.some((part) => part.type === "text" && part.text === "Read the synthetic chapter.")) ||
              !params.tools?.some((tool) => tool.name === "read_chapter")) {
            throw new Error("Unexpected synthetic instructions or tool catalog.");
          }
          const toolMessages = params.prompt.filter((message) => message.role === "tool");
          // Derive every component from the actual SDK request, including its generated
          // book/chapter identities. These are independent JSON byte counts, not additive
          // wire bytes, real tokenizer output, or provider-reported usage/cost.
          const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");
          const systemMessages = params.prompt.filter((message) => message.role === "system");
          const historyMessages = params.prompt.filter((message) =>
            message.role === "user" || message.role === "assistant");
          const tools = params.tools ?? [];
          const expectedBytes = Object.freeze({
            systemMessages: jsonBytes(systemMessages),
            historyMessages: jsonBytes(historyMessages),
            toolMessages: jsonBytes(toolMessages),
            toolDefinitions: jsonBytes(tools),
            promptAndTools: jsonBytes({ prompt: params.prompt, tools })
          });
          expect(envelope).toEqual({
            measurement: "sdk-json-utf8",
            bytes: expectedBytes,
            contextWindowTokens: WINDOW,
            requestedOutputTokens: OUTPUT,
            inputTokens: null,
            admission: "unqualified"
          });
          expect(expectedBytes.systemMessages).toBeGreaterThan(2);
          expect(expectedBytes.historyMessages).toBeGreaterThan(2);
          expect(expectedBytes.toolDefinitions).toBeGreaterThan(2);
          const toolParts = toolMessages.flatMap((message) => message.content);
          const exactResult = toolParts.length === 1 && toolParts.some((part) => {
            if (part.type !== "tool-result" || part.toolCallId !== CALL_ID ||
                part.toolName !== "read_chapter" || part.output.type !== "json") return false;
            const value = part.output.value;
            return typeof value === "object" && value !== null && !Array.isArray(value) &&
              "ok" in value && "id" in value && "text" in value &&
              value.ok === true && value.id === chapter.id && value.text === before.content;
          });
          if (toolParts.length !== 0 && !exactResult) throw new Error("Unexpected synthetic tool result.");
          // The first request is fixture-known; a second request is qualified only
          // when the full exact saved chapter result is present (no truncation).
          if (toolMessages.length > 0 && !exactResult) throw new Error("Unqualified synthetic continuation.");
          const estimate = exactResult ? 800 : 700;
          const total = estimate + INPUT_RESERVE + OUTPUT;
          attempts.push({
            bytes: envelope.bytes.promptAndTools, toolMessageBytes: envelope.bytes.toolMessages,
            estimate, total, requestDigest: fixtureDigest(params)
          });
          if (total > WINDOW) throw new Error("Synthetic context window exceeded before model send.");
          params.abortSignal?.throwIfAborted();
          return doStream();
        }
      }
    });

    const events: AgentEvent[] = [];
    let resolveTerminal!: (event: Terminal) => void;
    const terminal = new Promise<Terminal>((resolve, reject) => {
      resolveTerminal = resolve;
      timeout = setTimeout(() => reject(new Error("Synthetic context turn did not settle.")), 5_000);
    });
    const runtime = new AgentRuntime(studio, providers, (event) => {
      events.push(event);
      if (event.type === "done" || event.type === "error" || event.type === "stopped") resolveTerminal(event);
    }, () => wrapped);
    const started = await runtime.start({
      bookId: book.id, chapterId: chapter.id, mode: "discuss", prompt: "Read the synthetic chapter."
    });
    const outcome = await terminal;
    expect(outcome).toMatchObject({ type: "error", code: "context", turnId: started.turnId, changed: 0 });

    // Two final SDK envelopes reached the test guard, but only one underlying
    // mock transport call was made. A retry, truncation or skipped guard fails.
    expect(attempts).toHaveLength(2);
    expect(attempts.map(({ estimate, total }) => [estimate, total])).toEqual([[700, 920], [800, 1_020]]);
    expect(attempts[0]?.toolMessageBytes).toBe(2);
    expect(attempts[1]!.toolMessageBytes).toBeGreaterThan(attempts[0]!.toolMessageBytes);
    expect(attempts[1]!.bytes).toBeGreaterThan(attempts[0]!.bytes);
    expect(attempts[1]!.requestDigest).not.toBe(attempts[0]!.requestDigest);
    expect(model.doStreamCalls).toHaveLength(1);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(fixtureDigest(model.doStreamCalls[0]!)).toBe(attempts[0]!.requestDigest);
    expect(events.filter((event) => event.type === "done" || event.type === "error" || event.type === "stopped")).toHaveLength(1);
    expect(events.filter((event) => event.type === "approval")).toHaveLength(0);
    expect(events.filter((event) => event.type === "tool" && event.status === "end")).toEqual([
      expect.objectContaining({ type: "tool", status: "end", id: CALL_ID, name: "read_chapter",
        output: expect.objectContaining({ ok: true, id: chapter.id, text: before.content }) })
    ]);
    expect(runtime.isWorking(book.id)).toBe(false);
    expect(await checkpointDirectoryState(root, book.id)).toBe(checkpointBefore);
    // Independent library/store reopen of the disposable folder, not a process restart.
    const reopened = await Library.open(root);
    expect(reopened).not.toBe(library);
    expect(reopened.threads).not.toBe(library.threads);
    expect(await checkpointDirectoryState(root, book.id)).toBe(checkpointBefore);
    const restored = await reopened.readChapter(book.id, chapter.id);
    expect(restored.hash).toBe(before.hash);
    expect(restored.content).toBe(before.content);
    expect(restored.version).toBe(before.version);
    // Checked read and failed attempt remain in the independently reopened thread; no fake reply.
    const thread = await reopened.threads.read(book.id, started.threadId);
    expect(thread?.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    // A failed synthetic attempt has no persisted authoritative provider usage or cost.
    // The test's explicit estimates and measured JSON bytes do not become that record.
    expect(thread?.messages[1]?.usage).toBeUndefined();
    const parts = thread?.messages[1]?.parts ?? [];
    expect(parts.filter((part) => part.type === "tool-result")).toEqual([
      expect.objectContaining({ type: "tool-result", id: CALL_ID, name: "read_chapter",
        output: expect.objectContaining({ ok: true, id: chapter.id, text: before.content }) })
    ]);
    expect(parts).toContainEqual(expect.objectContaining({ type: "error", code: "context" }));
    expect(JSON.stringify(parts)).not.toContain("Synthetic second send must never occur.");
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    await rm(root, { recursive: true, force: true });
  }
});
