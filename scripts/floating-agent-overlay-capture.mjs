#!/usr/bin/env node
/**
 * Actual shipped browser Workspace, with one bounded explicit synthetic local Agent port.
 * This is not a live model, native, provider, mic, durable conversation or author-data test.
 * Run only against the exact merged tracked app + fixture + geometry core; never use an
 * uncommitted build or inject CSS/DOM to manufacture the no-flow reference.
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, errors } from "playwright";
import { PNG } from "pngjs";

import { isDeepStrictEqual } from "node:util";
import { OVERLAY_SIZES as SIZES, OVERLAY_THEMES as THEMES, measureFloatingAgentOverlay } from "./floating-agent-overlay-geometry.mjs";
import { FLOATING_SEED as SEED, installFloatingOverlayPort } from "./fixtures/floating-agent-overlay-port.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SCRIPT = "scripts/floating-agent-overlay-capture.mjs";
const SOURCE_PATHS = [SCRIPT, "scripts/floating-agent-overlay-geometry.mjs", "scripts/fixtures/floating-agent-overlay-port.mjs"];
const dist = resolve(root, "apps", "web", "dist");
const OUTPUT = resolve(root, "floating-agent-overlay-capture-output");
const VIEWS = ["idle-avatar", "open-draft", "streaming", "stop-pending", "settled-pair", "moved-pair", "closed", "reopened-pair"];
const DIAGNOSTICS = ["idle-fallback", "open-fallback", "active-fallback"];
// Failure reporting is a finite side channel only. No partial artifact, DOM value,
// arbitrary exception, prompt or screenshot can become an Actions log message.
const ABORT_CELLS = [
  "none","light-320x568","dark-320x568","light-393x852",
  "dark-393x852","light-568x320","dark-568x320","light-844x390",
  "dark-844x390","light-744x1133","dark-744x1133","light-1440x900",
  "dark-1440x900"
];
const ABORT_STAGES = [
  "admission","build","launch","setup",
  "install-synthetic-port","idle-avatar","open-draft","streaming",
  "stop-pending","settled-pair","moved-pair","closed",
  "reopened-pair","cold-readback","source-custody","capture-custody",
  "diagnostic-admission","publication"
];
const ABORT_REASONS = [
  "unknown","browser-action-failed","unsafe-or-pageerror","no-qualified-or-safe-diagnostic-manifest",
  "synthetic-author-data-or-refusal-changed","readback-failed","explicit-open-focus-missing","actual-menu-initial-state",
  "actual-menu-owner-or-visibility","menu-dispatched-without-send","draft-dispatched-without-send","actual-message-owner-receipt",
  "conversation-placement-unconfirmed","qualified-card-lost","qualified-card-missing","actual-overlap-receipt-invalid",
  "actual-overlap-receipt-changed-across-screenshot","actual-overlap-card-removed","actual-overlap-card-replaced",
  "actual-overlap-card-unqualified","actual-overlap-card-hidden","actual-overlap-marker-missing","actual-overlap-marker-invalid",
  "actual-overlap-strict-to-intentional","actual-overlap-intentional-to-strict","actual-overlap-proof-unknown","floating-geometry-or-flow-red","actual-intentional-overlap-receipt-not-qualified","geometry-changed-across-screenshot",
  "editor-events-changed-across-screenshot","underlying-editor-identity-selection-or-events","workspace-zero-flow-closure","zero-flow-idle-avatar-not-qualified",
  "checked-dedicated-fallback-not-final-bubble","active-bubble-no-fit","pending-bubble-no-fit","moved-bubble-no-fit",
  "reopen-bubble-no-fit","no-distinct-move-observed","actual-move-focus-missing","exact-avatar-close-focus",
  "final-exact-avatar-focus","extra-turn-on-close","reopen-generated-new-turn","single-synthetic-turn-stop-receipt",
  "synthetic-port-receipt","unqualified-layer-diagnostic-enum","unqualified-layer-diagnostic-json","unqualified-layer-diagnostic-size",
  "unqualified-layer-probe-count","diagnostic-owner-changed-across-screenshot","ambiguous-diagnostic-owner","unqualified-idle-disposition",
  "ambiguous-idle-owner","exact-avatar-opener-missing","physical-editor-owner-missing","editor-occurrence-admission",
  "embedded-web-build-identity","unexpected-real-connection","browser-refusal-or-build-mismatch","book-card-identity",
  "acknowledged-request","source-build-changed","unexpected-capture-set","capture-bytes-changed",
  "manifest-temp-path","manifest-temp-bytes","unexpected-output-before-publication","unexpected-output-after-publication",
  "invalid-png","invalid-png-decode","incomplete-png-chunks","unexpected-png-chunk",
  "tracked-source-bytes","tracked-source-path","avatar-open-target","avatar-open-ambiguous",
  "reading-actions-open-target","reading-actions-open-ambiguous","reading-actions-close-target","reading-actions-close-ambiguous",
  "explicit-send-target","explicit-send-ambiguous",
  "explicit-send-owner-replaced","explicit-send-paint-unqualified","explicit-send-semantic","explicit-send-hidden","explicit-send-size",
  "explicit-send-viewport","explicit-send-center-hit","explicit-send-edge-hit","explicit-send-action-failed","explicit-send-proof-unknown","actual-stop-target","actual-stop-ambiguous",
  "explicit-move-target","explicit-move-ambiguous","explicit-final-close-target","explicit-final-close-ambiguous"
];
const SEND_ERROR_KINDS=["timeout","other","unknown"];
const SEND_ACTIONABILITY=["stable","visible","enabled","viewport","intercepted","detached","unknown"];
const SEND_POST_PROOFS=["ready","explicit-send-owner-replaced","explicit-send-paint-unqualified","explicit-send-semantic",
  "explicit-send-hidden","explicit-send-size","explicit-send-viewport","explicit-send-center-hit","explicit-send-edge-hit","unknown"];
const SEND_STARTS=["zero","one","other","unknown"];
const unknownSendObservation=()=>({errorKind:"unknown",actionability:"unknown",postProof:"unknown",start:"unknown",
  flags:"unknown",down:-1,up:-1,click:-1,samples:0});
const validSendObservation=v=>!!v&&SEND_ERROR_KINDS.includes(v.errorKind)&&SEND_ACTIONABILITY.includes(v.actionability)&&
  SEND_POST_PROOFS.includes(v.postProof)&&SEND_STARTS.includes(v.start)&&
  (v.flags==="unknown"&&v.down===-1&&v.up===-1&&v.click===-1&&v.samples===0||
    typeof v.flags==="string"&&/^[01]{6}$/.test(v.flags)&&[v.down,v.up,v.click].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=8)&&
      Number.isSafeInteger(v.samples)&&v.samples>=1&&v.samples<=768);
const sendAbortObservations=new Map();
let producerCell = "none", producerStage = "admission", rejectedScenario = null;
const finite = (value, all, fallback) => all.includes(value) ? value : fallback;
const producerAbort = error => {
  const receipt = rejectedScenario ?? { cell: producerCell, stage: producerStage,
    reason: error instanceof CaptureRefusal ? error.message : "unknown" };
  const cell = finite(receipt.cell,ABORT_CELLS,"none");
  const stage = finite(receipt.stage,ABORT_STAGES,"admission");
  const reason = finite(receipt.reason,ABORT_REASONS,"unknown");
  console.error("[floating-overlay-abort] "+cell+" "+stage+" "+reason);
  if (reason==="explicit-send-action-failed") {
    const observed=sendAbortObservations.get(cell);
    const v=validSendObservation(observed)?observed:unknownSendObservation();
    console.error("[floating-overlay-send] "+[v.errorKind,v.actionability,v.postProof,v.start,v.flags,v.down,v.up,v.click,v.samples].join(" "));
  }
};
// Actual product diagnostic enums only. Never preserve arbitrary DOM attribute or exception text.
const IDLE_DISPOSITIONS = ["floating-avatar","more-fallback","launcher","strip"];
const LAYER_REFUSALS = ["unqualified","invalid-geometry","blocking-modal","protected-space","insufficient-space",
  "avatar-unavailable","owner-protected","paint-unqualified","targets-unavailable"];
const LAYER_ROLES = ["status","alert","close","move","composer","send","listening-stop","turn-stop","reading-stop",
  "retry-listening-stop","retry-turn-stop","pending-listening-stop","pending-turn-stop","details","collapse-blocked","menu-toggle","reading-toggle"];
const LAYER_STAGES = ["input","owner-dom","viewport","safe-geometry","card-size","editor-surfaces","target-array",
  "target-record","target-identity","target-shape","collapse-controls","blocking-dialog","protected-bound","text-bound",
  "selection-bound","strict-search-bound","overlap-refused","protected-space","measure-exception","paint-receipt",
  "paint-remeasure","paint-owner","paint-targets","paint-signature","paint-card-bounds","paint-card-exposure",
  "paint-card-hit","paint-exception",...LAYER_ROLES.map(role=>"target-bounds-"+role),
  ...LAYER_ROLES.map(role=>"paint-target-exposure-"+role)];
const LAYER_PROBES = ["standard","compact","narrow"];
const NO_PROBE_REFUSALS = ["avatar-unavailable","owner-protected","targets-unavailable"];
const OBSTACLE_KINDS = ["avatar","surface","control","prose","selection","focus"];
const coarseNumber = (n,min) => Number.isSafeInteger(n) && n >= min && n <= 16384 && n % 8 === 0;
const coarsePair = a => Array.isArray(a) && a.length === 2 && a.every(n => coarseNumber(n,8));
const coarseRect = a => Array.isArray(a) && a.length === 4 && coarseNumber(a[0],-16384) &&
  coarseNumber(a[1],-16384) && coarseNumber(a[2],0) && coarseNumber(a[3],0);
function validCoarseDiagnostic(d,stage) {
  const searchStage = ["protected-space","strict-search-bound","overlap-refused"].includes(stage);
  if (d === null) return !searchStage && !(typeof stage === "string" && stage.startsWith("target-bounds-"));
  if (!d || !isDeepStrictEqual(Object.keys(d).sort(),["card","obstacles","safe","target"]) ||
      !coarsePair(d.card) || !coarsePair(d.safe) || (d.target !== null && !coarseRect(d.target)) ||
      !Array.isArray(d.obstacles) || d.obstacles.length > 6) return false;
  const kinds = new Set();
  for (const group of d.obstacles) {
    if (!group || !isDeepStrictEqual(Object.keys(group).sort(),["count","kind","largest"]) ||
        !OBSTACLE_KINDS.includes(group.kind) || kinds.has(group.kind) || !Number.isSafeInteger(group.count) ||
        group.count < 1 || group.count > 128 || !coarseRect(group.largest)) return false;
    kinds.add(group.kind);
  }
  if (searchStage) return d.target === null && d.obstacles.some(g => g.kind === "avatar" && g.count === 1);
  if (typeof stage === "string" && stage.startsWith("target-bounds-")) return d.obstacles.length === 0;
  return stage === "card-size" && d.target === null && d.obstacles.length === 0;
}
function validLayerDiagnostic(value) {
  if (!value || !isDeepStrictEqual(Object.keys(value).sort(),
      ["disposition","fallbackVisible","layerDiagnostic","layerProbe","layerProbeCount","layerRefusal",
        "layerRefusalStage","localVisible","refusalExact"]) ||
      typeof value.localVisible !== "boolean" || typeof value.refusalExact !== "boolean") return false;
  if (value.fallbackVisible === false) return IDLE_DISPOSITIONS.includes(value.disposition) &&
    value.layerRefusal === null && value.layerRefusalStage === null && value.layerDiagnostic === null &&
    value.layerProbe === null && value.layerProbeCount === null;
  if (value.fallbackVisible !== true || value.disposition !== "floating-conversation-fallback" ||
      value.refusalExact !== true || !LAYER_REFUSALS.includes(value.layerRefusal) ||
      (value.layerRefusalStage !== null && !LAYER_STAGES.includes(value.layerRefusalStage))) return false;
  if (NO_PROBE_REFUSALS.includes(value.layerRefusal)) return value.layerDiagnostic === null &&
    value.layerProbe === null && value.layerProbeCount === null && value.layerRefusalStage === null;
  return LAYER_PROBES.includes(value.layerProbe) && value.layerProbeCount === LAYER_PROBES.indexOf(value.layerProbe)+1 &&
    validCoarseDiagnostic(value.layerDiagnostic,value.layerRefusalStage);
}
const TITLE = "Synthetic Floating Conversation";
const CHAPTER = "The Ferry";
const LINES = ["The ferry crossed.", "The lantern burned.", ...Array.from({ length: 22 }, (_, i) =>
  "Synthetic passage " + (i + 3) + ". The quiet harbor waited as the keeper watched the lantern.")];
const BODY = LINES.join("\n") + "\n";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const BROWSER_REFUSAL = "The writing agent is not available in the browser build yet. Use the desktop app.";
const BLOCKED = "Finish or resolve the current work before collapsing.";
const STOPPING = "Stopping… Waiting for in-flight work to settle.";
const SETTLED = "Stopped · 0 chapters changed";
const CONTRACT = Object.freeze({
  avatarPortal: '[data-testid="ambient-idle-avatar-portal"]',
  avatarSurface: '[data-testid="floating-voice-avatar"]',
  avatarButton: '[data-testid="floating-voice-avatar-open"]',
  bubblePortal: '[data-testid="floating-voice-conversation-portal"]',
  bubbleSurface: '[data-testid="floating-voice-conversation-card"]',
  humanMessage: '[data-testid="floating-voice-human-message"] [data-slot="bubble-content"]',
  assistantMessage: '[data-testid="floating-voice-assistant-message"] [data-slot="bubble-content"]',
  statusMessage: '[data-testid="floating-voice-conversation-card"] :is([data-testid="ambient-line"],[data-testid="ambient-note"],[data-voice-layer-target="pending-turn-stop"])',
  bubbleClose: '[data-testid="floating-voice-conversation-close"]',
  bubbleMove: '[data-testid="floating-voice-conversation-move"]',
  collapseBlocked: '[data-testid="floating-voice-conversation-collapse-blocked"]',
  legacyFlow: '[data-testid="ambient-panel"],[data-testid="ambient-floating-conversation-fallback"]',
  listeningStop: '[data-testid="ambient-mic"]:is([aria-label="Stop and keep draft"],[aria-label="Stop transcription"])',
  turnStop: '[data-testid="ambient-action-stop"]:not([data-voice-layer-target="retry-turn-stop"])',
  readingStop: '[data-testid="ambient-stop-speaking"]',
  retryListeningStop: '[data-voice-layer-target="retry-listening-stop"]',
  retryTurnStop: '[data-testid="ambient-action-stop"][data-voice-layer-target="retry-turn-stop"]',
  menuToggle: '[data-voice-layer-target="menu-toggle"]',
  readingToggle: '[data-voice-layer-target="reading-toggle"]',
  composer: '[data-testid="ambient-input"]',
  send: '[data-testid="ambient-send"]'
});

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8"
};

// A bounded descriptor read: no symlink or FIFO follow, exact inode/size/time before and after.
async function readCaptureFile(file, info, maximum) {
  if (typeof constants.O_NOFOLLOW !== "number" || typeof constants.O_NONBLOCK !== "number" ||
      !info.isFile() || info.size < 0n || info.size > BigInt(maximum)) {
    throw new Error("unexpected capture file");
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const same = (s) => s.isFile() && s.dev === info.dev && s.ino === info.ino &&
      s.size === info.size && s.mtimeNs === info.mtimeNs && s.ctimeNs === info.ctimeNs;
    if (!same(await handle.stat({ bigint: true }))) throw new Error("capture file changed");
    const bytes = Buffer.alloc(Number(info.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("capture file changed");
      offset += bytesRead;
    }
    if (!same(await handle.stat({ bigint: true }))) throw new Error("capture file changed");
    return bytes;
  } finally {
    await handle.close();
  }
}

// Snapshot a bounded, regular-file-only build. Serve this exact byte image from memory.
async function captureBuild() {
  const base = await realpath(dist);
  if (base !== dist || !(await lstat(base)).isDirectory()) throw new Error("unexpected web build path");
  const assets = new Map();
  let total = 0;
  let visited = 0;
  async function walk(dir) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (++visited > 1024) throw new Error("web artifact entry limit");
      const file = join(dir, entry.name);
      const info = await lstat(file, { bigint: true });
      if (info.isSymbolicLink() || !file.startsWith(base + sep) || await realpath(file) !== file) {
        throw new Error("unexpected web artifact path");
      }
      if (info.isDirectory()) { await walk(file); continue; }
      if (!info.isFile() || assets.size >= 512 || info.size > BigInt(32 * 1024 * 1024) || info.size > BigInt(64 * 1024 * 1024 - total)) {
        throw new Error("web artifact byte limit");
      }
      const bytes = await readCaptureFile(file, info, Math.min(32 * 1024 * 1024, 64 * 1024 * 1024 - total));
      total += bytes.length;
      assets.set(relative(base, file).split(sep).join("/"), bytes);
    }
  }
  await walk(base);
  if (!assets.has("index.html")) throw new Error("missing web build");
  const files = [...assets].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: sha256(bytes) }));
  return { assets, files, digest: sha256(JSON.stringify(files)) };
}

function serveCapture(assets) {
  return createServer((request, response) => {
    let path;
    try { path = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname); }
    catch { response.writeHead(400).end(); return; }
    const key = path === "/" ? "index.html" : path.slice(1);
    if (!["GET", "HEAD"].includes(request.method) || !assets.has(key)) {
      response.writeHead(404).end();
      return;
    }
    const bytes = assets.get(key);
    response.writeHead(200, {
      "content-type": TYPES[extname(key)] ?? "application/octet-stream",
      "content-length": bytes.length
    });
    response.end(request.method === "HEAD" ? undefined : bytes);
  });
}


 
async function readSyntheticBook(page, fixture) {
  return page.evaluate(async ({ bookId, chapterId, title, chapterTitle, body }) => {
    if (window.studio.platform !== "web") throw new Error("not disposable browser storage");
    const listing = await window.studio.books.listWithIssues();
    const opened = await window.studio.books.open(bookId);
    const conflicts = await window.studio.conflicts.list(bookId);
    if (!listing.ok || listing.data.bookReadIssues.length || listing.data.books.length !== 1 ||
        listing.data.books[0]?.id !== bookId || listing.data.books[0]?.title !== title ||
        listing.data.books[0]?.chapterCount !== 1 || !opened.ok || opened.data.chapterReadIssues.length ||
        opened.data.book.id !== bookId || opened.data.book.title !== title || opened.data.chapters.length !== 1 ||
        !conflicts.ok || conflicts.data.length !== 0) throw new Error("synthetic fixture differs");
    const chapter = opened.data.chapters[0];
    if (chapter.id !== chapterId || chapter.title !== chapterTitle || chapter.content !== body ||
        !Number.isSafeInteger(chapter.version) || chapter.version <= 0 ||
        !/^[0-9a-f]{64}$/.test(chapter.hash)) throw new Error("synthetic chapter differs");
    return { projection: JSON.stringify(opened.data), chapterHash: chapter.hash, version: chapter.version };
  }, { ...fixture, title: TITLE, chapterTitle: CHAPTER, body: BODY });
}


class CaptureRefusal extends Error {}
const refuse = (condition, reason) => { if (!condition) throw new CaptureRefusal(reason); };

async function scriptIdentity() {
  refuse(fileURLToPath(import.meta.url) === join(root, SCRIPT), "tracked-script-path");
  const identities = [];
  for (const path of SOURCE_PATHS) {
    const file = join(root, path);
    refuse(await realpath(file) === file, "tracked-source-path");
    const info = await lstat(file, { bigint: true });
    const bytes = await readCaptureFile(file, info, 256 * 1024);
    const blob = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
    refuse(git("rev-parse", "HEAD:" + path) === blob, "tracked-source-bytes");
    identities.push({ path, bytes: bytes.length, sha256: sha256(bytes), gitBlob: blob });
  }
  return identities;
}

async function verifyBuild(page, commit) {
  return page.evaluate(async expected => {
    const info = await window.studio.app.info();
    return window.studio.platform === "web" && info.ok && info.data.target === "web" &&
      info.data.platform === "web" && info.data.commit === expected && /^[a-f0-9]{40}$/.test(info.data.commit)
      ? { target: "web", platform: "web", commit: info.data.commit } : null;
  }, commit);
}

async function noConnections(page) {
  return page.evaluate(async () => {
    const listing = await window.studio.connections.list();
    return listing.ok && Array.isArray(listing.data) && listing.data.length === 0;
  });
}
async function genuineRefusal(page, bookId) {
  return page.evaluate(async ({ bookId, refusal }) => {
    if (window.studio.platform !== "web" || window.floatingOverlayFixture) return false;
    const list = await window.studio.agent.threads.list(bookId);
    const read = await window.studio.agent.threads.read(bookId, "thread_floatqa0001");
    return [list, read].every(result => !result.ok && result.error.code === "invalid" && result.error.message === refusal);
  }, { bookId, refusal: BROWSER_REFUSAL });
}

async function stableFrame(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function click44(locator, reason) {
  await locator.waitFor({ state: "visible" });
  refuse(await locator.count() === 1, reason + "-ambiguous");
  const checked = await locator.evaluate(element => {
    const r = element.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return element.tagName === "BUTTON" && !element.matches(":disabled,[aria-disabled=true]") &&
      !element.closest("[inert],[aria-hidden=true]") && element.tabIndex >= 0 &&
      r.width >= 44 && r.height >= 44 && r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
      [[x,y],[r.x+2,y],[r.right-2,y],[x,r.y+2],[x,r.bottom-2]].every(([px,py]) => {
        const hit = document.elementFromPoint(px,py);
        return !!hit && element.contains(hit);
      });
  });
  refuse(checked, reason + "-target");
  await locator.click();
}

// Browser-only observation of the exact physical Send captured with the qualified card.
// Unlike a broad locator, a replacement fallback or remount can never inherit this action.
function exactSendProof({ card, button, cardSelector, sendSelector, report }) {
  const result = reason => report ? reason : false;
  const cards = document.querySelectorAll(cardSelector);
  if (!card?.isConnected || !button?.isConnected || cards.length !== 1 || cards[0] !== card ||
      card.querySelectorAll('[data-testid="ambient-send"]').length !== 1 ||
      card.querySelector('[data-testid="ambient-send"]') !== button) return "explicit-send-owner-replaced";
  if (card.getAttribute("data-paint-qualified") !== "true") return result("explicit-send-paint-unqualified");
  if (card.querySelectorAll(sendSelector).length !== 1 || card.querySelector(sendSelector) !== button ||
      button.tagName !== "BUTTON" || button.matches(":disabled,[aria-disabled=true]") ||
      button.closest("[inert],[aria-hidden=true]") || !Number.isFinite(button.tabIndex) || button.tabIndex < 0)
    return result("explicit-send-semantic");
  for (let node=button; node; node=node.parentElement) {
    const style=getComputedStyle(node);
    if (node.hidden || style.display==="none" || style.visibility!=="visible" || Number(style.opacity)===0)
      return result("explicit-send-hidden");
  }
  const r = button.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
  if (![r.x,r.y,r.width,r.height].every(Number.isFinite) || r.width < 44 || r.height < 44)
    return result("explicit-send-size");
  if (r.x < 0 || r.y < 0 || r.right > innerWidth || r.bottom > innerHeight)
    return result("explicit-send-viewport");
  const hit = (px,py) => {
    const node=document.elementFromPoint(px,py);
    return !!node && button.contains(node);
  };
  if (!hit(x,y)) return result("explicit-send-center-hit");
  if (![[r.x+2,y],[r.right-2,y],[x,r.y+2],[x,r.bottom-2]].every(([px,py])=>hit(px,py)))
    return result("explicit-send-edge-hit");
  return "ready";
}
async function waitExactSend(page, card, button, cardSelector, sendSelector) {
  const facts={card,button,cardSelector,sendSelector};
  try {
    const receipt=await page.waitForFunction(exactSendProof,{...facts,report:false},{timeout:10000});
    try {
      const state=await receipt.jsonValue();
      refuse(state==="ready",state==="explicit-send-owner-replaced"?state:"explicit-send-proof-unknown");
    } finally { await receipt.dispose(); }
  } catch (error) {
    if (error instanceof CaptureRefusal) throw error;
    const current=await page.evaluate(exactSendProof,{...facts,report:true}).catch(()=>null);
    throw new CaptureRefusal(ABORT_REASONS.includes(current)?current:"explicit-send-proof-unknown");
  }
  const current=await page.evaluate(exactSendProof,{...facts,report:true}).catch(()=>null);
  refuse(current==="ready",ABORT_REASONS.includes(current)?current:"explicit-send-proof-unknown");
  return facts;
}

// Observe only the exact physical card and its finite, actual placement marker.
// Never return a raw DOM attribute, exception, text, image or guessed reason.
function exactCardReceipt({card,selector}) {
  const cards=document.querySelectorAll(selector);
  if (!card?.isConnected) return {state:cards.length===0?"actual-overlap-card-removed":"actual-overlap-card-replaced",marker:null};
  if (cards.length!==1 || cards[0]!==card) return {state:"actual-overlap-card-replaced",marker:null};
  if (card.getAttribute("data-paint-qualified")!=="true") return {state:"actual-overlap-card-unqualified",marker:null};
  const bounds=card.getBoundingClientRect();
  if (![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite) ||
      bounds.width<=0 || bounds.height<=0 || !card.getClientRects().length)
    return {state:"actual-overlap-card-hidden",marker:null};
  for (let node=card;node;node=node.parentElement) {
    const style=getComputedStyle(node);
    if (node.hidden || style.display==="none" || style.visibility!=="visible" || Number(style.opacity)===0)
      return {state:"actual-overlap-card-hidden",marker:null};
  }
  const marker=card.getAttribute("data-inactive-prose-overlap");
  if (marker===null) return {state:"actual-overlap-marker-missing",marker:null};
  if (marker!=="true" && marker!=="false") return {state:"actual-overlap-marker-invalid",marker:null};
  return {state:"ready",marker};
}
async function readExactCardReceipt(page,card,selector) {
  const receipt=await page.evaluate(exactCardReceipt,{card,selector}).catch(()=>null);
  if (receipt?.state==="ready" && (receipt.marker==="true" || receipt.marker==="false")) return receipt.marker;
  throw new CaptureRefusal(ABORT_REASONS.includes(receipt?.state)?receipt.state:"actual-overlap-proof-unknown");
}
// Pinned Playwright 1.64.1 (server/dom.ts, server/callLog.ts, injected/injectedScript.ts).
// Last recognized negative actionability report is evidence, not a claimed cause.
// Raw error text is read locally only and never returned or emitted.
function classifySendError(error) {
  const errorKind=error instanceof errors.TimeoutError?"timeout":error instanceof Error?"other":"unknown";
  let actionability="unknown";
  const message=error instanceof Error?error.message:null;
  if (typeof message!=="string" || message.length>65536) return {errorKind,actionability};
  const lines=message.split(/\r?\n/);
  if (/^[Ee]lementHandle\.click: Element is not attached to the DOM$/.test(lines[0]??""))
    return {errorKind,actionability:"detached"};
  const start=lines.findIndex(line=>line.trim()==="Call log:");
  if (start<0) return {errorKind,actionability};
  for (const line of lines.slice(start+1)) {
    if (line.length>4096) continue;
    // The pinned client uses colors.dim around the compressed call log; remove
    // only those two known SGR wrappers, never preserve the remaining text.
    const sgrIntroducer=String.fromCharCode(27);
    const formatted=line.split(sgrIntroducer).map((part,index)=>index===0?part:
      part.startsWith("[2m")?part.slice(3):part.startsWith("[22m")?part.slice(4):sgrIntroducer+part).join("");
    const body=/^\s*(?:- |[1-9]\d{0,3} × )(.+)$/.exec(formatted)?.[1];
    if (body==="element is not stable") actionability="stable";
    else if (body==="element is not visible") actionability="visible";
    else if (body==="element is not enabled") actionability="enabled";
    else if (body==="element is outside of the viewport") actionability="viewport";
    else if (body?.endsWith(" intercepts pointer events")) actionability="intercepted";
  }
  return {errorKind,actionability};
}
// Read-only bounded diagnostics around one ordinary physical action. No DOM styles,
// focus, selection, scroll, events or product state are changed by this observer.
// Six flags: detached/replaced, paint lost, rect changed, scroll changed, unknown sample, bound reached.
async function observeExactSendAttempt(page, facts) {
  return await page.evaluateHandle(({card,button,cardSelector})=>{
    const doc=card.ownerDocument,view=doc.defaultView;
    if (!view) return {stop:()=>null};
    let detached=false,paintLost=false,rectChanged=false,scrollChanged=false,unknown=false,bounded=false;
    let down=0,up=0,click=0,samples=0,frame=0,timer=0,closed=false;
    const initialRect=node=>{
      const r=node?.getBoundingClientRect();
      return r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)?[r.x,r.y,r.width,r.height]:null;
    };
    const one=selector=>{const all=doc.querySelectorAll(selector);return all.length===1?all[0]:null;};
    const outer=one("main.workspace-main > section.thin-scroll");
    const inners=outer?.querySelectorAll(".cm-scroller"),inner=inners?.length===1?inners[0]:null;
    const transcripts=card.querySelectorAll('[data-testid="floating-voice-conversation-transcript"]');
    const transcript=transcripts.length===1?transcripts[0]:null;
    const scrolls=()=>{
      const vv=view?.visualViewport;
      const values=[view?.scrollX,view?.scrollY,vv?.offsetLeft,vv?.offsetTop,
        outer?.scrollLeft,outer?.scrollTop,inner?.scrollLeft,inner?.scrollTop,transcript?.scrollLeft,transcript?.scrollTop];
      return values.every(Number.isFinite)?values:null;
    };
    const firstCard=initialRect(card),firstButton=initialRect(button),firstScroll=scrolls();
    const differs=(a,b)=>a.length!==b.length||a.some((n,i)=>n!==b[i]);
    const sample=()=>{
      if (closed) return;
      if (samples>=768) { bounded=true; return; }
      samples++;
      detached ||= !card.isConnected||!button.isConnected||one(cardSelector)!==card||!card.contains(button);
      paintLost ||= card.getAttribute("data-paint-qualified")!=="true";
      const c=initialRect(card),b=initialRect(button),scroll=scrolls();
      if (!firstCard||!firstButton||!c||!b) unknown=true;
      else rectChanged ||= differs(firstCard,c)||differs(firstButton,b);
      if (!firstScroll||!scroll||!outer?.isConnected||!inner?.isConnected||!transcript?.isConnected) unknown=true;
      else scrollChanged ||= differs(firstScroll,scroll);
    };
    const count=event=>{
      if (!event.isTrusted||!event.composedPath().includes(button)) return;
      if (event.type==="pointerdown") { if(down===8)bounded=true;else down++; }
      else if (event.type==="pointerup") { if(up===8)bounded=true;else up++; }
      else if (event.type==="click") { if(click===8)bounded=true;else click++; }
    };
    const tick=()=>{sample();if(!closed&&samples<768)frame=view.requestAnimationFrame(tick);else if(samples>=768)bounded=true;};
    const stop=()=>{
      if (!closed) {
        sample(); closed=true; view.cancelAnimationFrame(frame); view.clearTimeout(timer);
        for(const type of ["pointerdown","pointerup","click"])doc.removeEventListener(type,count,true);
      }
      return {flags:[detached,paintLost,rectChanged,scrollChanged,unknown,bounded].map(n=>n?"1":"0").join(""),down,up,click,samples};
    };
    for(const type of ["pointerdown","pointerup","click"])doc.addEventListener(type,count,true);
    sample();frame=view.requestAnimationFrame(tick);timer=view.setTimeout(stop,12000);
    return {stop};
  },facts).catch(()=>null);
}
async function finishSendObservation(probe) {
  if (!probe) return null;
  let timer;
  try {
    return await Promise.race([probe.evaluate(observer=>observer.stop()).catch(()=>null),
      new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1000);})]);
  } finally { clearTimeout(timer); await probe.dispose().catch(()=>{}); }
}
async function editorOccurrence(page) {
  const editor = await page.getByTestId("manuscript-text").elementHandle();
  const owner = await page.getByTestId("ambient-panel").elementHandle();
  refuse(editor && owner, "physical-editor-owner-missing");
  const installed = await page.evaluate(({ editor, owner, body }) => {
    if (window.floatingOverlayEditorProbe || !editor.isConnected || !owner.isConnected ||
        document.querySelector('[data-testid="manuscript-text"]') !== editor ||
        document.querySelector('[data-testid="ambient-panel"]') !== owner ||
        Reflect.get(editor, "value") !== body) return false;
    const counts = { beforeinput: 0, input: 0, change: 0, compositionstart: 0,
      compositionupdate: 0, compositionend: 0, keydown: 0, pointerdown: 0, pointerup: 0,
      mousedown: 0, mouseup: 0, click: 0, touchstart: 0 };
    const selectionStart = Reflect.get(editor, "selectionStart"), selectionEnd = Reflect.get(editor, "selectionEnd");
    if (!Number.isSafeInteger(selectionStart) || !Number.isSafeInteger(selectionEnd)) return false;
    for (const type of Object.keys(counts)) editor.addEventListener(type, () => { counts[type]++; }, true);
    Object.defineProperty(window, "floatingOverlayEditorProbe", { configurable: false, value: Object.freeze({
      current() {
        return { sameEditor: editor.isConnected && document.querySelector('[data-testid="manuscript-text"]') === editor,
          sameOwner: owner.isConnected && document.querySelector('[data-testid="ambient-panel"]') === owner,
          sameBody: Reflect.get(editor, "value") === body,
          selectionStart: Reflect.get(editor, "selectionStart"), selectionEnd: Reflect.get(editor, "selectionEnd"),
          originalStart: selectionStart, originalEnd: selectionEnd, counts: { ...counts } };
      }
    }) });
    return true;
  }, { editor, owner, body: BODY });
  await editor.dispose();
  await owner.dispose();
  refuse(installed, "editor-occurrence-admission");
}

async function readEditorOccurrence(page) {
  const result = await page.evaluate(() => window.floatingOverlayEditorProbe?.current() ?? null);
  refuse(result && result.sameEditor && result.sameOwner && result.sameBody &&
    result.selectionStart === result.originalStart && result.selectionEnd === result.originalEnd &&
    Object.values(result.counts).every(count => count === 0), "underlying-editor-identity-selection-or-events");
  return result;
}

/** Honest actual positive idle reference. Prove the existing Workspace's entire flex column
 * is accounted for by its real header/main/optional mobile nav, not a fabricated absent-owner
 * render. Hidden local anchor must have no rect and neither portal may be a flow child. */
async function flowClosure(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="workspace-view"]');
    const header = root?.querySelector(':scope > [data-testid="workspace-header"]');
    const main = root?.querySelector(":scope > main.workspace-main");
    const nav = root?.querySelector(":scope > .workspace-mobile-actions");
    const anchor = root?.querySelector(':scope > [data-testid="ambient-panel"]');
    if (!root || !header || !main || !nav || !anchor) return null;
    const style = getComputedStyle(root);
    if (style.display !== "flex" || style.flexDirection !== "column" || Number(getComputedStyle(main).flexGrow) <= 0 ||
        !anchor.hidden || anchor.getClientRects().length || anchor.getBoundingClientRect().width ||
        anchor.getBoundingClientRect().height || document.querySelector('[data-testid="ambient-floating-conversation-fallback"]')) return null;
    const css = value => /^(?:-?\d+(?:\.\d+)?px|normal)$/.test(value) ? (value === "normal" ? 0 : Number.parseFloat(value)) : NaN;
    const rb = root.getBoundingClientRect();
    const top = rb.top + css(style.borderTopWidth) + css(style.paddingTop);
    const bottom = rb.bottom - css(style.borderBottomWidth) - css(style.paddingBottom);
    const gap = css(style.rowGap);
    if (![top,bottom,gap].every(Number.isFinite)) return null;
    const children = [...root.children].filter(element => {
      const s = getComputedStyle(element);
      const r = element.getBoundingClientRect();
      return s.display !== "none" && s.position !== "fixed" && s.position !== "absolute" &&
        r.width > 0 && r.height > 0;
    });
    const navVisible = nav.getBoundingClientRect().height > 0 && getComputedStyle(nav).display !== "none";
    const expected = navVisible ? [header,main,nav] : [header,main];
    if (children.length !== expected.length || children.some((child,index) => child !== expected[index])) return null;
    let cursor = top;
    const measured = [];
    for (const [index, child] of children.entries()) {
      const s = getComputedStyle(child), r = child.getBoundingClientRect();
      const before = css(s.marginTop), after = css(s.marginBottom);
      if (![before,after].every(Number.isFinite) || Math.abs(r.top - (cursor + before)) > 1) return null;
      measured.push({ name: child === header ? "header" : child === main ? "main" : "nav",
        x: r.x, y: r.y, width: r.width, height: r.height, before, after });
      cursor = r.bottom + after + (index + 1 < children.length ? gap : 0);
    }
    if (Math.abs(cursor - bottom) > 1) return null;
    return { root: { x: rb.x, y: rb.y, width: rb.width, height: rb.height }, top, bottom, gap,
      closureError: Math.abs(cursor-bottom), children: measured, anchorZero: true, flowFallback: false };
  });
}

async function fixtureSnapshot(page) {
  const result = await page.evaluate(() => window.floatingOverlayFixture?.snapshot() ?? null);
  refuse(result && result.originalRefusalsRetained && result.calls.refused === 0, "synthetic-port-receipt");
  return result;
}

async function waitForAvatar(page) {
  const panel = page.getByTestId("ambient-panel");
  await panel.waitFor({ state: "attached" });
  // A positive More-only fallback is checked by the application. A remaining local launcher
  // after a bounded wait is an unqualified avatar, not proof of the reason for no fit.
  try {
    await page.waitForFunction(() => {
      const mode = document.querySelector('[data-testid="ambient-panel"]')?.getAttribute("data-ambient-presentation");
      return mode === "floating-avatar";
    }, null, { timeout: 10000 });
  } catch {}
  refuse(await panel.count() === 1,"ambiguous-idle-owner");
  const disposition = await panel.getAttribute("data-ambient-presentation");
  refuse(IDLE_DISPOSITIONS.includes(disposition),"unqualified-idle-disposition");
  return disposition;
}

async function cardOutcome(page) {
  const card = page.locator('[data-testid="floating-voice-conversation-card"][data-paint-qualified="true"]');
  // A same-owner fallback can be shown while a new measured receipt is being checked. Only
  // a bounded unavailable qualification plus the real explicit refusal is a fallback result.
  try { await card.waitFor({ state: "visible", timeout: 10000 }); }
  catch {}
  if (await card.count() === 1 && await card.isVisible()) return "card";
  const fallback = page.getByTestId("ambient-floating-conversation-fallback");
  const refusal = page.getByTestId("ambient-floating-conversation-refusal");
  if (await fallback.count() === 1 && await fallback.isVisible() && await refusal.count() === 1 &&
      await refusal.textContent() === "No checked floating slot is available. Reading and writing controls remain here.") return "fallback";
  throw new CaptureRefusal("conversation-placement-unconfirmed");
}

function sameFlow(before, next) {
  return before.theme === next.theme && isDeepStrictEqual(before.viewport,next.viewport) &&
    isDeepStrictEqual(before.safe,next.safe) && isDeepStrictEqual(before.documentFlow,next.documentFlow) &&
    isDeepStrictEqual(before.flow,next.flow) && isDeepStrictEqual(before.firstTwo,next.firstTwo);
}

async function receiptMessages(page, expectedHuman, expectedAssistant, expectedReceipt) {
  return page.evaluate(({ human, assistant, receipt }) => {
    const card = document.querySelector('[data-testid="floating-voice-conversation-card"][data-paint-qualified="true"]');
    if (!card) return false;
    const rows = role => [...card.querySelectorAll('[data-testid="floating-voice-' + role + '-message"]')];
    const h = rows("human"), a = rows("assistant");
    const exact = (node,text,mark) => node?.querySelector('[data-slot="bubble-content"]')?.textContent === text &&
      node?.getAttribute("data-voice-receipt") === mark;
    return h.length === (human ? 1 : 0) && a.length === (assistant ? 1 : 0) &&
      (!human || exact(h[0],human,"acknowledged-request")) && (!assistant || exact(a[0],assistant,receipt));
  }, { human: expectedHuman, assistant: expectedAssistant, receipt: expectedReceipt });
}

async function walk(browser, port, size, theme, commit) {
  const origin = "http://127.0.0.1:" + port;
  const context = await browser.newContext({ viewport: size, colorScheme: theme, serviceWorkers: "block",
    deviceScaleFactor: 1, acceptDownloads: false });
  let unsafe = false, pageError = false, page, fixture, before, buildIdentity, saved, portReceipt;
  let baseline, closureBaseline, stage = "setup", idleDisposition = null, menuReceipt = null;
  const shots = [], failures = [], diagnostics = [];
  try {
    await context.route("**/*", async route => {
      const request = route.request();
      if (new URL(request.url()).origin === origin && ["GET","HEAD"].includes(request.method())) await route.continue();
      else { unsafe = true; await route.abort(); }
    });
    await context.routeWebSocket("**/*", socket => { unsafe = true; socket.close(); });
    page = await context.newPage();
    context.on("page", popup => { if (popup !== page) { unsafe = true; void popup.close().catch(() => {}); } });
    page.on("download", download => { unsafe = true; void download.cancel().catch(() => {}); });
    page.on("dialog", dialog => { unsafe = true; void dialog.dismiss().catch(() => {}); });
    page.on("pageerror", () => { pageError = true; });
    page.setDefaultTimeout(10000);
    const checkSafe = () => refuse(!unsafe && !pageError, "unsafe-or-pageerror");
    const diagnostic = async (view, reason) => {
      checkSafe();
      refuse(DIAGNOSTICS.includes(view) && !diagnostics.some(x => x.view === view), "diagnostic-name");
      const panel = page.getByTestId("ambient-panel");
      const fallback = page.getByTestId("ambient-floating-conversation-fallback");
      const observe = async () => {
        refuse(await panel.count() === 1 && await fallback.count() <= 1, "ambiguous-diagnostic-owner");
        const fallbackVisible = await fallback.isVisible();
        const refusal = fallback.getByTestId("ambient-floating-conversation-refusal");
        let layerDiagnostic = null, layerProbe = null, layerProbeCount = null;
        if (fallbackVisible) {
          const raw = await fallback.getAttribute("data-voice-layer-diagnostic");
          if (raw !== null) {
            refuse(raw.length > 0 && raw.length <= 2048,"unqualified-layer-diagnostic-size");
            try { layerDiagnostic = JSON.parse(raw); } catch { throw new CaptureRefusal("unqualified-layer-diagnostic-json"); }
            refuse(layerDiagnostic !== null && JSON.stringify(layerDiagnostic) === raw,"unqualified-layer-diagnostic-json");
          }
          layerProbe = await fallback.getAttribute("data-voice-layer-probe");
          const count = await fallback.getAttribute("data-voice-layer-probe-count");
          refuse(count === null || /^[123]$/.test(count),"unqualified-layer-probe-count");
          layerProbeCount = count === null ? null : Number(count);
        }
        const evidence = { disposition: await panel.getAttribute("data-ambient-presentation"),
          localVisible: await panel.isVisible(), fallbackVisible,
          refusalExact: await refusal.count() === 1 && await refusal.textContent() ===
            "No checked floating slot is available. Reading and writing controls remain here.",
          layerRefusal: fallbackVisible ? await fallback.getAttribute("data-voice-layer-refusal") : null,
          layerRefusalStage: fallbackVisible ? await fallback.getAttribute("data-voice-layer-refusal-stage") : null,
          layerDiagnostic, layerProbe, layerProbeCount };
        refuse(validLayerDiagnostic(evidence), "unqualified-layer-diagnostic-enum");
        return evidence;
      };
      const evidence = await observe();
      const png = await page.screenshot({ animations: "disabled", caret: "hide", scale: "css" });
      refuse(isDeepStrictEqual(await observe(),evidence), "diagnostic-owner-changed-across-screenshot");
      checkSafe();
      diagnostics.push({ view, reason, evidence, png });
    };
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("web-welcome").waitFor();
    refuse(await verifyBuild(page, commit), "embedded-web-build-identity");
    await page.getByTestId("use-browser-storage").click();
    await page.getByTestId("library-view").waitFor();
    refuse(await noConnections(page), "unexpected-real-connection");
    fixture = await page.evaluate(async ({ title, chapterTitle, body }) => {
      if (window.studio.platform !== "web") throw new Error("not disposable browser storage");
      const empty = await window.studio.books.listWithIssues();
      if (!empty.ok || empty.data.books.length || empty.data.bookReadIssues.length) throw new Error("not empty");
      const book = await window.studio.books.create({ title });
      if (!book.ok) throw new Error("book refused");
      const chapter = await window.studio.chapters.create(book.data.id, { title: chapterTitle, content: body });
      if (!chapter.ok || chapter.data.content !== body) throw new Error("chapter refused");
      return { bookId: book.data.id, chapterId: chapter.data.id };
    }, { title: TITLE, chapterTitle: CHAPTER, body: BODY });
    await page.reload();
    await page.getByTestId("library-view").waitFor();
    buildIdentity = await verifyBuild(page, commit);
    refuse(buildIdentity && await genuineRefusal(page, fixture.bookId) && await noConnections(page), "browser-refusal-or-build-mismatch");
    before = await readSyntheticBook(page, fixture);
    stage = "install-synthetic-port"; producerStage = stage;
    await page.evaluate(installFloatingOverlayPort, { ...fixture, seed: SEED });
    const card = page.getByTestId("book-card").filter({ has: page.getByRole("heading", { name: TITLE, exact: true }) });
    await card.waitFor({ state: "visible" });
    refuse(await page.getByTestId("book-card").count() === 1 && await card.count() === 1, "book-card-identity");
    await card.click();
    await page.getByTestId("workspace-view").waitFor({ state: "visible" });
    await page.getByTestId("manuscript-text").waitFor({ state: "visible" });
    await page.waitForFunction(expected => {
      const editor = document.querySelector('[data-testid="manuscript-text"]');
      return editor && Reflect.get(editor,"value") === expected &&
        Number.isSafeInteger(Reflect.get(editor,"selectionStart")) && Number.isSafeInteger(Reflect.get(editor,"selectionEnd"));
    }, BODY);
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.waitForFunction(() => window.floatingOverlayFixture?.snapshot().exactAmbient === true);
    await editorOccurrence(page);
    const shot = async (view, state, options = {}) => {
      checkSafe();
      await stableFrame(page);
      const occurrence = await readEditorOccurrence(page);
      const closure = await flowClosure(page);
      refuse(closure, "workspace-zero-flow-closure");
      const owner = await fixtureSnapshot(page);
      const hasBubble = state === "bubble-open" || state === "active-bubble" || state === "unconfirmed-bubble";
      let overlap = "none", actualOverlapReceipt = null, actualCardNode = null;
      try {
      if (hasBubble) {
        refuse(await cardOutcome(page) === "card", "qualified-card-lost");
        const actual = page.locator('[data-testid="floating-voice-conversation-card"][data-paint-qualified="true"]');
        refuse(await actual.count() === 1 && await actual.isVisible(), "qualified-card-missing");
        // Current exact product emits the strict/intentional marker for every qualified
        // card. Bind its physical node before measuring and never infer permission.
        actualCardNode = await actual.elementHandle();
        refuse(actualCardNode, "actual-overlap-card-removed");
        actualOverlapReceipt = await readExactCardReceipt(page,actualCardNode,CONTRACT.bubbleSurface);
        overlap = actualOverlapReceipt === "true" ? "strict-no-fit" : "none";
      }
      const expected = {
        ...size, theme, state, firstLine: LINES[0], secondLine: LINES[1], explicitBubbleOpen: hasBubble,
        editorComposing: occurrence.counts.compositionstart !== 0,
        proseOverlapReceipt: overlap, collapseAllowed: hasBubble && options.collapseAllowed !== false,
        collapseBlockedText: hasBubble && options.collapseAllowed === false ? BLOCKED : null,
        messages: { human: options.human ? [SEED.prompt] : [], assistant: options.answer ? [SEED.answer] : [],
          status: hasBubble ? [owner.ambientSay, ...(options.notes ?? [])] : [] },
        menuToggleAvailable: hasBubble, menuExpanded: false, readingToggleLabel: null,
        composerAvailable: hasBubble, sendAvailable: hasBubble && options.send === true,
        eligibleStops: options.stops ?? []
      };
      refuse(!hasBubble || (typeof owner.ambientSay === "string" && owner.exactAmbient &&
        await receiptMessages(page, options.human ? SEED.prompt : null, options.answer ? SEED.answer : null,
          options.receipt ?? "received-answer")), "actual-message-owner-receipt");
      const evidence = await measureFloatingAgentOverlay(page, CONTRACT, expected);
      const png = await page.screenshot({ animations: "disabled", caret: "hide", scale: "css" });
      const after = await measureFloatingAgentOverlay(page, CONTRACT, expected);
      if (hasBubble) {
        const currentMarker=await readExactCardReceipt(page,actualCardNode,CONTRACT.bubbleSurface);
        refuse(currentMarker===actualOverlapReceipt,
          actualOverlapReceipt==="false"&&currentMarker==="true"?"actual-overlap-strict-to-intentional":
            actualOverlapReceipt==="true"&&currentMarker==="false"?"actual-overlap-intentional-to-strict":
              "actual-overlap-receipt-changed-across-screenshot");
      }
      const closureAfter = await flowClosure(page);
      checkSafe();
      refuse(isDeepStrictEqual(evidence,after) && isDeepStrictEqual(closure,closureAfter), "geometry-changed-across-screenshot");
      const currentOccurrence = await readEditorOccurrence(page);
      refuse(isDeepStrictEqual(currentOccurrence,occurrence), "editor-events-changed-across-screenshot");
      if (!baseline) { baseline = evidence; closureBaseline = closure; }
      const matchedFlow = sameFlow(baseline,evidence) && isDeepStrictEqual(closureBaseline,closure);
      shots.push({ view, png, evidence, actualOverlapReceipt, closure, matchedFlow, occurrence: currentOccurrence,
        qualified: !evidence.reasons.length && matchedFlow });
      if (actualOverlapReceipt === null && evidence.reasons.includes("unsolicited-bubble-blocks-prose"))
        throw new CaptureRefusal("actual-intentional-overlap-receipt-not-qualified");
      refuse(!evidence.reasons.length && matchedFlow, "floating-geometry-or-flow-red");
      return evidence;
      } finally { await actualCardNode?.dispose(); }
    };

    stage = "idle-avatar"; producerStage = stage;
    idleDisposition = await waitForAvatar(page);
    if (idleDisposition !== "floating-avatar") {
      await diagnostic("idle-fallback", idleDisposition === "more-fallback" ? "checked-more-fallback-not-final-avatar" : "avatar-unqualified-local-presentation");
      throw new CaptureRefusal("zero-flow-idle-avatar-not-qualified");
    }
    const avatar = page.locator(CONTRACT.avatarButton);
    const opener = await avatar.elementHandle();
    refuse(opener, "exact-avatar-opener-missing");
    try {
      await shot("idle-avatar", "idle-avatar");
      stage = "open-draft"; producerStage = stage;
      await click44(avatar, "avatar-open");
      if (await cardOutcome(page) !== "card") {
        await diagnostic("open-fallback", "explicit-conversation-no-fit-refusal");
        throw new CaptureRefusal("checked-dedicated-fallback-not-final-bubble");
      }
      const bubble = page.locator(CONTRACT.bubbleSurface);
      const composer = page.locator(CONTRACT.composer);
      refuse(await bubble.evaluate(node => document.activeElement === node || node.contains(document.activeElement)), "explicit-open-focus-missing");
      // The current product exposes progressive reading details in the real card.
      // Prove an ordinary open/close on the same physical owner/button, no send,
      // before continuing the existing eight named screenshot frames.
      const menu = page.locator(CONTRACT.menuToggle);
      const details = bubble.getByTestId("floating-voice-conversation-details");
      const cardNode = await bubble.elementHandle(), menuNode = await menu.elementHandle();
      refuse(cardNode && menuNode && await menu.count() === 1 && await details.count() === 1 &&
        await menu.getAttribute("aria-expanded") === "false" && !(await details.isVisible()), "actual-menu-initial-state");
      const sameMenuOwner = async () => await cardNode.evaluate((node,selector)=>node.isConnected && document.querySelector(selector)===node,
        CONTRACT.bubbleSurface) && await menuNode.evaluate((node,selector)=>node.isConnected && document.querySelector(selector)===node,
        CONTRACT.menuToggle);
      const checkDisclosure = async expanded => {
        if (await cardOutcome(page) !== "card") {
          await diagnostic("open-fallback", "explicit-conversation-no-fit-refusal");
          throw new CaptureRefusal("checked-dedicated-fallback-not-final-bubble");
        }
        await page.waitForFunction(({ selector, expanded })=>{
          const button = document.querySelector(selector);
          const controlled = button?.getAttribute("aria-controls");
          const region = controlled ? document.getElementById(controlled) : null;
          return !!region && button?.getAttribute("aria-expanded") === String(expanded) && region.hidden === !expanded;
        },{ selector:CONTRACT.menuToggle,expanded });
        refuse(await sameMenuOwner() && await details.count() === 1 &&
          await menu.getAttribute("aria-controls") === await details.getAttribute("id") &&
          await menu.getAttribute("aria-expanded") === String(expanded) && await details.isVisible() === expanded,
          "actual-menu-owner-or-visibility");
        const proof = await fixtureSnapshot(page);
        refuse(proof.phase === "idle" && proof.calls.start === 0 && proof.calls.stop === 0 && proof.calls.refused === 0,
          "menu-dispatched-without-send");
        await readEditorOccurrence(page);
      };
      try {
        await click44(menu,"reading-actions-open");
        await checkDisclosure(true);
        await click44(menu,"reading-actions-close");
        await checkDisclosure(false);
        menuReceipt = { opened:true, closed:true, sameCard:true, sameButton:true, noDispatch:true };
      } finally { await cardNode.dispose(); await menuNode.dispose(); }
      // Type through the actual input; no setState, DOM mutation, draft injection or provider.
      await composer.fill(SEED.prompt);
      const sendSelector='button[data-testid="ambient-send"][data-voice-layer-target="send"]';
      const cardSelector=CONTRACT.bubbleSurface;
      const qualifiedCard=page.locator(cardSelector+'[data-paint-qualified="true"]');
      const qualifiedSend=qualifiedCard.locator(sendSelector);
      await qualifiedSend.waitFor({ state: "visible" });
      refuse(await qualifiedCard.count()===1&&await qualifiedSend.count()===1,"explicit-send-owner-replaced");
      let sendCardNode=null, sendNode=null;
      try {
        sendCardNode=await qualifiedCard.elementHandle();
        sendNode=await qualifiedSend.elementHandle();
        refuse(sendCardNode&&sendNode,"explicit-send-owner-replaced");
        await waitExactSend(page,sendCardNode,sendNode,cardSelector,sendSelector);
        refuse((await fixtureSnapshot(page)).calls.start === 0, "draft-dispatched-without-send");
        await shot("open-draft", "bubble-open", { send: true });

        stage = "streaming"; producerStage = stage;
        const facts=await waitExactSend(page,sendCardNode,sendNode,cardSelector,sendSelector);
        refuse((await fixtureSnapshot(page)).calls.start===0,"draft-dispatched-without-send");
        const current=await page.evaluate(exactSendProof,{...facts,report:true}).catch(()=>null);
        refuse(current==="ready",ABORT_REASONS.includes(current)?current:"explicit-send-proof-unknown");
        // Observe once and retain exactly the same native action; no force, trial, retry or retarget.
        let observed=await observeExactSendAttempt(page,facts);
        try {
          refuse((await fixtureSnapshot(page)).calls.start===0,"draft-dispatched-without-send");
          const preClick=await page.evaluate(exactSendProof,{...facts,report:true}).catch(()=>null);
          refuse(preClick==="ready",ABORT_REASONS.includes(preClick)?preClick:"explicit-send-proof-unknown");
          try { await sendNode.click({timeout:10000}); }
          catch (error) {
            const failure=classifySendError(error);
            const post=await page.evaluate(exactSendProof,{...facts,report:true}).catch(()=>null);
            const port=await fixtureSnapshot(page).catch(()=>null);
            const start=port?.exactAmbient===true&&Number.isSafeInteger(port.calls?.start)?
              port.calls.start===0?"zero":port.calls.start===1?"one":"other":"unknown";
            const sample=await finishSendObservation(observed); observed=null;
            const evidence={...unknownSendObservation(),...sample,...failure,
              postProof:finite(post,SEND_POST_PROOFS,"unknown"),start};
            sendAbortObservations.set(producerCell,validSendObservation(evidence)?evidence:unknownSendObservation());
            throw new CaptureRefusal("explicit-send-action-failed");
          }
        } finally { await finishSendObservation(observed); }
      } finally { await sendNode?.dispose(); await sendCardNode?.dispose(); }
      await page.waitForFunction(() => window.floatingOverlayFixture?.snapshot().phase === "acknowledged");
      await page.evaluate(() => window.floatingOverlayFixture.advance("stream"));
      if (await cardOutcome(page) !== "card") {
        await diagnostic("active-fallback", "active-owner-checked-fallback-not-final-bubble");
        throw new CaptureRefusal("active-bubble-no-fit");
      }
      await page.locator(CONTRACT.assistantMessage).waitFor({ state: "visible" });
      await page.waitForFunction(selector => {
        const stop = document.querySelector(selector);
        return !!stop && !stop.disabled && stop.getAttribute("data-voice-layer-target") === "turn-stop";
      }, CONTRACT.turnStop);
      await shot("streaming", "active-bubble", { human: true, answer: true, receipt: "streaming-answer",
        collapseAllowed: false, stops: ["turn"] });

      stage = "stop-pending"; producerStage = stage;
      await click44(page.locator(CONTRACT.turnStop), "actual-stop");
      await page.waitForFunction(() => window.floatingOverlayFixture?.snapshot().phase === "stop-requested");
      if (await cardOutcome(page) !== "card") {
        await diagnostic("active-fallback", "pending-owner-checked-fallback-not-final-bubble");
        throw new CaptureRefusal("pending-bubble-no-fit");
      }
      await page.waitForFunction(text => document.querySelector('[data-testid="ambient-note"]')?.textContent === text, STOPPING);
      await shot("stop-pending", "active-bubble", { human: true, answer: true, receipt: "streaming-answer",
        collapseAllowed: false, notes: [STOPPING,"Stopping the acknowledged turn…"] });

      stage = "settled-pair"; producerStage = stage;
      await page.evaluate(() => window.floatingOverlayFixture.advance("terminal"));
      await page.locator(CONTRACT.bubbleClose).waitFor({ state: "visible" });
      await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute("data-voice-receipt") === "received-answer",
        '[data-testid="floating-voice-assistant-message"]');
      const settled = await shot("settled-pair", "bubble-open", { human: true, answer: true, notes: [SETTLED] });
      const portFacts = await fixtureSnapshot(page);
      refuse(portFacts.phase === "stopped" && portFacts.calls.start === 1 && portFacts.calls.stop === 1 &&
        isDeepStrictEqual(portFacts.events, ["text","stopping","stopped"]) &&
        isDeepStrictEqual(portFacts.requests, [{ bookId: fixture.bookId, mode: "edit", prompt: SEED.prompt, turnId: SEED.turnId }]),
        "single-synthetic-turn-stop-receipt");

      stage = "moved-pair"; producerStage = stage;
      await click44(page.locator(CONTRACT.bubbleMove), "explicit-move");
      if (await cardOutcome(page) !== "card") throw new CaptureRefusal("moved-bubble-no-fit");
      try {
        await page.waitForFunction(previous => {
          const card = document.querySelector('[data-testid="floating-voice-conversation-card"][data-paint-qualified="true"]');
          if (!card) return false;
          const box = card.getBoundingClientRect();
          return box.x !== previous.x || box.y !== previous.y;
        }, settled.bubble?.box, { timeout: 10000 });
      } catch { throw new CaptureRefusal("no-distinct-move-observed"); }
      const moved = await shot("moved-pair", "bubble-open", { human: true, answer: true, notes: [SETTLED] });
      refuse(settled.bubble?.box && moved.bubble?.box &&
        (settled.bubble.box.x !== moved.bubble.box.x || settled.bubble.box.y !== moved.bubble.box.y), "no-distinct-move-observed");

      stage = "closed"; producerStage = stage;
      // Move owns keyboard focus after its actual button press. Escape is the normal close,
      // not a forced click, DOM dismissal, CSS override or detached focus target.
      refuse(await page.locator(CONTRACT.bubbleMove).evaluate(node => document.activeElement === node), "actual-move-focus-missing");
      await page.keyboard.press("Escape");
      await bubble.waitFor({ state: "hidden" });
      await page.waitForFunction(node => node.isConnected && node === document.activeElement, opener);
      refuse(await opener.evaluate(node => node.isConnected && node === document.activeElement), "exact-avatar-close-focus");
      await shot("closed", "bubble-closed");
      const closedFacts = await fixtureSnapshot(page);
      refuse(closedFacts.calls.start === 1 && closedFacts.calls.stop === 1, "extra-turn-on-close");

      stage = "reopened-pair"; producerStage = stage;
      // Enter acts on the actual original still-focused 44px avatar.
      await page.keyboard.press("Enter");
      refuse(await cardOutcome(page) === "card", "reopen-bubble-no-fit");
      await shot("reopened-pair", "bubble-open", { human: true, answer: true, notes: [SETTLED] });
      refuse((await fixtureSnapshot(page)).calls.start === 1, "reopen-generated-new-turn");
      await click44(page.locator(CONTRACT.bubbleClose), "explicit-final-close");
      await bubble.waitFor({ state: "hidden" });
      await page.waitForFunction(node => node.isConnected && node === document.activeElement, opener);
      refuse(await opener.evaluate(node => node.isConnected && node === document.activeElement), "final-exact-avatar-focus");
      await readEditorOccurrence(page);
    } finally { await opener.dispose(); }
  } catch (error) {
    if (unsafe || pageError) throw new CaptureRefusal("unsafe-or-pageerror");
    failures.push({ stage, reason: error instanceof CaptureRefusal ? error.message : "browser-action-failed" });
  } finally {
    producerStage = "cold-readback";
    try {
      if (page && fixture && before && !unsafe && !pageError) {
        const after = await readSyntheticBook(page, fixture);
        const unchanged = before.projection === after.projection && before.chapterHash === after.chapterHash && before.version === after.version;
        const installed = await page.evaluate(() => !!window.floatingOverlayFixture);
        if (installed) portReceipt = await fixtureSnapshot(page);
        await page.reload();
        await page.getByTestId("library-view").waitFor();
        const cold = await readSyntheticBook(page, fixture);
        const coldUnchanged = before.projection === cold.projection && before.chapterHash === cold.chapterHash && before.version === cold.version;
        const coldRefusal = await genuineRefusal(page, fixture.bookId);
        const coldBuild = await verifyBuild(page, commit);
        saved = { unchanged, coldUnchanged, coldRefusal, coldBuild, chapterHash: cold.chapterHash, version: cold.version };
        if (!unchanged || !coldUnchanged || !coldRefusal || !coldBuild || !await noConnections(page))
          failures.push({ stage: "cold-readback", reason: "synthetic-author-data-or-refusal-changed" });
      }
    } catch { failures.push({ stage: "cold-readback", reason: "readback-failed" }); }
    finally { await context.close(); }
  }
  if (unsafe || pageError) throw new CaptureRefusal("unsafe-or-pageerror");
  const missing = VIEWS.filter(view => !shots.some(item => item.view === view));
  const qualified = !failures.length && !missing.length && !diagnostics.length && shots.every(x => x.qualified) &&
    isDeepStrictEqual(menuReceipt,{opened:true,closed:true,sameCard:true,sameButton:true,noDispatch:true}) &&
    saved?.unchanged === true && saved.coldUnchanged === true && saved.coldRefusal === true &&
    portReceipt?.phase === "stopped" && portReceipt.calls.start === 1 && portReceipt.calls.stop === 1;
  return { shots, diagnostics, failures, missing, saved, portReceipt, idleDisposition, buildIdentity, menuReceipt, qualified };
}
function verifyPng(png, size, total) {
  refuse(png.length >= 57 && png.length <= 8 * 1024 * 1024 && png.length <= 256 * 1024 * 1024 - total &&
    png.subarray(0,8).toString("hex") === "89504e470d0a1a0a" &&
    png.readUInt32BE(16) === size.width && png.readUInt32BE(20) === size.height, "invalid-png");
  // No text/metadata/foreign bytes; all real pixel bytes remain unmasked.
  let offset = 8, chunks = 0, dataChunks = 0, ended = false;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset), type = png.toString("ascii",offset+4,offset+8);
    refuse(++chunks <= 1024 && length <= png.length - offset - 12 &&
      ["IHDR","IDAT","IEND"].includes(type) && (chunks === 1 ? type === "IHDR" && length === 13 : type !== "IHDR"),
      "unexpected-png-chunk");
    offset += 12 + length;
    if (type === "IDAT") dataChunks++;
    if (type === "IEND") { refuse(length === 0, "invalid-png-end"); ended = true; break; }
  }
  refuse(ended && dataChunks > 0 && offset === png.length, "incomplete-png-chunks");
  const decoded = PNG.sync.read(png,{ checkCRC: true });
  refuse(decoded.width === size.width && decoded.height === size.height &&
    decoded.data.length === size.width * size.height * 4, "invalid-png-decode");
  return sha256(decoded.data);
}

/** A safe diagnostic is not a qualification receipt. Only measured geometry red or an
 * explicitly observed local/checked fallback can be described, with every scenario's
 * actual source/build/cold-readback and synthetic port custody independently intact.
 * Unknown browser actions, arbitrary exceptions or incomplete readback get no manifest. */
function expectedSafeDiagnostic(scenario, captures, diagnostics) {
  if (!IDLE_DISPOSITIONS.includes(scenario.idleDisposition) ||
      (scenario.menuReceipt !== null && !isDeepStrictEqual(scenario.menuReceipt,
        {opened:true,closed:true,sameCard:true,sameButton:true,noDispatch:true}))) return false;
  if (scenario.qualified) return scenario.idleDisposition === "floating-avatar" && scenario.menuReceipt !== null;
  if (!scenario.failures.length || !scenario.saved?.unchanged || !scenario.saved?.coldUnchanged ||
      !scenario.saved?.coldRefusal || !scenario.saved?.coldBuild ||
      !scenario.portReceipt?.originalRefusalsRetained || scenario.portReceipt.calls.refused !== 0 ||
      !scenario.portReceipt.exactAmbient || !["idle","acknowledged","streaming","stop-requested","stopped"].includes(scenario.portReceipt.phase) ||
      scenario.portReceipt.calls.start > 1 || scenario.portReceipt.calls.stop > 1) return false;
  const localRed = captures.filter(item => item.theme === scenario.theme &&
    isDeepStrictEqual(item.viewport, scenario.size) && !item.qualified &&
    (item.evidence?.reasons?.length || item.matchedFlow === false));
  const localDiagnostics = diagnostics.filter(item => item.theme === scenario.theme &&
    isDeepStrictEqual(item.viewport, scenario.size));
  if (!localDiagnostics.every(item => validLayerDiagnostic(item.evidence))) return false;
  return scenario.failures.every(failure => {
    if (failure.reason === "zero-flow-idle-avatar-not-qualified")
      return localDiagnostics.some(item => item.view === "idle-fallback" &&
        item.evidence.disposition === scenario.idleDisposition &&
        ((item.reason === "checked-more-fallback-not-final-avatar" && item.evidence.disposition === "more-fallback" &&
          item.evidence.localVisible === false) ||
        (item.reason === "avatar-unqualified-local-presentation" && ["launcher","strip"].includes(item.evidence.disposition) &&
          item.evidence.localVisible === true)));
    if (failure.reason === "checked-dedicated-fallback-not-final-bubble")
      return localDiagnostics.some(item => item.view === "open-fallback" && item.evidence.refusalExact === true && item.evidence.fallbackVisible === true);
    if (failure.reason === "active-bubble-no-fit" || failure.reason === "pending-bubble-no-fit")
      return localDiagnostics.some(item => item.view === "active-fallback" && item.evidence.refusalExact === true && item.evidence.fallbackVisible === true);
    if (failure.reason === "floating-geometry-or-flow-red" || failure.reason === "actual-intentional-overlap-receipt-not-qualified")
      return localRed.some(item => item.view === failure.stage &&
        (failure.reason !== "actual-intentional-overlap-receipt-not-qualified" ||
          (item.actualOverlapReceipt === null && item.evidence.reasons.includes("unsolicited-bubble-blocks-prose"))));
    return false;
  });
}

/** Publish the fully prevalidated manifest atomically and without overwriting an existing file.
 * The private temp lives beside, not within, the output directory. A hard link makes complete
 * bytes visible in one operation. If the final set check fails, revoke only our exact inode. */
async function publishManifest(name, manifest, names) {
  refuse(name === "receipt.json" || name === "diagnostic.json", "unexpected-manifest-name");
  const staging = await mkdtemp(join(root,".floating-overlay-manifest-"));
  const temporary = join(staging,"manifest.tmp"), destination = join(OUTPUT,name);
  const bytes = Buffer.from(JSON.stringify(manifest,null,2) + "\n");
  let identity = null, linked = false;
  try {
    refuse(await realpath(staging) === staging, "manifest-temp-path");
    await writeFile(temporary,bytes,{ flag:"wx",mode:0o600 });
    identity = await lstat(temporary,{ bigint:true });
    refuse(identity.isFile() && !identity.isSymbolicLink() && identity.size === BigInt(bytes.length) &&
      sha256(await readCaptureFile(temporary,identity,bytes.length)) === sha256(bytes), "manifest-temp-bytes");
    refuse(isDeepStrictEqual((await readdir(OUTPUT)).sort(),names), "unexpected-output-before-publication");
    await link(temporary,destination);
    linked = true;
    const published = await lstat(destination,{ bigint:true });
    refuse(published.isFile() && published.dev === identity.dev && published.ino === identity.ino &&
      published.size === BigInt(bytes.length) &&
      sha256(await readCaptureFile(destination,published,bytes.length)) === sha256(bytes) &&
      isDeepStrictEqual((await readdir(OUTPUT)).sort(),[...names,name].sort()), "unexpected-output-after-publication");
    await unlink(temporary);
    await rmdir(staging);
  } catch (error) {
    if (linked && identity) {
      const current = await lstat(destination,{ bigint:true }).catch(() => null);
      if (current && current.dev === identity.dev && current.ino === identity.ino) await unlink(destination).catch(() => {});
    }
    await unlink(temporary).catch(() => {});
    await rmdir(staging).catch(() => {});
    throw error;
  }
}

async function main() {
  refuse(isDeepStrictEqual(process.argv.slice(2),["--capture-only"]), "explicit-capture-only-required");
  const commit = git("rev-parse","HEAD"), tree = git("rev-parse","HEAD^{tree}");
  const clean = () => git("status","--porcelain","--untracked-files=no") === "";
  refuse(/^[a-f0-9]{40}$/.test(commit) && /^[a-f0-9]{40}$/.test(tree) && clean() &&
    (!process.env.GITHUB_SHA || process.env.GITHUB_SHA === commit), "exact-clean-commit-required");
  const scripts = await scriptIdentity();
  const lockSha256 = sha256(await readFile(join(root,"bun.lock")));
  producerStage = "build";
  const build = await captureBuild();
  await mkdir(OUTPUT,{ mode: 0o700 });
  refuse(await realpath(OUTPUT) === OUTPUT,"unexpected-output");
  const server = serveCapture(build.assets);
  await new Promise((resolve,reject) => { server.once("error",reject); server.listen(0,"127.0.0.1",resolve); });
  let browser, browserVersion, total = 0;
  const captures = [], diagnosticCaptures = [], scenarios = [];
  const expectedNames = SIZES.flatMap(size => THEMES.flatMap(theme => VIEWS.map(view =>
    theme + "-" + size.width + "x" + size.height + "-" + view + ".png"))).sort();
  const possibleDiagnosticNames = SIZES.flatMap(size => THEMES.flatMap(theme => DIAGNOSTICS.map(view =>
    theme + "-" + size.width + "x" + size.height + "-diagnostic-" + view + ".png")));
  try {
    producerStage = "launch";
    browser = await chromium.launch({ args: ["--disable-background-networking"] });
    browserVersion = browser.version();
    for (const size of SIZES) for (const theme of THEMES) {
      producerCell = theme+"-"+size.width+"x"+size.height;
      producerStage = "setup";
      const result = await walk(browser,server.address().port,size,theme,commit);
      producerStage = "capture-custody";
      scenarios.push({ size, theme, missing: result.missing, failures: result.failures, saved: result.saved,
        portReceipt: result.portReceipt, idleDisposition: result.idleDisposition, buildIdentity: result.buildIdentity,
        menuReceipt: result.menuReceipt,
        qualified: result.qualified, diagnosticReasons: result.diagnostics.map(x => x.reason) });
      for (const [items, destination, diagnostic] of [
        [result.shots,captures,false],[result.diagnostics,diagnosticCaptures,true]
      ]) {
        for (const { view, png, ...evidence } of items) {
          const name = theme + "-" + size.width + "x" + size.height + "-" + (diagnostic ? "diagnostic-" : "") + view + ".png";
          refuse((diagnostic ? possibleDiagnosticNames : expectedNames).includes(name),"unknown-capture-name");
          const pixelsSha256 = verifyPng(png,size,total);
          total += png.length;
          await writeFile(join(OUTPUT,name),png,{ flag:"wx",mode:0o600 });
          destination.push({ name, view, theme, viewport:size, bytes:png.length, sha256:sha256(png), pixelsSha256,
            ...evidence, ...(diagnostic ? { qualified:false } : {}) });
        }
      }
    }
  } finally { try { await browser?.close(); } finally { await new Promise(resolve => server.close(resolve)); } }
  producerCell = "none";
  producerStage = "source-custody";
  refuse((await captureBuild()).digest === build.digest && git("rev-parse","HEAD") === commit &&
    git("rev-parse","HEAD^{tree}") === tree && clean() && sha256(await readFile(join(root,"bun.lock"))) === lockSha256 &&
    isDeepStrictEqual(await scriptIdentity(),scripts), "source-build-changed");
  producerStage = "capture-custody";
  const names = captures.map(item => item.name).sort(), diagnosticNames = diagnosticCaptures.map(item => item.name).sort();
  const allNames = [...names,...diagnosticNames].sort();
  refuse(scenarios.length === SIZES.length * THEMES.length &&
    new Set(scenarios.map(s => s.theme + "-" + s.size.width + "x" + s.size.height)).size === scenarios.length &&
    new Set(allNames).size === allNames.length && names.every(name => expectedNames.includes(name)) &&
    diagnosticNames.every(name => possibleDiagnosticNames.includes(name)) &&
    isDeepStrictEqual((await readdir(OUTPUT)).sort(),allNames), "unexpected-capture-set");
  for (const item of [...captures,...diagnosticCaptures]) {
    const file = join(OUTPUT,item.name), info = await lstat(file,{ bigint:true });
    refuse(info.isFile() && !info.isSymbolicLink() && info.size === BigInt(item.bytes) &&
      sha256(await readCaptureFile(file,info,item.bytes)) === item.sha256,"capture-bytes-changed");
  }
  const qualified = isDeepStrictEqual(names,expectedNames) && !diagnosticCaptures.length &&
    captures.every(item => item.qualified && item.matchedFlow && item.occurrence.sameEditor && item.occurrence.sameOwner) &&
    scenarios.every(s => s.qualified && s.idleDisposition === "floating-avatar" && s.buildIdentity?.commit === commit &&
      s.saved?.coldBuild?.commit === commit && s.saved.unchanged && s.saved.coldUnchanged && s.saved.coldRefusal);
  const safeDiagnostic = !qualified && scenarios.every(s => s.buildIdentity?.commit === commit &&
    s.saved?.coldBuild?.commit === commit && s.saved?.unchanged && s.saved?.coldUnchanged && s.saved?.coldRefusal &&
    expectedSafeDiagnostic(s,captures,diagnosticCaptures));
  // An unqualified/unsafe/custody-incomplete run may retain owner-private PNGs for investigation,
  // but it cannot emit either a qualification receipt or a diagnostic manifest.
  producerStage = "diagnostic-admission";
  if (!qualified && !safeDiagnostic) {
    const first = scenarios.find(s => !s.saved?.unchanged || !s.saved?.coldUnchanged || !s.saved?.coldRefusal ||
      s.buildIdentity?.commit !== commit || s.saved?.coldBuild?.commit !== commit ||
      !expectedSafeDiagnostic(s,captures,diagnosticCaptures));
    if (first) {
      const failure = first.failures?.find(f => f.stage === "cold-readback") ?? first.failures?.[0];
      rejectedScenario = { cell:first.theme+"-"+first.size.width+"x"+first.size.height,
        stage:failure?.stage ?? "diagnostic-admission", reason:failure?.reason ?? "no-qualified-or-safe-diagnostic-manifest" };
    }
  }
  refuse(qualified || safeDiagnostic, "no-qualified-or-safe-diagnostic-manifest");
  const manifest = { commit, tree, lockSha256, scripts, artifact:{ digest:build.digest,files:build.files }, browserVersion,
    surface:"Actual web Workspace and actual floating overlay with deterministic explicit synthetic Agent host port (no model, no provider).",
    reference:"Same physically mounted editor/owner, qualified idle avatar and measured actual flex column closure; no fabricated owner-absent CSS baseline.",
    expectedCells:SIZES.length * THEMES.length, expected:expectedNames.length, actual:names.length,
    qualifiedCaptures:captures.filter(item => item.qualified).length, diagnosticCount:diagnosticNames.length,
    status:qualified ? "passed" : "not-qualified-diagnostic", qualified,
    captures, diagnosticCaptures, scenarios,
    notRun:["Native/macOS/iOS, native keyboard safe areas, enlarged text, actual provider/model, actual microphone/audio, trusted Hands-free host, durable conversation history"] };
  // Never publish receipt.json unless all 12 cells/96 images, cold source, exact source/build
  // identity and complete output custody qualified. Geometry red uses diagnostic.json only.
  producerStage = "publication";
  await publishManifest(qualified ? "receipt.json" : "diagnostic.json",manifest,allNames);
  console.log("[floating-overlay] " + manifest.status + ": " + manifest.qualifiedCaptures + "/" + expectedNames.length + " qualified synthetic PNGs; " + diagnosticNames.length + " diagnostics");
  if (!qualified) process.exitCode = 1;
}
main().catch(error => {
  producerAbort(error);
  process.exitCode = 1;
});
