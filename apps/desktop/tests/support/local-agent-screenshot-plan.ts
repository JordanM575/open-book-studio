/**
 * Local Agent screenshot launch shape, test-only. No credential, network, launch or dispatch.
 * The returned shape is not an authority grant; a separately qualified native owner must
 * recheck it before the child touches settings, locks, keychain, or provider transport.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import {
  LOCAL_LIVE_FIXTURE_BOOK_JSON, LOCAL_LIVE_FIXTURE_CHAPTER_MD,
  LOCAL_LIVE_FIXTURE_MANIFEST, LOCAL_LIVE_FIXTURE_MANIFEST_SHA256
} from "./local-live-agent-shape";

const BOOK = "book_localagentqa";
const FIXTURE_PREFIX = "studio-local-agent-shot-";
const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const SIZE = "1440x900";
const MAX_BUILD_FILES = 4096;
const MAX_BUILD_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_RUNTIME_ENTRIES = 200_000;
const MAX_RUNTIME_BYTES = 8 * 1024 * 1024 * 1024;
export const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

export interface LocalBuildPin {
  readonly sourceRoot: string;
  readonly commit: string;
  readonly tree: string;
  readonly version: string;
  readonly renderedCommit: string;
  readonly buildOutputSha256: string;
  readonly lockSha256: string;
  readonly runtimeClosureSha256: string;
  readonly electronExecutable: string;
  readonly electronSha256: string;
}

export interface LocalLaunchShape {
  readonly profile: string;
  readonly libraryRoot: string;
  readonly appDir: string;
  readonly electronExecutable: string;
  readonly env: Readonly<Record<string, string>>;
  readonly build: Readonly<LocalBuildPin>;
  readonly authorManifestSha256: string;
  readonly workspaceScope: string;
  readonly buildScope: string;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Local Agent screenshot launch shape refused.");
}

function uid(): number {
  const value = process.getuid?.();
  check(value !== undefined);
  return value;
}

function safeDirectory(path: string, mode?: number): void {
  check(isAbsolute(path) && realpathSync(path) === path);
  const info = lstatSync(path);
  check(info.isDirectory() && info.uid === uid() && (mode === undefined || (info.mode & 0o777) === mode));
}

function inventory(path: string, entries: string[]): void {
  check(JSON.stringify(readdirSync(path).sort()) === JSON.stringify([...entries].sort()));
}

function digestFile(path: string, maxBytes: number, privateFile = false, allowHardLinks = false): { sha256: string; size: number } {
  check(isAbsolute(path) && realpathSync(path) === path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    check(before.isFile() && before.uid === uid() && (allowHardLinks ? before.nlink > 0 : before.nlink === 1) &&
      before.size >= 0 && before.size <= maxBytes &&
      (!privateFile || (before.mode & 0o777) === 0o600));
    const hash = createHash("sha256");
    const chunk = Buffer.alloc(64 * 1024);
    let size = 0;
    for (;;) {
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (!count) break;
      size += count;
      check(size <= before.size);
      hash.update(chunk.subarray(0, count));
    }
    const after = fstatSync(fd);
    check(size === before.size && before.dev === after.dev && before.ino === after.ino &&
      before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs);
    return { sha256: hash.digest("hex"), size };
  } finally {
    closeSync(fd);
  }
}

function exactPrivateFile(path: string, expected: string): string {
  const valid = digestFile(path, Buffer.byteLength(expected), true);
  check(valid.size === Buffer.byteLength(expected) && valid.sha256 === sha256(expected));
  return valid.sha256;
}

/** Read only an exact private synthetic fixture, never an arbitrary existing user profile. */
export function inspectLocalScreenshotFixture(scratch: string): { shapeMatched: boolean; dispatchAllowed: false } {
  try {
    const tmp = realpathSync(tmpdir());
    check(dirname(scratch) === tmp && basename(scratch).startsWith(FIXTURE_PREFIX));
    safeDirectory(scratch, 0o700);
    const profile = join(scratch, "profile");
    const libraryRoot = join(scratch, "library");
    const books = join(libraryRoot, "books");
    const book = join(books, BOOK);
    const chapters = join(book, "chapters");
    for (const path of [profile, libraryRoot, books, book, chapters]) safeDirectory(path, 0o700);
    inventory(scratch, ["profile", "library"]);
    inventory(profile, ["studio.json"]);
    inventory(libraryRoot, ["books"]);
    inventory(books, [BOOK]);
    inventory(book, ["book.json", "chapters"]);
    inventory(chapters, ["0001-the-light.md"]);
    exactPrivateFile(join(profile, "studio.json"), JSON.stringify({ libraryRoot }) + "\n");
    const observed = [
      { path: "book.json", sha256: exactPrivateFile(join(book, "book.json"), LOCAL_LIVE_FIXTURE_BOOK_JSON) },
      { path: "chapters/0001-the-light.md", sha256: exactPrivateFile(join(chapters, "0001-the-light.md"), LOCAL_LIVE_FIXTURE_CHAPTER_MD) }
    ];
    check(JSON.stringify(observed) === JSON.stringify(LOCAL_LIVE_FIXTURE_MANIFEST));
    check(sha256(JSON.stringify(observed)) === LOCAL_LIVE_FIXTURE_MANIFEST_SHA256);
    return { shapeMatched: true, dispatchAllowed: false };
  } catch {
    return { shapeMatched: false, dispatchAllowed: false };
  }
}

function copyLocalBuildPin(pin: LocalBuildPin): LocalBuildPin | null {
  try {
    const keys = ["sourceRoot", "commit", "tree", "version", "renderedCommit", "buildOutputSha256",
      "lockSha256", "runtimeClosureSha256", "electronExecutable", "electronSha256"] as const;
    if (!pin || (Object.getPrototypeOf(pin) !== Object.prototype && Object.getPrototypeOf(pin) !== null) ||
        Reflect.ownKeys(pin).length !== keys.length) return null;
    const values: Partial<Record<(typeof keys)[number], string>> = {};
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(pin, key);
      if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "string") return null;
      values[key] = descriptor.value;
    }
    const result = Object.freeze(values) as LocalBuildPin;
    if (!isAbsolute(result.sourceRoot) || !isAbsolute(result.electronExecutable) ||
        !HEX40.test(result.commit) || !HEX40.test(result.tree) || !HEX64.test(result.buildOutputSha256) ||
        !HEX64.test(result.lockSha256) || !HEX64.test(result.runtimeClosureSha256) ||
        !HEX64.test(result.electronSha256) || !/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(result.version) ||
        (result.renderedCommit !== result.commit && result.renderedCommit !== result.commit.slice(0, 12))) return null;
    return result;
  } catch { return null; }
}

export function localBuildPinShape(pin: LocalBuildPin): boolean {
  return copyLocalBuildPin(pin) !== null;
}

/** Host and driver bind the same opaque scope to the independently pinned actual build. */
export function localBuildScope(pin: LocalBuildPin): string {
  const checked = copyLocalBuildPin(pin);
  check(checked);
  return sha256(JSON.stringify([checked.commit, checked.tree, checked.version, checked.renderedCommit,
    checked.buildOutputSha256, checked.lockSha256, checked.runtimeClosureSha256, checked.electronSha256]));
}

function permittedLeaf(path: string): void {
  // Refuse potentially private configuration/credential material by name before any byte read.
  check(!/^(?:\.env(?:\.|$)|\.npmrc$|credentials\.json$|keychain(?:\.|$)|.*\.(?:pem|key|p12|pfx|keychain-db)$)/i.test(basename(path)));
}

function buildFingerprint(out: string): string {
  const rows: Array<{ path: string; sha256: string; size: number }> = [];
  let total = 0;
  const walk = (directory: string): void => {
    safeDirectory(directory);
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      permittedLeaf(path);
      const info = lstatSync(path);
      if (info.isDirectory()) { walk(path); continue; }
      check(info.isFile() && rows.length < MAX_BUILD_FILES);
      const entry = digestFile(path, MAX_BUILD_BYTES - total);
      total += entry.size;
      rows.push({ path: relative(out, path).split(sep).join("/"), ...entry });
    }
  };
  walk(out);
  rows.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  check(rows.some(r => r.path === "main/index.cjs") && rows.some(r => r.path.startsWith("renderer/")) &&
    rows.some(r => r.path.startsWith("preload/")));
  return sha256(JSON.stringify(rows));
}

/**
 * Conservative inventory of the complete installed dependency trees and their reachable workspace
 * links, rather than only the Electron executable/out directory. Every symlink is accounted for
 * and must resolve inside the sealed checkout's approved dependency/workspace roots. External,
 * broken, unsupported, oversized, or potentially private trees refuse rather than narrowing the
 * inventory. This is a byte-inventory shape; the native owner must additionally confine actual
 * runtime module/library loading to that closure and approved operating-system libraries.
 */
function runtimeFingerprint(root: string, executable: string): string {
  const workspaces = ["apps/desktop", "packages/app", "packages/core", "packages/ui"].map(path => join(root, path));
  const dependencyRoots = ["node_modules", "apps/node_modules", "apps/desktop/node_modules",
    "packages/node_modules", "packages/app/node_modules", "packages/core/node_modules", "packages/ui/node_modules"].map(path => join(root, path));
  const allowed = [...workspaces, ...dependencyRoots];
  const contained = (path: string) => allowed.some(base => path === base || path.startsWith(base + sep));
  type Row = { path: string; kind: "directory" | "symlink" | "file"; mode: number; target?: string; linkSha256?: string; sha256?: string; size?: number };
  const rows: Row[] = [];
  const seen = new Set<string>();
  const files = new Set<string>();
  let total = 0;
  const fromRoot = (path: string) => relative(root, path).split(sep).join("/");
  const walk = (path: string): void => {
    check(contained(path));
    permittedLeaf(path);
    if (seen.has(path)) return;
    seen.add(path);
    check(rows.length < MAX_RUNTIME_ENTRIES);
    const info = lstatSync(path);
    check(info.uid === uid());
    const mode = info.mode & 0o777;
    if (info.isSymbolicLink()) {
      const link = readlinkSync(path);
      const target = realpathSync(path);
      const after = lstatSync(path);
      check(contained(target) && info.dev === after.dev && info.ino === after.ino &&
        info.mtimeMs === after.mtimeMs && info.ctimeMs === after.ctimeMs && link === readlinkSync(path));
      rows.push({ path: fromRoot(path), kind: "symlink", mode, target: fromRoot(target), linkSha256: sha256(link) });
      walk(target);
      return;
    }
    check(realpathSync(path) === path);
    if (info.isDirectory()) {
      rows.push({ path: fromRoot(path), kind: "directory", mode });
      const entries = readdirSync(path).sort();
      for (const name of entries) walk(join(path, name));
      const after = lstatSync(path);
      check(info.dev === after.dev && info.ino === after.ino && info.mtimeMs === after.mtimeMs &&
        info.ctimeMs === after.ctimeMs && JSON.stringify(entries) === JSON.stringify(readdirSync(path).sort()));
      return;
    }
    check(info.isFile());
    const entry = digestFile(path, MAX_RUNTIME_BYTES - total, false, true);
    total += entry.size;
    files.add(path);
    rows.push({ path: fromRoot(path), kind: "file", mode, ...entry });
  };
  let installed = 0;
  for (const path of dependencyRoots) {
    try {
      lstatSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    walk(path);
    installed++;
  }
  check(installed > 0 && files.has(executable));
  rows.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  return sha256(JSON.stringify(rows));
}

/** Test-only dependency inventory shape. Never permits a launch or actual loading. */
export function inspectLocalRuntimeClosure(root: string, executable: string):
  { shapeMatched: true; dispatchAllowed: false; sha256: string } |
  { shapeMatched: false; dispatchAllowed: false } {
  try {
    safeDirectory(root);
    return { shapeMatched: true, dispatchAllowed: false, sha256: runtimeFingerprint(root, executable) };
  } catch {
    return { shapeMatched: false, dispatchAllowed: false };
  }
}

/** A clean source and independently pinned build are prerequisites, not trust in a self-reported stamp. */
export function inspectLocalScreenshotLaunch(scratch: string, expected: LocalBuildPin):
  { shapeMatched: true; dispatchAllowed: false; plan: LocalLaunchShape } |
  { shapeMatched: false; dispatchAllowed: false } {
  try {
    const pin = copyLocalBuildPin(expected);
    check(process.platform === "darwin" && pin);
    check(inspectLocalScreenshotFixture(scratch).shapeMatched);
    safeDirectory(pin.sourceRoot);
    const appDir = join(pin.sourceRoot, "apps", "desktop");
    safeDirectory(appDir);
    const git = (...args: string[]) => execFileSync("/usr/bin/git",
      ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", ...args],
      { cwd: pin.sourceRoot, encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"],
        env: { PATH: "/usr/bin:/bin", HOME: scratch, GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0" } }).trim();
    check(git("rev-parse", "--show-toplevel") === pin.sourceRoot &&
      git("rev-parse", "HEAD") === pin.commit && git("rev-parse", "HEAD^{tree}") === pin.tree &&
      git("status", "--porcelain=v1", "--untracked-files=all") === "");
    check(buildFingerprint(join(appDir, "out")) === pin.buildOutputSha256);
    check(digestFile(join(pin.sourceRoot, "bun.lock"), 32 * 1024 * 1024).sha256 === pin.lockSha256);
    check(runtimeFingerprint(pin.sourceRoot, pin.electronExecutable) === pin.runtimeClosureSha256);
    check(digestFile(pin.electronExecutable, MAX_BUILD_BYTES).sha256 === pin.electronSha256);
    check(resolve(appDir, "out/main/index.cjs") === realpathSync(join(appDir, "out/main/index.cjs")));
    const profile = join(scratch, "profile");
    const libraryRoot = join(scratch, "library");
    // Never spread process.env. No API keys, dev server, mock cipher, live flags, bridge, backend,
    // or Chromium/keychain switches. The actual native owner must verify the same launch again.
    const env = Object.freeze({ PATH: "/usr/bin:/bin", HOME: scratch,
      STUDIO_TEST: "1", STUDIO_VISIBLE: "1", STUDIO_USER_DATA: profile, STUDIO_WINDOW_SIZE: SIZE });
    return { shapeMatched: true, dispatchAllowed: false, plan: Object.freeze({
      profile, libraryRoot, appDir, electronExecutable: pin.electronExecutable,
      env, build: pin, authorManifestSha256: LOCAL_LIVE_FIXTURE_MANIFEST_SHA256,
      workspaceScope: sha256(JSON.stringify([profile, libraryRoot, LOCAL_LIVE_FIXTURE_MANIFEST_SHA256])),
      buildScope: localBuildScope(pin)
    }) };
  } catch {
    return { shapeMatched: false, dispatchAllowed: false };
  }
}
