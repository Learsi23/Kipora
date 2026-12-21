/**
 * The whole of "forge generate", as a function: the CLI and Studio both call it.
 *
 *  1. check the schema (F1) and the pack's own rules;
 *  2. the first time, copy the boilerplate into the empty folder;
 *  3. plan the changes (create, update, delete, conflict) and write them;
 *  4. add a database migration with Row-Level Security for the new tables;
 *  5. optionally, build the project and run its tests.
 *
 * Long steps (dotnet) run as child processes without blocking, so a server can call it.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { applyGeneration, copyBase, MANIFEST, planGeneration, type Manifest } from "./generate.ts";
import type { Pack } from "./pack.ts";
import { bundledBase } from "./bundled.ts";
import { PACKS } from "./packs/index.ts";
import { resolveProject, type ForgeIssue, type ForgeProject } from "./resolve.ts";

export interface ForgeCheck {
  ok: boolean;
  project: ForgeProject | null;
  pack: Pack | null;
  issues: ForgeIssue[];
}

/** F1's checks plus the template pack's own rules. `ok` is false when there is any error. */
export function checkForge(input: unknown): ForgeCheck {
  const { project, issues } = resolveProject(input);
  const pack = project ? PACKS[project.template] ?? null : null;
  const all = [...issues];
  if (project && !pack) {
    all.push({ code: "unknown_template", severity: "error", path: "template", message: `There is no template pack "${project.template}". Packs: ${Object.keys(PACKS).join(", ")}.` });
  }
  if (project && pack) all.push(...pack.check(project));
  const ok = !!project && !!pack && !all.some((i) => i.severity === "error");
  return { ok, project, pack, issues: all };
}

export interface CommandResult {
  ok: boolean;
  output: string;
}

/** Runs a command. Replaceable in tests. */
export type Runner = (cmd: string, args: string[], cwd: string) => Promise<CommandResult>;

export const runCommand: Runner = (cmd, args, cwd) => new Promise((done) => {
  const child = spawn(cmd, args, { cwd, env: process.env });
  let output = "";
  child.stdout.on("data", (d) => { output += d; });
  child.stderr.on("data", (d) => { output += d; });
  child.on("error", (err) => done({ ok: false, output: `${output}${err.message}` }));
  child.on("close", (code) => done({ ok: code === 0, output }));
});

export interface ForgeRunOptions {
  /** The forge.json content (the simple form). */
  input: unknown;
  /** Its text, written as forge.json in the project as it is. Default: the input as JSON. */
  inputText?: string;
  /** The project folder: empty (or missing) the first time. */
  outDir: string;
  /** The boilerplate to copy the first time. */
  baseDir?: string;
  /** Show the changes, write nothing. */
  dryRun?: boolean;
  /** Add a database migration when something changed. Default true. */
  migration?: boolean;
  /** Build the project and run its tests at the end. */
  verify?: boolean;
  log?: (line: string) => void;
  run?: Runner;
}

export interface ForgeChange {
  path: string;
  action: "create" | "update" | "unchanged" | "delete" | "conflict";
  reason?: string;
}

export interface ForgeRunResult {
  ok: boolean;
  /** Where it stopped, or "done". */
  stage: "check" | "base" | "migration" | "verify" | "done";
  issues: ForgeIssue[];
  /** The project folder was created now from the boilerplate. */
  created: boolean;
  changes: ForgeChange[];
  conflicts: number;
  migration?: { file?: string; empty?: boolean; output?: string };
  verify?: { ok: boolean; output: string };
  message?: string;
}

const tail = (text: string, lines = 60) => text.split(/\r?\n/).slice(-lines).join("\n");

/** Adds a migration and Forge's own lines to it. */
async function migrate(o: { out: string; project: ForgeProject; pack: Pack; newTables: string[]; first: boolean; run: Runner; log: (l: string) => void }):
  Promise<{ ok: boolean; file?: string; empty?: boolean; output?: string }> {
  const mig = o.pack.migration!;
  const dir = join(o.out, mig.project(o.project), mig.outputDir);
  const before = new Set(existsSync(dir) ? readdirSync(dir) : []);
  const count = [...before].filter((f) => /_Forge\d+\.cs$/.test(f)).length;
  // the first migration of the project, whatever the manifest says (a previous attempt may have failed)
  const isFirst = o.first || before.size === 0;
  const name = isFirst ? "InitialCreate" : `Forge${count + 2}`;
  o.log(`> dotnet restore`);
  // dotnet ef builds the project but does not restore its packages
  const restore = await o.run("dotnet", ["restore"], o.out);
  if (!restore.ok) return { ok: false, output: tail(restore.output) };
  o.log(`> dotnet ef migrations add ${name}`);
  const r = await o.run("dotnet", ["ef", "migrations", "add", name, "--project", mig.project(o.project), "--output-dir", mig.outputDir], o.out);
  if (!r.ok) return { ok: false, output: tail(r.output) };

  const file = existsSync(dir) ? readdirSync(dir).find((f) => !before.has(f) && f.endsWith(`_${name}.cs`)) : undefined;
  if (!file) return { ok: false, output: "dotnet ef did not write the migration file" };
  const path = join(dir, file);
  let text = readFileSync(path, "utf8");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const up = /(protected override void Up\(MigrationBuilder migrationBuilder\)\r?\n\s*\{)([\s\S]*?)(\r?\n {8}\})/.exec(text);
  if (up && up[2]!.trim() === "") {
    o.log("Nothing changed in the database: the empty migration is removed.");
    // the model did not change, so the snapshot did not either: removing the two new files is enough
    for (const f of readdirSync(dir)) if (!before.has(f)) rmSync(join(dir, f));
    return { ok: true, empty: true };
  }
  const patch = mig.patch(o.project, o.newTables, isFirst);
  const block = (code: string) => eol + code.split("\n").map((l) => " ".repeat(12) + l).join(eol) + eol;
  if (patch.up && up) text = text.replace(up[0], `${up[1]}${up[2]}${eol}${block(patch.up).trimEnd()}${up[3]}`);
  if (patch.down) text = text.replace(/(protected override void Down\(MigrationBuilder migrationBuilder\)\r?\n\s*\{)/, (m) => m + block(patch.down).trimEnd() + eol);
  writeFileSync(path, text);
  o.log(`Migration ${file} added${patch.up ? " (with Row-Level Security for the new tables)" : ""}.`);
  return { ok: true, file };
}

export async function runForge(o: ForgeRunOptions): Promise<ForgeRunResult> {
  const log = o.log ?? (() => {});
  const run = o.run ?? runCommand;
  const checked = checkForge(o.input);
  const base = { issues: checked.issues, created: false, changes: [] as ForgeChange[], conflicts: 0 };
  if (!checked.ok) return { ...base, ok: false, stage: "check", message: "The schema has errors: nothing was generated." };
  const project = checked.project!;
  const pack = checked.pack!;
  const out = resolvePath(o.outDir);

  const isNew = !existsSync(out) || readdirSync(out).length === 0;
  if (isNew) {
    // Your own boilerplate when given, else the template that comes with Forge.
    const baseDir = o.baseDir ?? bundledBase(pack);
    const from = o.baseDir ?? `Forge's built-in ${pack.name} template`;
    if (!baseDir) return { ...base, ok: false, stage: "base", message: `${out} is empty, and Forge has no built-in template for ${pack.name}: give a boilerplate (--base).` };
    if (!existsSync(baseDir)) return { ...base, ok: false, stage: "base", message: `The boilerplate ${baseDir} does not exist.` };
    if (o.dryRun) return { ...base, ok: true, stage: "done", message: `Would create ${out} from ${from}.` };
    try {
      const copied = copyBase({ baseDir: resolvePath(baseDir), outDir: out, pack, project });
      log(`Created ${out} from ${from} (${copied.length} files).`);
    } catch (err) {
      return { ...base, ok: false, stage: "base", message: (err as Error).message };
    }
  }

  const plan = planGeneration({ outDir: out, pack, project });
  const changes = plan.changes.map(({ path, action, reason }) => ({ path, action, ...(reason ? { reason } : {}) }));
  const conflicts = changes.filter((c) => c.action === "conflict").length;
  const result = { ...base, created: isNew, changes, conflicts };
  if (o.dryRun) return { ...result, ok: true, stage: "done" };

  const previous = existsSync(join(out, MANIFEST)) ? (JSON.parse(readFileSync(join(out, MANIFEST), "utf8")) as Manifest).tables : [];
  applyGeneration(out, plan);
  writeFileSync(join(out, "forge.json"), o.inputText ?? JSON.stringify(o.input, null, 2) + "\n");
  // remembers the old tables, so the next run still adds Row-Level Security to the new ones
  const keepOldTables = () => writeFileSync(join(out, MANIFEST), JSON.stringify({ ...plan.manifest, tables: previous }, null, 2) + "\n");

  let migration: ForgeRunResult["migration"];
  const changed = plan.changes.some((c) => c.owned && ["create", "update", "delete"].includes(c.action)) || plan.newTables.length > 0;
  if (pack.migration && changed && o.migration === false) {
    keepOldTables();
  } else if (pack.migration && changed) {
    const m = await migrate({ out, project, pack, newTables: plan.newTables, first: plan.first, run, log });
    migration = { ...(m.file ? { file: m.file } : {}), ...(m.empty ? { empty: true } : {}), ...(m.output ? { output: m.output } : {}) };
    if (!m.ok) {
      keepOldTables();
      return { ...result, ok: false, stage: "migration", migration, message: "The migration could not be added. Fix the build and generate again." };
    }
  }

  if (o.verify) {
    log("> dotnet build");
    const build = await run("dotnet", ["build"], out);
    if (!build.ok) return { ...result, ok: false, stage: "verify", ...(migration ? { migration } : {}), verify: { ok: false, output: tail(build.output) }, message: "The project does not build." };
    log("> dotnet test");
    const test = await run("dotnet", ["test", "--no-build"], out);
    const verify = { ok: test.ok, output: tail(test.output, test.ok ? 8 : 80) };
    if (!test.ok) return { ...result, ok: false, stage: "verify", ...(migration ? { migration } : {}), verify, message: "Some tests fail." };
    return { ...result, ok: true, stage: "done", ...(migration ? { migration } : {}), verify };
  }
  return { ...result, ok: true, stage: "done", ...(migration ? { migration } : {}) };
}
