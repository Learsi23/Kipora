import { postJson, postStream, safeParseJson } from "./http.ts";
import { ProviderError, type Message, type ModelProvider, type ModelRequest, type ModelResponse, type Pricing } from "./types.ts";

/**
 * List prices in USD per million tokens (Anthropic first-party API, checked 2026-11).
 * Prices change: verify them at https://www.anthropic.com/pricing before relying on budgets.
 * Claude Haiku 5.5 costs more above 100K input tokens ($0.50 / $2.50); Kipora uses the base price.
 */
export const ANTHROPIC_PRICING: Record<string, Pricing> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

export interface AnthropicOptions {
  apiKey: string;
  baseURL?: string;
  /** Per-model prices (USD per million tokens). Defaults to ANTHROPIC_PRICING. */
  pricing?: Record<string, Pricing> & { default?: Pricing };
}

/** Adapter for Anthropic's Messages API (Claude models), over plain fetch. */
export function anthropic(opts: AnthropicOptions): ModelProvider {
  const base = (opts.baseURL ?? "https://api.anthropic.com").replace(/\/+$/, "");

  return {
    id: "anthropic",
    local: false,
    pricing: opts.pricing ?? ANTHROPIC_PRICING,

    async generate(req: ModelRequest): Promise<ModelResponse> {
      const body: Record<string, unknown> = {
        model: req.model,
        // Current Claude models think before answering, and thinking counts against max_tokens.
        max_tokens: req.maxTokens ?? 4096,
        messages: toAnthropic(req.messages, req.model),
      };
      if (req.system) body.system = req.system;
      if (req.tools?.length) {
        body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
      }

      const headers = { "x-api-key": opts.apiKey, "anthropic-version": "2023-06-01" };
      const data = req.onText
        ? await streamMessage(`${base}/v1/messages`, body, headers, req)
        : await postJson("anthropic", `${base}/v1/messages`, body, headers, req.signal);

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
          : data.stop_reason === "end_turn" ? "end"
          : data.stop_reason === "refusal" ? "refusal"
          : "other",
        // Keep the native blocks (thinking included): they must go back unchanged on the next call.
        raw: { provider: "anthropic", model: req.model, content: blocks },
      };
    },
  };
}

/**
 * The same request with "stream": true, put back together into the shape of a normal answer. Every block is
 * rebuilt exactly (thinking and its signature included), because it must be sent back unchanged on the next call.
 */
async function streamMessage(url: string, body: Record<string, unknown>, headers: Record<string, string>, req: ModelRequest): Promise<any> {
  const blocks: any[] = [];
  const json: string[] = [];
  const usage = { input_tokens: 0, output_tokens: 0 };
  let stopReason: string | undefined;
  await postStream("anthropic", url, { ...body, stream: true }, headers, req.signal, (_event, data) => {
    let e: any;
    try {
      e = JSON.parse(data);
    } catch {
      return;
    }
    switch (e.type) {
      case "message_start":
        usage.input_tokens = e.message?.usage?.input_tokens ?? 0;
        usage.output_tokens = e.message?.usage?.output_tokens ?? 0;
        break;
      case "content_block_start":
        blocks[e.index] = { ...e.content_block };
        json[e.index] = "";
        break;
      case "content_block_delta": {
        const b = blocks[e.index];
        const d = e.delta ?? {};
        if (!b) break;
        if (d.type === "text_delta") {
          b.text = (b.text ?? "") + d.text;
          if (d.text) req.onText!(d.text);
        } else if (d.type === "input_json_delta") json[e.index] += d.partial_json ?? "";
        else if (d.type === "thinking_delta") b.thinking = (b.thinking ?? "") + d.thinking;
        else if (d.type === "signature_delta") b.signature = d.signature;
        break;
      }
      case "content_block_stop": {
        const b = blocks[e.index];
        if (b?.type === "tool_use") b.input = json[e.index] ? safeParseJson(json[e.index]!) : (b.input ?? {});
        break;
      }
      case "message_delta":
        if (e.delta?.stop_reason) stopReason = e.delta.stop_reason;
        if (e.usage?.output_tokens !== undefined) usage.output_tokens = e.usage.output_tokens;
        if (e.usage?.input_tokens) usage.input_tokens = e.usage.input_tokens;
        break;
      case "error":
        throw new ProviderError(`anthropic stream error: ${e.error?.message ?? "unknown"}`, "anthropic", undefined, e.error?.type === "overloaded_error");
    }
  });
  return { content: blocks.filter(Boolean), usage, stop_reason: stopReason };
}

/**
 * Anthropic has no "tool" role: tool results go inside a user message as "tool_result"
 * blocks, and consecutive results are merged into one message.
 *
 * Assistant turns produced by this same model are sent back exactly as the API returned them
 * (thinking blocks included). Turns from another model (e.g. a local one before escalating)
 * are rebuilt from text and tool calls.
 */
export function toAnthropic(messages: Message[], model: string): unknown[] {
  const out: Array<{ role: string; content: unknown[] }> = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: [{ type: "text", text: m.content || "(empty)" }] });
    } else if (m.role === "assistant") {
      if (m.raw?.provider === "anthropic" && m.raw.model === model && Array.isArray(m.raw.content) && m.raw.content.length) {
        out.push({ role: "assistant", content: m.raw.content });
        continue;
      }
      const content: unknown[] = [];
      if (m.content) content.push({ type: "text", text: m.content });
      for (const tc of m.toolCalls ?? []) content.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.args ?? {} });
      // The API rejects an assistant message with no content blocks.
      if (!content.length) content.push({ type: "text", text: "(empty)" });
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
