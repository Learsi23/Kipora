"use client";

import { useActionState } from "react";
import { runStaffAgent, type AgentState } from "@/app/actions/assistants";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";
import { plain } from "@/lib/format";

const AGENTS: Array<[string, string, string]> = [
  ["briefing", "Resumen del día", "Ventas, envíos pendientes, stock y qué mirar primero."],
  ["restock", "Qué reponer", "Productos que se acaban, con cantidades."],
  ["risk", "Pedidos raros", "Pedidos pagados que conviene revisar antes de enviar."],
  ["catalog", "Revisar catálogo", "Agotados visibles, sin descripción, sin categoría…"],
  ["reviews", "Reseñas", "Propone respuestas a las reseñas que lo necesitan."],
  ["content", "Descripciones", "Propone textos para productos con descripción pobre."],
];

/** One button per staff agent. What they find lands in the AI inbox; none of them changes the shop by itself. */
export function StaffButtons() {
  const [state, action] = useActionState<AgentState, FormData>(runStaffAgent, {});
  return (
    <div className="space-y-3">
      <form action={action} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {AGENTS.map(([agent, label, help]) => (
          <div key={agent} className="card flex flex-col justify-between gap-2 p-4">
            <div>
              <p className="font-medium">{label}</p>
              <p className="text-xs text-stone-500">{help}</p>
            </div>
            <SubmitButton name="agent" value={agent} className="btn-secondary" pending="Trabajando…">
              Pedir
            </SubmitButton>
          </div>
        ))}
      </form>
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {state.answer && (
        <div className="card whitespace-pre-wrap p-4 text-sm">{plain(state.answer)}</div>
      )}
    </div>
  );
}
