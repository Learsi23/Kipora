"use client";

import { useActionState } from "react";
import { closeTask } from "@/app/actions/assistants";
import type { AdminState } from "@/app/actions/admin";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";
import { plain } from "@/lib/format";

export interface Task {
  id: string;
  kind: string;
  status: string;
  title: string;
  body: string;
  agent: string;
  orderNumber: number | null;
  productId: string | null;
  proposedText: string | null;
  customerEmail: string | null;
  createdAt: string;
}

export const KINDS: Record<string, string> = {
  Handoff: "Quiere hablar con una persona",
  Return: "Devolución",
  Restock: "Reponer",
  ProductText: "Texto de producto",
  ReviewReply: "Respuesta a reseña",
  Risk: "Pedido para revisar",
  CatalogIssue: "Catálogo",
  Briefing: "Resumen del día",
};

export function TaskCard({ task, createdAt }: { task: Task; createdAt: string }) {
  const [state, action] = useActionState<AdminState, FormData>(closeTask, {});
  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold">{task.title}</p>
        <p className="text-xs text-stone-500">
          {KINDS[task.kind] ?? task.kind} · <span className="font-mono">{task.agent}</span> · {createdAt}
        </p>
      </div>
      <p className="mt-2 whitespace-pre-wrap text-sm">{plain(task.body)}</p>
      {(task.orderNumber || task.customerEmail) && (
        <p className="mt-2 text-sm text-stone-600">
          {task.orderNumber && (
            <a className="underline" href={`/admin/orders/${task.orderNumber}`}>Pedido {task.orderNumber}</a>
          )}
          {task.orderNumber && task.customerEmail && " · "}
          {task.customerEmail && <a className="underline" href={`mailto:${task.customerEmail}`}>{task.customerEmail}</a>}
        </p>
      )}
      {task.proposedText && (
        <div className="mt-3">
          <p className="text-xs uppercase tracking-wide text-stone-500">Propuesta</p>
          <p className="whitespace-pre-wrap rounded-md bg-stone-50 p-2 text-sm">{task.proposedText}</p>
        </div>
      )}

      {state.done ? (
        <div className="mt-4"><Notice kind="success">{state.done}</Notice></div>
      ) : (
        <form action={action} className="mt-4 space-y-2">
          <input type="hidden" name="id" value={task.id} />
          {state.error && <Notice kind="error">{state.error}</Notice>}
          <div className="flex flex-wrap gap-2">
            {task.kind === "ProductText" && task.proposedText && (
              <SubmitButton name="decision" value="apply" pending="Aplicando…">Aplicar en la tienda</SubmitButton>
            )}
            <SubmitButton name="decision" value="done" className="btn-secondary">Hecho</SubmitButton>
            <SubmitButton name="decision" value="dismiss" className="btn-secondary">Descartar</SubmitButton>
          </div>
        </form>
      )}
    </div>
  );
}
