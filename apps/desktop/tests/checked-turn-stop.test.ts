import { describe, expect, test } from "bun:test";
import {
  acknowledgeCheckedTurn, beginCheckedTurnStart, checkedTurnStopPresentation, idleCheckedTurnStop,
  observeCheckedTurnEvent, refuseCheckedTurnStart, requestCheckedTurnStop, settleCheckedTurnStop,
  type CheckedTurnOwner, type CheckedTurnStopState
} from "@ai-book-studio/app/lib/checked-turn-stop";

const visit = {};
const owner: CheckedTurnOwner = { viewVisit: visit, bookId: "book_synthetic01", requestedThreadId: "thread_synthetic01" };
const turn = { turnId: "turn_synthetic01", threadId: "thread_synthetic01" };
const foreignVisit = {};

function begin(state = idleCheckedTurnStop(), selected = owner) {
  const result = beginCheckedTurnStart(state, selected);
  if (!result.start) throw new Error("Synthetic start ticket missing");
  return { state: result.state, start: result.start };
}

function owned() {
  const pending = begin();
  return acknowledgeCheckedTurn(pending.state, pending.start, turn);
}

function stop(state: CheckedTurnStopState) {
  const result = requestCheckedTurnStop(state, visit, turn.turnId);
  if (!result.request) throw new Error("Synthetic Stop request missing");
  return { state: result.state, request: result.request };
}

describe("checked turn Stop receipt lifecycle (pure, no host or session)", () => {
  test("only the exact start acknowledgement and requested thread binds an owned Stop", () => {
    const pending = begin();
    expect(checkedTurnStopPresentation(pending.state)).toMatchObject({
      turn: "awaiting-acknowledgement", blockScopeChange: true, stopAllowed: false, listeningIndependent: true
    });
    expect(requestCheckedTurnStop(pending.state, visit, turn.turnId).request).toBeNull();
    expect(beginCheckedTurnStart(pending.state, owner).start).toBeNull();
    const wrong = begin();
    expect(acknowledgeCheckedTurn(pending.state, wrong.start, turn)).toBe(pending.state);
    expect(acknowledgeCheckedTurn(pending.state, pending.start, { ...turn, threadId: "thread_wrong01" })).toBe(pending.state);
    expect(acknowledgeCheckedTurn(pending.state, pending.start, { ...turn, turnId: "" })).toBe(pending.state);
    const admitted = acknowledgeCheckedTurn(pending.state, pending.start, turn);
    expect(checkedTurnStopPresentation(admitted)).toMatchObject({
      turn: "acknowledged", blockScopeChange: true, stopAllowed: true, retryAllowed: false
    });
    expect(requestCheckedTurnStop(admitted, foreignVisit, turn.turnId).request).toBeNull();
    expect(requestCheckedTurnStop(admitted, visit, "turn_foreign01").request).toBeNull();
    expect(beginCheckedTurnStart(admitted, owner).start).toBeNull();
    const fresh = begin(idleCheckedTurnStop(), { ...owner, requestedThreadId: null });
    expect(acknowledgeCheckedTurn(fresh.state, fresh.start, { ...turn, threadId: "thread_new001" }).kind).toBe("owned");
  });

  test("Stop request/accepted reply are not terminal or host confirmation; duplicate responses cannot change the phase", () => {
    const first = stop(owned());
    expect(checkedTurnStopPresentation(first.state)).toMatchObject({
      turn: "stopping", blockScopeChange: true, stopAllowed: false, retryAllowed: false
    });
    expect(requestCheckedTurnStop(first.state, visit, turn.turnId).request).toBeNull();
    const accepted = settleCheckedTurnStop(first.state, first.request, "accepted");
    expect(checkedTurnStopPresentation(accepted)).toEqual(checkedTurnStopPresentation(first.state));
    expect(accepted.kind === "owned" && accepted.stop.kind === "requested" && accepted.stop.response === "accepted").toBe(true);
    expect(settleCheckedTurnStop(accepted, first.request, "accepted")).toBe(accepted);
    expect(settleCheckedTurnStop(accepted, first.request, "unconfirmed")).toBe(accepted);
    const confirmed = observeCheckedTurnEvent(accepted, visit, turn.turnId, "stopping");
    expect(confirmed.kind === "owned" && confirmed.stop.kind === "host-confirmed").toBe(true);
    expect(settleCheckedTurnStop(confirmed, first.request, "unconfirmed")).toBe(confirmed);
    expect(observeCheckedTurnEvent(confirmed, visit, turn.turnId, "stopping")).toBe(confirmed);
    const terminal = observeCheckedTurnEvent(confirmed, visit, turn.turnId, "stopped");
    expect(checkedTurnStopPresentation(terminal)).toMatchObject({
      turn: "terminal", blockScopeChange: false, stopAllowed: false
    });
    expect(observeCheckedTurnEvent(terminal, visit, turn.turnId, "stopping")).toBe(terminal);
    expect(settleCheckedTurnStop(terminal, first.request, "unconfirmed")).toBe(terminal);
  });

  test("an unconfirmed Stop permits one exact retry, and an older reply cannot consume a newer attempt", () => {
    const first = stop(owned());
    const unconfirmed = settleCheckedTurnStop(first.state, first.request, "unconfirmed");
    expect(checkedTurnStopPresentation(unconfirmed)).toMatchObject({
      turn: "stop-unconfirmed", blockScopeChange: true, stopAllowed: true, retryAllowed: true,
      listeningIndependent: true
    });
    expect(beginCheckedTurnStart(unconfirmed, owner).start).toBeNull();
    expect(requestCheckedTurnStop(unconfirmed, foreignVisit, turn.turnId).request).toBeNull();
    const retry = stop(unconfirmed);
    expect(retry.request.attempt === first.request.attempt).toBe(false);
    expect(requestCheckedTurnStop(retry.state, visit, turn.turnId).request).toBeNull();
    expect(settleCheckedTurnStop(retry.state, first.request, "accepted")).toBe(retry.state);
    expect(settleCheckedTurnStop(retry.state, first.request, "unconfirmed")).toBe(retry.state);
    expect(settleCheckedTurnStop(retry.state, { ...retry.request, ownerVisit: foreignVisit }, "unconfirmed")).toBe(retry.state);
    const hostWon = observeCheckedTurnEvent(retry.state, visit, turn.turnId, "stopping");
    expect(settleCheckedTurnStop(hostWon, retry.request, "unconfirmed")).toBe(hostWon);
    expect(checkedTurnStopPresentation(hostWon)).toMatchObject({ turn: "stopping", retryAllowed: false });
    const terminal = observeCheckedTurnEvent(hostWon, visit, turn.turnId, "done");
    expect(terminal.kind === "terminal" && terminal.terminal === "done").toBe(true);
  });

  test("matching terminal wins over unconfirmed or pending Stop; stale owner and turn events do nothing", () => {
    const first = stop(owned());
    expect(observeCheckedTurnEvent(first.state, foreignVisit, turn.turnId, "stopped")).toBe(first.state);
    expect(observeCheckedTurnEvent(first.state, visit, "turn_foreign01", "error")).toBe(first.state);
    const unconfirmed = settleCheckedTurnStop(first.state, first.request, "unconfirmed");
    const terminal = observeCheckedTurnEvent(unconfirmed, visit, turn.turnId, "error");
    expect(terminal.kind === "terminal" && terminal.terminal === "error").toBe(true);
    expect(settleCheckedTurnStop(terminal, first.request, "accepted")).toBe(terminal);
    expect(requestCheckedTurnStop(terminal, visit, turn.turnId).request).toBeNull();
    expect(observeCheckedTurnEvent(terminal, visit, turn.turnId, "done")).toBe(terminal);
  });

  test("early event facts never grant Stop before ACK; exact early terminal prevents resurrection", () => {
    const pending = begin();
    expect(observeCheckedTurnEvent(pending.state, foreignVisit, turn.turnId, "done")).toBe(pending.state);
    const unrelated = observeCheckedTurnEvent(pending.state, visit, "turn_foreign01", "done");
    const earlyStop = observeCheckedTurnEvent(unrelated, visit, turn.turnId, "stopping");
    expect(checkedTurnStopPresentation(earlyStop)).toMatchObject({ turn: "awaiting-acknowledgement", stopAllowed: false });
    const confirmed = acknowledgeCheckedTurn(earlyStop, pending.start, turn);
    expect(confirmed.kind === "owned" && confirmed.stop.kind === "host-confirmed").toBe(true);
    const earlyTerminal = observeCheckedTurnEvent(earlyStop, visit, turn.turnId, "stopped");
    expect(observeCheckedTurnEvent(earlyTerminal, visit, turn.turnId, "stopping")).toBe(earlyTerminal);
    const terminal = acknowledgeCheckedTurn(earlyTerminal, pending.start, turn);
    expect(terminal.kind === "terminal" && terminal.terminal === "stopped").toBe(true);
    expect(checkedTurnStopPresentation(terminal).stopAllowed).toBe(false);
    expect(acknowledgeCheckedTurn(terminal, pending.start, turn)).toBe(terminal);
    const unrelatedAck = acknowledgeCheckedTurn(unrelated, pending.start, turn);
    expect(checkedTurnStopPresentation(unrelatedAck).turn).toBe("acknowledged");
  });

  test("bounded early event overflow remains uncertain and does not silently hide the exact acknowledged Stop", () => {
    const pending = begin();
    let state = pending.state;
    for (let i = 0; i < 17; i++) state = observeCheckedTurnEvent(state, visit, "turn_other_" + i, "done");
    expect(state.kind === "awaiting-ack" && state.early.length === 16 && state.earlyOverflow).toBe(true);
    expect(checkedTurnStopPresentation(state)).toMatchObject({ stopAllowed: false, reconciliationRequired: true });
    state = observeCheckedTurnEvent(state, visit, turn.turnId, "stopped");
    const ack = acknowledgeCheckedTurn(state, pending.start, turn);
    expect(checkedTurnStopPresentation(ack)).toMatchObject({
      blockScopeChange: true, turn: "acknowledged", stopAllowed: true, reconciliationRequired: true
    });
    expect(beginCheckedTurnStart(ack, owner).start).toBeNull();
  });

  test("definite before-dispatch refusal releases; generic possible dispatch stays blocked until exact evidence", () => {
    const pending = begin();
    const foreign = begin();
    expect(refuseCheckedTurnStart(pending.state, foreign.start, "before-dispatch-refused")).toBe(pending.state);
    const refused = refuseCheckedTurnStart(pending.state, pending.start, "before-dispatch-refused");
    expect(checkedTurnStopPresentation(refused)).toMatchObject({ turn: "start-refused", blockScopeChange: false });
    expect(acknowledgeCheckedTurn(refused, pending.start, turn)).toBe(refused);
    expect(beginCheckedTurnStart(refused, owner).start).not.toBeNull();
    const uncertain = refuseCheckedTurnStart(pending.state, pending.start, "unconfirmed");
    expect(checkedTurnStopPresentation(uncertain)).toMatchObject({
      turn: "start-unconfirmed", blockScopeChange: true, reconciliationRequired: true, stopAllowed: false
    });
    expect(beginCheckedTurnStart(uncertain, owner).start).toBeNull();
    expect(refuseCheckedTurnStart(uncertain, pending.start, "before-dispatch-refused")).toBe(uncertain);
    const later = observeCheckedTurnEvent(uncertain, visit, turn.turnId, "error");
    const terminal = acknowledgeCheckedTurn(later, pending.start, turn);
    expect(terminal.kind === "terminal" && terminal.terminal === "error").toBe(true);
  });

  test("a new explicit visit discards old tickets/events/response identity, and only exact facts are copied", () => {
    const captured = { ...owner, body: "Synthetic retained words must not enter this state." };
    const first = begin(idleCheckedTurnStop(), captured);
    expect(Object.prototype.hasOwnProperty.call(first.start.owner, "body")).toBe(false);
    captured.bookId = "changed";
    expect(first.start.owner.bookId).toBe(owner.bookId);
    const admitted = acknowledgeCheckedTurn(first.state, first.start, { ...turn, body: "synthetic" } as typeof turn);
    if (admitted.kind !== "owned") throw new Error("Missing owned synthetic turn");
    expect(Object.prototype.hasOwnProperty.call(admitted.turn, "body")).toBe(false);
    const request = stop(admitted);
    const finished = observeCheckedTurnEvent(request.state, visit, turn.turnId, "stopped");
    const next = begin(finished, { ...owner, viewVisit: foreignVisit });
    expect(acknowledgeCheckedTurn(next.state, first.start, turn)).toBe(next.state);
    expect(observeCheckedTurnEvent(next.state, visit, turn.turnId, "error")).toBe(next.state);
    expect(settleCheckedTurnStop(next.state, request.request, "unconfirmed")).toBe(next.state);
    const nextTurn = { ...turn, turnId: "turn_synthetic02" };
    const active = acknowledgeCheckedTurn(next.state, next.start, nextTurn);
    expect(observeCheckedTurnEvent(active, foreignVisit, turn.turnId, "done")).toBe(active);
    expect(requestCheckedTurnStop(active, visit, nextTurn.turnId).request).toBeNull();
    expect(requestCheckedTurnStop(active, foreignVisit, nextTurn.turnId).request).not.toBeNull();
  });
});
