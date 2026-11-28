#!/usr/bin/env bun
/**
 * Local submission readiness check. It reads the tracked tree; it never publishes, pushes or calls a
 * provider. Run `bun run submission:check` before switching the repository to public.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { ALLOW_FILE, licenseProblems } from "./license-gate.mjs";
import { NOTICES_FILE, REPORT_FILES, noticesTable, readAllowList, renderNotices } from "./licenses.mjs";
import type { LicenseAllowList } from "./license-gate.mjs";
import type { LicenseReport } from "./licenses.mjs";

const REQUIRED = [
  "LICENSE",
  "NOTICE",
  "THIRD_PARTY_NOTICES.md",
  "README.md",
  "docs/TOOLKIT.md",
  "docs/KEYCHAIN.md",
  "hackathon/EVENT.md",
  "hackathon/SUBMISSION.md",
  "samples/README.md",
  "video/script.md",
  "video/storyboard.md",
  "video/motion/index.html"
];

const SECRET_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "OpenRouter/OpenAI-style key", pattern: /\bsk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { name: "GitHub token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { name: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "Private key", pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ }
];

export interface SampleProblem {
  book: string;
  problem: string;
}

/** Validate the committed sample library without opening it through the app (which creates .studio). */
export async function inspectSample(root: string): Promise<SampleProblem[]> {
  const problems: SampleProblem[] = [];
  const sample = join(root, "samples", "the-salt-road");
  const books = join(sample, "books");
  if (!existsSync(books)) return [{ book: "sample", problem: "samples/the-salt-road/books is missing" }];
  if (existsSync(join(sample, ".studio"))) {
    problems.push({ book: "sample", problem: "the sample commits a .studio profile; it must not" });
  }
  if (existsSync(join(sample, "library.json"))) {
    problems.push({ book: "sample", problem: "the sample commits a derived library.json; it must not" });
  }
  for (const entry of await readdir(books, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const bookRoot = join(books, entry.name);
    try {
      const book = JSON.parse(await readFile(join(bookRoot, "book.json"), "utf8")) as {
        id?: unknown;
        title?: unknown;
      };
      if (book.id !== entry.name) problems.push({ book: entry.name, problem: "book.id does not match the folder" });
      if (typeof book.title !== "string" || !book.title.trim()) {
        problems.push({ book: entry.name, problem: "book.title is empty" });
      }
      const chapters = await readdir(join(bookRoot, "chapters"));
      if (chapters.filter((name) => name.endsWith(".md")).length < 2) {
        problems.push({ book: entry.name, problem: "fewer than two chapters" });
      }
      const manifest = JSON.parse(await readFile(join(bookRoot, "images.json"), "utf8")) as {
        images?: Array<{ fileName?: unknown; sha256?: unknown; bytes?: unknown }>;
      };
      if (!Array.isArray(manifest.images) || manifest.images.length < 2) {
        problems.push({ book: entry.name, problem: "the image manifest has fewer than two images" });
      }
      for (const image of manifest.images ?? []) {
        if (typeof image.fileName !== "string") {
          problems.push({ book: entry.name, problem: "an image record has no fileName" });
          continue;
        }
        const path = join(bookRoot, "images", image.fileName);
        if (!existsSync(path)) {
          problems.push({ book: entry.name, problem: `missing image ${image.fileName}` });
          continue;
        }
        const bytes = await readFile(path);
        const hash = createHash("sha256").update(bytes).digest("hex");
        if (hash !== image.sha256) problems.push({ book: entry.name, problem: `${image.fileName} hash mismatch` });
        if (bytes.byteLength !== image.bytes) problems.push({ book: entry.name, problem: `${image.fileName} size mismatch` });
      }
    } catch (error) {
      problems.push({ book: entry.name, problem: (error as Error).message });
    }
  }
  if (problems.length === 0 && (await readdir(books)).length === 0) {
    problems.push({ book: "sample", problem: "the sample has no books" });
  }
  return problems;
}

const DUMMY = /test|example|dummy|1234567890|abcdef|000000/i;

export function secretProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  for (const { name, pattern } of SECRET_PATTERNS) {
    const global = new RegExp(pattern.source, `${pattern.flags}g`);
    for (const match of text.matchAll(global)) {
      if (DUMMY.test(match[0])) continue;
      // The finding names the file and the pattern only; the matched value is never printed.
      problems.push(`${file}: possible ${name}`);
      break;
    }
  }
  return problems;
}

/** Tracked library-data paths that must never be committed. */
export function forbiddenTrackedPath(path: string): boolean {
  return (
    /(^|\/)\.env(?:\.(?:local|production|development|test))?$/.test(path) ||
    /(^|\/)credentials\.json$/.test(path) ||
    /(^|\/)userData\//.test(path) ||
    /^release\//.test(path) ||
    /(^|\/)\.studio\//.test(path) ||
    /(^|\/)books\//.test(path) ||
    /(^|\/)library\.json$/.test(path)
  );
}

const TRACKED_TEXT = /\.(?:md|txt|json|ts|tsx|mjs|js|yml|yaml|toml|css|html)$/i;

export function trackedFiles(root: string): string[] {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
}

/** Reads are the slow part of a whole-tree scan; keep a small, fixed number in flight. */
const SCAN_CONCURRENCY = 16;

/**
 * Run one check per item in bounded chunks, collecting the results in input order. A chunk waits
 * for all of its work before the next starts, so neither concurrency nor memory grows with the
 * size of the tree.
 */
async function mapBounded<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += SCAN_CONCURRENCY) {
    const batch = await Promise.all(items.slice(start, start + SCAN_CONCURRENCY).map(work));
    results.push(...batch);
  }
  return results;
}

/** Unreadable and oversized files are skipped, exactly as in a sequential scan. */
async function readTrackedText(path: string, maxLength: number): Promise<string | null> {
  try {
    const text = await readFile(path, "utf8");
    return text.length > maxLength ? null : text;
  } catch {
    return null;
  }
}

/** Secret-shaped strings in tracked text files. Never includes a matched value. */
export async function scanTrackedSecrets(root: string, tracked: string[]): Promise<string[]> {
  const perFile = await mapBounded(tracked, async (path): Promise<string[]> => {
    // The sample corpus is curated and validated by inspectSample; only its text is scanned here.
    if (!path.startsWith("samples/") && forbiddenTrackedPath(path)) {
      return [`forbidden tracked path: ${path}`];
    }
    if (!TRACKED_TEXT.test(path)) return [];
    const text = await readTrackedText(join(root, path), 2_000_000);
    if (text === null) return [];
    return secretProblems(path, text);
  });
  return perFile.flat();
}

const ARTIFACT_DIRS = ["release", "apps/desktop/out", "apps/web/dist", "coverage"];
const ARTIFACT_TEXT = /\.(?:js|cjs|mjs|html|json|css|txt|map|yml|yaml)$/i;

async function walkFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkFiles(path)));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

export interface ArtifactScan {
  scanned: number;
  problems: string[];
}

/**
 * Secrets and source maps in present build/test artifacts (release/, out/, dist/, coverage/).
 * Missing directories are skipped, never failures: a clean checkout has no artifacts yet.
 */
/** One artifact directory: secrets in bundle text, and any emitted source map. */
export async function scanArtifactDir(dir: string, prefix: string): Promise<ArtifactScan> {
  const problems: string[] = [];
  let scanned = 0;
  for (const path of await walkFiles(dir)) {
    const display = prefix ? `${prefix}/${relative(dir, path)}` : relative(dir, path);
    if (path.endsWith(".map")) {
      problems.push(`${display}: build emitted a source map`);
      continue;
    }
    if (!ARTIFACT_TEXT.test(path)) continue;
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      continue;
    }
    if (text.length > 5_000_000) continue;
    scanned += 1;
    problems.push(...secretProblems(display, text));
  }
  return { scanned, problems };
}

export async function scanArtifacts(root: string): Promise<ArtifactScan> {
  const problems: string[] = [];
  let scanned = 0;
  for (const dir of ARTIFACT_DIRS) {
    const result = await scanArtifactDir(join(root, dir), dir);
    scanned += result.scanned;
    problems.push(...result.problems);
  }
  return { scanned, problems };
}

const BUILD_CONFIGS = [
  "apps/desktop/electron.vite.config.ts",
  "apps/web/vite.config.ts",
  "apps/web/vite.gallery.config.ts"
];

/** A bundler config enables source-map output. */
export function enablesSourceMaps(configText: string): boolean {
  return /sourcemap\s*:\s*(true|["'](?:inline|hidden)["'])/.test(configText);
}

/** Production builds must not enable source maps in the bundler configs. */
export async function sourceMapConfigProblems(root: string): Promise<string[]> {
  const problems: string[] = [];
  for (const config of BUILD_CONFIGS) {
    let text: string;
    try {
      text = await readFile(join(root, config), "utf8");
    } catch {
      continue;
    }
    if (enablesSourceMaps(text)) {
      problems.push(`${config}: enables bundler source maps`);
    }
  }
  return problems;
}

/**
 * A line reads like pasted story prose: long, sentences and dialogue, none of the
 * brackets, operators or leading keywords code is made of. Quoted fragments and trailing
 * commas are skipped so string-literal test fixtures do not count.
 */
export function isProseLine(line: string): boolean {
  const text = line.replace(/^[ \t]+/, "");
  if (text.length < 60) return false;
  if (/[{}\];=()<>\[\]|]/.test(text)) return false;
  if (/^[`'"]/.test(text)) return false;
  if (/,$/.test(text)) return false;
  if (/^(\/\/|\*|#|<!--|import |export |const |let |var |function |return |if[ (]|for[ (]|while[ (]|class |type |interface |<[A-Za-z]|[-*] |\d+[.)] )/.test(text)) {
    return false;
  }
  return text.includes(" ");
}

/** Consecutive prose-like lines that mark pasted manuscript text rather than a comment. */
export const PROSE_RUN = 12;

/** Format documentation may show a chapter block; nowhere else may carry one. */
const CHAPTER_EXAMPLE = "docs/FORMAT.md";

function leadingFrontMatter(text: string): string | null {
  const lines = text.split("\n");
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  return lines.slice(1, end).join("\n");
}

/**
 * Manuscript-like text where it must not be: chapter-format files outside the sample
 * corpus, and runs of story prose pasted into code. Findings name the file and the
 * reason only, never the text.
 */
export async function proseProblems(root: string, tracked: string[]): Promise<string[]> {
  const perFile = await mapBounded(tracked, async (path): Promise<string[]> => {
    if (path.startsWith("samples/") || path === CHAPTER_EXAMPLE) return [];
    const code = /\.(?:ts|tsx|mjs|js)$/.test(path);
    if (!code && !/\.md$/.test(path)) return [];
    const text = await readTrackedText(join(root, path), 2_000_000);
    if (text === null) return [];
    if (!code) {
      const front = leadingFrontMatter(text);
      if (front !== null && /^isPrologue:/m.test(front)) {
        return [`${path}: chapter-format file outside the sample corpus`];
      }
      return [];
    }
    let run = 0;
    for (const line of text.split("\n")) {
      run = isProseLine(line) ? run + 1 : 0;
      if (run >= PROSE_RUN) {
        return [`${path}: pasted prose block in a code file`];
      }
    }
    return [];
  });
  return perFile.flat();
}

export interface LicenseGate {
  problems: string[];
  /** What was checked, for the ready summary: package counts per build and allowed exceptions. */
  summary: string;
}

/**
 * The license gate over the real builds (D-186). Each build's `licenses.json` must exist, every
 * package in it must pass the policy in `scripts/license-gate.mjs`, and THIRD_PARTY_NOTICES.md must
 * say what the builds wrote. A missing build is a problem, never a pass: the shipped packages are
 * only known once the bundles exist.
 */
export async function licenseGate(root: string): Promise<LicenseGate> {
  const problems: string[] = [];
  const reports: LicenseReport[] = [];
  for (const [target, path] of Object.entries(REPORT_FILES)) {
    const build = target === "desktop" ? "build" : "build:web";
    let report: LicenseReport | null = null;
    try {
      report = JSON.parse(await readFile(join(root, path), "utf8")) as LicenseReport;
    } catch {
      problems.push(`licenses: ${path} is missing; run \`bun run ${build}\` first`);
      continue;
    }
    if (report?.target !== target || !Array.isArray(report.packages)) {
      problems.push(`licenses: ${path} is not a ${target} license report; run \`bun run ${build}\` again`);
      continue;
    }
    reports.push(report);
  }
  let allow: LicenseAllowList = { exceptions: [] };
  try {
    allow = readAllowList(root);
  } catch {
    problems.push(`licenses: ${ALLOW_FILE} is not valid JSON`);
  }
  problems.push(...licenseProblems(reports, allow).map((problem) => `licenses: ${problem}`));
  if (reports.length === Object.keys(REPORT_FILES).length) {
    const expected = renderNotices(Object.fromEntries(reports.map((report) => [report.target, noticesTable(report)])));
    const actual = await readFile(join(root, NOTICES_FILE), "utf8").catch(() => "");
    if (actual !== expected) {
      problems.push(`licenses: ${NOTICES_FILE} does not match the builds; rebuild and commit the regenerated file`);
    }
  }
  const counts = reports.map((report) => `${report.target} ${report.packages.length}`).join(", ");
  const exceptions = Array.isArray(allow.exceptions) ? allow.exceptions.length : 0;
  return {
    problems,
    summary: `${counts || "no"} packages; ${exceptions} allowed ${exceptions === 1 ? "exception" : "exceptions"}`
  };
}

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

async function main(): Promise<void> {
  const root = resolve(process.argv[2] ?? process.cwd());
  const problems: string[] = [];
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  /*
   * Either branch is a submission branch: `meta-hackathon` in the working repository, `main` in the
   * published one. What matters is that the tree is the submitted state, not the branch's name.
   */
  if (branch !== "meta-hackathon" && branch !== "main") {
    problems.push(`branch is ${branch}; expected meta-hackathon or main`);
  }
  const dirty = git(root, ["status", "--porcelain"]);
  if (dirty) problems.push(`working tree is not clean:\n${dirty}`);

  for (const path of REQUIRED) {
    if (!existsSync(join(root, path))) problems.push(`missing ${path}`);
  }

  const tracked = trackedFiles(root);
  problems.push(...(await scanTrackedSecrets(root, tracked)));
  problems.push(...(await proseProblems(root, tracked)));
  problems.push(...(await sourceMapConfigProblems(root)));
  const artifacts = await scanArtifacts(root);
  problems.push(...artifacts.problems);

  const licenses = await licenseGate(root);
  problems.push(...licenses.problems);

  for (const issue of await inspectSample(root)) {
    problems.push(`${issue.book}: ${issue.problem}`);
  }

  if (problems.length > 0) {
    console.error(`[submission] ${problems.length} problem(s):`);
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error("[submission] Not ready. Fix these before making the repository public.");
    process.exit(1);
  }

  const count = git(root, ["rev-list", "--count", "HEAD"]);
  console.log("[submission] ready");
  console.log(`  branch      ${branch}`);
  console.log(`  commit      ${git(root, ["rev-parse", "--short", "HEAD"])} (${count} commits)`);
  console.log(`  tracked     ${tracked.length} files`);
  console.log(`  artifacts   ${artifacts.scanned} files scanned, no secrets or source maps`);
  console.log("  sample      samples/the-salt-road valid");
  console.log(`  licenses    ${licenses.summary}`);
  console.log("  next        clean clone: bun install && bun run verify && bun run smoke");
  console.log("  next        check repository and video links in a private window");
  console.log(`  root        ${relative(process.cwd(), root) || "."}`);
}

if (import.meta.main) {
  await main();
}
