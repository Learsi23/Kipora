/**
 * pnpm api:key <name> [scope ...] [--tenant <id>] [--agent <name> ...] [--widget --agent <name> --origin <url> ...]
 * Prints a new API key ONCE, and the entry to add to KIPORA_API_KEYS. Only the hash is stored.
 *  --tenant: the key belongs to that customer company and only sees its runs.
 *  --agent:  the key may only run these agents (repeat the flag for several).
 *  --widget: a PUBLIC key for the web chat widget: only /widget/chat, only --agent, only from --origin.
 */
import { parseArgs } from "node:util";
import { DEFAULT_SCOPES, SCOPES, generateApiKey, type Scope } from "./auth.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    tenant: { type: "string" },
    agent: { type: "string", multiple: true },
    origin: { type: "string", multiple: true },
    widget: { type: "boolean" },
  },
});
const [name, ...scopeArgs] = positionals;
const usage = () => {
  console.error(`Usage: pnpm api:key <name> [${SCOPES.filter((s) => s !== "widget").join(" ")}] [--tenant <id>] [--agent <name>]   (default: ${DEFAULT_SCOPES.join(" ")})`);
  console.error("       pnpm api:key <name> --widget --agent <name> --origin https://your-site.com [--tenant <id>]");
  process.exit(1);
};
if (!name) usage();
const bad = scopeArgs.filter((s) => !(SCOPES as readonly string[]).includes(s));
if (bad.length) {
  console.error(`Unknown scope(s): ${bad.join(", ")}. Valid: ${SCOPES.join(", ")}`);
  process.exit(1);
}
if (values.widget && (!values.agent?.length || !values.origin?.length)) {
  console.error("A widget key needs --agent <name> and --origin https://your-site.com (the web page that embeds the chat).");
  usage();
}
const scopes: Scope[] | undefined = values.widget ? ["widget"] : scopeArgs.length ? (scopeArgs as Scope[]) : undefined;
let result: ReturnType<typeof generateApiKey>;
try {
  result = generateApiKey(name!, scopes, { tenant: values.tenant, agents: values.agent, origins: values.origin });
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
const { key, entry } = result;
const who = values.tenant ? ` (tenant ${values.tenant})` : values.widget ? "" : " (platform key: sees every tenant)";
if (values.widget) {
  console.log(`\nWidget key for "${name}"${who}. It is PUBLIC (it goes in your web page) and can only chat with ${entry.agents!.join(", ")} from ${entry.origins!.join(", ")}:\n\n  ${key}\n`);
  console.log("Add it to your page:\n");
  console.log(`  <script src="https://YOUR-KIPORA-HOST/widget.js" data-key="${key}" data-agent="${entry.agents![0]}" defer></script>\n`);
} else {
  console.log(`\nAPI key for "${name}"${who} — shown only once, store it in a password manager:\n\n  ${key}\n`);
}
console.log("Add this entry to the KIPORA_API_KEYS JSON array in .env:\n");
console.log(`  ${JSON.stringify(entry)}\n`);
