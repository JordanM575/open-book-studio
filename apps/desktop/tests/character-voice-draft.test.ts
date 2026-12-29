import { describe, expect, test } from "bun:test";
import { bookChanges, mergeValue } from "@ai-book-studio/core/library/book-merge";
import type { Character } from "@ai-book-studio/core/schema";
import {
  beginCharacterVoiceVisit,
  draftCharacterVoice,
  type CharacterVoiceDraftResult
} from "@ai-book-studio/app/lib/character-voice-draft";

const device = { kind: "device", voiceURI: "local:fixture", localService: true } as const;
const provider = { kind: "provider", provider: "fixture-provider", model: "voice-model", voice: "narrator" } as const;
const otherProvider = { ...provider, voice: "other-voice" } as const;
const bookCharacter = (studioMetadata?: unknown): Character => ({
  id: "char_fixture001", name: "Writer", role: "Guide", description: "", motivations: "", notes: "",
  futureCharacterField: { value: "keep" },
  ...(studioMetadata === undefined ? {} : { studioMetadata })
});

function changed(result: CharacterVoiceDraftResult, character: Character): Character {
  if (result.state !== "changed") throw new Error("fixture requires an explicit draft change");
  return { ...character, ...result.patch };
}

describe("explicit portable character voice draft", () => {
  test("old characters remain unchanged until an explicit valid choice, and provider intent is exact", () => {
    const owner = {};
    const original = bookCharacter();
    const visit = beginCharacterVoiceVisit(owner, original);
    if (!visit) throw new Error("fixture visit missing");
    expect(draftCharacterVoice(visit, owner, original, { action: "clear" })).toEqual({ state: "unchanged" });
    expect(draftCharacterVoice(visit, owner, original, {
      action: "set", reference: { ...provider, connectionId: "conn_local_fixture" }
    })).toEqual({ state: "invalid-reference" });
    expect(draftCharacterVoice(visit, owner, original, {
      action: "set", reference: { ...provider, credential: "synthetic-secret", endpoint: "synthetic-endpoint" }
    })).toEqual({ state: "invalid-reference" });
    const result = draftCharacterVoice(visit, owner, original, { action: "set", reference: provider });
    expect(result).toEqual({ state: "changed", patch: { studioMetadata: { version: 1, voice: provider } } });
    const next = changed(result, original);
    expect(next.futureCharacterField).toEqual({ value: "keep" });
    expect(Object.hasOwn(original, "studioMetadata")).toBe(false);
  });

  test("retains unknown supported-envelope fields and exact tags through set and explicit clear", () => {
    const owner = {};
    const metadata = { version: 1, tags: [" Tag ", "Case"], voice: provider, future: { nested: ["keep"] } };
    const original = bookCharacter(metadata);
    const visit = beginCharacterVoiceVisit(owner, original);
    if (!visit) throw new Error("fixture visit missing");
    const newVoice = changed(draftCharacterVoice(visit, owner, original, {
      action: "set", reference: otherProvider
    }), original);
    expect(newVoice.studioMetadata).toEqual({ ...metadata, voice: otherProvider });
    expect(original.studioMetadata).toEqual(metadata);
    const updated = beginCharacterVoiceVisit(owner, newVoice);
    if (!updated) throw new Error("fixture visit missing");
    const cleared = changed(draftCharacterVoice(updated, owner, newVoice, { action: "clear" }), newVoice);
    expect(cleared.studioMetadata).toEqual({ version: 1, tags: metadata.tags, future: metadata.future });
    expect(cleared.futureCharacterField).toEqual(original.futureCharacterField);
    expect(draftCharacterVoice(updated, owner, newVoice, { action: "set", reference: otherProvider })).toEqual({ state: "unchanged" });
  });

  test("fresh device inventory must contain only one matching exact local URI", () => {
    const owner = {};
    const original = bookCharacter();
    const visit = beginCharacterVoiceVisit(owner, original);
    if (!visit) throw new Error("fixture visit missing");
    const intent = { action: "set", reference: device } as const;
    for (const choices of [
      [],
      [{ voiceURI: "local:other", localService: true }],
      [{ voiceURI: device.voiceURI, localService: false }],
      [{ voiceURI: device.voiceURI, localService: true }, { voiceURI: device.voiceURI, localService: false }],
      [{ voiceURI: device.voiceURI, localService: true }, { voiceURI: device.voiceURI, localService: true }]
    ]) {
      expect(draftCharacterVoice(visit, owner, original, intent, choices)).toEqual({ state: "device-unavailable" });
    }
    expect(draftCharacterVoice(visit, owner, original, intent, [device])).toEqual({
      state: "changed", patch: { studioMetadata: { version: 1, voice: device } }
    });
    expect(draftCharacterVoice(visit, owner, original, {
      action: "set", reference: { ...device, localService: false }
    }, [device])).toEqual({ state: "invalid-reference" });
  });

  test("retired profile visits, different characters, and changed voice intents cannot apply stale choices", () => {
    const owner = {};
    const original = bookCharacter({ version: 1, voice: provider });
    const visit = beginCharacterVoiceVisit(owner, original);
    if (!visit) throw new Error("fixture visit missing");
    const intent = { action: "set", reference: otherProvider } as const;
    expect(draftCharacterVoice(visit, {}, original, intent)).toEqual({ state: "stale-visit" });
    expect(draftCharacterVoice(visit, owner, { ...original, id: "char_fixture002" }, intent)).toEqual({ state: "stale-visit" });
    expect(draftCharacterVoice(visit, owner, bookCharacter({ version: 1, voice: device }), intent)).toEqual({ state: "stale-visit" });
    const oldA = bookCharacter({ version: 1, voice: provider });
    const freshOwner = {}; // A→B→A replaces the chooser/action owner even when the leaf matches again.
    const freshVisit = beginCharacterVoiceVisit(freshOwner, oldA);
    if (!freshVisit) throw new Error("fresh fixture visit missing");
    expect(draftCharacterVoice(visit, freshOwner, oldA, intent)).toEqual({ state: "stale-visit" });
    expect(draftCharacterVoice(freshVisit, freshOwner, oldA, intent).state).toBe("changed");
    const tagsChanged = bookCharacter({ version: 1, voice: provider, tags: ["New"] });
    expect(changed(draftCharacterVoice(visit, owner, tagsChanged, intent), tagsChanged).studioMetadata).toEqual({
      version: 1, voice: otherProvider, tags: ["New"]
    });
  });

  test("future and invalid metadata stay untouched; a current visit cannot overwrite a newly invalid envelope", () => {
    const owner = {};
    const valid = bookCharacter();
    const visit = beginCharacterVoiceVisit(owner, valid);
    if (!visit) throw new Error("fixture visit missing");
    for (const raw of [null, { version: 2, voice: provider }, { version: 1, voice: { ...provider, extra: true } }]) {
      const original = bookCharacter(raw);
      expect(beginCharacterVoiceVisit(owner, original)).toBeNull();
      expect(draftCharacterVoice(visit, owner, original, { action: "clear" })).toEqual({ state: "metadata-uneditable" });
      expect(draftCharacterVoice(visit, owner, original, { action: "set", reference: provider })).toEqual({ state: "metadata-uneditable" });
      expect(original.studioMetadata).toBe(raw);
    }
  });

  test("existing checked Notebook changes merge concurrent tags and keep the exact competing voice atomically", () => {
    const owner = {};
    const original = bookCharacter({ version: 1, voice: provider, tags: ["Old"], future: "keep" });
    const visit = beginCharacterVoiceVisit(owner, original);
    if (!visit) throw new Error("fixture visit missing");
    const edited = changed(draftCharacterVoice(visit, owner, original, {
      action: "set", reference: otherProvider
    }), original);
    const changes = bookChanges({ characters: [original] }, { characters: [edited] });
    expect(Object.keys(changes)).toEqual(["characters"]);
    const cast = changes.characters;
    if (!cast) throw new Error("fixture checked change missing");
    const theirs = bookCharacter({ version: 1, voice: provider, tags: ["New"], future: "keep" });
    const clean: string[] = [];
    const merged = mergeValue(cast.from, cast.to, [theirs], ["characters"], clean);
    expect(clean).toEqual([]);
    expect(merged.value).toEqual([bookCharacter({ version: 1, voice: otherProvider, tags: ["New"], future: "keep" })]);
    const competing = bookCharacter({ version: 1, voice: device, tags: ["New"], future: "keep" });
    const overlaps: string[] = [];
    const conflict = mergeValue(cast.from, cast.to, [competing], ["characters"], overlaps);
    expect(overlaps).toEqual(["characters.char_fixture001.studioMetadata.voice"]);
    expect(conflict.value).toEqual([competing]);
    expect(conflict.mine).toEqual([bookCharacter({ version: 1, voice: otherProvider, tags: ["New"], future: "keep" })]);
  });
});
