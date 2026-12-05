/**
 * pnpm api:key <name> [scope ...]
 * Prints a new API key ONCE, and the entry to add to KIPORA_API_KEYS. Only the hash is stored.
 */
import { SCOPES, generateApiKey, type Scope } from "./auth.ts";

const [name, ...scopeArgs] = process.argv.slice(2);
if (!name) {
  console.error(`Usage: pnpm api:key <name> [${SCOPES.join(" ")}]   (default: all scopes)`);
  process.exit(1);
}
const bad = scopeArgs.filter((s) => !(SCOPES as readonly string[]).includes(s));
if (bad.length) {
  console.error(`Unknown scope(s): ${bad.join(", ")}. Valid: ${SCOPES.join(", ")}`);
  process.exit(1);
}
const { key, entry } = generateApiKey(name, scopeArgs.length ? (scopeArgs as Scope[]) : undefined);
console.log(`\nAPI key for "${name}" (shown only once, store it in a password manager):\n\n  ${key}\n`);
console.log("Add this entry to the KIPORA_API_KEYS JSON array in .env:\n");
console.log(`  ${JSON.stringify(entry)}\n`);
