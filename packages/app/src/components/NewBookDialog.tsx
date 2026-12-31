import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { bookStudioMetadataSchema, type BookStudioMetadata, type PortableVoiceReference } from "@ai-book-studio/core/portable-metadata";
import { ttsModels } from "@ai-book-studio/core/providers/tts";
import { NativeSelect, NativeSelectOption } from "@ai-book-studio/ui/components/native-select";
import { Button } from "@ai-book-studio/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@ai-book-studio/ui/dialog";
import { must } from "../lib/utils";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (bookId: string) => void | Promise<void>;
  onNotice: (error: unknown) => void;
}

type LocalNarratorVoice = { uri: string; name: string; lang: string };

function readLocalNarratorVoices(synthesis: SpeechSynthesis | undefined): LocalNarratorVoice[] {
  try {
    const offered = synthesis?.getVoices() ?? [];
    const counts = new Map<string, number>();
    for (const entry of offered) counts.set(entry.voiceURI, (counts.get(entry.voiceURI) ?? 0) + 1);
    return offered
      .filter((entry) => entry.localService === true && !!entry.voiceURI &&
        entry.voiceURI.length <= 512 && counts.get(entry.voiceURI) === 1)
      .map((entry) => ({ uri: entry.voiceURI, name: entry.name, lang: entry.lang }));
  } catch {
    return [];
  }
}

export function NewBookDialog({ open, onOpenChange, onCreated, onNotice }: Props) {
  const formId = useId();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const createInFlight = useRef(false);
  const [tagsText, setTagsText] = useState("");
  const [narratorKind, setNarratorKind] = useState<"none" | "device" | "provider">("none");
  const [deviceVoice, setDeviceVoice] = useState("");
  const [deviceVoices, setDeviceVoices] = useState<LocalNarratorVoice[]>([]);
  const [provider, setProvider] = useState<"" | "openai" | "openrouter">("");
  const [model, setModel] = useState("");
  const [voice, setVoice] = useState("");
  const models = provider ? ttsModels(provider) : [];
  const voices = models.find((choice) => choice.id === model)?.voices ?? [];
  const tags = tagsText.split(/\r\n|\n|\r/).filter((tag) => tag.trim().length > 0);
  let narrator: PortableVoiceReference | undefined;
  let detailsError = "";
  if (narratorKind === "device") {
    if (deviceVoice && deviceVoices.some((choice) => choice.uri === deviceVoice)) {
      narrator = { kind: "device", voiceURI: deviceVoice, localService: true };
    } else detailsError = "Choose an installed local voice, or leave the narrator unspecified.";
  } else if (narratorKind === "provider") {
    if (provider && model && voices.includes(voice)) narrator = { kind: "provider", provider, model, voice };
    else detailsError = "Choose a provider, model and voice, or leave the narrator unspecified.";
  }
  const details = tags.length || narrator
    ? bookStudioMetadataSchema.safeParse({ version: 1, ...(tags.length ? { tags } : {}), ...(narrator ? { narrator } : {}) })
    : undefined;
  if (details && !details.success) detailsError = "Enter at most 64 tags of up to 80 characters each, and choose a valid narrator voice.";
  const studioMetadata: BookStudioMetadata | undefined = details?.success ? details.data : undefined;

  useEffect(() => {
    if (open && !createInFlight.current) {
      setTitle("");
      setDescription("");
      setBusy(false);
      setTagsText("");
      setNarratorKind("none");
      setDeviceVoice("");
      setDeviceVoices([]);
      setProvider("");
      setModel("");
      setVoice("");
    }
  }, [open]);

  useEffect(() => {
    if (!open || narratorKind !== "device") return;
    const synthesis = window.speechSynthesis;
    const update = () => setDeviceVoices(readLocalNarratorVoices(synthesis));
    update();
    synthesis?.addEventListener?.("voiceschanged", update);
    return () => synthesis?.removeEventListener?.("voiceschanged", update);
  }, [open, narratorKind]);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!title.trim() || createInFlight.current || busy || detailsError) return;
    if (narratorKind === "device") {
      const latest = readLocalNarratorVoices(window.speechSynthesis);
      if (!latest.some((choice) => choice.uri === deviceVoice)) {
        setDeviceVoices(latest);
        return;
      }
    }
    // A dispatched local create is not cancellable. Claim it synchronously,
    // before the next paint can disable the form, and retain this visit.
    createInFlight.current = true;
    setBusy(true);
    try {
      const book = await must(window.studio.books.create({
        title: title.trim(), description: description.trim(), ...(studioMetadata ? { studioMetadata } : {})
      }));
      await onCreated(book.id);
    } catch (error) {
      onNotice(error);
    } finally {
      createInFlight.current = false;
      setBusy(false);
    }
  };

  const changeOpen = (next: boolean) => {
    // Cancel, Close, Escape and outside dismissal share the same local gate.
    if (!next && createInFlight.current) return;
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        title="New book"
        closeDisabled={busy}
        onEscapeKeyDown={(event) => { if (createInFlight.current) event.preventDefault(); }}
        onInteractOutside={(event) => { if (createInFlight.current) event.preventDefault(); }}
        className="[&_[aria-label=Close]]:min-h-11 [&_[aria-label=Close]]:min-w-11"
        description="A title and one line are enough to begin. The rest can come as you write."
        footer={(
          <DialogFooter className="mt-0 flex-wrap [&_button]:min-h-11 [&_button]:min-w-11">
            <span className="sr-only" role="status">{busy ? "Creating your book. Please wait." : ""}</span>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => changeOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form={formId} variant="primary" disabled={!title.trim() || busy || !!detailsError}>
              {busy ? "Creating…" : "Create book"}
            </Button>
          </DialogFooter>
        )}
      >
        <form id={formId} onSubmit={(event) => void submit(event)} aria-busy={busy} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-(length:--text-subheadline-size) font-medium">Title</span>
            <input
              autoFocus
              disabled={busy}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="The Lighthouse Keeper's Daughter"
              maxLength={300}
              className="min-h-11 w-full rounded-[var(--corner-md)] bg-card px-3 text-(length:--text-body-size) shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none placeholder:text-muted-foreground"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-(length:--text-subheadline-size) font-medium">
              What is it about? <span className="font-normal text-muted-foreground">Optional</span>
            </span>
            <textarea
              disabled={busy}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="A keeper's daughter inherits a lighthouse, and the letters her mother never sent."
              rows={3}
              maxLength={20000}
              className="min-h-11 w-full resize-none rounded-[var(--corner-md)] bg-card px-3 py-2 text-(length:--text-body-size) leading-[var(--text-body-leading)] shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none placeholder:text-muted-foreground"
            />
          </label>

          <details className="rounded-[var(--corner-lg)] border border-border px-3 py-2">
            <summary className="min-h-[var(--touch-target)] cursor-pointer content-center text-(length:--text-callout-size) font-medium">
              Book details <span className="text-(length:--text-subheadline-size) font-normal text-muted-foreground">Optional</span>
            </summary>
            <div className="space-y-4 pb-2">
              <label className="block space-y-1.5">
                <span className="text-(length:--text-subheadline-size) font-medium">Tags</span>
                <textarea
                  value={tagsText}
                  onChange={(event) => setTagsText(event.target.value)}
                  disabled={busy}
                  rows={3}
                  placeholder={"Journal\nTravel notes"}
                  className="min-h-11 w-full resize-none rounded-[var(--corner-md)] bg-card px-3 py-2 text-(length:--text-body-size) leading-[var(--text-body-leading)] shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none"
                />
                <span className="block text-(length:--text-caption-size) text-muted-foreground">One tag per line. Blank lines are ignored.</span>
              </label>
              <label className="block space-y-1.5">
                <span className="text-(length:--text-subheadline-size) font-medium">Narrator voice</span>
                <NativeSelect className="w-full [&>select]:min-h-11" value={narratorKind} disabled={busy} onChange={(event) => {
                  const next = event.target.value;
                  if (next === "none" || next === "device" || next === "provider") setNarratorKind(next);
                }}>
                  <NativeSelectOption value="none">Not specified</NativeSelectOption>
                  <NativeSelectOption value="device">Installed local voice</NativeSelectOption>
                  <NativeSelectOption value="provider">Provider voice preference</NativeSelectOption>
                </NativeSelect>
              </label>
              {narratorKind === "device" ? (
                <label className="block space-y-1.5">
                  <span className="text-(length:--text-subheadline-size) font-medium">Local voice</span>
                  <NativeSelect className="w-full [&>select]:min-h-11" value={deviceVoice} disabled={busy} onChange={(event) => setDeviceVoice(event.target.value)}>
                    <NativeSelectOption value="">Choose a voice</NativeSelectOption>
                    {deviceVoices.map((choice) => <NativeSelectOption key={choice.uri} value={choice.uri}>{choice.name} · {choice.lang}</NativeSelectOption>)}
                  </NativeSelect>
                  {deviceVoices.length === 0 ? <span className="block text-(length:--text-caption-size) text-muted-foreground">No unambiguous installed local voices were found. You can skip this choice.</span> : null}
                </label>
              ) : narratorKind === "provider" ? (
                <>
                  <label className="block space-y-1.5">
                    <span className="text-(length:--text-subheadline-size) font-medium">Voice provider</span>
                    <NativeSelect className="w-full [&>select]:min-h-11" value={provider} disabled={busy} onChange={(event) => {
                      const next = event.target.value;
                      if (next === "" || next === "openai" || next === "openrouter") {
                        setProvider(next);
                        setModel("");
                        setVoice("");
                      }
                    }}>
                      <NativeSelectOption value="">Choose a provider</NativeSelectOption>
                      <NativeSelectOption value="openai">OpenAI</NativeSelectOption>
                      <NativeSelectOption value="openrouter">OpenRouter</NativeSelectOption>
                    </NativeSelect>
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-(length:--text-subheadline-size) font-medium">Voice model</span>
                    <NativeSelect className="w-full [&>select]:min-h-11" value={model} disabled={busy || !provider} onChange={(event) => {
                      setModel(event.target.value);
                      setVoice("");
                    }}>
                      <NativeSelectOption value="">Choose a model</NativeSelectOption>
                      {models.map((choice) => <NativeSelectOption key={choice.id} value={choice.id}>{choice.label}</NativeSelectOption>)}
                    </NativeSelect>
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-(length:--text-subheadline-size) font-medium">Voice</span>
                    <NativeSelect className="w-full [&>select]:min-h-11" value={voice} disabled={busy || !model} onChange={(event) => setVoice(event.target.value)}>
                      <NativeSelectOption value="">Choose a voice</NativeSelectOption>
                      {voices.map((choice) => <NativeSelectOption key={choice} value={choice}>{choice}</NativeSelectOption>)}
                    </NativeSelect>
                  </label>
                </>
              ) : null}
              <p className="text-(length:--text-caption-size) text-muted-foreground">
                This saves a preference only. No voice is played or connected here. Availability can differ across devices; manage connections in Settings.
              </p>
            </div>
          </details>
          {detailsError ? <p role="alert" className="text-(length:--text-subheadline-size) text-destructive-text">{detailsError}</p> : null}
          <p className="text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
            This saves a book in your library. Nothing is sent to a provider.
          </p>

        </form>
      </DialogContent>
    </Dialog>
  );
}
