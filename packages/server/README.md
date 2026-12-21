# @kipora/server

An authenticated HTTP API for [Kipora](https://github.com/Learsi23/Kipora): runs, workflows, signals, approvals, costs, a web panel, a chat widget for web pages, and channels (Telegram, WhatsApp, Slack, email).

Requires Node.js 22.5 or later.

```sh
npm install @kipora/server @kipora/core
```

## Example

```ts
import { Kipora } from "@kipora/core";
import { parseApiKeys, startServer } from "@kipora/server";

const kipora = new Kipora({ providers: [/* ... */], agents: [/* ... */] });

await startServer({
  kipora,
  keys: parseApiKeys(process.env.KIPORA_API_KEYS), // only SHA-256 hashes, never the keys
  port: 4320, // listens on 127.0.0.1 by default
});
```

Create a key with `generateApiKey()`; the key is shown once, and only its hash is stored.

## What is in it

- API keys with scopes (`runs:read`, `runs:write`, `approvals:decide`, `subjects:erase`, `metrics:read`, `widget`), limited to some agents or one tenant.
- Rate limits per key (429 with `Retry-After`), secure headers, body limits.
- `POST /runs/stream` (Server-Sent Events), `/panel`, `/widget.js`, `/ready`, `/metrics`.
- A scheduler that wakes waiting workflows, and a graceful shutdown.

In production, put it behind HTTPS (for example Caddy or nginx). API keys must never travel over plain HTTP.

To call it from your own code, use `@kipora/client`.

## License

MIT
