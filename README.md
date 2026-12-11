# Kipora

AI agent framework with a **durable, auditable ledger**.

- **Ledger**: every step of every run is recorded in order, hash-chained and append-only.
- **Durability**: after a crash, `resume()` continues without repeating model calls or unsafe actions.
- **Any provider**: OpenAI, Anthropic, Gemini, Mistral, DeepSeek, xAI, Groq, Cerebras, Together, Fireworks, OpenRouter, Perplexity, Cohere, Moonshot, Qwen (DashScope), Ollama and LM Studio. `providersFromEnv()` turns on each one whose key the customer put in `.env`.
- **Prices that update themselves**: daily from LiteLLM's price list and OpenRouter's catalog (validated, cached in `.kipora/`, offline fallback to a shipped snapshot); `pnpm models cheapest --tools`; `benchmarkModels` finds the best model for your own eval suite.
- **Model router**: local first (Ollama), cloud as fallback; retries, timeouts, costs and `privacy: "local-only"`.
- **Safety**: Zod validation, per-tool policies (`maxPerRun`, `args`, `rateLimit` such as `"10/hour"`, `alone` for tools that must wait for other tools' results), budgets, loop detection and secret redaction.
- **Human approval**: `policy: { approval: true }` (or a rule) pauses the run until a person approves or denies; denials reach the model with the reviewer's note. The rule may be async and gets the call's context, so it can check your own data (for example the total already refunded on an order, which stops a big refund split into small ones). Notifiers: console and webhook (JSON or Slack).
- **HTTP API** (`@kipora/server`, Hono): API keys stored as SHA-256 hashes, scopes (`runs:read`, `runs:write`, `approvals:decide`, `subjects:erase`, `metrics:read`, `widget`), keys limited to some agents (`--agent`), per-key rate limits (429 + `Retry-After`), secure headers and body limits.
- **Untrusted data**: tools marked `trust: "untrusted"` (web pages, emails, reviews) taint the run; afterwards `unsafe` tools need approval or are blocked (`policy.whenTainted`), and the content reaches the model wrapped as data.
- **Anti-SSRF**: `safeFetch` / `webFetchTool` block private, loopback, link-local and cloud-metadata addresses (checked at connect time, against DNS rebinding), re-check every redirect, and enforce timeouts, size limits and `allowHosts`.
- **Durable workflows**: `workflow()` with `ctx.step` (saved once, retries), `ctx.sleep` (days, survives restarts), `ctx.waitForSignal` (with timeout) and `ctx.agent` (child runs, approvals included); `startScheduler()` wakes them.
- **Encryption at rest**: `encryptedStore()` wraps any store with AES-256-GCM (key rotation, hash chain still verifies).
- **Memory and RAG**: conversation threads (`threadId`), knowledge bases with any OpenAI-compatible embedder (Ollama included), automatic recall or a search tool, per-customer long-term memory (`rememberTool`, secrets redacted) that can be forgotten; untrusted knowledge taints the run. Vector stores: memory, SQLite, Postgres, encrypted.
- **Evals**: `evalSuite` cases with deterministic scorers (`contains`, `calledTool`, `notExecuted`, `status`, cost/steps) and an LLM judge; variants (another model or prompt), repeats to find flaky cases, `compareReports` and a `gate` for CI (required safety cases, no regressions against a saved baseline).
- **Time travel**: `timeline()` turns a run's ledger into readable steps with the conversation at each point; `fork()` branches a run from any clean step with another model or other instructions, replaying the prefix from the ledger (no repeated model calls, tools or spend).
- **MCP**: `mcpTools(McpClient.stdio(...) | McpClient.http(...))` turns any MCP server's tools into Kipora tools with the same policies, approvals and tainting (untrusted and unsafe by default; stdio servers get a minimal environment, never your secrets).
- **Code sandbox**: `codeTool()` / `runCode()` run agent-written JavaScript in a throwaway process (Node permission model, no eval, empty vm context, network blocked, time/memory/output limits); `runtime: "docker"` adds `--network none`, read-only FS and no capabilities.
- **Signed ledger**: with `signer`, every execution ends with an Ed25519 signature over the chain head (`run.signed`), so rewriting history needs a key that is not in the database; `exportRun()` + `pnpm ledger:verify run.json --keys ...` checks a run offline.
- **Multi-tenant**: `tenantId` on every run; runs, threads, memories, costs and approvals are kept per tenant. Tenant API keys (`pnpm api:key acme-app --tenant acme`) only see their tenant (other tenants' runs answer 404). Daily quotas (`maxUsdPerDay`, `maxRunsPerDay`; 429 at run start, run fails with code `quota` mid-run) and per-tenant provider keys (`tenants.providers`).
- **GDPR right to erasure on an append-only ledger**: with `encryptedStore(store, keys, { subjects })`, each person's (`resourceId`) data is encrypted with a key of their own (crypto-shredding). The database only stores an opaque `sub_...` reference; `kipora.eraseSubject()` / `DELETE /subjects/:id` (scope `subjects:erase`) deletes the key and the person's memories and records a signed `subject.erased` audit run. Erased events read as `{ _erased: true }`, the hash chain and signatures still verify (salted, so erased content cannot be brute-forced). Key tables: memory, SQLite, Postgres.
- **Streaming**: model text arrives as it is written (OpenAI-compatible, Ollama and Anthropic, tool calls and thinking blocks rebuilt exactly); `run(..., { stream })`, `kipora.subscribe(runId)` and `POST /runs/stream` (Server-Sent Events) also deliver every ledger event live.
- **Web chat widget**: `<script src=".../widget.js" data-key="kpw_..." data-agent="soporte">` on any site. Public widget keys are limited to some agents and origins (CORS), per-visitor rate limits, HMAC-signed threads, text-only output, Shadow DOM.
- **Clients**: `@kipora/client` (TypeScript, no dependencies, streaming) and `clients/csharp/KiporaClient.cs` (.NET 8+, single file, `IAsyncEnumerable` streaming).
- **Production**: `Dockerfile` and `docker-compose.prod.yml` (Postgres + Kipora + Caddy with automatic HTTPS), `/ready` (database probe, 503 while draining), graceful shutdown on SIGTERM, Prometheus `/metrics` (`MetricsCollector`) and OpenTelemetry traces (`otlpTraces`, OTLP/HTTP JSON, GenAI conventions, no content). `observers` / `kipora.observe()` receive every ledger event.
- **Multi-agent**: `agent({ agents: [...] })` gives a supervisor `ask_<agent>` tools (each call is a linked child run) and `agent({ handoffs: [...] })` gives `transfer_to_<agent>` (the other agent gets the conversation and its answer is the run's answer). Child approvals make the parent wait; taint is inherited; depth is capped.
- **Channels**: `telegramChannel`, `whatsappChannel` (Meta Cloud API), `slackChannel` (Events API) and `emailChannel` on `POST /channels/:id`: signatures checked, retries deduplicated, one thread per chat, per-sender limits, answers sent when the run completes (also after an approval).
- **Web panel** (`/panel`): a live chat to try any agent, spend by day, agent, model or tenant, one-click approvals, runs, and a run inspector (timeline slider, fork from any step, signature badge, export).
- **Stores**: memory, SQLite (`node:sqlite`) and Postgres (with a per-run lock across processes).

## Getting started

**Just want to use it?** [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md) goes step by step from an empty folder to Studio, a generated API and an agent that works with it. The rest of this section is for working on Kipora itself.

```powershell
pnpm install
pnpm test            # 240 tests, no network or API spend (Postgres tests are skipped if the database is not running)
pnpm test:live       # real Claude call; needs ANTHROPIC_API_KEY in .env (costs a fraction of a cent)
pnpm build           # compiles every package to packages/*/dist (tsc -b)
pnpm demo            # offline demo
pnpm demo:ollama     # real demo (needs: ollama pull qwen2.5:14b)
pnpm demo:inyeccion  # offline demo: a review hides an instruction; Kipora stops the email
pnpm demo:workflow   # offline demo: sleep, child agent with approval, signal, encrypted store
pnpm models          # which provider keys are set (never shown), prices, `cheapest --tools`, `price gemini/gemini-2.5-flash`
pnpm eval --bench local/qwen2.5:14b,local/llama3.1:8b   # the best model for the support agent
pnpm eval            # offline eval of the support agent vs a careless variant (--ollama, --compare llama3.1:8b, --repeat 3, --save/--baseline)
pnpm demo:rag        # offline demo: threads, a manual (RAG), per-customer memory, forgetting (--ollama for real)
pnpm enc:key k1      # creates an encryption key for KIPORA_ENCRYPTION_KEYS (shown once)
pnpm api:key admin   # creates an API key (shown once); paste the entry into KIPORA_API_KEYS in .env
pnpm api:key acme-app --tenant acme   # a key that only sees tenant "acme"
pnpm api:key dpo subjects:erase       # a key that may erase a person's data (GDPR)
pnpm api:key web --widget --agent soporte --origin https://your-site.com   # public key for the web chat widget
pnpm api:key prometheus metrics:read  # a key for GET /metrics
pnpm api             # example support API with email approval on http://127.0.0.1:4320
```

Real example: an online shop with its own API and database, and Kipora doing the work around it (all local with Ollama):

- customers' chat widget (products, orders, returns that a person approves);
- the team's assistant in `/admin`: refunds (over 50 € a manager approves), cancellations, and a sales analyst sub-agent that writes code and runs it in the sandbox;
- incoming emails answered by an assistant that can only see the sender's orders; nothing is sent until someone approves it;
- a durable follow-up workflow: after delivery it waits, asks for a rating by email, waits for the click and opens an incident if the rating is bad.

```powershell
pnpm tienda                      # shop on http://localhost:3100 (team: /admin), Kipora panel on http://localhost:4320/panel
pnpm tienda:examen --repeat 3    # 21 real requests across the 4 assistants, checked automatically
```

Production on one server (Postgres + Kipora + Caddy with HTTPS; set `KIPORA_DOMAIN` and the secrets in `.env`):

```powershell
docker compose -f docker-compose.prod.yml up -d --build
```

Postgres (optional, for several processes/servers):

```powershell
copy .env.example .env
pnpm db:up           # docker compose: Postgres 17 on 127.0.0.1:5434
pnpm db:migrate      # tables, append-only triggers and grants
```

## Using the packages elsewhere

In the workspace, packages export `src/*.ts` directly. `pnpm build` emits JavaScript plus type declarations,
and `publishConfig.exports` points packed/published packages at `dist/`:

```powershell
pnpm build
cd packages/core; pnpm pack     # kipora-core-0.1.0.tgz, runs on plain Node
```

## CI

`.github/workflows/ci.yml` runs on every push to `main` and every pull request: Postgres 17 service,
app role + migration, typecheck, build and tests (`KIPORA_REQUIRE_PG=1`, so Postgres tests cannot be silently skipped).

## Documentation (Spanish)

- [docs/Kipora_Fase1_Guia_Construccion.pdf](docs/Kipora_Fase1_Guia_Construccion.pdf): how it was built, step by step.
- [docs/Kipora_Fase2_Parte1_Guia_Construccion.pdf](docs/Kipora_Fase2_Parte1_Guia_Construccion.pdf): Phase 2, part 1: human approval, notifications and the HTTP API.
- [docs/Kipora_Fase2_Parte2_Guia_Construccion.pdf](docs/Kipora_Fase2_Parte2_Guia_Construccion.pdf): Phase 2, part 2: untrusted data (prompt injection) and anti-SSRF.
- [docs/Kipora_Fase2_Parte3_Guia_Construccion.pdf](docs/Kipora_Fase2_Parte3_Guia_Construccion.pdf): Phase 2, part 3: durable workflows, encryption at rest and the cost panel.
- [docs/Kipora_Fase3_Parte1_Guia_Construccion.pdf](docs/Kipora_Fase3_Parte1_Guia_Construccion.pdf): Phase 3, part 1: conversation threads, knowledge bases (RAG) and long-term memory.
- [docs/Kipora_Fase3_Parte2_Guia_Construccion.pdf](docs/Kipora_Fase3_Parte2_Guia_Construccion.pdf): Phase 3, part 2: evals (scorers, LLM judge, variants, comparison and gates).
- [docs/Kipora_Fase3_Parte3_Guia_Construccion.pdf](docs/Kipora_Fase3_Parte3_Guia_Construccion.pdf): Phase 3, part 3: every popular cloud provider, prices that update themselves, cheapest and best model.
- [docs/Kipora_Fase3_Parte4_Guia_Construccion.pdf](docs/Kipora_Fase3_Parte4_Guia_Construccion.pdf): Phase 3, parts 4 and 5: time travel and forks, MCP, code sandbox, ledger signing and the run inspector.
- [docs/Kipora_Fase4_Guia.pdf](docs/Kipora_Fase4_Guia.pdf): Phase 4 manual: tenants, quotas, per-tenant keys and GDPR erasure (installation, usage, operations, troubleshooting).
- [docs/Kipora_Fase5_Guia.pdf](docs/Kipora_Fase5_Guia.pdf): Phase 5 manual: streaming chat, widget, clients, Docker and HTTPS, metrics and traces, multi-agent and channels.
- [docs/Kipora_Proyecto_Piloto.pdf](docs/Kipora_Proyecto_Piloto.pdf): pilot plan: deploy Kipora in a real project and test everything.
- [docs/Kipora_Guia_de_Uso.pdf](docs/Kipora_Guia_de_Uso.pdf): what it is for, how and where to use it.
- Rebuild the PDFs: `pnpm guides` (needs Python with `reportlab`).

## Packages

| Package | Contents |
|---|---|
| `@kipora/ledger` | Events, hash chain, redaction, `Store` and `VectorStore` interfaces, `MemoryStore`, `MemoryVectorStore`, `encryptedStore`, `encryptedVectorStore`, Ed25519 signing (`parseSigningKey`, `verifyBundle`), `pnpm sign:key`, `pnpm ledger:verify`, per-subject keys (`MemorySubjectKeyStore`, `verifyChain`) |
| `@kipora/store-sqlite` | SQLite `Store` (`node:sqlite`) with append-only triggers; `SqliteVectorStore`; `SqliteSubjectKeyStore` |
| `@kipora/store-postgres` | Postgres `Store`: triggers + grants, advisory lock per run, `migrate()`; `PostgresVectorStore`; `PostgresSubjectKeyStore` |
| `@kipora/models` | Anthropic (thinking blocks preserved, refusals handled, `ANTHROPIC_PRICING`) and OpenAI-compatible (Ollama) adapters, router, mock; embedders; provider catalog (`providersFromEnv`, `cloudProvider`) and price catalog (`loadPriceCatalog`, `startPriceUpdates`), `pnpm models` |
| `@kipora/core` | `Kipora`, `agent()`, `tool()`, approvals (`decide`, `pendingApprovals`), notifiers, tainting, `safeFetch`, `webFetchTool`, `workflow()` and scheduler, `knowledgeBase()`, `searchTool`, `rememberTool`, evals (`runEval`, scorers, `judge`, `gate`), time travel (`timeline`, `fork`), MCP client (`mcpTools`), code sandbox (`codeTool`, `runCode`), tenants (`QuotaError`, `subjectSpace`) and `eraseSubject`, streaming (`subscribe`, `StreamChunk`), sub-agents and handoffs, `MetricsCollector`, `otlpTraces` |
| `@kipora/server` | Authenticated HTTP API (Hono): runs, workflows, signals, approvals, costs, timeline, fork, export, web panel with run inspector; `pnpm api:key`; tenant keys (`--tenant`) and `DELETE /subjects/:id`; `POST /runs/stream`, chat widget (`/widget.js`), `/ready`, `/metrics`, rate limits, graceful shutdown; channels (Telegram, WhatsApp, Slack, email) |
| `@kipora/client` | TypeScript client for the HTTP API (Node, browsers, Deno, Bun), with streaming |
| `clients/csharp` | `KiporaClient.cs`: single-file .NET 8+ client, with streaming |

## Conventions

Code, comments, commits and branch names in **English**. User guides and business examples in **Spanish**.
