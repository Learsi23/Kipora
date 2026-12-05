/**
 * Model prices that update themselves.
 *
 *   const catalog = await loadPriceCatalog();          // cache (.kipora/prices.json), refreshed once a day
 *   catalog.attach(providers);                          // every provider now knows the price of its models
 *   catalog.cheapest({ tools: true, providers });       // the cheapest models you can actually use
 *
 * Sources (public, no key needed):
 *  - LiteLLM's price list (MIT): direct prices for OpenAI, Anthropic, Gemini, Mistral, DeepSeek, xAI, Groq...
 *  - OpenRouter's model list: prices of every model sold through OpenRouter.
 * If there is no network, the last cache is used; with no cache, the snapshot shipped with Kipora.
 * Prices you set yourself in a provider (`pricing`) always win.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PROVIDERS } from "./providers.ts";
import { PRICE_SNAPSHOT } from "./prices.snapshot.ts";
import type { ModelProvider, Pricing } from "./types.ts";

export const PRICE_SOURCES = {
  litellm: "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
  openrouter: "https://openrouter.ai/api/v1/models",
} as const;
export type PriceSource = keyof typeof PRICE_SOURCES;

export interface PriceEntry {
  /** Kipora provider id ("gemini", "openai", "openrouter"...). */
  provider: string;
  /** Model name as used in the router after the provider prefix. */
  model: string;
  /** USD per million tokens. */
  input: number;
  output: number;
  /** Maximum input tokens, if known. */
  context?: number;
  /** Supports tool calling (needed by agents with tools). */
  tools?: boolean;
  vision?: boolean;
  reasoning?: boolean;
  source: PriceSource;
}

export interface CatalogData {
  updatedAt: string;
  sources: PriceSource[];
  entries: PriceEntry[];
}

export interface CheapestOptions {
  /** Only models that support tool calling. */
  tools?: boolean;
  vision?: boolean;
  /** Minimum context window (input tokens). */
  minContext?: number;
  /** Only these provider ids... */
  provider?: string | string[];
  /** ...or only the providers you have configured (from providersFromEnv). */
  providers?: ModelProvider[];
  /** Free models (0/0, usually with strict rate limits) are left out unless true. */
  includeFree?: boolean;
  /** Default 10. */
  limit?: number;
}

/** Typical agent traffic reads much more than it writes: 3 input tokens per output token. */
export const blendedPrice = (p: Pricing) => (p.input * 3 + p.output) / 4;

const explicitPricing = new WeakMap<ModelProvider, ModelProvider["pricing"]>();

export class PriceCatalog {
  private byKey = new Map<string, PriceEntry>();

  constructor(
    readonly data: CatalogData,
    /** Where it came from: "fresh" (just downloaded), "cache", "stale-cache" (download failed) or "snapshot". */
    readonly origin: "fresh" | "cache" | "stale-cache" | "snapshot" = "fresh",
  ) {
    for (const e of data.entries) this.byKey.set(`${e.provider}/${e.model}`, e);
  }

  get updatedAt(): string {
    return this.data.updatedAt;
  }

  get size(): number {
    return this.byKey.size;
  }

  /** "gemini/gemini-2.5-flash" or ("gemini", "gemini-2.5-flash"). */
  get(providerOrRef: string, model?: string): PriceEntry | undefined {
    return this.byKey.get(model === undefined ? providerOrRef : `${providerOrRef}/${model}`);
  }

  /** Every price of one provider, in the shape ModelProvider.pricing expects. */
  pricingFor(provider: string): Record<string, Pricing> {
    const out: Record<string, Pricing> = {};
    for (const e of this.data.entries) if (e.provider === provider) out[e.model] = { input: e.input, output: e.output };
    return out;
  }

  /**
   * Gives each provider the catalog prices for its models. Prices set by hand in the provider win.
   * Call it again after a refresh (startPriceUpdates does it for you).
   */
  attach(providers: ModelProvider[]): void {
    for (const p of providers) {
      if (!explicitPricing.has(p)) explicitPricing.set(p, p.pricing);
      if (PROVIDERS.find((x) => x.id === p.id)?.local || p.local) continue; // your own hardware: no per-token price
      const mine = explicitPricing.get(p);
      p.pricing = { ...this.pricingFor(p.id), ...mine };
    }
  }

  /** Cheapest models first (by blended price), with the filters given. */
  cheapest(o: CheapestOptions = {}): Array<PriceEntry & { ref: string; blended: number }> {
    const allowed = o.providers ? new Set(o.providers.map((p) => p.id)) : o.provider ? new Set([o.provider].flat()) : undefined;
    return this.data.entries
      .filter((e) => (!allowed || allowed.has(e.provider))
        && (!o.tools || e.tools === true)
        && (!o.vision || e.vision === true)
        && (!o.minContext || (e.context ?? 0) >= o.minContext)
        && (o.includeFree || e.input + e.output > 0))
      .map((e) => ({ ...e, ref: `${e.provider}/${e.model}`, blended: round(blendedPrice(e)) }))
      .sort((a, b) => a.blended - b.blended || a.ref.localeCompare(b.ref))
      .slice(0, o.limit ?? 10);
  }

  /** Cloud models used in a router that have no known price (their cost would show as 0). */
  missing(refs: string[], providers: ModelProvider[]): string[] {
    const local = new Set(providers.filter((p) => p.local).map((p) => p.id));
    return refs.filter((ref) => {
      const [prov] = ref.split("/");
      if (!prov || local.has(prov)) return false;
      const p = providers.find((x) => x.id === prov);
      const model = ref.slice(prov.length + 1);
      return !this.get(ref) && !p?.pricing?.[model] && !p?.pricing?.default;
    });
  }
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;

// =====================================================================
//  Parsing the sources (untrusted input: validated entry by entry)
// =====================================================================

const MODEL = /^[A-Za-z0-9._:@/+-]{1,200}$/;
const MAX_PRICE = 10_000; // USD per million tokens: anything above is a data error

function perMillion(v: unknown): number | undefined {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return undefined;
  const m = Math.round(n * 1_000_000 * 1e6) / 1e6;
  return m <= MAX_PRICE ? m : undefined;
}

const positiveInt = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 1e9 ? v : undefined);

/** LiteLLM's model_prices_and_context_window.json → entries for the providers Kipora knows. */
export function parseLiteLLM(json: unknown, today = new Date().toISOString().slice(0, 10)): PriceEntry[] {
  if (!json || typeof json !== "object") throw new Error("LiteLLM prices: not a JSON object");
  const byLitellm = new Map(PROVIDERS.filter((p) => p.litellm).map((p) => [p.litellm!, p.id]));
  const out = new Map<string, PriceEntry>();
  for (const [key, raw] of Object.entries(json as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || key === "sample_spec") continue;
    const v = raw as Record<string, unknown>;
    const provider = byLitellm.get(String(v.litellm_provider));
    if (!provider || v.mode !== "chat") continue;
    if (typeof v.deprecation_date === "string" && v.deprecation_date < today) continue;
    const prefix = `${v.litellm_provider}/`;
    const model = key.startsWith(prefix) ? key.slice(prefix.length) : key;
    if (!MODEL.test(model) || model.startsWith("ft:")) continue;
    const input = perMillion(v.input_cost_per_token);
    const output = perMillion(v.output_cost_per_token);
    if (input === undefined || output === undefined) continue;
    const e: PriceEntry = { provider, model, input, output, source: "litellm" };
    const context = positiveInt(v.max_input_tokens);
    if (context) e.context = context;
    if (typeof v.supports_function_calling === "boolean") e.tools = v.supports_function_calling;
    if (v.supports_vision === true) e.vision = true;
    if (v.supports_reasoning === true) e.reasoning = true;
    out.set(`${provider}/${model}`, e);
  }
  return [...out.values()];
}

/** OpenRouter's /api/v1/models → entries for the "openrouter" provider. */
export function parseOpenRouter(json: unknown): PriceEntry[] {
  const data = (json as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error("OpenRouter models: missing data[]");
  const out: PriceEntry[] = [];
  for (const m of data as Array<Record<string, any>>) {
    const model = m?.id;
    if (typeof model !== "string" || !MODEL.test(model)) continue;
    const input = perMillion(m.pricing?.prompt);
    const output = perMillion(m.pricing?.completion);
    if (input === undefined || output === undefined) continue; // "-1" = variable price (routers)
    const e: PriceEntry = { provider: "openrouter", model, input, output, source: "openrouter" };
    const context = positiveInt(m.context_length);
    if (context) e.context = context;
    const params: unknown = m.supported_parameters;
    if (Array.isArray(params)) e.tools = params.includes("tools");
    const modalities: unknown = m.architecture?.input_modalities;
    if (Array.isArray(modalities) && modalities.includes("image")) e.vision = true;
    if (Array.isArray(params) && params.includes("reasoning")) e.reasoning = true;
    out.push(e);
  }
  return out;
}

// =====================================================================
//  Downloading, caching, refreshing
// =====================================================================

export interface FetchCatalogOptions {
  sources?: PriceSource[];
  /** Default 30 s per source. */
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

const MAX_BYTES = 30 * 1024 * 1024;

async function download(url: string, f: typeof fetch, timeoutMs: number): Promise<unknown> {
  const res = await f(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" }, redirect: "follow" });
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) throw new Error(`${url} is too large (${declared} bytes)`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error(`${url} is too large`);
  return JSON.parse(text);
}

/** Downloads the current prices. A source that fails is skipped; if every source fails, it throws. */
export async function fetchPriceCatalog(o: FetchCatalogOptions = {}): Promise<PriceCatalog> {
  const sources = o.sources ?? ["litellm", "openrouter"];
  const f = o.fetch ?? fetch;
  const entries = new Map<string, PriceEntry>();
  const ok: PriceSource[] = [];
  const errors: string[] = [];
  for (const s of sources) {
    try {
      const json = await download(PRICE_SOURCES[s], f, o.timeoutMs ?? 30_000);
      const parsed = s === "litellm" ? parseLiteLLM(json) : parseOpenRouter(json);
      if (!parsed.length) throw new Error("no usable prices");
      // Later sources win: OpenRouter's own list is fresher than LiteLLM's copy of it.
      for (const e of parsed) entries.set(`${e.provider}/${e.model}`, e);
      ok.push(s);
    } catch (err) {
      errors.push(`${s}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!ok.length) throw new Error(`Could not download prices (${errors.join("; ")})`);
  return new PriceCatalog({ updatedAt: new Date().toISOString(), sources: ok, entries: [...entries.values()] }, "fresh");
}

export interface LoadCatalogOptions extends FetchCatalogOptions {
  /** Default ".kipora/prices.json" (relative to the working directory). null = no cache file. */
  cacheFile?: string | null;
  /** Refresh when the cache is older than this. Default 24 hours. */
  maxAgeHours?: number;
  /** Never download (use the cache or the snapshot). */
  offline?: boolean;
  /** Called when a download fails and older prices are used instead. */
  onWarning?: (message: string) => void;
  now?: () => Date;
}

/** The snapshot shipped with this version of Kipora (prices at release time). */
export function snapshotCatalog(): PriceCatalog {
  const entries: PriceEntry[] = PRICE_SNAPSHOT.entries.map(([provider, model, input, output, context, flags]) => ({
    provider, model, input, output, source: "litellm",
    ...(context ? { context } : {}),
    ...(flags.includes("t") ? { tools: true } : {}), ...(flags.includes("v") ? { vision: true } : {}), ...(flags.includes("r") ? { reasoning: true } : {}),
  }));
  return new PriceCatalog({ updatedAt: PRICE_SNAPSHOT.updatedAt, sources: ["litellm"], entries }, "snapshot");
}

async function readCache(path: string): Promise<CatalogData | undefined> {
  try {
    const d = JSON.parse(await readFile(path, "utf8")) as CatalogData;
    if (typeof d.updatedAt !== "string" || !Array.isArray(d.entries)) return undefined;
    // The cache is a file on disk: validate it like any other input.
    const entries = d.entries.filter((e) =>
      e && typeof e.provider === "string" && typeof e.model === "string" && MODEL.test(e.model)
      && perMillion(e.input / 1e6) !== undefined && perMillion(e.output / 1e6) !== undefined);
    return { updatedAt: d.updatedAt, sources: d.sources ?? [], entries };
  } catch {
    return undefined;
  }
}

/** Fresh cache → cache; stale or missing → download (and save); download failed → old cache or snapshot. */
export async function loadPriceCatalog(o: LoadCatalogOptions = {}): Promise<PriceCatalog> {
  const cacheFile = o.cacheFile === undefined ? ".kipora/prices.json" : o.cacheFile;
  const now = (o.now ?? (() => new Date()))();
  const cached = cacheFile ? await readCache(cacheFile) : undefined;
  const ageHours = cached ? (now.getTime() - Date.parse(cached.updatedAt)) / 3_600_000 : Infinity;
  if (cached && (o.offline || ageHours < (o.maxAgeHours ?? 24))) return new PriceCatalog(cached, "cache");
  if (!o.offline) {
    try {
      const fresh = await fetchPriceCatalog(o);
      if (cacheFile) {
        await mkdir(dirname(cacheFile), { recursive: true });
        await writeFile(`${cacheFile}.tmp`, JSON.stringify(fresh.data), "utf8");
        await rename(`${cacheFile}.tmp`, cacheFile); // never leave a half-written cache
      }
      return fresh;
    } catch (err) {
      o.onWarning?.(`Prices not updated, using ${cached ? `the cache from ${cached.updatedAt}` : "the built-in snapshot"}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return cached ? new PriceCatalog(cached, "stale-cache") : snapshotCatalog();
}

export interface PriceUpdatesOptions extends LoadCatalogOptions {
  /** Default 24 hours. */
  intervalHours?: number;
  onUpdate?: (catalog: PriceCatalog) => void;
}

/**
 * Loads the prices now, gives them to the providers, and refreshes them every `intervalHours`.
 * The timer does not keep the process alive.
 */
export async function startPriceUpdates(providers: ModelProvider[], o: PriceUpdatesOptions = {}): Promise<{ catalog: () => PriceCatalog; stop: () => void }> {
  let current = await loadPriceCatalog(o);
  current.attach(providers);
  o.onUpdate?.(current);
  const hours = o.intervalHours ?? 24;
  const timer = setInterval(async () => {
    try {
      current = await loadPriceCatalog({ ...o, maxAgeHours: hours });
      current.attach(providers);
      o.onUpdate?.(current);
    } catch (err) {
      o.onWarning?.(String(err));
    }
  }, hours * 3_600_000);
  timer.unref?.();
  return { catalog: () => current, stop: () => clearInterval(timer) };
}

/** Compact form for the shipped snapshot: [provider, model, input, output, context, flags "tvr"]. */
export function toSnapshot(c: PriceCatalog): { updatedAt: string; entries: Array<[string, string, number, number, number, string]> } {
  return {
    updatedAt: c.updatedAt,
    entries: c.data.entries
      .filter((e) => e.source === "litellm")
      .sort((a, b) => `${a.provider}/${a.model}`.localeCompare(`${b.provider}/${b.model}`))
      .map((e) => [e.provider, e.model, e.input, e.output, e.context ?? 0, `${e.tools ? "t" : ""}${e.vision ? "v" : ""}${e.reasoning ? "r" : ""}`]),
  };
}
