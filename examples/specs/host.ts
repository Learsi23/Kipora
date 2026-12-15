/**
 * The "host": the program that runs a spec. It gives the spec what it cannot have by itself:
 * a model, an embedder for its documents, and a place where collected requests and handoffs go.
 * Here that place is a file (solicitudes.json); in Studio it will be the inbox, an email or your CRM.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { MemoryVectorStore } from "@kipora/ledger";
import { openaiEmbedder, providersFromEnv, router } from "@kipora/models";
import { compileSpec, parseSpec } from "@kipora/spec";

const OUT = "solicitudes.json";

function save(entry: Record<string, unknown>) {
  const all = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : [];
  // The same call retried has the same key: it is saved once.
  if (!all.some((e: { key?: string }) => e.key === entry.key)) all.push({ ...entry, at: new Date().toISOString() });
  writeFileSync(OUT, JSON.stringify(all, null, 2));
}

export async function loadSpec(file: string, env: Record<string, string | undefined> = process.env) {
  const parsed = parseSpec(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.ok) throw new Error(`The spec ${file} has errors:\n  ${parsed.errors.join("\n  ")}`);

  const providers = providersFromEnv(env);
  const known = new Set(providers.map((p) => p.id));
  const tiers = (env.KIPORA_MODELS ?? "ollama/qwen2.5:14b").split(",").map((m) => m.trim()).filter((m) => known.has(m.split("/")[0]!));
  if (!tiers.length) throw new Error("No usable model in KIPORA_MODELS");

  const compiled = compileSpec(parsed.spec, {
    model: router({ tiers, timeoutMs: 120_000 }),
    embedder: openaiEmbedder({ id: "ollama", baseURL: "http://localhost:11434/v1", model: env.KIPORA_EMBED_MODEL ?? "all-minilm" }),
    vectors: new MemoryVectorStore(),
    onCollect: (r) => {
      const reference = "SOL-" + createHash("sha256").update(r.key).digest("hex").slice(0, 6).toUpperCase();
      save({ type: "solicitud", reference, ...r });
      return { reference };
    },
    onHandoff: (h) => save({ type: "equipo", ...h }),
  });
  await compiled.ingest();
  return { compiled, providers, tiers };
}
