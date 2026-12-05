import { ProviderError, type ModelProvider, type ModelRequest, type ModelResponse, type Pricing } from "./types.ts";

export type MockStep =
  | ModelResponse
  | { throw: "down" | "timeout" }
  | ((req: ModelRequest) => ModelResponse | Promise<ModelResponse>);

/**
 * Fake provider for tests and offline demos.
 * Returns the responses in `script` in order and records every call.
 */
export function mockProvider(opts: {
  id: string;
  local?: boolean;
  script: MockStep[];
  pricing?: Record<string, Pricing> & { default?: Pricing };
}): ModelProvider & { calls: ModelRequest[] } {
  const calls: ModelRequest[] = [];
  return {
    id: opts.id,
    local: opts.local ?? false,
    pricing: opts.pricing,
    calls,
    async generate(req) {
      // Store a copy: the engine keeps appending messages to the same array afterwards.
      const { signal: _signal, onText: _onText, ...rest } = req;
      calls.push(structuredClone(rest));
      const step = opts.script[calls.length - 1];
      if (!step) throw new ProviderError(`mock ${opts.id}: no more scripted responses`, opts.id, 500, false);
      if (typeof step === "function") {
        const r = await step(req);
        if (req.onText && r.text) req.onText(r.text);
        return r;
      }
      if ("throw" in step) {
        if (step.throw === "timeout") {
          // Wait until the router aborts the call.
          await new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
        }
        throw new ProviderError(`mock ${opts.id}: provider down`, opts.id, 503);
      }
      // Streaming: the text arrives in a few pieces, like a real model.
      if (req.onText && step.text) for (const piece of step.text.match(/\S+\s*|\s+/g) ?? []) req.onText(piece);
      return step;
    },
  };
}

/** Shortcuts to write test scripts. */
export const say = (text: string, usage = { inputTokens: 100, outputTokens: 20 }): ModelResponse => ({
  text, toolCalls: [], usage, stopReason: "end",
});

export const callTool = (
  name: string,
  args: unknown,
  id = `call_${name}_${Math.random().toString(36).slice(2, 7)}`,
  usage = { inputTokens: 100, outputTokens: 20 },
): ModelResponse => ({ text: "", toolCalls: [{ id, name, args }], usage, stopReason: "tool_calls" });
