import type { Metadata } from "next";
import Link from "next/link";
import { api } from "@/lib/api";
import { money, statusLabel, when } from "@/lib/format";
import { Notice, Pagination, StatusBadge } from "@/components/ui";
import type { OrderStatus, OrderSummary, Paged } from "@/lib/types";

export const metadata: Metadata = { title: "Orders" };

const STATUSES = Object.keys(statusLabel) as OrderStatus[];

export default async function AdminOrders({ searchParams }: PageProps<"/admin/orders">) {
  const sp = await searchParams;
  const status = STATUSES.includes(sp.status as OrderStatus) ? (sp.status as OrderStatus) : "";
  const email = typeof sp.email === "string" ? sp.email.trim().slice(0, 200) : "";
  const page = Math.max(1, Number(sp.page) || 1);

  const q = new URLSearchParams({ page: String(page), pageSize: "25" });
  if (status) q.set("status", status);
  if (email) q.set("email", email);
  const orders = await api<Paged<OrderSummary>>(`/api/admin/orders?${q}`);

  const href = (p: number) => {
    const h = new URLSearchParams({ page: String(p) });
    if (status) h.set("status", status);
    if (email) h.set("email", email);
    return `/admin/orders?${h}`;
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Orders</h1>
      <form className="flex flex-wrap items-end gap-3" action="/admin/orders">
        <div>
          <label className="label" htmlFor="status">Status</label>
          <select id="status" name="status" defaultValue={status} className="input">
            <option value="">All</option>
            {STATUSES.map((s) => <option key={s} value={s}>{statusLabel[s]}</option>)}
          </select>
        </div>
        <div className="min-w-56 flex-1">
          <label className="label" htmlFor="email">Customer email</label>
          <input id="email" name="email" type="search" defaultValue={email} className="input" />
        </div>
        <button className="btn-primary">Filter</button>
      </form>

      {!orders.ok && <Notice kind="error">{orders.message}</Notice>}
      {orders.ok && (
        <>
          <p className="text-sm text-stone-500">{orders.data.totalCount.toLocaleString("en-SE")} orders</p>
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-stone-50 text-left text-stone-500">
                <tr>
                  <th className="px-4 py-2 font-medium">No.</th>
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 font-medium">Customer</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">Items</th>
                  <th className="px-4 py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {orders.data.items.map((o) => (
                  <tr key={o.number} className="border-t border-stone-100 hover:bg-stone-50">
                    <td className="px-4 py-2">
                      <Link href={`/admin/orders/${o.number}`} className="font-medium text-brand-700 hover:underline">{o.number}</Link>
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">{when(o.createdAt)}</td>
                    <td className="px-4 py-2">{o.email}</td>
                    <td className="px-4 py-2"><StatusBadge status={o.status} /></td>
                    <td className="px-4 py-2 text-right tabular-nums">{o.items}</td>
                    <td className="px-4 py-2 text-right tabular-nums">
                      {money(o.total)}
                      {o.refunded > 0 && <span className="block text-xs text-emerald-700">−{money(o.refunded)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={orders.data.page} totalPages={orders.data.totalPages} href={href} />
        </>
      )}
    </div>
  );
}
