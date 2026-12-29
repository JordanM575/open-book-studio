import { z } from "zod";

/**
 * A prompt is measured in characters and converted to a deliberate estimate. The provider's reported
 * usage stays authoritative; this breakdown only explains where the request's size comes from.
 */
export const contextSectionSchema = z
  .object({
    id: z.string().min(1).max(40),
    label: z.string().min(1).max(80),
    characters: z.number().int().nonnegative(),
    estimatedTokens: z.number().int().nonnegative()
  })
  .loose();

export const contextBreakdownSchema = z
  .object({
    estimated: z.literal(true),
    sections: z.array(contextSectionSchema).max(20),
    conversationTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative()
  })
  .loose();

export type ContextSection = z.infer<typeof contextSectionSchema>;
export type ContextBreakdown = z.infer<typeof contextBreakdownSchema>;

export interface ContextSectionInput {
  id: string;
  label: string;
  text: string;
}

const CHARS_PER_TOKEN = 4;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function contextBreakdown(
  sections: ContextSectionInput[],
  conversationText: string
): ContextBreakdown {
  const measured = sections
    .filter((section) => section.text.length > 0)
    .map((section) => ({
      id: section.id,
      label: section.label,
      characters: section.text.length,
      estimatedTokens: estimateTokens(section.text)
    }));
  const conversationTokens = estimateTokens(conversationText);
  return {
    estimated: true,
    sections: measured,
    conversationTokens,
    totalTokens: measured.reduce((total, section) => total + section.estimatedTokens, conversationTokens)
  };
}

/**
 * A measurement of the SDK prompt and tool-definition arrays, not of a provider's
 * wire payload or tokenizer. The same turn can produce different SDK requests
 * after a tool result or approval. This receipt is deliberately not admission.
 */
export interface SdkContextEnvelopeInput {
  readonly prompt: readonly { readonly role: string }[];
  readonly tools?: readonly unknown[] | undefined;
  readonly maxOutputTokens?: number | undefined;
}

export interface SdkContextEnvelopeBytes {
  /** JSON arrays, each including its own delimiters. Do not sum these as wire bytes. */
  systemMessages: number;
  historyMessages: number;
  toolMessages: number;
  toolDefinitions: number;
  /** JSON object containing the original prompt and tool array, including delimiters. */
  promptAndTools: number;
}

export interface SdkContextEnvelopeReceipt {
  measurement: "sdk-json-utf8";
  bytes: SdkContextEnvelopeBytes | null;
  contextWindowTokens: number | null;
  requestedOutputTokens: number | null;
  inputTokens: null;
  admission: "unqualified";
}

function positiveSafeInteger(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function serializedBytes(value: unknown): number {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("SDK context is not serializable.");
  return new TextEncoder().encode(json).byteLength;
}

/** Intended for bounded, host-owned SDK snapshots; never log or retain the payload. */
export function measureSdkContextEnvelope(
  input: SdkContextEnvelopeInput,
  contextWindowTokens: number | null
): SdkContextEnvelopeReceipt {
  let bytes: SdkContextEnvelopeBytes | null = null;
  try {
    const system = input.prompt.filter((message) => message.role === "system");
    const history = input.prompt.filter((message) => message.role === "user" || message.role === "assistant");
    const toolMessages = input.prompt.filter((message) => message.role === "tool");
    if (system.length + history.length + toolMessages.length === input.prompt.length) {
      const tools = input.tools ?? [];
      bytes = {
        systemMessages: serializedBytes(system),
        historyMessages: serializedBytes(history),
        toolMessages: serializedBytes(toolMessages),
        toolDefinitions: serializedBytes(tools),
        promptAndTools: serializedBytes({ prompt: input.prompt, tools })
      };
    }
  } catch {
    // Unknown serialization/role is not zero. Never propagate payload/error text.
  }
  return {
    measurement: "sdk-json-utf8",
    bytes,
    contextWindowTokens: positiveSafeInteger(contextWindowTokens),
    requestedOutputTokens: positiveSafeInteger(input.maxOutputTokens),
    inputTokens: null,
    admission: "unqualified"
  };
}
