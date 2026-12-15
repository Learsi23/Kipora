/**
 * LIVE test against Anthropic's real API (costs a fraction of a cent with Claude Haiku 5.5).
 * Runs only with `pnpm test:live`, and is skipped if ANTHROPIC_API_KEY is not set (env or .env).
 * Optional: KIPORA_CLOUD_MODEL to try another model.
 */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { anthropic, router } from "@kipora/models";
import { MemoryStore } from "@kipora/ledger";
import { Kipora, agent, tool } from "../src/index.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
const key = process.env.ANTHROPIC_API_KEY;
const model = process.env.KIPORA_CLOUD_MODEL ?? "claude-haiku-5-5";

describe.skipIf(!key)(`Anthropic live (${model})`, () => {
  it("runs a tool-using agent end to end and the ledger verifies", async () => {
    const lookUpOrder = tool({
      name: "look_up_order",
      description: "Returns the status of an order by its number",
      input: z.object({ orderId: z.string() }),
      effect: "read",
      run: ({ orderId }) => ({ orderId, status: "shipped", arrives: "tomorrow" }),
    });
    const k = new Kipora({
      store: new MemoryStore(),
      providers: [anthropic({ apiKey: key! })],
      agents: [agent({
        name: "support",
        instructions: "You are the support of a shop. Use look_up_order to answer. Answer in one sentence.",
        tools: [lookUpOrder],
        model: router({ tiers: [`anthropic/${model}`] }),
        budget: { maxUsd: 0.05, maxSteps: 4 },
      })],
    });

    const r = await k.run("support", "Where is my order 1234?");
    const events = await k.events(r.id);
    console.log(`[live] ${r.status} | $${r.costUsd.toFixed(5)} | ${r.tokensIn}+${r.tokensOut} tokens | ${String(r.output)}`);

    expect(r.status).toBe("completed");
    expect(events.some((e) => e.type === "tool.completed")).toBe(true);
    expect(String(r.output)).toMatch(/ship|tomorrow/i);
    expect(r.costUsd).toBeGreaterThan(0);
    expect((await k.verify(r.id)).ok).toBe(true);
  });
});
