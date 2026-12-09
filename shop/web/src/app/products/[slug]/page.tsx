import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { api } from "@/lib/api";
import { money } from "@/lib/format";
import { AddToCart } from "@/components/add-to-cart";
import { Notice, ProductImage } from "@/components/ui";
import type { ProductDetail } from "@/lib/types";

async function getProduct(slug: string) {
  return api<ProductDetail>(`/api/catalog/products/${encodeURIComponent(slug)}`, { auth: false });
}

export async function generateMetadata({ params }: PageProps<"/products/[slug]">): Promise<Metadata> {
  const product = await getProduct((await params).slug);
  return product.ok ? { title: product.data.name, description: product.data.description.slice(0, 160) } : {};
}

export default async function ProductPage({ params }: PageProps<"/products/[slug]">) {
  const result = await getProduct((await params).slug);
  if (!result.ok && result.status === 404) notFound();
  if (!result.ok) return <Notice kind="error">{result.message}</Notice>;
  const p = result.data;

  return (
    <div>
      <nav className="mb-6 text-sm text-stone-500">
        <Link href="/products" className="hover:underline">Catálogo</Link> ›{" "}
        <Link href={`/products?category=${p.categorySlug}`} className="hover:underline">{p.category}</Link>
      </nav>
      <div className="grid gap-10 md:grid-cols-2">
        <ProductImage name={p.name} category={p.category} className="aspect-square w-full text-7xl" />
        <div>
          <p className="text-sm uppercase tracking-wide text-stone-500">{p.brand}</p>
          <h1 className="mt-1 text-3xl font-bold">{p.name}</h1>
          <p className="mt-4 text-2xl font-semibold">{money(p.price)}</p>
          <p className="mt-1 text-sm text-stone-500">IVA incluido · Ref. {p.sku}</p>
          <p className={`mt-4 text-sm font-medium ${p.stock > 0 ? "text-emerald-700" : "text-stone-500"}`}>
            {p.stock > 10 ? "En stock" : p.stock > 0 ? `Solo quedan ${p.stock}` : "Agotado"}
          </p>
          <div className="mt-6">
            <AddToCart product={{ id: p.id, slug: p.slug, name: p.name, price: p.price }} stock={p.stock} />
          </div>
          <p className="mt-8 whitespace-pre-line leading-relaxed text-stone-700">{p.description}</p>
          <ul className="mt-6 space-y-1 text-sm text-stone-600">
            <li>• Envío 49 kr, gratis desde 499 kr</li>
            <li>• Entrega en 2-4 días laborables</li>
            <li>• Devolución en 30 días</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
