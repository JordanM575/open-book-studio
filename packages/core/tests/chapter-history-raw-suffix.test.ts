import { expect, test } from "bun:test";
import { HistoryError, readHistoryEnvelope, readHistoryEnvelopeBytes } from "../src/library/history";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

test("strict saved envelope exposes exact independent manuscript bytes alongside the ordinary normalized body", () => {
  const front = "---\r\nid: ch_example01\r\nversion: 7\r\nfuture:\r\n  text: '雪 🌊'\r\n  enabled: true\r\n---\r\n";
  const suffix = "\r\n\r\n  The ferry crossed. 🌊\r\n---\r\n  הנמל\r\n\r\n";
  const raw = utf8(front + suffix);
  const original = raw.slice();
  const checked = readHistoryEnvelopeBytes(raw);
  expect(checked.metadata).toEqual({ id: "ch_example01", version: 7, future: { text: "雪 🌊", enabled: true } });
  // The checked reader and existing history reader share one strict parsing path.
  expect({ metadata: checked.metadata, content: checked.content }).toEqual(readHistoryEnvelope(front + suffix));
  expect(checked.content).toBe("  The ferry crossed. 🌊\n---\n  הנמל\n");
  expect(checked.rawSuffix).toEqual(utf8(suffix));
  expect(raw.slice(utf8(front).length)).toEqual(checked.rawSuffix);
  expect(raw).toEqual(original);
  raw.fill(0);
  expect(checked.rawSuffix).toEqual(utf8(suffix));
});

test("strict saved envelope preserves every suffix byte and rejects unreadable source without fallback", () => {
  for (const ending of ["", "\n", "\r\n"]) {
    const front = "---\nid: ch_example01\nversion: 7\n---" + ending;
    expect(readHistoryEnvelopeBytes(utf8(front)).rawSuffix).toEqual(new Uint8Array());
  }
  const front = "---\nid: ch_example01\nversion: 7\n---\n";
  for (const suffix of ["", "\n\n", "word", "word\r", "word\r\n  \n", "\uFEFF正文"]) {
    expect(readHistoryEnvelopeBytes(utf8(front + suffix)).rawSuffix).toEqual(utf8(suffix));
  }
  for (const input of [
    utf8("No readable front matter"),
    utf8("\uFEFF" + front + "Body"),
    utf8("---\nid: ch_example01\nid: duplicate\n---\nBody"),
    utf8("---\nversion: 9007199254740993\n---\nBody"),
    utf8("---\nreserved: !unknown hidden\n---\nBody"),
    new Uint8Array([...utf8(front), 0xc3, 0x28]),
    new Uint8Array([...utf8(front), 0xef, 0xbb])
  ]) {
    try {
      readHistoryEnvelopeBytes(input);
      throw new Error("Expected exact source refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(HistoryError);
      expect((error as HistoryError).code).toBe("corrupt");
      expect((error as HistoryError).message).toBe(
        "The saved file's exact front matter and manuscript bytes could not be read. Keep the file for recovery."
      );
    }
  }
});
