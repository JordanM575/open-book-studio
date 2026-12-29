import { describe, expect, test } from "bun:test";
import {
  MAX_SPEECH_DURATION_MS,
  bytesToBase64,
  inspectWav,
  openRouterSpeechRequest,
  OPENROUTER_STT_MODELS,
  parseOpenRouterSpeechResponse,
  parseSpeechResponse,
  speechCapability,
  speechModels,
  speechForm
} from "../src/providers/speech";

function wav(options: {
  sampleRate?: number;
  channels?: number;
  bits?: number;
  seconds?: number;
  format?: number;
  truncate?: number;
} = {}): Uint8Array {
  const sampleRate = options.sampleRate ?? 16_000;
  const channels = options.channels ?? 1;
  const bits = options.bits ?? 16;
  const seconds = options.seconds ?? 1;
  const blockAlign = channels * (bits / 8);
  const dataBytes = Math.round(sampleRate * seconds) * blockAlign;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + dataBytes, true);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  bytes.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, options.format ?? 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bits, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, dataBytes, true);
  return options.truncate ? bytes.slice(0, options.truncate) : bytes;
}

describe("WAV validation", () => {
  test("accepts mono 16-bit PCM at 16 kHz and reports the duration", () => {
    const result = inspectWav(wav({ seconds: 2 }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.info).toMatchObject({ sampleRate: 16_000, channels: 1, bitsPerSample: 16, durationMs: 2000 });
    }
  });

  test("accepts 24 kHz", () => {
    const result = inspectWav(wav({ sampleRate: 24_000 }));
    expect(result.ok).toBe(true);
  });

  test("refuses a non-WAV recording before the request", () => {
    const result = inspectWav(new TextEncoder().encode("this is not audio, but it is long enough to have a header."));
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/not a WAV/i) });
  });

  test("refuses stereo, 8-bit, compressed and wrong-rate audio", () => {
    expect(inspectWav(wav({ channels: 2 }))).toMatchObject({ ok: false });
    expect(inspectWav(wav({ channels: 2 }))).toEqual({ ok: false, reason: expect.stringMatching(/mono/i) });
    expect(inspectWav(wav({ bits: 8 }))).toEqual({ ok: false, reason: expect.stringMatching(/16-bit/i) });
    expect(inspectWav(wav({ format: 3 }))).toEqual({ ok: false, reason: expect.stringMatching(/PCM/i) });
    expect(inspectWav(wav({ sampleRate: 44_100 }))).toEqual({
      ok: false,
      reason: expect.stringMatching(/16 kHz or 24 kHz/i)
    });
  });

  test("refuses a truncated recording", () => {
    expect(inspectWav(wav({ truncate: 30 }))).toEqual({
      ok: false,
      reason: expect.stringMatching(/complete WAV/i)
    });
    expect(inspectWav(wav({ truncate: 100 }))).toEqual({
      ok: false,
      reason: expect.stringMatching(/truncated/i)
    });
  });

  test("refuses audio longer than ten minutes", () => {
    const result = inspectWav(wav({ seconds: MAX_SPEECH_DURATION_MS / 1000 + 1 }));
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/longer than 10 minutes/i) });
  });
});

describe("Meta speech request", () => {
  test("builds the documented request and audio parts", async () => {
    const form = speechForm(wav(), { languageBias: ["English"], keywords: ["Muse"] });
    const request = form.get("request");
    const audio = form.get("audio");
    expect(request).toBeInstanceOf(Blob);
    expect(audio).toBeInstanceOf(Blob);
    expect(await (request as Blob).text()).toBe(
      JSON.stringify({
        mode: "PUSH_TO_TALK",
        model: "muse-voice-transcribe-1.0",
        audioEncoding: "WAV",
        languageBias: ["English"],
        keywords: ["Muse"]
      })
    );
    expect((audio as Blob).type).toBe("audio/wav");
    expect((audio as Blob).size).toBe(wav().byteLength);
  });

  test("omits empty bias and keyword lists", async () => {
    const form = speechForm(wav(), { languageBias: [], keywords: [] });
    const request = JSON.parse(await (form.get("request") as Blob).text()) as Record<string, unknown>;
    expect(request).not.toHaveProperty("languageBias");
    expect(request).not.toHaveProperty("keywords");
  });

  test("resolves the Meta endpoint with or without a /v1 base", () => {
    expect(speechCapability("meta", "https://api.meta.ai/v1")).toMatchObject({
      endpoint: "https://api.meta.ai/v1/asr/transcribe",
      model: "muse-voice-transcribe-1.0"
    });
    expect(speechCapability("meta", "https://api.meta.ai")).toMatchObject({
      endpoint: "https://api.meta.ai/v1/asr/transcribe"
    });
    expect(speechCapability("openai", "https://api.openai.com/v1")).toBeNull();
  });

  test("encodes recording bytes as standard padded base64 at every length around a slice boundary", () => {
    // The encoder works in slices of 24,576 bytes, so check lengths either side of one and two slices.
    const slice = 3 * 8192;
    for (const length of [0, 1, 2, 3, 4, 5, slice - 1, slice, slice + 1, slice + 2, 2 * slice, 2 * slice + 1]) {
      const bytes = new Uint8Array(length).map((_, index) => (index * 17 + 3) & 255);
      expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    }
    // A view into a larger buffer encodes only its own bytes.
    const whole = new Uint8Array([9, 9, 82, 73, 70, 70, 9]);
    expect(bytesToBase64(whole.subarray(2, 6))).toBe("UklGRg==");
  });

  test("encodes a ten-minute recording without a pile of short-lived strings", () => {
    // 600 s of 16 kHz 16-bit mono: the longest the provider accepts. The earlier encoder built about
    // 800 MB of heap for this and took seconds in the main process.
    const bytes = new Uint8Array(600 * 16_000 * 2).map((_, index) => (index * 31 + 7) & 255);
    Bun.gc(true);
    const before = process.memoryUsage().heapUsed;
    const started = performance.now();
    const encoded = bytesToBase64(bytes);
    const elapsed = performance.now() - started;
    const grown = process.memoryUsage().heapUsed - before;

    expect(encoded.length).toBe(Math.ceil(bytes.length / 3) * 4);
    expect(encoded.startsWith(Buffer.from(bytes.subarray(0, 300)).toString("base64"))).toBe(true);
    expect(elapsed).toBeLessThan(2_000);
    expect(grown).toBeLessThan(300_000_000);
  });

  test("lists the curated OpenRouter models and builds JSON/base64 audio requests", () => {
    expect(speechModels("openrouter").map((choice) => choice.id)).toEqual([...OPENROUTER_STT_MODELS]);
    expect(speechCapability("openrouter", undefined, "openai/whisper-large-v3-turbo")).toMatchObject({
      endpoint: "https://openrouter.ai/api/v1/audio/transcriptions",
      model: "openai/whisper-large-v3-turbo"
    });
    expect(openRouterSpeechRequest(new Uint8Array([82, 73, 70, 70]), "openai/whisper-1")).toEqual({
      model: "openai/whisper-1",
      input_audio: { data: "UklGRg==", format: "wav" }
    });
    expect(() => openRouterSpeechRequest(new Uint8Array(), "unlisted/model")).toThrow(/supported OpenRouter/i);
  });
});

describe("Meta speech response", () => {
  test("parses the transcript, turns and duration", () => {
    expect(
      parseSpeechResponse({
        transcript: " How is the weather? It is raining. ",
        audioDurationMs: 8240,
        turns: [
          { turnId: 1, startMs: 1520, endMs: 4640, transcript: "How is the weather?", speaker: "A" },
          { turnId: 2, startMs: 5900, endMs: 8240, transcript: "It is raining.", speaker: "B" }
        ]
      })
    ).toEqual({
      text: "How is the weather? It is raining.",
      providerDurationMs: 8240,
      turns: [
        { turnId: 1, startMs: 1520, endMs: 4640, transcript: "How is the weather?", speaker: "A" },
        { turnId: 2, startMs: 5900, endMs: 8240, transcript: "It is raining.", speaker: "B" }
      ]
    });
  });

  test("keeps an empty transcript instead of inventing speech", () => {
    expect(parseSpeechResponse({ transcript: "" })).toMatchObject({ text: "", turns: [] });
  });

  test("refuses a response without a transcript", () => {
    expect(() => parseSpeechResponse({ turns: [] })).toThrow(/without a transcript/);
  });
});

describe("OpenRouter speech response", () => {
  test("preserves only provider-reported usage and trims text", () => {
    expect(parseOpenRouterSpeechResponse({
      text: "  The words are here. ",
      usage: { seconds: 1.25, cost: 0.0004 }
    })).toEqual({ text: "The words are here.", durationMs: 1250, costUsd: 0.0004 });
  });

  test("leaves usage unknown when the provider did not report it", () => {
    expect(parseOpenRouterSpeechResponse({ text: "Hello." })).toEqual({
      text: "Hello.", durationMs: null, costUsd: null
    });
    expect(() => parseOpenRouterSpeechResponse({ usage: { seconds: 1 } })).toThrow(/without a transcript/i);
  });
});


/**
 * Test-only compatibility trial based on OpenRouter's public model page and STT API docs:
 * https://openrouter.ai/fish-audio/transcribe-2-pro:free/
 * https://openrouter.ai/docs/guides/overview/multimodal/stt
 *
 * The production allowlist stays closed. These values are fabricated test bytes and a simulated
 * response, not a provider authority receipt; there is deliberately no send or credential path.
 */
const FISH_STT_FREE = "fish-audio/transcribe-2-pro:free";
const FISH_STT_URL = "https://openrouter.ai/api/v1/audio/transcriptions";

function offlineFishRequest(audio: Uint8Array, model: string): Request | null {
  if (model !== FISH_STT_FREE || audio.byteLength < 46 || audio.byteLength > 32_044) return null;
  const inspected = inspectWav(audio);
  if (!inspected.ok || inspected.info.sampleRate !== 16_000 || inspected.info.durationMs <= 0 || inspected.info.durationMs > 1_000 ||
      inspected.info.dataBytes % 2 !== 0 || inspected.info.dataBytes !== audio.byteLength - 44) return null;
  // This trial permits only our short, canonical, one-channel WAV, not arbitrary embedded chunks
  // or trailing payloads. The existing production WAV inspector is also exercised above.
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  const ascii = (start: number, length: number) => String.fromCharCode(...audio.subarray(start, start + length));
  if (view.getUint32(4, true) !== audio.byteLength - 8 || ascii(12, 4) !== "fmt " ||
      view.getUint32(16, true) !== 16 || view.getUint32(28, true) !== 32_000 ||
      view.getUint16(32, true) !== 2 || ascii(36, 4) !== "data" ||
      view.getUint32(40, true) !== inspected.info.dataBytes) return null;

  return new Request(FISH_STT_URL, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: FISH_STT_FREE, input_audio: { data: bytesToBase64(audio), format: "wav" } })
  });
}

type FishOfflineReceipt =
  | { shapeMatched: true; dispatchAllowed: false; generationId: string; text: string; durationMs: number; reportedCostUsd: 0 }
  | { shapeMatched: false; dispatchAllowed: false };

function offlineFishResponse(status: number, contentType: string | null, generationId: string | null, json: string): FishOfflineReceipt {
  const refused: FishOfflineReceipt = { shapeMatched: false, dispatchAllowed: false };
  if (status !== 200 || contentType?.split(";")[0]?.trim().toLowerCase() !== "application/json" ||
      !generationId || !/^[A-Za-z0-9_-]{1,200}$/.test(generationId) || json.length > 16_384 ||
      new TextEncoder().encode(json).byteLength > 16_384) return refused;
  try {
    // Parse bounded JSON bytes, never an arbitrary object with accessors. Missing cost is not zero,
    // and provider-reported cost is not proof of all-charge settlement.
    const decoded: unknown = JSON.parse(json);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded) || "error" in decoded ||
        !("usage" in decoded) || !decoded.usage || typeof decoded.usage !== "object" || Array.isArray(decoded.usage) ||
        !("seconds" in decoded.usage) || typeof decoded.usage.seconds !== "number" ||
        !Number.isFinite(decoded.usage.seconds) || decoded.usage.seconds <= 0 || decoded.usage.seconds > 1) return refused;
    const parsed = parseOpenRouterSpeechResponse(decoded);
    if (!parsed.text || parsed.text.length > 4_096 ||
        parsed.durationMs === null || parsed.durationMs <= 0 || parsed.durationMs > 1_000 ||
        parsed.costUsd !== 0) return refused;
    return { shapeMatched: true, dispatchAllowed: false, generationId, text: parsed.text, durationMs: parsed.durationMs, reportedCostUsd: 0 };
  } catch {
    return refused;
  }
}

describe("offline Fish Audio free transcription compatibility", () => {
  test("builds only the exact short WAV JSON request without credentials or a network dispatch", async () => {
    const synthetic = wav({ seconds: 0.125 });
    const request = offlineFishRequest(synthetic, FISH_STT_FREE);
    if (!request) throw new Error("The synthetic WAV request was refused");
    expect(request.url).toBe(FISH_STT_URL);
    expect(request.method).toBe("POST");
    expect(request.redirect).toBe("error");
    expect([...request.headers.entries()]).toEqual([["content-type", "application/json"]]);
    const expectedData = Buffer.from(synthetic).toString("base64");
    expect(await request.text()).toBe(JSON.stringify({
      model: FISH_STT_FREE, input_audio: { data: expectedData, format: "wav" }
    }));
    expect(Buffer.from(expectedData, "base64")).toEqual(Buffer.from(synthetic));

    // This compatibility check has not installed a live model choice or weakened ordinary voice.
    expect(speechModels("openrouter").map((choice) => choice.id)).toEqual([...OPENROUTER_STT_MODELS]);
    expect(speechCapability("openrouter", undefined, FISH_STT_FREE)).toBeNull();
    expect(() => openRouterSpeechRequest(synthetic, FISH_STT_FREE)).toThrow(/supported OpenRouter/i);
  });

  test("refuses alternate model ids, malformed WAVs, extra bytes and long recordings in the trial", () => {
    expect(offlineFishRequest(wav(), "fish-audio/transcribe-2-pro")).toBeNull();
    expect(offlineFishRequest(wav(), "openrouter/free")).toBeNull();
    expect(offlineFishRequest(wav(), "openai/whisper-1")).toBeNull();
    expect(offlineFishRequest(wav({ seconds: 1.1 }), FISH_STT_FREE)).toBeNull();
    expect(offlineFishRequest(wav({ channels: 2 }), FISH_STT_FREE)).toBeNull();
    expect(offlineFishRequest(wav({ sampleRate: 24_000 }), FISH_STT_FREE)).toBeNull();
    expect(offlineFishRequest(wav({ truncate: 100 }), FISH_STT_FREE)).toBeNull();
    const trailing = new Uint8Array(3 + wav({ seconds: 0.125 }).length);
    trailing.set(wav({ seconds: 0.125 }));
    expect(offlineFishRequest(trailing, FISH_STT_FREE)).toBeNull();
    const badRiff = wav({ seconds: 0.125 });
    new DataView(badRiff.buffer).setUint32(4, 1, true);
    expect(offlineFishRequest(badRiff, FISH_STT_FREE)).toBeNull();
  });

  test("normalizes documented text, seconds, reported zero cost and generation header without granting authority", () => {
    const json = JSON.stringify({ text: "  Synthetic harbor.  ", usage: { seconds: 0.125, total_tokens: 5, input_tokens: 3, output_tokens: 2, cost: 0 } });
    expect(offlineFishResponse(200, "application/json; charset=utf-8", "gen-synthetic", json)).toEqual({
      shapeMatched: true, dispatchAllowed: false, generationId: "gen-synthetic",
      text: "Synthetic harbor.", durationMs: 125, reportedCostUsd: 0
    });
  });

  test("refuses missing or nonzero cost, missing generation id, invalid duration and ambiguous responses", () => {
    const valid = { text: "Synthetic harbor.", usage: { seconds: 0.125, cost: 0 } };
    const refused = { shapeMatched: false, dispatchAllowed: false } as const;
    const check = (body: unknown) => offlineFishResponse(200, "application/json", "gen-synthetic", JSON.stringify(body));
    for (const body of [
      { text: valid.text }, { ...valid, usage: { seconds: 0.125 } },
      { ...valid, usage: { seconds: 0.125, cost: 0.0001 } },
      { ...valid, usage: { seconds: 0.125, cost: "0" } },
      { ...valid, usage: { seconds: 0.125, cost: -1 } },
      { ...valid, usage: { seconds: 2, cost: 0 } },
      { ...valid, usage: { seconds: 1.0001, cost: 0 } },
      { ...valid, usage: { cost: 0 } },
      { ...valid, text: "" }, { ...valid, error: { message: "Synthetic refusal" } }, null
    ]) expect(check(body)).toEqual(refused);
    const json = JSON.stringify(valid);
    expect(offlineFishResponse(200, "application/json", null, json)).toEqual(refused);
    expect(offlineFishResponse(200, "audio/wav", "gen-synthetic", json)).toEqual(refused);
    expect(offlineFishResponse(429, "application/json", "gen-synthetic", json)).toEqual(refused);
    expect(offlineFishResponse(200, "application/json", "gen-synthetic", "{")).toEqual(refused);
    expect(offlineFishResponse(200, "application/json", "gen-synthetic", " ".repeat(16_385))).toEqual(refused);
    const multiByte = JSON.stringify({ ...valid, padding: "航".repeat(6_000) });
    expect(multiByte.length).toBeLessThan(16_384);
    expect(new TextEncoder().encode(multiByte).byteLength).toBeGreaterThan(16_384);
    expect(offlineFishResponse(200, "application/json", "gen-synthetic", multiByte)).toEqual(refused);
  });
});
