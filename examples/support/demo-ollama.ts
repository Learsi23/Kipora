/**
 * REAL demo with a local model in Ollama (free, the data never leaves your PC).
 * With KIPORA_CLOUD_MODELS (e.g. "gemini/gemini-2.5-flash") and its key, it uses that cloud model if the local one fails.
 *
 *   ollama pull qwen2.5:14b        (once)
 *   pnpm demo:ollama
 *   pnpm demo:ollama "How is my order 5678 going?"
 *
 * Optional variables (read from .env): KIPORA_MODEL (default qwen2.5:14b), KIPORA_CLOUD_MODELS and each provider's
 * key (see models.ts), and KIPORA_PG_URL (if set, the ledger is kept in Postgres instead of SQLite).
 */
import { Kipora } from "@kipora/core";
import { loadPriceCatalog, router } from "@kipora/models";
import { sqliteStore } from "@kipora/store-sqlite";
import { postgresStore } from "@kipora/store-postgres";
import { createSupportAgent } from "./agent.ts";
import { configureModels } from "./models.ts";
import { show } from "./show.ts";

const { providers, tiers } = configureModels();
// Up-to-date prices of the cloud models (cached daily; without a network, the last known ones).
(await loadPriceCatalog({ onWarning: (m) => console.warn(m) })).attach(providers);

// With KIPORA_PG_URL: Postgres (docker compose). Otherwise: SQLite in examples/support/kipora.db
const store = process.env.KIPORA_PG_URL ? postgresStore(process.env.KIPORA_PG_URL) : sqliteStore("kipora.db");

const k = new Kipora({
  store,
  providers,
  agents: [createSupportAgent(router({ tiers, timeoutMs: 120_000 }))],
});

const question = process.argv[2] ?? "Hi, where is my order 1234?";
console.log(`\nQuestion: ${question}\nModels:   ${tiers.join(" → ")}\nLedger:   ${process.env.KIPORA_PG_URL ? "Postgres" : "SQLite"}`);
await show(k, await k.run("support", question));
await store.close();
