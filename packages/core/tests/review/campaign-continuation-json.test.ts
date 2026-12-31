import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonicalJson } from "../../src/review/contract";
import { ReviewRecordError } from "../../src/review/record-error";
import {
  canonicalJsonText, decodeStrictJsonBytes, encodeCanonicalJson, REVIEW_RECORD_BYTES,
  visitCanonicalJsonBytes
} from "../../src/review/record-json";

function streamed(value: unknown, limit = 2_500_000): { text: string; bytes: number; hash: string; maxChunk: number } {
  const chunks: Uint8Array[] = [];
  const hash = createHash("sha256");
  let maxChunk = 0;
  const bytes = visitCanonicalJsonBytes(value, limit, (chunk) => {
    chunks.push(chunk);
    hash.update(chunk);
    maxChunk = Math.max(maxChunk, chunk.length);
  });
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), bytes, hash: hash.digest("hex"), maxChunk };
}

describe("bounded canonical JSON visitor", () => {
  test("strict reader keeps complete raw runs and every JSON escape without changing decoded strings or keys", () => {
    const plain = "plain é中🧪".repeat(8192);
    const values = [
      '""', JSON.stringify(plain),
      String.raw`"lead\"\\\/\b\t\n\f\r\u0000\u00e9\uD83E\uDDEAend"`,
      String.raw`"\uD83E\uDDEA${String.fromCodePoint(0x1f9ea)}\u0041"`,
      JSON.stringify({ [plain.slice(0, 4097)]: plain, short: "quote\"\n\\", end: "" }),
      String.raw`{"\u005f_proto__":{"x":"${String.fromCodePoint(0x1f9ea)}"},"a\u0062":"\u0001tail"}`
    ];
    for (const raw of values) {
      const expected: unknown = JSON.parse(raw);
      const decoded = decodeStrictJsonBytes(new TextEncoder().encode(raw));
      expect(decoded).toEqual(expected);
      expect(encodeCanonicalJson(decoded)).toEqual(encodeCanonicalJson(expected));
    }
  });

  test("strict reader still refuses raw controls, broken escapes and surrogate pairs, and decoded duplicate keys", () => {
    const read = (raw: string): unknown => decodeStrictJsonBytes(new TextEncoder().encode(raw));
    for (const raw of ['"before\u0000after"', '"before\nafter"', '"unterminated',
      String.raw`"bad\x"`, String.raw`"bad\u00zz"`, String.raw`"bad\u123`, '"bad\\']) {
      expect(() => read(raw)).toThrow("not valid UTF-8 JSON");
    }
    for (const raw of [String.raw`"before\ud800after"`, String.raw`"\udc00"`, String.raw`"\ud800\u0041"`]) {
      expect(() => read(raw)).toThrow("not valid Unicode");
    }
    expect(() => read(String.raw`{"same":1,"\u0073ame":2}`)).toThrow("names the same field twice");
  });

  test("matches both existing canonical spellings and SHA-256 with Unicode, escaping and own __proto__", () => {
    const own = Object.defineProperty({ b: "\u0000\b\t\n\f\r\"\\", a: "🧪é" }, "__proto__", { value: { z: 1 }, enumerable: true });
    const values: unknown[] = [null, true, false, 0, -1.5, 1e-7, [], {}, own,
      { z: [1, null, false, "x"], "🧪": `${"a".repeat(4095)}🧪\\"\u0001` }];
    for (const value of values) {
      const actual = streamed(value);
      const expected = canonicalJsonText(value);
      expect(actual.text).toBe(expected);
      expect(actual.text).toBe(canonicalJson(value));
      expect(actual.bytes).toBe(Buffer.byteLength(expected));
      expect(actual.hash).toBe(createHash("sha256").update(expected).digest("hex"));
      expect(actual.maxChunk).toBeLessThanOrEqual(12_291);
    }
  });

  test("checks exact encoded bytes, including escaping and punctuation, before delivering an oversized chunk", () => {
    const value = { "\u0000": "🧪\\\"\n" };
    const expected = new TextEncoder().encode(canonicalJsonText(value));
    expect(streamed(value, expected.length).bytes).toBe(expected.length);
    let delivered = 0;
    expect(() => visitCanonicalJsonBytes(value, expected.length - 1, (chunk) => { delivered += chunk.length; })).toThrow(ReviewRecordError);
    expect(delivered).toBeLessThanOrEqual(expected.length - 1);
    expect(() => visitCanonicalJsonBytes(value, -1)).toThrow(ReviewRecordError);
  });

  test("measurement-only and byte delivery agree on scalar widths, chunk edges, limits and refusal categories", () => {
    const values: unknown[] = [
      null, false, true, 0, -1.5, 1e-7, Number.MAX_SAFE_INTEGER, [], {},
      { text: String.fromCodePoint(0, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xe000, 0xffff, 0x10000, 0x10ffff) },
      { text: `${"a".repeat(4095)}🧪é中\\"\n` },
      { text: `${"é".repeat(4095)}🧪${"中".repeat(4097)}\u0001` },
      { ["🧪".repeat(2049)]: ["\u0000\b\t\n\f\r\"\\", "𐀀"] }
    ];
    const outcome = (value: unknown, limit: number, deliver: boolean): string => {
      try {
        return String(visitCanonicalJsonBytes(value, limit, deliver ? () => {} : undefined));
      } catch (error) {
        if (error instanceof ReviewRecordError) return error.code;
        throw error;
      }
    };
    for (const value of values) {
      const expected = new TextEncoder().encode(canonicalJsonText(value));
      expect(visitCanonicalJsonBytes(value, expected.length)).toBe(expected.length);
      const chunks: Uint8Array[] = [];
      expect(visitCanonicalJsonBytes(value, expected.length, (chunk) => { chunks.push(chunk); })).toBe(expected.length);
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected));
      expect(outcome(value, expected.length - 1, false)).toBe("too-large");
      expect(outcome(value, expected.length - 1, true)).toBe("too-large");
      // Delivered arrays stay independent of one another and later measurements.
      const copies = chunks.map((chunk) => chunk.slice());
      visitCanonicalJsonBytes(value, expected.length);
      expect(chunks).toEqual(copies);
    }
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    let getters = 0;
    const accessor = Object.defineProperty({}, "x", { enumerable: true, get: () => { getters++; return 1; } });
    for (const value of ["\ud800", "\udc00", { "\ud800": true }, undefined, NaN, Infinity, -0,
      new Date(), new Array(2), accessor, { [Symbol("x")]: 1 }, cycle]) {
      for (const limit of [0, 1, 100_000]) {
        expect(outcome(value, limit, false)).toBe(outcome(value, limit, true));
      }
    }
    expect(getters).toBe(0);
    // Refusal ordering also agrees when malformed Unicode straddles an exact run or escape
    // boundary: a flushed prefix can reach the byte limit before later malformed input.
    for (const text of [
      `${"a".repeat(4095)}\ud800`,
      `${"é".repeat(4096)}\udc00`,
      `${"a".repeat(4095)}🧪\n\ud800`
    ]) {
      for (const limit of [1, 4095, 4096, 4097, 8192, 8193, 100_000]) {
        expect(outcome(text, limit, false)).toBe(outcome(text, limit, true));
      }
    }
  });

  test("measures the real expanded-plan limit and refuses the next byte", () => {
    const limit = 134_217_728;
    const text = "x".repeat(limit - 2);
    expect(visitCanonicalJsonBytes(text, limit)).toBe(limit);
    expect(() => visitCanonicalJsonBytes(`${text}x`, limit)).toThrow(ReviewRecordError);
  }, 30_000);

  test("does not raise ordinary document parser or encoder limits", () => {
    const value = "x".repeat(REVIEW_RECORD_BYTES - 2);
    expect(encodeCanonicalJson(value).length).toBe(REVIEW_RECORD_BYTES);
    expect(decodeStrictJsonBytes(encodeCanonicalJson(value))).toBe(value);
    const oversized = `${value}x`;
    expect(visitCanonicalJsonBytes(oversized, REVIEW_RECORD_BYTES + 1)).toBe(REVIEW_RECORD_BYTES + 1);
    expect(() => encodeCanonicalJson(oversized)).toThrow(ReviewRecordError);
    expect(() => decodeStrictJsonBytes(new Uint8Array(REVIEW_RECORD_BYTES + 1))).toThrow(ReviewRecordError);
  });

  test("refuses malformed in-memory values like the existing encoder", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const sparse = new Array(2);
    sparse[1] = 1;
    const accessor = Object.defineProperty({}, "x", { enumerable: true, get: () => "no" });
    const symbol = { [Symbol("x")]: 1 };
    for (const value of [NaN, Infinity, -0, 9_007_199_254_740_992, "\ud800", { "\udc00": 1 },
      undefined, new Date(), sparse, accessor, symbol, cycle]) {
      expect(() => visitCanonicalJsonBytes(value, 100_000)).toThrow(ReviewRecordError);
      expect(() => canonicalJsonText(value)).toThrow(ReviewRecordError);
    }
    const shared = { value: "same" };
    expect(streamed([shared, shared]).text).toBe('[{"value":"same"},{"value":"same"}]');
    expect(() => visitCanonicalJsonBytes({ a: { b: 1 } }, 100, undefined, { maxDepth: 1 })).toThrow(ReviewRecordError);
  });
});
