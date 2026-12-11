/**
 * The commands of kipora (cli.ts loads .env first and sends "kipora forge ..." to Forge).
 *   npx kipora init                                   prepares this folder (data, admin key, .env)
 *   npx kipora [start] [--port 4400]                  starts the server with Studio
 *   npx kipora key widget --agent <id> --origin <url> a key for the chat on a web page
 *   npx kipora key server --name <app> [--agent <id>] a key for your app's server (never in a browser)
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { generateApiKey } from "@kipora/server";
import { DEFAULT_DIR, DEFAULT_PORT, addKey, initStudio, startStudio } from "./server.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string" },
    dir: { type: "string" },
    host: { type: "string" },
    agent: { type: "string" },
    origin: { type: "string" },
    name: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

const command = positionals[0] ?? "start";
const dir = values.dir ?? DEFAULT_DIR;

if (values.help || command === "help") {
  console.log(`Kipora

  npx kipora init                                     Prepare this folder (once)
  npx kipora                                          Start the server with Studio
       --port 4400   --host 127.0.0.1   --dir kipora-data
  npx kipora key widget --agent <id> --origin <url>   Key for the chat widget on a web page
  npx kipora key server --name <app> [--agent <id>]   Key for your app's server to call the API
  npx kipora forge                                    Kipora Forge: check, generate, assist, agent`);
  process.exit(0);
}

if (command === "init") {
  const r = initStudio({ dir });
  console.log(`\nReady: ${r.dir}`);
  if (r.createdEnv) console.log("Created .env (models to use). Edit it if you want Gemini or another model.");
  if (r.adminKey) {
    console.log(`\nYour admin key (also saved in ${join(dir, "admin-key.txt")}):\n\n  ${r.adminKey}\n`);
    console.log("You will paste it in Studio to log in. Keep it secret: whoever has it controls your agents.");
  } else {
    console.log("The admin key already existed (it is not shown again).");
  }
  console.log("\nNext: npx kipora   and open http://localhost:4400/studio\n");
} else if (command === "start") {
  if (!existsSync(join(dir, "keys.json"))) {
    console.log("First time here: preparing the folder...");
    const r = initStudio({ dir });
    if (r.adminKey) console.log(`\nYour admin key (also in ${join(dir, "admin-key.txt")}):\n\n  ${r.adminKey}\n`);
  }
  const port = values.port ? Number(values.port) : DEFAULT_PORT;
  let s: Awaited<ReturnType<typeof startStudio>>;
  try {
    s = await startStudio({ dir, port, ...(values.host ? { hostname: values.host } : {}) });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
      console.error(`
Port ${port} is already in use: Kipora may already be running (close that window), or use --port 4401.
`);
      process.exit(1);
    }
    throw err;
  }
  console.log(`\nKipora is running
  Studio:  http://localhost:${s.port}/studio
  Panel:   http://localhost:${s.port}/panel
  Models:  ${s.models.join(" -> ")}
  Published agents: ${s.loaded.length ? s.loaded.join(", ") : "none yet"}
  Projects (Forge): ${s.forge ? `on, in ${process.env.KIPORA_FORGE_ROOT}` : "off (set KIPORA_FORGE_ROOT in .env)"}
\nCtrl+C to stop.`);
} else if (command === "key" && positionals[1] === "widget") {
  if (!values.agent || !values.origin) {
    console.error("Usage: npx kipora key widget --agent <id> --origin https://your-site.com");
    process.exit(1);
  }
  const origin = new URL(values.origin).origin;
  const { key, entry } = generateApiKey(`widget-${values.agent}-${Date.now().toString(36)}`, ["widget"], { agents: [values.agent], origins: [origin] });
  addKey(dir, entry);
  console.log(`\nWidget key for "${values.agent}", only from ${origin}. It is public: it goes in your web page.\n`);
  console.log(`  <script src="http://localhost:${values.port ?? DEFAULT_PORT}/widget.js" data-key="${key}" data-agent="${values.agent}" defer></script>\n`);
  console.log("Restart Kipora so it reads the new key. In production, use your server's https address in src.\n");
} else if (command === "key" && positionals[1] === "server") {
  if (!values.name || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(values.name)) {
    console.error("Usage: npx kipora key server --name my-app [--agent clinica-sonrisa]   (name: lowercase letters, digits, -)");
    process.exit(1);
  }
  const { key, entry } = generateApiKey(`server-${values.name}`, ["runs:read", "runs:write"], values.agent ? { agents: [values.agent] } : {});
  addKey(dir, entry);
  console.log(`
Server key "${values.name}"${values.agent ? ` (only agent "${values.agent}")` : " (all agents)"}:

  ${key}
`);
  console.log("Put it in your app's server settings (.env.local, appsettings, secrets), NEVER in browser code.");
  console.log("It is shown only now. Restart Kipora so it reads the new key.\n");
} else {
  console.error(`Unknown command "${positionals.join(" ")}". Try: npx kipora help`);
  process.exit(1);
}
