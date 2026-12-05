/**
 * Demo REAL con un modelo local en Ollama (gratis, los datos no salen de tu PC).
 * Si defines ANTHROPIC_API_KEY, Kipora usará Claude como segundo nivel si lo local falla.
 *
 *   ollama pull qwen2.5:14b        (una sola vez)
 *   pnpm demo:ollama
 *   pnpm demo:ollama "¿Cómo va mi pedido 5678?"
 *
 * Variables opcionales (se leen de .env): KIPORA_MODEL (por defecto qwen2.5:14b), ANTHROPIC_API_KEY,
 * KIPORA_CLOUD_MODEL y KIPORA_PG_URL (si existe, el ledger se guarda en Postgres en lugar de SQLite).
 */
import { Kipora } from "@kipora/core";
import { anthropic, openaiCompatible, router, type ModelProvider } from "@kipora/models";
import { sqliteStore } from "@kipora/store-sqlite";
import { postgresStore } from "@kipora/store-postgres";
import { crearAgenteSoporte } from "./agente.ts";
import { mostrar } from "./mostrar.ts";

const modeloLocal = process.env.KIPORA_MODEL ?? "qwen2.5:14b";
const providers: ModelProvider[] = [openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" })];
const tiers = [`local/${modeloLocal}`];

if (process.env.ANTHROPIC_API_KEY) {
  providers.push(anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    // Precios de ejemplo en USD por millón de tokens: compruébalos en la web de Anthropic.
    pricing: { default: { input: 1, output: 5 } },
  }));
  tiers.push(`anthropic/${process.env.KIPORA_CLOUD_MODEL ?? "claude-haiku-5-5"}`);
}

// Con KIPORA_PG_URL: Postgres (docker compose). Si no: SQLite en examples/soporte-basico/kipora.db
const store = process.env.KIPORA_PG_URL ? postgresStore(process.env.KIPORA_PG_URL) : sqliteStore("kipora.db");

const k = new Kipora({
  store,
  providers,
  agents: [crearAgenteSoporte(router({ tiers, timeoutMs: 120_000 }))],
});

const pregunta = process.argv[2] ?? "Hola, ¿dónde está mi pedido 1234?";
console.log(`\nPregunta: ${pregunta}\nModelos:  ${tiers.join(" → ")}\nLedger:   ${process.env.KIPORA_PG_URL ? "Postgres" : "SQLite"}`);
await mostrar(k, await k.run("soporte", pregunta));
await store.close();
