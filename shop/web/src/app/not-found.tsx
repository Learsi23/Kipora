import Link from "next/link";

export default function NotFound() {
  return (
    <div className="py-16 text-center">
      <h1 className="text-2xl font-bold">Esta página no existe</h1>
      <Link href="/" className="btn-primary mt-6">Volver a la tienda</Link>
    </div>
  );
}
