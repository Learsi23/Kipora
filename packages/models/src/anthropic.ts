import { postJson } from "./http.ts";
import type { Message, ModelProvider, ModelRequest, ModelResponse, Pricing } from "./types.ts";

export interface AnthropicOptions {
  apiKey: string;
  baseURL?: string;
  /** Precios por modelo (USD por millón de tokens). Compruébalos en la web del proveedor. */
  pricing?: Record<string, Pricing> & { default?: Pricing };
}

/** Adaptador para la API Messages de Anthropic (modelos Claude). */
export function anthropic(opts: AnthropicOptions): ModelProvider {
  const base = (opts.baseURL ?? "https://api.anthropic.com").replace(/\/+$/, "");

  return {
    id: "anthropic",
    local: false,
    pricing: opts.pricing,

    async generate(req: ModelRequest): Promise<ModelResponse> {
      const body: Record<string, unknown> = {
        model: req.model,
        max_tokens: req.maxTokens ?? 1024,
        messages: toAnthropic(req.messages),
      };
      if (req.system) body.system = req.system;
      if (req.tools?.length) {
        body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
      }

      const data = await postJson(
        "anthropic",
        `${base}/v1/messages`,
        body,
        { "x-api-key": opts.apiKey, "anthropic-version": "2023-06-01" },
        req.signal,
      );

      const blocks: any[] = data.content ?? [];
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
      const toolCalls = blocks
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: b.id, name: b.name, args: b.input ?? {} }));
      return {
        text,
        toolCalls,
        usage: { inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 },
        stopReason:
          data.stop_reason === "tool_use" ? "tool_calls"
          : data.stop_reason === "max_tokens" ? "max_tokens"
          : data.stop_reason === "end_turn" ? "end" : "other",
      };
    },
  };
}

/**
 * Anthropic no tiene rol "tool": los resultados de tools van dentro de un mensaje
 * de usuario como bloques "tool_result". Varios resultados seguidos se juntan en un mensaje.
 */
function toAnthropic(messages: Message[]): unknown[] {
  const out: Array<{ role: string; content: unknown[] }> = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: [{ type: "text", text: m.content }] });
    } else if (m.role === "assistant") {
      const content: unknown[] = [];
      if (m.content) content.push({ type: "text", text: m.content });
      for (const tc of m.toolCalls ?? []) content.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.args ?? {} });
      out.push({ role: "assistant", content });
    } else {
      const block = { type: "tool_result", tool_use_id: m.toolCallId, content: m.content };
      const last = out.at(-1);
      const lastIsToolResults = last?.role === "user" && (last.content[0] as any)?.type === "tool_result";
      if (last && lastIsToolResults) last.content.push(block);
      else out.push({ role: "user", content: [block] });
    }
  }
  return out;
}
