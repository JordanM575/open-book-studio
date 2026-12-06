import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Catalogue } from "@ai-book-studio/core/providers/models";
import { ProviderError, type ConnectionSummary, type ModelInfo, type StoredCredential } from "@ai-book-studio/core/providers/types";
import type { ReviewEnvelope } from "@ai-book-studio/core/review/envelope";
import type { ReaderReviewPrepareRequest } from "@ai-book-studio/core/review/reader-api";
import { Library } from "../src/main/library/store";
import { ReaderReviewService, type ReviewLibrary, type ReviewProviders } from "../src/main/review/service";
import { ReviewGenerationRefusedError, type ReviewTransport } from "../src/main/review/transport";

const stamp = "2026-11-07T12:00:00Z";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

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

class GatedReader implements ReviewLibrary {
  reads = 0;
  gateControl: ReturnType<typeof deferred<void>> | null = null;
  entered = deferred<void>();
  rejectWith: unknown = null;
  constructor(private readonly inner: Library) {}
  armGate() {
    this.gateControl = deferred<void>();
    this.entered = deferred<void>();
    this.rejectWith = null;
  }
  async readBook(bookId: string) {
    this.reads++;
    if (this.gateControl) {
      const control = this.gateControl;
      this.entered.resolve();
      await control.promise;
      if (this.rejectWith) throw this.rejectWith;
    }
    return this.inner.readBook(bookId);
  }
}

class FakeProviders implements ReviewProviders {
  readonly calls = { list: 0, models: 0, credential: 0 };
  listGate: ReturnType<typeof deferred<void>> | null = null;
  listEntered = deferred<void>();
  listRejectWith: unknown = null;
  modelsGate: ReturnType<typeof deferred<void>> | null = null;
  modelsEntered = deferred<void>();
  credentialGate: ReturnType<typeof deferred<void>> | null = null;
  credentialEntered = deferred<void>();
  credentialRejectWith: unknown = null;
  constructor(
    private readonly connections: ConnectionSummary[],
    private readonly catalogue: Catalogue
  ) {}
  async list(): Promise<ConnectionSummary[]> {
    this.calls.list++;
    if (this.listGate) { this.listEntered.resolve(); await this.listGate.promise; if (this.listRejectWith) throw this.listRejectWith; }
    return this.connections;
  }
  async models(_connectionId: string): Promise<Catalogue> {
    this.calls.models++;
    if (this.modelsGate) { this.modelsEntered.resolve(); await this.modelsGate.promise; }
    return this.catalogue;
  }
  async credential(connectionId: string): Promise<StoredCredential> {
    this.calls.credential++;
    if (this.credentialGate) {
      this.credentialEntered.resolve();
      await this.credentialGate.promise;
      if (this.credentialRejectWith) throw this.credentialRejectWith;
    }
    const found = this.connections.find((entry) => entry.id === connectionId);
    if (!found) throw new ProviderError("not-found", "No synthetic connection.");
    return { ...found, secret: "synthetic-secret" };
  }
}

class FakeTransport implements ReviewTransport {
  readonly calls: Array<{ envelope: ReviewEnvelope; guard: () => boolean }> = [];
  error: unknown = null;
  enforceGuard = false;
  beforeGuard: (() => void) | undefined = undefined;
  started = deferred<void>();
  async run(input: { envelope: ReviewEnvelope; credential: StoredCredential; signal: AbortSignal; guard: () => boolean }): Promise<{ output: string }> {
    this.calls.push(input);
    this.started.resolve();
    this.beforeGuard?.();
    if (this.enforceGuard && !input.guard()) throw new ReviewGenerationRefusedError();
    if (this.error) throw this.error;
    return { output: outputFor(input.envelope) };
  }
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "studio-reader-ownership-"));
  roots.push(root);
  const libraryA = await Library.open(root);
  const book = await libraryA.createBook({ title: "Synthetic ownership book" });
  const chapter = await libraryA.createChapter(book.id, { title: "The arrival", content: "Synthetic saved prose for ownership." });
  await libraryA.updateBook(book.id, {
    defaultProvider: "meta", defaultConnectionId: connection().id, defaultModelId: modelInfo().id
  });
  const libraryB = await Library.open(root);
  const libraryC = await Library.open(root);
  const readerA = new GatedReader(libraryA);
  const readerB = new GatedReader(libraryB);
  const readerC = new GatedReader(libraryC);
  let current: ReviewLibrary = readerA;
  let supplierThrows = false;
  const supplier = (): ReviewLibrary => {
    if (supplierThrows) throw new Error("No library is open.");
    return current;
  };
  const providers = new FakeProviders([connection()], { models: [modelInfo()], fetchedAt: stamp });
  const transport = new FakeTransport();
  const service = new ReaderReviewService({ library: supplier, providers, transport, now: () => stamp });
  return {
    root, book, chapter, readerA, readerB, readerC, providers, transport, service,
    switchTo(reader: ReviewLibrary) { current = reader; },
    setSupplierThrows(value: boolean) { supplierThrows = value; }
  };
}

function request(bookId: string, chapterId: string, content: string, prepareId = "prepare-1"): ReaderReviewPrepareRequest {
  return {
    operation: "prepare", prepareId, bookId, profileId: "reader-alpha",
    chapters: [{ chapterId, ranges: [{ start: 0, end: content.length }] }],
    prompt: "A synthetic reader request."
  };
}

async function prepared(f: Awaited<ReturnType<typeof fixture>>, prepareId = "prepare-1") {
  const result = await f.service.prepare(request(f.book.id, f.chapter.id, f.chapter.content, prepareId));
  if (result.kind !== "ready") throw new Error(`Expected ready, got ${result.kind}`);
  return result;
}

async function expectRetired(f: Awaited<ReturnType<typeof fixture>>, ready: Awaited<ReturnType<typeof prepared>>) {
  expect(await f.service.stop({ operation: "stop", requestId: ready.requestId })).toBe("unconfirmed");
  expect(await f.service.cancelPrepare({ operation: "cancelPrepare", prepareId: ready.prepareId })).toBe("not-found");
}

describe("Reader Review library ownership", () => {
  test("early Start on a different reader with identical bytes reads nothing from either reader and completes only after a new Prepare", async () => {
    const f = await fixture();
    const ready = await prepared(f);
    const readsAfterPrepare = f.readerA.reads + f.readerB.reads;
    f.switchTo(f.readerB);
    expect(await f.service.start({ operation: "start", requestId: ready.requestId, scopeDigest: ready.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(f.readerA.reads + f.readerB.reads).toBe(readsAfterPrepare);
    expect(f.transport.calls).toHaveLength(0);
    await expectRetired(f, ready);
    const fresh = await prepared(f, "prepare-2");
    expect((await f.service.start({ operation: "start", requestId: fresh.requestId, scopeDigest: fresh.scopeDigest })).kind).toBe("completed");
    expect(f.transport.calls).toHaveLength(1);
  });

  test("wrong digest on a switched reader and A->B->A with three fresh registrations both refuse changed with zero Start reads", async () => {
    const wrong = await fixture();
    const wrongReady = await prepared(wrong);
    wrong.switchTo(wrong.readerB);
    const wrongReads = wrong.readerA.reads + wrong.readerB.reads;
    expect(await wrong.service.start({ operation: "start", requestId: wrongReady.requestId, scopeDigest: "0".repeat(64) }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(wrong.readerA.reads + wrong.readerB.reads).toBe(wrongReads);

    const aba = await fixture();
    const abaReady = await prepared(aba);
    aba.switchTo(aba.readerB);
    aba.switchTo(aba.readerC);
    const abaReads = aba.readerA.reads + aba.readerB.reads + aba.readerC.reads;
    expect(await aba.service.start({ operation: "start", requestId: abaReady.requestId, scopeDigest: abaReady.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(aba.readerA.reads + aba.readerB.reads + aba.readerC.reads).toBe(abaReads);
    expect(aba.transport.calls).toHaveLength(0);
    await expectRetired(aba, abaReady);
  });

  test("captured read fulfillment after a switch settles blocked/changed with no reads from the replacement", async () => {
    const f = await fixture();
    const ready = await prepared(f);
    f.readerA.armGate();
    const start = f.service.start({ operation: "start", requestId: ready.requestId, scopeDigest: ready.scopeDigest });
    await f.readerA.entered.promise;
    f.switchTo(f.readerB);
    f.readerA.gateControl?.resolve();
    await expect(start).resolves.toEqual({ kind: "blocked", reason: "changed" });
    expect(f.readerB.reads).toBe(0);
    expect(f.transport.calls).toHaveLength(0);
    await expectRetired(f, ready);
  });

  test("captured read rejection after a switch settles blocked/changed, and unchanged rejection keeps unavailable", async () => {
    const switched = await fixture();
    const switchedReady = await prepared(switched);
    switched.readerA.armGate();
    switched.readerA.rejectWith = new Error("synthetic read failure");
    const switchedStart = switched.service.start({ operation: "start", requestId: switchedReady.requestId, scopeDigest: switchedReady.scopeDigest });
    await switched.readerA.entered.promise;
    switched.switchTo(switched.readerB);
    switched.readerA.gateControl?.resolve();
    await expect(switchedStart).resolves.toEqual({ kind: "blocked", reason: "changed" });
    expect(switched.transport.calls).toHaveLength(0);
    await expectRetired(switched, switchedReady);

    const unchanged = await fixture();
    const unchangedReady = await prepared(unchanged);
    unchanged.readerA.armGate();
    unchanged.readerA.rejectWith = new Error("synthetic read failure");
    const unchangedStart = unchanged.service.start({ operation: "start", requestId: unchangedReady.requestId, scopeDigest: unchangedReady.scopeDigest });
    await unchanged.readerA.entered.promise;
    unchanged.readerA.gateControl?.resolve();
    await expect(unchangedStart).resolves.toEqual({ kind: "blocked", reason: "unavailable" });
    expect(unchanged.transport.calls).toHaveLength(0);
  });

  test("captured read fulfillment and rejection with an overlapping accepted Stop both settle stopped", async () => {
    for (const reject of [false, true]) {
      const f = await fixture();
      const ready = await prepared(f);
      f.readerA.armGate();
      if (reject) f.readerA.rejectWith = new Error("synthetic read failure");
      const start = f.service.start({ operation: "start", requestId: ready.requestId, scopeDigest: ready.scopeDigest });
      await f.readerA.entered.promise;
      expect(await f.service.stop({ operation: "stop", requestId: ready.requestId })).toBe("not-started");
      f.switchTo(f.readerB);
      f.readerA.gateControl?.resolve();
      await expect(start).resolves.toEqual({ kind: "stopped" });
      expect(f.transport.calls).toHaveLength(0);
    }
  });

  test("connection list fulfillment after a switch and catalogue rejection after a switch settle blocked/changed", async () => {
    const listed = await fixture();
    const listedReady = await prepared(listed);
    listed.providers.listGate = deferred();
    listed.providers.listEntered = deferred();
    const listedStart = listed.service.start({ operation: "start", requestId: listedReady.requestId, scopeDigest: listedReady.scopeDigest });
    await listed.providers.listEntered.promise;
    listed.switchTo(listed.readerB);
    listed.providers.listGate.resolve();
    await expect(listedStart).resolves.toEqual({ kind: "blocked", reason: "changed" });
    expect(listed.transport.calls).toHaveLength(0);
    await expectRetired(listed, listedReady);

    const catalogued = await fixture();
    const cataloguedReady = await prepared(catalogued);
    // Catalogue rejection is exercised through the provider gate by rejecting the models call below.
    catalogued.providers.modelsGate = deferred();
    catalogued.providers.modelsEntered = deferred();
    const originalModels = catalogued.providers.models.bind(catalogued.providers);
    let rejectModels: (reason: unknown) => void = () => {};
    catalogued.providers.models = async (id: string) => {
      catalogued.providers.modelsEntered.resolve();
      await new Promise<void>((_resolve, reject) => { rejectModels = reject; });
      return originalModels(id);
    };
    const cataloguedStart = catalogued.service.start({ operation: "start", requestId: cataloguedReady.requestId, scopeDigest: cataloguedReady.scopeDigest });
    await catalogued.providers.modelsEntered.promise;
    catalogued.switchTo(catalogued.readerB);
    rejectModels(new Error("synthetic catalogue failure"));
    await expect(cataloguedStart).resolves.toEqual({ kind: "blocked", reason: "changed" });
    expect(catalogued.transport.calls).toHaveLength(0);
    await expectRetired(catalogued, cataloguedReady);
  });

  test("credential fulfillment and rejection after a switch settle blocked/changed; unchanged rejection keeps unavailable; overlapping Stop wins", async () => {
    const fulfilled = await fixture();
    const fulfilledReady = await prepared(fulfilled);
    fulfilled.providers.credentialGate = deferred();
    fulfilled.providers.credentialEntered = deferred();
    const fulfilledStart = fulfilled.service.start({ operation: "start", requestId: fulfilledReady.requestId, scopeDigest: fulfilledReady.scopeDigest });
    await fulfilled.providers.credentialEntered.promise;
    fulfilled.switchTo(fulfilled.readerB);
    fulfilled.providers.credentialGate.resolve();
    await expect(fulfilledStart).resolves.toEqual({ kind: "blocked", reason: "changed" });
    expect(fulfilled.transport.calls).toHaveLength(0);

    const rejected = await fixture();
    const rejectedReady = await prepared(rejected);
    rejected.providers.credentialGate = deferred();
    rejected.providers.credentialEntered = deferred();
    rejected.providers.credentialRejectWith = new Error("synthetic credential failure");
    const rejectedStart = rejected.service.start({ operation: "start", requestId: rejectedReady.requestId, scopeDigest: rejectedReady.scopeDigest });
    await rejected.providers.credentialEntered.promise;
    rejected.switchTo(rejected.readerB);
    rejected.providers.credentialGate.resolve();
    await expect(rejectedStart).resolves.toEqual({ kind: "blocked", reason: "changed" });
    expect(rejected.transport.calls).toHaveLength(0);

    const unchanged = await fixture();
    const unchangedReady = await prepared(unchanged);
    unchanged.providers.credentialGate = deferred();
    unchanged.providers.credentialEntered = deferred();
    unchanged.providers.credentialRejectWith = new Error("synthetic credential failure");
    const unchangedStart = unchanged.service.start({ operation: "start", requestId: unchangedReady.requestId, scopeDigest: unchangedReady.scopeDigest });
    await unchanged.providers.credentialEntered.promise;
    unchanged.providers.credentialGate.resolve();
    await expect(unchangedStart).resolves.toEqual({ kind: "blocked", reason: "unavailable" });
    expect(unchanged.transport.calls).toHaveLength(0);

    const stopped = await fixture();
    const stoppedReady = await prepared(stopped);
    stopped.providers.credentialGate = deferred();
    stopped.providers.credentialEntered = deferred();
    const stoppedStart = stopped.service.start({ operation: "start", requestId: stoppedReady.requestId, scopeDigest: stoppedReady.scopeDigest });
    await stopped.providers.credentialEntered.promise;
    expect(await stopped.service.stop({ operation: "stop", requestId: stoppedReady.requestId })).toBe("stopped");
    stopped.switchTo(stopped.readerB);
    stopped.providers.credentialGate.resolve();
    await expect(stoppedStart).resolves.toEqual({ kind: "stopped" });
    expect(stopped.transport.calls).toHaveLength(0);
  });

  test("generation guard refusal after a switch forwards nothing and maps to blocked/changed; the guard also fails closed when the supplier throws", async () => {
    const f = await fixture();
    f.transport.enforceGuard = true;
    const ready = await prepared(f);
    // Switch after all pre-dispatch checks but before the transport invokes its guard.
    f.transport.beforeGuard = () => f.switchTo(f.readerB);
    await expect(f.service.start({ operation: "start", requestId: ready.requestId, scopeDigest: ready.scopeDigest }))
      .resolves.toEqual({ kind: "blocked", reason: "changed" });
    expect(f.transport.calls).toHaveLength(1);
    const guard = f.transport.calls[0]?.guard;
    expect(guard).toBeDefined();
    f.setSupplierThrows(true);
    expect(guard?.()).toBe(false);
    f.setSupplierThrows(false);
  });

  test("concurrent Prepare with the same ID through the insertion boundary installs only the first owner", async () => {
    const f = await fixture();
    f.providers.modelsGate = deferred();
    f.providers.modelsEntered = deferred();
    const first = f.service.prepare(request(f.book.id, f.chapter.id, f.chapter.content, "prepare-race"));
    const second = f.service.prepare(request(f.book.id, f.chapter.id, f.chapter.content, "prepare-race"));
    // Wait until both prepares are held before insertion, then release them together.
    while (f.providers.calls.models < 2) await Bun.sleep(1);
    f.providers.modelsGate.resolve();
    const results = await Promise.all([first, second]);
    const readyResults = results.filter((result) => result.kind === "ready");
    const blockedResults = results.filter((result) => result.kind === "blocked");
    expect(readyResults).toHaveLength(1);
    expect(blockedResults).toEqual([{ kind: "blocked", reason: "changed" }]);
    const winner = readyResults[0];
    if (!winner || winner.kind !== "ready") throw new Error("Expected one ready preparation");
    expect((await f.service.start({ operation: "start", requestId: winner.requestId, scopeDigest: winner.scopeDigest })).kind).toBe("completed");
    expect(f.transport.calls).toHaveLength(1);
  });

  test("Prepare insertion vacancy/registration guard: a switch before insertion refuses changed without replacing any entry", async () => {
    const f = await fixture();
    f.providers.modelsGate = deferred();
    f.providers.modelsEntered = deferred();
    const pendingPrepare = f.service.prepare(request(f.book.id, f.chapter.id, f.chapter.content, "prepare-insertion"));
    await f.providers.modelsEntered.promise;
    while (f.providers.calls.models < 1) await Bun.sleep(1);
    f.switchTo(f.readerB);
    f.providers.modelsGate.resolve();
    await expect(pendingPrepare).resolves.toEqual({ kind: "blocked", reason: "changed" });
    expect(await f.service.cancelPrepare({ operation: "cancelPrepare", prepareId: "prepare-insertion" })).toBe("not-found");
    // A fresh Prepare on the now-current reader succeeds, proving nothing was half-inserted.
    const fresh = await prepared(f, "prepare-insertion-2");
    expect(fresh.kind).toBe("ready");
  });

  test("a supplier throw on initial Prepare capture settles unavailable, and a throwing registration read after capture settles changed", async () => {
    const initial = await fixture();
    initial.setSupplierThrows(true);
    expect(await initial.service.prepare(request(initial.book.id, initial.chapter.id, initial.chapter.content)))
      .toEqual({ kind: "blocked", reason: "unavailable" });

    const later = await fixture();
    later.providers.modelsGate = deferred();
    later.providers.modelsEntered = deferred();
    const pendingPrepare = later.service.prepare(request(later.book.id, later.chapter.id, later.chapter.content, "prepare-throw"));
    await later.providers.modelsEntered.promise;
    later.setSupplierThrows(true);
    later.providers.modelsGate.resolve();
    await expect(pendingPrepare).resolves.toEqual({ kind: "blocked", reason: "changed" });

    const startThrow = await fixture();
    const ready = await prepared(startThrow);
    startThrow.setSupplierThrows(true);
    const reads = startThrow.readerA.reads;
    expect(await startThrow.service.start({ operation: "start", requestId: ready.requestId, scopeDigest: ready.scopeDigest }))
      .toEqual({ kind: "blocked", reason: "changed" });
    expect(startThrow.readerA.reads).toBe(reads);
    expect(startThrow.transport.calls).toHaveLength(0);
  });
});

