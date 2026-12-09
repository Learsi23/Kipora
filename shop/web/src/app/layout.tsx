import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { CartProvider } from "@/components/cart";
import { CartButton } from "@/components/cart-button";
import { logout } from "@/app/actions/auth";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = {
  title: { default: "Tiendaza", template: "%s · Tiendaza" },
  description: "Cosas bonitas para casa, con envío en 2-4 días.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const user = await getSessionUser();
  const isAdmin = user?.roles.includes("Admin") ?? false;

  return (
    <html lang="es" className="h-full antialiased">
      <body className="flex min-h-full flex-col">
        <CartProvider>
          <header className="sticky top-0 z-20 border-b border-stone-200 bg-white/95 backdrop-blur">
            <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
              <Link href="/" className="text-xl font-bold tracking-tight text-brand-700">
                Tiendaza
              </Link>
              <form action="/products" className="hidden flex-1 sm:block">
                <input name="search" placeholder="Buscar tazas, lámparas, velas…" className="input" aria-label="Buscar" />
              </form>
              <nav className="ml-auto flex items-center gap-3 text-sm">
                <Link href="/orders" className="hover:text-brand-700">Mi pedido</Link>
                {isAdmin && (
                  <Link href="/admin" className="rounded-md bg-stone-900 px-2 py-1 text-white hover:bg-stone-700">Panel</Link>
                )}
                {user ? (
                  <>
                    {!isAdmin && <Link href="/account" className="hover:text-brand-700">Hola, {user.name}</Link>}
                    <form action={logout}>
                      <button className="text-stone-500 hover:text-stone-900">Salir</button>
                    </form>
                  </>
                ) : (
                  <Link href="/login" className="hover:text-brand-700">Entrar</Link>
                )}
                <CartButton />
              </nav>
            </div>
          </header>

          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>

          <footer className="border-t border-stone-200 bg-white">
            <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-2 px-4 py-6 text-sm text-stone-500">
              <span>Tiendaza · envío 49 kr, gratis desde 499 kr · devoluciones en 30 días</span>
              <span>hej@tiendaza.se</span>
            </div>
          </footer>

          {/* The same widget any website can paste: the bot "tienda" is made in Panel → Bots. */}
          {!isAdmin && <script src="/widget.js" data-bot="tienda" async />}
        </CartProvider>
      </body>
    </html>
  );
}
