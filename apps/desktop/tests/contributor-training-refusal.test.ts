import { expect, test } from "bun:test";
import { lstat, mkdtemp, opendir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@ai-book-studio/core/agent";
import { AgentRuntime } from "../src/main/agent/runtime";
import { Library } from "../src/main/library/store";
import type { ProviderService } from "../src/main/providers";
import type { Studio } from "../src/main/studio";

const CONTRIBUTOR = "muse-spark-1.3-contributor";
const CONNECTION = "conn_test0001";

/** Distinguish absent from empty without opening any manuscript or thread body. */
async function directoryState(path: string): Promise<"absent" | "empty" | "nonempty"> {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Unexpected synthetic directory.");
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

async function turnStorage(root: string, bookId: string) {
  const bookPath = join(root, "books", bookId);
  return {
    threads: await directoryState(join(bookPath, "threads")),
    checkpoints: await directoryState(join(bookPath, ".studio", "checkpoints"))
  };
}

/**
 * The existing book-level contributor-training policy only. This is not
 * general third-party AI disclosure/consent, route-qualified permission,
 * mid-turn revocation, provider settlement, or actual native/network proof.
 */
test("contributor refusal observes the selected model and current stored book opt-out before provider access", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-contributor-refusal-"));
  try {
    const library = await Library.open(root);
    const other = await library.createBook({ title: "Synthetic opted-in book" });
    await library.updateBook(other.id, { allowContributorTraining: true });
    expect((await library.readBook(other.id)).book.allowContributorTraining).toBe(true);

    const book = await library.createBook({ title: "Synthetic refused book" });
    await library.updateBook(book.id, {
      defaultProvider: "meta", defaultConnectionId: CONNECTION, defaultModelId: "muse-spark-1.3"
    });
    const chapter = await library.createChapter(book.id, {
      title: "Synthetic chapter", content: "The synthetic harbor remained unchanged.\n"
    });
    const before = await library.readChapter(book.id, chapter.id);
    const storageBefore = await turnStorage(root, book.id);
    expect(["absent", "empty"]).toContain(storageBefore.threads);
    expect(["absent", "empty"]).toContain(storageBefore.checkpoints);
    const calls = { credentials: 0, catalogue: 0, model: 0, outcomes: 0 };
    const events: AgentEvent[] = [];
    const studio = { library, requireLibrary: () => library } as unknown as Studio;
    const providers = {
      credential: async () => {
        calls.credentials += 1;
        throw new Error("Synthetic refusal reached credential access.");
      },
      models: async () => {
        calls.catalogue += 1;
        throw new Error("Synthetic refusal reached catalogue access.");
      }
    } as unknown as ProviderService;
    const runtime = new AgentRuntime(studio, providers, (event) => { events.push(event); }, () => {
      calls.model += 1;
      throw new Error("Synthetic refusal reached model construction.");
    }, () => { calls.outcomes += 1; });
    const request = {
      bookId: book.id, chapterId: chapter.id, mode: "edit" as const,
      prompt: "Change the synthetic chapter."
    };
    const refusal = {
      code: "invalid-request",
      message: expect.stringMatching(/Contributor training/)
    };

    // A new book has not opted in, even if another book has. The explicitly
    // selected contributor model must not inherit the default standard model.
    expect((await library.readBook(book.id)).book.allowContributorTraining).toBe(false);
    await expect(runtime.start({
      ...request, model: { connectionId: CONNECTION, modelId: CONTRIBUTOR }
    })).rejects.toMatchObject(refusal);
    expect(runtime.isWorking(book.id)).toBe(false);
    expect(calls).toEqual({ credentials: 0, catalogue: 0, model: 0, outcomes: 0 });
    expect(events).toEqual([]);
    expect(await turnStorage(root, book.id)).toEqual(storageBefore);

    // Grant then explicitly withdraw the stored setting without starting any
    // provider turn while opted in. A subsequent default-model attempt must
    // re-read current book state rather than retain the earlier grant.
    await library.updateBook(book.id, { allowContributorTraining: true, defaultModelId: CONTRIBUTOR });
    const granted = (await library.readBook(book.id)).book;
    expect(granted.allowContributorTraining).toBe(true);
    expect(granted.defaultModelId).toBe(CONTRIBUTOR);
    await library.updateBook(book.id, { allowContributorTraining: false });
    const revoked = (await library.readBook(book.id)).book;
    expect(revoked.allowContributorTraining).toBe(false);
    expect(revoked.defaultModelId).toBe(CONTRIBUTOR);
    await expect(runtime.start(request)).rejects.toMatchObject(refusal);
    expect(runtime.isWorking(book.id)).toBe(false);
    expect(calls).toEqual({ credentials: 0, catalogue: 0, model: 0, outcomes: 0 });
    expect(events).toEqual([]);
    expect(await turnStorage(root, book.id)).toEqual(storageBefore);

    // Independent store reopen, not a process restart or a live-provider test.
    const reopened = await Library.open(root);
    expect(reopened).not.toBe(library);
    expect(reopened.threads).not.toBe(library.threads);
    expect((await reopened.readBook(other.id)).book.allowContributorTraining).toBe(true);
    expect((await reopened.readBook(book.id)).book.allowContributorTraining).toBe(false);
    const restored = await reopened.readChapter(book.id, chapter.id);
    expect(restored.content).toBe(before.content);
    expect(restored.hash).toBe(before.hash);
    expect(restored.version).toBe(before.version);
    expect(await turnStorage(root, book.id)).toEqual(storageBefore);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/**
 * Catalogue-declared training is also refused for ordinary model IDs. This
 * synthetic test permits metadata lookup to discover the policy; it does not
 * establish general consent, zero network traffic, or live revocation.
 */
test("catalogue training policy refuses explicit and cold default model before model construction", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-catalogue-training-refusal-"));
  try {
    const library = await Library.open(root);
    const other = await library.createBook({ title: "Synthetic opted-in book" });
    await library.updateBook(other.id, { allowContributorTraining: true });
    const book = await library.createBook({ title: "Synthetic opted-out book" });
    const chapter = await library.createChapter(book.id, {
      title: "Synthetic chapter", content: "The synthetic harbor remained unchanged.\n"
    });
    const modelId = "synthetic-standard-id";
    await library.updateBook(book.id, {
      defaultProvider: "openrouter", defaultConnectionId: CONNECTION, defaultModelId: "synthetic-default-id"
    });
    const before = await library.readChapter(book.id, chapter.id);
    const storageBefore = await turnStorage(root, book.id);
    expect(["absent", "empty"]).toContain(storageBefore.threads);
    expect(["absent", "empty"]).toContain(storageBefore.checkpoints);
    const calls = { credentials: [] as string[], catalogue: [] as string[], model: 0, outcomes: 0 };
    const events: AgentEvent[] = [];
    const providers = {
      credential: async (connectionId: string) => {
        calls.credentials.push(connectionId);
        return { id: CONNECTION, provider: "openrouter" };
      },
      models: async (connectionId: string) => {
        calls.catalogue.push(connectionId);
        return {
          fetchedAt: "2026-11-03T12:00:00.000Z",
          models: [{
            id: modelId, name: "Synthetic catalogue model", contextLength: 32000,
            supportsTools: true, supportsImages: false, inputPricePerMillion: 0,
            outputPricePerMillion: 0, trainingOnData: true
          }]
        };
      }
    } as unknown as ProviderService;
    const createRuntime = (store: Library) => new AgentRuntime(
      { library: store, requireLibrary: () => store } as unknown as Studio,
      providers, (event) => { events.push(event); }, () => {
        calls.model += 1;
        throw new Error("Synthetic refusal reached model construction.");
      }, () => { calls.outcomes += 1; }
    );
    const request = {
      bookId: book.id, chapterId: chapter.id, mode: "edit" as const,
      prompt: "Change the synthetic chapter."
    };
    const refusal = {
      code: "invalid-request",
      message: expect.stringMatching(/may use this book's content to train/)
    };
    const runtime = createRuntime(library);
    expect((await library.readBook(book.id)).book.allowContributorTraining).toBe(false);
    await expect(runtime.start({
      ...request, model: { connectionId: CONNECTION, modelId }
    })).rejects.toMatchObject(refusal);
    expect(runtime.isWorking(book.id)).toBe(false);
    expect(calls).toEqual({ credentials: [CONNECTION], catalogue: [CONNECTION], model: 0, outcomes: 0 });
    expect(events).toEqual([]);
    expect(await turnStorage(root, book.id)).toEqual(storageBefore);

    // The selected row remains ordinary-named after grant/withdrawal, and
    // the default path must enforce the persisted setting after a cold reopen.
    await library.updateBook(book.id, { allowContributorTraining: true, defaultModelId: modelId });
    expect((await library.readBook(book.id)).book.allowContributorTraining).toBe(true);
    await library.updateBook(book.id, { allowContributorTraining: false });
    const reopened = await Library.open(root);
    const restoredBook = (await reopened.readBook(book.id)).book;
    expect(restoredBook.defaultModelId).toBe(modelId);
    expect(restoredBook.allowContributorTraining).toBe(false);
    expect((await reopened.readBook(other.id)).book.allowContributorTraining).toBe(true);
    const coldRuntime = createRuntime(reopened);
    await expect(coldRuntime.start(request)).rejects.toMatchObject(refusal);
    expect(coldRuntime.isWorking(book.id)).toBe(false);
    expect(calls).toEqual({ credentials: [CONNECTION, CONNECTION], catalogue: [CONNECTION, CONNECTION], model: 0, outcomes: 0 });
    expect(events).toEqual([]);
    expect(await turnStorage(root, book.id)).toEqual(storageBefore);
    const restored = await reopened.readChapter(book.id, chapter.id);
    expect(restored.content).toBe(before.content);
    expect(restored.hash).toBe(before.hash);
    expect(restored.version).toBe(before.version);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
