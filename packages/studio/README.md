# Kipora

**AI agents you can trust with real work.** Kipora runs AI agents and records every step they take in a tamper-evident ledger. You can see what an agent did and why, stop it before it does something risky, and prove afterwards that nothing was changed.

- **Studio**: a panel in the browser where anyone can create, try and publish agents, without writing code.
- **Code**: the same engine as a TypeScript library, for developers.
- **Local first**: models run on your own computer with [Ollama](https://ollama.com). Cloud models (Gemini, OpenAI, Anthropic and many more) are optional.
- **Safe by default**: a person approves risky actions, outside text (web pages, emails, documents) cannot take control of the agent, secrets are removed from the records, and a person's data can be erased (GDPR).

Requires [Node.js](https://nodejs.org) 22.5 or later. Source, guides and examples: [github.com/Learsi23/Kipora](https://github.com/Learsi23/Kipora).

## Start with Studio (no code)

In an empty folder:

```sh
npx kipora init   # once: creates kipora-data/, a .env for the models and your admin key
npx kipora        # starts the server; open http://127.0.0.1:4400
```

`init` shows the admin key once. Paste it in Studio to sign in, and keep it secret: whoever has it controls your agents.

By default the agents use Ollama on your computer (`ollama pull qwen2.5:14b`). Edit `.env` to use Gemini or another provider.

In Studio you describe an agent in your own words (for example the receptionist of a dental clinic). Kipora turns the description into an agent with clear rules, you try it in a chat, and you publish it: as a chat widget on your website, or as an API for your own app.

The full step-by-step guide: [GETTING-STARTED.md](https://github.com/Learsi23/Kipora/blob/main/docs/GETTING-STARTED.md).

### Commands

```sh
npx kipora init [--dev]                              # prepare this folder (--dev: a fixed test key, only on your own computer)
npx kipora [--port 4400] [--host 127.0.0.1] [--dir kipora-data]
npx kipora key widget --agent <id> --origin <url>    # key for the chat widget on a web page
npx kipora key server --name <app> [--agent <id>]    # key for your app's server
npx kipora key rotate                                # a new admin key; the old one stops working
npx kipora forge ...                                 # Kipora Forge (see below)
```

## Write agents in code

```sh
npm install kipora zod
```

```ts
import { z } from "zod";
import { Kipora, agent, tool, openaiCompatible, router } from "kipora";

const lookUpOrder = tool({
  name: "look_up_order",
  description: "Gets the status of an order from its number.",
  input: z.object({ orderId: z.string() }),
  effect: "read",
  run: async ({ orderId }) => ({ orderId, status: "shipped" }),
});

const kipora = new Kipora({
  providers: [openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" })], // Ollama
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

The `kipora` package gives you everything from `@kipora/core`, `@kipora/models` and `@kipora/ledger` in one import. A tool with `effect: "unsafe"` and `policy: { approval: true }` (sending an email, a refund) makes the run pause until a person approves it.

## Which package do I need?

| You want to | Install |
| --- | --- |
| Use Studio, or write agents in code | `kipora` (it includes the packages below that are marked *included*) |
| Call a Kipora server from your app or a web page | `@kipora/client` (small, no dependencies) |
| Keep the records in PostgreSQL (several servers) | `@kipora/store-postgres` |
| Only one part, in your own setup | the part itself, below |

| Package | What it is |
| --- | --- |
| `@kipora/core` | Agents, tools, approvals, workflows, memory and RAG, evals (*included*) |
| `@kipora/models` | Ollama, OpenAI, Anthropic, Gemini and more, with a router (*included*) |
| `@kipora/ledger` | The tamper-evident record, encryption at rest (*included*) |
| `@kipora/store-sqlite` | Records in a SQLite file (*included*) |
| `@kipora/server` | The authenticated HTTP API, the chat widget, channels (*included*) |
| `@kipora/spec` | Agents described as JSON, as Studio makes them (*included*) |
| `@kipora/forge` | Kipora Forge (*included*) |
| `@kipora/store-postgres` | Records in PostgreSQL |
| `@kipora/client` | A client for the HTTP API |

## Kipora Forge (experimental)

`npx kipora forge` turns a description of a business ("a small CRM: companies, contacts and deals") into a data design, checks it, and generates a complete API from it. An agent can then work with that API safely. The template it starts from (ASP.NET Core 10 and PostgreSQL) comes with it; see [@kipora/forge](https://www.npmjs.com/package/@kipora/forge).

## The "SQLite is an experimental feature" warning

Some Node.js versions print it when Kipora's SQLite store is loaded. It is harmless. `npx kipora` hides it; in your own program, start Node with `--disable-warning=ExperimentalWarning`.

## License

MIT
