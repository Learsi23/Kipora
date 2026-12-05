/**
 * API HTTP de Kipora (Fase 2) con el agente de soporte. Cada email necesita aprobación humana.
 *
 *   pnpm api:key admin                  (una vez: crea una clave y pega la entrada en KIPORA_API_KEYS de .env)
 *   pnpm api                            (arranca en http://127.0.0.1:4320)
 *
 * Variables (.env): KIPORA_API_KEYS (obligatoria), KIPORA_API_PORT, KIPORA_MODEL, KIPORA_CLOUD_MODELS y las claves
 * de cada proveedor (ver modelos.ts y `pnpm models`),
 * KIPORA_PG_URL (Postgres en lugar de SQLite), KIPORA_WEBHOOK_URL y KIPORA_WEBHOOK_FORMAT ("json" o "slack"),
 * KIPORA_PUBLIC_URL (para que el aviso incluya el enlace para decidir),
 * KIPORA_WEB_HOSTS (dominios que el agente puede leer, separados por comas: "midominio.com,*.midominio.com"),
 * KIPORA_ENCRYPTION_KEYS (cifra el ledger y los runs; créala con `pnpm enc:key`),
 * KIPORA_SIGNING_KEY (firma Ed25519 del ledger al final de cada ejecución; créala con `pnpm sign:key`)
 * y KIPORA_VERIFY_KEYS (claves públicas antiguas, tras rotar).
 *
 * Panel web: http://127.0.0.1:4320/panel (pide una clave de API).
 */
import { Kipora, consoleNotifier, webhookNotifier, type Notifier } from "@kipora/core";
import { encryptedStore, parseEncryptionKeys, parseSigningKey, type Store } from "@kipora/ledger";
import { router, startPriceUpdates } from "@kipora/models";
import { parseApiKeys, startServer } from "@kipora/server";
import { sqliteStore } from "@kipora/store-sqlite";
import { postgresStore } from "@kipora/store-postgres";
import { crearAgenteSoporte } from "./agente.ts";
import { configurarModelos } from "./modelos.ts";
import { seguimientoPedido } from "./seguimiento.ts";

const keys = parseApiKeys(process.env.KIPORA_API_KEYS);

const { providers, tiers } = configurarModelos();
// Precios al día: se descargan una vez al día (caché en .kipora/prices.json). Sin red, los últimos conocidos.
const precios = await startPriceUpdates(providers, { onWarning: (m) => console.warn(m) });

const notifiers: Notifier[] = [consoleNotifier()];
if (process.env.KIPORA_WEBHOOK_URL) {
  notifiers.push(webhookNotifier({
    url: process.env.KIPORA_WEBHOOK_URL,
    format: process.env.KIPORA_WEBHOOK_FORMAT === "slack" ? "slack" : "json",
    apiBaseUrl: process.env.KIPORA_PUBLIC_URL,
  }));
}

const base: Store = process.env.KIPORA_PG_URL ? postgresStore(process.env.KIPORA_PG_URL) : sqliteStore("kipora.db");
const cifrado = !!process.env.KIPORA_ENCRYPTION_KEYS;
const store = cifrado ? encryptedStore(base, parseEncryptionKeys(process.env.KIPORA_ENCRYPTION_KEYS)) : base;
const firma = process.env.KIPORA_SIGNING_KEY ? parseSigningKey(process.env.KIPORA_SIGNING_KEY) : undefined;
const kipora = new Kipora({
  store,
  providers,
  signer: firma,
  verifyKeys: process.env.KIPORA_VERIFY_KEYS,
  notifiers,
  workflows: [seguimientoPedido],
  agents: [crearAgenteSoporte(router({ tiers, timeoutMs: 120_000 }), {
    aprobarEmails: true,
    dominiosWeb: process.env.KIPORA_WEB_HOSTS?.split(",").map((h) => h.trim()).filter(Boolean),
  })],
});

const port = Number(process.env.KIPORA_API_PORT ?? 4320);
await startServer({ kipora, keys, port });
console.log(`Kipora API en http://127.0.0.1:${port} · modelos ${tiers.join(" → ")} · ledger ${process.env.KIPORA_PG_URL ? "Postgres" : "SQLite"}${cifrado ? " cifrado" : ""}${firma ? ` y firmado (clave ${firma.keyId})` : ""}`);
console.log(`Panel: http://127.0.0.1:${port}/panel`);
console.log(`Precios: ${precios.catalog().size} modelos, de ${precios.catalog().updatedAt.slice(0, 10)}`);
console.log(`Claves cargadas: ${keys.map((k) => `${k.name} [${k.scopes.join(", ")}]`).join(" · ")}`);
