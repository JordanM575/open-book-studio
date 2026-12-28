/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { bookSchema, type BookChanges, type BookMeta } from "@ai-book-studio/core/schema";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let StoryBibleDialog!: typeof import("@ai-book-studio/app/components/StoryBibleDialog").StoryBibleDialog;
let PortableVoiceIntentNotice!: typeof import("@ai-book-studio/app/components/PortableVoiceIntentNotice").PortableVoiceIntentNotice;
let originalStudio: PropertyDescriptor | undefined;
let originalSpeech: PropertyDescriptor | undefined;

beforeAll(async () => {
  testing = await mountDom();
  ({ StoryBibleDialog } = await import("@ai-book-studio/app/components/StoryBibleDialog"));
  ({ PortableVoiceIntentNotice } = await import("@ai-book-studio/app/components/PortableVoiceIntentNotice"));
  originalStudio = Object.getOwnPropertyDescriptor(window, "studio");
  originalSpeech = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
});
afterEach(() => {
  testing.cleanup();
  if (originalStudio) Object.defineProperty(window, "studio", originalStudio);
  else Reflect.deleteProperty(window, "studio");
  if (originalSpeech) Object.defineProperty(window, "speechSynthesis", originalSpeech);
  else Reflect.deleteProperty(window, "speechSynthesis");
});
afterAll(async () => { await unmountDom(); });

const provider = { kind: "provider", provider: "openai", model: "gpt-4o-mini-tts", voice: "nova" };
const device = { kind: "device", voiceURI: "synthetic:local-voice", localService: true };

function fixture(bookMetadata: unknown, characterMetadata: unknown): BookMeta {
  return bookSchema.parse({
    id: "book_voiceintent01",
    title: "The Salt Road",
    description: "A crossing at low tide.",
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    studioMetadata: bookMetadata,
    characters: [{
      id: "char_voiceintent01", name: "Mara", role: "Keeper", description: "Keeps the light.",
      motivations: "", notes: "", studioMetadata: characterMetadata
    }]
  });
}

function mount(book: BookMeta, platform: "web" | "darwin") {
  const forbidden = mock(() => { throw new Error("The preference notice must not contact a voice or connection port"); });
  const edit = mock(async (_bookId: string, _changes: BookChanges) => ({ ok: true as const, data: { status: "saved" as const, book } }));
  Object.defineProperty(window, "studio", {
    configurable: true,
    value: {
      platform, books: { edit },
      voice: { speakers: forbidden, settings: forbidden, speak: forbidden, transcribe: forbidden, updateSettings: forbidden },
      connections: { list: forbidden, status: forbidden, check: forbidden, test: forbidden, addKey: forbidden },
      providers: { list: forbidden, models: forbidden }
    }
  });
  Object.defineProperty(window, "speechSynthesis", {
    configurable: true,
    value: { getVoices: forbidden, speak: forbidden, cancel: forbidden }
  });
  const onSaved = mock(() => {});
  const onClose = mock(() => {});
  const onNotice = mock((_error: unknown) => {});
  testing.render(<StoryBibleDialog open book={book} onClose={onClose} onSaved={onSaved} onNotice={onNotice} />);
  return { edit, forbidden, onSaved, onClose, onNotice, page: testing.within(document.body) };
}

describe("read-only portable voice intent in the Notebook", () => {
  test("shows the exact saved narrator and character preferences without selecting, checking or playing them", () => {
    const book = fixture({ version: 1, narrator: provider, preserved: "fixture-book-extra" },
      { version: 1, voice: device, preserved: "fixture-character-extra" });
    const { page, edit, forbidden } = mount(book, "web");
    const narrator = page.getByTestId("narrator-voice-intent");
    expect(narrator.textContent).toContain("Saved narrator voice");
    for (const value of [provider.provider, provider.model, provider.voice]) expect(narrator.textContent).toContain(value);
    expect(narrator.textContent).toContain("Provider voice playback is unavailable in this build.");
    expect(narrator.textContent).not.toContain("fixture-book-extra");
    expect(testing.within(narrator).queryByRole("button")).toBeNull();
    testing.fireEvent.click(page.getByRole("button", { name: "People", exact: true }));
    testing.fireEvent.click(page.getByRole("button", { name: "Edit character Mara" }));
    const profile = testing.within(page.getByRole("dialog", { name: "Character profile" }));
    const name = profile.getByRole("textbox", { name: "Name of character 1" });
    const description = profile.getByRole("textbox", { name: "Description of character 1" });
    const voice = profile.getByTestId("character-voice-intent");
    expect(voice.textContent).toContain("Saved character voice");
    expect(voice.textContent).toContain(device.voiceURI);
    expect(voice.textContent).toContain("This computer voice has not been verified on this device.");
    expect(voice.textContent).not.toContain("fixture-character-extra");
    expect(testing.within(voice).queryByRole("button")).toBeNull();
    const body = name.closest(".thin-scroll");
    expect(body?.contains(description)).toBe(true);
    expect(body?.contains(voice)).toBe(true);
    expect(body?.contains(profile.getByRole("button", { name: "Done editing" }))).toBe(false);
    testing.fireEvent.click(profile.getByRole("button", { name: "Done editing" }));
    expect(page.queryByTestId("character-voice-intent")).toBeNull();
    expect(edit).not.toHaveBeenCalled();
    expect(forbidden).not.toHaveBeenCalled();
  });

  test("a newer or damaged extension warns without exposing unknown fields or altering an unrelated checked edit", async () => {
    const bookRaw = { version: 2, narrator: { unknown: "opaque-book-fixture" } };
    const charRaw = { version: 1, voice: { ...provider, connectionId: "opaque-character-fixture" } };
    const book = fixture(bookRaw, charRaw);
    const { page, edit, forbidden, onSaved } = mount(book, "darwin");
    const narrator = page.getByTestId("narrator-voice-intent");
    expect(narrator.textContent).toContain("These saved details use a newer format.");
    expect(narrator.textContent).not.toContain("opaque-book-fixture");
    testing.fireEvent.click(page.getByRole("button", { name: "People", exact: true }));
    testing.fireEvent.click(page.getByRole("button", { name: "Edit character Mara" }));
    const profile = testing.within(page.getByRole("dialog", { name: "Character profile" }));
    const voice = profile.getByTestId("character-voice-intent");
    expect(voice.textContent).toContain("These saved details could not be read.");
    expect(voice.textContent).not.toContain("opaque-character-fixture");
    expect(voice.textContent).not.toContain("openai");
    testing.fireEvent.change(profile.getByRole("textbox", { name: "Role of character 1" }), { target: { value: "Pilot" } });
    testing.fireEvent.click(profile.getByRole("button", { name: "Done editing" }));
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    await testing.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(edit).toHaveBeenCalledTimes(1);
    const [id, changed] = edit.mock.calls[0]!;
    expect(id).toBe(book.id);
    expect(changed.studioMetadata).toBeUndefined();
    expect(changed.characters?.from[0]?.studioMetadata).toEqual(charRaw);
    expect(changed.characters?.to[0]?.studioMetadata).toEqual(charRaw);
    expect(changed.characters?.to[0]?.role).toBe("Pilot");
    expect(book.studioMetadata).toEqual(bookRaw);
    expect(forbidden).not.toHaveBeenCalled();
  });

  test("absent or tags-only details add no notice; desktop provider readiness remains unverified", () => {
    const rendered = testing.render(<PortableVoiceIntentNotice scope="narrator" metadata={undefined} browserBuild={false} />);
    expect(rendered.queryByTestId("narrator-voice-intent")).toBeNull();
    rendered.rerender(<PortableVoiceIntentNotice scope="narrator" metadata={{ version: 1, tags: ["Fixture"] }} browserBuild={false} />);
    expect(rendered.queryByTestId("narrator-voice-intent")).toBeNull();
    rendered.rerender(<PortableVoiceIntentNotice scope="narrator" metadata={{ version: 1, narrator: provider }} browserBuild={false} />);
    const notice = rendered.getByTestId("narrator-voice-intent");
    expect(notice.textContent).toContain("Voice availability and the provider connection have not been verified on this device.");
    expect(notice.textContent).toContain("Opening this view does not select or play a voice.");
    expect(notice.textContent).not.toContain("unavailable in this build");
  });
});
