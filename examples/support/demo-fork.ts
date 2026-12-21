/**
 * REAL demo of timeline() and fork(): run a conversation with a local model, then rewind it to the
 * start and let another model try the same conversation.
 *
 *   pnpm demo:fork
 *   pnpm demo:fork "gemini/gemini-3.5-flash" "Hej, var är min order 1234?"
 *
 * Needs Ollama with qwen2.5:14b (or KIPORA_MODEL), and the key of the second model in .env (GEMINI_API_KEY...).
 */
import { Kipora } from "@kipora/core";
import { router } from "@kipora/models";
import { MemoryStore } from "@kipora/ledger";
import { createSupportAgent } from "./agent.ts";
import { configureModels } from "./models.ts";

const other = process.argv[2] ?? "gemini/gemini-3.5-flash";
const question = process.argv[3] ?? "Hej! Var är min order 1234? Den skulle ha kommit i fredags.";
const { providers, tiers } = configureModels();
const k = new Kipora({ store: new MemoryStore(), providers, agents: [createSupportAgent(router({ tiers: [tiers[0]!], timeoutMs: 120_000 }))] });

const line = (s = "") => console.log(s);
const answer = (text?: string) => (text ?? "").replace(/\s+/g, " ").trim();

line(`\n=== 1. The conversation, with ${tiers[0]} (on this PC) ===`);
line(`  Customer: ${question}`);
const first = await k.run("support", question);
line(`  Answer:   ${answer(first.output as string)}`);

line("\n=== 2. The timeline: every step, from the ledger ===");
const timeline = await k.timeline(first.id);
for (const s of timeline.steps) line(`  ${String(s.seq).padStart(2)}. ${s.forkable ? "◆" : " "} ${s.title}`);
line("  ◆ = a point the conversation can be rewound to");

// Rewind to step 1: the customer's message is there, nothing else. The second model decides everything again.
const start = timeline.steps[0]!;
const toolsOf = async (id: string) => (await k.events(id)).filter((e) => e.type === "tool.called").map((e) => e.payload.tool as string);
line(`  Tools used: ${(await toolsOf(first.id)).join(", ")}`);

line(`\n=== 3. Rewind to step ${start.seq} and try again with ${other} ===`);
const fork = await k.fork(first.id, { atSeq: start.seq, model: other, label: "other-model" });
line(`  Status:   ${fork.status}${fork.error ? ` · ${fork.error}` : ""}`);
line(`  Answer:   ${answer(fork.output as string)}`);
line(`  Tools used: ${(await toolsOf(fork.id)).join(", ")}`);

line("\n=== 4. Both runs stay in the ledger ===");
line(`  Hash chain, original: ${(await k.verify(first.id)).ok ? "✔ intact" : "✘ broken"} · fork: ${(await k.verify(fork.id)).ok ? "✔ intact" : "✘ broken"}`);
