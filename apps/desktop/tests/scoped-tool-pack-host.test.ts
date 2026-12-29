import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BookDetail } from "@ai-book-studio/core/schema";
import {
  selectScopedToolNames, WRITING_TOOL_PACK_MANIFEST_SHA256, type ScopedToolPackRequest
} from "@ai-book-studio/core/agent/tool-packs";
import { Library } from "../src/main/library/store";
import { buildToolSet } from "../src/main/agent/tool-set";
import { chapterToolCatalog, READ_TOOL_NAMES } from "../src/main/agent/tools";
import { PlanProposalDraft, PROPOSE_PLAN_TOOL_NAME, proposePlanTool } from "../src/main/agent/plan-tools";

/** Synthetic fixture identity only; the production author/turn/scope owner is not implemented. */
function fixtureScope(library: Library, detail: BookDetail, chapterId: string): string {
  const chapter = detail.chapters.find((item) => item.id === chapterId);
  if (!chapter) throw new Error("Synthetic chapter missing.");
  return createHash("sha256").update(JSON.stringify({
    root: library.root, bookId: detail.book.id, chapterId, version: chapter.version, hash: chapter.hash,
    disabledToolNames: detail.book.settings.agent.disabledTools.toSorted(), task: "synthetic-scope-preview"
  }), "utf8").digest("hex");
}

function request(scopeDigest: string, packId: string, toolNames: string[]): ScopedToolPackRequest {
  return { scopeDigest, manifestSha256: WRITING_TOOL_PACK_MANIFEST_SHA256, packId, toolNames };
}

async function saveDisabled(library: Library, bookId: string, disabledTools: string[]) {
  const { book } = await library.readBook(bookId);
  return library.updateBook(bookId, {
    settings: { ...book.settings, agent: { ...book.settings.agent, disabledTools } }
  });
}

test("synthetic host projection respects actual saved per-book tool settings and refuses stale or foreign requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-tool-pack-host-"));
  try {
    const initial = await Library.open(root);
    const first = await initial.createBook({ title: "Synthetic first book" });
    const firstChapter = await initial.createChapter(first.id, { title: "Synthetic first chapter", content: "The lantern.\n" });
    const second = await initial.createBook({ title: "Synthetic second book" });
    const secondChapter = await initial.createChapter(second.id, { title: "Synthetic second chapter", content: "The harbor.\n" });
    await saveDisabled(initial, first.id, ["table_of_contents", "create_chapter"]);
    // Author settings read from an independent saved-folder handle, not a renderer assertion.
    const library = await Library.open(root);
    const firstDetail = await library.readBook(first.id);
    const secondDetail = await library.readBook(second.id);
    expect(firstDetail.book.settings.agent.disabledTools).toEqual(["table_of_contents", "create_chapter"]);
    expect(secondDetail.book.settings.agent.disabledTools).toEqual([]);

    const catalog = chapterToolCatalog();
    const scopeDigest = fixtureScope(library, firstDetail, firstChapter.id);
    const otherScopeDigest = fixtureScope(library, secondDetail, secondChapter.id);
    expect(otherScopeDigest).not.toBe(scopeDigest);
    const draft = request(scopeDigest, "chapter-draft", ["append_to_chapter"]);
    const selected = selectScopedToolNames({
      catalog, mode: "edit", phase: "ordinary", scopeDigest,
      disabledToolNames: firstDetail.book.settings.agent.disabledTools, request: draft
    });
    if (selected.status !== "selected") throw new Error("Synthetic projection refused.");
    expect(selected).toEqual({
      status: "selected", toolNames: [...READ_TOOL_NAMES.filter((name) => name !== "table_of_contents"), "append_to_chapter"],
      activatedPack: "chapter-draft", approvalRequiredToolNames: [], dispatchAllowed: false
    });

    // Build the real existing host tool sets to compare names, not to invoke any
    // handler or supply schemas to a model. No plugin loader, runtime or provider.
    const firstHost = Object.keys(buildToolSet(library, first.id, {
      mode: "edit", disabledTools: firstDetail.book.settings.agent.disabledTools
    }));
    const secondHost = Object.keys(buildToolSet(library, second.id, {
      mode: "edit", disabledTools: secondDetail.book.settings.agent.disabledTools
    }));
    const stockNames = catalog.map(({ name }) => name).toSorted();
    expect(firstHost.toSorted()).toEqual(stockNames.filter((name) => !firstDetail.book.settings.agent.disabledTools.includes(name)));
    expect(secondHost.toSorted()).toEqual(stockNames);
    expect(firstHost).not.toContain("table_of_contents");
    expect(firstHost).not.toContain("create_chapter");
    expect(secondHost).toContain("table_of_contents");
    expect(secondHost).toContain("create_chapter");
    expect(selected.toolNames.every((name) => firstHost.includes(name))).toBe(true);
    expect(selected.toolNames).not.toContain("replace_in_chapter");
    expect(selected.toolNames).not.toContain("overwrite_chapter");
    expect(selected.toolNames).not.toContain("create_chapter");
    expect(selectScopedToolNames({
      catalog, mode: "edit", phase: "ordinary", scopeDigest,
      disabledToolNames: firstDetail.book.settings.agent.disabledTools,
      request: request(scopeDigest, "chapter-draft", ["create_chapter"])
    })).toMatchObject({ status: "refused", reason: "tool-disabled", dispatchAllowed: false });
    expect(selectScopedToolNames({
      catalog, mode: "edit", phase: "ordinary", scopeDigest: otherScopeDigest,
      disabledToolNames: secondDetail.book.settings.agent.disabledTools, request: draft
    })).toMatchObject({ status: "refused", reason: "scope-mismatch", dispatchAllowed: false });
    expect(await library.readBook(first.id)).toEqual(firstDetail);
    expect(await library.readBook(second.id)).toEqual(secondDetail);

    // A changed saved author setting invalidates the fixture's old scope.
    await saveDisabled(library, first.id, ["table_of_contents", "create_chapter", "append_to_chapter"]);
    const reopened = await Library.open(root);
    const changed = await reopened.readBook(first.id);
    const currentScope = fixtureScope(reopened, changed, firstChapter.id);
    expect(currentScope).not.toBe(scopeDigest);
    const disabledToolNames = changed.book.settings.agent.disabledTools;
    expect(disabledToolNames).toEqual(["table_of_contents", "create_chapter", "append_to_chapter"]);
    expect(selectScopedToolNames({
      catalog, mode: "edit", phase: "ordinary", scopeDigest: currentScope, disabledToolNames, request: draft
    })).toMatchObject({ status: "refused", reason: "scope-mismatch", dispatchAllowed: false });
    expect(selectScopedToolNames({
      catalog, mode: "edit", phase: "ordinary", scopeDigest: currentScope, disabledToolNames,
      request: request(currentScope, "chapter-draft", ["append_to_chapter"])
    })).toMatchObject({ status: "refused", reason: "tool-disabled", dispatchAllowed: false });
    expect(Object.keys(buildToolSet(reopened, first.id, { mode: "edit", disabledTools: disabledToolNames })).toSorted())
      .toEqual(stockNames.filter((name) => !disabledToolNames.includes(name)));
    expect(Object.keys(buildToolSet(reopened, first.id, { mode: "edit", disabledTools: disabledToolNames })))
      .not.toContain("append_to_chapter");
    expect(await reopened.readBook(first.id)).toEqual(changed);
    expect(await reopened.readBook(second.id)).toEqual(secondDetail);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("synthetic host projection retains actual Discuss and proposal controls without granting execution", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-tool-pack-host-modes-"));
  try {
    const library = await Library.open(root);
    const book = await library.createBook({ title: "Synthetic mode book" });
    const chapter = await library.createChapter(book.id, { title: "Synthetic chapter", content: "The light.\n" });
    await saveDisabled(library, book.id, ["table_of_contents"]);
    const detail = await library.readBook(book.id);
    const disabledToolNames = detail.book.settings.agent.disabledTools;
    const scopeDigest = fixtureScope(library, detail, chapter.id);
    const catalog = chapterToolCatalog();
    const readSelection = selectScopedToolNames({
      catalog, mode: "discuss", phase: "ordinary", scopeDigest, disabledToolNames, request: null
    });
    if (readSelection.status !== "selected") throw new Error("Synthetic Discuss projection refused.");
    const discussHost = Object.keys(buildToolSet(library, book.id, { mode: "discuss", disabledTools: disabledToolNames }));
    expect(readSelection.toolNames.toSorted()).toEqual(discussHost.toSorted());
    const proposalSelection = selectScopedToolNames({
      catalog, mode: "edit", phase: "plan-proposal", scopeDigest, disabledToolNames, request: null
    });
    if (proposalSelection.status !== "selected") throw new Error("Synthetic proposal projection refused.");
    const proposalHost = Object.keys(buildToolSet(library, book.id, {
      mode: "edit", disabledTools: disabledToolNames, planProposal: { proposeTool: proposePlanTool(new PlanProposalDraft()) }
    }));
    // Existing host-only plan control is not in the progressive manifest, and is
    // not removed by a projection. No proposal/plan was actually started.
    expect(proposalHost.toSorted()).toEqual([...proposalSelection.toolNames, PROPOSE_PLAN_TOOL_NAME].toSorted());
    expect(proposalSelection.toolNames).not.toContain(PROPOSE_PLAN_TOOL_NAME);
    expect(proposalSelection.dispatchAllowed).toBe(false);

    const destructive = request(scopeDigest, "memory-removal", ["remove_memory"]);
    expect(selectScopedToolNames({
      catalog, mode: "discuss", phase: "ordinary", scopeDigest, disabledToolNames, request: destructive
    })).toMatchObject({ status: "refused", reason: "read-only-mode", dispatchAllowed: false });
    expect(selectScopedToolNames({
      catalog, mode: "edit", phase: "plan-proposal", scopeDigest, disabledToolNames, request: destructive
    })).toMatchObject({ status: "refused", reason: "read-only-mode", dispatchAllowed: false });
    const editSelection = selectScopedToolNames({
      catalog, mode: "edit", phase: "ordinary", scopeDigest, disabledToolNames, request: destructive
    });
    expect(editSelection).toMatchObject({
      status: "selected", approvalRequiredToolNames: ["remove_memory"], dispatchAllowed: false
    });
    // Marker only. Do not invoke the destructive definition, approve a call, or
    // claim a reviewed plan/turn is authorized by this preview.
    expect(await library.readBook(book.id)).toEqual(detail);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
