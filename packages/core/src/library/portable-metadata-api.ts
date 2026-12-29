import { z } from "zod";
import type { Result } from "../ipc";
import {
  bookTagsEditSchema, chapterPortableEditSchema, type BookTagsEdit, type ChapterPortableEdit,
  type BookPortableMetadataSnapshot, type ChapterPortableMetadataSnapshot, type PortableMetadataWriteResult
} from "../portable-metadata";

const bookId = bookTagsEditSchema.shape.bookId;
const chapterId = z.string().regex(/^ch_[A-Za-z0-9-]{6,}$/);
const token = z.string().uuid();
const bookScope = z.strictObject({ bookId });
const chapterScope = z.strictObject({ bookId, chapterId });
const bookWrite = z.strictObject({ libraryToken: token, edit: bookTagsEditSchema });
const chapterWrite = z.strictObject({ libraryToken: token, edit: chapterPortableEditSchema });

export type PortableMetadataReadReceipt<T> = { libraryToken: string; snapshot: T };
export interface PortableMetadataApi {
  readBook(scope: z.infer<typeof bookScope>): Promise<Result<PortableMetadataReadReceipt<BookPortableMetadataSnapshot>>>;
  readChapter(scope: z.infer<typeof chapterScope>): Promise<Result<PortableMetadataReadReceipt<ChapterPortableMetadataSnapshot>>>;
  saveBookTags(input: z.infer<typeof bookWrite>): Promise<Result<PortableMetadataWriteResult<BookPortableMetadataSnapshot>>>;
  saveChapter(input: z.infer<typeof chapterWrite>): Promise<Result<PortableMetadataWriteResult<ChapterPortableMetadataSnapshot>>>;
}

type PortableMetadataHostApi = { [K in keyof PortableMetadataApi]: (request: unknown) => ReturnType<PortableMetadataApi[K]> };

export const portableMetadataChannels = {
  readBook: "portableMetadata:readBook", readChapter: "portableMetadata:readChapter",
  saveBookTags: "portableMetadata:saveBookTags", saveChapter: "portableMetadata:saveChapter"
} as const;

interface Writer {
  readBookPortableMetadata(bookId: string): Promise<BookPortableMetadataSnapshot>;
  readChapterPortableMetadata(bookId: string, chapterId: string): Promise<ChapterPortableMetadataSnapshot>;
  saveBookTags(input: BookTagsEdit, beforePort: () => boolean): Promise<PortableMetadataWriteResult<BookPortableMetadataSnapshot>>;
  saveChapterPortableMetadata(input: ChapterPortableEdit, beforePort: () => boolean): Promise<PortableMetadataWriteResult<ChapterPortableMetadataSnapshot>>;
}

const ok = <T>(data: T): Result<T> => ({ ok: true, data });
const refused = (code: string, message: string): Result<never> => ({ ok: false, error: { code, message, outcome: "refused" } });
const badInput = () => refused("invalid", "The author metadata request is invalid.");
const changed = () => refused("invalid", "The current library has changed. Read the saved metadata again.");
const held = () => refused("saved-source-required", "Save this chapter before changing its author metadata.");
const unreadable = () => refused("io", "The saved author metadata could not be read safely.");
const unresolved = <T>(): Result<PortableMetadataWriteResult<T>> => ok({ status: "unresolved" });

// Keep opaque extension fields on disk. Only recognized, validated author intent is
// returned to the inspector; no raw record, host path, or unknown extension crosses the route.
function bookView(view: BookPortableMetadataSnapshot): BookPortableMetadataSnapshot {
  const metadata = view.metadata;
  if (metadata.status !== "supported") return { ...view, metadata };
  const { version, tags, narrator } = metadata.metadata;
  return { bookId: view.bookId, bookHash: view.bookHash, metadata: { status: "supported", metadata: {
    version, ...(tags === undefined ? {} : { tags }), ...(narrator === undefined ? {} : { narrator })
  } } };
}

function chapterView(view: ChapterPortableMetadataSnapshot): ChapterPortableMetadataSnapshot {
  const metadata = view.metadata;
  if (metadata.status !== "supported") return { ...view, metadata };
  const { version, tags, narration } = metadata.metadata;
  return { bookId: view.bookId, chapterId: view.chapterId, bookHash: view.bookHash,
    baseVersion: view.baseVersion, baseHash: view.baseHash, metadata: { status: "supported", metadata: {
      version, ...(tags === undefined ? {} : { tags }),
      ...(narration === undefined ? {} : { narration: narration.map(({ id, speaker, text }) => ({ id, speaker, text })) })
    } } };
}

function writeView<T>(result: PortableMetadataWriteResult<T>, project: (snapshot: T) => T): PortableMetadataWriteResult<T> {
  return result.status === "saved" || result.status === "unchanged"
    ? { status: result.status, snapshot: project(result.snapshot) } : result;
}

/** One local route owner. Token only binds a read to the currently selected physical
 * library object; it is not authentication or cross-process atomicity. The core writer
 * remains the checked hash/byte authority and rechecks the live sync guard before port entry.
 * An asynchronous recovery check is only a preflight, not a cross-process lock. */
export function createPortableMetadataHost<T extends Writer>(options: {
  current: () => T | null;
  newToken: () => string;
  chapterHeld: (bookId: string, chapterId: string) => boolean;
  recoveryHeld?: (bookId: string, chapterId: string) => Promise<boolean>;
}): PortableMetadataHostApi {
  let visit: { owner: T; token: string } | null = null;
  const current = () => {
    const owner = options.current();
    if (visit && visit.owner !== owner) visit = null;
    return owner;
  };
  const stillCurrent = (owner: T, libraryToken: string) => current() === owner && visit?.owner === owner && visit.token === libraryToken;
  const read = async <V>(work: (owner: T) => Promise<V>): Promise<Result<PortableMetadataReadReceipt<V>>> => {
    try {
      const owner = current();
      if (!owner) return changed();
      if (!visit) {
        const libraryToken = options.newToken();
        if (!token.safeParse(libraryToken).success) return unreadable();
        visit = { owner, token: libraryToken };
      }
      const libraryToken = visit.token;
      const snapshot = await work(owner);
      return stillCurrent(owner, libraryToken) ? ok({ libraryToken, snapshot }) : changed();
    } catch { return unreadable(); }
  };
  const write = async <V>(
    libraryToken: string, scope: { bookId: string; chapterId?: string },
    work: (owner: T, guard: () => boolean) => Promise<PortableMetadataWriteResult<V>>
  ): Promise<Result<PortableMetadataWriteResult<V>>> => {
    let invoked = false;
    try {
      const owner = current();
      if (!owner || !stillCurrent(owner, libraryToken)) return changed();
      const localHeld = () => scope.chapterId !== undefined && options.chapterHeld(scope.bookId, scope.chapterId);
      if (localHeld() || (scope.chapterId !== undefined && options.recoveryHeld &&
          await options.recoveryHeld(scope.bookId, scope.chapterId))) return held();
      const guard = () => stillCurrent(owner, libraryToken) && !localHeld();
      if (!guard()) return stillCurrent(owner, libraryToken) ? held() : changed();
      invoked = true;
      const result = await work(owner, guard);
      // After invocation a lost response is never proof of refusal/no publication.
      return stillCurrent(owner, libraryToken) ? ok(result) : unresolved<V>();
    } catch { return invoked ? unresolved<V>() : refused("io", "The saved author metadata could not be checked."); }
  };
  return {
    readBook: (scope) => {
      const input = bookScope.safeParse(scope);
      return input.success ? read(async (owner) => bookView(await owner.readBookPortableMetadata(input.data.bookId)))
        : Promise.resolve(badInput());
    },
    readChapter: (scope) => {
      const input = chapterScope.safeParse(scope);
      return input.success ? read(async (owner) => chapterView(await owner.readChapterPortableMetadata(input.data.bookId, input.data.chapterId)))
        : Promise.resolve(badInput());
    },
    saveBookTags: (request) => {
      const input = bookWrite.safeParse(request);
      if (!input.success) return Promise.resolve(badInput());
      const { libraryToken, edit } = input.data;
      return write(libraryToken, edit, async (owner, guard) => writeView(await owner.saveBookTags(edit, guard), bookView));
    },
    saveChapter: (request) => {
      const input = chapterWrite.safeParse(request);
      if (!input.success) return Promise.resolve(badInput());
      const { libraryToken, edit } = input.data;
      return write(libraryToken, edit, async (owner, guard) => writeView(await owner.saveChapterPortableMetadata(edit, guard), chapterView));
    }
  };
}
