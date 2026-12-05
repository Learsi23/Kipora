import type { Privacy, RouterConfig } from "@kipora/models";
import type { Tool } from "./tool.ts";

export interface Budget {
  /** Maximum spend per run, in USD (estimated before each call, settled with the real usage after). */
  maxUsd?: number;
  /** Maximum number of model calls per run. Default 10. */
  maxSteps?: number;
  /** Maximum tokens the model may write in each call (thinking included). Default 4096. */
  maxTokensPerCall?: number;
}

export interface AgentDef {
  name: string;
  instructions: string;
  tools?: Tool[];
  model: RouterConfig;
  budget?: Budget;
  /** "local-only": data never goes to a cloud model. */
  privacy?: Privacy;
  /**
   * The input comes from someone you don't control (a public chat, an incoming email).
   * The run starts tainted: see `Tool.trust` and `ToolPolicy.whenTainted`.
   */
  untrustedInput?: boolean;
}

export function agent(def: AgentDef): AgentDef {
  const names = new Set<string>();
  for (const t of def.tools ?? []) {
    if (names.has(t.name)) throw new Error(`Agent "${def.name}" has two tools named "${t.name}"`);
    names.add(t.name);
  }
  return def;
}
