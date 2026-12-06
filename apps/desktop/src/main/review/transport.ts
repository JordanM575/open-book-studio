import { generateText, type FinishReason, type LanguageModel } from "ai";
import { serializeProviderRequest, type ReviewEnvelope } from "@ai-book-studio/core/review/envelope";
import { ProviderError, type StoredCredential } from "@ai-book-studio/core/providers/types";
import { modelFor } from "../agent/transport";

/** The one provider call a reader Start makes. It has no tools, retry, repair or fallback path. */
export interface ReviewTransport {
  run(input: { envelope: ReviewEnvelope; credential: StoredCredential; signal: AbortSignal; guard: () => boolean }): Promise<{ output: string }>;
}

/** Thrown only when the service-built generation guard refuses admission to the host fetch. */
export class ReviewGenerationRefusedError extends Error {
  constructor() {
    super("The reader review generation was refused before dispatch.");
    this.name = "ReviewGenerationRefusedError";
  }
}

export type ReviewGenerateOptions = Parameters<typeof generateText>[0];
export type ReviewGenerate = (options: ReviewGenerateOptions) => Promise<{ readonly text: string; readonly finishReason: FinishReason }>;
export type ReviewModelFactory = (credential: StoredCredential, modelId: string, fetchImpl?: typeof fetch) => LanguageModel;

type Wire = { contractVersion?: unknown; messages?: unknown; tools?: unknown };

/**
 * Sends exactly the validated provider-neutral request once. `envelope.destination.model` is the
 * only model constructor input; the caller has already performed every consent and capability check.
 *
 * A reader-review wire carries two messages, the findings schema in the system message and exactly
 * no tools. The empty array is represented as `{}` at the one SDK call. There is no output schema,
 * tool loop, retry, repair, fallback or second completion.
 *
 * The generation fetch is guarded: the wrapper checks `guard()` synchronously and, when it passes,
 * calls the underlying fetch immediately with no intervening await. The underlying fetch is a
 * constructor parameter; when none is injected it is late-bound to the host fetch at call time.
 * This file contains the single forwarding edge to that underlying fetch.
 */
export class AiSdkReviewTransport implements ReviewTransport {
  constructor(
    private readonly generate: ReviewGenerate = generateText as ReviewGenerate,
    private readonly modelFactory: ReviewModelFactory = modelFor,
    private readonly underlyingFetch?: typeof fetch
  ) {}

  async run(input: { envelope: ReviewEnvelope; credential: StoredCredential; signal: AbortSignal; guard: () => boolean }): Promise<{ output: string }> {
    const wire = JSON.parse(serializeProviderRequest(input.envelope)) as Wire;
    if (wire.contractVersion !== 1 || !Array.isArray(wire.messages) || wire.messages.length !== 2 ||
        !Array.isArray(wire.tools) || wire.tools.length !== 0) {
      throw new ProviderError("invalid-request", "The review request did not match the disclosed messages and empty tools. No provider request was sent.");
    }
    const messages = wire.messages;
    const [system, user] = messages as Array<{ role?: unknown; content?: unknown } | null>;
    if (system?.role !== "system" || typeof system.content !== "string" ||
        user?.role !== "user" || typeof user.content !== "string") {
      throw new ProviderError("invalid-request", "The review request contained an invalid message. No provider request was sent.");
    }
    let refused = false;
    const guardedFetch: typeof fetch = Object.assign(
      async (fetchInput: string | URL | Request, init?: RequestInit) => {
        if (!input.guard()) {
          refused = true;
          throw new Error("The reader review generation was refused before dispatch.");
        }
        const underlying = this.underlyingFetch ?? globalThis.fetch;
        return underlying(fetchInput, init);
      },
      { preconnect: () => {} }
    );
    const model = this.modelFactory(input.credential, input.envelope.destination.model, guardedFetch);
    let result: { readonly text: string; readonly finishReason: FinishReason };
    try {
      result = await this.generate({
        model,
        instructions: system.content,
        messages: [{ role: "user", content: user.content }],
        tools: {},
        maxRetries: 0,
        abortSignal: input.signal
      });
    } catch (error) {
      if (refused) throw new ReviewGenerationRefusedError();
      throw error;
    }
    if (refused) throw new ReviewGenerationRefusedError();
    switch (result.finishReason) {
      case "content-filter":
        throw new ProviderError("refusal", "The provider refused this request.");
      case "length":
        throw new ProviderError("context", "The provider stopped at its context or output limit.");
      case "tool-calls":
        // No tools were offered, so no tool result can be used. The exact parser reports malformed.
        return { output: "" };
      case "error":
      case "interrupted":
        throw new ProviderError("unknown", "The provider did not finish the request.");
      case "stop":
      case "other":
        return { output: result.text };
      default:
        throw new ProviderError("unknown", "The provider returned an unknown finish reason.");
    }
  }
}
