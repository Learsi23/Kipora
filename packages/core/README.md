# @kipora/core

Durable, auditable AI agents and workflows. Every step of every run is written to an append-only, hash-chained ledger, so a run can be resumed after a crash, inspected, replayed and verified.

Part of [Kipora](https://github.com/Learsi23/Kipora). Requires Node.js 22.5 or later.

```sh
npm install @kipora/core @kipora/models @kipora/ledger zod
```

## Example

```ts
import { z } from "zod";
import { Kipora, agent, tool } from "@kipora/core";
import { openaiCompatible, router } from "@kipora/models";

const lookUpOrder = tool({
  name: "look_up_order",
  description: "Gets the status of an order from its number.",
  input: z.object({ orderId: z.string() }),
  effect: "read",
  run: async ({ orderId }) => ({ orderId, status: "shipped" }),
});

const kipora = new Kipora({
  // Ollama on this computer; any OpenAI-compatible server works the same way.
  providers: [openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" })],
  agents: [
    agent({
      name: "support",
      instructions: "You are the support agent of an online shop. Answer briefly.",
      tools: [lookUpOrder],
      model: router({ tiers: ["local/qwen2.5:14b"] }),
      budget: { maxUsd: 0.05, maxSteps: 6 },
    }),
  ],
});

const run = await kipora.run("support", "Where is my order 1234?");
console.log(run.status, run.output);
```

Without a store the ledger lives in memory. Use `@kipora/store-sqlite` or `@kipora/store-postgres` to keep it.

## What is in it

- `agent()`, `tool()` with policies (`maxPerRun`, `rateLimit`, `approval`), budgets and loop detection.
- Human approval: a tool with `policy: { approval: true }` pauses the run until someone decides.
- Untrusted data: tools marked `trust: "untrusted"` taint the run, and unsafe tools then need approval.
- `resume()` after a crash, without repeating model calls or unsafe actions.
- `workflow()` with durable steps, sleeps and signals; sub-agents and handoffs.
- `knowledgeBase()`, `searchTool`, `rememberTool` (RAG and per-customer memory).
- Evals, `timeline()` and `fork()` (time travel), MCP tools, a code sandbox, `safeFetch` against SSRF.
- Tenants with quotas, and `eraseSubject()` for the GDPR right to erasure.

See the [main README](https://github.com/Learsi23/Kipora#readme) for the full list and examples.

## License

MIT
