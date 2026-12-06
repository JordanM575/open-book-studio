#!/usr/bin/env node
/**
 * Built Illustration footer check (spec 019 T006/T009, FR-009/014/015; design wave82 r4).
 *
 * Synthetic, loopback-only and credentials-free apart from one dummy key that never leaves the
 * private namespace. It proves, on the exact committed candidate:
 *   - browser compact (393x852, plus dark/reduced-motion) and wide (1440x900) footer geometry,
 *     trusted keyboard (explicit 40-Tab bound in both compact cases) and pointer dismissal;
 *   - desktop-connected (390x816) footer geometry in the unpackaged app with an in-memory vault,
 *     a synthetic Meta responder on loopback, IPC forwarding witnesses for images:list/generate/
 *     attach, and unchanged chapter/image bytes;
 *   - a negative control that restores nowrap/shrink and must be detected as clipped;
 *   - provenance: sealed web/desktop assets compared with the document, scripts and stylesheets
 *     actually loaded, plus named bad-digest controls for each of those three kinds.
 *
 * Normal entry re-executes this file inside a loopback-only Bubblewrap launcher (private user,
 * network and PID namespaces, private Xvfb, short owned scratch, 240s timeout budget recorded in
 * the evidence) adapted from the established wave59 launcher. Inside the boundary it is run as:
 *   env -u ELECTRON_RUN_AS_NODE xvfb-run -a -f "$TMPDIR/obs.Xauthority" \
 *     --server-args='-screen 0 1600x1000x24 -nolisten tcp -extension GLX' \
 *     node scripts/illustration-footer-check.mjs --inside ...
 * If Bubblewrap cannot launch on this host, the launcher records the exact blocker and still runs
 * the browser case outside the boundary, reporting the desktop case as blocked (never as passed).
 *
 *   bun run verify        # builds desktop + web and seals must match these builds
 *   node scripts/illustration-footer-check.mjs
 */
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { connect, createServer as createTcpServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, _electron } from "playwright";
import { headlessDesktopEnvironment, mockKeychainArgs } from "./headless-environment.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Provenance base is derived at run time from the candidate's merge-base with
// origin/main (see runInside), never pinned: a pinned commit goes stale as
// soon as main is integrated and makes the named-file check abort (PR #222).
const ORIGIN = "git@github.com:JordanM575/open-book-studio.git";
const ALLOWED_FILES = ["CHANGELOG.md", "packages/app/src/components/IllustrationDialog.tsx", "scripts/illustration-footer-check.mjs"];
const TIMEOUT_BUDGET_MS = 240_000;
const TAB_BOUND = 40;
const MODEL = "muse-spark-1.3";
const DUMMY_KEY = `illustration-footer-${randomBytes(16).toString("hex")}`;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const evidence = {
  base: null, candidate: null, tree: null, timeoutBudgetMs: TIMEOUT_BUDGET_MS, tabBound: TAB_BOUND,
  boundary: null, provenance: null, browser: null, desktop: null, negativeControl: null, digestControls: null
};

function execFileP(command, args, options = {}) {
  return new Promise((resolveP, rejectP) => {
    execFile(command, args, { encoding: "utf8", timeout: 10_000, ...options }, (error, stdout, stderr) => {
      if (error) { error.stdout = stdout; error.stderr = stderr; rejectP(error); } else resolveP({ stdout, stderr });
    });
  });
}

/* ------------------------------------------------------------------ launcher */

async function launcher() {
  const hostNet = await readFile("/proc/self/ns/net", "utf8").catch(() => "");
  const hostNetId = execFileSync("readlink", ["/proc/self/ns/net"], { encoding: "utf8" }).trim();
  if (!existsSync("/usr/bin/bwrap")) {
    return browserOnlyFallback(`Bubblewrap launcher blocked: /usr/bin/bwrap is missing on this host`);
  }
  const scratch = await mkdtemp(join(tmpdir(), "obs-ifc-"));
  const sub = ["home", "cache", "config", "runtime", "tmp"];
  for (const name of sub) await mkdir(join(scratch, name), { mode: 0o700 });
  const innerScript = [
    'test "$(ip -o link show | wc -l)" -eq 1',
    'test -z "$(ip route show default)"',
    'test -z "$(ip -6 route show default)"',
    `exec timeout --kill-after=5s ${Math.round(TIMEOUT_BUDGET_MS / 1000)}s env -u ELECTRON_RUN_AS_NODE xvfb-run -a -f "$TMPDIR/obs.Xauthority" --server-args="-screen 0 1600x1000x24 -nolisten tcp -extension GLX" "$@"`
  ].join("; ");
  const args = [
    "--unshare-user", "--unshare-net", "--unshare-pid", "--die-with-parent", "--new-session",
    "--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--bind", scratch, scratch,
    "bash", "-eu", "-c", innerScript, "obs-illustration-footer",
    process.execPath, join(root, "scripts/illustration-footer-check.mjs"),
    "--inside", "--host-net", hostNetId, "--scratch", scratch
  ];
  const env = {
    PATH: "/usr/bin:/usr/sbin:/home/linuxbrew/.linuxbrew/bin:/home/jordan/.local/bin",
    HOME: join(scratch, "home"), XDG_CACHE_HOME: join(scratch, "cache"),
    XDG_CONFIG_HOME: join(scratch, "config"), XDG_RUNTIME_DIR: join(scratch, "runtime"),
    TMPDIR: join(scratch, "tmp"),
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright")
  };
  const result = await new Promise((resolveP) => {
    const child = spawn("/usr/bin/bwrap", args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (c) => { out += c; process.stdout.write(c); });
    child.stderr.on("data", (c) => { err += c; process.stderr.write(c); });
    child.on("error", (e) => resolveP({ code: 1, out, err: String(e) }));
    child.on("close", (code) => resolveP({ code: code ?? 1, out, err }));
  });
  const evidencePath = join(scratch, "tmp", "evidence.json");
  const kept = process.env.OBS_IFC_KEEP === "1";
  if (result.code !== 0 && !existsSync(evidencePath)) {
    const blocker = `Bubblewrap launcher blocked: bwrap exited ${result.code}: ${result.err.trim().split("\n").slice(-3).join(" | ")}`;
    if (!kept) await rm(scratch, { recursive: true, force: true }).catch(() => {});
    return browserOnlyFallback(blocker);
  }
  if (!kept) await rm(scratch, { recursive: true, force: true }).catch(() => {});
  else console.log(`[illustration-footer] kept scratch ${scratch}`);
  process.exit(result.code);
}

async function browserOnlyFallback(blocker) {
  console.error(`[illustration-footer] ${blocker}`);
  evidence.boundary = { blocked: true, blocker, namespace: "not entered" };
  try {
    await runBrowserCase({ insideBoundary: false });
    evidence.desktop = { blocked: true, blocker };
    console.log(JSON.stringify(evidence, null, 2));
  } catch (error) {
    evidence.browser = { failed: String(error?.stack ?? error) };
    console.log(JSON.stringify(evidence, null, 2));
  }
  process.exit(1);
}

/* ------------------------------------------------------------------ boundary */

async function checkBoundary(hostNet) {
  for (const key of ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"]) delete process.env[key];
  const myNet = execFileSync("readlink", ["/proc/self/ns/net"], { encoding: "utf8" }).trim();
  assert(hostNet && myNet !== hostNet, "network namespace is not distinct from the host");
  const links = (await execFileP("ip", ["-o", "link", "show"])).stdout.trim().split("\n").filter(Boolean);
  assert.equal(links.length, 1, `expected only loopback link, got: ${links.join(" ; ")}`);
  assert.match(links[0], /:\s+lo:/);
  assert.equal((await execFileP("ip", ["route", "show", "default"])).stdout.trim(), "", "IPv4 default route present");
  assert.equal((await execFileP("ip", ["-6", "route", "show", "default"])).stdout.trim(), "", "IPv6 default route present");
  const status = await readFile("/proc/self/status", "utf8");
  const field = (name) => new RegExp(`^${name}:\\s+(.+)$`, "m").exec(status)?.[1]?.trim();
  assert.equal(field("CapEff"), "0000000000000000", "effective capabilities are not zero");
  assert.equal(field("CapAmb"), "0000000000000000", "ambient capabilities are not zero");
  assert.equal(field("CapBnd"), "0000000000000000", "bounding capabilities are not zero");
  assert.equal(field("NoNewPrivs"), "1", "NoNewPrivs is not set");
  await execFileP("xdpyinfo", []);
  // Positive loopback and unreachable documentation addresses.
  const server = createTcpServer((socket) => socket.end("ok"));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const positive = await new Promise((resolveP, rejectP) => {
    const s = connect(port, "127.0.0.1"); let data = "";
    s.on("data", (c) => { data += c; }); s.on("end", () => resolveP(data)); s.on("error", rejectP);
  });
  assert.equal(positive, "ok");
  server.close();
  const unreachable = {};
  for (const [name, host, family] of [["ipv4-documentation", "192.0.2.1", 4], ["ipv6-documentation", "2001:db8::1", 6]]) {
    unreachable[name] = await new Promise((resolveP) => {
      const s = connect({ host, port: 9, family, timeout: 3000 });
      s.on("connect", () => { s.destroy(); resolveP("connected"); });
      s.on("timeout", () => { s.destroy(); resolveP("timeout"); });
      s.on("error", (e) => resolveP(e.code ?? String(e)));
    });
    assert(["ENETUNREACH", "EHOSTUNREACH", "ECONNREFUSED", "timeout"].includes(unreachable[name]),
      `${name} probe gave ${unreachable[name]}`);
    assert.notEqual(unreachable[name], "connected", `${name} address was reachable`);
  }
  return { distinctNamespace: myNet, onlyLink: "lo", defaultRoutes: 0, capabilities: "zero effective/ambient/bounding", noNewPrivs: 1, positiveLoopback: "ok", unreachable };
}

/* ------------------------------------------------------------------ sealing */

async function sealTree(baseDir, prefix) {
  const map = new Map();
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && [".html", ".js", ".css"].includes(extname(entry.name))) {
        const key = `${prefix}/${relative(baseDir, path).split(sep).join("/")}`;
        map.set(key, sha256(await readFile(path)));
      }
    }
  }
  await walk(baseDir);
  return map;
}
function compareDigest(kind, path, expected, actual) {
  if (expected !== actual) throw new Error(`${kind} digest mismatch: ${path}`);
  return true;
}
function expectDigestMismatch(kind, path, expected, actual) {
  try { compareDigest(kind, path, expected, actual); } catch (error) { return String(error.message); }
  throw new Error(`${kind} bad-digest control for ${path} was not rejected`);
}

/* ------------------------------------------------------- geometry (page side) */

function readFooterGeometry() {
  const footer = document.querySelector('[data-slot="dialog-footer"]');
  if (!footer) return { missing: "dialog-footer" };
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const buttons = [...footer.children].filter((el) => el.tagName === "BUTTON").map((button) => {
    const box = rect(button); const style = getComputedStyle(button);
    const inner = { left: box.left + parseFloat(style.paddingLeft), right: box.right - parseFloat(style.paddingRight), top: box.top + parseFloat(style.paddingTop), bottom: box.bottom - parseFloat(style.paddingBottom) };
    const content = [];
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const textNode = node; node = walker.nextNode();
      if (!textNode.textContent.trim()) continue;
      const range = document.createRange(); range.selectNodeContents(textNode);
      for (const r of range.getClientRects()) content.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
    }
    for (const svg of button.querySelectorAll("svg")) content.push(rect(svg));
    const union = content.length ? { left: Math.min(...content.map((c) => c.left)), right: Math.max(...content.map((c) => c.right)), top: Math.min(...content.map((c) => c.top)), bottom: Math.max(...content.map((c) => c.bottom)) } : null;
    let clippedBy = null;
    for (let a = button.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (/(hidden|clip)/.test(cs.overflowX + cs.overflowY)) { const ar = rect(a); if (box.left < ar.left - 1 || box.right > ar.right + 1 || box.top < ar.top - 1 || box.bottom > ar.bottom + 1) { clippedBy = a.getAttribute("data-slot") || a.className || a.tagName; break; } }
    }
    const center = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    const hit = document.elementFromPoint(center.x, center.y);
    return {
      label: (button.innerText || button.textContent || "").replace(/\s+/g, " ").trim(),
      disabled: button.disabled, box, inner, content, union, clippedBy,
      focused: document.activeElement === button,
      hit: Boolean(hit && (hit === button || button.contains(hit))),
      wrap: getComputedStyle(footer).flexWrap, shrink: style.flexShrink
    };
  });
  const rows = []; for (const b of buttons) { if (!rows.some((r) => Math.abs(r - b.box.top) <= 2)) rows.push(b.box.top); }
  const dialog = footer.closest('[data-slot="dialog-content"]');
  const body = dialog ? [...dialog.querySelectorAll("div")].find((d) => d.scrollHeight > d.clientHeight && /auto|scroll/.test(getComputedStyle(d).overflowY)) : null;
  const firstBody = dialog?.querySelector(".thin-scroll");
  return {
    viewport: { width: innerWidth, height: innerHeight },
    footer: rect(footer), footerWrap: getComputedStyle(footer).flexWrap,
    buttons, rowCount: rows.length, rows,
    body: firstBody ? { scrollHeight: firstBody.scrollHeight, clientHeight: firstBody.clientHeight, scrollTop: firstBody.scrollTop } : (body ? { scrollHeight: body.scrollHeight, clientHeight: body.clientHeight, scrollTop: body.scrollTop } : null),
    activeLabel: document.activeElement ? (document.activeElement.textContent || "").replace(/\s+/g, " ").trim() : null
  };
}

function assertGeometry(geo, expectedRows) {
  const problems = [];
  if (!geo || geo.missing) problems.push(`footer missing: ${geo?.missing ?? "no geometry"}`);
  else {
    if (geo.buttons.length !== 3) problems.push(`expected 3 footer buttons, got ${geo.buttons.length}`);
    for (const b of geo.buttons) {
      if (!b.label) problems.push("a footer button has an empty label");
      if (!b.union) problems.push(`"${b.label}" has no painted content`);
      else if (b.union.left < b.inner.left - 1 || b.union.right > b.inner.right + 1 || b.union.top < b.inner.top - 1 || b.union.bottom > b.inner.bottom + 1)
        problems.push(`"${b.label}" content ${JSON.stringify(b.union)} escapes inner bounds ${JSON.stringify(b.inner)}`);
      if (b.box.left < geo.footer.left - 1 || b.box.right > geo.footer.right + 1 || b.box.top < geo.footer.top - 1 || b.box.bottom > geo.footer.bottom + 1)
        problems.push(`"${b.label}" lies outside the footer`);
      if (b.box.left < -1 || b.box.top < -1 || b.box.right > geo.viewport.width + 1 || b.box.bottom > geo.viewport.height + 1)
        problems.push(`"${b.label}" lies outside the viewport`);
      if (b.clippedBy) problems.push(`"${b.label}" is clipped by ${b.clippedBy}`);
    }
    for (let i = 0; i < geo.buttons.length; i++) for (let j = i + 1; j < geo.buttons.length; j++) {
      const a = geo.buttons[i].box, b = geo.buttons[j].box;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
        problems.push(`"${geo.buttons[i].label}" overlaps "${geo.buttons[j].label}"`);
    }
    if (expectedRows !== undefined && geo.rowCount !== expectedRows)
      problems.push(`expected ${expectedRows} footer row(s), got ${geo.rowCount}`);
  }
  if (problems.length) throw new Error(`footer geometry failed: ${problems.join("; ")}`);
  return geo;
}

/* ------------------------------------------------------------ CDP provenance */

async function attachProof(page, { sealed, resolveKey, expectedUrl, sealedHtmlPath, driverInlineHashes = new Set() }) {
  const cdp = await page.context().newCDPSession(page);
  const contexts = new Map(); const documents = []; const sheets = [];
  cdp.on("Runtime.executionContextCreated", ({ context }) => contexts.set(context.id, { context, scripts: [] }));
  cdp.on("Runtime.executionContextDestroyed", ({ executionContextId }) => contexts.delete(executionContextId));
  cdp.on("Runtime.executionContextsCleared", () => contexts.clear());
  cdp.on("Debugger.scriptParsed", (event) => contexts.get(event.executionContextId)?.scripts.push(event));
  cdp.on("Network.responseReceived", (event) => { if (event.type === "Document") documents.push(event); });
  cdp.on("CSS.styleSheetAdded", ({ header }) => sheets.push(header));
  cdp.on("CSS.styleSheetRemoved", ({ styleSheetId }) => { const i = sheets.findIndex((h) => h.styleSheetId === styleSheetId); if (i >= 0) sheets.splice(i, 1); });
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Debugger.enable");
  await cdp.send("Network.enable"); await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("DOM.enable"); await cdp.send("CSS.enable");
  let inspection = null; let frameId = null; let loaderId = null; let appContext = null;
  async function ensureInspection() {
    if (inspection) return inspection;
    const { frameTree } = await cdp.send("Page.getResourceTree");
    frameId = frameTree.frame.id; loaderId = frameTree.frame.loaderId;
    const current = [...contexts.values()].filter(({ context }) => context.auxData?.isDefault === true && context.auxData.frameId === frameId);
    assert.equal(current.length, 1, "expected one default app context");
    appContext = current[0];
    const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId, worldName: "obs-illustration-inspection" });
    inspection = contexts.get(executionContextId);
    assert(inspection?.context.uniqueId && inspection.context.auxData?.isDefault === false, "isolated world was not created");
    return inspection;
  }
  async function inspect(fn, arg) {
    await ensureInspection();
    const response = await cdp.send("Runtime.evaluate", {
      contextId: inspection.context.id, expression: `(${fn.toString()})(${JSON.stringify(arg) ?? "undefined"})`,
      returnByValue: true, awaitPromise: true
    });
    assert(!response.exceptionDetails, `renderer inspection failed: ${JSON.stringify(response.exceptionDetails?.exception?.description ?? "")}`);
    return response.result.value;
  }
  async function verify(label) {
    await ensureInspection();
    const { frameTree } = await cdp.send("Page.getResourceTree");
    assert.equal(frameTree.frame.id, frameId, `${label}: frame changed`);
    assert.equal(frameTree.frame.loaderId, loaderId, `${label}: loader changed`);
    assert.equal(frameTree.frame.url, expectedUrl, `${label}: document URL changed`);
    assert.equal([...contexts.values()].find(({ context }) => context.auxData?.isDefault && context.auxData.frameId === frameId), appContext, `${label}: app context changed`);
    const responses = documents.filter((e) => e.frameId === frameId && e.loaderId === loaderId);
    assert.equal(responses.length, 1, `${label}: expected one Document response for frame/loader, got ${responses.length}`);
    assert.equal(responses[0].response.url, expectedUrl);
    assert.equal(responses[0].response.status, 200, `${label}: document status ${responses[0].response.status}`);
    const { body, base64Encoded } = await cdp.send("Network.getResponseBody", { requestId: responses[0].requestId });
    const docHash = sha256(Buffer.from(body, base64Encoded ? "base64" : "utf8"));
    const docKey = resolveKey(expectedUrl);
    compareDigest("document", docKey, sealed.get(docKey), docHash);
    // Scripts parsed in the default app context.
    const dom = await inspect(() => ({ scripts: [...document.scripts].map((s) => s.src), styles: [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.href) }));
    const expectedScripts = new Set(dom.scripts.filter(Boolean));
    for (const resource of frameTree.resources ?? []) if (resource.type === "Script") expectedScripts.add(resource.url);
    const parsed = [...appContext.scripts]; const scriptResults = [];
    for (const script of parsed) {
      if (!script.url) { const { scriptSource } = await cdp.send("Debugger.getScriptSource", { scriptId: script.scriptId }); if (!scriptSource.trim()) continue; const inlineHash = sha256(scriptSource); const isDriverBundle = scriptSource.length > 100_000 && scriptSource.includes("module.exports.InjectedScript") && scriptSource.includes("__playwright"); if (isDriverBundle || driverInlineHashes.has(inlineHash)) { scriptResults.push({ path: "(playwright-driver)", sha256: inlineHash, driver: true }); continue; } throw new Error(`${label}: unexpected inline script in app context (${scriptSource.length} chars)`); }
      let key; try { key = resolveKey(script.url); } catch { throw new Error(`${label}: unresolvable parsed script URL ${JSON.stringify(script.url)}`); }
      assert(sealed.has(key), `${label}: parsed script is absent from seal: ${key}`);
      const { scriptSource } = await cdp.send("Debugger.getScriptSource", { scriptId: script.scriptId });
      const hash = sha256(scriptSource);
      compareDigest("script", key, sealed.get(key), hash);
      scriptResults.push({ path: key, sha256: hash }); expectedScripts.delete(script.url);
    }
    assert.equal(expectedScripts.size, 0, `${label}: a document/resource script did not parse in the app context: ${[...expectedScripts].join(",")}`);
    // Stylesheets.
    const htmlText = await readFile(sealedHtmlPath, "utf8");
    const declaredInHtml = new Set([...htmlText.matchAll(/href="([^"]+\.css)"/g)].map((m) => resolveKey(new URL(m[1], expectedUrl).href)));
    const declaredLive = new Set(dom.styles.map((href) => resolveKey(href)));
    assert.deepEqual([...declaredLive].sort(), [...declaredInHtml].sort(), `${label}: live stylesheet declarations differ from sealed HTML`);
    const cssResults = [];
    const sheetsByKey = new Map();
    for (const header of sheets) {
      const sheetUrl = header.sourceURL || header.url;
      if (header.frameId && header.frameId !== frameId) continue;
      if (!sheetUrl) continue;
      let key; try { key = resolveKey(sheetUrl); } catch { continue; }
      if (!key.endsWith(".css")) continue;
      if (!sheetsByKey.has(key)) sheetsByKey.set(key, []);
      sheetsByKey.get(key).push(header.styleSheetId);
    }
    for (const [key, ids] of sheetsByKey) {
      let hash = null; let lastError = null;
      for (const styleSheetId of [...ids].reverse()) {
        try { const { text } = await cdp.send("CSS.getStyleSheetText", { styleSheetId }); hash = sha256(text); break; } catch (error) { lastError = error; }
      }
      assert(hash, `${label}: no live stylesheet text for ${key}: ${lastError?.message ?? "unknown"}`);
      assert(sealed.has(key), `${label}: stylesheet is absent from seal: ${key}`);
      compareDigest("stylesheet", key, sealed.get(key), hash);
      cssResults.push({ path: key, sha256: hash });
    }
    for (const key of declaredInHtml) assert(cssResults.some((r) => r.path === key), `${label}: declared stylesheet did not load: ${key}`);
    return { frameId, loaderId, contextUniqueId: appContext.context.uniqueId, document: { path: docKey, sha256: docHash }, scripts: scriptResults, stylesheets: cssResults };
  }
  function badDigestControls(verified) {
    const flip = (h) => (h[0] === "0" ? "1" : "0") + h.slice(1);
    return {
      document: expectDigestMismatch("document", verified.document.path, flip(verified.document.sha256), verified.document.sha256),
      script: expectDigestMismatch("script", verified.scripts[0].path, flip(verified.scripts[0].sha256), verified.scripts[0].sha256),
      stylesheet: expectDigestMismatch("stylesheet", verified.stylesheets[0].path, flip(verified.stylesheets[0].sha256), verified.stylesheets[0].sha256)
    };
  }
  return { cdp, inspect, verify, badDigestControls };
}

/* ------------------------------------------------------------ shared helpers */

function footerLocator(page) { return page.locator('[data-slot="dialog-footer"]'); }
function footerClose(page) { return footerLocator(page).getByRole("button", { name: "Close", exact: true }); }

async function tabToFooterClose(page, inspect, bound = TAB_BOUND) {
  let tabs = 0;
  while (tabs <= bound) {
    const active = inspect
      ? await inspect(() => { const f = document.querySelector('[data-slot="dialog-footer"]'); if (!f) return false; const b = [...f.querySelectorAll("button")].find((x) => (x.textContent || "").replace(/\s+/g, " ").trim() === "Close"); return document.activeElement === b; })
      : await footerClose(page).evaluate((el) => el === document.activeElement).catch(() => false);
    if (active) return tabs;
    if (tabs === bound) break;
    await page.keyboard.press("Tab"); tabs += 1;
  }
  throw new Error(`footer Close was not reached within ${bound} Tabs`);
}

async function openChapterInWorkspace(page) {
  await page.locator('[data-testid="chapter-item"]').first().waitFor({ timeout: 10_000 }).catch(() => {});
  for (let attempt = 0; attempt < 3; attempt++) {
    const items = page.locator('[data-testid="chapter-item"]');
    for (let i = 0, count = await items.count(); i < count; i++) {
      if (await items.nth(i).isVisible()) {
        await items.nth(i).click();
        const closer = page.locator('[aria-label="Close chapters"]');
        if ((await closer.count()) > 0) await page.mouse.click((page.viewportSize()?.width ?? 390) - 30, 300).catch(() => {});
        return;
      }
    }
    const toggle = page.locator('[data-testid="mobile-chapters"]');
    if ((await toggle.count()) === 0 || !(await toggle.first().isVisible())) break;
    await toggle.first().click(); await page.waitForTimeout(400);
  }
  // The first chapter is selected by default when a book opens; manuscript proves selection.
  await page.waitForSelector('[data-testid="manuscript-text"]', { timeout: 10_000 });
}

async function openIllustrationCompact(page) {
  await page.click('[data-testid="mobile-more"]');
  await page.click('[data-testid="more-illustration"]');
  await page.waitForSelector('[data-slot="dialog-footer"]', { timeout: 10_000 });
}
async function openIllustrationWide(page) {
  await page.click('[data-testid="open-illustration"]');
  await page.waitForSelector('[data-slot="dialog-footer"]', { timeout: 10_000 });
}
async function waitDialogGone(page) {
  await page.locator('[data-slot="dialog-footer"]').waitFor({ state: "detached", timeout: 10_000 });
}
async function studioCall(page, path, ...args) {
  const result = await page.evaluate(async ({ path: p, args: a }) => {
    const parts = p.split("."); const name = parts.pop(); let target = window.studio;
    for (const part of parts) target = target[part];
    return target[name](...a);
  }, { path, args });
  if (!result?.ok) throw new Error(`${path} failed: ${result?.error?.message ?? "no answer"}`);
  return result.data;
}
function serveDist(dist, assets) {
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2" };
  const server = createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const bytes = assets.get(rel);
    if (!["GET", "HEAD"].includes(req.method) || bytes === undefined) { res.writeHead(404).end("Not found"); return; }
    res.writeHead(200, { "content-type": types[extname(rel)] ?? "application/octet-stream" });
    res.end(req.method === "HEAD" ? undefined : bytes);
  });
  return new Promise((resolveP) => server.listen(0, "127.0.0.1", () => resolveP(server)));
}
async function loadDistAssets(dist) {
  const assets = new Map();
  async function walk(dir) { for (const e of await readdir(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p); else assets.set(relative(dist, p).split(sep).join("/"), await readFile(p)); } }
  await walk(dist); return assets;
}

/* -------------------------------------------------------------- browser case */

let DRIVER_INLINE_HASHES = new Set();
async function computeDriverInlineHashes(browser) {
  const context = await browser.newContext(); const page = await context.newPage();
  const cdp = await context.newCDPSession(page); const parsed = [];
  cdp.on("Debugger.scriptParsed", (e) => parsed.push(e));
  await cdp.send("Debugger.enable");
  await page.goto("about:blank"); await page.evaluate(() => 1);
  await page.waitForFunction(() => true).catch(() => {});
  await page.locator("body").evaluate(() => 1).catch(() => {});
  await page.keyboard.press("Tab").catch(() => {});
  await page.waitForTimeout(250);
  const hashes = new Set();
  for (const script of parsed) {
    if (script.url) continue;
    const { scriptSource } = await cdp.send("Debugger.getScriptSource", { scriptId: script.scriptId });
    if (scriptSource.trim()) hashes.add(sha256(scriptSource));
  }
  await context.close();
  return hashes;
}


let SEALED = null; // { web: Map, desktop: Map, combined: Map, webHtml, desktopHtml }
async function prepareSeals() {
  if (SEALED) return SEALED;
  const webDist = join(root, "apps/web/dist"); const desktopOut = join(root, "apps/desktop/out");
  assert(existsSync(join(webDist, "index.html")), "no web build; run bun run verify first");
  assert(existsSync(join(desktopOut, "renderer/index.html")), "no desktop build; run bun run verify first");
  const web = await sealTree(webDist, "web"); const desktop = await sealTree(desktopOut, "desktop");
  SEALED = { web, desktop, combined: new Map([...web, ...desktop]), webDist, desktopOut, webHtml: join(webDist, "index.html"), desktopHtml: join(desktopOut, "renderer/index.html") };
  return SEALED;
}
const webKey = (url) => { const u = new URL(url); assert(!u.search && !u.hash, "noncanonical web asset URL"); const p = u.pathname === "/" ? "index.html" : decodeURIComponent(u.pathname.replace(/^\//, "")); return `web/${p}`; };
const desktopKey = (url) => { const p = fileURLToPath(new URL(url)); const rel = relative(join(root, "apps/desktop/out"), p).split(sep).join("/"); assert(!rel.startsWith(".."), "desktop asset outside sealed out tree"); return `desktop/${rel}`; };

async function setupBrowserWorkspace(browser, { viewport, colorScheme = "light", reducedMotion = "no-preference", url, withProof = false }) {
  const context = await browser.newContext({ viewport, colorScheme, reducedMotion });
  const page = await context.newPage();
  let proof = null;
  if (withProof) proof = await attachProof(page, { sealed: SEALED.combined, resolveKey: webKey, expectedUrl: url, sealedHtmlPath: SEALED.webHtml, driverInlineHashes: DRIVER_INLINE_HASHES });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="web-welcome"]');
  await page.click('[data-testid="use-browser-storage"]');
  await page.waitForSelector('[data-testid="library-view"]');
  const book = await studioCall(page, "books.create", { title: "Illustration footer check" });
  const chapter = await studioCall(page, "chapters.create", book.id, { title: "One", content: "Synthetic prose for the footer check.\n" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="library-view"]');
  await page.click('[data-testid="book-card"]');
  await page.waitForSelector('[data-testid="workspace-view"]');
  await openChapterInWorkspace(page);
  return { context, page, proof, ids: { bookId: book.id, chapterId: chapter.id } };
}

async function runBrowserCase({ insideBoundary }) {
  await prepareSeals();
  const assets = await loadDistAssets(SEALED.webDist);
  const server = await serveDist(SEALED.webDist, assets);
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  DRIVER_INLINE_HASHES = await computeDriverInlineHashes(browser);
  const out = { insideBoundary, url: "loopback", cases: {}, driverInlineScriptHashes: [...DRIVER_INLINE_HASHES] };
  try {
    // Compact light: keyboard then pointer, each scoped to the footer.
    {
      const { context, page, proof } = await setupBrowserWorkspace(browser, { viewport: { width: 393, height: 852 }, url, withProof: true });
      await openIllustrationCompact(page);
      await page.getByText("Connect Meta to generate images").waitFor({ timeout: 10_000 });
      const attachBtn = footerLocator(page).getByRole("button", { name: "Use for this chapter" });
      const generateBtn = footerLocator(page).getByTestId("generate-illustration");
      assert.equal(await attachBtn.isDisabled(), true, "browser compact: Attach should be disabled with no image");
      assert.equal(await generateBtn.isDisabled(), true, "browser compact: Generate should be disabled with no connection");
      assert.equal(await footerClose(page).isEnabled(), true, "browser compact: footer Close should be enabled");
      const verified = await proof.verify("browser compact");
      evidence.provenance = { ...(evidence.provenance ?? {}), browser: verified };
      evidence.digestControls = proof.badDigestControls(verified);
      let geo = assertGeometry(await proof.inspect(readFooterGeometry));
      assert(geo.rowCount >= 2, `browser compact: expected at least 2 footer rows, got ${geo.rowCount}`);
      assert.deepEqual(geo.buttons.map((b) => b.label), ["Close", "Use for this chapter", "Generate · $0.01"]);
      const tabs = await tabToFooterClose(page, proof.inspect, TAB_BOUND);
      geo = await proof.inspect(readFooterGeometry);
      const closeGeo = geo.buttons.find((b) => b.label === "Close");
      assert(closeGeo.focused && closeGeo.hit, "browser compact: footer Close is not focused/hit before Enter");
      await page.keyboard.press("Enter"); await waitDialogGone(page);
      const postCloseFocus = await proof.inspect(() => ({ tag: document.activeElement?.tagName ?? null, testid: document.activeElement?.getAttribute?.("data-testid") ?? null, text: (document.activeElement?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60) }));
      await proof.verify("browser compact after keyboard close");
      // Pointer trial.
      await openIllustrationCompact(page);
      geo = assertGeometry(await proof.inspect(readFooterGeometry)); assert(geo.rowCount >= 2);
      const hitBefore = geo.buttons.find((b) => b.label === "Close").hit;
      await footerClose(page).click(); await waitDialogGone(page);
      out.cases.compact = { viewport: geo.viewport, rowCount: geo.rowCount, rows: geo.rows, buttons: geo.buttons.map((b) => ({ label: b.label, box: b.box })), keyboard: { tabs, tabBound: TAB_BOUND, focused: closeGeo.focused, hit: closeGeo.hit }, pointer: { hit: hitBefore }, postCloseFocusDiagnostic: postCloseFocus };
      await context.close();
    }
    // Compact dark + reduced motion, fresh context.
    {
      const { context, page } = await setupBrowserWorkspace(browser, { viewport: { width: 393, height: 852 }, colorScheme: "dark", reducedMotion: "reduce", url });
      await openIllustrationCompact(page);
      await page.getByText("Connect Meta to generate images").waitFor({ timeout: 10_000 });
      const media = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dark: matchMedia("(prefers-color-scheme: dark)").matches, reduced: matchMedia("(prefers-reduced-motion: reduce)").matches }));
      assert.deepEqual([media.width, media.height, media.dark, media.reduced], [393, 852, true, true], `dark/reduced media mismatch: ${JSON.stringify(media)}`);
      const geo = assertGeometry(await page.evaluate(readFooterGeometry));
      assert(geo.rowCount >= 2, "dark/reduced: expected at least 2 rows");
      await footerClose(page).click(); await waitDialogGone(page);
      out.cases.darkReducedMotion = { viewport: geo.viewport, media, rowCount: geo.rowCount, buttons: geo.buttons.map((b) => b.label) };
      await context.close();
    }
    // Wide control: one row, focus returns to the direct opener.
    {
      const { context, page } = await setupBrowserWorkspace(browser, { viewport: { width: 1440, height: 900 }, url });
      await openIllustrationWide(page);
      const geo = assertGeometry(await page.evaluate(readFooterGeometry), 1);
      await footerClose(page).click(); await waitDialogGone(page);
      await page.waitForFunction(() => document.activeElement?.getAttribute?.("data-testid") === "open-illustration", null, { timeout: 5000 });
      out.cases.wide = { viewport: geo.viewport, rowCount: geo.rowCount, buttons: geo.buttons.map((b) => ({ label: b.label, box: b.box })), focusReturn: "open-illustration" };
      await context.close();
    }
    // Negative control: original nowrap/shrink restored in an isolated compact page.
    {
      const { context, page } = await setupBrowserWorkspace(browser, { viewport: { width: 393, height: 852 }, url });
      await openIllustrationCompact(page);
      await page.evaluate(() => { const s = document.createElement("style"); s.id = "obs-negative-control"; s.textContent = '[data-slot="dialog-footer"]{flex-wrap:nowrap !important} [data-slot="dialog-footer"]>button{flex-shrink:1 !important}'; document.head.append(s); });
      const geo = await page.evaluate(readFooterGeometry);
      let detected = null;
      try { assertGeometry(geo); } catch (error) { detected = String(error.message); }
      assert(detected, "negative control was not detected as clipped geometry");
      evidence.negativeControl = { detected, rowCount: geo.rowCount, buttons: geo.buttons.map((b) => ({ label: b.label, box: b.box, union: b.union })) };
      await context.close();
    }
  } finally { await browser.close(); server.close(); }
  evidence.browser = out;
  return out;
}

/* -------------------------------------------------------------- desktop case */

async function startResponder() {
  const requests = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const authorized = req.headers.authorization === `Bearer ${DUMMY_KEY}`;
    requests.push({ method: req.method ?? "", path, authorized, authorizationPresent: Boolean(req.headers.authorization) });
    if (req.method === "GET" && path === "/v1/models") {
      if (!authorized) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "unauthorized" } })); return; }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model", created: 1767225600, owned_by: "meta" }] }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "unknown route" } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, baseUrl: `${origin}/v1`, requests, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }) };
}

async function snapshotBookFiles(libraryRootPath, bookId) {
  const base = join(libraryRootPath, "books", bookId); const map = {};
  async function walk(dir) { for (const e of await readdir(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p); else if (e.name.endsWith(".md") || e.name === "images.json" || /\.(png|webp|jpg)$/.test(e.name)) map[relative(base, p).split(sep).join("/")] = sha256(await readFile(p)); } }
  await walk(base); return map;
}

async function runDesktopCase({ scratch }) {
  await prepareSeals();
  const profile = join(scratch, "tmp", "desktop-profile"); const library = join(scratch, "tmp", "library");
  assert(profile.startsWith(scratch) && library.startsWith(scratch), "desktop fixture is not in owned scratch");
  await mkdir(profile, { recursive: true, mode: 0o700 }); await mkdir(library, { recursive: true, mode: 0o700 });
  await writeFile(join(profile, "studio.json"), `${JSON.stringify({ libraryRoot: library }, null, 2)}\n`, { mode: 0o600 });
  const responder = await startResponder();
  const appDir = join(root, "apps/desktop");
  const electronPath = createRequire(join(appDir, "package.json"))("electron");
  const env = headlessDesktopEnvironment(process.env, profile, "memory");
  env.STUDIO_WINDOW_SIZE = "390x816";
  let app = null; const out = {};
  try {
    app = await _electron.launch({ executablePath: electronPath, args: [...mockKeychainArgs(), appDir], cwd: appDir, env, timeout: 30_000 });
    const pid = app.process().pid;
    const childNet = execFileSync("readlink", [`/proc/${pid}/ns/net`], { encoding: "utf8" }).trim();
    const myNet = execFileSync("readlink", ["/proc/self/ns/net"], { encoding: "utf8" }).trim();
    assert.equal(childNet, myNet, "Electron process does not share the checked namespace");
    const procStatus = await readFile(`/proc/${pid}/status`, "utf8");
    assert.match(procStatus, /^NoNewPrivs:\s+1$/m, "Electron process does not have NoNewPrivs");
    const page = await app.firstWindow();
    const proof = await attachProof(page, { sealed: SEALED.combined, resolveKey: desktopKey, expectedUrl: pathToFileURL(SEALED.desktopHtml).href, sealedHtmlPath: SEALED.desktopHtml, driverInlineHashes: DRIVER_INLINE_HASHES });
    await page.reload({ waitUntil: "domcontentloaded" });
    const identity = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]; win.setContentSize(390, 816);
      return { path: electronApp.getAppPath(), profile: electronApp.getPath("userData"), visible: win.isVisible() };
    });
    assert.equal(identity.path, appDir); assert.equal(identity.profile, profile);
    await page.waitForSelector('[data-testid="library-view"]', { timeout: 15_000 });
    // Synthetic book with two named chapters, created through the app's own bridge.
    const book = await studioCall(page, "books.create", { title: "Illustration footer desktop" });
    const first = await studioCall(page, "chapters.create", book.id, { title: "First light", content: "First synthetic chapter.\n" });
    const second = await studioCall(page, "chapters.create", book.id, { title: "Second light", content: "Second synthetic chapter.\n" });
    // Seed enough saved illustrations for the dialog body to scroll.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
    const bookDir = join(library, "books", book.id); await mkdir(join(bookDir, "images"), { recursive: true });
    const records = [];
    for (let i = 0; i < 12; i++) {
      const id = `img_ifc${String(i + 1).padStart(6, "0")}`; const fileName = `${id}.png`;
      await writeFile(join(bookDir, "images", fileName), png);
      records.push({ id, kind: "chapter", chapterId: null, characterId: null, fileName, mimeType: "image/png", width: 1, height: 1, bytes: png.length, sha256: sha256(png), prompt: `Synthetic saved illustration ${i + 1} for the footer check`, provider: "meta", model: MODEL, size: "1024x1024", source: "generated", createdAt: `2026-11-03T12:00:${String(i).padStart(2, "0")}.000Z`, cutoutOf: null, costUsd: null, revisedPrompt: null, confidence: null });
    }
    await writeFile(join(bookDir, "images.json"), `${JSON.stringify({ schemaVersion: 1, images: records }, null, 2)}\n`);
    const seededIds = records.map((r) => r.id);
    const beforeFiles = await snapshotBookFiles(library, book.id);
    // Dummy Meta connection through the preload API; baseUrl is <loopback-origin>/v1 (wave82 r4 nit).
    const status = await studioCall(page, "connections.status");
    assert.equal(status.backend, "In-memory test vault", `expected in-memory vault, got ${status.backend}`);
    const requestsBeforeAdd = responder.requests.length;
    const connection = await studioCall(page, "connections.addKey", { provider: "meta", secret: DUMMY_KEY, label: "Meta (synthetic footer)", baseUrl: responder.baseUrl });
    assert.equal(connection.provider, "meta");
    const addRequests = responder.requests.slice(requestsBeforeAdd);
    assert(addRequests.some((r) => r.method === "GET" && r.path === "/v1/models" && r.authorized), "addKey did not make an authenticated GET /v1/models");
    // IPC forwarding witnesses, installed after handlers register and before opening Illustration.
    await app.evaluate(({ ipcMain }, channels) => {
      const counts = {};
      for (const channel of channels) {
        const original = ipcMain._invokeHandlers.get(channel);
        if (typeof original !== "function") throw new Error(`missing IPC handler ${channel}`);
        counts[channel] = { entries: 0, senders: [] };
        ipcMain._invokeHandlers.set(channel, (event, ...args) => { counts[channel].entries += 1; counts[channel].senders.push(event.sender.id); return original(event, ...args); });
      }
      globalThis.__ifcCounts = counts;
    }, ["images:list", "images:generate", "images:attach"]);
    const countsBeforeList = await app.evaluate(() => JSON.parse(JSON.stringify(globalThis.__ifcCounts)));
    const listed = await studioCall(page, "images.list", book.id);
    const listedIds = listed.manifest.images.map((i) => i.id);
    for (const id of seededIds) assert(listedIds.includes(id), `images.list is missing seeded ${id}`);
    const countsAfterList = await app.evaluate(() => JSON.parse(JSON.stringify(globalThis.__ifcCounts)));
    assert.equal(countsAfterList["images:list"].entries - countsBeforeList["images:list"].entries, 1, "page images.list did not add exactly one list entry");
    // Controlled reload of the disposable window: every main-world fixture call above is in the
    // retired document, and the proof below sees only the reloaded app document.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="library-view"]', { timeout: 15_000 });
    // Seeding images on disk is an external change; the library may report it before opening.
    const driftDone = page.getByTestId("drift-done");
    if (await driftDone.waitFor({ timeout: 3000 }).then(() => true).catch(() => false)) {
      await driftDone.click();
      await driftDone.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 816));
    await page.waitForTimeout(300);
    await page.click('[data-testid="book-card"]');
    await page.waitForSelector('[data-testid="workspace-view"]');
    await openChapterInWorkspace(page);
    out.viewport = await proof.inspect(() => ({ width: innerWidth, height: innerHeight }));
    assert.deepEqual([out.viewport.width, out.viewport.height], [390, 816], `desktop compact viewport mismatch: ${JSON.stringify(out.viewport)}`);
    // Open Illustration through the workspace and set a synthetic prompt; never activate Generate/Attach.
    await openIllustrationCompact(page);
    await page.getByTestId("illustration-prompt").fill("A synthetic lighthouse for the footer check");
    const generate = footerLocator(page).getByTestId("generate-illustration");
    await generate.waitFor();
    const generateText = (await generate.innerText()).replace(/\s+/g, " ").trim();
    assert.equal(generateText, "Generate · $0.01");
    assert.equal(await generate.isEnabled(), true, "desktop: Generate should enable after the dummy connection");
    const requestsBeforeGenerateCheck = responder.requests.length;
    const verified = await proof.verify("desktop compact");
    evidence.provenance = { ...(evidence.provenance ?? {}), desktop: verified };
    let geo = assertGeometry(await proof.inspect(readFooterGeometry));
    assert(geo.body && geo.body.scrollHeight > geo.body.clientHeight, `desktop: dialog body does not scroll (${JSON.stringify(geo.body)})`);
    assert(geo.rowCount >= 2, `desktop: expected at least 2 footer rows, got ${geo.rowCount}`);
    const tabs = await tabToFooterClose(page, proof.inspect, TAB_BOUND);
    geo = await proof.inspect(readFooterGeometry);
    const closeGeo = geo.buttons.find((b) => b.label === "Close");
    assert(closeGeo.focused && closeGeo.hit, "desktop: footer Close is not focused/hit before Enter");
    assert(geo.body && geo.body.scrollTop > 0, `desktop: panel body scrollTop is not positive before Enter (${JSON.stringify(geo.body)})`);
    out.geometry = { viewport: geo.viewport, rowCount: geo.rowCount, rows: geo.rows, buttons: geo.buttons.map((b) => ({ label: b.label, box: b.box })), body: geo.body, keyboard: { tabs, tabBound: TAB_BOUND, focused: closeGeo.focused, hit: closeGeo.hit } };
    await page.keyboard.press("Enter"); await waitDialogGone(page);
    await proof.verify("desktop compact after keyboard close");
    const countsFinal = await app.evaluate(() => JSON.parse(JSON.stringify(globalThis.__ifcCounts)));
    out.ipc = { beforeList: countsBeforeList, afterPageList: countsAfterList, final: countsFinal };
    assert.equal(countsFinal["images:generate"].entries, 0, "images:generate handler was entered");
    assert.equal(countsFinal["images:attach"].entries, 0, "images:attach handler was entered");
    out.responder = { requests: responder.requests, beforeAdd: requestsBeforeAdd, beforeGenerateEnableCheck: requestsBeforeGenerateCheck };
    assert(responder.requests.filter((r) => r.method === "POST").length === 0, "responder received a POST");
    assert(responder.requests.every((r) => r.method === "GET" && r.path === "/v1/models"), `unexpected responder requests: ${JSON.stringify(responder.requests)}`);
    assert(responder.requests.some((r) => r.authorized), "no authenticated responder request was recorded");
    out.namespace = { electronPid: pid, sharedWithDriver: true };
    await app.close(); app = null;
    const afterFiles = await snapshotBookFiles(library, book.id);
    assert.deepEqual(afterFiles, beforeFiles, "chapter, image manifest or image bytes changed");
    out.filesUnchanged = true; out.chapters = [first.title, second.title]; out.seededImageIds = seededIds;
  } finally {
    if (app) await app.close().catch(() => {});
    await responder.close();
  }
  evidence.desktop = out;
  return out;
}

/* -------------------------------------------------------------------- inside */

async function runInside() {
  const argv = process.argv.slice(2);
  const argValue = (name) => argv[argv.indexOf(name) + 1];
  const hostNet = argValue("--host-net"); const scratch = argValue("--scratch");
  assert(scratch?.startsWith("/tmp/obs-ifc-"), "inside run needs owned short scratch");
  evidence.boundary = await checkBoundary(hostNet);
  // Provenance: explicit origin, clean committed candidate, only the named
  // files changed since the candidate forked from origin/main. The base is
  // that fork point (merge-base), resolved here and recorded, so commits
  // integrated from main are never counted as candidate changes.
  assert.equal(git("remote", "get-url", "origin"), ORIGIN, "unexpected git origin");
  const candidate = git("rev-parse", "HEAD"); const tree = git("rev-parse", "HEAD^{tree}");
  assert.equal(git("status", "--porcelain"), "", "candidate worktree is not clean");
  const originMain = git("rev-parse", "origin/main");
  const base = git("merge-base", "origin/main", candidate);
  const changed = git("diff", "--name-only", `${base}..${candidate}`).split("\n").filter(Boolean).sort();
  assert.deepEqual(changed, [...ALLOWED_FILES].sort(), `candidate files differ from the named set: ${changed.join(", ")}`);
  evidence.base = base; evidence.candidate = candidate; evidence.tree = tree;
  evidence.provenance = { origin: ORIGIN, originMain, base, baseSource: "merge-base(origin/main, candidate)", candidate, tree, changedFiles: changed, frozenDependencies: "bun.lock unchanged (not in candidate diff)" };
  const sealedBefore = await prepareSeals();
  const sealSnapshot = JSON.stringify([...sealedBefore.combined.entries()].sort());
  await runBrowserCase({ insideBoundary: true });
  await runDesktopCase({ scratch });
  const sealedAfter = await prepareSealsFresh();
  assert.equal(JSON.stringify([...sealedAfter.entries()].sort()), sealSnapshot, "built assets changed on disk during the run");
  evidence.provenance.sealedAssets = { web: sealedBefore.web.size, desktop: sealedBefore.desktop.size, afterDigestMatch: true };
  const evidencePath = join(scratch, "tmp", "evidence.json");
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify(evidence, null, 2));
}
async function prepareSealsFresh() {
  const web = await sealTree(join(root, "apps/web/dist"), "web");
  const desktop = await sealTree(join(root, "apps/desktop/out"), "desktop");
  return new Map([...web, ...desktop]);
}

/* --------------------------------------------------------------------- entry */

const argv = process.argv.slice(2);
if (argv.includes("--inside")) {
  runInside().then(() => process.exit(0)).catch(async (error) => {
    console.error(`[illustration-footer] FAIL ${error?.stack ?? error}`);
    try {
      const scratch = argv[argv.indexOf("--scratch") + 1];
      if (scratch) { evidence.failure = String(error?.message ?? error); await writeFile(join(scratch, "tmp", "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`).catch(() => {}); }
    } catch {}
    console.log(JSON.stringify(evidence, null, 2));
    process.exit(1);
  });
} else {
  launcher().catch((error) => { console.error(`[illustration-footer] launcher failed: ${error?.stack ?? error}`); process.exit(1); });
}
