/**
 * Starts the whole example with one command:  pnpm tienda
 *
 *   http://localhost:3100          the shop, with the chat in the corner
 *   http://localhost:3100/admin    the team: orders, emails sent, refunds, incidents... and the team's assistant
 *   http://localhost:4320/panel    Kipora's panel: approve refunds/answers, see every run, costs
 *
 * Model: Ollama on this PC (KIPORA_MODEL, default qwen2.5:14b). Cloud models only if you list them in
 * KIPORA_CLOUD_MODELS (.env). With KIPORA_TELEGRAM_TOKEN + KIPORA_TELEGRAM_SECRET it also answers on Telegram.
 * Follow-up after delivery: TIENDA_ESPERA (default 1m here, "3d" in a real shop) and TIENDA_PLAZO_VALORACION (default 10m).
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { Kipora } from "@kipora/core";
import { openaiCompatible, providersFromEnv, router } from "@kipora/models";
import { generateApiKey, hashApiKey, startServer, telegramChannel, type ApiKey, type Channel } from "@kipora/server";
import { sqliteStore } from "@kipora/store-sqlite";
import { crearAgenteTienda } from "./agente-tienda.ts";
import { crearAnalista, crearBackoffice, crearCorreo, crearRedactor, crearSeguimiento, emailComoTexto } from "./agentes-equipo.ts";
import { abrirBaseDeDatos, crearTiendaApi } from "./tienda-api.ts";

const env = process.env;
const TIENDA_PORT = Number(env.TIENDA_PORT ?? 3100);
const KIPORA_PORT = Number(env.KIPORA_API_PORT ?? 4320);
const tiendaUrl = `http://localhost:${TIENDA_PORT}`;
const kiporaUrl = `http://localhost:${KIPORA_PORT}`;

// ---------- keys: created the first time and kept in .claves.json (never in Git)
const FICHERO = new URL("./.claves.json", import.meta.url);
let claves: { admin: string; widget: string; widgetEquipo: string; secreto: string; entries: ApiKey[] } | undefined;
if (existsSync(FICHERO)) claves = JSON.parse(readFileSync(FICHERO, "utf8"));
if (!claves?.widgetEquipo) {
  const origins = [`http://localhost:${TIENDA_PORT}`, `http://127.0.0.1:${TIENDA_PORT}`];
  const admin = generateApiKey("equipo-tienda");
  const widget = generateApiKey("web-tienda", ["widget"], { agents: ["tienda"], origins });
  // In a real shop the team's page is behind a login; this demo runs only on this PC.
  const widgetEquipo = generateApiKey("web-equipo", ["widget"], { agents: ["backoffice"], origins });
  claves = { admin: admin.key, widget: widget.key, widgetEquipo: widgetEquipo.key, secreto: randomBytes(32).toString("hex"), entries: [admin.entry, widget.entry, widgetEquipo.entry] };
  writeFileSync(FICHERO, JSON.stringify(claves, null, 2));
}
const keys = [...claves.entries];
// For automated checks only: a fixed admin key given from outside.
if (env.TIENDA_ADMIN_KEY) keys.push({ name: "pruebas", hash: hashApiKey(env.TIENDA_ADMIN_KEY), scopes: ["runs:read", "runs:write", "approvals:decide"] });

// ---------- Kipora: the customers' chat, the team, the email assistant and the follow-up workflow
const providers = [openaiCompatible({ id: "local", baseURL: env.KIPORA_OLLAMA_URL ?? "http://localhost:11434/v1" }), ...providersFromEnv(env, { local: [] })];
const tiers = [`local/${env.KIPORA_MODEL ?? "qwen2.5:14b"}`, ...(env.KIPORA_CLOUD_MODELS?.split(",").map((m) => m.trim()).filter(Boolean) ?? [])];
const model = router({ tiers, timeoutMs: 120_000 });
const store = sqliteStore(new URL("./kipora-tienda.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const kipora = new Kipora({
  store, providers,
  agents: [crearAgenteTienda(tiendaUrl, model), crearBackoffice(tiendaUrl, model), crearAnalista(tiendaUrl, model), crearCorreo(tiendaUrl, model), crearRedactor(model)],
  workflows: [crearSeguimiento(tiendaUrl, { espera: env.TIENDA_ESPERA ?? "1m", plazoValoracion: env.TIENDA_PLAZO_VALORACION ?? "10m" })],
});

// ---------- the shop (its own API and database). Its webhooks start Kipora's work.
const db = abrirBaseDeDatos(new URL("./tienda.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const puertoOcupado = (puerto: number) => (err: NodeJS.ErrnoException) => {
  if (err.code !== "EADDRINUSE") throw err;
  console.error(`El puerto ${puerto} ya está en uso: ¿tienes la tienda abierta en otra terminal? Ciérrala (Ctrl+C) y vuelve a intentarlo.`);
  process.exit(1);
};
const tienda = crearTiendaApi(db, {
  kiporaUrl, widgetKey: claves.widget, widgetEquipoKey: claves.widgetEquipo, secreto: claves.secreto, urlPublica: tiendaUrl,
  hooks: {
    // Delivered -> the follow-up workflow starts and sleeps until it is time to write (survives restarts).
    pedidoEntregado: async (pedido) => (await kipora.run("seguimiento", { pedidoId: pedido.id })).id,
    // The customer clicked a rating link -> the waiting workflow wakes up with the mark.
    valoracion: async (pedido, nota) => { if (pedido.seguimientoRef) await kipora.signal(pedido.seguimientoRef, "valoracion", { nota }); },
    // An email arrived -> the email assistant prepares the answer (it waits in the panel for approval).
    emailEntrante: async (mail) => { await kipora.run("correo", emailComoTexto(mail), { resourceId: mail.de, threadId: `email:${mail.de}` }); },
  },
});
serve({ fetch: tienda.fetch, port: TIENDA_PORT, hostname: "127.0.0.1" }).on("error", puertoOcupado(TIENDA_PORT));

const channels: Channel[] = [];
if (env.KIPORA_TELEGRAM_TOKEN && env.KIPORA_TELEGRAM_SECRET) {
  channels.push(telegramChannel({ agent: "tienda", token: env.KIPORA_TELEGRAM_TOKEN, secret: env.KIPORA_TELEGRAM_SECRET }));
}
const kiporaServer = await startServer({ kipora, keys, port: KIPORA_PORT, channels, shutdown: { onClose: () => { store.close(); db.close(); } } });
kiporaServer.on("error", puertoOcupado(KIPORA_PORT));

console.log(`
  La Tienda de Ana ........ ${tiendaUrl}        (chat abajo a la derecha)
  Zona del equipo ......... ${tiendaUrl}/admin    (pedidos, correos, reembolsos, chat del equipo)
  Panel de Kipora ......... ${kiporaUrl}/panel  (clave: "admin" en ${FICHERO.pathname.replace(/^\/([A-Za-z]:)/, "$1")})
  Modelo .................. ${tiers.join(" → ")}${channels.length ? "\n  Telegram ................ " + kiporaUrl + "/channels/telegram" : ""}
`);
