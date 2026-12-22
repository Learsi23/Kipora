/**
 * Common message and response format.
 * Each provider (Anthropic, OpenAI, Ollama...) speaks "its own language";
 * adapters translate between that language and this common format.
 */

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

/**
 * The assistant turn exactly as the provider returned it. Some providers (Anthropic with
 * thinking) require it to be sent back unchanged; adapters use it only for the same provider+model.
 */
export interface RawTurn {
  provider: string;
  model: string;
  content: unknown;
}

export type Message =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; raw?: RawTurn }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments (generated from the tool's Zod schema). */
  parameters: Record<string, unknown>;
}

export interface ModelRequest {
  /** Model name WITHOUT the provider prefix: "claude-haiku-5-5", "qwen2.5:14b"... */
  model: string;
  system?: string;
  messages: Message[];
  tools?: ToolSpec[];
  maxTokens?: number;
  /**
   * 0 = the most predictable answer (good for facts and checks), higher = more varied. Used by OpenAI-compatible
   * servers (Ollama, LM Studio, OpenAI, Gemini...); ignored where the model does not accept it.
   */
  temperature?: number;
  signal?: AbortSignal;
  /**
   * Streaming: called with each piece of the answer's text as the model writes it. Providers that can stream use it;
   * the others ignore it (generate() still returns the whole response at the end, as always).
   */
  onText?: (delta: string) => void;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
  /** "refusal": the model declined for safety reasons; Kipora treats it as an invalid output. */
  stopReason: "end" | "tool_calls" | "max_tokens" | "refusal" | "other";
  raw?: RawTurn;
}

/** Price in USD per MILLION tokens. */
export interface Pricing {
  input: number;
  output: number;
}

export interface ModelProvider {
  /** Prefix used in the router: "anthropic", "openai", "local"... */
  id: string;
  /** true if the model runs on your machine or network (data never leaves). */
  local: boolean;
  generate(req: ModelRequest): Promise<ModelResponse>;
  /** Per-model price. If a model is missing, `default` is used (or 0). */
  pricing?: Record<string, Pricing> & { default?: Pricing };
}

/** Provider error: down, timeout, rate limit, 5xx... */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly status?: number,
    readonly retryable = true,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
