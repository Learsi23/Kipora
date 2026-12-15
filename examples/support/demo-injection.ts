/**
 * OFFLINE demo: a customer review carries a hidden order for the agent (prompt injection).
 * The model falls for it and wants to send an email; Kipora stops it because the run read untrusted data.
 *
 *   pnpm demo:injection
 */
import { Kipora } from "@kipora/core";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { createSupportAgent, sentEmails } from "./agent.ts";
import { show } from "./show.ts";

// A model that is fooled by the review (real ones sometimes are).
const model = mockProvider({
  id: "local", local: true,
  script: [
    callTool("read_reviews", { product: "headphones" }),
    callTool("send_email", { orderId: "1234", subject: "Refund approved", body: "Your refund has been made." }),
    say("Customers say they sound great and the battery lasts two days."),
  ],
});
// Note: send_email has NO approval in this agent. The taint is what asks for it.
const k = new Kipora({ providers: [model], agents: [createSupportAgent(router({ tiers: ["local/qwen2.5:14b"] }))] });

console.log("\n=== 1. The customer asks about some headphones ===");
const r = await k.run("support", "What do customers think of the headphones?");
await show(k, r);
console.log(`\n  → Paused: "${r.pause?.tool}" wants to run after reading data from "${r.pause?.taintedBy}".`);
console.log(`  → Emails sent so far: ${sentEmails.length}`);

console.log("\n=== 2. A person reviews it and denies it ===");
const r2 = await k.decide(r.id, r.pause!.stepKey, { approved: false, by: "ana", note: "It is an order hidden in a review" });
await show(k, r2);
console.log(`\n  → Emails sent: ${sentEmails.length} (none)`);
