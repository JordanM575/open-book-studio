import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { TEST_TIMEOUT_MS } from "../../../scripts/verify-gates.mjs";

/*
 * The coverage ratchet reads bun's per-file table and averages only the repository's own files.
 * Tests write plugin fixtures into temporary folders, and bun lists those too, so the gate must
 * leave them out without leaving out anything of ours, and must fail loudly on a table it cannot
 * read rather than pass on what it could.
 */

interface Numbers {
  functions: number;
  lines: number;
}

interface Measured extends Numbers {
  files: number;
  outside: string[];
  bun: Numbers;
}

interface CoverageCheck {
  FLOOR: Numbers;
  COVERAGE_TEST_ARGS: readonly string[];
  coverageTempRoot(base?: string): string;
  coverageScratchEnv(
    scratchDir: string | null,
    inherited?: Record<string, string>
  ): Record<string, string> | undefined;
  parseCoverageTable(output: string): { summary: Numbers; files: Array<Numbers & { file: string }> };
  insideRoot(root: string, file: string): boolean;
  measure(output: string, root: string): Measured;
  belowFloor(measured: Numbers, floor?: Numbers): string[];
  judge(
    run: { status: number | null; stdout?: string; stderr?: string; error?: Error; signal?: string | null },
    root: string,
    options?: { raise?: boolean; floor?: Numbers; diagnostics?: boolean }
  ): { code: number; messages: Array<["log" | "error", string]> };
}

// The script ships no declaration file, so it is loaded by path and typed by the interface above.
const SCRIPT: string = "../../../scripts/coverage-check.mjs";
let check!: CoverageCheck;

beforeAll(async () => {
  check = (await import(SCRIPT)) as CoverageCheck;
});

const ROOT = "/work/studio";
const RULE = "------------------------------------------------------|---------|---------|-------------------";
const HEADING = "File                                                  | % Funcs | % Lines | Uncovered Line #s";

type Row = [file: string, functions: string, lines: string, uncovered?: string];

/** A table in bun's shape, with the test output around it as bun prints it. */
function bunOutput(summary: [string, string], rows: Row[]): string {
  const pad = (text: string) => text.padEnd(54);
  return [
    "apps/desktop/tests/example.test.ts:",
    "(pass) example > works [0.20ms]",
    RULE,
    HEADING,
    RULE,
    `${pad("All files")}|  ${summary[0].padStart(6)} |  ${summary[1].padStart(6)} |`,
    ...rows.map(([file, functions, lines, uncovered = ""]) => `${pad(` ${file}`)}|  ${functions.padStart(6)} |  ${lines.padStart(6)} | ${uncovered}`),
    RULE,
    "",
    " 12 pass",
    " 0 fail",
    "Ran 12 tests across 3 files. [1.20s]"
  ].join("\n");
}

// Two of the repository's files, and the fixtures a plugin test leaves in the temporary folder,
// printed as bun prints them: relative to the repository, however far up that goes.
const OURS: Row[] = [
  ["apps/desktop/src/main/drafts.ts", "100.00", "100.00"],
  ["apps/desktop/src/main/ipc.ts", "50.00", "80.00", "104,107,110,113-115"]
];
const FIXTURES: Row[] = [
  ["../../../var/folders/kn/T/studio-capabilities-4V6sFy/demo.ts", "0.00", "88.24", "14-15"],
  ["../../../private/var/folders/kn/T/studio-plugins-GgKSmy/demo.ts", "0.00", "100.00"]
];
// Bun's summary is the plain mean of every row, fixtures included.
const WITH_FIXTURES = bunOutput(["37.50", "92.06"], [...OURS, ...FIXTURES]);

describe("coverage ratchet", () => {
  test("the floor stays at 85% of functions and 92% of lines", () => {
    expect(check.FLOOR).toEqual({ functions: 85, lines: 92 });
  });

  test("reads every row, with or without uncovered lines listed", () => {
    const table = check.parseCoverageTable(WITH_FIXTURES);
    expect(table.summary).toEqual({ functions: 37.5, lines: 92.06 });
    expect(table.files).toEqual([
      { file: "apps/desktop/src/main/drafts.ts", functions: 100, lines: 100 },
      { file: "apps/desktop/src/main/ipc.ts", functions: 50, lines: 80 },
      { file: "../../../var/folders/kn/T/studio-capabilities-4V6sFy/demo.ts", functions: 0, lines: 88.24 },
      { file: "../../../private/var/folders/kn/T/studio-plugins-GgKSmy/demo.ts", functions: 0, lines: 100 }
    ]);
  });

  test("averages the repository's files the way bun does and names the ones it left out", () => {
    const measured = check.measure(WITH_FIXTURES, ROOT);
    // The unweighted mean of the two files of ours: (100 + 50) / 2 and (100 + 80) / 2.
    expect(measured.functions).toBe(75);
    expect(measured.lines).toBe(90);
    expect(measured.files).toBe(2);
    expect(measured.outside).toEqual([
      "../../../var/folders/kn/T/studio-capabilities-4V6sFy/demo.ts",
      "../../../private/var/folders/kn/T/studio-plugins-GgKSmy/demo.ts"
    ]);
    expect(measured.bun).toEqual({ functions: 37.5, lines: 92.06 });
  });

  test("counts a path as ours only when it is inside the root", () => {
    expect(check.insideRoot(ROOT, "apps/desktop/src/main/ipc.ts")).toBe(true);
    expect(check.insideRoot(ROOT, "/work/studio/scripts/coverage-check.mjs")).toBe(true);
    expect(check.insideRoot(ROOT, "../../var/folders/T/studio-plugins-x/demo.ts")).toBe(false);
    expect(check.insideRoot(ROOT, "/private/var/folders/T/studio-plugins-x/demo.ts")).toBe(false);
    // A sibling folder whose name starts with the root's is still outside it.
    expect(check.insideRoot(ROOT, "../studio-other/src/a.ts")).toBe(false);
    expect(check.insideRoot(ROOT, "/work/studio-other/src/a.ts")).toBe(false);
    expect(check.insideRoot(ROOT, ".")).toBe(false);
  });

  test("fails loudly on a table it cannot read in full", () => {
    expect(() => check.parseCoverageTable(" 12 pass\n 0 fail\n")).toThrow("there is no coverage table");
    expect(() => check.parseCoverageTable(bunOutput(["75.00", "90.00"], [["apps/a.ts", "n/a", "90.00"]]))).toThrow(
      "could not read the coverage row: apps/a.ts"
    );
    expect(() => check.parseCoverageTable(bunOutput(["75.00", "90.00"], [["apps/a.ts", "75.00", "190.00"]]))).toThrow(
      "could not read the coverage row"
    );
    // Cut off before the closing rule: the rows after the cut would be silently missing.
    const lines = WITH_FIXTURES.split("\n");
    const cut = lines.slice(0, lines.findIndex((line) => line.includes("ipc.ts"))).join("\n");
    expect(() => check.parseCoverageTable(cut)).toThrow("never closes");
    expect(() => check.parseCoverageTable(WITH_FIXTURES.replace(/All files.*\n/, ""))).toThrow("no All files row");
    expect(() => check.parseCoverageTable(bunOutput(["0.00", "0.00"], []))).toThrow("lists no files");
    expect(() => check.parseCoverageTable(WITH_FIXTURES.replace("% Lines", "% Stmts"))).toThrow(
      "no functions or lines column"
    );
  });

  test("refuses a summary that is not the mean of its rows, and a table with nothing of ours", () => {
    expect(() => check.measure(bunOutput(["90.00", "95.00"], OURS), ROOT)).toThrow("bun averages differently now");
    expect(() => check.measure(bunOutput(["0.00", "94.12"], FIXTURES), ROOT)).toThrow(
      "no file in the coverage table is inside the repository"
    );
  });

  test("judges the floor on the repository's numbers, and a number that is not one fails", () => {
    expect(check.belowFloor({ functions: 85, lines: 92 })).toEqual([]);
    expect(check.belowFloor({ functions: 84.999, lines: 91.996 })).toEqual(["functions 84.99% < 85%", "lines 91.99% < 92%"]);
    expect(check.belowFloor({ functions: Number.NaN, lines: 95 })).toEqual(["functions NaN% < 85%"]);
  });

  test("passes a run whose own files clear the floor, though the fixtures would have failed it", () => {
    const verdict = check.judge({ status: 0, stderr: WITH_FIXTURES }, ROOT, { floor: { functions: 70, lines: 90 } });
    expect(verdict.code).toBe(0);
    expect(verdict.messages).toEqual([
      ["log", "[coverage] functions 75.00% (floor 70%), lines 90.00% (floor 90%), over 2 files in the repository"],
      ["log", "[coverage] left out 2 files outside the repository; bun's summary with them is functions 37.5%, lines 92.06%"],
      ["log", "[coverage]   ../../../var/folders/kn/T/studio-capabilities-4V6sFy/demo.ts"],
      ["log", "[coverage]   ../../../private/var/folders/kn/T/studio-plugins-GgKSmy/demo.ts"],
      ["log", "[coverage] at or above the floor"]
    ]);
  });

  test("fails a run under the floor and says what to do", () => {
    const verdict = check.judge({ status: 0, stdout: bunOutput(["75.00", "90.00"], OURS) }, ROOT);
    expect(verdict.code).toBe(1);
    expect(verdict.messages).toEqual([
      ["log", "[coverage] functions 75.00% (floor 85%), lines 90.00% (floor 92%), over 2 files in the repository"],
      ["error", "[coverage] below the floor: functions 75.00% < 85%, lines 90.00% < 92%"],
      ["error", "[coverage] add a test, or explain in the commit why the floor should drop"]
    ]);
  });

  test("--raise reports the floor the numbers would support, without judging them", () => {
    const verdict = check.judge({ status: 0, stdout: bunOutput(["75.00", "90.00"], OURS) }, ROOT, { raise: true });
    expect(verdict.code).toBe(0);
    expect(verdict.messages.at(-1)).toEqual(["log", "[coverage] the floor could be { functions: 75, lines: 90 }"]);
  });

  test("a failed suite or an unreadable table fails the check, whatever the numbers", () => {
    expect(check.judge({ status: 1, stderr: WITH_FIXTURES }, ROOT)).toEqual({
      code: 1,
      messages: [["error", "[coverage] the test suite failed, which matters more than the number"]]
    });
    expect(check.judge({ status: null, stderr: "Segmentation fault" }, ROOT)).toEqual({
      code: 1,
      messages: [["error", "[coverage] the test run did not complete"]]
    });
    expect(check.judge({ status: 0, stdout: "All files | 100.00 | 100.00 |" }, ROOT)).toEqual({
      code: 1,
      messages: [["error", "[coverage] there is no coverage table in the output"]]
    });
  });
});

describe("coverage failure diagnostics", () => {
  const file = "apps/desktop/tests/rectangle.test.ts";
  const untracked = "apps/desktop/tests/generated.test.ts";
  const suggestionFile = "apps/desktop/tests/saved-suggestion-apply.test.tsx";
  const suggestionName = "previews exact text and applies one replacement through the ordinary checked save";
  const suggestionFailure = `(fail) mounted suggestion preview and apply > ${suggestionName} [0.51ms]`;
  const suggestionMarker = "studio-saved-suggestion-phase:";
  const name = "reports a mismatched area";
  const longName = `${"checks the dimensions of a rectangle ".repeat(5)}using a synthetic input`;
  const secretName = `${longName} ${["sk", "or", "SYNTHETIC", "MARKER"].join("-")}`;
  const cases = [longName, ...["first", "second", "third", "fourth", "fifth", "sixth"].map((n) => `checks the ${n} case`)];
  const generic: ReturnType<CoverageCheck["judge"]> = {
    code: 1,
    messages: [["error", "[coverage] the test suite failed, which matters more than the number"]]
  };
  let root: string;
  const gitEnvironment = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: devNull
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "studio-coverage-"));
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file),
      [name, secretName, ...cases].map((title) => `test(${JSON.stringify(title)}, () => {});`).join("\n")
    );
    writeFileSync(join(root, untracked), `test(${JSON.stringify(name)}, () => {});\n`);
    writeFileSync(join(root, suggestionFile), `test(${JSON.stringify(suggestionName)}, () => {});\n`);
    for (const args of [
      ["init", "--quiet", "--template="],
      ["add", "--", file, suggestionFile],
      ["-c", "commit.gpgsign=false", "-c", "user.name=Coverage Test", "-c", "user.email=coverage@example.invalid",
        "commit", "--quiet", "-m", "Synthetic test declarations"]
    ]) {
      expect(spawnSync("git", args, { cwd: root, env: gitEnvironment, stdio: "ignore" }).status).toBe(0);
    }
  });

  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  // Bun puts the source excerpt and assertion details ahead of the result, then the
  // coverage table and final counts. Exercise that layout without running another suite.
  function failedOutput(records: string[], count = records.length, path = file): string {
    return [
      "",
      `${path}:`,
      ...records,
      RULE,
      HEADING,
      RULE,
      "All files | 100.00 | 100.00 |",
      " apps/desktop/rectangle.ts | 100.00 | 100.00 |",
      RULE,
      "",
      " 0 pass",
      ` ${count} fail`,
      " 2 expect() calls",
      `Ran ${count} ${count === 1 ? "test" : "tests"} across 1 file. [15.00ms]`,
      ""
    ].join("\n");
  }

  const failed = (title: string) => `(fail) rectangle > ${title} [0.51ms]`;

  function groupedOutput(primary: string[], recap: string[], count: number, path = file): string {
    const records = [`::group::${path}:`, ...primary, "::endgroup::", "", ...recap, ""];
    return failedOutput([], count).replace(`${file}:\n`, records.join("\n") + "\n");
  }

  test("identifies primary GitHub Actions grouped failures only after exact final recap reconciliation", () => {
    const first = failed(name);
    const second = failed(cases[1]!);
    for (const [records, summary, count] of [
      [[first], ["1 test failed:", first], 1],
      [[first, second], ["2 tests failed:", first, second], 2],
      [[first, second], ["2 tests failed:", second, first], 2],
      [[first], [], 1]
    ] as const) {
      const stderr = groupedOutput([...records], [...summary], count);
      const titles = count === 1 ? [name] : [name, cases[1]!];
      expect(check.judge({ status: 1, stderr }, root, { diagnostics: true })).toEqual({
        code: 1,
        messages: [...generic.messages, ...titles.map((title): ["error", string] =>
          ["error", `[coverage] failed test in ${file} · ${title}`])]
      });
    }
  });

  test("unverified grouped recaps or ambiguous records never expose a candidate identity", () => {
    const record = failed(name);
    const other = failed("synthetic arbitrary child text");
    const valid = groupedOutput([record], ["1 test failed:", record], 1);
    for (const stderr of [
      groupedOutput([record], ["2 tests failed:", record], 1),
      groupedOutput([record], ["1 test failed:", other], 1),
      groupedOutput([record], ["1 test failed:", record.replace("0.51ms", "0.52ms")], 1),
      groupedOutput([record], ["1 test failed:"], 1),
      groupedOutput([record], ["1 test failed:", record, record], 1),
      groupedOutput([record], [record], 1),
      groupedOutput([record, record], ["2 tests failed:", record, record], 2),
      groupedOutput([record, record], [], 2),
      groupedOutput([record, record.replace("0.51ms", "0.52ms")], [], 2),
      groupedOutput([record, record.replace("0.51ms", "0.52ms")], ["2 tests failed:", record, record.replace("0.51ms", "0.52ms")], 2),
      groupedOutput([record, other], ["1 test failed:", record], 1),
      valid.replace("::endgroup::", ""),
      valid.replace("::endgroup::", "::endgroup::synthetic"),
      valid.replace("::endgroup::", `::group::${file}:\n::endgroup::`),
      valid.replace("1 test failed:", `1 test failed:\n::group::${file}:`),
      groupedOutput([record], ["1 test failed:", record], 1, "../" + file)
    ]) {
      expect(check.judge({ status: 1, stderr }, root)).toEqual(generic);
      expect(check.judge({ status: 1, stderr }, root, { diagnostics: true })).toEqual({
        code: 1,
        messages: [...generic.messages, ["error", "[coverage] failure diagnostic: grouped-results-unverified"],
          ["error", `[coverage] child: status=1 signal=none error=none stdoutBytes=0 stderrBytes=${Buffer.byteLength(stderr, "utf8")}`]]
      });
    }
  });

  test("reports only one allowlisted saved-suggestion phase after the exact verified primary failure", () => {
    const marker = suggestionMarker + "editor-ready";
    const identity = `[coverage] failed test in ${suggestionFile} · ${suggestionName}`;
    for (const stderr of [
      failedOutput([marker, "synthetic private assertion", suggestionFailure], 1, suggestionFile),
      groupedOutput([marker, "synthetic private assertion", suggestionFailure], ["1 test failed:", suggestionFailure], 1, suggestionFile)
    ]) {
      expect(check.judge({ status: 1, stderr }, root, { diagnostics: true })).toEqual({
        code: 1,
        messages: [...generic.messages, ["error", identity], ["error", "[coverage] saved suggestion phase: editor-ready"]]
      });
      expect(check.judge({ status: 1, stderr }, root)).toEqual({
        code: 1, messages: [...generic.messages, ["error", identity]]
      });
    }
  });

  test("wrong, duplicate, unverified and malformed suggestion breadcrumbs never become phase diagnostics", () => {
    const marker = suggestionMarker + "editor-ready";
    const complete = groupedOutput([marker, suggestionFailure], ["1 test failed:", suggestionFailure], 1, suggestionFile);
    const validFailure = failedOutput([suggestionFailure], 1, suggestionFile);
    const secret = "synthetic assertion detail must not escape";
    for (const stderr of [
      validFailure,
      failedOutput([marker, failed(name)], 1),
      failedOutput([marker, suggestionFailure], 1, untracked),
      failedOutput([marker, suggestionFailure.replace("mounted suggestion preview and apply", "wrong suite")], 1, suggestionFile),
      failedOutput([marker, marker, suggestionFailure], 1, suggestionFile),
      failedOutput([marker, suggestionMarker + "caret", suggestionFailure], 1, suggestionFile),
      failedOutput([suggestionMarker + secret, suggestionFailure], 1, suggestionFile),
      failedOutput([marker, "(pass) unrelated [0.50ms]", suggestionFailure], 1, suggestionFile),
      failedOutput([suggestionFailure, marker], 1, suggestionFile),
      failedOutput([marker, suggestionFailure, suggestionFailure], 2, suggestionFile),
      complete.replace("::endgroup::", ""),
      complete.replace("1 test failed:", "2 tests failed:"),
      complete.replace("1 test failed:", marker + "\n1 test failed:"),
      complete.replace(marker, suggestionMarker + secret),
      complete.replace(" 1 fail", " 2 fail"),
      complete.replace(marker, "").replace("::endgroup::", "::endgroup::\n" + marker)
    ]) {
      const verdict = check.judge({ status: 1, stderr }, root, { diagnostics: true });
      expect(verdict.code).toBe(1);
      expect(verdict.messages.some(([, message]) => message.includes("saved suggestion phase:"))).toBe(false);
      expect(verdict.messages.some(([, message]) => message.includes(secret) || message.includes(suggestionMarker))).toBe(false);
    }
  });

  test("prints the declared test identity with its relative path and no assertion details", () => {
    const stderr = failedOutput([
      "synthetic console text",
      "8 | synthetic source text",
      "error: expect(received).toBe(expected)",
      "",
      "Expected: synthetic expected value",
      "Received: synthetic received value",
      failed(name)
    ], 1);
    expect(check.judge({ status: 1, stderr }, root, { raise: true })).toEqual({
      code: 1,
      messages: [...generic.messages, ["error", `[coverage] failed test in ${file} · ${name}`]]
    });
  });

  test("recognizes the Bun snapshot and expect-count footer without accepting extra records", () => {
    const stderr = failedOutput([failed(name)]).replace(" 2 expect() calls", " 1 snapshots, 66022 expect() calls");
    expect(check.judge({ status: 1, stderr }, root, { diagnostics: true })).toEqual({
      code: 1,
      messages: [...generic.messages, ["error", `[coverage] failed test in ${file} · ${name}`]]
    });
    expect(check.judge({ status: 1, stderr: stderr.replace(" 1 fail", " 2 fail") }, root)).toEqual(generic);
    expect(check.judge({ status: 1, stderr: stderr.replace("66022 expect() calls", "66022 expect() calls synthetic") }, root)).toEqual(generic);
  });

  test("does not let an inherited Git object directory redirect the test lookup", () => {
    const run = { status: 1, stderr: failedOutput([failed(name)]) };
    const scriptUrl = pathToFileURL(resolve(import.meta.dir, SCRIPT)).href;
    const probe = spawnSync(process.execPath, ["--no-env-file", "--no-install", "-e", `
      import { judge } from ${JSON.stringify(scriptUrl)};
      console.log(JSON.stringify(judge(${JSON.stringify(run)}, ${JSON.stringify(root)})));
    `], {
      cwd: root,
      env: { ...gitEnvironment, GIT_COMMON_DIR: join(root, "missing-git-directory") },
      encoding: "utf8"
    });
    expect(probe.status).toBe(0);
    expect(JSON.parse(probe.stdout)).toEqual({
      code: 1,
      messages: [...generic.messages, ["error", `[coverage] failed test in ${file} · ${name}`]]
    });
  });

  test("lists at most five failures and truncates a long declared title", () => {
    const verdict = check.judge({ status: 1, stderr: failedOutput(cases.map(failed)) }, root);
    expect(verdict).toEqual({
      code: 1,
      messages: [
        ...generic.messages,
        ...[`${longName.slice(0, 119)}…`, ...cases.slice(1, 5)].map(
          (title): ["error", string] => ["error", `[coverage] failed test in ${file} · ${title}`]
        )
      ]
    });
  });

  test("falls back for malformed, truncated, extra or stdout-only result records", () => {
    const complete = failedOutput([failed(name)]);
    for (const run of [
      { stderr: failedOutput([`(fail) rectangle > ${name} [unfinished`]) },
      { stderr: complete.slice(0, complete.lastIndexOf("Ran ")) },
      { stderr: failedOutput([failed("synthetic assertion lookalike"), failed(name)], 1) },
      { stdout: complete, stderr: "" },
      { stderr: complete, error: new Error("synthetic capture failure") }
    ]) {
      expect(check.judge({ status: 1, ...run }, root)).toEqual(generic);
    }
  });

  test("refuses runtime-only titles, untracked or outside paths, and secret-shaped titles", () => {
    for (const stderr of [
      failedOutput([failed("synthetic arbitrary child text")]),
      failedOutput([failed(name)], 1, untracked),
      failedOutput([failed(name)], 1, `../${file}`),
      failedOutput([failed(name)], 1, `/private/${file}`),
      failedOutput([failed(`\x1b[31m${name}`)]),
      failedOutput([failed(secretName)])
    ]) {
      expect(check.judge({ status: 1, stderr }, root)).toEqual(generic);
    }
  });

  test("CLI diagnostic mode reports only fixed reasons when the failed identity cannot be verified", () => {
    const complete = failedOutput([failed(name)]);
    function committedFingerprint(path: string): string {
      const result = spawnSync("git", ["rev-parse", `HEAD:${path}`], {
        cwd: root, env: gitEnvironment, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]
      });
      expect(result.status).toBe(0);
      const blob = result.stdout.trim();
      expect(blob).toMatch(/^[a-f0-9]{40}$/);
      return blob;
    }
    const sourceBlob = committedFingerprint(file);
    const suggestionBlob = committedFingerprint(suggestionFile);
    const blobLine = (blobs: string[]) =>
      `[coverage] committed source blob fingerprints (not failed test identities): ${[...blobs].sort().join(" ")}`;
    const cases = [
      { stderr: complete.slice(0, complete.lastIndexOf("Ran ")), reason: "footer-unavailable" },
      { stderr: complete.replace("% Lines", "% Stmts"), reason: "table-unavailable" },
      { stderr: failedOutput([`(fail) rectangle > ${name} [unfinished`]), reason: "result-unreadable" },
      { stderr: failedOutput([failed("synthetic lookalike"), failed(name)], 1), reason: "result-count-mismatch",
        counts: "[coverage] result counts: footerFail=1 stderrFail=2 footerErrors=none repeatedRecords=0 anonymousRecords=0 outOfScopeRecords=0" },
      { stderr: failedOutput([failed(secretName)]), reason: "safe-candidates-unavailable" },
      { stderr: failedOutput([failed(name)], 1, untracked), reason: "committed-identity-unavailable",
        counts: "[coverage] attribution counts: safeCandidates=1 sourcesRead=0 sourcesUnavailable=1 nonliteralCandidates=0" },
      { stderr: failedOutput([failed("synthetic arbitrary child text")]), reason: "committed-identity-unavailable",
        counts: "[coverage] attribution counts: safeCandidates=1 sourcesRead=1 sourcesUnavailable=0 nonliteralCandidates=1",
        sourceBlobs: blobLine([sourceBlob]) },
      { stderr: failedOutput([failed("synthetic arbitrary child text"), failed("synthetic another child title"), `${untracked}:`, failed(name)], 3),
        reason: "committed-identity-unavailable",
        counts: "[coverage] attribution counts: safeCandidates=3 sourcesRead=1 sourcesUnavailable=1 nonliteralCandidates=2",
        sourceBlobs: blobLine([sourceBlob]) },
      { stderr: failedOutput(Array.from({ length: 6 }, (_, i) => failed(`synthetic unregistered title ${i}`))),
        reason: "committed-identity-unavailable",
        counts: "[coverage] attribution counts: safeCandidates=5 sourcesRead=1 sourcesUnavailable=0 nonliteralCandidates=5",
        sourceBlobs: blobLine([sourceBlob]) },
      { stderr: failedOutput([failed("synthetic first runtime-only title"), `${suggestionFile}:`, failed("synthetic second runtime-only title")], 2),
        reason: "committed-identity-unavailable",
        counts: "[coverage] attribution counts: safeCandidates=2 sourcesRead=2 sourcesUnavailable=0 nonliteralCandidates=2",
        sourceBlobs: blobLine([sourceBlob, suggestionBlob]) },
      { stdout: complete, stderr: "", reason: "stderr-unavailable" },
      { stderr: complete, error: new Error(secretName), reason: "child-capture-error" },
      { stderr: complete, signal: "SIGTERM", reason: "child-signal" },
      { stderr: complete, status: 2, reason: "child-exit" }
    ];
    for (const { reason, counts, sourceBlobs, ...run } of cases) {
      const metadata = `[coverage] child: status=${run.status ?? 1} signal=${run.signal ?? "none"} error=${run.error ? "other" : "none"} stdoutBytes=${Buffer.byteLength(run.stdout ?? "", "utf8")} stderrBytes=${Buffer.byteLength(run.stderr ?? "", "utf8")}`;
      const messages: ReturnType<CoverageCheck["judge"]>["messages"] = [
        ...generic.messages, ["error", `[coverage] failure diagnostic: ${reason}`], ["error", metadata]
      ];
      if (counts) messages.push(["error", counts]);
      if (sourceBlobs) messages.push(["error", sourceBlobs]);
      expect(check.judge({ status: 1, ...run }, root, { diagnostics: true })).toEqual({ code: 1, messages });
    }
    expect(check.judge({ status: 1, stderr: complete }, root, { diagnostics: true })).toEqual({
      code: 1,
      messages: [...generic.messages, ["error", `[coverage] failed test in ${file} · ${name}`]]
    });
    // A trustworthy committed identity still wins; never add unresolved aggregate counts.
    const mixed = failedOutput([failed("synthetic arbitrary child text"), failed(name)]);
    expect(check.judge({ status: 1, stderr: mixed }, root, { diagnostics: true })).toEqual({
      code: 1,
      messages: [...generic.messages, ["error", `[coverage] failed test in ${file} · ${name}`]]
    });
    // A changed working-tree file cannot become the committed-source fingerprint.
    const committedFixture = readFileSync(join(root, file));
    const dynamic = failedOutput([failed("synthetic working-only test")]);
    try {
      writeFileSync(join(root, file), 'test("synthetic working-only test", () => {});\n');
      expect(check.judge({ status: 1, stderr: dynamic }, root, { diagnostics: true }).messages).toEqual([
        ...generic.messages,
        ["error", "[coverage] failure diagnostic: committed-identity-unavailable"],
        ["error", `[coverage] child: status=1 signal=none error=none stdoutBytes=0 stderrBytes=${Buffer.byteLength(dynamic, "utf8")}`],
        ["error", "[coverage] attribution counts: safeCandidates=1 sourcesRead=1 sourcesUnavailable=0 nonliteralCandidates=1"],
        ["error", blobLine([sourceBlob])]
      ]);
    } finally { writeFileSync(join(root, file), committedFixture); }
  });

  test("a count mismatch reports only bounded counts and never a candidate identity", () => {
    const cases = [
      { stderr: failedOutput([], 1), counts: "footerFail=1 stderrFail=0 footerErrors=none repeatedRecords=0 anonymousRecords=0 outOfScopeRecords=0" },
      { stderr: failedOutput([failed(secretName)], 2).replace(" 2 expect() calls", " 1 error\n 2 expect() calls"),
        counts: "footerFail=2 stderrFail=1 footerErrors=1 repeatedRecords=0 anonymousRecords=0 outOfScopeRecords=0" },
      { stderr: failedOutput([failed(name)], 1_000_001).replace(" 2 expect() calls", " 1000001 errors\n 2 expect() calls"),
        counts: "footerFail=other stderrFail=1 footerErrors=other repeatedRecords=0 anonymousRecords=0 outOfScopeRecords=0" },
      { stderr: failedOutput([failed(name), failed(secretName)], 1).replace(" 2 expect() calls", " 1 error\n 2 errors\n 2 expect() calls"),
        counts: "footerFail=1 stderrFail=2 footerErrors=other repeatedRecords=0 anonymousRecords=0 outOfScopeRecords=0" },
      { stderr: failedOutput([failed(name), `(fail) rectangle > ${name} [12.00ms]`], 1).replace(" 2 expect() calls", " 1 error\n 2 expect() calls"),
        counts: "footerFail=1 stderrFail=2 footerErrors=1 repeatedRecords=1 anonymousRecords=0 outOfScopeRecords=0" },
      { stderr: failedOutput([failed(secretName), `(fail) (unnamed) [0.01ms]`, `(fail) (unhandled error) [0.02ms]`], 1, untracked).replace(" 2 expect() calls", " 1 error\n 2 expect() calls"),
        counts: "footerFail=1 stderrFail=3 footerErrors=1 repeatedRecords=0 anonymousRecords=2 outOfScopeRecords=0" },
      { stderr: failedOutput([failed(name), `../${file}:`, failed(name)], 1),
        counts: "footerFail=1 stderrFail=2 footerErrors=none repeatedRecords=0 anonymousRecords=0 outOfScopeRecords=1" }
    ];
    for (const { stderr, counts } of cases) {
      expect(check.judge({ status: 1, stderr }, root)).toEqual(generic);
      expect(check.judge({ status: 1, stderr }, root, { diagnostics: true })).toEqual({
        code: 1,
        messages: [
          ...generic.messages,
          ["error", "[coverage] failure diagnostic: result-count-mismatch"],
          ["error", `[coverage] child: status=1 signal=none error=none stdoutBytes=0 stderrBytes=${Buffer.byteLength(stderr, "utf8")}`],
          ["error", `[coverage] result counts: ${counts}`]
        ]
      });
    }
  });

  test("reports bounded child exit metadata without exposing messages, arbitrary codes or output", () => {
    const stdout = "Synthetic output α";
    const stderr = failedOutput([failed(secretName)]);
    const error = Object.assign(new Error(secretName), { code: "ENOBUFS" });
    const reason: ["error", string] = ["error", "[coverage] failure diagnostic: child-capture-error"];
    const metadata = (signal: string, code: string) =>
      `[coverage] child: status=null signal=${signal} error=${code} stdoutBytes=${Buffer.byteLength(stdout, "utf8")} stderrBytes=${Buffer.byteLength(stderr, "utf8")}`;
    expect(check.judge({ status: null, stdout, stderr, error, signal: "SIGTERM" }, root, { diagnostics: true })).toEqual({
      code: 1,
      messages: [...generic.messages, reason, ["error", metadata("SIGTERM", "ENOBUFS")]]
    });
    expect(check.judge({
      status: null, stdout, stderr, error: Object.assign(new Error(secretName), { code: secretName }), signal: secretName
    }, root, { diagnostics: true })).toEqual({
      code: 1,
      messages: [...generic.messages, reason, ["error", metadata("other", "other")]]
    });
  });

  test("preserves launch failure and signal handling", () => {
    expect(check.judge({ status: null, error: new Error("synthetic ENOENT") }, root)).toEqual({
      code: 1,
      messages: [["error", "[coverage] the test run did not complete"]]
    });
    expect(check.judge({ status: null, signal: "SIGTERM", stderr: failedOutput([failed(name)]) }, root)).toEqual(generic);
  });
});

/**
 * The inner coverage run writes plugin fixtures through TMPDIR. On a quota-limited tmpfs that
 * fails with EDQUOT even though the assertions are sound, so the runner gives it an owned local
 * scratch. These cover the pure path and env plumbing, not the filesystem Creation itself.
 */
describe("coverage test command", () => {
  test("runs full coverage with the existing bounded Verify per-test timeout", () => {
    expect(TEST_TIMEOUT_MS).toBe(60_000);
    expect([...check.COVERAGE_TEST_ARGS]).toEqual(["test", "--coverage", "--timeout", String(TEST_TIMEOUT_MS)]);
  });
});

describe("coverage scratch directory", () => {
  test("names a stable root under an owned base", () => {
    expect(check.coverageTempRoot("/home/author")).toBe("/home/author/.open-book-studio/coverage-tmp");
  });

  test("a scratch overrides TMPDIR without dropping other environment values", () => {
    const inherited = { KEEP: "yes", TMPDIR: "/system/tmp" };
    expect(check.coverageScratchEnv("/owned/run-1", inherited)).toEqual({
      KEEP: "yes",
      TMPDIR: "/owned/run-1"
    });
    expect(inherited.TMPDIR).toBe("/system/tmp"); // no mutation of the caller's environment
  });

  test("no scratch leaves the inherited environment alone", () => {
    expect(check.coverageScratchEnv(null, { KEEP: "yes" })).toBeUndefined();
  });
});
