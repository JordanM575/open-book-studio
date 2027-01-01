import { describe, expect, test } from "bun:test";
import { initialHandsFreeState, type HandsFreeState } from "@ai-book-studio/app/lib/hands-free";
import {
  acknowledgeCheckedTurn, beginCheckedTurnStart, idleCheckedTurnStop, observeCheckedTurnEvent,
  requestCheckedTurnStop, settleCheckedTurnStop
} from "@ai-book-studio/app/lib/checked-turn-stop";
import {
  trustedHandsFreeAvatarProjection, type TrustedAvatarObservation, type TrustedAvatarOwner
} from "@ai-book-studio/app/lib/trusted-hands-free-avatar";

const owner: TrustedAvatarOwner = Object.freeze({
  controller: Object.freeze({}), chatVisit: Object.freeze({}), libraryId: "synthetic-library",
  scope: Object.freeze({ bookId: "synthetic-book", chapterId: "synthetic-chapter", threadId: "synthetic-thread", mode: "discuss" })
});
const initial = initialHandsFreeState();
const route = { connectionId: "synthetic-connection", provider: "synthetic-provider", model: "synthetic-model",
  destination: "synthetic-destination", voice: null, revision: 1 };
const binding = {
  hostId: "synthetic-host", windowId: "synthetic-window", frameId: "synthetic-frame", origin: "synthetic-origin",
  libraryId: owner.libraryId, bookId: owner.scope.bookId, chapterId: "synthetic-chapter", threadId: "synthetic-thread",
  mode: "discuss" as const, scopeRevision: 1, sourceDigest: "synthetic-digest", stt: route, tts: null, agent: route
};
const recording: HandsFreeState = {
  ...initial, scope: owner.scope, binding, capture: "open",
  session: { ...initial.session, binding, token: { sessionId: "synthetic-session", generation: 1 }, generation: 1,
    active: true, capture: true, status: "listening" }
};
const observation = (patch: Partial<TrustedAvatarObservation> = {}): TrustedAvatarObservation => ({
  owner, session: initial, startingRequest: false, blockingSession: false, qualification: "synthetic-current",
  turn: { kind: "absent" }, ...patch
});

describe("trusted active avatar projection (pure exact owner facts)", () => {
  test("unsupported or unconfirmed audio never claims capture-ready or invents a Stop", () => {
    expect(trustedHandsFreeAvatarProjection(owner, observation({ qualification: "unsupported" }))).toMatchObject({
      kind: "idle", phase: "unavailable", captureAvailable: false, listening: "none", turn: "none", requiresRetention: false
    });
    expect(trustedHandsFreeAvatarProjection(owner, observation({ qualification: "synthetic-unknown" }))).toMatchObject({
      kind: "active", captureAvailable: false, listening: "none", turn: "none", requiresRetention: true,
      statusNotes: ["The audio host status is not confirmed."]
    });
    expect(trustedHandsFreeAvatarProjection(owner, observation({ qualification: "unsupported", session: recording })))
      .toEqual({ kind: "unqualified", reason: "session-unqualified" });
  });

  test("the current exact physical owner and committed scope are mandatory", () => {
    expect(trustedHandsFreeAvatarProjection({ ...owner }, observation())).toEqual({ kind: "unqualified", reason: "owner-changed" });
    expect(trustedHandsFreeAvatarProjection(owner, observation({ session: {
      ...recording, scope: { ...owner.scope, chapterId: "other-chapter" }
    } })).toEqual({ kind: "unqualified", reason: "session-unqualified" });
    expect(trustedHandsFreeAvatarProjection(owner, observation({ session: {
      ...recording, session: { ...recording.session, token: null }
    } })).toEqual({ kind: "unqualified", reason: "session-unqualified" });
  });

  test("same book and conversation identifiers from a different library never qualify", () => {
    const wrong = { ...binding, libraryId: "other-library" };
    const ready: HandsFreeState = { ...initial, availability: { ready: true, binding } };
    expect(trustedHandsFreeAvatarProjection(owner, observation({ session: ready }))).toMatchObject({ captureAvailable: true });
    for (const session of [
      { ...recording, binding: wrong },
      { ...recording, session: { ...recording.session, binding: wrong } },
      { ...ready, availability: { ready: true as const, binding: wrong } },
      { ...recording, binding: null },
      { ...recording, session: { ...recording.session, binding: null } },
      { ...recording, binding: { ...binding, threadId: "other-thread" } },
      { ...recording, binding: { ...binding, mode: "edit" as const } },
      { ...ready, availability: { ready: true as const, binding: { ...binding, chapterId: "other-chapter" } } }
    ]) {
      expect(trustedHandsFreeAvatarProjection(owner, observation({ session })))
        .toEqual({ kind: "unqualified", reason: "session-unqualified" });
    }
  });

  test("pending local Start and independent listening Stop/settlement never manufacture an agent Stop", () => {
    expect(trustedHandsFreeAvatarProjection(owner, observation({ startingRequest: true, blockingSession: true }))).toMatchObject({
      kind: "active", phase: "starting", listening: "stop-ready", turn: "none", requiresRetention: true
    });
    expect(trustedHandsFreeAvatarProjection(owner, observation({ session: recording, blockingSession: true }))).toMatchObject({
      kind: "active", phase: "recording", listening: "stop-ready", turn: "none"
    });
    const stopping: HandsFreeState = { ...initial, scope: owner.scope,
      stop: { ...initial.stop, status: "stopping", attemptId: 1, token: recording.session.token } };
    expect(trustedHandsFreeAvatarProjection(owner, observation({ session: stopping, blockingSession: true }))).toMatchObject({
      kind: "active", phase: "stopping", listening: "stopping", turn: "none"
    });
    expect(trustedHandsFreeAvatarProjection(owner, observation({ session: {
      ...stopping, stop: { ...stopping.stop, status: "failed", reason: "Synthetic close unconfirmed" }
    }, blockingSession: true }))).toMatchObject({
      kind: "active", phase: "stop-unconfirmed", listening: "stop-unconfirmed", turn: "none", failure: true
    });
  });

  test("exact attributable voice-origin #432 acknowledgement and Stop attempts stay independent of capture", () => {
    const begun = beginCheckedTurnStart(idleCheckedTurnStop(), {
      viewVisit: owner.chatVisit, bookId: owner.scope.bookId, requestedThreadId: owner.scope.threadId
    });
    if (!begun.start || !owner.scope.threadId) throw new Error("missing synthetic exact turn");
    const turn = (state: typeof begun.state) => observation({ session: recording, blockingSession: true,
      turn: { kind: "checked", owner, state } });
    expect(trustedHandsFreeAvatarProjection(owner, turn(begun.state))).toMatchObject({
      kind: "active", listening: "stop-ready", turn: "awaiting-acknowledgement"
    });
    const acknowledged = acknowledgeCheckedTurn(begun.state, begun.start, { turnId: "synthetic-turn", threadId: owner.scope.threadId });
    expect(trustedHandsFreeAvatarProjection(owner, turn(acknowledged))).toMatchObject({
      kind: "active", listening: "stop-ready", turn: "acknowledged"
    });
    const stopping = requestCheckedTurnStop(acknowledged, owner.chatVisit, "synthetic-turn");
    if (!stopping.request) throw new Error("missing synthetic Stop request");
    expect(trustedHandsFreeAvatarProjection(owner, turn(stopping.state))).toMatchObject({
      listening: "stop-ready", turn: "stopping"
    });
    const unconfirmed = settleCheckedTurnStop(stopping.state, stopping.request, "unconfirmed");
    expect(trustedHandsFreeAvatarProjection(owner, turn(unconfirmed))).toMatchObject({
      listening: "stop-ready", turn: "stop-unconfirmed", failure: true
    });
    const terminal = observeCheckedTurnEvent(unconfirmed, owner.chatVisit, "synthetic-turn", "stopped");
    expect(trustedHandsFreeAvatarProjection(owner, turn(terminal))).toMatchObject({
      listening: "stop-ready", turn: "terminal", statusNotes: ["The associated Discuss turn stopped."]
    });
    expect(trustedHandsFreeAvatarProjection(owner, observation({
      turn: { kind: "checked", owner: { ...owner }, state: acknowledged }
    }))).toEqual({ kind: "unqualified", reason: "turn-unqualified" });
  });

  test("a dispatched uncertain send with closed capture is truthful status-only, never a fake Stop", () => {
    const sending: HandsFreeState = { ...initial, scope: owner.scope,
      send: { ...initial.send, status: "sending", dispatched: true, requestId: 1, threadId: owner.scope.threadId } };
    expect(trustedHandsFreeAvatarProjection(owner, observation({ session: sending, blockingSession: true }))).toMatchObject({
      kind: "active", phase: "confirming", listening: "none", turn: "start-unconfirmed", failure: true, requiresRetention: true
    });
    expect(trustedHandsFreeAvatarProjection(owner, observation({ turn: { kind: "unconfirmed" } }))).toMatchObject({
      kind: "active", listening: "none", turn: "start-unconfirmed", failure: true
    });
  });

  test("an empty correction, preserved local words or unknown charge receipt cannot be reduced to idle", () => {
    expect(trustedHandsFreeAvatarProjection(owner, observation({ session: { ...recording, editing: true } }))).toMatchObject({
      kind: "active", retainedWords: true, detailsRequired: true, phase: "correcting"
    });
    const retained = trustedHandsFreeAvatarProjection(owner, observation({
      session: { ...initial, scope: owner.scope, preserved: "Synthetic retained words" }
    }));
    expect(retained).toMatchObject({ kind: "active", retainedWords: true, detailsRequired: true, requiresRetention: true });
    expect(JSON.stringify(retained)).not.toContain("Synthetic retained words");
    const receipt: NonNullable<HandsFreeState["lastReceipt"]> = {
      sessionId: "synthetic-session", generation: 1,
      operation: {
        sessionId: "synthetic-session", generation: 1, operationId: 1, kind: "stt",
        route: { connectionId: "synthetic-connection", provider: "synthetic-provider", model: "synthetic-model",
          destination: "synthetic-destination", voice: null, revision: 1 },
        planned: 1, cancelled: true, cancelReason: "Synthetic Stop",
        chunks: [{ chunkId: 1, state: "settled", charge: { state: "unknown" }, outcome: "cancellation", failure: null }]
      },
      outcome: "cancellation", failure: null, finalChunkOutcome: "cancellation", finalChunkFailure: null,
      reportedUsd: 0, unknownChunks: 1, unsentChunks: 0
    };
    const charged = trustedHandsFreeAvatarProjection(owner, observation({ session: { ...initial, scope: owner.scope, lastReceipt: receipt } }));
    expect(charged).toMatchObject({ kind: "active", listening: "none", turn: "none", requiresRetention: true });
    if (charged.kind !== "active") throw new Error("receipt was hidden");
    expect(charged.statusNotes.join(" ")).toContain("Cost unknown");
    expect(charged.statusNotes.join(" ")).not.toContain("$0");
  });
});
