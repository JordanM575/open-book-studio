import { describe, expect, test } from "bun:test";
import {
  decodeMarkdownFolderMetadata,
  encodeMarkdownFolderMetadata,
  markdownFolderEscapeE,
  markdownFolderMarkdownEscapeM,
  markdownFolderUtf8ByteLength
} from "../../src/markdown-folder/escape";

/*
 * D-202 §4: metadata is escape (E) then Markdown-escape (M); the inverse, for a known
 * generated data segment, removes the punctuation escapes and then reads E left to right.
 */

describe("markdown folder escape notation", () => {
  test("stage E doubles a backslash and names CR, LF and tab", () => {
    expect(markdownFolderEscapeE("\\")).toBe("\\\\");
    expect(markdownFolderEscapeE("\r")).toBe("\\r");
    expect(markdownFolderEscapeE("\n")).toBe("\\n");
    expect(markdownFolderEscapeE("\t")).toBe("\\t");
    expect(markdownFolderEscapeE("a b")).toBe("a b");
    expect(markdownFolderEscapeE(" a")).toBe("\\sa");
    expect(markdownFolderEscapeE("a ")).toBe("a\\s");
    expect(markdownFolderEscapeE("a  b")).toBe("a\\s\\sb");
    expect(markdownFolderEscapeE(" ")).toBe("\\s");
  });

  test("stage E scalar iteration preserves every short mixed-space sequence around astral text", () => {
    const alphabet = [" ", "a", "😀", "\u{e0100}", "\\", "\r", "\n", "\t", "\u0001", "\u00a0"];
    const reference = (value: string): string => {
      const scalars = [...value];
      return scalars.map((scalar, index) => {
        if (scalar === "\\") return "\\\\";
        if (scalar === "\r") return "\\r";
        if (scalar === "\n") return "\\n";
        if (scalar === "\t") return "\\t";
        if (scalar === " ") {
          return index === 0 || index === scalars.length - 1 ||
            scalars[index - 1] === " " || scalars[index + 1] === " " ? "\\s" : " ";
        }
        if (scalar === "\u{e0100}") return "\\u{E0100}";
        if (scalar === "\u0001") return "\\u{0001}";
        if (scalar === "\u00a0") return "\\u{00A0}";
        return scalar;
      }).join("");
    };
    for (const first of alphabet) {
      for (const middle of alphabet) {
        for (const last of alphabet) {
          const value = first + middle + last;
          expect(markdownFolderEscapeE(value)).toBe(reference(value));
        }
      }
    }
    for (const invalid of ["\ud800", "\udfff", "😀\udbff ", " \udc00😀"]) {
      expect(() => markdownFolderEscapeE(invalid)).toThrow("invalid-unicode");
    }
  });

  test("stage M prefixes only ASCII punctuation", () => {
    expect(markdownFolderMarkdownEscapeM("!")).toBe("\\!");
    expect(markdownFolderMarkdownEscapeM("~")).toBe("\\~");
    expect(markdownFolderMarkdownEscapeM("\\")).toBe("\\\\");
    expect(markdownFolderMarkdownEscapeM("a")).toBe("a");
    expect(markdownFolderMarkdownEscapeM("é")).toBe("é");
  });

  test("stage M agrees with the ASCII punctuation oracle for every ASCII scalar and preserves astral text", () => {
    const punctuation = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
    const oracle = (value: string) => [...value]
      .map((scalar) => punctuation.includes(scalar) ? "\\" + scalar : scalar).join("");
    const ascii = Array.from({ length: 128 }, (_, code) => String.fromCodePoint(code)).join("");
    for (const scalar of ascii) expect(markdownFolderMarkdownEscapeM(scalar)).toBe(oracle(scalar));
    const mixed = ascii + "é😀\u{e0100}\u{10ffff}" + punctuation.repeat(128) + ascii;
    expect(markdownFolderMarkdownEscapeM(mixed)).toBe(oracle(mixed));
    for (const malformed of ["\ud800", "\udc00", "!\udfff~", "\ud800😀", "😀\udbff"]) {
      expect(() => markdownFolderMarkdownEscapeM(malformed)).toThrow("invalid-unicode");
    }
  });

  test("UTF-8 byte measurement agrees with the scalar oracle and encoder including malformed surrogates", () => {
    const reference = (value: string): number => {
      let bytes = 0;
      for (const scalar of value) {
        const codePoint = scalar.codePointAt(0) as number;
        bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
      }
      return bytes;
    };
    const encoder = new TextEncoder();
    const check = (value: string) => {
      const expected = reference(value);
      expect(markdownFolderUtf8ByteLength(value)).toBe(expected);
      expect(encoder.encode(value).byteLength).toBe(expected);
    };
    check("");
    // Every individual UTF-16 unit, including isolated high and low surrogates.
    // Check in groups to keep the test's assertion overhead bounded.
    for (let start = 0; start <= 0xffff; start += 256) {
      let group = "";
      for (let unit = start; unit < start + 256; unit += 1) {
        // Separate units so a high followed by low can never mask an isolated case.
        group += String.fromCharCode(unit) + "A";
      }
      check(group);
    }
    // Every valid astral scalar, grouped without crossing an invalid pair boundary.
    for (let start = 0x10000; start <= 0x10ffff; start += 1024) {
      let group = "";
      for (let point = start; point < start + 1024; point += 1) group += String.fromCodePoint(point);
      check(group);
    }
    const alphabet = ["\0", "A", "\x7f", "\x80", "\u07ff", "\u0800", "\ud7ff",
      "\ud800", "\udbff", "\udc00", "\udfff", "\ue000", "\uffff", "😀", "\u{10ffff}"];
    for (const first of alphabet) {
      for (const middle of alphabet) {
        for (const last of alphabet) check(first + middle + last);
      }
    }
    check("A".repeat(131072) + "é😀\ud800" + "A".repeat(131072));
  });

  test("encode is M after E, and backslash-n stays distinct from a line feed", () => {
    const literal = encodeMarkdownFolderMetadata("\\n");
    const lineFeed = encodeMarkdownFolderMetadata("\n");
    expect(literal).not.toBe(lineFeed);
    expect(decodeMarkdownFolderMetadata(literal)).toBe("\\n");
    expect(decodeMarkdownFolderMetadata(lineFeed)).toBe("\n");
  });

  test("round trips punctuation, edges, runs and astral scalars", () => {
    const samples = [
      "",
      "plain",
      " leading and trailing ",
      "two  spaces",
      "tab\there",
      "line\nbreak",
      "carriage\rreturn",
      "back\\slash",
      "# Heading [link](target) *star*",
      "emoji 😀 and café",
      "a\u00a0b",
      "trailing \\"
    ];
    for (const sample of samples) {
      expect(decodeMarkdownFolderMetadata(encodeMarkdownFolderMetadata(sample))).toBe(sample);
    }
  });

  test("fixed scalar ranges use uppercase hex of at least four digits", () => {
    const ranges: Array<[number, number]> = [
      [0x0000, 0x001f],
      [0x007f, 0x009f],
      [0x00a0, 0x00a0],
      [0x00ad, 0x00ad],
      [0x034f, 0x034f],
      [0x061c, 0x061c],
      [0x1680, 0x1680],
      [0x180e, 0x180e],
      [0x2000, 0x200f],
      [0x2028, 0x202f],
      [0x205f, 0x206f],
      [0x3000, 0x3000],
      [0xfe00, 0xfe0f],
      [0xfeff, 0xfeff],
      [0xe0000, 0xe007f],
      [0xe0100, 0xe01ef]
    ];
    for (const [start, end] of ranges) {
      for (const codePoint of [start, end]) {
        if (codePoint === 0x0009 || codePoint === 0x000a || codePoint === 0x000d) continue;
        const scalar = String.fromCodePoint(codePoint);
        const hex = codePoint.toString(16).toUpperCase().padStart(4, "0");
        expect(encodeMarkdownFolderMetadata(scalar)).toBe(`\\\\u\\{${hex}\\}`);
        expect(decodeMarkdownFolderMetadata(encodeMarkdownFolderMetadata(scalar))).toBe(scalar);
      }
    }
    // Just outside the fixed ranges, and not otherwise escaped, scalars pass through.
    expect(encodeMarkdownFolderMetadata("\u00a1")).toBe("¡");
    expect(encodeMarkdownFolderMetadata("a")).toBe("a");
    expect(decodeMarkdownFolderMetadata(encodeMarkdownFolderMetadata("\ufe10"))).toBe("\ufe10");
    expect(decodeMarkdownFolderMetadata(encodeMarkdownFolderMetadata("\u{e01f0}"))).toBe("\u{e01f0}");
  });

  test("decode refuses malformed known segments", () => {
    expect(() => decodeMarkdownFolderMetadata("bad\\")).toThrow();
    expect(() => decodeMarkdownFolderMetadata("bad\\x")).toThrow();
    expect(() => decodeMarkdownFolderMetadata("\\\\u\\{ZZZZ\\}")).toThrow();
    expect(() => decodeMarkdownFolderMetadata("\\\\u\\{0001")).toThrow();
  });
});
