#!/usr/bin/env node
/**
 * Workflow-side gate wrapper and failure-trace collector (spec 012 T021, non-external part).
 *
 *   node scripts/ci-failure-traces.mjs gate <name> -- <command> [args...]
 *     Runs the command unchanged, streams its output through the shared redaction helper, keeps a
 *     bounded redacted log and a failure marker under CI_GATE_LOG_DIR, and exits with the command's
 *     own code. A failing gate therefore still fails the job.
 *
 *   node scripts/ci-failure-traces.mjs collect
 *     Copies those logs and the T027 failure artifacts into a bounded, redacted upload folder
 *     (out/ci-failure-trace), writes a manifest with no paths or values, removes the raw inputs,
 *     and exits 0: a collection hiccup must never mask an earlier gate failure.
 *
 * Nothing here uploads by itself; the workflow's upload step runs only `if: failure()`.
 */
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { ARTIFACT_ROOT_ENV, redactLine } from "./failure-artifacts.mjs";

const DEFAULT_LOG_DIR = "out/ci-gate-logs";
const DEFAULT_ARTIFACT_ROOT = "out/ci-failure-artifacts";
const DEFAULT_TRACE_DIR = "out/ci-failure-trace";

const MAX_LOG_BYTES = 1_048_576;
const MAX_TEXT_BYTES = 262_144;
const MAX_MANIFEST_BYTES = 65_536;
const MAX_BINARY_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_LINES = 4_000;
const MAX_FILES = 120;
const MAX_DEPTH = 3;

// Built from a char code so the linter does not see a control character in a regex literal.
const ESCAPE = String.fromCharCode(27);
const ANSI = new RegExp(`${ESCAPE}\\[[0-9;]*m`, "g");

/** Reduce any untrusted name to a flat, secret-free token; no separators, no paths, no prose. */
export function safeToken(value, max = 48) {
  const cleaned = String(value ?? "")
    .replace(ANSI, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, max);
  const redacted = redactLine(cleaned)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, max);
  return redacted || "item";
}

/** A flat upload filename built only from a kind, an index and a sanitized source name. */
export function safeArtifactName(kind, index, filename) {
  const base = safeToken(filename, 60);
  const extension = /\.[a-z0-9]+$/i.exec(base)?.[0] ?? "";
  const stem = extension ? base.slice(0, -extension.length) : base;
  return `${safeToken(kind, 16)}-${index}-${stem || "artifact"}${extension}`;
}

/** Redact one bounded text artifact. Never returns a secret-shaped string. */
export function redactText(value, maxBytes = MAX_TEXT_BYTES, maxLines = MAX_LINES) {
  const lines = String(value ?? "").replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const kept = [];
  let bytes = 0;
  let truncated = lines.length > maxLines;
  for (const line of lines.slice(0, maxLines)) {
    const safe = `${redactLine(line.replace(ANSI, ""))}\n`;
    const size = Buffer.byteLength(safe);
    if (bytes + size > maxBytes) {
      truncated = true;
      break;
    }
    kept.push(safe);
    bytes += size;
  }
  if (truncated) kept.push("[truncated]\n");
  return kept.join("");
}

/** A binary artifact is uploaded only when it holds no secret-shaped bytes. */
export function binaryIsSafe(bytes) {
  const asText = bytes.toString("latin1");
  return redactLine(asText) === asText;
}

/**
 * A ZIP trace is uploaded only when every local entry can be decompressed, bounded and checked.
 * Compressed bytes alone prove nothing: a DEFLATE member can hide a bearer token from `redactLine`.
 * An archive with a data descriptor, unsupported method, malformed header or oversized member is
 * withheld rather than partially verified. No entry is rewritten; an unsafe archive is not uploaded.
 */
export function archiveIsSafe(bytes) {
  const headerSize = 30;
  const localSignature = 0x04034b50;
  if (!Buffer.isBuffer(bytes) || bytes.length < headerSize || bytes.readUInt32LE(0) !== localSignature) {
    return false;
  }
  let offset = 0;
  let entries = 0;
  while (offset + headerSize <= bytes.length && bytes.readUInt32LE(offset) === localSignature) {
    if (++entries > 64) return false;
    const flags = bytes.readUInt16LE(offset + 6);
    const method = bytes.readUInt16LE(offset + 8);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    // A streaming writer's sizes live in a trailing data descriptor; we cannot bound that member.
    if ((flags & 0x08) !== 0) return false;
    const compressedSize = bytes.readUInt32LE(offset + 18);
    const uncompressedSize = bytes.readUInt32LE(offset + 22);
    if (method !== 0 && method !== 8) return false;
    if (compressedSize > MAX_BINARY_BYTES || uncompressedSize > MAX_BINARY_BYTES) return false;
    const start = offset + headerSize + nameLength + extraLength;
    const end = start + compressedSize;
    if (end > bytes.length) return false;
    const packed = bytes.subarray(start, end);
    let plain;
    try {
      plain = method === 0
        ? packed
        : inflateRawSync(packed, { maxOutputLength: MAX_BINARY_BYTES });
    } catch {
      return false;
    }
    if (plain.length !== uncompressedSize) return false;
    const text = plain.toString("latin1");
    if (redactLine(text) !== text) return false;
    offset = end;
  }
  return entries > 0;
}

function lineSink(target, onLine) {
  let pending = "";
  return {
    push(chunk) {
      pending += chunk.toString("utf8");
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) onLine(line, target);
    },
    flush() {
      if (pending) {
        onLine(pending, target);
        pending = "";
      }
    }
  };
}

/** Run one named gate, keeping a bounded redacted log and returning its exact exit code. */
export async function runGate(argv, logDir = resolve(DEFAULT_LOG_DIR)) {
  const [name, separator, ...command] = argv;
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name ?? "") || separator !== "--" || command.length === 0) {
    console.error("[ci-traces] usage: ci-failure-traces.mjs gate <name> -- <command> [args...]");
    return 2;
  }
  const gate = safeToken(name, 40);
  await mkdir(logDir, { recursive: true });
  const log = createWriteStream(join(logDir, `${gate}.log`), { flags: "w" });
  let bytes = 0;
  let truncated = false;
  const onLine = (raw, target) => {
    const safe = `${redactLine(raw.replace(ANSI, ""))}\n`;
    target.write(safe);
    const size = Buffer.byteLength(safe);
    if (!truncated && bytes + size <= MAX_LOG_BYTES) {
      log.write(safe);
      bytes += size;
    } else if (!truncated) {
      truncated = true;
      log.write("[truncated]\n");
    }
  };
  const standard = lineSink(process.stdout, onLine);
  const error = lineSink(process.stderr, onLine);
  const child = spawn(command[0], command.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => standard.push(chunk));
  child.stderr.on("data", (chunk) => error.push(chunk));
  const code = await new Promise((done) => {
    child.on("exit", (exitCode) => done(exitCode ?? 1));
    child.on("error", () => done(1));
  });
  standard.flush();
  error.flush();
  await new Promise((done) => log.end(done));
  await writeFile(
    join(logDir, `${gate}.json`),
    `${JSON.stringify({ gate, code, at: new Date().toISOString() })}\n`
  );
  return code;
}

async function entries(dir) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

function contains(parent, child) {
  const rest = relative(parent, child);
  return rest === "" || (!rest.startsWith("..") && !isAbsolute(rest));
}

/**
 * Build the bounded redacted upload directory. The returned summary contains counts only:
 * no source paths, no log values, no fixture text.
 */
export async function collect({
  logsDir = resolve(process.env.CI_GATE_LOG_DIR || DEFAULT_LOG_DIR),
  artifactsDir = resolve(process.env[ARTIFACT_ROOT_ENV] || DEFAULT_ARTIFACT_ROOT),
  outDir = resolve(process.env.CI_FAILURE_TRACE_DIR || DEFAULT_TRACE_DIR)
} = {}) {
  logsDir = resolve(logsDir);
  artifactsDir = resolve(artifactsDir);
  outDir = resolve(outDir);
  await mkdir(outDir, { recursive: true });

  const gates = new Map();
  const artifacts = [];
  const skipped = new Map();
  const skip = (reason) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
  let total = 0;
  let index = 0;

  const add = async (kind, filename, bytes, content) => {
    if (artifacts.length >= MAX_FILES) return skip("file count limit");
    if (total + bytes > MAX_TOTAL_BYTES) return skip("total size limit");
    const name = safeArtifactName(kind, index, filename);
    await writeFile(join(outDir, name), content);
    total += bytes;
    artifacts.push({ name, kind, bytes });
  };

  for (const entry of await entries(logsDir)) {
    if (!entry.isFile()) continue;
    const file = join(logsDir, entry.name);
    if (entry.name.endsWith(".log")) {
      const content = redactText(await readFile(file, "utf8"), MAX_LOG_BYTES);
      await add("log", entry.name, Buffer.byteLength(content), content);
    } else if (entry.name.endsWith(".json")) {
      try {
        const marker = JSON.parse(await readFile(file, "utf8"));
        const gate = safeToken(marker.gate ?? entry.name, 40);
        gates.set(gate, { gate, code: Number.isInteger(marker.code) ? marker.code : 1 });
      } catch {
        skip("malformed gate marker");
      }
    }
  }

  const textExtensions = [".log", ".txt", ".json", ".md"];
  const binaryExtensions = [".png", ".jpg", ".jpeg", ".zip", ".webm"];
  const walk = async (dir, depth) => {
    if (depth > MAX_DEPTH) return;
    for (const entry of await entries(dir)) {
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name), depth + 1);
        continue;
      }
      if (!entry.isFile()) {
        skip("non-regular artifact");
        continue;
      }
      const extension = entry.name.slice(entry.name.lastIndexOf(".")).toLowerCase();
      const isText = textExtensions.includes(extension);
      const isBinary = binaryExtensions.includes(extension);
      if (!isText && !isBinary) {
        skip("unsupported artifact type");
        continue;
      }
      const info = await stat(join(dir, entry.name)).catch(() => null);
      if (!info?.isFile()) {
        skip("unreadable artifact");
        continue;
      }
      const cap = isText ? MAX_TEXT_BYTES : MAX_BINARY_BYTES;
      if (info.size > cap) {
        skip("per-file size limit");
        continue;
      }
      const bytes = await readFile(join(dir, entry.name));
      if (isBinary && (!binaryIsSafe(bytes) || (extension === ".zip" && !archiveIsSafe(bytes)))) {
        skip("secret-shaped binary withheld");
        continue;
      }
      const kind = entry.name.toLowerCase().endsWith(".png")
        ? "screenshot"
        : extension === ".zip"
          ? "trace"
          : /fixture/i.test(dir)
            ? "fixture"
            : "log";
      if (isBinary) {
        await add(kind, entry.name, bytes.byteLength, bytes);
      } else {
        const content = redactText(bytes.toString("utf8"));
        await add(kind, entry.name, Buffer.byteLength(content), content);
      }
    }
  };
  await walk(artifactsDir, 0);

  const manifest = {
    generatedAt: new Date().toISOString(),
    gates: [...gates.values()],
    artifacts,
    skipped: [...skipped.entries()].map(([reason, count]) => ({ reason, count })),
    limits: {
      textBytes: MAX_TEXT_BYTES,
      binaryBytes: MAX_BINARY_BYTES,
      totalBytes: MAX_TOTAL_BYTES,
      files: MAX_FILES
    }
  };
  await writeFile(join(outDir, "index.json"), redactText(JSON.stringify(manifest, null, 2), MAX_MANIFEST_BYTES));

  // Raw inputs can contain unredacted console text; delete them once the copies are safe. Never
  // delete a directory that contains the upload folder.
  for (const raw of [logsDir, artifactsDir]) {
    if (raw === resolve("/") || contains(raw, outDir)) continue;
    await rm(raw, { recursive: true, force: true });
  }

  return {
    gates: gates.size,
    artifacts: artifacts.length,
    bytes: total,
    skipped: [...skipped.values()].reduce((sum, count) => sum + count, 0)
  };
}

// Importing the module (a test) exposes the helpers; only a direct invocation runs the CLI.
const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "gate") {
    process.exit(await runGate(args, resolve(process.env.CI_GATE_LOG_DIR || DEFAULT_LOG_DIR)));
  } else if (mode === "collect") {
    const options = {};
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === "--logs") options.logsDir = args[i + 1];
      else if (args[i] === "--artifacts") options.artifactsDir = args[i + 1];
      else if (args[i] === "--out") options.outDir = args[i + 1];
    }
    try {
      const summary = await collect(options);
      console.log(
        `[ci-traces] ${summary.artifacts} redacted artifacts (${summary.bytes} bytes), ` +
          `${summary.gates} gate markers, ${summary.skipped} withheld; paths and values withheld`
      );
    } catch (error) {
      console.error(`[ci-traces] collection warning: ${redactLine(error?.message ?? error)}`);
    }
    // The job already failed; this step must not add a masking error of its own.
    process.exit(0);
  } else {
    console.error("[ci-traces] usage: ci-failure-traces.mjs gate <name> -- <cmd> | collect");
    process.exit(2);
  }
}
