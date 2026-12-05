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
 * Fase 4 (varias empresas y RGPD):
 * KIPORA_TENANTS_FILE (límites diarios y claves propias de cada empresa; ver inquilinos.ts),
 * KIPORA_TENANTS_REQUIRED=1 (cada run debe decir su tenant) y
 * KIPORA_SUBJECT_KEYS_DB (con cifrado y SQLite: fichero de las claves por persona; por defecto kipora-keys.db).
 * Con KIPORA_ENCRYPTION_KEYS, los datos de cada persona (resourceId) se cifran con una clave propia y
 * DELETE /subjects/:resourceId (alcance subjects:erase) la borra: derecho de supresión sin tocar el ledger.
 *   pnpm api:key acme-app --tenant acme      (clave de una empresa: solo ve lo suyo)
 *   pnpm api:key dpo subjects:erase          (clave del delegado de protección de datos)
 *
 * Panel web: http://127.0.0.1:4320/panel (pide una clave de API).
 */
import { Kipora, consoleNotifier, webhookNotifier, type Notifier } from "@kipora/core";
import { encryptedStore, parseEncryptionKeys, parseSigningKey, type Store } from "@kipora/ledger";
import { router, startPriceUpdates } from "@kipora/models";
import { parseApiKeys, startServer } from "@kipora/server";
import { sqliteStore, sqliteSubjectKeys } from "@kipora/store-sqlite";
import { postgresStore, postgresSubjectKeys } from "@kipora/store-postgres";
import { crearAgenteSoporte } from "./agente.ts";
import { configurarInquilinos } from "./inquilinos.ts";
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
// Claves por persona (RGPD): en la misma base de datos con Postgres; con SQLite, en un fichero aparte, para que
// las copias de seguridad largas del ledger no incluyan las claves (si no, restaurar una copia "des-borraría").
const subjects = !cifrado ? undefined : process.env.KIPORA_PG_URL
  ? postgresSubjectKeys(process.env.KIPORA_PG_URL)
  : sqliteSubjectKeys(process.env.KIPORA_SUBJECT_KEYS_DB ?? "kipora-keys.db");
const store = cifrado ? encryptedStore(base, parseEncryptionKeys(process.env.KIPORA_ENCRYPTION_KEYS), { subjects }) : base;
const { tenants, nombres } = configurarInquilinos();
const firma = process.env.KIPORA_SIGNING_KEY ? parseSigningKey(process.env.KIPORA_SIGNING_KEY) : undefined;
const kipora = new Kipora({
  store,
  providers,
  signer: firma,
  verifyKeys: process.env.KIPORA_VERIFY_KEYS,
  notifiers,
  tenants,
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
if (nombres.length || tenants?.required) console.log(`Empresas: ${nombres.join(", ") || "(sin fichero)"}${tenants?.required ? " · tenant obligatorio" : ""}`);
console.log(`Derecho de supresión: ${subjects ? "activo (claves por persona)" : "inactivo (necesita KIPORA_ENCRYPTION_KEYS)"}`);
console.log(`Claves cargadas: ${keys.map((k) => `${k.name}${k.tenant ? ` (${k.tenant})` : ""} [${k.scopes.join(", ")}]`).join(" · ")}`);
