#!/usr/bin/env node
/**
 * Linux built-app regression for Reader Review library ownership.
 *
 * Run after `bun run build`, inside the loopback-only Bubblewrap confinement described in the
 * design (private network namespace, loopback as the only link, no default route, zero
 * capabilities, NoNewPrivs). This runner verifies that confinement before launching Electron,
 * keeps the normal Electron sandbox enabled (no --no-sandbox), performs Prepare and the
 * provider-named Start through visible controls, switches the current registration only
 * through the existing preload `library.open(knownFixtureRoot)`, and checks the sealed
 * synthetic book/chapter files and the absence of any report creation through shutdown.
 *
 * Usage: node scripts/reader-review-library-check.mjs <library-before-start-switch|library-fetch-barrier-switch>
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, lstat, mkdir, mkdtemp, readFile, readdir, realpath, readlink, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import sample from "../apps/desktop/src/main/review/reader-review-sample.json" with { type: "json" };
import { headlessEnvironment } from "./headless-environment.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const appDir = join(root, "apps", "desktop");
const build = join(appDir, "out");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const scenario = process.argv[2];
const KNOWN = [sample.librarySwitchScenario, sample.libraryFetchScenario];

function chapterFile(chapter) {
  return [
    "---", "id: " + chapter.id, "title: " + chapter.title, "order: " + chapter.order, "version: 1",
    "createdAt: " + sample.book.createdAt, "updatedAt: " + sample.book.updatedAt, "---", "", chapter.body
  ].join("\n");
}

async function writeFixture(scratch) {
  const profile = join(scratch, "profile");
  const libraryRoot = join(scratch, "library");
  const books = join(libraryRoot, "books");
  const book = join(books, sample.book.id);
  const chapters = join(book, "chapters");
  for (const path of [profile, libraryRoot, books, book, chapters]) await mkdir(path, { mode: 0o700 });
  const mode = { mode: 0o600, flag: "wx" };
  await writeFile(join(profile, "studio.json"), JSON.stringify({ libraryRoot }) + "\n", mode);
  await writeFile(join(book, "book.json"), JSON.stringify(sample.book) + "\n", mode);
  await writeFile(join(chapters, sample.first.filename), chapterFile(sample.first), mode);
  assert.equal(sha256(chapterFile(sample.selected)), sample.selected.hash);
  await writeFile(join(chapters, sample.selected.filename), chapterFile(sample.selected), mode);
  return { profile, libraryRoot };
}

async function sealedFingerprint(libraryRoot) {
  const sealed = [
    join(libraryRoot, "books", sample.book.id, "book.json"),
    join(libraryRoot, "books", sample.book.id, "chapters", sample.first.filename),
    join(libraryRoot, "books", sample.book.id, "chapters", sample.selected.filename)
  ];
  const entries = [];
  for (const file of sealed) entries.push([relative(libraryRoot, file), sha256(await readFile(file))]);
  return sha256(JSON.stringify(entries));
}

async function bookInventory(libraryRoot) {
  const bookDir = join(libraryRoot, "books", sample.book.id);
  const found = [];
  async function walk(directory) {
    for (const name of await readdir(directory)) {
      if (name === ".studio") continue;
      const path = join(directory, name);
      const info = await lstat(path);
      if (info.isDirectory()) await walk(path);
      else found.push(relative(bookDir, path));
    }
  }
  await walk(bookDir);
  return found.sort();
}

function commandOutput(command, args) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function connectOutcome(host, port, family) {
  return new Promise((resolve) => {
    const socket = connect({ host, port, family });
    const timer = setTimeout(() => { socket.destroy(); resolve("TIMEOUT"); }, 4_000);
    socket.once("connect", () => { clearTimeout(timer); socket.destroy(); resolve("CONNECTED"); });
    socket.once("error", (error) => { clearTimeout(timer); resolve(error.code ?? "ERROR"); });
  });
}

async function verifyConfinement(record) {
  record.phase = "Bubblewrap confinement prerequisites";
  const status = await readFile("/proc/self/status", "utf8");
  const field = (name) => status.split("\n").find((line) => line.startsWith(name + ":"))?.split(":")[1]?.trim();
  assert.equal(field("NoNewPrivs"), "1", "NoNewPrivs must be 1");
  for (const name of ["CapEff", "CapAmb", "CapBnd"]) {
    assert.equal(field(name), "0000000000000000", `${name} must be zero`);
  }
  record.noNewPrivs = true;
  record.capabilitiesZero = true;
  const links = commandOutput("ip", ["-o", "link", "show"]).trim().split("\n").filter(Boolean);
  assert.equal(links.length, 1, `expected loopback as the only link, saw ${links.length}`);
  assert.match(links[0], /\blo\b/);
  assert.equal(commandOutput("ip", ["route", "show", "default"]).trim(), "", "IPv4 default route must be absent");
  assert.equal(commandOutput("ip", ["-6", "route", "show", "default"]).trim(), "", "IPv6 default route must be absent");
  record.loopbackOnly = true;
  record.networkNamespace = await readlink("/proc/self/ns/net");
  const listener = createServer((socket) => socket.end());
  await new Promise((resolve, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", resolve); });
  try {
    const port = listener.address().port;
    assert.equal(await connectOutcome("127.0.0.1", port, 4), "CONNECTED", "owned loopback listener must accept");
    record.loopbackListener = true;
    const v4 = await connectOutcome("192.0.2.1", 80, 4);
    const v6 = await connectOutcome("2001:db8::1", 80, 6);
    assert.notEqual(v4, "CONNECTED", "IPv4 documentation address must be unreachable");
    assert.notEqual(v4, "TIMEOUT", "IPv4 documentation address must fail as unreachable, not hang");
    assert.notEqual(v6, "CONNECTED", "IPv6 documentation address must be unreachable");
    assert.notEqual(v6, "TIMEOUT", "IPv6 documentation address must fail as unreachable, not hang");
    record.documentationUnreachable = { v4, v6 };
  } finally {
    await new Promise((resolve) => listener.close(resolve));
  }
}

async function runJourney(page, application, libraryRoot, record) {
  page.setDefaultTimeout(15_000);
  const observe = () => application.evaluate(() => globalThis[Symbol.for("studio.reader-review-check")].snapshot());
  const waitForObservation = async (ready, label) => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const current = await observe();
      if (ready(current)) return current;
      if (Date.now() >= deadline) throw new Error(`The expected synthetic reader observation did not arrive: ${label}`);
      await delay(50);
    }
  };
  const activate = async (control, key = "Enter") => {
    await control.waitFor({ state: "visible" });
    assert(await control.isEnabled(), "The required keyboard control is disabled");
    for (let index = 0; index < 100; index++) {
      if (await control.evaluate((element) => element === document.activeElement)) {
        await page.keyboard.press(key);
        return;
      }
      await page.keyboard.press("Tab");
    }
    throw new Error("The required control is not keyboard-reachable");
  };
  const exactButton = (name) => page.getByRole("button", { name, exact: true });

  record.phase = "built desktop and saved opening chapter";
  await page.getByTestId("library-view").waitFor();
  const info = await page.evaluate(() => window.studio.app.info());
  assert(info.ok && info.data.target === "desktop" && info.data.commit === record.candidate);
  await activate(page.getByTestId("book-card").filter({ hasText: sample.book.title }));
  await page.locator('[data-chapter-id="' + sample.first.id + '"][aria-current="page"]').waitFor();
  await page.getByTestId("manuscript-text").waitFor();
  record.sealedBefore = await sealedFingerprint(libraryRoot);
  record.inventoryBefore = await bookInventory(libraryRoot);

  record.phase = "keyboard preparation and disclosure";
  const opener = exactButton("Open reader review");
  await activate(opener);
  await page.waitForFunction(() => document.activeElement?.hasAttribute("data-reader-review-heading"));
  assert(await exactButton("Prepare review").isDisabled());
  await activate(page.getByRole("checkbox", { name: /Chapter 2: The arrival/ }), "Space");
  await activate(exactButton("Prepare review"));
  const disclosure = page.getByRole("region", { name: "Outgoing review disclosure" });
  await disclosure.waitFor();
  const prepared = await waitForObservation((snapshot) => snapshot.preparations === 1, "preparation");
  assert.equal(prepared.starts, 0);
  assert.equal(prepared.completionPosts, 0);
  assert.equal(prepared.libraryReads, 1);
  record.preparedDigest = prepared.preparedDigest;
  record.requestId = prepared.requestId;

  record.phase = "switch registration through the preload library.open";
  const switchLibrary = async () => {
    const reply = await page.evaluate(async (folder) => window.studio.library.open(folder), libraryRoot);
    assert(reply.ok, "library.open through the preload must succeed for the known fixture root");
  };

  if (scenario === sample.librarySwitchScenario) {
    const readsBeforeSwitch = prepared.libraryReads;
    await switchLibrary();
    record.phase = "provider-named Start after the registration switch";
    await activate(exactButton("Start with " + sample.providerName));
    const panel = page.getByRole("region", { name: "Structured reader review", exact: true });
    await panel.getByRole("status").filter({ hasText: "The disclosure changed. Prepare a fresh disclosure" }).waitFor();
    const observed = await waitForObservation((snapshot) => snapshot.lastStart !== null, "changed Start settlement");
    assert.equal(observed.libraryRegistrations, 2, "Start must observe a new Library registration for the same path");
    assert.equal(observed.libraryReads, readsBeforeSwitch, "no Start-phase reads from either registration after the switch");
    assert.equal(observed.readerCredentialReads, 0);
    assert.equal(observed.generationArrivals, 0);
    assert.equal(observed.generationForwards, 0);
    assert.equal(observed.completionPosts, 0);
    assert.equal(observed.cancelledPreparations, 0, "no renderer Cancel may fire");
    assert.equal(observed.fixtureRefusals, 0, "no fixture-admission failure may fire");
    assert.deepEqual(observed.lastStart, { kind: "blocked", reason: "changed" });
    assert.equal(observed.preparedDigest, prepared.preparedDigest, "disclosure identity is retained");
    record.observations = observed;
  } else {
    record.phase = "provider-named Start held at the generation fetch barrier";
    await activate(exactButton("Start with " + sample.providerName));
    const arrived = await waitForObservation((snapshot) => snapshot.generationArrivals === 1, "generation arrival");
    assert.equal(arrived.generationForwards, 0);
    assert.equal(arrived.completionPosts, 0);
    await switchLibrary();
    record.phase = "release the unchanged generation callback after the switch";
    const released = await application.evaluate(() => globalThis[Symbol.for("studio.reader-review-check")].releaseGenerationFetch());
    assert.equal(released, true);
    const observed = await waitForObservation((snapshot) => snapshot.lastStart !== null, "fetch-barrier settlement");
    assert.equal(observed.generationArrivals, 1, "exactly one adapter arrival");
    assert.equal(observed.generationForwards, 0, "zero forwarded synthetic requests");
    assert.equal(observed.completionPosts, 0, "zero accepted synthetic POSTs");
    assert.equal(observed.cancelledPreparations, 0, "no renderer Cancel may fire");
    assert.equal(observed.fixtureRefusals, 0, "no fixture-admission failure may fire");
    assert.deepEqual(observed.lastStart, { kind: "blocked", reason: "changed" });
    assert.equal(observed.preparedDigest, prepared.preparedDigest, "disclosure identity is retained");
    record.observations = observed;
  }

  record.phase = "sealed files and no report creation";
  assert.equal(await sealedFingerprint(libraryRoot), record.sealedBefore);
  assert.deepEqual(await bookInventory(libraryRoot), record.inventoryBefore);
  return record.observations;
}

const record = {
  scenario: KNOWN.includes(scenario) ? scenario : null, ok: false, phase: "prerequisite",
  candidate: null, buildFingerprint: null, electronSha256: null, sandbox: null
};
let application;
let scratch;
try {
  assert(KNOWN.includes(scenario) && process.argv.length === 3, "usage: reader-review-library-check.mjs <library-before-start-switch|library-fetch-barrier-switch>");
  assert.equal(process.platform, "linux");
  record.candidate = git("rev-parse", "HEAD");
  assert.equal(git("status", "--porcelain=v1", "--untracked-files=all"), "", "candidate tree must be clean for the built check");
  for (const file of ["main/index.cjs", "preload/index.cjs", "renderer/index.html"]) {
    assert((await lstat(join(build, file))).isFile(), `missing built artifact ${file}`);
  }
  const electron = createRequire(join(appDir, "package.json"))("electron");
  await access(electron);
  record.electronSha256 = sha256(await readFile(electron));
  const buildFiles = [];
  async function collect(directory) {
    for (const name of await readdir(directory)) {
      const path = join(directory, name);
      if ((await lstat(path)).isDirectory()) await collect(path);
      else buildFiles.push([relative(build, path), sha256(await readFile(path))]);
    }
  }
  await collect(build);
  record.buildFingerprint = sha256(JSON.stringify(buildFiles.sort()));
  record.buildFiles = buildFiles.length;

  await verifyConfinement(record);

  record.phase = "fixture and Electron launch with the normal sandbox";
  // The normal Electron sandbox needs its SUID helper configured in this confined fixture.
  // When it is not, the built binary aborts with the FATAL setuid_sandbox_host message rather
  // than running unsandboxed; record that launch blocker instead of weakening the sandbox.
  const sandboxHelper = join(electron, "..", "chrome-sandbox");
  const helperInfo = await lstat(sandboxHelper);
  record.sandboxHelper = { uid: helperInfo.uid, mode: (helperInfo.mode & 0o7777).toString(8) };
  assert(helperInfo.uid === 0 && (helperInfo.mode & 0o7777) === 0o4755,
    `launch blocker: chrome-sandbox is uid ${helperInfo.uid} mode ${(helperInfo.mode & 0o7777).toString(8)}, ` +
    "not root-owned mode 4755; the sandboxed built Electron binary aborts in this confined fixture " +
    "(FATAL setuid_sandbox_host.cc: The SUID sandbox helper binary was found, but is not configured correctly)");
  record.phase = "fixture and Electron launch with the normal sandbox";
  scratch = await mkdtemp(join(await realpath(tmpdir()), sample.scratchPrefix));
  const fixture = await writeFixture(scratch);
  const { _electron } = await import("playwright");
  application = await _electron.launch({
    executablePath: electron,
    chromiumSandbox: true,
    args: [appDir],
    cwd: appDir,
    timeout: 40_000,
    env: {
      ...headlessEnvironment(process.env),
      STUDIO_READER_REVIEW_CHECK: scenario, STUDIO_TEST: "1", STUDIO_HEADLESS: "1",
      STUDIO_TEST_MEMORY_VAULT: "1", STUDIO_USER_DATA: fixture.profile, STUDIO_WINDOW_SIZE: "1440x900"
    }
  });
  const electronProcess = application.process();
  record.electronPid = electronProcess.pid;
  record.sameNetworkNamespace = (await readlink(`/proc/${electronProcess.pid}/ns/net`)) === record.networkNamespace;
  assert.equal(record.sameNetworkNamespace, true, "Electron must share the confined network namespace");
  const cmdline = await readFile(`/proc/${electronProcess.pid}/cmdline`, "utf8");
  assert(!cmdline.includes("--no-sandbox") && !cmdline.includes("--disable-setuid-sandbox"),
    "the normal Electron sandbox must stay enabled");
  record.sandbox = "normal (no --no-sandbox in the Electron command line)";
  const page = await application.firstWindow({ timeout: 20_000 });
  const isolated = await application.evaluate(({ app, BrowserWindow }, profile) =>
    !app.isPackaged && app.getPath("userData") === profile &&
    BrowserWindow.getAllWindows().length === 1 && BrowserWindow.getAllWindows().every((window) => !window.isVisible()), fixture.profile);
  assert(isolated);
  await runJourney(page, application, fixture.libraryRoot, record);
  record.phase = "shutdown";
  await application.close();
  application = undefined;
  assert.equal(await sealedFingerprint(fixture.libraryRoot), record.sealedBefore);
  assert.deepEqual(await bookInventory(fixture.libraryRoot), record.inventoryBefore);
  record.ok = true;
} catch (error) {
  record.errorPhase = record.phase;
  record.error = error instanceof Error ? error.message : String(error);
} finally {
  try { if (application) await application.close(); } catch { /* recorded above */ }
  if (scratch) await rm(scratch, { recursive: true, force: true });
}
console.log(JSON.stringify(record, null, 2));
process.exit(record.ok ? 0 : 1);
