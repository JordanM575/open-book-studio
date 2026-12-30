import { describe, expect, test } from "bun:test";
import { DEFAULT_VOICE_PREFERENCES, type VoicePreferences } from "@ai-book-studio/core/providers/voice-preferences";
import { isRendererVoiceRequestId, VOICE_BUSY_KIND_MESSAGE } from "../src/main/voice-request";
import { hostFor, metaCredential, voiceFixture, runSpeaking, runTranscription, META_SELECTION } from "./support/voice-request-host";
import { SpeechService } from "../src/main/speech";
import { VoiceService } from "../src/main/voice";

/*
 * The host is the only place where a public, renderer-visible id exists. These tests pin down
 * minting, cancellation races, ownership and the pre-begin refusal paths. Nothing here reads a
 * real keychain, opens a socket or touches the microphone.
 */

const SPOKEN: VoicePreferences = {
  ...DEFAULT_VOICE_PREFERENCES,
  speaking: { connectionId: "conn_openai01", model: "gpt-4o-mini-tts", voice: "nova" }
};

const openAiProviders = {
  list: async () => [
    { id: "conn_openai01", provider: "openai" as const, label: "OpenAI", kind: "api-key" as const, createdAt: "2026-10-26T12:00:00.000Z" }
  ],
  credential: async (id: string) => {
    if (id !== "conn_openai01") throw new Error("no such connection");
    return {
      id,
      provider: "openai" as const,
      label: "OpenAI",
      kind: "api-key" as const,
      createdAt: "2026-10-26T12:00:00.000Z",
      secret: "synthetic-openai-key"
    };
  }
};

function openAiFixture() {
  return hostFor(openAiProviders, SPOKEN);
}

describe("VoiceRequestHost reservations", () => {
  test("mints monotonically increasing public ids and emits starting", () => {
    const fixture = hostFor(
      {
        list: async () => [],
        credential: async () => { throw new Error("no credential"); }
      },
      DEFAULT_VOICE_PREFERENCES
    );
    const first = fixture.host.reserve("stt", 1, 1);
    const second = fixture.host.reserve("tts", 2, 1);
    expect(first?.publicId).toBe(1);
    expect(second?.publicId).toBe(2);
    const starts = fixture.events.filter((view) => view.phase === "starting");
    expect(starts.map((view) => view.operationId)).toEqual([1, 2]);
    expect(starts.every((view) => view.charge.state === "pending")).toBe(true);
    expect(starts.every((view) => !("rendererRequestId" in view))).toBe(true);
  });

  test("correlates distinct pending renderer attempts and refuses malformed or retained duplicate ids without minting", async () => {
    const fixture = hostFor(
      {
        list: async () => [],
        credential: async () => { throw new Error("no credential"); }
      },
      DEFAULT_VOICE_PREFERENCES
    );
    const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const b = "bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb";
    for (const invalid of ["", a.toUpperCase(), `${a}\n`, a.replace("-4aaa-", "-1aaa-"), a.replace("-8aaa-", "-7aaa-")]) {
      expect(isRendererVoiceRequestId(invalid)).toBe(false);
      expect(fixture.host.reserve("tts", 1, 7, undefined, invalid)).toBeNull();
    }
    expect(isRendererVoiceRequestId(a)).toBe(true);
    expect(isRendererVoiceRequestId(null)).toBe(false);
    expect(fixture.events).toHaveLength(0);

    const first = fixture.host.reserve("tts", 1, 7, undefined, a);
    // Correlation is unique within the owning renderer, even across voice kinds.
    expect(fixture.host.reserve("stt", 1, 7, undefined, a)).toBeNull();
    const second = fixture.host.reserve("tts", 1, 7, undefined, b);
    const foreign = fixture.host.reserve("tts", 1, 8, undefined, a);
    if (!first || !second || !foreign) throw new Error("distinct renderer requests refused");
    expect([first.publicId, second.publicId, foreign.publicId]).toEqual([1, 2, 3]);
    expect(fixture.events.map((view) => [view.operationId, view.rendererRequestId])).toEqual([
      [1, a], [2, b], [3, a]
    ]);

    for (const reservation of [first, second, foreign]) {
      const begun = await fixture.host.begin(reservation);
      if (begun.ok) throw new Error("missing route admitted");
      expect(begun.status).toBe("refusal");
      expect(begun.receipt).toMatchObject({
        operationId: reservation.publicId, rendererRequestId: reservation.rendererRequestId, charge: { state: "none" }
      });
      expect(fixture.registry.ownerOf(reservation.publicId)).toBeNull();
      expect(fixture.host.operation(reservation.ownerWindowId, reservation.publicId)?.rendererRequestId).toBe(reservation.rendererRequestId);
      const other = reservation.ownerWindowId === 7 ? 8 : 7;
      expect(fixture.host.operation(other, reservation.publicId)).toBeNull();
      expect(fixture.host.cancel(other, reservation.publicId).accepted).toBe(false);
    }

    const priorEvents = fixture.events.length;
    expect(fixture.host.reserve("tts", 1, 7, undefined, a)).toBeNull();
    expect(fixture.host.reserve("tts", 1, 7, undefined, b)).toBeNull();
    expect(fixture.host.reserve("tts", 1, 8, undefined, a)).toBeNull();
    expect(fixture.events).toHaveLength(priorEvents);
    const legacy = fixture.host.reserve("tts", 1, 7);
    if (!legacy) throw new Error("legacy request refused");
    expect(legacy.publicId).toBe(4);
    expect(fixture.events.at(-1)).not.toHaveProperty("rendererRequestId");
    expect(fixture.host.cancel(7, legacy.publicId).released).toBe(true);

    const cancelledId = "eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee";
    const cancelled = fixture.host.reserve("tts", 1, 7, undefined, cancelledId);
    if (!cancelled) throw new Error("cancel fixture refused");
    expect(fixture.host.cancel(8, cancelled.publicId).accepted).toBe(false);
    expect(fixture.host.cancel(7, cancelled.publicId).released).toBe(true);
    const stopped = await fixture.host.begin(cancelled);
    if (stopped.ok) throw new Error("cancelled request was admitted");
    expect(stopped.status).toBe("cancellation");
    expect(stopped.receipt).toMatchObject({
      operationId: cancelled.publicId, rendererRequestId: cancelledId, charge: { state: "none" }
    });
    // Keep the existing pre-resolution cancellation policy: no retired queryable view.
    expect(fixture.host.operation(7, cancelled.publicId)).toBeNull();
  });

  test("a correlated speech invoke receipt and host notices retain the same id through binding and settlement", async () => {
    const fixture = openAiFixture();
    const rendererRequestId = "cccccccc-cccc-4ccc-accc-cccccccccccc";
    let fetches = 0;
    const speech = new SpeechService(
      openAiProviders as never,
      (async () => {
        fetches++;
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/mpeg" } });
      }) as unknown as typeof fetch
    );
    const reservation = fixture.host.reserve("tts", 1, 7, undefined, rendererRequestId);
    if (!reservation) throw new Error("reserve refused");
    const begun = await fixture.host.begin(reservation);
    if (!begun.ok) throw new Error("begin refused");
    expect(fixture.registry.view(reservation.publicId)?.rendererRequestId).toBe(rendererRequestId);
    expect(fixture.registry.hasRendererRequestId(7, rendererRequestId)).toBe(true);
    expect(fixture.registry.hasRendererRequestId(8, rendererRequestId)).toBe(false);
    expect(fixture.host.reserve("tts", 1, 7, undefined, rendererRequestId)).toBeNull();
    const outcome = await speech.speak({ text: "Hello." }, begun.scope);
    if (outcome.status !== "success") throw new Error("synthetic speech refused");
    expect(fetches).toBe(1);
    expect(outcome.receipt).toMatchObject({ operationId: reservation.publicId, rendererRequestId, status: "success" });
    fixture.host.emitSettled(7, outcome.receipt);
    expect(fixture.events.map((view) => view.phase)).toEqual(["starting", "in-flight", "settled"]);
    expect(fixture.events.every((view) => view.operationId === reservation.publicId && view.rendererRequestId === rendererRequestId)).toBe(true);
    expect(fixture.host.operation(8, reservation.publicId)).toBeNull();
    expect(fixture.host.cancel(8, reservation.publicId).accepted).toBe(false);
    expect(fixture.host.operation(7, reservation.publicId)?.rendererRequestId).toBe(rendererRequestId);
    const priorEvents = fixture.events.length;
    expect(fixture.host.reserve("stt", 1, 7, undefined, rendererRequestId)).toBeNull();
    expect(fixture.events).toHaveLength(priorEvents);
  });

  test("caps concurrent reservations at eight and mints nothing past the cap", () => {
    const fixture = hostFor(
      {
        list: async () => [],
        credential: async () => { throw new Error("no credential"); }
      },
      DEFAULT_VOICE_PREFERENCES
    );
    const made = Array.from({ length: 9 }, () => fixture.host.reserve("stt", 1, 1));
    expect(made.filter(Boolean)).toHaveLength(8);
    expect(made[8]).toBeNull();
    expect(fixture.host.operation(1, 1 + 8)).toBeNull();
  });

  test("a reservation cancelled before resolution sends nothing and leaves no view behind", async () => {
    const fixture = voiceFixture({
      fetchImpl: (async () => {
        throw new Error("must not fetch");
      }) as unknown as typeof fetch
    });
    const reservation = fixture.host.reserve("stt", 1, 1, { ...META_SELECTION });
    if (!reservation) throw new Error("reserve refused");
    const cancel = fixture.host.cancel(1, reservation.publicId, "Stop.");
    expect(cancel).toEqual({ operationId: reservation.publicId, accepted: true, abortedLocally: false, released: true });

    const begun = await fixture.host.begin(reservation);
    expect(begun.ok).toBe(false);
    if (!begun.ok) {
      expect(begun.status).toBe("cancellation");
      expect(begun.receipt?.status).toBe("cancellation");
      expect(begun.receipt?.charge).toEqual({ state: "none" });
    }
    expect(fixture.events.some((view) => view.phase === "starting")).toBe(true);
    expect(fixture.registry.accounting().slots.stt).toBeNull();
    expect(fixture.registry.accounting().receipts).toHaveLength(0);
    expect(fixture.host.operation(1, reservation.publicId)).toBeNull();
  });

  test("a foreign window cannot cancel or read another window's reservation", async () => {
    const fixture = voiceFixture({
      fetchImpl: (async () => {
        throw new Error("must not fetch");
      }) as unknown as typeof fetch
    });
    const reservation = fixture.host.reserve("stt", 1, 1, { ...META_SELECTION });
    if (!reservation) throw new Error("reserve refused");

    expect(fixture.host.operation(2, reservation.publicId)).toBeNull();
    const foreign = fixture.host.cancel(2, reservation.publicId, "Stop.");
    expect(foreign).toEqual({ operationId: reservation.publicId, accepted: false, abortedLocally: false, released: false });
    // Still alive for the owner: cancel works and settles locally.
    const own = fixture.host.cancel(1, reservation.publicId, "Stop.");
    expect(own.accepted).toBe(true);
    expect(own.released).toBe(true);
  });

  test("a resolution refusal is minted, visible and charge-free", async () => {
    const fixture = voiceFixture({
      stored: [metaCredential({ id: "conn_meta0000001" })],
      preferences: {
        ...DEFAULT_VOICE_PREFERENCES,
        transcription: { connectionId: "conn_gone0000001", model: "muse-voice-transcribe-1.0" }
      },
      fetchImpl: (async () => {
        throw new Error("must not fetch");
      }) as unknown as typeof fetch
    });
    const outcome = await runTranscription(fixture.host, fixture.service, {
      audio: new Uint8Array([1, 2, 3]),
      expectedSelection: { connectionId: "conn_gone0000001", model: "muse-voice-transcribe-1.0" }
    });
    expect(outcome.status).toBe("refusal");
    if (outcome.status === "refusal") {
      expect(outcome.message).toMatch(/unavailable/i);
      expect(outcome.receipt).not.toBeNull();
      expect(outcome.receipt?.charge).toEqual({ state: "none" });
      const id = outcome.receipt?.operationId ?? -1;
      // Pre-ledger refusals have no registry binding; the retired view must retain its owner.
      expect(fixture.registry.ownerOf(id)).toBeNull();
      const seen = fixture.host.operation(1, id);
      if (!seen) throw new Error("owned refusal missing");
      expect(seen.status).toBe("refusal");
      const eventCount = fixture.events.length;
      expect(fixture.host.operation(2, id)).toBeNull();
      expect(fixture.host.cancel(2, id)).toEqual({
        operationId: id, accepted: false, abortedLocally: false, released: false
      });
      expect(fixture.events).toHaveLength(eventCount);
      // Neither foreign read nor cancel may mint a revision or retire the owner's receipt.
      expect(fixture.host.operation(1, id)).toEqual({ ...seen, viewRevision: seen.viewRevision + 1 });
    }
  });

  test("ambiguous saved voice IDs refuse before reading a credential for either route", async () => {
    const speaking = (await openAiProviders.list())[0];
    if (!speaking) throw new Error("Missing synthetic speaking record");
    const transcription = { id: META_SELECTION.connectionId, provider: "meta" as const, label: "Meta",
      kind: "api-key" as const, createdAt: speaking.createdAt };
    let credentialReads = 0;
    for (const kind of ["stt", "tts"] as const) {
      const selected = kind === "stt" ? transcription : speaking;
      for (const duplicate of [selected, { ...selected, provider: "openrouter" as const }]) {
        const fixture = hostFor({
          list: async () => [selected, duplicate],
          credential: async () => {
            credentialReads += 1;
            throw new Error("An ambiguous record must not resolve a credential");
          }
        }, { ...SPOKEN, transcription: { ...META_SELECTION } });
        const reservation = fixture.host.reserve(kind, 1, 1, kind === "stt" ? META_SELECTION : undefined);
        if (!reservation) throw new Error("Expected synthetic reservation");
        const begun = await fixture.host.begin(reservation);
        expect(begun.ok).toBe(false);
        if (begun.ok) throw new Error("Ambiguous route was admitted");
        expect(begun.status).toBe("refusal");
        expect(begun.message).toBe("The saved voice connection has inconsistent local records. Choose another in Settings.");
        expect(begun.receipt?.dispatchedChunks).toBe(0);
        expect(begun.receipt?.charge).toEqual({ state: "none" });
      }
    }
    expect(credentialReads).toBe(0);
  });

  test("an unrelated duplicate does not hide a unique saved route, but a duplicate before speech dispatch refuses", async () => {
    const selected = (await openAiProviders.list())[0];
    if (!selected) throw new Error("Missing synthetic speaking record");
    const unrelated = { ...selected, id: "conn_unrelated01" };
    const conflicting = { ...selected, provider: "openrouter" as const };
    const rows: Array<Awaited<ReturnType<typeof openAiProviders.list>>[number] | typeof conflicting> = [
      selected, unrelated, { ...unrelated, label: "Other synthetic record" }
    ];
    let credentialReads = 0, fetches = 0;
    const providers = {
      list: async () => rows,
      credential: async (id: string) => {
        credentialReads += 1;
        return openAiProviders.credential(id);
      }
    };
    const fixture = hostFor(providers, SPOKEN);
    const reservation = fixture.host.reserve("tts", 1, 1);
    if (!reservation) throw new Error("Expected synthetic reservation");
    const begun = await fixture.host.begin(reservation);
    if (!begun.ok) throw new Error("Unique selected route must be admitted");
    const current = await begun.scope.recheck();
    expect(current.route.connectionId).toBe(selected.id);
    expect(current.route.provider).toBe("openai");
    expect(current.route.model).toBe("gpt-4o-mini-tts");
    expect(current.route.voice).toBe("nova");
    expect(credentialReads).toBe(1);
    rows.push(conflicting);
    const speech = new SpeechService(
      providers as never,
      (async () => {
        fetches += 1;
        throw new Error("An ambiguous record must not dispatch");
      }) as unknown as typeof fetch
    );
    const outcome = await speech.speak({ text: "Synthetic text." }, begun.scope);
    expect(outcome.status).toBe("refusal");
    if (outcome.status !== "refusal") throw new Error("Ambiguous route was not refused");
    expect(outcome.message).toBe("The saved voice connection has inconsistent local records. Choose another in Settings.");
    expect(outcome.receipt?.dispatchedChunks).toBe(0);
    expect(outcome.receipt?.charge).toEqual({ state: "none" });
    expect(credentialReads).toBe(1);
    expect(fetches).toBe(0);
  });

  test("a duplicate selected transcription record after admission refuses actual synthetic dispatch", async () => {
    const stored = metaCredential();
    const selected = { id: stored.id, provider: stored.provider, label: stored.label, kind: stored.kind, createdAt: stored.createdAt };
    const unrelated = { ...selected, id: "conn_unrelated02" };
    const rows = [selected, unrelated, { ...unrelated, label: "Other synthetic record" }];
    let credentialReads = 0, fetches = 0;
    const providers = {
      list: async () => rows,
      credential: async (id: string) => {
        credentialReads += 1;
        if (id !== selected.id) throw new Error("Unexpected synthetic route");
        return stored;
      }
    };
    const fixture = hostFor(providers, { ...DEFAULT_VOICE_PREFERENCES, transcription: { ...META_SELECTION } });
    const reservation = fixture.host.reserve("stt", 1, 1, META_SELECTION);
    if (!reservation) throw new Error("Expected synthetic reservation");
    const begun = await fixture.host.begin(reservation);
    if (!begun.ok) throw new Error("Unique selected transcription route must be admitted");
    const current = await begun.scope.recheck();
    expect(current.route.connectionId).toBe(selected.id);
    expect(current.route.provider).toBe("meta");
    expect(current.route.model).toBe(META_SELECTION.model);
    expect(current.route.voice).toBeNull();
    expect(credentialReads).toBe(1);
    // Even an identical second row is ambiguous; no provider or setting is changed.
    rows.push(selected);
    const voice = new VoiceService(
      providers as never,
      (async () => {
        fetches += 1;
        throw new Error("An ambiguous record must not dispatch");
      }) as unknown as typeof fetch
    );
    const outcome = await voice.transcribe({ audio: wav() }, begun.scope);
    expect(outcome.status).toBe("refusal");
    if (outcome.status !== "refusal") throw new Error("Ambiguous transcription route was not refused");
    expect(outcome.message).toBe("The saved voice connection has inconsistent local records. Choose another in Settings.");
    expect(outcome.receipt?.dispatchedChunks).toBe(0);
    expect(outcome.receipt?.charge).toEqual({ state: "none" });
    expect(credentialReads).toBe(1);
    expect(fetches).toBe(0);
  });

  test("the speaking route never substitutes another connection", async () => {
    const fixture = openAiFixture();
    const speech = new SpeechService(
      openAiProviders as never,
      (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/mpeg" } })) as unknown as typeof fetch
    );
    const outcome = await runSpeaking(fixture.host, speech, "Hello.");
    expect(outcome.status).toBe("success");
    expect(fixture.events.every((view) => view.connectionLabel === "" || view.connectionLabel === "OpenAI")).toBe(true);
    expect(fixture.events.at(-1)?.connectionLabel).toBe("OpenAI");
  });
});

describe("VoiceRequestHost route pinning", () => {
  test("the destination is a non-secret hash and the view never carries a URL", async () => {
    const fixture = voiceFixture({
      fetchImpl: (async () => Response.json({ transcript: "Words.", turns: [] })) as unknown as typeof fetch
    });
    const outcome = await runTranscription(fixture.host, fixture.service, {
      audio: wav(),
      expectedSelection: { ...META_SELECTION }
    });
    expect(outcome.status).toBe("success");
    if (outcome.status !== "success") return;
    expect(outcome.receipt.connectionLabel).toBe("Meta");
    expect(JSON.stringify(outcome.receipt)).not.toContain("https://");
    expect(JSON.stringify(outcome.receipt)).not.toContain("api.meta.ai");
  });

  test("the pinned destination changes with the base URL but never appears in the view", async () => {
    const first = voiceFixture({
      fetchImpl: (async () => Response.json({ transcript: "Words.", turns: [] })) as unknown as typeof fetch
    });
    const second = voiceFixture({
      stored: [metaCredential({ metadata: { baseUrl: "https://api.meta.ai/v2" } })],
      fetchImpl: (async () => Response.json({ transcript: "Words.", turns: [] })) as unknown as typeof fetch
    });
    const reservationA = first.host.reserve("stt", 1, 1, { ...META_SELECTION });
    const reservationB = second.host.reserve("stt", 1, 1, { ...META_SELECTION });
    const begunA = await first.host.begin(reservationA!);
    const begunB = await second.host.begin(reservationB!);
    if (!begunA.ok || !begunB.ok) throw new Error("begin refused");
    const routeA = (begunA.scope as unknown as { pinned: { route: { destination: string } } }).pinned.route;
    const routeB = (begunB.scope as unknown as { pinned: { route: { destination: string } } }).pinned.route;
    expect(routeA.destination).toMatch(/^endpoint:[0-9a-f]{16}$/);
    expect(routeB.destination).toMatch(/^endpoint:[0-9a-f]{16}$/);
    expect(routeA.destination).not.toBe(routeB.destination);
  });

  test("a voice-settings write between reservation and dispatch refuses with zero fetch", async () => {
    let fetches = 0;
    const fixture = voiceFixture({
      fetchImpl: (async () => {
        fetches += 1;
        return Response.json({ text: "never", turns: [] });
      }) as unknown as typeof fetch
    });
    const reservation = fixture.host.reserve("stt", 1, 1, { ...META_SELECTION });
    if (!reservation) throw new Error("reserve refused");
    const begun = await fixture.host.begin(reservation);
    if (!begun.ok) throw new Error("begin refused");
    // Author saves any voice setting between resolution and dispatch.
    fixture.routes.bump();
    const outcome = await fixture.service.transcribe({ audio: wav() }, begun.scope);
    expect(outcome.status).toBe("refusal");
    expect(fetches).toBe(0);
  });

  test("a busy kind refuses instead of overlapping an uncertain request", async () => {
    const fixture = openAiFixture();
    const firstReservation = fixture.host.reserve("tts", 1, 1);
    if (!firstReservation) throw new Error("reserve refused");
    const firstBegin = fixture.host.begin(firstReservation);
    const second = fixture.host.reserve("tts", 1, 1);
    if (!second) throw new Error("reserve refused");
    const first = await firstBegin;
    if (!first.ok) throw new Error("first begin refused");
    const secondBegin = await fixture.host.begin(second);
    expect(secondBegin.ok).toBe(false);
    if (!secondBegin.ok) {
      expect(secondBegin.status).toBe("refusal");
      expect(secondBegin.message).toBe(VOICE_BUSY_KIND_MESSAGE);
      expect(secondBegin.receipt?.charge).toEqual({ state: "none" });
      expect(fixture.registry.ownerOf(second.publicId)).toBeNull();
      expect(fixture.host.operation(2, second.publicId)).toBeNull();
      expect(fixture.host.operation(1, second.publicId)?.status).toBe("refusal");
    }
  });

  test("a foreign sender cannot read or cancel through the host", async () => {
    const fixture = openAiFixture();
    const reservation = fixture.host.reserve("tts", 1, 7);
    if (!reservation) throw new Error("reserve refused");
    expect(fixture.host.operation(8, reservation.publicId)).toBeNull();
    const cancelled = fixture.host.cancel(8, reservation.publicId);
    expect(cancelled.accepted).toBe(false);
    const own = fixture.host.cancel(7, reservation.publicId);
    expect(own.accepted).toBe(true);
  });
});

function wav(): Uint8Array {
  const sampleRate = 16_000;
  const dataBytes = sampleRate * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 36 + dataBytes, true);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  bytes.set([0x66, 0x6d, 0x74, 0x20], 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36);
  view.setUint32(40, dataBytes, true);
  return bytes;
}
