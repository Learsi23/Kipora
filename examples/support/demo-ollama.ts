/**
 * Demo REAL con un modelo local en Ollama (gratis, los datos no salen de tu PC).
 * Con KIPORA_CLOUD_MODELS (p. ej. "gemini/gemini-2.5-flash") y su clave, usará ese modelo de la nube si lo local falla.
 *
 *   ollama pull qwen2.5:14b        (una sola vez)
 *   pnpm demo:ollama
 *   pnpm demo:ollama "¿Cómo va mi pedido 5678?"
 *
 * Variables opcionales (se leen de .env): KIPORA_MODEL (por defecto qwen2.5:14b), KIPORA_CLOUD_MODELS y las claves
 * de cada proveedor (ver modelos.ts), y KIPORA_PG_URL (si existe, el ledger se guarda en Postgres en lugar de SQLite).
 */
import { Kipora } from "@kipora/core";
import { loadPriceCatalog, router } from "@kipora/models";
import { sqliteStore } from "@kipora/store-sqlite";
import { postgresStore } from "@kipora/store-postgres";
import { crearAgenteSoporte } from "./agente.ts";
import { configurarModelos } from "./modelos.ts";
import { mostrar } from "./mostrar.ts";

const { providers, tiers } = configurarModelos();
// Precios al día de los modelos de la nube (caché diaria; sin red, los últimos conocidos).
(await loadPriceCatalog({ onWarning: (m) => console.warn(m) })).attach(providers);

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
