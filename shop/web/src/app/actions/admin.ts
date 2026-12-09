"use server";

import { revalidatePath } from "next/cache";
import { api } from "@/lib/api";
import { requireAdmin } from "@/lib/session";

/**
 * The team's actions. Each one asks the API who the user is first (a forged cookie gets
 * nowhere), and the API checks the role and policy again on every call.
 */

export type AdminState = { error?: string; done?: string };

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const orderNumber = (form: FormData) => Number(text(form, "number"));

async function orderAction(form: FormData, path: string, body: unknown, done: string, idempotencyKey?: string): Promise<AdminState> {
  const number = orderNumber(form);
  await requireAdmin(`/admin/orders/${number}`);
  const result = await api(`/api/admin/orders/${number}${path}`, { method: "POST", body, idempotencyKey });
  if (!result.ok) return { error: result.message };
  revalidatePath(`/admin/orders/${number}`);
  return { done };
}

export async function shipOrder(_: AdminState, form: FormData) {
  return orderAction(form, "/ship", { trackingNumber: text(form, "trackingNumber") }, "Pedido marcado como enviado.");
}

export async function deliverOrder(_: AdminState, form: FormData) {
  return orderAction(form, "/deliver", undefined, "Pedido marcado como entregado.");
}

export async function cancelOrder(_: AdminState, form: FormData) {
  return orderAction(form, "/cancel", undefined, "Pedido cancelado: el stock vuelve a la tienda.");
}

export async function refundOrder(_: AdminState, form: FormData) {
  const raw = text(form, "amount").replace(",", ".");
  const amount = raw === "" ? null : Number(raw);
  if (amount !== null && !(amount > 0)) return { error: "Escribe un importe mayor que 0, o déjalo vacío para devolverlo todo." };
  return orderAction(
    form,
    "/refunds",
    { amount, reason: text(form, "reason") },
    "Devolución hecha.",
    // Generated when the page was rendered: a double click refunds once.
    text(form, "idempotencyKey"),
  );
}

export async function emailCustomer(_: AdminState, form: FormData) {
  return orderAction(form, "/emails", { subject: text(form, "subject"), body: text(form, "body") }, "Correo enviado al cliente.");
}

export async function decideApproval(_: AdminState, form: FormData): Promise<AdminState> {
  await requireAdmin("/admin/ai");
  const approved = form.get("decision") === "approve";
  const result = await api<{ status: string; answer: string | null }>("/api/admin/ai/approvals", {
    method: "POST",
    body: {
      runId: text(form, "runId"),
      stepKey: text(form, "stepKey"),
      approved,
      note: text(form, "note") || null,
    },
  });
  if (!result.ok) return { error: result.message };
  revalidatePath("/admin/ai");
  return { done: approved ? "Aprobado: el agente ha continuado." : "Rechazado: el agente no lo hará." };
}

export type ChatReply = { answer?: string; error?: string; paused?: boolean };

export async function teamChat(message: string, threadId: string): Promise<ChatReply> {
  await requireAdmin("/admin/ai");
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 2000) return { error: "Escribe un mensaje (máximo 2000 caracteres)." };
  const result = await api<{ status: string; answer: string | null }>("/api/admin/ai/chat", {
    method: "POST",
    body: { message: trimmed, threadId: threadId.slice(0, 64) },
  });
  if (!result.ok) {
    return { error: result.status === 404 ? "Kipora no está configurado en la API (falta Kipora:ApiKey)." : result.message };
  }
  return { answer: result.data.answer ?? "(sin respuesta)", paused: result.data.status === "paused" };
}
