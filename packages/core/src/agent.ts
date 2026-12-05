import type { Privacy, RouterConfig } from "@kipora/models";
import type { Tool } from "./tool.ts";

export interface Budget {
  /** Gasto máximo por ejecución, en USD. */
  maxUsd?: number;
  /** Máximo de llamadas al modelo por ejecución. Por defecto 10. */
  maxSteps?: number;
  /** Tokens máximos que puede escribir el modelo en cada llamada. Por defecto 1024. */
  maxTokensPerCall?: number;
}

export interface AgentDef {
  name: string;
  instructions: string;
  tools?: Tool[];
  model: RouterConfig;
  budget?: Budget;
  /** "local-only": los datos nunca salen a un modelo en la nube. */
  privacy?: Privacy;
}

export function agent(def: AgentDef): AgentDef {
  const names = new Set<string>();
  for (const t of def.tools ?? []) {
    if (names.has(t.name)) throw new Error(`El agente "${def.name}" tiene dos tools llamadas "${t.name}"`);
    names.add(t.name);
  }
  return def;
}
