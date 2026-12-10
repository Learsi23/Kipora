/**
 * pnpm forge check <forge.json>
 *   Runs every check and prints what Forge decided.
 *
 * pnpm forge generate <forge.json> --out <folder> [--base <boilerplate folder>] [--dry-run] [--no-migration] [--verify]
 *   Creates the project (from the boilerplate, the first time) or updates it, adds a database
 *   migration when something changed, and with --verify builds it and runs its tests.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { applyGeneration, copyBase, MANIFEST, planGeneration, type Manifest } from "./generate.ts";
import { resolveProject, type ForgeIssue, type ForgeProject } from "./resolve.ts";
import type { Pack } from "./pack.ts";
import { PACKS } from "./packs/index.ts";

function printIssues(issues: ForgeIssue[]) {
  for (const i of issues) {
    console.log(`${i.severity === "error" ? "ERROR  " : "WARNING"} ${i.code.padEnd(24)} ${i.path}\n        ${i.message}`);
  }
}

function load(file: string | undefined): { project: ForgeProject; pack: Pack } {
  if (!file) {
    console.error("Give the forge.json file.");
    process.exit(2);
  }
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    console.error(`Cannot read ${file}: ${(error as Error).message}`);
    process.exit(2);
  }
  const { project, issues } = resolveProject(input);
  const pack = project ? PACKS[project.template] : undefined;
  const all = [...issues];
  if (project && !pack) all.push({ code: "unknown_template", severity: "error", path: "template", message: `There is no template pack "${project.template}". Packs: ${Object.keys(PACKS).join(", ")}.` });
  if (project && pack) all.push(...pack.check(project));
  printIssues(all);
  const errors = all.filter((i) => i.severity === "error").length;
  if (!project || !pack || errors) {
    console.log(`\n${errors} error(s): nothing can be generated until they are fixed.`);
    process.exit(1);
  }
  return { project, pack };
}

function describe(project: ForgeProject) {
  console.log(`\n${project.namespace} (${project.template}, ${project.database})`);
  console.log(`Roles: ${project.roles.map((r) => r.name).join(", ")}`);
  console.log(`Policies: ${project.policies.map((p) => `${p.name} = ${p.roles.join(" + ")}`).join(", ")}`);
  for (const m of project.modules) console.log(`Module ${m.name}${m.uses.length ? ` (uses ${m.uses.join(", ")})` : ""}`);
  for (const e of project.entities) {
    const access = (a: (typeof e.access)["read"]) => a.kind === "policy" ? a.policy : a.kind;
    console.log(`\n  ${e.name}  ->  table ${e.table}, ${e.route}${e.personalData ? "  [personal data]" : ""}`);
    console.log(`    read: ${access(e.access.read)}, write: ${access(e.access.write)}, delete: ${access(e.access.delete)}`);
    for (const f of e.fields) {
      const notes = [
        f.required ? "required" : "",
        f.maxLength ? `max ${f.maxLength}` : "",
        f.precision ? `(${f.precision.join(",")})` : "",
        f.unique ? "unique" : "",
        f.defaultValue ? `= ${f.defaultValue}` : "",
        f.inRequest ? "" : `set by ${f.setBy === "user" ? "code" : f.setBy}`,
        f.personal ? "personal" : "",
      ].filter(Boolean).join(", ");
      console.log(`    ${f.name.padEnd(24)} ${(f.csType + (f.nullable ? "?" : "")).padEnd(16)} ${notes}`);
    }
    for (const r of e.relations) {
      console.log(`    ${r.foreignKey.padEnd(24)} ${("Guid" + (r.required ? "" : "?")).padEnd(16)} -> ${r.target}, on delete ${r.onDelete}`);
    }
    for (const c of e.collections) console.log(`    ${c.name.padEnd(24)} ${"list".padEnd(16)} of ${c.entity}`);
  }
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function run(cmd: string, args: string[], cwd: string, quiet = false): { ok: boolean; output: string } {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (!quiet || r.status !== 0) console.log(output.split(/\r?\n/).slice(-40).join("\n"));
  return { ok: r.status === 0, output };
}

/** Adds a migration and Forge's own lines to it. Returns false when it could not. */
function migrate(out: string, project: ForgeProject, pack: Pack, newTables: string[], first: boolean): boolean {
  const mig = pack.migration!;
  const dir = join(out, mig.project(project), mig.outputDir);
  const before = new Set(existsSync(dir) ? readdirSync(dir) : []);
  const count = [...before].filter((f) => /_Forge\d+\.cs$/.test(f)).length;
  // the first migration of the project, whatever the manifest says (a previous attempt may have failed)
  const isFirst = first || before.size === 0;
  const name = isFirst ? "InitialCreate" : `Forge${count + 2}`;
  // dotnet ef builds the project but does not restore its packages
  if (!run("dotnet", ["restore"], out, true).ok) return false;
  const r = run("dotnet", ["ef", "migrations", "add", name, "--project", mig.project(project), "--output-dir", mig.outputDir], out, true);
  if (!r.ok) return false;

  const file = readdirSync(dir).find((f) => !before.has(f) && f.endsWith(`_${name}.cs`));
  if (!file) return false;
  const path = join(dir, file);
  let text = readFileSync(path, "utf8");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const up = /(protected override void Up\(MigrationBuilder migrationBuilder\)\r?\n\s*\{)([\s\S]*?)(\r?\n {8}\})/.exec(text);
  if (up && up[2]!.trim() === "") {
    console.log("Nothing changed in the database: the empty migration is removed.");
    // the model did not change, so the snapshot did not either: removing the two new files is enough
    for (const f of readdirSync(dir)) if (!before.has(f)) rmSync(join(dir, f));
    return true;
  }
  const patch = mig.patch(project, newTables, isFirst);
  const block = (code: string) => eol + code.split("\n").map((l) => " ".repeat(12) + l).join(eol) + eol;
  if (patch.up && up) text = text.replace(up[0], `${up[1]}${up[2]}${eol}${block(patch.up).trimEnd()}${up[3]}`);
  if (patch.down) text = text.replace(/(protected override void Down\(MigrationBuilder migrationBuilder\)\r?\n\s*\{)/, (m) => m + block(patch.down).trimEnd() + eol);
  writeFileSync(path, text);
  console.log(`Migration ${file} added${patch.up ? " (with Row-Level Security for the new tables)" : ""}.`);
  return true;
}

function generate(args: string[]) {
  const file = args[0];
  const { project, pack } = load(file);
  const out = resolvePath(option(args, "--out") ?? "");
  if (!option(args, "--out")) {
    console.error("Give the project folder with --out.");
    process.exit(2);
  }
  const isNew = !existsSync(out) || readdirSync(out).length === 0;
  if (isNew) {
    const base = option(args, "--base");
    if (!base) {
      console.error(`${out} is empty: give your boilerplate with --base to create the project.`);
      process.exit(2);
    }
    if (args.includes("--dry-run")) {
      console.log(`Would create ${out} from ${base}.`);
    } else {
      const copied = copyBase({ baseDir: resolvePath(base), outDir: out, pack, project });
      console.log(`Created ${out} from ${base} (${copied.length} files).`);
    }
  }
  if (isNew && args.includes("--dry-run")) return;

  const plan = planGeneration({ outDir: out, pack, project });
  const counts: Record<string, number> = {};
  for (const c of plan.changes) counts[c.action] = (counts[c.action] ?? 0) + 1;
  console.log(`\n${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}`);
  for (const c of plan.changes) {
    if (c.action === "unchanged") continue;
    console.log(`  ${c.action.padEnd(9)} ${c.path}${c.reason ? `  (${c.reason})` : ""}`);
  }
  if (args.includes("--dry-run")) return;

  const previous = existsSync(join(out, MANIFEST)) ? (JSON.parse(readFileSync(join(out, MANIFEST), "utf8")) as Manifest).tables : [];
  applyGeneration(out, plan);
  const target = join(out, "forge.json");
  if (resolvePath(file!) !== target) copyFileSync(file!, target);

  const changed = plan.changes.some((c) => c.owned && ["create", "update", "delete"].includes(c.action)) || plan.newTables.length > 0;
  if (pack.migration && changed && args.includes("--no-migration")) {
    // no migration yet: remember the old tables, so the next run still adds Row-Level Security to the new ones
    writeFileSync(join(out, MANIFEST), JSON.stringify({ ...plan.manifest, tables: previous }, null, 2) + "\n");
  } else if (pack.migration && changed) {
    if (!migrate(out, project, pack, plan.newTables, plan.first)) {
      // remember the old tables, so the next run adds Row-Level Security to the new ones
      writeFileSync(join(out, MANIFEST), JSON.stringify({ ...plan.manifest, tables: previous }, null, 2) + "\n");
      console.log("\nThe migration could not be added (see above). Fix the build and run generate again.");
      process.exit(1);
    }
  }

  if (args.includes("--verify")) {
    if (!run("dotnet", ["build"], out).ok) process.exit(1);
    if (!run("dotnet", ["test", "--no-build"], out).ok) process.exit(1);
    console.log("\nBuild and tests: OK.");
  }
  if (plan.changes.some((c) => c.action === "conflict")) {
    console.log("\nSome files were left as they are (conflicts above).");
    process.exit(3);
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command === "check") {
  const { project } = load(rest[0]);
  describe(project);
} else if (command === "generate") {
  generate(rest);
} else {
  console.log("Usage:\n  pnpm forge check <forge.json>\n  pnpm forge generate <forge.json> --out <folder> [--base <boilerplate>] [--dry-run] [--no-migration] [--verify]");
  process.exit(command ? 2 : 0);
}

