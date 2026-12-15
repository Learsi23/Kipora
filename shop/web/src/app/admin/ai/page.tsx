import type { Metadata } from "next";
import { api } from "@/lib/api";
import { when } from "@/lib/format";
import { Notice } from "@/components/ui";
import type { Approval } from "@/lib/types";
import { ApprovalCard } from "./approval-card";
import { TeamChat } from "./team-chat";
import { StaffButtons } from "../inbox/staff-buttons";

export const metadata: Metadata = { title: "AI team" };

const TOOL_NAMES: Record<string, string> = {
  refund: "Refund money",
  cancel_order: "Cancel an order",
  send_email: "Send an email to the customer",
};

export default async function AiPage() {
  const approvals = await api<Approval[]>("/api/admin/ai/approvals");

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold">AI team</h1>
        <p className="text-stone-500">Kipora's agents ask for permission here before they move money or write to a customer.</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Waiting for your approval</h2>
        {!approvals.ok && (
          <Notice kind="error">
            {approvals.status === 404 ? "Kipora is not connected to the API yet (run pnpm keys in agents and restart the API)." : approvals.message}
          </Notice>
        )}
        {approvals.ok && approvals.data.length === 0 && <Notice>Nothing is pending.</Notice>}
        {approvals.ok &&
          approvals.data.map((a) => (
            <ApprovalCard
              key={`${a.runId}:${a.stepKey}`}
              runId={a.runId}
              stepKey={a.stepKey}
              agent={a.agent}
              tool={TOOL_NAMES[a.tool] ?? a.tool}
              requestedAt={when(a.requestedAt)}
              args={a.args}
            />
          ))}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Team agents</h2>
        <p className="text-sm text-stone-500">Each one checks one thing and leaves its proposals in the AI inbox. None of them changes the shop on its own.</p>
        <StaffButtons />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Talk to the team assistant</h2>
        <p className="text-sm text-stone-500">
          It finds orders, answers sales questions and makes small refunds. Big ones and cancellations wait for your approval above.
        </p>
        <TeamChat />
      </section>
    </div>
  );
}
