import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: { default: "Panel", template: "%s · Panel · Homely" }, robots: { index: false } };

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const user = await requireAdmin("/admin");
  return (
    <div className="grid gap-8 md:grid-cols-[12rem_1fr]">
      <aside className="space-y-1 text-sm">
        <p className="mb-3 text-xs font-semibold uppercase tracking-widest text-stone-400">Team panel</p>
        <Link href="/admin" className="block rounded-md px-2 py-1.5 hover:bg-stone-100">Overview</Link>
        <Link href="/admin/orders" className="block rounded-md px-2 py-1.5 hover:bg-stone-100">Orders</Link>
        <Link href="/admin/ai" className="block rounded-md px-2 py-1.5 hover:bg-stone-100">AI team</Link>
        <Link href="/admin/inbox" className="block rounded-md px-2 py-1.5 hover:bg-stone-100">AI inbox</Link>
        <p className="pt-3 text-xs font-semibold uppercase tracking-widest text-stone-400">Chatbots</p>
        <Link href="/admin/bots" className="block rounded-md px-2 py-1.5 hover:bg-stone-100">Bots</Link>
        <Link href="/admin/documents" className="block rounded-md px-2 py-1.5 hover:bg-stone-100">Documents</Link>
        <Link href="/admin/conversations" className="block rounded-md px-2 py-1.5 hover:bg-stone-100">Conversations</Link>
        <p className="pt-4 text-xs text-stone-400">{user.email}</p>
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
