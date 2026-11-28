import "./csp-validation";
import { toLibraryPath, type LibraryPath } from "@ai-book-studio/core/library/path";
import { LibraryService } from "@ai-book-studio/core/library/service";
import { browserStorageWarning } from "@ai-book-studio/core/library/storage";
import { BrowserLibraries, browserRuntime } from "../src/runtime/browser-libraries";
import { DirectoryHandleLibraryPort, webLock, webLocksAvailable } from "../src/storage/directory-port";
import { deleteStorageSetting, readStorageSetting } from "../src/storage/indexeddb";
import {
  newBrowserLibraryId,
  openBrowserLibrary,
  removeBrowserLibrary,
  requestPersistence
} from "../src/storage/opfs";

/**
 * Isolated recovery harness. The filesystem bytes are real OPFS; the picker, folder permission,
 * persistence answer and quota failure are injected inside this throwaway page because a headless
 * browser cannot drive a native dialog or exhaust a real quota safely. Every check says so in its
 * detail. Nothing here touches an author profile or library.
 */

type Status = "pass" | "skip" | "fail";
type Outcome = string | { status: Status; detail: string };

interface Check {
  name: string;
  status: Status;
  detail: string;
}

interface ContentionFixture {
  libraryId: string;
  path: LibraryPath;
  baseHash: string;
}

interface PermissionFixture {
  libraries: BrowserLibraries;
  seedPath: LibraryPath;
  setPermission(state: "denied" | "granted"): void;
  setRevoked(revoked: boolean): void;
  cleanup(): Promise<void>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const checks: Check[] = [];
const helpersOnly = new URLSearchParams(location.search).has("helpers");

let permissionFixture: PermissionFixture | null = null;
let contention: ContentionFixture | null = null;
let releaseHold: (() => void) | null = null;

function pass(detail: string): Outcome {
  return { status: "pass", detail };
}

function skip(detail: string): Outcome {
  return { status: "skip", detail };
}

function errorCode(error: unknown): string {
  return (error as { code?: string } | null)?.code ?? "";
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] ?? character);
}

async function check(name: string, work: () => Promise<Outcome>): Promise<void> {
  let result: Check;
  try {
    const outcome = await work();
    result = typeof outcome === "string"
      ? { name, status: "pass", detail: outcome }
      : { name, status: outcome.status, detail: outcome.detail };
  } catch (error) {
    result = { name, status: "fail", detail: error instanceof Error ? error.message : String(error) };
  }
  checks.push(result);
  render();
}

function render(): void {
  const list = document.querySelector("#checks");
  if (list) {
    list.innerHTML = checks
      .map((item) => `<li data-status="${item.status}" class="${item.status}"><strong>${item.status === "pass" ? "Pass" : item.status === "skip" ? "Skip" : "Fail"} · ${escapeHtml(item.name)}</strong><span>${escapeHtml(item.detail)}</span></li>`)
      .join("");
  }
  const passed = checks.filter((item) => item.status === "pass").length;
  const skipped = checks.filter((item) => item.status === "skip").length;
  const failed = checks.length - passed - skipped;
  const summary = document.querySelector("#summary");
  if (summary) summary.textContent = `${passed} passed · ${skipped} skipped · ${failed} failed`;
  document.body.dataset.result = failed === 0 ? "pass" : "fail";
  document.body.dataset.summary = JSON.stringify({ passed, skipped, failed });
  document.title = failed === 0 ? "PASS · Browser storage recovery check" : "FAIL · Browser storage recovery check";
}

/**
 * A directory tree whose one named file fails `write()` with a simulated quota error. The adapter
 * walks into `books/<id>/chapters/` before it reaches the file, so every directory in the path is
 * wrapped, not just the root.
 */
function quotaWrappedHandle(root: FileSystemDirectoryHandle, failingName: string): FileSystemDirectoryHandle {
  const wrapDirectory = (directory: FileSystemDirectoryHandle): FileSystemDirectoryHandle =>
    new Proxy(directory, {
      get(target, property) {
        if (property === "getDirectoryHandle") {
          return async (name: string, options?: FileSystemGetDirectoryOptions): Promise<FileSystemDirectoryHandle> =>
            wrapDirectory(await target.getDirectoryHandle(name, options));
        }
        if (property === "getFileHandle") {
          return async (name: string, options?: FileSystemGetFileOptions): Promise<FileSystemFileHandle> => {
            const file = await target.getFileHandle(name, options);
            if (name !== failingName) return file;
            return new Proxy(file, {
              get(fileTarget, fileProperty) {
                if (fileProperty === "createWritable") {
                  return async (): Promise<FileSystemWritableFileStream> => {
                    const stream = await fileTarget.createWritable();
                    return new Proxy(stream, {
                      get(streamTarget, streamProperty) {
                        if (streamProperty === "write") {
                          return async () => {
                            throw new DOMException("Simulated quota exhaustion.", "QuotaExceededError");
                          };
                        }
                        const value = Reflect.get(streamTarget, streamProperty);
                        return typeof value === "function" ? value.bind(streamTarget) : value;
                      }
                    }) as unknown as FileSystemWritableFileStream;
                  };
                }
                const value = Reflect.get(fileTarget, fileProperty);
                return typeof value === "function" ? value.bind(fileTarget) : value;
              }
            }) as FileSystemFileHandle;
          };
        }
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      }
    }) as FileSystemDirectoryHandle;
  return wrapDirectory(root);
}

async function preparePermissionFixture(): Promise<PermissionFixture> {
  const root = await navigator.storage.getDirectory();
  const name = `recovery-permission-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const handle = await root.getDirectoryHandle(name, { create: true });
  const seedPath = toLibraryPath(["seed.txt"]);
  const seeded = await new DirectoryHandleLibraryPort(handle).commitFile(seedPath, encoder.encode("kept bytes\n"), {
    kind: "absent"
  });
  if (seeded.status !== "written") throw new Error("Could not seed the real folder.");

  let permission: "denied" | "granted" = "denied";
  let revoked = false;
  const originalGetFileHandle = handle.getFileHandle.bind(handle);
  const originalGetDirectoryHandle = handle.getDirectoryHandle.bind(handle);
  Object.defineProperty(handle, "queryPermission", {
    configurable: true,
    value: async () => permission
  });
  Object.defineProperty(handle, "requestPermission", {
    configurable: true,
    value: async () => permission
  });
  // Revocation denies every handle operation from the folder root, which is what the adapter
  // traverses before it reaches a chapter file nested under books/<id>/chapters/.
  const refusal = (): never => {
    throw new DOMException("Simulated permission revocation.", "NotAllowedError");
  };
  Object.defineProperty(handle, "getFileHandle", {
    configurable: true,
    value: async (fileName: string, options?: FileSystemGetFileOptions) => {
      if (revoked) refusal();
      return originalGetFileHandle(fileName, options);
    }
  });
  Object.defineProperty(handle, "getDirectoryHandle", {
    configurable: true,
    value: async (name: string, options?: FileSystemGetDirectoryOptions) => {
      if (revoked) refusal();
      return originalGetDirectoryHandle(name, options);
    }
  });

  const libraries = new BrowserLibraries();
  libraries.pendingFolder = handle;
  return {
    libraries,
    seedPath,
    setPermission(state) {
      permission = state;
    },
    setRevoked(state) {
      revoked = state;
    },
    async cleanup() {
      await deleteStorageSetting("library-selection").catch(() => {});
      await root.removeEntry(name, { recursive: true }).catch(() => {});
    }
  };
}

async function prepareContention(): Promise<ContentionFixture> {
  const libraryId = newBrowserLibraryId();
  const library = await openBrowserLibrary(libraryId);
  const service = await LibraryService.open({ storage: library.port, runtime: browserRuntime });
  const book = await service.createBook({ title: "Two Tab Check" });
  const chapter = await service.createChapter(book.id, { title: "One", content: "Seed.\n" });
  const fixture = {
    libraryId,
    path: toLibraryPath(["books", book.id, "chapters", chapter.path]),
    baseHash: chapter.hash
  };
  contention = fixture;
  return fixture;
}

async function holdLock(name: string): Promise<void> {
  if (!navigator.locks) throw new Error("Web Locks are unavailable in this browser.");
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = new Promise<void>((resolve) => {
    started = resolve;
  });
  releaseHold = () => release();
  void navigator.locks.request(`ai-book-studio:${name}`, { mode: "exclusive" }, async () => {
    started();
    await gate;
  });
  await held;
}

function releaseLock(): void {
  if (!releaseHold) throw new Error("No lock is held by this fixture.");
  releaseHold();
  releaseHold = null;
}

interface WriteInput {
  libraryId: string;
  path: LibraryPath;
  text: string;
  baseHash: string;
}

async function contendedWrite(input: WriteInput): Promise<{ status: string; text: string; bytesAfter: string | null }> {
  const library = await openBrowserLibrary(input.libraryId);
  const result = await library.port.commitFile(input.path, encoder.encode(input.text), {
    kind: "sha256",
    value: input.baseHash
  });
  const snapshot = await library.port.readFile(input.path);
  return { status: result.status, text: input.text, bytesAfter: snapshot ? decoder.decode(snapshot.bytes) : null };
}

async function readContendedBytes(): Promise<string | null> {
  if (!contention) throw new Error("No contention fixture was prepared.");
  const library = await openBrowserLibrary(contention.libraryId);
  const snapshot = await library.port.readFile(contention.path);
  return snapshot ? decoder.decode(snapshot.bytes) : null;
}

async function cleanupContention(): Promise<void> {
  if (!contention) return;
  const { libraryId } = contention;
  contention = null;
  releaseHold?.();
  releaseHold = null;
  await removeBrowserLibrary(libraryId).catch(() => {});
  await deleteStorageSetting("library-selection").catch(() => {});
}

Object.assign(window, {
  browserMatrixWebLock: webLock,
  browserRecovery: {
    prepareContention,
    holdLock,
    releaseLock,
    contendedWrite,
    readContendedBytes,
    cleanupContention,
    available: () => webLocksAvailable()
  }
});

async function run(): Promise<void> {
  document.body.dataset.complete = "false";
  if (helpersOnly) {
    render();
    document.body.dataset.complete = "true";
    return;
  }

  await check("picker cancellation leaves no library selected", async () => {
    const libraries = new BrowserLibraries();
    Object.defineProperty(window, "showDirectoryPicker", {
      configurable: true,
      value: async () => {
        const error = new Error("cancelled");
        error.name = "AbortError";
        throw error;
      }
    });
    try {
      const info = await libraries.chooseFolder();
      if (info !== null) throw new Error("A cancelled picker selected a library.");
      if (libraries.info() !== null) throw new Error("A cancelled picker left a tier selected.");
      if ((await readStorageSetting("library-selection")) !== null) throw new Error("A cancelled picker wrote a selection.");
      return pass("simulated AbortError · cancelled · no tier switch (no native dialog)");
    } finally {
      delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    }
  });

  await check("denied folder permission then a successful re-grant", async () => {
    if (!navigator.storage?.getDirectory) return skip("OPFS is unavailable in this browser.");
    const fixture = await preparePermissionFixture();
    permissionFixture = fixture;
    const { libraries, seedPath, setPermission } = fixture;
    let deniedCode = "";
    try {
      await libraries.reconnectFolder();
    } catch (error) {
      deniedCode = errorCode(error);
    }
    if (deniedCode !== "permission-required") throw new Error(`The denial returned ${deniedCode || "no error"}.`);
    if (libraries.pendingFolder === null) throw new Error("The denied folder was discarded.");
    if (libraries.info() !== null) throw new Error("A denial silently switched storage tiers.");
    if (libraries.summary?.permission !== "unavailable") throw new Error("The denial was not reported as unavailable.");

    setPermission("granted");
    const info = await libraries.reconnectFolder();
    if (!info.root.startsWith("folder://")) throw new Error(`The re-grant opened ${info.root}, not the folder.`);
    if (libraries.info()?.storage?.tier !== "folder") throw new Error("The re-grant changed storage tiers.");
    if (libraries.pendingFolder !== null) throw new Error("The re-grant left the folder pending.");
    const seed = await libraries.requirePort().readFile(seedPath);
    if (!seed || decoder.decode(seed.bytes) !== "kept bytes\n") throw new Error("The folder's prior bytes changed.");
    return pass("simulated denied → granted over a real OPFS folder · bytes kept · folder tier kept");
  });

  await check("revocation refuses the save without switching tiers", async () => {
    const fixture = permissionFixture;
    if (!fixture) return skip("the permission fixture was not created");
    const { libraries, setRevoked } = fixture;
    const service = libraries.require();
    const book = await service.createBook({ title: "Revoked Book" });
    const chapter = await service.createChapter(book.id, { title: "One", content: "before revocation\n" });
    const path = toLibraryPath(["books", book.id, "chapters", chapter.path]);
    setRevoked(true);
    let code = "";
    try {
      await service.saveChapter(book.id, chapter.id, "after revocation\n", {
        baseVersion: chapter.version,
        baseHash: chapter.hash
      });
    } catch (error) {
      code = errorCode(error);
    }
    setRevoked(false);
    if (code !== "permission-required") throw new Error(`The revoked save returned ${code || "saved"}.`);
    if (libraries.info()?.storage?.tier !== "folder") throw new Error("The refused save switched storage tiers.");
    if (libraries.pendingFolder !== null) throw new Error("The refused save changed the folder state.");
    const snapshot = await libraries.requirePort().readFile(path);
    if (!snapshot || !decoder.decode(snapshot.bytes).includes("before revocation")) {
      throw new Error("The revoked save changed the prior bytes.");
    }
    return pass("simulated revocation · permission-required · folder tier kept · prior bytes intact");
  });

  await check("persistence denial and quota refusal keep prior bytes", async () => {
    const storage = navigator.storage;
    if (!storage?.getDirectory) return skip("OPFS is unavailable in this browser.");
    const original = Object.getOwnPropertyDescriptor(storage, "persist");
    Object.defineProperty(storage, "persist", { configurable: true, value: async () => false });
    let libraryId = "";
    try {
      const denied = await requestPersistence();
      if (denied !== "not-granted") throw new Error(`The persistence denial returned ${denied}.`);
      if (browserStorageWarning(denied) !== browserStorageWarning("not-granted")) {
        throw new Error("The denied persistence warning is missing.");
      }
      const library = await openBrowserLibrary(newBrowserLibraryId());
      libraryId = library.libraryId;
      if (library.summary.persistence !== "not-granted") throw new Error("The library did not report denied persistence.");
      if (!library.summary.warning?.includes("not confirmed persistent storage")) {
        throw new Error("The library did not warn about unconfirmed persistence.");
      }
      const service = await LibraryService.open({ storage: library.port, runtime: browserRuntime });
      const book = await service.createBook({ title: "Quota Check" });
      const chapter = await service.createChapter(book.id, { title: "One", content: "before quota\n" });
      const initial = "prior bytes stay\n";
      const saved = await service.saveChapter(book.id, chapter.id, initial, {
        baseVersion: chapter.version,
        baseHash: chapter.hash
      });
      if (saved.status !== "saved") throw new Error(`The first save was ${saved.status}.`);
      const path = toLibraryPath(["books", book.id, "chapters", chapter.path]);
      const before = await library.port.readFile(path);
      if (!before) throw new Error("The saved chapter file was not found.");
      const beforeBytes = decoder.decode(before.bytes);

      const root = await storage.getDirectory();
      const libraries = await root.getDirectoryHandle("libraries");
      const folder = await libraries.getDirectoryHandle(libraryId);
      const failingPort = new DirectoryHandleLibraryPort(quotaWrappedHandle(folder, chapter.path));
      const failingService = await LibraryService.open({ storage: failingPort, runtime: browserRuntime });
      let code = "";
      try {
        await failingService.saveChapter(book.id, chapter.id, "after quota\n", {
          baseVersion: saved.chapter.version,
          baseHash: saved.chapter.hash
        });
      } catch (error) {
        code = errorCode(error);
      }
      if (code !== "storage-full") throw new Error(`The quota refusal returned ${code || "saved"}.`);
      const after = await library.port.readFile(path);
      if (!after || decoder.decode(after.bytes) !== beforeBytes) {
        throw new Error(`The quota refusal changed the prior bytes (${code}).`);
      }
      return pass("simulated persist=false and QuotaExceededError · not-granted · prior bytes intact");
    } finally {
      if (original) Object.defineProperty(storage, "persist", original);
      else delete (storage as unknown as { persist?: unknown }).persist;
      if (libraryId) await removeBrowserLibrary(libraryId).catch(() => {});
    }
  });

  await check("cleanup", async () => {
    await permissionFixture?.cleanup();
    permissionFixture = null;
    await deleteStorageSetting("library-selection").catch(() => {});
    return "temporary folders and selections removed";
  });

  document.body.dataset.complete = "true";
}

void run().catch((error: unknown) => {
  checks.push({ name: "unexpected failure", status: "fail", detail: error instanceof Error ? error.message : String(error) });
  render();
  document.body.dataset.complete = "true";
});
