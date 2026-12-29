import { afterAll, afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronHooks, mockElectron } from "./support/mock-electron";

/*
 * An isolated test run (STUDIO_TEST=1 with STUDIO_NO_KEYCHAIN=1) refuses protected storage without
 * asking the operating system, so a hidden check never reaches the author's keychain. It is a
 * refusal and not a fallback: nothing is written. Either flag alone, or a packaged build, keeps the
 * real storage.
 */

type Storage = NonNullable<ElectronHooks["safeStorage"]>;

const cleanups: string[] = [];
const FLAGS = ["STUDIO_TEST", "STUDIO_NO_KEYCHAIN"] as const;
const saved = Object.fromEntries(FLAGS.map((name) => [name, process.env[name]]));

afterEach(async () => {
  for (const name of FLAGS) {
    const before = saved[name];
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
  await Promise.all(cleanups.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

afterAll(() => {
  // Later files share the one Electron mock, so it goes back to its defaults.
  mockElectron(tmpdir());
});

/** Storage that is there and works, so a vault that still asks it shows as asked. */
const working: Storage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptString: (value) => Buffer.from(`sealed:${value}`, "utf8"),
  decryptString: (sealed) => sealed.toString("utf8").slice("sealed:".length)
};

function flags(testFlag: string | undefined, noKeychain: string | undefined): void {
  if (testFlag === undefined) delete process.env.STUDIO_TEST;
  else process.env.STUDIO_TEST = testFlag;
  if (noKeychain === undefined) delete process.env.STUDIO_NO_KEYCHAIN;
  else process.env.STUDIO_NO_KEYCHAIN = noKeychain;
}

async function vault(options: { isPackaged?: boolean } = {}) {
  const userData = await mkdtemp(join(tmpdir(), "abs-isolated-vault-"));
  cleanups.push(userData);
  const asked: string[] = [];
  mockElectron(userData, {
    safeStorage: working,
    safeStorageCalls: (method) => asked.push(method),
    ...(options.isPackaged === undefined ? {} : { isPackaged: options.isPackaged })
  });
  const { DesktopCredentialVault } = await import("../src/main/credentials");
  return { vault: new DesktopCredentialVault(), asked, file: join(userData, "credentials.json") };
}

const credential = {
  id: "conn_isolated0001",
  provider: "openrouter" as const,
  label: "OpenRouter",
  kind: "api-key" as const,
  createdAt: "2026-11-03T12:00:00.000Z",
  secret: ["synthetic", "secret", "for", "checks"].join("-")
};

describe("an isolated test run's vault", () => {
  test("never asks the operating system and reports protected storage as unavailable", async () => {
    flags("1", "1");
    const { vault: isolated, asked } = await vault();

    expect(await isolated.isAvailable()).toBe(false);
    expect(await isolated.status()).toMatchObject({ available: false });
    expect(await isolated.check()).toMatchObject({ available: false });
    expect(asked).toEqual([]);
  });

  test("refuses to save a key and writes nothing, rather than falling back to a plaintext file", async () => {
    flags("1", "1");
    const { vault: isolated, asked, file } = await vault();

    await expect(isolated.set(credential)).rejects.toThrow();
    await expect(stat(file)).rejects.toThrow();
    expect(asked).toEqual([]);
  });

  test("neither flag alone, nor neither, switches protected storage off", async () => {
    for (const [testFlag, noKeychain] of [
      ["1", undefined],
      [undefined, "1"],
      [undefined, undefined],
      ["1", "0"]
    ] as const) {
      flags(testFlag, noKeychain);
      const { vault: normal, asked } = await vault();

      expect(await normal.status()).toMatchObject({ available: true });
      expect(asked).toContain("isAsyncEncryptionAvailable");
    }
  });

  test("a packaged build keeps protected storage whatever the environment says", async () => {
    flags("1", "1");
    const { vault: packaged, asked } = await vault({ isPackaged: true });

    expect(await packaged.status()).toMatchObject({ available: true });
    expect(asked).toContain("isAsyncEncryptionAvailable");
  });
});


test("ordinary Agent activation refuses absent configuration and unavailable isolated credentials before changing the library", async () => {
  flags("1", "1");
  const { vault: isolated, asked, file } = await vault({ isPackaged: false });
  const { Library } = await import("../src/main/library/store");
  const { ProviderService } = await import("../src/main/providers");
  const { AgentRuntime } = await import("../src/main/agent/runtime");
  const { CheckpointStore } = await import("../src/main/agent/checkpoints");
  const root = await mkdtemp(join(tmpdir(), "abs-isolated-agent-library-"));
  cleanups.push(root);
  const library = await Library.open(root);
  const book = await library.createBook({ title: "Synthetic offline author" });
  const chapter = await library.createChapter(book.id, { title: "The harbor", content: "The ferry crossed the harbor.\n" });
  const bookPath = join(root, "books", book.id, "book.json");
  const chapterPath = join(root, "books", book.id, "chapters", chapter.path);
  const originalBook = await readFile(bookPath);
  const originalChapter = await readFile(chapterPath);
  // The public lists may skip malformed records. Check the actual disposable directories too.
  const directoryEntries = async (path: string): Promise<string[] | null> => {
    try {
      return (await readdir(path)).sort();
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  };
  const inventory = async () => ({
    threads: await directoryEntries(join(root, "books", book.id, "threads")),
    checkpoints: await directoryEntries(join(root, "books", book.id, ".studio", "checkpoints"))
  });
  const initialInventory = await inventory();
  expect(initialInventory.threads ?? []).toEqual([]);
  expect(initialInventory.checkpoints ?? []).toEqual([]);

  // This fixture creates no credential. Every potential transport or model entry point fails
  // locally if called, and the real ProviderService uses the isolated, unavailable vault.
  const denyFetch = mock(async () => { throw new Error("Unexpected synthetic Agent transport"); });
  const denyOpen = mock(async () => { throw new Error("Unexpected synthetic Agent authorization"); });
  const denyModel = mock(() => { throw new Error("Unexpected synthetic Agent model construction"); });
  const events = mock(() => {});
  const outcomes = mock(() => {});
  const providers = new ProviderService(isolated, denyOpen, denyFetch as unknown as typeof fetch);
  const credentialRead = spyOn(providers, "credential");
  const catalogueRead = spyOn(providers, "models");
  const runtime = new AgentRuntime(
    { library, requireLibrary: () => library } as unknown as import("../src/main/studio").Studio,
    providers,
    events,
    denyModel,
    outcomes
  );
  const request = { bookId: book.id, chapterId: chapter.id, prompt: "Describe the harbor without any changes." };
  try {
    expect(await isolated.isAvailable()).toBe(false);
    expect(await providers.status()).toMatchObject({ available: false, connections: 0 });
    expect(await isolated.list()).toEqual([]);
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(runtime.start({ ...request, mode: "discuss" })).rejects.toMatchObject({
      code: "invalid-request", message: "Choose a model for this book before asking the agent to write."
    });
    expect(credentialRead).not.toHaveBeenCalled();
    expect(catalogueRead).not.toHaveBeenCalled();
    expect(await readFile(bookPath)).toEqual(originalBook);
    expect(await readFile(chapterPath)).toEqual(originalChapter);
    expect(runtime.isWorking(book.id)).toBe(false);
    expect(await library.threads.list(book.id)).toEqual([]);
    expect(await new CheckpointStore(library).latest(book.id)).toBeNull();
    expect(await inventory()).toEqual(initialInventory);

    // A book may retain an old connection choice after the connection is removed. Setting
    // that local metadata is not credential creation and must not authorize a model call.
    const connectionId = "conn_missing000001";
    await library.updateBook(book.id, { defaultConnectionId: connectionId, defaultModelId: "synthetic-offline-model" });
    const configured = await library.readBook(book.id);
    expect(configured.book).toMatchObject({ defaultConnectionId: connectionId, defaultModelId: "synthetic-offline-model" });
    const configuredBook = await readFile(bookPath);
    expect(await readFile(chapterPath)).toEqual(originalChapter);
    expect(await inventory()).toEqual(initialInventory);

    for (const mode of ["discuss", "edit"] as const) {
      await expect(runtime.start({ ...request, mode })).rejects.toMatchObject({
        code: "auth", message: "That connection no longer exists. Connect again."
      });
      expect(runtime.isWorking(book.id)).toBe(false);
      expect(runtime.hasActiveBackgroundTurns()).toBe(false);
      expect(await library.threads.list(book.id)).toEqual([]);
      expect(await new CheckpointStore(library).latest(book.id)).toBeNull();
      expect(await inventory()).toEqual(initialInventory);
      expect(await library.listConflicts(book.id)).toEqual([]);
      expect(await readFile(bookPath)).toEqual(configuredBook);
      expect(await readFile(chapterPath)).toEqual(originalChapter);
    }
    expect(credentialRead.mock.calls).toEqual([[connectionId], [connectionId]]);
    expect(catalogueRead).not.toHaveBeenCalled();
    expect(denyModel).not.toHaveBeenCalled();
    expect(denyFetch).not.toHaveBeenCalled();
    expect(denyOpen).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    expect(outcomes).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
    expect(await isolated.list()).toEqual([]);
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });

    const reopened = await Library.open(root);
    expect(await reopened.readBook(book.id)).toEqual(configured);
    expect(await reopened.readChapter(book.id, chapter.id)).toEqual(chapter);
    expect(await reopened.threads.list(book.id)).toEqual([]);
    expect(await new CheckpointStore(reopened).latest(book.id)).toBeNull();
    expect(await inventory()).toEqual(initialInventory);
    expect(await reopened.listConflicts(book.id)).toEqual([]);
    expect(await readFile(bookPath)).toEqual(configuredBook);
    expect(await readFile(chapterPath)).toEqual(originalChapter);
  } finally {
    credentialRead.mockRestore();
    catalogueRead.mockRestore();
    // On an unexpected admitted operation, settle the actual runtime before temp-folder cleanup.
    await runtime.stopBook(book.id);
  }
});
