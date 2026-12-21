# @kipora/models

Model providers and a router for [Kipora](https://github.com/Learsi23/Kipora): local models first (Ollama, LM Studio), cloud models as a fallback, with retries, timeouts and costs.

Requires Node.js 22.5 or later.

```sh
npm install @kipora/models
```

## Example

```ts
import { openaiCompatible, providersFromEnv, router } from "@kipora/models";

const providers = [
  openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" }), // Ollama
  ...providersFromEnv(process.env), // every cloud provider whose key is set
];

// Try the local model first, then Gemini.
const model = router({ tiers: ["local/qwen2.5:14b", "gemini/gemini-2.5-flash"] });
```

Pass `providers` to `new Kipora({ providers, ... })` and `model` to `agent({ model, ... })` from `@kipora/core`.

## What is in it

- `openaiCompatible()` (OpenAI, Ollama, LM Studio and every OpenAI-compatible API) and `anthropic()`.
- A catalog of providers: OpenAI, Anthropic, Gemini, Mistral, DeepSeek, xAI, Groq, Cerebras, Together, Fireworks, OpenRouter, Perplexity, Cohere, Moonshot, Qwen, Ollama and LM Studio (`providersFromEnv`, `cloudProvider`).
- `router()`: tiers, retries, timeouts and `privacy: "local-only"`.
- Prices that update once a day, with an offline fallback.
- Embedders for RAG, and `mockProvider` for tests without a network.

## License

MIT
