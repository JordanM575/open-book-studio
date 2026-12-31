import { app, dialog, ipcMain, nativeImage, shell } from "electron";
import type { BrowserWindow } from "electron";
import { stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import {
  IPC,
  type BridgeControl,
  type BridgeStatus,
  type Result,
  type StudioError,
  type VoiceSpeakers,
  type VoiceSpokenOutcome,
  type VoiceTranscriptionOutcome
} from "@ai-book-studio/core/ipc";
import { idSchema, type BookChanges } from "@ai-book-studio/core/schema";
import { bookStudioMetadataSchema } from "@ai-book-studio/core/portable-metadata";
import { createPortableMetadataHost, portableMetadataChannels } from "@ai-book-studio/core/library/portable-metadata-api";
import { MATTER_LIMITS, matterSchema } from "@ai-book-studio/core/matter";
import { planningChannels, planningHandler, type PlanningOperation } from "@ai-book-studio/core/library/planning-api";
import { reviewRecordChannel, reviewRecordHandler } from "@ai-book-studio/core/library/review-record-api";
import {
  readerReviewChannel, readerReviewHandler, type ReaderReviewService as ReaderReviewServiceContract
} from "@ai-book-studio/core/review/reader-api";
import { PROVIDER_LIST } from "@ai-book-studio/core/providers/registry";
import { EXTERNAL_LINKS } from "@ai-book-studio/core/providers/links";
import { IMAGE_SIZES } from "@ai-book-studio/core/providers/images";
import { imageIdSchema } from "@ai-book-studio/core/images/schema";
import { ProviderError, connectionIdSchema, providerIdSchema } from "@ai-book-studio/core/providers/types";
import { redact } from "@ai-book-studio/core/providers/redact";
import { LibraryPortError } from "@ai-book-studio/core/library/errors";
import { LEGACY_EXPORT_MAX_BYTES, LegacyImportError } from "@ai-book-studio/core/legacy";
import {
  importManuscriptInputSchema,
  type ImportSourcePick
} from "@ai-book-studio/core/manuscript-import";
import { pickImportSource, readImportSource, type ImportFilePicker } from "./import";
import { buildMetadata } from "@ai-book-studio/core/build";
import { createLicenseReader } from "./licenses";
import { LEGACY_IMPORT_PATH_FLAG, legacyImportForcedPath, legacyImportPathSet } from "./launch-mode";
import { LibraryError } from "./library/store";
import { safeJoin } from "./library/paths";
import { recoveryIdSchema, restoreKept } from "./recovery";
import {
  cancelledExportOutcome,
  collectManuscriptImages,
  exportBookImages,
  exportManuscriptDocx,
  exportManuscriptEpub,
  exportManuscriptMarkdown,
  exportManuscriptPdf,
  type ExportDeps
} from "./export";
import { ExportAttemptRegistry, type ExportTarget } from "./export-attempts";
import { renderPdfInHiddenWindow } from "./pdf";
import {
  importLegacyBackup,
  oversizedLegacyBackupMessage,
  UNREADABLE_LEGACY_BACKUP_MESSAGE
} from "./legacy-import";
import { readBoundedSnapshot } from "./library/bounded-read";
import { importLibraryArchiveToFolder, writeLibraryArchive } from "./library/archive";
import { ArchiveError } from "@ai-book-studio/core/archive/errors";
import { UsageStore } from "./usage";
import { MetricsStore } from "./metrics";
import { DEFAULT_SYNC_CHECK_INTERVAL_MINUTES } from "./settings";
import { SyncService } from "./sync";
import type { SyncSettings } from "@ai-book-studio/core/ipc";
import { summarizeCache } from "@ai-book-studio/core/agent/metrics";
import {
  monthlySpend,
  monthlyWarning,
  turnCostWarning,
  type UsageRecord
} from "@ai-book-studio/core/providers/usage";
import type { AgentStatus, PluginStatus, SpendingStatus } from "@ai-book-studio/core/agent/metrics";
import { agentGuidanceTextSchema, agentModeSchema } from "@ai-book-studio/core/agent/messages";
import { agentPlanTurnRefSchema } from "@ai-book-studio/core/agent";
import { ANSWER_LENGTHS } from "@ai-book-studio/core/agent/settings";
import { loadPlugins, pluginTools, validatePluginFolder } from "./agent/plugins";
import { readBookSkills } from "./agent/skills";
import { AmbientService } from "./agent/ambient";
import { localAddresses } from "./bridge";
import type { ToolBridge } from "./agent/tool-bridge";
import type { LocalBackend } from "./backend";
import type { SettingsStore } from "./settings";
import type { Studio } from "./studio";
import type { ProviderService } from "./providers";
import type { AgentRuntime } from "./agent/runtime";
import type { VoiceService } from "./voice";
import type { SpeechService } from "./speech";
import type { VoiceCancelRegistry } from "./voice-cancel-registry";
import { isRendererVoiceRequestId, VoiceRequestHost, VOICE_BUSY_MESSAGE } from "./voice-request";
import { ttsCapability, ttsModels, chunkForSpeech } from "@ai-book-studio/core/providers/tts";
import { inspectWav, speechModels } from "@ai-book-studio/core/providers/speech";
import { isValidStoredVoicePreferences, voicePreferencesSchema } from "@ai-book-studio/core/providers/voice-preferences";
import type { ImageService } from "./images";
import { MarkdownFolderCaptureError, MarkdownFolderHostService, MarkdownFolderPublishError, suggestMarkdownFolderName } from "./markdown-folder";
import { validateMarkdownFolderName } from "@ai-book-studio/core/markdown-folder/name";
import type { Library } from "./library/store";
import { ContinuationStorageError } from "@ai-book-studio/core/review/campaign-continuation-store";
import { recordIdSchema } from "@ai-book-studio/core/review/record-format";
import {
  ContinuationCheckinError, readContinuationCheckin, type CoordinatorIdentity
} from "./continuation-checkin";
import {
  HISTORY_RESTORE_GATE_MESSAGE,
  HistoryError,
  historyCaptureSchema,
  historyDeleteSchema,
  historyReadSchema,
  historyRestoreSchema,
  historyScopeSchema,
  historyUndoSchema
} from "@ai-book-studio/core/library/history";
import { ReaderReviewService } from "./review/service";
import { AiSdkReviewTransport } from "./review/transport";

const folderInput = z.string().min(1).max(4096);
const contentInput = z.string().max(20_000_000);
const versionInput = z.number().int().min(0);
const hashInput = z.string().regex(/^[a-f0-9]{64}$/);
const connectionId = connectionIdSchema;

const rendererVoiceRequestIdInput = z.string().refine(isRendererVoiceRequestId).optional();

const speakInput = z.object({
  rendererRequestId: rendererVoiceRequestIdInput,
  text: z.string().min(1).max(200_000),
  speed: z.number().min(0.25).max(4).optional()
}).strict();

/** A host-minted voice id. No coercion: a string or a float is not an operation. */
const voiceCancelInput = z.object({
  operationId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  reason: z.string().min(1).max(2048).optional()
}).strict();

const ambientRequestSchema = z.object({ bookId: idSchema, chapterId: idSchema });

/**
 * The authoring cadence policy the renderer may choose. Bounds mirror
 * `CHECKIN_CADENCE_LIMITS` in the authoring contracts; the adapter
 * revalidates with its own validator. Counted progress is host-counted
 * only, so a renderer-supplied progress shape is refused here.
 */
const cadencePolicyInput = z.strictObject({
  version: z.literal(1),
  adoptedChapterInterval: z.number().int().min(1).max(1024),
  savedWordInterval: z.number().int().min(1).max(1_000_000),
  afterFirstChapter: z.boolean(),
  onIrreversibleChoice: z.boolean()
});

/** One checked campaign's check-in lookup. Ids only; no path is ever accepted. */
const continuationCheckinInput = z.strictObject({
  bookId: idSchema,
  campaignId: recordIdSchema.max(160),
  expected: z.strictObject({
    revision: z.number().int().min(1).optional(),
    manifestHash: hashInput.optional()
  }).optional(),
  cadence: z.strictObject({ policy: cadencePolicyInput.optional() }).optional()
});

/** The `book.json` fields the renderer may write. Identity, schema and dates are the main process's. */
const BOOK_FIELDS = [
  "title",
  "workingTitle",
  "description",
  "genres",
  "influences",
  "isErotica",
  "chapterRange",
  "outline",
  "storyArc",
  "characters",
  "memories",
  "stage",
  "settings",
  "frontMatter",
  "defaultProvider",
  "defaultConnectionId",
  "defaultModelId",
  "allowContributorTraining"
] as const;

const saveInput = z.object({
  bookId: idSchema,
  chapterId: idSchema,
  content: contentInput,
  baseVersion: versionInput,
  baseHash: hashInput
});

const metaPatch = z.object({
  title: z.string().max(400).optional(),
  synopsis: z.string().max(20_000).optional(),
  purpose: z.string().max(20_000).optional(),
  notes: z.string().max(20_000).optional(),
  arc: z.enum(["beginning", "middle", "end"]).optional(),
  order: z.number().int().positive().optional(),
  isPrologue: z.boolean().optional(),
  color: z.string().max(40).nullable().optional()
});

function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

function fail(error: unknown): Result<never> {
  if (error instanceof z.ZodError) {
    return { ok: false, error: { code: "invalid", message: error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") } };
  }
  if (error instanceof LegacyImportError) {
    // A backup the author chose that the importer refuses: their input, not an internal error.
    return { ok: false, error: { code: "invalid", message: error.message } };
  }
  if (error instanceof LibraryError) {
    return { ok: false, error: { code: error.code, message: error.message } };
  }
  if (error instanceof HistoryError) {
    // Typed history refusals keep their own code. The history file is not rewritten.
    return { ok: false, error: { code: error.code, message: error.message } };
  }
  if (error instanceof ArchiveError) {
    return { ok: false, error: { code: "io", message: error.message } };
  }
  if (error instanceof LibraryPortError) {
    const code: StudioError["code"] =
      error.code === "not-found" ? "not-found" : error.code === "invalid-path" ? "invalid" : "io";
    return { ok: false, error: { code, message: error.message } };
  }
  if (error instanceof ContinuationCheckinError || error instanceof ContinuationStorageError) {
    // Truthful typed check-in refusals keep the 6a contract's own code.
    return { ok: false, error: { code: error.code, message: error.message } };
  }
  if (error instanceof MarkdownFolderCaptureError || error instanceof MarkdownFolderPublishError) {
    // Bounded author-readable host reasons; no renderer-supplied path or fault-injection seam is echoed.
    return { ok: false, error: { code: error.code, message: error.message } };
  }
  if (error instanceof ProviderError) {
    return { ok: false, error: { code: error.code, message: redact(error.message) } };
  }
  const message = error instanceof Error ? error.message : String(error);
  const code: StudioError["code"] = /ENOENT/.test(message) ? "not-found" : /EACCES|EPERM/.test(message) ? "io" : "internal";
  console.error("[ipc]", redact(message));
  return { ok: false, error: { code, message: redact(message) } };
}

export function registerIpc(
  studio: Studio,
  getWindow: () => BrowserWindow | null,
  providers: ProviderService,
  agent: AgentRuntime,
  voice: VoiceService,
  images: ImageService,
  toolsBridge: ToolBridge,
  settings: SettingsStore,
  speech: SpeechService,
  getBackend: () => LocalBackend | null = () => null,
  bridge: BridgeControl = { status: null, start: async () => undefined, stop: async () => undefined },
  /** Whether the agent is working on a book right now, for the ambient status and Stop. */
  isWorking: (bookId: string) => boolean = () => false,
  /**
   * The host's current 037 coordinator identity (run owner and direction),
   * when one is active. This build registers none, so the default refuses
   * truthfully rather than inventing an owner.
   */
  getCoordinatorIdentity: () => CoordinatorIdentity | null = () => null,
  /**
   * Local cancel registry for host-minted speech-to-text and text-to-speech ids.
   * Null answers every id with an honest no-op and does not invent a provider receipt.
   */
  voiceCancelRegistry: VoiceCancelRegistry | null = null,
  /**
   * The one volatile reader-review service. Tests inject a synthetic transport edge; a shipping
   * launch constructs the desktop service with the existing provider service and read-only Library.
   */
  readerReviewService: ReaderReviewServiceContract = new ReaderReviewService({
    library: () => studio.requireLibrary(),
    providers,
    transport: new AiSdkReviewTransport()
  }),
  /**
   * The host-owned voice request ledger bridge. Null only in tests that exercise the registry
   * alone; every real launch passes one. When null, voice mutations are refused rather than sent.
   */
  voiceRequests: VoiceRequestHost | null = null
): void {
  /** What the plugin folder currently provides, for the settings panel. */
  const pluginStatus = async (): Promise<PluginStatus> => {
    const loaded = await loadPlugins(settings.get().pluginFolder ?? null);
    return {
      folder: loaded.folder,
      loaded: loaded.plugins.map((plugin) => plugin.name),
      tools: pluginTools(loaded.plugins).map((tool) => tool.name),
      failures: loaded.failures
    };
  };

  /** The bridge to the phone: its address, its token and whether it is running. */
  const bridgeStatus = (): BridgeStatus => ({
    running: bridge.status !== null,
    url: bridge.status?.url ?? null,
    token: bridge.status?.token ?? null,
    address: bridge.status?.address ?? null,
    addresses: localAddresses()
  });

  const handle = <T>(channel: string, handler: (payload: unknown) => Promise<T> | T): void => {
    ipcMain.handle(channel, async (_event, payload: unknown): Promise<Result<T>> => {
      try {
        return ok(await handler(payload));
      } catch (error) {
        return fail(error);
      }
    });
  };

  /**
   * Voice provider calls get the real sender, not a payload claim. The caller is the current
   * studio window's top frame, or the call is refused before anything is minted.
   */
  const voiceOwnerOf = (event: { sender?: { id?: number } | null; senderFrame?: unknown }): { windowId: number } | null => {
    const win = getWindow();
    if (!win) return null;
    if (!event.sender || event.sender.id !== win.webContents.id) return null;
    const frame = (event as { senderFrame?: unknown }).senderFrame;
    if (frame !== win.webContents.mainFrame) return null;
    return { windowId: win.webContents.id };
  };
  const handleVoice = <T>(
    channel: string,
    handler: (owner: { windowId: number } | null, payload: unknown) => Promise<T> | T
  ): void => {
    ipcMain.handle(channel, async (event, payload: unknown): Promise<Result<T>> => {
      try {
        return ok(await handler(voiceOwnerOf(event as { sender?: { id?: number } | null; senderFrame?: unknown }), payload));
      } catch (error) {
        return fail(error);
      }
    });
  };

  const handlePlanning = planningHandler(() => studio.requireLibrary());
  const handleReviewRecords = reviewRecordHandler(() => studio.requireLibrary());
  const handleReaderReview = readerReviewHandler(readerReviewService);
  ipcMain.handle(readerReviewChannel, (_event, payload: unknown) => handleReaderReview(payload));
  ipcMain.handle(reviewRecordChannel, (_event, payload: unknown) => handleReviewRecords(payload));
  for (const operation of Object.keys(planningChannels) as PlanningOperation[]) {
    ipcMain.handle(planningChannels[operation], (_event, payload: unknown) => handlePlanning(operation, payload));
  }

  /* ------------------------------------------------------------- continuation */

  handle(IPC.continuation.checkin, async (payload) => {
    // Ids are validated before the Library is touched; no path is accepted.
    const parsed = continuationCheckinInput.parse(payload);
    const expected = parsed.expected
      ? {
          ...(parsed.expected.revision !== undefined ? { revision: parsed.expected.revision } : {}),
          ...(parsed.expected.manifestHash !== undefined ? { manifestHash: parsed.expected.manifestHash } : {})
        }
      : undefined;
    return readContinuationCheckin(
      studio.requireLibrary(),
      {
        bookId: parsed.bookId, campaignId: parsed.campaignId,
        ...(expected ? { expected } : {}),
        ...(parsed.cadence ? { cadence: parsed.cadence } : {})
      },
      getCoordinatorIdentity()
    );
  });

  const portableMetadata = createPortableMetadataHost({
    current: () => studio.library,
    newToken: () => globalThis.crypto.randomUUID(),
    chapterHeld: (bookId, chapterId) => studio.drafts.holds(bookId, chapterId),
    recoveryHeld: (bookId, chapterId) => studio.recovery.holds(bookId, chapterId)
  });
  ipcMain.handle(portableMetadataChannels.readBook, (_event, payload: unknown) => portableMetadata.readBook(payload));
  ipcMain.handle(portableMetadataChannels.readChapter, (_event, payload: unknown) => portableMetadata.readChapter(payload));
  ipcMain.handle(portableMetadataChannels.saveBookTags, (_event, payload: unknown) => portableMetadata.saveBookTags(payload));
  ipcMain.handle(portableMetadataChannels.saveChapter, (_event, payload: unknown) => portableMetadata.saveChapter(payload));

  /* -------------------------------------------------------------------- history */

  handle(IPC.history.capture, async (payload) => {
    // Ids, the label, and the saved token are refused before the library is opened.
    const input = historyCaptureSchema.parse(payload);
    if (
      studio.drafts.holds(input.bookId, input.chapterId) ||
      (await studio.recovery.holds(input.bookId, input.chapterId))
    ) {
      throw new HistoryError(
        "saved-source-required",
        "Save this chapter before capturing history. Unsaved text or a failed save is still held."
      );
    }
    return studio.requireLibrary().captureChapterHistory(input);
  });

  handle(IPC.history.list, async (payload) => {
    const scope = historyScopeSchema.parse(payload);
    return studio.requireLibrary().listChapterHistory(scope);
  });

  handle(IPC.history.read, async (payload) => {
    const input = historyReadSchema.parse(payload);
    return studio.requireLibrary().readChapterHistory(input);
  });

  handle(IPC.history.compare, async (payload) => {
    const input = historyReadSchema.parse(payload);
    return studio.requireLibrary().compareChapterHistory(input);
  });

  handle(IPC.history.delete, async (payload) => {
    // Only a listed record's ids, file name and raw hash cross this boundary.
    const input = historyDeleteSchema.parse(payload);
    return studio.requireLibrary().deleteChapterHistory(input);
  });

  handle(IPC.history.restore, async (payload) => {
    // The schemas run before the library is opened, as capture does.
    const input = historyRestoreSchema.parse(payload);
    if (
      studio.drafts.holds(input.bookId, input.chapterId) ||
      (await studio.recovery.holds(input.bookId, input.chapterId))
    ) {
      throw new HistoryError("saved-source-required", HISTORY_RESTORE_GATE_MESSAGE);
    }
    return studio.requireLibrary().restoreChapterHistory(input);
  });

  handle(IPC.history.undo, async (payload) => {
    const input = historyUndoSchema.parse(payload);
    if (
      studio.drafts.holds(input.bookId, input.chapterId) ||
      (await studio.recovery.holds(input.bookId, input.chapterId))
    ) {
      throw new HistoryError("saved-source-required", HISTORY_RESTORE_GATE_MESSAGE);
    }
    return studio.requireLibrary().undoChapterHistory(input);
  });

  handle(IPC.history.reconcile, async (payload) => {
    // Read-only: no draft gate, like list, read and compare.
    const input = historyReadSchema.parse(payload);
    return studio.requireLibrary().reconcileChapterHistory(input);
  });

  /* ---------------------------------------------------------------------- app */

  handle(IPC.app.info, () => buildMetadata("desktop", { platform: process.platform, arch: process.arch }));

  /** Read-only: the list the build wrote beside the main bundle. It takes no input. */
  const readLicenses = createLicenseReader();
  handle(IPC.app.licenses, () => readLicenses());
  handle(IPC.app.openLink, async (payload) => {
    // A whole-string match against the allow-list: no prefix, query, host or scheme widens it.
    await shell.openExternal(z.enum(EXTERNAL_LINKS).parse(payload));
    return null;
  });

  /* ------------------------------------------------------------------ library */

  handle(IPC.library.current, () => studio.current());

  handle(IPC.library.choose, async () => {
    const window = getWindow();
    const options = {
      title: "Choose a library folder",
      buttonLabel: "Use this folder",
      properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">
    };
    const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const folder = picked.filePaths[0];
    if (picked.canceled || !folder) return null;
    return studio.openLibrary(folder);
  });

  handle(IPC.library.open, async (payload) => studio.openLibrary(folderInput.parse(payload)));

  handle(IPC.library.reveal, async () => {
    const library = studio.requireLibrary();
    shell.showItemInFolder(library.root);
    return null;
  });

  handle(IPC.library.importLegacy, async () => {
    // The hidden run's test seam (D-213): the gate is evaluated first, and only the honored
    // branch ever reads the named file. A packaged build, or a run without STUDIO_TEST, warns
    // once naming the variable only, then opens the dialog exactly as it would without the flag.
    const forced = legacyImportForcedPath(process.env);
    let file: string;
    if (forced !== undefined && !app.isPackaged) {
      file = forced;
    } else {
      if (legacyImportPathSet(process.env)) {
        console.warn(
          `[ipc] Ignored ${LEGACY_IMPORT_PATH_FLAG}: the legacy import test seam is only for an unpackaged run with STUDIO_TEST=1.`
        );
      }
      const window = getWindow();
      const options = {
        title: "Import an old backup",
        buttonLabel: "Import backup",
        filters: [{ name: "Backup", extensions: ["json"] }],
        properties: ["openFile"] as Array<"openFile">
      };
      const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      const chosen = picked.filePaths[0];
      if (picked.canceled || !chosen) return null;
      file = chosen;
    }
    let bytes: Uint8Array;
    try {
      ({ bytes } = await readBoundedSnapshot(file, LEGACY_EXPORT_MAX_BYTES));
    } catch (error) {
      if (error instanceof LibraryPortError && error.code === "too-large") {
        throw new LegacyImportError(oversizedLegacyBackupMessage(LEGACY_EXPORT_MAX_BYTES));
      }
      if (error instanceof LibraryPortError && error.code === "unsupported") {
        // The helper's copy speaks of files inside a library; an externally
        // picked backup gets the same plain refusal the pick produces today.
        throw new LegacyImportError(UNREADABLE_LEGACY_BACKUP_MESSAGE);
      }
      throw error;
    }
    return importLegacyBackup(studio.requireLibrary(), Buffer.from(bytes).toString("utf8"));
  });

  handle(IPC.library.exportArchive, async () => {
    const library = studio.requireLibrary();
    const forced = process.env.STUDIO_EXPORT_PATH;
    if (forced) {
      // A headless run cannot answer a save dialog; it names the folder instead.
      return writeLibraryArchive(library, join(forced, "library.zip"), app.getVersion());
    }
    const window = getWindow();
    const options = {
      title: "Export the whole library",
      buttonLabel: "Export archive",
      defaultPath: join(dirname(library.root), `${basename(library.root) || "library"}.zip`),
      filters: [{ name: "Open Book Studio library", extensions: ["zip"] }]
    };
    const picked = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (picked.canceled || !picked.filePath) return null;
    return writeLibraryArchive(library, picked.filePath, app.getVersion());
  });

  handle(IPC.library.importArchive, async () => {
    const window = getWindow();
    const archiveOptions = {
      title: "Import a library archive",
      buttonLabel: "Choose archive",
      filters: [{ name: "Open Book Studio library", extensions: ["zip"] }],
      properties: ["openFile"] as Array<"openFile">
    };
    const pickedArchive = window
      ? await dialog.showOpenDialog(window, archiveOptions)
      : await dialog.showOpenDialog(archiveOptions);
    const archive = pickedArchive.filePaths[0];
    if (pickedArchive.canceled || !archive) return null;

    const destinationOptions = {
      title: "Choose an empty folder for the imported library",
      buttonLabel: "Import here",
      properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">
    };
    const pickedFolder = window
      ? await dialog.showOpenDialog(window, destinationOptions)
      : await dialog.showOpenDialog(destinationOptions);
    const folder = pickedFolder.filePaths[0];
    if (pickedFolder.canceled || !folder) return null;

    const imported = await importLibraryArchiveToFolder(archive, folder);
    const info = await studio.openLibrary(imported.root);
    return { library: info, bookCount: imported.bookCount };
  });

  handle(IPC.library.locationHealth, async () => studio.requireLibrary().locationHealth());

  /* -------------------------------------------------------------------- books */

  handle(IPC.books.list, async () => studio.requireLibrary().listBooks());

  handle(IPC.books.listWithIssues, async () => studio.requireLibrary().listBooksWithIssues());

  handle(IPC.books.reveal, async (payload) => {
    // A folder that cannot open may not carry a valid book id, so this checks one plain name instead.
    const folder = z
      .string()
      .min(1)
      .max(255)
      .refine((name) => !/[/\\]/.test(name) && !name.startsWith("."), "invalid folder")
      .parse(payload);
    const library = studio.requireLibrary();
    shell.showItemInFolder(safeJoin(library.root, "books", folder));
    return null;
  });

  handle(IPC.books.create, async (payload) => {
    // Reject unsupported Guided fields before they can be discarded as an ordinary create.
    const input = z
      .strictObject({ title: z.string().min(1).max(300), description: z.string().max(20_000).optional(), studioMetadata: bookStudioMetadataSchema.optional() })
      .parse(payload);
    return studio.requireLibrary().createBook(input);
  });

  handle(IPC.books.open, async (payload) => studio.requireLibrary().readBook(idSchema.parse(payload)));

  handle(IPC.books.importManuscript, async (payload) => {
    const input = importManuscriptInputSchema.parse(payload);
    return studio.requireLibrary().importManuscript(input);
  });

  handle(IPC.books.pickImportSource, async (): Promise<ImportSourcePick> => {
    const forced = process.env.STUDIO_IMPORT_PATH;
    if (forced) {
      // A headless run cannot answer a native dialog; it names the fixture instead.
      const read = await readImportSource(forced);
      if (read.status !== "ready") {
        return { status: "refused", reason: read.reason, message: read.message };
      }
      return { status: "ready", source: read.validation };
    }
    const window = getWindow();
    const picker: ImportFilePicker = {
      showOpenDialog: (options) =>
        window
          ? dialog.showOpenDialog(window, {
              ...options,
              title: "Choose a manuscript",
              buttonLabel: "Choose manuscript"
            })
          : dialog.showOpenDialog({
              ...options,
              title: "Choose a manuscript",
              buttonLabel: "Choose manuscript"
            })
    };
    const picked = await pickImportSource(picker);
    if (picked.status !== "selected") return picked;
    const read = await readImportSource(picked.absolutePath);
    if (read.status !== "ready") {
      return { status: "refused", reason: read.reason, message: read.message };
    }
    return { status: "ready", source: read.validation };
  });

  handle(IPC.books.delete, async (payload) => studio.requireLibrary().deleteBook(idSchema.parse(payload)));

  handle(IPC.books.search, async (payload) => {
    const input = z.object({ bookId: idSchema, query: z.string().trim().min(1).max(200) }).parse(payload);
    return studio.requireLibrary().search(input.bookId, input.query);
  });

  handle(IPC.books.update, async (payload) => {
    const input = z.object({ bookId: idSchema, patch: z.record(z.string(), z.unknown()) }).parse(payload);
    const patch = Object.fromEntries(Object.entries(input.patch).filter(([key]) => (BOOK_FIELDS as readonly string[]).includes(key)));
    return studio.requireLibrary().updateBook(input.bookId, patch);
  });

  handle(IPC.books.edit, async (payload) => {
    // Each change carries the value the editor started from; the merged book is checked by the schema.
    const input = z
      .object({ bookId: idSchema, changes: z.partialRecord(z.enum(BOOK_FIELDS), z.object({ from: z.unknown(), to: z.unknown() })) })
      .parse(payload);
    return studio.requireLibrary().editBook(input.bookId, input.changes as BookChanges);
  });

  handle(IPC.books.saveMatter, async (payload) => {
    const input = z
      .object({
        bookId: idSchema,
        matter: matterSchema.refine((matter) => JSON.stringify(matter).length <= MATTER_LIMITS.bytes, "the matter is too large"),
        baseVersion: z.number().int().nonnegative(),
        baseHash: z.string().regex(/^[0-9a-f]{64}$/)
      })
      .parse(payload);
    return studio
      .requireLibrary()
      .saveMatter(input.bookId, input.matter, { baseVersion: input.baseVersion, baseHash: input.baseHash });
  });

  /**
   * Single-file export attempts. A renderer-minted id is a cancellation key only: it grants no
   * filesystem authority. A legacy bare `bookId` call publishes without cancel registration.
   */
  const exportAttempts = new ExportAttemptRegistry();
  const exportAttemptInput = z.union([idSchema, z.object({ bookId: idSchema, attemptId: z.string().uuid() }).strict()]);
  const runSingleFileExport = async (
    target: ExportTarget,
    payload: unknown,
    run: (attempt: {
      bookId: string;
      signal?: AbortSignal;
      onPublishStart?: () => void;
    }) => Promise<{ path: string; warnings: string[] } | { status: "cancelled"; message: string } | null>
  ): Promise<{ path: string; warnings: string[] } | { status: "cancelled"; message: string } | null> => {
    const input = exportAttemptInput.parse(payload);
    const bookId = typeof input === "string" ? input : input.bookId;
    const attemptId = typeof input === "string" ? null : input.attemptId;
    if (!attemptId) {
      try {
        return await run({ bookId });
      } catch (error) {
        const cancelled = cancelledExportOutcome(error);
        if (cancelled) return cancelled;
        throw error;
      }
    }
    const begun = exportAttempts.begin(bookId, target, attemptId);
    if (!begun.ok) {
      throw new LibraryError(
        "invalid",
        begun.reason === "duplicate"
          ? "That export was already started. Wait for it to finish before trying again."
          : "Another export of this target is already running for this book."
      );
    }
    try {
      return await run({
        bookId,
        signal: begun.signal,
        onPublishStart: begun.onPublishStart
      });
    } catch (error) {
      const cancelled = cancelledExportOutcome(error);
      if (cancelled) return cancelled;
      throw error;
    } finally {
      exportAttempts.settle(attemptId);
    }
  };

  handle(IPC.books.exportDocx, async (payload) =>
    runSingleFileExport("docx", payload, async ({ bookId, signal, onPublishStart }) => {
      const library = studio.requireLibrary();
      const detail = await library.readBook(bookId);
      const { illustrations, warnings } = await collectManuscriptImages(detail, library);
      const path = await exportManuscriptDocx(detail, illustrations, library.root, {
        /*
         * A headless run cannot answer a save dialog, so it names the folder instead. The hook
         * only exists for the checks: otherwise the export is never exercised end to end, and the
         * parts that go wrong are the ones nobody clicked.
         */
        pickDestination: async (suggestedName) => {
          const forced = process.env.STUDIO_EXPORT_PATH;
          if (forced) return join(forced, suggestedName);
          const options = {
            title: "Export manuscript",
            defaultPath: suggestedName,
            filters: [{ name: "Word document", extensions: ["docx"] }]
          };
          const window = getWindow();
          const choice = window
            ? await dialog.showSaveDialog(window, options)
            : await dialog.showSaveDialog(options);
          if (choice.canceled || !choice.filePath) return null;
          return choice.filePath;
        },
        confirmReplace: async (path) => {
          const options = {
            type: "question" as const,
            buttons: ["Replace", "Cancel"],
            defaultId: 1,
            cancelId: 1,
            message: `“${basename(path)}” already exists. Replace it?`,
            detail: "The current file will be overwritten."
          };
          const window = getWindow();
          const answer = window
            ? await dialog.showMessageBox(window, options)
            : await dialog.showMessageBox(options);
          return answer.response === 0;
        },
        statDestination: async (path) =>
          stat(path)
            .then((snapshot) => ({ mtimeMs: snapshot.mtimeMs, size: snapshot.size }))
            .catch(() => null),
        ...(signal ? { signal } : {}),
        ...(onPublishStart ? { onPublishStart } : {})
      });
      return path === null ? null : { path, warnings };
    })
  );

  handle(IPC.books.exportMarkdown, async (payload) =>
    runSingleFileExport("markdown", payload, async ({ bookId, signal, onPublishStart }) => {
      const library = studio.requireLibrary();
      const detail = await library.readBook(bookId);
      const { warnings } = await collectManuscriptImages(detail, library, "markdown");
      const path = await exportManuscriptMarkdown(detail, library.root, {
        pickDestination: async (suggestedName) => {
          const forced = process.env.STUDIO_EXPORT_PATH;
          if (forced) return join(forced, suggestedName);
          const options = {
            title: "Export manuscript",
            defaultPath: suggestedName,
            filters: [{ name: "Markdown document", extensions: ["md", "markdown"] }]
          };
          const window = getWindow();
          const choice = window
            ? await dialog.showSaveDialog(window, options)
            : await dialog.showSaveDialog(options);
          if (choice.canceled || !choice.filePath) return null;
          return choice.filePath;
        },
        confirmReplace: async (path) => {
          const options = {
            type: "question" as const,
            buttons: ["Replace", "Cancel"],
            defaultId: 1,
            cancelId: 1,
            message: `“${basename(path)}” already exists. Replace it?`,
            detail: "The current file will be overwritten."
          };
          const window = getWindow();
          const answer = window
            ? await dialog.showMessageBox(window, options)
            : await dialog.showMessageBox(options);
          return answer.response === 0;
        },
        statDestination: async (path) =>
          stat(path)
            .then((snapshot) => ({ mtimeMs: snapshot.mtimeMs, size: snapshot.size }))
            .catch(() => null),
        ...(signal ? { signal } : {}),
        ...(onPublishStart ? { onPublishStart } : {})
      });
      return path === null ? null : { path, warnings };
    })
  );

  /** The save dialog, replace prompt and file check behind the PDF and EPUB exports. */
  const manuscriptExportDeps = (filter: { name: string; extensions: string[] }): ExportDeps => ({
    // As with Word and Markdown, a headless run names the folder instead of answering a dialog.
    pickDestination: async (suggestedName) => {
      const forced = process.env.STUDIO_EXPORT_PATH;
      if (forced) return join(forced, suggestedName);
      const options = { title: "Export manuscript", defaultPath: suggestedName, filters: [filter] };
      const window = getWindow();
      const choice = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
      if (choice.canceled || !choice.filePath) return null;
      return choice.filePath;
    },
    confirmReplace: async (path) => {
      const options = {
        type: "question" as const,
        buttons: ["Replace", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: `“${basename(path)}” already exists. Replace it?`,
        detail: "The current file will be overwritten."
      };
      const window = getWindow();
      const answer = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
      return answer.response === 0;
    },
    statDestination: async (path) =>
      stat(path)
        .then((snapshot) => ({ mtimeMs: snapshot.mtimeMs, size: snapshot.size }))
        .catch(() => null)
  });

  handle(IPC.books.exportPdf, async (payload) =>
    runSingleFileExport("pdf", payload, async ({ bookId, signal, onPublishStart }) => {
      const library = studio.requireLibrary();
      const detail = await library.readBook(bookId);
      const { illustrations, warnings } = await collectManuscriptImages(detail, library);
      const path = await exportManuscriptPdf(detail, illustrations, library.root, {
        ...manuscriptExportDeps({ name: "PDF document", extensions: ["pdf"] }),
        ...(signal ? { signal } : {}),
        ...(onPublishStart ? { onPublishStart } : {}),
        renderPdf: renderPdfInHiddenWindow
      });
      return path === null ? null : { path, warnings };
    })
  );

  handle(IPC.books.exportEpub, async (payload) =>
    runSingleFileExport("epub", payload, async ({ bookId, signal, onPublishStart }) => {
      const library = studio.requireLibrary();
      const detail = await library.readBook(bookId);
      const { illustrations, warnings } = await collectManuscriptImages(detail, library);
      const path = await exportManuscriptEpub(detail, illustrations, library.root, {
        ...manuscriptExportDeps({ name: "EPUB e-book", extensions: ["epub"] }),
        ...(signal ? { signal } : {}),
        ...(onPublishStart ? { onPublishStart } : {})
      });
      return path === null ? null : { path, warnings };
    })
  );

  const singleFileCancelInput = z.object({ bookId: idSchema, attemptId: z.string().uuid() }).strict();
  handle(IPC.books.exportCancel, async (payload) => {
    const input = singleFileCancelInput.parse(payload);
    return exportAttempts.cancel(input.bookId, input.attemptId);
  });

  handle(IPC.books.exportImages, async (payload) => {
    const bookId = idSchema.parse(payload);
    const library = studio.requireLibrary();
    const detail = await library.readBook(bookId);
    return exportBookImages(detail, library, library.root, {
      // As with the manuscript exports, a headless run names the folder instead of answering a dialog.
      pickFolder: async (folderName) => {
        const forced = process.env.STUDIO_EXPORT_PATH;
        if (forced) return forced;
        const options = {
          title: "Export images",
          buttonLabel: "Export images",
          message: `The images go in a new folder named “${folderName}”.`,
          properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">
        };
        const window = getWindow();
        const choice = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
        const folder = choice.filePaths[0];
        if (choice.canceled || !folder) return null;
        return folder;
      },
      transcode: (bytes) => {
        const image = nativeImage.createFromBuffer(Buffer.from(bytes));
        return image.isEmpty() ? null : image.toJPEG(90);
      }
    });
  });

  /* ------------------------------------------------------- Markdown folder (T014-U) */

  // One host service per open library, so capture sequences and consent currency survive across calls.
  const folderHosts = new WeakMap<Library, MarkdownFolderHostService>();
  const folderHostFor = (library: Library): MarkdownFolderHostService => {
    let host = folderHosts.get(library);
    if (!host) {
      host = new MarkdownFolderHostService({ libraryRoot: library.root, storage: library.libraryPort });
      folderHosts.set(library, host);
    }
    return host;
  };
  // Strict input: a renderer-supplied destination or publication override is refused, never forwarded.
  const folderAttemptInput = z.object({ bookId: idSchema, attemptId: z.string().uuid() }).strict();
  const folderPublishInput = z
    .object({ bookId: idSchema, attemptId: z.string().uuid(), folderName: z.string().max(4096) })
    .strict();
  const folderWarnings = (warnings: ReadonlyArray<{ kind: "list" | "image-omission"; code: string; chapterId: string | null; selectedPosition: number | null; recordId: string | null }>) =>
    warnings.map((warning) => ({
      kind: warning.kind,
      code: warning.code,
      chapterId: warning.chapterId,
      selectedPosition: warning.selectedPosition,
      recordId: warning.recordId
    }));

  handle(IPC.books.exportMarkdownFolderCapture, async (payload) => {
    const bookId = idSchema.parse(payload);
    const host = folderHostFor(studio.requireLibrary());
    const result = await host.captureAttempt(bookId);
    if (result.status === "refused") return result;
    const { attempt } = result;
    return {
      status: "ready" as const,
      attemptId: attempt.attemptId,
      bookId: attempt.bookId,
      captureSequence: attempt.capture.captureSequence,
      consentDisclosure: attempt.capture.consentDisclosure,
      consentWording: attempt.capture.consentWording,
      policyLabel: attempt.capture.policyLabel,
      warnings: folderWarnings(attempt.plan.warnings),
      excludedLegacy: attempt.plan.excludedLegacy.map((entry) => ({
        position: entry.position,
        key: entry.key,
        keyIsFallback: entry.keyIsFallback,
        reason: entry.reason
      })),
      files: attempt.plan.files.map((file) => file.path),
      readingOrder: [...attempt.plan.readingOrder],
      suggestedFolderName: suggestMarkdownFolderName(attempt.bookTitle)
    };
  });

  handle(IPC.books.exportMarkdownFolderPublish, async (payload) => {
    const input = folderPublishInput.parse(payload);
    const host = folderHostFor(studio.requireLibrary());
    const attempt = host.getAttempt(input.attemptId);
    if (!attempt || attempt.bookId !== input.bookId) {
      throw new MarkdownFolderCaptureError(
        "attempt-not-found",
        "That collection is no longer available. Collect the book again before exporting."
      );
    }
    // The name is validated before the picker; the main process stays authoritative.
    const validated = validateMarkdownFolderName(input.folderName);
    if (!validated.ok) return { status: "name-invalid" as const, message: validated.message };
    const folderName = validated.name;
    // The parent comes from the native picker in the main process, never from the renderer.
    let destination: string;
    const forced = process.env.STUDIO_EXPORT_PATH;
    if (forced) {
      // A headless run cannot answer a dialog; it names the parent folder instead.
      destination = join(forced, folderName);
    } else {
      const options = {
        title: "Choose where to put the Markdown folder",
        buttonLabel: "Put folder here",
        message: `The folder “${folderName}” will be created in the folder you choose.`,
        properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">
      };
      const window = getWindow();
      const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      const parent = picked.filePaths[0];
      if (picked.canceled || !parent) return null;
      destination = join(parent, folderName);
    }
    const settlement = await host.publishAttempt(input.attemptId, destination);
    if (settlement.status === "published") {
      return {
        status: "published" as const,
        destinationPath: settlement.destinationPath,
        files: settlement.files,
        warnings: folderWarnings(settlement.warnings),
        ...(settlement.cleanupLeftover ? { cleanupLeftover: settlement.cleanupLeftover } : {})
      };
    }
    return settlement;
  });

  handle(IPC.books.exportMarkdownFolderCancel, async (payload) => {
    const input = folderAttemptInput.parse(payload);
    const host = folderHostFor(studio.requireLibrary());
    const attempt = host.getAttempt(input.attemptId);
    if (!attempt || attempt.bookId !== input.bookId) {
      throw new MarkdownFolderCaptureError(
        "attempt-not-found",
        "That collection is no longer available. Collect the book again before exporting."
      );
    }
    return host.requestCancel(input.attemptId);
  });

  /* ----------------------------------------------------------------- chapters */

  handle(IPC.chapters.create, async (payload) => {
    const input = z.object({ bookId: idSchema, title: z.string().max(400).optional() }).parse(payload);
    return studio.requireLibrary().createChapter(input.bookId, { title: input.title });
  });

  handle(IPC.chapters.save, async (payload) => {
    const input = saveInput.parse(payload);
    return studio.requireLibrary().saveChapter(input.bookId, input.chapterId, input.content, {
      baseVersion: input.baseVersion,
      baseHash: input.baseHash
    });
  });

  handle(IPC.chapters.updateMeta, async (payload) => {
    const input = z
      .object({
        bookId: idSchema,
        chapterId: idSchema,
        patch: metaPatch,
        expected: z.object({ baseVersion: versionInput, baseHash: hashInput })
      })
      .parse(payload);
    return studio
      .requireLibrary()
      .updateChapterMeta(input.bookId, input.chapterId, input.patch, input.expected);
  });

  handle(IPC.chapters.reorder, async (payload) => {
    const input = z
      .object({ bookId: idSchema, chapterId: idSchema, direction: z.enum(["up", "down"]) })
      .parse(payload);
    return studio.requireLibrary().reorderChapter(input.bookId, input.chapterId, input.direction);
  });

  handle(IPC.chapters.move, async (payload) => {
    const input = z
      .object({ bookId: idSchema, chapterId: idSchema, targetIndex: z.number().int().min(0).max(10_000) })
      .parse(payload);
    return studio.requireLibrary().moveChapterTo(input.bookId, input.chapterId, input.targetIndex);
  });

  handle(IPC.chapters.delete, async (payload) => {
    const input = z.object({ bookId: idSchema, chapterId: idSchema }).parse(payload);
    await studio.requireLibrary().deleteChapter(input.bookId, input.chapterId);
    studio.drafts.clear(input.bookId, input.chapterId);
    return null;
  });

  /* ---------------------------------------------------------------- conflicts */

  handle(IPC.conflicts.list, async (payload) => studio.requireLibrary().listConflicts(idSchema.parse(payload)));

  handle(IPC.conflicts.reveal, async (payload) => {
    const input = z.object({ bookId: idSchema, savedAs: z.string().min(1).max(1024) }).parse(payload);
    const library = studio.requireLibrary();
    const target = safeJoin(library.root, input.savedAs);
    shell.showItemInFolder(target);
    return null;
  });

  /* ------------------------------------------------------------------- drafts */

  handle(IPC.drafts.set, async (payload) => {
    studio.drafts.set(saveInput.parse(payload));
    return null;
  });

  handle(IPC.drafts.clear, async (payload) => {
    const input = z.object({ bookId: idSchema, chapterId: idSchema }).parse(payload);
    studio.drafts.clear(input.bookId, input.chapterId);
    return null;
  });

  handle(IPC.drafts.flushed, async (payload) => {
    studio.drafts.answered(z.string().min(1).max(80).parse(payload));
    return null;
  });

  /* ----------------------------------------------------------------- recovery */

  // Kept words live in the profile, never in the library; ids are checked and the store builds the paths.
  handle(IPC.recovery.list, async (payload) => studio.recovery.list(idSchema.parse(payload)));

  handle(IPC.recovery.restore, async (payload) =>
    restoreKept(studio.recovery, studio.requireLibrary(), recoveryIdSchema.parse(payload))
  );

  handle(IPC.recovery.discard, async (payload) => {
    await studio.recovery.remove(recoveryIdSchema.parse(payload));
    return null;
  });

  /* --------------------------------------------------------------------- sync */

  const sync = new SyncService(studio, settings);

  handle(IPC.sync.check, async () => sync.check());

  handle(IPC.sync.accept, async (payload) => {
    const paths = z.array(z.string().min(1).max(500)).max(500).parse(payload);
    return sync.accept(paths);
  });

  handle(IPC.sync.keepMine, async (payload) => {
    const input = z.object({ bookId: idSchema, chapterId: idSchema }).parse(payload);
    return sync.keepMine(input.bookId, input.chapterId);
  });

  handle(IPC.sync.discardDraft, async (payload) => {
    const input = z.object({ bookId: idSchema, chapterId: idSchema }).parse(payload);
    sync.discardDraft(input.bookId, input.chapterId);
    return null;
  });

  const syncSettings = (): SyncSettings => ({
    checkIntervalMinutes: settings.get().syncCheckIntervalMinutes ?? DEFAULT_SYNC_CHECK_INTERVAL_MINUTES,
    lastScanAt: settings.get().lastSyncScanAt ?? null
  });

  handle(IPC.sync.settings, async () => syncSettings());

  handle(IPC.sync.updateSettings, async (payload) => {
    const patch = z.object({ checkIntervalMinutes: z.number().min(1).max(1440).optional() }).parse(payload);
    if (patch.checkIntervalMinutes !== undefined) {
      await settings.update({ syncCheckIntervalMinutes: patch.checkIntervalMinutes });
    }
    return syncSettings();
  });

  /* --------------------------------------------------------------- providers */

  handle(IPC.providers.list, () => PROVIDER_LIST);

  handle(IPC.providers.models, async (payload) => providers.models(connectionId.parse(payload)));

  handle(IPC.providers.addModel, async (payload) => {
    const input = z.object({ connectionId, modelId: z.string().min(1).max(200) }).parse(payload);
    return providers.addModel(input.connectionId, input.modelId);
  });

  /* ------------------------------------------------------------- connections */

  handle(IPC.connections.list, async () => providers.list());

  handle(IPC.connections.available, async () => providers.available());

  handle(IPC.connections.status, async () => providers.status());

  handle(IPC.connections.check, async () => providers.check());

  handle(IPC.connections.addKey, async (payload) => {
    const input = z
      .object({
        provider: providerIdSchema,
        secret: z.string().min(8).max(4096),
        label: z.string().max(80).optional(),
        baseUrl: z.string().max(500).optional()
      })
      .parse(payload);
    return providers.addKey(input);
  });

  handle(IPC.connections.startOpenRouter, async () => providers.startOpenRouter());

  handle(IPC.connections.cancelOpenRouter, async () => {
    providers.cancelOpenRouter();
    return null;
  });

  handle(IPC.connections.remove, async (payload) => {
    // Removing a connection invalidates every pinned route; bump before the removal is visible.
    voiceRequests?.bumpRoutes();
    await providers.remove(connectionId.parse(payload));
    return null;
  });

  handle(IPC.connections.test, async (payload) => providers.test(connectionId.parse(payload)));

  /* --------------------------------------------------------------------- usage */

  handle(IPC.usage.summary, async (payload) => {
    const bookId = idSchema.parse(payload);
    return new UsageStore(() => studio.library?.root ?? null).summary(bookId);
  });

  /* -------------------------------------------------------------------- agent */

  /**
   * The book's spending hooks evaluated against its usage log. Every warning is display-only:
   * nothing here blocks, refuses or retries a turn; enforcement waits on D-116.
   */
  const spendStatus = (
    agent: { perTurnCeilingUsd?: number | null; monthlyWarningUsd?: number | null },
    records: UsageRecord[]
  ): SpendingStatus => {
    const perTurnCeilingUsd = agent.perTurnCeilingUsd ?? null;
    const monthlyWarningUsd = agent.monthlyWarningUsd ?? null;
    const month = monthlySpend(records, new Date());
    const last = records.at(-1) ?? null;
    return {
      perTurnCeilingUsd,
      monthlyWarningUsd,
      monthToDateUsd: month.totalUsd,
      monthUnknownCostTurns: month.unknownCostTurns,
      lastTurnWarning: last ? turnCostWarning(last, perTurnCeilingUsd) : null,
      monthlyWarning: monthlyWarning(month, monthlyWarningUsd)
    };
  };

  /** Everything the app shows about a book's agent. */
  const agentStatus = async (bookId: string): Promise<AgentStatus> => {
    const library = studio.library;
    if (!library) throw new ProviderError("invalid-request", "No library is open in the studio.");
    const { book } = await library.readBook(bookId);
    const disabled = new Set(book.settings?.agent?.disabledTools ?? []);
    const catalog = await toolsBridge.catalog();
    const root = library.root;
    const usage = await new UsageStore(() => root).read(bookId);
    const cache = summarizeCache(
      usage.map((record) => ({
        cachedInputTokens: record.cachedInputTokens,
        inputTokens: record.inputTokens,
        // A provider that does not report a cache says so; that is "not reported", not "no cache"
        // (D-147).
        reported: record.cacheReported === true
      }))
    );
    const skills = await readBookSkills(root, bookId, true);
    const metrics = await new MetricsStore(() => root).summary(bookId);
    const counts = new Map(metrics.tools.map((tool) => [tool.name, tool]));
    return {
      tools: catalog.map((tool) => {
        const count = counts.get(tool.name);
        return {
          name: tool.name,
          description: tool.description,
          tier: tool.tier,
          enabled: !disabled.has(tool.name),
          calls: count?.calls ?? 0,
          successes: count?.successes ?? 0,
          failures: count?.failures ?? 0,
          successRate: count?.successRate ?? 0
        };
      }),
      toolTotals: metrics,
      tone: book.settings?.agent?.tone ?? "",
      answerLength: book.settings?.agent?.answerLength ?? "standard",
      spending: spendStatus(book.settings?.agent ?? {}, usage),
      skills: {
        present: skills !== null,
        enabled: book.settings?.agent?.skillsEnabled !== false,
        characters: skills?.text.length ?? 0
      },
      cache: { ...cache, mode: book.settings?.cache?.prefixMode ?? "auto" },
      plugins: await pluginStatus()
    };
  };

  handle(IPC.agent.status, async (payload) => agentStatus(idSchema.parse(payload)));

  handle(IPC.agent.setSettings, async (payload) => {
    const input = z
      .object({
        bookId: idSchema,
        patch: z.object({
          disabledTools: z.array(z.string().min(2).max(60)).max(64).optional(),
          skillsEnabled: z.boolean().optional(),
          tone: z.string().max(500).optional(),
          answerLength: z.enum(ANSWER_LENGTHS).optional(),
          perTurnCeilingUsd: z.number().positive().finite().nullable().optional(),
          monthlyWarningUsd: z.number().positive().finite().nullable().optional(),
          cachePrefixMode: z.enum(["off", "auto"]).optional()
        })
      })
      .parse(payload);
    const library = studio.requireLibrary();
    const { book } = await library.readBook(input.bookId);
    const agent = { ...book.settings.agent };
    const cache = { ...book.settings.cache };
    if (input.patch.disabledTools) agent.disabledTools = [...new Set(input.patch.disabledTools)];
    if (input.patch.skillsEnabled !== undefined) agent.skillsEnabled = input.patch.skillsEnabled;
    if (input.patch.tone !== undefined) agent.tone = input.patch.tone;
    if (input.patch.answerLength !== undefined) agent.answerLength = input.patch.answerLength;
    if (input.patch.perTurnCeilingUsd !== undefined) agent.perTurnCeilingUsd = input.patch.perTurnCeilingUsd;
    if (input.patch.monthlyWarningUsd !== undefined) agent.monthlyWarningUsd = input.patch.monthlyWarningUsd;
    if (input.patch.cachePrefixMode) cache.prefixMode = input.patch.cachePrefixMode;
    // Merged against the settings just read, so a format change made in between is kept.
    const saved = await library.editBook(input.bookId, { settings: { from: book.settings, to: { ...book.settings, agent, cache } } });
    if (saved.status === "conflict") {
      // The other writer's value stays in force, so say so instead of answering as if the change took.
      throw new LibraryError(
        "io",
        `The agent settings changed on disk while you were editing, so your version was kept as a separate copy (${saved.savedAs}) instead of overwriting the change. Reopen the settings to see what is saved.`
      );
    }
    return agentStatus(input.bookId);
  });

  handle(IPC.agent.glassesUrl, () => getBackend()?.glassesUrl ?? null);

  handle(IPC.agent.ambient, async (payload) => {
    // A bare book id, or the book and the chapter the author has open, so "where you are" is that one.
    const { bookId, chapterId } = z
      .union([idSchema.transform((id) => ({ bookId: id, chapterId: null })), ambientRequestSchema])
      .parse(payload);
    return new AmbientService(() => studio.library, isWorking).status(bookId, chapterId);
  });

  handle(IPC.agent.bridge, () => bridgeStatus());

  handle(IPC.agent.setBridge, async (payload) => {
    const enabled = z.boolean().parse(payload);
    if (enabled) {
      const addresses = localAddresses();
      const chosen = addresses[0];
      if (!chosen) {
        throw new ProviderError(
          "invalid-request",
          "This computer has no local network address, so there is nothing for a phone to reach."
        );
      }
      await bridge.start(chosen);
    } else {
      await bridge.stop();
    }
    return bridgeStatus();
  });

  handle(IPC.agent.choosePluginFolder, async () => {
    const window = getWindow();
    const options = {
      title: "Choose a plugin folder",
      buttonLabel: "Use this folder",
      properties: ["openDirectory"] as Array<"openDirectory">
    };
    const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const folder = picked.filePaths[0];
    if (picked.canceled || !folder) return null;
    return folder;
  });

  handle(IPC.agent.setPluginFolder, async (payload) => {
    const folder = payload === null ? null : z.string().min(1).max(4096).parse(payload);
    const problem = folder ? validatePluginFolder(folder) : null;
    if (problem) throw new ProviderError("invalid-request", problem);
    await settings.update({ pluginFolder: folder });
    return pluginStatus();
  });

  /* --------------------------------------------------------------------- voice */

  handle(IPC.voice.settings, () => settings.voicePreferences());

  // Serialize validation with the corresponding write: an overlapping update must not restore
  // an unavailable selection that an earlier update just cleared.
  let pendingVoiceSettingsSave: Promise<void> = Promise.resolve();
  handle(IPC.voice.updateSettings, async (payload) => {
    const preferences = voicePreferencesSchema.parse(payload);
    if (!isValidStoredVoicePreferences(preferences)) {
      throw new ProviderError("invalid-request", "Choose a supported transcription model and speaking voice in Settings.");
    }
    const save = pendingVoiceSettingsSave.then(async () => {
      const connected = await providers.list();
      const previous = settings.voicePreferences();
      const validateConnection = (
        connectionId: string | null,
        model: string | null,
        kind: "transcription" | "speaking",
        unchanged: boolean,
        voice?: string | null
      ): void => {
        if (connectionId === null) return;
        const connection = connected.find((entry) => entry.id === connectionId);
        if (!connection) {
          // Keep an already-saved stale choice only while repairing the other choice. Requests
          // independently revalidate it and stop before sending; it is not a new selection.
          if (unchanged) return;
          throw new ProviderError("not-found", "That voice connection is no longer available. Choose another in Settings.");
        }
        const valid = kind === "transcription"
          ? speechModels(connection.provider).some((choice) => choice.id === model)
          : ttsModels(connection.provider).some((choice) => choice.id === model && choice.voices.includes(voice ?? ""));
        if (!valid && !unchanged) {
          throw new ProviderError(
            "invalid-request",
            kind === "transcription"
              ? "That connection does not support the selected transcription model. Choose another model in Settings."
              : "That connection does not support the selected model and voice. Choose another voice in Settings."
          );
        }
      };
      validateConnection(
        preferences.transcription.connectionId,
        preferences.transcription.model,
        "transcription",
        preferences.transcription.connectionId === previous.transcription.connectionId &&
          preferences.transcription.model === previous.transcription.model
      );
      validateConnection(
        preferences.speaking.connectionId,
        preferences.speaking.model,
        "speaking",
        preferences.speaking.connectionId === previous.speaking.connectionId &&
          preferences.speaking.model === previous.speaking.model &&
          preferences.speaking.voice === previous.speaking.voice,
        preferences.speaking.voice
      );
      // Every voice-settings write invalidates any pinned route, even an A→B→A round trip.
      voiceRequests?.bumpRoutes();
      await settings.update({ voicePreferences: preferences });
      return preferences;
    });
    pendingVoiceSettingsSave = save.then(() => {}, () => {});
    return save;
  });

  handle(IPC.voice.connections, () => voice.connections());

  const voiceInput = z.object({
    rendererRequestId: rendererVoiceRequestIdInput,
    audio: z.union([z.instanceof(ArrayBuffer), z.instanceof(Uint8Array)]),
    expectedSelection: z.object({
      connectionId: connectionIdSchema,
      model: z.string().min(1).max(200)
    }).strict(),
    languageBias: z.array(z.string().trim().min(1).max(40)).max(4).optional(),
    keywords: z.array(z.string().trim().min(1).max(80)).max(50).optional()
  }).strict();

  const voiceOperationInput = z.object({
    operationId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
  }).strict();

  handleVoice(IPC.voice.transcribe, async (owner, payload): Promise<VoiceTranscriptionOutcome> => {
    const input = voiceInput.parse(payload);
    if (!owner) {
      const message = "This voice request did not come from the studio window. Nothing was sent.";
      return { status: "refusal", message, receipt: null };
    }
    const wav = inspectWav(new Uint8Array(input.audio));
    if (!wav.ok) return { status: "refusal", message: wav.reason, receipt: null };
    if (!voiceRequests) {
      return { status: "refusal", message: "Voice requests are not available in this build.", receipt: null };
    }
    const reservation = voiceRequests.reserve("stt", 1, owner.windowId, input.expectedSelection, input.rendererRequestId);
    if (!reservation) {
      return { status: "refusal", message: VOICE_BUSY_MESSAGE, receipt: null };
    }
    const begun = await voiceRequests.begin(reservation, input.expectedSelection);
    if (!begun.ok) {
      return { status: begun.status, message: begun.message, receipt: begun.receipt };
    }
    try {
      const outcome = await voice.transcribe({
        audio: new Uint8Array(input.audio),
        ...(input.languageBias?.length ? { languageBias: input.languageBias } : {}),
        ...(input.keywords?.length ? { keywords: input.keywords } : {})
      }, begun.scope);
      if (outcome.receipt) voiceRequests.emitSettled(owner.windowId, outcome.receipt);
      return outcome;
    } catch (error) {
      console.error("[voice] transcription failed:", redact(error instanceof Error ? error.message : String(error)));
      const receipt = begun.scope.failUnexpected();
      if (receipt) voiceRequests.emitSettled(owner.windowId, receipt);
      const outcome: VoiceTranscriptionOutcome = {
        status: "failure",
        message: "The voice request failed unexpectedly.",
        receipt
      };
      return outcome;
    }
  });

  handle(IPC.voice.speakers, async (): Promise<VoiceSpeakers> => {
    const selected = settings.voicePreferences().speaking;
    if (!selected.connectionId || !selected.model || !selected.voice) {
      return {
        available: false,
        selected: false,
        unavailable: false,
        connectionId: null,
        connectionLabel: null,
        model: null,
        voice: null,
        voices: []
      };
    }
    const connection = (await providers.list()).find((entry) => entry.id === selected.connectionId);
    const capability = connection ? ttsCapability(connection.provider, undefined, selected.model) : null;
    const available = capability?.voices.includes(selected.voice) ?? false;
    return {
      available,
      selected: true,
      unavailable: !available,
      connectionId: selected.connectionId,
      connectionLabel: connection?.label ?? null,
      model: selected.model,
      voice: selected.voice,
      voices: capability ? [...capability.voices] : []
    };
  });

  handleVoice(IPC.voice.speak, async (owner, payload): Promise<VoiceSpokenOutcome> => {
    const input = speakInput.parse(payload);
    if (!owner) {
      const message = "This voice request did not come from the studio window. Nothing was sent.";
      return { status: "refusal", message, receipt: null };
    }
    const trimmed = input.text.trim();
    const parts = trimmed.length === 0 ? [] : chunkForSpeech(trimmed);
    if (parts.length === 0) {
      return { status: "refusal", message: "There is nothing to say.", receipt: null };
    }
    if (parts.length > 256) {
      return {
        status: "refusal",
        message: "That text is too long to speak in one request. Split it and try again.",
        receipt: null
      };
    }
    if (!voiceRequests) {
      return { status: "refusal", message: "Voice requests are not available in this build.", receipt: null };
    }
    const reservation = voiceRequests.reserve("tts", parts.length, owner.windowId, undefined, input.rendererRequestId);
    if (!reservation) {
      return { status: "refusal", message: VOICE_BUSY_MESSAGE, receipt: null };
    }
    const begun = await voiceRequests.begin(reservation);
    if (!begun.ok) {
      return { status: begun.status, message: begun.message, receipt: begun.receipt };
    }
    try {
      const outcome = await speech.speak({
        text: trimmed,
        ...(input.speed !== undefined ? { speed: input.speed } : {})
      }, begun.scope);
      if (outcome.receipt) voiceRequests.emitSettled(owner.windowId, outcome.receipt);
      return outcome;
    } catch (error) {
      console.error("[voice] speaking failed:", redact(error instanceof Error ? error.message : String(error)));
      const receipt = begun.scope.failUnexpected();
      if (receipt) voiceRequests.emitSettled(owner.windowId, receipt);
      const outcome: VoiceSpokenOutcome = {
        status: "failure",
        message: "The voice request failed unexpectedly.",
        receipt
      };
      return outcome;
    }
  });

  handleVoice(IPC.voice.cancel, (owner, payload) => {
    const input = voiceCancelInput.parse(payload);
    if (!owner) {
      return { operationId: input.operationId, accepted: false, abortedLocally: false, released: false };
    }
    if (voiceRequests) {
      return voiceRequests.cancel(owner.windowId, input.operationId, input.reason);
    }
    if (!voiceCancelRegistry) {
      return { operationId: input.operationId, accepted: false, abortedLocally: false, released: false };
    }
    return input.reason === undefined
      ? voiceCancelRegistry.cancel(input.operationId)
      : voiceCancelRegistry.cancel(input.operationId, input.reason);
  });

  handleVoice(IPC.voice.operation, (owner, payload) => {
    const input = voiceOperationInput.parse(payload);
    if (!owner || !voiceRequests) return null;
    return voiceRequests.operation(owner.windowId, input.operationId);
  });

  /* -------------------------------------------------------------------- images */

  handle(IPC.images.list, async (payload) => {
    const bookId = idSchema.parse(payload);
    return studio.requireLibrary().listImages(bookId);
  });

  handle(IPC.images.read, async (payload) => {
    const input = z.object({ bookId: idSchema, imageId: imageIdSchema }).parse(payload);
    const stored = await studio.requireLibrary().readImage(input.bookId, input.imageId);
    if (!stored) return null;
    return {
      record: stored.record,
      dataUrl: `data:${stored.record.mimeType};base64,${Buffer.from(stored.bytes).toString("base64")}`
    };
  });

  const imageGenerateInput = z.object({
    bookId: idSchema,
    chapterId: idSchema.optional(),
    connectionId: connectionId.optional(),
    prompt: z.string().trim().min(1).max(4_000),
    size: z.enum(IMAGE_SIZES).optional()
  });

  handle(IPC.images.generate, async (payload) => {
    const input = imageGenerateInput.parse(payload);
    const generated = await images.generate({
      ...(input.connectionId ? { connectionId: input.connectionId } : {}),
      prompt: input.prompt,
      ...(input.size ? { size: input.size } : {})
    });
    const library = studio.requireLibrary();
    const record = await library.addImage(input.bookId, {
      bytes: generated.bytes,
      kind: "chapter",
      prompt: input.prompt,
      provider: "meta",
      model: generated.model,
      size: generated.size,
      source: "generated",
      costUsd: generated.costUsd
    });
    return input.chapterId ? library.attachImage(input.bookId, record.id, input.chapterId) : record;
  });

  handle(IPC.images.attach, async (payload) => {
    const input = z
      .object({ bookId: idSchema, imageId: imageIdSchema, chapterId: idSchema })
      .parse(payload);
    return studio.requireLibrary().attachImage(input.bookId, input.imageId, input.chapterId);
  });

  handle(IPC.images.remove, async (payload) => {
    const input = z.object({ bookId: idSchema, imageId: imageIdSchema }).parse(payload);
    await studio.requireLibrary().removeImage(input.bookId, input.imageId);
    return null;
  });

  /* --------------------------------------------------------------------- agent */

  const agentInput = z.object({
    bookId: idSchema,
    chapterId: idSchema.nullable().optional(),
    prompt: z.string().min(1).max(50_000),
    mode: agentModeSchema,
    guidance: agentGuidanceTextSchema.optional(),
    plan: agentPlanTurnRefSchema.optional(),
    planProposal: z.boolean().optional(),
    threadId: idSchema.nullable().optional(),
    background: z.boolean().optional(),
    model: z
      .object({
        connectionId: z.string().min(1).max(200),
        modelId: z.string().min(1).max(200)
      })
      .optional(),
    history: z
      .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(100_000) }))
      .max(40)
      .optional()
  });

  handle(IPC.agent.start, async (payload) => agent.start(agentInput.parse(payload)));

  handle(IPC.agent.stop, async (payload) => agent.stop(z.string().min(1).max(80).parse(payload)));

  handle(IPC.agent.cancelPlan, async (payload) => {
    const input = z
      .object({ bookId: idSchema, threadId: idSchema, planId: z.string().min(1).max(200) })
      .parse(payload);
    return agent.cancelPlan(input.bookId, input.threadId, input.planId);
  });

  handle(IPC.agent.refreshPlanGuidance, async (payload) => {
    const input = z
      .object({
        bookId: idSchema,
        threadId: idSchema,
        planId: z
          .string()
          .min(1)
          .max(200)
          .refine((value) => value.trim().length > 0, "empty plan id"),
        revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        // Transport ceiling only. The 2,000 author-facing bound is enforced in the runtime with the
        // exact sentence, so a direct over-bound call is refused, never truncated.
        guidance: z.string().max(50_000)
      })
      .strict()
      .parse(payload);
    return agent.refreshPlanGuidance(
      input.bookId,
      input.threadId,
      input.planId,
      input.revision,
      input.guidance
    );
  });

  handle(IPC.agent.undoLast, async (payload) => {
    const input = z.object({ bookId: idSchema, turnId: z.string().min(1).max(80).optional() }).parse(payload);
    // A named turn is undone only while it owns the newest checkpoint; no name takes the newest.
    return input.turnId ? agent.undoLast(input.bookId, input.turnId) : agent.undoLast(input.bookId);
  });

  handle(IPC.agent.approve, async (payload) => {
    const input = z
      .object({
        turnId: z.string().min(1).max(80),
        approvalId: z.string().min(1).max(200),
        approved: z.boolean()
      })
      .parse(payload);
    return agent.approve(input.turnId, input.approvalId, input.approved);
  });

  handle(IPC.agent.threads.list, async (payload) => studio.requireLibrary().threads.list(idSchema.parse(payload)));

  handle(IPC.agent.threads.read, async (payload) => {
    const input = z.object({ bookId: idSchema, threadId: idSchema }).parse(payload);
    return agent.readThread(input.bookId, input.threadId);
  });

  handle(IPC.agent.threads.rename, async (payload) => {
    const input = z
      .object({ bookId: idSchema, threadId: idSchema, title: z.string().trim().min(1).max(200) })
      .parse(payload);
    return studio.requireLibrary().threads.rename(input.bookId, input.threadId, input.title);
  });

  handle(IPC.agent.threads.remove, async (payload) => {
    const input = z.object({ bookId: idSchema, threadId: idSchema }).parse(payload);
    await studio.requireLibrary().threads.remove(input.bookId, input.threadId);
    return null;
  });

  handle(IPC.agent.threads.fork, async (payload) => {
    const input = z
      .object({ bookId: idSchema, threadId: idSchema, turnId: z.string().min(1).max(80) })
      .parse(payload);
    return studio.requireLibrary().threads.fork(input.bookId, input.threadId, input.turnId);
  });
}
