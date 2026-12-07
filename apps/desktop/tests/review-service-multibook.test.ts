import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Catalogue } from "@ai-book-studio/core/providers/models";
import { ProviderError, type ConnectionSummary, type ModelInfo, type StoredCredential } from "@ai-book-studio/core/providers/types";
import type { ReviewEnvelope } from "@ai-book-studio/core/review/envelope";
import type { ReaderReviewPrepareMultiBookRequest, ReaderReviewPrepareRequest } from "@ai-book-studio/core/review/reader-api";
import { Library } from "../src/main/library/store";
import { ReaderReviewService, type ReviewLibrary, type ReviewProviders } from "../src/main/review/service";
import type { ReviewTransport } from "../src/main/review/transport";

const stamp = "2026-11-07T12:00:00Z";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function connection(overrides: Partial<ConnectionSummary> = {}): ConnectionSummary {
  return { id: "conn_123456", provider: "meta", label: "Work account", kind: "api-key", createdAt: stamp, ...overrides };
}
function model(overrides: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id: "muse-spark-1.3", name: "Muse Spark 1.3", contextLength: 1_048_576, supportsTools: true, supportsImages: true,
    inputPricePerMillion: 1.25, cachedInputPricePerMillion: 0.15, outputPricePerMillion: 4.25, trainingOnData: false,
    note: "Standard mode: prompts and completions are not used to train Meta models.", ...overrides
  };
}
function outputFor(envelope: ReviewEnvelope): string {
  return JSON.stringify({ runId: envelope.requestId, readerId: envelope.profile?.id,
    readerVersion: envelope.profile?.version, findings: [] });
}
const contributorModel = {
  id: "muse-spark-1.3-contributor", name: "Muse Spark 1.3 Contributor", trainingOnData: true,
  note: "Contributor mode: Meta may use this book's prompts and responses to train its models."
};

class FakeProviders implements ReviewProviders {
  readonly calls = { list: 0, models: 0, credential: 0 };
  connections: ConnectionSummary[];
  catalogue: Catalogue;
  gate: Promise<void> | null = null;
  entered = deferred<void>();
  constructor(connections: ConnectionSummary[], catalogue: Catalogue) {
    this.connections = connections;
    this.catalogue = catalogue;
  }
  async list(): Promise<ConnectionSummary[]> { this.calls.list++; return this.connections; }
  async models(_connectionId: string): Promise<Catalogue> {
    this.calls.models++;
    if (this.gate) { this.entered.resolve(); await this.gate; }
    return this.catalogue;
  }
  async credential(connectionId: string): Promise<StoredCredential> {
    this.calls.credential++;
    const found = this.connections.find((entry) => entry.id === connectionId);
    if (!found) throw new ProviderError("not-found", "No synthetic connection.");
    return { ...found, secret: "synthetic-secret" };
  }
}

class FakeTransport implements ReviewTransport {
  readonly calls: Array<{ envelope: ReviewEnvelope; credential: StoredCredential; signal: AbortSignal; guard: () => boolean }> = [];
  async run(input: { envelope: ReviewEnvelope; credential: StoredCredential; signal: AbortSignal; guard: () => boolean }): Promise<{ output: string }> {
    this.calls.push(input);
    return { output: outputFor(input.envelope) };
  }
}

async function fixture(options: {
  connection?: Partial<ConnectionSummary>;
  model?: Partial<ModelInfo>;
  supported?: boolean;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "studio-reader-multibook-"));
  roots.push(root);
  const library = await Library.open(root);
  const first = await library.createBook({ title: "Synthetic first book" });
  const firstChapter = await library.createChapter(first.id, { title: "First arrival", content: "Synthetic saved prose for the first book." });
  const second = await library.createBook({ title: "Synthetic second book" });
  const secondChapter = await library.createChapter(second.id, { title: "Second arrival", content: "Synthetic saved prose for the second book." });
  const selectedConnection = connection(options.connection);
  const selectedModel = model(options.model);
  for (const book of [first, second]) {
    await library.updateBook(book.id, {
      defaultProvider: selectedConnection.provider,
      defaultConnectionId: selectedConnection.id,
      defaultModelId: selectedModel.id
    });
  }
  const providers = new FakeProviders([selectedConnection], { models: [selectedModel], fetchedAt: stamp });
  const transport = new FakeTransport();
  const service = new ReaderReviewService({ library: () => library, providers, transport, now: () => stamp,
    ...(options.supported === undefined ? {} : { supported: options.supported }) });
  return { root, library, first, firstChapter, second, secondChapter, providers, transport, service, selectedConnection, selectedModel };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function bookEntries(f: Fixture) {
  return [
    { bookId: f.first.id, chapterId: f.firstChapter.id, content: f.firstChapter.content },
    { bookId: f.second.id, chapterId: f.secondChapter.id, content: f.secondChapter.content }
  ];
}

function multiRequest(entries: Array<{ bookId: string; chapterId: string; content: string }>, options: {
  prompt?: string; prepareId?: string; profileId?: "reader-alpha" | "reader-beta";
} = {}): ReaderReviewPrepareMultiBookRequest {
  return {
    operation: "prepareMultiBook", prepareId: options.prepareId ?? "prepare-1",
    profileId: options.profileId ?? "reader-alpha",
    books: entries.map((entry) => ({
      bookId: entry.bookId,
      chapters: [{ chapterId: entry.chapterId, ranges: [{ start: 0, end: entry.content.length }] }]
    })),
    prompt: options.prompt ?? "A synthetic multi-book reader request."
  };
}

function singleRequest(f: Fixture, prepareId = "prepare-single"): ReaderReviewPrepareRequest {
  return {
    operation: "prepare", prepareId, bookId: f.first.id, profileId: "reader-alpha",
    chapters: [{ chapterId: f.firstChapter.id, ranges: [{ start: 0, end: f.firstChapter.content.length }] }],
    prompt: "A synthetic single-book reader request."
  };
}

async function preparedMulti(f: Fixture, prepareId = "prepare-1") {
  const result = await f.service.prepareMultiBook(multiRequest(bookEntries(f), { prepareId }));
  if (result.kind !== "ready") throw new Error(`Expected ready, got ${result.reason}`);
  return result;
}

describe("multi-book reader prepare and start", () => {
  test("two books prepare one disclosure and start completes one run over both books with a single shared fetch", async () => {
    const f = await fixture();
    const result = await preparedMulti(f);
    expect(f.providers.calls).toEqual({ list: 1, models: 1, credential: 0 });
    expect(f.transport.calls).toHaveLength(0);
    expect(result.envelope.books.map((book) => book.bookId)).toEqual([f.first.id, f.second.id]);
    expect(result.envelope.sources.map((source) => source.sourceId)).toEqual([
      `chapter:${f.first.id}:${f.firstChapter.id}`, `chapter:${f.second.id}:${f.secondChapter.id}`
    ]);
    expect(result.terms.map((terms) => terms.bookId)).toEqual([f.first.id, f.second.id]);
    expect(result.usage.books).toBe(2);
    expect(result.envelope.books.every((book) => book.enabledTools.length === 0)).toBe(true);

    const completed = await f.service.start({ operation: "start", requestId: result.requestId, scopeDigest: result.scopeDigest });
    expect(completed.kind).toBe("completed");
    expect(f.providers.calls).toEqual({ list: 2, models: 2, credential: 1 });
    expect(f.transport.calls).toHaveLength(1);
    expect(f.transport.calls[0]?.envelope.sources.map((source) => source.sourceId)).toEqual([
      `chapter:${f.first.id}:${f.firstChapter.id}`, `chapter:${f.second.id}:${f.secondChapter.id}`
    ]);
  });

  test("a one-book multi-book prepare stays namespaced and digests apart from the equivalent single-book prepare", async () => {
    const f = await fixture();
    const multi = await f.service.prepareMultiBook(multiRequest(bookEntries(f).slice(0, 1), { prepareId: "prepare-multi" }));
    if (multi.kind !== "ready") throw new Error(`Expected ready, got ${multi.reason}`);
    expect(multi.envelope.sources.map((source) => source.sourceId)).toEqual([`chapter:${f.first.id}:${f.firstChapter.id}`]);
    const single = await f.service.prepare(singleRequest(f, "prepare-single"));
    if (single.kind !== "ready") throw new Error(`Expected ready, got ${single.reason}`);
    expect(single.envelope.sources.map((source) => source.sourceId)).toEqual([`chapter:${f.firstChapter.id}`]);
    expect(multi.scopeDigest).not.toBe(single.scopeDigest);
    expect(f.transport.calls).toHaveLength(0);
  });

  test("unsatisfied second-book consent discloses ready but blocks start with zero sends", async () => {
    const f = await fixture({ model: contributorModel });
    await f.library.updateBook(f.first.id, { allowContributorTraining: true });
    const result = await preparedMulti(f);
    expect(result.envelope.books.map((book) => book.consentSatisfied)).toEqual([true, false]);
    expect(await f.service.start({ operation: "start", requestId: result.requestId, scopeDigest: result.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "consent" });
    expect(f.providers.calls.credential).toBe(0);
    expect(f.transport.calls).toHaveLength(0);
  });

  test("consent flipped in either direction between prepare and start blocks start with zero sends", async () => {
    const revoked = await fixture({ model: contributorModel });
    await revoked.library.updateBook(revoked.first.id, { allowContributorTraining: true });
    await revoked.library.updateBook(revoked.second.id, { allowContributorTraining: true });
    const revokedReady = await preparedMulti(revoked);
    await revoked.library.updateBook(revoked.second.id, { allowContributorTraining: false });
    expect(await revoked.service.start({ operation: "start", requestId: revokedReady.requestId, scopeDigest: revokedReady.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "consent" });
    expect(revoked.providers.calls.credential).toBe(0);
    expect(revoked.transport.calls).toHaveLength(0);

    const granted = await fixture({ model: contributorModel });
    const grantedReady = await preparedMulti(granted);
    await granted.library.updateBook(granted.first.id, { allowContributorTraining: true });
    await granted.library.updateBook(granted.second.id, { allowContributorTraining: true });
    expect(await granted.service.start({ operation: "start", requestId: grantedReady.requestId, scopeDigest: grantedReady.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "consent" });
    expect(granted.providers.calls.credential).toBe(0);
    expect(granted.transport.calls).toHaveLength(0);
  });

  test("a catalogue contributor marking changed between prepare and start blocks start with zero sends", async () => {
    const f = await fixture();
    const result = await preparedMulti(f);
    f.providers.catalogue = { models: [model({ trainingOnData: true,
      note: "Contributor mode: Meta may use this book's prompts and responses to train its models." })], fetchedAt: stamp };
    expect(await f.service.start({ operation: "start", requestId: result.requestId, scopeDigest: result.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "consent" });
    expect(f.providers.calls.credential).toBe(0);
    expect(f.transport.calls).toHaveLength(0);
  });
});

describe("multi-book destination rule", () => {
  test("a second book without defaults, or with only one of connection and model, refuses no-model before any provider call", async () => {
    const missing = await fixture();
    await missing.library.updateBook(missing.second.id, { defaultConnectionId: null, defaultModelId: null });
    expect(await missing.service.prepareMultiBook(multiRequest(bookEntries(missing))))
      .toEqual({ kind: "blocked", reason: "no-model" });
    expect(missing.providers.calls).toEqual({ list: 0, models: 0, credential: 0 });
    expect(missing.transport.calls).toHaveLength(0);

    const partial = await fixture();
    await partial.library.updateBook(partial.second.id, { defaultModelId: null });
    expect(await partial.service.prepareMultiBook(multiRequest(bookEntries(partial))))
      .toEqual({ kind: "blocked", reason: "no-model" });
    expect(partial.providers.calls).toEqual({ list: 0, models: 0, credential: 0 });
    expect(partial.transport.calls).toHaveLength(0);
  });

  test("books naming different models, or different connections with the identical model, refuse invalid-selection before any provider call", async () => {
    const models = await fixture();
    await models.library.updateBook(models.second.id, { defaultModelId: "muse-spark-1.3-other" });
    expect(await models.service.prepareMultiBook(multiRequest(bookEntries(models))))
      .toEqual({ kind: "blocked", reason: "invalid-selection" });
    expect(models.providers.calls).toEqual({ list: 0, models: 0, credential: 0 });

    const connections = await fixture();
    await connections.library.updateBook(connections.second.id, { defaultConnectionId: "conn_999999" });
    expect(await connections.service.prepareMultiBook(multiRequest(bookEntries(connections))))
      .toEqual({ kind: "blocked", reason: "invalid-selection" });
    expect(connections.providers.calls).toEqual({ list: 0, models: 0, credential: 0 });
    expect(connections.transport.calls).toHaveLength(0);
  });

  test("second-book defaults changed or removed after prepare block start before any provider call", async () => {
    const changed = await fixture();
    const changedReady = await preparedMulti(changed);
    const changedCalls = { ...changed.providers.calls };
    await changed.library.updateBook(changed.second.id, { defaultModelId: "muse-spark-1.3-other" });
    expect(await changed.service.start({ operation: "start", requestId: changedReady.requestId, scopeDigest: changedReady.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(changed.providers.calls).toEqual(changedCalls);
    expect(changed.transport.calls).toHaveLength(0);

    const removed = await fixture();
    const removedReady = await preparedMulti(removed);
    const removedCalls = { ...removed.providers.calls };
    await removed.library.updateBook(removed.second.id, { defaultConnectionId: null, defaultModelId: null });
    expect(await removed.service.start({ operation: "start", requestId: removedReady.requestId, scopeDigest: removedReady.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(removed.providers.calls).toEqual(removedCalls);
    expect(removed.transport.calls).toHaveLength(0);
  });

  test("a shared connection missing at start short-circuits to changed after the list and before the catalogue fetch", async () => {
    const f = await fixture();
    const result = await preparedMulti(f);
    const before = { ...f.providers.calls };
    f.providers.connections = [];
    expect(await f.service.start({ operation: "start", requestId: result.requestId, scopeDigest: result.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(f.providers.calls).toEqual({ list: before.list + 1, models: before.models, credential: before.credential });
    expect(f.transport.calls).toHaveLength(0);
  });
});

describe("multi-book failure and recovery", () => {
  test("a second-book read failure refuses unavailable and registers nothing", async () => {
    const f = await fixture();
    let current: ReviewLibrary = {
      readBook: async (bookId: string) => {
        if (bookId === f.second.id) throw new Error("synthetic second-book read failure");
        return f.library.readBook(bookId);
      }
    };
    const service = new ReaderReviewService({ library: () => current, providers: f.providers, transport: f.transport, now: () => stamp });
    expect(await service.prepareMultiBook(multiRequest(bookEntries(f))))
      .toEqual({ kind: "blocked", reason: "unavailable" });
    expect(f.providers.calls).toEqual({ list: 0, models: 0, credential: 0 });
    expect(f.transport.calls).toHaveLength(0);
    current = f.library;
    const retry = await service.prepareMultiBook(multiRequest(bookEntries(f)));
    expect(retry.kind).toBe("ready");
  });

  test("host blocks map like single-book prepare with the same fetch shape", async () => {
    const missing = await fixture();
    missing.providers.connections = [];
    expect(await missing.service.prepareMultiBook(multiRequest(bookEntries(missing))))
      .toEqual({ kind: "blocked", reason: "unavailable" });
    expect(missing.providers.calls).toEqual({ list: 1, models: 0, credential: 0 });

    const permission = await fixture({ connection: { kind: "chatgpt-plan", planUsable: false, provider: "openai" } });
    expect(await permission.service.prepareMultiBook(multiRequest(bookEntries(permission))))
      .toEqual({ kind: "blocked", reason: "permission" });
    expect(permission.transport.calls).toHaveLength(0);

    const absent = await fixture();
    absent.providers.catalogue = { models: [], fetchedAt: stamp };
    expect(await absent.service.prepareMultiBook(multiRequest(bookEntries(absent))))
      .toEqual({ kind: "blocked", reason: "no-model" });
    expect(absent.providers.calls).toEqual({ list: 1, models: 1, credential: 0 });
    expect(absent.transport.calls).toHaveLength(0);
  });

  test("start-time host blocks follow the single-book start mapping", async () => {
    const permission = await fixture({ connection: { kind: "chatgpt-plan", planUsable: true, provider: "openai" } });
    const permissionReady = await preparedMulti(permission);
    permission.providers.connections = [{ ...permission.selectedConnection, planUsable: false }];
    expect(await permission.service.start({ operation: "start", requestId: permissionReady.requestId, scopeDigest: permissionReady.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "permission" });
    expect(permission.providers.calls.credential).toBe(0);
    expect(permission.transport.calls).toHaveLength(0);

    const absent = await fixture();
    const absentReady = await preparedMulti(absent);
    absent.providers.catalogue = { models: [], fetchedAt: stamp };
    expect(await absent.service.start({ operation: "start", requestId: absentReady.requestId, scopeDigest: absentReady.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(absent.providers.calls.credential).toBe(0);
    expect(absent.transport.calls).toHaveLength(0);
  });

  test("an unsupported host refuses multi-book prepare before any library read", async () => {
    const f = await fixture({ supported: false });
    let reads = 0;
    const counting: ReviewLibrary = {
      readBook: async (bookId: string) => { reads++; return f.library.readBook(bookId); }
    };
    const service = new ReaderReviewService({ library: () => counting, providers: f.providers, transport: f.transport, now: () => stamp, supported: false });
    expect(await service.prepareMultiBook(multiRequest(bookEntries(f))))
      .toEqual({ kind: "blocked", reason: "unavailable" });
    expect(reads).toBe(0);
    expect(f.providers.calls).toEqual({ list: 0, models: 0, credential: 0 });
    expect(f.transport.calls).toHaveLength(0);
  });

  test("a duplicate book refuses invalid-selection and registers nothing", async () => {
    const f = await fixture();
    const entries = bookEntries(f);
    const duplicate = entries[0];
    if (!duplicate) throw new Error("Expected two fixture books");
    expect(await f.service.prepareMultiBook(multiRequest([duplicate, duplicate])))
      .toEqual({ kind: "blocked", reason: "invalid-selection" });
    expect(f.providers.calls).toEqual({ list: 0, models: 0, credential: 0 });
    expect(f.transport.calls).toHaveLength(0);
    expect((await f.service.prepareMultiBook(multiRequest(entries))).kind).toBe("ready");
  });

  test("cross-book item overflow refuses scope-too-large with the existing detail copy and registers nothing", async () => {
    const f = await fixture();
    const longFirst = await f.library.createChapter(f.first.id, { title: "Long first", content: "a".repeat(200) });
    const longSecond = await f.library.createChapter(f.second.id, { title: "Long second", content: "b".repeat(200) });
    const ranges = (count: number) => Array.from({ length: count }, (_, index) => ({ start: index * 2, end: index * 2 + 1 }));
    const overflowing: ReaderReviewPrepareMultiBookRequest = {
      operation: "prepareMultiBook", prepareId: "prepare-1", profileId: "reader-alpha",
      books: [
        { bookId: f.first.id, chapters: [{ chapterId: longFirst.id, ranges: ranges(33) }] },
        { bookId: f.second.id, chapters: [{ chapterId: longSecond.id, ranges: ranges(32) }] }
      ],
      prompt: "A synthetic multi-book reader request."
    };
    expect(await f.service.prepareMultiBook(overflowing)).toEqual({ kind: "blocked", reason: "scope-too-large",
      detail: "At most 64 source items can be reviewed at once." });
    expect(f.providers.calls).toEqual({ list: 0, models: 0, credential: 0 });
    expect(f.transport.calls).toHaveLength(0);
    expect((await f.service.prepareMultiBook(multiRequest(bookEntries(f)))).kind).toBe("ready");
  });
});

describe("multi-book registry and lifecycle", () => {
  test("a duplicate prepareId across operations in both directions refuses the second prepare", async () => {
    const singleFirst = await fixture();
    expect((await singleFirst.service.prepare(singleRequest(singleFirst))).kind).toBe("ready");
    expect(await singleFirst.service.prepareMultiBook(multiRequest(bookEntries(singleFirst), { prepareId: "prepare-single" })))
      .toEqual({ kind: "blocked", reason: "changed" });

    const multiFirst = await fixture();
    expect((await multiFirst.service.prepareMultiBook(multiRequest(bookEntries(multiFirst)))).kind).toBe("ready");
    expect(await multiFirst.service.prepare(singleRequest(multiFirst, "prepare-1")))
      .toEqual({ kind: "blocked", reason: "changed" });

    const multiMulti = await fixture();
    expect((await multiMulti.service.prepareMultiBook(multiRequest(bookEntries(multiMulti)))).kind).toBe("ready");
    expect(await multiMulti.service.prepareMultiBook(multiRequest(bookEntries(multiMulti))))
      .toEqual({ kind: "blocked", reason: "changed" });
  });

  test("stop and cancel on a multi-book pending behave like single-book with zero sends", async () => {
    const stopped = await fixture();
    const stoppedReady = await preparedMulti(stopped);
    expect(await stopped.service.stop({ operation: "stop", requestId: stoppedReady.requestId })).toBe("not-started");
    expect(await stopped.service.start({ operation: "start", requestId: stoppedReady.requestId, scopeDigest: stoppedReady.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(stopped.transport.calls).toHaveLength(0);

    const cancelled = await fixture();
    const cancelledReady = await preparedMulti(cancelled);
    expect(await cancelled.service.cancelPrepare({ operation: "cancelPrepare", prepareId: cancelledReady.prepareId })).toBe("cancelled");
    expect(await cancelled.service.start({ operation: "start", requestId: cancelledReady.requestId, scopeDigest: cancelledReady.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(cancelled.transport.calls).toHaveLength(0);
  });

  test("one single and one multi pending coexist without cross-talk", async () => {
    const f = await fixture();
    const singleReady = await f.service.prepare(singleRequest(f, "prepare-s1"));
    if (singleReady.kind !== "ready") throw new Error("Expected a ready single preparation");
    const multiReady = await f.service.prepareMultiBook(multiRequest(bookEntries(f), { prepareId: "prepare-m1" }));
    if (multiReady.kind !== "ready") throw new Error("Expected a ready multi preparation");
    expect((await f.service.start({ operation: "start", requestId: singleReady.requestId, scopeDigest: singleReady.scopeDigest })).kind)
      .toBe("completed");
    expect((await f.service.start({ operation: "start", requestId: multiReady.requestId, scopeDigest: multiReady.scopeDigest })).kind)
      .toBe("completed");
    expect(f.transport.calls).toHaveLength(2);

    const stoppedSingle = await f.service.prepare(singleRequest(f, "prepare-s2"));
    if (stoppedSingle.kind !== "ready") throw new Error("Expected a ready single preparation");
    const keptMulti = await f.service.prepareMultiBook(multiRequest(bookEntries(f), { prepareId: "prepare-m2" }));
    if (keptMulti.kind !== "ready") throw new Error("Expected a ready multi preparation");
    expect(await f.service.stop({ operation: "stop", requestId: stoppedSingle.requestId })).toBe("not-started");
    expect((await f.service.start({ operation: "start", requestId: keptMulti.requestId, scopeDigest: keptMulti.scopeDigest })).kind)
      .toBe("completed");

    const keptSingle = await f.service.prepare(singleRequest(f, "prepare-s3"));
    if (keptSingle.kind !== "ready") throw new Error("Expected a ready single preparation");
    const cancelledMulti = await f.service.prepareMultiBook(multiRequest(bookEntries(f), { prepareId: "prepare-m3" }));
    if (cancelledMulti.kind !== "ready") throw new Error("Expected a ready multi preparation");
    expect(await f.service.cancelPrepare({ operation: "cancelPrepare", prepareId: cancelledMulti.prepareId })).toBe("cancelled");
    expect((await f.service.start({ operation: "start", requestId: keptSingle.requestId, scopeDigest: keptSingle.scopeDigest })).kind)
      .toBe("completed");
    expect(f.transport.calls).toHaveLength(4);
  });

  test("a second-book chapter body changed between prepare and start blocks start with zero sends", async () => {
    const f = await fixture();
    const result = await preparedMulti(f);
    await f.library.saveChapter(f.second.id, f.secondChapter.id, "Changed synthetic second-book prose.", {
      baseVersion: f.secondChapter.version, baseHash: f.secondChapter.hash
    });
    expect(await f.service.start({ operation: "start", requestId: result.requestId, scopeDigest: result.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(f.providers.calls.credential).toBe(0);
    expect(f.transport.calls).toHaveLength(0);
  });

  test("a selected chapter deleted from the second book blocks start before any provider call", async () => {
    const f = await fixture();
    const result = await preparedMulti(f);
    const before = { ...f.providers.calls };
    await f.library.deleteChapter(f.second.id, f.secondChapter.id);
    expect(await f.service.start({ operation: "start", requestId: result.requestId, scopeDigest: result.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(f.providers.calls).toEqual(before);
    expect(f.transport.calls).toHaveLength(0);
  });

  test("a library identity switch during multi-book prepare refuses changed and registers nothing", async () => {
    const f = await fixture();
    const sameRoot = await Library.open(f.root);
    let current: ReviewLibrary = f.library;
    const service = new ReaderReviewService({ library: () => current, providers: f.providers, transport: f.transport, now: () => stamp });
    const gate = deferred();
    f.providers.gate = gate.promise;
    const pendingPrepare = service.prepareMultiBook(multiRequest(bookEntries(f)));
    await f.providers.entered.promise;
    current = sameRoot;
    gate.resolve();
    await expect(pendingPrepare).resolves.toEqual({ kind: "blocked", reason: "changed" });
    expect(f.transport.calls).toHaveLength(0);
    f.providers.gate = null;
    const retry = await service.prepareMultiBook(multiRequest(bookEntries(f)));
    expect(retry.kind).toBe("ready");
  });
});
