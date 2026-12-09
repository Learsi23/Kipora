"use client";

import Link from "next/link";
import { useCart, CART_LIMITS } from "@/components/cart";
import { money } from "@/lib/format";

const SHIPPING = 49;
const FREE_FROM = 499;

export default function CartPage() {
  const { lines, subtotal, setQuantity, remove } = useCart();

  if (lines.length === 0) {
    return (
      <div className="py-16 text-center">
        <h1 className="text-2xl font-bold">Tu carrito está vacío</h1>
        <Link href="/products" className="btn-primary mt-6">Ver el catálogo</Link>
      </div>
    );
  }

  const shipping = subtotal >= FREE_FROM ? 0 : SHIPPING;

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_20rem]">
      <section>
        <h1 className="mb-6 text-2xl font-bold">Carrito</h1>
        <ul className="card divide-y divide-stone-100">
          {lines.map((l) => (
            <li key={l.productId} className="flex items-center gap-4 p-4">
              <Link href={`/products/${l.slug}`} className="flex-1 font-medium hover:text-brand-700">{l.name}</Link>
              <input
                type="number"
                min={1}
                max={CART_LIMITS.MAX_QUANTITY}
                value={l.quantity}
                onChange={(e) => setQuantity(l.productId, Number(e.target.value))}
                className="input !w-20"
                aria-label={`Cantidad de ${l.name}`}
              />
              <span className="w-28 text-right">{money(l.price * l.quantity)}</span>
              <button onClick={() => remove(l.productId)} className="text-sm text-stone-500 hover:text-red-700">Quitar</button>
            </li>
          ))}
        </ul>
      </section>

      <aside className="card h-fit space-y-2 p-5 text-sm">
        <div className="flex justify-between"><span>Subtotal</span><span>{money(subtotal)}</span></div>
        <div className="flex justify-between"><span>Envío</span><span>{shipping === 0 ? "Gratis" : money(shipping)}</span></div>
        {shipping > 0 && <p className="text-stone-500">Te faltan {money(FREE_FROM - subtotal)} para el envío gratis.</p>}
        <div className="flex justify-between border-t border-stone-200 pt-2 text-base font-semibold">
          <span>Total estimado</span><span>{money(subtotal + shipping)}</span>
        </div>
        <p className="text-xs text-stone-500">El precio final lo calcula la tienda al confirmar el pedido.</p>
        <Link href="/checkout" className="btn-primary mt-2 w-full">Ir a la caja</Link>
      </aside>
    </div>
  );
}
