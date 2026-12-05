/**
 * API HTTP de Kipora (Fase 2) con el agente de soporte. Cada email necesita aprobación humana.
 *
 *   pnpm api:key admin                  (una vez: crea una clave y pega la entrada en KIPORA_API_KEYS de .env)
 *   pnpm api                            (arranca en http://127.0.0.1:4320)
 *
 * Variables (.env): KIPORA_API_KEYS (obligatoria), KIPORA_API_PORT, KIPORA_MODEL, ANTHROPIC_API_KEY,
 * KIPORA_PG_URL (Postgres en lugar de SQLite), KIPORA_WEBHOOK_URL y KIPORA_WEBHOOK_FORMAT ("json" o "slack"),
 * KIPORA_PUBLIC_URL (para que el aviso incluya el enlace para decidir),
 * KIPORA_WEB_HOSTS (dominios que el agente puede leer, separados por comas: "midominio.com,*.midominio.com").
 */
import { Kipora, consoleNotifier, webhookNotifier, type Notifier } from "@kipora/core";
import { anthropic, openaiCompatible, router, type ModelProvider } from "@kipora/models";
import { parseApiKeys, startServer } from "@kipora/server";
import { sqliteStore } from "@kipora/store-sqlite";
import { postgresStore } from "@kipora/store-postgres";
import { crearAgenteSoporte } from "./agente.ts";

const keys = parseApiKeys(process.env.KIPORA_API_KEYS);

const providers: ModelProvider[] = [openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" })];
const tiers = [`local/${process.env.KIPORA_MODEL ?? "qwen2.5:14b"}`];
if (process.env.ANTHROPIC_API_KEY) {
  providers.push(anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }));
  tiers.push(`anthropic/${process.env.KIPORA_CLOUD_MODEL ?? "claude-haiku-5-5"}`);
}

const notifiers: Notifier[] = [consoleNotifier()];
if (process.env.KIPORA_WEBHOOK_URL) {
  notifiers.push(webhookNotifier({
    url: process.env.KIPORA_WEBHOOK_URL,
    format: process.env.KIPORA_WEBHOOK_FORMAT === "slack" ? "slack" : "json",
    apiBaseUrl: process.env.KIPORA_PUBLIC_URL,
  }));
}

const store = process.env.KIPORA_PG_URL ? postgresStore(process.env.KIPORA_PG_URL) : sqliteStore("kipora.db");
const kipora = new Kipora({
  store,
  providers,
  notifiers,
  agents: [crearAgenteSoporte(router({ tiers, timeoutMs: 120_000 }), {
    aprobarEmails: true,
    dominiosWeb: process.env.KIPORA_WEB_HOSTS?.split(",").map((h) => h.trim()).filter(Boolean),
  })],
});

const port = Number(process.env.KIPORA_API_PORT ?? 4320);
await startServer({ kipora, keys, port });
console.log(`Kipora API en http://127.0.0.1:${port} · modelos ${tiers.join(" → ")} · ledger ${process.env.KIPORA_PG_URL ? "Postgres" : "SQLite"}`);
console.log(`Claves cargadas: ${keys.map((k) => `${k.name} [${k.scopes.join(", ")}]`).join(" · ")}`);
