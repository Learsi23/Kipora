# @kipora/forge

**Experimental.** Kipora Forge describes an API as a schema (`forge.json`: entities, fields, relations, roles), checks the design and generates the project from templates. An assistant can write the first design from a plain-language description, and an agent can then work with the generated API.

Part of [Kipora](https://github.com/Learsi23/Kipora). Requires Node.js 22.5 or later.

You normally use it through the `kipora` package:

```sh
npx kipora forge check forge.json
npx kipora forge assist "A small CRM: companies, contacts and deals" --save forge.json
npx kipora forge generate forge.json --out my-api --base <your boilerplate folder>
npx kipora forge setup my-api
npx kipora forge agent --api http://localhost:5000 "Which deals close this month?"
```

## Important: generating needs your own boilerplate

`check` and `assist` work on their own. `generate` builds the project from a **boilerplate folder you provide** (`--base`), through a template pack. The pack included today, `lear-api`, expects an ASP.NET Core multi-tenant API with PostgreSQL Row-Level Security. No boilerplate is shipped in this package.

The `examples` folder contains a complete design (`kundkollen-crm.json`) and the description it was written from.

## Use from code

```ts
import { readFile } from "node:fs/promises";
import { checkForge } from "@kipora/forge";

const check = checkForge(JSON.parse(await readFile("forge.json", "utf8")));
for (const issue of check.issues) console.log(issue.severity, issue.path, issue.message);
console.log(check.ok ? "The design is valid." : "Fix the errors first.");
```

## License

MIT
