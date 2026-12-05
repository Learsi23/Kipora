/**
 * pnpm api:key <name> [scope ...] [--tenant <id>]
 * Prints a new API key ONCE, and the entry to add to KIPORA_API_KEYS. Only the hash is stored.
 * --tenant: the key belongs to that customer company and only sees its runs.
 */
import { parseArgs } from "node:util";
import { DEFAULT_SCOPES, SCOPES, generateApiKey, type Scope } from "./auth.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { tenant: { type: "string" } } });
const [name, ...scopeArgs] = positionals;
if (!name) {
  console.error(`Usage: pnpm api:key <name> [${SCOPES.join(" ")}] [--tenant <id>]   (default: ${DEFAULT_SCOPES.join(" ")})`);
  process.exit(1);
}
const bad = scopeArgs.filter((s) => !(SCOPES as readonly string[]).includes(s));
if (bad.length) {
  console.error(`Unknown scope(s): ${bad.join(", ")}. Valid: ${SCOPES.join(", ")}`);
  process.exit(1);
}
const { key, entry } = generateApiKey(name, scopeArgs.length ? (scopeArgs as Scope[]) : undefined, { tenant: values.tenant });
console.log(`\nAPI key for "${name}"${values.tenant ? ` (tenant ${values.tenant})` : " (platform key: sees every tenant)"} — shown only once, store it in a password manager:\n\n  ${key}\n`);
console.log("Add this entry to the KIPORA_API_KEYS JSON array in .env:\n");
console.log(`  ${JSON.stringify(entry)}\n`);
