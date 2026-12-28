/** Capture-only deterministic Ambient port for a fresh synthetic browser document.
 * No generated inference, live provider, credentials, audio, file write or actual mutation.
 * The real application renderer, real local book and real Ambient status remain in use.
 */
export const FLOATING_SEED = Object.freeze({
  prompt: "Discuss this synthetic ferry opening.",
  answer: "The lantern suggests a hopeful opening.",
  turnId: "turn_floatqa0001",
  threadId: "thread_floatqa0001"
});

export function installFloatingOverlayPort({ bookId, chapterId, seed }) {
  const studio = window.studio;
  if (!studio || studio.platform !== "web" || window.floatingOverlayFixture ||
      !/^book_[A-Za-z0-9-]{6,}$/.test(bookId) || !/^ch_[A-Za-z0-9-]{6,}$/.test(chapterId) ||
      seed.prompt !== "Discuss this synthetic ferry opening." || seed.answer !== "The lantern suggests a hopeful opening." ||
      seed.turnId !== "turn_floatqa0001" || seed.threadId !== "thread_floatqa0001") throw new Error("fixture admission refused");
  const real = studio.agent;
  if (!real || typeof real.ambient !== "function" || typeof real.start !== "function" ||
      typeof real.stop !== "function" || typeof real.onEvent !== "function") throw new Error("fixture port missing");
  const clone = value => structuredClone(value);
  const ok = data => ({ ok: true, data: clone(data) });
  const calls = { start: 0, stop: 0, ambient: 0, refused: 0 };
  const deny = () => { calls.refused++; return { ok: false, error: { code: "invalid", message: "Synthetic floating fixture refused." } }; };
  const listeners = new Set();
  const requests = [], events = [];
  let phase = "idle", ambientSay = null, exactAmbient = false;
  const emit = event => {
    if (!listeners.size || listeners.size > 16) throw new Error("fixture listener missing");
    events.push(event.type);
    for (const listener of [...listeners]) listener(clone(event));
  };
  const port = Object.freeze({
    ...real,
    ambient: async (id, chapter) => {
      if (id !== bookId || (chapter !== chapterId && chapter !== null && chapter !== undefined)) return deny();
      calls.ambient++;
      const actual = await real.ambient(id, chapter);
      if (actual.ok && chapter === chapterId && actual.data?.book?.id === bookId &&
          actual.data?.chapter?.id === chapterId && actual.data.working === false &&
          typeof actual.data.say === "string" && actual.data.say.length <= 4096) {
        ambientSay = actual.data.say;
        exactAmbient = true;
      }
      return actual;
    },
    start: async request => {
      if (phase !== "idle" || calls.start !== 0 || !exactAmbient || !request || request.bookId !== bookId ||
          request.prompt !== seed.prompt || request.mode !== "edit" ||
          Object.keys(request).sort().join(",") !== "bookId,mode,prompt") return deny();
      calls.start++;
      requests.push({ bookId, mode: "edit", prompt: seed.prompt, turnId: seed.turnId });
      phase = "acknowledged";
      return ok({ turnId: seed.turnId, threadId: seed.threadId });
    },
    stop: async id => {
      if (phase !== "streaming" || id !== seed.turnId || calls.stop !== 0) return deny();
      calls.stop++;
      phase = "stop-requested";
      return ok(null);
    },
    onEvent: listener => {
      if (typeof listener !== "function" || listeners.size >= 16) throw new Error("fixture subscription refused");
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  });
  studio.agent = port;
  if (studio.agent !== port) throw new Error("fixture port binding refused");
  Object.defineProperty(window, "floatingOverlayFixture", { value: Object.freeze({
    advance(action) {
      if (action === "stream" && phase === "acknowledged") {
        phase = "streaming";
        emit({ type: "text", turnId: seed.turnId, delta: seed.answer });
      } else if (action === "terminal" && phase === "stop-requested") {
        emit({ type: "stopping", turnId: seed.turnId });
        emit({ type: "stopped", turnId: seed.turnId, changed: 0, undoAvailable: false });
        phase = "stopped";
      } else throw new Error("fixture transition refused");
    },
    snapshot() {
      return clone({ phase, calls, requests, events, ambientSay, exactAmbient, bookId, chapterId,
        listenerCount: listeners.size,
        originalRefusalsRetained: studio.platform === "web" && studio.agent === port &&
          port.threads === real.threads && port.undoLast === real.undoLast && port.approve === real.approve &&
          port.status === real.status && port.setSettings === real.setSettings && port.bridge === real.bridge });
    }
  }), configurable: false });
}
