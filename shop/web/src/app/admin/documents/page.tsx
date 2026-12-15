import type { Metadata } from "next";
import { api } from "@/lib/api";
import { when } from "@/lib/format";
import { deleteDocument } from "@/app/actions/assistants";
import { Notice } from "@/components/ui";
import { SearchForm, UploadForm } from "./documents-forms";

export const metadata: Metadata = { title: "Documents" };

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
        <h1 className="text-2xl font-bold">Documents</h1>
        <p className="text-stone-500">
          The PDFs the bots answer from (shipping, returns, care…). They are read once and cut into chunks; the bot
          only gets the ones related to the question.
        </p>
      </div>

      {!docs.ok && <Notice kind="error">{docs.message}</Notice>}
      {docs.ok && docs.data.length === 0 && <Notice>There are no documents yet.</Notice>}
      {docs.ok && docs.data.length > 0 && (
        <div className="card divide-y divide-stone-100">
          {docs.data.map((d) => (
            <div key={d.id} className="flex items-center justify-between gap-3 p-4 text-sm">
              <div>
                <p className="font-medium">{d.title}</p>
                <p className="text-xs text-stone-500">
                  {d.fileName} · {d.pages} pages · {d.chunks} chunks · {Math.round(d.sizeBytes / 1024)} KB · {when(d.createdAt)}
                </p>
              </div>
              <form action={deleteDocument}>
                <input type="hidden" name="id" value={d.id} />
                <button type="submit" className="text-sm text-red-700 hover:underline">Delete</button>
              </form>
            </div>
          ))}
        </div>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Upload a PDF</h2>
        <UploadForm />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Try a question</h2>
        <p className="text-sm text-stone-500">The chunks the bot would get for that question.</p>
        <SearchForm />
      </section>
    </div>
  );
}
