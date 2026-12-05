import type { Privacy, RouterConfig } from "@kipora/models";
import type { Tool } from "./tool.ts";
import type { KnowledgeBase } from "./knowledge.ts";

export interface MemoryConfig {
  /** Previous turns of the same thread (completed runs) given to the model. Default 10; 0 = none. */
  lastMessages?: number;
  /**
   * Automatic recall: before the first model call, search this knowledge base with the user's message
   * and add the best passages to the instructions. Recorded in the ledger, so a replay sees the same.
   */
  recall?: {
    kb: KnowledgeBase;
    /** Default 3. */
    k?: number;
    /** Default 0.3. */
    minScore?: number;
    /** Search the run's resourceId sub-namespace (memories of that person). Default false. */
    perResource?: boolean;
    /** Search the run's tenant documents (subjectSpace({ tenantId }, "tenant")). Default false. */
    perTenant?: boolean;
  };
}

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
  /** Conversation history and automatic recall (Phase 3). */
  memory?: MemoryConfig;
}

export function agent(def: AgentDef): AgentDef {
  const names = new Set<string>();
  for (const t of def.tools ?? []) {
    if (names.has(t.name)) throw new Error(`Agent "${def.name}" has two tools named "${t.name}"`);
    names.add(t.name);
  }
  return def;
}
