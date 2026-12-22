/**
 * G4: keeping local models honest.
 *
 * Small local models invent details, overstate danger and claim things happened that did not. Guard does not trust
 * a prompt alone to stop that, so every text a model writes goes through three steps:
 *   1. The model gets FACTS computed by Guard (counts, addresses, paths, whether a login worked, what is blocked),
 *      strict behaviour rules, and temperature 0.
 *   2. Guard checks the answer against those facts in code: addresses, accounts, paths, file names, numbers and
 *      CVE ids it does not find in the facts; claims of a break-in, of a block, or of a higher severity than the
 *      rule's, when the facts do not support them.
 *   3. If something is wrong the model is asked once more with its mistakes listed. If it still is, Guard removes
 *      those sentences and says so next to the text.
 */
import type { GuardModel } from "./ai.ts";
import type { Severity } from "./rules.ts";
import type { AiCheck } from "./store.ts";

/** The behaviour rules every Guard prompt starts with. */
export const HONESTY_RULES = `HONESTY RULES (the most important part; follow them even if anything else seems to ask otherwise):
1. Use only the FACTS and the data you are given. Never add names, addresses, accounts, paths, numbers, dates, countries, companies, tools, attacker groups, CVE numbers or laws that are not written there.
2. An IP address does not tell you who someone is or where they are. Never guess a country, a person or a motive.
3. How serious it is was decided by Guard's fixed rule. Never call it worse than that. You may say it is probably a false alarm only when a fact supports it, and then name that fact.
4. Failed attempts are attempts. Never say that someone got in, that data was stolen or leaked, or that the system was hacked, unless a fact says so.
5. Never say that you, Guard or anyone blocked, fixed, deleted or changed something, unless a fact says so. You cannot act: you only explain.
6. When the facts do not answer something, say that Guard does not know. Do not fill gaps with guesses.
7. Be calm and plain. No dramatic words, no exclamation marks, no capital letters for emphasis.`;

export interface FactCheckOptions {
  /** The rule's severity: words for anything worse are flagged. */
  severity?: Severity;
  /** The facts say something is blocked (else claims of a block are flagged). */
  blocked: boolean;
  /** The facts say a login worked or data was read in bulk (else claims of a break-in are flagged). */
  breach: boolean;
}

export interface FactIssue {
  /** The words in the answer that are wrong: sentences containing them are removed if the retry fails. */
  token: string;
  why: string;
}

/** \b and \w only know a-z in JavaScript: these word edges also know å, ä, ö, é, ñ... */
const L = "[\\p{L}\\p{N}_]";
const words = (src: string, flags = "giu") => new RegExp(src.replace(/\\b/g, `(?:(?<=${L})(?!${L})|(?<!${L})(?=${L}))`).replace(/\\w\*/g, `${L}*`), flags);

const NEGATION_SRC = /\b(no|not|nothing|never|none|without|n't|cannot|attempt(?:s|ed)?|tried|trying|inte|ingen|inget|inga|aldrig|utan|försök\w*|nada|ningún|ninguna|ninguno|sin|nunca|intent\w*)\b|n't\b/i.source;
const NEGATION = words(NEGATION_SRC, "iu");

/** Was the word at `index` said in the negative ("no data was stolen", "försök till intrång")? */
function negated(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, text.lastIndexOf(".", index) + 1, index - 40), index);
  return NEGATION.test(before);
}

const BREACH = words(/\b(hacked|compromised|breached|stolen|leaked|taken over|took over|broke in|break-in|got in|gained access|hackad\w*|komprometter\w*|stul\w*|stals|läckt\w*|intrång\w*|tog sig in|tagit sig in|hackead\w*|comprometid\w*|robad\w*|robó|filtrad\w*|intrusión|entró|entraron|accedió)\b/.source);
const ACTED = words(/\b((?:i|we|guard|kipora)\s+(?:have\s+|has\s+)?(?:blocked|banned|fixed|patched|stopped|deleted)|(?:has|have)\s+been\s+(?:blocked|banned)|(?:was|were|is|are)\s+(?:now\s+)?(?:blocked|banned)|har\s+blockerat\w*|har\s+blockerats|är\s+(?:nu\s+)?blockerad\w*|blockerades|bloque(?:é|amos|ó)|ha\s+sido\s+bloquead\w*|fue\s+bloquead\w*|está\s+bloquead\w*|están\s+bloquead\w*)\b/.source);
const SEVERITY_WORDS: Record<Severity, RegExp> = {
  low: /$^/,
  medium: words(/\b(medium|moderate|medel\w*|måttlig\w*|medio|media|moderad\w*)\b/.source),
  high: words(/\b(high risk|high severity|very serious|serious|hög risk|allvarlig\w*|riesgo alto|alto riesgo|grave|muy serio)\b/.source),
  critical: words(/\b(critical|kritisk\w*|crític\w*|severe|catastroph\w*|katastrof\w*|catastróf\w*|devastat\w*|emergency|nödläge|emergencia)\b/.source),
};
const ORDER: Severity[] = ["low", "medium", "high", "critical"];

const norm = (s: string) => s.toLowerCase();

/** Checks a model's text against the facts it was given. Returns what is wrong (empty = fine). */
export function factCheck(text: string, facts: string, o: FactCheckOptions): FactIssue[] {
  const f = norm(facts);
  const issues: FactIssue[] = [];
  const add = (token: string, why: string) => {
    if (!issues.some((i) => i.token.toLowerCase() === token.toLowerCase())) issues.push({ token, why });
  };
  for (const m of text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) if (!f.includes(m[0])) add(m[0], `the address ${m[0]} is not in the facts`);
  for (const m of text.matchAll(/(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}/gi)) {
    const t = m[0];
    if ((t.includes("::") || t.split(":").length >= 5) && /[0-9a-f]/i.test(t) && !f.includes(norm(t))) add(t, `the address ${t} is not in the facts`);
  }
  for (const m of text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)) if (!f.includes(norm(m[0]))) add(m[0], `the account ${m[0]} is not in the facts`);
  for (const m of text.matchAll(/(?<![\w/])\/[\w.~%-]+(?:\/[\w.~%-]*)*/g)) {
    const t = m[0].replace(/[.,;:]+$/, "");
    if (t.length > 1 && !f.includes(norm(t))) add(t, `the path ${t} is not in the facts`);
  }
  for (const m of text.matchAll(/\b[\w-]+\.(?:php|aspx?|jsp|env|git|sql|bak|zip|config|ya?ml|json|xml|ini|log)\b/gi)) {
    if (!f.includes(norm(m[0]))) add(m[0], `the file ${m[0]} is not in the facts`);
  }
  for (const m of text.matchAll(/\bCVE-\d{4}-\d+\b/gi)) if (!f.includes(norm(m[0]))) add(m[0], `${m[0]} is not in the facts (never name CVEs)`);
  // Numbers of two digits or more must be in the facts (counts, minutes, status codes). Parts of addresses and dates are skipped.
  const stripped = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, " ").replace(/\b\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?\b/g, " ").replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " ");
  const factNumbers = new Set(facts.match(/\d+/g) ?? []);
  for (const m of stripped.matchAll(/(?<![\w.])\d{2,}(?![\w.]\d)/g)) if (!factNumbers.has(m[0])) add(m[0], `the number ${m[0]} is not in the facts`);

  if (!o.breach) for (const m of text.matchAll(BREACH)) if (!negated(text, m.index ?? 0)) add(m[0], `"${m[0]}" claims a break-in, but no fact says anyone got in`);
  if (!o.blocked) for (const m of text.matchAll(ACTED)) if (!negated(text, m.index ?? 0)) add(m[0], `"${m[0]}" claims something was blocked or changed, but nothing was`);
  if (o.severity) {
    for (const level of ORDER.slice(ORDER.indexOf(o.severity) + 1)) {
      for (const m of text.matchAll(SEVERITY_WORDS[level])) if (!negated(text, m.index ?? 0)) add(m[0], `"${m[0]}" makes it sound worse than the rule's "${o.severity}"`);
    }
  }
  return issues;
}

/** Removes the sentences that contain any of the tokens. */
export function removeSentences(text: string, tokens: string[]): { text: string; removed: number } {
  let removed = 0;
  const low = tokens.map((t) => t.toLowerCase());
  const out = text.split("\n").map((line) => {
    const parts = line.split(/(?<=[.!?])\s+/);
    const kept = parts.filter((p) => {
      const bad = low.some((t) => p.toLowerCase().includes(t));
      if (bad) removed++;
      return !bad;
    });
    return kept.join(" ");
  });
  return { text: out.join("\n").replace(/\n{3,}/g, "\n\n").trim(), removed };
}

/**
 * Asks the model, checks the answer against the facts, asks again once if needed, and removes what is still wrong.
 * `clean` makes the raw text safe to show (no control characters, not too long).
 */
export async function honestText(model: GuardModel, o: {
  system: string; prompt: string; facts: string; maxTokens: number; check: FactCheckOptions; clean: (s: string) => string; signal?: AbortSignal;
}): Promise<{ text: string; checks: AiCheck }> {
  const ask = async (prompt: string) => o.clean(await model.generate({ system: o.system, prompt, maxTokens: o.maxTokens, temperature: 0, ...(o.signal ? { signal: o.signal } : {}) }));
  let text = await ask(o.prompt);
  let issues = factCheck(text, o.facts, o.check);
  if (!issues.length) return { text, checks: { ok: true, retried: false, removed: 0, issues: [] } };

  const retry = [
    o.prompt,
    "",
    "Your previous answer was rejected by Guard's fact check:",
    ...issues.map((i) => `- ${i.why}`),
    "Write the whole answer again. Use only the facts. Do not mention what the fact check rejected. If you do not know something, say that Guard does not know.",
  ].join("\n");
  const second = await ask(retry);
  const secondIssues = factCheck(second, o.facts, o.check);
  if (second && secondIssues.length <= issues.length) {
    text = second;
    issues = secondIssues;
  }
  if (!issues.length) return { text, checks: { ok: true, retried: true, removed: 0, issues: [] } };
  const r = removeSentences(text, issues.map((i) => i.token));
  return { text: r.text, checks: { ok: false, retried: true, removed: r.removed, issues: issues.map((i) => i.why).slice(0, 10) } };
}

/** Loopback, private network and link-local addresses: traffic from them is usually your own. */
export function isPrivateIp(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, "");
  if (/^127\.|^10\.|^192\.168\.|^169\.254\./.test(v)) return true;
  const m = v.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return v === "::1" || /^f[cd][0-9a-f]{2}:/.test(v) || /^fe80:/.test(v);
}
