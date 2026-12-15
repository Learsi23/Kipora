/**
 * pnpm ficha:chat [file.json]   Talk to a spec in the terminal (default: clinica-sonrisa.json).
 * Every message is a run of Kipora (in fichas.db), in the same conversation (threadId).
 */
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { Kipora } from "@kipora/core";
import { sqliteStore } from "@kipora/store-sqlite";
import { loadSpec } from "./host.ts";

const file = process.argv[2] ?? "clinica-sonrisa.json";
const { compiled, providers, tiers } = await loadSpec(file);
const store = sqliteStore("fichas.db");
const kipora = new Kipora({ store, providers, agents: [compiled.agent] });
const threadId = `chat:${randomUUID()}`;

console.log(`${compiled.spec.name} · ${tiers.join(" -> ")} · escribe "salir" para terminar\n`);
// Line by line: works typing in the terminal and also with text piped in (a test script).
const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "Tú: " });
let open = true;
rl.on("close", () => { open = false; });
rl.prompt();
for await (const line of rl) {
  const text = line.trim();
  if (text === "salir") break;
  if (text) {
    const r = await kipora.run(compiled.spec.id, text, { threadId });
    console.log(`\n${compiled.spec.name}: ${r.status === "completed" ? r.output : `(${r.status}) ${r.error ?? ""}`}\n`);
  }
  if (open) rl.prompt();
}
rl.close();
store.close();
