import type { ResolvedEntity, ResolvedField } from "../../resolve.ts";

/** Small helpers so the templates read like C#. */

/** Joins lines and drops the ones that are null/false (an optional line in a template). */
export function lines(...items: (string | null | undefined | false | (string | null | undefined | false)[])[]): string {
  return items.flat().filter((l): l is string => typeof l === "string").join("\n");
}

/** Indents every non-empty line. */
export function indent(text: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return text.split("\n").map((l) => (l.trim() ? pad + l : "")).join("\n");
}

export function xml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** "/// <summary>...</summary>" or nothing. */
export function summary(text: string | undefined, spaces = 0): string | null {
  return text ? `${" ".repeat(spaces)}/// <summary>${xml(text)}</summary>` : null;
}

export function camel(name: string): string {
  return name[0]!.toLowerCase() + name.slice(1);
}

/** A C# string literal. */
export function str(text: string): string {
  return JSON.stringify(text);
}

/** The type of a field on the entity: string?, decimal, DealStage, List<string>... */
export function entityType(f: ResolvedField): string {
  return f.csType + (f.nullable ? "?" : "");
}

/** The type of a field in the request: value types are always nullable, so a missing one is a clear 400. */
export function requestType(f: ResolvedField): string {
  if (f.kind === "tags") return "IReadOnlyList<string>?";
  if (f.csType === "string") return f.required ? "string" : "string?";
  return `${f.csType}?`;
}

export function responseType(f: ResolvedField): string {
  if (f.kind === "tags") return "IReadOnlyList<string>";
  return entityType(f);
}

/** The fields that travel in requests (the user fills them). */
export function requestFields(e: ResolvedEntity): ResolvedField[] {
  return e.fields.filter((f) => f.inRequest);
}

/** Relations of this entity whose target is in the same module (their rows can be checked from here). */
export function sameModuleTargets(e: ResolvedEntity, all: ResolvedEntity[]) {
  return e.relations.filter((r) => !r.toUser && all.find((x) => x.name === r.target)?.module === e.module);
}

/** Entities of the same module that point at this one: checked before deleting it. */
export function dependents(e: ResolvedEntity, all: ResolvedEntity[]) {
  return all.flatMap((d) => d.module !== e.module ? [] : d.relations
    .filter((r) => r.target === e.name && !r.toUser)
    .map((r) => ({ entity: d, relation: r })));
}

/** The C# literal of a field's default, or null when C# already starts there (0, false). */
export function initializer(f: ResolvedField): string | null {
  if (f.kind === "tags") return "[]";
  if (!f.defaultValue || ["false", "0", "0m"].includes(f.defaultValue)) return null;
  return f.defaultValue;
}
