import { describe, expect, test } from "bun:test";
import { NativeCredentialBindingProbe, type NativeBindingContext, type NativeBindingObservations } from "../../../packages/core/src/providers/native-credential-binding";

const base: NativeBindingContext = {
  sceneId: "scene_fixture",
  libraryRegistration: "lib_fixture",
  bookId: "book_fixture",
  threadId: "thread_fixture",
  chapterId: "ch_fixture",
  sourceHash: "a".repeat(64),
  sourceVersion: 2,
  mode: "discuss",
  connectionId: "conn_fixture",
  providerId: "openrouter",
  modelId: "synthetic/model:free",
  accountKey: "account_fixture",
  endpointDigest: "b".repeat(64),
  credentialGeneration: 1,
  policyDigest: "c".repeat(64),
  requestDigest: "d".repeat(64)
};

function status(context: NativeBindingContext = base) {
  return { status: "present", connectionId: context.connectionId, providerId: context.providerId,
    accountKey: context.accountKey, endpointDigest: context.endpointDigest, credentialGeneration: context.credentialGeneration };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function rig() {
  const facts = { current: { ...base } as unknown, credential: status() as unknown, now: 1_000, reads: 0, statusIds: [] as string[] };
  const host: NativeBindingObservations = {
    readCurrent: async () => { facts.reads += 1; return facts.current; },
    readCredentialStatus: async (id) => { facts.statusIds.push(id); return facts.credential; },
    nowMs: () => facts.now
  };
  return { facts, host, probe: new NativeCredentialBindingProbe(host) };
}

function selected(probe: NativeCredentialBindingProbe, context: NativeBindingContext = base): object {
  const result = probe.selectHostVisit(context);
  if (result.status !== "visit-open") throw new Error("fixture visit refused");
  return result.visit;
}

async function prepared(probe: NativeCredentialBindingProbe, visit: object) {
  const result = await probe.prepareConsent(visit);
  if (result.status !== "consent-required") throw new Error("fixture consent refused");
  return result;
}

function granted(probe: NativeCredentialBindingProbe, visit: object, consent: object): object {
  const result = probe.recordNativeDecision(visit, consent, "approve");
  if (result.status !== "probe-grant") throw new Error("fixture grant refused");
  return result.grant;
}

describe("unmounted native credential binding (synthetic, no secret or transport)", () => {
  test("exact host context is frozen and a free-looking route still ends closed", async () => {
    const { facts, probe } = rig();
    const input = { ...base };
    const visit = selected(probe, input);
    input.modelId = "mutated caller value";
    const consent = await prepared(probe, visit);
    expect(consent.review).toEqual(base);
    expect(Object.isFrozen(consent.review)).toBe(true);
    expect(Object.keys(consent.consent)).toEqual([]);
    expect(consent.expiresAtMs).toBe(121_000);
    expect(facts.reads).toBe(2);
    expect(facts.statusIds).toEqual([base.connectionId]);
    expect(probe.recordNativeDecision(visit, JSON.parse(JSON.stringify(consent.consent)), "approve"))
      .toEqual({ status: "closed", reason: "unknown-or-used-consent" });
    const grant = granted(probe, visit, consent.consent);
    expect(probe.recordNativeDecision(visit, consent.consent, "approve"))
      .toEqual({ status: "closed", reason: "unknown-or-used-consent" });
    expect(await probe.consumeProbeGrant(visit, grant)).toEqual({ status: "closed", reason: "provider-admission-unqualified" });
    expect(await probe.consumeProbeGrant(visit, grant)).toEqual({ status: "closed", reason: "unknown-or-used-grant" });
    expect(facts.reads).toBe(4);
    expect(facts.statusIds).toEqual([base.connectionId, base.connectionId]);
  });

  test("refuses renderer-shaped facts, arbitrary cost claims and a copied visit before any lookup", async () => {
    const { facts, probe } = rig();
    expect(probe.selectHostVisit({ ...base, hardCapMicroUsd: 0 })).toEqual({ status: "closed", reason: "invalid-host-facts" });
    expect(probe.selectHostVisit({ ...base, endpoint: "https://example.test/other" })).toEqual({ status: "closed", reason: "invalid-host-facts" });
    expect(probe.selectHostVisit({ ...base, modelId: "invalid\nmodel" })).toEqual({ status: "closed", reason: "invalid-host-facts" });
    const visit = selected(probe);
    expect(await probe.prepareConsent(JSON.parse(JSON.stringify(visit)))).toEqual({ status: "closed", reason: "stale-visit" });
    expect(facts.reads).toBe(0);
    expect(facts.statusIds).toEqual([]);
  });

  test("each owner, saved-source, mode, request and destination mismatch refuses before credential status", async () => {
    const patches: Partial<NativeBindingContext>[] = [
      { sceneId: "scene_other" }, { libraryRegistration: "lib_other" }, { bookId: "book_other" },
      { threadId: "thread_other" }, { chapterId: "ch_other" }, { sourceHash: "e".repeat(64) },
      { sourceVersion: 3 }, { mode: "edit" }, { connectionId: "conn_other1" },
      { providerId: "openai" }, { modelId: "synthetic/other" }, { accountKey: "account_other" },
      { endpointDigest: "f".repeat(64) }, { credentialGeneration: 2 }, { policyDigest: "0".repeat(64) },
      { requestDigest: "1".repeat(64) }
    ];
    for (const patch of patches) {
      const { facts, probe } = rig();
      const visit = selected(probe);
      facts.current = { ...base, ...patch };
      expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "selection-or-route-changed" });
      expect(facts.reads).toBe(1);
      expect(facts.statusIds).toEqual([]);
    }
  });

  test("unavailable, changed and malformed credential status never become a grant or echo foreign fields", async () => {
    const { facts, probe } = rig();
    const visit = selected(probe);
    facts.credential = { status: "unavailable" };
    expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "credential-unavailable" });
    for (const changed of [
      { connectionId: "conn_other1" }, { providerId: "openai" }, { accountKey: "account_other" },
      { endpointDigest: "e".repeat(64) }, { credentialGeneration: 2 }
    ]) {
      facts.credential = { ...status(), ...changed };
      expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "credential-changed" });
    }
    let foreignRead = false;
    facts.credential = Object.defineProperty(status(), "secret", {
      enumerable: true, get: () => { foreignRead = true; throw new Error("foreign value"); }
    });
    expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "invalid-host-facts" });
    expect(foreignRead).toBe(false);
  });

  test("a source edit during the metadata-only status read fails the closing observation", async () => {
    const { facts, host, probe } = rig();
    const visit = selected(probe);
    host.readCredentialStatus = async (id) => {
      facts.statusIds.push(id);
      facts.current = { ...base, sourceHash: "e".repeat(64), sourceVersion: 3 };
      return status();
    };
    expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "selection-or-route-changed" });
    expect(facts.reads).toBe(2);
  });

  test("a selected A-B-A owner visit during an awaited status invalidates old work even with same final facts", async () => {
    const { facts, host, probe } = rig();
    const firstVisit = selected(probe);
    const entered = deferred<void>();
    const waiting = deferred<unknown>();
    host.readCredentialStatus = async () => { entered.resolve(); return waiting.promise; };
    const pending = probe.prepareConsent(firstVisit);
    await entered.promise;
    const different = { ...base, bookId: "book_other" };
    facts.current = different;
    selected(probe, different);
    facts.current = { ...base };
    const newest = selected(probe);
    waiting.resolve(status());
    expect(await pending).toEqual({ status: "closed", reason: "stale-visit" });
    expect(await probe.prepareConsent(firstVisit)).toEqual({ status: "closed", reason: "stale-visit" });
    host.readCredentialStatus = async () => status();
    expect((await prepared(probe, newest)).review).toEqual(base);
  });

  test("new consent supersedes an older in-flight review without invalidating the newer one", async () => {
    const { host, probe } = rig();
    const visit = selected(probe);
    const entered = deferred<void>();
    const waiting = deferred<unknown>();
    let statusReads = 0;
    host.readCredentialStatus = async () => {
      if (++statusReads === 1) { entered.resolve(); return waiting.promise; }
      return status();
    };
    const first = probe.prepareConsent(visit);
    await entered.promise;
    const second = await prepared(probe, visit);
    waiting.resolve(status());
    expect(await first).toEqual({ status: "closed", reason: "superseded" });
    expect(probe.recordNativeDecision(visit, second.consent, "deny"))
      .toEqual({ status: "closed", reason: "consent-denied" });
    expect(probe.recordNativeDecision(visit, second.consent, "approve"))
      .toEqual({ status: "closed", reason: "unknown-or-used-consent" });
  });

  test("a grant is consumed synchronously; replay and revocation while awaiting status both refuse", async () => {
    const { host, probe } = rig();
    const visit = selected(probe);
    const consent = await prepared(probe, visit);
    const grant = granted(probe, visit, consent.consent);
    const entered = deferred<void>();
    const waiting = deferred<unknown>();
    host.readCredentialStatus = async () => { entered.resolve(); return waiting.promise; };
    const consuming = probe.consumeProbeGrant(visit, grant);
    await entered.promise;
    expect(await probe.consumeProbeGrant(visit, grant)).toEqual({ status: "closed", reason: "unknown-or-used-grant" });
    probe.revokeHostVisit();
    waiting.resolve(status());
    expect(await consuming).toEqual({ status: "closed", reason: "stale-visit" });
    expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "stale-visit" });
  });

  test("expiry and clock regression fail closed, including expiry during an awaited status", async () => {
    const { facts, host, probe } = rig();
    const visit = selected(probe);
    const consent = await prepared(probe, visit);
    facts.now = consent.expiresAtMs;
    expect(probe.recordNativeDecision(visit, consent.consent, "approve")).toEqual({ status: "closed", reason: "expired" });
    const fresh = await prepared(probe, visit);
    const grant = granted(probe, visit, fresh.consent);
    const entered = deferred<void>();
    const waiting = deferred<unknown>();
    host.readCredentialStatus = async () => { entered.resolve(); return waiting.promise; };
    const consuming = probe.consumeProbeGrant(visit, grant);
    await entered.promise;
    facts.now = fresh.expiresAtMs;
    waiting.resolve(status());
    expect(await consuming).toEqual({ status: "closed", reason: "expired" });
    facts.now -= 1;
    expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "invalid-host-facts" });
    expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "stale-visit" });
  });

  test("approval never authorizes a changed route, even before starting the metadata-only lookup", async () => {
    const { facts, probe } = rig();
    const visit = selected(probe);
    const consent = await prepared(probe, visit);
    const grant = granted(probe, visit, consent.consent);
    facts.current = { ...base, modelId: "synthetic/paid-model" };
    expect(await probe.consumeProbeGrant(visit, grant)).toEqual({ status: "closed", reason: "selection-or-route-changed" });
    expect(facts.statusIds).toEqual([base.connectionId]);
    expect(await probe.consumeProbeGrant(visit, grant)).toEqual({ status: "closed", reason: "unknown-or-used-grant" });
  });

  test("host observation failures return only bounded reasons, never error text or a key", async () => {
    const { host, probe } = rig();
    const visit = selected(probe);
    host.readCredentialStatus = async () => { throw new Error("opaque synthetic status failure"); };
    expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "credential-unavailable" });
    host.readCurrent = async () => { throw new Error("opaque synthetic owner failure"); };
    expect(await probe.prepareConsent(visit)).toEqual({ status: "closed", reason: "invalid-host-facts" });
  });
});
