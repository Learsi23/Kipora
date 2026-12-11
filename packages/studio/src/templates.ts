/** Starting points for a new agent: an empty spec, or a full example to copy and change. */
import { readFileSync } from "node:fs";

export const TEMPLATES = ["blank", "clinica-sonrisa"] as const;
export type Template = (typeof TEMPLATES)[number];

const DIR = new URL("../templates/", import.meta.url);

export function loadTemplate(name: Exclude<Template, "blank">): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`${name}.json`, DIR), "utf8"));
}

/** The smallest spec that is valid: a name, instructions and the emergency message. */
export function blankSpec(id: string): Record<string, unknown> {
  return {
    version: 1,
    id,
    name: "My assistant",
    language: "en",
    instructions: "Explain here, in your own words, what this assistant is for and what it must not do.",
    public: true,
    blocks: [],
    guard: { fallback: "Sorry, I cannot answer right now. Please try again later." },
  };
}
