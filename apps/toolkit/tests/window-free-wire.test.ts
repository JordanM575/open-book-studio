import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { AgentTurnResult } from "@ai-book-studio/core/agent";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const MAX_OUTPUT = 16 * 1024;
const BOOK = "book_wire0001";
const PROMPT = "Synthetic prompt: café.\nKeep the second line.";
const TOKEN = "window-free-fixture-only";

/** Run exactly the existing CLI entry point, without a desktop window, inherited
 * provider environment, shell, or real locator. All subprocess output is bounded. */
function externalCli(directory: string, args: string[], input = "") {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--no-env-file", "--no-install", cli, ...args], {
      cwd: directory,
      env: { HOME: directory, USERPROFILE: directory, TMPDIR: directory, TEMP: directory, TMP: directory,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(directory, "transpiler-cache") },
      stdio: "pipe",
      windowsHide: true
    });
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let outBytes = 0, errBytes = 0, failed = false;
    const fail = () => {
      failed = true;
      // Only the exact test-owned child, never a machine or process-name operation.
      child.kill("SIGKILL");
    };
    child.stdout.on("data", (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > MAX_OUTPUT) fail();
      else stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errBytes += chunk.length;
      if (errBytes > MAX_OUTPUT) fail();
      else stderr.push(chunk);
    });
    child.on("error", () => { failed = true; });
    child.stdin.on("error", () => { failed = true; });
    const deadline = setTimeout(fail, 5_000);
    child.once("close", (code, signal) => {
      clearTimeout(deadline);
      if (failed || signal !== null) {
        // Do not print unexpected stdout, stderr, process errors, environment or token.
        reject(new Error("Window-free synthetic CLI process did not close cleanly."));
      } else {
        try {
          const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
          resolve({ code, stdout: decoder.decode(Buffer.concat(stdout)), stderr: decoder.decode(Buffer.concat(stderr)) });
        } catch {
          reject(new Error("Window-free synthetic CLI output was not UTF-8."));
        }
      }
    });
    child.stdin.end(input);
  });
}

function rpcLines(stdout: string): unknown[] {
  try {
    if (!stdout.endsWith("\n")) throw new Error("missing newline");
    return stdout.slice(0, -1).split("\n").map(line => JSON.parse(line) as unknown);
  } catch {
    throw new Error("Window-free MCP stdout was not exact newline-delimited JSON.");
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Transport/serialization preflight only: actual external CLI process and MCP
 * stdio, isolated bounded synthetic loopback HTTP. No Studio backend/model call,
 * library/manuscript, provider credential, native/UI authority, or SDK eval.
 */
test("window-free CLI receipt and read-only MCP framing share only the synthetic fixture", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-window-free-wire-"));
  const receipt = {
    turnId: "turn_wire0001", threadId: "thread_wire0001", text: "Synthetic answer.\nNo manuscript changed.",
    changed: 0, costUsd: null, stopped: false, undoAvailable: false,
    persistenceError: "Synthetic local receipt not persisted."
  } satisfies AgentTurnResult;
  const events: string[] = [];
  let unexpected = false;
  let turnAllowed = true;
  try {
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0, maxRequestBodySize: 4096,
      async fetch(request) {
        const url = new URL(request.url);
        const headers = request.headers;
        const refused = () => {
          unexpected = true;
          return new Response(null, { status: 400 });
        };
        if (headers.get("authorization") !== "Bearer " + TOKEN ||
            headers.get("accept") !== "application/json" || url.search || events.length >= 3) return refused();
        if (request.method === "POST" && url.pathname === "/v1/books/" + BOOK + "/turn" && turnAllowed) {
          // Exact single-use latch before body parsing. No forwarder, real provider or storage.
          turnAllowed = false;
          if (headers.get("content-type") !== "application/json" ||
              await request.text() !== JSON.stringify({ prompt: PROMPT })) return refused();
          events.push("cli-turn");
          return Response.json({ result: receipt });
        }
        if (request.method === "GET" && url.pathname === "/v1/tools") {
          events.push("catalog");
          return Response.json({ tools: [] });
        }
        return refused();
      }
    });
    try {
      const port = server.port;
      if (typeof port !== "number" || !Number.isSafeInteger(port) || port <= 0) {
        throw new Error("Window-free synthetic loopback port was not admitted.");
      }
      const target = ["--url", "http://127.0.0.1:" + port, "--token", TOKEN];
      const asked = await externalCli(directory, ["ask", BOOK, PROMPT, "--allow-writes", "--json", ...target]);
      // All compared bytes are fixed synthetic data. Primitive assertions avoid accidental
      // unexpected raw transport output in a failed CI log.
      expect(asked.code).toBe(0);
      expect(asked.stdout === JSON.stringify(receipt, null, 2) + "\n").toBe(true);
      expect(asked.stderr === "").toBe(true);
      expect(isDeepStrictEqual(events, ["cli-turn"])).toBe(true);
      expect(turnAllowed).toBe(false);

      const requests = [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: {
          name: "studio_ask", arguments: { bookId: BOOK, prompt: PROMPT }
        } }),
        "{",
        JSON.stringify({ jsonrpc: "2.0", id: "ping", method: "ping" })
      ].join("\n") + "\n";
      const mcp = await externalCli(directory, ["mcp", ...target], requests);
      expect(mcp.code).toBe(0);
      expect(mcp.stderr === "Open Book Studio MCP server on stdio (read-only).\n").toBe(true);
      const replies = rpcLines(mcp.stdout);
      expect(replies.length).toBe(5); // No response to the initialized notification.
      expect(isDeepStrictEqual(replies[0], { jsonrpc: "2.0", id: 1, result: {
        protocolVersion: "2025-06-18", capabilities: { tools: {} },
        serverInfo: { name: "ai-book-studio", version: "0.1.0" }
      } })).toBe(true);
      const list = replies[1];
      if (!record(list) || list.jsonrpc !== "2.0" || list.id !== 2 || !record(list.result) ||
          !Array.isArray(list.result.tools) || !list.result.tools.every(record)) {
        throw new Error("Window-free MCP catalog shape refused.");
      }
      expect(isDeepStrictEqual(list.result.tools.map(tool => tool.name),
        ["library_info", "list_books", "list_conflicts", "studio_status"])).toBe(true);
      expect(isDeepStrictEqual(replies[2], { jsonrpc: "2.0", id: 3, error: {
        code: -32602, message: "Unknown tool: studio_ask"
      } })).toBe(true);
      expect(isDeepStrictEqual(replies[3], { jsonrpc: "2.0", id: null, error: {
        code: -32700, message: "Parse error."
      } })).toBe(true);
      expect(isDeepStrictEqual(replies[4], { jsonrpc: "2.0", id: "ping", result: {} })).toBe(true);
      expect(isDeepStrictEqual(events, ["cli-turn", "catalog"])).toBe(true);
      expect(unexpected).toBe(false);
    } finally {
      await server.stop(true);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
