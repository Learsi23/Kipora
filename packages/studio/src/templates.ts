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
    name: "Mi asistente",
    language: "es",
    instructions: "Explica aquí, con tus palabras, para qué sirve este asistente y qué no debe hacer.",
    public: true,
    blocks: [],
    guard: { fallback: "Perdona, ahora no puedo responder. Inténtalo más tarde." },
  };
}
