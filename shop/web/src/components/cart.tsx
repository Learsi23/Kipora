"use client";

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";

/**
 * The cart lives in the browser (localStorage): no account needed and nothing to clean up
 * on the server. Prices here are only for display: the API prices every order itself.
 */
export interface CartLine {
  productId: string;
  slug: string;
  name: string;
  price: number;
  quantity: number;
}

const KEY = "tiendaza-cart";
const MAX_LINES = 20;
const MAX_QUANTITY = 10;
const EMPTY: CartLine[] = [];

let cached: { raw: string | null; lines: CartLine[] } = { raw: null, lines: EMPTY };
const listeners = new Set<() => void>();

function read(): CartLine[] {
  const raw = localStorage.getItem(KEY);
  if (raw !== cached.raw) {
    let lines: CartLine[] = EMPTY;
    try {
      lines = raw ? (JSON.parse(raw) as CartLine[]) : EMPTY;
    } catch {
      lines = EMPTY;
    }
    cached = { raw, lines };
  }
  return cached.lines;
}

function write(lines: CartLine[]) {
  localStorage.setItem(KEY, JSON.stringify(lines));
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => e.key === KEY && listener();
  window.addEventListener("storage", onStorage); // another tab changed the cart
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

interface CartApi {
  lines: CartLine[];
  count: number;
  subtotal: number;
  add: (line: Omit<CartLine, "quantity">, quantity?: number) => void;
  setQuantity: (productId: string, quantity: number) => void;
  remove: (productId: string) => void;
  clear: () => void;
}

const CartContext = createContext<CartApi | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const lines = useSyncExternalStore(subscribe, read, () => EMPTY);

  const add = useCallback((line: Omit<CartLine, "quantity">, quantity = 1) => {
    const current = read();
    const existing = current.find((l) => l.productId === line.productId);
    if (existing) {
      write(current.map((l) => (l === existing ? { ...l, quantity: Math.min(l.quantity + quantity, MAX_QUANTITY) } : l)));
    } else if (current.length < MAX_LINES) {
      write([...current, { ...line, quantity: Math.min(quantity, MAX_QUANTITY) }]);
    }
  }, []);

  const setQuantity = useCallback((productId: string, quantity: number) => {
    const q = Math.max(1, Math.min(Math.floor(quantity) || 1, MAX_QUANTITY));
    write(read().map((l) => (l.productId === productId ? { ...l, quantity: q } : l)));
  }, []);

  const remove = useCallback((productId: string) => write(read().filter((l) => l.productId !== productId)), []);
  const clear = useCallback(() => write([]), []);

  const value = useMemo<CartApi>(
    () => ({
      lines,
      count: lines.reduce((n, l) => n + l.quantity, 0),
      subtotal: lines.reduce((s, l) => s + l.price * l.quantity, 0),
      add,
      setQuantity,
      remove,
      clear,
    }),
    [lines, add, setQuantity, remove, clear],
  );

  return <CartContext value={value}>{children}</CartContext>;
}

export function useCart(): CartApi {
  const cart = useContext(CartContext);
  if (!cart) throw new Error("useCart must be used inside CartProvider");
  return cart;
}

export const CART_LIMITS = { MAX_LINES, MAX_QUANTITY };
