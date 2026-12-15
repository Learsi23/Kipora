/**
 * Which models the demos and the example API use.
 *
 *  - Always: the local Ollama model (KIPORA_MODEL, default qwen2.5:14b), free and the data never leaves.
 *  - Behind it, the cloud models you list in KIPORA_CLOUD_MODELS, in order: "gemini/gemini-2.5-flash,openai/gpt-5-mini".
 *    Each needs its provider's key in .env (GEMINI_API_KEY, OPENAI_API_KEY...): `pnpm models` says which ones you have.
 *  - Without KIPORA_CLOUD_MODELS but with ANTHROPIC_API_KEY: Claude Haiku.
 *
 * Having a key does NOT make it used: only the models in the list are used (so there is no surprise spend).
 */
import { openaiCompatible, providersFromEnv, type ModelProvider } from "@kipora/models";

/** Ollama: on your machine, localhost; from a container, KIPORA_OLLAMA_URL=http://host.docker.internal:11434/v1 */
export const ollamaUrl = (env = process.env) => env.KIPORA_OLLAMA_URL ?? "http://localhost:11434/v1";

export function configureModels(env = process.env): { providers: ModelProvider[]; tiers: string[] } {
  const providers: ModelProvider[] = [
    openaiCompatible({ id: "local", baseURL: ollamaUrl(env) }),
    ...providersFromEnv(env, { local: [] }),
  ];
  const tiers = [`local/${env.KIPORA_MODEL ?? "qwen2.5:14b"}`];
  const cloud = env.KIPORA_CLOUD_MODELS?.split(",").map((m) => m.trim()).filter(Boolean)
    ?? (env.ANTHROPIC_API_KEY ? [`anthropic/${env.KIPORA_CLOUD_MODEL ?? "claude-haiku-5-5"}`] : []);
  for (const ref of cloud) {
    const provider = ref.split("/")[0]!;
    if (!providers.some((p) => p.id === provider)) {
      throw new Error(`KIPORA_CLOUD_MODELS uses "${ref}", but there is no key for "${provider}" in .env (see \`pnpm models\`)`);
    }
    tiers.push(ref);
  }
  return { providers, tiers };
}
