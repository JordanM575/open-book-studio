import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { UserRound } from "lucide-react";
import type { Character } from "@ai-book-studio/core/schema";
import { Button } from "@ai-book-studio/ui/button";
import { portableVoiceReferenceSchema, readCharacterStudioMetadata } from "@ai-book-studio/core/portable-metadata";
import { beginCharacterVoiceVisit, draftCharacterVoice, type CharacterVoiceIntent, type LocalDeviceVoiceMetadata } from "../lib/character-voice-draft";
import { PortableVoiceIntentNotice } from "./PortableVoiceIntentNotice";

export type CharacterProfileSection = "identity" | "notes" | "voice";

const fieldClass = "min-h-11 w-full min-w-0 scroll-mt-16 rounded-[var(--corner-sm)] bg-background px-3 py-2 text-(length:--text-subheadline-size) shadow-[inset_0_0_0_1px_var(--input-border)] outline-none focus:shadow-[inset_0_0_0_2px_var(--input-focus)]";

export function CharacterInitials({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0] ?? "").join("").toUpperCase();
  return <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-secondary text-(length:--text-caption-size) font-semibold text-foreground">
    {initials || <UserRound size={18} />}
  </span>;
}

interface Props {
  character: Character;
  ordinal: number;
  section: CharacterProfileSection;
  onSection: (section: CharacterProfileSection) => void;
  onChange: (patch: Pick<Partial<Character>, "name" | "role" | "description" | "motivations" | "notes">) => void;
  onVoiceChange: (expected: Character, patch: Pick<Character, "studioMetadata">) => void;
  nameError: boolean;
  nameErrorId: string;
  nameRef: RefObject<HTMLInputElement | null>;
  discardPending: boolean;
}

/** One profile at a time; the surrounding checked Notebook transaction owns persistence. */
export function CharacterProfileFields({
  character, ordinal, section, onSection, onChange, onVoiceChange, nameError, nameErrorId, nameRef, discardPending
}: Props) {
  const motivationRef = useRef<HTMLTextAreaElement>(null);
  const voiceTabRef = useRef<HTMLButtonElement>(null);
  const profileNavigation = useRef<HTMLFieldSetElement>(null);
  const wasDiscardPending = useRef(discardPending);
  const previousView = useRef<{ section: CharacterProfileSection; discardPending: boolean } | null>(null);
  useLayoutEffect(() => {
    const previous = previousView.current;
    if (previous?.section === section && previous.discardPending === discardPending) return;
    previousView.current = { section, discardPending };
    const body = profileNavigation.current?.closest<HTMLElement>('[data-slot="dialog-scroll-body"]');
    if (body) body.scrollTop = 0;
  }, [section, discardPending]);
  useLayoutEffect(() => {
    nameRef.current?.focus();
  }, [nameRef]);
  useLayoutEffect(() => {
    const resumed = wasDiscardPending.current && !discardPending;
    wasDiscardPending.current = discardPending;
    if (resumed) (section === "identity" ? nameRef.current : section === "notes" ? motivationRef.current : voiceTabRef.current)?.focus();
  }, [discardPending, nameRef, section]);
  const suffix = <span className="sr-only"> of character {ordinal}</span>;
  return <section data-testid="character-profile" data-character-id={character.id} className="min-w-0 space-y-4">
    {discardPending ? <p role="alert" className="text-(length:--text-subheadline-size) text-destructive-text">Discard the changes made in this profile? Other Notebook drafts stay intact.</p> : null}
    <fieldset disabled={discardPending} className="min-w-0 space-y-3">
      <fieldset ref={profileNavigation} data-profile-section={section} className="sticky top-0 z-10 grid min-w-0 grid-cols-3 gap-1 border-0 bg-card p-0 pb-1">
        <legend className="sr-only">Character profile sections</legend>
        <Button variant={section === "identity" ? "secondary" : "ghost"} className="h-auto min-h-11 min-w-0 whitespace-normal wrap-anywhere px-1 py-2 text-(length:--text-caption-size)"
          aria-pressed={section === "identity"} onClick={() => onSection("identity")}>Identity</Button>
        <Button variant={section === "notes" ? "secondary" : "ghost"} className="h-auto min-h-11 min-w-0 whitespace-normal wrap-anywhere px-1 py-2 text-(length:--text-caption-size)"
          aria-label="Motivation & notes" aria-pressed={section === "notes"} onClick={() => onSection("notes")}>Notes</Button>
        <Button ref={voiceTabRef} variant={section === "voice" ? "secondary" : "ghost"} className="h-auto min-h-11 min-w-0 whitespace-normal wrap-anywhere px-1 py-2 text-(length:--text-caption-size)"
          aria-pressed={section === "voice"} onClick={() => onSection("voice")}>Voice</Button>
      </fieldset>
      {section === "identity" ? <div className="space-y-3">
        <div className="grid min-w-0 gap-3 min-[600px]:grid-cols-2">
          <div className="min-w-0">
            <label className="block min-w-0 space-y-1">
              <span className="block text-(length:--text-caption-size) font-medium">Name{suffix}</span>
              <span className="flex min-w-0 items-center gap-2">
                <CharacterInitials name={character.name} />
                <input ref={nameRef} value={character.name} aria-invalid={nameError || undefined}
                  aria-describedby={nameError ? nameErrorId : undefined} placeholder="Name"
                  onChange={(event) => onChange({ name: event.target.value })} className={fieldClass} />
              </span>
            </label>
            {nameError ? <p id={nameErrorId} role="alert" className="mt-1 text-sm text-destructive-text">
              Enter a name for this character or use Remove in the character list to leave them out.
            </p> : null}
          </div>
          <label className="block min-w-0 space-y-1">
            <span className="block text-(length:--text-caption-size) font-medium">Role{suffix}</span>
            <input value={character.role} placeholder="Role" onChange={(event) => onChange({ role: event.target.value })} className={fieldClass} />
          </label>
        </div>
        <label className="block space-y-1">
          <span className="block text-(length:--text-caption-size) font-medium">Description{suffix}</span>
          <textarea value={character.description} placeholder="Who they are, what they want, what they hide" rows={3}
            onChange={(event) => onChange({ description: event.target.value })} className={`${fieldClass} resize-none leading-[var(--text-subheadline-leading)]`} />
        </label>
        <PortableVoiceIntentNotice scope="character" metadata={character.studioMetadata} browserBuild={window.studio?.platform === "web"} />
      </div> : section === "voice" ? <CharacterVoiceFields character={character} disabled={discardPending} onChange={onVoiceChange} /> : <div className="space-y-3">
        <div data-testid="character-profile-notes-identity" className="flex min-w-0 items-center gap-2">
          <CharacterInitials name={character.name} />
          <p className="min-w-0 break-words font-medium">{character.name || "Unnamed character"}</p>
        </div>
        <label className="block space-y-1">
          <span className="block text-(length:--text-caption-size) font-medium">Motivations{suffix}</span>
          <textarea ref={motivationRef} value={character.motivations} rows={3} onChange={(event) => onChange({ motivations: event.target.value })}
            className={`${fieldClass} resize-none leading-[var(--text-subheadline-leading)]`} />
        </label>
        <label className="block space-y-1">
          <span className="block text-(length:--text-caption-size) font-medium">Notes{suffix}</span>
          <textarea value={character.notes} rows={3} onChange={(event) => onChange({ notes: event.target.value })}
            className={`${fieldClass} resize-none leading-[var(--text-subheadline-leading)]`} />
        </label>
      </div>}
    </fieldset>
  </section>;
}

interface VoiceChoice extends LocalDeviceVoiceMetadata {
  readonly name: string;
  readonly lang: string;
}

function readDeviceVoices(): VoiceChoice[] {
  try {
    const voices = window.speechSynthesis?.getVoices() ?? [];
    if (voices.length > 512) return [];
    return Array.from(voices, (voice) => ({
      voiceURI: voice.voiceURI, localService: voice.localService,
      name: voice.name, lang: voice.lang
    }));
  } catch {
    return [];
  }
}

function uniqueLocalChoices(voices: VoiceChoice[]): VoiceChoice[] {
  return voices.filter((voice) => voice.localService === true &&
    voices.filter((other) => other.voiceURI === voice.voiceURI).length === 1 &&
    portableVoiceReferenceSchema.safeParse({ kind: "device", voiceURI: voice.voiceURI, localService: true }).success);
}

/** Mounted only on the current profile's Voice section. Enumeration is metadata only. */
function CharacterVoiceFields({ character, disabled, onChange }: {
  character: Character;
  disabled: boolean;
  onChange: (expected: Character, patch: Pick<Character, "studioMetadata">) => void;
}) {
  const [catalog, setCatalog] = useState<{ character: Character; voices: VoiceChoice[]; owner: object } | null>(null);
  const live = useRef<typeof catalog>(null);
  const [notice, setNotice] = useState("");
  useLayoutEffect(() => {
    let active = true;
    const refresh = () => {
      if (!active) return;
      const next = disabled ? null : { character, voices: readDeviceVoices(), owner: {} };
      live.current = next;
      setCatalog(next);
    };
    refresh();
    let synthesis: SpeechSynthesis | undefined;
    try {
      synthesis = window.speechSynthesis;
      synthesis?.addEventListener?.("voiceschanged", refresh);
    } catch {
      // The action still performs a fresh exact inventory check when explicitly used.
    }
    return () => {
      active = false;
      live.current = null;
      try { synthesis?.removeEventListener?.("voiceschanged", refresh); } catch { /* retired owner */ }
    };
  }, [character, disabled]);

  const read = readCharacterStudioMetadata(character.studioMetadata);
  const voice = read.status === "supported" ? read.metadata.voice : undefined;
  const editable = (read.status === "absent" || read.status === "supported") && voice?.kind !== "provider";
  const choices = catalog?.character === character ? uniqueLocalChoices(catalog.voices) : [];
  const mapped = voice?.kind === "device" && choices.some((choice) => choice.voiceURI === voice.voiceURI);

  const change = (control: HTMLElement, intent: CharacterVoiceIntent) => {
    if (disabled || !editable || !control.isConnected || !catalog ||
        live.current !== catalog || catalog.character !== character) return;
    const visit = beginCharacterVoiceVisit(catalog.owner, character);
    if (!visit) return;
    // A catalog event may not have arrived yet. Re-read the complete inventory,
    // including nonlocal duplicates, before accepting a newly selected URI.
    const fresh = readDeviceVoices();
    const result = draftCharacterVoice(visit, catalog.owner, character, intent, fresh);
    if (result.state === "changed") {
      live.current = null;
      setNotice("");
      onChange(character, result.patch);
    } else if (result.state !== "unchanged") {
      const next = { character, voices: fresh, owner: {} };
      live.current = next;
      setCatalog(next);
      setNotice("That voice could not be selected. Your draft is unchanged.");
    }
  };

  return <section aria-label="Character voice" className="min-w-0 space-y-3">
    <div className="flex min-w-0 items-center gap-2">
      <CharacterInitials name={character.name} />
      <p className="min-w-0 wrap-anywhere font-medium">{character.name || "Unnamed character"}</p>
    </div>
    <p className="text-(length:--text-caption-size) text-muted-foreground">A voice preference is stored with this character. Nothing is played or sent. Save changes in the Notebook to keep it.</p>
    {editable ? <>
      <label className="block min-w-0 space-y-1">
        <span className="block text-(length:--text-caption-size) font-medium">Computer voice</span>
        <select className={fieldClass} value={mapped && voice?.kind === "device" ? voice.voiceURI : ""}
          disabled={disabled || choices.length === 0} onChange={(event) => {
            const uri = event.currentTarget.value;
            if (choices.some((choice) => choice.voiceURI === uri)) change(event.currentTarget, {
              action: "set", reference: { kind: "device", voiceURI: uri, localService: true }
            });
          }}>
          <option value="" disabled>{voice?.kind === "device" ? "Saved voice not listed" : "Choose a local voice"}</option>
          {choices.map((choice) => <option key={choice.voiceURI} value={choice.voiceURI}>{choice.name || choice.voiceURI} — {choice.lang || "Unknown language"}</option>)}
        </select>
      </label>
      {choices.length === 0 ? <p className="text-(length:--text-caption-size) text-muted-foreground">No uniquely identified local computer voices were reported.</p> : null}
      {voice?.kind === "device" ? <>
        <p className="min-w-0 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground" role="status">
          {mapped ? "This exact voice is listed as local on this device. Playback is not verified." : "This saved voice is not uniquely listed as local on this device. It is kept unchanged."}
        </p>
        <Button variant="secondary" className="min-h-11 whitespace-normal" onClick={(event) => change(event.currentTarget, { action: "clear" })}>Clear voice preference</Button>
      </> : null}
      {notice ? <p role="alert" className="text-(length:--text-caption-size) text-destructive-text">{notice}</p> : null}
    </> : <>
      <PortableVoiceIntentNotice scope="character" metadata={character.studioMetadata} browserBuild={window.studio?.platform === "web"} />
      <p className="text-(length:--text-caption-size) text-muted-foreground">These existing details are read-only here and will be kept unchanged.</p>
    </>}
  </section>;
}
