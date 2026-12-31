import type { Chapter } from "@ai-book-studio/core/schema";
import { LEGACY_EXPORT_MAX_BYTES } from "@ai-book-studio/core/legacy";
import type { BrowserWindow } from "electron";
import { app } from "electron";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { renderPdfInHiddenWindow } from "./pdf";
import type { Studio } from "./studio";

/**
 * The hidden smoke run.
 *
 * `scripts/smoke.mjs` starts the built app with a throwaway profile and library, a window parked
 * off-screen, and `STUDIO_SMOKE=1`. This module drives the real renderer through that window,
 * checks the parts that unit tests cannot see (the preload bridge, the views, autosave to disk),
 * prints one line per check, and exits with a status code.
 *
 * It is a development aid, not a test suite: `pnpm test` covers the library in process.
 */

interface Check {
  name: string;
  ok: boolean;
  detail?: string;
  /** Not run on this platform: counted as neither passed nor failed. */
  skipped?: true;
}

/** Thrown when a check cannot run on this machine, so it is reported as skipped instead of passed. */
class SmokeSkip extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SmokeSkip";
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Redact a failure line before it is written to an artifact file.
 *
 * Smoke prose is synthetic, but renderer errors can echo storage paths or tokens, so the same
 * value-shaped patterns the shared `failure-artifacts.mjs` helper guards are masked here too.
 * This stays a duplicate on purpose: the smoke bundle cannot import the script helper.
 */
const REDACT_PATTERNS: RegExp[] = [
  /\bsk-or-[A-Za-z0-9_-]{8,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{8,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi,
  /([?&](?:api[_-]?key|key|access_token|code|refresh_token)=)[^&\s"']+/gi,
  /("(?:apiKey|api_key|access_token|refresh_token|secret|password)"\s*:\s*")[^"]+/gi,
  /\b[A-Fa-f0-9]{64,}\b/g
];
const REDACT_REPLACEMENTS: string[] = [
  "sk-or-[redacted]",
  "sk-ant-[redacted]",
  "sk-[redacted]",
  "AIza[redacted]",
  "Bearer [redacted]",
  "Basic [redacted]",
  "$1[redacted]",
  "$1[redacted]",
  "[redacted-token]"
];

function redactLine(line: string): string {
  let result = String(line ?? "");
  for (let index = 0; index < REDACT_PATTERNS.length; index += 1) {
    try {
      const pattern = REDACT_PATTERNS[index];
      const replacement = REDACT_REPLACEMENTS[index];
      if (pattern === undefined || replacement === undefined) break;
      pattern.lastIndex = 0;
      result = result.replace(pattern, replacement);
    } catch {
      return "[redacted]";
    }
  }
  return result;
}

function windowState(win: BrowserWindow): string {
  const contents = win.webContents;
  return `destroyed=${win.isDestroyed()} contentsDestroyed=${contents.isDestroyed()} crashed=${contents.isCrashed()} url=${contents.getURL()}`;
}

/**
 * An evaluate that never hangs silently: if the renderer stops answering, the check fails with
 * the window state instead of burning the whole run's timeout. Packaged-only wedges (a dead
 * renderer, a destroyed window) surface here with something to act on.
 */
async function evaluate<T>(win: BrowserWindow, script: string, timeout = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return (await Promise.race([
      win.webContents.executeJavaScript(script, true),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`the renderer did not answer within ${timeout}ms (${windowState(win)})`)),
          timeout
        );
      })
    ])) as T;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function waitUntil(predicate: () => Promise<boolean>, description: string, timeout = 10_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function inPage(expression: string): string {
  return `(() => { try { return Boolean(${expression}); } catch { return false; } })()`;
}

/**
 * Read a zip's entries without a dependency.
 *
 * The central directory is scanned for each file's name and local header, then the entry is
 * inflated. A DOCX is a zip, so this is how the check reads the document a reader would open
 * rather than what the writer thought it wrote.
 */
function unzip(bytes: Buffer, inflateRaw: (input: Uint8Array) => Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("the zip has no central directory");
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) break;
    const method = bytes.readUInt16LE(offset + 10);
    const compressed = bytes.readUInt32LE(offset + 20);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = bytes.subarray(start, start + compressed);
    entries.set(name, method === 0 ? Buffer.from(raw) : inflateRaw(raw));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export async function runSmoke(win: BrowserWindow, studio: Studio): Promise<void> {
  const checks: Check[] = [];
  const check = async (name: string, run: () => Promise<string | void>): Promise<void> => {
    try {
      const detail = await run();
      checks.push({ name, ok: true, ...(detail ? { detail } : {}) });
      console.log(`[smoke] ok    ${name}${detail ? ` — ${detail}` : ""}`);
    } catch (error) {
      if (error instanceof SmokeSkip) {
        checks.push({ name, ok: true, skipped: true, detail: error.message });
        console.log(`[smoke] skip  ${name} — ${error.message}`);
        return;
      }
      const detail = error instanceof Error ? error.message : String(error);
      checks.push({ name, ok: false, detail });
      console.error(`[smoke] FAIL  ${name} — ${detail}`);
    }
  };

  // The manuscript import is a macOS-only journey (spec 029): the library only offers it there, so off macOS
  // these checks are reported as skipped instead of failing on a button that is deliberately absent.
  const importAvailable = process.platform === "darwin";
  const checkImport = async (name: string, run: () => Promise<string | void>): Promise<void> => {
    if (importAvailable) return check(name, run);
    const detail = `manuscript import is offered on macOS only (this is ${process.platform})`;
    checks.push({ name, ok: true, skipped: true, detail });
    console.log(`[smoke] skip  ${name} — ${detail}`);
  };

  // The legacy-import seam is test-only and unpackaged-only (D-213): in a packaged run both
  // checks below are reported as skipped and the Import control is never touched.
  const checkLegacyImport = async (name: string, run: () => Promise<string | void>): Promise<void> => {
    if (app.isPackaged) {
      const detail = "the legacy import test seam is disabled in packaged builds";
      checks.push({ name, ok: true, skipped: true, detail });
      console.log(`[smoke] skip  ${name} — ${detail}`);
      return;
    }
    return check(name, run);
  };

  const rendererErrors: string[] = [];

  try {
    win.webContents.on("console-message", (_event, _level, message) => {
      rendererErrors.push(redactLine(message));
    });
    win.webContents.on("render-process-gone", (_event, details) => {
      console.error(`[smoke] render process gone: ${details.reason}`);
    });
    win.webContents.on("unresponsive", () => {
      console.error("[smoke] renderer unresponsive");
    });
    win.webContents.on("responsive", () => {
      console.error("[smoke] renderer responsive again");
    });
    win.on("closed", () => {
      console.error("[smoke] window closed mid-run");
    });
    await check("the test window stayed hidden", async () => {
      if (win.isVisible()) throw new Error("the window is visible");
      return "never shown, parked off-screen";
    });

    await check("the preload bridge is exposed", async () => {
      const shape = await evaluate<string>(
        win,
        `(() => {
          const api = window.studio;
          if (!api) return "missing";
          const missing = ["library", "books", "chapters", "conflicts", "drafts", "menu", "providers", "connections", "usage", "voice", "agent"].filter((key) => !(key in api));
          if (missing.length) return \`missing: \${missing.join(", ")}\`;
          const missingVoice = ["settings", "updateSettings", "transcribe", "speak"].filter((key) => !(key in api.voice));
          if (missingVoice.length) return "missing voice methods";
          const missingAgent = ["start", "stop", "undoLast", "approve", "threads"].filter((key) => !(key in api.agent));
          return missingAgent.length ? \`missing agent: \${missingAgent.join(", ")}\` : "library, books, chapters, conflicts, drafts, menu, providers, connections, usage, voice, agent";
        })()`
      );
      if (shape !== "library, books, chapters, conflicts, drafts, menu, providers, connections, usage, voice, agent") throw new Error(shape);
      return shape;
    });

    await check("voice preferences round-trip in the throwaway profile without a provider call", async () => {
      const result = await evaluate<string>(
        win,
        `(async () => {
          const before = await window.studio.voice.settings();
          if (!before.ok) return "settings read refused: " + before.error.message;
          const expected = {
            transcription: { connectionId: null, model: null },
            speaking: { connectionId: null, model: null, voice: null }
          };
          if (JSON.stringify(before.data) !== JSON.stringify(expected)) return "new profile did not start with unset voice choices";
          const saved = await window.studio.voice.updateSettings(before.data);
          if (!saved.ok) return "settings save refused: " + saved.error.message;
          const after = await window.studio.voice.settings();
          if (!after.ok || JSON.stringify(after.data) !== JSON.stringify(expected)) return "settings did not round-trip";
          return "unset selections saved and read locally";
        })()`
      );
      if (result !== "unset selections saved and read locally") throw new Error(result);
      const profile = JSON.parse(await readFile(join(app.getPath("userData"), "studio.json"), "utf8")) as {
        voicePreferences?: unknown;
      };
      const expected = {
        transcription: { connectionId: null, model: null },
        speaking: { connectionId: null, model: null, voice: null }
      };
      if (JSON.stringify(profile.voicePreferences) !== JSON.stringify(expected)) {
        throw new Error("the voice choices were not persisted in the app profile");
      }
      return result;
    });

    await check("dictation preload requires the recording's transcription selection", async () => {
      const result = await evaluate<string>(
        win,
        `(async () => {
          const missing = await window.studio.voice.transcribe({ audio: new ArrayBuffer(0) });
          if (missing.ok || missing.error.code !== "invalid") return "missing selection was not rejected";
          const malformed = await window.studio.voice.transcribe({
            audio: new ArrayBuffer(0),
            expectedSelection: { connectionId: "conn_!", model: "example" }
          });
          if (malformed.ok || malformed.error.code !== "invalid") return "malformed selection was not rejected";
          return "missing and malformed selections refused before transcription";
        })()`
      );
      if (result !== "missing and malformed selections refused before transcription") throw new Error(result);
      return result;
    });

    await check("the library lists the fixture book", async () => {
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="library-view"]')`)),
        "the library view"
      );
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="book-card"]')`)),
        "the book card"
      );
      const title = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="book-card"]')?.innerText ?? ""`
      );
      if (!title.includes("Smoke Test Book")) throw new Error(`card read: ${JSON.stringify(title)}`);
      return "Smoke Test Book";
    });

    await check("the library shows the location health line", async () => {
      await waitUntil(
        async () => (await evaluate<string>(win, `document.querySelector('[data-testid="location-health"]')?.innerText ?? ""`)).includes("Ready"),
        "the ready location health line"
      );
      const line = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="location-health"]')?.innerText ?? ""`
      );
      if (!line.includes("Ready")) throw new Error(`health line read: ${JSON.stringify(line)}`);
      return line;
    });

    // The grid's read through the real bridge. Only a refusal is asked of the reveal, because a
    // folder it accepted would open a Finder window.
    await check("the grid's read lists the fixture book, and an escaping folder is not shown", async () => {
      const outcome = await evaluate<string>(
        win,
        `(async () => {
          const listing = await window.studio.books.listWithIssues();
          if (!listing.ok) return "the listing failed: " + listing.error.code;
          const titles = listing.data.books.map((book) => book.title).join(", ");
          if (titles !== "Smoke Test Book" || listing.data.bookReadIssues.length !== 0) return JSON.stringify(listing.data);
          const reveal = await window.studio.books.reveal("../outside");
          if (reveal.ok) return "an escaping folder name was shown";
          return "1 book · 0 that cannot open · " + reveal.error.code;
        })()`
      );
      if (outcome !== "1 book · 0 that cannot open · invalid") throw new Error(outcome);
      return outcome;
    });

    // Refusals only: the allowed page would open a real browser and a real connection would reach a
    // provider, so a hidden run never asks for either.
    await check("the bridge refuses an unlisted page and a model id for a missing connection", async () => {
      const outcome = await evaluate<string>(
        win,
        `(async () => {
          const link = await window.studio.app.openLink("https://example.com/");
          if (link.ok) return "an unlisted page was opened";
          const model = await window.studio.providers.addModel("conn_smokemissing1", "vendor/model");
          if (model.ok) return "a model id was kept for a connection that does not exist";
          return link.error.code + " · " + model.error.code;
        })()`
      );
      if (outcome !== "invalid · auth") throw new Error(outcome);
      return "an unlisted page and a missing connection are both refused";
    });

    // Kept words live in this run's throwaway profile, so a fresh one has none; an id that is not a
    // kept copy's is refused before the store builds a path from it.
    await check("the bridge lists no kept words and refuses a malformed recovery id", async () => {
      const outcome = await evaluate<string>(
        win,
        `(async () => {
          const books = await window.studio.books.list();
          if (!books.ok || !books.data[0]) return "no book to ask about";
          const listed = await window.studio.recovery.list(books.data[0].id);
          if (!listed.ok) return "the list failed: " + listed.error.message;
          if (listed.data.length !== 0) return listed.data.length + " kept copies in a fresh profile";
          const restored = await window.studio.recovery.restore("../studio");
          return restored.ok ? "a malformed id was restored" : restored.error.code;
        })()`
      );
      if (outcome !== "invalid") throw new Error(outcome);
      return "none kept, and a malformed id is refused";
    });

    await check("opening a book shows the manuscript", async () => {
      await evaluate<boolean>(
        win,
        `(() => {
          const card = document.querySelector('[data-testid="book-card"]');
          if (!card) return false;
          card.click();
          return true;
        })()`
      );
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="manuscript-editor"]')`)),
        "the manuscript editor"
      );
      const rail = await evaluate<string>(win, `document.querySelector('[data-testid="chapter-rail"]')?.innerText ?? ""`);
      if (!rail.includes("The Light")) throw new Error(`rail read: ${JSON.stringify(rail)}`);
      const prose = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="manuscript-text"]')?.value ?? ""`
      );
      if (!prose.includes("lighthouse keeper")) throw new Error(`editor read: ${JSON.stringify(prose.slice(0, 80))}`);
      return "chapter rail and prose loaded";
    });

    const historyBookId = "book_smoke0001";
    const historyChapterId = "ch_smoke0001";
    const historyLabel = "Selected chapter history smoke snapshot";
    type HistorySnapshot = { fileName: string; chapter: Chapter };
    let historySnapshot: HistorySnapshot | null = null;

    const browseChapterHistory = async (
      snapshot: HistorySnapshot,
      current: Chapter,
      appendedText: string | null
    ): Promise<void> => {
      const { fileName, chapter: source } = snapshot;
      const dialog = `[...document.querySelectorAll('[data-slot="dialog-title"]')]
        .find((title) => title.textContent?.trim() === "Chapter history")?.closest('[role="dialog"]')`;
      const row = `[...((${dialog})?.querySelectorAll('[aria-label="History records"] li') ?? [])]
        .find((row) => {
          const fields = [...row.querySelectorAll("p")].map((field) => field.textContent?.trim());
          return fields.includes(${JSON.stringify(historyLabel)}) && fields.includes(${JSON.stringify(fileName)});
        })`;
      const detail = `(${dialog})?.querySelector('[aria-label="Selected history record"]')`;
      const historyAction = (name: string) => `[...((${row})?.querySelectorAll("button") ?? [])]
        .find((button) => button.textContent?.trim() === ${JSON.stringify(name)})`;
      const clickHistoryAction = (name: string) => evaluate<boolean>(win, `(() => {
        const button = ${historyAction(name)};
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()`);
      const openerReady = `(() => {
        const selected = document.querySelector('[data-testid="chapter-row"][aria-current="page"]');
        if (selected?.getAttribute("data-chapter-id") !== ${JSON.stringify(historyChapterId)}) return false;
        const opener = document.querySelector('[data-testid="open-chapter-history"]');
        if (!opener || opener.disabled || innerWidth < 700) return false;
        if (!opener.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
        const bounds = opener.getBoundingClientRect();
        if (bounds.width <= 0 || bounds.height <= 0 || bounds.left < 0 || bounds.top < 0 ||
            bounds.right > innerWidth || bounds.bottom > innerHeight) return false;
        const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
        if (!hit || !opener.contains(hit)) return false;
        return true;
      })()`;
      await waitUntil(() => evaluate<boolean>(win, openerReady), "the visible selected chapter history toolbar control");
      const opened = await evaluate<boolean>(win, `(() => {
        if (!(${openerReady})) return false;
        const opener = document.querySelector('[data-testid="open-chapter-history"]');
        opener.focus();
        opener.click();
        return true;
      })()`);
      if (!opened) throw new Error("the Chapter history button is unavailable in the desktop toolbar");
      try {
        await waitUntil(
          () => evaluate<boolean>(win, inPage(row)),
          "chapter history to list the selected chapter's captured record"
        );
        const identifiesChapter = await evaluate<boolean>(win, inPage(`(${dialog})?.textContent?.includes("The Light")`));
        if (!identifiesChapter) throw new Error("the Chapter history dialog did not identify the selected chapter");

        if (!await clickHistoryAction("Open record")) throw new Error("the selected history row could not be opened");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(() => {
            const record = ${detail};
            const heading = record?.querySelector("h2");
            return heading?.textContent === ${JSON.stringify(`Read-only history · ${historyLabel}`)} &&
              document.activeElement === heading &&
              (${historyAction("Open record")})?.getAttribute("aria-pressed") === "true" &&
              record.querySelector("p")?.textContent === ${JSON.stringify(`Source version ${source.version} · raw file hash ${source.hash}`)} &&
              record.querySelector('[aria-label="Snapshot body"] pre')?.textContent === ${JSON.stringify(source.content)};
          })()`)),
          "the read-only snapshot body and focused heading"
        );

        if (!await clickHistoryAction("Compare saved text")) throw new Error("the selected history row could not be compared");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(() => {
            const record = ${detail};
            const heading = record?.querySelector("h2");
            const historical = record?.querySelector('[aria-label="Historical saved text"]');
            const saved = record?.querySelector('[aria-label="Current saved text"]');
            const mark = saved?.querySelector("pre mark");
            const appendedText = ${JSON.stringify(appendedText)};
            const difference = [...(record?.querySelectorAll("p") ?? [])]
              .find((line) => line.textContent?.startsWith("The saved bodies differ."));
            const visible = (element) => element?.checkVisibility({ visibilityProperty: true, opacityProperty: true });
            return heading?.textContent === ${JSON.stringify(`Saved-text comparison · ${historyLabel}`)} &&
              document.activeElement === heading &&
              (${historyAction("Compare saved text")})?.getAttribute("aria-pressed") === "true" &&
              historical?.querySelector("h3")?.textContent === ${JSON.stringify(`Snapshot · version ${source.version}`)} &&
              historical.querySelector("pre")?.textContent === ${JSON.stringify(source.content)} &&
              saved?.querySelector("h3")?.textContent === ${JSON.stringify(`Current saved body · version ${current.version}`)} &&
              saved.querySelector("p")?.textContent === ${JSON.stringify(`Raw file hash: ${current.hash}`)} &&
              saved.querySelector("pre")?.textContent === ${JSON.stringify(current.content)} &&
              (appendedText === null ? record.textContent?.includes("The saved bodies are identical.") :
                visible(difference) && visible(mark) && mark.textContent === appendedText && !historical.querySelector("pre mark"));
          })()`)),
          appendedText === null ? "the matching saved bodies with the comparison heading focused" :
            "the distinct saved bodies and marked difference with the comparison heading focused"
        );
      } finally {
        await evaluate(win, `(${dialog})?.querySelector('button[aria-label="Close"]')?.click()`);
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`!(${dialog})`)),
          "chapter history to close"
        );
      }
      const after = await studio.requireLibrary().readChapter(historyBookId, historyChapterId);
      if (after.version !== current.version || after.hash !== current.hash) {
        throw new Error("opening or comparing history changed the saved chapter");
      }
    };

    await check("chapter history is reachable from the desktop toolbar", async () => {
      // A chapter-specific saved record distinguishes the actual IPC listing from an empty sibling.
      const captured = await evaluate<{ fileName: string; version: number; hash: string } | null>(win, `(async () => {
        const bookId = ${JSON.stringify(historyBookId)};
        const chapterId = ${JSON.stringify(historyChapterId)};
        const selected = document.querySelector('[data-testid="chapter-row"][aria-current="page"]');
        if (selected?.getAttribute("data-chapter-id") !== chapterId) return null;
        const book = await window.studio.books.open(bookId);
        const chapter = book.ok && book.data.chapters.find((item) => item.id === chapterId);
        if (!chapter) return null;
        const result = await window.studio.history.capture({
          bookId, chapterId, label: ${JSON.stringify(historyLabel)},
          source: { status: "saved", version: chapter.version, hash: chapter.hash }
        });
        if (!result.ok) return null;
        const { fileName, meta } = result.data;
        if (meta.bookId !== bookId || meta.chapterId !== chapterId || meta.kind !== "snapshot" ||
            meta.sourceVersion !== chapter.version || meta.sourceHash !== chapter.hash) return null;
        return { fileName, version: meta.sourceVersion, hash: meta.sourceHash };
      })()`);
      if (!captured?.fileName) throw new Error("could not capture the selected chapter's synthetic history record");
      const chapter = await studio.requireLibrary().readChapter(historyBookId, historyChapterId);
      if (chapter.version !== captured.version || chapter.hash !== captured.hash) {
        throw new Error("the captured snapshot did not match the saved chapter");
      }
      historySnapshot = { fileName: captured.fileName, chapter };
      await browseChapterHistory(historySnapshot, chapter, null);
      return "visible opener, exact saved bodies, focused details, and unchanged chapter revision";
    });

    await check("chapter history restores a snapshot, undoes it, and keeps a stale conflict copy", async () => {
      const label = "Restore journey snapshot";
      const dialog = `[...document.querySelectorAll('[data-slot="dialog-title"]')]
        .find((title) => title.textContent?.trim() === "Chapter history")?.closest('[role="dialog"]')`;
      const row = `[...((${dialog})?.querySelectorAll('[aria-label="History records"] li') ?? [])]
        .find((item) => [...item.querySelectorAll("p")].map((field) => field.textContent?.trim()).includes(${JSON.stringify(label)}))`;
      const detail = `(${dialog})?.querySelector('[aria-label="Selected history record"]')`;
      const outcome = `(${dialog})?.querySelector('[aria-label="Restore outcome"]')`;
      const rowAction = (name: string) => `[...((${row})?.querySelectorAll("button") ?? [])]
        .find((button) => button.textContent?.trim() === ${JSON.stringify(name)})`;
      const detailAction = (name: string) => `[...((${detail})?.querySelectorAll("button") ?? [])]
        .find((button) => button.textContent?.trim() === ${JSON.stringify(name)})`;
      const outcomeAction = (name: string) => `[...((${outcome})?.querySelectorAll("button") ?? [])]
        .find((button) => button.textContent?.trim() === ${JSON.stringify(name)})`;
      const click = (selector: string) => evaluate<boolean>(win, `(() => {
        const button = ${selector};
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()`);
      const openDialog = async (): Promise<void> => {
        const opened = await evaluate<boolean>(win, `(() => {
          const selected = document.querySelector('[data-testid="chapter-row"][aria-current="page"]');
          if (selected?.getAttribute("data-chapter-id") !== ${JSON.stringify(historyChapterId)}) return false;
          const opener = document.querySelector('[data-testid="open-chapter-history"]');
          if (!opener || opener.disabled) return false;
          if (!opener.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
          opener.click();
          return true;
        })()`);
        if (!opened) throw new Error("the Chapter history button is unavailable in the desktop toolbar");
        await waitUntil(() => evaluate<boolean>(win, inPage(dialog)), "the history dialog to open");
      };
      const library = studio.requireLibrary();

      const captured = await evaluate<{ fileName: string; content: string } | null>(win, `(async () => {
        const bookId = ${JSON.stringify(historyBookId)};
        const chapterId = ${JSON.stringify(historyChapterId)};
        const book = await window.studio.books.open(bookId);
        const chapter = book.ok && book.data.chapters.find((item) => item.id === chapterId);
        if (!chapter) return null;
        const result = await window.studio.history.capture({
          bookId, chapterId, label: ${JSON.stringify(label)},
          source: { status: "saved", version: chapter.version, hash: chapter.hash }
        });
        if (!result.ok) return null;
        return { fileName: result.data.fileName, content: chapter.content };
      })()`);
      if (!captured?.fileName) throw new Error("could not capture the restore journey snapshot");
      const snapshotBody: string = captured.content;

      // Revise through the real editor so the saved revision, the detail and the dialog agree.
      const marker = `Restore journey revision ${Date.now()}.`;
      const typed = await evaluate<boolean>(
        win,
        `(() => {
          const el = document.querySelector('[data-testid="manuscript-text"]');
          if (!el) return false;
          el.value = el.value + "\\n\\n" + ${JSON.stringify(marker)};
          el.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        })()`
      );
      if (!typed) throw new Error("the editor was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`(document.querySelector('[data-testid="save-status"]')?.textContent ?? "").includes("Saved")`)),
        "the revision to save"
      );
      const revised = await library.readChapter(historyBookId, historyChapterId);
      if (!revised.content.includes(marker) || revised.content === snapshotBody) {
        throw new Error("the revision did not reach the disk");
      }

      await openDialog();
      try {
        await waitUntil(() => evaluate<boolean>(win, inPage(row)), "the restore journey row to list");
        if (!await click(rowAction("Compare saved text"))) throw new Error("the restore journey row could not be compared");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(${detail})?.querySelector("h2")?.textContent === ${JSON.stringify(`Saved-text comparison · ${label}`)}`)),
          "the restore journey comparison"
        );
        // The heading renders while the compare is still resolving; the entry appears only once
        // the saved source is confirmed, so poll for the entry itself and report refusal plainly.
        await waitUntil(async () => {
          const entry = await evaluate<string>(win, `(() => {
            const offered = ${detailAction("Restore this snapshot")};
            if (offered) return offered.disabled ? "disabled" : "ready";
            if ((${detail})?.querySelector('[role="alert"]')) return "refused";
            return "waiting";
          })()`);
          if (entry === "refused") throw new Error("the restore journey comparison was refused");
          if (entry === "disabled") throw new Error("restore was disabled although the editor is clean");
          return entry === "ready";
        }, "the snapshot to be offered for restore");
        if (!await click(detailAction("Restore this snapshot"))) throw new Error("the snapshot could not be offered for restore");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`document.activeElement?.textContent === "Confirm restore"`)),
          "focus to land on the confirmation heading"
        );
        if (!await click(detailAction("Restore snapshot"))) throw new Error("the restore could not be confirmed");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(${outcome})?.textContent?.includes("Restored") ?? false`)),
          "the restore to complete"
        );
        const afterRestore = await library.readChapter(historyBookId, historyChapterId);
        if (afterRestore.content !== snapshotBody) throw new Error("the chapter file does not hold the snapshot body after restore");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(${dialog})?.textContent?.includes("Before restoration") ?? false`)),
          "the safety snapshot to list"
        );
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="manuscript-text"]')?.value === ${JSON.stringify(snapshotBody)}`)),
          "the editor to resync to the restored text"
        );
        const undoFocused = await evaluate<boolean>(win, `document.activeElement?.textContent === "Undo restore"`);
        if (!undoFocused) throw new Error("focus did not move to Undo restore after the restoration");

        if (!await click(outcomeAction("Undo restore"))) throw new Error("Undo restore was not offered");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(${outcome})?.textContent?.includes("Undone") ?? false`)),
          "the undo to complete"
        );
        const afterUndo = await library.readChapter(historyBookId, historyChapterId);
        if (afterUndo.content !== revised.content) throw new Error("Undo restore did not return the exact pre-restore bytes");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="manuscript-text"]')?.value === ${JSON.stringify(revised.content)}`)),
          "the editor to resync to the undone text"
        );

        // A stale source restores nothing: an external edit lands between compare and confirm.
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`${detailAction("Restore this snapshot")} != null`)),
          "the rebound compare to offer restore again"
        );
        const conflictsBefore = new Set((await library.listConflicts(historyBookId)).map((conflict) => conflict.savedAs));
        // A true outside edit bypasses the app's own writer (which would stay quiet): the raw
        // file grows, the front-matter version stands, and the watcher announces it.
        const undone = await library.readChapter(historyBookId, historyChapterId);
        const chapterPath = join(library.root, "books", historyBookId, "chapters", undone.path);
        const externalRaw = `${await readFile(chapterPath, "utf8")}\nExternal edit while confirming.\n`;
        await writeFile(chapterPath, externalRaw, "utf8");
        const external = (await library.readChapter(historyBookId, historyChapterId)).content;
        if (external === revised.content) throw new Error("the external edit did not land");
        if (!await click(detailAction("Restore this snapshot"))) throw new Error("the stale snapshot could not be offered for restore");
        if (!await click(detailAction("Restore snapshot"))) throw new Error("the stale restore could not be confirmed");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(${outcome})?.textContent?.includes("conflict copy at") ?? false`)),
          "the stale restore to report its conflict copy"
        );
        const afterStale = await library.readChapter(historyBookId, historyChapterId);
        if (afterStale.content !== external) throw new Error("the stale restore changed the chapter bytes");
        const conflictsAfter = await library.listConflicts(historyBookId);
        const addedConflicts = conflictsAfter.filter((conflict) => !conflictsBefore.has(conflict.savedAs));
        if (addedConflicts.length !== 1) throw new Error("the stale restore kept no conflict copy");
        // The copy served its assertion; later checks assume a conflicts dir without leftovers.
        for (const conflict of addedConflicts) await rm(join(library.root, conflict.savedAs), { force: true });
        if ((await library.listConflicts(historyBookId)).length !== conflictsBefore.size) {
          throw new Error("the stale conflict copy could not be cleaned up");
        }

        // The external edit left the renderer behind the disk; refresh through the banner so the
        // checks after this one save against a fresh base instead of conflicting.
        await evaluate(win, `(${dialog})?.querySelector('button[aria-label="Close"]')?.click()`);
        await waitUntil(() => evaluate<boolean>(win, inPage(`!(${dialog})`)), "chapter history to close");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="external-change"]')`)),
          "the external-change banner"
        );
        const refreshed = await evaluate<boolean>(
          win,
          `(() => {
            const banner = document.querySelector('[data-testid="external-change"]');
            const button = [...(banner?.querySelectorAll("button") ?? [])].find((item) => item.textContent?.trim() === "Refresh");
            if (!button) return false;
            button.click();
            return true;
          })()`
        );
        if (!refreshed) throw new Error("the external-change banner had no Refresh button");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(document.querySelector('[data-testid="manuscript-text"]')?.value ?? "").includes("External edit while confirming.")`)),
          "the refreshed manuscript"
        );
      } finally {
        // A failed journey must not wedge the dialog open for the checks after it.
        await evaluate(win, `(${dialog})?.querySelector('button[aria-label="Close"]')?.click()`);
        await waitUntil(() => evaluate<boolean>(win, inPage(`!(${dialog})`)), "chapter history to close").catch(() => undefined);
      }
      return "snapshot bytes restored and undone exactly, safety listed, stale source kept as a conflict copy";
    });

    await check("chapter history keyboard pass at 1024 by 672", async () => {
      const minimum = win.getMinimumSize();
      const content = win.getContentSize();
      win.setMinimumSize(320, 480);
      win.setContentSize(1024, 672);
      const dialog = `[...document.querySelectorAll('[data-slot="dialog-title"]')]
        .find((title) => title.textContent?.trim() === "Chapter history")?.closest('[role="dialog"]')`;
      try {
        // Electron can acknowledge the content-size request before the renderer observes it.
        await waitUntil(
          () => evaluate<boolean>(win, `window.innerWidth === 1024 && window.innerHeight === 672`),
          "the renderer viewport to reach exactly 1024x672"
        );
        const viewport = await evaluate<{ w: number; h: number }>(win, `({ w: window.innerWidth, h: window.innerHeight })`);
        if (viewport.w !== 1024 || viewport.h !== 672) {
          throw new Error(`expected a 1024x672 viewport, got ${viewport.w}x${viewport.h}`);
        }
        // The trigger starts focused so the pass can prove focus returns to the History control.
        const opened = await evaluate<boolean>(win, `(() => {
          const opener = document.querySelector('[data-testid="open-chapter-history"]');
          if (!(opener instanceof HTMLElement)) return false;
          if (!opener.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
          opener.focus();
          opener.click();
          return document.activeElement === opener;
        })()`);
        if (!opened) throw new Error("the Chapter history button is unavailable at 1024 by 672");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(() => {
            const dialogEl = (${dialog});
            const compare = [...(dialogEl?.querySelectorAll("button") ?? [])]
              .find((button) => button.textContent?.trim() === "Compare saved text");
            return !!dialogEl && !!compare && !compare.disabled;
          })()`)),
          "the history dialog to open with an enabled Compare saved text row"
        );
        const overflowOpen = await evaluate<boolean>(win, `document.documentElement.scrollWidth > window.innerWidth`);
        if (overflowOpen) throw new Error("the page overflows horizontally at 1024 wide with history open");

        const compared = await evaluate<boolean>(win, `(() => {
          const dialogEl = (${dialog});
          const compare = [...(dialogEl?.querySelectorAll("button") ?? [])]
            .find((button) => button.textContent?.trim() === "Compare saved text");
          if (!compare || compare.disabled) return false;
          compare.click();
          return true;
        })()`);
        if (!compared) throw new Error("no history row could be compared");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`[...((${dialog})?.querySelectorAll("button") ?? [])].some((button) => button.textContent?.trim() === "Restore this snapshot")`)),
          "the restore entry to appear"
        );
        // The entry is reached with visible focus: focused, visible, and fully inside the viewport.
        const entry = await evaluate<boolean>(win, `(() => {
          const dialogEl = (${dialog});
          const target = [...(dialogEl?.querySelectorAll("button") ?? [])]
            .find((button) => button.textContent?.trim() === "Restore this snapshot");
          if (!target || target.disabled) return false;
          target.focus();
          const rect = target.getBoundingClientRect();
          return document.activeElement === target &&
            target.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
            rect.left >= 0 && rect.right <= window.innerWidth &&
            rect.top >= 0 && rect.bottom <= window.innerHeight;
        })()`);
        if (!entry) throw new Error("the restore entry is not focusable and fully visible");
        const confirmed = await evaluate<boolean>(win, `(() => {
          const dialogEl = (${dialog});
          const target = [...(dialogEl?.querySelectorAll("button") ?? [])]
            .find((button) => button.textContent?.trim() === "Restore this snapshot");
          if (!target) return false;
          target.click();
          return true;
        })()`);
        if (!confirmed) throw new Error("the confirmation could not be opened");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`document.activeElement?.textContent === "Confirm restore"`)),
          "focus to land on the confirmation heading"
        );
        // Synthetic Tab cannot leave the trap: the scope wraps it back inside the dialog.
        const trapped = await evaluate<boolean>(win, `(() => {
          const dialogEl = (${dialog});
          if (!dialogEl) return false;
          const controls = [...dialogEl.querySelectorAll("button, textarea")]
            .filter((element) => !element.disabled);
          const last = controls[controls.length - 1];
          if (!(last instanceof HTMLElement)) return false;
          last.focus();
          last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
          return dialogEl.contains(document.activeElement);
        })()`);
        if (!trapped) throw new Error("Tab left the history dialog");
        const cancelled = await evaluate<boolean>(win, `(() => {
          const dialogEl = (${dialog});
          const cancel = [...(dialogEl?.querySelectorAll("button") ?? [])]
            .find((button) => button.textContent?.trim() === "Cancel");
          if (!cancel) return false;
          cancel.click();
          return true;
        })()`);
        if (!cancelled) throw new Error("the confirmation could not be cancelled");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`![...((${dialog})?.querySelectorAll("button") ?? [])].some((button) => button.textContent?.trim() === "Restore snapshot")`)),
          "the confirmation to close"
        );
        await evaluate(win, `((document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })))`);
        await waitUntil(() => evaluate<boolean>(win, inPage(`!(${dialog})`)), "history to close on Escape");
        const returned = await evaluate<boolean>(win, `document.activeElement?.getAttribute("data-testid") === "open-chapter-history"`);
        if (!returned) throw new Error("focus did not return to the History control");
        return "1024x672, focused restore entry, trapped Tab, Escape close with focus return, no overflow";
      } finally {
        await evaluate(win, `(${dialog})?.querySelector('button[aria-label="Close"]')?.click()`).catch(() => undefined);
        win.setContentSize(content[0] ?? 1440, content[1] ?? 900);
        win.setMinimumSize(minimum[0] ?? 1024, minimum[1] ?? 700);
      }
    });

    const openWorkspaceTool = async (entry: string, windowId: string): Promise<void> => {
      const opened = await evaluate<boolean>(win, `(() => {
        const desktop = document.querySelector('[data-testid="open-book-tools"]');
        const launcher = desktop?.checkVisibility() ? desktop : document.querySelector('[data-testid="mobile-more"]');
        if (!launcher?.checkVisibility()) return false;
        launcher.click();
        return true;
      })()`);
      if (!opened) throw new Error("the Book tools launcher is unavailable");
      await waitUntil(() => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="${entry}"]')?.checkVisibility()`)), "the workspace tool action");
      await evaluate(win, `document.querySelector('[data-testid="${entry}"]').click()`);
      await waitUntil(() => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="${windowId}"]')?.checkVisibility()`)), "the dedicated workspace tool window");
    };
    const closeWorkspaceTool = async (windowId: string): Promise<void> => {
      const closed = await evaluate<boolean>(win, `(() => {
        const close = document.querySelector('[data-testid="${windowId}"] button[aria-label="Close"]');
        if (!close?.checkVisibility() || close.disabled) return false;
        close.click();
        return true;
      })()`);
      if (!closed) throw new Error("the workspace tool window cannot close");
      await waitUntil(() => evaluate<boolean>(win, inPage(`!document.querySelector('[data-testid="${windowId}"]')`)), "the workspace tool window to close");
    };

    await check("the continuation check-in panel reads nothing until asked", async () => {
      await openWorkspaceTool("more-continuation", "continuation-window");
      const panel = await evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="continuation-checkin-panel"]')?.checkVisibility()`));
      if (!panel) throw new Error("the continuation check-in panel is missing");
      const status = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="continuation-checkin-status"]')?.textContent ?? ""`
      );
      if (!status.includes("Enter a campaign identity")) throw new Error(`panel status read: ${JSON.stringify(status)}`);
      return "panel mounted, no check-in read on open";
    });

    await check("the continuation check-in shows the no-coordinator state plainly", async () => {
      const filled = await evaluate<boolean>(
        win,
        `(() => {
          const input = document.querySelector('[data-testid="continuation-checkin-campaign-input"]');
          if (!input) return false;
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
          if (!setter) return false;
          setter.call(input, "campaign-smoke-1");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        })()`
      );
      if (!filled) throw new Error("the campaign identity field is missing");
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="continuation-checkin-load"]');
          if (!button || button.disabled) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the load check-in button is missing or disabled");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="continuation-checkin-no-coordinator"]')`)),
        "the no-coordinator check-in state"
      );
      const notice = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="continuation-checkin-no-coordinator"]')?.textContent ?? ""`
      );
      if (!notice.includes("active coordinator run")) throw new Error(`check-in notice read: ${JSON.stringify(notice)}`);
      const counted = await evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="continuation-checkin-counts"]')`));
      if (counted) throw new Error("a refused check-in showed counted inputs");
      await closeWorkspaceTool("continuation-window");
      return "no coordinator run, saved campaign unchanged";
    });

    await check("the model picker opens without a connection", async () => {
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="open-model-picker"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the model picker button was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`(document.body.innerText || "").includes("No provider is connected yet")`)),
        "the empty model picker"
      );
      // An author with no key must be able to reach the place where a key is added.
      const settingsOpener = await evaluate<boolean>(
        win,
        inPage(`document.querySelector('[data-testid="open-provider-settings"]')`)
      );
      if (!settingsOpener) throw new Error("the empty model picker offered no way to open Settings");
      // A model id belongs to a connection, so the hand-entry path waits until one exists.
      const manualOffered = await evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="enter-model-id"]')`));
      if (manualOffered) throw new Error("the empty model picker offered a model id without a connection");
      const closed = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Cancel");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closed) throw new Error("the model picker had no Cancel button");
      return "explained that a connection comes first, with a way to add one";
    });

    // A failed panel check must close it before a later check uses the same toggle.
    const closeAgentPanelOnFailure = async <T>(run: () => Promise<T>): Promise<T> => {
      try {
        return await run();
      } catch (error) {
        await evaluate<boolean>(
          win,
          `(() => { const button = document.querySelector('[aria-label="Close the writing agent"]'); if (button) button.click(); return true; })()`
        ).catch(() => false);
        throw error;
      }
    };
    await check("the writing agent panel opens", () => closeAgentPanelOnFailure(async () => {
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="toggle-chat"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the chat toggle was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="chat-panel"]')`)),
        "the writing agent panel"
      );
      const checkMode = async (mode: "discuss" | "edit", permission: string) => {
        await waitUntil(
          () => evaluate<boolean>(win, `(() => {
            const panel = document.querySelector('[data-testid="chat-panel"]');
            const select = panel?.querySelector('[data-testid="agent-mode"]');
            const status = panel?.querySelector('.chat-sheet-composer [role="status"]');
            return select instanceof HTMLSelectElement && select.checkVisibility() && !select.disabled &&
              select.value === ${JSON.stringify(mode)} &&
              Array.from(select.labels ?? []).some(label => label.textContent?.includes("Mode for next turn")) &&
              Array.from(select.options).map(option => option.value).join(",") === "discuss,edit" &&
              status?.textContent?.includes(${JSON.stringify(permission)}) === true;
          })()`),
          `the accessible ${mode} mode and permission status`
        );
      };
      await checkMode("discuss", "Read-only. Send a new turn in Edit mode to request changes.");
      const openedOptions = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="agent-turn-options"]');
          if (!(button instanceof HTMLElement) || !button.checkVisibility()) return false;
          button.focus();
          button.click();
          return true;
        })()`
      );
      if (!openedOptions) throw new Error("the Turn options launcher was not available");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[role="dialog"] [data-testid="agent-turn-model"]')`)),
        "the one-off model control in Turn options"
      );
      const discussOptions = await evaluate<string>(win, `document.querySelector('[role="dialog"]')?.innerText ?? ""`);
      if (!discussOptions.includes("Discuss reads your book without changing it. Choose Edit to request changes.")) {
        throw new Error("Turn options did not explain the Discuss boundary");
      }
      const openedTurnPicker = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[role="dialog"] [data-testid="agent-turn-model"]');
          if (!(button instanceof HTMLElement) || !button.checkVisibility()) return false;
          button.click();
          return true;
        })()`
      );
      if (!openedTurnPicker) throw new Error("the one-off model picker did not open");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`(document.body.innerText || "").includes("Model for this turn")`)),
        "the one-off model picker"
      );
      const closedTurnPicker = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Cancel");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closedTurnPicker) throw new Error("the one-off model picker had no Cancel button");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.activeElement?.getAttribute("data-testid") === "agent-turn-options"`)),
        "focus to return to Turn options after the picker closes"
      );
      const selectMode = async (from: "discuss" | "edit", to: "discuss" | "edit") => {
        const selected = await evaluate<boolean>(win, `(() => {
          const mode = document.querySelector('[data-testid="agent-mode"]');
          if (!(mode instanceof HTMLSelectElement) || !mode.checkVisibility() || mode.disabled || mode.value !== ${JSON.stringify(from)}) return false;
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(mode, ${JSON.stringify(to)});
          mode.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        })()`);
        if (!selected) throw new Error(`could not select ${to}`);
      };
      const editPermission = "Changes use checked saves and turn undo. Destructive actions still ask for approval.";
      await selectMode("discuss", "edit");
      await checkMode("edit", editPermission);
      const openedEditOptions = await evaluate<boolean>(win, `(() => {
        const button = document.querySelector('[data-testid="agent-turn-options"]');
        if (!(button instanceof HTMLElement) || !button.checkVisibility()) return false;
        button.focus();
        button.click();
        return true;
      })()`);
      if (!openedEditOptions) throw new Error("the Edit Turn options launcher was not available");
      await waitUntil(
        () => evaluate<boolean>(win, `document.querySelector('[role="dialog"]')?.innerText.includes(${JSON.stringify(editPermission)}) === true`),
        "Turn options to explain checked changes and destructive approval"
      );
      const closedEditOptions = await evaluate<boolean>(win, `(() => {
        const done = document.querySelector('[role="dialog"] [data-testid="agent-options-done"]');
        if (!(done instanceof HTMLElement) || !done.checkVisibility()) return false;
        done.click();
        return true;
      })()`);
      if (!closedEditOptions) throw new Error("the Edit Turn options window had no Done button");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.activeElement?.getAttribute("data-testid") === "agent-turn-options"`)),
        "focus to return from Edit Turn options"
      );
      await selectMode("edit", "discuss");
      await checkMode("discuss", "Read-only. Send a new turn in Edit mode to request changes.");
      const closed = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[aria-label="Close the writing agent"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closed) throw new Error("the agent panel had no close button");
      return "mode status and Turn options explained Discuss, explicit Edit and destructive approval";
    }));

    await check("planning uses the checked preload journey", async () => {
      await openWorkspaceTool("more-planning", "planning-window");
      const result = await evaluate<string>(win, `(async () => {
        const api = window.studio.planning;
        if (!api) throw new Error("Planning API unavailable");
        if (![...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Set saved-word goal' && button.checkVisibility())) throw new Error("Planning controls missing");
        const value = result => { if (!result.ok) throw new Error(result.error.message); return result.data; };
        const book = value(await window.studio.books.list())[0];
        if (!book) throw new Error("Synthetic book missing");
        const input = read => ({bookId: read.bookId, source: read.source, baselineJson: read.baselineJson});
        const goal = value(await api.readGoal(book.id));
        const saved = value(await api.saveGoal({...input(goal), draft:{kind:'set-goal',targetWords:50000}}));
        if (!['saved','unchanged'].includes(saved.status)) throw new Error("Goal did not save");
        const reopened = value(await api.readGoal(book.id));
        if (reopened.data.targetWords !== 50000) throw new Error("Goal did not reopen");
        const progress = value(await api.progress(book.id));
        if (progress.status !== 'complete' || progress.remaining !== Math.max(0,50000-progress.savedWords)) throw new Error("Saved progress was not verified");
        value(await api.saveGoal({...input(reopened),draft:{kind:'set-goal',targetWords:null}}));
        if (value(await api.readGoal(book.id)).data.targetWords !== null) throw new Error("Goal did not clear");
        const planning = value(await api.read(book.id));
        const fields = {name:'Synthetic smoke harbor',category:'Place',description:'Synthetic fixture only',notes:''};
        value(await api.save({...input(planning),draft:{kind:'create-worldbuilding',fields}}));
        const created = value(await api.read(book.id));
        const record = created.data.worldbuilding.find(entry => !planning.data?.worldbuilding.some(previous => previous.id === entry.id));
        if (!record) throw new Error("World detail did not reopen");
        value(await api.save({...input(created),draft:{kind:'edit-worldbuilding',id:record.id,fields:{...fields,notes:'Reopened and checked'}}}));
        if (value(await api.read(book.id)).data.worldbuilding.find(entry => entry.id === record.id)?.notes !== 'Reopened and checked') throw new Error("World edit did not reopen");
        return 'goal set/reopen/clear, complete saved progress, world create/edit/reopen through preload';
      })()`);
      await closeWorkspaceTool("planning-window");
      return result;
    });

    await check("the Notebook opens", async () => {
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="open-story-bible"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the Notebook button was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`Array.from(document.querySelectorAll('[role="dialog"] [data-slot="dialog-title"]')).some((title) => title.textContent?.trim() === "Notebook")`)),
        "the Notebook dialog"
      );
      const closed = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Cancel");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closed) throw new Error("the Notebook had no Cancel button");
      return "book fields, cast and memories in one place";
    });

    await check("an unsaved edit offers save or keep writing", async () => {
      const marker = `A hidden review check typed this ${Date.now()}.`;
      const opened = await evaluate<boolean>(
        win,
        `(() => {
          const el = document.querySelector('[data-testid="manuscript-text"]');
          if (!el) return false;
          el.value = el.value + "\\n\\n" + ${JSON.stringify(marker)};
          el.dispatchEvent(new Event("input", { bubbles: true }));
          const review = document.querySelector('[data-testid="review-manuscript"]');
          if (!review) return false;
          review.click();
          return true;
        })()`
      );
      if (!opened) throw new Error("the editor or the Review manuscript button was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="review-dialog"]')`)),
        "the save choice"
      );
      const copy = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="review-dialog"]')?.innerText ?? ""`
      );
      if (!copy.includes("Save and continue") || !copy.includes("Keep writing")) {
        throw new Error(`choice read: ${JSON.stringify(copy.slice(0, 120))}`);
      }
      const kept = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll('[data-testid="review-dialog"] button')].find((item) => item.textContent?.trim() === "Keep writing");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!kept) throw new Error("the save choice had no Keep writing button");
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(
              `!document.querySelector('[data-testid="review-dialog"]') && !document.querySelector('[data-testid="review-report"]')`
            )
          ),
        "the choice to close"
      );
      const prose = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="manuscript-text"]')?.value ?? ""`
      );
      if (!prose.includes(marker)) throw new Error("Keep writing did not leave the typed text untouched");
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="save-status"]')?.textContent ?? "").includes("Saved")`)
          ),
        "the autosave to settle"
      );
      return "Keep writing left the typed text untouched";
    });

    await check("the manuscript review reports on saved text", async () => {
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="review-manuscript"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the Review manuscript button was not found");
      // The dialog shell renders while the run is still reading, so wait for the report body
      // itself: the word-count definition and coverage only render with a finished report.
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(
              `(document.querySelector('[data-testid="review-report"]')?.innerText ?? "").includes("Studio word count")`
            )
          ),
        "the manuscript review report"
      );
      const copy = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="review-report"]')?.innerText ?? ""`
      );
      if (!copy.includes("Studio word count") || !copy.includes("Coverage")) {
        throw new Error(`report read: ${JSON.stringify(copy.slice(0, 160))}`);
      }
      const closed = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll('[data-testid="review-report"] button')].find((item) => item.textContent?.trim() === "Close");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closed) throw new Error("the manuscript review report had no Close button");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`!document.querySelector('[data-testid="review-report"]')`)),
        "the first manuscript review to close"
      );
      return "run scope, studio counts, coverage and definitions over the fixture book";
    });

    await check("review evidence selects the repeated phrase in the saved chapter", async () => {
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="review-manuscript"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the Review manuscript button was not found");
      // The report is retained across Close; reopening re-checks it against the saved chapters.
      // Freshness starts as checking and disables every control. Require the reopened report
      // and an enabled control before clicking.
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(
              `document.querySelector('[data-testid="review-report"][data-state="open"] [data-testid="review-evidence"]:enabled')`
            )
          ),
        "the current report's evidence control"
      );
      const opened = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="review-report"][data-state="open"] [data-testid="review-evidence"]:enabled');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!opened) throw new Error("the current report had no enabled evidence control");
      // The dialog closes only after the saved-source revalidation and the exact editor
      // selection have both been applied.
      let navigationDetail = "";
      try {
        await waitUntil(async () => {
          const outcome = await evaluate<{ closed: boolean; detail: string }>(
            win,
            `(() => {
              const report = document.querySelector('[data-testid="review-report"]');
              const refusal = [...document.querySelectorAll('[role="alert"]')]
                .find((notice) => notice.textContent?.trim().startsWith("That passage"));
              const status = report?.querySelector('[data-testid="review-unavailable"], [data-testid="review-stale"], [data-testid="review-checking"]');
              return { closed: !report, detail: (refusal?.textContent ?? status?.textContent ?? "").trim().slice(0, 180) };
            })()`
          );
          if (outcome.detail) navigationDetail = outcome.detail;
          return outcome.closed;
        }, "the review report to close after selecting evidence");
      } catch (error) {
        if (!navigationDetail) throw error;
        throw new Error(`${error instanceof Error ? error.message : String(error)}. Review status: ${navigationDetail}`);
      }
      const selection = await evaluate<string>(
        win,
        `(() => {
          const el = document.querySelector('[data-testid="manuscript-text"]');
          if (!el) return "";
          return el.value.slice(el.selectionStart, el.selectionEnd);
        })()`
      );
      if (selection !== "The lighthouse keeper") {
        throw new Error(`evidence selection read: ${JSON.stringify(selection)}`);
      }
      const active = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="chapter-row"][aria-current="page"]')?.textContent ?? ""`
      );
      if (!active.includes("The Light")) throw new Error(`active chapter read: ${JSON.stringify(active)}`);
      const status = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="save-status"]')?.textContent ?? ""`
      );
      if (!status.includes("Saved")) throw new Error(`save status read: ${JSON.stringify(status)}`);
      return "opened the first occurrence and selected exactly “The lighthouse keeper”";
    });

    await check("a changed chapter marks the review stale", async () => {
      const marker = `A hidden review check changed this ${Date.now()}.`;
      const typed = await evaluate<boolean>(
        win,
        `(() => {
          const el = document.querySelector('[data-testid="manuscript-text"]');
          if (!el) return false;
          el.value = el.value + "\\n\\n" + ${JSON.stringify(marker)};
          el.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        })()`
      );
      if (!typed) throw new Error("the editor was not found");
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="save-status"]')?.textContent ?? "").includes("Saved")`)
          ),
        "the edited chapter to save"
      );
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="review-manuscript"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the Review manuscript button was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="review-stale"]')`)),
        "the stale report"
      );
      const stale = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="review-report"]')?.innerText ?? ""`
      );
      if (!stale.includes("This report is stale") || !stale.includes("The Light")) {
        throw new Error(`stale read: ${JSON.stringify(stale.slice(0, 160))}`);
      }
      // The retained report now has a finding, so staleness can be seen disabling its evidence.
      const staleEvidence = await evaluate<{ total: number; enabled: number }>(
        win,
        `(() => {
          const buttons = [...document.querySelectorAll('[data-testid="review-evidence"]')];
          return { total: buttons.length, enabled: buttons.filter((button) => !button.disabled).length };
        })()`
      );
      if (staleEvidence.total === 0) throw new Error("the stale report had no evidence control");
      if (staleEvidence.enabled !== 0) {
        throw new Error(`${staleEvidence.enabled} of ${staleEvidence.total} evidence controls stayed enabled while stale`);
      }
      const again = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll('[data-testid="review-report"] button')].find((item) => item.textContent?.trim() === "Run again");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!again) throw new Error("the stale report offered no new run");
      // Wait for a new report generation: the run meta carries the fresh completion time,
      // so it can only match once the new run replaces the stale one. The dialog shell also
      // renders while the new run is reading, so the shell alone proves nothing.
      const staleMeta = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="review-run-meta"]')?.textContent ?? ""`
      );
      try {
        await waitUntil(
          () =>
            evaluate<boolean>(
              win,
              inPage(
                `(() => { const meta = document.querySelector('[data-testid="review-run-meta"]')?.textContent ?? ""; return meta !== "" && meta !== ${JSON.stringify(staleMeta)}; })()`
              )
            ),
          "the fresh report"
        );
      } catch {
        const state = await evaluate<string>(
          win,
          `document.querySelector('[data-testid="review-report"]')?.innerText.slice(0, 300) ?? "no report element"`
        );
        throw new Error(`the fresh report never replaced the stale one; dialog showed: ${state}`);
      }
      const closed = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll('[data-testid="review-report"] button')].find((item) => item.textContent?.trim() === "Close");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closed) throw new Error("the fresh report had no Close button");
      return "stale report named The Light, then a new run replaced it";
    });

    await check("Settings opens from the workspace", async () => {
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="open-settings"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the Settings button was not found in the workspace header");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="theme-dark"]')`)),
        "the Settings dialog"
      );
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="about"]')?.textContent ?? "").includes("0.1.0")`)
          ),
        "the build metadata in About"
      );
      const copy = await evaluate<string>(win, `document.querySelector('[role="dialog"]')?.innerText ?? ""`);
      if (
        !copy.includes("Appearance") ||
        !copy.includes("Provider connections") ||
        !copy.includes("Library") ||
        !copy.includes("About")
      ) {
        throw new Error(`settings read: ${JSON.stringify(copy.slice(0, 160))}`);
      }
      const closed = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent?.trim() === "Done");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closed) throw new Error("the Settings dialog had no Done button");
      return "appearance, providers, library and build information in one place";
    });

    await check("Settings → About lists the open-source licenses this build ships", async () => {
      const opened = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="open-settings"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!opened) throw new Error("the Settings button was not found in the workspace header");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="show-licenses"]')`)),
        "the licenses button in About"
      );
      await evaluate<boolean>(win, inPage(`(document.querySelector('[data-testid="show-licenses"]').click(), true)`));
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelectorAll('[data-testid="licenses-option"]').length > 50`)),
        "more than 50 packages in the licenses view",
        15_000
      );
      const listed = await evaluate<{ names: string[]; first: string; studio: boolean }>(
        win,
        `(() => {
          const options = [...document.querySelectorAll('[data-testid="licenses-option"]')];
          return {
            names: options.map((option) => option.getAttribute("data-package")).filter(Boolean),
            first: options[0]?.textContent ?? "",
            studio: (document.querySelector('[data-testid="licenses-text"]')?.textContent ?? "").includes("Apache License")
          };
        })()`
      );
      if (listed.names.length <= 50) throw new Error(`the view listed ${listed.names.length} packages`);
      const absent = ["react", "docx", "electron"].filter((name) => !listed.names.includes(name));
      if (absent.length) throw new Error(`the view does not list ${absent.join(", ")}`);
      if (!listed.first.includes("Open Book Studio") || !listed.studio) {
        throw new Error("the studio's own license did not come first");
      }
      // docx ships as a dependency the main process loads, outside the renderer bundle.
      await evaluate<boolean>(
        win,
        inPage(`(document.querySelector('[data-testid="licenses-option"][data-package="docx"]').click(), true)`)
      );
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="licenses-text"]')?.textContent ?? "").includes("Permission is hereby granted")`)
          ),
        "the docx license text"
      );
      const closedView = await evaluate<boolean>(
        win,
        `(() => {
          const dialog = document.querySelector('[data-testid="licenses-dialog"]');
          const done = dialog && [...dialog.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Done");
          if (!done) return false;
          done.click();
          return true;
        })()`
      );
      if (!closedView) throw new Error("the licenses view had no Done button");
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(
              `!document.querySelector('[data-testid="licenses-dialog"]') && document.activeElement?.getAttribute("data-testid") === "show-licenses"`
            )
          ),
        "the licenses view to close and return focus to its button"
      );
      const closedSettings = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent?.trim() === "Done");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closedSettings) throw new Error("the Settings dialog had no Done button");
      await waitUntil(() => evaluate<boolean>(win, inPage(`!document.querySelector('[role="dialog"]')`)), "Settings to close");
      return `${listed.names.length} packages with react, docx and electron; docx shows its MIT text; focus returned to the button`;
    });

    await check("a failed turn keeps its request for retry", () => closeAgentPanelOnFailure(async () => {
      const opened = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="toggle-chat"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!opened) throw new Error("the chat toggle was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="chat-panel"]')`)),
        "the writing agent panel"
      );

      const selectedEdit = await evaluate<boolean>(win, `(() => {
        const mode = document.querySelector('[data-testid="agent-mode"]');
        if (!mode || mode.value !== "discuss") return false;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(mode, "edit");
        mode.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`);
      if (!selectedEdit) throw new Error("a new conversation did not default to Discuss with an available mode control");
      await waitUntil(
        () => evaluate<boolean>(win, `document.querySelector('[data-testid="agent-mode"]')?.value === "edit"`),
        "the explicit Edit selection"
      );

      const marker = `Retry this request ${Date.now()}.`;
      const typed = await evaluate<boolean>(
        win,
        `(() => {
          const box = document.querySelector('[data-testid="chat-input"]');
          if (!box) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
          setter.call(box, ${JSON.stringify(marker)});
          box.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        })()`
      );
      if (!typed) throw new Error("the chat input was not found");
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            `(() => { const button = document.querySelector('[data-testid="chat-send"]'); return Boolean(button && !button.disabled); })()`
          ),
        "the send button to enable"
      );
      const sent = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="chat-send"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!sent) throw new Error("the send button was not found");

      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="agent-retry-request"]')`)),
        "the retry action after a failed turn"
      );
      const copy = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="chat-panel"]')?.textContent ?? ""`
      );
      if (!copy.includes(marker)) {
        throw new Error(`the failed request was not preserved: ${JSON.stringify(copy.slice(0, 160))}`);
      }
      const nextMode = await evaluate<string>(win, `document.querySelector('[data-testid="agent-mode"]')?.value ?? ""`);
      if (nextMode !== "discuss") throw new Error("the next new request did not reset to Discuss");

      const retried = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="agent-retry-request"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!retried) throw new Error("the retry action was not clickable");
      await delay(2000);
      const after = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="chat-panel"]')?.textContent ?? ""`
      );
      if (!after.includes(marker)) throw new Error("retry dropped the original request");
      if (!after.includes("Retry request")) throw new Error("retry was not offered again after the second failure");

      const closed = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[aria-label="Close the writing agent"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closed) throw new Error("the agent panel had no close button");
      return "Discuss default and explicit Edit control; prompt preserved and retry stays available";
    }));

    await check("the chat can start a new conversation and show history", async () => {
      const opened = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="toggle-chat"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!opened) throw new Error("the chat toggle was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="chat-panel"]')`)),
        "the writing agent panel"
      );

      const historyDialog = `[...document.querySelectorAll('[data-slot="dialog-title"]')]
        .find((title) => title.textContent?.trim() === "Conversations")?.closest('[role="dialog"]')`;
      let journeyFailure: { error: unknown } | undefined;
      try {
        const started = await evaluate<boolean>(
          win,
          `(() => {
            const button = document.querySelector('[data-testid="agent-new-thread"]');
            if (!button || button.disabled) return false;
            button.click();
            return true;
          })()`
        );
        if (!started) throw new Error("the new-conversation button was not found");

        const history = await evaluate<boolean>(
          win,
          `(() => {
            const button = document.querySelector('[data-testid="agent-history"]');
            if (!button || button.disabled) return false;
            button.click();
            return true;
          })()`
        );
        if (!history) throw new Error("the conversation history button was not found");
        const historyState = `(() => {
          const dialog = ${historyDialog};
          if (!dialog) return "closed";
          if (dialog.innerText.includes("Loading conversations…")) return "loading";
          if (dialog.querySelector('[data-testid="agent-history-unavailable"]')) return "unavailable";
          if (dialog.querySelector('[data-testid="agent-history-failed"]')) return "failed";
          if (dialog.querySelector('[data-testid="thread-option"]')) return "loaded";
          if ([...dialog.querySelectorAll("p")].some((p) =>
            p.textContent?.trim() === "No earlier conversations yet. Send a message to start one.")) return "empty";
          return "unsettled";
        })()`;
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`["empty", "loaded", "failed", "unavailable"].includes(${historyState})`)),
          "the named conversation history to finish loading"
        );
        const state = await evaluate<string>(win, historyState);
        if (state !== "empty") {
          throw new Error("the history dialog did not explain the empty state (observed " + state + ")");
        }
      } catch (error) {
        journeyFailure = { error };
      }

      // Always attempt the two owner-specific cleanups without replacing the journey failure.
      // If a modal remains open, do not click through it to the writing agent underneath.
      const cleanupFailures: string[] = [];
      const failureText = (error: unknown): string => redactLine(error instanceof Error ? error.message : String(error));
      try {
        const historyPresent = await evaluate<boolean>(win, inPage(historyDialog));
        if (historyPresent) {
          const closed = await evaluate<boolean>(win, `(() => {
            const close = (${historyDialog})?.querySelector('button[aria-label="Close"]');
            if (!close || close.disabled) return false;
            close.click();
            return true;
          })()`);
          if (!closed) throw new Error("the conversation history dialog had no Close button");
          await waitUntil(() => evaluate<boolean>(win, inPage(`!(${historyDialog})`)), "the conversation history dialog to close");
        }
      } catch (error) {
        cleanupFailures.push("conversation history: " + failureText(error));
      }
      try {
        const closed = await evaluate<boolean>(
          win,
          `(() => {
            if (document.querySelector('[role="dialog"][aria-modal="true"], [data-slot="dialog-content"][data-state="open"]')) return false;
            const button = document.querySelector('[data-testid="chat-panel"] [aria-label="Close the writing agent"]');
            if (!button || button.disabled) return false;
            button.click();
            return true;
          })()`
        );
        if (!closed) throw new Error("the agent panel Close button is unavailable or blocked by a modal");
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`!document.querySelector('[data-testid="chat-panel"]')`)),
          "the writing agent panel to close"
        );
      } catch (error) {
        cleanupFailures.push("writing agent: " + failureText(error));
      }
      if (journeyFailure) {
        if (cleanupFailures.length === 0) throw journeyFailure.error;
        throw new Error(failureText(journeyFailure.error) + "; cleanup failed: " + cleanupFailures.join("; "));
      }
      if (cleanupFailures.length > 0) throw new Error("Cleanup failed: " + cleanupFailures.join("; "));
      return "new conversation and history dialog";
    });

    let historyAutosave: Chapter | null = null;
    await check("typing is saved to disk", async () => {
      const target = await evaluate<{ bookId: string; chapterId: string } | null>(
        win,
        `(async () => {
          const books = await window.studio.books.list();
          if (!books.ok || !books.data[0]) return null;
          const opened = await window.studio.books.open(books.data[0].id);
          if (!opened.ok) return null;
          const chapter = opened.data.chapters[0];
          return chapter ? { bookId: books.data[0].id, chapterId: chapter.id } : null;
        })()`
      );
      const library = studio.library;
      if (!target || !library) throw new Error("no chapter is available to type into");

      const { bookId, chapterId } = target;
      const before = await library.readChapter(bookId, chapterId);
      const marker = `A hidden run wrote this line ${Date.now()}.`;
      const typed = await evaluate<boolean>(
        win,
        `(() => {
          const el = document.querySelector('[data-testid="manuscript-text"]');
          if (!el) return false;
          el.value = el.value + "\\n\\n" + ${JSON.stringify(marker)};
          el.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        })()`
      );
      if (!typed) throw new Error("the editor was not found");

      await waitUntil(async () => {
        const chapter = await library.readChapter(bookId, chapterId);
        return chapter.content.includes(marker);
      }, "the autosave to reach the disk");

      const after = await library.readChapter(bookId, chapterId);
      if (after.version <= before.version) throw new Error(`version did not move (${before.version} → ${after.version})`);

      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="save-status"]')?.textContent ?? "").includes("Saved")`)
          ),
        "the save status to settle"
      );
      if (bookId === historyBookId && chapterId === historyChapterId && after.content.endsWith(`${marker}\n`)) {
        historyAutosave = after;
      }
      return `version ${before.version} → ${after.version}, status Saved`;
    });

    await check("chapter history compares distinct saved revisions", async () => {
      if (!historySnapshot || !historyAutosave) throw new Error("the fixture snapshot or checked autosave is missing");
      const source = historySnapshot.chapter;
      const current = historyAutosave;
      if (current.version <= source.version || current.hash === source.hash ||
          current.content === source.content || !current.content.startsWith(source.content)) {
        throw new Error("the checked autosave did not confirm a newer saved revision with appended text");
      }
      await browseChapterHistory(historySnapshot, current, current.content.slice(source.content.length));
      return `snapshot version ${source.version} and current version ${current.version}, literal bodies, visible marked difference, focused details, and unchanged current revision`;
    });

    let captureUnconfirmed = false;
    await check("chapter history compares saved text while a synthetic draft is held", async () => {
      if (!historySnapshot || !historyAutosave) throw new Error("the fixture snapshot or checked autosave is missing");
      const { chapter: source } = historySnapshot;
      const current = historyAutosave;
      const scope = { bookId: historyBookId, chapterId: historyChapterId };
      const library = studio.requireLibrary();
      const before = await library.readChapter(scope.bookId, scope.chapterId);
      if (before.version !== current.version || before.hash !== current.hash) {
        throw new Error("the chapter no longer matches the checked autosave");
      }
      const historyBefore = JSON.stringify(await library.listChapterHistory(scope));
      const holdsDraft = () => studio.drafts.holds(scope.bookId, scope.chapterId);
      if (holdsDraft()) throw new Error("the fixture chapter already has a held draft");
      const draft = {
        ...scope,
        content: `${current.content}\nA synthetic held draft that must stay out of history.\n`,
        baseVersion: current.version,
        baseHash: current.hash
      };
      let checkFailure: { error: unknown } | undefined;
      try {
        // Hold a copy in the host buffer while the mounted editor stays on the saved revision.
        studio.drafts.set(draft);
        if (!holdsDraft()) throw new Error("the synthetic draft was not held");
        const request = {
          ...scope,
          label: "Held-draft smoke snapshot",
          source: { status: "saved", version: current.version, hash: current.hash }
        };
        captureUnconfirmed = true;
        // The launcher bounds this write-capable request. A local timeout could leave capture queued.
        const refused: unknown = await win.webContents.executeJavaScript(`(async () => {
          const result = await window.studio.history.capture(${JSON.stringify(request)});
          return !result.ok && result.error.code === "saved-source-required";
        })()`, true);
        if (typeof refused !== "boolean") throw new Error("the capture result was not confirmed by the renderer");
        captureUnconfirmed = false;
        if (!refused) throw new Error("capture did not return saved-source-required for the held draft");
        if (!holdsDraft()) throw new Error("capture released the held draft");
        await browseChapterHistory(historySnapshot, current, current.content.slice(source.content.length));
        if (!holdsDraft()) throw new Error("browsing or comparing history released the held draft");
      } catch (error) {
        checkFailure = { error };
      }
      if (!captureUnconfirmed) {
        studio.drafts.release(draft);
        if (holdsDraft()) throw new Error("the fixture chapter still has a held draft after cleanup");
        const historyAfter = JSON.stringify(await library.listChapterHistory(scope));
        const after = await library.readChapter(scope.bookId, scope.chapterId);
        if (historyAfter !== historyBefore) {
          throw new Error("the held-draft capture or comparison changed the history listing");
        }
        if (after.version !== before.version || after.hash !== before.hash) {
          throw new Error("the held-draft check changed the saved chapter");
        }
      }
      if (checkFailure) {
        throw checkFailure.error;
      }
      return "capture refused with saved-source-required, mounted comparison showed only saved text, history and saved revision matched after release";
    });
    // Without an IPC acknowledgement, retain the hold and finish the failed run before any flush.
    if (captureUnconfirmed) return;

    await check("undo survives a chapter switch", async () => {
      const rows = await evaluate<string[]>(
        win,
        `[...document.querySelectorAll('[data-testid="chapter-row"]')].map((row) => row.getAttribute('data-chapter-id') ?? '')`
      );
      if (rows.length < 2) throw new Error(`only ${rows.length} chapter row(s)`);

      await evaluate<boolean>(
        win,
        `(() => {
          document.querySelectorAll('[data-testid="chapter-row"]')[1]?.click();
          return true;
        })()`
      );
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="manuscript-text"]')?.value ?? "").includes("colder corridor")`)
          ),
        "the second chapter"
      );

      await evaluate<boolean>(
        win,
        `(() => {
          document.querySelectorAll('[data-testid="chapter-row"]')[0]?.click();
          return true;
        })()`
      );
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="manuscript-text"]')?.value ?? "").includes("lighthouse keeper")`)
          ),
        "the first chapter"
      );
      const before = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="manuscript-text"]')?.value ?? ""`
      );
      if (!before.includes("A hidden run wrote this line")) throw new Error("the typed marker is missing");

      const undone = await evaluate<boolean>(
        win,
        `(() => {
          const textarea = document.querySelector('[data-testid="manuscript-text"]');
          if (!textarea) return false;
          textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
          return true;
        })()`
      );
      if (!undone) throw new Error("the manuscript textarea was not found");
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`!(document.querySelector('[data-testid="manuscript-text"]')?.value ?? "").includes("A hidden run wrote this line")`)
          ),
        "the undo to remove the typed marker"
      );
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="save-status"]')?.textContent ?? "").includes("Saved")`)
          ),
        "the undo to save"
      );
      return "the typed marker was undone after returning to the chapter";
    });

    await check("words typed just before a quit reach the file", async () => {
      const library = studio.requireLibrary();
      const book = (await library.listBooks())[0];
      if (!book) throw new Error("the smoke book disappeared");
      const chapter = (await library.readBook(book.id)).chapters[0];
      if (!chapter) throw new Error("the smoke chapter disappeared");
      const before = await library.readChapter(book.id, chapter.id);
      const sentence = `The keeper wrote it down at ${Date.now()}.`;

      // A key every 60 ms at the end of the chapter: neither the 300 ms draft copy nor the 700 ms
      // autosave has run when the close and quit handlers' flush asks the window for its text.
      const lastKeyAt = await evaluate<number>(
        win,
        `(async () => {
          const el = document.querySelector('[data-testid="manuscript-text"]');
          if (!el) return 0;
          const keys = [..."\\n" + ${JSON.stringify(sentence)}];
          for (let index = 0; index < keys.length; index += 1) {
            if (index > 0) await new Promise((resolve) => setTimeout(resolve, 60));
            el.value = el.value + keys[index];
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }
          return Date.now();
        })()`
      );
      if (!lastKeyAt) throw new Error("the editor was not found");
      const sinceLastKey = Date.now() - lastKeyAt;
      await studio.flushDrafts(win.webContents);
      // Past 250 ms the draft copy could have carried the words, and the check would prove nothing.
      if (sinceLastKey >= 250) throw new Error(`the flush began ${sinceLastKey} ms after the last key`);

      const after = await library.readChapter(book.id, chapter.id);
      if (!after.content.includes(sentence)) throw new Error("the sentence typed before the quit is not in the file");
      if (after.version <= before.version) throw new Error(`version did not move (${before.version} → ${after.version})`);
      if ((await library.listConflicts(book.id)).length > 0) throw new Error("the flush left a conflict copy");
      return `flushed ${sinceLastKey} ms after the last key, version ${before.version} → ${after.version}`;
    });

    // The audit's read-only book folder, on the built app (D-189). Nothing in the folder can be written,
    // so the quit's flush keeps the newest words in this run's profile, never in the library; the book
    // then offers them back, and restoring them is an ordinary checked save.
    await check("words a quit could not save are kept, and the book offers them back", async () => {
      const library = studio.requireLibrary();
      const book = (await library.listBooks())[0];
      if (!book) throw new Error("the smoke book disappeared");
      const first = (await library.readBook(book.id)).chapters[0];
      if (!first) throw new Error("the smoke chapter disappeared");
      const before = await library.readChapter(book.id, first.id);
      const folder = join(library.root, "books", book.id, "chapters");
      const file = join(folder, before.path);
      const bytes = await readFile(file);
      const sentence = `The lamp stayed lit at ${Date.now()}.`;

      let unsaved: Awaited<ReturnType<Studio["flushDrafts"]>> = [];
      let reason = "";
      await chmod(folder, 0o555);
      try {
        const typedBody = await evaluate<string | null>(
          win,
          `(() => {
            const el = document.querySelector('[data-testid="manuscript-text"]');
            if (!el) return null;
            el.value = el.value + ${JSON.stringify(`\n${sentence}`)};
            el.dispatchEvent(new Event("input", { bubbles: true }));
            return el.value;
          })()`
        );
        if (typedBody === null) throw new Error("the editor was not found");
        if (!typedBody.endsWith(sentence)) throw new Error("the editor did not retain the synthetic final words");
        // A quit straight after the last key: the editor's own save fails, so it hands its newest text
        // to the main process, which keeps what the library refuses.
        unsaved = await studio.flushDrafts(win.webContents, (observation) => {
          console.log("[smoke] quit recovery handoff", JSON.stringify(observation));
        });
        console.log("[smoke] quit recovery result", JSON.stringify({ unsavedCount: unsaved.length,
          heldAfterRecovery: studio.drafts.size, keptCount: unsaved.filter((entry) => entry.keptId !== null).length }));
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="save-problem"]')`)),
          "the save status to give the reason"
        );
        reason = await evaluate<string>(win, `document.querySelector('[data-testid="save-problem"]')?.textContent ?? ""`);
        console.log("[smoke] quit recovery status", JSON.stringify({ heldAfterStatus: studio.drafts.size,
          writeRefused: reason.includes("cannot be written") }));
        const keptId = unsaved.length === 1 ? unsaved[0]?.keptId : null;
        if (!keptId) throw new Error(`expected one kept draft, got ${JSON.stringify(unsaved.map((entry) => entry.keptId))}`);
        const kept = await studio.recovery.read(keptId);
        if (!kept || kept.content !== typedBody || kept.bookId !== book.id || kept.chapterId !== first.id ||
            kept.baseVersion !== before.version || kept.baseHash !== before.hash) throw new Error("the kept copy differs from the exact newest draft");
        if (!(await readFile(file)).equals(bytes)) throw new Error("the chapter file changed while its folder refused writes");
        if (!reason.includes("cannot be written")) throw new Error(`the save status read ${JSON.stringify(reason)}`);
        // Only after proving the kept draft, model the author's "Quit and keep the words".
        studio.letGo(unsaved);
        await evaluate(win, `document.querySelector('[aria-label="Back to library"]')?.click()`);
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="book-card"]')`)),
          "the library after closing the book"
        );
      } finally {
        await chmod(folder, 0o755);
      }

      if (!(await readFile(file)).equals(bytes)) throw new Error("the chapter file changed before closing the book");

      await evaluate(win, `document.querySelector('[data-testid="book-card"]')?.click()`);
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`document.querySelector('[data-testid="recovery-offer"]') && document.querySelector('[data-testid="manuscript-text"]')`)
          ),
        "the offer of the kept words"
      );
      const shown = await evaluate<string>(win, `document.querySelector('[data-testid="manuscript-text"]')?.value ?? ""`);
      if (shown.includes(sentence)) throw new Error("the kept words reached the editor before the author restored them");
      await evaluate(win, `document.querySelector('[data-testid="recovery-restore"]')?.click()`);
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(
              `!document.querySelector('[data-testid="recovery-offer"]') && (document.querySelector('[data-testid="manuscript-text"]')?.value ?? "").includes(${JSON.stringify(sentence)})`
            )
          ),
        "the restored words in the editor"
      );

      const after = await library.readChapter(book.id, first.id);
      if (!after.content.includes(sentence)) throw new Error("the restored words are not in the file");
      if (after.version !== before.version + 1) throw new Error(`version ${before.version} → ${after.version}`);
      if ((await library.listConflicts(book.id)).length > 0) throw new Error("the restore left a conflict copy");
      if ((await studio.recovery.all()).length > 0) throw new Error("the kept copy outlived its restore");
      return `kept in the profile (${reason.replace(/^·\s*/, "")}), offered on reopening, restored as version ${after.version}`;
    });

    await check("the studio's own writes stay quiet, and an outside edit right after a save is announced", async () => {
      const library = studio.requireLibrary();
      const book = (await library.listBooks())[0];
      if (!book) throw new Error("the smoke book disappeared");
      const chapter = (await library.readBook(book.id)).chapters[0];
      if (!chapter) throw new Error("the smoke chapter disappeared");
      const path = join(library.root, "books", book.id, "chapters", chapter.path);
      const banner = (): Promise<boolean> =>
        evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="external-change"]')`));
      const typeLine = async (line: string): Promise<void> => {
        const typed = await evaluate<boolean>(
          win,
          `(() => {
            const el = document.querySelector('[data-testid="manuscript-text"]');
            if (!el) return false;
            el.value = el.value + ${JSON.stringify(line)};
            el.dispatchEvent(new Event("input", { bubbles: true }));
            return true;
          })()`
        );
        if (!typed) throw new Error("the editor was not found");
        await waitUntil(
          async () => (await library.readChapter(book.id, chapter.id)).content.includes(line.trim()),
          "the autosave to reach the disk"
        );
      };

      // The studio's own writes: a Story Bible change through the bridge, sent the way the dialog sends
      // it (each field with the value it started from), then a typed line it autosaves.
      const updated = await evaluate<string>(
        win,
        `(async () => {
          const id = ${JSON.stringify(book.id)};
          const opened = await window.studio.books.open(id);
          if (!opened.ok) return opened.error.message;
          const genres = opened.data.book.genres;
          const first = await window.studio.books.edit(id, { genres: { from: genres, to: ["Smoke"] } });
          if (!first.ok) return first.error.message;
          if (first.data.status !== "saved" || first.data.book.genres[0] !== "Smoke") return "the first edit did not save";
          const second = await window.studio.books.edit(id, { genres: { from: ["Smoke"], to: genres } });
          if (!second.ok) return second.error.message;
          return second.data.status === "saved" ? "ok" : "the second edit did not save";
        })()`
      );
      if (updated !== "ok") throw new Error(`the Story Bible change failed: ${updated}`);
      await typeLine("\nThe gulls settled on the rail.\n");
      await delay(1500);
      if (await banner()) throw new Error("the studio's own Story Bible change and save were announced as outside changes");

      // Another editor writes 0.3 s after the next local save, well inside the old 2 s grace period.
      await typeLine("The light turned twice.\n");
      await delay(300);
      const raw = await readFile(path, "utf8");
      await writeFile(path, `${raw}\n\nAn external editor added this line.\n`, "utf8");

      await waitUntil(banner, "the external-change banner");
      const refreshed = await evaluate<boolean>(
        win,
        `(() => {
          const banner = document.querySelector('[data-testid="external-change"]');
          const button = [...(banner?.querySelectorAll("button") ?? [])].find((item) => item.textContent?.trim() === "Refresh");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!refreshed) throw new Error("the external-change banner had no Refresh button");
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="manuscript-text"]')?.value ?? "").includes("external editor")`)
          ),
        "the refreshed manuscript"
      );
      return "own writes quiet for 1.5 s; banner 0.3 s after a save, refresh and the external line";
    });

    // The drag smoke owns a subsequent local gesture, not the renderer's pending
    // acknowledgement of the keyboard move's final save. Read the actual visible rail.
    const visibleChapterRail = `(() => {
      const rails = [...document.querySelectorAll('[data-testid="chapter-rail"]')].filter((rail) => {
        const box = rail.getBoundingClientRect(), style = getComputedStyle(rail);
        return rail.isConnected && !rail.closest('[hidden],[inert],[aria-hidden="true"]') &&
          box.width > 0 && box.height > 0 && style.display !== "none" && style.visibility === "visible";
      });
      return rails.length === 1 ? rails[0] : null;
    })()`;
    let priorDragSave: { chapterId: string; wordCount: number } | null = null;
    await check("a chapter can move with the keyboard", async () => {
      const before = await evaluate<string[]>(
        win,
        `[...document.querySelectorAll('[data-testid="chapter-row"]')].map((row) => row.getAttribute('data-chapter-id') ?? '')`
      );
      if (before.length < 2) throw new Error(`only ${before.length} chapter row(s)`);
      const dispatched = await evaluate<boolean>(
        win,
        `(() => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", metaKey: true, altKey: true, bubbles: true }));
          return true;
        })()`
      );
      if (!dispatched) throw new Error("the keyboard shortcut could not be dispatched");
      await waitUntil(async () => {
        const after = await evaluate<string[]>(
          win,
          `[...document.querySelectorAll('[data-testid="chapter-row"]')].map((row) => row.getAttribute('data-chapter-id') ?? '')`
        );
        return after[0] === before[1] && after[1] === before[0];
      }, "the chapter order to change");

      const library = studio.requireLibrary();
      const book = (await library.listBooks())[0];
      if (!book) throw new Error("the smoke book disappeared");
      const detail = await library.readBook(book.id);
      if (detail.chapters[0]?.id !== before[1]) throw new Error("the file order did not follow the shortcut");

      // The move rewrote the open chapter's file; the next words still save normally (QA D5).
      const copies = (await library.listConflicts(book.id)).length;
      const sentence = `The keeper read on after the move at ${Date.now()}.`;
      const openId = await evaluate<string>(
        win,
        `(() => {
          const el = document.querySelector('[data-testid="manuscript-text"]');
          const row = document.querySelector('[data-testid="chapter-row"][aria-current="page"]');
          if (!el || !row) return "";
          el.value = el.value + "\\n" + ${JSON.stringify(sentence)};
          el.dispatchEvent(new Event("input", { bubbles: true }));
          return row.getAttribute("data-chapter-id") ?? "";
        })()`
      );
      if (openId !== before[0]) throw new Error("the moved chapter is not the open one");
      await waitUntil(
        async () => (await library.readChapter(book.id, openId)).content.includes(sentence),
        "the words typed after the move to save"
      );
      if ((await library.listConflicts(book.id)).length !== copies) throw new Error("the save after the move left a conflict copy");
      const priorChapter = detail.chapters.find((chapter) => chapter.id === openId);
      const savedAfterMove = await library.readChapter(book.id, openId);
      if (!priorChapter || savedAfterMove.id !== openId || !savedAfterMove.content.includes(sentence) ||
          savedAfterMove.wordCount <= priorChapter.wordCount) {
        throw new Error("the keyboard move's final save has no forward chapter word-count receipt");
      }
      priorDragSave = { chapterId: openId, wordCount: savedAfterMove.wordCount };
      return "⌘⌥↓ moved The Light below The Door, and the next words saved with no conflict copy";
    });

    await check("a chapter can be dragged to a new position", async () => {
      const prior = priorDragSave;
      if (!prior) throw new Error("the previous keyboard save receipt was unavailable");
      const expectedCount = `${new Intl.NumberFormat("en-US").format(prior.wordCount)} ${prior.wordCount === 1 ? "word" : "words"}`;
      // Disk visibility alone is earlier than the ordinary renderer onSaved commit.
      // Require both current Saved status and the changed exact rail count before
      // starting the sole gesture. This is a prior-action acknowledgement, not a retry.
      await waitUntil(() => evaluate<boolean>(win, `(() => {
        const rail = ${visibleChapterRail};
        const status = document.querySelectorAll('[data-testid="save-status"]');
        if (!rail || status.length !== 1 || status[0].textContent?.trim() !== "Saved") return false;
        const selected = rail.querySelectorAll('[data-testid="chapter-row"][aria-current="page"]');
        if (selected.length !== 1 || selected[0].getAttribute("data-chapter-id") !== ${JSON.stringify(prior.chapterId)}) return false;
        const title = selected[0].querySelector('[data-testid="chapter-title"]');
        const count = title?.nextElementSibling;
        return count instanceof HTMLSpanElement && count.parentElement === title.parentElement &&
          count.textContent?.trim() === ${JSON.stringify(expectedCount)};
      })()`), "the keyboard save's current renderer acknowledgement");
      const before = await evaluate<string[]>(
        win,
        `[...((${visibleChapterRail})?.querySelectorAll('[data-testid="chapter-row"]') ?? [])].map((row) => row.getAttribute('data-chapter-id') ?? '')`
      );
      if (before.length < 2) throw new Error(`only ${before.length} chapter row(s)`);
      const admission = await evaluate<string>(
        win,
        `(async () => {
          const rail = ${visibleChapterRail};
          if (!rail) return "rail-unavailable";
          const items = rail.querySelectorAll('[data-testid="chapter-item"]');
          const source = items[1];
          const target = items[0];
          if (!(source instanceof HTMLLIElement) || !(target instanceof HTMLLIElement) ||
              !source.isConnected || !target.isConnected || source.parentElement !== target.parentElement) return "source-target";
          const row = source.querySelector('[data-testid="chapter-row"]');
          const targetRow = target.querySelector('[data-testid="chapter-row"]');
          if (!(row instanceof HTMLButtonElement) || row.parentElement !== source || !source.draggable ||
              !(targetRow instanceof HTMLButtonElement) || targetRow.parentElement !== target) return "source-row";
          const expected = ${JSON.stringify(before)};
          const ids = [...rail.querySelectorAll('[data-testid="chapter-row"]')].map((r) => r.getAttribute("data-chapter-id") ?? "");
          if (JSON.stringify(ids) !== JSON.stringify(expected) || row.getAttribute("data-chapter-id") !== expected[1] ||
              targetRow.getAttribute("data-chapter-id") !== expected[0]) return "owner-order";
          const data = new DataTransfer();
          // Synthetic Chromium smoke drives the same local pointer-origin event
          // sequence; it does not bypass admission or claim a physical drag.
          row.dispatchEvent(new PointerEvent("pointerdown", {
            pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true
          }));
          const started = source.dispatchEvent(new DragEvent("dragstart", { dataTransfer: data, bubbles: true, cancelable: true }));
          const type = "application/x-open-book-chapter-rail";
          if (!started) return "dragstart-refused";
          if (!data.types.includes(type) || !data.getData(type)) return "local-token-unavailable";
          await new Promise((resolve) => setTimeout(resolve, 30));
          const over = target.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }));
          if (over) return "dragover-refused";
          const drop = target.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
          source.dispatchEvent(new DragEvent("dragend", { dataTransfer: data, bubbles: true }));
          return drop ? "drop-refused" : "admitted";
        })()`
      );
      if (admission !== "admitted") {
        const reason = ["rail-unavailable", "source-target", "source-row", "owner-order", "dragstart-refused",
          "local-token-unavailable", "dragover-refused", "drop-refused"].includes(admission) ? admission : "unknown";
        throw new Error(`the synthetic local chapter drag was not admitted (${reason})`);
      }
      await waitUntil(async () => {
        const after = await evaluate<string[]>(
          win,
          `[...((${visibleChapterRail})?.querySelectorAll('[data-testid="chapter-row"]') ?? [])].map((row) => row.getAttribute('data-chapter-id') ?? '')`
        );
        return after[0] === before[1] && after[1] === before[0];
      }, "the dragged chapter order");

      const book = (await studio.requireLibrary().listBooks())[0];
      if (!book) throw new Error("the smoke book disappeared");
      const detail = await studio.requireLibrary().readBook(book.id);
      if (detail.chapters[0]?.id !== before[1]) throw new Error("the file order did not follow the drag");
      return "the second chapter was dragged to the top";
    });

    await check("the format dialog shows an approximate preview", async () => {
      const clicked = await evaluate<boolean>(
        win,
        `(() => { const button = document.querySelector('[data-testid="format-book"]'); if (!button) return false; button.click(); return true; })()`
      );
      if (!clicked) throw new Error("the format control was not on screen");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`!!document.querySelector('[data-testid="format-preview"]')`)),
        "the format preview"
      );
      const disclosure = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="format-disclosure"]')?.innerText ?? ""`
      );
      if (!disclosure.includes("Approximate preview")) {
        throw new Error(`disclosure read: ${JSON.stringify(disclosure)}`);
      }
      return "preview with disclosure";
    });

    /**
     * Chooses a target in the open Format dialog, exports it and returns the file the note names,
     * once that file is on disk. The hook sends the file to STUDIO_EXPORT_PATH instead of a save
     * dialog. `label` is the target's name in the dialog, which differs from the radio value for
     * Word ("Word document").
     */
    const exportFromFormat = async (
      target: "DOCX" | "PDF" | "EPUB" | "Markdown",
      extension: string,
      label: string = target
    ): Promise<string> => {
      const folder = process.env.STUDIO_EXPORT_PATH;
      if (!folder) throw new Error("STUDIO_EXPORT_PATH is not set");
      const chosen = await evaluate<boolean>(
        win,
        `(() => { const radio = document.querySelector('input[name="format-target"][value="${target}"]'); if (!radio) return false; radio.click(); return true; })()`
      );
      if (!chosen) throw new Error(`the ${target} target was not on screen`);
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`document.querySelector('[data-testid="format-export"]').innerText.trim() === ${JSON.stringify(`Export ${label}`)}`)
          ),
        `the Export ${label} action`
      );
      await evaluate(win, `document.querySelector('[data-testid="format-export"]').click()`);
      // Rendering a PDF in its own hidden window takes longer than a click. The note may still
      // name an earlier export, so the file it names must be on disk as well.
      let saved = "";
      let refusal = "";
      await waitUntil(
        async () => {
          const shown = await evaluate<{ note: string; error: string }>(
            win,
            `({ note: document.querySelector('[data-testid="format-export-note"]')?.innerText.trim() ?? "", error: document.querySelector('[data-testid="format-export-error"]')?.innerText ?? "" })`
          );
          refusal = shown.error;
          if (refusal) return true;
          const name = /^Saved (.+)$/.exec(shown.note)?.[1] ?? "";
          if (!name.endsWith(`.${extension}`) || !(await readdir(folder)).includes(name)) return false;
          saved = join(folder, name);
          return true;
        },
        `the ${label} export note`,
        90_000
      );
      if (refusal) throw new Error(`the dialog said: ${JSON.stringify(refusal)}`);
      return saved;
    };

    await check("the format dialog exports a PDF, and again in the same session", async () => {
      const first = await exportFromFormat("PDF", "pdf");
      const bytes = await readFile(first);
      if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("the file is not a PDF");
      if (!bytes.subarray(-1024).toString("latin1").includes("%%EOF")) throw new Error("the PDF has no end marker");
      // The fixture's chapter illustration reaches the printed page, not only the HTML.
      if (!bytes.toString("latin1").includes("/Subtype /Image")) throw new Error("the illustration is not in the PDF");
      // Every export prints in a new hidden window. The first file moves aside, so the second
      // export asks no replace question, which a hidden run cannot answer.
      await rename(first, first.replace(/\.pdf$/, "-first.pdf"));
      const second = await exportFromFormat("PDF", "pdf");
      const again = await readFile(second);
      if (again.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("the second export is not a PDF");
      return `${second.split("/").pop()} twice · ${bytes.length} and ${again.length} bytes, with the illustration`;
    });

    await check("the format dialog exports an EPUB", async () => {
      try {
        const file = await exportFromFormat("EPUB", "epub");
        const bytes = await readFile(file);
        // The first local header must be the stored `mimetype` entry with no extra field.
        if (bytes.readUInt32LE(0) !== 0x04034b50) throw new Error("the file is not a zip");
        const first = bytes.subarray(30, 30 + bytes.readUInt16LE(26)).toString("latin1");
        if (first !== "mimetype") throw new Error(`the first entry is ${JSON.stringify(first)}`);
        if (bytes.readUInt16LE(8) !== 0 || bytes.readUInt16LE(28) !== 0) {
          throw new Error("the mimetype entry is compressed or carries an extra field");
        }
        const mimetype = bytes.subarray(38, 38 + bytes.readUInt32LE(18)).toString("latin1");
        if (mimetype !== "application/epub+zip") throw new Error(`mimetype read: ${JSON.stringify(mimetype)}`);
        const { inflateRawSync } = await import("node:zlib");
        const entries = unzip(bytes, inflateRawSync);
        const pages = [...entries.keys()].filter((name) => /^EPUB\/chapter-\d+\.xhtml$/.test(name));
        const xhtml = pages.map((name) => entries.get(name)?.toString("utf8") ?? "").join("\n");
        // The chapters' saved text, as the library reads it now, must be in the e-book.
        const book = (await studio.requireLibrary().listBooks())[0];
        if (!book) throw new Error("the smoke book disappeared");
        const detail = await studio.requireLibrary().readBook(book.id);
        const asXml = (text: string): string =>
          text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
        for (const chapter of detail.chapters) {
          const line = chapter.content.split("\n").find((value) => value.trim())?.trimEnd();
          if (line && !xhtml.includes(asXml(line))) throw new Error(`“${chapter.title}” is not in the e-book`);
        }
        const images = [...entries.keys()].filter((name) => name.startsWith("EPUB/images/"));
        return `${file.split("/").pop()} · ${pages.length} chapter files, ${images.length} image${images.length === 1 ? "" : "s"}`;
      } finally {
        await evaluate<boolean>(
          win,
          `(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return true; })()`
        );
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`!document.querySelector('[data-testid="format-preview"]')`)),
          "the format dialog to close"
        );
      }
    });

    await check("the format dialog exports a Markdown folder", async () => {
      const folder = process.env.STUDIO_EXPORT_PATH;
      if (!folder) throw new Error("STUDIO_EXPORT_PATH is not set");
      const book = (await studio.requireLibrary().listBooks())[0];
      if (!book) throw new Error("the smoke book disappeared");
      const sourcePaths = [
        join(studio.requireLibrary().root, "books", book.id, "book.json"),
        ...(await studio.requireLibrary().readBook(book.id)).chapters.map((chapter) =>
          join(studio.requireLibrary().root, "books", book.id, "chapters", chapter.path)
        )
      ];
      const sourceBefore = await Promise.all(sourcePaths.map((path) => readFile(path)));
      await evaluate(win, `document.querySelector('[data-testid="format-book"]').click()`);
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`!!document.querySelector('[data-testid="format-preview"]')`)),
        "the format preview"
      );
      try {
        const chosen = await evaluate<boolean>(
          win,
          `(() => { const radio = document.querySelector('input[name="format-target"][value="Markdown folder"]'); if (!radio) return false; radio.click(); return true; })()`
        );
        if (!chosen) throw new Error("the Markdown folder target was not on screen");
        await evaluate(win, `document.querySelector('[data-testid="format-export"]').click()`);
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`!!document.querySelector('[data-testid="markdown-folder-consent"]')`)),
          "the Markdown folder consent",
          30_000
        );
        const disclosure = await evaluate<string>(
          win,
          `document.querySelector('[data-testid="markdown-folder-disclosure"]')?.innerText ?? ""`
        );
        if (!disclosure.includes("not a simultaneous snapshot") || !disclosure.includes("returned to identical bytes")) {
          throw new Error(`disclosure read: ${JSON.stringify(disclosure)}`);
        }
        await evaluate(win, `document.querySelector('[data-testid="markdown-folder-continue"]').click()`);
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`!!document.querySelector('[data-testid="markdown-folder-result"]')`)),
          "the Markdown folder result",
          30_000
        );
        const destination = join(folder, "smoke-test-book-markdown");
        const names = await readdir(destination);
        if (!names.includes("README.md")) throw new Error(`folder holds: ${names.join(", ")}`);
        const readme = await readFile(join(destination, "README.md"), "utf8");
        if (!readme.includes("Reading order")) throw new Error("the README has no reading order");
        const chapters = names.filter((name) => name.endsWith("-chapter.md"));
        if (chapters.length === 0) throw new Error("the folder has no chapter file");
        const listed = await evaluate<string>(
          win,
          `document.querySelector('[data-testid="markdown-folder-destination"]')?.innerText ?? ""`
        );
        if (!listed.endsWith("smoke-test-book-markdown")) throw new Error(`destination read: ${JSON.stringify(listed)}`);
        const files = await evaluate<string>(
          win,
          `document.querySelector('[data-testid="markdown-folder-files"]')?.innerText ?? ""`
        );
        if (!files.includes("README.md")) throw new Error("the written files are not listed");
        const sourceAfter = await Promise.all(sourcePaths.map((path) => readFile(path)));
        if (sourceAfter.some((bytes, index) => !bytes.equals(sourceBefore[index] ?? Buffer.alloc(0)))) {
          throw new Error("a source file changed during the folder export");
        }
        return `${names.length} files · ${chapters.length} chapter file${chapters.length === 1 ? "" : "s"}, source unchanged`;
      } finally {
        // Later checks snapshot the exports folder file by file, so the exported folder goes away here.
        await rm(join(folder, "smoke-test-book-markdown"), { recursive: true, force: true });
        await evaluate<boolean>(
          win,
          `(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return true; })()`
        );
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`!document.querySelector('[data-testid="format-preview"]')`)),
          "the format dialog to close"
        );
      }
    });

    await check("the PDF window answers every request itself", async () => {
      // A page with no content policy asks a loopback server for a picture and a stylesheet. The
      // export session answers both itself, so the server must see nothing.
      let requests = 0;
      const server = createServer((_request, response) => {
        requests += 1;
        response.end("x");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        const pdf = await renderPdfInHiddenWindow(
          `<!DOCTYPE html><html><body><p>probe</p><img src="http://127.0.0.1:${port}/probe.png"><link rel="stylesheet" href="http://127.0.0.1:${port}/probe.css"></body></html>`
        );
        if (Buffer.from(pdf.subarray(0, 5)).toString("latin1") !== "%PDF-") throw new Error("the probe page did not print");
        if (requests > 0) throw new Error(`the loopback server saw ${requests} request${requests === 1 ? "" : "s"}`);
        return "a page with no content policy reached nothing";
      } finally {
        server.close();
      }
    });

    await check("the manuscript exports to Word with its illustration", async () => {
      const bookId = await evaluate<string | null>(
        win,
        `(() => { const el = document.querySelector('[data-testid="book-card"]'); return el ? null : null; })()`
      );
      void bookId;
      // The export button lives in the workspace header, and the hook sends the file to a folder
      // the check can read rather than to a save dialog.
      const clicked = await evaluate<boolean>(
        win,
        `(() => { const button = document.querySelector('[data-testid="export-docx"]'); if (!button) return false; button.click(); return true; })()`
      );
      if (!clicked) throw new Error("the export control was not on screen");
      const folder = process.env.STUDIO_EXPORT_PATH;
      if (!folder) throw new Error("STUDIO_EXPORT_PATH is not set");
      let file = "";
      await waitUntil(async () => {
        const { readdir } = await import("node:fs/promises");
        const names = await readdir(folder).catch(() => [] as string[]);
        const found = names.find((name) => name.endsWith(".docx"));
        if (!found) return false;
        file = join(folder, found);
        return true;
      }, "the exported file");

      // A DOCX is a zip. The text is in document.xml and the picture is under word/media.
      const bytes = await readFile(file);
      if (bytes.subarray(0, 2).toString("latin1") !== "PK") throw new Error("the file is not a zip");
      const { inflateRawSync } = await import("node:zlib");
      const entries = unzip(bytes, inflateRawSync);
      const document = entries.get("word/document.xml")?.toString("utf8") ?? "";
      if (!/<w:t[^>]*>/.test(document)) throw new Error("the document has no text runs");
      const media = [...entries.keys()].filter((name) => name.startsWith("word/media/"));
      if (media.length === 0) throw new Error("the illustration is not in the file");
      const words = (document.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) ?? []).length;
      return `${media.length} image${media.length === 1 ? "" : "s"}, ${words} text runs`;
    });

    await check("the manuscript exports to Markdown", async () => {
      // The Word export above may still be finishing, and both controls stay disabled until it does.
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`!document.querySelector('[data-testid="export-markdown"]').disabled`)),
        "the Markdown export control"
      );
      const clicked = await evaluate<boolean>(
        win,
        `(() => { const button = document.querySelector('[data-testid="export-markdown"]'); if (!button) return false; button.click(); return true; })()`
      );
      if (!clicked) throw new Error("the Markdown export control was not on screen");
      const folder = process.env.STUDIO_EXPORT_PATH;
      if (!folder) throw new Error("STUDIO_EXPORT_PATH is not set");
      let file = "";
      await waitUntil(async () => {
        const found = (await readdir(folder).catch(() => [] as string[])).find((name) => name.endsWith(".md"));
        if (!found) return false;
        file = join(folder, found);
        return true;
      }, "the exported Markdown file");
      const text = await readFile(file, "utf8");
      const chapters = (text.match(/^## /gm) ?? []).length;
      if (chapters === 0) throw new Error("the Markdown file has no chapter headings");
      await waitUntil(
        () => evaluate<boolean>(win, `Boolean(document.querySelector('[aria-label="Export warnings"]')?.textContent?.includes("text only"))`),
        "the published Markdown receipt to disclose its omitted illustration"
      );
      return `${chapters} chapter heading${chapters === 1 ? "" : "s"}, ${text.length} characters, visible illustration warning`;
    });

    await check("a damaged chapter file is reported, the rest stays readable, and a manuscript export is refused", async () => {
      const library = studio.requireLibrary();
      const profile = process.env.STUDIO_USER_DATA;
      if (!profile || library.root !== resolve(dirname(profile), "library")) {
        throw new Error("the damaged-file check only runs in the disposable smoke library");
      }
      const folder = process.env.STUDIO_EXPORT_PATH;
      if (!folder) throw new Error("STUDIO_EXPORT_PATH is not set");
      const book = (await library.listBooks())[0];
      if (book?.id !== "book_smoke0001") throw new Error("the synthetic smoke book disappeared");
      const before = await library.readBook(book.id);
      if (before.chapters.length === 0) throw new Error("the smoke book has no readable chapter");
      if (before.chapterReadIssues.length > 0) throw new Error("the smoke book already had an unreadable chapter file");
      const sourcePaths = [
        join(library.root, "books", book.id, "book.json"),
        ...before.chapters.map((chapter) => join(library.root, "books", book.id, "chapters", chapter.path))
      ];
      const sourceBytes = await Promise.all(sourcePaths.map((source) => readFile(source)));
      // Everything the earlier exports left, byte for byte, so a refused export can be seen to leave it alone.
      const snapshotExports = async (): Promise<Map<string, Buffer>> => {
        const names = (await readdir(folder)).sort();
        return new Map(await Promise.all(names.map(async (name) => [name, await readFile(join(folder, name))] as const)));
      };
      const exportsBefore = await snapshotExports();
      if (![...exportsBefore.keys()].some((name) => name.endsWith(".docx"))) {
        throw new Error("the earlier complete Word export is missing");
      }

      const name = "0000-damaged-smoke.md";
      const path = join(library.root, "books", book.id, "chapters", name);
      const damagedBytes = "---\nid: [broken\n---\nSynthetic damaged text.\n";
      const bannerUp = (): Promise<boolean> =>
        evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="external-change"]')`));
      const refresh = async (): Promise<void> => {
        await waitUntil(bannerUp, "the external-change banner");
        const clicked = await evaluate<boolean>(
          win,
          `(() => {
            const banner = document.querySelector('[data-testid="external-change"]');
            const button = [...(banner?.querySelectorAll("button") ?? [])].find((item) => item.textContent?.trim() === "Refresh");
            if (!button) return false;
            button.click();
            return true;
          })()`
        );
        if (!clicked) throw new Error("the external-change banner had no Refresh button");
      };
      const notice = `document.querySelector('[data-testid="chapter-read-issues"]')`;

      // Act like another editor, but only inside the smoke runner's temporary library, and after the
      // grace period for the studio's own writes.
      await delay(2200);
      await writeFile(path, damagedBytes, { flag: "wx" });
      let outcome = "";
      try {
        await refresh();
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`(${notice}?.textContent ?? "").includes(${JSON.stringify(name)})`)),
          "the notice naming the damaged chapter file"
        );
        const detail = await library.readBook(book.id);
        if (!detail.chapterReadIssues.some((issue) => issue.fileName === name)) {
          throw new Error("the book response did not identify the damaged file");
        }
        if (detail.chapters.length !== before.chapters.length) throw new Error("a readable chapter disappeared");

        // Both manuscript exports that have a control on the workspace go through the real bridge and
        // are refused before anything is asked or written.
        for (const method of ["exportDocx", "exportMarkdown"] as const) {
          const refused = await evaluate<{ ok: boolean; code?: string; message?: string }>(
            win,
            `(async () => {
              const result = await window.studio.books.${method}(${JSON.stringify(book.id)});
              return result.ok ? { ok: true } : { ok: false, code: result.error.code, message: result.error.message };
            })()`
          );
          if (refused.ok || refused.code !== "format" || !refused.message?.includes("not exported")) {
            throw new Error(`${method} did not give the fixed refusal`);
          }
        }
        const exportsAfter = await snapshotExports();
        if (JSON.stringify([...exportsAfter.keys()]) !== JSON.stringify([...exportsBefore.keys()])) {
          throw new Error("a refused export created or removed a file");
        }
        for (const [file, bytes] of exportsBefore) {
          if (!bytes.equals(exportsAfter.get(file) ?? Buffer.alloc(0))) throw new Error(`a refused export changed ${file}`);
        }

        if ((await readFile(path, "utf8")) !== damagedBytes) throw new Error("the damaged source file changed");
        const afterBytes = await Promise.all(sourcePaths.map((source) => readFile(source)));
        if (afterBytes.some((bytes, index) => !bytes.equals(sourceBytes[index] ?? Buffer.alloc(0)))) {
          throw new Error("another source file changed while reading the book");
        }
        outcome = "the notice names the file; readable chapters, source bytes and earlier exports are untouched; both exports are refused";
      } finally {
        await rm(path, { force: true });
      }

      // Take the file's removal in too, so the next checks start from the screen they expect.
      await refresh();
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`!${notice}`)),
        "the notice to go once the damaged file was removed"
      );
      return outcome;
    });

    await check("front and back matter saves from the Format dialog and reaches the e-book in order", async () => {
      const folder = process.env.STUDIO_EXPORT_PATH;
      if (!folder) throw new Error("STUDIO_EXPORT_PATH is not set");
      // The earlier EPUB moves aside, so this export asks no replace question.
      for (const name of await readdir(folder)) {
        if (name.endsWith(".epub")) await rename(join(folder, name), join(folder, name.replace(/\.epub$/, "-before-matter.epub")));
      }
      const book = (await studio.requireLibrary().listBooks())[0];
      if (!book) throw new Error("the smoke book disappeared");
      const open = async (): Promise<void> => {
        await evaluate(win, `document.querySelector('[data-testid="format-book"]').click()`);
        await waitUntil(() => evaluate<boolean>(win, inPage(`!!document.querySelector('[data-testid="format-matter"]')`)), "the matter section");
      };
      const close = async (): Promise<void> => {
        await evaluate(win, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
        await waitUntil(() => evaluate<boolean>(win, inPage(`!document.querySelector('[data-testid="format-preview"]')`)), "the format dialog to close");
      };
      // Typed as React reads a field.
      const typeAuthor = (name: string): Promise<boolean> =>
        evaluate<boolean>(
          win,
          `(() => {
            const author = [...document.querySelectorAll("label")].find((label) => label.firstChild?.textContent === "Author")?.querySelector("input");
            if (!author) return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(author, ${JSON.stringify(name)});
            author.dispatchEvent(new Event("input", { bubbles: true }));
            return true;
          })()`
        );
      await open();
      try {
        // A copyright page, the first kind offered, then an author, typed as React reads a field.
        const added = await evaluate<boolean>(
          win,
          `(() => { const add = [...document.querySelectorAll("button")].find((button) => button.textContent === "Add section"); add?.click(); return !!add; })()`
        );
        if (!added) throw new Error("the Add section action was not on screen");
        await waitUntil(() => evaluate<boolean>(win, inPage(`!!document.querySelector('[aria-label="Move Copyright down"]')`)), "the new copyright page");
        if (!(await typeAuthor("Smoke Author"))) throw new Error("the author field was not on screen");
      } finally {
        // Closing saves what is waiting, through the preload, the checked channel and the library.
        await close();
      }
      await waitUntil(async () => {
        const matter = (await studio.requireLibrary().readBook(book.id)).book.matter as { author?: string; sections?: unknown[] } | undefined;
        return matter?.author === "Smoke Author" && matter.sections?.length === 1;
      }, "the matter on disk");

      // A second change, saved by the export itself. Its base is the matter the first save sent back
      // across the bridge, and the main process checks it against the file: a mismatch would keep a
      // conflict copy and refuse the export.
      await open();
      try {
        if (!(await typeAuthor("Smoke Author Two"))) throw new Error("the author field was not on screen");
        const file = await exportFromFormat("EPUB", "epub");
        const saved = (await studio.requireLibrary().readBook(book.id)).book.matter as { version?: number; author?: string } | undefined;
        if (saved?.version !== 2 || saved.author !== "Smoke Author Two") throw new Error(`matter on disk: ${JSON.stringify(saved)}`);
        const kept = (await readdir(join(studio.requireLibrary().root, "books", book.id, "conflicts")).catch(() => [] as string[])).filter(
          (name) => name.startsWith("front-and-back-matter.conflict")
        );
        if (kept.length > 0) throw new Error(`a conflict copy was kept: ${kept.join(", ")}`);
        const { inflateRawSync } = await import("node:zlib");
        const entries = unzip(await readFile(file), inflateRawSync);
        const opf = entries.get("EPUB/package.opf")?.toString("utf8") ?? "";
        const spine = [...opf.matchAll(/<itemref idref="([^"]+)"\/>/g)].map((match) => match[1]);
        // The contents page joins the reading order after the front matter when the book asks for one.
        if (spine[0] !== "title-page" || spine[1] !== "front-01" || !(spine[2] === "nav" || spine[2]?.startsWith("chapter-"))) {
          throw new Error(`spine read: ${spine.join(", ")}`);
        }
        if (!(entries.get("EPUB/title.xhtml")?.toString("utf8") ?? "").includes("Smoke Author Two")) throw new Error("the title page has no author");
        const copyright = entries.get("EPUB/front-01.xhtml")?.toString("utf8") ?? "";
        if (!copyright.includes('epub:type="copyright-page"') || !copyright.includes("All rights reserved.")) {
          throw new Error("the copyright page is not its own document");
        }
        if (!opf.includes("<dc:creator>Smoke Author Two</dc:creator>")) throw new Error("the e-book names no author");
        return `two checked saves (version 2, no conflict copy) · ${file.split("/").pop()} · ${spine.join(" → ")}`;
      } finally {
        await close();
      }
    });

    await check("front and back matter keyboard reorder reaches all four formats in order", async () => {
      const folder = process.env.STUDIO_EXPORT_PATH;
      if (!folder) throw new Error("STUDIO_EXPORT_PATH is not set");
      const book = (await studio.requireLibrary().listBooks())[0];
      if (!book) throw new Error("the smoke book disappeared");
      // A hidden run cannot answer the native replace question, so earlier exports move aside.
      for (const name of await readdir(folder)) {
        if (/\.(docx|pdf|epub|md)$/.test(name)) await rename(join(folder, name), join(folder, `before-four-format-${name}`));
      }
      const open = async (): Promise<void> => {
        await evaluate(win, `document.querySelector('[data-testid="format-book"]').click()`);
        await waitUntil(() => evaluate<boolean>(win, inPage(`!!document.querySelector('[data-testid="format-matter"]')`)), "the matter section");
      };
      const close = async (): Promise<void> => {
        await evaluate(win, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
        await waitUntil(() => evaluate<boolean>(win, inPage(`!document.querySelector('[data-testid="format-preview"]')`)), "the format dialog to close");
      };
      /**
       * Reads the first position of each marker in order, or throws naming the text that was out of
       * place. The preview, Word, EPUB and PDF calls pass body sentences, which a Contents list
       * (titles and section names, never body text) cannot satisfy. The Markdown call also passes
       * headings: that export has no Contents list, so its headings and text are the reading order.
       */
      const ordered = (text: string, markers: string[], where: string): void => {
        const positions = markers.map((marker) => text.indexOf(marker));
        if (!positions.every((position) => position >= 0)) {
          throw new Error(`${where} is missing ${JSON.stringify(markers.filter((_, index) => (positions[index] ?? -1) < 0))}`);
        }
        if (!positions.every((position, index) => index === 0 || position > (positions[index - 1] ?? -1))) {
          throw new Error(`${where} order: ${JSON.stringify(positions)}`);
        }
      };
      const body = ["The door opened onto a colder corridor.", "All rights reserved.", "Thanks to the keepers."];
      const result: string[] = [];
      await open();
      try {
        // The New section select offers every kind; acknowledgements is back matter.
        const picked = await evaluate<boolean>(
          win,
          `(() => {
            const select = document.querySelector('[data-testid="format-matter"] select');
            if (!select) return false;
            const option = [...select.options].find((item) => item.textContent === "Acknowledgements");
            if (!option) return false;
            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, option.value);
            select.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          })()`
        );
        if (!picked) throw new Error("the acknowledgements kind was not offered");
        await delay(150);
        const added = await evaluate<boolean>(
          win,
          `(() => { const add = [...document.querySelectorAll("button")].find((button) => button.textContent === "Add section"); add?.click(); return !!add; })()`
        );
        if (!added) throw new Error("the Add section action was not on screen");
        await waitUntil(
          () =>
            evaluate<boolean>(
              win,
              inPage(
                `[...document.querySelectorAll('section[aria-label="Back matter"] li')].some((item) => (item.textContent ?? "").includes("Acknowledgements"))`
              )
            ),
          "the acknowledgements section in the back matter"
        );
        const typed = await evaluate<boolean>(
          win,
          `(() => {
            const item = [...document.querySelectorAll('section[aria-label="Back matter"] li')].find((entry) => (entry.textContent ?? "").includes("Acknowledgements"));
            const textarea = item?.querySelector("textarea");
            if (!textarea) return false;
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(textarea, "Thanks to the keepers.");
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
            return true;
          })()`
        );
        if (!typed) throw new Error("the acknowledgements text was not on screen");
        // The keyboard control moves the copyright section across into the back matter, after the chapters.
        const moved = await evaluate<boolean>(
          win,
          `(() => { const down = document.querySelector('[aria-label="Move Copyright down"]'); down?.click(); return !!down; })()`
        );
        if (!moved) throw new Error("the Copyright move-down control was not on screen");
        await waitUntil(
          () =>
            evaluate<boolean>(
              win,
              inPage(
                `!document.querySelector('section[aria-label="Front matter"]') && [...document.querySelectorAll('section[aria-label="Back matter"] li')].some((item) => (item.textContent ?? "").includes("Copyright"))`
              )
            ),
          "the copyright page to move into the back matter"
        );
        ordered(
          await evaluate<string>(win, `document.querySelector('[data-testid="format-preview"]')?.textContent ?? ""`),
          body,
          "the preview"
        );
        result.push("preview");

        // Word: the document body text, in the saved order.
        const word = await exportFromFormat("DOCX", "docx", "Word document");
        const { inflateRawSync } = await import("node:zlib");
        const wordEntries = unzip(await readFile(word), inflateRawSync);
        ordered(wordEntries.get("word/document.xml")?.toString("utf8") ?? "", body, "the Word document");
        result.push(word.split("/").pop() ?? "word");

        // EPUB: the last chapter precedes the two back sections, and each carries its own text.
        const epub = await exportFromFormat("EPUB", "epub");
        const epubEntries = unzip(await readFile(epub), inflateRawSync);
        const opf = epubEntries.get("EPUB/package.opf")?.toString("utf8") ?? "";
        const spine = [...opf.matchAll(/<itemref idref="([^"]+)"\/>/g)].map((match) => match[1] ?? "");
        const chapterOne = spine.indexOf("chapter-001");
        const lastChapter = spine.lastIndexOf("chapter-002");
        if (chapterOne < 0 || lastChapter < 0 || chapterOne >= lastChapter) {
          throw new Error(`chapter order: ${spine.join(", ")}`);
        }
        const back = spine.filter((idref) => idref.startsWith("back-"));
        if (back.length !== 2) throw new Error(`back matter count: ${spine.join(", ")}`);
        const backOne = spine.indexOf(back[0] ?? "");
        const backTwo = spine.indexOf(back[1] ?? "");
        if (backOne <= lastChapter || backTwo <= backOne) {
          throw new Error(`back matter is not after the chapters: ${spine.join(", ")}`);
        }
        ordered(
          [epubEntries.get(`EPUB/${back[0]}.xhtml`), epubEntries.get(`EPUB/${back[1]}.xhtml`)].map((bytes) => bytes?.toString("utf8") ?? "").join("\n"),
          ["All rights reserved.", "Thanks to the keepers."],
          "the e-book"
        );
        result.push(`spine ${spine.join(" → ")}`);

        // Markdown: the reading order is the file's headings and text.
        const markdown = await exportFromFormat("Markdown", "md");
        ordered(await readFile(markdown, "utf8"), ["## The Door", "## Copyright", "## Acknowledgements", "Thanks to the keepers."], "the Markdown file");
        result.push(markdown.split("/").pop() ?? "markdown");

        // PDF: the printed page text, read with poppler's pdftotext. A host without the tool is a
        // skip, not a pass, and a tool that fails is a failure: either way this check cannot claim
        // the fourth format without reading the printed PDF.
        const pdf = await exportFromFormat("PDF", "pdf");
        const pdfBytes = await readFile(pdf);
        if (pdfBytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("the file is not a PDF");
        const { spawnSync } = await import("node:child_process");
        const read = spawnSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8", timeout: 30_000 });
        if (read.error) {
          const code = (read.error as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            throw new SmokeSkip(
              `pdftotext is not installed, so the printed PDF order was not read; the other legs passed (${result.join(" · ")})`
            );
          }
          if (code === "ETIMEDOUT") throw new Error("pdftotext timed out after 30s while reading the printed PDF");
          throw new Error(`pdftotext could not run (${code ?? read.error.message})`);
        }
        if (read.status !== 0) {
          const diagnostic = String(read.stderr ?? "").trim();
          throw new Error(`pdftotext exited ${read.status}${diagnostic ? `: ${diagnostic}` : ""}`);
        }
        ordered(read.stdout, body, "the printed PDF");
        result.push("printed PDF");
      } finally {
        await close();
      }
      return result.join(" · ");
    });

    await check("the whole library exports as an archive", async () => {
      const result = await evaluate<{ ok: boolean; path?: string; error?: string }>(
        win,
        `(async () => {
          try {
            const exported = await window.studio.library.exportArchive();
            if (!exported.ok) return { ok: false, error: exported.error.message };
            return { ok: true, path: exported.data.path, entries: exported.data.entryCount };
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        })()`
      );
      if (!result.ok || !result.path) throw new Error(result.error ?? "the export failed");
      const bytes = await readFile(result.path);
      if (bytes.subarray(0, 2).toString("latin1") !== "PK") throw new Error("the archive is not a zip");
      const { inflateRawSync } = await import("node:zlib");
      const entries = unzip(bytes, inflateRawSync);
      const book = [...entries.keys()].find((name) => name.endsWith("book.json"));
      if (!book) throw new Error("the archive has no book");
      const manifest = entries.get(book)?.toString("utf8") ?? "";
      if (!/"id"/.test(manifest)) throw new Error("the book in the archive has no id");
      return `${entries.size} entries, ${book.split("/").slice(-2).join("/")}`;
    });

    await check("the book's images export as JPEG files", async () => {
      // The action lives in the book's actions in the library, not in the workspace header.
      const back = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[aria-label="Back to library"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!back) throw new Error("the back button was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="book-actions"]')`)),
        "the library book actions"
      );
      try {
        await evaluate(win, `document.querySelector('[data-testid="book-actions"]').click()`);
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="export-images"]')`)),
          "the Export images action"
        );
        await evaluate(win, `document.querySelector('[data-testid="export-images"]').click()`);
        await waitUntil(
          () =>
            evaluate<boolean>(
              win,
              inPage(`(document.querySelector('[data-testid="export-images-note"]')?.innerText ?? "").startsWith("Saved ")`)
            ),
          "the export note"
        );
        const note = await evaluate<string>(
          win,
          `document.querySelector('[data-testid="export-images-note"]')?.innerText ?? ""`
        );
        if (!note.includes("smoke-test-book-images")) throw new Error(`note read: ${JSON.stringify(note)}`);

        // The hook sends the folder to STUDIO_EXPORT_PATH instead of a folder picker.
        const exports = process.env.STUDIO_EXPORT_PATH;
        if (!exports) throw new Error("STUDIO_EXPORT_PATH is not set");
        const book = (await studio.requireLibrary().listBooks())[0];
        if (!book) throw new Error("the smoke book disappeared");
        const detail = await studio.requireLibrary().readBook(book.id);
        // The drag check reorders the chapters, so the illustration's number comes from the current order.
        const order = [...detail.chapters].sort((a, b) => a.order - b.order);
        const position = order.findIndex((chapter) => chapter.id === "ch_smoke0001") + 1;
        if (position === 0) throw new Error("the illustrated chapter is missing");
        const expected = `${String(position).padStart(2, "0")}-the-light.jpg`;
        const folder = join(exports, "smoke-test-book-images");
        const names = await readdir(folder);
        if (!names.includes(expected)) throw new Error(`expected ${expected}, found ${JSON.stringify(names)}`);
        for (const name of names) {
          const bytes = await readFile(join(folder, name));
          if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Error(`${name} is not a JPEG`);
        }
        return `${names.join(", ")} · ${note}`;
      } finally {
        // Close the dialog so the next check starts from the library.
        await evaluate<boolean>(
          win,
          `(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return true; })()`
        );
        await waitUntil(
          () => evaluate<boolean>(win, inPage(`!document.querySelector('[data-testid="export-images"]')`)),
          "the book settings dialog to close"
        );
      }
    });

    await check("a book can be renamed and moved to the trash", async () => {
      const back = await evaluate<boolean>(
        win,
        `(() => {
          // The image export check above already returned to the library.
          if (document.querySelector('[data-testid="library-view"]')) return true;
          const button = document.querySelector('[aria-label="Back to library"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!back) throw new Error("the back button was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="book-actions"]')`)),
        "the library book actions"
      );

      const opened = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="book-actions"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!opened) throw new Error("the book actions button was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="book-title"]')`)),
        "the book settings dialog"
      );

      const renamed = await evaluate<boolean>(
        win,
        `(() => {
          const field = document.querySelector('[data-testid="book-title"]');
          if (!field) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setter.call(field, "Smoke Test Book Renamed");
          field.dispatchEvent(new Event("input", { bubbles: true }));
          const save = document.querySelector('[data-testid="save-book-settings"]');
          if (!save) return false;
          save.click();
          return true;
        })()`
      );
      if (!renamed) throw new Error("the rename field was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`(document.body.innerText || "").includes("Smoke Test Book Renamed")`)),
        "the renamed book card"
      );

      const reopened = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="book-actions"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!reopened) throw new Error("the book actions button was not found after renaming");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="delete-book"]')`)),
        "the delete action"
      );
      await evaluate(win, `document.querySelector('[data-testid="delete-book"]').click()`);
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="confirm-delete-book"]')`)),
        "the delete confirmation"
      );
      await evaluate(win, `document.querySelector('[data-testid="confirm-delete-book"]').click()`);
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelectorAll('[data-testid="book-card"]').length === 0`)),
        "the book to leave the library"
      );
      return "renamed, then moved to the trash";
    });

    // Hoisted above the legacy-import checks so the refusal leg reuses the same tree walk.
    const snapshotTree = async (root: string): Promise<Map<string, string>> => {
      const files = new Map<string, string>();
      const walk = async (dir: string, prefix: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) await walk(join(dir, entry.name), rel);
          else files.set(rel, createHash("sha256").update(await readFile(join(dir, entry.name))).digest("hex"));
        }
      };
      await walk(root, "");
      return files;
    };

    // The legacy-import journey through the real Import control (spec 003 FR-035/T005
    // prerequisite, D-213). The hidden run answers the native picker with
    // STUDIO_LEGACY_IMPORT_PATH: the oversized fixture first, then the small one after a
    // mid-run reassignment. Both legs end on the library view, where the next check starts.
    const legacySeamPath = (): string => process.env.STUDIO_LEGACY_IMPORT_PATH ?? "";
    // The oversized fixture is 256 MiB of sparse zeros; stream it so the hash never holds it.
    const hashFileStreaming = async (path: string): Promise<string> => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
      return hash.digest("hex");
    };
    const legacyFixtureDetail = async (path: string): Promise<string> => {
      const size = (await stat(path)).size;
      return `${basename(path)}, ${size} bytes, sha256 ${await hashFileStreaming(path)}`;
    };
    const clickImportBackup = async (): Promise<void> => {
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="import-backup"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the Import backup control was not found");
    };

    await checkLegacyImport("an oversized legacy backup is refused before any write", async () => {
      const forced = legacySeamPath();
      if (!forced) throw new Error("STUDIO_LEGACY_IMPORT_PATH is not set for the hidden run");
      const library = studio.library;
      if (!library) throw new Error("no library is open for the legacy import journey");
      const fixture = await legacyFixtureDetail(forced);
      if ((await stat(forced)).size !== LEGACY_EXPORT_MAX_BYTES + 1) {
        throw new Error(`the oversized fixture is not LEGACY_EXPORT_MAX_BYTES + 1 byte: ${fixture}`);
      }
      const before = await snapshotTree(library.root);
      const cardsBefore = await evaluate<number>(win, `document.querySelectorAll('[data-testid="book-card"]').length`);
      await clickImportBackup();
      const refusalAlert = `[...document.querySelectorAll('[role="alert"]')].find((entry) => (entry.innerText ?? "").includes("larger than the 256 MiB import limit"))`;
      await waitUntil(() => evaluate<boolean>(win, inPage(refusalAlert)), "the oversized refusal notice");
      const copy = await evaluate<string>(win, `${refusalAlert}?.innerText ?? ""`);
      if (!copy.includes("nothing was imported")) {
        throw new Error(`refusal read: ${JSON.stringify(copy.slice(0, 160))}`);
      }
      // Best-effort dismissal so the notice cannot linger over the next leg; it auto-dismisses anyway.
      await evaluate(win, `${refusalAlert}?.querySelector('[aria-label="Dismiss"]')?.click()`);
      const after = await snapshotTree(library.root);
      const added = [...after.keys()].filter((path) => !before.has(path));
      const removed = [...before.keys()].filter((path) => !after.has(path));
      const touched = [...after.keys()].filter((path) => before.has(path) && before.get(path) !== after.get(path));
      if (added.length > 0) throw new Error(`unexpected new files: ${added.slice(0, 3).join(", ")}`);
      if (removed.length > 0) throw new Error(`files disappeared: ${removed.slice(0, 3).join(", ")}`);
      if (touched.length > 0) throw new Error(`existing files changed: ${touched.slice(0, 3).join(", ")}`);
      const cardsAfter = await evaluate<number>(win, `document.querySelectorAll('[data-testid="book-card"]').length`);
      if (cardsAfter !== cardsBefore) throw new Error(`the book cards changed from ${cardsBefore} to ${cardsAfter}`);
      return `${fixture}; the notice refused it and the library tree is unchanged`;
    });

    await checkLegacyImport("a small legacy backup imports through the real Import control", async () => {
      const forced = legacySeamPath();
      if (!forced) throw new Error("STUDIO_LEGACY_IMPORT_PATH is not set for the hidden run");
      const library = studio.library;
      if (!library) throw new Error("no library is open for the legacy import journey");
      const small = join(dirname(forced), "legacy-small-backup.json");
      process.env.STUDIO_LEGACY_IMPORT_PATH = small;
      const fixture = await legacyFixtureDetail(small);
      const bookCards = `document.querySelectorAll('[data-testid="book-card"]').length`;
      const cardsBefore = await evaluate<number>(win, bookCards);
      const seededBooks: string[] = [];
      const waitForCards = (count: number) => waitUntil(
        () => evaluate<boolean>(win, inPage(`${bookCards} === ${count}`)),
        `${count} Library book cards`
      );
      try {
        for (let i = 0; i < 48; i += 1) {
          const book = await library.createBook({ title: `Smoke browsing fixture ${i + 1}` });
          seededBooks.push(book.id);
        }
        win.webContents.reload();
        await waitForCards(cardsBefore + seededBooks.length);
        const scrolled = await evaluate<number>(win, `(() => {
          const grid = document.querySelector('[data-testid="library-view"] main');
          grid.scrollTop = 850;
          return grid.scrollTop;
        })()`);
        if (scrolled !== 850) throw new Error(`the Library grid only scrolled ${scrolled}px`);
        await clickImportBackup();
        await waitForCards(cardsBefore + seededBooks.length + 1);
        const summaryVisible = await evaluate<boolean>(win, `(() => {
          const grid = document.querySelector('[data-testid="library-view"] main');
          const sentence = "Imported 1 book and 1 chapter with 1 picture.";
          const summary = [...document.querySelectorAll("p")].find((entry) => entry.textContent === sentence);
          if (!summary || grid.scrollTop < 850) return false;
          const range = document.createRange();
          range.selectNodeContents(summary);
          const fragments = [...range.getClientRects()];
          return fragments.length > 0 && fragments.every(({left, top, right, bottom, width, height}) => {
            if (width <= 0 || height <= 0 || left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) return false;
            for (let ancestor = summary; ancestor; ancestor = ancestor.parentElement) {
              const style = getComputedStyle(ancestor);
              const bounds = ancestor.getBoundingClientRect();
              const x = bounds.left + ancestor.clientLeft;
              const y = bounds.top + ancestor.clientTop;
              if (style.overflowX !== "visible" && (left < x - 0.5 || right > x + ancestor.clientWidth + 0.5)) return false;
              if (style.overflowY !== "visible" && (top < y - 0.5 || bottom > y + ancestor.clientHeight + 0.5)) return false;
            }
            return true;
          });
        })()`);
        if (!summaryVisible) throw new Error("the complete legacy import summary was not visible while the Library was scrolled");
      } finally {
        for (const id of seededBooks) await library.deleteBook(id);
        win.webContents.reload();
      }
      await waitForCards(cardsBefore + 1);
      const readback = await evaluate<{ ok: boolean; error?: string }>(
        win,
        `(async () => {
          try {
            const books = await window.studio.books.list();
            if (!books.ok) return { ok: false, error: books.error.message };
            const book = books.data.find((entry) => entry.title === "Smoke Legacy Import");
            if (!book) return { ok: false, error: "the imported book is not listed" };
            const opened = await window.studio.books.open(book.id);
            if (!opened.ok) return { ok: false, error: opened.error.message };
            const body = opened.data.chapters.map((chapter) => chapter.content).join("\\n");
            if (!body.includes("The ferry left before dawn.")) return { ok: false, error: "the imported chapter text is missing" };
            return { ok: true };
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        })()`
      );
      if (!readback.ok) throw new Error(readback.error ?? "the imported book could not be read back");
      return `${fixture}; full summary visible in a scrolled Library; one new card and its chapter text reads back`;
    });

    await check("an empty book reports insufficient evidence", async () => {
      const creating = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === "New book");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!creating) throw new Error("the New book button was not found");
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(
              `[...document.querySelectorAll('[role="dialog"] button')].some((item) => item.textContent?.trim() === "Create book")`
            )
          ),
        "the new book dialog"
      );
      const created = await evaluate<boolean>(
        win,
        `(() => {
          const dialog = [...document.querySelectorAll('[role="dialog"]')].find((entry) => (entry.textContent ?? "").includes("Create book"));
          const field = dialog?.querySelector("input");
          const create = [...(dialog?.querySelectorAll("button") ?? [])].find((item) => item.textContent?.trim() === "Create book");
          if (!field || !create) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setter.call(field, "Smoke Empty Book");
          field.dispatchEvent(new Event("input", { bubbles: true }));
          create.click();
          return true;
        })()`
      );
      if (!created) throw new Error("the new book dialog could not be completed");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="workspace-view"]')`)),
        "the empty book workspace"
      );
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="review-manuscript"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the Review manuscript button was not found");
      // Wait for the verdict copy, not the dialog shell: the shell renders while reading.
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(
              `(document.querySelector('[data-testid="review-report"]')?.innerText ?? "").includes("Not enough saved text to review")`
            )
          ),
        "the insufficient-evidence report"
      );
      const copy = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="review-report"]')?.innerText ?? ""`
      );
      if (!copy.includes("Not enough saved text to review")) {
        throw new Error(`report read: ${JSON.stringify(copy.slice(0, 160))}`);
      }
      const closed = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll('[data-testid="review-report"] button')].find((item) => item.textContent?.trim() === "Close");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closed) throw new Error("the report had no Close button");
      return "a book with no readable chapters says so instead of reporting no findings";
    });

    await check("a slow run can be cancelled before analysis", async () => {
      const prepared = await evaluate<{ ok: boolean; error?: string }>(
        win,
        `(async () => {
          try {
            const books = await window.studio.books.list();
            if (!books.ok || !books.data[0]) return { ok: false, error: "no book is open" };
            const created = await window.studio.chapters.create(books.data[0].id, { title: "Long" });
            if (!created.ok) return { ok: false, error: created.error.message };
            const chapter = created.data;
            const saved = await window.studio.chapters.save({
              bookId: books.data[0].id,
              chapterId: chapter.id,
              content: ("word ".repeat(3000000) + "\\n"),
              baseVersion: chapter.version,
              baseHash: chapter.hash
            });
            if (!saved.ok) return { ok: false, error: saved.error.message };
            return { ok: true };
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        })()`
      );
      if (!prepared.ok) throw new Error(prepared.error ?? "the long chapter could not be written");
      const clicked = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="review-manuscript"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!clicked) throw new Error("the Review manuscript button was not found");
      // The retained report revalidates against the new chapter and turns stale; a new
      // run starts from Run again, which reads the long chapter on a cancellable path.
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="review-stale"]')`)),
        "the stale report"
      );
      const restarted = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll('[data-testid="review-report"] button')].find((item) => item.textContent?.trim() === "Run again");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!restarted) throw new Error("the stale report offered no new run");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="review-cancel-run"]')`)),
        "the running review with its cancel control"
      );
      const cancelled = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[data-testid="review-cancel-run"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!cancelled) throw new Error("the running review had no cancel control");
      // The stress chapter is 3M words; on a slow machine the stopped state can take
      // well past the default window to render after the abort lands. The assertion is
      // unchanged: only the stopped state passes, never a completed report.
      try {
        await waitUntil(
          () =>
            evaluate<boolean>(
              win,
              inPage(`(document.querySelector('[data-testid="review-report"]')?.innerText ?? "").includes("Partial results are discarded")`)
            ),
          "the stopped run",
          60_000
        );
      } catch {
        const state = await evaluate<string>(
          win,
          `document.querySelector('[data-testid="review-report"]')?.innerText.slice(0, 300) ?? "no report element"`
        );
        throw new Error(`the stopped state never rendered; the report shows: ${state}`);
      }
      const body = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="review-report"]')?.innerText ?? ""`
      );
      if (body.includes("Studio word count")) throw new Error("the cancelled run still produced a report");
      const closed = await evaluate<boolean>(
        win,
        `(() => {
          const button = [...document.querySelectorAll('[data-testid="review-report"] button')].find((item) => item.textContent?.trim() === "Close");
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!closed) throw new Error("the stopped run had no Close button");
      return "Cancel run discarded the slow read before any analysis";
    });

    // Spec 029 T013: the macOS reference journey over a synthetic fixture. The hidden
    // run answers the native picker with STUDIO_IMPORT_PATH, then drives the real
    // preview, split, confirm and result UI. The book appears only after publication.
    const fixturePath = process.env.STUDIO_IMPORT_PATH ?? "";
    let libraryBefore: Map<string, string> | null = null;
    let fixtureBefore = "";
    let cardsBefore = 0;

    await checkImport("manuscript import previews the synthetic fixture without publishing", async () => {
      if (!fixturePath) throw new Error("STUDIO_IMPORT_PATH is not set for the hidden run");
      const library = studio.library;
      if (!library) throw new Error("no library is open for the import journey");
      fixtureBefore = await readFile(fixturePath, "utf8");
      libraryBefore = await snapshotTree(library.root);
      const back = await evaluate<boolean>(
        win,
        `(() => {
          const button = document.querySelector('[aria-label="Back to library"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      if (!back) throw new Error("the back button was not found");
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="import-manuscript"]')`)),
        "the manuscript import action"
      );
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(
              `document.querySelectorAll('[data-testid="book-card"]').length > 0 || (document.body.innerText ?? "").includes("No books yet")`
            )
          ),
        "the library book list to settle"
      );
      cardsBefore = await evaluate<number>(win, `document.querySelectorAll('[data-testid="book-card"]').length`);
      await evaluate(win, `document.querySelector('[data-testid="import-manuscript"]').click()`);
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="import-preview-dialog"]')`)),
        "the import preview"
      );
      const preview = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="import-preview-dialog"]')?.innerText ?? ""`
      );
      for (const expected of ["manuscript.txt", "The lighthouse keeper counted the gulls.", "Lines 1 to 6"]) {
        if (!preview.includes(expected)) throw new Error(`preview read: ${JSON.stringify(preview.slice(0, 200))}`);
      }
      const cards = await evaluate<number>(win, `document.querySelectorAll('[data-testid="book-card"]').length`);
      if (cards !== cardsBefore) throw new Error(`a book appeared before confirmation (${cardsBefore} → ${cards})`);
      const tree = await snapshotTree(library.root);
      if (tree.size !== libraryBefore.size) throw new Error("choosing and previewing wrote to the library");
      return "full fixture text, source name and line range; no book, no writes";
    });

    await checkImport("confirming the preview publishes exactly one complete book", async () => {
      const edited = await evaluate<boolean>(
        win,
        `(() => {
          const title = document.querySelector('[data-testid="import-book-title"]');
          const split = document.querySelector('[data-testid="import-new-split"]');
          const add = document.querySelector('[data-testid="import-add-split"]');
          if (!(title instanceof HTMLInputElement) || !(split instanceof HTMLInputElement) || !add) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setter.call(title, "Smoke Import");
          title.dispatchEvent(new Event("input", { bubbles: true }));
          setter.call(split, "5");
          split.dispatchEvent(new Event("input", { bubbles: true }));
          add.click();
          return true;
        })()`
      );
      if (!edited) throw new Error("the title and split controls were not found");
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`(document.querySelector('[data-testid="import-chapter-lines-2"]')?.textContent ?? "").includes("Lines 5 to 6")`)
          ),
        "the split preview"
      );
      await evaluate(win, `document.querySelector('[data-testid="import-confirm"]').click()`);
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="import-result-dialog"]')`)),
        "the import result"
      );
      const result = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="import-result-dialog"]')?.innerText ?? ""`
      );
      for (const expected of ["manuscript.txt", "Smoke Import", "Lines 1 to 4", "Lines 5 to 6", "were not imported"]) {
        if (!result.includes(expected)) throw new Error(`result read: ${JSON.stringify(result.slice(0, 200))}`);
      }
      await evaluate(win, `document.querySelector('[data-testid="import-result-close"]').click()`);
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`[...document.querySelectorAll('[data-testid="book-card"]')].some((card) => (card.textContent ?? "").includes("Smoke Import"))`)
          ),
        "the imported book card"
      );
      const cards = await evaluate<number>(win, `document.querySelectorAll('[data-testid="book-card"]').length`);
      if (cards !== cardsBefore + 1) throw new Error(`expected one new book card, saw ${cardsBefore} → ${cards}`);
      return "report, then one new card for Smoke Import";
    });

    await checkImport("the published book matches the confirmed mapping on disk", async () => {
      const published = await evaluate<{ ok: boolean; error?: string } | null>(
        win,
        `(async () => {
          try {
            const books = await window.studio.books.list();
            if (!books.ok) return null;
            const match = books.data.find((book) => book.title === "Smoke Import");
            if (!match) return { ok: false, error: "the imported book is not listed" };
            const opened = await window.studio.books.open(match.id);
            if (!opened.ok) return { ok: false, error: opened.error.message };
            const chapters = opened.data.chapters;
            if (chapters.length !== 2) return { ok: false, error: chapters.length + " chapters" };
            if (chapters[0].title !== "Chapter 1" || chapters[1].title !== "Chapter 2") {
              return { ok: false, error: "chapter titles changed" };
            }
            if (chapters[0].content !== "The lighthouse keeper counted the gulls.\\n\\nBy evening the count was wrong again.\\n") {
              return { ok: false, error: "chapter 1 body changed" };
            }
            if (chapters[1].content !== "The light was the only thing that still agreed with him.\\nDawn came grey and gull-less.\\n") {
              return { ok: false, error: "chapter 2 body changed" };
            }
            return { ok: true };
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        })()`
      );
      if (!published) throw new Error("the book list could not be read");
      if (!published.ok) throw new Error(published.error ?? "the published book is wrong");
      return "two chapters with the confirmed titles and bodies";
    });

    await checkImport("the fixture and the rest of the library are unchanged", async () => {
      const library = studio.library;
      const before = libraryBefore;
      if (!library || !before) throw new Error("no library snapshot to compare against");
      const fixtureAfter = await readFile(fixturePath, "utf8");
      if (fixtureAfter !== fixtureBefore) throw new Error("the source fixture changed");
      const after = await snapshotTree(library.root);
      const added = [...after.keys()].filter((path) => !before.has(path));
      const changed = [...after.keys()].filter((path) => before.has(path) && before.get(path) !== after.get(path));
      const removed = [...before.keys()].filter((path) => !after.has(path));
      const fresh = added.filter((path) => path.startsWith("books/") && path.split("/").length > 2);
      const firstFresh = fresh[0];
      if (firstFresh === undefined) throw new Error("no published book directory appeared");
      const freshRoot = firstFresh.split("/").slice(0, 2).join("/");
      const stray = added.filter((path) => !path.startsWith(`${freshRoot}/`) && path !== "library.json" && !path.startsWith(".studio/"));
      if (stray.length > 0) throw new Error(`unexpected new files: ${stray.slice(0, 3).join(", ")}`);
      if (removed.length > 0) throw new Error(`files disappeared: ${removed.slice(0, 3).join(", ")}`);
      const touched = changed.filter((path) => !path.startsWith(`${freshRoot}/`) && path !== "library.json" && !path.startsWith(".studio/"));
      if (touched.length > 0) throw new Error(`existing files changed: ${touched.slice(0, 3).join(", ")}`);
      return `one new book directory, fixture identical, ${changed.length} derived file(s) refreshed`;
    });

    // D-183: the same journey for a synthetic Word document. The picker is answered with
    // the DOCX fixture; the checks take their own baselines, read the heading chapters and
    // the loss report, and compare the published bodies with the preview exactly.
    const docxPath = process.env.STUDIO_IMPORT_DOCX_PATH ?? "";
    const wordChapters = [
      ["The Harbour", "The keeper **counted** the boats.\n\n- Rope\n- Lamp oil\n"],
      ["The Storm", "Rain came *sideways*.\n\nnorth\nsouth\n\nA picture follows.\n"]
    ];
    const fileHash = async (path: string): Promise<string> =>
      createHash("sha256").update(await readFile(path)).digest("hex");
    let wordLibraryBefore: Map<string, string> | null = null;
    let wordFixtureBefore = "";
    let wordCardsBefore = 0;

    await checkImport("a Word manuscript previews heading chapters and its losses without publishing", async () => {
      if (!docxPath) throw new Error("STUDIO_IMPORT_DOCX_PATH is not set for the hidden run");
      const library = studio.library;
      if (!library) throw new Error("no library is open for the Word import journey");
      process.env.STUDIO_IMPORT_PATH = docxPath;
      wordFixtureBefore = await fileHash(docxPath);
      wordLibraryBefore = await snapshotTree(library.root);
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`document.querySelector('[data-testid="import-manuscript"]') && !document.querySelector('[data-testid="import-manuscript"]').disabled`)
          ),
        "the manuscript import action"
      );
      wordCardsBefore = await evaluate<number>(win, `document.querySelectorAll('[data-testid="book-card"]').length`);
      await evaluate(win, `document.querySelector('[data-testid="import-manuscript"]').click()`);
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="import-loss"]')`)),
        "the Word import preview"
      );
      const seen = await evaluate<{ book: string; chapters: string[][]; loss: string[] }>(
        win,
        `(() => {
          const value = (id) => document.querySelector('[data-testid="' + id + '"]');
          const chapters = [];
          for (let order = 1; value('import-chapter-title-' + order); order += 1) {
            chapters.push([value('import-chapter-title-' + order).value, value('import-chapter-body-' + order).textContent]);
          }
          return {
            book: value('import-book-title')?.value ?? "",
            chapters,
            loss: [...document.querySelectorAll('[data-testid^="import-loss-"]')].map((item) => item.getAttribute('data-testid'))
          };
        })()`
      );
      if (seen.book !== "Smoke Voyage") throw new Error(`the book title read ${JSON.stringify(seen.book)}`);
      if (JSON.stringify(seen.chapters) !== JSON.stringify(wordChapters)) {
        throw new Error(`the preview read ${JSON.stringify(seen.chapters)}`);
      }
      for (const kind of ["table", "image", "footnote"]) {
        if (!seen.loss.includes(`import-loss-${kind}`)) throw new Error(`the loss report lacks ${kind}: ${seen.loss.join(", ")}`);
      }
      const cards = await evaluate<number>(win, `document.querySelectorAll('[data-testid="book-card"]').length`);
      if (cards !== wordCardsBefore) throw new Error(`a book appeared before confirmation (${wordCardsBefore} → ${cards})`);
      const tree = await snapshotTree(library.root);
      if (tree.size !== wordLibraryBefore.size) throw new Error("choosing and previewing a Word document wrote to the library");
      return "two heading chapters with exact bodies; table, image and footnote listed; no writes";
    });

    await checkImport("confirming the Word preview publishes exactly those chapters", async () => {
      await evaluate(win, `document.querySelector('[data-testid="import-confirm"]').click()`);
      await waitUntil(
        () => evaluate<boolean>(win, inPage(`document.querySelector('[data-testid="import-result-dialog"]')`)),
        "the Word import result"
      );
      const result = await evaluate<string>(
        win,
        `document.querySelector('[data-testid="import-result-dialog"]')?.innerText ?? ""`
      );
      for (const expected of ["manuscript.docx", "Smoke Voyage", "The Harbour", "The Storm", "1 table", "1 image", "1 footnote"]) {
        if (!result.includes(expected)) throw new Error(`result read: ${JSON.stringify(result.slice(0, 300))}`);
      }
      await evaluate(win, `document.querySelector('[data-testid="import-result-close"]').click()`);
      await waitUntil(
        () =>
          evaluate<boolean>(
            win,
            inPage(`[...document.querySelectorAll('[data-testid="book-card"]')].some((card) => (card.textContent ?? "").includes("Smoke Voyage"))`)
          ),
        "the imported Word book card"
      );
      const cards = await evaluate<number>(win, `document.querySelectorAll('[data-testid="book-card"]').length`);
      if (cards !== wordCardsBefore + 1) throw new Error(`expected one new book card, saw ${wordCardsBefore} → ${cards}`);
      const published = await evaluate<{ ok: boolean; error?: string; chapters?: string[][] } | null>(
        win,
        `(async () => {
          const books = await window.studio.books.list();
          if (!books.ok) return null;
          const match = books.data.find((book) => book.title === "Smoke Voyage");
          if (!match) return { ok: false, error: "the imported Word book is not listed" };
          const opened = await window.studio.books.open(match.id);
          if (!opened.ok) return { ok: false, error: opened.error.message };
          return { ok: true, chapters: opened.data.chapters.map((chapter) => [chapter.title, chapter.content]) };
        })()`
      );
      if (!published) throw new Error("the book list could not be read");
      if (!published.ok) throw new Error(published.error ?? "the published Word book is wrong");
      if (JSON.stringify(published.chapters) !== JSON.stringify(wordChapters)) {
        throw new Error(`published ${JSON.stringify(published.chapters)}`);
      }
      return "result report with the loss list, one new card, the previewed bodies on disk";
    });

    await checkImport("the Word fixture and the rest of the library are unchanged", async () => {
      const library = studio.library;
      const before = wordLibraryBefore;
      if (!library || !before) throw new Error("no library snapshot to compare against");
      if ((await fileHash(docxPath)) !== wordFixtureBefore) throw new Error("the Word fixture changed");
      const after = await snapshotTree(library.root);
      const added = [...after.keys()].filter((path) => !before.has(path));
      const removed = [...before.keys()].filter((path) => !after.has(path));
      const freshRoots = new Set(added.filter((path) => path.startsWith("books/")).map((path) => path.split("/").slice(0, 2).join("/")));
      if (freshRoots.size !== 1) throw new Error(`expected one new book directory, saw ${freshRoots.size}`);
      const [freshRoot] = [...freshRoots];
      const outside = (path: string): boolean =>
        !path.startsWith(`${freshRoot}/`) && path !== "library.json" && !path.startsWith(".studio/");
      const stray = added.filter(outside);
      if (stray.length > 0) throw new Error(`unexpected new files: ${stray.slice(0, 3).join(", ")}`);
      if (removed.length > 0) throw new Error(`files disappeared: ${removed.slice(0, 3).join(", ")}`);
      const touched = [...after.keys()].filter((path) => before.has(path) && before.get(path) !== after.get(path) && outside(path));
      if (touched.length > 0) throw new Error(`existing files changed: ${touched.slice(0, 3).join(", ")}`);
      process.env.STUDIO_IMPORT_PATH = fixturePath;
      return "one new book directory, Word fixture identical by hash";
    });

  } finally {
    await finish(win, checks, rendererErrors);
  }
}

async function finish(win: BrowserWindow, checks: Check[], rendererErrors: string[]): Promise<void> {
  const skipped = checks.filter((entry) => entry.skipped).length;
  const ran = checks.length - skipped;
  const passed = checks.filter((entry) => entry.ok && !entry.skipped).length;
  const ok = passed === ran && ran > 0;
  console.log(`[smoke] ${passed}/${ran} checks passed${skipped ? `, ${skipped} skipped on this platform` : ""}`);
  if (!ok) {
    try {
      // A workflow points this at its workspace folder so the failure-trace collector can
      // redact and upload the screenshot and console log. Local runs keep the temp directory.
      const artifactRoot = process.env.STUDIO_FAILURE_ARTIFACT_DIR?.trim();
      const runDir = join(artifactRoot || tmpdir(), `ai-book-studio-smoke-${process.pid}`);
      await mkdir(runDir, { recursive: true });
      const shot = join(runDir, "smoke-failure.png");
      await writeFile(shot, await win.webContents.capturePage().then((image) => image.toPNG()));
      const log = join(runDir, "smoke-console.log");
      await writeFile(log, `${rendererErrors.map((line) => redactLine(line)).join("\n")}\n`, "utf8");
      console.error(`[smoke] artifacts: ${shot} ${log}`);
    } catch (error) {
      console.error(`[smoke] artifact capture failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`[smoke] result ${JSON.stringify({ ok, checks })}`);
  app.exit(ok ? 0 : 1);
}
