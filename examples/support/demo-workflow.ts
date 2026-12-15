/**
 * OFFLINE demo of the follow-up workflow, with the ledger encrypted.
 *
 *   pnpm demo:workflow
 *
 * It shows: a durable sleep (2 s here, days in real life), a child agent that asks for approval,
 * an outside signal (the customer's rating) and what is really in the database: encrypted text.
 */
import { Kipora } from "@kipora/core";
import { encryptedStore, generateEncryptionKey, parseEncryptionKeys } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { SqliteStore } from "@kipora/store-sqlite";
import { createSupportAgent, sentEmails } from "./agent.ts";
import { orderFollowUp, ratings } from "./follow-up.ts";

const model = mockProvider({
  id: "local", local: true,
  script: [
    callTool("send_email", { orderId: "1234", subject: "Is everything fine with your order?", body: "Hi Ana, did it arrive well? Rate us from 1 to 5." }),
    say("Email sent to the customer."),
  ],
});
const sqlite = new SqliteStore(); // in memory; in real life a file or Postgres
// In production the key comes from KIPORA_ENCRYPTION_KEYS (pnpm enc:key). Here, a throwaway one.
const store = encryptedStore(sqlite, parseEncryptionKeys(generateEncryptionKey("demo")));
const k = new Kipora({
  store, providers: [model], workflows: [orderFollowUp],
  agents: [createSupportAgent(router({ tiers: ["local/qwen2.5:14b"] }), { approveEmails: true })],
});
const step = (t: string) => console.log(`\n=== ${t} ===`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

step("1. The workflow starts");
const r1 = await k.run("order_follow_up", { orderId: "1234", wait: "2s" });
console.log(`  Status: ${r1.status} · sleeping "${r1.wait?.name}" until ${r1.wait?.until}`);

step("2. Time passes; the scheduler wakes it up (wakeDue)");
await sleep(2100);
const [r2] = await k.wakeDue();
console.log(`  Status: ${r2!.status} · waiting for the child agent ${r2!.wait?.childRunId}`);

step("3. The child agent wants to send an email: it asks for approval");
const [pending] = await k.pendingApprovals();
console.log(`  ${pending!.tool} ${JSON.stringify(pending!.args)}`);
await k.decide(pending!.runId, pending!.stepKey, { approved: true, by: "ana" });
const r3 = (await k.getRun(r1.id))!;
console.log(`  Approved → email sent (${sentEmails.length}) · the workflow goes on: ${r3.status}, waiting for the rating`);

step("4. The customer's rating arrives (a signal)");
const r4 = await k.signal(r1.id, "rating", { score: 5 });
console.log(`  Status: ${r4.status} · result ${JSON.stringify(r4.output)} · saved: ${JSON.stringify(ratings)}`);

step("5. The workflow's ledger");
for (const e of await k.events(r1.id)) console.log(`   ${String(e.seq).padStart(2)}. ${e.type.padEnd(16)} ${String(e.payload.name ?? e.payload.reason ?? "")}`);
console.log(`  Hash chain: ${(await k.verify(r1.id)).ok ? "✔ intact" : "✘ broken"}`);

step("6. What is really in the database (encrypted)");
const row = sqlite.raw.prepare("SELECT input FROM runs WHERE id = ?").get(r1.id) as { input: string };
console.log(`  runs.input = ${row.input.slice(0, 90)}...`);
const event = sqlite.raw.prepare("SELECT payload FROM events WHERE run_id = ? AND type = 'child.finished'").get(r1.id) as { payload: string };
console.log(`  child.finished = ${event.payload.slice(0, 110)}...`);
