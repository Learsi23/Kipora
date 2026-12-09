/**
 * pnpm start: Kipora with the shop's agents on http://localhost:4340
 *   /panel                       Kipora's own panel (key "panel" in kipora-keys.json)
 *   /runs, /approvals, /signals  what the .NET API and the website call
 */
import { readFileSync } from "node:fs";
import { Kipora } from "@kipora/core";
import { providersFromEnv, router } from "@kipora/models";
import { startServer } from "@kipora/server";
import { postgresStore } from "@kipora/store-postgres";
import { createAnalyst, createBackoffice, createCare, createSupport, createWriter } from "./agents.ts";
import { createBotAgents } from "./bots.ts";
import { connectorFromEnv } from "./connectors.ts";
import { createFollowUp } from "./follow-up.ts";
import { shopApi } from "./shop-api.ts";
import { createStaffAgents } from "./staff.ts";

const env = process.env;
const keys = JSON.parse(readFileSync("kipora-keys.json", "utf8"));

// Ollama always; Gemini, OpenAI... when their key is in .env. KIPORA_MODELS: which, in order of preference.
// A model whose provider has no key is skipped (with a warning), so an empty GEMINI_API_KEY just means "local only".
const providers = providersFromEnv(env);
const known = new Set(providers.map((p) => p.id));
const wanted = (env.KIPORA_MODELS ?? "ollama/qwen2.5:14b").split(",").map((m) => m.trim()).filter(Boolean);
const tiers = wanted.filter((m) => known.has(m.split("/")[0]!));
for (const m of wanted.filter((x) => !tiers.includes(x))) console.warn(`Skipping ${m}: no key for "${m.split("/")[0]}" in agents/.env`);
if (!tiers.length) throw new Error("No usable model in KIPORA_MODELS");
const model = router({ tiers, timeoutMs: 120_000 });

const api = shopApi(env.SHOP_API_URL ?? "http://localhost:5290", env.SHOP_API_KEY!);
// The customer bots talk to the shop through a connector (Tiendaza, WooCommerce or Shopify: SHOP_CONNECTOR).
const shop = connectorFromEnv(env, api);
const agents = [...createBotAgents(shop, api, model), ...createStaffAgents(api, model), createSupport(api, model), createAnalyst(api, model, async (runId) => (await kipora.events(runId)).find((e) => e.type === "run.started")?.payload?.input), createBackoffice(api, model), createWriter(model), createCare(api, model)];
const workflows = [createFollowUp(api, { delay: env.FOLLOW_UP_DELAY ?? "3d", reviewWait: env.FOLLOW_UP_REVIEW_WAIT ?? "7d" })];

// Runs, the signed ledger, approvals, sleeping workflows: in Postgres, so they survive restarts.
// startServer also starts the scheduler that wakes sleeping workflows on time.
const store = postgresStore(env.KIPORA_DATABASE_URL!);
const kipora = new Kipora({ store, providers, agents, workflows });

await startServer({ kipora, keys: keys.entries, port: 4340, shutdown: { onClose: () => store.close() } });
console.log(`Kipora on http://localhost:4340/panel · models: ${tiers.join(" -> ")} · shop: ${shop.name}`);
