import { afterAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Catalogue } from "@ai-book-studio/core/providers/models";
import { ProviderError, type ConnectionSummary, type ModelInfo, type StoredCredential } from "@ai-book-studio/core/providers/types";
import type { ReviewEnvelope } from "@ai-book-studio/core/review/envelope";
import { Library } from "../src/main/library/store";
import type { ReviewProviders } from "../src/main/review/service";
import type { ReviewTransport } from "../src/main/review/transport";

const stamp = "2026-11-07T12:00:00Z";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

let validationGate: ReturnType<typeof deferred<void>> | null = null;
let enteredSignal = deferred<void>();
let buildEntered = false;

const actualFindings = await import("@ai-book-studio/core/review/findings");
const originalBuildReaderRun = actualFindings.buildReaderRun;
const actualExports = { ...actualFindings };
mock.module("@ai-book-studio/core/review/findings", () => ({
  ...actualExports,
  buildReaderRun: async (input: Parameters<typeof originalBuildReaderRun>[0]) => {
    buildEntered = true;
    enteredSignal.resolve();
    if (validationGate) await validationGate.promise;
    return originalBuildReaderRun(input);
  }
}));

const serviceEntry: string = "../src/main/review/service.ts?stop-during-output-validation";
const { ReaderReviewService } = await import(serviceEntry) as typeof import("../src/main/review/service");

afterAll(() => {
  mock.module("@ai-book-studio/core/review/findings", () => actualExports);
});

function connection(): ConnectionSummary {
  return { id: "conn_123456", provider: "meta", label: "Work account", kind: "api-key", createdAt: stamp };
}
function modelInfo(): ModelInfo {
  return {
    id: "muse-spark-1.3", name: "Muse Spark 1.3", contextLength: 1_048_576, supportsTools: true, supportsImages: true,
    inputPricePerMillion: 1.25, cachedInputPricePerMillion: 0.15, outputPricePerMillion: 4.25, trainingOnData: false,
    note: "Standard mode: prompts and completions are not used to train Meta models."
  };
}
function outputFor(envelope: ReviewEnvelope): string {
  return JSON.stringify({ runId: envelope.requestId, readerId: envelope.profile?.id, readerVersion: envelope.profile?.version, findings: [] });
}

class FakeProviders implements ReviewProviders {
  async list(): Promise<ConnectionSummary[]> { return [connection()]; }
  async models(_connectionId: string): Promise<Catalogue> { return { models: [modelInfo()], fetchedAt: stamp }; }
  async credential(connectionId: string): Promise<StoredCredential> {
    if (connectionId !== connection().id) throw new ProviderError("not-found", "No synthetic connection.");
    return { ...connection(), secret: "synthetic-secret" };
  }
}

class FakeTransport implements ReviewTransport {
  started = deferred<void>();
  async run(input: { envelope: ReviewEnvelope; credential: StoredCredential; signal: AbortSignal; guard: () => boolean }): Promise<{ output: string }> {
    this.started.resolve();
    return { output: outputFor(input.envelope) };
  }
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "studio-reader-stop-validation-"));
  const library = await Library.open(root);
  const book = await library.createBook({ title: "Synthetic stop validation book" });
  const chapter = await library.createChapter(book.id, { title: "The arrival", content: "Synthetic saved prose for validation." });
  await library.updateBook(book.id, {
    defaultProvider: "meta", defaultConnectionId: connection().id, defaultModelId: modelInfo().id
  });
  const transport = new FakeTransport();
  const service = new ReaderReviewService({ library: () => library, providers: new FakeProviders(), transport, now: () => stamp });
  const ready = await service.prepare({
    operation: "prepare", prepareId: "prepare-1", bookId: book.id, profileId: "reader-alpha",
    chapters: [{ chapterId: chapter.id, ranges: [{ start: 0, end: chapter.content.length }] }],
    prompt: "A synthetic reader request."
  });
  if (ready.kind !== "ready") throw new Error("Expected ready preparation");
  return { root, service, transport, ready };
}

describe("Stop during output validation", () => {
  test("Stop after the gated buildReaderRun is entered settles stopped when the gate is released", async () => {
    const f = await fixture();
    try {
      buildEntered = false;
      enteredSignal = deferred<void>();
      validationGate = deferred<void>();
      const start = f.service.start({ operation: "start", requestId: f.ready.requestId, scopeDigest: f.ready.scopeDigest });
      await enteredSignal.promise;
      expect(buildEntered).toBe(true);
      expect(await f.service.stop({ operation: "stop", requestId: f.ready.requestId })).toBe("stopped");
      validationGate.resolve();
      validationGate = null;
      await expect(start).resolves.toEqual({ kind: "stopped" });
    } finally {
      validationGate?.resolve();
      validationGate = null;
      await rm(f.root, { recursive: true, force: true });
    }
  });

  test("the same gated validation without Stop completes", async () => {
    const f = await fixture();
    try {
      buildEntered = false;
      enteredSignal = deferred<void>();
      validationGate = deferred<void>();
      const start = f.service.start({ operation: "start", requestId: f.ready.requestId, scopeDigest: f.ready.scopeDigest });
      await enteredSignal.promise;
      expect(buildEntered).toBe(true);
      validationGate.resolve();
      validationGate = null;
      const result = await start;
      expect(result.kind).toBe("completed");
    } finally {
      validationGate?.resolve();
      validationGate = null;
      await rm(f.root, { recursive: true, force: true });
    }
  });
});
