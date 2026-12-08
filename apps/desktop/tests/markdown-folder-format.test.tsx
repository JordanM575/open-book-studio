/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import type { MarkdownFolderCancelResult, MarkdownFolderPublishOutcome, Result } from "@ai-book-studio/core/ipc";
import { bookSchema, chapterMetaSchema, manuscriptSettingsSchema } from "@ai-book-studio/core/schema";
import type { BookMeta, Chapter } from "@ai-book-studio/core/schema";
import type { SaveStatus } from "@ai-book-studio/app/components/ManuscriptEditor";

let testing!: typeof import("@testing-library/react/pure");
let FormatDialog!: typeof import("@ai-book-studio/app/components/FormatDialog").FormatDialog;

beforeAll(async () => {
  testing = await mountDom();
  ({ FormatDialog } = await import("@ai-book-studio/app/components/FormatDialog"));
});
afterAll(async () => {
  await unmountDom();
});
afterEach(() => testing.cleanup());

/*
 * Spec 035 T014-U: the Format dialog Markdown folder journey. Consent is bound to the
 * frozen collection, a new collection supersedes it in words, picker cancel returns to
 * the same consent, cancelling while publishing settles as cancelled, and an
 * unconfirmed publication is never shown as success. Synthetic content only.
 */

const NOW = "2026-11-09T00:00:00.000Z";
const BOOK = "book_mdf00001";
const ATTEMPT_ONE = "11111111-1111-4111-8111-111111111111";
const ATTEMPT_TWO = "22222222-2222-4222-8222-222222222222";
const CANCELLED = "The Markdown folder export was cancelled. Nothing was published.";
const ACCEPTED = { ok: true, data: { status: "accepted", attemptId: ATTEMPT_ONE } } as const;
const PICKER_DISMISSED = { ok: true, data: null } as const;
const ATTEMPT_CANCELLED = { ok: false, error: { code: "attempt-cancelled", message: CANCELLED } } as const;
const DISCLOSURE =
  "This export is saved data collected over an interval whose start and end samples agreed. " +
  "It is not the book at a single instant and not a simultaneous snapshot. " +
  "A change that left and returned to identical bytes between or within the samples cannot be told apart from no change, " +
  "a change outside a sampled interval is outside this evidence, and changes after collection are not included.";

const CHAPTERS: Chapter[] = [
  {
    ...chapterMetaSchema.parse({ id: "ch_mdf00001", title: "The Door", order: 1, createdAt: NOW, updatedAt: NOW }),
    content: "The hall was cold.\n",
    path: "0001-the-door.md",
    wordCount: 4,
    hash: "b".repeat(64)
  }
];

function ready(attemptId: string, sequence: number) {
  return {
    ok: true,
    data: {
      status: "ready",
      attemptId,
      bookId: BOOK,
      captureSequence: sequence,
      consentDisclosure: DISCLOSURE,
      consentWording: `Export the saved book ${BOOK} (collection ${sequence}) as a Markdown folder under Q0 production policy v1. ${DISCLOSURE}`,
      policyLabel: "Q0 production policy v1",
      warnings: [
        { kind: "image-omission", code: "image-missing", chapterId: "ch_mdf00001", selectedPosition: 1, recordId: "img_first001" }
      ],
      excludedLegacy: [{ position: 1, key: "notes", keyIsFallback: false, reason: "not-represented" }],
      files: ["README.md", "0001-title.md", "0002-chapter.md", "images/0003.png"],
      readingOrder: ["0001-title.md", "0002-chapter.md"],
      suggestedFolderName: "the-salt-road-markdown"
    }
  };
}

interface FolderMocks {
  capture: ReturnType<typeof mock>;
  publish: ReturnType<typeof mock>;
  cancel: ReturnType<typeof mock>;
}

function renderBook(options: {
  capture?: () => Promise<unknown>;
  publish?: (input: { bookId: string; attemptId: string; folderName: string }) => Promise<unknown>;
  cancel?: (input: { bookId: string; attemptId: string }) => Promise<unknown>;
  onFlush?: () => Promise<SaveStatus | null>;
  matter?: (input: { bookId: string; matter: unknown; baseVersion: number; baseHash: string }) => Promise<unknown>;
  order?: string[];
} = {}): FolderMocks & { view: ReturnType<typeof testing.within>; setOpen: (open: boolean) => void } {
  const book: BookMeta = bookSchema.parse({ id: BOOK, title: "The Salt Road", createdAt: NOW, updatedAt: NOW });
  const capture = mock(async () => {
    options.order?.push("capture");
    return options.capture ? options.capture() : ready(ATTEMPT_ONE, 1);
  });
  const publish = mock(
    options.publish ??
      (async () => ({
        ok: true,
        data: {
          status: "published",
          destinationPath: "/tmp/exports/the-salt-road-markdown",
          files: ["README.md", "0001-title.md", "0002-chapter.md"],
          warnings: [
            { kind: "image-omission", code: "image-missing", chapterId: "ch_mdf00001", selectedPosition: 1, recordId: "img_first001" }
          ]
        }
      }))
  );
  const cancel = mock(options.cancel ?? (async () => ({ ok: true, data: { status: "accepted", attemptId: ATTEMPT_ONE } })));
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    platform: "darwin",
    books: {
      saveMatter: mock(async (input: { bookId: string; matter: unknown; baseVersion: number; baseHash: string }) => {
        options.order?.push("matter");
        return options.matter
          ? options.matter(input)
          : { ok: true, data: { status: "saved", book: { ...book, matter: input.matter } } };
      }),
      exportMarkdownFolderCapture: capture,
      exportMarkdownFolderPublish: publish,
      exportMarkdownFolderCancel: cancel
    },
    conflicts: { reveal: mock(async () => ({ ok: true, data: null })) }
  };
  const props: React.ComponentProps<typeof FormatDialog> = {
      open: true,
      onClose: () => {},
      bookId: BOOK,
      bookTitle: book.title,
      book,
      onBookSaved: () => {},
      onNotice: () => {},
      settings: manuscriptSettingsSchema.parse({}),
      chapters: CHAPTERS,
      onSaveSettings: async () => {},
      onFlush: mock(async () => {
        options.order?.push("flush");
        return options.onFlush ? options.onFlush() : null;
      })
  };
  const rendered = testing.render(React.createElement(FormatDialog, props));
  return {
    view: testing.within(document.body),
    capture,
    publish,
    cancel,
    setOpen: (open) => rendered.rerender(React.createElement(FormatDialog, { ...props, open }))
  };
}

async function openConsent(view: ReturnType<typeof testing.within>): Promise<void> {
  testing.fireEvent.click(view.getByRole("radio", { name: "Markdown folder" }));
  testing.fireEvent.click(view.getByTestId("format-export"));
  await testing.waitFor(() => expect(view.getByTestId("markdown-folder-consent")).toBeTruthy());
}

async function beginFolderCancellation(view: ReturnType<typeof testing.within>): Promise<void> {
  await openConsent(view);
  testing.fireEvent.click(view.getByTestId("markdown-folder-continue"));
  testing.fireEvent.click(view.getByRole("button", { name: "Cancel export" }));
}

describe("markdown folder journey in the Format dialog", () => {
  test("capture shows the bundle-bound consent with the exact disclosure, warnings and excluded legacy", async () => {
    const { view, capture } = renderBook();
    await openConsent(view);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(BOOK);
    expect(view.getByTestId("markdown-folder-disclosure").textContent).toBe(DISCLOSURE);
    expect(view.getByTestId("markdown-folder-consent").textContent).toContain("Collection 1 · Q0 production policy v1");
    expect(view.getByLabelText("Collection warnings").textContent).toContain("An attached image was missing");
    expect(view.getByTestId("markdown-folder-excluded").textContent).toContain("notes");
    expect(view.getByTestId("markdown-folder-excluded").textContent).not.toContain("synthetic legacy text");
    expect(view.getByRole("button", { name: "Continue without them" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  test("continue publishes with the attempt identity and validated folder name, and success lists the destination, files and warnings", async () => {
    const { view, publish } = renderBook();
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-result")).toBeTruthy());
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith({ bookId: BOOK, attemptId: ATTEMPT_ONE, folderName: "the-salt-road-markdown" });
    const [payload] = publish.mock.calls[0] as [{ bookId: string; attemptId: string; folderName: string }];
    expect(Object.keys(payload).sort()).toEqual(["attemptId", "bookId", "folderName"]);
    expect(view.getByTestId("markdown-folder-destination").textContent).toBe("/tmp/exports/the-salt-road-markdown");
    expect(view.getByTestId("markdown-folder-files").textContent).toContain("README.md");
    expect(view.getByTestId("markdown-folder-files").textContent).toContain("0002-chapter.md");
    expect(view.getByLabelText("Export warnings").textContent).toContain("An attached image was missing");
    expect(view.getByTestId("markdown-folder-result").textContent).toContain("edits after collection are not included");
  });

  test("picker cancel returns to the same consent as a clean no-op", async () => {
    let calls = 0;
    const { view, publish } = renderBook({
      publish: async () => {
        calls += 1;
        if (calls === 1) return { ok: true, data: null };
        return {
          ok: true,
          data: { status: "published", destinationPath: "/tmp/exports/the-salt-road-markdown", files: ["README.md"], warnings: [] }
        };
      }
    });
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-consent")).toBeTruthy());
    expect(view.queryByTestId("markdown-folder-result")).toBeNull();
    expect(view.queryByTestId("markdown-folder-error")).toBeNull();
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-result")).toBeTruthy());
    expect(publish).toHaveBeenCalledTimes(2);
  });

  test("cancel in the consent calls the cancel channel and publishes nothing", async () => {
    const { view, publish, cancel } = renderBook();
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-cancelled")).toBeTruthy());
    expect(cancel).toHaveBeenCalledWith({ bookId: BOOK, attemptId: ATTEMPT_ONE });
    expect(publish).not.toHaveBeenCalled();
    expect(view.getByTestId("markdown-folder-cancelled").textContent).toContain("Nothing was published.");
  });

  test("blocks Continue and recapture while consent cancellation is pending", async () => {
    const cancellation = Promise.withResolvers<Result<MarkdownFolderCancelResult>>();
    const { view, capture, publish, cancel } = renderBook({ cancel: () => cancellation.promise });
    await openConsent(view);
    const cancelButton = view.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
    const proceed = view.getByRole("button", { name: "Continue without them" }) as HTMLButtonElement;
    const exportButton = view.getByTestId("format-export") as HTMLButtonElement;
    testing.fireEvent.click(cancelButton);
    expect(proceed.disabled).toBe(true);
    expect(cancelButton.disabled).toBe(true);
    expect(exportButton.disabled).toBe(true);
    expect(view.getByTestId("markdown-folder-consent-cancelling").getAttribute("role")).toBe("status");
    testing.fireEvent.click(proceed);
    testing.fireEvent.click(cancelButton);
    testing.fireEvent.click(exportButton);
    expect(publish).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledTimes(1);
    await testing.act(async () => cancellation.resolve(ACCEPTED));
    expect(view.getByTestId("markdown-folder-cancelled").textContent).toBe(CANCELLED);
    expect(view.queryByTestId("markdown-folder-continue")).toBeNull();
    expect(exportButton.disabled).toBe(false);
  });

  test("does not confirm cancellation with a reply for a different collection", async () => {
    const { view, publish } = renderBook({
      cancel: async () => ({ ok: true, data: { status: "accepted", attemptId: ATTEMPT_TWO } })
    });
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toContain("Cancellation could not be confirmed.");
    expect(view.queryByTestId("markdown-folder-cancelled")).toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });

  test.each([
    ACCEPTED,
    { ok: false, error: { code: "attempt-not-found", message: "Collection not found" } }
  ] as const)("ignores a consent cancellation from a closed Format visit ($ok)", async (reply) => {
    const cancellation = Promise.withResolvers<Result<MarkdownFolderCancelResult>>();
    let collections = 0;
    const { view, publish, setOpen } = renderBook({
      capture: async () => ready(++collections === 1 ? ATTEMPT_ONE : ATTEMPT_TWO, collections),
      publish: async () => PICKER_DISMISSED,
      cancel: () => cancellation.promise
    });
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    setOpen(false);
    setOpen(true);
    await openConsent(view);
    await testing.act(async () => cancellation.resolve(reply));
    expect(view.queryByTestId("markdown-folder-cancelled")).toBeNull();
    expect(view.queryByTestId("markdown-folder-error")).toBeNull();
    expect(view.getByTestId("markdown-folder-consent").textContent).toContain("Collection 2");
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-consent")).toBeTruthy());
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith({
      bookId: BOOK, attemptId: ATTEMPT_TWO, folderName: "the-salt-road-markdown"
    });
  });

  test("a new capture supersedes the pending consent and says so", async () => {
    let calls = 0;
    const { view } = renderBook({
      capture: async () => {
        calls += 1;
        return ready(calls === 1 ? ATTEMPT_ONE : ATTEMPT_TWO, calls);
      }
    });
    await openConsent(view);
    expect(view.queryByTestId("markdown-folder-superseded")).toBeNull();
    testing.fireEvent.click(view.getByTestId("format-export"));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-superseded")).toBeTruthy());
    expect(view.getByTestId("markdown-folder-superseded").textContent).toContain("A new collection replaced the previous one.");
    expect(view.getByTestId("markdown-folder-consent").textContent).toContain("Collection 2");
  });

  test("cancelling while publishing is accepted and the publish reply settles as cancelled", async () => {
    let settle: ((value: unknown) => void) | null = null;
    const { view, cancel } = renderBook({
      publish: () =>
        new Promise((resolve) => {
          settle = resolve;
        })
    });
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-progress")).toBeTruthy());
    testing.fireEvent.click(view.getByRole("button", { name: "Cancel export" }));
    await testing.waitFor(() => expect(cancel).toHaveBeenCalledWith({ bookId: BOOK, attemptId: ATTEMPT_ONE }));
    if (!settle) throw new Error("the publish call never started");
    (settle as (value: unknown) => void)({ ok: true, data: { status: "cancelled", message: "The Markdown folder export was cancelled. Nothing was published." } });
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-cancelled")).toBeTruthy());
    expect(view.queryByTestId("markdown-folder-result")).toBeNull();
  });

  test.each([
    ["dismissed", "cancel first", PICKER_DISMISSED],
    ["dismissed", "publish first", PICKER_DISMISSED],
    ["selected", "cancel first", ATTEMPT_CANCELLED],
    ["selected", "publish first", ATTEMPT_CANCELLED]
  ] as const)("retires consent for a %s picker with %s", async (picker, order, outcome) => {
    const publication = Promise.withResolvers<Result<MarkdownFolderPublishOutcome | null>>();
    const cancellation = Promise.withResolvers<Result<MarkdownFolderCancelResult>>();
    let collections = 0;
    const { view, publish, cancel } = renderBook({
      capture: async () => ready(++collections === 1 ? ATTEMPT_ONE : ATTEMPT_TWO, collections),
      publish: () => publication.promise,
      cancel: () => cancellation.promise
    });
    await beginFolderCancellation(view);
    expect(cancel).toHaveBeenCalledWith({ bookId: BOOK, attemptId: ATTEMPT_ONE });

    if (order === "cancel first") {
      await testing.act(async () => cancellation.resolve(ACCEPTED));
      expect(view.queryByTestId("markdown-folder-continue")).toBeNull();
      await testing.act(async () => publication.resolve(outcome));
    } else {
      await testing.act(async () => publication.resolve(outcome));
      expect(view.queryByTestId("markdown-folder-continue")).toBeNull();
      if (picker === "dismissed") {
        expect((view.getByTestId("format-export") as HTMLButtonElement).disabled).toBe(true);
        expect(view.queryByTestId("markdown-folder-cancelled")).toBeNull();
      } else {
        expect(view.getByTestId("markdown-folder-cancelled").textContent).toBe(CANCELLED);
      }
      await testing.act(async () => cancellation.resolve(ACCEPTED));
    }

    expect(view.getByTestId("markdown-folder-cancelled").getAttribute("role")).toBe("status");
    expect(view.getByTestId("markdown-folder-cancelled").textContent).toBe(CANCELLED);
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByTestId("markdown-folder-continue")).toBeNull();
    expect(view.queryByTestId("markdown-folder-result")).toBeNull();
    expect(publish).toHaveBeenCalledTimes(1);
    expect((view.getByTestId("format-export") as HTMLButtonElement).disabled).toBe(false);
    await openConsent(view);
    expect(view.getByTestId("markdown-folder-consent").textContent).toContain("Collection 2");
    expect(view.queryByTestId("markdown-folder-superseded")).toBeNull();
  });

  test.each(["different attempt", "already settled", "request failed"] as const)(
    "a dismissed picker keeps consent when cancellation is %s",
    async (reason) => {
      const publication = Promise.withResolvers<Result<MarkdownFolderPublishOutcome | null>>();
      const cancellation = Promise.withResolvers<Result<MarkdownFolderCancelResult>>();
      const { view, publish } = renderBook({
        publish: () => publication.promise,
        cancel: () => cancellation.promise
      });
      await beginFolderCancellation(view);
      await testing.act(async () => publication.resolve(PICKER_DISMISSED));
      expect(view.queryByTestId("markdown-folder-continue")).toBeNull();
      await testing.act(async () => cancellation.resolve(
        reason === "request failed"
          ? { ok: false, error: { code: "attempt-not-found", message: "Collection not found" } }
          : { ok: true, data: {
              status: reason === "already settled" ? "already-settled" : "accepted",
              attemptId: reason === "different attempt" ? ATTEMPT_TWO : ATTEMPT_ONE
            } }
      ));
      expect(view.queryByTestId("markdown-folder-cancelled")).toBeNull();
      expect(view.getByTestId("markdown-folder-consent").textContent).toContain("Collection 1");
      expect((view.getByTestId("markdown-folder-continue") as HTMLButtonElement).disabled).toBe(false);
      expect(publish).toHaveBeenCalledTimes(1);
    }
  );

  test("keeps the typed publish failure when its wording matches cancellation", async () => {
    const publication = Promise.withResolvers<Result<MarkdownFolderPublishOutcome | null>>();
    const { view } = renderBook({ publish: () => publication.promise, cancel: async () => ACCEPTED });
    await beginFolderCancellation(view);
    await testing.act(async () => publication.resolve({ ok: false, error: { code: "destination-invalid", message: CANCELLED } }));
    expect(view.getByTestId("markdown-folder-error").getAttribute("role")).toBe("alert");
    expect(view.getByTestId("markdown-folder-error").textContent).toBe(CANCELLED);
    expect(view.queryByTestId("markdown-folder-cancelled")).toBeNull();
  });

  test.each(["published", "unknown"] as const)("a late cancellation preserves %s settlement", async (status) => {
    const publication = Promise.withResolvers<Result<MarkdownFolderPublishOutcome | null>>();
    const cancellation = Promise.withResolvers<Result<MarkdownFolderCancelResult>>();
    const { view } = renderBook({ publish: () => publication.promise, cancel: () => cancellation.promise });
    const destinationPath = "/tmp/exports/the-salt-road-markdown";
    const cleanupName = ".the-salt-road-markdown.markdown-folder-staging-tok123";
    const cleanup = `/tmp/exports/${cleanupName}`;
    await beginFolderCancellation(view);

    const late = { ok: true, data: { status: "too-late", attemptId: ATTEMPT_ONE } } as const;
    if (status === "unknown") {
      await testing.act(async () => cancellation.resolve(late));
      expect(view.getByTestId("markdown-folder-cancel-note").textContent).toContain("Cancellation arrived after publication began");
      await testing.act(async () => publication.resolve({
        ok: true, data: { status, destinationPath, message: "Check the destination folder before trying again." }
      }));
      expect(view.getByTestId("markdown-folder-unknown").textContent).toContain(destinationPath);
      expect(view.queryByTestId("markdown-folder-result")).toBeNull();
    } else {
      await testing.act(async () => publication.resolve({
        ok: true, data: {
          status, destinationPath, files: ["README.md"], warnings: [],
          cleanupLeftover: { name: cleanupName, path: cleanup }
        }
      }));
      expect(view.getByTestId("markdown-folder-result")).toBeTruthy();
      await testing.act(async () => cancellation.resolve(late));
      expect(view.getByTestId("markdown-folder-destination").textContent).toBe(destinationPath);
      expect(view.getByTestId("markdown-folder-files").textContent).toContain("README.md");
      expect(view.getByTestId("markdown-folder-cleanup").textContent).toContain(cleanup);
    }
    expect(view.queryByTestId("markdown-folder-cancel-note")).toBeNull();
    expect(view.queryByTestId("markdown-folder-cancelled")).toBeNull();
    expect(view.queryByTestId("markdown-folder-continue")).toBeNull();
  });

  test("an earlier Format visit cannot cancel a later publication", async () => {
    const first = Promise.withResolvers<Result<MarkdownFolderPublishOutcome | null>>();
    const second = Promise.withResolvers<Result<MarkdownFolderPublishOutcome | null>>();
    const cancellation = Promise.withResolvers<Result<MarkdownFolderCancelResult>>();
    let collections = 0;
    const { view, setOpen } = renderBook({
      capture: async () => ready(++collections === 1 ? ATTEMPT_ONE : ATTEMPT_TWO, collections),
      publish: (input) => input.attemptId === ATTEMPT_ONE ? first.promise : second.promise,
      cancel: () => cancellation.promise
    });
    await beginFolderCancellation(view);
    setOpen(false);
    setOpen(true);
    await openConsent(view);
    testing.fireEvent.click(view.getByTestId("markdown-folder-continue"));
    await testing.act(async () => {
      cancellation.resolve(ACCEPTED);
      first.resolve(ATTEMPT_CANCELLED);
      second.resolve(PICKER_DISMISSED);
    });
    expect(view.queryByTestId("markdown-folder-cancelled")).toBeNull();
    expect(view.getByTestId("markdown-folder-consent").textContent).toContain("Collection 2");
    expect((view.getByTestId("markdown-folder-continue") as HTMLButtonElement).disabled).toBe(false);
  });

  test("the folder name field is visible but disabled while publishing", async () => {
    let settle: ((value: unknown) => void) | null = null;
    const { view } = renderBook({
      publish: () =>
        new Promise((resolve) => {
          settle = resolve;
        })
    });
    await openConsent(view);
    testing.fireEvent.change(view.getByTestId("markdown-folder-name"), { target: { value: "Second Crossing" } });
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-progress")).toBeTruthy());
    const field = view.getByTestId("markdown-folder-name") as HTMLInputElement;
    expect(field.value).toBe("Second Crossing");
    expect(field.disabled).toBe(true);
    if (!settle) throw new Error("the publish call never started");
    (settle as (value: unknown) => void)({ ok: true, data: { status: "published", destinationPath: "/tmp/exports/Second Crossing", files: ["README.md"], warnings: [] } });
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-result")).toBeTruthy());
  });

  test("an unconfirmed publication is stated as unknown, never as success", async () => {
    const { view } = renderBook({
      publish: async () => ({
        ok: true,
        data: {
          status: "unknown",
          message: "The export could not be published. Whether the folder was published could not be confirmed. Check the destination folder before trying again.",
          destinationPath: "/tmp/exports/the-salt-road-markdown"
        }
      })
    });
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-unknown")).toBeTruthy());
    expect(view.getByTestId("markdown-folder-unknown").textContent).toContain("Publication could not be confirmed");
    expect(view.queryByTestId("markdown-folder-result")).toBeNull();
    expect(view.queryByTestId("markdown-folder-files")).toBeNull();
  });

  test("the folder name is prefilled, editable, and sent exactly as validated", async () => {
    const { view, publish } = renderBook();
    await openConsent(view);
    const field = view.getByTestId("markdown-folder-name") as HTMLInputElement;
    expect(field.value).toBe("the-salt-road-markdown");
    testing.fireEvent.change(field, { target: { value: "Second Crossing" } });
    expect(field.value).toBe("Second Crossing");
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-result")).toBeTruthy());
    expect(publish).toHaveBeenCalledWith({ bookId: BOOK, attemptId: ATTEMPT_ONE, folderName: "Second Crossing" });
  });

  test("an invalid name disables Continue and says why before any picker", async () => {
    const { view, publish } = renderBook();
    await openConsent(view);
    testing.fireEvent.change(view.getByTestId("markdown-folder-name"), { target: { value: "../outside" } });
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-name-error")).toBeTruthy());
    expect(view.getByTestId("markdown-folder-name-error").textContent).toContain("cannot contain");
    expect((view.getByTestId("markdown-folder-continue") as HTMLButtonElement).disabled).toBe(true);
    expect(publish).not.toHaveBeenCalled();
  });

  test("picker cancel returns to consent with the typed name preserved", async () => {
    let calls = 0;
    const { view, publish } = renderBook({
      publish: async () => {
        calls += 1;
        if (calls === 1) return { ok: true, data: null };
        return { ok: true, data: { status: "published", destinationPath: "/tmp/exports/My Folder", files: ["README.md"], warnings: [] } };
      }
    });
    await openConsent(view);
    testing.fireEvent.change(view.getByTestId("markdown-folder-name"), { target: { value: "My Folder" } });
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-consent")).toBeTruthy());
    expect((view.getByTestId("markdown-folder-name") as HTMLInputElement).value).toBe("My Folder");
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-result")).toBeTruthy());
    expect(publish.mock.calls[1]?.[0]).toEqual({ bookId: BOOK, attemptId: ATTEMPT_ONE, folderName: "My Folder" });
  });

  test("a name conflict returns to the same consent with the message and the attempt can retry", async () => {
    let calls = 0;
    const message =
      "That folder already exists. This export creates a new folder and does not replace one. Nothing was published. Choose another folder name or another parent folder.";
    const { view, publish } = renderBook({
      publish: async () => {
        calls += 1;
        if (calls === 1) return { ok: true, data: { status: "name-conflict", message } };
        return { ok: true, data: { status: "published", destinationPath: "/tmp/exports/another-name", files: ["README.md"], warnings: [] } };
      }
    });
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-notice")).toBeTruthy());
    expect(view.getByTestId("markdown-folder-notice").textContent).toBe(message);
    expect(view.getByTestId("markdown-folder-consent")).toBeTruthy();
    expect(view.queryByTestId("markdown-folder-result")).toBeNull();
    expect(view.queryByTestId("markdown-folder-unknown")).toBeNull();
    testing.fireEvent.change(view.getByTestId("markdown-folder-name"), { target: { value: "another-name" } });
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-result")).toBeTruthy());
    expect(publish).toHaveBeenCalledTimes(2);
  });

  test("a name-invalid backstop returns to consent with the message and publishes nothing", async () => {
    const { view, publish } = renderBook({
      publish: async () => ({
        ok: true,
        data: { status: "name-invalid", message: "That folder name is reserved by the operating system. Choose another name." }
      })
    });
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-notice")).toBeTruthy());
    expect(view.getByTestId("markdown-folder-notice").textContent).toContain("reserved by the operating system");
    expect(view.getByTestId("markdown-folder-consent")).toBeTruthy();
    expect(view.queryByTestId("markdown-folder-result")).toBeNull();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  test("a published folder with a cleanup leftover shows the path, not the unknown panel", async () => {
    const path = "/tmp/exports/.the-salt-road-markdown.markdown-folder-staging-tok123";
    const { view } = renderBook({
      publish: async () => ({
        ok: true,
        data: {
          status: "published",
          destinationPath: "/tmp/exports/the-salt-road-markdown",
          files: ["README.md", "0002-chapter.md"],
          warnings: [],
          cleanupLeftover: { name: ".the-salt-road-markdown.markdown-folder-staging-tok123", path }
        }
      })
    });
    await openConsent(view);
    testing.fireEvent.click(view.getByRole("button", { name: "Continue without them" }));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-result")).toBeTruthy());
    expect(view.getByTestId("markdown-folder-result").textContent).toContain("Markdown folder published");
    expect(view.getByTestId("markdown-folder-cleanup").textContent).toContain(path);
    expect(view.getByTestId("markdown-folder-cleanup").textContent).toContain("You can delete it.");
    expect(view.queryByTestId("markdown-folder-unknown")).toBeNull();
    expect(view.getByTestId("markdown-folder-result").textContent).not.toContain("could not be confirmed");
  });

  test("a failed chapter save blocks folder capture and keeps the draft unchanged", async () => {
    const { view, capture, publish } = renderBook({
      onFlush: async () => ({ kind: "error", message: "Synthetic disk full" })
    });
    testing.fireEvent.click(view.getByRole("radio", { name: "Markdown folder" }));
    testing.fireEvent.click(view.getByTestId("format-export"));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-error")).toBeTruthy());
    expect(view.getByTestId("markdown-folder-error").textContent).toContain("nothing was exported");
    expect(capture).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(view.queryByTestId("markdown-folder-consent")).toBeNull();
  });

  test("a save conflict blocks folder capture and says so", async () => {
    const { view, capture } = renderBook({
      onFlush: async () => ({
        kind: "conflict",
        conflict: {
          bookId: BOOK,
          chapterId: "ch_mdf00001",
          chapterTitle: "The Door",
          savedAs: "conflicts/synthetic.md",
          reason: "newer-version",
          diskVersion: 2,
          localVersion: 1
        }
      })
    });
    testing.fireEvent.click(view.getByRole("radio", { name: "Markdown folder" }));
    testing.fireEvent.click(view.getByTestId("format-export"));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-error")).toBeTruthy());
    expect(view.getByTestId("markdown-folder-error").textContent).toContain("conflicting copy");
    expect(capture).not.toHaveBeenCalled();
    expect(view.queryByTestId("markdown-folder-consent")).toBeNull();
  });

  test("the folder journey saves the matter, flushes the chapter, then captures", async () => {
    const order: string[] = [];
    const { view } = renderBook({ order });
    testing.fireEvent.click(view.getByRole("radio", { name: "Markdown folder" }));
    testing.fireEvent.change(view.getByLabelText("Author"), { target: { value: "Synthetic author" } });
    testing.fireEvent.click(view.getByTestId("format-export"));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-consent")).toBeTruthy());
    expect(order).toEqual(["matter", "flush", "capture"]);
  });

  test("a refused capture shows the refusal and offers no consent or publish", async () => {
    const { view, publish } = renderBook({
      capture: async () => ({
        ok: true,
        data: { status: "refused", code: "book-invalid", dimension: null, field: null, message: "The saved book record is not readable. Nothing was exported." }
      })
    });
    testing.fireEvent.click(view.getByRole("radio", { name: "Markdown folder" }));
    testing.fireEvent.click(view.getByTestId("format-export"));
    await testing.waitFor(() => expect(view.getByTestId("markdown-folder-error")).toBeTruthy());
    expect(view.getByTestId("markdown-folder-error").textContent).toContain("was refused");
    expect(view.queryByTestId("markdown-folder-consent")).toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });
});
