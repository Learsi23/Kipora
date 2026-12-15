import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { CartProvider } from "@/components/cart";
import { CartButton } from "@/components/cart-button";
import { logout } from "@/app/actions/auth";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = {
  title: { default: "Homely", template: "%s · Homely" },
  description: "Nice things for the home, delivered in 2-4 days.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const user = await getSessionUser();
  const isAdmin = user?.roles.includes("Admin") ?? false;

  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">
        <CartProvider>
          <header className="sticky top-0 z-20 border-b border-stone-200 bg-white/95 backdrop-blur">
            <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
              <Link href="/" className="text-xl font-bold tracking-tight text-brand-700">
                Homely
              </Link>
              <form action="/products" className="hidden flex-1 sm:block">
                <input name="search" placeholder="Search mugs, lamps, candles…" className="input" aria-label="Search" />
              </form>
              <nav className="ml-auto flex items-center gap-3 text-sm">
                <Link href="/orders" className="hover:text-brand-700">My order</Link>
                {isAdmin && (
                  <Link href="/admin" className="rounded-md bg-stone-900 px-2 py-1 text-white hover:bg-stone-700">Panel</Link>
                )}
                {user ? (
                  <>
                    {!isAdmin && <Link href="/account" className="hover:text-brand-700">Hi, {user.name}</Link>}
                    <form action={logout}>
                      <button className="text-stone-500 hover:text-stone-900">Sign out</button>
                    </form>
                  </>
                ) : (
                  <Link href="/login" className="hover:text-brand-700">Sign in</Link>
                )}
                <CartButton />
              </nav>
            </div>
          </header>

          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>

          <footer className="border-t border-stone-200 bg-white">
            <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-2 px-4 py-6 text-sm text-stone-500">
              <span>Homely · shipping 49 kr, free from 499 kr · 30-day returns</span>
              <span>hello@homely.se</span>
            </div>
          </footer>

          {/* The same widget any website can paste: the bot "shop" is made in Panel → Bots. */}
          {!isAdmin && <script src="/widget.js" data-bot="shop" async />}
        </CartProvider>
      </body>
    </html>
  );
}
