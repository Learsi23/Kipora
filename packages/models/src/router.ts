import { ProviderError, type ModelProvider, type ModelRequest, type ModelResponse, type Usage } from "./types.ts";

/** Motivos por los que se sube al siguiente modelo de la lista. */
export type EscalateReason = "error" | "timeout" | "invalid_output";

export type Privacy = "any" | "local-only";

export interface RouterConfig {
  /** Modelos en orden: del más barato al más capaz. Formato "proveedor/modelo". */
  tiers: string[];
  /** Último recurso si fallan todos los niveles (por ejemplo, otro proveedor). */
  fallback?: string[];
  /** Cuándo subir de nivel. Por defecto: los tres motivos. */
  escalateOn?: EscalateReason[];
  /** Tiempo máximo por llamada, en milisegundos. Por defecto 60 s. */
  timeoutMs?: number;
}

/** Ayuda para escribir la configuración con autocompletado. */
export function router(config: RouterConfig): RouterConfig {
  if (!config.tiers.length) throw new Error("router(): necesitas al menos un modelo en tiers");
  return config;
}

export interface Candidate {
  /** "proveedor/modelo" tal como se escribió en la configuración. */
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
 * Conoce a todos los proveedores registrados y sabe:
 *  - qué modelos se pueden usar (respetando la privacidad),
 *  - llamar a un modelo con un tiempo máximo,
 *  - calcular cuánto costó la llamada.
 * La decisión de "subir de nivel" la toma el motor (core), que además la registra en el ledger.
 */
export class ModelRouter {
  private providers = new Map<string, ModelProvider>();

  constructor(providers: ModelProvider[]) {
    for (const p of providers) {
      if (this.providers.has(p.id)) throw new Error(`Proveedor repetido: ${p.id}`);
      this.providers.set(p.id, p);
    }
  }

  parse(ref: string): Candidate {
    const slash = ref.indexOf("/");
    if (slash <= 0) throw new Error(`Modelo "${ref}" no válido: usa el formato "proveedor/modelo"`);
    const id = ref.slice(0, slash);
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`No hay ningún proveedor registrado con id "${id}" (modelo "${ref}")`);
    return { ref, provider, model: ref.slice(slash + 1) };
  }

  /** Lista ordenada de modelos a probar. Con "local-only" se descartan los de la nube. */
  candidates(config: RouterConfig, privacy: Privacy = "any"): Candidate[] {
    const all = [...config.tiers, ...(config.fallback ?? [])].map((r) => this.parse(r));
    const allowed = privacy === "local-only" ? all.filter((c) => c.provider.local) : all;
    if (!allowed.length) {
      throw new Error(
        privacy === "local-only"
          ? "Privacidad local-only: no hay ningún modelo local en la configuración del router"
          : "El router no tiene modelos",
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
      if (signal.aborted) throw new CallError(`${c.ref} superó el tiempo máximo (${timeoutMs} ms)`, "timeout", err);
      if (err instanceof ProviderError) throw new CallError(err.message, "error", err);
      throw new CallError(`${c.ref}: ${err instanceof Error ? err.message : String(err)}`, "error", err);
    }
  }

  cost(c: Candidate, usage: Usage): number {
    const p = c.provider.pricing?.[c.model] ?? c.provider.pricing?.default;
    if (!p) return 0;
    return (usage.inputTokens * p.input + usage.outputTokens * p.output) / 1_000_000;
  }

  /** Costo estimado ANTES de llamar (para no pasarse del presupuesto). Aproximación: 4 caracteres ≈ 1 token. */
  estimate(c: Candidate, approxInputChars: number, maxOutputTokens: number): number {
    return this.cost(c, { inputTokens: Math.ceil(approxInputChars / 4), outputTokens: maxOutputTokens });
  }
}
