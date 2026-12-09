import Link from "next/link";
import { api } from "@/lib/api";
import { money } from "@/lib/format";
import { Notice } from "@/components/ui";
import type { Dashboard, SalesSummary } from "@/lib/types";

const iso = (d: Date) => d.toISOString().slice(0, 10);

export default async function AdminHome() {
  const to = new Date();
  const from = new Date(to.getTime() - 29 * 24 * 3600 * 1000);
  const [dashboard, byCategory] = await Promise.all([
    api<Dashboard>("/api/admin/sales/dashboard"),
    api<SalesSummary>(`/api/admin/sales/summary?from=${iso(from)}&to=${iso(to)}&groupBy=category&top=8`),
  ]);

  if (!dashboard.ok) return <Notice kind="error">{dashboard.message}</Notice>;
  const d = dashboard.data;
  const max = byCategory.ok ? Math.max(...byCategory.data.rows.map((r) => r.revenue), 1) : 1;

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold">Resumen</h1>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Ventas hoy" value={money(d.revenueToday)} hint={`${d.ordersToday} pedidos`} />
        <Tile label="Últimos 7 días" value={money(d.revenue7Days)} />
        <Tile label="Últimos 30 días" value={money(d.revenue30Days)} hint={`Devuelto: ${money(d.refunded30Days)}`} />
        <Tile label="Valoración media (30 días)" value={d.averageRating30Days ? `${d.averageRating30Days.toFixed(1)} / 5` : "—"} />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <ActionTile href="/admin/orders?status=Paid" label="Pendientes de enviar" value={d.awaitingShipment} />
        <ActionTile href="/admin/orders?status=Pending" label="Esperando el pago" value={d.pendingPayment} />
        <ActionTile href="/products" label="Productos con poco stock" value={d.lowStockProducts} />
      </div>

      <section className="card p-5">
        <h2 className="font-semibold">Ventas por categoría · últimos 30 días</h2>
        <p className="text-sm text-stone-500">Valor de los productos vendidos (sin envío, antes de devoluciones).</p>
        {!byCategory.ok && <div className="mt-4"><Notice kind="error">{byCategory.message}</Notice></div>}
        {byCategory.ok && (
          <table className="mt-4 w-full text-sm">
            <thead>
              <tr className="text-left text-stone-500">
                <th className="pb-2 font-medium">Categoría</th>
                <th className="w-1/2 pb-2 font-medium"><span className="sr-only">Proporción</span></th>
                <th className="pb-2 text-right font-medium">Pedidos</th>
                <th className="pb-2 text-right font-medium">Ventas</th>
              </tr>
            </thead>
            <tbody>
              {byCategory.data.rows.map((r) => (
                <tr key={r.key} className="border-t border-stone-100">
                  <td className="py-2 pr-3">{r.key}</td>
                  <td className="py-2 pr-3">
                    <div className="h-2 rounded-full bg-brand-600" style={{ width: `${(r.revenue / max) * 100}%` }} />
                  </td>
                  <td className="py-2 text-right tabular-nums">{r.orders}</td>
                  <td className="py-2 text-right tabular-nums">{money(r.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="text-sm text-stone-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-xs text-stone-500">{hint}</p>}
    </div>
  );
}

function ActionTile({ href, label, value }: { href: string; label: string; value: number }) {
  return (
    <Link href={href} className="card flex items-center justify-between p-4 hover:border-brand-600">
      <span className="text-sm">{label}</span>
      <span className="text-xl font-semibold tabular-nums">{value}</span>
    </Link>
  );
}
