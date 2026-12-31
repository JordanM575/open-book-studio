#!/usr/bin/env node
/**
 * Local native web-asset custody only. It does not admit a host, device,
 * SDK, signing identity, native capability, or a provider request.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildVars } from "./build-vars.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const receiptPath = join(root, "apps/mobile/build/native-web-custody.json");
// Pinned Capacitor 8.5.3 no-Cordova-plugin iOS copy writes only these empty wrappers.
const generatedCapacitorFiles = new Set(["cordova.js", "cordova_plugins.js"]);
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

function sourceIdentity() {
  if (git("status", "--porcelain=v1", "--untracked-files=normal")) throw new Error("Native asset custody requires a clean source checkout.");
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const embeddedCommit = git("rev-parse", "--short=12", "HEAD");
  return {
    commit, tree, embeddedCommit, version: buildVars().version,
    lockSha256: sha256(readFileSync(join(root, "bun.lock")))
  };
}

/** Exact byte inventory, including entry point, chunks, CSS and static files. */
export function webInventory(directory) {
  const files = {};
  const visit = (absolute, relative = "") => {
    const info = lstatSync(absolute);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Unexpected asset directory.");
    for (const name of readdirSync(absolute).sort()) {
      const child = join(absolute, name);
      const path = relative ? `${relative}/${name}` : name;
      const entry = lstatSync(child);
      if (entry.isSymbolicLink()) throw new Error("Unexpected asset symlink.");
      if (entry.isDirectory()) visit(child, path);
      else if (entry.isFile()) {
        const bytes = readFileSync(child);
        // defineProperty avoids special object keys such as __proto__.
        Object.defineProperty(files, path, {
          value: { bytes: bytes.length, sha256: sha256(bytes) }, enumerable: true
        });
      } else throw new Error("Unexpected non-file web asset.");
    }
  };
  visit(directory);
  if (!Object.hasOwn(files, "index.html") || files["index.html"].bytes === 0) throw new Error("Missing web entry point.");
  return files;
}

function sameIdentity(left, right) {
  return left?.commit === right.commit && left?.tree === right.tree &&
    left?.embeddedCommit === right.embeddedCommit && left?.version === right.version && left?.lockSha256 === right.lockSha256;
}

export function verifyAssets(expected, actual, packaged = false) {
  if (!expected || typeof expected !== "object" || !Object.hasOwn(expected, "index.html")) throw new Error("Missing asset receipt.");
  for (const path of Object.keys(expected)) {
    const before = expected[path], after = actual[path];
    if (!Object.hasOwn(actual, path) || before?.bytes !== after?.bytes || before?.sha256 !== after?.sha256) {
      throw new Error("Web asset missing or changed.");
    }
  }
  if (packaged) {
    for (const path of generatedCapacitorFiles) {
      // The pinned no-Cordova-plugin copy emits both root wrappers. If a
      // wrapper was already part of dist, the ordinary exact check above wins.
      if (!Object.hasOwn(actual, path)) throw new Error("Missing generated Cordova wrapper.");
    }
  }
  for (const path of Object.keys(actual)) {
    if (Object.hasOwn(expected, path)) continue;
    const entry = actual[path];
    if (!packaged || !generatedCapacitorFiles.has(path) || entry?.bytes !== 0 || entry.sha256 !== EMPTY_SHA256) {
      throw new Error("Unexpected web asset.");
    }
  }
}

export function verifyReceipt(receipt, identity, assets) {
  if (receipt?.schema !== 1 || !sameIdentity(receipt.source, identity)) throw new Error("Native web custody receipt is missing or from a different source.");
  verifyAssets(receipt.assets, assets);
}

function readReceipt() {
  return JSON.parse(readFileSync(receiptPath, "utf8"));
}

function build() {
  const source = sourceIdentity();
  mkdirSync(dirname(receiptPath), { recursive: true });
  // A failed rebuild cannot leave a prior receipt valid.
  writeFileSync(receiptPath, "null\n");
  const child = spawnSync("bun", ["run", "build:web"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, GIT_COMMIT: source.embeddedCommit }
  });
  if (child.status !== 0) throw new Error("Fresh native web build failed.");
  if (!sameIdentity(sourceIdentity(), source)) throw new Error("Source changed during native web build.");
  const assets = webInventory(dist);
  writeFileSync(receiptPath, JSON.stringify({ schema: 1, source, assets }, null, 2) + "\n");
}

function verify(packageDirectory) {
  const receipt = readReceipt();
  const source = sourceIdentity();
  verifyReceipt(receipt, source, webInventory(dist));
  if (packageDirectory) verifyAssets(receipt.assets, webInventory(packageDirectory), true);
  console.log(`[native-web-custody] commit=${source.commit} tree=${source.tree} version=${source.version} lockSha256=${source.lockSha256} assets=${Object.keys(receipt.assets).length} stage=${packageDirectory ? "packaged" : "dist"}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [, , command, packageDirectory, ...extra] = process.argv;
    if (extra.length) throw new Error("Unexpected native custody arguments.");
    if (command === "build" && !packageDirectory) build();
    else if (command === "verify-dist" && !packageDirectory) verify();
    else if (command === "verify-package" && packageDirectory) verify(resolve(packageDirectory));
    else throw new Error("Use build, verify-dist or verify-package <public directory>.");
  } catch (error) {
    console.error(`[native-web-custody] ${error instanceof Error ? error.message : "Custody check failed."}`);
    process.exitCode = 1;
  }
}
