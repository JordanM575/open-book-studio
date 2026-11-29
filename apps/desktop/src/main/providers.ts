import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { Catalogue } from "@ai-book-studio/core/providers/models";
import { parseOpenRouterModels } from "@ai-book-studio/core/providers/catalogue";
import { authEndpointFor, endpointFor, parseProviderModels } from "@ai-book-studio/core/providers/keys";
import { applyModelPreset } from "@ai-book-studio/core/providers/compatibility";
import { providerById } from "@ai-book-studio/core/providers/registry";
import type { CredentialVault } from "@ai-book-studio/core/providers/credentials";
import {
  isManualModelId,
  manualModel,
  readManualModelIds,
  withManualModelId,
  withManualModels
} from "@ai-book-studio/core/providers/manual";
import { redact } from "@ai-book-studio/core/providers/redact";
import {
  ProviderError,
  type ConnectionSummary,
  type CredentialStatus,
  type ModelInfo,
  type ProviderId,
  type StoredCredential
} from "@ai-book-studio/core/providers/types";
import { normalizeProviderError, parseRetryAfter } from "@ai-book-studio/core/providers/errors";
import {
  OPENROUTER_KEY_EXCHANGE_URL,
  OPENROUTER_MODELS_URL,
  PKCE_TIMEOUT_MS,
  authorizeUrl,
  challengeFor,
  createPkce,
  parseKeyResponse,
  readCallback
} from "@ai-book-studio/core/providers/openrouter";
import { newConnectionId } from "./credential-file";
import { checkModel } from "./agent/transport";

interface ActiveSignIn {
  cancel: () => void;
}

const FETCH_TIMEOUT_MS = 30_000;

/**
 * Owns provider connections in the desktop app. It is the only place that reads a secret from the
 * vault, and the only place that talks to a provider's auth and catalogue endpoints.
 */
export class ProviderService {
  private active: ActiveSignIn | null = null;
  private readonly catalogues = new Map<string, Catalogue>();

  constructor(
    private readonly vault: CredentialVault,
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly makeCallbackServer: () => Server = createServer,
    private readonly now: () => number = Date.now
  ) {}

  async list(): Promise<ConnectionSummary[]> {
    return this.vault.list();
  }

  /** Whether this computer can store a secret at all. The UI explains the refusal before a flow. */
  async available(): Promise<boolean> {
    return this.vault.isAvailable();
  }

  /** A non-secret health check for Settings; it never returns a key or a host path. */
  async status(): Promise<CredentialStatus> {
    const state = this.vault.status
      ? await this.vault.status()
      : { available: await this.vault.isAvailable(), backend: "Protected storage", detail: "" };
    return { ...state, connections: (await this.vault.list()).length };
  }

  /**
   * Explicit keychain round-trip for the Check control. Unlike `status()`, this may wait for the
   * author's confirmation, so views must not call it on open.
   */
  async check(): Promise<CredentialStatus> {
    const state = this.vault.check
      ? await this.vault.check()
      : { available: await this.vault.isAvailable(), backend: "Protected storage", detail: "" };
    return { ...state, connections: (await this.vault.list()).length };
  }

  /** The secret itself. Only the main process may call this, for a provider request. */
  async credential(connectionId: string): Promise<StoredCredential> {
    return this.requireCredential(connectionId);
  }

  async remove(connectionId: string): Promise<void> {
    await this.vault.remove(connectionId);
    this.catalogues.delete(connectionId);
  }

  async startOpenRouter(): Promise<ConnectionSummary> {
    if (this.active) {
      throw new ProviderError("invalid-request", "A sign-in is already waiting in your browser. Finish it or cancel it first.");
    }
    let server: Server | null = null;
    let listening = false;
    let stopped: Error | null = null;
    const abort = new AbortController();
    let rejectStop!: (error: Error) => void;
    const stop = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
    void stop.catch(() => {});
    const closeServer = (): void => {
      if (server && listening) {
        listening = false;
        server.close();
      }
    };
    const terminate = (error: Error): void => {
      if (stopped) return;
      stopped = error;
      rejectStop(error);
      abort.abort();
      closeServer();
    };
    const session: ActiveSignIn = { cancel: () => terminate(new ProviderError("auth", "Sign-in cancelled.")) };
    this.active = session;
    const timer = setTimeout(() => {
      terminate(new ProviderError("auth", "Sign-in timed out. Start again when you are ready."));
    }, PKCE_TIMEOUT_MS);
    timer.unref?.();
    const wait = <T>(promise: Promise<T>): Promise<T> => Promise.race([promise, stop]);
    const ensureRunning = (): void => { if (stopped) throw stopped; };

    try {
      const pkce = await wait(createPkce(this.now()));
      const ensureCurrent = (): void => {
        if (this.now() - pkce.createdAt > PKCE_TIMEOUT_MS) {
          terminate(new ProviderError("auth", "The sign-in request expired. Start again."));
        }
        ensureRunning();
      };
      ensureCurrent();
      const challenge = await wait(challengeFor(pkce.verifier));
      ensureCurrent();
      server = this.makeCallbackServer();
      const callbackServer = server;
      const ready = once(callbackServer, "listening").then(() => {
        listening = true;
        if (stopped) closeServer();
      });
      callbackServer.listen(0, "127.0.0.1");
      await wait(ready);
      ensureCurrent();
      const address = callbackServer.address();
      if (!address || typeof address === "string") {
        throw new ProviderError("unknown", "Could not open a local port for sign-in.");
      }
      const callbackUrl = `http://127.0.0.1:${address.port}/callback`;
      const authUrl = authorizeUrl({ callbackUrl, challenge, state: pkce.state });

      const outcome = new Promise<string>((resolve, reject) => {
        let settled = false;
        const finish = (error: Error | null, code?: string): void => {
          if (settled) return;
          settled = true;
          closeServer();
          if (error) reject(error);
          else resolve(code ?? "");
        };
        callbackServer.on("request", (request, response) => {
          if (settled || stopped) {
            response.writeHead(410, { "content-type": "text/plain; charset=utf-8" });
            response.end("This sign-in link has already been used or cancelled.");
            return;
          }
          const url = new URL(request.url ?? "/", callbackUrl);
          if (url.pathname !== "/callback") {
            response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
            response.end("Not found");
            return;
          }
          try {
            const { code } = readCallback(url.toString(), pkce.state, this.now(), pkce.createdAt);
            response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
            response.end(
              "<!doctype html><meta charset=\"utf-8\"><title>Open Book Studio</title><body style=\"font:15px -apple-system,system-ui,sans-serif;padding:3rem;max-width:32rem;margin:auto\"><h1 style=\"font-size:1.25rem\">You are signed in</h1><p>You can close this tab and return to Open Book Studio.</p></body>"
            );
            finish(null, code);
          } catch (error) {
            response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
            response.end("This sign-in link is not valid. Return to Open Book Studio and try again.");
            finish(error instanceof Error ? error : new Error(String(error)));
          }
        });
        callbackServer.on("error", (error) => finish(error));
      });
      void outcome.catch(() => {});

      await wait(this.openExternal(authUrl));
      ensureCurrent();
      const code = await wait(outcome);
      ensureCurrent();
      const key = await wait(this.exchangeCode(code, pkce.verifier, abort.signal));
      ensureCurrent();
      const id = newConnectionId();
      const createdAt = new Date().toISOString();
      const existing = (await wait(this.vault.list())).filter((connection) => connection.provider === "openrouter");
      ensureCurrent();
      const credential = {
        id,
        provider: "openrouter" as const,
        label: existing.length === 0 ? "OpenRouter" : `OpenRouter (${existing.length + 1})`,
        kind: "openrouter-oauth" as const,
        createdAt,
        secret: key
      };
      // A cancellation racing the vault write waits for it to finish and removes this new record.
      try {
        await this.vault.set(credential);
      } catch (error) {
        await this.vault.remove(id);
        throw error;
      }
      if (this.now() - pkce.createdAt > PKCE_TIMEOUT_MS) {
        terminate(new ProviderError("auth", "The sign-in request expired. Start again."));
      }
      if (stopped) {
        await this.vault.remove(id);
        throw stopped;
      }
      const { secret: _secret, ...summary } = credential;
      return summary;
    } finally {
      clearTimeout(timer);
      closeServer();
      if (this.active === session) this.active = null;
    }
  }

  cancelOpenRouter(): void {
    this.active?.cancel();
  }

  /**
   * Validate a key before it is saved. A rejected or unreachable provider writes nothing; the caller
   * gets the normalized reason and can try again.
   */
  async addKey(input: {
    provider: ProviderId;
    secret: string;
    label?: string | undefined;
    baseUrl?: string | undefined;
  }): Promise<ConnectionSummary> {
    const secret = input.secret.trim();
    if (secret.length < 8) {
      throw new ProviderError("invalid-request", "That key looks too short. Paste the whole key.", { provider: input.provider });
    }
    const endpoint = authEndpointFor(input.provider, secret, input.baseUrl);
    await this.request(endpoint.url, endpoint.headers, input.provider);

    const existing = (await this.vault.list()).filter((connection) => connection.provider === input.provider);
    const providerName = providerById(input.provider).name;
    const label = input.label?.trim() || (existing.length === 0 ? providerName : `${providerName} (${existing.length + 1})`);
    const createdAt = new Date().toISOString();
    const id = newConnectionId();
    await this.vault.set({
      id,
      provider: input.provider,
      label,
      kind: "api-key",
      createdAt,
      secret,
      ...(input.baseUrl ? { metadata: { baseUrl: input.baseUrl } } : {})
    });
    return { id, provider: input.provider, label, kind: "api-key", createdAt };
  }

  async models(connectionId: string): Promise<Catalogue> {
    const cached = this.catalogues.get(connectionId);
    if (cached) return cached;
    const credential = await this.requireCredential(connectionId);
    const manual = readManualModelIds(credential.metadata).map((id) => manualModel(credential.provider, id));
    let listed: ModelInfo[];
    try {
      listed = await this.listModels(credential);
    } catch (error) {
      // FR-007: a connection whose list cannot be read still offers the models the author checked by
      // hand. Nothing is cached, so the next read asks the provider for its list again.
      if (manual.length === 0) throw error;
      return { models: manual, fetchedAt: null, listError: redact(error instanceof Error ? error.message : String(error)) };
    }
    const catalogue: Catalogue = { models: withManualModels(listed, manual), fetchedAt: new Date().toISOString() };
    this.catalogues.set(connectionId, catalogue);
    await this.vault.touch(connectionId);
    return catalogue;
  }

  /**
   * Keep a model id this connection does not list (FR-007). The model must answer one short request on
   * the connection's own endpoint first; an id that does not answer is never saved.
   */
  async addModel(connectionId: string, modelId: string): Promise<ModelInfo> {
    const id = modelId.trim();
    if (!isManualModelId(id)) {
      throw new ProviderError(
        "invalid-request",
        "That does not look like a model id. Copy it exactly as your provider writes it, with no spaces."
      );
    }
    const credential = await this.requireCredential(connectionId);
    await checkModel(credential, id, this.fetchImpl);
    // Read the record again rather than writing the copy from before the check: the author may have
    // removed the connection while the model answered, and a stale copy must never bring a key back.
    const current = await this.requireCredential(connectionId);
    if (!readManualModelIds(current.metadata).includes(id)) {
      await this.vault.set({ ...current, metadata: withManualModelId(current.metadata, id) });
    }
    const model = manualModel(current.provider, id);
    const cached = this.catalogues.get(connectionId);
    if (cached) this.catalogues.set(connectionId, { ...cached, models: withManualModels(cached.models, [model]) });
    return model;
  }

  async test(connectionId: string): Promise<{ message: string }> {
    const credential = await this.requireCredential(connectionId);
    const endpoint = authEndpointFor(credential.provider, credential.secret, credential.metadata?.baseUrl);
    const response = await this.request(endpoint.url, endpoint.headers, credential.provider);
    await this.vault.touch(connectionId);
    if (credential.provider !== "openrouter") {
      return { message: `${providerById(credential.provider).name} accepted this connection.` };
    }
    const payload = (await response.json()) as { data?: { label?: unknown; limit_remaining?: unknown } };
    const remaining = payload.data?.limit_remaining;
    const suffix = typeof remaining === "number" ? ` $${remaining.toFixed(2)} of credit remains.` : "";
    return { message: `OpenRouter accepted this connection.${suffix}` };
  }

  private async listModels(credential: StoredCredential): Promise<ModelInfo[]> {
    const endpoint =
      credential.provider === "openrouter"
        ? {
            url: OPENROUTER_MODELS_URL,
            headers: {
              authorization: `Bearer ${credential.secret}`,
              "http-referer": "https://ai-book-studio.local",
              "x-title": "Open Book Studio"
            }
          }
        : endpointFor(credential.provider, credential.secret, credential.metadata?.baseUrl);
    const response = await this.request(endpoint.url, endpoint.headers, credential.provider);
    const payload = await response.json();
    const models =
      credential.provider === "openrouter"
        ? parseOpenRouterModels(payload)
        : parseProviderModels(credential.provider, payload);
    return models.map((model) => applyModelPreset(credential.provider, model));
  }

  private async exchangeCode(code: string, verifier: string, signal: AbortSignal): Promise<string> {
    let response: Response;
    try {
      response = await this.fetchImpl(OPENROUTER_KEY_EXCHANGE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)])
      });
    } catch (error) {
      throw new ProviderError("offline", "Could not reach OpenRouter to finish sign-in. Check your connection and try again.", {
        provider: "openrouter",
        cause: error
      });
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw normalizeProviderError({ provider: "openrouter", status: response.status, body });
    }
    return parseKeyResponse(await response.json().catch(() => null));
  }

  private async request(url: string, headers: Record<string, string>, provider: ProviderId): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
    } catch (error) {
      throw new ProviderError("offline", "Could not reach the provider. Check your connection and try again.", {
        provider,
        cause: error
      });
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw normalizeProviderError({
        provider,
        status: response.status,
        body,
        retryAfterSeconds: parseRetryAfter(response.headers.get("retry-after"))
      });
    }
    return response;
  }

  private async requireCredential(connectionId: string) {
    const credential = await this.vault.get(connectionId);
    if (!credential) {
      throw new ProviderError("auth", "That connection no longer exists. Connect again.", { provider: "openrouter" });
    }
    return credential;
  }
}
