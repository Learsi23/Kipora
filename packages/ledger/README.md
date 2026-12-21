# @kipora/ledger

The append-only, hash-chained event ledger used by [Kipora](https://github.com/Learsi23/Kipora). Each event carries the hash of the one before it, so any change to the history is detected. Runs can also be signed with Ed25519.

Requires Node.js 22.5 or later.

```sh
npm install @kipora/ledger
```

## Example

```ts
import { Ledger, MemoryStore } from "@kipora/ledger";

const ledger = new Ledger(new MemoryStore());
await ledger.append("run-1", "run.started", { agent: "support" });
await ledger.append("run-1", "run.completed", { output: "Done" });

console.log(await ledger.verify("run-1")); // { ok: true, ... }
```

## What is in it

- Event types, `canonicalJson`, `computeHash`, `verifyChain`.
- The `Store` and `VectorStore` interfaces, with `MemoryStore` and `MemoryVectorStore`.
- `redact()`: secrets are removed before they are written.
- `encryptedStore()`: AES-256-GCM at rest, with key rotation; the hash chain still verifies.
- Per-person keys (`MemorySubjectKeyStore`): erasing a person's key makes their data unreadable (GDPR), while the chain stays valid.
- Ed25519 signing of runs and offline verification of exported runs.

Stores for real use: `@kipora/store-sqlite` and `@kipora/store-postgres`.

## License

MIT
