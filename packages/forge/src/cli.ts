/**
 * pnpm forge check <forge.json>
 *   Runs every check and prints what Forge decided.
 *
 * pnpm forge generate <forge.json> --out <folder> [--base <boilerplate folder>] [--dry-run] [--no-migration] [--verify]
 *   Creates the project (from your boilerplate, or the built-in template, the first time) or updates it, adds a database
 *   migration when something changed, and with --verify builds it and runs its tests.
 *
 * pnpm forge setup <project folder> [--reset]
 *   Asks for the administrator's email and password and saves them, with a new signing key, in
 *   .NET's user secrets of the generated API: what it needs before its first start.
 *
 * pnpm forge assist <description.txt | "text"> [--base forge.json] [--model provider/model] [--save new.json] [--exam reference.json]
 *   The assistant drafts (or changes) a forge.json from a description in your own words.
 *
 * pnpm forge agent --api http://localhost:5080 ["question"] [--model provider/model] [--writes] [--deletes]
 *   An agent that answers with the API's data, using its OpenAPI document. The key goes in FORGE_API_KEY.
 *   Without a question it is a conversation (type "exit" to end). Changes ask you first.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Kipora } from "@kipora/core";
import { MemoryStore } from "@kipora/ledger";
import { providersFromEnv, router } from "@kipora/models";
import { forgeAssistant, forgeContext, FORGE_ASSISTANT, type ForgeProposal } from "./assistant.ts";
import { createInterface } from "node:readline/promises";
import { examForge } from "./exam.ts";
import { apiAgent, apiOperations } from "./openapi.ts";
import type { ForgeInput } from "./schema.ts";
import type { ForgeIssue, ForgeProject } from "./resolve.ts";
import type { Pack } from "./pack.ts";
import { checkForge, runForge } from "./run.ts";
import { setup } from "./setup.ts";

function printIssues(issues: ForgeIssue[]) {
  for (const i of issues) {
    console.log(`${i.severity === "error" ? "ERROR  " : "WARNING"} ${i.code.padEnd(24)} ${i.path}\n        ${i.message}`);
  }
}

function load(file: string | undefined): { project: ForgeProject; pack: Pack } {
  if (!file) {
    console.error("Give the forge.json file.");
    process.exit(2);
  }
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    console.error(`Cannot read ${file}: ${(error as Error).message}`);
    process.exit(2);
  }
  const { project, pack, issues, ok } = checkForge(input);
  printIssues(issues);
  if (!ok) {
    console.log(`\n${issues.filter((i) => i.severity === "error").length} error(s): nothing can be generated until they are fixed.`);
    process.exit(1);
  }
  return { project: project!, pack: pack! };
}

function describe(project: ForgeProject) {
  console.log(`\n${project.namespace} (${project.template}, ${project.database})`);
  console.log(`Roles: ${project.roles.map((r) => r.name).join(", ")}`);
  console.log(`Policies: ${project.policies.map((p) => `${p.name} = ${p.roles.join(" + ")}`).join(", ")}`);
  for (const m of project.modules) console.log(`Module ${m.name}${m.uses.length ? ` (uses ${m.uses.join(", ")})` : ""}`);
  for (const e of project.entities) {
    const access = (a: (typeof e.access)["read"]) => a.kind === "policy" ? a.policy : a.kind;
    console.log(`\n  ${e.name}  ->  table ${e.table}, ${e.route}${e.personalData ? "  [personal data]" : ""}`);
    console.log(`    read: ${access(e.access.read)}, write: ${access(e.access.write)}, delete: ${access(e.access.delete)}`);
    for (const f of e.fields) {
      const notes = [
        f.required ? "required" : "",
        f.maxLength ? `max ${f.maxLength}` : "",
        f.precision ? `(${f.precision.join(",")})` : "",
        f.unique ? "unique" : "",
        f.defaultValue ? `= ${f.defaultValue}` : "",
        f.inRequest ? "" : `set by ${f.setBy === "user" ? "code" : f.setBy}`,
        f.personal ? "personal" : "",
      ].filter(Boolean).join(", ");
      console.log(`    ${f.name.padEnd(24)} ${(f.csType + (f.nullable ? "?" : "")).padEnd(16)} ${notes}`);
    }
    for (const r of e.relations) {
      console.log(`    ${r.foreignKey.padEnd(24)} ${("Guid" + (r.required ? "" : "?")).padEnd(16)} -> ${r.target}, on delete ${r.onDelete}`);
    }
    for (const c of e.collections) console.log(`    ${c.name.padEnd(24)} ${"list".padEnd(16)} of ${c.entity}`);
  }
}

/** The model when --model is not given: KIPORA_FORGE_MODEL, else the first of KIPORA_CREATOR_MODELS or KIPORA_MODELS (the .env of Studio). */
function defaultModel(): string {
  const env = process.env;
  const first = (list: string | undefined) => list?.split(",").map((x) => x.trim()).find(Boolean);
  return env.KIPORA_FORGE_MODEL || first(env.KIPORA_CREATOR_MODELS) || first(env.KIPORA_MODELS) || "ollama/qwen2.5:14b";
}

/** The boilerplate of a template from KIPORA_FORGE_BASES ("lear-api=C:/folder;other=D:/folder"), as Studio reads it. */
function baseFromEnv(template: string): string | undefined {
  for (const part of (process.env.KIPORA_FORGE_BASES ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === template) return part.slice(i + 1).trim() || undefined;
  }
  return undefined;
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function generate(args: string[]) {
  const file = args[0];
  const { project } = load(file); // prints the issues, stops on errors
  if (!option(args, "--out")) {
    console.error("Give the project folder with --out.");
    process.exit(2);
  }
  const inputText = readFileSync(file!, "utf8");
  const base = option(args, "--base") ?? baseFromEnv(project.template);
  const r = await runForge({
    input: JSON.parse(inputText),
    inputText,
    outDir: option(args, "--out")!,
    ...(base ? { baseDir: base } : {}),
    dryRun: args.includes("--dry-run"),
    migration: !args.includes("--no-migration"),
    verify: args.includes("--verify"),
    log: (line) => console.log(line),
  });

  const counts: Record<string, number> = {};
  for (const c of r.changes) counts[c.action] = (counts[c.action] ?? 0) + 1;
  if (r.changes.length) console.log(`\n${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}`);
  for (const c of r.changes) {
    if (c.action !== "unchanged") console.log(`  ${c.action.padEnd(9)} ${c.path}${c.reason ? `  (${c.reason})` : ""}`);
  }
  if (r.migration?.output) console.log(r.migration.output);
  if (r.verify) console.log(r.verify.output);
  if (r.message) console.log(`\n${r.message}`);
  if (!r.ok) process.exit(r.stage === "base" ? 2 : 1);
  if (r.verify?.ok) console.log("\nBuild and tests: OK.");
  if (r.created && !args.includes("--dry-run")) {
    const out = option(args, "--out")!;
    console.log(`\nNext (the project's README.md explains each step):\n  npx kipora forge setup ${out}\n  cd ${out}\n  docker compose up -d --wait\n  dotnet run --project src/${project.project}.Api`);
  }
  if (r.conflicts) {
    console.log("\nSome files were left as they are (conflicts above).");
    process.exit(3);
  }
}

/** pnpm forge assist <description.txt | "text"> [--base forge.json] [--model ollama/qwen2.5:14b] [--save new.json] [--exam reference.json] */
async function assist(args: string[]) {
  const what = args[0];
  if (!what) {
    console.error("Give a description: a .txt file or the text in quotes.");
    process.exit(2);
  }
  const message = existsSync(what) ? readFileSync(what, "utf8") : what;
  const basePath = option(args, "--base");
  const base = basePath ? JSON.parse(readFileSync(basePath, "utf8")) as ForgeInput : undefined;
  const modelId = option(args, "--model") ?? defaultModel();

  let proposal: ForgeProposal | undefined;
  const kipora = new Kipora({ store: new MemoryStore(), providers: providersFromEnv(process.env), agents: [] });
  try {
    kipora.registerAgent(forgeAssistant({
      model: router({ tiers: [modelId], timeoutMs: 600_000 }),
      session: () => (base ? { base } : {}),
      onProposal: (_runId, p) => { proposal = p; },
    }));
  } catch (err) {
    console.error(`${(err as Error).message}. A cloud model needs its key in the environment (GEMINI_API_KEY, OPENAI_API_KEY...); Ollama needs nothing.`);
    process.exit(2);
  }
  console.log(`Asking ${modelId}...`);
  const started = Date.now();
  const r = await kipora.run(FORGE_ASSISTANT, message, { threadId: "forge-cli", context: forgeContext(base) });
  console.log(`(${Math.round((Date.now() - started) / 1000)} s, ${r.status})\n`);
  if (typeof r.output === "string") console.log(r.output, "\n");
  if (!proposal) {
    console.error(`No valid schema was proposed${r.error ? `: ${r.error}` : ""}.`);
    console.error(`Small local models often fail with a whole design. Try a bigger one (--model ollama/qwen2.5-coder:32b) or a cloud model (--model gemini/gemini-2.5-flash, with its key in .env).`);
    process.exit(1);
  }
  for (const w of proposal.warnings) console.log(`WARNING ${w.code}: ${w.message}`);
  for (const c of proposal.changes) console.log(`CHANGE  ${JSON.stringify(c)}`);
  const save = option(args, "--save");
  if (save) {
    writeFileSync(save, JSON.stringify(proposal.input, null, 2) + "\n");
    console.log(`Saved ${save}.`);
  } else {
    console.log(JSON.stringify(proposal.input, null, 2));
  }

  const examPath = option(args, "--exam");
  if (examPath) {
    const reference = checkForge(JSON.parse(readFileSync(examPath, "utf8"))).project!;
    const exam = examForge(checkForge(proposal.input).project!, reference);
    const t = exam.totals;
    console.log(`\nEXAM against ${examPath}: ${exam.score}/100`);
    console.log(`  entities ${t.entities[0]}/${t.entities[1]}, fields ${t.fields[0]}/${t.fields[1]} (same kind ${t.sameKind[0]}/${t.sameKind[1]}), relations ${t.relations[0]}/${t.relations[1]}`);
    for (const e of exam.entities) {
      const missing = e.fields.filter((f) => !f.matched).map((f) => f.field);
      const kinds = e.fields.filter((f) => f.matched && !f.sameKind).map((f) => `${f.field} ${f.kind}->${f.candidateKind}`);
      const rels = e.relations.filter((x) => !x.matched).map((x) => x.target);
      console.log(`  ${e.entity}${e.matched && e.matched !== e.entity ? ` (as ${e.matched})` : ""}${e.matched ? "" : ": MISSING"}`);
      if (missing.length) console.log(`    missing fields: ${missing.join(", ")}`);
      if (kinds.length) console.log(`    other kind: ${kinds.join(", ")}`);
      if (rels.length) console.log(`    missing relations: ${rels.join(", ")}`);
      if (e.extra.length) console.log(`    extra fields: ${e.extra.join(", ")}`);
    }
    if (exam.extraEntities.length) console.log(`  extra entities: ${exam.extraEntities.join(", ")}`);
  }
}

/** pnpm forge agent --api <url> ["question"] [--model provider/model] [--writes] [--deletes] */
async function apiChat(args: string[]) {
  const api = option(args, "--api");
  if (!api) {
    console.error("Give the API's address: --api http://localhost:5080");
    process.exit(2);
  }
  const apiKey = process.env.FORGE_API_KEY;
  if (!apiKey) console.log("FORGE_API_KEY is empty: the API will only answer what is public.");
  const valued = new Set(["--api", "--model"]);
  const question = args.filter((a, i) => !a.startsWith("--") && !valued.has(args[i - 1] ?? "")).join(" ").trim();
  const modelId = option(args, "--model") ?? defaultModel();

  let doc: Record<string, unknown>;
  try {
    const res = await fetch(`${api.replace(/\/+$/, "")}/openapi/v1.json`);
    if (!res.ok) throw new Error(`answered ${res.status}`);
    doc = await res.json() as Record<string, unknown>;
  } catch (err) {
    console.error(`Cannot read ${api}/openapi/v1.json (${(err as Error).message}). Is the API running, in Development?`);
    process.exit(2);
  }
  const include = (op: { path: string }) => !op.path.startsWith("/api/api-keys") && !op.path.startsWith("/api/auth");
  const ops = apiOperations(doc).filter(include);
  const writes = args.includes("--writes");
  const deletes = args.includes("--deletes");
  const allowed = ops.filter((o) => o.method === "get" || (writes && o.method !== "delete") || (deletes && o.method === "delete"));
  console.log(`${allowed.length} operations: ${allowed.map((o) => o.name).join(", ")}`);

  const kipora = new Kipora({ store: new MemoryStore(), providers: providersFromEnv(process.env), agents: [] });
  try {
    kipora.registerAgent(apiAgent(doc, {
      name: "forge-api", baseUrl: api, apiKey, model: router({ tiers: [modelId], timeoutMs: 300_000 }),
      include: (op) => include(op) && (op.method === "get" || (writes && op.method !== "delete") || (deletes && op.method === "delete")),
      allowDelete: deletes,
    }));
  } catch (err) {
    console.error(`${(err as Error).message}. A cloud model needs its key in the environment; Ollama needs nothing.`);
    process.exit(2);
  }

  // Lines are queued, so answers piped in (printf "y\n" | ...) also work. When the input ends,
  // every pending question gets "nothing": a change is then refused, never allowed.
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const lines: string[] = [];
  const waiting: Array<(line: string | undefined) => void> = [];
  let closed = false;
  rl.on("line", (line) => {
    const next = waiting.shift();
    if (next) next(line);
    else lines.push(line);
  });
  rl.on("close", () => {
    closed = true;
    for (const next of waiting.splice(0)) next(undefined);
  });
  const askLine = (prompt: string): Promise<string | undefined> => {
    process.stdout.write(prompt);
    if (lines.length) return Promise.resolve(lines.shift());
    if (closed) return Promise.resolve(undefined);
    return new Promise((resolve) => waiting.push(resolve));
  };
  const threadId = `cli-${Date.now()}`;
  const ask = async (text: string) => {
    let r = await kipora.run("forge-api", text, { threadId });
    while (r.status === "paused" && r.pause?.reason === "approval_required") {
      console.log(`\nThe agent wants to call ${r.pause.tool} with:\n${JSON.stringify(r.pause.args, null, 2)}`);
      const yes = /^(y|yes|s|si|sí)$/i.test(((await askLine("Allow it? (y/n) ")) ?? "").trim());
      r = await kipora.decide(r.id, r.pause.stepKey, { approved: yes, by: "cli" });
    }
    console.log(r.status === "completed" ? `\n${String(r.output)}\n` : `\n(${r.status}) ${r.error ?? ""}\n`);
  };
  if (question) {
    await ask(question);
  } else {
    for (;;) {
      const text = ((await askLine("> ")) ?? "").trim();
      if (!text || text === "exit") break;
      await ask(text);
    }
  }
  rl.close();
}

const [command, ...rest] = process.argv.slice(2);
if (command === "check") {
  const { project } = load(rest[0]);
  describe(project);
} else if (command === "generate") {
  await generate(rest);
} else if (command === "assist") {
  await assist(rest);
} else if (command === "agent") {
  await apiChat(rest);
} else if (command === "setup") {
  process.exit(await setup(rest));
} else {
  console.log("Usage (npx kipora forge ... in your folder, pnpm forge ... in the Kipora repo):\n  kipora forge check <forge.json>\n  kipora forge generate <forge.json> --out <folder> [--base <boilerplate>] [--dry-run] [--no-migration] [--verify]\n  kipora forge setup <project folder> [--reset]\n  kipora forge assist <description.txt | \"text\"> [--base forge.json] [--model provider/model] [--save new.json] [--exam reference.json]\n  kipora forge agent --api <url> [\"question\"] [--model provider/model] [--writes] [--deletes]   (key in FORGE_API_KEY)");
  process.exit(command ? 2 : 0);
}

