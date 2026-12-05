import { ProviderError, type ModelProvider, type ModelRequest, type ModelResponse, type Pricing } from "./types.ts";

export type MockStep =
  | ModelResponse
  | { throw: "down" | "timeout" }
  | ((req: ModelRequest) => ModelResponse | Promise<ModelResponse>);

/**
 * Proveedor de mentira para tests y demos sin conexión.
 * Devuelve las respuestas de `script` en orden y cuenta cuántas veces se le llamó.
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
      // Guardamos una copia: el motor sigue añadiendo mensajes a la misma lista después.
      const { signal: _signal, ...rest } = req;
      calls.push(structuredClone(rest));
      const step = opts.script[calls.length - 1];
      if (!step) throw new ProviderError(`mock ${opts.id}: no hay más respuestas preparadas`, opts.id, 500, false);
      if (typeof step === "function") return step(req);
      if ("throw" in step) {
        if (step.throw === "timeout") {
          // Espera hasta que el router cancele la llamada.
          await new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
        }
        throw new ProviderError(`mock ${opts.id}: proveedor caído`, opts.id, 503);
      }
      return step;
    },
  };
}

/** Atajos para escribir guiones de prueba. */
export const say = (text: string, usage = { inputTokens: 100, outputTokens: 20 }): ModelResponse => ({
  text, toolCalls: [], usage, stopReason: "end",
});

export const callTool = (
  name: string,
  args: unknown,
  id = `call_${name}_${Math.random().toString(36).slice(2, 7)}`,
  usage = { inputTokens: 100, outputTokens: 20 },
): ModelResponse => ({ text: "", toolCalls: [{ id, name, args }], usage, stopReason: "tool_calls" });
