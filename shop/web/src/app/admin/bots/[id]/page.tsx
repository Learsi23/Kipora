import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { api } from "@/lib/api";
import { deleteBot } from "@/app/actions/assistants";
import { Notice } from "@/components/ui";
import { BotForm, LogoForm, type BotFields } from "../bot-form";

export const metadata: Metadata = { title: "Bot" };

type BotRow = BotFields & { id: string; agent: string; hasLogo: boolean };

export default async function BotPage({ params }: PageProps<"/admin/bots/[id]">) {
  const { id } = await params;
  const bots = await api<BotRow[]>("/api/admin/assistants/bots");
  if (!bots.ok) return <Notice kind="error">{bots.message}</Notice>;
  const bot = bots.data.find((b) => b.id === id);
  if (!bot) notFound();

  // The embed code points at this website, as the visitor's browser reaches it.
  const h = await headers();
  const site = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
  const snippet = `<script src="${site}/widget.js" data-bot="${bot.slug}" async></script>`;

  return (
    <div className="space-y-8">
      <div>
        <Link href="/admin/bots" className="text-sm text-stone-500 hover:underline">← Bots</Link>
        <h1 className="mt-1 text-2xl font-bold">{bot.name}</h1>
        <p className="text-sm text-stone-500">
          Agente de Kipora: <span className="font-mono">{bot.agent}</span> (según lo que puede hacer).
        </p>
      </div>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Ponerlo en una web</h2>
        <p className="text-sm text-stone-500">
          Pega esta línea antes de <code>&lt;/body&gt;</code>. Si la web no es esta tienda, añádela abajo en “Otras webs”.
        </p>
        <pre className="overflow-x-auto rounded-md bg-stone-900 p-3 text-xs text-stone-100">{snippet}</pre>
        <p className="text-sm text-stone-500">Vista previa: el botón de este bot aparece abajo, en esta misma página.</p>
      </section>

      <BotForm bot={bot} />
      <LogoForm id={bot.id} />

      <form action={deleteBot}>
        <input type="hidden" name="id" value={bot.id} />
        <button type="submit" className="btn-danger">Borrar este bot</button>
      </form>

      {/* Preview: the real widget, talking to the real bot. */}
      {bot.isActive && <script src="/widget.js" data-bot={bot.slug} async />}
    </div>
  );
}
