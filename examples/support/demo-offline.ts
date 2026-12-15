/**
 * Demo with NO connection and no keys: it uses fake models with prepared answers.
 * It shows three things: a normal run, model escalation and the pause on an "unsafe" tool.
 *
 *   pnpm demo
 */
import { Kipora } from "@kipora/core";
import { MemoryStore, type KiporaEvent } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { createSupportAgent, sentEmails } from "./agent.ts";
import { show } from "./show.ts";

// ---------- 1. A normal run ----------
console.log("\n=== 1. The agent looks up an order and answers ===");
{
  const local = mockProvider({
    id: "local", local: true,
    script: [callTool("look_up_order", { orderId: "1234" }), say("Your order 1234 has been shipped with PostNord.")],
  });
  const k = new Kipora({ providers: [local], agents: [createSupportAgent(router({ tiers: ["local/qwen2.5:14b"] }))] });
  await show(k, await k.run("support", "Hi, where is my order 1234?"));
}

// ---------- 2. Escalation ----------
console.log("\n=== 2. The local model is down → Kipora moves up to the cloud ===");
{
  const local = mockProvider({ id: "local", local: true, script: [{ throw: "down" }] });
  const cloud = mockProvider({
    id: "anthropic", pricing: { default: { input: 1, output: 5 } },
    script: [callTool("look_up_order", { orderId: "5678" }), say("Your order 5678 is being prepared.")],
  });
  const k = new Kipora({
    providers: [local, cloud],
    agents: [createSupportAgent(router({ tiers: ["local/qwen2.5:14b", "anthropic/claude-haiku-5-5"] }))],
  });
  await show(k, await k.run("support", "And order 5678?"));
}

// ---------- 3. A crash in the middle of an email ----------
console.log("\n=== 3. The process 'dies' right when sending an email → safe pause ===");
{
  class CrashingStore extends MemoryStore {
    crashed = false;
    override async appendEvent(e: KiporaEvent) {
      if (!this.crashed && e.type === "tool.completed") {
        this.crashed = true;
        throw new Error("💥 power cut");
      }
      return super.appendEvent(e);
    }
  }
  const store = new CrashingStore();
  const local = mockProvider({
    id: "local", local: true,
    script: [callTool("send_email", { orderId: "1234", subject: "Your order", body: "It is on its way" }), say("I have sent you an email.")],
  });
  const k = new Kipora({ store, providers: [local], agents: [createSupportAgent(router({ tiers: ["local/qwen2.5:14b"] }))] });

  try {
    await k.run("support", "Email me the status of order 1234");
  } catch (e) {
    console.log(`  The process crashed: ${(e as Error).message}. Emails sent so far: ${sentEmails.length}`);
  }
  const id = store.runIds()[0]!;
  const paused = await k.resume(id);
  console.log(`  resume() → ${paused.status}: we do not know whether the email went out, so Kipora does NOT resend it on its own.`);
  console.log("  A human checks and confirms the email did arrive → resume(id, { unsafe: 'skip' })");
  await show(k, await k.resume(id, { unsafe: "skip" }));
  console.log(`  Emails sent in total: ${sentEmails.length} (never duplicated)\n`);
}
