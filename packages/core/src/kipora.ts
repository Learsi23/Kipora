import { randomUUID } from "node:crypto";
import { Ledger, MemoryStore, type EventType, type KiporaEvent, type RunRecord, type RunStatus, type Store, type VerifyResult } from "@kipora/ledger";
import { CallError, ModelRouter, ProviderError, type Candidate, type Message, type ModelProvider, type ModelResponse, type ToolCall } from "@kipora/models";
import type { AgentDef } from "./agent.ts";
import { toToolSpec, type Tool } from "./tool.ts";

export interface KiporaOptions {
  agents: AgentDef[];
  providers: ModelProvider[];
  /** Dónde se guardan los runs y el ledger. Por defecto: en memoria (se pierde al cerrar). */
  store?: Store;
}

export interface RunResult {
  id: string;
  status: RunStatus;
  output: string | null;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  error?: string;
  pause?: { reason: string; tool: string; stepKey: string };
}

export interface ResumeOptions {
  /**
   * Qué hacer con una tool "unsafe" que quedó a medias (se llamó pero no sabemos si terminó):
   *  - undefined: no tocarla, el run sigue en pausa (por defecto, lo más seguro).
   *  - "retry":   un humano revisó y decide repetirla.
   *  - "skip":    un humano revisó y decide no repetirla (por ejemplo, el email sí llegó).
   */
  unsafe?: "retry" | "skip";
}

/** Se lanza cuando el run ya se está ejecutando en otro proceso (o en otra llamada de este). */
export class RunLockedError extends Error {
  constructor(readonly runId: string) {
    super(`El run ${runId} ya se está ejecutando en otro proceso`);
    this.name = "RunLockedError";
  }
}

/** Señal interna para detener la ejecución sin que sea un error. */
class PauseSignal {
  constructor(readonly reason: string, readonly tool: string, readonly stepKey: string) {}
}

/** Error que termina el run de forma controlada (presupuesto, bucle, todos los modelos fallaron...). */
class RunFailure extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const LOOP_LIMIT = 3; // la misma tool con los mismos argumentos 3 veces seguidas = bucle
const INVALID_LIMIT = 2; // 2 argumentos no válidos seguidos = el modelo no da para más, subir de nivel

/** Estado de una ejecución reconstruido a partir del ledger. */
interface ReplayState {
  /** Pasos ya terminados: stepKey → evento final (model.responded, tool.completed, tool.failed, tool.blocked). */
  done: Map<string, KiporaEvent>;
  /** Tools que se empezaron (tool.called). */
  called: Set<string>;
  tier: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
}

export class Kipora {
  readonly store: Store;
  readonly ledger: Ledger;
  readonly router: ModelRouter;
  private agents = new Map<string, AgentDef>();

  constructor(opts: KiporaOptions) {
    this.store = opts.store ?? new MemoryStore();
    this.ledger = new Ledger(this.store);
    this.router = new ModelRouter(opts.providers);
    for (const a of opts.agents) {
      if (this.agents.has(a.name)) throw new Error(`Agente repetido: ${a.name}`);
      // Comprobamos la configuración al arrancar, no en mitad de una ejecución.
      this.router.candidates(a.model, a.privacy);
      this.agents.set(a.name, a);
    }
  }

  /** Inicia una ejecución nueva. */
  async run(agentName: string, input: unknown): Promise<RunResult> {
    const agent = this.getAgent(agentName);
    const now = new Date().toISOString();
    const run: RunRecord = {
      id: `run_${randomUUID()}`, agent: agentName, status: "running", input, output: null,
      costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now, updatedAt: now,
    };
    await this.store.createRun(run);
    return this.withLock(run.id, async () => {
      await this.ledger.append(run.id, "run.started", { agent: agentName, input, privacy: agent.privacy ?? "any" });
      return this.execute(run.id, agent, input, {});
    });
  }

  /** Continúa una ejecución que se cayó, falló o está en pausa. Lo ya hecho no se repite. */
  async resume(runId: string, opts: ResumeOptions = {}): Promise<RunResult> {
    const run = await this.store.getRun(runId);
    if (!run) throw new Error(`No existe el run ${runId}`);
    const agent = this.getAgent(run.agent);
    return this.withLock(runId, async () => {
      // Re-read inside the lock: another process may have finished it meanwhile.
      const current = (await this.store.getRun(runId))!;
      if (current.status === "completed") return this.toResult(current);
      this.ledger.forget(runId);
      await this.ledger.append(runId, "run.resumed", { previousStatus: current.status, unsafe: opts.unsafe ?? null });
      await this.store.updateRun(runId, { status: "running" });
      return this.execute(runId, agent, current.input, opts);
    });
  }

  /** Runs fn while holding the run's lock (if the store supports locks). */
  private async withLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    if (!this.store.acquireRunLock) return fn();
    const lock = await this.store.acquireRunLock(runId);
    if (!lock) throw new RunLockedError(runId);
    try {
      return await fn();
    } finally {
      await lock.release();
    }
  }

  events(runId: string): Promise<KiporaEvent[]> {
    return this.ledger.events(runId);
  }

  verify(runId: string): Promise<VerifyResult> {
    return this.ledger.verify(runId);
  }

  async getRun(runId: string): Promise<RunResult | undefined> {
    const run = await this.store.getRun(runId);
    return run ? this.toResult(run) : undefined;
  }

  // =====================================================================
  //  El ciclo del agente
  // =====================================================================

  private async execute(runId: string, agent: AgentDef, input: unknown, opts: ResumeOptions): Promise<RunResult> {
    const state = this.replayState(await this.ledger.events(runId));
    const candidates = this.router.candidates(agent.model, agent.privacy);
    const escalateOn = agent.model.escalateOn ?? ["error", "timeout", "invalid_output"];
    const tools = new Map((agent.tools ?? []).map((t) => [t.name, t] as const));
    const toolSpecs = [...tools.values()].map(toToolSpec);
    const maxSteps = agent.budget?.maxSteps ?? 10;
    const maxTokens = agent.budget?.maxTokensPerCall ?? 1024;

    const messages: Message[] = [{ role: "user", content: typeof input === "string" ? input : JSON.stringify(input) }];
    const usesPerTool = new Map<string, number>();
    let lastSignature = "";
    let repeats = 0;
    let invalidInARow = 0;

    try {
      for (let step = 0; ; step++) {
        // ---------- 1. Llamar al modelo (o recuperar la respuesta del ledger) ----------
        const modelKey = `model:${step}`;
        let response: ModelResponse;
        const recorded = state.done.get(modelKey);
        if (recorded) {
          response = recorded.payload.response as ModelResponse;
        } else {
          if (step >= maxSteps) throw new RunFailure("max_steps", `Se alcanzó el máximo de ${maxSteps} pasos`);
          response = await this.callModel(runId, modelKey, agent, candidates, state, escalateOn, messages, toolSpecs, maxTokens);
        }
        messages.push({ role: "assistant", content: response.text, toolCalls: response.toolCalls });

        // ---------- 2. Sin tools que ejecutar: el agente terminó ----------
        if (!response.toolCalls.length) {
          await this.ledger.append(runId, "run.completed", { output: response.text });
          await this.store.updateRun(runId, { status: "completed", output: response.text, ...totals(state) });
          return this.toResult((await this.store.getRun(runId))!);
        }

        // ---------- 3. Ejecutar cada tool que pidió el modelo ----------
        for (const [j, call] of response.toolCalls.entries()) {
          const toolKey = `tool:${step}:${j}`;

          const signature = `${call.name}:${JSON.stringify(call.args)}`;
          repeats = signature === lastSignature ? repeats + 1 : 1;
          lastSignature = signature;
          if (repeats >= LOOP_LIMIT) {
            throw new RunFailure("loop_detected", `Bucle detectado: "${call.name}" llamada ${LOOP_LIMIT} veces seguidas con los mismos argumentos`);
          }

          const replayed = state.done.get(toolKey);
          const outcome = replayed
            ? { content: String(replayed.payload.content), invalid: replayed.payload.invalid === true, executed: replayed.payload.executed === true }
            : await this.runTool(runId, toolKey, call, tools, usesPerTool, state, opts);
          if (outcome.executed) usesPerTool.set(call.name, (usesPerTool.get(call.name) ?? 0) + 1);
          messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: outcome.content });

          // Si el modelo se equivoca con los argumentos varias veces, subimos de nivel.
          invalidInARow = outcome.invalid ? invalidInARow + 1 : 0;
          if (!replayed && invalidInARow >= INVALID_LIMIT && escalateOn.includes("invalid_output") && state.tier + 1 < candidates.length) {
            await this.ledger.append(runId, "model.escalated", {
              from: candidates[state.tier]!.ref, to: candidates[state.tier + 1]!.ref, reason: "invalid_output", toTier: state.tier + 1,
            });
            state.tier++;
            invalidInARow = 0;
          }
        }
      }
    } catch (err) {
      if (err instanceof PauseSignal) {
        await this.ledger.append(runId, "run.paused", { reason: err.reason, tool: err.tool, stepKey: err.stepKey });
        await this.store.updateRun(runId, { status: "paused", ...totals(state) });
        return { ...this.toResult((await this.store.getRun(runId))!), pause: { reason: err.reason, tool: err.tool, stepKey: err.stepKey } };
      }
      if (err instanceof RunFailure) {
        if (err.code === "budget") {
          await this.ledger.append(runId, "budget.exceeded", { message: err.message, costUsd: state.costUsd });
        }
        await this.ledger.append(runId, "run.failed", { code: err.code, error: err.message });
        await this.store.updateRun(runId, { status: "failed", ...totals(state) });
        return { ...this.toResult((await this.store.getRun(runId))!), error: err.message };
      }
      // Cualquier otro error (por ejemplo, la base de datos no responde) es una "caída":
      // el run queda en "running" y se puede reanudar con resume().
      throw err;
    }
  }

  private async callModel(
    runId: string, stepKey: string, agent: AgentDef, candidates: Candidate[], state: ReplayState,
    escalateOn: string[], messages: Message[], toolSpecs: ReturnType<typeof toToolSpec>[], maxTokens: number,
  ): Promise<ModelResponse> {
    let sameModelRetries = 0;
    while (true) {
      const c = candidates[state.tier]!;

      // Presupuesto: ¿cabe esta llamada?
      const maxUsd = agent.budget?.maxUsd;
      if (maxUsd !== undefined) {
        const chars = agent.instructions.length + JSON.stringify(messages).length + JSON.stringify(toolSpecs).length;
        const estimate = this.router.estimate(c, chars, maxTokens);
        if (state.costUsd + estimate > maxUsd) {
          throw new RunFailure("budget", `Presupuesto agotado: gastado ${state.costUsd.toFixed(6)} USD, la siguiente llamada costaría ~${estimate.toFixed(6)} USD y el límite es ${maxUsd} USD`);
        }
      }

      await this.ledger.append(runId, "model.requested", { stepKey, model: c.ref, tier: state.tier, messages: messages.length });
      try {
        const r = await this.router.call(c, { system: agent.instructions, messages, tools: toolSpecs, maxTokens }, agent.model.timeoutMs);
        state.costUsd += r.costUsd;
        state.tokensIn += r.response.usage.inputTokens;
        state.tokensOut += r.response.usage.outputTokens;
        const problem = invalidResponse(r.response, toolSpecs.length > 0);
        await this.ledger.append(runId, "model.responded", {
          stepKey, model: c.ref, tier: state.tier, response: r.response, latencyMs: r.latencyMs, costUsd: r.costUsd,
          ...(problem ? { rejected: true } : {}),
        });
        await this.store.updateRun(runId, totals(state));
        if (problem) {
          // No es una respuesta válida: no se entrega nunca como respuesta final.
          await this.ledger.append(runId, "model.failed", { stepKey, model: c.ref, reason: "invalid_output", error: problem });
          // 1) Reintentar una vez con el mismo modelo (estos fallos suelen ser aleatorios).
          if (sameModelRetries < 1) {
            sameModelRetries++;
            continue;
          }
          // 2) Subir de nivel.
          const next = candidates[state.tier + 1];
          if (next && escalateOn.includes("invalid_output")) {
            await this.ledger.append(runId, "model.escalated", {
              from: c.ref, to: next.ref, reason: "invalid_output", detail: problem, toTier: state.tier + 1,
            });
            state.tier++;
            sameModelRetries = 0;
            continue;
          }
          // 3) No hay más opciones: fallar de forma controlada.
          throw new RunFailure("invalid_output", `${c.ref} no dio una respuesta válida: ${problem}`);
        }
        return r.response;
      } catch (err) {
        if (!(err instanceof CallError)) throw err;
        await this.ledger.append(runId, "model.failed", { stepKey, model: c.ref, reason: err.reason, error: err.message });
        // A transient provider error (5xx, 429, network) gets one retry with the same model.
        // Timeouts don't: retrying would double the wait.
        const retryable = err.reason === "error" && !(err.cause instanceof ProviderError && !err.cause.retryable);
        if (retryable && sameModelRetries < 1) {
          sameModelRetries++;
          continue;
        }
        const next = candidates[state.tier + 1];
        if (next && escalateOn.includes(err.reason)) {
          await this.ledger.append(runId, "model.escalated", { from: c.ref, to: next.ref, reason: err.reason, toTier: state.tier + 1 });
          state.tier++;
          sameModelRetries = 0;
          continue;
        }
        throw new RunFailure("models_failed", `Ningún modelo pudo responder. Último error: ${err.message}`);
      }
    }
  }

  private async runTool(
    runId: string, stepKey: string, call: ToolCall, tools: Map<string, Tool>, usesPerTool: Map<string, number>,
    state: ReplayState, opts: ResumeOptions,
  ): Promise<{ content: string; invalid: boolean; executed: boolean }> {
    const record = async (type: EventType, content: string, extra: Record<string, unknown> = {}) => {
      await this.ledger.append(runId, type, { stepKey, tool: call.name, content, ...extra });
      return { content, invalid: extra.invalid === true, executed: extra.executed === true };
    };

    // 1. ¿Existe y está permitida para este agente?
    const t = tools.get(call.name);
    if (!t) return record("tool.blocked", `Error: la herramienta "${call.name}" no existe o no está permitida para este agente.`);

    // 2. ¿Los argumentos son válidos?
    const parsed = t.input.safeParse(call.args);
    if (!parsed.success) {
      const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "(raíz)"}: ${i.message}`).join("; ");
      return record("tool.failed", `Error: argumentos no válidos para "${call.name}": ${detail}. Corrige los argumentos y vuelve a intentarlo.`, { invalid: true, args: call.args });
    }
    const args = parsed.data;

    // 3. Políticas
    if (t.policy?.maxPerRun !== undefined && (usesPerTool.get(t.name) ?? 0) >= t.policy.maxPerRun) {
      return record("tool.blocked", `Bloqueado por política: "${t.name}" solo se puede usar ${t.policy.maxPerRun} vez/veces por ejecución.`);
    }
    if (t.policy?.args) {
      const verdict = t.policy.args(args);
      if (verdict !== true) return record("tool.blocked", `Bloqueado por política: ${verdict}`, { args });
    }

    // 4. ¿Quedó a medias en una ejecución anterior?
    const interrupted = state.called.has(stepKey);
    if (interrupted && t.effect === "unsafe") {
      if (opts.unsafe === "skip") {
        return record("tool.failed", `La acción "${t.name}" no se repitió por decisión humana tras una interrupción.`, { skippedByHuman: true });
      }
      if (opts.unsafe !== "retry") {
        throw new PauseSignal("unsafe_tool_interrupted", t.name, stepKey);
      }
    }

    // 5. Ejecutar
    await this.ledger.append(runId, "tool.called", { stepKey, tool: t.name, args, effect: t.effect, retry: interrupted });
    const ctx = { runId, stepKey, idempotencyKey: `${runId}:${stepKey}` };
    try {
      const result = await t.run(args, ctx);
      return record("tool.completed", typeof result === "string" ? result : JSON.stringify(result ?? null), { executed: true });
    } catch (err) {
      return record("tool.failed", `Error al ejecutar "${t.name}": ${err instanceof Error ? err.message : String(err)}`, { executed: true });
    }
  }

  /** Lee el ledger y reconstruye qué pasos están hechos, en qué nivel de modelo vamos y cuánto se ha gastado. */
  private replayState(events: KiporaEvent[]): ReplayState {
    const s: ReplayState = { done: new Map(), called: new Set(), tier: 0, costUsd: 0, tokensIn: 0, tokensOut: 0 };
    for (const e of events) {
      const key = e.payload.stepKey as string | undefined;
      switch (e.type) {
        case "model.responded": {
          const usage = (e.payload.response as ModelResponse).usage;
          s.costUsd += Number(e.payload.costUsd ?? 0);
          s.tokensIn += usage.inputTokens;
          s.tokensOut += usage.outputTokens;
          // Una respuesta cortada no cuenta como paso terminado: hay que volver a pedirla.
          // A rejected response does not count as a finished step: it has to be requested again.
          if (key && !e.payload.rejected) s.done.set(key, e);
          break;
        }
        case "model.escalated":
          s.tier = Number(e.payload.toTier);
          break;
        case "tool.called":
          if (key) s.called.add(key);
          break;
        case "tool.completed":
        case "tool.failed":
        case "tool.blocked":
          if (key) s.done.set(key, e);
          break;
      }
    }
    return s;
  }

  private getAgent(name: string): AgentDef {
    const a = this.agents.get(name);
    if (!a) throw new Error(`No existe el agente "${name}"`);
    return a;
  }

  private toResult(run: RunRecord): RunResult {
    return {
      id: run.id, status: run.status, output: (run.output as string | null) ?? null,
      costUsd: run.costUsd, tokensIn: run.tokensIn, tokensOut: run.tokensOut,
    };
  }
}

/**
 * Why a model response cannot be used, or null if it is fine:
 *  - cut off at max_tokens without asking for a tool (sometimes the model loops on garbage),
 *  - with tools on offer, no real tool call but the text contains a JSON object: a malformed
 *    tool call (seen with local models: `spNeticiar_pedido {"pedidoId": "1234"}`).
 */
function invalidResponse(r: ModelResponse, toolsOffered: boolean): string | null {
  if (r.toolCalls.length) return null;
  if (r.stopReason === "max_tokens") return "respuesta cortada (max_tokens)";
  if (toolsOffered && /\{\s*"[^"]+"\s*:/.test(r.text)) return "llamada a herramienta mal formada en el texto";
  return null;
}

function totals(s: ReplayState) {
  return { costUsd: s.costUsd, tokensIn: s.tokensIn, tokensOut: s.tokensOut };
}
