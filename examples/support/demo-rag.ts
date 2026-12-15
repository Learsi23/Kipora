/**
 * Memory and RAG demo: conversations (threads), a knowledge base and per-customer memory.
 *
 *   pnpm demo:rag            offline (simulated embeddings and model)
 *   pnpm demo:rag --ollama   real: embeddings and qwen2.5:14b in Ollama
 *
 * With --ollama the embedding model comes from KIPORA_EMBED_MODEL (default all-minilm, which is small and
 * trained mostly on English; for other languages use a multilingual one, e.g. bge-m3).
 */
import { Kipora, agent, knowledgeBase, rememberTool, type RunResult } from "@kipora/core";
import { callTool, mockEmbedder, mockProvider, openaiCompatible, openaiEmbedder, router, say, type Embedder } from "@kipora/models";
import { SqliteStore, SqliteVectorStore } from "@kipora/store-sqlite";

const real = process.argv.includes("--ollama");
const OLLAMA = "http://localhost:11434/v1";
const embedder: Embedder = real
  ? openaiEmbedder({ baseURL: OLLAMA, model: process.env.KIPORA_EMBED_MODEL ?? "all-minilm", id: "ollama" })
  : mockEmbedder();
const model = real
  ? openaiCompatible({ id: "local", baseURL: OLLAMA, local: true })
  : mockProvider({
      id: "local", local: true,
      script: [
        say("You have 30 days from delivery to return them, with the receipt."),
        say("Without a receipt we cannot accept the return, sorry."),
        callTool("remember", { fact: "Wants order notifications by WhatsApp, not email." }), say("Noted: we will notify you by WhatsApp."),
        say("We will notify you by WhatsApp, as you prefer."),
      ],
    });

// A single SQLite file could hold both; here, in memory.
const vectors = new SqliteVectorStore();
const manual = knowledgeBase({ name: "manual", embedder, store: vectors, trust: "trusted" }); // we write it ourselves
const memory = knowledgeBase({ name: "memory", embedder, store: vectors, trust: "trusted" });

const k = new Kipora({
  store: new SqliteStore(),
  providers: [model],
  agents: [
    agent({
      name: "support",
      instructions: "You are the support assistant of an online shop. Answer in the customer's language, briefly, using only the context. " +
        "If the customer tells you a lasting preference, save it with the remember tool.",
      model: router({ tiers: ["local/qwen2.5:14b"] }),
      tools: [rememberTool(memory)],
      memory: { lastMessages: 10, recall: { kb: manual, k: 2, minScore: 0.2 } },
    }),
    agent({
      name: "notices",
      instructions: "You are the support assistant. Answer in one sentence, according to what you know about the customer.",
      model: router({ tiers: ["local/qwen2.5:14b"] }),
      memory: { recall: { kb: memory, perResource: true, k: 3, minScore: 0.2 } },
    }),
  ],
});

const step = (t: string) => console.log(`\n=== ${t} ===`);
const recalled = async (r: RunResult) => {
  const started = (await k.events(r.id))[0]!.payload as { recalled?: { hits: Array<{ text: string; score: number }> } };
  return started.recalled?.hits.map((h) => `"${h.text.slice(0, 40)}..." ${h.score}`).join(", ") || "nothing";
};

console.log(`Mode: ${real ? `Ollama (embeddings: ${embedder.id})` : "offline (simulated)"}`);

step("1. We load the manual into the knowledge base");
const loaded = await manual.add([
  { id: "returns", text: "Returns: we accept returns for 30 days from delivery. The receipt is needed; without a receipt nothing can be returned." },
  { id: "shipping", text: "Shipping: orders leave with PostNord within 48 working hours. Shipping is free from 50 euros." },
  { id: "warranty", text: "Warranty: electronic products have a two-year manufacturer's warranty." },
  { id: "payments", text: "Payments: we accept card, Swish and PayPal. We do not accept cash." },
]);
console.log(`  ${loaded.docs} documents → ${loaded.chunks} chunks with their vector`);

step("2. Search by meaning");
for (const h of await manual.search("is shipping free?", { k: 2 })) console.log(`  ${h.docId.padEnd(13)} ${h.score}  ${h.text.slice(0, 60)}...`);

step("3. A conversation (thread): the agent gets the relevant part of the manual");
const r1 = await k.run("support", "How many days do I have to return some headphones?", { threadId: "chat-ana-1", resourceId: "customer-ana" });
console.log(`  Ana: How many days do I have to return some headphones?\n  Bot: ${r1.output}\n  (recalled: ${await recalled(r1)})`);

step("4. Second turn in the SAME thread: it remembers what the talk was about");
const r2 = await k.run("support", "And if I lost the receipt?", { threadId: "chat-ana-1", resourceId: "customer-ana" });
console.log(`  Ana: And if I lost the receipt?\n  Bot: ${r2.output}`);
console.log(`  Runs in thread chat-ana-1: ${(await k.store.listRuns!({ threadId: "chat-ana-1" })).length}`);

step("5. Long-term memory: the customer tells a preference");
const r3 = await k.run("support", "By the way, always notify me by WhatsApp, I never check my email.", { threadId: "chat-ana-1", resourceId: "customer-ana" });
console.log(`  Bot: ${r3.output}`);
console.log(`  Memories of customer-ana: ${await memory.count({ namespace: "customer-ana" })}`);

step("6. Another day, another conversation: the preference is still there");
const r4 = await k.run("notices", "My order has left, how will I get notifications?", { threadId: "chat-ana-2", resourceId: "customer-ana" });
console.log(`  Bot: ${r4.output}\n  (recalled: ${await recalled(r4)})`);

step("7. Right to be forgotten: we delete everything we know about Ana");
console.log(`  Deleted: ${await memory.remove({ namespace: "customer-ana" })} · left: ${await memory.count({ namespace: "customer-ana" })}`);
console.log(`  Hash chain of the first run: ${(await k.verify(r1.id)).ok ? "✔ intact" : "✘ broken"}`);
