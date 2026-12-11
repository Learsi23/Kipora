/**
 * initStudio(): prepares a folder for Kipora (data folder, key, .env).
 * startStudio(): starts the whole server: Kipora's API, its panel, the widget and Studio.
 *
 * Everything lives in one data folder (default "kipora-data"):
 *   kipora.db    the ledger: every conversation and every step, signed in a chain
 *   studio.db    the agents' specs (draft and published) and the inbox
 *   vectors.db   the documents of the knowledge blocks, as vectors
 *   keys.json    the API keys (only their hashes)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Kipora } from "@kipora/core";
import { openaiEmbedder, providersFromEnv, router } from "@kipora/models";
import { generateApiKey, startServer, type ApiKey } from "@kipora/server";
import { sqliteStore, sqliteVectorStore } from "@kipora/store-sqlite";
import { ForgeStudio } from "./forge.ts";
import { StudioRuntime } from "./runtime.ts";
import { studioRoutes } from "./routes.ts";
import { StudioStore } from "./store.ts";
import { loadTemplate } from "./templates.ts";
import { WebhookSender } from "./webhooks.ts";

export const DEFAULT_DIR = "kipora-data";
export const DEFAULT_PORT = 4400;

const ENV_TEMPLATE = `# Kipora: which AI models to use, in order of preference.
# The first one answers; if it fails (or has no key), the next one.
KIPORA_MODELS=ollama/qwen2.5:14b
# With Gemini first (its free tier only with test data):
# KIPORA_MODELS=gemini/gemini-2.5-flash,ollama/qwen2.5:14b
GEMINI_API_KEY=

# The model of the creator assistant (Studio > "Create with the assistant"). Empty: the same as above.
# KIPORA_CREATOR_MODELS=gemini/gemini-2.5-flash
KIPORA_CREATOR_MODELS=

# Kipora Forge (the Projects tab): the ONLY folder where Studio may create projects,
# and your boilerplates, as template=folder separated by ";". Empty: Projects is off.
# KIPORA_FORGE_ROOT=C:/Source/NewApps
# KIPORA_FORGE_BASES=lear-api=C:/Source/MyProjects/Kundkollen
KIPORA_FORGE_ROOT=
KIPORA_FORGE_BASES=

# The Ollama model that reads the documents of the knowledge blocks.
KIPORA_EMBED_MODEL=all-minilm
`;

export interface InitResult {
  dir: string;
  /** The admin key, only when it was created now (it is shown once). */
  adminKey?: string;
  createdEnv: boolean;
}

/** Creates what is missing; never overwrites. Safe to run twice. */
export function initStudio(o: { dir?: string; cwd?: string } = {}): InitResult {
  const cwd = o.cwd ?? process.cwd();
  const dir = join(cwd, o.dir ?? DEFAULT_DIR);
  mkdirSync(dir, { recursive: true });

  let adminKey: string | undefined;
  const keysFile = join(dir, "keys.json");
  if (!existsSync(keysFile)) {
    const admin = generateApiKey("admin", ["studio", "runs:read", "runs:write", "approvals:decide"]);
    adminKey = admin.key;
    writeFileSync(keysFile, JSON.stringify({ entries: [admin.entry] }, null, 2));
    // On your own computer it is handy to keep it; on a server, copy it somewhere safe and delete this file.
    writeFileSync(join(dir, "admin-key.txt"), `${admin.key}\n`);
  }

  const envFile = join(cwd, ".env");
  const createdEnv = !existsSync(envFile);
  if (createdEnv) writeFileSync(envFile, ENV_TEMPLATE);

  // A first agent to look at (a draft: it does not answer anyone until you publish it).
  const store = new StudioStore(join(dir, "studio.db"));
  if (!store.list().length) store.create("clinica-sonrisa", loadTemplate("clinica-sonrisa"));
  store.close();

  return { dir, ...(adminKey ? { adminKey } : {}), createdEnv };
}

export function readKeys(dir: string): ApiKey[] {
  return JSON.parse(readFileSync(join(dir, "keys.json"), "utf8")).entries;
}

/** Adds a key to keys.json (the server reads it at start: restart it). */
export function addKey(dir: string, entry: ApiKey): void {
  const file = join(dir, "keys.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (data.entries.some((e: ApiKey) => e.name === entry.name)) throw new Error(`A key named "${entry.name}" already exists`);
  data.entries.push(entry);
  writeFileSync(file, JSON.stringify(data, null, 2));
}

/** "lear-api=C:/Source/MyProjects/Kundkollen;other=..." -> { "lear-api": "C:/Source/..." }. */
export function parseBases(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.split(";").map((x) => x.trim()).filter(Boolean)) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export interface StartOptions {
  cwd?: string;
  dir?: string;
  port?: number;
  /** Default "127.0.0.1" (only this computer). In a container: "0.0.0.0", behind HTTPS. */
  hostname?: string;
  env?: Record<string, string | undefined>;
}

export async function startStudio(o: StartOptions = {}) {
  const env = o.env ?? process.env;
  const dir = join(o.cwd ?? process.cwd(), o.dir ?? DEFAULT_DIR);
  if (!existsSync(join(dir, "keys.json"))) throw new Error(`${dir} is not ready: run "npx kipora init" first`);

  // Models: KIPORA_MODELS in order; a model whose provider has no key is skipped.
  const providers = providersFromEnv(env);
  const known = new Set(providers.map((p) => p.id));
  const usable = (list: string, name: string) => {
    const want = list.split(",").map((m) => m.trim()).filter(Boolean);
    const ok = want.filter((m) => known.has(m.split("/")[0]!));
    for (const m of want.filter((x) => !ok.includes(x))) console.warn(`Skipping ${m} (${name}): no key for "${m.split("/")[0]}" in .env`);
    return ok;
  };
  const tiers = usable(env.KIPORA_MODELS ?? "ollama/qwen2.5:14b", "KIPORA_MODELS");
  if (!tiers.length) throw new Error("No usable model in KIPORA_MODELS (.env)");
  const model = router({ tiers, timeoutMs: 120_000 });
  // The creator assistant writes whole specs: a bigger model helps. Default: the same models.
  const creatorTiers = env.KIPORA_CREATOR_MODELS ? usable(env.KIPORA_CREATOR_MODELS, "KIPORA_CREATOR_MODELS") : [];
  const creatorModel = creatorTiers.length ? router({ tiers: creatorTiers, timeoutMs: 240_000 }) : router({ tiers, timeoutMs: 240_000 });
  const embedModel = env.KIPORA_EMBED_MODEL ?? "all-minilm";
  const embedder = openaiEmbedder({ id: "ollama", baseURL: env.OLLAMA_URL ?? "http://localhost:11434/v1", model: embedModel });

  const ledger = sqliteStore(join(dir, "kipora.db"));
  const vectors = sqliteVectorStore(join(dir, "vectors.db"));
  const store = new StudioStore(join(dir, "studio.db"));
  const kipora = new Kipora({ store: ledger, providers, agents: [] });
  const runtime = new StudioRuntime({ kipora, store, model, creatorModel, embedder, vectors });
  const loaded = await runtime.loadPublished();
  // Kipora Forge: only when a folder for the projects is configured.
  const forge = env.KIPORA_FORGE_ROOT
    ? new ForgeStudio({ kipora, store, model: creatorModel, root: env.KIPORA_FORGE_ROOT, bases: parseBases(env.KIPORA_FORGE_BASES ?? "") })
    : undefined;
  // The notices to your systems (webhooks): it starts now and also sends what was pending from before.
  const sender = new WebhookSender(store);

  const server = await startServer({
    kipora,
    keys: readKeys(dir),
    port: o.port ?? DEFAULT_PORT,
    hostname: o.hostname ?? "127.0.0.1",
    // Knowledge documents can be long.
    maxBodyBytes: 2_000_000,
    routes: studioRoutes(runtime, { models: tiers, creatorModels: creatorModel.tiers, embedder: `ollama/${embedModel}` }, forge),
    shutdown: {
      onClose: async () => {
        await sender.stop();
        store.close();
        ledger.close();
      },
    },
  });
  sender.start();
  return { server, port: server.kipora!.port, kipora, runtime, forge, sender, models: tiers, loaded, dir };
}
