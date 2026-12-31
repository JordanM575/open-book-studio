import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { aggregateCampaignCoverage } from "../../src/review/campaign-coverage";
import { requireCampaignPlan, type CampaignPlan } from "../../src/review/campaign-planner";
import { canonicalJson } from "../../src/review/contract";
import {
  ContinuationTokenError, CONTINUATION_TOKEN_LIMITS, inspectContinuationTokens, resolveContinuationTokens,
  preflightCampaignPlanTokenCount, preflightCheckpointTokenCount,
  tokenizeCampaignPlan, tokenizeCheckpointValue, type ContinuationPath, type ContinuationToken
} from "../../src/review/campaign-continuation-tokens";
import { canonicalJsonText, encodeCanonicalJson } from "../../src/review/record-json";
import { campaignInput, planned, withSynthesis } from "./campaign-fixtures";

function atPath(root: unknown, path: ContinuationPath): unknown {
  let current = root;
  for (const key of path) {
    if (current === null || typeof current !== "object") throw new Error("Bad fixture path");
    const property = Object.getOwnPropertyDescriptor(current, String(key));
    if (!property || !("value" in property)) throw new Error("Missing fixture path");
    current = property.value;
  }
  return current;
}

function refusalCode(error: unknown): string {
  return error instanceof ContinuationTokenError ? error.code : (error as Error).name;
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try { await run(); return "accepted"; } catch (error) { return refusalCode(error); }
}

describe("conditional continuation token grammar", () => {
  test("reports exact validated canonical token byte counts to the synchronous preflight observer", async () => {
    const plan = await planned(await campaignInput("Synthetic source 🧪\n"));
    let seen = 0;
    let holes = 0;
    const observe = (token: ContinuationToken, ordinal: number, canonicalBytes: number): void => {
      expect(ordinal).toBe(seen++);
      expect(canonicalBytes).toBe(encodeCanonicalJson(token, { maxBytes: CONTINUATION_TOKEN_LIMITS.tokenBytes }).byteLength);
      if (token.t === "H") holes++;
    };
    const planTokens = preflightCampaignPlanTokenCount(plan, observe);
    expect(seen).toBe(planTokens);
    expect(holes).toBeGreaterThan(0);
    seen = 0;
    const checkpoint = { 'quoted"key': ["\u0001\n🧪", null, true, false, 42, { nested: "\\" }] };
    const checkpointTokens = preflightCheckpointTokenCount(checkpoint, planTokens, observe);
    expect(seen).toBe(checkpointTokens);
  });

  test("externalizes all four exact locations, resolves every planner field, and never grants planner provenance", async () => {
    const input = withSynthesis(await campaignInput("SOURCE_SENTINEL 🧪\nSelected synthetic passage.\n"));
    input.request.prompt = "PROMPT_SENTINEL";
    input.request.priorFeedback = [{ id: "feedback-1", runId: "run-1", label: "label", text: "FEEDBACK_SENTINEL" }];
    input.policy.maxPrimaryScalars = 12;
    const plan = await planned(input);
    const result = await tokenizeCampaignPlan(plan);
    const serialized = JSON.stringify(result.tokens);
    expect(serialized).not.toContain("SOURCE_SENTINEL");
    expect(serialized).not.toContain("PROMPT_SENTINEL");
    expect(serialized).not.toContain("FEEDBACK_SENTINEL");
    expect(result.contentDigest).toBe(plan.digest);
    const inspection = inspectContinuationTokens(result.tokens, "plan");
    expect(inspection.status).toBe("structural-only");
    expect(inspection.holes.length).toBe(result.holes);
    expect(new Set(inspection.holes.map((hole) => hole.kind))).toEqual(new Set(["source-text", "stage-prompt", "prior-feedback"]));
    expect(inspection.holes.some((hole) => hole.path[0] === "sources")).toBe(true);
    expect(inspection.holes.some((hole) => hole.path[0] === "stages" && hole.path[3] === "sources")).toBe(true);
    const { digest: _digest, ...content } = plan;
    const resolved = await resolveContinuationTokens(result.tokens, "plan", ({ path }) => atPath(content, path));
    expect(resolved.status).toBe("structural-only");
    expect(canonicalJson(resolved.root)).toBe(canonicalJson(content));
    expect(resolved.contentDigest).toBe(plan.digest);
    expect(resolved.contentBytes).toBe(result.contentBytes);
    expect(resolved.holeBytes).toBe(result.holeBytes);
    const untrusted = { ...(resolved.root as Omit<CampaignPlan, "digest">), digest: plan.digest } as CampaignPlan;
    expect(() => requireCampaignPlan(untrusted)).toThrow();
    expect(() => aggregateCampaignCoverage(untrusted, [])).toThrow();
    expect(await refusal(() => tokenizeCampaignPlan(untrusted))).not.toBe("accepted");
    const fresh = await planned(input);
    const { digest: _freshDigest, ...freshContent } = fresh;
    expect(fresh.digest).toBe(plan.digest);
    expect(canonicalJson(freshContent)).toBe(canonicalJson(resolved.root));
    requireCampaignPlan(fresh);
  });

  test("repeated immutable strings retain each hole occurrence and exact independent resolver checks", async () => {
    const plan = await planned(await campaignInput("word ".repeat(256)));
    const { digest: _digest, ...content } = plan;
    const stream = await tokenizeCampaignPlan(plan);
    const holes = inspectContinuationTokens(stream.tokens, "plan").holes;
    const firstIndex = holes.findIndex((hole) => hole.kind === "source-text");
    const first = holes[firstIndex];
    if (!first) throw new Error("Missing synthetic source hole");
    const value = atPath(content, first.path);
    if (typeof value !== "string" || value.length < 512) throw new Error("Missing sizable synthetic text");
    const repeatedIndex = holes.findIndex((hole, index) => index > firstIndex &&
      hole.kind === "source-text" && atPath(content, hole.path) === value);
    const repeated = holes[repeatedIndex];
    if (!repeated) throw new Error("Missing repeated synthetic text");
    const expectedBytes = new TextEncoder().encode(canonicalJsonText(value));
    const expectedDigest = createHash("sha256").update(expectedBytes).digest("hex");
    for (const hole of [first, repeated]) {
      expect(hole.bytes).toBe(expectedBytes.length);
      expect(hole.digest).toBe(expectedDigest);
    }
    expect(stream.holeBytes).toBe(holes.reduce((sum, hole) => sum + hole.bytes, 0));
    const paths = holes.map((hole) => canonicalJsonText(hole.path));
    const calls: string[] = [];
    const resolved = await resolveContinuationTokens(stream.tokens, "plan", ({ path }) => {
      calls.push(canonicalJsonText(path));
      return atPath(content, path);
    });
    expect(calls).toEqual(paths);
    expect(resolved.contentDigest).toBe(plan.digest);
    expect(canonicalJsonText(resolved.root)).toBe(canonicalJsonText(content));

    // Same-sized but different raw text cannot reuse the first exact string's digest.
    const unequal = (value.startsWith("x") ? "y" : "x") + value.slice(1);
    expect(unequal.length).toBe(value.length);
    expect(new TextEncoder().encode(canonicalJsonText(unequal)).length).toBe(expectedBytes.length);
    calls.length = 0;
    expect(await refusal(() => resolveContinuationTokens(stream.tokens, "plan", ({ path }) => {
      const key = canonicalJsonText(path);
      calls.push(key);
      return key === paths[repeatedIndex] ? unequal : atPath(content, path);
    }))).toBe("external-mismatch");
    expect(calls).toEqual(paths.slice(0, repeatedIndex + 1));

    // A cached exact string must still satisfy this occurrence's claimed canonical byte count.
    const tokenIndices = stream.tokens.flatMap((token, index) => token.t === "H" ? [index] : []);
    const repeatedTokenIndex = tokenIndices[repeatedIndex];
    if (repeatedTokenIndex === undefined) throw new Error("Missing repeated token index");
    const token = stream.tokens[repeatedTokenIndex];
    if (token?.t !== "H") throw new Error("Missing repeated token");
    const short = [...stream.tokens];
    short[repeatedTokenIndex] = { ...token, bytes: token.bytes - 1 };
    calls.length = 0;
    expect(await refusal(() => resolveContinuationTokens(short, "plan", ({ path }) => {
      calls.push(canonicalJsonText(path));
      return atPath(content, path);
    }))).toBe("external-mismatch");
    expect(calls).toEqual(paths.slice(0, repeatedIndex + 1));
  });

  test("exact immutable string holes retain escapes and Unicode while feedback remains detached", async () => {
    const value = ("\u0000\b\t\n\f\r\"\\é中" + String.fromCodePoint(0x1f9ea, 0x2028, 0x2029)).repeat(90);
    const feedback = [{ text: "Original synthetic feedback" }];
    const expectedFeedback = JSON.parse(JSON.stringify(feedback));
    const hole = (kind: "source-text" | "stage-prompt" | "prior-feedback", input: unknown): ContinuationToken => {
      const bytes = new TextEncoder().encode(canonicalJsonText(input));
      return { t: "H", kind, bytes: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") };
    };
    const stream: ContinuationToken[] = [
      { t: "O" }, { t: "K", value: "sources" }, { t: "A" }, { t: "O" },
      { t: "K", value: "segments" }, { t: "A" }, { t: "O" }, { t: "K", value: "text" },
      hole("source-text", value), { t: "}" }, { t: "]" }, { t: "}" }, { t: "]" },
      { t: "K", value: "stages" }, { t: "A" }, { t: "O" }, { t: "K", value: "envelope" }, { t: "O" },
      { t: "K", value: "priorFeedback" }, hole("prior-feedback", feedback),
      { t: "K", value: "prompt" }, hole("stage-prompt", value), { t: "}" }, { t: "}" }, { t: "]" }, { t: "}" }
    ];
    const expected = { sources: [{ segments: [{ text: JSON.parse(JSON.stringify(value)) }] }],
      stages: [{ envelope: { priorFeedback: expectedFeedback, prompt: JSON.parse(JSON.stringify(value)) } }] };
    const expectedBytes = new TextEncoder().encode(canonicalJsonText(expected));
    const calls: string[] = [];
    const resolved = await resolveContinuationTokens(stream, "plan", (slot) => {
      calls.push(slot.kind);
      if (slot.kind === "prior-feedback") return feedback;
      if (slot.kind === "stage-prompt") feedback[0]!.text = "Mutation after the feedback was checked";
      return value;
    });
    expect(calls).toEqual(["source-text", "prior-feedback", "stage-prompt"]);
    expect(resolved.status).toBe("structural-only");
    expect(resolved.root).toEqual(expected);
    expect(resolved.contentBytes).toBe(expectedBytes.length);
    expect(resolved.contentDigest).toBe(createHash("sha256").update(expectedBytes).digest("hex"));
    expect(resolved.holes).toBe(3);
    expect(resolved.holeBytes).toBe(stream.reduce((sum, token) => sum + (token.t === "H" ? token.bytes : 0), 0));
    expect(atPath(resolved.root, ["stages", 0, "envelope", "priorFeedback"])).not.toBe(feedback);

    let refusedCalls = 0;
    expect(await refusal(() => resolveContinuationTokens(stream, "plan", () => {
      refusedCalls++;
      return "\ud800" + value.slice(1);
    }))).toBe("external-mismatch");
    expect(refusedCalls).toBe(1);
  });

  test("handles actual 70k and 250k word planner inputs with exact resolved digests", async () => {
    for (const words of [70_000, 250_000]) {
      const plan = await planned(withSynthesis(await campaignInput("word ".repeat(words))));
      const stream = await tokenizeCampaignPlan(plan);
      const { digest: _digest, ...content } = plan;
      const resolved = await resolveContinuationTokens(stream.tokens, "plan", ({ path }) => atPath(content, path));
      expect(resolved.contentDigest).toBe(plan.digest);
      expect(canonicalJson(resolved.root)).toBe(canonicalJson(content));
    }
  }, 60_000);

  test("retains more than 64 disjoint selected spans and stages without collapsing gaps", async () => {
    const input = await campaignInput("a_".repeat(70));
    const source = input.sources[0];
    if (!source) throw new Error("Missing fixture source");
    source.ranges = Array.from({ length: 70 }, (_, index) => ({ start: index * 2, end: index * 2 + 1 }));
    const plan = await planned(input);
    expect(plan.sources[0]?.segments.length).toBe(70);
    expect(plan.stages.length).toBe(70);
    const stream = await tokenizeCampaignPlan(plan);
    const { digest: _digest, ...content } = plan;
    const resolved = await resolveContinuationTokens(stream.tokens, "plan", ({ path }) => atPath(content, path));
    expect(resolved.contentDigest).toBe(plan.digest);
    expect(canonicalJson(resolved.root)).toBe(canonicalJson(content));
  }, 30_000);

  test("retains supported unknown checkpoint values and own __proto__ without prototype mutation", async () => {
    const checkpoint: unknown = JSON.parse('{"__proto__":{"x":"🧪"},"checkpointVersion":1,"stages":[{"receipt":null,"stageId":"s","unknown":{"__proto__":[1,2]}}]}');
    const stream = await tokenizeCheckpointValue(checkpoint);
    expect(stream.holes).toBe(0);
    const inspection = inspectContinuationTokens(stream.tokens, "checkpoint");
    expect(canonicalJsonText(inspection.root)).toBe(canonicalJsonText(checkpoint));
    expect(Object.getPrototypeOf(inspection.root)).toBe(Object.prototype);
    expect(Object.hasOwn(inspection.root as object, "__proto__")).toBe(true);
    const resolved = await resolveContinuationTokens(stream.tokens, "checkpoint", () => { throw new Error("unexpected hole"); });
    expect(resolved.contentDigest).toBe(stream.contentDigest);
  });

  test("distinguishes absent, wrong type, wrong hash and wrong length from an exact hole", async () => {
    const plan = await planned(await campaignInput("Exact 🧪 data.\n"));
    const stream = await tokenizeCampaignPlan(plan);
    const { digest: _digest, ...content } = plan;
    expect(await refusal(() => resolveContinuationTokens(stream.tokens, "plan", () => undefined))).toBe("external-unavailable");
    expect(await refusal(() => resolveContinuationTokens(stream.tokens, "plan", () => 1))).toBe("external-mismatch");
    expect(await refusal(() => resolveContinuationTokens(stream.tokens, "plan", () => "wrong"))).toBe("external-mismatch");
    expect(await refusal(() => resolveContinuationTokens(stream.tokens, "plan", () => "x".repeat(100_000)))).toBe("external-mismatch");
    const changed = [...stream.tokens];
    const index = changed.findIndex((token) => token.t === "H");
    const hole = changed[index];
    if (hole?.t !== "H") throw new Error("Missing fixture hole");
    changed[index] = { ...hole, digest: "0".repeat(64) };
    expect(await refusal(() => resolveContinuationTokens(changed, "plan", ({ path }) => atPath(content, path)))).toBe("external-mismatch");
  });

  test("refuses non-hole substitutions, foreign holes, bad ordering, closures, extra values and future controls", async () => {
    const plan = await planned(await campaignInput());
    const { tokens } = await tokenizeCampaignPlan(plan);
    const holeIndex = tokens.findIndex((token) => token.t === "H");
    const badHole = [...tokens];
    badHole[holeIndex] = { t: "V", value: "not externalized" };
    expect(() => inspectContinuationTokens(badHole, "plan")).toThrow(ContinuationTokenError);
    const wrongKind = [...tokens];
    const hole = wrongKind[holeIndex];
    if (hole?.t !== "H") throw new Error("Missing fixture hole");
    wrongKind[holeIndex] = { ...hole, kind: hole.kind === "source-text" ? "stage-prompt" : "source-text" };
    expect(() => inspectContinuationTokens(wrongKind, "plan")).toThrow(ContinuationTokenError);
    const external = { t: "H", kind: "source-text", bytes: 2, digest: "0".repeat(64) };
    for (const invalid of [
      [external], [{ t: "O" }, { t: "K", value: "b" }, { t: "V", value: 1 }, { t: "K", value: "a" }, { t: "V", value: 2 }, { t: "}" }],
      [{ t: "O" }, { t: "K", value: "a" }, { t: "V", value: 1 }, { t: "K", value: "a" }, { t: "V", value: 2 }, { t: "}" }],
      [{ t: "A" }, { t: "}" }], [{ t: "V", value: 1 }, { t: "V", value: 2 }], [{ t: "Q" }],
      [{ t: "V", value: 1, future: true }], [{ t: "V", value: {} }]
    ]) expect(() => inspectContinuationTokens(invalid, "plan")).toThrow();
    expect(() => inspectContinuationTokens([external], "checkpoint")).toThrow(ContinuationTokenError);
  });

  test("validates each observed array entry and never reads an accessor to consume it", () => {
    const values = [
      { t: "A" }, { t: "V", value: null }, { t: "V", value: true }, { t: "A" },
      { t: "V", value: "🧪" }, { t: "]" }, { t: "]" }
    ];
    expect(inspectContinuationTokens(values, "checkpoint").root).toEqual([null, true, ["🧪"]]);
    const refused = (tokens: readonly unknown[]): string => {
      try { inspectContinuationTokens(tokens, "checkpoint"); return "accepted"; }
      catch (error) { return refusalCode(error); }
    };
    const hidden = [...values];
    Object.defineProperty(hidden, "1", { enumerable: false });
    expect(refused(hidden)).toBe("corrupt");
    const hiddenClose = [...values];
    Object.defineProperty(hiddenClose, String(hiddenClose.length - 1), { enumerable: false });
    expect(refused(hiddenClose)).toBe("corrupt");
    let getters = 0;
    const accessor = [...values];
    Object.defineProperty(accessor, "1", { enumerable: true, get: () => { getters++; return values[1]; } });
    expect(refused(accessor)).toBe("ReviewRecordError");
    const propertyAccessor = [...values];
    propertyAccessor[1] = Object.defineProperty({ t: "V" }, "value", {
      enumerable: true, get: () => { getters++; return null; }
    });
    expect(refused(propertyAccessor)).toBe("ReviewRecordError");
    expect(getters).toBe(0);

    // Array lookahead and consumption are separate observations of untrusted descriptors.
    // A hostile descriptor that changes on the second read must not become accepted.
    for (const index of ["1", String(values.length - 1)]) {
      let reads = 0;
      const changed = new Proxy(values, {
        getOwnPropertyDescriptor(target, property) {
          const descriptor = Reflect.getOwnPropertyDescriptor(target, property);
          if (property === index && ++reads === 2 && descriptor) return { ...descriptor, enumerable: false };
          return descriptor;
        }
      });
      expect(refused(changed)).toBe("corrupt");
      expect(reads).toBe(2);
    }
  });

  test("fixed token key sets are exact regardless of input insertion order", () => {
    const checkpoint = [{ t: "O" }, { value: "key", t: "K" }, { value: "🧪", t: "V" }, { t: "}" }];
    expect(inspectContinuationTokens(checkpoint, "checkpoint").root).toEqual({ key: "🧪" });
    const hole = { kind: "stage-prompt", digest: "0".repeat(64), bytes: 2, t: "H" };
    const plan = [
      { t: "O" }, { value: "stages", t: "K" }, { t: "A" }, { t: "O" },
      { t: "K", value: "envelope" }, { t: "O" }, { value: "prompt", t: "K" },
      hole, { t: "}" }, { t: "}" }, { t: "]" }, { t: "}" }
    ];
    expect(inspectContinuationTokens(plan, "plan").holes).toEqual([
      { path: ["stages", 0, "envelope", "prompt"], kind: "stage-prompt", bytes: 2, digest: "0".repeat(64) }
    ]);
    for (const changed of [{ ...hole, extra: true }, { ...hole, digest: undefined }, { t: "H", kind: hole.kind, bytes: hole.bytes, other: hole.digest }]) {
      const tokens = plan.map((token) => token === hole ? changed : token);
      expect(() => inspectContinuationTokens(tokens, "plan")).toThrow();
    }
    for (const changed of [{ t: "K", value: "key", extra: true }, { t: "K", other: "key" }]) {
      expect(() => inspectContinuationTokens([checkpoint[0], changed, checkpoint[2], checkpoint[3]], "checkpoint")).toThrow();
    }
  });

  test("enforces the actual serialized token boundary for values and keys, including wrapper and escaping", async () => {
    const bytes = (value: unknown) => new TextEncoder().encode(canonicalJsonText(value)).length;
    const valueSize = bytes({ t: "V", value: "" });
    const exactValue = "x".repeat(CONTINUATION_TOKEN_LIMITS.tokenBytes - valueSize);
    const accepted = await tokenizeCheckpointValue(exactValue);
    expect(bytes(accepted.tokens[0])).toBe(CONTINUATION_TOKEN_LIMITS.tokenBytes);
    expect(await refusal(() => tokenizeCheckpointValue(`${exactValue}x`))).not.toBe("accepted");
    const keySize = bytes({ t: "K", value: "" });
    const exactKey = "x".repeat(CONTINUATION_TOKEN_LIMITS.tokenBytes - keySize);
    const object = Object.fromEntries([[exactKey, 1]]);
    const acceptedKey = await tokenizeCheckpointValue(object);
    expect(bytes(acceptedKey.tokens[1])).toBe(CONTINUATION_TOKEN_LIMITS.tokenBytes);
    expect(await refusal(() => tokenizeCheckpointValue(Object.fromEntries([[`${exactKey}x`, 1]])))).not.toBe("accepted");
    const escaped = { t: "V", value: `${"x".repeat(CONTINUATION_TOKEN_LIMITS.tokenBytes - valueSize - 1)}\n` };
    expect(() => inspectContinuationTokens([escaped], "checkpoint")).toThrow();
  }, 30_000);

  test("enforces token-tree depth and repeated claimed hole budgets across the stream", () => {
    const nested = (depth: number): ContinuationToken[] => [
      ...Array.from({ length: depth }, () => ({ t: "A" as const })), { t: "V", value: 1 },
      ...Array.from({ length: depth }, () => ({ t: "]" as const }))
    ];
    expect(inspectContinuationTokens(nested(64), "checkpoint").status).toBe("structural-only");
    expect(() => inspectContinuationTokens(nested(65), "checkpoint")).toThrow(ContinuationTokenError);
    const withHoles = (second: number): ContinuationToken[] => [
      { t: "O" }, { t: "K", value: "stages" }, { t: "A" },
      ...[CONTINUATION_TOKEN_LIMITS.expandedBytes / 2, second].flatMap((bytes): ContinuationToken[] => [
        { t: "O" }, { t: "K", value: "envelope" }, { t: "O" }, { t: "K", value: "prompt" },
        { t: "H", kind: "stage-prompt", bytes, digest: "0".repeat(64) }, { t: "}" }, { t: "}" }
      ]),
      { t: "]" }, { t: "}" }
    ];
    expect(inspectContinuationTokens(withHoles(CONTINUATION_TOKEN_LIMITS.expandedBytes / 2), "plan").holeBytes).toBe(CONTINUATION_TOKEN_LIMITS.expandedBytes);
    expect(() => inspectContinuationTokens(withHoles(CONTINUATION_TOKEN_LIMITS.expandedBytes / 2 + 1), "plan")).toThrow(ContinuationTokenError);
  });

  test("parses a real million-token tree and refuses one token more", () => {
    const primitive: ContinuationToken = { t: "V", value: null };
    const tokens = Array<ContinuationToken>(CONTINUATION_TOKEN_LIMITS.tokens).fill(primitive);
    tokens[0] = { t: "A" };
    tokens[tokens.length - 1] = { t: "]" };
    const parsed = inspectContinuationTokens(tokens, "checkpoint");
    expect((parsed.root as unknown[]).length).toBe(CONTINUATION_TOKEN_LIMITS.tokens - 2);
    tokens.push({ t: "]" });
    expect(() => inspectContinuationTokens(tokens, "checkpoint")).toThrow(ContinuationTokenError);
  }, 60_000);

  test("resolves a real expanded original at exactly 134,217,728 bytes and refuses plus one before any resolver call", async () => {
    const limit = CONTINUATION_TOKEN_LIMITS.expandedBytes;
    expect(limit).toBe(134_217_728);
    const digestOf = (value: string) => createHash("sha256").update('"').update(value).update('"').digest("hex");
    const tokensFor = (value: string): ContinuationToken[] => [
      { t: "O" }, { t: "K", value: "stages" }, { t: "A" }, { t: "O" },
      { t: "K", value: "envelope" }, { t: "O" }, { t: "K", value: "prompt" },
      { t: "H", kind: "stage-prompt", bytes: value.length + 2, digest: digestOf(value) },
      { t: "}" }, { t: "}" }, { t: "]" }, { t: "}" }
    ];
    {
      // Reviewer-sized hole: a 134,217,689-character string has canonical length 134,217,691;
      // with the 37-byte plan wrapper the resolved content is exactly the 128 MiB limit.
      const exactValue = "x".repeat(134_217_689);
      expect(exactValue.length + 2).toBe(134_217_691);
      let exactCalls = 0;
      const resolved = await resolveContinuationTokens(tokensFor(exactValue), "plan", () => { exactCalls++; return exactValue; });
      expect(exactCalls).toBe(1);
      expect(resolved.contentBytes).toBe(limit);
      expect(resolved.holeBytes).toBe(134_217_691);
      expect(resolved.holes).toBe(1);
    }
    {
      const plusValue = "x".repeat(134_217_690);
      expect(plusValue.length + 2).toBe(134_217_692);
      let plusCalls = 0;
      let plusCode = "accepted";
      try {
        await resolveContinuationTokens(tokensFor(plusValue), "plan", () => { plusCalls++; return plusValue; });
      } catch (error) {
        plusCode = error instanceof ContinuationTokenError ? error.code : (error as Error).name;
      }
      expect(plusCode).toBe("too-large");
      expect(plusCalls).toBe(0);
    }
  }, 60_000);

  test("refuses a projected expanded plan before requesting any external value", async () => {
    const tokens: ContinuationToken[] = [
      { t: "O" }, { t: "K", value: "stages" }, { t: "A" }, { t: "O" },
      { t: "K", value: "envelope" }, { t: "O" }, { t: "K", value: "prompt" },
      { t: "H", kind: "stage-prompt", bytes: CONTINUATION_TOKEN_LIMITS.expandedBytes, digest: "0".repeat(64) },
      { t: "}" }, { t: "}" }, { t: "]" }, { t: "}" }
    ];
    let called = false;
    await expect(resolveContinuationTokens(tokens, "plan", () => { called = true; return ""; })).rejects.toThrow();
    expect(called).toBe(false);
  });
});
