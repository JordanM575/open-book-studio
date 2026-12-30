import { useLayoutEffect, useRef, useState } from "react";
import { readBookStudioMetadata, readCharacterStudioMetadata, type PortableVoiceReference } from "@ai-book-studio/core/portable-metadata";

interface Props {
  scope: "narrator" | "character";
  metadata: unknown;
  browserBuild: boolean;
}

type BrowserDeviceVoiceState = "unverified" | "listed-local" | "not-uniquely-local";
type BrowserDeviceVoiceReceipt = {
  readonly metadata: unknown;
  readonly scope: Props["scope"];
  readonly uri: string;
  readonly bridge: typeof window.studio;
  readonly synthesis: SpeechSynthesis;
  readonly state: BrowserDeviceVoiceState;
};

function currentBrowserBridge(): typeof window.studio | null {
  try {
    const bridge = window.studio;
    return bridge?.platform === "web" ? bridge : null;
  } catch {
    return null;
  }
}

function sameBrowserInventory(bridge: typeof window.studio, synthesis: SpeechSynthesis): boolean {
  try {
    return currentBrowserBridge() === bridge && window.speechSynthesis === synthesis;
  } catch {
    return false;
  }
}

/** Browser-native metadata only. Do not infer an empty initial catalogue is a missing voice. */
function inspectBrowserDeviceVoice(synthesis: SpeechSynthesis, uri: string): BrowserDeviceVoiceState {
  try {
    const voices = synthesis.getVoices();
    if (!Array.isArray(voices)) return "unverified";
    const length = voices.length;
    if (!Number.isSafeInteger(length) || length < 1 || length > 512) return "unverified";
    let matches = 0;
    let local = false;
    for (let index = 0; index < length; index++) {
      const voice = voices[index];
      if (!voice) return "unverified";
      const voiceURI = voice.voiceURI;
      const localService = voice.localService;
      if (typeof voiceURI !== "string" || voiceURI.length < 1 || voiceURI.length > 2048 ||
          typeof localService !== "boolean") return "unverified";
      if (voiceURI === uri) {
        matches++;
        local = localService;
      }
    }
    if (voices.length !== length) return "unverified";
    return matches === 1 && local ? "listed-local" : "not-uniquely-local";
  } catch {
    return "unverified";
  }
}

/** Only the current browser build has this catalogue source. Native bridge availability is not inferred. */
function BrowserDeviceVoiceAvailability({ scope, metadata, uri }: Pick<Props, "scope" | "metadata"> & { uri: string }) {
  const bridge = currentBrowserBridge();
  const [receipt, setReceipt] = useState<BrowserDeviceVoiceReceipt | null>(null);
  const currentOwner = useRef<{ check: () => void } | null>(null);
  useLayoutEffect(() => {
    setReceipt(null);
    if (!bridge) return;
    let live = true;
    let subscribed = false;
    let synthesis: SpeechSynthesis | undefined;
    const retire = () => {
      if (!live) return;
      live = false;
      if (currentOwner.current === owner) currentOwner.current = null;
      if (subscribed) {
        subscribed = false;
        try { synthesis?.removeEventListener("voiceschanged", refresh); } catch { /* retired source */ }
      }
    };
    const check = () => {
      if (!live) return;
      if (!synthesis || !sameBrowserInventory(bridge, synthesis)) {
        retire();
        setReceipt(null);
      }
    };
    const owner = { check };
    const refresh = () => {
      if (!live) return;
      check();
      const source = synthesis;
      if (!live || !source) return;
      const state = inspectBrowserDeviceVoice(source, uri);
      check();
      if (live) setReceipt({ metadata, scope, uri, bridge, synthesis: source, state });
    };
    try {
      synthesis = window.speechSynthesis;
      if (synthesis) {
        currentOwner.current = owner;
        // Mark before adding, so a partially successful subscription is also retired.
        subscribed = true;
        synthesis.addEventListener("voiceschanged", refresh);
        refresh();
      }
    } catch {
      retire();
      setReceipt(null);
    }
    return retire;
  }, [bridge, metadata, scope, uri]);
  // A committed render also observes replacement. Retire this exact owner,
  // never subscribe to a different source until the next mounted effect.
  useLayoutEffect(() => { currentOwner.current?.check(); });
  const state = receipt && bridge && receipt.bridge === bridge && receipt.metadata === metadata &&
    receipt.scope === scope && receipt.uri === uri && sameBrowserInventory(bridge, receipt.synthesis)
    ? receipt.state : "unverified";
  return state === "listed-local"
    ? "This exact computer voice is listed as local in this browser. Playback is not verified."
    : state === "not-uniquely-local"
      ? "This saved voice is not uniquely listed as local in this browser. It is kept unchanged."
      : "This computer voice has not been verified on this device. Your saved preference is kept.";
}

/** Presentation only: a portable reference is saved author intent, not a selected local route. */
export function PortableVoiceIntentNotice({ scope, metadata, browserBuild }: Props) {
  const book = scope === "narrator" ? readBookStudioMetadata(metadata) : null;
  const character = scope === "character" ? readCharacterStudioMetadata(metadata) : null;
  const read = book ?? character;
  const voice: PortableVoiceReference | undefined = book?.status === "supported" ? book.metadata.narrator
    : character?.status === "supported" ? character.metadata.voice : undefined;
  if (!read || read.status === "absent" || (read.status === "supported" && !voice)) return null;

  const title = voice ? (scope === "narrator" ? "Saved narrator voice" : "Saved character voice")
    : scope === "narrator" ? "Saved book details" : "Saved character details";
  return (
    <section role="status" data-testid={scope + "-voice-intent"} className="min-w-0 space-y-1 rounded-[var(--corner-md)] border border-border px-3 py-2 text-(length:--text-caption-size)">
      <h4 className="font-semibold">{title}</h4>
      {read.status === "unsupported" || read.status === "invalid" ? (
        <p className="text-muted-foreground">
          {read.status === "unsupported" ? "These saved details use a newer format." : "These saved details could not be read."}
          {" "}A voice preference cannot be verified from these details. The stored details are kept unchanged by this notice.
        </p>
      ) : voice ? (
        <>
          <dl className="min-w-0 space-y-1">
            {voice.kind === "provider" ? (
              <>
                <div className="min-w-0"><dt className="text-muted-foreground">Provider</dt><dd className="wrap-anywhere">{voice.provider}</dd></div>
                <div className="min-w-0"><dt className="text-muted-foreground">Model</dt><dd className="wrap-anywhere">{voice.model}</dd></div>
                <div className="min-w-0"><dt className="text-muted-foreground">Voice</dt><dd className="wrap-anywhere">{voice.voice}</dd></div>
              </>
            ) : (
              <div className="min-w-0"><dt className="text-muted-foreground">Computer voice reference</dt><dd className="wrap-anywhere">{voice.voiceURI}</dd></div>
            )}
          </dl>
          <p className="text-muted-foreground">
            {voice.kind === "provider" && browserBuild
              ? "Provider voice playback is unavailable in this build. Your saved preference is kept."
              : voice.kind === "provider"
                ? "Voice availability and the provider connection have not been verified on this device. Your saved preference is kept."
                : browserBuild
                  ? <BrowserDeviceVoiceAvailability scope={scope} metadata={metadata} uri={voice.voiceURI} />
                  : "This computer voice has not been verified on this device. Your saved preference is kept."}
            {" "}Opening this view does not select or play a voice.
          </p>
        </>
      ) : null}
    </section>
  );
}
