import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { bookFilePath } from "../../src/library/paths";
import { toLibraryFilePath } from "../../src/library/path";
import { readSyncJournal } from "../../src/sync/journal";
import { ReviewRecordError } from "../../src/review/record-error";
import { decodeReviewRecord, encodeReviewRecord, type CampaignDraft } from "../../src/review/record-format";
import { REVIEW_RECORD_BYTES } from "../../src/review/record-json";
import {
  ReviewRecordStore, campaignPath, campaignsPath, dispositionPath, profilePath, profilesPath, reportPath,
  reviewTrashGroupPath, reviewTrashPath
} from "../../src/review/record-store";
import { builtinReaderProfile, editReaderProfile, validateReaderProfile } from "../../src/review/profiles";
import {
  afterRun, authorContent, authorProfile, citationFor, clockAt, item, makeBook, readerRun, stamp
} from "./record-fixtures";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const runId = "run_00000001";
const at = "2026-11-07T12:11:00.000Z";

function storeSource(): string {
  return readFileSync(new URL("../../src/review/record-store.ts", import.meta.url), "utf8");
}

function reviewSource(name: string): string {
  return readFileSync(new URL(`../../src/review/${name}`, import.meta.url), "utf8");
}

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

async function rejectsWithCode(promise: Promise<unknown>, code: ReviewRecordError["code"]): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ReviewRecordError);
    if (!(error instanceof ReviewRecordError)) throw error;
    expect(error.code).toBe(code);
    return;
  }
  throw new Error(`Expected a ${code} refusal`);
}

describe("checked review record store", () => {
  test("creates an immutable report through the Library queue/journal and reads it back", async () => {
    const { library, book, port } = await makeBook();
    expect(library.reviewRecords).toBeInstanceOf(ReviewRecordStore);
    const run = await readerRun(book.id);
    const created = await library.reviewRecords.createReport(book.id, run);
    expect(created.status).toBe("created");
    expect(created.report.record.id).toBe(runId);
    const file = await port.readFile(reportPath(book.id, runId));
    expect(file).not.toBeNull();
    expect(decoder.decode(file?.bytes)).not.toContain("ADJACENT_BEFORE");
    const snapshot = await library.reviewRecords.readReport(book.id, runId);
    expect(snapshot?.hash).toBe(created.report.hash);
    expect(snapshot?.record.findings[0]?.evidence[0]?.citation.quote).toBe(citationFor(book.id).quote);
    const journal = await readSyncJournal(port, "device_fixture01");
    expect(journal?.files[`books/${book.id}/reviews/${runId}.json`]?.sha256).toBe(created.report.hash);
    const listing = await library.reviewRecords.listReports(book.id);
    expect(listing).toMatchObject({ total: 1, offset: 0, limit: 50, issues: [] });
    expect(listing.reports[0]).toMatchObject({ id: runId, findings: 1, quotations: 1, books: [book.id] });
    expect(storeSource()).not.toContain("storage.commitFile");
    expect(storeSource()).not.toContain("removeFile");
    expect(storeSource()).not.toMatch(/from "node:fs"/);
    const service = readFileSync(new URL("../../src/library/service.ts", import.meta.url), "utf8");
    expect(service).toContain("new ReviewRecordStore(");
  });

  test("same-id equal bytes are idempotent after the clock advances; unequal bytes keep a conflict copy", async () => {
    const clock = clockAt(afterRun);
    const { library, book, port } = await makeBook(clock);
    const run = await readerRun(book.id);
    const first = await library.reviewRecords.createReport(book.id, run);
    clock.value = at;
    const again = await library.reviewRecords.createReport(book.id, run);
    expect(again.status).toBe("unchanged");
    expect(again.report.hash).toBe(first.report.hash);
    await port.commitFile(reportPath(book.id, runId), encoder.encode("{}"), { kind: "any" });
    let savedAs = "";
    try {
      await library.reviewRecords.createReport(book.id, run);
      throw new Error("A differing report was accepted");
    } catch (error) {
      expect(error).toBeInstanceOf(ReviewRecordError);
      if (!(error instanceof ReviewRecordError)) throw error;
      expect(error.code).toBe("conflict");
      savedAs = error.savedAs ?? "";
    }
    expect(savedAs).toMatch(new RegExp(`^books/${book.id}/conflicts/review-report\\.${runId}\\.conflict-external-edit\\.`));
    expect(decoder.decode((await port.readFile(reportPath(book.id, runId)))?.bytes)).toBe("{}");
    const copy = decodeReviewRecord(
      (await port.readFile(toLibraryFilePath(savedAs.split("/"))))?.bytes ?? new Uint8Array(),
      { kind: "review-report", bookId: book.id, allowConflictMetadata: true }
    );
    expect(copy.raw.conflictMetadata).toMatchObject({ reason: "external-edit", observed: { kind: "sha256" } });
  });

  test("a maximum-length record ID still leaves a bounded conflict name", async () => {
    const { library, book, port } = await makeBook();
    const longId = `run_${"a".repeat(187)}`;
    const longRun = await readerRun(book.id, longId);
    await library.reviewRecords.createReport(book.id, longRun);
    await port.commitFile(reportPath(book.id, longId), encoder.encode("{}"), { kind: "any" });
    let savedAs = "";
    try {
      await library.reviewRecords.createReport(book.id, longRun);
      throw new Error("A differing report was accepted");
    } catch (error) {
      expect(error).toBeInstanceOf(ReviewRecordError);
      if (!(error instanceof ReviewRecordError)) throw error;
      expect(error.code).toBe("conflict");
      savedAs = error.savedAs ?? "";
    }
    const name = savedAs.split("/").pop() ?? "";
    expect(encoder.encode(name).byteLength).toBeLessThanOrEqual(200);
    const copy = await port.readFile(toLibraryFilePath(savedAs.split("/")));
    expect(copy).not.toBeNull();
    expect(decodeReviewRecord(copy?.bytes ?? new Uint8Array(), {
      kind: "review-report", bookId: book.id, allowConflictMetadata: true
    }).record.id).toBe(longId);
  });

  test("a post-publication readback mismatch is uncertain and never retried as a copy", async () => {
    const { library, book, port } = await makeBook();
    port.commitFile = async () => ({ status: "changed", current: null, publication: "uncertain" });
    await expect(library.reviewRecords.createReport(book.id, await readerRun(book.id)))
      .rejects.toMatchObject({ code: "uncertain" });
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("an uncertain conflict-copy publication is not retried under another name", async () => {
    const clock = clockAt(afterRun);
    const { library, book, port } = await makeBook(clock);
    const original = port.commitFile.bind(port);
    port.commitFile = async (path, bytes, expected) => {
      if (path.join("/").includes("/conflicts/")) {
        return { status: "changed", current: null, publication: "uncertain" };
      }
      return original(path, bytes, expected);
    };
    const first = await authorProfile();
    const saved = await library.reviewRecords.saveProfile(book.id, first, { kind: "absent" });
    const second = await editReaderProfile(first, { ...authorContent, guidance: "Changed guidance." });
    await expect(
      library.reviewRecords.saveProfile(book.id, second, {
        kind: "sha256", value: "c".repeat(64), revision: 9
      })
    ).rejects.toMatchObject({ code: "uncertain" });
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
    expect(saved.status).toBe("saved");
  });

  test("lists reports by completion instant, not by the preserved offset spelling", async () => {
    const clock = clockAt("2026-11-07T14:00:00.000Z");
    const { library, book } = await makeBook(clock);
    const older = {
      ...(await readerRun(book.id, "run_00000001")),
      completedAt: "2026-11-07T14:00:00.000+02:00"
    };
    const newer = {
      ...(await readerRun(book.id, "run_00000002")),
      completedAt: "2026-11-07T13:00:00.000Z"
    };
    await library.reviewRecords.createReport(book.id, older);
    await library.reviewRecords.createReport(book.id, newer);
    const listing = await library.reviewRecords.listReports(book.id);
    expect(listing.reports.map((report) => report.id)).toEqual(["run_00000002", "run_00000001"]);
  });

  test("serialized disposition writers lose no event and preserve unknown fields", async () => {
    const clock = clockAt(afterRun);
    const { library, book, port } = await makeBook(clock);
    await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    clock.value = at;
    const first = await library.reviewRecords.recordDisposition(book.id, runId, {
      findingId: "finding-1",
      state: "ignored"
    });
    expect(first.status).toBe("saved");
    expect(first.record.record.revision).toBe(1);
    const rawFile = await port.readFile(dispositionPath(book.id, runId));
    const raw = JSON.parse(decoder.decode(rawFile?.bytes)) as Record<string, unknown>;
    raw.future = { keep: true, nested: [" literal "] };
    const rawEntry = item(raw.dispositions as Array<Record<string, unknown>>);
    rawEntry.futureEntry = "keep";
    rawEntry.events = [{ ...item(rawEntry.events as Array<Record<string, unknown>>), futureEvent: "keep" }];
    await port.commitFile(dispositionPath(book.id, runId), encoder.encode(JSON.stringify(raw)), { kind: "any" });
    clock.value = "2026-11-07T12:12:00.000Z";
    const concurrent = await Promise.all([
      library.reviewRecords.recordDisposition(book.id, runId, { findingId: "finding-1", state: "author-resolved" }),
      library.reviewRecords.recordDisposition(book.id, runId, { findingId: "finding-1", state: "reopened" })
    ]);
    expect(concurrent.every((result) => result.status === "saved")).toBe(true);
    const reopened = await library.reviewRecords.readDispositions(book.id, runId);
    expect(reopened?.record.revision).toBe(3);
    expect(reopened?.record.dispositions[0]?.events.map((event) => event.sequence)).toEqual([1, 2, 3]);
    const reopenedRaw = reopened?.raw;
    if (!reopenedRaw) throw new Error("Expected reopened dispositions");
    expect(reopenedRaw.future).toEqual({ keep: true, nested: [" literal "] });
    const reopenedEntry = item(reopenedRaw.dispositions as Array<Record<string, unknown>>);
    expect(reopenedEntry.futureEntry).toBe("keep");
    const events = reopenedEntry.events as Array<Record<string, unknown>>;
    expect(item(events).futureEvent).toBe("keep");
    expect(item(events, 1).to).toBeDefined();
    expect(item(events, 2).to).toBe("reopened");
    const reopenedReport = await library.reviewRecords.readReport(book.id, runId);
    if (!reopenedReport) throw new Error("Expected the saved report");
    expect(reopened?.record.report.hash).toBe(reopenedReport.hash);
  });

  test("a writer that changes the file underneath the save keeps a conflict copy", async () => {
    const clock = clockAt(afterRun);
    const { library, book, port } = await makeBook(clock);
    await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    clock.value = at;
    await library.reviewRecords.recordDisposition(book.id, runId, { findingId: "finding-1", state: "ignored" });
    const original = port.commitFile.bind(port);
    const active = dispositionPath(book.id, runId).join("/");
    let armed = true;
    port.commitFile = async (path, bytes, expected) => {
      if (armed && path.join("/") === active && expected.kind === "sha256") {
        armed = false;
        const current = await port.readFile(path);
        const external = JSON.parse(decoder.decode(current?.bytes)) as Record<string, unknown>;
        external.outside = "writer";
        await original(path, encoder.encode(JSON.stringify(external)), { kind: "any" });
      }
      return original(path, bytes, expected);
    };
    clock.value = "2026-11-07T12:12:00.000Z";
    let savedAs = "";
    try {
      await library.reviewRecords.recordDisposition(book.id, runId, { findingId: "finding-1", state: "author-resolved" });
      throw new Error("A stale base was accepted");
    } catch (error) {
      expect(error).toBeInstanceOf(ReviewRecordError);
      if (!(error instanceof ReviewRecordError)) throw error;
      expect(error.code).toBe("conflict");
      savedAs = error.savedAs ?? "";
    }
    expect(savedAs).toContain(`books/${book.id}/conflicts/review-dispositions.${runId}.conflict-external-edit.`);
    const activeNow = JSON.parse(decoder.decode((await port.readFile(dispositionPath(book.id, runId)))?.bytes)) as Record<string, unknown>;
    expect(activeNow.outside).toBe("writer");
    expect((activeNow.dispositions as Array<Record<string, unknown>>)[0]?.state).toBe("ignored");
  });

  test("report trash keeps the disposition with it, survives a destination collision and restores only into free paths", async () => {
    const clock = clockAt(afterRun);
    const { library, book, port } = await makeBook(clock);
    await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    clock.value = at;
    await library.reviewRecords.recordDisposition(book.id, runId, { findingId: "finding-1", state: "ignored" });
    const reportHash = (await library.reviewRecords.readReport(book.id, runId))?.hash;
    const dispositionHash = (await library.reviewRecords.readDispositions(book.id, runId))?.hash;
    expect(reportHash).toBeDefined();
    expect(dispositionHash).toBeDefined();
    const stampText = clock.value.replace(/[:.]/g, "-");
    const collision = reviewTrashGroupPath(book.id, stampText);
    await port.ensureDirectory(collision);
    const keep = toLibraryFilePath([...collision, "keep.txt"]);
    await port.commitFile(keep, encoder.encode("keep"), { kind: "absent" });
    const trashed = await library.reviewRecords.trashReport(book.id, runId);
    expect(trashed.status).toBe("trashed");
    if (trashed.status !== "trashed") throw new Error("Expected trash");
    expect(trashed.trashedAt).toBe(reviewTrashGroupPath(book.id, `${stampText}-2`).join("/"));
    expect(trashed.files).toHaveLength(2);
    expect(decoder.decode((await port.readFile(keep))?.bytes)).toBe("keep");
    expect(await port.readFile(reportPath(book.id, runId))).toBeNull();
    expect(await port.readFile(dispositionPath(book.id, runId))).toBeNull();
    const restored = await library.reviewRecords.restoreReport(book.id, runId, trashed.trashedAt);
    expect(restored.report?.hash).toBe(reportHash);
    expect(restored.dispositions?.hash).toBe(dispositionHash);
    expect((await library.reviewRecords.readReport(book.id, runId))?.hash).toBe(reportHash);
    await expect(library.reviewRecords.restoreReport(book.id, runId, trashed.trashedAt)).rejects.toThrow("no longer in the trash");
    const trashedAgain = await library.reviewRecords.trashReport(book.id, runId);
    if (trashedAgain.status !== "trashed") throw new Error("Expected second trash");
    await port.commitFile(reportPath(book.id, runId), encoder.encode("intruder"), { kind: "absent" });
    await expect(library.reviewRecords.restoreReport(book.id, runId, trashedAgain.trashedAt)).rejects.toThrow("already occupies");
    const group = trashedAgain.trashedAt.split("/");
    expect(await port.readFile(toLibraryFilePath([...group, `${runId}.json`]))).not.toBeNull();
    expect(await library.reviewRecords.trashReport(book.id, "run_missing01")).toEqual({ status: "missing" });
  });

  test("lists pages in order and reports unreadable entries without rewriting them", async () => {
    const { library, book, port } = await makeBook();
    await library.reviewRecords.createReport(book.id, await readerRun(book.id, "run_00000001"));
    await library.reviewRecords.createReport(book.id, await readerRun(book.id, "run_00000002"));
    await port.commitFile(
      toLibraryFilePath(["books", book.id, "reviews", "bad.json"]),
      encoder.encode("{}"),
      { kind: "any" }
    );
    await port.commitFile(
      toLibraryFilePath(["books", book.id, "reviews", "future.json"]),
      encoder.encode('{"schemaVersion":2}'),
      { kind: "any" }
    );
    const first = await library.reviewRecords.listReports(book.id, { limit: 1 });
    expect(first.total).toBe(2);
    expect(first.reports).toHaveLength(1);
    expect(first.reports[0]?.id).toBe("run_00000001");
    expect(first.issues.map((issue) => issue.fileName)).toEqual(["bad.json", "future.json"]);
    expect(first.issues.map((issue) => issue.code)).toEqual(["corrupt", "newer-schema"]);
    const second = await library.reviewRecords.listReports(book.id, { offset: 1, limit: 1 });
    expect(second.reports[0]?.id).toBe("run_00000002");
    expect(await port.readFile(toLibraryFilePath(["books", book.id, "reviews", "bad.json"]))).not.toBeNull();
    await expect(library.reviewRecords.listReports(book.id, { limit: 201 })).rejects.toThrow("1 to 200");
  });

  test("author lenses and campaigns are checked revisions and refuse stale or foreign references", async () => {
    const clock = clockAt(afterRun);
    const { library, book, port } = await makeBook(clock);
    const firstProfile = await authorProfile();
    const saved = await library.reviewRecords.saveProfile(book.id, firstProfile, { kind: "absent" });
    expect(saved.status).toBe("saved");
    expect(saved.record.record.revision).toBe(1);
    expect((await library.reviewRecords.readProfile(book.id, firstProfile.id))?.record.profile.digest).toBe(firstProfile.digest);
    clock.value = at;
    const secondProfile = await editReaderProfile(firstProfile, { ...authorContent, guidance: "Changed guidance." });
    const updated = await library.reviewRecords.saveProfile(book.id, secondProfile, {
      kind: "sha256",
      value: saved.record.hash,
      revision: 1
    });
    expect(updated.record.record.revision).toBe(2);
    // Two authors editing version 1 into different version 2 lenses: the loser keeps a copy.
    const rivalProfile = await editReaderProfile(firstProfile, { ...authorContent, guidance: "Rival guidance." });
    let savedAs = "";
    try {
      await library.reviewRecords.saveProfile(book.id, rivalProfile, {
        kind: "sha256",
        value: saved.record.hash,
        revision: 1
      });
      throw new Error("A stale lens edit was accepted");
    } catch (error) {
      expect(error).toBeInstanceOf(ReviewRecordError);
      if (!(error instanceof ReviewRecordError)) throw error;
      expect(error.code).toBe("conflict");
      savedAs = error.savedAs ?? "";
    }
    expect(savedAs).toContain(`books/${book.id}/conflicts/`);
    const thirdProfile = await editReaderProfile(secondProfile, { ...authorContent, guidance: "Third guidance." });
    await expect(
      library.reviewRecords.saveProfile(book.id, thirdProfile, { kind: "sha256", value: saved.record.hash, revision: 1 })
    ).rejects.toThrow("changed since it was read");
    await expect(
      library.reviewRecords.saveProfile(book.id, thirdProfile, { kind: "sha256", value: "c".repeat(64), revision: 9 })
    ).rejects.toThrow("changed since it was read");
    const alpha = await builtinReaderProfile("alpha");
    const run = await readerRun(book.id);
    const created = await library.reviewRecords.createReport(book.id, run);
    const planned = [{ start: citationFor(book.id).start, end: citationFor(book.id).end }];
    const draft: CampaignDraft = {
      status: "incomplete",
      profile: { id: alpha.id, version: alpha.version, digest: alpha.digest },
      sources: [
        {
          sourceId: "source-1",
          bookId: book.id,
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
          report: { runId, hash: created.report.hash },
          at: afterRun
        }
      ],
      synthesis: [],
      plannedAt: stamp,
      sourceBytes: 40
    };
    const campaign = await library.reviewRecords.saveCampaign(book.id, "campaign-1", draft, { kind: "absent" });
    expect(campaign.record.record.plan.items).toBe(1);
    expect((await library.reviewRecords.readCampaign(book.id, "campaign-1"))?.record.stages[0]?.report?.hash).toBe(created.report.hash);
    const seededFile = await port.readFile(campaignPath(book.id, "campaign-1"));
    const seededCampaign = JSON.parse(decoder.decode(seededFile?.bytes)) as Record<string, unknown>;
    seededCampaign.futureRoot = { keep: true };
    item(seededCampaign.sources as Array<Record<string, unknown>>).futureSource = "keep";
    item(seededCampaign.stages as Array<Record<string, unknown>>).futureStage = "keep";
    await port.commitFile(campaignPath(book.id, "campaign-1"), encoder.encode(JSON.stringify(seededCampaign)), { kind: "any" });
    const seededHash = (await port.readFile(campaignPath(book.id, "campaign-1")))?.sha256;
    if (!seededHash) throw new Error("Expected a seeded campaign");
    clock.value = "2026-11-07T12:20:00.000Z";
    const updatedCampaign = await library.reviewRecords.saveCampaign(book.id, "campaign-1", draft, {
      kind: "sha256",
      value: seededHash,
      revision: 1
    });
    expect(updatedCampaign.record.record.revision).toBe(2);
    expect(updatedCampaign.record.raw.futureRoot).toEqual({ keep: true });
    expect(item(updatedCampaign.record.raw.sources as Array<Record<string, unknown>>).futureSource).toBe("keep");
    expect(item(updatedCampaign.record.raw.stages as Array<Record<string, unknown>>).futureStage).toBe("keep");
    await expect(
      library.reviewRecords.saveCampaign(
        book.id,
        "campaign-2",
        {
          ...draft,
          stages: [{ ...draft.stages[0]!, report: { runId, hash: "c".repeat(64) } }]
        },
        { kind: "absent" }
      )
    ).rejects.toThrow("another version of a saved review");
    await expect(
      library.reviewRecords.saveCampaign(
        book.id,
        "campaign-3",
        {
          ...draft,
          stages: [{ ...draft.stages[0]!, report: { runId: "run_99999999", hash: created.report.hash } }]
        },
        { kind: "absent" }
      )
    ).rejects.toThrow("missing");
    const trashedProfile = await library.reviewRecords.trashProfile(book.id, firstProfile.id);
    expect(trashedProfile.status).toBe("trashed");
    expect(await port.readFile(profilePath(book.id, firstProfile.id))).toBeNull();
    if (trashedProfile.status !== "trashed") throw new Error("Expected profile trash");
    const restoredProfile = await library.reviewRecords.restoreProfile(book.id, firstProfile.id, trashedProfile.trashedAt);
    expect(restoredProfile.hash).toHaveLength(64);
    const trashedCampaign = await library.reviewRecords.trashCampaign(book.id, "campaign-1");
    if (trashedCampaign.status !== "trashed") throw new Error("Expected campaign trash");
    expect(await port.readFile(campaignPath(book.id, "campaign-1"))).toBeNull();
    expect((await library.reviewRecords.restoreCampaign(book.id, "campaign-1", trashedCampaign.trashedAt)).hash).toHaveLength(64);
    expect(reviewTrashPath(book.id).join("/")).toBe(`.studio/trash/${book.id}/reviews`);
  });

  test("a newer-schema campaign occupant refuses trash and stays whole", async () => {
    const { library, book, port } = await makeBook();
    const occupant = encoder.encode('{"schemaVersion":2}');
    await port.commitFile(campaignPath(book.id, "campaign-v2"), occupant, { kind: "any" });
    await expect(library.reviewRecords.trashCampaign(book.id, "campaign-v2"))
      .rejects.toMatchObject({ code: "newer-schema" });
    expect((await port.readFile(campaignPath(book.id, "campaign-v2")))?.bytes).toEqual(occupant);
    expect(await port.listDirectory(reviewTrashPath(book.id))).toHaveLength(0);
  });

  test("a corrupt campaign occupant still trashes raw, and restore refuses it at decode", async () => {
    const { library, book, port } = await makeBook();
    const occupant = encoder.encode("not json{{{");
    await port.commitFile(campaignPath(book.id, "campaign-corrupt"), occupant, { kind: "any" });
    const trashed = await library.reviewRecords.trashCampaign(book.id, "campaign-corrupt");
    expect(trashed.status).toBe("trashed");
    if (trashed.status !== "trashed") throw new Error("Expected corrupt campaign trash");
    expect(await port.readFile(campaignPath(book.id, "campaign-corrupt"))).toBeNull();
    const group = trashed.trashedAt.split("/");
    expect((await port.readFile(toLibraryFilePath([...group, "campaigns", "campaign-corrupt.json"])))?.bytes)
      .toEqual(occupant);
    await expect(library.reviewRecords.restoreCampaign(book.id, "campaign-corrupt", trashed.trashedAt))
      .rejects.toMatchObject({ code: "corrupt" });
  });

  test("a torn campaign manifest trashes raw instead of misreading as newer-schema", async () => {
    const { library, book, port } = await makeBook();
    const occupant = encoder.encode('{"schemaVersion":2,"kind":"review-camp');
    await port.commitFile(campaignPath(book.id, "campaign-torn"), occupant, { kind: "any" });
    const trashed = await library.reviewRecords.trashCampaign(book.id, "campaign-torn");
    expect(trashed.status).toBe("trashed");
    if (trashed.status !== "trashed") throw new Error("Expected torn campaign trash");
    expect(await port.readFile(campaignPath(book.id, "campaign-torn"))).toBeNull();
    const group = trashed.trashedAt.split("/");
    expect((await port.readFile(toLibraryFilePath([...group, "campaigns", "campaign-torn.json"])))?.bytes)
      .toEqual(occupant);
  });

  test("a string schemaVersion is not newer-schema, so its campaign trashes raw", async () => {
    const { library, book, port } = await makeBook();
    const occupant = encoder.encode('{"schemaVersion":"2"}');
    await port.commitFile(campaignPath(book.id, "campaign-strver"), occupant, { kind: "any" });
    const trashed = await library.reviewRecords.trashCampaign(book.id, "campaign-strver");
    expect(trashed.status).toBe("trashed");
    if (trashed.status !== "trashed") throw new Error("Expected string-version campaign trash");
    expect(await port.readFile(campaignPath(book.id, "campaign-strver"))).toBeNull();
  });

  test("an over-limit schema-2 occupant trashes raw because the guard never refuses on size", async () => {
    const { library, book, port } = await makeBook();
    const occupant = encoder.encode(`{"schemaVersion":2,"pad":"${"x".repeat(REVIEW_RECORD_BYTES)}"}`);
    expect(occupant.byteLength).toBeGreaterThan(REVIEW_RECORD_BYTES);
    await port.commitFile(campaignPath(book.id, "campaign-overlimit"), occupant, { kind: "any" });
    const trashed = await library.reviewRecords.trashCampaign(book.id, "campaign-overlimit");
    expect(trashed.status).toBe("trashed");
    if (trashed.status !== "trashed") throw new Error("Expected over-limit campaign trash");
    expect(await port.readFile(campaignPath(book.id, "campaign-overlimit"))).toBeNull();
    const group = trashed.trashedAt.split("/");
    expect((await port.readFile(toLibraryFilePath([...group, "campaigns", "campaign-overlimit.json"])))?.bytes)
      .toEqual(occupant);
  });

  test("a fractional schemaVersion is not newer-schema, so its campaign trashes raw", async () => {
    const { library, book, port } = await makeBook();
    const occupant = encoder.encode('{"schemaVersion":2.5}');
    await port.commitFile(campaignPath(book.id, "campaign-fracver"), occupant, { kind: "any" });
    const trashed = await library.reviewRecords.trashCampaign(book.id, "campaign-fracver");
    expect(trashed.status).toBe("trashed");
    if (trashed.status !== "trashed") throw new Error("Expected fractional-version campaign trash");
    expect(await port.readFile(campaignPath(book.id, "campaign-fracver"))).toBeNull();
  });

  test("a schema-2 campaign occupant refuses saves and keeps no conflict copy", async () => {
    const { library, book, port } = await makeBook();
    const alpha = await builtinReaderProfile("alpha");
    const created = await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    const planned = [{ start: citationFor(book.id).start, end: citationFor(book.id).end }];
    const draft: CampaignDraft = {
      status: "incomplete",
      profile: { id: alpha.id, version: alpha.version, digest: alpha.digest },
      sources: [
        {
          sourceId: "source-1",
          bookId: book.id,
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
          report: { runId, hash: created.report.hash },
          at: afterRun
        }
      ],
      synthesis: [],
      plannedAt: stamp,
      sourceBytes: 40
    };
    const campaign = await library.reviewRecords.saveCampaign(book.id, "campaign-1", draft, { kind: "absent" });
    const occupant = encoder.encode('{"schemaVersion":2}');
    await port.commitFile(campaignPath(book.id, "campaign-1"), occupant, { kind: "any" });
    await expect(library.reviewRecords.saveCampaign(book.id, "campaign-1", draft, { kind: "absent" }))
      .rejects.toMatchObject({ code: "newer-schema" });
    await expect(library.reviewRecords.saveCampaign(book.id, "campaign-1", draft, {
      kind: "sha256",
      value: campaign.record.hash,
      revision: 1
    })).rejects.toMatchObject({ code: "newer-schema" });
    expect((await port.readFile(campaignPath(book.id, "campaign-1")))?.bytes).toEqual(occupant);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("refuses an unavailable or foreign owning book and never writes outside reviews", async () => {
    const { library, book, port } = await makeBook();
    const run = await readerRun(book.id);
    await expect(library.reviewRecords.createReport("book_999999", run)).rejects.toThrow("owning book");
    const bookFile = await port.readFile(bookFilePath(book.id));
    expect(bookFile).not.toBeNull();
    const before = decoder.decode(bookFile?.bytes);
    await library.reviewRecords.createReport(book.id, run);
    expect(decoder.decode((await port.readFile(bookFilePath(book.id)))?.bytes)).toBe(before);
    expect((await port.listDirectory(reviewTrashPath(book.id))).length).toBe(0);
  });

  test("profile trash restores byte-identical with the pre-trash hash and archive path (039 T015 P1)", async () => {
    const { library, book, port } = await makeBook();
    const profile = await authorProfile();
    const saved = await library.reviewRecords.saveProfile(book.id, profile, { kind: "absent" });
    expect(saved.status).toBe("saved");
    const before = await port.readFile(profilePath(book.id, profile.id));
    if (!before) throw new Error("Expected the saved profile");
    const beforeHash = createHash("sha256").update(before.bytes).digest("hex");
    expect(before.sha256).toBe(beforeHash);
    const trashed = await library.reviewRecords.trashProfile(book.id, profile.id);
    expect(trashed.status).toBe("trashed");
    if (trashed.status !== "trashed") throw new Error("Expected profile trash");
    expect(await port.readFile(profilePath(book.id, profile.id))).toBeNull();
    const trashSlot = toLibraryFilePath([...trashed.trashedAt.split("/"), "profiles", `${profile.id}.json`]);
    expect((await port.readFile(trashSlot))?.bytes).toEqual(before.bytes);
    const restored = await library.reviewRecords.restoreProfile(book.id, profile.id, trashed.trashedAt);
    expect(restored.hash).toBe(before.sha256);
    expect(restored.hash).toBe(beforeHash);
    expect(restored.files).toEqual([profilePath(book.id, profile.id).join("/")]);
    expect((await port.readFile(profilePath(book.id, profile.id)))?.bytes).toEqual(before.bytes);
    expect((await library.reviewRecords.readProfile(book.id, profile.id))?.hash).toBe(beforeHash);
    expect(await port.readFile(trashSlot)).toBeNull();
  });

  test("campaign trash restores byte-identical with the pre-trash hash and archive path (039 T015 P2)", async () => {
    const { library, book, port } = await makeBook();
    const created = await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    const saved = await library.reviewRecords.saveCampaign(
      book.id,
      "campaign-1",
      await campaignDraftFor(book.id, created.report.hash),
      { kind: "absent" }
    );
    expect(saved.status).toBe("saved");
    const before = await port.readFile(campaignPath(book.id, "campaign-1"));
    if (!before) throw new Error("Expected the saved campaign");
    const beforeHash = createHash("sha256").update(before.bytes).digest("hex");
    expect(before.sha256).toBe(beforeHash);
    const trashed = await library.reviewRecords.trashCampaign(book.id, "campaign-1");
    expect(trashed.status).toBe("trashed");
    if (trashed.status !== "trashed") throw new Error("Expected campaign trash");
    expect(await port.readFile(campaignPath(book.id, "campaign-1"))).toBeNull();
    const trashSlot = toLibraryFilePath([...trashed.trashedAt.split("/"), "campaigns", "campaign-1.json"]);
    expect((await port.readFile(trashSlot))?.bytes).toEqual(before.bytes);
    const restored = await library.reviewRecords.restoreCampaign(book.id, "campaign-1", trashed.trashedAt);
    expect(restored.hash).toBe(before.sha256);
    expect(restored.hash).toBe(beforeHash);
    expect(restored.files).toEqual([campaignPath(book.id, "campaign-1").join("/")]);
    expect((await port.readFile(campaignPath(book.id, "campaign-1")))?.bytes).toEqual(before.bytes);
    expect((await library.reviewRecords.readCampaign(book.id, "campaign-1"))?.hash).toBe(beforeHash);
    expect(await port.readFile(trashSlot)).toBeNull();
  });

  test("profile and campaign restore into an occupied destination refuses exists and moves nothing (039 T015 N1)", async () => {
    const { library, book, port } = await makeBook();
    const profile = await authorProfile();
    await library.reviewRecords.saveProfile(book.id, profile, { kind: "absent" });
    const created = await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    await library.reviewRecords.saveCampaign(
      book.id,
      "campaign-1",
      await campaignDraftFor(book.id, created.report.hash),
      { kind: "absent" }
    );
    const trashedProfile = await library.reviewRecords.trashProfile(book.id, profile.id);
    const trashedCampaign = await library.reviewRecords.trashCampaign(book.id, "campaign-1");
    if (trashedProfile.status !== "trashed" || trashedCampaign.status !== "trashed") {
      throw new Error("Expected profile and campaign trash");
    }
    const profileSlot = toLibraryFilePath([...trashedProfile.trashedAt.split("/"), "profiles", `${profile.id}.json`]);
    const campaignSlot = toLibraryFilePath([...trashedCampaign.trashedAt.split("/"), "campaigns", "campaign-1.json"]);
    const profileTrash = await port.readFile(profileSlot);
    const campaignTrash = await port.readFile(campaignSlot);
    if (!profileTrash || !campaignTrash) throw new Error("Expected the trashed copies");
    const profileOccupant = encoder.encode("intruder-profile");
    const campaignOccupant = encoder.encode("intruder-campaign");
    await port.commitFile(profilePath(book.id, profile.id), profileOccupant, { kind: "absent" });
    await port.commitFile(campaignPath(book.id, "campaign-1"), campaignOccupant, { kind: "absent" });
    await rejectsWithCode(
      library.reviewRecords.restoreProfile(book.id, profile.id, trashedProfile.trashedAt),
      "exists"
    );
    await rejectsWithCode(
      library.reviewRecords.restoreCampaign(book.id, "campaign-1", trashedCampaign.trashedAt),
      "exists"
    );
    expect((await port.readFile(profileSlot))?.bytes).toEqual(profileTrash.bytes);
    expect((await port.readFile(campaignSlot))?.bytes).toEqual(campaignTrash.bytes);
    expect((await port.readFile(profilePath(book.id, profile.id)))?.bytes).toEqual(profileOccupant);
    expect((await port.readFile(campaignPath(book.id, "campaign-1")))?.bytes).toEqual(campaignOccupant);
  });

  test("profile restore from an empty well-formed trash stamp refuses not-found and creates nothing (039 T015 N2)", async () => {
    const { library, book, port } = await makeBook();
    const profile = await authorProfile();
    await library.reviewRecords.saveProfile(book.id, profile, { kind: "absent" });
    const trashed = await library.reviewRecords.trashProfile(book.id, profile.id);
    if (trashed.status !== "trashed") throw new Error("Expected profile trash");
    const slot = toLibraryFilePath([...trashed.trashedAt.split("/"), "profiles", `${profile.id}.json`]);
    const kept = await port.readFile(slot);
    if (!kept) throw new Error("Expected the trashed profile");
    const emptyStamp = reviewTrashGroupPath(book.id, "2099-01-01T00-00-00-000Z").join("/");
    await rejectsWithCode(library.reviewRecords.restoreProfile(book.id, profile.id, emptyStamp), "not-found");
    expect(await port.readFile(profilePath(book.id, profile.id))).toBeNull();
    expect((await port.readFile(slot))?.bytes).toEqual(kept.bytes);
    expect((await port.readFile(slot))?.sha256).toBe(kept.sha256);
  });

  test("profile restore from a foreign or malformed trash location refuses invalid and keeps the trash (039 T015 N3)", async () => {
    const { library, book, port } = await makeBook();
    const other = await library.createBook({ title: "Other synthetic review book" });
    const profile = await authorProfile();
    await library.reviewRecords.saveProfile(book.id, profile, { kind: "absent" });
    const trashed = await library.reviewRecords.trashProfile(book.id, profile.id);
    if (trashed.status !== "trashed") throw new Error("Expected profile trash");
    const slot = toLibraryFilePath([...trashed.trashedAt.split("/"), "profiles", `${profile.id}.json`]);
    const kept = await port.readFile(slot);
    if (!kept) throw new Error("Expected the trashed profile");
    const foreign = reviewTrashGroupPath(other.id, "2099-01-01T00-00-00-000Z").join("/");
    await rejectsWithCode(library.reviewRecords.restoreProfile(book.id, profile.id, foreign), "invalid");
    await rejectsWithCode(library.reviewRecords.restoreProfile(book.id, profile.id, "../escape"), "invalid");
    expect(await port.readFile(profilePath(book.id, profile.id))).toBeNull();
    expect((await port.readFile(slot))?.bytes).toEqual(kept.bytes);
    expect((await port.readFile(slot))?.sha256).toBe(kept.sha256);
  });

  test("trash of an absent profile or campaign reports missing and creates no trash group (039 T015 N4)", async () => {
    const { library, book, port } = await makeBook();
    expect(await library.reviewRecords.trashProfile(book.id, "author-lens-absent")).toEqual({ status: "missing" });
    expect(await library.reviewRecords.trashCampaign(book.id, "campaign-absent")).toEqual({ status: "missing" });
    expect(await port.listDirectory(reviewTrashPath(book.id))).toHaveLength(0);
  });

  test("an unsafe record id refuses invalid on profile and campaign trash and restore without moving anything (039 T015 N5)", async () => {
    const { library, book, port } = await makeBook();
    const profile = await authorProfile();
    await library.reviewRecords.saveProfile(book.id, profile, { kind: "absent" });
    const created = await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    await library.reviewRecords.saveCampaign(
      book.id,
      "campaign-1",
      await campaignDraftFor(book.id, created.report.hash),
      { kind: "absent" }
    );
    const trashedProfile = await library.reviewRecords.trashProfile(book.id, profile.id);
    const trashedCampaign = await library.reviewRecords.trashCampaign(book.id, "campaign-1");
    if (trashedProfile.status !== "trashed" || trashedCampaign.status !== "trashed") {
      throw new Error("Expected profile and campaign trash");
    }
    const profileSlot = toLibraryFilePath([...trashedProfile.trashedAt.split("/"), "profiles", `${profile.id}.json`]);
    const campaignSlot = toLibraryFilePath([...trashedCampaign.trashedAt.split("/"), "campaigns", "campaign-1.json"]);
    const profileTrash = await port.readFile(profileSlot);
    const campaignTrash = await port.readFile(campaignSlot);
    if (!profileTrash || !campaignTrash) throw new Error("Expected the trashed copies");
    const trashBefore = await port.listDirectory(reviewTrashPath(book.id));
    const profilesBefore = await port.listDirectory(profilesPath(book.id));
    const campaignsBefore = await port.listDirectory(campaignsPath(book.id));
    const badId = "../escape";
    await rejectsWithCode(library.reviewRecords.trashProfile(book.id, badId), "invalid");
    await rejectsWithCode(library.reviewRecords.trashCampaign(book.id, badId), "invalid");
    await rejectsWithCode(
      library.reviewRecords.restoreProfile(book.id, badId, trashedProfile.trashedAt),
      "invalid"
    );
    await rejectsWithCode(
      library.reviewRecords.restoreCampaign(book.id, badId, trashedCampaign.trashedAt),
      "invalid"
    );
    expect(await port.readFile(profilePath(book.id, profile.id))).toBeNull();
    expect(await port.readFile(campaignPath(book.id, "campaign-1"))).toBeNull();
    expect((await port.readFile(profileSlot))?.bytes).toEqual(profileTrash.bytes);
    expect((await port.readFile(campaignSlot))?.bytes).toEqual(campaignTrash.bytes);
    expect(await port.listDirectory(reviewTrashPath(book.id))).toEqual(trashBefore);
    expect(await port.listDirectory(profilesPath(book.id))).toEqual(profilesBefore);
    expect(await port.listDirectory(campaignsPath(book.id))).toEqual(campaignsBefore);
  });

  test("restore refuses corrupt when the trashed slot holds another same-kind record and moves nothing (039 T015 N6)", async () => {
    const { library, book, port } = await makeBook();
    const first = await authorProfile("author-lens-1");
    const second = await authorProfile("author-lens-2");
    await library.reviewRecords.saveProfile(book.id, first, { kind: "absent" });
    await library.reviewRecords.saveProfile(book.id, second, { kind: "absent" });
    const created = await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    await library.reviewRecords.saveCampaign(
      book.id,
      "campaign-1",
      await campaignDraftFor(book.id, created.report.hash),
      { kind: "absent" }
    );
    await library.reviewRecords.saveCampaign(
      book.id,
      "campaign-2",
      await campaignDraftFor(book.id, created.report.hash),
      { kind: "absent" }
    );
    const trashedProfile = await library.reviewRecords.trashProfile(book.id, first.id);
    const trashedCampaign = await library.reviewRecords.trashCampaign(book.id, "campaign-1");
    if (trashedProfile.status !== "trashed" || trashedCampaign.status !== "trashed") {
      throw new Error("Expected profile and campaign trash");
    }
    const profileSlot = toLibraryFilePath([...trashedProfile.trashedAt.split("/"), "profiles", `${first.id}.json`]);
    const campaignSlot = toLibraryFilePath([...trashedCampaign.trashedAt.split("/"), "campaigns", "campaign-1.json"]);
    const otherProfile = await port.readFile(profilePath(book.id, second.id));
    const otherCampaign = await port.readFile(campaignPath(book.id, "campaign-2"));
    if (!otherProfile || !otherCampaign) throw new Error("Expected the other records");
    await port.commitFile(profileSlot, otherProfile.bytes, { kind: "any" });
    await port.commitFile(campaignSlot, otherCampaign.bytes, { kind: "any" });
    await rejectsWithCode(
      library.reviewRecords.restoreProfile(book.id, first.id, trashedProfile.trashedAt),
      "corrupt"
    );
    await rejectsWithCode(
      library.reviewRecords.restoreCampaign(book.id, "campaign-1", trashedCampaign.trashedAt),
      "corrupt"
    );
    expect(await port.readFile(profilePath(book.id, first.id))).toBeNull();
    expect(await port.readFile(campaignPath(book.id, "campaign-1"))).toBeNull();
    expect((await port.readFile(profileSlot))?.bytes).toEqual(otherProfile.bytes);
    expect((await port.readFile(campaignSlot))?.bytes).toEqual(otherCampaign.bytes);
    expect((await port.readFile(profilePath(book.id, second.id)))?.bytes).toEqual(otherProfile.bytes);
    expect((await port.readFile(campaignPath(book.id, "campaign-2")))?.bytes).toEqual(otherCampaign.bytes);
  });

  test("an identical author-lens re-save returns unchanged with the existing record and no new file (039 T015 C1)", async () => {
    const { library, book, port } = await makeBook();
    const profile = await authorProfile();
    const saved = await library.reviewRecords.saveProfile(book.id, profile, { kind: "absent" });
    expect(saved.status).toBe("saved");
    const before = await port.readFile(profilePath(book.id, profile.id));
    if (!before) throw new Error("Expected the saved profile");
    const again = await library.reviewRecords.saveProfile(book.id, profile, { kind: "absent" });
    expect(again.status).toBe("unchanged");
    expect(again.record.hash).toBe(saved.record.hash);
    expect(again.record.record.revision).toBe(1);
    expect(again.record.record.profile.digest).toBe(profile.digest);
    const after = await port.readFile(profilePath(book.id, profile.id));
    expect(after?.bytes).toEqual(before.bytes);
    expect(after?.sha256).toBe(before.sha256);
    expect(await port.listDirectory(profilesPath(book.id))).toHaveLength(1);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("a lens whose digest does not match refuses invalid at validation and writes nothing (039 T015 C2)", async () => {
    const { library, book, port } = await makeBook();
    const profile = await authorProfile();
    const tampered = { ...profile, guidance: "Tampered guidance." };
    await expect(validateReaderProfile(tampered)).rejects.toThrow();
    await rejectsWithCode(
      library.reviewRecords.saveProfile(book.id, tampered, { kind: "absent" }),
      "invalid"
    );
    expect(await port.readFile(profilePath(book.id, profile.id))).toBeNull();
    expect(await port.listDirectory(profilesPath(book.id))).toHaveLength(0);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("a built-in lens refuses invalid on save and writes nothing (039 T015 C3)", async () => {
    const { library, book, port } = await makeBook();
    const alpha = await builtinReaderProfile("alpha");
    await expect(validateReaderProfile(alpha)).resolves.toMatchObject({ origin: "builtin" });
    await rejectsWithCode(
      library.reviewRecords.saveProfile(book.id, alpha, { kind: "absent" }),
      "invalid"
    );
    expect(await port.listDirectory(profilesPath(book.id))).toHaveLength(0);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("a valid lens id that is not portable refuses invalid at the file-name check and writes nothing (039 T015 C4)", async () => {
    const { library, book, port } = await makeBook();
    const profile = await authorProfile("author:lens:1");
    await expect(validateReaderProfile(profile)).resolves.toMatchObject({ id: "author:lens:1" });
    await rejectsWithCode(
      library.reviewRecords.saveProfile(book.id, profile, { kind: "absent" }),
      "invalid"
    );
    expect(await port.listDirectory(profilesPath(book.id))).toHaveLength(0);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("a based-on-current edit that skips a version refuses invalid and keeps the active lens (039 T015 C5)", async () => {
    const { library, book, port } = await makeBook();
    const first = await authorProfile();
    const saved = await library.reviewRecords.saveProfile(book.id, first, { kind: "absent" });
    expect(saved.status).toBe("saved");
    const second = await editReaderProfile(first, { ...authorContent, guidance: "Changed guidance." });
    const skipped = { ...second, version: first.version + 2 };
    await expect(validateReaderProfile(skipped)).resolves.toMatchObject({ version: first.version + 2 });
    const before = await port.readFile(profilePath(book.id, first.id));
    if (!before) throw new Error("Expected the saved profile");
    await rejectsWithCode(
      library.reviewRecords.saveProfile(book.id, skipped, {
        kind: "sha256",
        value: saved.record.hash,
        revision: 1
      }),
      "invalid"
    );
    const after = await port.readFile(profilePath(book.id, first.id));
    expect(after?.bytes).toEqual(before.bytes);
    expect(after?.sha256).toBe(before.sha256);
    expect((await library.reviewRecords.readProfile(book.id, first.id))?.record.profile.version).toBe(1);
    expect(await port.listDirectory(profilesPath(book.id))).toHaveLength(1);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("a non-portable campaign id refuses invalid before any host work and writes nothing (039 T015 C6)", async () => {
    const { library, book, port } = await makeBook();
    // No report is saved: a later check would refuse not-found, so invalid proves the id check runs first.
    const draft = await campaignDraftFor(book.id, "b".repeat(64));
    await rejectsWithCode(
      library.reviewRecords.saveCampaign(book.id, "../escape", draft, { kind: "absent" }),
      "invalid"
    );
    expect(await port.listDirectory(campaignsPath(book.id))).toHaveLength(0);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("a campaign naming a different built-in lens version refuses invalid and writes nothing (039 T015 C7)", async () => {
    const { library, book, port } = await makeBook();
    const alpha = await builtinReaderProfile("alpha");
    const created = await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    const draft = await campaignDraftFor(book.id, created.report.hash);
    const mismatched = {
      ...draft,
      profile: { id: alpha.id, version: alpha.version + 1, digest: alpha.digest }
    };
    await rejectsWithCode(
      library.reviewRecords.saveCampaign(book.id, "campaign-1", mismatched, { kind: "absent" }),
      "invalid"
    );
    expect(await port.readFile(campaignPath(book.id, "campaign-1"))).toBeNull();
    expect(await port.listDirectory(campaignsPath(book.id))).toHaveLength(0);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("a campaign naming an author lens with no saved record refuses not-found and writes nothing (039 T015 C8)", async () => {
    const { library, book, port } = await makeBook();
    const lens = await authorProfile();
    const created = await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    const draft = await campaignDraftFor(book.id, created.report.hash);
    const referencing = {
      ...draft,
      profile: { id: lens.id, version: lens.version, digest: lens.digest }
    };
    await rejectsWithCode(
      library.reviewRecords.saveCampaign(book.id, "campaign-1", referencing, { kind: "absent" }),
      "not-found"
    );
    expect(await port.readFile(campaignPath(book.id, "campaign-1"))).toBeNull();
    expect(await port.listDirectory(campaignsPath(book.id))).toHaveLength(0);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });

  test("a campaign naming another version of its author lens refuses invalid and keeps both records (039 T015 C9)", async () => {
    const { library, book, port } = await makeBook();
    const lens = await authorProfile();
    const saved = await library.reviewRecords.saveProfile(book.id, lens, { kind: "absent" });
    expect(saved.status).toBe("saved");
    const created = await library.reviewRecords.createReport(book.id, await readerRun(book.id));
    const draft = await campaignDraftFor(book.id, created.report.hash);
    const stale = {
      ...draft,
      profile: { id: lens.id, version: lens.version + 1, digest: lens.digest }
    };
    const before = await port.readFile(profilePath(book.id, lens.id));
    if (!before) throw new Error("Expected the saved profile");
    await rejectsWithCode(
      library.reviewRecords.saveCampaign(book.id, "campaign-1", stale, { kind: "absent" }),
      "invalid"
    );
    expect(await port.readFile(campaignPath(book.id, "campaign-1"))).toBeNull();
    expect(await port.listDirectory(campaignsPath(book.id))).toHaveLength(0);
    const after = await port.readFile(profilePath(book.id, lens.id));
    expect(after?.bytes).toEqual(before.bytes);
    expect(after?.sha256).toBe(before.sha256);
    expect(await port.listDirectory(["books", book.id, "conflicts"])).toHaveLength(0);
  });
});

describe("no unchecked review writer", () => {
  test("format modules cannot commit and the store has no adapter-level or destructive writer", () => {
    for (const name of ["record-error.ts", "record-json.ts", "record-format.ts"]) {
      const source = reviewSource(name);
      expect(source).not.toContain("commitFile");
      expect(source).not.toContain("node:fs");
      expect(source).not.toContain("writeFile");
    }
    const store = storeSource();
    expect(store).not.toContain("node:fs");
    expect(store).not.toMatch(/\bstorage\.commitFile\s*\(/);
    expect(store).not.toContain(".removeFile(");
    expect(store).not.toContain(".removeDirectory(");
    expect(store).toMatch(/this\.host\.commitFile\(/);
    expect(store).toMatch(/this\.host\.withBook\(/);
    expect(store).toMatch(/noteMovedPrefix\(/);
    expect(store).not.toContain("prune");
    expect(store).not.toContain("unlink");
    const format = reviewSource("record-format.ts");
    expect(format).toContain("REVIEW_RECORD_SCHEMA_VERSION = 1");
    expect(format).not.toContain("prune");
    expect(format).not.toContain("unlink");
    expect(encodeReviewRecord).toBeDefined();
    expect(createHash("sha256").update("x").digest("hex")).toHaveLength(64);
  });
});
