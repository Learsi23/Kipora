/**
 * Qué modelos usan las demos y la API del ejemplo.
 *
 *  - Siempre: el modelo local de Ollama (KIPORA_MODEL, por defecto qwen2.5:14b), gratis y sin que los datos salgan.
 *  - Detrás, los de la nube que pongas en KIPORA_CLOUD_MODELS, en orden: "gemini/gemini-2.5-flash,openai/gpt-5-mini".
 *    Cada uno necesita la clave de su proveedor en .env (GEMINI_API_KEY, OPENAI_API_KEY...): `pnpm models` dice cuáles tienes.
 *  - Sin KIPORA_CLOUD_MODELS pero con ANTHROPIC_API_KEY: Claude Haiku (como en las fases anteriores).
 *
 * Tener una clave NO hace que se use: solo se usan los modelos que pongas en la lista (así no hay gastos por sorpresa).
 */
import { openaiCompatible, providersFromEnv, type ModelProvider } from "@kipora/models";

/** Ollama: en tu máquina, localhost; desde un contenedor, KIPORA_OLLAMA_URL=http://host.docker.internal:11434/v1 */
export const ollamaUrl = (env = process.env) => env.KIPORA_OLLAMA_URL ?? "http://localhost:11434/v1";

export function configurarModelos(env = process.env): { providers: ModelProvider[]; tiers: string[] } {
  const providers: ModelProvider[] = [
    openaiCompatible({ id: "local", baseURL: ollamaUrl(env) }),
    ...providersFromEnv(env, { local: [] }),
  ];
  const tiers = [`local/${env.KIPORA_MODEL ?? "qwen2.5:14b"}`];
  const nube = env.KIPORA_CLOUD_MODELS?.split(",").map((m) => m.trim()).filter(Boolean)
    ?? (env.ANTHROPIC_API_KEY ? [`anthropic/${env.KIPORA_CLOUD_MODEL ?? "claude-haiku-5-5"}`] : []);
  for (const ref of nube) {
    const proveedor = ref.split("/")[0]!;
    if (!providers.some((p) => p.id === proveedor)) {
      throw new Error(`KIPORA_CLOUD_MODELS usa "${ref}", pero no hay clave para "${proveedor}" en .env (mira \`pnpm models\`)`);
    }
    tiers.push(ref);
  }
  return { providers, tiers };
}
