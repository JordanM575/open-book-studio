import { describe, expect, test } from "bun:test";
import { archiveSourceFromBytes, importLibraryArchive } from "../../src/archive/import";
import { createLibraryArchive } from "../../src/archive/export";
import { toLibraryFilePath, toLibraryPath } from "../../src/library/path";
import { LibraryService } from "../../src/library/service";
import { builtinReaderProfile } from "../../src/review/profiles";
import type { CampaignDraft } from "../../src/review/record-format";
import { InMemoryLibraryPort } from "../support/in-memory-port";
import { afterRun, authorProfile, citationFor, makeBook, readerRun, stamp } from "./record-fixtures";

const encoder = new TextEncoder();
const runId = "run_00000001";

/** The same synthetic campaign shape the checked-revision test saves, bound to a saved report. */
async function campaignDraftFor(bookId: string, reportHash: string): Promise<CampaignDraft> {
  const alpha = await builtinReaderProfile("alpha");
  const planned = [{ start: citationFor(bookId).start, end: citationFor(bookId).end }];
  return {
    status: "incomplete",
    profile: { id: alpha.id, version: alpha.version, digest: alpha.digest },
    sources: [
      {
        sourceId: "source-1",
        bookId,
        chapterId: "ch_123456",
        title: "Synthetic chapter",
        position: 1,
        version: 3,
        hash: "a".repeat(64),
        planned
      }
    ],
    stages: [
      {
        stageId: "stage-1",
        kind: "range",
        sourceIds: ["source-1"],
        planned,
        status: "completed",
        report: { runId, hash: reportHash },
        at: afterRun
      }
    ],
    synthesis: [],
    plannedAt: stamp,
    sourceBytes: 40
  };
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

async function exportBytes(port: InMemoryLibraryPort) {
  const archive = await createLibraryArchive({ storage: port, runtime: port }, { appVersion: "synthetic" });
  const chunks: Uint8Array[] = [];
  for await (const chunk of archive.chunks) chunks.push(chunk);
  return { manifest: archive.manifest, bytes: concat(chunks) };
}

/** Save one of each record kind through the checked store. */
async function seedReviewRecords(bookId: string, library: LibraryService) {
  const profile = await authorProfile();
  await library.reviewRecords.saveProfile(bookId, profile, { kind: "absent" });
  const created = await library.reviewRecords.createReport(bookId, await readerRun(bookId));
  await library.reviewRecords.recordDisposition(bookId, runId, { findingId: "finding-1", state: "ignored" });
  await library.reviewRecords.saveCampaign(
    bookId,
    "campaign-1",
    await campaignDraftFor(bookId, created.report.hash),
    { kind: "absent" }
  );
  return { profileId: profile.id, reportHash: created.report.hash };
}

describe("saved-review archive transport", () => {
  test("saved report, disposition, profile and campaign ride the portable archive byte-identically (039 T015 D1)", async () => {
    const { library, book, port } = await makeBook();
    const { profileId } = await seedReviewRecords(book.id, library);

    const expected = [
      `books/${book.id}/reviews/${runId}.json`,
      `books/${book.id}/reviews/dispositions/${runId}.json`,
      `books/${book.id}/reviews/profiles/${profileId}.json`,
      `books/${book.id}/reviews/campaigns/campaign-1.json`
    ].sort();
    const sourceListing = await library.reviewRecords.listReports(book.id);
    const sourceReport = await library.reviewRecords.readReport(book.id, runId);
    const sourceDispositions = await library.reviewRecords.readDispositions(book.id, runId);
    const sourceProfile = await library.reviewRecords.readProfile(book.id, profileId);
    const sourceCampaign = await library.reviewRecords.readCampaign(book.id, "campaign-1");
    expect(sourceReport?.hash).toBeDefined();
    expect(sourceDispositions?.hash).toBeDefined();
    expect(sourceProfile?.hash).toBeDefined();
    expect(sourceCampaign?.hash).toBeDefined();

    const { manifest, bytes } = await exportBytes(port);
    const reviewEntries = manifest.entries.filter((entry) => entry.path.includes("/reviews/"));
    expect(reviewEntries.map((entry) => entry.path).sort()).toEqual(expected);

    const target = new InMemoryLibraryPort();
    await importLibraryArchive(archiveSourceFromBytes(bytes), target, target);
    for (const entry of reviewEntries) {
      const path = toLibraryPath(entry.path.split("/"));
      const source = await port.readFile(path);
      const destination = await target.readFile(path);
      expect(destination?.sha256).toBe(entry.sha256);
      expect(destination?.bytes).toEqual(source?.bytes);
    }

    const imported = await LibraryService.open({ storage: target, runtime: target });
    expect(await imported.reviewRecords.listReports(book.id)).toEqual(sourceListing);
    expect((await imported.reviewRecords.readReport(book.id, runId))?.hash).toBe(sourceReport?.hash);
    expect((await imported.reviewRecords.readDispositions(book.id, runId))?.hash).toBe(sourceDispositions?.hash);
    expect((await imported.reviewRecords.readProfile(book.id, profileId))?.hash).toBe(sourceProfile?.hash);
    expect((await imported.reviewRecords.readCampaign(book.id, "campaign-1"))?.hash).toBe(sourceCampaign?.hash);
  });

  test("trashed-book reviews ride the portable archive byte-identically (039 T015 D2)", async () => {
    const { library, book, port } = await makeBook();
    const { profileId } = await seedReviewRecords(book.id, library);
    const { trashedAt } = await library.deleteBook(book.id);

    const expected = [
      `${trashedAt}/reviews/${runId}.json`,
      `${trashedAt}/reviews/dispositions/${runId}.json`,
      `${trashedAt}/reviews/profiles/${profileId}.json`,
      `${trashedAt}/reviews/campaigns/campaign-1.json`
    ].sort();

    const { manifest, bytes } = await exportBytes(port);
    const reviewEntries = manifest.entries.filter((entry) => entry.path.includes("/reviews/"));
    expect(reviewEntries.map((entry) => entry.path).sort()).toEqual(expected);

    const target = new InMemoryLibraryPort();
    await importLibraryArchive(archiveSourceFromBytes(bytes), target, target);
    for (const entry of reviewEntries) {
      const path = toLibraryPath(entry.path.split("/"));
      const source = await port.readFile(path);
      const destination = await target.readFile(path);
      expect(destination?.sha256).toBe(entry.sha256);
      expect(destination?.bytes).toEqual(source?.bytes);
    }

    const imported = await LibraryService.open({ storage: target, runtime: target });
    const sourceList = await library.reviewRecords.listReports(book.id).then(
      () => null,
      (error: unknown) => error
    );
    const importedList = await imported.reviewRecords.listReports(book.id).then(
      () => null,
      (error: unknown) => error
    );
    expect(sourceList).toMatchObject({ code: "not-found" });
    expect(importedList).toMatchObject({ code: "not-found" });
    expect((importedList as Error)?.message).toBe((sourceList as Error)?.message);
    await expect(library.reviewRecords.readReport(book.id, runId)).rejects.toMatchObject({ code: "not-found" });
    await expect(imported.reviewRecords.readReport(book.id, runId)).rejects.toMatchObject({ code: "not-found" });
  });

  test("a corrupt reviews file rides the portable archive byte-identically and surfaces as a list issue (039 T015 D3)", async () => {
    const { library, book, port } = await makeBook();
    const created = await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    const corrupt = encoder.encode("{}");
    const corruptPath = toLibraryFilePath(["books", book.id, "reviews", "bad.json"]);
    await port.commitFile(corruptPath, corrupt, { kind: "any" });

    const sourceListing = await library.reviewRecords.listReports(book.id);
    expect(sourceListing.total).toBe(1);
    expect(sourceListing.reports.map((report) => report.id)).toEqual([runId]);
    expect(sourceListing.issues.map((issue) => issue.fileName)).toEqual(["bad.json"]);
    expect(sourceListing.issues.map((issue) => issue.code)).toEqual(["corrupt"]);

    const { manifest, bytes } = await exportBytes(port);
    expect(manifest.entries.map((entry) => entry.path)).toContain(`books/${book.id}/reviews/bad.json`);

    const target = new InMemoryLibraryPort();
    await importLibraryArchive(archiveSourceFromBytes(bytes), target, target);
    expect((await target.readFile(corruptPath))?.bytes).toEqual(corrupt);

    const imported = await LibraryService.open({ storage: target, runtime: target });
    expect(await imported.reviewRecords.listReports(book.id)).toEqual(sourceListing);
    expect((await imported.reviewRecords.readReport(book.id, runId))?.hash).toBe(created.report.hash);
  });
});
