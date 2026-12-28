import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import type { ComponentProps } from "react";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let FloatingHandsFreeSurface!: typeof import("@ai-book-studio/app/components/FloatingHandsFreeSurface").FloatingHandsFreeSurface;
beforeAll(async () => {
  testing = await mountDom();
  ({ FloatingHandsFreeSurface } = await import("@ai-book-studio/app/components/FloatingHandsFreeSurface"));
});
afterEach(() => testing.cleanup());
afterAll(async () => { await unmountDom(); });

type Props = ComponentProps<typeof FloatingHandsFreeSurface>;
function fixture(overrides: Partial<Props> = {}) {
  const stop = mock(() => {});
  const retry = mock(() => {});
  const stopTurn = mock(() => {});
  const retryTurn = mock(() => {});
  const dismiss = mock(() => {});
  const detailsChange = mock((_open: boolean) => {});
  const choose = mock((_corner: string) => {});
  const send = mock(() => {});
  const props: Props = {
    requestedOpen: true, ownerBlocking: false, retainedWords: false,
    detailsRequired: false, detailsOpen: false, onDetailsChange: detailsChange,
    details: <div><textarea aria-label="Synthetic words" defaultValue="A synthetic correction." />
      <button type="button" onClick={send}>Confirm synthetic words</button></div>,
    status: { text: "Synthetic hands-free status." },
    listening: { kind: "none" }, turn: { kind: "none" },
    placement: {
      kind: "placed", rect: { x: 8, y: 72, width: 288, height: 172 },
      safeRect: { x: 8, y: 8, width: 304, height: 512 }
    },
    checkedFallback: <section aria-label="Existing checked fallback"><button type="button" onClick={stop}>Stop listening</button></section>,
    onDismiss: dismiss, reposition: { corner: "top-left", choose },
    ...overrides
  };
  return { props, stop, retry, stopTurn, retryTurn, dismiss, detailsChange, choose, send };
}

function RetainedOwner({ f, fallback }: { f: ReturnType<typeof fixture>; fallback: boolean }) {
  const [draft, setDraft] = React.useState("Retained synthetic words.");
  const words = <textarea aria-label="Owner-retained words" value={draft} onChange={(event) => setDraft(event.target.value)} />;
  return <FloatingHandsFreeSurface {...f.props}
    retainedWords
    details={words}
    listening={{ kind: "stop-ready", stop: f.stop }}
    checkedFallback={<section aria-label="Existing checked fallback">{words}<button type="button" onClick={f.stop}>Stop listening</button></section>}
    placement={fallback ? { kind: "no-fit", reason: "protected-space", fallback: "checked-dedicated-presentation" } : f.props.placement} />;
}

describe("floating hands-free presentation (synthetic owner props only)", () => {
  test("idle and unopened adds no permanent row, no modal and no action", () => {
    const f = fixture({ requestedOpen: false });
    const result = testing.render(<FloatingHandsFreeSurface {...f.props} />);
    expect(result.queryByTestId("floating-hands-free")).toBeNull();
    expect(result.queryByRole("region", { name: "Existing checked fallback" })).toBeNull();
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  test("authoritative blocking status and Stop survive hide request, acknowledgement and unconfirmed closure", () => {
    const f = fixture({ requestedOpen: false, ownerBlocking: true });
    const external = document.createElement("button");
    document.body.append(external);
    external.focus();
    try {
      const props: Props = { ...f.props, listening: { kind: "stop-ready", stop: f.stop },
        status: { text: "Listening. Nothing sent." } };
      const result = testing.render(<FloatingHandsFreeSurface {...props} />);
      const region = result.getByRole("complementary", { name: "Hands-free Discuss" });
      expect(region.style.position).toBe("fixed");
      expect(region.style.top).toBe("72px");
      expect(region.style.width).toBe("288px");
      expect(document.activeElement === external).toBe(true);
      const button = result.getByTestId("floating-hands-free-stop-listening");
      expect(button.className).toContain("min-h-[var(--touch-target)]");
      expect(result.queryByTestId("floating-hands-free-dismiss")).toBeNull();
      button.focus();
      testing.fireEvent.click(button);
      expect(f.stop).toHaveBeenCalledTimes(1);
      result.rerender(<FloatingHandsFreeSurface {...props}
        listening={{ kind: "stopping" }} status={{ text: "Stopping… closure not confirmed." }} />);
      expect(result.getByTestId("floating-hands-free-stop-listening") === button).toBe(true);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement === button).toBe(true);
      testing.fireEvent.click(button);
      expect(f.stop).toHaveBeenCalledTimes(1);
      expect(result.queryByTestId("floating-hands-free-dismiss")).toBeNull();
      result.rerender(<FloatingHandsFreeSurface {...props}
        listening={{ kind: "stop-unconfirmed", retryStop: f.retry }}
        status={{ text: "Stop was not confirmed. This session cannot send.", failure: true }} />);
      expect(result.getByRole("alert").textContent).toContain("Stop was not confirmed");
      expect(result.getByTestId("floating-hands-free-stop-listening") === button).toBe(true);
      testing.fireEvent.click(button);
      expect(f.retry).toHaveBeenCalledTimes(1);
      expect(f.dismiss).not.toHaveBeenCalled();
      expect(f.send).not.toHaveBeenCalled();
    } finally {
      external.remove();
    }
  });

  test("waiting for work acknowledgement never invents a Stop turn, and two stop controls are independent", () => {
    const f = fixture({ requestedOpen: false, ownerBlocking: true });
    const props: Props = { ...f.props, listening: { kind: "stop-ready", stop: f.stop },
      turn: { kind: "awaiting-acknowledgement" } };
    const result = testing.render(<FloatingHandsFreeSurface {...props} />);
    expect(result.getByTestId("floating-hands-free-awaiting-turn")).toBeTruthy();
    expect(result.queryByTestId("floating-hands-free-stop-turn")).toBeNull();
    expect(result.queryByTestId("floating-hands-free-dismiss")).toBeNull();
    result.rerender(<FloatingHandsFreeSurface {...props} turn={{ kind: "acknowledged", stop: f.stopTurn }} />);
    const turnStop = result.getByTestId("floating-hands-free-stop-turn");
    testing.fireEvent.click(turnStop);
    expect(f.stopTurn).toHaveBeenCalledTimes(1);
    expect(f.stop).not.toHaveBeenCalled();
    turnStop.focus();
    result.rerender(<FloatingHandsFreeSurface {...props} turn={{ kind: "stopping" }} />);
    expect(result.getByTestId("floating-hands-free-stop-turn") === turnStop).toBe(true);
    expect(document.activeElement === turnStop).toBe(true);
    expect(turnStop.getAttribute("aria-disabled")).toBe("true");
    testing.fireEvent.click(turnStop);
    expect(f.stopTurn).toHaveBeenCalledTimes(1);
    result.rerender(<FloatingHandsFreeSurface {...props} turn={{ kind: "stop-unconfirmed", retryStop: f.retryTurn }} />);
    expect(result.getByTestId("floating-hands-free-stop-turn") === turnStop).toBe(true);
    expect(document.activeElement === turnStop).toBe(true);
    expect(turnStop.getAttribute("aria-disabled")).toBeNull();
    expect(result.getByRole("alert").textContent).toContain("Stop for this turn was not confirmed");
    expect(result.queryByTestId("floating-hands-free-dismiss")).toBeNull();
    testing.fireEvent.click(turnStop);
    expect(f.retryTurn).toHaveBeenCalledTimes(1);
    expect(f.stopTurn).toHaveBeenCalledTimes(1);
    expect(f.stop).not.toHaveBeenCalled();
    testing.fireEvent.click(result.getByTestId("floating-hands-free-stop-listening"));
    expect(f.stop).toHaveBeenCalledTimes(1);
    expect(f.send).not.toHaveBeenCalled();
  });

  test("a start-unconfirmed turn retains a truthful alert without inventing either Stop", () => {
    const f = fixture({ requestedOpen: false, ownerBlocking: false });
    const props: Props = { ...f.props, turn: { kind: "start-unconfirmed" } };
    const view = testing.render(<FloatingHandsFreeSurface {...props} />);
    expect(view.getByTestId("floating-hands-free-start-unconfirmed").getAttribute("role")).toBe("alert");
    expect(view.getByTestId("floating-hands-free-start-unconfirmed").textContent).toContain("The agent start was not confirmed.");
    expect(view.queryByTestId("floating-hands-free-stop-turn")).toBeNull();
    expect(view.queryByTestId("floating-hands-free-stop-listening")).toBeNull();
    expect(view.queryByTestId("floating-hands-free-dismiss")).toBeNull();
    view.rerender(<FloatingHandsFreeSurface {...props} listening={{ kind: "stop-ready", stop: f.stop }} />);
    expect(view.queryByTestId("floating-hands-free-stop-turn")).toBeNull();
    testing.fireEvent.click(view.getByRole("button", { name: "Stop listening" }));
    expect(f.stop).toHaveBeenCalledTimes(1);
    expect(f.stopTurn).not.toHaveBeenCalled();
    expect(f.retryTurn).not.toHaveBeenCalled();
    expect(f.dismiss).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  test("required correction or retained words cannot be collapsed, dismissed or sent by opening", () => {
    const f = fixture({ requestedOpen: false, ownerBlocking: true, detailsRequired: true });
    const result = testing.render(<FloatingHandsFreeSurface {...f.props} />);
    const detail = result.getByTestId("floating-hands-free-details");
    const words = result.getByLabelText("Synthetic words") as HTMLTextAreaElement;
    expect(detail.hidden).toBe(false);
    expect(words.value).toBe("A synthetic correction.");
    expect(result.queryByTestId("floating-hands-free-details-toggle")).toBeNull();
    expect(result.queryByTestId("floating-hands-free-dismiss")).toBeNull();
    result.rerender(<FloatingHandsFreeSurface {...f.props} ownerBlocking={false} detailsRequired={false} retainedWords />);
    expect(result.getByLabelText("Synthetic words") === words).toBe(true);
    expect(detail.hidden).toBe(false);
    expect(result.queryByTestId("floating-hands-free-dismiss")).toBeNull();
    expect(result.queryByTestId("floating-hands-free-details-toggle")).toBeNull();
    expect(f.send).not.toHaveBeenCalled();
    testing.fireEvent.click(result.getByRole("button", { name: "Confirm synthetic words" }));
    expect(f.send).toHaveBeenCalledTimes(1);
  });

  test("explicit details disclosure and keyboard-equivalent reposition preserve owner controls and unsent input", () => {
    const f = fixture();
    const result = testing.render(<FloatingHandsFreeSurface {...f.props} />);
    const detail = result.getByTestId("floating-hands-free-details");
    const toggle = result.getByTestId("floating-hands-free-details-toggle");
    expect(detail.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    testing.fireEvent.click(toggle);
    expect(f.detailsChange).toHaveBeenCalledWith(true);
    result.rerender(<FloatingHandsFreeSurface {...f.props} detailsOpen />);
    expect(detail.hidden).toBe(false);
    const words = result.getByLabelText("Synthetic words") as HTMLTextAreaElement;
    testing.fireEvent.input(words, { target: { value: "Unsent synthetic words." } });
    const position = result.getByTestId("floating-hands-free-position");
    expect(position.className).toContain("min-h-[var(--touch-target)]");
    testing.fireEvent.change(position, { target: { value: "bottom-right" } });
    expect(f.choose).toHaveBeenCalledWith("bottom-right");
    result.rerender(<FloatingHandsFreeSurface {...f.props} />);
    expect(detail.hidden).toBe(true);
    result.rerender(<FloatingHandsFreeSurface {...f.props} detailsOpen />);
    expect(result.getByLabelText("Synthetic words") === words).toBe(true);
    expect(words.value).toBe("Unsent synthetic words.");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.stop).not.toHaveBeenCalled();
    testing.fireEvent.click(result.getByTestId("floating-hands-free-dismiss"));
    expect(f.dismiss).toHaveBeenCalledTimes(1);
  });

  test("owner-controlled retained words survive float to checked fallback to float without a second session", () => {
    const f = fixture({ requestedOpen: false, ownerBlocking: true, detailsRequired: true });
    const result = testing.render(<RetainedOwner f={f} fallback={false} />);
    const first = result.getByLabelText("Owner-retained words") as HTMLTextAreaElement;
    testing.fireEvent.change(first, { target: { value: "Corrected retained words." } });
    result.rerender(<RetainedOwner f={f} fallback />);
    expect(result.queryByTestId("floating-hands-free")).toBeNull();
    const fallbackWords = result.getByLabelText("Owner-retained words") as HTMLTextAreaElement;
    expect(fallbackWords === first).toBe(false);
    expect(fallbackWords.value).toBe("Corrected retained words.");
    testing.fireEvent.change(fallbackWords, { target: { value: "Kept through fallback." } });
    result.rerender(<RetainedOwner f={f} fallback={false} />);
    expect(result.getAllByLabelText("Owner-retained words")).toHaveLength(1);
    expect((result.getByLabelText("Owner-retained words") as HTMLTextAreaElement).value).toBe("Kept through fallback.");
    expect(result.getAllByRole("button", { name: "Stop listening" })).toHaveLength(1);
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.dismiss).not.toHaveBeenCalled();
  });

  test("no-fit returns the exact owner-supplied checked fallback, never competing floated controls", () => {
    const f = fixture({ requestedOpen: false, ownerBlocking: true,
      placement: { kind: "no-fit", reason: "blocking-modal", fallback: "checked-dedicated-presentation" } });
    const result = testing.render(<FloatingHandsFreeSurface {...f.props} listening={{ kind: "stop-ready", stop: f.stop }} />);
    expect(result.queryByTestId("floating-hands-free")).toBeNull();
    const fallback = result.getByRole("region", { name: "Existing checked fallback" });
    expect(fallback).toBeTruthy();
    expect(result.getAllByRole("button", { name: "Stop listening" })).toHaveLength(1);
    expect(f.stop).not.toHaveBeenCalled();
    testing.fireEvent.click(result.getByRole("button", { name: "Stop listening" }));
    expect(f.stop).toHaveBeenCalledTimes(1);
    expect(f.dismiss).not.toHaveBeenCalled();
  });
});
