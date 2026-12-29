#!/usr/bin/env node
/**
 * The coverage ratchet.
 *
 * Coverage was never measured, which means nobody could tell whether a change made it worse. It
 * is measured now, and the floor only moves up: a change that drops it below the floor fails, and
 * a change that raises it is expected to raise the floor in the same commit.
 *
 *   bun run coverage            check against the floor
 *   bun run coverage --raise    print what the floor should become
 *
 * Bun's coverage does not fail a run by itself, so this reads the table it prints and decides.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { devNull, homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { redactLine } from "./failure-artifacts.mjs";
import { TEST_TIMEOUT_MS } from "./verify-gates.mjs";

/**
 * The floor, kept a little under the current numbers so a refactor does not fail for noise.
 *
 * 2026-10-26: raised from 80/87 to 85/92 after a pass that took the measured numbers from 81.4/88.3
 * to 86.0/93.0. The floor moves up with the numbers, which is the whole point of having one.
 */
export const FLOOR = { functions: 85, lines: 92 };

// Coverage and regular Verify run the same tests with the same bounded per-test deadline.
export const COVERAGE_TEST_ARGS = Object.freeze(["test", "--coverage", "--timeout", String(TEST_TIMEOUT_MS)]);

/**
 * Owned scratch root for the coverage run's fixtures. Some hosts put the process temporary
 * directory on a quota-limited tmpfs where the many-file plugin fixtures fail with EDQUOT even
 * though the assertions are sound. This names a stable root under the user's home; the inner test
 * run gets its own directory beneath it, removed when the run ends. No threshold moves.
 */
export function coverageTempRoot(base = homedir()) {
  return join(base, ".open-book-studio", "coverage-tmp");
}

/**
 * Pure env plumbing for that scratch directory. A directory overrides TMPDIR; without one the
 * inherited environment stands, so a host that cannot create the scratch still reports its real
 * gate result rather than a quiet pass.
 */
export function coverageScratchEnv(scratchDir, inherited = process.env) {
  return scratchDir ? { ...inherited, TMPDIR: scratchDir } : undefined;
}

/*
 * What is counted, and how it is averaged.
 *
 * Bun's "All files" line averages every file the run loaded, and not all of them are the
 * repository's. The plugin tests write TypeScript fixtures into temporary folders and load them,
 * so rows such as `$TMPDIR/studio-capabilities-<random>/demo.ts` join the table, most of them at 0%
 * of functions, and a different set on every run. They moved the summary with the fixtures, not
 * with the code.
 *
 * So the check reads bun's per-file rows, keeps the files inside the repository root and says how
 * many it left out. The average is the one bun's summary uses: the unweighted mean of the per-file
 * percentages, where every file counts once whatever its size. The floor is the same one. Leaving
 * the fixtures out does not lower the bar; it stops counting code that is not the repository's.
 *
 * The method is checked, not assumed: the mean of every row must match bun's own summary first, so
 * a bun that averages or prints differently fails the check instead of quietly moving the number.
 */

/** Bun rounds each row and its summary to two decimals, so the two means agree to about 0.01. */
const SUMMARY_SLACK = 0.05;

/**
 * Bun's coverage table, read row by row.
 *
 *   File        | % Funcs | % Lines | Uncovered Line #s
 *   All files   |   84.83 |   90.69 |
 *    apps/a.ts  |   77.78 |   77.05 | 58-68,70
 *
 * The columns are found by their headings, so a column bun adds later does not shift the numbers.
 * Every row between the heading and the closing rule must read, or the check fails: a row skipped
 * quietly would be a file the average no longer counts.
 */
export function parseCoverageTable(output) {
  const lines = output.split(/\r?\n/);
  // The last table wins: bun prints its own after every test file has run.
  const headingAt = lines.findLastIndex((line) => cells(line)[0] === "File");
  if (headingAt === -1) throw new Error("there is no coverage table in the output");
  const heading = cells(lines[headingAt]);
  const functionsAt = heading.indexOf("% Funcs");
  const linesAt = heading.indexOf("% Lines");
  if (functionsAt === -1 || linesAt === -1) {
    throw new Error(`the coverage table has no functions or lines column: ${lines[headingAt].trim()}`);
  }
  if (!isRule(lines[headingAt + 1])) throw new Error("the coverage table heading is not followed by a rule");

  let summary = null;
  const files = [];
  let index = headingAt + 2;
  for (; index < lines.length && !isRule(lines[index]); index += 1) {
    const row = cells(lines[index]);
    const functions = percent(row[functionsAt]);
    const covered = percent(row[linesAt]);
    if (!row[0] || functions === null || covered === null) {
      throw new Error(`could not read the coverage row: ${lines[index].trim() || "(an empty line)"}`);
    }
    if (row[0] === "All files") summary = { functions, lines: covered };
    else files.push({ file: row[0], functions, lines: covered });
  }
  if (index === lines.length) throw new Error("the coverage table never closes, so the output was cut short");
  if (!summary) throw new Error("the coverage table has no All files row");
  if (files.length === 0) throw new Error("the coverage table lists no files");
  return { summary, files };
}

/** Whether a row names a file inside the repository. Bun prints paths relative to where it ran. */
export function insideRoot(root, file) {
  const path = relative(root, resolve(root, file));
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** The repository's own numbers from bun's table, and the files it left out. */
export function measure(output, root) {
  const table = parseCoverageTable(output);
  const all = mean(table.files);
  const drift = Math.max(
    Math.abs(all.functions - table.summary.functions),
    Math.abs(all.lines - table.summary.lines)
  );
  if (drift > SUMMARY_SLACK) {
    throw new Error(
      `bun's summary (functions ${table.summary.functions}%, lines ${table.summary.lines}%) is not the mean of its rows (functions ${shown(all.functions)}%, lines ${shown(all.lines)}%), so bun averages differently now`
    );
  }
  const inside = table.files.filter((row) => insideRoot(root, row.file));
  if (inside.length === 0) throw new Error("no file in the coverage table is inside the repository");
  return {
    ...mean(inside),
    files: inside.length,
    outside: table.files.filter((row) => !insideRoot(root, row.file)).map((row) => row.file),
    bun: table.summary
  };
}

/** The numbers under the floor, as the check reports them. A number that is not one is under it. */
export function belowFloor(measured, floor = FLOOR) {
  const below = [];
  if (!(measured.functions >= floor.functions)) below.push(`functions ${shown(measured.functions)}% < ${floor.functions}%`);
  if (!(measured.lines >= floor.lines)) below.push(`lines ${shown(measured.lines)}% < ${floor.lines}%`);
  return below;
}

const MAX_FAILURES = 5;
const MAX_TEST_NAME = 120;
const MAX_TEST_PATH = 160;
const TEST_PATH = /^(?:apps|packages)\/[\w-]+\/tests\/(?:[\w-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?$/;
const BUN_FOOTER = /\r?\n[ ]*([1-9]\d*) fail\r?\n(?:[ ]*\d+ (?:errors?|expect\(\) calls?|snapshots?, \d+ expect\(\) calls?)\r?\n)*Ran \d+ tests? across \d+ files?\. \[\d+(?:\.\d+)?(?:ms|s)\]\r?\n$/;
const FAILURE_RECORD = /^\(fail\) (.+) \[\d+(?:\.\d+)?(?:ms|s)\]$/;
const ROOT_TEST_PATH = /^tests\/(?:[\w-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?$/;

// Bun on GitHub Actions frames primary test results in raw workflow-command groups, and
// can repeat the same complete failed records in a final count-prefixed recap outside
// every group. The recap is not a second assertion or a source of file identity.
function groupedFailureRecords(lines, footerFail) {
  if (!lines.some((line) => line.startsWith("::group::") || line.startsWith("::endgroup::"))) return null;
  if (!Number.isSafeInteger(footerFail) || footerFail < 1 || footerFail > 1_000_000) return false;
  const primary = [];
  const groups = new Set();
  const primaryLines = new Set();
  const primaryLabels = new Map();
  const recapLines = new Set();
  let file = null;
  let recapRemaining = null;
  let primaryAmbiguous = false;
  for (const line of lines) {
    if (recapRemaining !== null && recapRemaining > 0) {
      if (!FAILURE_RECORD.test(line) || recapLines.has(line)) return false;
      recapLines.add(line);
      recapRemaining -= 1;
      continue;
    }
    if (line.startsWith("::group::")) {
      const header = /^::group::(.+):$/.exec(line);
      if (file !== null || recapRemaining !== null || !header || header[1].length > MAX_TEST_PATH ||
          (!TEST_PATH.test(header[1]) && !ROOT_TEST_PATH.test(header[1])) || groups.has(header[1])) return false;
      file = header[1];
      groups.add(file);
      primaryLabels.set(file, new Set());
      continue;
    }
    if (line.startsWith("::endgroup::")) {
      if (line !== "::endgroup::" || file === null || recapRemaining !== null) return false;
      file = null;
      continue;
    }
    const recap = /^([1-9]\d*) tests? failed:$/.exec(line);
    if (recap) {
      if (file !== null || recapRemaining !== null || Number(recap[1]) !== footerFail ||
          primary.length !== footerFail || primaryAmbiguous) return false;
      recapRemaining = footerFail;
      continue;
    }
    if (!line.startsWith("(fail)")) continue;
    const failure = FAILURE_RECORD.exec(line);
    if (file === null || recapRemaining !== null || !failure || primary.length >= footerFail) return false;
    const labels = primaryLabels.get(file);
    if (!labels || labels.has(failure[1])) return false;
    labels.add(failure[1]);
    if (primaryLines.has(line)) primaryAmbiguous = true;
    primaryLines.add(line);
    primary.push({ file, label: failure[1] });
  }
  if (file !== null || primary.length !== footerFail) return false;
  if (recapRemaining !== null && (recapRemaining !== 0 || recapLines.size !== primaryLines.size ||
      ![...recapLines].every((line) => primaryLines.has(line)))) return false;
  return primary;
}

// This one bounded test-owned breadcrumb is never a raw child line or failure authority.
// Only its allowlisted phase may be displayed, after the exact primary/committed identity.
const SUGGESTION_FILE = "apps/desktop/tests/saved-suggestion-apply.test.tsx";
const SUGGESTION_NAME = "previews exact text and applies one replacement through the ordinary checked save";
const SUGGESTION_LABEL = "mounted suggestion preview and apply > " + SUGGESTION_NAME;
const SUGGESTION_PHASE_PREFIX = "studio-saved-suggestion-phase:";
const SUGGESTION_PHASES = new Set(["fixture", "editor-ready", "open-review", "preview", "apply",
  "chapter-readback", "report-readback", "receipt-close", "review-close", "editor-focus", "caret", "notices"]);

function savedSuggestionPhase(lines, grouped, records) {
  if (records.filter(({ file, label }) => file === SUGGESTION_FILE && label === SUGGESTION_LABEL).length !== 1) return null;
  let file = "";
  let phase = null;
  let matched = false;
  let markerCount = 0;
  for (const line of lines) {
    const header = grouped ? /^::group::(.+):$/.exec(line) : /^(.+\.[cm]?[jt]sx?):$/.exec(line);
    if (header || (grouped && line === "::endgroup::")) {
      if (phase && !matched) return null;
      file = header?.[1] ?? "";
      continue;
    }
    if (line.startsWith(SUGGESTION_PHASE_PREFIX)) {
      markerCount += 1;
      const candidate = line.slice(SUGGESTION_PHASE_PREFIX.length);
      if (markerCount !== 1 || file !== SUGGESTION_FILE || !SUGGESTION_PHASES.has(candidate)) return null;
      phase = candidate;
      continue;
    }
    if (!phase || matched || !/^\((?:pass|fail|skip|todo)\)/.test(line)) continue;
    if (file !== SUGGESTION_FILE || FAILURE_RECORD.exec(line)?.[1] !== SUGGESTION_LABEL) return null;
    matched = true;
  }
  return markerCount === 1 && matched ? phase : null;
}

function failedTests(stderr, root) {
  const footer = BUN_FOOTER.exec(stderr);
  if (!footer) return { identities: [], reason: "footer-unavailable" };
  try {
    parseCoverageTable(stderr);
  } catch {
    return { identities: [], reason: "table-unavailable" };
  }

  const lines = stderr.slice(0, footer.index).split(/\r?\n/);
  const grouped = groupedFailureRecords(lines, Number(footer[1]));
  if (grouped === false) return { identities: [], reason: "grouped-results-unverified" };
  const records = grouped ?? [];
  if (grouped === null) {
    let file = "";
    for (const line of lines) {
      const header = /^(.+\.[cm]?[jt]sx?):$/.exec(line);
      if (header) file = header[1];
      if (!line.startsWith("(fail)")) continue;
      const failure = FAILURE_RECORD.exec(line);
      if (!failure) return { identities: [], reason: "result-unreadable" };
      records.push({ file, label: failure[1] });
    }
  }
  const candidates = [];
  const recordLabels = new Map();
  let repeatedRecords = 0;
  let anonymousRecords = 0;
  let outOfScopeRecords = 0;
  const count = records.length;
  for (const { file, label } of records) {
    // Scope/duplication are aggregate diagnostics, not evidence that any record is authentic.
    let labels = recordLabels.get(file);
    if (!labels) {
      labels = new Set();
      recordLabels.set(file, labels);
    }
    if (labels.has(label)) repeatedRecords += 1;
    else labels.add(label);
    if (label === "(unnamed)" || label === "(unhandled error)") anonymousRecords += 1;
    if (file.length > MAX_TEST_PATH || !TEST_PATH.test(file)) outOfScopeRecords += 1;
    if (candidates.length === MAX_FAILURES || file.length > MAX_TEST_PATH || !TEST_PATH.test(file)) continue;
    if (/[\p{C}\p{Zl}\p{Zp}]/u.test(label) || redactLine(label) !== label || redactLine(file) !== file) continue;
    candidates.push({ file, label, name: label.split(" > ").at(-1) });
  }
  // An assertion or console write can look exactly like a result on stderr.
  if (count !== Number(footer[1])) {
    // A count mismatch does not establish any failed test identity. Retain only bounded
    // numeric process diagnostics, never a child line, label, path or exception.
    const bounded = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000
      ? String(value) : "other";
    const errors = [...footer[0].matchAll(/^[ ]*(\d+) errors?\r?$/gm)];
    const footerErrors = errors.length === 0 ? "none" : errors.length === 1 ? bounded(Number(errors[0][1])) : "other";
    const counts = `[coverage] result counts: footerFail=${bounded(Number(footer[1]))} stderrFail=${bounded(count)} footerErrors=${footerErrors} repeatedRecords=${bounded(repeatedRecords)} anonymousRecords=${bounded(anonymousRecords)} outOfScopeRecords=${bounded(outOfScopeRecords)}`;
    return { identities: [], reason: "result-count-mismatch", counts };
  }
  if (candidates.length === 0) return { identities: [], reason: "safe-candidates-unavailable" };

  const sources = new Map();
  const unavailableSources = new Set();
  const committedSourceBlobs = new Set();
  let nonliteralCandidates = 0;
  let suggestionPhase = null;
  const identities = candidates.flatMap(({ file, label, name }) => {
    // Use a committed test declaration as the output source. A plausible stderr line or a
    // test-created file alone cannot authorize printing its text.
    if (!sources.has(file)) {
      const source = spawnSync("git", ["--git-dir=.git", "cat-file", "blob", `HEAD:${file}`], {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: devNull,
          GIT_NO_LAZY_FETCH: "1",
          GIT_NO_REPLACE_OBJECTS: "1"
        },
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 256 * 1024
      });
      if (source.status !== 0 || source.error) unavailableSources.add(file);
      const readable = source.status === 0 && !source.error;
      const raw = source.stdout;
      // Preserve the existing UTF-8 declaration matching; the fingerprint uses only
      // successful bounded raw bytes from Git's committed blob, never stderr text.
      sources.set(file, readable ? raw.toString("utf8") : "");
      if (readable && Buffer.isBuffer(raw) && raw.length <= 256 * 1024) {
        committedSourceBlobs.add(createHash("sha1").update(`blob ${raw.length}\0`).update(raw).digest("hex"));
      }
    }
    const declarations = sources.get(file).matchAll(
      /^[ \t]*(?:test|it)(?:\.(?:concurrent|serial|failing))?\([ \t]*(?:"([^"\\\r\n]+)"|'([^'\\\r\n]+)')[ \t]*,/gm
    );
    for (const declaration of declarations) {
      const title = declaration[1] ?? declaration[2];
      if (title !== name) continue;
      if (file === SUGGESTION_FILE && label === SUGGESTION_LABEL && title === SUGGESTION_NAME) {
        suggestionPhase = savedSuggestionPhase(lines, grouped !== null, records);
      }
      const characters = [...title];
      const displayed = characters.length > MAX_TEST_NAME ? `${characters.slice(0, MAX_TEST_NAME - 1).join("")}…` : title;
      return [`[coverage] failed test in ${file} · ${displayed}`];
    }
    if (!unavailableSources.has(file)) nonliteralCandidates += 1;
    return [];
  });
  // Only bounded aggregate counts for this diagnostic branch; no child labels or paths.
  // All counters are limited by MAX_FAILURES, including the unique source sets.
  const counts = identities.length === 0
    ? `[coverage] attribution counts: safeCandidates=${candidates.length} sourcesRead=${sources.size - unavailableSources.size} sourcesUnavailable=${unavailableSources.size} nonliteralCandidates=${nonliteralCandidates}`
    : undefined;
  const sourceBlobs = identities.length === 0 && nonliteralCandidates > 0 && committedSourceBlobs.size > 0
    ? `[coverage] committed source blob fingerprints (not failed test identities): ${[...committedSourceBlobs].sort().join(" ")}`
    : undefined;
  return { identities, reason: identities.length === 0 ? "committed-identity-unavailable" : null, suggestionPhase, counts, sourceBlobs };
}

// The child result is process metadata, not its output. Only fixed known values may be printed.
function childExecutionMetadata(run) {
  const status = run.status === null ? "null" :
    Number.isInteger(run.status) && run.status >= 0 && run.status <= 255 ? String(run.status) : "other";
  const signal = !run.signal ? "none" :
    ["SIGTERM", "SIGKILL", "SIGINT", "SIGABRT", "SIGSEGV", "SIGBUS", "SIGILL", "SIGFPE"].includes(run.signal) ? run.signal : "other";
  const code = run.error?.code;
  const error = !run.error ? "none" :
    ["ENOBUFS", "ENOENT", "EACCES", "EPERM", "ETIMEDOUT", "ENOMEM", "EAGAIN", "EMFILE", "ENFILE"].includes(code) ? code : "other";
  const bytes = (value) => typeof value === "string" ? Buffer.byteLength(value, "utf8") : 0;
  return `[coverage] child: status=${status} signal=${signal} error=${error} stdoutBytes=${bytes(run.stdout)} stderrBytes=${bytes(run.stderr)}`;
}

/**
 * The verdict on one run: what to print, on which stream, and the exit code.
 *
 * Bun prints the coverage table on stderr, and a failing suite still prints it, so both streams
 * are read and the exit code is judged separately.
 */
export function judge(run, root, { raise = false, floor = FLOOR, diagnostics = false } = {}) {
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  if (run.status !== 0) {
    const message = output.includes("All files")
      ? "[coverage] the test suite failed, which matters more than the number"
      : "[coverage] the test run did not complete";
    const messages = [["error", message]];
    let reason = run.error ? "child-capture-error" : run.signal ? "child-signal" :
      run.status !== 1 ? "child-exit" : "stderr-unavailable";
    let counts;
    let sourceBlobs;
    if (run.status === 1 && !run.error && !run.signal && run.stderr) {
      const failure = failedTests(run.stderr, root);
      for (const identity of failure.identities) messages.push(["error", identity]);
      if (diagnostics && failure.suggestionPhase) messages.push(["error", `[coverage] saved suggestion phase: ${failure.suggestionPhase}`]);
      reason = failure.reason;
      counts = failure.counts;
      sourceBlobs = failure.sourceBlobs;
    }
    // A fixed reason is useful when a trustworthy committed identity cannot be recovered.
    // Never print raw child output, error messages, unverified test names or paths.
    if (diagnostics && reason) {
      messages.push(["error", `[coverage] failure diagnostic: ${reason}`]);
      messages.push(["error", childExecutionMetadata(run)]);
      if (counts) messages.push(["error", counts]);
      if (sourceBlobs) messages.push(["error", sourceBlobs]);
    }
    return { code: 1, messages };
  }

  let measured;
  try {
    measured = measure(output, root);
  } catch (error) {
    return { code: 1, messages: [["error", `[coverage] ${error.message}`]] };
  }

  const messages = [
    [
      "log",
      `[coverage] functions ${shown(measured.functions)}% (floor ${floor.functions}%), lines ${shown(measured.lines)}% (floor ${floor.lines}%), over ${measured.files} files in the repository`
    ]
  ];
  if (measured.outside.length > 0) {
    messages.push([
      "log",
      `[coverage] left out ${measured.outside.length} ${measured.outside.length === 1 ? "file" : "files"} outside the repository; bun's summary with them is functions ${measured.bun.functions}%, lines ${measured.bun.lines}%`
    ]);
    for (const file of measured.outside) messages.push(["log", `[coverage]   ${file}`]);
  }

  if (raise) {
    messages.push([
      "log",
      `[coverage] the floor could be { functions: ${Math.floor(measured.functions)}, lines: ${Math.floor(measured.lines)} }`
    ]);
    return { code: 0, messages };
  }

  const below = belowFloor(measured, floor);
  if (below.length > 0) {
    messages.push(
      ["error", `[coverage] below the floor: ${below.join(", ")}`],
      ["error", "[coverage] add a test, or explain in the commit why the floor should drop"]
    );
    return { code: 1, messages };
  }
  messages.push(["log", "[coverage] at or above the floor"]);
  return { code: 0, messages };
}

function cells(line) {
  return (line ?? "").split("|").map((cell) => cell.trim());
}

function isRule(line) {
  return /^-+(?:\|-+)+\|?$/.test((line ?? "").trim());
}

function percent(cell) {
  if (cell === undefined || !/^\d+(?:\.\d+)?$/.test(cell)) return null;
  const value = Number(cell);
  return value <= 100 ? value : null;
}

function mean(rows) {
  const sum = rows.reduce(
    (total, row) => ({ functions: total.functions + row.functions, lines: total.lines + row.lines }),
    { functions: 0, lines: 0 }
  );
  return { functions: sum.functions / rows.length, lines: sum.lines / rows.length };
}

/**
 * Two decimals, cut rather than rounded, so 91.996 never prints as a passing 92.00. The nudge keeps
 * a float such as 92.29 * 100 = 9228.999… from printing as 92.28.
 */
function shown(value) {
  return (Math.floor(value * 100 + 1e-6) / 100).toFixed(2);
}

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));

  // Synthetic fixtures are written through the process temporary directory. Give this invocation
  // its own owned scratch on local disk so a quota-limited system /tmp cannot turn sound fixtures
  // into an EDQUOT. This changes only where fixtures live: no threshold, assertion or budget moves.
  let scratchDir = null;
  try {
    const scratchRoot = coverageTempRoot();
    mkdirSync(scratchRoot, { recursive: true });
    scratchDir = mkdtempSync(join(scratchRoot, "run-"));
  } catch {
    scratchDir = null;
  }

  let run;
  try {
    run = spawnSync("bun", COVERAGE_TEST_ARGS, {
      cwd: root,
      encoding: "utf8",
      env: coverageScratchEnv(scratchDir)
    });
  } finally {
    if (scratchDir) rmSync(scratchDir, { recursive: true, force: true });
  }

  const verdict = judge(run, root, { raise: process.argv.includes("--raise"), diagnostics: true });
  for (const [stream, text] of verdict.messages) console[stream](text);
  process.exitCode = verdict.code;
}

/*
 * Run only as a script. The tests import the parser, and a check that ran the suite from inside
 * the suite would never finish. Both paths go through realpath: compared as written, a symlinked
 * path to this file would skip the check and exit 0, which reads as a pass.
 */
const invokedAsScript = (() => {
  try {
    return realpathSync(resolve(process.argv[1] ?? "")) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedAsScript) main();
