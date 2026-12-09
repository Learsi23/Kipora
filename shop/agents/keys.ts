/**
 * pnpm keys: creates Kipora's API keys once and puts each where it is read. Never printed.
 *
 *   agents/kipora-keys.json   what Kipora accepts (only hashes) + the key of the /panel
 *   .NET API (user-secrets)   Kipora:ApiKey, to start the follow-up, send signals and decide approvals
 *   web/.env.local            KIPORA_SUPPORT_KEY, for the customers' chat (server side only)
 *
 * Run it again with --new to replace them all (then restart the three parts).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { generateApiKey } from "@kipora/server";
import { botAgentNames } from "./bots.ts";

if (existsSync("kipora-keys.json") && !process.argv.includes("--new")) {
  console.log("The keys already exist. To replace them: pnpm keys --new");
  process.exit(0);
}

const panel = generateApiKey("panel");
// The .NET API: only the agent and workflow it starts, and it may decide approvals.
const staff = ["briefing", "restock", "content", "reviews", "risk", "catalog"];
const api = generateApiKey("tiendaza-api", ["runs:read", "runs:write", "approvals:decide"], { agents: ["backoffice", "order-follow-up", ...staff, ...botAgentNames()] });
// The website's server: only the customer bots, and it may give each run the bot's instructions (runs:context).
const web = generateApiKey("tiendaza-web", ["runs:write", "runs:context"], { agents: ["support", ...botAgentNames()] });

writeFileSync("kipora-keys.json", JSON.stringify({ panel: panel.key, entries: [panel.entry, api.entry, web.entry] }, null, 2));

execFileSync("dotnet", ["user-secrets", "set", "Kipora:ApiKey", api.key, "--project", "../src/Tiendaza.Api"], { stdio: "ignore" });

mkdirSync("../web", { recursive: true }); // in case the website does not exist yet
const envFile = "../web/.env.local";
const lines = existsSync(envFile) ? readFileSync(envFile, "utf8").split(/\r?\n/).filter((l) => l && !l.startsWith("KIPORA_SUPPORT_KEY=")) : [];
writeFileSync(envFile, [...lines, `KIPORA_SUPPORT_KEY=${web.key}`, ""].join("\n"));

console.log("Done: agents/kipora-keys.json, the API's user-secrets (Kipora:ApiKey) and web/.env.local (KIPORA_SUPPORT_KEY).");
console.log('The /panel key is "panel" in agents/kipora-keys.json.');
