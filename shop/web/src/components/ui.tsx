import Link from "next/link";
import type { ReactNode } from "react";
import { money, statusColor, statusLabel, when } from "@/lib/format";
import type { OrderStatus, OrderView, ProductListItem } from "@/lib/types";

export function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusColor[status]}`}>{statusLabel[status]}</span>;
}

export function Notice({ kind = "info", children }: { kind?: "info" | "error" | "success"; children: ReactNode }) {
  const styles = {
    info: "border-sky-200 bg-sky-50 text-sky-900",
    error: "border-red-200 bg-red-50 text-red-800",
    success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  }[kind];
  return (
    <div role={kind === "error" ? "alert" : "status"} className={`rounded-lg border px-4 py-3 text-sm ${styles}`}>
      {children}
    </div>
  );
}

/** A coloured tile instead of a photo: the demo data has no images. */
export function ProductImage({ name, category, className = "" }: { name: string; category: string; className?: string }) {
  const hues = [150, 25, 200, 280, 45, 340, 180, 95];
  const hue = hues[[...category].reduce((h, c) => h + c.charCodeAt(0), 0) % hues.length];
  return (
    <div
      className={`flex items-center justify-center rounded-lg text-3xl font-bold text-white/90 ${className}`}
      style={{ background: `linear-gradient(135deg, hsl(${hue} 45% 55%), hsl(${hue + 30} 50% 40%))` }}
      aria-hidden
    >
      {name.slice(0, 1)}
    </div>
  );
}

export function ProductCard({ product }: { product: ProductListItem }) {
  return (
    <Link href={`/products/${product.slug}`} className="card group flex flex-col overflow-hidden p-3 transition hover:shadow-md">
      <ProductImage name={product.name} category={product.category} className="aspect-square w-full" />
      <div className="mt-3 flex flex-1 flex-col">
        <p className="text-xs uppercase tracking-wide text-stone-500">{product.brand}</p>
        <p className="mt-0.5 line-clamp-2 font-medium group-hover:text-brand-700">{product.name}</p>
        <div className="mt-auto flex items-center justify-between pt-2">
          <span className="font-semibold">{money(product.price)}</span>
          {!product.inStock && <span className="text-xs text-stone-500">Agotado</span>}
        </div>
      </div>
    </Link>
  );
}

export function Pagination({ page, totalPages, href }: { page: number; totalPages: number; href: (page: number) => string }) {
  if (totalPages <= 1) return null;
  return (
    <nav className="mt-8 flex items-center justify-center gap-3 text-sm" aria-label="Páginas">
      {page > 1 ? <Link className="btn-secondary" href={href(page - 1)}>← Anterior</Link> : <span className="btn-secondary opacity-40">← Anterior</span>}
      <span className="text-stone-600">Página {page} de {totalPages}</span>
      {page < totalPages ? <Link className="btn-secondary" href={href(page + 1)}>Siguiente →</Link> : <span className="btn-secondary opacity-40">Siguiente →</span>}
    </nav>
  );
}

export function OrderDetails({ order }: { order: OrderView }) {
  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Pedido {order.number}</h2>
        <StatusBadge status={order.status} />
      </div>
      <p className="mt-1 text-sm text-stone-500">
        {when(order.createdAt)} · para {order.shipName}, {order.shipCity}
      </p>
      {order.trackingNumber && (
        <p className="mt-2 text-sm">Número de seguimiento (PostNord): <span className="font-mono">{order.trackingNumber}</span></p>
      )}
      <table className="mt-4 w-full text-sm">
        <tbody>
          {order.lines.map((l) => (
            <tr key={l.sku} className="border-t border-stone-100">
              <td className="py-2">{l.quantity} × {l.name}</td>
              <td className="py-2 text-right">{money(l.lineTotal)}</td>
            </tr>
          ))}
          <tr className="border-t border-stone-200 text-stone-600">
            <td className="py-2">Envío</td>
            <td className="py-2 text-right">{order.shippingCost === 0 ? "Gratis" : money(order.shippingCost)}</td>
          </tr>
          <tr className="font-semibold">
            <td className="py-2">Total</td>
            <td className="py-2 text-right">{money(order.total)}</td>
          </tr>
          {order.refunded > 0 && (
            <tr className="text-emerald-700">
              <td className="py-1">Devuelto</td>
              <td className="py-1 text-right">−{money(order.refunded)}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
