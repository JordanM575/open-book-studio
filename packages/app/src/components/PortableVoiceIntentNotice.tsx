import { readBookStudioMetadata, readCharacterStudioMetadata, type PortableVoiceReference } from "@ai-book-studio/core/portable-metadata";

interface Props {
  scope: "narrator" | "character";
  metadata: unknown;
  browserBuild: boolean;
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
                : "This computer voice has not been verified on this device. Your saved preference is kept."}
            {" "}Opening this view does not select or play a voice.
          </p>
        </>
      ) : null}
    </section>
  );
}
