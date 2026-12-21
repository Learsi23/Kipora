/**
 * Forge's built-in templates: a ready boilerplate per pack, shipped in the package (templates/<pack>).
 * A project starts from it when no boilerplate of your own is given.
 *
 * A boilerplate folder may carry a forge-template.json that says how it is named:
 *   { "sourceName": "Starter", "prepared": true }
 * "prepared" means the edits marked inTemplate are already done in it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pack } from "./pack.ts";

export const TEMPLATE_INFO = "forge-template.json";

export interface BaseInfo {
  /** The name in the boilerplate's namespaces and files, replaced by the project name. */
  sourceName: string;
  /** The edits marked inTemplate are already done in this boilerplate. */
  prepared: boolean;
}

/** The folder of the built-in template of a pack, or null when the package has none for it. */
export function bundledBase(pack: Pack): string | null {
  // src/bundled.ts and dist/bundled.js are both one level below the package folder
  const dir = fileURLToPath(new URL(`../templates/${pack.name}`, import.meta.url));
  return existsSync(join(dir, TEMPLATE_INFO)) ? dir : null;
}

/** How a boilerplate folder is named: from its forge-template.json, else the pack's own name for it. */
export function baseInfo(baseDir: string, pack: Pack): BaseInfo {
  const path = join(baseDir, TEMPLATE_INFO);
  if (!existsSync(path)) return { sourceName: pack.base.sourceName, prepared: false };
  const info = JSON.parse(readFileSync(path, "utf8")) as Partial<BaseInfo>;
  if (typeof info.sourceName !== "string" || !/^[A-Z][A-Za-z0-9]*$/.test(info.sourceName)) {
    throw new Error(`${path}: "sourceName" must be a PascalCase name such as "Starter".`);
  }
  return { sourceName: info.sourceName, prepared: info.prepared === true };
}
