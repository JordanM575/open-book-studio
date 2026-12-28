import type { LibraryPath } from "./path";

export type { LibraryPath } from "./path";

/**
 * Target-neutral storage boundary for a library.
 *
 * Paths are library-relative segments, never host paths. The caller validates them before
 * use, and adapters validate again at their boundary. A committed write must not expose a
 * partial file if the adapter reports failure.
 */
export interface LibraryFileSnapshot {
  /** Exact raw file bytes. Manuscript text is not normalized by the storage adapter. */
  bytes: Uint8Array;
  /** SHA-256 of the exact raw bytes, lowercase hexadecimal. */
  sha256: string;
  /** Creation time when the platform reports one. */
  createdAt: string | null;
  modifiedAt: string | null;
}

export type FileExpectation =
  /** The file must not exist yet. */
  | { kind: "absent" }
  /** The file's current bytes must have this hash. */
  | { kind: "sha256"; value: string }
  /** Replace whatever is there (derived files such as the catalog). */
  | { kind: "any" };

export type CommitFileResult =
  | { status: "written"; snapshot: LibraryFileSnapshot }
  | { status: "changed"; current: LibraryFileSnapshot | null;
      /** Publication happened before the readback differed. Checked sidecars must not retry or relabel this as a prepublication race. */
      publication?: "uncertain" };

export type LibraryEntry = { name: string; kind: "file" | "directory" };
export type LibraryInspectedEntry = LibraryEntry | { name: string; kind: "unsupported" };

export interface LibraryDeviceInfo {
  id: string;
  name: string;
  createdAt: string;
}

/**
 * Primitive operations only. Library policy, schema checks, save conflicts, trash and
 * catalog rebuilding live above this port in the shared library service.
 */
/**
 * The checked write seam for core stores that own a file layout beside the manuscript
 * (conversations today; workflow or review records when their schemas land).
 *
 * `withBook` runs the whole read-modify-write inside the same per-book queue as chapter saves.
 * `commitFile` is the library's journal-aware checked commit and must be called while holding that
 * queue. A trusted synchronous `beforePort` guard is checked after asynchronous journal planning and
 * immediately before the storage port call; it is not a cross-file or cross-device transaction.
 * `moveFile` is a plain atomic move; the caller records the move in the sync journal. There is
 * no second queue and no unchecked overwrite: a store that needs one of these must be handed them by
 * `LibraryService`, never open its own writer.
 */
export interface LibraryWriteHost {
  withBook<T>(bookId: string, work: () => Promise<T>): Promise<T>;
  commitFile(path: LibraryPath, bytes: Uint8Array, expected: FileExpectation, beforePort?: () => boolean): Promise<CommitFileResult>;
  /** Genuine exclusive creation, journaled by the shared writer. No check-then-rename fallback. */
  createImmutableFile?(path: LibraryPath, bytes: Uint8Array, beforePort?: () => boolean): Promise<CommitFileResult>;
  moveFile(from: LibraryPath, to: LibraryPath): Promise<void>;
}

export interface LibraryPort {
  /**
   * Read exact bytes or refuse with `too-large`; never return a truncated snapshot. When maxBytes
   * is supplied, the adapter must enforce it during the actual read, not just with an earlier stat.
   * Production adapters also apply workflowReadLimit to workflow paths, including internal commit
   * reads, even when the caller does not supply an explicit limit.
   */
  readFile(path: LibraryPath, options?: { maxBytes: number }): Promise<LibraryFileSnapshot | null>;
  listDirectory(path: LibraryPath): Promise<LibraryEntry[]>;
  /** Metadata only: expose unsupported names without following them, for unavailable-file UI. */
  inspectDirectory?(path: LibraryPath): Promise<LibraryInspectedEntry[]>;
  stat(path: LibraryPath): Promise<{ size: number; createdAt: string | null; modifiedAt: string | null } | null>;
  /** Create a directory and any missing parents. Existing directories are not an error. */
  ensureDirectory(path: LibraryPath): Promise<void>;
  commitFile(path: LibraryPath, bytes: Uint8Array, expected: FileExpectation): Promise<CommitFileResult>;
  /**
   * Create an immutable file with genuine no-replace semantics, or return `changed` with the
   * current snapshot when it already exists. Implementations must create exclusively (for
   * example an exclusive-create open) and must not check for absence and then rename over the
   * destination. Adapters that cannot guarantee this leave the method unimplemented, and
   * callers that require it refuse rather than degrading to a check-then-rename commit.
   */
  createImmutableFile?(path: LibraryPath, bytes: Uint8Array): Promise<CommitFileResult>;
  moveFile(from: LibraryPath, to: LibraryPath): Promise<void>;
  /**
   * Move an entire directory tree. The destination must not exist. Whether readers see
   * either the old location or the new one — never a partial tree — depends on the
   * adapter: a same-filesystem rename publishes atomically, while a copy fallback does
   * not. Publication-critical callers (spec 029 imports) must use only adapters whose
   * atomic publication has passed conformance; a cross-device staging move is refused
   * with `unsupported` instead of copying file by file.
   */
  moveDirectory(from: LibraryPath, to: LibraryPath): Promise<void>;
  removeFile(path: LibraryPath): Promise<void>;
  /**
   * Remove a directory tree and everything under it. This exists for unpublished
   * staging cleanup (an import that never became visible); it must not be used to
   * delete author-visible books, which retire through trash instead.
   */
  removeDirectory(path: LibraryPath): Promise<void>;
  /** Notifications are advisory; callers still compare versions and hashes before saving. */
  watch?(path: LibraryPath, onChange: (changedPath: LibraryPath) => void): () => void;
  deviceInfo(): Promise<LibraryDeviceInfo>;
}

/** Runtime primitives are injected so shared policy does not import node:crypto or DOM APIs. */
export interface LibraryRuntime {
  now(): string;
  newId(prefix: string): string;
  sha256(bytes: Uint8Array): Promise<string>;
}

/** A store and its platform services are constructed together by the host adapter. */
export interface LibraryEnvironment {
  storage: LibraryPort;
  runtime: LibraryRuntime;
}
