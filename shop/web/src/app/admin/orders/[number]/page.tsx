import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { api } from "@/lib/api";
import { money, newKey, when } from "@/lib/format";
import { Notice, StatusBadge } from "@/components/ui";
import type { StaffOrderView } from "@/lib/types";
import { OrderActions } from "./order-actions";

export async function generateMetadata({ params }: PageProps<"/admin/orders/[number]">): Promise<Metadata> {
  return { title: `Order ${(await params).number}` };
}

export default async function AdminOrder({ params }: PageProps<"/admin/orders/[number]">) {
  const { number } = await params;
  if (!/^\d{1,12}$/.test(number)) notFound();
  const result = await api<StaffOrderView>(`/api/admin/orders/${number}`);
  if (!result.ok && result.status === 404) notFound();
  if (!result.ok) return <Notice kind="error">{result.message}</Notice>;
  const o = result.data;

  return (
    <div className="space-y-6">
      <Link href="/admin/orders" className="text-sm text-stone-500 hover:underline">← Orders</Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Order {o.number}</h1>
        <StatusBadge status={o.status} />
        {o.rating && <span className="text-amber-500" aria-label={`${o.rating} stars`}>{"★".repeat(o.rating)}<span className="text-stone-300">{"★".repeat(5 - o.rating)}</span></span>}
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-6">
          <section className="card p-5 text-sm">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3">
              <Item label="Customer" value={o.email} />
              <Item label="Created" value={when(o.createdAt)} />
              <Item label="Paid" value={when(o.paidAt)} />
              <Item label="Shipped" value={when(o.shippedAt)} />
              <Item label="Delivered" value={when(o.deliveredAt)} />
              <Item label="Tracking" value={o.trackingNumber ?? "—"} />
            </dl>
            <table className="mt-5 w-full">
              <tbody>
                {o.lines.map((l) => (
                  <tr key={l.sku} className="border-t border-stone-100">
                    <td className="py-2 font-mono text-xs text-stone-500">{l.sku}</td>
                    <td className="py-2">{l.quantity} × {l.name}</td>
                    <td className="py-2 text-right">{money(l.lineTotal)}</td>
                  </tr>
                ))}
                <tr className="border-t border-stone-200 font-semibold">
                  <td /><td className="py-2">Total (with shipping)</td><td className="py-2 text-right">{money(o.total)}</td>
                </tr>
                <tr className="text-emerald-700">
                  <td /><td className="py-1">Refunded</td><td className="py-1 text-right">{money(o.refunded)}</td>
                </tr>
              </tbody>
            </table>
          </section>

          {o.refunds.length > 0 && (
            <section className="card p-5 text-sm">
              <h2 className="mb-3 font-semibold">Refunds</h2>
              <ul className="space-y-2">
                {o.refunds.map((r, i) => (
                  <li key={i} className="flex justify-between gap-4">
                    <span>{when(r.createdAt)} · {r.reason}</span>
                    <span className="shrink-0 font-medium">{money(r.amount)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {o.emails.length > 0 && (
            <section className="card p-5 text-sm">
              <h2 className="mb-3 font-semibold">Emails sent to the customer</h2>
              <ul className="space-y-3">
                {o.emails.map((e, i) => (
                  <li key={i}>
                    <details>
                      <summary className="cursor-pointer"><span className="text-stone-500">{when(e.createdAt)}</span> · {e.subject}</summary>
                      <p className="mt-2 whitespace-pre-wrap rounded-lg bg-stone-50 p-3">{e.body}</p>
                    </details>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <OrderActions number={o.number} status={o.status} refundable={o.refundable} refundKey={newKey()} />
      </div>
    </div>
  );
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-stone-500">{label}</dt>
      <dd className="break-all">{value}</dd>
    </div>
  );
}
