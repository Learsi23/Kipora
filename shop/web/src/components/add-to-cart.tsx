"use client";

import { useState } from "react";
import { CART_LIMITS, useCart } from "./cart";

interface Props {
  product: { id: string; slug: string; name: string; price: number };
  stock: number;
}

export function AddToCart({ product, stock }: Props) {
  const { add } = useCart();
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  const max = Math.min(stock, CART_LIMITS.MAX_QUANTITY);

  if (stock <= 0) {
    return <p className="font-medium text-stone-500">Agotado ahora mismo.</p>;
  }

  return (
    <div className="flex items-center gap-3">
      <label className="sr-only" htmlFor="qty">Cantidad</label>
      <input
        id="qty"
        type="number"
        min={1}
        max={max}
        value={quantity}
        onChange={(e) => setQuantity(Math.max(1, Math.min(Number(e.target.value) || 1, max)))}
        className="input !w-20"
      />
      <button
        className="btn-primary"
        onClick={() => {
          add({ productId: product.id, slug: product.slug, name: product.name, price: product.price }, quantity);
          setAdded(true);
          setTimeout(() => setAdded(false), 2000);
        }}
      >
        {added ? "Añadido ✓" : "Añadir al carrito"}
      </button>
    </div>
  );
}
