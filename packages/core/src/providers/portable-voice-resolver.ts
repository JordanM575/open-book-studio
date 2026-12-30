import type { PortableVoiceReference } from "../portable-metadata";

export type LocalVoiceChoice =
  | { readonly kind: "provider"; readonly connectionId: string; readonly provider: string; readonly model: string; readonly voice: string; readonly credentialPresent: boolean }
  | { readonly kind: "device"; readonly voiceURI: string; readonly localService: boolean };

/** A local-only mapping explicitly confirmed for this exact original intent. */
export interface LocalVoiceRemap {
  readonly intended: PortableVoiceReference;
  readonly target: PortableVoiceReference;
  readonly connectionId?: string;
}

export type VoiceResolution =
  | { readonly state: "not-configured" }
  /** Ready is a local metadata match only; not permission to speak or dispatch. */
  | { readonly state: "ready"; readonly intended: PortableVoiceReference; readonly choice: LocalVoiceChoice; readonly remapped: boolean }
  | { readonly state: "remap-required" | "provider-unavailable" | "credential-unavailable" | "voice-unavailable" | "remap-unavailable" | "catalog-ambiguous"; readonly intended: PortableVoiceReference };

function sameIntent(left: PortableVoiceReference, right: PortableVoiceReference): boolean {
  if (left.kind === "provider" && right.kind === "provider") {
    return left.provider === right.provider && left.model === right.model && left.voice === right.voice;
  }
  return left.kind === "device" && right.kind === "device" &&
    left.voiceURI === right.voiceURI && left.localService === true && right.localService === true;
}

type AvailableChoice =
  | { readonly state: "available"; readonly choice: LocalVoiceChoice }
  | { readonly state: "unavailable" | "ambiguous" };

/** One local connection identity has one provider and credential presence. Multiple
 * model/voice rows are legitimate only while those connection facts agree. */
function conflictingProviderConnections(catalog: readonly LocalVoiceChoice[]): Set<string> {
  const observed = new Map<string, Extract<LocalVoiceChoice, { kind: "provider" }>>();
  const conflicts = new Set<string>();
  for (const entry of catalog) {
    if (entry.kind !== "provider") continue;
    const prior = observed.get(entry.connectionId);
    if (!prior) observed.set(entry.connectionId, entry);
    else if (prior.provider !== entry.provider || prior.credentialPresent !== entry.credentialPresent) {
      conflicts.add(entry.connectionId);
    }
  }
  return conflicts;
}

/** Duplicate records for one local identity cannot prove which capability is authoritative. */
function availableChoice(
  target: PortableVoiceReference,
  catalog: readonly LocalVoiceChoice[],
  connectionId?: string
): AvailableChoice {
  if (target.kind === "device" && target.localService !== true) return { state: "unavailable" };
  const matches = catalog.filter((entry) => target.kind === "device"
    ? entry.kind === "device" && entry.voiceURI === target.voiceURI
    : entry.kind === "provider" && !!connectionId && entry.connectionId === connectionId &&
      entry.provider === target.provider && entry.model === target.model && entry.voice === target.voice);
  if (matches.length > 1) return { state: "ambiguous" };
  const choice = matches[0];
  if (!choice) return { state: "unavailable" };
  if (choice.kind === "provider" && conflictingProviderConnections(catalog).has(choice.connectionId)) return { state: "ambiguous" };
  if (choice.kind === "device" ? choice.localService === true : choice.credentialPresent === true) {
    return { state: "available", choice };
  }
  return { state: "unavailable" };
}

/** Resolve metadata only. Never select a provider connection implicitly, never call speech or change intent. */
export function resolvePortableVoice(
  intended: PortableVoiceReference | undefined,
  catalog: readonly LocalVoiceChoice[],
  remap?: LocalVoiceRemap
): VoiceResolution {
  if (!intended) return { state: "not-configured" };
  if (remap && sameIntent(intended, remap.intended)) {
    const choice = availableChoice(remap.target, catalog, remap.connectionId);
    if (choice.state === "ambiguous") return { state: "catalog-ambiguous", intended };
    return choice.state === "available"
      ? { state: "ready", intended, choice: choice.choice, remapped: !sameIntent(intended, remap.target) }
      : { state: "remap-unavailable", intended };
  }
  const choice = availableChoice(intended, catalog);
  if (choice.state === "ambiguous") return { state: "catalog-ambiguous", intended };
  if (choice.state === "available") return { state: "ready", intended, choice: choice.choice, remapped: false };
  if (intended.kind === "device") return { state: "voice-unavailable", intended };
  const provider = catalog.filter((entry) => entry.kind === "provider" && entry.provider === intended.provider);
  if (provider.length === 0) return { state: "provider-unavailable", intended };
  const exact = provider.filter((entry) => entry.kind === "provider" && entry.model === intended.model && entry.voice === intended.voice);
  if (exact.length === 0) return { state: "voice-unavailable", intended };
  const connections = new Set<string>();
  const conflicts = conflictingProviderConnections(catalog);
  for (const entry of exact) {
    if (entry.kind !== "provider") continue;
    if (connections.has(entry.connectionId) || conflicts.has(entry.connectionId)) return { state: "catalog-ambiguous", intended };
    connections.add(entry.connectionId);
  }
  if (!exact.some((entry) => entry.kind === "provider" && entry.credentialPresent === true)) {
    return { state: "credential-unavailable", intended };
  }
  return { state: "remap-required", intended };
}

/** Human-readable, non-secret notice. The chooser may change only the device-local mapping. */
export function portableVoiceNotice(resolution: VoiceResolution): string | null {
  switch (resolution.state) {
    case "not-configured":
      return null;
    case "ready":
      return resolution.remapped ? "Using a voice chosen for this device. The book's original voice is kept." : null;
    case "provider-unavailable":
      return "This book's speaking provider is not connected on this device. Its original voice is kept. Connect the provider or choose a voice for this device.";
    case "credential-unavailable":
      return "This book's voice needs a local connection credential. Its original voice is kept. Reconnect or choose a voice for this device.";
    case "voice-unavailable":
      return "This book's intended voice is not available on this device. Its original voice is kept. Choose a voice for this device.";
    case "remap-required":
      return "Choose a local connection for this book's intended voice before speaking. Nothing has been sent.";
    case "remap-unavailable":
      return "The voice chosen for this device is no longer available. The book's original voice is kept. Choose again.";
    case "catalog-ambiguous":
      return "This device reports duplicate or inconsistent records for the voice. Its availability cannot be verified. The book's original voice is kept. Refresh the choices before speaking.";
  }
}
