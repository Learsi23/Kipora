import { postJson, postStream, safeParseJson } from "./http.ts";
import type { Message, ModelProvider, ModelRequest, ModelResponse, Pricing, ToolCall } from "./types.ts";

export interface OpenAICompatibleOptions {
  /** Prefix for the router: "openai", "local", "lmstudio"... */
  id: string;
  /** Examples: https://api.openai.com/v1 · http://localhost:11434/v1 (Ollama) · http://localhost:1234/v1 (LM Studio) */
  baseURL: string;
  apiKey?: string;
  /** If not set, the provider counts as local when the URL points to localhost / 127.0.0.1. */
  local?: boolean;
  pricing?: Record<string, Pricing> & { default?: Pricing };
  /**
   * If the model writes a tool call as text ({"name": "...", "arguments": {...}}) instead of using
   * the tool_calls field, turn it into a real call. Only tools offered in the request are accepted.
   * Default: true for local providers (where this happens), false for the rest.
   */
  recoverTextToolCalls?: boolean;
}

/**
 * Finds JSON objects shaped like {"name": <offered tool>, "arguments" | "parameters": {...}} inside text.
 * Anything else (prose, unknown tool names, broken JSON) is ignored.
 */
export function recoverTextToolCalls(text: string, toolNames: string[]): ToolCall[] {
  const names = new Set(toolNames);
  const calls: ToolCall[] = [];
  for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
    const end = matchingBrace(text, start);
    if (end === -1) continue;
    let obj: any;
    try {
      obj = JSON.parse(text.slice(start, end + 1));
    } catch {
      continue;
    }
    const args = obj?.arguments ?? obj?.parameters;
    if (obj && typeof obj.name === "string" && names.has(obj.name) && args && typeof args === "object") {
      calls.push({ id: `recovered_${calls.length}`, name: obj.name, args });
      start = end; // continue after this object
    }
  }
  return calls;
}

/** Index of the "}" that closes the "{" at `start`, ignoring braces inside JSON strings. -1 if none. */
function matchingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i;
  }
  return -1;
}

/**
 * One adapter for everything that speaks OpenAI's "chat/completions" API:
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
      for (const m of req.messages) messages.push(toOpenAI(m, opts.id, req.model));

      const body: Record<string, unknown> = { model: req.model, messages };
      if (req.maxTokens) body.max_tokens = req.maxTokens;
      if (req.temperature !== undefined) body.temperature = req.temperature;
      if (req.tools?.length) {
        body.tools = req.tools.map((t) => ({
          type: "function",
          function: { name: t.name, description: t.description, parameters: t.parameters },
        }));
      }

      const headers: Record<string, string> = {};
      if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
      const recover = !!req.tools?.length && (opts.recoverTextToolCalls ?? local);
      const data = req.onText
        ? await streamCompletion(opts.id, `${base}/chat/completions`, body, headers, req, recover)
        : await postJson(opts.id, `${base}/chat/completions`, body, headers, req.signal);

      const choice = data.choices?.[0] ?? {};
      const msg = choice.message ?? {};
      let text: string = msg.content ?? "";
      let toolCalls = (msg.tool_calls ?? []).map((tc: any, i: number) => ({
        id: tc.id ?? `call_${i}`,
        name: tc.function?.name ?? "",
        args: typeof tc.function?.arguments === "string" ? safeParseJson(tc.function.arguments) : tc.function?.arguments ?? {},
      }));
      // Local models sometimes write the tool call as plain text instead of using the API field.
      if (!toolCalls.length && recover) {
        const recovered = recoverTextToolCalls(text, (req.tools ?? []).map((t) => t.name));
        if (recovered.length) {
          toolCalls = recovered;
          text = "";
        }
      }
      // Gemini signs each tool call (extra_content.google.thought_signature) and rejects the next request if the
      // signature does not come back. Kept as the raw turn: sent back only to this same provider and model.
      const extras = (msg.tool_calls ?? []).map((tc: any) => tc.extra_content ?? null);
      const raw = extras.some(Boolean) && toolCalls.length === extras.length
        ? { raw: { provider: opts.id, model: req.model, content: { toolCallExtras: extras } } } : {};
      return {
        text,
        toolCalls,
        ...raw,
        usage: { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 },
        stopReason: toolCalls.length ? "tool_calls" : choice.finish_reason === "length" ? "max_tokens" : "end",
      };
    },
  };
}

/**
 * The same request with "stream": true. The pieces are put back together into the shape of a normal
 * (non-streamed) answer, so the rest of the adapter does not change. Text goes to req.onText as it arrives.
 */
async function streamCompletion(
  provider: string, url: string, body: Record<string, unknown>, headers: Record<string, string>, req: ModelRequest, recover: boolean,
): Promise<any> {
  let content = "";
  let finish: string | undefined;
  let usage: any;
  const calls: Array<{ id?: string; name: string; arguments: string; extra_content?: unknown }> = [];
  // A local model that writes its tool call as text ({"name": ...}) must not show that JSON to the user:
  // wait for the first visible character before streaming.
  let mode: "wait" | "stream" | "hold" = recover ? "wait" : "stream";
  let sent = 0;
  await postStream(provider, url, { ...body, stream: true, stream_options: { include_usage: true } }, headers, req.signal, (_event, data) => {
    if (data === "[DONE]") return;
    let chunk: any;
    try {
      chunk = JSON.parse(data);
    } catch {
      return; // not JSON (a keep-alive or a provider quirk): ignore
    }
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finish = choice.finish_reason;
    const delta = choice.delta ?? {};
    if (typeof delta.content === "string" && delta.content) {
      content += delta.content;
      if (mode === "wait" && content.trim()) mode = /^\s*[{`]/.test(content) ? "hold" : "stream";
      if (mode === "stream" && content.length > sent) {
        req.onText!(content.slice(sent));
        sent = content.length;
      }
    }
    for (const tc of delta.tool_calls ?? []) {
      const i = typeof tc.index === "number" ? tc.index : calls.length;
      calls[i] ??= { name: "", arguments: "" };
      if (tc.id) calls[i]!.id = tc.id;
      if (tc.extra_content) calls[i]!.extra_content = tc.extra_content;
      if (tc.function?.name) calls[i]!.name += tc.function.name;
      if (typeof tc.function?.arguments === "string") calls[i]!.arguments += tc.function.arguments;
    }
  });
  // Text that was held back (it looked like a tool call) but turned out to be an answer: show it now, in one piece.
  if (mode !== "stream" && content && !recoverTextToolCalls(content, (req.tools ?? []).map((t) => t.name)).length) req.onText!(content);
  return {
    choices: [{
      finish_reason: finish,
      message: {
        content,
        tool_calls: calls.filter(Boolean).map((c, i) => ({
          id: c.id ?? `call_${i}`, function: { name: c.name, arguments: c.arguments || "{}" }, ...(c.extra_content ? { extra_content: c.extra_content } : {}),
        })),
      },
    }],
    usage,
  };
}

function toOpenAI(m: Message, provider: string, model: string): unknown {
  if (m.role === "user") return { role: "user", content: m.content };
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  return {
    role: "assistant",
    // null only next to tool calls: an empty reply sent back as null is refused by Ollama ("invalid message content type").
    content: m.content || (m.toolCalls?.length ? null : ""),
    ...(m.toolCalls?.length
      ? {
          tool_calls: m.toolCalls.map((tc, i) => {
            const extra = m.raw?.provider === provider && m.raw.model === model ? (m.raw.content as { toolCallExtras?: unknown[] })?.toolCallExtras?.[i] : undefined;
            return {
              id: tc.id,
              type: "function",
              function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
              ...(extra ? { extra_content: extra } : {}),
            };
          }),
        }
      : {}),
  };
}
