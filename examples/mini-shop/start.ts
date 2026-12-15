/**
 * Starts the whole example with one command:  pnpm mini-shop
 *
 *   http://localhost:3100          the shop, with the chat in the corner
 *   http://localhost:3100/admin    the team: orders, emails sent, refunds, incidents... and the team's assistant
 *   http://localhost:4320/panel    Kipora's panel: approve refunds/answers, see every run, costs
 *
 * Model: Ollama on this PC (KIPORA_MODEL, default qwen2.5:14b). Cloud models only if you list them in
 * KIPORA_CLOUD_MODELS (.env). With KIPORA_TELEGRAM_TOKEN + KIPORA_TELEGRAM_SECRET it also answers on Telegram.
 * Follow-up after delivery: SHOP_WAIT (default 1m here, "3d" in a real shop) and SHOP_RATING_DEADLINE (default 10m).
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { Kipora } from "@kipora/core";
import { openaiCompatible, providersFromEnv, router } from "@kipora/models";
import { generateApiKey, hashApiKey, startServer, telegramChannel, type ApiKey, type Channel } from "@kipora/server";
import { sqliteStore } from "@kipora/store-sqlite";
import { createShopAgent } from "./shop-agent.ts";
import { createAnalyst, createBackoffice, createFollowUp, createMail, createWriter, emailAsText } from "./team-agents.ts";
import { createShopApi, openDatabase } from "./shop-api.ts";

const env = process.env;
const SHOP_PORT = Number(env.SHOP_PORT ?? 3100);
const KIPORA_PORT = Number(env.KIPORA_API_PORT ?? 4320);
const shopUrl = `http://localhost:${SHOP_PORT}`;
const kiporaUrl = `http://localhost:${KIPORA_PORT}`;

// ---------- keys: created the first time and kept in .keys.json (never in Git)
const FILE = new URL("./.keys.json", import.meta.url);
let saved: { admin: string; widget: string; teamWidget: string; secret: string; entries: ApiKey[] } | undefined;
if (existsSync(FILE)) saved = JSON.parse(readFileSync(FILE, "utf8"));
if (!saved?.teamWidget) {
  const origins = [`http://localhost:${SHOP_PORT}`, `http://127.0.0.1:${SHOP_PORT}`];
  const admin = generateApiKey("shop-team");
  const widget = generateApiKey("shop-web", ["widget"], { agents: ["shop"], origins });
  // In a real shop the team's page is behind a login; this demo runs only on this PC.
  const teamWidget = generateApiKey("team-web", ["widget"], { agents: ["backoffice"], origins });
  saved = { admin: admin.key, widget: widget.key, teamWidget: teamWidget.key, secret: randomBytes(32).toString("hex"), entries: [admin.entry, widget.entry, teamWidget.entry] };
  writeFileSync(FILE, JSON.stringify(saved, null, 2));
}
const keys = [...saved.entries];
// For automated checks only: a fixed admin key given from outside.
if (env.SHOP_ADMIN_KEY) keys.push({ name: "checks", hash: hashApiKey(env.SHOP_ADMIN_KEY), scopes: ["runs:read", "runs:write", "approvals:decide"] });

// ---------- Kipora: the customers' chat, the team, the email assistant and the follow-up workflow
const providers = [openaiCompatible({ id: "local", baseURL: env.KIPORA_OLLAMA_URL ?? "http://localhost:11434/v1" }), ...providersFromEnv(env, { local: [] })];
const tiers = [`local/${env.KIPORA_MODEL ?? "qwen2.5:14b"}`, ...(env.KIPORA_CLOUD_MODELS?.split(",").map((m) => m.trim()).filter(Boolean) ?? [])];
const model = router({ tiers, timeoutMs: 120_000 });
const store = sqliteStore(new URL("./kipora-shop.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const kipora = new Kipora({
  store, providers,
  agents: [createShopAgent(shopUrl, model), createBackoffice(shopUrl, model), createAnalyst(shopUrl, model), createMail(shopUrl, model), createWriter(model)],
  workflows: [createFollowUp(shopUrl, { wait: env.SHOP_WAIT ?? "1m", ratingDeadline: env.SHOP_RATING_DEADLINE ?? "10m" })],
});

// ---------- the shop (its own API and database). Its webhooks start Kipora's work.
const db = openDatabase(new URL("./shop.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const portInUse = (port: number) => (err: NodeJS.ErrnoException) => {
  if (err.code !== "EADDRINUSE") throw err;
  console.error(`Port ${port} is already in use: is the shop open in another terminal? Close it (Ctrl+C) and try again.`);
  process.exit(1);
};
const shop = createShopApi(db, {
  kiporaUrl, widgetKey: saved.widget, teamWidgetKey: saved.teamWidget, secret: saved.secret, publicUrl: shopUrl,
  hooks: {
    // Delivered -> the follow-up workflow starts and sleeps until it is time to write (survives restarts).
    orderDelivered: async (order) => (await kipora.run("follow_up", { orderId: order.id })).id,
    // The customer clicked a rating link -> the waiting workflow wakes up with the score.
    rating: async (order, score) => { if (order.followUpRef) await kipora.signal(order.followUpRef, "rating", { score }); },
    // An email arrived -> the email assistant prepares the answer (it waits in the panel for approval).
    incomingEmail: async (mail) => { await kipora.run("mail", emailAsText(mail), { resourceId: mail.from, threadId: `email:${mail.from}` }); },
  },
});
serve({ fetch: shop.fetch, port: SHOP_PORT, hostname: "127.0.0.1" }).on("error", portInUse(SHOP_PORT));

const channels: Channel[] = [];
if (env.KIPORA_TELEGRAM_TOKEN && env.KIPORA_TELEGRAM_SECRET) {
  channels.push(telegramChannel({ agent: "shop", token: env.KIPORA_TELEGRAM_TOKEN, secret: env.KIPORA_TELEGRAM_SECRET }));
}
const kiporaServer = await startServer({ kipora, keys, port: KIPORA_PORT, channels, shutdown: { onClose: () => { store.close(); db.close(); } } });
kiporaServer.on("error", portInUse(KIPORA_PORT));

console.log(`
  Ana's Shop .............. ${shopUrl}        (chat at the bottom right)
  Team area ............... ${shopUrl}/admin    (orders, emails, refunds, the team's chat)
  Kipora panel ............ ${kiporaUrl}/panel  (key: "admin" in ${FILE.pathname.replace(/^\/([A-Za-z]:)/, "$1")})
  Model ................... ${tiers.join(" → ")}${channels.length ? "\n  Telegram ................ " + kiporaUrl + "/channels/telegram" : ""}
`);
