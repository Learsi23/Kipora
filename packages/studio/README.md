# kipora

A server with **Studio**: a panel in the browser where anyone can create, try and publish safe AI agents, without writing code. Every conversation is recorded in Kipora's tamper-evident ledger.

Part of [Kipora](https://github.com/Learsi23/Kipora). Requires Node.js 22.5 or later.

## Start

In an empty folder:

```sh
npx kipora init   # once: creates kipora-data/, a .env for the models and your admin key
npx kipora        # starts the server; open http://127.0.0.1:4400
```

`init` shows the admin key once. Paste it in Studio to sign in, and keep it secret: whoever has it controls your agents.

By default the agents use Ollama on your computer. Edit `.env` to use Gemini or another provider.

## Commands

```sh
npx kipora init [--dev]                              # prepare this folder (--dev: a fixed test key, only on your own computer)
npx kipora [--port 4400] [--host 127.0.0.1] [--dir kipora-data]
npx kipora key widget --agent <id> --origin <url>    # key for the chat widget on a web page
npx kipora key server --name <app> [--agent <id>]    # key for your app's server
npx kipora key rotate                                # a new admin key; the old one stops working
npx kipora forge ...                                 # Kipora Forge (see below)
```

## Kipora Forge

`npx kipora forge` describes an API as a schema, checks it and generates the project from templates. It is included in this package. See [@kipora/forge](https://www.npmjs.com/package/@kipora/forge).

## License

MIT
