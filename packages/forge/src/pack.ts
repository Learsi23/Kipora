import type { ForgeIssue, ForgeProject } from "./resolve.ts";

/**
 * A template pack: how one of your boilerplates turns a checked schema into files.
 *
 * The templates are TypeScript functions that return the text of a file, so a template
 * reads like the C# it produces, with ${...} holes. Everything a pack writes is "owned" by
 * Forge and may be rewritten on the next run; your own code goes in the files a pack
 * never writes (the .Custom.cs partial classes) and in your own commits.
 */
export interface Pack {
  name: string;
  description: string;

  /** Checks that only make sense for this pack (it needs an Admin role, it is PostgreSQL only...). */
  check(project: ForgeProject): ForgeIssue[];

  /** How to start a project from your boilerplate. */
  base: {
    /** The name used in the boilerplate's namespaces and files (Kundkollen), replaced by the project name. */
    sourceName: string;
    /** Paths to leave out when copying, relative and with forward slashes. */
    exclude(relativePath: string): boolean;
    /** Exact edits after the copy, to cut out what belonged to the boilerplate's own domain. */
    edits(project: ForgeProject): BaseEdit[];
    /** Changes that cannot be exact edits (a fresh secret id per project...). Runs on every text file after renaming. */
    transform?(relativePath: string, text: string, project: ForgeProject): string;
  };

  /** Every file the pack owns, for this project. Paths are relative, with forward slashes. */
  files(project: ForgeProject): GeneratedFile[];

  /** Text Forge keeps up to date between "// <forge:name>" and "// </forge:name>" in files it does not own. */
  regions(project: ForgeProject): RegionFill[];

  /** What a new database migration must add for tables that did not exist before. */
  migration?: {
    /** Project folder that holds the migrations project (for dotnet ef --project). */
    project(project: ForgeProject): string;
    outputDir: string;
    /** C# statements for Up and Down, given the new tables. Empty strings when there is nothing to add. */
    patch(project: ForgeProject, newTables: string[], first: boolean): { up: string; down: string };
  };
}

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface RegionFill {
  file: string;
  name: string;
  content: string;
}

export interface BaseEdit {
  file: string;
  /** Must appear exactly once in the file, or the copy stops with an error. A pattern matches the text to replace. */
  find: string | RegExp;
  /** When set, the edit covers from "find" to the first "until" after it (both included). */
  until?: string;
  replace: string;
  /**
   * The edit cuts the boilerplate's own domain out or adds Forge's markers. Forge's built-in template
   * (templates/<pack>) already has it done, so it is skipped when the project starts from that template.
   */
  inTemplate?: boolean;
}
