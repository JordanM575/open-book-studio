import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import {
  archiveIsSafe,
  binaryIsSafe,
  collect,
  redactText,
  safeArtifactName,
  safeToken
} from "../../../scripts/ci-failure-traces.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const script = join(root, "scripts", "ci-failure-traces.mjs");

// Built at runtime: this file must never contain a key-shaped literal for the secret scan.
function joinParts(...parts: string[]): string {
  return parts.join("");
}
const BODY = joinParts("Q7mZ2vN8pR4sT6xY9aB3cD5eF", "7gH1jK2");
const KEY = `${joinParts("sk", "-", "or-v1")}-${BODY}`;

/** Minimal local-header ZIP with a DEFLATE member, built without a new dependency. */
function deflatedZip(text: string): Buffer {
  const name = Buffer.from("trace.json");
  const plain = Buffer.from(text);
  const packed = deflateRawSync(plain);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(packed.length, 18);
  header.writeUInt32LE(plain.length, 22);
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, name, packed]);
}

describe("CI failure traces", () => {
  let base = "";
  let logsDir = "";
  let artifactsDir = "";
  let outDir = "";

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "ci-traces-test-"));
    logsDir = join(base, "logs");
    artifactsDir = join(base, "raw");
    outDir = join(base, "upload");
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  test("redaction and bounding keep prose but never a key", () => {
    expect(redactText(`boom ${KEY}\nquiet\n`)).toBe(`boom sk-or-[redacted]\nquiet\n`);
    expect(redactText("ordinary prose stays\n")).toBe("ordinary prose stays\n");
    expect(redactText(Array.from({ length: 5000 }, () => "line").join("\n"))).toContain("[truncated]");
    expect(safeToken(`../${KEY}.png`)).not.toContain(BODY);
    expect(safeArtifactName("screenshot", 2, `../${KEY}.png`)).toMatch(/^screenshot-2-.*\.png$/);
    expect(safeArtifactName("screenshot", 2, `../${KEY}.png`)).not.toContain(BODY);
    expect(binaryIsSafe(Buffer.from("PK\x03\x04 plain zip", "utf8"))).toBe(true);
    expect(binaryIsSafe(Buffer.from(`PK\x03\x04 ${KEY}`, "utf8"))).toBe(false);
  });

  test("compressed trace entries are inspected, not trusted by their compressed bytes", async () => {
    expect(archiveIsSafe(deflatedZip("ordinary trace line"))).toBe(true);
    const secretZip = deflatedZip(`request Authorization: Bearer ${KEY}`);
    expect(secretZip.includes(Buffer.from(KEY))).toBe(false);
    expect(binaryIsSafe(secretZip)).toBe(true);
    expect(archiveIsSafe(secretZip)).toBe(false);
    expect(archiveIsSafe(Buffer.from("not a zip"))).toBe(false);

    const run = join(artifactsDir, "compressed-secret");
    await mkdirAll(run);
    await writeFile(join(run, "trace.zip"), secretZip);
    const summary = await collect({ logsDir, artifactsDir, outDir });
    expect(summary.skipped).toBeGreaterThanOrEqual(1);
    expect((await readdir(outDir)).some((name) => name.startsWith("trace-"))).toBe(false);
    const manifest = JSON.parse(await readFile(join(outDir, "index.json"), "utf8"));
    expect(manifest.skipped.some((entry: { reason: string }) => entry.reason === "secret-shaped binary withheld")).toBe(true);
    expect(JSON.stringify(manifest)).not.toContain(BODY);
  });

  test("gate wrapper preserves the command's exit code and writes a redacted log", () => {
    const dir = join(base, "wrapper-logs");
    const result = spawnSync(
      process.execPath,
      [
        script,
        "gate",
        "lint",
        "--",
        process.execPath,
        "-e",
        "console.log('Bearer ' + 'A'.repeat(20)); process.exit(7)"
      ],
      { cwd: root, env: { ...process.env, CI_GATE_LOG_DIR: dir }, encoding: "utf8" }
    );
    expect(result.status).toBe(7);
    expect(result.stdout).toContain("Bearer [redacted]");
    expect(result.stdout).not.toContain("AAAAAAAA");
    return readFile(join(dir, "lint.log"), "utf8").then((log) => {
      expect(log).toContain("Bearer [redacted]");
      expect(log).not.toContain("AAAAAAAA");
      return readFile(join(dir, "lint.json"), "utf8").then((marker) => {
        expect(JSON.parse(marker).code).toBe(7);
      });
    });
  });

  test("collector redacts logs and fixtures, withholds secret binaries and drops raw inputs", async () => {
    const rawRun = join(artifactsDir, "a11y-failure-abc");
    const fixtures = join(rawRun, "fixtures");
    await mkdirAll(logsDir, rawRun, fixtures);
    await writeFile(join(logsDir, "lint.log"), `boom ${KEY}\nThe keeper counted the gulls.\n`);
    await writeFile(join(logsDir, "lint.json"), `${JSON.stringify({ gate: "lint", code: 1 })}\n`);
    await writeFile(join(rawRun, "console.log"), `page error ${KEY}\n`);
    await writeFile(join(rawRun, "shot.png"), Buffer.from("89504e470d0a1a0a0000000049454e44ae426082", "hex"));
    await writeFile(join(rawRun, "trace.zip"), Buffer.from(`PK\x03\x04 ${KEY}`, "utf8"));
    await writeFile(join(fixtures, "synthetic.json"), `{${joinParts('"api', 'Key"')}: "${joinParts("super", "secret")}"}`);

    const summary = await collect({ logsDir, artifactsDir, outDir });
    expect(summary.gates).toBe(1);
    expect(summary.artifacts).toBeGreaterThanOrEqual(3);
    expect(summary.skipped).toBeGreaterThanOrEqual(1);

    const names = await readdir(outDir);
    expect(names).toContain("index.json");
    expect(names.some((name) => name.startsWith("log-") && name.includes("lint"))).toBe(true);
    expect(names.some((name) => name.startsWith("screenshot-"))).toBe(true);
    expect(names.some((name) => name.startsWith("fixture-"))).toBe(true);
    expect(names.some((name) => name.startsWith("trace-"))).toBe(false);

    for (const name of names) {
      const content = await readFile(join(outDir, name));
      expect(content.toString("utf8")).not.toContain(BODY);
      expect(name).not.toContain("..");
      expect(name).not.toContain(BODY);
    }
    const manifest = JSON.parse(await readFile(join(outDir, "index.json"), "utf8"));
    expect(manifest.gates).toEqual([{ gate: "lint", code: 1 }]);
    expect(manifest.skipped.some((entry: { reason: string }) => entry.reason === "secret-shaped binary withheld")).toBe(true);
    expect(JSON.stringify(manifest)).not.toContain(BODY);
    expect((await stat(join(outDir, "index.json"))).size).toBeGreaterThan(0);
    await expect(stat(logsDir)).rejects.toThrow();
    await expect(stat(artifactsDir)).rejects.toThrow();
  });
});

describe("Gitea workflow failure upload", () => {
  test("every named gate keeps its command and each job collects and uploads on failure", async () => {
    const verify = await readFile(join(root, ".gitea", "workflows", "verify.yml"), "utf8");
    const release = await readFile(join(root, ".gitea", "workflows", "release.yml"), "utf8");
    const gates = [
      "build-info",
      "lint",
      "typecheck",
      "tests",
      "quarantine",
      "waiver",
      "coverage",
      "desktop-build",
      "web-build",
      "security",
      "browser",
      "a11y",
      "visual",
      "smoke"
    ];
    for (const gate of gates) expect(verify).toContain(`gate ${gate} --`);
    expect((verify.match(/if: failure\(\)/g) ?? []).length).toBe(6);
    expect(release).toContain("gate release -- xvfb-run -a bun run release");
    expect((release.match(/if: failure\(\)/g) ?? []).length).toBe(2);
    for (const text of [verify, release]) {
      expect(text).toContain("CI_GATE_LOG_DIR: out/ci-gate-logs");
      expect(text).toContain("STUDIO_FAILURE_ARTIFACT_DIR: out/ci-failure-artifacts");
      expect(text).toContain("node scripts/ci-failure-traces.mjs collect");
      expect(text).toContain("uses: actions/upload-artifact@v4");
      expect(text).toContain("path: out/ci-failure-trace");
    }
  });
});

async function mkdirAll(...dirs: string[]): Promise<void> {
  for (const dir of dirs) await mkdir(dir, { recursive: true });
}
