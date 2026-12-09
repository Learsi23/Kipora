import type { Metadata } from "next";
import Link from "next/link";
import { api } from "@/lib/api";
import { Notice } from "@/components/ui";
import { BotForm, NEW_BOT, type BotFields } from "./bot-form";

export const metadata: Metadata = { title: "Bots" };

type BotRow = BotFields & { id: string; agent: string; hasLogo: boolean };

const SHAPES = { Bubble: "Burbuja", Robot: "Robot", Logo: "Logo" } as const;

export default async function BotsPage() {
  const bots = await api<BotRow[]>("/api/admin/assistants/bots");
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Bots</h1>
        <p className="text-stone-500">
          Chatbots para esta tienda u otras webs. Cada uno con su aspecto, su saludo y sus instrucciones; responden con datos reales.
        </p>
      </div>

      {!bots.ok && <Notice kind="error">{bots.message}</Notice>}
      {bots.ok && bots.data.length > 0 && (
        <div className="card divide-y divide-stone-100">
          {bots.data.map((b) => (
            <Link key={b.id} href={`/admin/bots/${b.id}`} className="flex items-center justify-between gap-3 p-4 hover:bg-stone-50">
              <span className="flex items-center gap-3">
                <span className="inline-block h-6 w-6 rounded-full" style={{ background: b.color }} />
                <span>
                  <span className="font-medium">{b.name}</span>{" "}
                  <span className="font-mono text-xs text-stone-500">{b.slug}</span>
                </span>
              </span>
              <span className="text-xs text-stone-500">
                {SHAPES[b.shape]} · {b.isActive ? "activo" : "apagado"}
              </span>
            </Link>
          ))}
        </div>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Nuevo bot</h2>
        <BotForm bot={NEW_BOT} />
      </section>
    </div>
  );
}
