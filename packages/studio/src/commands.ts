/**
 * The commands of kipora (cli.ts loads .env first and sends "kipora forge ..." to Forge).
 *   npx kipora init [--dev]                           prepares this folder (data, admin key, .env)
 *   npx kipora [start] [--port 4400]                  starts the server with Studio
 *   npx kipora key widget --agent <id> --origin <url> a key for the chat on a web page
 *   npx kipora key server --name <app> [--agent <id>] a key for your app's server (never in a browser)
 *   npx kipora key rotate                             a new admin key in place of the old one
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { generateApiKey } from "@kipora/server";
import { Guard } from "@kipora/guard";
import { DEFAULT_DIR, DEFAULT_PORT, DEV_ADMIN_KEY, addKey, initStudio, missingOllamaModels, rotateAdminKey, startStudio, usesDevKey } from "./server.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string" },
    dir: { type: "string" },
    host: { type: "string" },
    agent: { type: "string" },
    origin: { type: "string" },
    name: { type: "string" },
    dev: { type: "boolean" },
    heartbeat: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

const command = positionals[0] ?? "start";
const dir = values.dir ?? DEFAULT_DIR;

if (values.help || command === "help") {
  console.log(`Kipora

  npx kipora init                                     Prepare this folder (once)
       --dev         use the test admin key (${DEV_ADMIN_KEY}), only on this computer
  npx kipora                                          Start the server with Studio
       --port 4400   --host 127.0.0.1   --dir kipora-data
  npx kipora key widget --agent <id> --origin <url>   Key for the chat widget on a web page
  npx kipora key server --name <app> [--agent <id>]   Key for your app's server to call the API
  npx kipora key rotate                               A new admin key (the old one stops working)
  npx kipora forge                                    Kipora Forge: check, generate, assist, agent
  npx kipora guard status                             Kipora Guard: open incidents and active blocks
  npx kipora guard source add --name <system> [--heartbeat 15]   A system that sends signed events
  npx kipora guard unblock <ip|account|key>           Lift every block on it (also if Studio is out of reach)`);
  process.exit(0);
}

if (command === "init") {
  const r = initStudio({ dir, dev: values.dev === true });
  console.log(`\nReady: ${r.dir}`);
  if (r.createdEnv) console.log("Created .env (models to use). Edit it if you want Gemini or another model.");
  if (r.adminKey === DEV_ADMIN_KEY) {
    console.log(`\nTest admin key (for trying Kipora on this computer):\n\n  ${r.adminKey}\n`);
    console.log('Everybody knows this key: it only works on this computer. Before you put Kipora anywhere else, run "npx kipora key rotate".');
  } else if (r.adminKey) {
    console.log(`\nYour admin key (also saved in ${join(dir, "admin-key.txt")}):\n\n  ${r.adminKey}\n`);
    console.log("You will paste it in Studio to log in. Keep it secret: whoever has it controls your agents.");
  } else {
    console.log(values.dev
      ? 'The admin key already existed, so --dev changed nothing (to start again with the test key, delete the folder ' + dir + ' first).'
      : "The admin key already existed (it is not shown again).");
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
    if (err instanceof Error && err.message.startsWith("The admin key is still the test key")) {
      console.error(`
${err.message}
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
  Security (Guard): ${s.guard ? `on, watching Kipora${s.guard.logs.length ? ` and the logs ${s.guard.logs.map((l) => l.name).join(", ")}` : ""}; alerts in Studio > Security` : "off (KIPORA_GUARD=off)"}${s.devKey ? `

  Admin key: the TEST key (${DEV_ADMIN_KEY}). Fine on this computer; run "npx kipora key rotate" before anyone else can reach it.` : ""}
\nCtrl+C to stop.`);
  // Without the model the first message fails with a technical error: say it now, in plain words.
  const missing = await missingOllamaModels(s.ollamaModels, process.env.OLLAMA_URL);
  if (missing === null) {
    const chat = s.ollamaModels.slice(0, -1).some((m) => m.startsWith("ollama/"));
    console.warn(chat
      ? `
Ollama is not answering on this computer, and your .env uses it for the agents.
  Install it from https://ollama.com and open it, or put a Gemini key in .env (GEMINI_API_KEY) and
  KIPORA_MODELS=gemini/gemini-2.5-flash. Until then, agents cannot answer.`
      : `
Ollama is not answering on this computer. Agents work, but knowledge blocks (documents) need it
  to read the documents: install it from https://ollama.com, open it and run: ollama pull ${s.ollamaModels.at(-1)!.slice("ollama/".length)}`);
  } else if (missing.length) {
    console.warn(`
These Ollama models are not downloaded yet, so agents cannot use them. Run:
${missing.map((m) => `  ollama pull ${m}`).join("\n")}
${missing.includes("qwen2.5:14b") ? "(qwen2.5:14b is about 9 GB.) " : ""}You do not need to restart Kipora afterwards.`);
  }
} else if (command === "key" && positionals[1] === "rotate") {
  if (!existsSync(join(dir, "keys.json"))) {
    console.error(`${dir} is not ready: run "npx kipora init" first`);
    process.exit(1);
  }
  const wasDev = usesDevKey(dir);
  const key = rotateAdminKey(dir);
  console.log(`\nNew admin key (also saved in ${join(dir, "admin-key.txt")}):\n\n  ${key}\n`);
  console.log(`The ${wasDev ? "test key" : "old key"} stops working when you restart Kipora. Log in to Studio again with this one.\n`);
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
    console.error("Usage: npx kipora key server --name my-app [--agent smile-clinic]   (name: lowercase letters, digits, -)");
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
} else if (command === "guard") {
  if (!existsSync(join(dir, "keys.json"))) {
    console.error(`${dir} is not ready: run "npx kipora init" first`);
    process.exit(1);
  }
  // Works with the server running or stopped: it opens Guard's own database.
  const guard = new Guard({ store: join(dir, "guard.db") });
  const sub = positionals[1];
  try {
    if (sub === "status" || !sub) {
      const open = guard.store.incidents({ status: "open" });
      const blocks = guard.store.blocks({ active: true });
      console.log(`\nKipora Guard: ${open.length} open incident${open.length === 1 ? "" : "s"}, ${blocks.length} active block${blocks.length === 1 ? "" : "s"}\n`);
      for (const i of open.slice(0, 20)) console.log(`  ${guard.summary(i)}`);
      for (const b of blocks) console.log(`  blocked ${b.kind} ${b.value} (${b.reason}) ${b.expiresAt ? `until ${b.expiresAt}` : "until lifted"}`);
      console.log("\nDecide in Studio > Security.\n");
    } else if (sub === "source" && positionals[2] === "add") {
      const heartbeat = values.heartbeat ? Number(values.heartbeat) : null;
      if (!values.name || (heartbeat !== null && !(heartbeat >= 1))) {
        console.error("Usage: npx kipora guard source add --name my-shop [--heartbeat 15]");
        process.exit(1);
      }
      const s = guard.addSource(values.name, heartbeat);
      console.log(`
Source "${s.name}". Put these lines in that system's server settings, never in browser code:

  KIPORA_GUARD_URL=http://localhost:${values.port ?? DEFAULT_PORT}
  KIPORA_GUARD_SOURCE=${s.id}
  KIPORA_GUARD_SECRET=${s.secret}

The secret is shown only now. No restart needed.
`);
    } else if (sub === "unblock" && positionals[2]) {
      const value = positionals[2];
      let n = 0;
      for (const b of guard.store.blocks({ active: true })) if (b.value === value && guard.lift(b.id, "admin:console")) n++;
      console.log(n ? `Lifted ${n} block${n === 1 ? "" : "s"} on ${value}.` : `Nothing is blocked for ${value}.`);
    } else {
      console.error("Usage: npx kipora guard status | guard source add --name <system> | guard unblock <value>");
      process.exit(1);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  } finally {
    guard.close();
  }
} else {
  console.error(`Unknown command "${positionals.join(" ")}". Try: npx kipora help`);
  process.exit(1);
}
