import { describe, expect, test } from "bun:test";
import { portableVoiceNotice, resolvePortableVoice, type LocalVoiceChoice, type LocalVoiceRemap } from "../src/providers/portable-voice-resolver";
import { bookStudioMetadataSchema, characterStudioMetadataSchema, chapterStudioMetadataSchema, type PortableVoiceReference } from "../src/portable-metadata";

const narrator: PortableVoiceReference = {
  kind: "provider", provider: "openrouter", model: "exact/model", voice: "exact-voice"
};
const character: PortableVoiceReference = { kind: "device", voiceURI: "device-a:voice-7", localService: true };

const providerA: LocalVoiceChoice = {
  ...narrator, connectionId: "conn_deviceA01", credentialPresent: true
};
const deviceA: LocalVoiceChoice & { name: string } = { ...character, name: "Narrator" };
const deviceB: LocalVoiceChoice & { name: string } = {
  kind: "device", voiceURI: "device-b:voice-7", localService: true, name: "Narrator"
};

describe("portable voice resolution", () => {
  test("two devices preserve narrator, character and hidden cue identity without substituting voices", () => {
    const book = bookStudioMetadataSchema.parse({ version: 1, narrator });
    const person = characterStudioMetadataSchema.parse({ version: 1, voice: character });
    const chapter = chapterStudioMetadataSchema.parse({
      version: 1,
      narration: [{ id: "cue_stable001", speaker: { kind: "character", characterId: "char_stable001" }, text: "A synthetic narration cue." }]
    });
    const synced = { book, person, characterId: "char_stable001", chapter };
    const before = JSON.stringify(synced);
    const explicitA: LocalVoiceRemap = { intended: narrator, target: narrator, connectionId: providerA.connectionId };
    expect(resolvePortableVoice(synced.book.narrator, [providerA, deviceA])).toMatchObject({ state: "remap-required" });
    expect(resolvePortableVoice(synced.book.narrator, [providerA, deviceA], explicitA)).toMatchObject({
      state: "ready", choice: providerA, remapped: false
    });
    expect(resolvePortableVoice(synced.person.voice, [providerA, deviceA])).toMatchObject({ state: "ready", choice: deviceA });
    const narratorOnB = resolvePortableVoice(synced.book.narrator, [deviceB]);
    expect(resolvePortableVoice(synced.book.narrator, [deviceB], explicitA).state).toBe("remap-unavailable");
    const characterOnB = resolvePortableVoice(synced.person.voice, [deviceB]);
    expect(narratorOnB.state).toBe("provider-unavailable");
    expect(characterOnB.state).toBe("voice-unavailable");
    expect(portableVoiceNotice(characterOnB)).toContain("original voice is kept");
    // The resolver accepts data only. An adapter may dispatch only after ready + explicit action.
    const playback: LocalVoiceChoice[] = [];
    for (const result of [narratorOnB, characterOnB]) {
      if (result.state === "ready") playback.push(result.choice);
    }
    expect(playback).toEqual([]);
    expect(JSON.stringify(synced)).toBe(before);
    expect(synced.chapter.narration?.[0]?.speaker).toEqual({ kind: "character", characterId: synced.characterId });
  });

  test("missing local credential or provider never selects a different connection", () => {
    expect(resolvePortableVoice(undefined, []).state).toBe("not-configured");
    const noCredential: LocalVoiceChoice = { ...providerA, credentialPresent: false };
    const otherProvider: LocalVoiceChoice = { ...providerA, provider: "openai", connectionId: "conn_deviceB01" };
    expect(resolvePortableVoice(narrator, [noCredential, otherProvider]).state).toBe("credential-unavailable");
    expect(resolvePortableVoice(narrator, [otherProvider]).state).toBe("provider-unavailable");
    expect(resolvePortableVoice({ ...narrator, provider: "retired-provider" }, [providerA]).state).toBe("provider-unavailable");
    const differentVoice: LocalVoiceChoice = { ...providerA, voice: "other-voice" };
    expect(resolvePortableVoice(narrator, [differentVoice]).state).toBe("voice-unavailable");
    const binding: LocalVoiceRemap = { intended: narrator, target: narrator, connectionId: providerA.connectionId };
    expect(resolvePortableVoice(narrator, [noCredential, otherProvider], binding).state).toBe("remap-unavailable");
  });

  test("duplicate or contradictory local identities refuse in either order instead of selecting the first match", () => {
    const providerBinding: LocalVoiceRemap = { intended: narrator, target: narrator, connectionId: providerA.connectionId };
    const unavailableProvider: LocalVoiceChoice = { ...providerA, credentialPresent: false };
    const target: PortableVoiceReference = { kind: "device", voiceURI: deviceB.voiceURI, localService: true };
    const deviceBinding: LocalVoiceRemap = { intended: character, target };
    const remoteDevice: LocalVoiceChoice = { ...deviceB, localService: false };
    for (const catalog of [[providerA, unavailableProvider], [unavailableProvider, providerA], [providerA, providerA]]) {
      expect(resolvePortableVoice(narrator, catalog).state).toBe("catalog-ambiguous");
      expect(resolvePortableVoice(narrator, catalog, providerBinding).state).toBe("catalog-ambiguous");
    }
    for (const catalog of [[deviceB, remoteDevice], [remoteDevice, deviceB], [deviceB, deviceB]]) {
      const result = resolvePortableVoice(target, catalog);
      expect(result).toEqual({ state: "catalog-ambiguous", intended: target });
      expect(portableVoiceNotice(result)).toContain("original voice is kept");
      expect(resolvePortableVoice(character, catalog, deviceBinding).state).toBe("catalog-ambiguous");
    }
    const otherConnection: LocalVoiceChoice = { ...providerA, connectionId: "conn_deviceB01" };
    const distinct = [providerA, otherConnection];
    expect(resolvePortableVoice(narrator, distinct).state).toBe("remap-required");
    expect(resolvePortableVoice(narrator, distinct, providerBinding)).toMatchObject({
      state: "ready", choice: providerA
    });
  });

  test("a local remap is explicit, exact, and revalidated after catalog changes", () => {
    const target: PortableVoiceReference = { kind: "device", voiceURI: deviceB.voiceURI, localService: true };
    const localRemap: LocalVoiceRemap = { intended: character, target };
    const result = resolvePortableVoice(character, [deviceB], localRemap);
    expect(result).toMatchObject({ state: "ready", intended: character, choice: deviceB, remapped: true });
    expect(portableVoiceNotice(result)).toContain("original voice is kept");
    // The picker saw a local voice; its fresh capability no longer qualifies at confirmation.
    const changed: LocalVoiceChoice = { ...deviceB, localService: false };
    expect(resolvePortableVoice(character, [changed], localRemap).state).toBe("remap-unavailable");
    expect(resolvePortableVoice(character, [changed]).state).toBe("voice-unavailable");
    const otherIntent: PortableVoiceReference = { kind: "device", voiceURI: "device-a:other", localService: true };
    expect(resolvePortableVoice(otherIntent, [deviceB], localRemap).state).toBe("voice-unavailable");
    expect(character.voiceURI).toBe("device-a:voice-7");
    expect(narrator.voice).toBe("exact-voice");
  });
});
