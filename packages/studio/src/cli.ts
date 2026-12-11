#!/usr/bin/env node
/**
 * The kipora command.
 *   npx kipora init                                   prepares this folder (data, admin key, .env)
 *   npx kipora [start] [--port 4400]                  starts the server with Studio
 *   npx kipora key widget --agent <id> --origin <url> a key for the chat on a web page
 *   npx kipora key server --name <app> [--agent <id>] a key for your app's server (never in a browser)
 *   npx kipora forge <check|generate|assist|agent>    Kipora Forge from the console
 *
 * This file only prepares the process; the commands are in commands.ts and in @kipora/forge/cli.
 */
import { existsSync } from "node:fs";

// node:sqlite still says "experimental" on Node 22-24. Hide only that warning; the rest still shows.
const emitWarning = process.emitWarning.bind(process) as (...args: unknown[]) => void;
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === "string" ? warning : warning.message;
  if (text.includes("SQLite is an experimental feature")) return;
  emitWarning(warning, ...rest);
}) as typeof process.emitWarning;

// The .env of this folder (models, keys of cloud providers, Forge folders), if there is one.
if (existsSync(".env")) process.loadEnvFile(".env");

if (process.argv[2] === "forge") {
  process.argv.splice(2, 1);
  await import("@kipora/forge/cli");
} else {
  await import("./commands.ts");
}
