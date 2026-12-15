import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { api } from "@/lib/api";
import { getVerifiedUser } from "@/lib/session";
import { money, when } from "@/lib/format";
import { Notice, StatusBadge } from "@/components/ui";
import type { OrderView } from "@/lib/types";

export const metadata: Metadata = { title: "My account" };

export default async function AccountPage() {
  const user = await getVerifiedUser();
  if (!user) redirect("/login?next=/account");
  if (user.roles.includes("Admin")) redirect("/admin");

  const orders = await api<OrderView[]>("/api/orders/mine");

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Hi, {user.firstName}</h1>
        <p className="text-stone-500">{user.email}</p>
      </div>
      <section>
        <h2 className="mb-3 text-xl font-semibold">Your orders</h2>
        {!orders.ok && <Notice kind="error">{orders.message}</Notice>}
        {orders.ok && orders.data.length === 0 && (
          <Notice>You have not bought anything yet. <Link href="/products" className="underline">See the catalogue</Link></Notice>
        )}
        {orders.ok && orders.data.length > 0 && (
          <ul className="card divide-y divide-stone-100">
            {orders.data.map((o) => (
              <li key={o.number}>
                <details className="group p-4">
                  <summary className="flex cursor-pointer flex-wrap items-center gap-3">
                    <span className="font-medium">Order {o.number}</span>
                    <StatusBadge status={o.status} />
                    <span className="text-sm text-stone-500">{when(o.createdAt)}</span>
                    <span className="ml-auto font-semibold">{money(o.total)}</span>
                  </summary>
                  <ul className="mt-3 space-y-1 text-sm text-stone-600">
                    {o.lines.map((l) => <li key={l.sku}>{l.quantity} × {l.name} · {money(l.lineTotal)}</li>)}
                    {o.trackingNumber && <li>Seguimiento: <span className="font-mono">{o.trackingNumber}</span></li>}
                    {o.refunded > 0 && <li className="text-emerald-700">Devuelto: {money(o.refunded)}</li>}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
