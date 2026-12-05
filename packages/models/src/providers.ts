/**
 * Catalog of model providers. Each customer brings their own API keys: Kipora turns on every provider
 * whose key is present in the environment, and the router can then use any of its models.
 *
 *   const providers = providersFromEnv(process.env);   // OPENAI_API_KEY, GEMINI_API_KEY, GROQ_API_KEY...
 *   router({ tiers: ["gemini/gemini-2.5-flash", "openai/gpt-4o-mini"], fallback: ["anthropic/claude-haiku-5-5"] })
 *
 * Almost every provider speaks the OpenAI Chat Completions format, so one adapter covers them.
 * Clouds that need their own signing (AWS Bedrock, Google Vertex, Azure) are reachable through OpenRouter
 * or a gateway such as LiteLLM Proxy; they are not built in.
 */
import { anthropic } from "./anthropic.ts";
import { openaiCompatible } from "./openai-compatible.ts";
import type { ModelProvider, Pricing } from "./types.ts";

export interface ProviderPreset {
  /** Prefix in the router: "gemini/gemini-2.5-flash". */
  id: string;
  name: string;
  baseURL: string;
  /** Environment variables that may hold the key (the first one present is used). Empty for local servers. */
  env: string[];
  /** Name of this provider in the LiteLLM price list (see pricing.ts). */
  litellm?: string;
  local?: boolean;
  /** Where the customer creates a key. */
  keysUrl?: string;
}

export const PROVIDERS: readonly ProviderPreset[] = [
  { id: "openai", name: "OpenAI", baseURL: "https://api.openai.com/v1", env: ["OPENAI_API_KEY"], litellm: "openai", keysUrl: "https://platform.openai.com/api-keys" },
  { id: "anthropic", name: "Anthropic (Claude)", baseURL: "https://api.anthropic.com", env: ["ANTHROPIC_API_KEY"], litellm: "anthropic", keysUrl: "https://console.anthropic.com" },
  { id: "gemini", name: "Google Gemini", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", env: ["GEMINI_API_KEY", "GOOGLE_API_KEY"], litellm: "gemini", keysUrl: "https://aistudio.google.com/apikey" },
  { id: "mistral", name: "Mistral AI", baseURL: "https://api.mistral.ai/v1", env: ["MISTRAL_API_KEY"], litellm: "mistral", keysUrl: "https://console.mistral.ai" },
  { id: "deepseek", name: "DeepSeek", baseURL: "https://api.deepseek.com/v1", env: ["DEEPSEEK_API_KEY"], litellm: "deepseek", keysUrl: "https://platform.deepseek.com" },
  { id: "xai", name: "xAI (Grok)", baseURL: "https://api.x.ai/v1", env: ["XAI_API_KEY"], litellm: "xai", keysUrl: "https://console.x.ai" },
  { id: "groq", name: "Groq", baseURL: "https://api.groq.com/openai/v1", env: ["GROQ_API_KEY"], litellm: "groq", keysUrl: "https://console.groq.com/keys" },
  { id: "cerebras", name: "Cerebras", baseURL: "https://api.cerebras.ai/v1", env: ["CEREBRAS_API_KEY"], litellm: "cerebras", keysUrl: "https://cloud.cerebras.ai" },
  { id: "together", name: "Together AI", baseURL: "https://api.together.xyz/v1", env: ["TOGETHER_API_KEY"], litellm: "together_ai", keysUrl: "https://api.together.ai" },
  { id: "fireworks", name: "Fireworks AI", baseURL: "https://api.fireworks.ai/inference/v1", env: ["FIREWORKS_API_KEY"], litellm: "fireworks_ai", keysUrl: "https://fireworks.ai" },
  { id: "openrouter", name: "OpenRouter (hundreds of models, one key)", baseURL: "https://openrouter.ai/api/v1", env: ["OPENROUTER_API_KEY"], litellm: "openrouter", keysUrl: "https://openrouter.ai/keys" },
  { id: "perplexity", name: "Perplexity", baseURL: "https://api.perplexity.ai", env: ["PERPLEXITY_API_KEY"], litellm: "perplexity" },
  { id: "cohere", name: "Cohere", baseURL: "https://api.cohere.ai/compatibility/v1", env: ["COHERE_API_KEY"], litellm: "cohere_chat" },
  { id: "moonshot", name: "Moonshot AI (Kimi)", baseURL: "https://api.moonshot.ai/v1", env: ["MOONSHOT_API_KEY"], litellm: "moonshot" },
  { id: "dashscope", name: "Alibaba Cloud (Qwen)", baseURL: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", env: ["DASHSCOPE_API_KEY"], litellm: "dashscope" },
  { id: "ollama", name: "Ollama (local)", baseURL: "http://localhost:11434/v1", env: [], local: true },
  { id: "lmstudio", name: "LM Studio (local)", baseURL: "http://localhost:1234/v1", env: [], local: true },
];

export function providerPreset(id: string): ProviderPreset {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown provider "${id}". Known: ${PROVIDERS.map((x) => x.id).join(", ")}`);
  return p;
}

export interface CloudProviderOptions {
  apiKey?: string;
  /** Another endpoint (a proxy, a regional URL, a self-hosted server). */
  baseURL?: string;
  /** Prices you set yourself always win over the price catalog. */
  pricing?: Record<string, Pricing> & { default?: Pricing };
}

/** A provider from the catalog: cloudProvider("gemini", { apiKey }). */
export function cloudProvider(id: string, o: CloudProviderOptions = {}): ModelProvider {
  const p = providerPreset(id);
  if (!p.local && !o.apiKey) throw new Error(`${p.name} needs an API key (${p.env.join(" or ")})`);
  if (id === "anthropic") return anthropic({ apiKey: o.apiKey!, ...(o.baseURL ? { baseURL: o.baseURL } : {}), ...(o.pricing ? { pricing: o.pricing } : {}) });
  return openaiCompatible({
    id: p.id, baseURL: o.baseURL ?? p.baseURL, ...(o.apiKey ? { apiKey: o.apiKey } : {}), local: p.local ?? false,
    ...(o.pricing ? { pricing: o.pricing } : {}),
  });
}

export interface FromEnvOptions {
  /** Only these providers (ids). */
  only?: string[];
  /** Add the local servers too (Ollama, LM Studio). They need no key. Default: ["ollama"]. */
  local?: string[];
}

/**
 * Turns on every provider whose key is in the environment (process.env or a .env file).
 * Keys are read here and passed to the adapters; Kipora never logs or stores them.
 */
export function providersFromEnv(env: Record<string, string | undefined> = process.env, o: FromEnvOptions = {}): ModelProvider[] {
  const out: ModelProvider[] = [];
  for (const p of PROVIDERS) {
    if (o.only && !o.only.includes(p.id)) continue;
    if (p.local) {
      if ((o.local ?? ["ollama"]).includes(p.id)) out.push(cloudProvider(p.id));
      continue;
    }
    const key = p.env.map((name) => env[name]?.trim()).find(Boolean);
    if (key) out.push(cloudProvider(p.id, { apiKey: key }));
  }
  return out;
}

/** Which providers have a key, without revealing the keys (for a status screen). */
export function detectProviders(env: Record<string, string | undefined> = process.env): Array<{ id: string; name: string; configured: boolean; envVar: string; keysUrl?: string }> {
  return PROVIDERS.filter((p) => !p.local).map((p) => {
    const found = p.env.find((name) => env[name]?.trim());
    return { id: p.id, name: p.name, configured: !!found, envVar: found ?? p.env[0]!, ...(p.keysUrl ? { keysUrl: p.keysUrl } : {}) };
  });
}
