# @kipora/spec

Agents described as data. A JSON spec (facts, documents, requests to collect, handoffs and guard rules) is checked and compiled into a safe [Kipora](https://github.com/Learsi23/Kipora) agent. It also contains the creator assistant, which writes a spec from a business owner's own words.

Requires Node.js 22.5 or later.

```sh
npm install @kipora/spec @kipora/core
```

## Example

```ts
import { readFile } from "node:fs/promises";
import { parseSpec } from "@kipora/spec";

const checked = parseSpec(JSON.parse(await readFile("smile-clinic.json", "utf8")));
if (!checked.ok) {
  console.error(checked.errors.join("\n"));
} else {
  console.log(`The spec "${checked.spec.id}" is valid.`);
}
```

`compileSpec(spec, host)` turns a valid spec into an agent with its tools and guard rules.

The easiest way to use specs is Studio: `npx kipora`, from the `kipora` package.

## License

MIT
