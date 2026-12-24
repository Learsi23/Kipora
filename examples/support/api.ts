/**
 * Kipora's HTTP API with the support agent. Every email needs human approval.
 *
 *   pnpm api:key admin                  (once: creates a key; paste the entry into KIPORA_API_KEYS in .env)
 *   pnpm api                            (starts on http://127.0.0.1:4320)
 *
 * Variables (.env): KIPORA_API_KEYS (required), KIPORA_API_PORT, KIPORA_MODEL, KIPORA_CLOUD_MODELS and each provider's
 * key (see models.ts and `pnpm models`),
 * KIPORA_PG_URL (Postgres instead of SQLite), KIPORA_WEBHOOK_URL and KIPORA_WEBHOOK_FORMAT ("json" or "slack"),
 * KIPORA_PUBLIC_URL (so the notice includes the link to decide),
 * KIPORA_WEB_HOSTS (domains the agent may read, comma separated: "mydomain.com,*.mydomain.com"),
 * KIPORA_ENCRYPTION_KEYS (encrypts the ledger and the runs; create it with `pnpm enc:key`),
 * KIPORA_SIGNING_KEY (Ed25519 signature of the ledger at the end of every execution; create it with `pnpm sign:key`)
 * and KIPORA_VERIFY_KEYS (old public keys, after rotating).
 *
 * Several companies and GDPR:
 * KIPORA_TENANTS_FILE (daily limits and each company's own keys; see tenants.ts),
 * KIPORA_TENANTS_REQUIRED=1 (every run must name its tenant) and
 * KIPORA_SUBJECT_KEYS_DB (with encryption and SQLite: the file of per-person keys; default kipora-keys.db).
 * With KIPORA_ENCRYPTION_KEYS, each person's data (resourceId) is encrypted with a key of its own and
 * DELETE /subjects/:resourceId (scope subjects:erase) deletes it: right to erasure without touching the ledger.
 *   pnpm api:key acme-app --tenant acme      (a company's key: it only sees its own data)
 *   pnpm api:key dpo subjects:erase          (the data protection officer's key)
 *
 * Real time and production:
 * KIPORA_API_HOST (0.0.0.0 inside a container; default 127.0.0.1), KIPORA_TRUST_PROXY=1 (how many proxies, Caddy/nginx:
 * the visitor's IP comes in X-Forwarded-For), KIPORA_OLLAMA_URL, KIPORA_RATE_LIMIT (per key, "600/minute"),
 * KIPORA_OTEL_ENDPOINT and KIPORA_OTEL_HEADERS (OpenTelemetry traces: "authorization=Bearer xxx,other=value").
 * Channels (answered by the "public_support" agent: the same one, but it treats what people write as untrusted):
 * Telegram: KIPORA_TELEGRAM_TOKEN and KIPORA_TELEGRAM_SECRET · WhatsApp: KIPORA_WHATSAPP_TOKEN, KIPORA_WHATSAPP_APP_SECRET,
 * KIPORA_WHATSAPP_VERIFY_TOKEN and KIPORA_WHATSAPP_PHONE_ID · Slack: KIPORA_SLACK_BOT_TOKEN and KIPORA_SLACK_SIGNING_SECRET.
 *   pnpm api:key prometheus metrics:read                                         (GET /metrics)
 *   pnpm api:key web --widget --agent support --origin https://myshop.com        (chat for your website)
 *
 * Web panel: http://127.0.0.1:4320/panel (it asks for an API key).
 */
import { Kipora, MetricsCollector, consoleNotifier, otlpTraces, webhookNotifier, type Notifier, type Observer } from "@kipora/core";
import { encryptedStore, parseEncryptionKeys, parseSigningKey, type Store } from "@kipora/ledger";
import { router, startPriceUpdates } from "@kipora/models";
import { parseApiKeys, slackChannel, startServer, telegramChannel, whatsappChannel, type Channel } from "@kipora/server";
import { sqliteStore, sqliteSubjectKeys } from "@kipora/store-sqlite";
import { postgresStore, postgresSubjectKeys } from "@kipora/store-postgres";
import { createSupportAgent } from "./agent.ts";
import { configureTenants } from "./tenants.ts";
import { configureModels } from "./models.ts";
import { orderFollowUp } from "./follow-up.ts";

const keys = parseApiKeys(process.env.KIPORA_API_KEYS);

const { providers, tiers } = configureModels();
// Up-to-date prices: downloaded once a day (cached in .kipora/prices.json). Without a network, the last known ones.
const prices = await startPriceUpdates(providers, { onWarning: (m) => console.warn(m) });

const notifiers: Notifier[] = [consoleNotifier()];
if (process.env.KIPORA_WEBHOOK_URL) {
  notifiers.push(webhookNotifier({
    url: process.env.KIPORA_WEBHOOK_URL,
    format: process.env.KIPORA_WEBHOOK_FORMAT === "slack" ? "slack" : "json",
    apiBaseUrl: process.env.KIPORA_PUBLIC_URL,
  }));
}

const base: Store = process.env.KIPORA_PG_URL ? postgresStore(process.env.KIPORA_PG_URL) : sqliteStore("kipora.db");
const encrypted = !!process.env.KIPORA_ENCRYPTION_KEYS;
// Per-person keys (GDPR): in the same database with Postgres; with SQLite, in a separate file, so that
// long-kept ledger backups do not include the keys (otherwise restoring a backup would "un-erase").
const subjects = !encrypted ? undefined : process.env.KIPORA_PG_URL
  ? postgresSubjectKeys(process.env.KIPORA_PG_URL)
  : sqliteSubjectKeys(process.env.KIPORA_SUBJECT_KEYS_DB ?? "kipora-keys.db");
const store = encrypted ? encryptedStore(base, parseEncryptionKeys(process.env.KIPORA_ENCRYPTION_KEYS), { subjects }) : base;
const { tenants, names } = configureTenants();
// Observability: Prometheus metrics (GET /metrics) always; OpenTelemetry traces if there is a destination.
const metrics = new MetricsCollector();
const observers: Observer[] = [metrics.observe];
const traces = process.env.KIPORA_OTEL_ENDPOINT
  ? otlpTraces({
      endpoint: process.env.KIPORA_OTEL_ENDPOINT,
      headers: Object.fromEntries((process.env.KIPORA_OTEL_HEADERS ?? "").split(",").filter((h) => h.includes("=")).map((h) => {
        const i = h.indexOf("=");
        return [h.slice(0, i).trim(), h.slice(i + 1).trim()];
      })),
      serviceName: process.env.KIPORA_SERVICE_NAME ?? "kipora",
      onError: (e) => console.warn(`Traces: ${e instanceof Error ? e.message : e}`),
    })
  : undefined;
if (traces) observers.push(traces.observe);

const support = createSupportAgent(router({ tiers, timeoutMs: 120_000 }), {
  approveEmails: true,
  webDomains: process.env.KIPORA_WEB_HOSTS?.split(",").map((h) => h.trim()).filter(Boolean),
});
const signer = process.env.KIPORA_SIGNING_KEY ? parseSigningKey(process.env.KIPORA_SIGNING_KEY) : undefined;
const kipora = new Kipora({
  store,
  providers,
  signer,
  verifyKeys: process.env.KIPORA_VERIFY_KEYS,
  notifiers,
  observers,
  tenants,
  workflows: [orderFollowUp],
  agents: [support, { ...support, name: "public_support", untrustedInput: true }],
});

// Channels: only those with their variables in .env.
const env = process.env;
const channels: Channel[] = [];
if (env.KIPORA_TELEGRAM_TOKEN && env.KIPORA_TELEGRAM_SECRET) {
  channels.push(telegramChannel({ agent: "public_support", token: env.KIPORA_TELEGRAM_TOKEN, secret: env.KIPORA_TELEGRAM_SECRET }));
}
if (env.KIPORA_WHATSAPP_TOKEN && env.KIPORA_WHATSAPP_APP_SECRET && env.KIPORA_WHATSAPP_VERIFY_TOKEN && env.KIPORA_WHATSAPP_PHONE_ID) {
  channels.push(whatsappChannel({
    agent: "public_support", accessToken: env.KIPORA_WHATSAPP_TOKEN, appSecret: env.KIPORA_WHATSAPP_APP_SECRET,
    verifyToken: env.KIPORA_WHATSAPP_VERIFY_TOKEN, phoneNumberId: env.KIPORA_WHATSAPP_PHONE_ID,
  }));
}
if (env.KIPORA_SLACK_BOT_TOKEN && env.KIPORA_SLACK_SIGNING_SECRET) {
  channels.push(slackChannel({ agent: "support", botToken: env.KIPORA_SLACK_BOT_TOKEN, signingSecret: env.KIPORA_SLACK_SIGNING_SECRET }));
}

const port = Number(process.env.KIPORA_API_PORT ?? 4320);
const hostname = process.env.KIPORA_API_HOST ?? "127.0.0.1";
await startServer({
  kipora, keys, port, hostname, metrics, channels,
  trustProxy: Number(process.env.KIPORA_TRUST_PROXY) || 0,
  rateLimit: process.env.KIPORA_RATE_LIMIT?.split(",").map((l) => l.trim()),
  // docker stop / Ctrl+C: finishes what is running, flushes the traces and closes the database.
  shutdown: {
    onClose: async () => {
      await traces?.shutdown();
      for (const s of [subjects, base] as Array<{ close?: () => unknown } | undefined>) await s?.close?.();
    },
  },
});
console.log(`Kipora API on http://${hostname}:${port} · models ${tiers.join(" → ")} · ledger ${process.env.KIPORA_PG_URL ? "Postgres" : "SQLite"}${encrypted ? " encrypted" : ""}${signer ? ` and signed (key ${signer.keyId})` : ""}`);
console.log(`Panel: http://127.0.0.1:${port}/panel`);
console.log(`Prices: ${prices.catalog().size} models, from ${prices.catalog().updatedAt.slice(0, 10)}`);
if (names.length || tenants?.required) console.log(`Tenants: ${names.join(", ") || "(no file)"}${tenants?.required ? " · tenant required" : ""}`);
console.log(`Right to erasure: ${subjects ? "on (per-person keys)" : "off (needs KIPORA_ENCRYPTION_KEYS)"}`);
if (channels.length) console.log(`Channels: ${channels.map((c) => `/channels/${c.id}`).join(", ")}`);
console.log(`Metrics: /metrics (scope metrics:read) · traces: ${traces ? process.env.KIPORA_OTEL_ENDPOINT : "off"}`);
console.log(`Keys loaded: ${keys.map((k) => `${k.name}${k.tenant ? ` (${k.tenant})` : ""} [${k.scopes.join(", ")}]`).join(" · ")}`);
