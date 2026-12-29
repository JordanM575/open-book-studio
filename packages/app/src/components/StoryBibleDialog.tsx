import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import type { ArcValue, BookMeta, Character, Memory, StoryArc } from "@ai-book-studio/core/schema";
import { Button } from "@ai-book-studio/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@ai-book-studio/ui/dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@ai-book-studio/ui/components/collapsible";
import { NativeSelect, NativeSelectOption } from "@ai-book-studio/ui/components/native-select";
import { conflictFieldsText, editBook, keptCopyText, must } from "../lib/utils";
import { CharacterProfileFields, CharacterInitials, type CharacterProfileSection } from "./CharacterProfileFields";
import { PortableVoiceIntentNotice } from "./PortableVoiceIntentNotice";

interface Props {
  open: boolean;
  book: BookMeta;
  onClose: () => void;
  onCloseAutoFocus?: ((event: Event) => void) | undefined;
  moreFocusEpoch?: number | undefined;
  onSaved: (book: BookMeta) => void;
  /** A copy of the author's version was kept, so the workspace lists the book's conflict copies again. */
  onConflictCopy?: () => void;
  onNotice: (error: unknown) => void;
}

/** How the conflict note names a field another writer changed too. */
type NotebookSection = "overview" | "structure" | "people" | "notes";

const NOTEBOOK_SECTIONS: { id: NotebookSection; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "structure", label: "Structure" },
  { id: "people", label: "People" },
  { id: "notes", label: "Notes" }
];

const EMPTY_ARC: StoryArc = {
  beginning: { overview: "", keyMoments: "", openQuestions: "" },
  middle: { overview: "", keyMoments: "", openQuestions: "" },
  end: { overview: "", keyMoments: "", openQuestions: "" }
};

export function StoryBibleDialog({ open, book, onClose, onCloseAutoFocus, moreFocusEpoch, onSaved, onConflictCopy, onNotice }: Props) {
  const [notebookSection, setNotebookSection] = useState<NotebookSection>("overview");
  const notebookNavigation = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const navigation = notebookNavigation.current;
    if (navigation?.dataset.notebookSection !== notebookSection) return;
    const body = navigation.closest(".thin-scroll");
    if (body) body.scrollTop = 0;
  }, [notebookSection]);
  const [title, setTitle] = useState(book.title);
  const [description, setDescription] = useState(book.description);
  const [genres, setGenres] = useState(book.genres.join(", "));
  const [influences, setInfluences] = useState(book.influences.join(", "));
  const [outline, setOutline] = useState(book.outline);
  const [arc, setArc] = useState<StoryArc>(book.storyArc ?? EMPTY_ARC);
  const [characters, setCharacters] = useState<Character[]>(book.characters);
  const [memories, setMemories] = useState<Memory[]>(book.memories);
  const touchedNotes = useRef(new Set<string>());
  const [noteError, setNoteError] = useState<{ id: string } | null>(null);
  const noteErrorId = useId();
  const invalidNoteRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (noteError && notebookSection === "notes") invalidNoteRef.current?.focus();
  }, [noteError, notebookSection]);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<{ id: string } | null>(null);
  const [profile, setProfile] = useState<{ id: string; original: Character | null } | null>(null);
  const [profileSection, setProfileSection] = useState<CharacterProfileSection>("identity");
  const [discardProfile, setDiscardProfile] = useState(false);
  const profileReturn = useRef<string | null>(null);
  const rosterRef = useRef<HTMLElement>(null);
  const profileCharacter = characters.find((character) => character.id === profile?.id);
  const profileOrdinal = characters.findIndex((character) => character.id === profile?.id) + 1;
  const nameErrorId = useId();
  const invalidNameRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (profile && nameError?.id === profile.id) invalidNameRef.current?.focus();
  }, [nameError, profile]);
  useLayoutEffect(() => {
    if (profile || !profileReturn.current) return;
    const id = profileReturn.current;
    profileReturn.current = null;
    const launchers = rosterRef.current?.querySelectorAll<HTMLButtonElement>("[data-testid=character-profile-open]");
    const target = Array.from(launchers ?? []).find((button) => button.dataset.characterId === id)
      ?? rosterRef.current?.querySelector<HTMLButtonElement>("[data-testid=add-character]");
    target?.focus();
  }, [profile]);
  /** Where the author's version went when another writer had changed the same fields. */
  const [copy, setCopy] = useState<{ savedAs: string; fields: string[] } | null>(null);

  useEffect(() => {
    if (!open) {
      setCopy(null);
      return;
    }
    setNotebookSection("overview");
    setTitle(book.title);
    setDescription(book.description);
    setGenres(book.genres.join(", "));
    setInfluences(book.influences.join(", "));
    setOutline(book.outline);
    setArc(book.storyArc ?? EMPTY_ARC);
    setCharacters(book.characters);
    setMemories(book.memories);
    touchedNotes.current.clear();
    setNoteError(null);
    setNameError(null);
    setProfile(null);
    setProfileSection("identity");
    setDiscardProfile(false);
    profileReturn.current = null;
    setSaving(false);
  }, [book, open]);

  const save = async (): Promise<void> => {
    if (saving || !title.trim()) return;
    // An empty newly added card is an unused placeholder. An existing card or one with
    // any entered detail must never disappear as a side effect of saving other changes.
    const cast = characters.filter((character) => !unusedCharacter(character, book.characters));
    const invalid = cast.find((character) => !book.characters.includes(character) && !character.name.trim());
    if (invalid) {
      setNotebookSection("people");
      setProfile({ id: invalid.id, original: invalid });
      setProfileSection("identity");
      setDiscardProfile(false);
      setNameError({ id: invalid.id });
      return;
    }
    setNameError(null);
    const notes = memories.filter((memory) => !unusedMemory(memory, book.memories, touchedNotes.current));
    const invalidNote = notes.find((memory) => {
      const original = book.memories.find((entry) => entry.id === memory.id);
      // Preserve untouched legacy text and unknown fields, including an importance-only edit.
      return (!original || original.text !== memory.text) && !memory.text.trim();
    });
    if (invalidNote) {
      setNotebookSection("notes");
      setNoteError({ id: invalidNote.id });
      return;
    }
    setNoteError(null);
    setSaving(true);
    try {
      // Only what the author changed is sent, with what it was when the dialog opened, and merged onto
      // the file as it is now: another device or the agent may have written it since. Only what the
      // author touched is tidied; anything else goes back exactly as it was read, so it is no change.
      const result = await editBook(book, {
        title: title === book.title ? title : title.trim(),
        description: description === book.description ? description : description.trim(),
        genres: genres === book.genres.join(", ") ? book.genres : splitList(genres),
        influences: influences === book.influences.join(", ") ? book.influences : splitList(influences),
        outline,
        storyArc: arc,
        characters: cast.map((character) => book.characters.includes(character) ? character : { ...character, name: character.name.trim() }),
        memories: notes
      });
      onSaved(result.book);
      if (result.status === "saved") return onClose();
      // The book now shows the other writer's values; the note says where the author's went.
      setCopy(result);
      onConflictCopy?.();
      setSaving(false);
    } catch (error) {
      onNotice(error);
      setSaving(false);
    }
  };

  const setArcPart = (key: ArcValue, field: "overview" | "keyMoments" | "openQuestions", value: string): void => {
    setArc((current) => ({ ...current, [key]: { ...current[key], [field]: value } }));
  };

  const openProfile = (character: Character, original: Character | null = character) => {
    setProfile({ id: character.id, original });
    setProfileSection("identity");
    setDiscardProfile(false);
  };
  const addProfile = () => {
    const character = blankCharacter();
    setCharacters((current) => [...current, character]);
    openProfile(character, null);
  };
  const closeProfile = () => {
    if (!profile) return;
    profileReturn.current = profile.id;
    setProfile(null);
    setDiscardProfile(false);
  };
  const discardProfileChanges = () => {
    if (!profile) return;
    const { id, original } = profile;
    setCharacters((current) => original
      ? current.map((character) => character.id === id ? original : character)
      : current.filter((character) => character.id !== id));
    if (nameError?.id === id) setNameError(null);
    closeProfile();
  };
  const requestProfileCancel = () => {
    if (!profile || !profileCharacter) return;
    const dirty = profile.original ? JSON.stringify(profile.original) !== JSON.stringify(profileCharacter)
      : !unusedCharacter(profileCharacter, book.characters);
    if (dirty) setDiscardProfile(true);
    else discardProfileChanges();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) { if (profile) requestProfileCancel(); else onClose(); } }}>
      <DialogContent
        title={profile ? "Character profile" : "Notebook"}
        onCloseAutoFocus={onCloseAutoFocus}
        data-more-dialog-epoch={moreFocusEpoch}
        description={profile ? "Draft only until Save changes." : "Project notes and references. The writing agent can read them."}
        className={`w-[calc(100vw-48px)] max-w-[680px] h-[75dvh] max-h-full [@media(max-width:360px)]:h-full [@media(max-width:360px)]:p-4 [@media(max-height:480px)]:h-full [@media(max-height:480px)]:p-4 [&_[data-slot=dialog-heading-row]>button]:grid [&_[data-slot=dialog-heading-row]>button]:min-h-11 [&_[data-slot=dialog-heading-row]>button]:min-w-11 [&_[data-slot=dialog-heading-row]>button]:shrink-0 [&_[data-slot=dialog-heading-row]>button]:place-items-center${profile ? " [@media(min-width:600px)_and_(min-height:600px)]:h-auto [@media(min-width:600px)_and_(min-height:600px)]:max-h-[75dvh]" : ""}`}
        footer={profile ? (
          <DialogFooter className="mt-0 flex-wrap [&_button]:h-auto [&_button]:min-h-11 [&_button]:min-w-0 [&_button]:whitespace-normal [&_button]:py-2 [@media(max-width:360px)]:grid [@media(max-width:360px)]:grid-cols-2">
            {discardProfile ? <>
              <Button autoFocus variant="ghost" onClick={() => setDiscardProfile(false)}>Keep editing</Button>
              <Button variant="danger" onClick={discardProfileChanges}>Discard profile changes</Button>
            </> : <>
              <Button variant="ghost" onClick={requestProfileCancel}>Cancel profile</Button>
              <Button variant="primary" onClick={closeProfile}>Done editing</Button>
            </>}
          </DialogFooter>
        ) : (
          <>
            {copy ? (
              <div role="status" data-testid="story-bible-conflict" className="mb-3 flex items-start gap-3">
                <p className="min-w-0 flex-1 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)]">
                  {keptCopyText(conflictFieldsText(copy.fields))}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void must(window.studio.conflicts.reveal(book.id, copy.savedAs)).catch(onNotice)}
                >
                  Show the copy
                </Button>
              </div>
            ) : null}
            {!title.trim() ? <p className="mb-2 text-(length:--text-caption-size) text-muted-foreground">Enter a title in Overview to save changes.</p> : null}
            <DialogFooter className="mt-0 flex-wrap [&_button]:min-h-11 [&_button]:min-w-11">
              <Button variant="ghost" onClick={onClose}>
                {copy ? "Close" : "Cancel"}
              </Button>
              <Button variant="primary" className="dark:text-(color:--night-950)" onClick={() => void save()} disabled={saving || !title.trim()} data-testid="save-story-bible">
                {saving ? "Saving…" : "Save changes"}
              </Button>
            </DialogFooter>
          </>
        )}
      >
        {profile && profileCharacter ? (
          <CharacterProfileFields character={profileCharacter} ordinal={profileOrdinal} section={profileSection}
            onSection={setProfileSection} nameError={nameError?.id === profile.id} nameErrorId={nameErrorId}
            nameRef={invalidNameRef} discardPending={discardProfile}
            onVoiceChange={(expected, patch) => {
              if (discardProfile || profileSection !== "voice" || expected.id !== profile.id) return;
              setCharacters((current) => current.filter((character) => character.id === profile.id).length === 1
                ? current.map((character) => character === expected ? { ...character, ...patch } : character)
                : current);
            }}
            onChange={(patch) => {
              setCharacters((current) => current.map((character) => character.id === profile.id ? { ...character, ...patch } : character));
              if (patch.name?.trim() && nameError?.id === profile.id) setNameError(null);
            }} />
        ) : (
        <div className="min-w-0 space-y-3">
          <fieldset ref={notebookNavigation} data-notebook-section={notebookSection} className="sticky top-0 z-10 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,4rem),1fr))] gap-1 border-0 bg-card p-0 pb-1">
            <legend className="sr-only">Notebook sections</legend>
            {NOTEBOOK_SECTIONS.map(({ id, label }) => (
              <Button key={id} variant={notebookSection === id ? "secondary" : "ghost"}
                className="min-h-11 min-w-0 whitespace-normal wrap-anywhere px-1 text-(length:--text-caption-size)"
                aria-pressed={notebookSection === id} onClick={() => setNotebookSection(id)}>{label}</Button>
            ))}
          </fieldset>
          <fieldset disabled={saving} className="min-w-0 space-y-4 border-0 p-0">
          {notebookSection === "overview" ? (
          <section className="space-y-3" aria-label="Book overview">
            <label className="block space-y-1.5">
              <span className="text-(length:--text-subheadline-size) font-medium">Title</span>
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={300}
                className="min-h-11 w-full min-w-0 rounded-[var(--corner-md)] bg-card px-3 text-(length:--text-body-size) shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none focus:shadow-[inset_0_0_0_2px_var(--input-focus)]"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-(length:--text-subheadline-size) font-medium">What it is about</span>
              <textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={3}
                maxLength={20000}
                className="w-full resize-none rounded-[var(--corner-md)] bg-card px-3 py-2 text-(length:--text-body-size) leading-[var(--text-body-leading)] shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none focus:shadow-[inset_0_0_0_2px_var(--input-focus)]"
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-(length:--text-subheadline-size) font-medium">Genres</span>
                <input
                  value={genres}
                  onChange={(event) => setGenres(event.target.value)}
                  placeholder="Journal, research, fiction"
                  className="min-h-11 w-full min-w-0 rounded-[var(--corner-md)] bg-card px-3 text-(length:--text-body-size) shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none focus:shadow-[inset_0_0_0_2px_var(--input-focus)]"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-(length:--text-subheadline-size) font-medium">Influences</span>
                <input
                  value={influences}
                  onChange={(event) => setInfluences(event.target.value)}
                  placeholder="Authors, sources, references"
                  className="min-h-11 w-full min-w-0 rounded-[var(--corner-md)] bg-card px-3 text-(length:--text-body-size) shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none focus:shadow-[inset_0_0_0_2px_var(--input-focus)]"
                />
              </label>
            </div>
            <PortableVoiceIntentNotice scope="narrator" metadata={book.studioMetadata} browserBuild={window.studio?.platform === "web"} />
          </section>
          ) : notebookSection === "structure" ? (
          <div className="space-y-6">
          <section className="space-y-2">
            <h3 className="text-(length:--text-callout-size) font-semibold">Outline</h3>
            <textarea
              value={outline}
              onChange={(event) => setOutline(event.target.value)}
              rows={5}
              maxLength={100000}
              placeholder="A crossing at low tide. Two sisters, one letter, and the town that remembers."
              className="w-full resize-y rounded-[var(--corner-md)] bg-card px-3 py-2 text-(length:--text-body-size) leading-[var(--text-body-leading)] shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none focus:shadow-[inset_0_0_0_2px_var(--input-focus)]"
            />
          </section>

          <section className="space-y-2">
            <h3 className="text-(length:--text-callout-size) font-semibold">Story arc</h3>
            <div className="space-y-2">
              {(["beginning", "middle", "end"] as const).map((key) => (
                <Collapsible key={key} className="rounded-[var(--corner-md)] bg-card px-3 shadow-[inset_0_0_0_1px_var(--border)]">
                  <CollapsibleTrigger className="group/arc flex min-h-11 w-full items-center gap-1.5 rounded-[var(--corner-sm)] text-left text-(length:--text-subheadline-size) font-medium capitalize">
                    <ChevronRight
                      size={14}
                      aria-hidden
                      className="shrink-0 text-muted-foreground transition-transform duration-[var(--duration-fast)] group-data-[state=open]/arc:rotate-90"
                    />
                    {key}
                  </CollapsibleTrigger>
                  <CollapsibleContent className="space-y-2 pb-2">
                    {(["overview", "keyMoments", "openQuestions"] as const).map((field) => (
                      <label key={field} className="block space-y-1">
                        <span className="text-(length:--text-caption-size) text-muted-foreground">
                          {field === "keyMoments" ? "Key moments" : field === "openQuestions" ? "Open questions" : "Overview"}
                        </span>
                        <textarea
                          value={arc[key][field]}
                          onChange={(event) => setArcPart(key, field, event.target.value)}
                          rows={2}
                          className="w-full resize-none rounded-[var(--corner-sm)] bg-background px-2 py-1.5 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] shadow-[inset_0_0_0_1px_var(--input-border)] outline-none focus:shadow-[inset_0_0_0_2px_var(--input-focus)]"
                        />
                      </label>
                    ))}
                  </CollapsibleContent>
                </Collapsible>
              ))}
            </div>
          </section>
          </div>
          ) : notebookSection === "people" ? (
          <section ref={rosterRef} className="space-y-2" aria-label="Characters">
            <div className="flex items-center justify-between">
              <h3 className="text-(length:--text-callout-size) font-semibold">Characters</h3>
              <Button variant="ghost" size="sm" className="min-h-11" data-testid="add-character" disabled={saving} onClick={addProfile}>
                <Plus size={14} />
                Add character
              </Button>
            </div>
            {characters.length === 0 ? (
              <p className="text-(length:--text-subheadline-size) text-muted-foreground">No one yet. Add people or characters you want to keep track of.</p>
            ) : (
              <ul className="space-y-2">
                {characters.map((character, index) => (
                  <li key={character.id} className="flex min-w-0 items-center gap-2 rounded-[var(--corner-md)] bg-card px-2 py-1">
                    <button type="button" data-testid="character-profile-open" data-character-id={character.id}
                      aria-label={`Edit character ${character.name || index + 1}`}
                      disabled={saving}
                      onClick={() => openProfile(character)}
                      className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-[var(--corner-sm)] px-1 text-left focus-visible:outline-2">
                      <CharacterInitials name={character.name} />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words font-medium">{character.name || "Unnamed character"}</span>
                        <span className="block break-words text-(length:--text-caption-size) text-muted-foreground">{character.role || "No role yet"}</span>
                      </span>
                      <ChevronRight size={16} className="shrink-0" aria-hidden="true" />
                    </button>
                    <Button variant="ghost" size="icon-sm" className="min-h-11 min-w-11" disabled={saving} aria-label={`Remove ${character.name || "character"}`}
                      onClick={() => {
                        setCharacters((current) => current.filter((item) => item.id !== character.id));
                        if (nameError?.id === character.id) setNameError(null);
                      }}>
                      <Trash2 size={14} />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          ) : (
          <section className="space-y-2" aria-label="Notes and reference">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-(length:--text-callout-size) font-semibold">Notes &amp; reference</h3>
              <Button variant="ghost" size="sm" className="min-h-11" onClick={() => setMemories((current) => [...current, blankMemory()])}>
                <Plus size={14} />
                Add note
              </Button>
            </div>
            <p className="text-(length:--text-subheadline-size) text-muted-foreground">
              Keep short notes, reminders and reference facts for this writing project (up to 180 characters each). The writing agent can read these notes.
            </p>
            {memories.length === 0 ? null : (
              <div className="space-y-2">
                {memories.map((memory, index) => (
                  <div key={memory.id} className="rounded-[var(--corner-md)] bg-card p-3 shadow-[inset_0_0_0_1px_var(--border)]">
                    <label className="block space-y-1">
                      <span className="block text-(length:--text-caption-size) font-medium">Note {index + 1}</span>
                      <textarea
                        ref={noteError?.id === memory.id ? invalidNoteRef : undefined}
                        aria-invalid={noteError?.id === memory.id ? true : undefined}
                        aria-describedby={noteError?.id === memory.id ? noteErrorId : undefined}
                        value={memory.text}
                        onChange={(event) => {
                          touchedNotes.current.add(memory.id);
                          updateMemory(index, { text: event.target.value }, setMemories);
                          if (noteError?.id === memory.id && event.target.value.trim()) setNoteError(null);
                        }}
                        rows={3}
                        maxLength={180}
                        className="w-full scroll-mt-28 resize-y rounded-[var(--corner-sm)] bg-background min-[380px]:scroll-mt-16 px-2 py-1.5 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] shadow-[inset_0_0_0_1px_var(--input-border)] outline-none focus:shadow-[inset_0_0_0_2px_var(--input-focus)]"
                      />
                    </label>
                    {noteError?.id === memory.id && (
                      <p id={noteErrorId} role="alert" className="mt-1 text-sm text-destructive-text">
                        Enter text for this note or use Remove to leave it out.
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <label htmlFor={`${noteErrorId}-importance-${memory.id}`} className="block text-(length:--text-caption-size) font-medium">Importance<span className="sr-only"> of note {index + 1}</span></label>
                        <NativeSelect
                          id={`${noteErrorId}-importance-${memory.id}`}
                          size="sm"
                          value={memory.importance}
                          onChange={(event) => {
                            touchedNotes.current.add(memory.id);
                            updateMemory(index, { importance: event.target.value as Memory["importance"] }, setMemories);
                          }}
                          className="[&>select]:min-h-11"
                        >
                          <NativeSelectOption value="low">Low</NativeSelectOption>
                          <NativeSelectOption value="medium">Medium</NativeSelectOption>
                          <NativeSelectOption value="high">High</NativeSelectOption>
                        </NativeSelect>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Remove note ${index + 1}`}
                        className="min-h-11 min-w-11"
                        onClick={() => {
                          touchedNotes.current.delete(memory.id);
                          setMemories((current) => current.filter((_, at) => at !== index));
                          if (noteError?.id === memory.id) setNoteError(null);
                        }}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
          )}
          </fieldset>
        </div>
        )}

      </DialogContent>
    </Dialog>
  );
}

function unusedCharacter(character: Character, saved: Character[]): boolean {
  if (saved.some((item) => item.id === character.id)) return false;
  // Unknown data must never be treated as an unused placeholder.
  return character.name === "" && character.role === "" && character.description === "" &&
    character.motivations === "" && character.notes === "" &&
    Object.keys(character).every((key) => ["id", "name", "role", "description", "motivations", "notes"].includes(key));
}

function blankCharacter(): Character {
  return { id: `char_${randomId()}`, name: "", role: "", description: "", motivations: "", notes: "" };
}

function unusedMemory(memory: Memory, saved: Memory[], touched: ReadonlySet<string>): boolean {
  if (touched.has(memory.id) || saved.some((entry) => entry.id === memory.id)) return false;
  // Only a never-touched, truly empty new default placeholder can be omitted without explicit Remove.
  return memory.text === "" && memory.importance === "medium" &&
    Object.keys(memory).every((key) => ["id", "text", "importance", "createdAt", "updatedAt"].includes(key));
}

function blankMemory(): Memory {
  const now = new Date().toISOString();
  return { id: `mem_${randomId()}`, text: "", importance: "medium", createdAt: now, updatedAt: now };
}

/** "The outline", "The outline and the cast", "The title, the outline and the cast". */
function randomId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function updateMemory(index: number, patch: Partial<Memory>, set: Dispatch<SetStateAction<Memory[]>>): void {
  set((current) => current.map((item, at) => (at === index ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item)));
}
