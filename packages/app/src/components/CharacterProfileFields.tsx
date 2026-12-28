import { useLayoutEffect, useRef, type RefObject } from "react";
import { UserRound } from "lucide-react";
import type { Character } from "@ai-book-studio/core/schema";
import { Button } from "@ai-book-studio/ui/button";
import { PortableVoiceIntentNotice } from "./PortableVoiceIntentNotice";

export type CharacterProfileSection = "identity" | "notes";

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
  nameError: boolean;
  nameErrorId: string;
  nameRef: RefObject<HTMLInputElement | null>;
  discardPending: boolean;
}

/** One profile at a time; the surrounding checked Notebook transaction owns persistence. */
export function CharacterProfileFields({
  character, ordinal, section, onSection, onChange, nameError, nameErrorId, nameRef, discardPending
}: Props) {
  const motivationRef = useRef<HTMLTextAreaElement>(null);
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
    if (resumed) (section === "identity" ? nameRef.current : motivationRef.current)?.focus();
  }, [discardPending, nameRef, section]);
  const suffix = <span className="sr-only"> of character {ordinal}</span>;
  return <section data-testid="character-profile" data-character-id={character.id} className="min-w-0 space-y-4">
    {discardPending ? <p role="alert" className="text-(length:--text-subheadline-size) text-destructive-text">Discard the changes made in this profile? Other Notebook drafts stay intact.</p> : null}
    <fieldset disabled={discardPending} className="min-w-0 space-y-3">
      <fieldset ref={profileNavigation} data-profile-section={section} className="sticky top-0 z-10 grid min-w-0 grid-cols-2 gap-2 border-0 bg-background p-0 pb-1">
        <legend className="sr-only">Character profile sections</legend>
        <Button variant={section === "identity" ? "secondary" : "ghost"} className="min-h-11 whitespace-normal"
          aria-pressed={section === "identity"} onClick={() => onSection("identity")}>Identity</Button>
        <Button variant={section === "notes" ? "secondary" : "ghost"} className="min-h-11 whitespace-normal"
          aria-pressed={section === "notes"} onClick={() => onSection("notes")}>Motivation &amp; notes</Button>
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
      </div> : <div className="space-y-3">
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
