"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api } from "@/lib/api";
import { requireAdmin } from "@/lib/session";
import type { AdminState } from "./admin";

/**
 * Panel → Bots, Documents, AI inbox and the staff agents' buttons. As with every admin
 * action: who the user is is asked to the API first, and the API checks the role again.
 */

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const flag = (form: FormData, name: string) => form.get(name) === "on";

// ------------------------------------------------------------------ bots

export async function saveBot(_: AdminState, form: FormData): Promise<AdminState> {
  await requireAdmin("/admin/bots");
  const id = text(form, "id");
  const body = {
    slug: text(form, "slug").toLowerCase(),
    name: text(form, "name"),
    shape: text(form, "shape") || "Bubble",
    color: text(form, "color") || "#7c3aed",
    position: text(form, "position") === "left" ? "left" : "right",
    greeting: text(form, "greeting"),
    instructions: text(form, "instructions"),
    canSearchProducts: flag(form, "canSearchProducts"),
    canLookUpOrders: flag(form, "canLookUpOrders"),
    useKnowledge: flag(form, "useKnowledge"),
    canHandOff: flag(form, "canHandOff"),
    allowedOrigins: text(form, "allowedOrigins"),
    isActive: flag(form, "isActive"),
  };
  const result = await api<{ id: string }>(id ? `/api/admin/assistants/bots/${id}` : "/api/admin/assistants/bots", {
    method: id ? "PUT" : "POST",
    body,
  });
  if (!result.ok) return { error: result.message };
  revalidatePath("/admin/bots");
  if (!id) redirect(`/admin/bots/${result.data.id}`);
  return { done: "Saved. The website uses it within a minute." };
}

export async function deleteBot(form: FormData) {
  await requireAdmin("/admin/bots");
  await api(`/api/admin/assistants/bots/${text(form, "id")}`, { method: "DELETE" });
  revalidatePath("/admin/bots");
  redirect("/admin/bots");
}

export async function uploadLogo(_: AdminState, form: FormData): Promise<AdminState> {
  await requireAdmin("/admin/bots");
  const id = text(form, "id");
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a PNG, JPEG or WebP image." };
  if (file.size > 200 * 1024) return { error: "The logo can be 200 KB at most." };
  const upload = new FormData();
  upload.set("file", file);
  const result = await api(`/api/admin/assistants/bots/${id}/logo`, { method: "POST", form: upload });
  if (!result.ok) return { error: result.message };
  revalidatePath(`/admin/bots/${id}`);
  return { done: "Logo uploaded." };
}

// ------------------------------------------------------------------ documents

export async function uploadDocument(_: AdminState, form: FormData): Promise<AdminState> {
  await requireAdmin("/admin/documents");
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a PDF." };
  if (file.size > 10 * 1024 * 1024) return { error: "The PDF can be 10 MB at most." };
  const upload = new FormData();
  upload.set("file", file);
  upload.set("title", text(form, "title"));
  const result = await api<{ pages: number; chunks: number }>("/api/admin/assistants/knowledge", { method: "POST", form: upload });
  if (!result.ok) return { error: result.message };
  revalidatePath("/admin/documents");
  return { done: `Done: ${result.data.pages} pages, ${result.data.chunks} chunks. The bots can use it now.` };
}

export async function deleteDocument(form: FormData) {
  await requireAdmin("/admin/documents");
  await api(`/api/admin/assistants/knowledge/${text(form, "id")}`, { method: "DELETE" });
  revalidatePath("/admin/documents");
}

export interface SearchState {
  query?: string;
  hits?: { title: string; page: number; text: string; score: number }[];
  error?: string;
}

export async function trySearch(_: SearchState, form: FormData): Promise<SearchState> {
  await requireAdmin("/admin/documents");
  const query = text(form, "q").slice(0, 300);
  if (!query) return { error: "Write a question." };
  const result = await api<SearchState["hits"]>(`/api/admin/assistants/knowledge/search?q=${encodeURIComponent(query)}`);
  return result.ok ? { query, hits: result.data ?? [] } : { query, error: result.message };
}

// ------------------------------------------------------------------ AI inbox

export async function closeTask(_: AdminState, form: FormData): Promise<AdminState> {
  await requireAdmin("/admin/inbox");
  const id = text(form, "id");
  const decision = text(form, "decision");
  const result =
    decision === "apply"
      ? await api(`/api/admin/assistants/tasks/${id}/apply`, { method: "POST" })
      : await api(`/api/admin/assistants/tasks/${id}/close`, { method: "POST", body: { status: decision === "done" ? "Done" : "Dismissed" } });
  if (!result.ok) return { error: result.message };
  revalidatePath("/admin/inbox");
  return { done: decision === "apply" ? "Applied in the shop." : decision === "done" ? "Done." : "Dismissed." };
}

// ------------------------------------------------------------------ staff agents

export interface AgentState {
  answer?: string;
  error?: string;
}

const STAFF = new Set(["briefing", "restock", "content", "reviews", "risk", "catalog"]);

export async function runStaffAgent(_: AgentState, form: FormData): Promise<AgentState> {
  await requireAdmin("/admin/ai");
  const agent = text(form, "agent");
  if (!STAFF.has(agent)) return { error: "That agent does not exist." };
  const result = await api<{ status: string; answer: string | null }>(`/api/admin/ai/agents/${agent}`, {
    method: "POST",
    body: { message: text(form, "message") || null },
  });
  if (!result.ok) return { error: result.message };
  revalidatePath("/admin/inbox");
  return { answer: result.data.answer ?? (result.data.status === "failed" ? "The agent could not finish." : "Done.") };
}
