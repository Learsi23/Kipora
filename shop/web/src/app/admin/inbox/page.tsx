import type { Metadata } from "next";
import Link from "next/link";
import { api } from "@/lib/api";
import { when } from "@/lib/format";
import { Notice } from "@/components/ui";
import { KINDS, TaskCard, type Task } from "./task-card";
import { StaffButtons } from "./staff-buttons";

export const metadata: Metadata = { title: "Bandeja IA" };

const VIEWS = { Open: "Pendientes", Done: "Hechas", Dismissed: "Descartadas" } as const;

export default async function InboxPage({ searchParams }: PageProps<"/admin/inbox">) {
  const { status: raw, kind } = await searchParams;
  const status = typeof raw === "string" && raw in VIEWS ? (raw as keyof typeof VIEWS) : "Open";
  const tasks = await api<Task[]>(`/api/admin/assistants/tasks?status=${status}`);
  const shown = tasks.ok ? tasks.data.filter((t) => typeof kind !== "string" || t.kind === kind) : [];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Bandeja IA</h1>
        <p className="text-stone-500">
          Lo que proponen los agentes y los bots: devoluciones, gente que quiere hablar con una persona, qué reponer… Tú decides.
        </p>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Pedir a un agente</h2>
        <StaffButtons />
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap gap-2 text-sm">
          {Object.entries(VIEWS).map(([key, label]) => (
            <Link key={key} href={`/admin/inbox?status=${key}`} className={`rounded-full px-3 py-1 ${key === status ? "bg-stone-900 text-white" : "bg-stone-100"}`}>
              {label}
            </Link>
          ))}
          <span className="mx-2 text-stone-300">|</span>
          {Object.entries(KINDS).map(([key, label]) => (
            <Link
              key={key}
              href={kind === key ? `/admin/inbox?status=${status}` : `/admin/inbox?status=${status}&kind=${key}`}
              className={`rounded-full px-3 py-1 ${kind === key ? "bg-violet-700 text-white" : "bg-stone-100"}`}
            >
              {label}
            </Link>
          ))}
        </div>
        {!tasks.ok && <Notice kind="error">{tasks.message}</Notice>}
        {tasks.ok && shown.length === 0 && <Notice>No hay nada aquí.</Notice>}
        {shown.map((t) => (
          <TaskCard key={t.id} task={t} createdAt={when(t.createdAt)} />
        ))}
      </section>
    </div>
  );
}
