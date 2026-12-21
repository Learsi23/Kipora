/**
 * Builds Forge's built-in lear-api template (packages/forge/templates/lear-api) from your own boilerplate.
 * It only reads the boilerplate. Run it again whenever the boilerplate improves:
 *
 *   pnpm forge:template C:/Source/MyProjects/Kundkollen
 *
 * What it does:
 *  - copies the boilerplate without its own domain (what the pack leaves out of every project);
 *  - names it "Starter" everywhere (namespaces, files, database users), so it belongs to no product;
 *  - does the edits marked inTemplate (the CRM cut out, Forge's markers in place);
 *  - adds forge-template.json, a LICENSE (MIT) and a README;
 *  - stops if anything personal or from the old product is left.
 */
import { copyFileSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { copyBase } from "../src/generate.ts";
import { learApi } from "../src/packs/lear-api/index.ts";
import { resolveProject } from "../src/resolve.ts";
import { TEMPLATE_INFO } from "../src/bundled.ts";

const NAME = "Starter";
const forgeDir = fileURLToPath(new URL("..", import.meta.url));
const out = join(forgeDir, "templates", learApi.name);

const baseDir = process.argv[2];
if (!baseDir) {
  console.error("Usage: pnpm forge:template <your boilerplate folder>");
  process.exit(1);
}

// Any valid design will do: only its project name is used, by the edits below.
const example = JSON.parse(readFileSync(join(forgeDir, "examples", "kundkollen-crm.json"), "utf8"));
const { project } = resolveProject({ ...example, project: NAME });
if (!project) throw new Error("The example design is not valid.");

// The pack as it is, but only the edits that belong in the template, and none of the per-project changes.
const pack = {
  ...learApi,
  base: { ...learApi.base, transform: undefined, edits: (p: typeof project) => learApi.base.edits(p).filter((e) => e.inTemplate) },
};

rmSync(out, { recursive: true, force: true });
const files = copyBase({ baseDir, outDir: out, pack, project });

// No user-secrets id of yours in a public template: every project gets a new one anyway.
for (const rel of files.filter((f) => f.endsWith(".csproj"))) {
  const path = join(out, rel);
  writeFileSync(path, readFileSync(path, "utf8").replace(/<UserSecretsId>[^<]*<\/UserSecretsId>/, "<UserSecretsId>00000000-0000-0000-0000-000000000000</UserSecretsId>"));
}

// Visual Studio's per-person settings do not belong in a template.
for (const rel of files.filter((f) => f.endsWith(".user"))) rmSync(join(out, rel));
// npm leaves every .gitignore out of a package: it travels as "gitignore" and copyBase names it back.
renameSync(join(out, ".gitignore"), join(out, "gitignore"));

writeFileSync(join(out, TEMPLATE_INFO), JSON.stringify({ sourceName: NAME, prepared: true }, null, 2) + "\n");
copyFileSync(join(forgeDir, "..", "..", "LICENSE"), join(out, "LICENSE"));
writeFileSync(join(out, "README.md"), [
  "# Kipora Forge: the lear-api template",
  "",
  "The boilerplate Kipora Forge starts every lear-api project from, when you do not give your own (`--base`).",
  "",
  "An ASP.NET Core 10 multi-tenant API: sign-in with JWT and refresh rotation, users and roles, an audit log,",
  "PostgreSQL Row-Level Security (each tenant only sees its own rows) and integration tests with Testcontainers.",
  "It has no business entities of its own: Forge adds them from your design (forge.json), and renames",
  "`Starter` to your project's name.",
  "",
  "Do not edit this folder by hand: it is built by `pnpm forge:template <boilerplate>` in the Kipora repository.",
  "",
  "MIT license: the projects you generate from it are yours.",
  "",
].join("\n"));

// Nothing of the old product or of a person may be left.
const leftovers: string[] = [];
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
for (const path of walk(out)) {
  const rel = relative(out, path).split(sep).join("/");
  if (/kundkollen|\bcrm\b/i.test(rel)) leftovers.push(`${rel} (name)`);
  if (/\.(png|ico|jpg|gif|woff2?|dll|exe)$/i.test(rel)) continue;
  const text = readFileSync(path, "utf8");
  for (const word of [/kundkollen/i, /learsi/i, /@gmail\./i, /israel/i, /\bCrm\b/]) {
    if (word.test(text)) leftovers.push(`${rel}: ${word}`);
  }
}
if (leftovers.length) {
  console.error("Left in the template (fix the boilerplate or the pack, then run again):\n  " + leftovers.join("\n  "));
  process.exit(1);
}
console.log(`${out}: ${walk(out).length} files, named ${NAME}.`);
