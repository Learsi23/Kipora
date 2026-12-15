"use client";

import { useActionState } from "react";
import { runStaffAgent, type AgentState } from "@/app/actions/assistants";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";
import { plain } from "@/lib/format";

const AGENTS: Array<[string, string, string]> = [
  ["briefing", "Daily briefing", "Sales, pending shipments, stock and what to look at first."],
  ["restock", "What to restock", "Products running out, with quantities."],
  ["risk", "Odd orders", "Paid orders worth checking before shipping."],
  ["catalog", "Check the catalogue", "Visible sold-out items, no description, no category…"],
  ["reviews", "Reviews", "Proposes replies to the reviews that need one."],
  ["content", "Descriptions", "Proposes texts for products with a poor description."],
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
            <SubmitButton name="agent" value={agent} className="btn-secondary" pending="Working…">
              Ask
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
