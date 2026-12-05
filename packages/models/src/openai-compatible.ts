import { postJson, safeParseJson } from "./http.ts";
import type { Message, ModelProvider, ModelRequest, ModelResponse, Pricing } from "./types.ts";

export interface OpenAICompatibleOptions {
  /** Prefijo para el router: "openai", "local", "lmstudio"... */
  id: string;
  /** Ejemplos: https://api.openai.com/v1 · http://localhost:11434/v1 (Ollama) · http://localhost:1234/v1 (LM Studio) */
  baseURL: string;
  apiKey?: string;
  /** Si no se indica, se considera local cuando la URL apunta a localhost / 127.0.0.1. */
  local?: boolean;
  pricing?: Record<string, Pricing> & { default?: Pricing };
}

/**
 * Un solo adaptador para todo lo que hable la API "chat/completions" de OpenAI:
 * OpenAI, Ollama, LM Studio, llama.cpp server, vLLM, OpenRouter, Groq...
 */
export function openaiCompatible(opts: OpenAICompatibleOptions): ModelProvider {
  const base = opts.baseURL.replace(/\/+$/, "");
  const local = opts.local ?? /\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/)/.test(base);

  return {
    id: opts.id,
    local,
    pricing: opts.pricing ?? (local ? { default: { input: 0, output: 0 } } : undefined),

    async generate(req: ModelRequest): Promise<ModelResponse> {
      const messages: unknown[] = [];
      if (req.system) messages.push({ role: "system", content: req.system });
      for (const m of req.messages) messages.push(toOpenAI(m));

      const body: Record<string, unknown> = { model: req.model, messages };
      if (req.maxTokens) body.max_tokens = req.maxTokens;
      if (req.tools?.length) {
        body.tools = req.tools.map((t) => ({
          type: "function",
          function: { name: t.name, description: t.description, parameters: t.parameters },
        }));
      }

      const headers: Record<string, string> = {};
      if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
      const data = await postJson(opts.id, `${base}/chat/completions`, body, headers, req.signal);

      const choice = data.choices?.[0] ?? {};
      const msg = choice.message ?? {};
      const toolCalls = (msg.tool_calls ?? []).map((tc: any, i: number) => ({
        id: tc.id ?? `call_${i}`,
        name: tc.function?.name ?? "",
        args: typeof tc.function?.arguments === "string" ? safeParseJson(tc.function.arguments) : tc.function?.arguments ?? {},
      }));
      return {
        text: msg.content ?? "",
        toolCalls,
        usage: { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 },
        stopReason: toolCalls.length ? "tool_calls" : choice.finish_reason === "length" ? "max_tokens" : "end",
      };
    },
  };
}

function toOpenAI(m: Message): unknown {
  if (m.role === "user") return { role: "user", content: m.content };
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  return {
    role: "assistant",
    content: m.content || null,
    ...(m.toolCalls?.length
      ? {
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
          })),
        }
      : {}),
  };
}
