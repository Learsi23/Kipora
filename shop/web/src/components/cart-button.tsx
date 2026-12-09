"use client";

import Link from "next/link";
import { useCart } from "./cart";

export function CartButton() {
  const { count } = useCart();
  return (
    <Link href="/cart" className="btn-secondary relative" aria-label={`Carrito, ${count} productos`}>
      Carrito
      {count > 0 && (
        <span className="rounded-full bg-brand-600 px-2 py-0.5 text-xs font-semibold text-white">{count}</span>
      )}
    </Link>
  );
}
