# @kipora/forge

**Experimental.** Kipora Forge describes an API as a schema (`forge.json`: entities, fields, relations, roles), checks the design and generates the project from templates. An assistant can write the first design from a plain-language description, and an agent can then work with the generated API.

Part of [Kipora](https://github.com/Learsi23/Kipora). Requires Node.js 22.5 or later.

You normally use it through the `kipora` package:

```sh
npx kipora forge check forge.json
npx kipora forge assist "A small CRM: companies, contacts and deals" --save forge.json
npx kipora forge generate forge.json --out my-api
npx kipora forge setup my-api
npx kipora forge agent --api http://localhost:5000 "Which deals close this month?"
```

## What it generates

The template pack included today, `lear-api`, makes an **ASP.NET Core 10** multi-tenant API on **PostgreSQL**: sign-in with JWT and refresh rotation, users and roles, API keys for programs, an audit log, Row-Level Security (each tenant only sees its own rows), personal-data export and erasure (GDPR) and integration tests. To build and run it you need the .NET 10 SDK and Docker.

The boilerplate it starts from **comes with this package** (`templates/lear-api`, MIT): a project is yours from the first file. To start from a boilerplate of your own instead, pass `--base <folder>` (or set `KIPORA_FORGE_BASES`). A boilerplate may carry a `forge-template.json` with its name (`{ "sourceName": "Starter" }`); without one, `lear-api` expects the name `Kundkollen`.

Generating again after you change `forge.json` updates the project, and never overwrites a file you edited by hand.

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
