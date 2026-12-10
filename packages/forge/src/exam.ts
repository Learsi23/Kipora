/**
 * The exam (F3): how close is what the assistant designed to a schema a person wrote by hand?
 * Entities are matched by name (or plural), fields by name or label, relations by what they
 * point at. It does not need the same words: "OrgNumber" and "OrganisationNumber" match.
 */
import { fold } from "./names.ts";
import type { ForgeProject, ResolvedEntity, ResolvedField } from "./resolve.ts";

export interface EntityExam {
  entity: string;
  /** The candidate's entity it was matched with, or null when it is missing. */
  matched: string | null;
  fields: { field: string; matched: string | null; sameKind: boolean; kind: string; candidateKind?: string }[];
  relations: { target: string; matched: boolean }[];
  /** Fields the candidate has and the reference does not. */
  extra: string[];
}

export interface ExamResult {
  /** 0 to 100: entities, fields (half if the kind differs) and relations found. */
  score: number;
  entities: EntityExam[];
  /** Entities the candidate has and the reference does not. */
  extraEntities: string[];
  totals: { entities: [number, number]; fields: [number, number]; sameKind: [number, number]; relations: [number, number] };
}

const key = (s: string) => fold(s).replace(/[^a-z0-9]/g, "");

/** Same word, or one contains the other ("OrgNumber" ~ "OrganisationNumber" by their stems). */
function similar(a: string, b: string): boolean {
  const x = key(a), y = key(b);
  if (x === y) return true;
  if (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x))) return true;
  // "OrgNumber" vs "OrganisationNumber": same end and a shared start
  const tail = (s: string) => s.replace(/^[a-z]{3,}?(?=(number|name|date|type|id|email|phone|url|value|reason)$)/, "");
  return tail(x) === tail(y) && tail(x) !== x && x.slice(0, 3) === y.slice(0, 3);
}

/** Words that say little on their own ("at", "date", "number"): a match needs more than these. */
const WEAK = new Set(["at", "date", "time", "number", "no", "is", "in", "of", "the", "given", "sek", "eur", "usd", "id"]);

/** The meaningful words of a name, cut to their stem: "AnonymizedAt" -> ["anony"]. */
function words(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).map((w) => fold(w))
    .filter((w) => w && !WEAK.has(w)).map((w) => w.slice(0, 5));
}

/** Shares a meaningful word ("LawfulBasis" ~ "LegalBasis", "DueAt" ~ "DueDate"). */
function related(a: string, b: string): boolean {
  const x = words(a);
  return words(b).some((w) => x.includes(w));
}

function findField(f: ResolvedField, in_: ResolvedEntity): ResolvedField | undefined {
  return in_.fields.find((g) => similar(g.name, f.name))
    ?? in_.fields.find((g) => similar(g.label, f.label));
}

/** Second pass, for what is left: a shared meaningful word, preferring the same kind. */
function findRelated(f: ResolvedField, left: ResolvedField[]): ResolvedField | undefined {
  const candidates = left.filter((g) => related(g.name, f.name) || related(g.label, f.label));
  return candidates.find((g) => g.kind === f.kind) ?? candidates[0];
}

export function examForge(candidate: ForgeProject, reference: ForgeProject): ExamResult {
  const used = new Set<string>();
  const entities: EntityExam[] = reference.entities.map((r) => {
    const c = candidate.entities.find((x) => !used.has(x.name) && (similar(x.name, r.name) || similar(x.plural, r.plural)));
    if (!c) {
      return { entity: r.name, matched: null, extra: [],
        fields: r.fields.map((f) => ({ field: f.name, matched: null, sameKind: false, kind: f.kind })),
        relations: r.relations.map((x) => ({ target: x.toUser ? `User (${x.name})` : x.target, matched: false })) };
    }
    used.add(c.name);
    const taken = new Set<string>();
    // first the same names, then names that share a word, so a close name never steals an exact one
    const found = new Map<string, ResolvedField>();
    for (const f of r.fields) {
      const g = findField(f, { ...c, fields: c.fields.filter((x) => !taken.has(x.name)) });
      if (g) { taken.add(g.name); found.set(f.name, g); }
    }
    for (const f of r.fields.filter((x) => !found.has(x.name))) {
      const g = findRelated(f, c.fields.filter((x) => !taken.has(x.name)));
      if (g) { taken.add(g.name); found.set(f.name, g); }
    }
    const fields = r.fields.map((f) => {
      const g = found.get(f.name);
      return { field: f.name, matched: g?.name ?? null, sameKind: g?.kind === f.kind, kind: f.kind, ...(g ? { candidateKind: g.kind } : {}) };
    });
    const relations = r.relations.map((x) => ({
      target: x.toUser ? `User (${x.name})` : x.target,
      matched: c.relations.some((y) => x.toUser ? y.toUser : similar(y.target, x.target)),
    }));
    return { entity: r.name, matched: c.name, fields, relations, extra: c.fields.filter((x) => !taken.has(x.name)).map((x) => x.name) };
  });

  const count = (xs: boolean[]): [number, number] => [xs.filter(Boolean).length, xs.length];
  const totals = {
    entities: count(entities.map((e) => e.matched !== null)),
    fields: count(entities.flatMap((e) => e.fields.map((f) => f.matched !== null))),
    sameKind: count(entities.flatMap((e) => e.fields.filter((f) => f.matched).map((f) => f.sameKind))),
    relations: count(entities.flatMap((e) => e.relations.map((r) => r.matched))),
  };
  const points = totals.entities[0] + entities.flatMap((e) => e.fields).reduce((s, f) => s + (f.matched ? (f.sameKind ? 1 : 0.5) : 0), 0) + totals.relations[0];
  const max = totals.entities[1] + totals.fields[1] + totals.relations[1];
  return {
    score: max ? Math.round((points / max) * 100) : 100,
    entities,
    extraEntities: candidate.entities.filter((e) => !used.has(e.name)).map((e) => e.name),
    totals,
  };
}
