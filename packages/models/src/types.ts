/**
 * Formato común de mensajes y respuestas.
 * Cada proveedor (Anthropic, OpenAI, Ollama...) habla "su idioma";
 * los adaptadores traducen entre ese idioma y este formato común.
 */

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export type Message =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export interface ToolSpec {
  name: string;
  description: string;
  /** Esquema JSON de los argumentos (se genera a partir del esquema Zod de la tool). */
  parameters: Record<string, unknown>;
}

export interface ModelRequest {
  /** Nombre del modelo SIN el prefijo del proveedor: "claude-haiku-5-5", "qwen2.5:14b"... */
  model: string;
  system?: string;
  messages: Message[];
  tools?: ToolSpec[];
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
  stopReason: "end" | "tool_calls" | "max_tokens" | "other";
}

/** Precio en USD por cada MILLÓN de tokens. */
export interface Pricing {
  input: number;
  output: number;
}

export interface ModelProvider {
  /** Prefijo que se usa en el router: "anthropic", "openai", "local"... */
  id: string;
  /** true si el modelo corre en tu máquina o tu red (los datos no salen). */
  local: boolean;
  generate(req: ModelRequest): Promise<ModelResponse>;
  /** Precio por modelo. Si un modelo no aparece, se usa `default` (o 0). */
  pricing?: Record<string, Pricing> & { default?: Pricing };
}

/** Error del proveedor: caído, timeout, límite de peticiones, error 5xx... */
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
