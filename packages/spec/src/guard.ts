/**
 * The guard rules a spec can turn on. Each one reads the answer, the tool calls of the run and the customer's
 * message, and returns a reason (for the model) when the answer must be written again.
 */
import type { GuardCall, GuardContext } from "@kipora/core";
import type { GuardRule } from "./schema.ts";

const MONEY = /(?:[€$£]\s*\d+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?\s*(?:€|\$|£|euros?\b|eur\b|usd\b|d[oó]lares\b|kr\b|sek\b))/gi;
const TIME = /\b([01]?\d|2[0-3])[:.h]([0-5]\d)\b/g;
const PERCENT = /\b\d+(?:[.,]\d+)?\s*%/g;
/** Numbers of 3 or more digits (amounts, phones, references), allowing spaces or dots between groups. */
const LONG = /\b\d(?:[\d .]{1,}\d)?\b/g;

const digits = (s: string) => s.replace(/\D/g, "");
const numberOf = (s: string) => Number(s.replace(/[^\d.,]/g, "").replace(",", "."));
const time = (h: string, m: string) => `${h.padStart(2, "0")}:${m}`;

/** Everything a figure may come from: what successful tools returned and what the customer wrote. */
function sources(calls: GuardCall[], input: unknown) {
  const text = [...calls.filter((c) => c.ok && !/"error"/.test(c.content)).map((c) => c.content), String(input ?? "")].join("\n");
  return {
    numbers: new Set([...text.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => numberOf(m[0]))),
    times: new Set([...text.matchAll(TIME)].map((m) => time(m[1]!, m[2]!))),
    digits: digits(text),
  };
}

export function figuresFromTools(answer: string, calls: GuardCall[], run: GuardContext): string | undefined {
  const src = sources(calls, run.input);
  for (const m of answer.matchAll(MONEY)) {
    if (!src.numbers.has(numberOf(m[0]))) return `it says "${m[0].trim()}", but no tool returned that amount. Use only figures from your tools.`;
  }
  for (const m of answer.matchAll(PERCENT)) {
    if (!src.numbers.has(numberOf(m[0]))) return `it says "${m[0].trim()}", but no tool returned that figure.`;
  }
  for (const m of answer.matchAll(TIME)) {
    if (!src.times.has(time(m[1]!, m[2]!))) return `it says "${m[0]}", but no tool returned that time.`;
  }
  // Times and money were checked above; what is left of 3+ digits must appear somewhere (phones, references...).
  const rest = answer.replace(MONEY, " ").replace(TIME, " ").replace(PERCENT, " ");
  for (const m of rest.matchAll(LONG)) {
    const d = digits(m[0]);
    if (d.length >= 3 && !src.digits.includes(d)) return `it says "${m[0].trim()}", but that number does not come from a tool or from the customer.`;
  }
  return undefined;
}

const CLAIMS = new RegExp([
  "\\b(he|hemos) (registrado|anotado|guardado|enviado|pasado|trasladado|reservado|apuntado)",
  "\\b(queda|qued[oó]|est[aá]) (registrad|anotad|reservad|confirmad|guardad)",
  "\\b(te|le|os) (contactar[aá]n|llamar[aá]n|escribir[aá]n|responder[aá]n|contactaremos|llamaremos|escribiremos|confirmaremos)",
  "\\b(voy|vamos) a (guardar|registrar|anotar|pasar|enviar|trasladar)",
  "\\btu (solicitud|petici[oó]n|consulta|cita) (ha sido|est[aá]|queda|qued[oó])",
  "\\b(una persona|alguien|un compañero|una compañera|un miembro) del equipo",
  "\\b(i|we)(?:'ve| have) (registered|saved|sent|passed|booked|noted|recorded|forwarded)",
  "\\b(i|we)(?:'ll| will) (contact|call|write|get back|save|register|book|note|pass|forward)",
  "\\b(i'm|i am|we're|we are) going to (save|register|book|note|pass|send|forward)",
  "\\byour (request|appointment|booking|enquiry|inquiry) (has been|is|was) (registered|saved|booked|noted|recorded|confirmed|passed|sent)",
  "\\b(someone|a person|a member of (the|our) team|our team|the team) will (contact|call|write|get back|be in touch)",
].join("|"), "i");

export function noClaimsWithoutTool(answer: string, calls: GuardCall[]): string | undefined {
  // Something was saved in this run: the customer must get its reference, or they cannot ask about it later.
  for (const c of calls.filter((c) => c.ok && c.tool.startsWith("collect_"))) {
    const ref = /"reference":"([^"]+)"/.exec(c.content)?.[1];
    if (ref && !answer.includes(ref)) return `the request was saved: give the customer its reference ${ref}, exactly like that.`;
  }
  if (!CLAIMS.test(answer)) return undefined;
  if (calls.some((c) => c.ok && /^(collect|handoff)_/.test(c.tool) && !/"error"/.test(c.content))) return undefined;
  return "it says the request was registered or passed to a person, but no collect or handoff tool did it. Call the tool first, or do not say it.";
}

const QUESTION = /\?|^\s*(qu[eé]|cu[aá]nto|cu[aá]ndo|c[oó]mo|d[oó]nde|tienen|ten[eé]is|hay|hac[eé]is|aceptan|acept[aá]is|puedo|se puede|what|how|when|where|do you|can i|is there)\b/i;

/**
 * A question from the customer is answered after looking something up (a facts or search block), or by passing
 * it on (collect, handoff). Without this, a model answers from what it "remembers" about businesses in general.
 */
export function consultBeforeAnswering(answer: string, calls: GuardCall[], run: GuardContext): string | undefined {
  if (!QUESTION.test(String(run.input ?? ""))) return undefined;
  if (calls.some((c) => c.ok && /^(facts|search|collect|handoff)_/.test(c.tool))) return undefined;
  return "the customer asked a question and you answered without looking anything up. Look in your facts or documents first (or pass it to the team) and answer only with what they say.";
}

export function noToolTalk(answer: string): string | undefined {
  if (/herramienta|\btools?\b|\bfunci[oó]n\b|\bfunction\b|\b(facts|search|collect|handoff)_[a-z0-9_-]+/i.test(answer)) {
    return "never mention tools or functions to the customer: use them yourself and answer with what they return.";
  }
  return undefined;
}

const RULES: Record<GuardRule, (answer: string, calls: GuardCall[], run: GuardContext) => string | undefined> = {
  figures_from_tools: figuresFromTools,
  no_claims_without_tool: noClaimsWithoutTool,
  no_tool_talk: noToolTalk,
  consult_before_answering: consultBeforeAnswering,
};

/** One guard made of the rules a spec turned on, checked in order. */
export function guardFor(rules: readonly GuardRule[]) {
  return (answer: string, calls: GuardCall[], run: GuardContext) => {
    for (const r of rules) {
      const reason = RULES[r](answer, calls, run);
      if (reason) return reason;
    }
    return undefined;
  };
}
