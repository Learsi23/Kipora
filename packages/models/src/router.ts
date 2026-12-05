import { ProviderError, type ModelProvider, type ModelRequest, type ModelResponse, type Usage } from "./types.ts";

/** Reasons to move up to the next model in the list. */
export type EscalateReason = "error" | "timeout" | "invalid_output";

export type Privacy = "any" | "local-only";

export interface RouterConfig {
  /** Models in order: cheapest first, most capable last. Format "provider/model". */
  tiers: string[];
  /** Last resort if every tier fails (for example, another provider). */
  fallback?: string[];
  /** When to escalate. Default: all three reasons. */
  escalateOn?: EscalateReason[];
  /** Maximum time per call, in milliseconds. Default 60 s. */
  timeoutMs?: number;
}

/** Helper to write the configuration with autocompletion. */
export function router(config: RouterConfig): RouterConfig {
  if (!config.tiers.length) throw new Error("router(): tiers needs at least one model");
  return config;
}

export interface Candidate {
  /** "provider/model" exactly as written in the configuration. */
  ref: string;
  provider: ModelProvider;
  model: string;
}

export interface CallResult {
  response: ModelResponse;
  latencyMs: number;
  costUsd: number;
}

export class CallError extends Error {
  constructor(message: string, readonly reason: "error" | "timeout", readonly cause?: unknown) {
    super(message);
    this.name = "CallError";
  }
}

/**
 * Knows every registered provider and can:
 *  - tell which models may be used (respecting privacy),
 *  - call a model with a time limit,
 *  - work out what the call cost.
 * The decision to escalate is made by the engine (core), which also records it in the ledger.
 */
export class ModelRouter {
  private providers = new Map<string, ModelProvider>();

  constructor(providers: ModelProvider[]) {
    for (const p of providers) {
      if (this.providers.has(p.id)) throw new Error(`Duplicate provider: ${p.id}`);
      this.providers.set(p.id, p);
    }
  }

  parse(ref: string): Candidate {
    const slash = ref.indexOf("/");
    if (slash <= 0) throw new Error(`Invalid model "${ref}": use the format "provider/model"`);
    const id = ref.slice(0, slash);
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`No provider registered with id "${id}" (model "${ref}")`);
    return { ref, provider, model: ref.slice(slash + 1) };
  }

  /** Ordered list of models to try. With "local-only", cloud models are dropped. */
  candidates(config: RouterConfig, privacy: Privacy = "any"): Candidate[] {
    const all = [...config.tiers, ...(config.fallback ?? [])].map((r) => this.parse(r));
    const allowed = privacy === "local-only" ? all.filter((c) => c.provider.local) : all;
    if (!allowed.length) {
      throw new Error(
        privacy === "local-only"
          ? "Privacy local-only: the router configuration has no local model"
          : "The router has no models",
      );
    }
    return allowed;
  }

  async call(c: Candidate, req: Omit<ModelRequest, "model" | "signal">, timeoutMs = 60_000): Promise<CallResult> {
    const signal = AbortSignal.timeout(timeoutMs);
    const start = performance.now();
    try {
      const response = await c.provider.generate({ ...req, model: c.model, signal });
      const latencyMs = Math.round(performance.now() - start);
      return { response, latencyMs, costUsd: this.cost(c, response.usage) };
    } catch (err) {
      if (signal.aborted) throw new CallError(`${c.ref} exceeded the time limit (${timeoutMs} ms)`, "timeout", err);
      if (err instanceof ProviderError) throw new CallError(err.message, "error", err);
      throw new CallError(`${c.ref}: ${err instanceof Error ? err.message : String(err)}`, "error", err);
    }
  }

  cost(c: Candidate, usage: Usage): number {
    const p = c.provider.pricing?.[c.model] ?? c.provider.pricing?.default;
    if (!p) return 0;
    return (usage.inputTokens * p.input + usage.outputTokens * p.output) / 1_000_000;
  }

  /** Estimated cost BEFORE calling (to stay within budget). Approximation: 4 characters ≈ 1 token. */
  estimate(c: Candidate, approxInputChars: number, maxOutputTokens: number): number {
    return this.cost(c, { inputTokens: Math.ceil(approxInputChars / 4), outputTokens: maxOutputTokens });
  }
}
