import type { Metadata } from "next";
import Link from "next/link";
import { api } from "@/lib/api";
import { Notice, Pagination, ProductCard } from "@/components/ui";
import type { Category, Paged, ProductListItem } from "@/lib/types";

export const metadata: Metadata = { title: "Catálogo" };

const SORTS = [
  { value: "", label: "Nombre (A-Z)" },
  { value: "price", label: "Precio: de menor a mayor" },
  { value: "-price", label: "Precio: de mayor a menor" },
  { value: "-newest", label: "Lo más nuevo" },
];

export default async function ProductsPage({ searchParams }: PageProps<"/products">) {
  const sp = await searchParams;
  const one = (key: string) => (typeof sp[key] === "string" ? (sp[key] as string) : "");
  const filters = {
    search: one("search").slice(0, 100),
    category: one("category"),
    sort: SORTS.some((s) => s.value === one("sort")) ? one("sort") : "",
    inStock: one("inStock") === "true",
    page: Math.max(1, Number(one("page")) || 1),
  };

  const query = new URLSearchParams({ page: String(filters.page), pageSize: "24" });
  if (filters.search) query.set("search", filters.search);
  if (filters.category) query.set("category", filters.category);
  if (filters.sort) query.set("sort", filters.sort);
  if (filters.inStock) query.set("inStock", "true");

  const [products, categories] = await Promise.all([
    api<Paged<ProductListItem>>(`/api/catalog/products?${query}`, { auth: false }),
    api<Category[]>("/api/catalog/categories", { auth: false }),
  ]);

  const href = (page: number) => {
    const q = new URLSearchParams();
    if (filters.search) q.set("search", filters.search);
    if (filters.category) q.set("category", filters.category);
    if (filters.sort) q.set("sort", filters.sort);
    if (filters.inStock) q.set("inStock", "true");
    q.set("page", String(page));
    return `/products?${q}`;
  };

  const categoryName = categories.ok ? categories.data.find((c) => c.slug === filters.category)?.name : undefined;

  return (
    <div className="grid gap-8 lg:grid-cols-[14rem_1fr]">
      <aside className="space-y-1">
        <h2 className="mb-2 font-semibold">Categorías</h2>
        <Link href="/products" className={`block rounded-md px-2 py-1 text-sm ${!filters.category ? "bg-brand-50 font-medium text-brand-700" : "hover:bg-stone-100"}`}>
          Todas
        </Link>
        {categories.ok &&
          categories.data.map((c) => (
            <Link
              key={c.slug}
              href={`/products?category=${c.slug}`}
              className={`flex justify-between rounded-md px-2 py-1 text-sm ${filters.category === c.slug ? "bg-brand-50 font-medium text-brand-700" : "hover:bg-stone-100"}`}
            >
              <span>{c.name}</span>
              <span className="text-stone-400">{c.products}</span>
            </Link>
          ))}
      </aside>

      <section>
        <h1 className="text-2xl font-bold">
          {filters.search ? `Resultados para "${filters.search}"` : (categoryName ?? "Todo el catálogo")}
        </h1>

        <form className="mt-4 flex flex-wrap items-end gap-3" action="/products">
          {filters.category && <input type="hidden" name="category" value={filters.category} />}
          <div className="min-w-48 flex-1">
            <label className="label" htmlFor="search">Buscar</label>
            <input id="search" name="search" defaultValue={filters.search} className="input" placeholder="mug, lamp, candle…" />
          </div>
          <div>
            <label className="label" htmlFor="sort">Ordenar</label>
            <select id="sort" name="sort" defaultValue={filters.sort} className="input">
              {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input type="checkbox" name="inStock" value="true" defaultChecked={filters.inStock} /> Solo con stock
          </label>
          <button className="btn-primary">Aplicar</button>
        </form>

        <div className="mt-6">
          {!products.ok && <Notice kind="error">{products.message}</Notice>}
          {products.ok && (
            <>
              <p className="mb-4 text-sm text-stone-500">{products.data.totalCount} productos</p>
              {products.data.items.length === 0 ? (
                <Notice>No hay productos con esos filtros. Los nombres están en inglés: prueba &quot;mug&quot; o &quot;lamp&quot;.</Notice>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-4">
                  {products.data.items.map((p) => <ProductCard key={p.id} product={p} />)}
                </div>
              )}
              <Pagination page={products.data.page} totalPages={products.data.totalPages} href={href} />
            </>
          )}
        </div>
      </section>
    </div>
  );
}
