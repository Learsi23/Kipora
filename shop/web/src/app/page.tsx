import Link from "next/link";
import { api } from "@/lib/api";
import { Notice, ProductCard } from "@/components/ui";
import type { Category, Paged, ProductListItem } from "@/lib/types";

export default async function Home() {
  const [categories, newest] = await Promise.all([
    api<Category[]>("/api/catalog/categories", { auth: false }),
    api<Paged<ProductListItem>>("/api/catalog/products?sort=-newest&inStock=true&pageSize=8", { auth: false }),
  ]);

  return (
    <div className="space-y-12">
      <section className="rounded-2xl bg-brand-900 px-8 py-12 text-white">
        <h1 className="text-4xl font-bold tracking-tight">Nice things for the home</h1>
        <p className="mt-3 max-w-xl text-brand-100">
          Mugs, lamps, textiles and much more. Delivered in 2-4 days with PostNord, free from 499 kr.
        </p>
        <Link href="/products" className="btn mt-6 bg-white text-brand-900 hover:bg-brand-50">See the whole catalogue</Link>
      </section>

      {!categories.ok && <Notice kind="error">{categories.message}</Notice>}

      {categories.ok && (
        <section>
          <h2 className="mb-4 text-xl font-semibold">Categories</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {categories.data.map((c) => (
              <Link key={c.slug} href={`/products?category=${c.slug}`} className="card p-4 transition hover:border-brand-600">
                <p className="font-medium">{c.name}</p>
                <p className="text-sm text-stone-500">{c.products} products</p>
              </Link>
            ))}
          </div>
        </section>
      )}

      {newest.ok && newest.data.items.length > 0 && (
        <section>
          <h2 className="mb-4 text-xl font-semibold">New arrivals</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {newest.data.items.map((p) => <ProductCard key={p.id} product={p} />)}
          </div>
        </section>
      )}
    </div>
  );
}
