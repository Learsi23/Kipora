# @kipora/store-postgres

A PostgreSQL store for [Kipora](https://github.com/Learsi23/Kipora), for several processes or servers. Triggers and grants keep the ledger append-only, and an advisory lock makes sure only one process works on a run at a time.

Requires Node.js 22.5 or later.

```sh
npm install @kipora/store-postgres
```

## Example

```ts
import { Kipora } from "@kipora/core";
import { migrate, postgresStore } from "@kipora/store-postgres";

// Once, with a user that may create tables; it also gives the app's role the rights it needs.
await migrate(process.env.KIPORA_PG_ADMIN_URL!, { appRole: "kipora_app" });

const kipora = new Kipora({
  store: postgresStore(process.env.KIPORA_PG_URL!), // the app's role: it cannot change history
  providers: [/* ... */],
  agents: [/* ... */],
});
```

## What is in it

- `migrate()`, `SCHEMA_SQL`, `grantsSql()`.
- `postgresStore()`: runs, events, threads, approvals and costs.
- `PostgresVectorStore`: vectors for knowledge bases and memory.
- `postgresSubjectKeys()`: per-person encryption keys for the GDPR right to erasure.

## License

MIT
