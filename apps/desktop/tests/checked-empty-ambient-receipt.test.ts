import { describe, expect, test } from "bun:test";
import {
  captureCheckedEmptyAmbientReceipt,
  type CheckedEmptyAmbientObservation,
} from "../../../packages/app/src/lib/checked-empty-ambient-receipt";

function observation(): CheckedEmptyAmbientObservation {
  const parentVisit = {}, ambientVisit = {}, bridge = {};
  return {
    parentVisit, ambientVisit, bridge, checkedBridge: bridge, checkedAmbientVisit: ambientVisit,
    checkedRead: 1, currentRead: 1, bookId: "synthetic-book", checkedBookId: "synthetic-book",
    parentSavedEmpty: true, parentBusy: false, chapterId: null, checkedChapterId: null,
    checkedChapters: 0, checkedWords: 0, checkedLastOrder: 0, checkedWorking: false, localIdle: true,
  };
}

describe("checked empty Ambient observation receipt", () => {
  test("current exact checked empty observation has no geometry or launcher authority", () => {
    const current = observation();
    const receipt = captureCheckedEmptyAmbientReceipt(current);
    if (!receipt) throw new Error("Expected a synthetic current receipt");
    expect(receipt.read({ ...current })).toBe("current-checked-empty");
    expect(receipt.permitsMissingMicrophone).toBe(false);
    expect(receipt.suppressesLauncher).toBe(false);
  });

  test("unknown, nonempty, busy and mismatched reads cannot mint a receipt", () => {
    const current = observation();
    const refused: Partial<CheckedEmptyAmbientObservation>[] = [
      { parentSavedEmpty: false }, { parentBusy: true }, { chapterId: "chapter" },
      { checkedChapterId: "chapter" }, { checkedChapters: 1 }, { checkedWords: 1 },
      { checkedLastOrder: 1 }, { checkedWorking: true }, { localIdle: false },
      { checkedBookId: "other" }, { checkedRead: 0, currentRead: 0 }, { currentRead: 2 },
      { checkedBridge: {} }, { checkedAmbientVisit: {} },
    ];
    for (const patch of refused) expect(captureCheckedEmptyAmbientReceipt({ ...current, ...patch })).toBeNull();
  });

  test("observed parent or Ambient A to B to A, bridge replacement and new read permanently retire the old receipt", () => {
    const current = observation();
    const nextBridge = {}, nextAmbientVisit = {};
    const replacements: Partial<CheckedEmptyAmbientObservation>[] = [
      { parentVisit: {} },
      { ambientVisit: nextAmbientVisit, checkedAmbientVisit: nextAmbientVisit },
      { bridge: nextBridge, checkedBridge: nextBridge },
      { currentRead: 2, checkedRead: 2 },
      { parentBusy: true }, { localIdle: false },
    ];
    for (const patch of replacements) {
      const receipt = captureCheckedEmptyAmbientReceipt(current);
      if (!receipt) throw new Error("Expected a synthetic current receipt");
      expect(receipt.read({ ...current, ...patch })).toBe("retired");
      expect(receipt.read(current)).toBe("retired");
    }
    const fresh = captureCheckedEmptyAmbientReceipt({ ...current, currentRead: 2, checkedRead: 2 });
    if (!fresh) throw new Error("Expected a fresh synthetic current receipt");
    expect(fresh.read({ ...current, currentRead: 2, checkedRead: 2 })).toBe("current-checked-empty");
    fresh.retire();
    expect(fresh.read({ ...current, currentRead: 2, checkedRead: 2 })).toBe("retired");
  });
});
