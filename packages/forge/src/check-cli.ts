/**
 * pnpm forge:check <forge.json>
 * Reads a Forge schema, runs every check and prints what it found and what it decided.
 */
import { readFileSync } from "node:fs";
import { resolveProject } from "./resolve.ts";

const file = process.argv[2];
if (!file) {
  console.error("Usage: pnpm forge:check <forge.json>");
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

for (const i of issues) {
  console.log(`${i.severity === "error" ? "ERROR  " : "WARNING"} ${i.code.padEnd(24)} ${i.path}\n        ${i.message}`);
}

if (!project) {
  console.log(`\n${issues.filter((i) => i.severity === "error").length} error(s): nothing can be generated until they are fixed.`);
  process.exit(1);
}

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
