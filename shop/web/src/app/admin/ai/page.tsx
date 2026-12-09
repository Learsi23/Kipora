import type { Metadata } from "next";
import { api } from "@/lib/api";
import { when } from "@/lib/format";
import { Notice } from "@/components/ui";
import type { Approval } from "@/lib/types";
import { ApprovalCard } from "./approval-card";
import { TeamChat } from "./team-chat";
import { StaffButtons } from "../inbox/staff-buttons";

export const metadata: Metadata = { title: "Equipo IA" };

const TOOL_NAMES: Record<string, string> = {
  refund: "Devolver dinero",
  cancel_order: "Cancelar un pedido",
  send_email: "Enviar un correo al cliente",
};

export default async function AiPage() {
  const approvals = await api<Approval[]>("/api/admin/ai/approvals");

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Equipo IA</h1>
        <p className="text-stone-500">Los agentes de Kipora piden permiso aquí antes de mover dinero o escribir a un cliente.</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Esperando tu aprobación</h2>
        {!approvals.ok && (
          <Notice kind="error">
            {approvals.status === 404 ? "Kipora no está conectado a la API todavía (ejecuta pnpm keys en agents y reinicia la API)." : approvals.message}
          </Notice>
        )}
        {approvals.ok && approvals.data.length === 0 && <Notice>No hay nada pendiente.</Notice>}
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
        <h2 className="text-lg font-semibold">Agentes del equipo</h2>
        <p className="text-sm text-stone-500">Cada uno revisa una cosa y deja sus propuestas en la Bandeja IA. Ninguno cambia la tienda por su cuenta.</p>
        <StaffButtons />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Habla con el asistente del equipo</h2>
        <p className="text-sm text-stone-500">
          Busca pedidos, responde preguntas de ventas y hace devoluciones pequeñas. Las grandes y las cancelaciones esperan tu aprobación arriba.
        </p>
        <TeamChat />
      </section>
    </div>
  );
}
