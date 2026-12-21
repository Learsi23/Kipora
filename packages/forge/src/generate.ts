import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { ForgeProject } from "./resolve.ts";
import type { Pack } from "./pack.ts";
import { baseInfo, TEMPLATE_INFO } from "./bundled.ts";

/**
 * Writing a project to disk, safely:
 * - a new project starts as a copy of your boilerplate, renamed (copyBase);
 * - Forge remembers what it wrote in .forge/manifest.json, with a fingerprint of each file;
 * - it never overwrites a file you changed by hand, nor one it did not write: it reports a conflict;
 * - in files it does not own it only touches the text between its markers (regions).
 */

export const MANIFEST = ".forge/manifest.json";

export interface Manifest {
  pack: string;
  /** Path -> sha256 of the content Forge wrote. */
  files: Record<string, string>;
  /** The tables that existed after the last generation, to know what a migration must add. */
  tables: string[];
}

export type ChangeAction = "create" | "update" | "unchanged" | "delete" | "conflict";

export interface Change {
  path: string;
  action: ChangeAction;
  /** Why there is a conflict, or which region changed. */
  reason?: string;
  content?: string;
  owned: boolean;
}

export interface GenerationPlan {
  changes: Change[];
  manifest: Manifest;
  /** Tables that did not exist in the previous generation. */
  newTables: string[];
  first: boolean;
}

const TEXT_FILES = /\.(cs|csproj|slnx|sln|json|md|yml|yaml|sql|props|targets|http|txt|xml|config|editorconfig|gitignore|gitattributes|dockerignore)$|(^|\/)(Dockerfile|\.editorconfig|\.gitignore|\.gitattributes|\.dockerignore)$/;

export function fingerprint(text: string): string {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}

function posix(path: string): string {
  return path.split(sep).join("/");
}

function walk(dir: string, root = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, root));
    else out.push(posix(relative(root, full)));
  }
  return out;
}

function write(path: string, content: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** Replaces the name of the boilerplate in a path or a text: Kundkollen -> Clinic, kundkollen -> clinic. */
function rename(text: string, from: string, to: string): string {
  return text.split(from).join(to).split(from.toLowerCase()).join(to.toLowerCase());
}

/**
 * Starts a project as a renamed copy of your boilerplate, without its own domain.
 * Stops (and writes nothing) if the target folder already has files, or if an edit no
 * longer matches the boilerplate: then the pack has to be updated, not guessed.
 */
export function copyBase(options: { baseDir: string; outDir: string; pack: Pack; project: ForgeProject }): string[] {
  const { baseDir, outDir, pack, project } = options;
  if (!existsSync(baseDir)) throw new Error(`The boilerplate folder does not exist: ${baseDir}`);
  const { sourceName, prepared } = baseInfo(baseDir, pack);
  if (existsSync(outDir) && readdirSync(outDir).length > 0) {
    throw new Error(`The folder ${outDir} is not empty. Forge only creates new projects in an empty folder.`);
  }

  const files = new Map<string, string | Buffer>();
  for (const rel of walk(baseDir)) {
    // the built-in template's own license and description stay with the template: the project is yours
    if (pack.base.exclude(rel) || rel === TEMPLATE_INFO || (prepared && rel === "LICENSE")) continue;
    // npm leaves .gitignore files out of packages, so the built-in template carries it as "gitignore"
    const target = prepared && rel === "gitignore" ? ".gitignore" : rename(rel, sourceName, project.project);
    const bytes = readFileSync(join(baseDir, rel));
    if (!TEXT_FILES.test(rel)) {
      files.set(target, bytes);
      continue;
    }
    const text = rename(bytes.toString("utf8"), sourceName, project.project);
    files.set(target, pack.base.transform ? pack.base.transform(target, text, project) : text);
  }

  for (let edit of pack.base.edits(project)) {
    if (prepared && edit.inTemplate) continue;
    const current = files.get(edit.file);
    if (current === undefined) throw new Error(`The pack expects ${edit.file} in the boilerplate, and it is not there.`);
    const text = current.toString().replace(/\r\n/g, "\n");
    // A pattern (for a version number that changes) becomes the exact text it matches.
    const found = typeof edit.find === "string" ? edit.find : edit.find.exec(text)?.[0];
    if (found === undefined) {
      throw new Error(`The pack could not apply an edit to ${edit.file}: ${edit.find} was not found. The boilerplate changed; update the pack.`);
    }
    edit = { ...edit, find: found };
    const count = text.split(found).length - 1;
    const start = text.indexOf(found);
    const stop = edit.until === undefined ? -1 : text.indexOf(edit.until, start);
    if (count !== 1 || (edit.until !== undefined && stop < 0)) {
      throw new Error(`The pack could not apply an edit to ${edit.file}: the text was found ${count} times (it must be exactly once). ` +
        `The boilerplate changed; update the pack.\n--- text ---\n${found}`);
    }
    const end = edit.until === undefined ? start + found.length : stop + edit.until.length;
    files.set(edit.file, text.slice(0, start) + edit.replace + text.slice(end));
  }

  for (const [rel, content] of files) write(join(outDir, rel), content);
  return [...files.keys()].sort();
}

/** Fills the text between "// <forge:name>" and "// </forge:name>", keeping the markers. */
export function fillRegion(text: string, name: string, content: string): string | null {
  const re = new RegExp(`([ \\t]*// <forge:${name}>\\r?\\n)([\\s\\S]*?)([ \\t]*// </forge:${name}>)`);
  if (!re.test(text)) return null;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const body = content.trim() === "" ? "" : content.replace(/\r?\n/g, eol).replace(/\s*$/, "") + eol;
  return text.replace(re, (_m, open: string, _old: string, close: string) => open + body + close);
}

function readManifest(outDir: string): Manifest | null {
  const path = join(outDir, MANIFEST);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as Manifest : null;
}

/** What would change, without writing anything. */
export function planGeneration(options: { outDir: string; pack: Pack; project: ForgeProject }): GenerationPlan {
  const { outDir, pack, project } = options;
  const previous = readManifest(outDir);
  const changes: Change[] = [];
  const manifest: Manifest = { pack: pack.name, files: {}, tables: project.entities.map((e) => e.table).sort() };

  const rendered = pack.files(project);
  for (const file of rendered) {
    const full = join(outDir, file.path);
    const hash = fingerprint(file.content);
    manifest.files[file.path] = hash;
    if (!existsSync(full)) {
      changes.push({ path: file.path, action: "create", content: file.content, owned: true });
      continue;
    }
    const onDisk = fingerprint(readFileSync(full, "utf8"));
    const written = previous?.files[file.path];
    if (written === undefined) {
      changes.push({ path: file.path, action: "conflict", reason: "the file exists and Forge did not write it", owned: true });
      manifest.files[file.path] = onDisk;
    } else if (onDisk !== written && (hash === written || hash === onDisk)) {
      // changed by hand, but Forge has nothing new for it: the hand edit simply stays
      changes.push({ path: file.path, action: "unchanged", reason: "changed by hand; Forge has nothing new for it", owned: true });
      manifest.files[file.path] = hash === onDisk ? hash : written;
    } else if (onDisk !== written) {
      changes.push({ path: file.path, action: "conflict", reason: "the file was changed by hand after Forge wrote it", owned: true });
      manifest.files[file.path] = written;
    } else {
      changes.push({ path: file.path, action: onDisk === hash ? "unchanged" : "update", content: file.content, owned: true });
    }
  }

  // files Forge wrote before and no longer needs (an entity that was removed)
  const now = new Set(rendered.map((f) => f.path));
  for (const [path, written] of Object.entries(previous?.files ?? {})) {
    if (now.has(path)) continue;
    const full = join(outDir, path);
    if (!existsSync(full)) continue;
    if (fingerprint(readFileSync(full, "utf8")) !== written) {
      changes.push({ path, action: "conflict", reason: "Forge no longer needs this file, but it was changed by hand: delete it yourself", owned: true });
    } else changes.push({ path, action: "delete", owned: true });
  }

  // regions, grouped by file
  const byFile = new Map<string, { name: string; content: string }[]>();
  for (const r of pack.regions(project)) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  for (const [path, regions] of byFile) {
    const full = join(outDir, path);
    if (!existsSync(full)) {
      changes.push({ path, action: "conflict", reason: "the file with Forge's markers is missing", owned: false });
      continue;
    }
    const original = readFileSync(full, "utf8");
    let text = original;
    const missing: string[] = [];
    for (const r of regions) {
      const next = fillRegion(text, r.name, r.content);
      if (next === null) missing.push(r.name);
      else text = next;
    }
    if (missing.length) {
      changes.push({ path, action: "conflict", reason: `the markers // <forge:${missing.join(">, // <forge:")}> are missing`, owned: false });
    } else {
      changes.push({ path, action: text === original ? "unchanged" : "update", content: text, owned: false, reason: regions.map((r) => r.name).join(", ") });
    }
  }

  const before = new Set(previous?.tables ?? []);
  return {
    changes,
    manifest,
    newTables: manifest.tables.filter((t) => !before.has(t)),
    first: previous === null,
  };
}

/** Writes a plan. Conflicts are left alone: the files stay as they are. */
export function applyGeneration(outDir: string, plan: GenerationPlan): void {
  for (const c of plan.changes) {
    const full = join(outDir, c.path);
    if ((c.action === "create" || c.action === "update") && c.content !== undefined) write(full, c.content);
    if (c.action === "delete") rmSync(full);
  }
  write(join(outDir, MANIFEST), JSON.stringify(plan.manifest, null, 2) + "\n");
}
