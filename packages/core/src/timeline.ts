/**
 * Time travel (Phase 3): a run's ledger turned into readable steps, with the conversation as the model
 * saw it at each point. The panel shows it with a slider; kipora.fork() branches from any step.
 */
import type { EventType, KiporaEvent } from "@kipora/ledger";
import type { ModelResponse, ToolCall } from "@kipora/models";

export interface TimelineMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  /** Tool name (role "tool") or the tools the assistant asked for. */
  name?: string;
  toolCalls?: Array<{ name: string; args: unknown }>;
}

export interface TimelineStep {
  seq: number;
  at: string;
  type: EventType;
  kind: "start" | "model" | "tool" | "approval" | "status" | "signature" | "workflow" | "other";
  /** One line for a list ("qwen2.5:14b asks for look_up_order"). */
  title: string;
  /** Arguments, a tool result, an error... (truncated). */
  detail?: string;
  /** The message this step added to the conversation, if any. */
  message?: TimelineMessage;
  /** Totals up to and including this step. */
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  /** A clean point to branch from with kipora.fork({ atSeq }). */
  forkable: boolean;
}

export interface Timeline {
  runId: string;
  steps: TimelineStep[];
  /** This run is a fork of another one. */
  forkedFrom?: { runId: string; seq: number };
}

const MAX = 2_000;
const cut = (s: string) => (s.length > MAX ? `${s.slice(0, MAX)}… (${s.length - MAX} more characters)` : s);
const json = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

export function buildTimeline(events: KiporaEvent[]): Timeline {
  const steps: TimelineStep[] = [];
  let costUsd = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let forkedFrom: Timeline["forkedFrom"];

  for (const e of events) {
    const p = e.payload as Record<string, any>;
    let kind: TimelineStep["kind"] = "other";
    let title: string = e.type;
    let detail: string | undefined;
    let message: TimelineMessage | undefined;
    let forkable = false;

    // Personal data erased (GDPR): only the routing fields are left (type, model, tool, cost...).
    if (p._erased === true) {
      if (e.type === "model.responded") {
        costUsd += Number(p.costUsd ?? 0);
        tokensIn += Number(p.tokensIn ?? 0);
        tokensOut += Number(p.tokensOut ?? 0);
      }
      const what = p.tool ? ` ${p.tool}` : p.model ? ` ${p.model}` : "";
      steps.push({ seq: e.seq, at: e.at, type: e.type, kind: "other", title: `${e.type}${what} (personal data erased)`, costUsd, tokensIn, tokensOut, forkable: false });
      continue;
    }

    switch (e.type) {
      case "run.started": {
        kind = "start";
        if (p.forkedFrom) forkedFrom = p.forkedFrom;
        const history = Array.isArray(p.history) ? p.history.length : 0;
        const recalled = p.recalled?.hits?.length ?? 0;
        title = p.workflow ? `Workflow ${p.workflow} started` : `${p.agent ?? "Agent"} received the message`;
        detail = [history ? `${history} previous messages in the thread` : "", recalled ? `${recalled} passages recalled from "${p.recalled.kb}"` : "",
          p.forkedFrom ? `fork of ${p.forkedFrom.runId} at event ${p.forkedFrom.seq}` : ""].filter(Boolean).join(" · ") || undefined;
        if (!p.workflow) message = { role: "user", content: cut(json(p.input)) };
        forkable = !p.workflow;
        break;
      }
      case "model.requested":
        kind = "model"; title = `Calling ${p.model}`;
        break;
      case "model.responded": {
        kind = "model";
        const r = p.response as ModelResponse;
        costUsd += Number(p.costUsd ?? 0);
        tokensIn += Number(p.tokensIn ?? r?.usage?.inputTokens ?? 0);
        tokensOut += Number(p.tokensOut ?? r?.usage?.outputTokens ?? 0);
        const calls = (r?.toolCalls ?? []) as ToolCall[];
        title = p.rejected ? `${p.model} gave an unusable answer` : calls.length ? `${p.model} asks for ${calls.map((c) => c.name).join(", ")}` : `${p.model} answers`;
        detail = `${p.latencyMs ?? "?"} ms · ${p.tokensIn ?? 0} in / ${p.tokensOut ?? 0} out · $${Number(p.costUsd ?? 0).toFixed(6)}`;
        if (!p.rejected) {
          message = { role: "assistant", content: cut(r?.text ?? ""), ...(calls.length ? { toolCalls: calls.map((c) => ({ name: c.name, args: c.args })) } : {}) };
          forkable = true;
        }
        break;
      }
      case "model.failed":
        kind = "model"; title = `${p.model} failed (${p.reason})`; detail = p.error ? cut(String(p.error)) : undefined;
        break;
      case "model.escalated":
        kind = "model"; title = `Escalated ${p.from} → ${p.to} (${p.reason})`;
        break;
      case "tool.called":
        kind = "tool"; title = `Running ${p.tool}`; detail = cut(json(p.args));
        break;
      case "tool.completed":
      case "tool.failed":
      case "tool.blocked":
        kind = "tool";
        title = `${p.tool} ${e.type === "tool.completed" ? "returned" : e.type === "tool.failed" ? "failed" : "was blocked"}${p.untrusted ? " (untrusted data)" : ""}`;
        message = { role: "tool", name: String(p.tool), content: cut(String(p.content ?? "")) };
        forkable = true;
        break;
      case "approval.requested":
        kind = "approval"; title = `Waiting for a human to approve ${p.tool}`; detail = cut(json(p.args)) + (p.taintedBy ? ` · after reading "${p.taintedBy}"` : "");
        break;
      case "approval.granted":
      case "approval.denied":
        kind = "approval"; title = `${e.type === "approval.granted" ? "Approved" : "Denied"} by ${p.by}`; detail = p.note ? cut(String(p.note)) : undefined;
        break;
      case "run.completed":
        kind = "status"; title = "Completed";
        break;
      case "run.failed":
        kind = "status"; title = `Failed (${p.code})`; detail = p.error ? cut(String(p.error)) : undefined;
        break;
      case "run.paused":
        kind = "status"; title = `Paused: ${p.reason}`;
        break;
      case "run.resumed":
        kind = "status"; title = `Resumed (was ${p.previousStatus})`;
        break;
      case "run.signed":
        kind = "signature"; title = `Signed up to event ${p.upToSeq} (key ${p.keyId})`;
        break;
      case "subject.erased":
        kind = "status"; title = `Personal data of ${p.erasedRef} erased by ${p.by}`;
        detail = Array.isArray(p.knowledgeBases) ? p.knowledgeBases.map((k: { name: string; removed: number }) => `${k.name}: ${k.removed} memories deleted`).join(" · ") || undefined : undefined;
        break;
      case "audit.recorded":
        kind = "status"; title = `Recorded: ${String(p.fact ?? "fact")}`;
        break;
      case "budget.exceeded":
        kind = "status"; title = "Budget exceeded"; detail = p.message ? String(p.message) : undefined;
        break;
      default:
        if (/^(step|sleep|signal|child)\./.test(e.type)) {
          kind = "workflow";
          title = `${e.type}${p.name ? ` ${p.name}` : ""}`;
          detail = p.error ? cut(String(p.error)) : p.result !== undefined ? cut(json(p.result)) : undefined;
        }
    }
    steps.push({ seq: e.seq, at: e.at, type: e.type, kind, title, ...(detail ? { detail } : {}), ...(message ? { message } : {}), costUsd, tokensIn, tokensOut, forkable });
  }
  return { runId: events[0]?.runId ?? "", steps, ...(forkedFrom ? { forkedFrom } : {}) };
}

/** The conversation as it was right after event `seq`. */
export function conversationAt(t: Timeline, seq: number): TimelineMessage[] {
  return t.steps.filter((s) => s.seq <= seq && s.message).map((s) => s.message!);
}
