/** Capture-only deterministic renderer port. Never imported by shipped app or runtime. */
export const SEED = Object.freeze({
  thread: "thread_visualqa01",
  at: "2026-01-01T00:00:00.000Z",
  shortUser: "What does the synthetic lantern scene establish?",
  shortAssistant: "The lantern establishes a hopeful opening.",
  longUser: "Read this long synthetic line: " + "longword".repeat(36) + " نهاية.",
  longAssistant: "A clear synthetic answer: " + "unbroken".repeat(44) + " שלום العربية 123.\nThe last line remains readable.",
  newestUser: "Can the mood be clearer?",
  newestAssistant: "Yes. Keep the lantern bright and the harbor quiet.",
  streamPrompt: "Discuss this synthetic opening.",
  streamText: "A partial synthetic answer, waiting for Stop.",
  approvalPrompt: "Replace the synthetic opening.",
  errorPrompt: "Try one more synthetic discussion.",
  errorText: "Synthetic offline refusal. No words were changed.",
  draft: "An unsent synthetic follow-up."
});

/** Serialized by Playwright into a fresh, already verified browser page. No external dependency. */
export function installPopulatedAgentPort({ seed, bookId, chapterId }) {
  const studio = window.studio;
  const refusal = "The writing agent is not available in the browser build yet. Use the desktop app.";
  if (!studio || studio.platform !== "web" || window.populatedAgentProbe ||
      !/^book_[A-Za-z0-9-]{6,}$/.test(bookId) || !/^ch_[A-Za-z0-9-]{6,}$/.test(chapterId)) {
    throw new Error("fixture admission refused");
  }
  const real = studio.agent;
  const clone = (data) => structuredClone(data);
  const ok = (data) => ({ ok: true, data: clone(data) });
  const denied = () => ({ ok: false, error: { code: "invalid", message: "Synthetic fixture request refused." } });
  const events = [];
  const requests = [];
  const listeners = new Set();
  const calls = { list: 0, read: 0, start: 0, stop: 0, approve: 0, refused: 0 };
  const reject = () => { calls.refused++; return denied(); };
  const entries = [
    ["user", seed.shortUser], ["assistant", seed.shortAssistant],
    ["user", seed.longUser], ["assistant", seed.longAssistant],
    ["user", seed.newestUser], ["assistant", seed.newestAssistant]
  ];
  const messages = entries.map(([role, text], index) => ({
    id: "msg_visualqa" + String(index).padStart(2, "0"),
    role, mode: "discuss", parts: [{ type: "text", text }], createdAt: seed.at
  }));
  const thread = {
    schemaVersion: 1, id: seed.thread, bookId, title: "Synthetic visual conversation",
    createdAt: seed.at, updatedAt: seed.at, messages, checkpointTurns: []
  };
  const summary = {
    id: seed.thread, title: thread.title, createdAt: seed.at, updatedAt: seed.at,
    messageCount: messages.length, preview: seed.newestAssistant
  };
  const script = [
    { prompt: seed.streamPrompt, mode: "discuss", turnId: "turn_visualqa01" },
    { prompt: seed.approvalPrompt, mode: "edit", turnId: "turn_visualqa02" },
    { prompt: seed.errorPrompt, mode: "discuss", turnId: "turn_visualqa03" }
  ];
  let phase = "seeded";
  let current = null;
  const emit = (event) => {
    if (!listeners.size) throw new Error("fixture listener missing");
    events.push(event.type);
    for (const listener of listeners) listener(clone(event));
  };
  const port = {
    ...real,
    threads: {
      ...real.threads,
      list: async (id) => {
        if (id !== bookId) return reject();
        calls.list++;
        return ok([summary]);
      },
      read: async (id, threadId) => {
        if (id !== bookId || threadId !== seed.thread) return reject();
        calls.read++;
        return ok({ thread, planRuntime: null });
      }
    },
    start: async (request) => {
      const next = script[calls.start];
      if (!next || current || !request || request.bookId !== bookId || request.chapterId !== chapterId ||
          request.threadId !== seed.thread || request.prompt !== next.prompt || request.mode !== next.mode ||
          Object.keys(request).some((key) => !["bookId", "chapterId", "threadId", "prompt", "mode", "history"].includes(key)) ||
          !Array.isArray(request.history) || request.history.length > 20 ||
          request.history.some((item) => !["user", "assistant"].includes(item.role) || typeof item.text !== "string")) return reject();
      if (calls.start === 0 && JSON.stringify(request.history) !== JSON.stringify(entries.map(([role, text]) => ({ role, text })))) return reject();
      calls.start++;
      requests.push({ bookId: request.bookId, chapterId: request.chapterId, threadId: request.threadId,
        mode: request.mode, prompt: next.prompt, turnId: next.turnId });
      current = next;
      phase = "started-" + calls.start;
      return ok({ turnId: next.turnId, threadId: seed.thread });
    },
    stop: async (turnId) => {
      if (phase !== "streaming" || current?.turnId !== turnId) return reject();
      calls.stop++;
      phase = "stop-requested";
      return ok(null);
    },
    approve: async (turnId, approvalId, approved) => {
      if (phase !== "approval" || current?.turnId !== turnId ||
          approvalId !== "approval_visualqa01" || approved !== false) return reject();
      calls.approve++;
      phase = "denied";
      return ok(null);
    },
    onEvent: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
  // Only this disposable document gets the port. Everything else retains the original refusals.
  studio.agent = port;
  window.populatedAgentProbe = Object.freeze({
    advance(action) {
      if (action === "stream" && phase === "started-1") {
        phase = "streaming";
        emit({ type: "text", turnId: current.turnId, delta: seed.streamText });
      } else if (action === "stopped" && phase === "stop-requested") {
        emit({ type: "stopping", turnId: current.turnId });
        emit({ type: "stopped", turnId: current.turnId, changed: 0, undoAvailable: false });
        current = null;
        phase = "stopped";
      } else if (action === "approval" && phase === "started-2") {
        phase = "approval";
        emit({ type: "approval", turnId: current.turnId, approvalId: "approval_visualqa01",
          name: "overwrite_chapter", input: { chapterId } });
      } else if (action === "denied" && phase === "denied") {
        emit({ type: "stopped", turnId: current.turnId, changed: 0, undoAvailable: false });
        current = null;
        phase = "denied-terminal";
      } else if (action === "error" && phase === "started-3") {
        emit({ type: "error", turnId: current.turnId, code: "offline", message: seed.errorText,
          changed: 0, undoAvailable: false });
        current = null;
        phase = "error";
      } else throw new Error("fixture transition refused");
    },
    snapshot() {
      return clone({ phase, calls, requests, events, threadId: thread.id, bookId, chapterId,
        originalRetained: studio.agent === port && port.threads.rename === real.threads.rename &&
          port.threads.remove === real.threads.remove && port.threads.fork === real.threads.fork &&
          port.undoLast === real.undoLast && port.cancelPlan === real.cancelPlan &&
          port.refreshPlanGuidance === real.refreshPlanGuidance && port.status === real.status &&
          port.setSettings === real.setSettings && studio.platform === "web",
        refusal, storedFixtureMessages: messages.length });
    }
  });
}
