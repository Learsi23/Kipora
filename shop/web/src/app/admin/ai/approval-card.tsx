"use client";

import { useActionState } from "react";
import { decideApproval, type AdminState } from "@/app/actions/admin";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";

interface Props {
  runId: string;
  stepKey: string;
  agent: string;
  tool: string;
  requestedAt: string;
  args: unknown;
}

export function ApprovalCard({ runId, stepKey, agent, tool, requestedAt, args }: Props) {
  const [state, action] = useActionState<AdminState, FormData>(decideApproval, {});
  const fields = args && typeof args === "object" ? Object.entries(args as Record<string, unknown>) : [];

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold">{tool}</p>
        <p className="text-xs text-stone-500">agente <span className="font-mono">{agent}</span> · {requestedAt}</p>
      </div>

      <dl className="mt-3 space-y-2 text-sm">
        {fields.map(([key, value]) => (
          <div key={key}>
            <dt className="text-xs uppercase tracking-wide text-stone-500">{key}</dt>
            <dd className="whitespace-pre-wrap rounded-md bg-stone-50 p-2">
              {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
            </dd>
          </div>
        ))}
      </dl>

      {state.done ? (
        <div className="mt-4"><Notice kind="success">{state.done}</Notice></div>
      ) : (
        <form action={action} className="mt-4 space-y-3">
          <input type="hidden" name="runId" value={runId} />
          <input type="hidden" name="stepKey" value={stepKey} />
          <input name="note" maxLength={500} placeholder="Comentario (opcional, queda en el registro)" className="input" />
          {state.error && <Notice kind="error">{state.error}</Notice>}
          <div className="flex gap-2">
            <SubmitButton name="decision" value="approve" pending="El agente continúa…">Aprobar</SubmitButton>
            <SubmitButton name="decision" value="deny" className="btn-danger">Rechazar</SubmitButton>
          </div>
        </form>
      )}
    </div>
  );
}
