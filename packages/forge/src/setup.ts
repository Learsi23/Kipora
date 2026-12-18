/**
 * kipora forge setup <project folder>
 *
 * Gives a generated API what it needs before its first start, without typing three
 * `dotnet user-secrets` commands by hand: the administrator's email and password, and the key
 * that signs the sign-in tokens. They go to .NET's user secrets (in your user profile), never
 * into the project folder, so they are never committed by mistake.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import { runCommand, type Runner } from "./run.ts";

/** The API project of a generated folder: src/<Name>.Api/<Name>.Api.csproj. */
export function findApiProject(folder: string): string | undefined {
  const src = join(resolve(folder), "src");
  if (!existsSync(src)) return undefined;
  for (const dir of readdirSync(src)) {
    if (!dir.endsWith(".Api")) continue;
    const csproj = join(src, dir, `${dir}.csproj`);
    if (existsSync(csproj)) return csproj;
  }
  return undefined;
}

/** What is wrong with an administrator password, or null. The same rules as the API (ASP.NET Identity). */
export function passwordProblem(password: string): string | null {
  if (password.length < 10) return "at least 10 characters";
  if (!/[a-z]/.test(password)) return "a small letter";
  if (!/[A-Z]/.test(password)) return "a capital letter";
  if (!/[0-9]/.test(password)) return "a digit";
  return null;
}

export const looksLikeEmail = (text: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);

/** A new signing key: 48 random bytes, as Base64. */
export const newSigningKey = () => randomBytes(48).toString("base64");

/** The secrets already set for the project (names only matter here). */
export async function secretNames(csproj: string, run: Runner = runCommand): Promise<Set<string>> {
  const r = await run("dotnet", ["user-secrets", "list", "--project", csproj], resolve("."));
  const names = new Set<string>();
  if (!r.ok) return names;
  for (const line of r.output.split(/\r?\n/)) {
    const i = line.indexOf(" = ");
    if (i > 0) names.add(line.slice(0, i).trim());
  }
  return names;
}

/** Asks questions on one reader; with `hidden`, what is typed is not shown (passwords). */
function asker() {
  const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY === true });
  let muted = false;
  const out = rl as unknown as { _writeToOutput: (s: string) => void };
  const write = out._writeToOutput.bind(rl);
  out._writeToOutput = (s: string) => { if (!muted) write(s); };
  const lines: string[] = [];
  const waiting: Array<(line: string) => void> = [];
  rl.on("line", (line) => { const w = waiting.shift(); if (w) w(line); else lines.push(line); });
  rl.on("close", () => { for (const w of waiting.splice(0)) w(""); });
  return {
    ask(question: string, hidden = false): Promise<string> {
      stdout.write(question);
      muted = hidden;
      return new Promise<string>((done) => {
        const answer = (line: string) => { muted = false; if (hidden) stdout.write("\n"); done(line.trim()); };
        const ready = lines.shift();
        if (ready !== undefined) answer(ready); else waiting.push(answer);
      });
    },
    close: () => rl.close(),
  };
}

export async function setup(args: string[], run: Runner = runCommand): Promise<number> {
  const folder = args.find((a) => !a.startsWith("--")) ?? ".";
  const csproj = findApiProject(folder);
  if (!csproj) {
    console.error(`No API project in ${resolve(folder)}: give the folder Forge generated (it has src/<Name>.Api inside).`);
    return 2;
  }
  const reset = args.includes("--reset");
  const set = await secretNames(csproj, run);
  const has = (k: string) => set.has(k) && !reset;
  console.log(`Setting up ${csproj}\n`);

  const secrets: Array<[string, string]> = [];
  const q = asker();
  const prompt = q.ask;
  if (has("Seed:AdminEmail") && has("Seed:AdminPassword")) {
    console.log("The administrator is already set (use --reset to choose them again).");
  } else {
    let email = "";
    while (!looksLikeEmail(email)) {
      email = await prompt("Administrator's email: ");
      if (!email && !stdin.readable) { q.close(); console.error("No answer."); return 2; }
    }
    let password = "";
    for (;;) {
      password = await prompt("Administrator's password (not shown): ", true);
      if (!password && !stdin.readable) { q.close(); console.error("No answer."); return 2; }
      const problem = passwordProblem(password);
      if (problem) { console.log(`It needs ${problem}. Try again.`); continue; }
      if ((await prompt("The same password again: ", true)) === password) break;
      console.log("They are not the same. Try again.");
    }
    secrets.push(["Seed:AdminEmail", email], ["Seed:AdminPassword", password]);
  }
  q.close();
  if (has("Jwt:SigningKey")) console.log("The signing key is already set.");
  else secrets.push(["Jwt:SigningKey", newSigningKey()]);

  for (const [key, value] of secrets) {
    const r = await run("dotnet", ["user-secrets", "set", key, value, "--project", csproj], resolve("."));
    if (!r.ok) {
      console.error(`Could not save ${key}:\n${r.output}`);
      return 1;
    }
    console.log(`Saved ${key}.`);
  }
  console.log([
    "",
    "Done. The administrator is created the first time the API starts; changing these later does not",
    "change an administrator who already exists (sign in and change the password instead).",
    "",
    "Next, from the project folder:",
    "  docker compose up -d --wait        (the database; Docker Desktop must be running)",
    `  dotnet run --project ${csproj.replace(/\\/g, "/").replace(/^.*\/(src\/[^/]+)\/[^/]+$/, "$1")}`,
  ].join("\n"));
  return 0;
}
