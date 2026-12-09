import type { Metadata } from "next";
import { api } from "@/lib/api";
import { when } from "@/lib/format";
import { deleteDocument } from "@/app/actions/assistants";
import { Notice } from "@/components/ui";
import { SearchForm, UploadForm } from "./documents-forms";

export const metadata: Metadata = { title: "Documentos" };

interface Doc {
  id: string;
  title: string;
  fileName: string;
  pages: number;
  chunks: number;
  sizeBytes: number;
  createdAt: string;
}

export default async function DocumentsPage() {
  const docs = await api<Doc[]>("/api/admin/assistants/knowledge");
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Documentos</h1>
        <p className="text-stone-500">
          Los PDF con los que responden los bots (envíos, devoluciones, cuidados…). Se leen una vez y se cortan en fragmentos; el bot
          recibe solo los que tienen que ver con la pregunta.
        </p>
      </div>

      {!docs.ok && <Notice kind="error">{docs.message}</Notice>}
      {docs.ok && docs.data.length === 0 && <Notice>Todavía no hay documentos.</Notice>}
      {docs.ok && docs.data.length > 0 && (
        <div className="card divide-y divide-stone-100">
          {docs.data.map((d) => (
            <div key={d.id} className="flex items-center justify-between gap-3 p-4 text-sm">
              <div>
                <p className="font-medium">{d.title}</p>
                <p className="text-xs text-stone-500">
                  {d.fileName} · {d.pages} páginas · {d.chunks} fragmentos · {Math.round(d.sizeBytes / 1024)} KB · {when(d.createdAt)}
                </p>
              </div>
              <form action={deleteDocument}>
                <input type="hidden" name="id" value={d.id} />
                <button type="submit" className="text-sm text-red-700 hover:underline">Borrar</button>
              </form>
            </div>
          ))}
        </div>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Subir un PDF</h2>
        <UploadForm />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Probar una pregunta</h2>
        <p className="text-sm text-stone-500">Los fragmentos que recibiría el bot para esa pregunta.</p>
        <SearchForm />
      </section>
    </div>
  );
}
