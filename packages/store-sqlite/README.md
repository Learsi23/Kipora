# @kipora/store-sqlite

A SQLite store for [Kipora](https://github.com/Learsi23/Kipora), built on Node's own `node:sqlite` (no native modules to compile). Triggers in the database keep the ledger append-only.

Requires Node.js 22.5 or later.

```sh
npm install @kipora/store-sqlite
```

## Example

```ts
import { Kipora } from "@kipora/core";
import { sqliteStore } from "@kipora/store-sqlite";

const kipora = new Kipora({
  store: sqliteStore("kipora.db"),
  providers: [/* ... */],
  agents: [/* ... */],
});
```

## What is in it

- `sqliteStore(path)`: runs, events, threads, approvals and costs.
- `sqliteVectorStore(path)`: vectors for knowledge bases and memory.
- `sqliteSubjectKeys(path)`: per-person encryption keys for the GDPR right to erasure. Keep them in a separate file from the ledger, so that old backups of the ledger do not contain the keys.

For several processes or servers, use `@kipora/store-postgres`.

## The "SQLite is an experimental feature" warning

Some Node.js versions print this warning the first time `node:sqlite` is used. It is harmless. To hide it in your own program, start Node with:

```sh
node --disable-warning=ExperimentalWarning app.js
```

The `npx kipora` command already hides it.

## License

MIT
