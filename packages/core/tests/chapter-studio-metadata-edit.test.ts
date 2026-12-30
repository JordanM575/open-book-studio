import { expect, test } from "bun:test";
import { prepareChapterStudioMetadataDraft } from "../src/chapter-studio-metadata-edit";
import { countWords, parseChapterFile, serializeChapter } from "../src/markdown";
import { chapterMetaSchema } from "../src/schema";

const narrator = { id: "cue_narrator01", speaker: { kind: "narrator" }, text: "Hidden cue." } as const;
const character = { id: "cue_character01", speaker: { kind: "character", characterId: "char_example001" }, text: "Another cue." } as const;
const existing = { version: 1, tags: ["One"], futureEnvelope: { kept: ["Opaque"] }, narration: [
  { ...narrator, futureCue: { retained: true } }, character
] };

test("explicit chapter inspector drafts preserve unknown saved fields and prose", () => {
  const base = chapterMetaSchema.parse({ id: "ch_inspector01", title: "The Ferry", order: 1,
    createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", notes: "Original notes." });
  const body = "The ferry left.\n";
  const raw = serializeChapter({ ...base, studioMetadata: existing }, body);
  const parsed = parseChapterFile(raw, "chapter.md", base);
  const source = parsed.meta.studioMetadata;
  const unchanged = prepareChapterStudioMetadataDraft(source, { kind: "replace-narration", narration: [narrator, character] });
  expect(unchanged).toEqual({ state: "unchanged" });
  const tagged = prepareChapterStudioMetadataDraft(source, { kind: "replace-tags", tags: ["Second", "One"] });
  if (tagged.state !== "changed") throw new Error("Expected synthetic tags draft.");
  expect(tagged.metadata).toEqual({ ...existing, tags: ["Second", "One"] });
  const changedNarrator = { ...narrator, speaker: character.speaker, text: "New hidden text." };
  const newCue = { id: "cue_new00001", speaker: { kind: "narrator" }, text: "A new cue." };
  const edited = prepareChapterStudioMetadataDraft(tagged.metadata,
    { kind: "replace-narration", narration: [newCue, changedNarrator] });
  if (edited.state !== "changed") throw new Error("Expected synthetic narration draft.");
  expect(edited.metadata).toEqual({ ...existing, tags: ["Second", "One"], narration: [
    newCue, { ...changedNarrator, futureCue: { retained: true } }
  ] });
  const after = parseChapterFile(serializeChapter({ ...parsed.meta, studioMetadata: edited.metadata }, parsed.content), "chapter.md", base);
  expect(after.meta.studioMetadata).toEqual(edited.metadata);
  expect(after.content).toBe(body);
  expect(countWords(after.content)).toBe(3);
  expect(after.meta.notes).toBe("Original notes.");
  expect(after.content).not.toContain("New hidden text.");
  expect(source).toEqual(existing);
  const removed = prepareChapterStudioMetadataDraft(after.meta.studioMetadata, { kind: "replace-narration", narration: [] });
  expect(removed).toEqual({ state: "changed", metadata: { ...existing, tags: ["Second", "One"], narration: [] } });
});

test("chapter inspector no-op or refused drafts cannot fabricate empty or future metadata", () => {
  expect(prepareChapterStudioMetadataDraft(undefined, { kind: "replace-tags", tags: [] })).toEqual({ state: "unchanged" });
  expect(prepareChapterStudioMetadataDraft(undefined, { kind: "replace-narration", narration: [] })).toEqual({ state: "unchanged" });
  expect(prepareChapterStudioMetadataDraft(undefined, { kind: "replace-tags", tags: ["Exact"] }))
    .toEqual({ state: "changed", metadata: { version: 1, tags: ["Exact"] } });
  expect(prepareChapterStudioMetadataDraft(existing, { kind: "replace-tags", tags: ["One"] })).toEqual({ state: "unchanged" });
  expect(prepareChapterStudioMetadataDraft({ version: 2, opaque: "retained" }, { kind: "replace-tags", tags: ["New"] }))
    .toEqual({ state: "refused", reason: "unsupported-source" });
  expect(prepareChapterStudioMetadataDraft({ version: 1, narration: [{ id: narrator.id }] }, { kind: "replace-tags", tags: ["New"] }))
    .toEqual({ state: "refused", reason: "invalid-source" });
  for (const invalid of [
    { kind: "replace-narration", narration: [narrator, narrator] },
    { kind: "replace-narration", narration: [{ ...narrator, futureCue: "not authored" }] },
    { kind: "replace-narration", narration: [{ ...narrator, speaker: { kind: "character", characterId: "not-a-character-id" } }] },
    { kind: "replace-tags", tags: ["\n"] },
    { kind: "replace-tags", tags: ["New"], narration: [narrator] }
  ]) expect(prepareChapterStudioMetadataDraft(existing, invalid)).toEqual({ state: "refused", reason: "invalid-draft" });
});
