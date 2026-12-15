/**
 * Provider catalog and price catalog: no network, no real keys (fetch is stubbed).
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ModelRouter, PriceCatalog, cloudProvider, detectProviders, fetchPriceCatalog, loadPriceCatalog, mockProvider, openaiCompatible,
  parseLiteLLM, parseOpenRouter, providersFromEnv, snapshotCatalog, startPriceUpdates, PRICE_SOURCES,
} from "../src/index.ts";

afterEach(() => vi.unstubAllGlobals());

describe("provider catalog", () => {
  it("turns on the providers whose key is in the environment, plus Ollama", () => {
    const env = { OPENAI_API_KEY: "sk-test", GOOGLE_API_KEY: "g-test", GROQ_API_KEY: "  ", XAI_API_KEY: undefined };
    expect(providersFromEnv(env).map((p) => p.id)).toEqual(["openai", "gemini", "ollama"]);
    expect(providersFromEnv(env, { only: ["gemini"], local: [] }).map((p) => p.id)).toEqual(["gemini"]);
    expect(providersFromEnv({}, { local: ["ollama", "lmstudio"] }).map((p) => [p.id, p.local])).toEqual([["ollama", true], ["lmstudio", true]]);
  });

  it("the status screen says which keys are set, never the keys themselves", () => {
    const status = detectProviders({ GEMINI_API_KEY: "secret-value-123" });
    expect(status.find((p) => p.id === "gemini")).toMatchObject({ configured: true, envVar: "GEMINI_API_KEY" });
    expect(status.find((p) => p.id === "openai")).toMatchObject({ configured: false, envVar: "OPENAI_API_KEY" });
    expect(JSON.stringify(status)).not.toContain("secret-value-123");
  });

  it("each preset talks to its own endpoint with the customer's key", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({
      choices: [{ message: { content: "hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const gemini = cloudProvider("gemini", { apiKey: "g-test" });
    expect(gemini).toMatchObject({ id: "gemini", local: false });
    expect((await gemini.generate({ model: "gemini-2.5-flash", messages: [{ role: "user", content: "hi" }] })).text).toBe("hello");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer g-test");
    await cloudProvider("groq", { apiKey: "q", baseURL: "https://proxy.example.com/v1" }).generate({ model: "m", messages: [{ role: "user", content: "x" }] });
    expect(fetchMock.mock.calls[1]![0]).toBe("https://proxy.example.com/v1/chat/completions");
    expect(cloudProvider("anthropic", { apiKey: "a" }).id).toBe("anthropic");
    expect(() => cloudProvider("mistral")).toThrow(/needs an API key \(MISTRAL_API_KEY\)/);
    expect(() => cloudProvider("nope", { apiKey: "x" })).toThrow(/Unknown provider "nope"/);
  });
});

const LITELLM = {
  sample_spec: { input_cost_per_token: 0 },
  "gpt-5-nano": { litellm_provider: "openai", mode: "chat", input_cost_per_token: 5e-8, output_cost_per_token: 4e-7, max_input_tokens: 272000, supports_function_calling: true },
  "gemini/gemini-2.5-flash": { litellm_provider: "gemini", mode: "chat", input_cost_per_token: 3e-7, output_cost_per_token: 2.5e-6, max_input_tokens: 1048576, supports_function_calling: true, supports_vision: true },
  "mistral/old": { litellm_provider: "mistral", mode: "chat", input_cost_per_token: 1e-6, output_cost_per_token: 1e-6, deprecation_date: "2020-01-01" },
  "ft:gpt-4o": { litellm_provider: "openai", mode: "chat", input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 },
  "text-embedding-3-small": { litellm_provider: "openai", mode: "embedding", input_cost_per_token: 2e-8 },
  "bedrock/x": { litellm_provider: "bedrock", mode: "chat", input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 },
  "deepseek/negative": { litellm_provider: "deepseek", mode: "chat", input_cost_per_token: -1, output_cost_per_token: 1e-6 },
  "deepseek/absurd": { litellm_provider: "deepseek", mode: "chat", input_cost_per_token: 1, output_cost_per_token: 1e-6 },
  "deepseek/bad name;drop": { litellm_provider: "deepseek", mode: "chat", input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 },
  "deepseek/deepseek-chat": { litellm_provider: "deepseek", mode: "chat", input_cost_per_token: 2.8e-7, output_cost_per_token: 4.2e-7, supports_function_calling: true },
};
const OPENROUTER = {
  data: [
    { id: "meta-llama/llama-3.1-8b-instruct", pricing: { prompt: "0.00000005", completion: "0.00000008" }, context_length: 131072, supported_parameters: ["tools", "max_tokens"] },
    { id: "openrouter/auto", pricing: { prompt: "-1", completion: "-1" } },
    { id: "some/free:free", pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"] },
  ],
};

describe("price sources", () => {
  it("LiteLLM: only chat models of known providers, prefix removed, bad or old data dropped", () => {
    const e = parseLiteLLM(LITELLM, "2026-12-05");
    expect(e.map((x) => `${x.provider}/${x.model}`).sort()).toEqual(["deepseek/deepseek-chat", "gemini/gemini-2.5-flash", "openai/gpt-5-nano"]);
    expect(e.find((x) => x.model === "gemini-2.5-flash")).toEqual({
      provider: "gemini", model: "gemini-2.5-flash", input: 0.3, output: 2.5, context: 1048576, tools: true, vision: true, source: "litellm",
    });
    expect(() => parseLiteLLM("nope")).toThrow(/not a JSON object/);
  });

  it("OpenRouter: string prices per token, variable prices skipped, tools from supported_parameters", () => {
    const e = parseOpenRouter(OPENROUTER);
    expect(e.map((x) => x.model)).toEqual(["meta-llama/llama-3.1-8b-instruct", "some/free:free"]);
    expect(e[0]).toMatchObject({ provider: "openrouter", input: 0.05, output: 0.08, tools: true, context: 131072 });
    expect(() => parseOpenRouter({})).toThrow(/missing data/);
  });
});

function fakeFetch(map: Record<string, unknown | Error>) {
  return vi.fn(async (url: string | URL | Request) => {
    const body = map[String(url)];
    if (body instanceof Error) throw body;
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("downloading and caching", () => {
  it("merges both sources; one failing is not fatal; both failing is", async () => {
    const both = await fetchPriceCatalog({ fetch: fakeFetch({ [PRICE_SOURCES.litellm]: LITELLM, [PRICE_SOURCES.openrouter]: OPENROUTER }) });
    expect(both.data.sources).toEqual(["litellm", "openrouter"]);
    expect(both.get("openrouter/meta-llama/llama-3.1-8b-instruct")).toMatchObject({ input: 0.05 });
    const one = await fetchPriceCatalog({ fetch: fakeFetch({ [PRICE_SOURCES.litellm]: new Error("offline"), [PRICE_SOURCES.openrouter]: OPENROUTER }) });
    expect(one.data.sources).toEqual(["openrouter"]);
    await expect(fetchPriceCatalog({ fetch: fakeFetch({}) })).rejects.toThrow(/Could not download prices \(litellm: .*404.*openrouter: .*404/);
  });

  it("fresh cache is used as is; stale cache is refreshed and saved; on failure the old prices stay", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kipora-prices-"));
    const cacheFile = join(dir, "sub", "prices.json");
    try {
      const f = fakeFetch({ [PRICE_SOURCES.litellm]: LITELLM, [PRICE_SOURCES.openrouter]: OPENROUTER });
      const first = await loadPriceCatalog({ cacheFile, fetch: f });
      expect(first.origin).toBe("fresh");
      expect(JSON.parse(await readFile(cacheFile, "utf8")).entries.length).toBe(first.size);

      const again = await loadPriceCatalog({ cacheFile, fetch: f });
      expect(again.origin).toBe("cache");
      expect(f).toHaveBeenCalledTimes(2); // no new downloads

      const tomorrow = () => new Date(Date.now() + 25 * 3_600_000);
      const warnings: string[] = [];
      const stale = await loadPriceCatalog({ cacheFile, now: tomorrow, fetch: fakeFetch({}), onWarning: (m) => warnings.push(m) });
      expect(stale.origin).toBe("stale-cache");
      expect(stale.get("gemini/gemini-2.5-flash")).toMatchObject({ input: 0.3 });
      expect(warnings[0]).toMatch(/Prices not updated, using the cache from/);

      // A tampered cache entry (negative price) is ignored.
      const data = JSON.parse(await readFile(cacheFile, "utf8"));
      data.entries.push({ provider: "openai", model: "hack", input: -5, output: 1 });
      await writeFile(cacheFile, JSON.stringify(data));
      expect((await loadPriceCatalog({ cacheFile, offline: true })).get("openai/hack")).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("with no cache and no network, the snapshot shipped with Kipora is used", async () => {
    const c = await loadPriceCatalog({ cacheFile: null, fetch: fakeFetch({}) });
    expect(c.origin).toBe("snapshot");
    expect(c.size).toBeGreaterThan(100);
    expect(snapshotCatalog().get("anthropic/claude-haiku-5-5")).toBeDefined();
  });
});

describe("using the prices", () => {
  const catalog = new PriceCatalog({ updatedAt: "2026-12-05T00:00:00Z", sources: ["litellm", "openrouter"], entries: [
    ...parseLiteLLM(LITELLM, "2026-12-05"), ...parseOpenRouter(OPENROUTER),
  ] });

  it("attach gives providers their prices; prices set by hand win; local providers stay free", () => {
    const gemini = cloudProvider("gemini", { apiKey: "g" });
    const openai = cloudProvider("openai", { apiKey: "o", pricing: { "gpt-5-nano": { input: 9, output: 9 } } });
    const ollama = openaiCompatible({ id: "ollama", baseURL: "http://localhost:11434/v1" });
    catalog.attach([gemini, openai, ollama]);
    catalog.attach([gemini, openai, ollama]); // again (a refresh): the hand-set price still wins
    expect(gemini.pricing!["gemini-2.5-flash"]).toEqual({ input: 0.3, output: 2.5 });
    expect(openai.pricing!["gpt-5-nano"]).toEqual({ input: 9, output: 9 });
    expect(ollama.pricing).toEqual({ default: { input: 0, output: 0 } }); // untouched: your own hardware
    const router = new ModelRouter([gemini]);
    expect(router.cost(router.parse("gemini/gemini-2.5-flash"), { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(2.8);
  });

  it("cheapest: filters by tools, provider, context and free; sorted by blended price", () => {
    expect(catalog.cheapest({ tools: true }).map((r) => [r.ref, r.blended])).toEqual([
      ["openrouter/meta-llama/llama-3.1-8b-instruct", 0.0575], ["openai/gpt-5-nano", 0.1375], ["deepseek/deepseek-chat", 0.315], ["gemini/gemini-2.5-flash", 0.85],
    ]);
    expect(catalog.cheapest({ tools: true, includeFree: true })[0]!.ref).toBe("openrouter/some/free:free");
    expect(catalog.cheapest({ provider: ["gemini", "deepseek"], limit: 1 }).map((r) => r.ref)).toEqual(["deepseek/deepseek-chat"]);
    expect(catalog.cheapest({ minContext: 500_000 }).map((r) => r.ref)).toEqual(["gemini/gemini-2.5-flash"]);
    expect(catalog.cheapest({ providers: [mockProvider({ id: "openai", script: [] })] }).map((r) => r.ref)).toEqual(["openai/gpt-5-nano"]);
  });

  it("missing: cloud models in a router with no known price", () => {
    const providers = [cloudProvider("gemini", { apiKey: "g" }), openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" })];
    expect(catalog.missing(["gemini/gemini-2.5-flash", "gemini/gemini-99", "local/qwen2.5:14b"], providers)).toEqual(["gemini/gemini-99"]);
  });

  it("startPriceUpdates loads, attaches and can be stopped", async () => {
    const p = cloudProvider("deepseek", { apiKey: "d" });
    const u = await startPriceUpdates([p], { cacheFile: null, fetch: fakeFetch({ [PRICE_SOURCES.litellm]: LITELLM }), sources: ["litellm"] });
    expect(u.catalog().origin).toBe("fresh");
    expect(p.pricing!["deepseek-chat"]).toEqual({ input: 0.28, output: 0.42 });
    u.stop();
  });
});
