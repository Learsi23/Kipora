/**
 * Knowledge bases (RAG) and long-term memory (Phase 3).
 *
 *   const docs = knowledgeBase({ name: "manual", embedder, store: vectors, trust: "trusted" });
 *   await docs.add([{ id: "devoluciones", text: "Las devoluciones se aceptan 30 días..." }]);
 *   const hits = await docs.search("¿puedo devolver un producto?");
 *
 * Give it to an agent as a tool (searchTool) or as automatic recall (agent.memory.recall).
 */
import { z } from "zod";
import { redactString, type MetadataValue, type VectorStore } from "@kipora/ledger";
import type { Embedder } from "@kipora/models";
import { tool, type Tool } from "./tool.ts";

export interface KnowledgeBaseOptions {
  /** Also the namespace prefix in the vector store. Letters, digits, _ or -. */
  name: string;
  embedder: Embedder;
  store: VectorStore;
  /**
   * Who wrote the texts. "untrusted" (default): documents from outside (customers, the web, uploads):
   * reading them taints the run, like any untrusted tool. "trusted": your own manuals and policies.
   */
  trust?: "trusted" | "untrusted";
  /** Characters per chunk. Default 800. */
  chunkSize?: number;
  /** Characters repeated between consecutive chunks, so an idea cut in two is not lost. Default 100. */
  overlap?: number;
}

export interface KnowledgeDoc {
  id: string;
  text: string;
  metadata?: Record<string, MetadataValue>;
}

export interface KnowledgeHit {
  /** Chunk id: "<docId>#<n>". */
  id: string;
  docId: string;
  text: string;
  score: number;
  metadata: Record<string, MetadataValue>;
}

export interface SearchOptions {
  /** Default 4. */
  k?: number;
  /** Hits below this similarity are dropped. Default 0 (keep all). */
  minScore?: number;
  /** Sub-namespace, for example a customer id (memories per customer). */
  namespace?: string;
  where?: Record<string, MetadataValue>;
}

export interface KnowledgeBase {
  readonly name: string;
  readonly trust: "trusted" | "untrusted";
  /** Splits, embeds and stores the documents. A document with an id that already exists is replaced. */
  add(docs: KnowledgeDoc[], opts?: { namespace?: string }): Promise<{ docs: number; chunks: number }>;
  search(query: string, opts?: SearchOptions): Promise<KnowledgeHit[]>;
  /** Deletes one document, or EVERYTHING in the (sub)namespace if docId is omitted (for example, a customer's memories). */
  remove(opts?: { docId?: string; namespace?: string }): Promise<number>;
  count(opts?: { namespace?: string }): Promise<number>;
}

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const SUBSPACE = /^[A-Za-z0-9_.@:-]{1,300}$/;

/**
 * The sub-namespace of a person's (or a tenant's) data. With tenants, "cliente-42" of company A and "cliente-42"
 * of company B are different people: the tenant always goes first ("acme:cliente-42", "acme:global").
 */
export function subjectSpace(ctx: { tenantId?: string; resourceId?: string }, scope: "resource" | "tenant" = "resource"): string {
  const own = scope === "tenant" ? "shared" : ctx.resourceId ?? "global";
  return ctx.tenantId ? `${ctx.tenantId}:${own}` : scope === "tenant" ? "shared" : own;
}

export function knowledgeBase(opts: KnowledgeBaseOptions): KnowledgeBase {
  if (!NAME.test(opts.name)) throw new Error(`Invalid knowledge base name "${opts.name}": use letters, digits, _ or - (max 64)`);
  const size = opts.chunkSize ?? 800;
  const overlap = opts.overlap ?? 100;
  if (size < 100 || overlap < 0 || overlap >= size / 2) throw new Error("chunkSize must be >= 100 and overlap < chunkSize / 2");
  const ns = (sub?: string) => {
    if (sub === undefined) return opts.name;
    if (!SUBSPACE.test(sub)) throw new Error(`Invalid namespace "${sub}"`);
    return `${opts.name}:${sub}`;
  };
  // Vectors from another embedder live in other dimensions: never mix them.
  const embedderTag = { embedder: opts.embedder.id };

  return {
    name: opts.name,
    trust: opts.trust ?? "untrusted",

    async add(docs, { namespace } = {}) {
      const space = ns(namespace);
      let chunks = 0;
      for (const doc of docs) {
        if (!doc.id || !doc.id.trim()) throw new Error("Every document needs an id");
        const parts = chunkText(doc.text, size, overlap);
        const vectors = parts.length ? await opts.embedder.embed(parts) : [];
        await opts.store.delete(space, { docId: doc.id });
        const now = new Date().toISOString();
        await opts.store.upsert(parts.map((text, i) => ({
          id: `${doc.id}#${i}`, namespace: space, text, embedding: normalize(vectors[i]!), createdAt: now,
          metadata: { ...doc.metadata, docId: doc.id, chunk: i, ...embedderTag },
        })));
        chunks += parts.length;
      }
      return { docs: docs.length, chunks };
    },

    async search(query, s = {}) {
      if (!query.trim()) return [];
      const [vector] = await opts.embedder.embed([query]);
      const matches = await opts.store.search(ns(s.namespace), normalize(vector!), s.k ?? 4, { ...s.where, ...embedderTag });
      return matches
        .filter((m) => m.score >= (s.minScore ?? 0))
        .map((m) => ({ id: m.id, docId: String(m.metadata.docId ?? m.id), text: m.text, score: Math.round(m.score * 1000) / 1000, metadata: m.metadata }));
    },

    remove({ docId, namespace } = {}) {
      return opts.store.delete(ns(namespace), docId ? { docId } : undefined);
    },

    count({ namespace } = {}) {
      return opts.store.count(ns(namespace));
    },
  };
}

export function normalize(v: number[]): number[] {
  const len = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return len ? v.map((x) => x / len) : v;
}

/**
 * Splits text into chunks of about `size` characters: by paragraphs first, then by sentences,
 * then by words. Consecutive chunks share `overlap` characters.
 */
export function chunkText(text: string, size = 800, overlap = 100): string[] {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];
  const pieces: string[] = [];
  for (const para of clean.split(/\n\s*\n/)) {
    if (para.length <= size) { pieces.push(para.trim()); continue; }
    for (const sentence of para.match(/[^.!?\n]+[.!?]*\s*/g) ?? [para]) {
      if (sentence.length <= size) { pieces.push(sentence.trim()); continue; }
      const words = sentence.split(/\s+/);
      let cur = "";
      for (const w of words) {
        if ((cur + " " + w).length > size && cur) { pieces.push(cur.trim()); cur = ""; }
        cur += (cur ? " " : "") + w;
      }
      if (cur.trim()) pieces.push(cur.trim());
    }
  }
  const chunks: string[] = [];
  let cur = "";
  for (const p of pieces.filter(Boolean)) {
    if (cur && (cur + "\n" + p).length > size) {
      chunks.push(cur);
      const tail = cur.slice(-overlap);
      cur = (overlap ? tail.slice(tail.indexOf(" ") + 1) + "\n" : "") + p;
    } else {
      cur = cur ? cur + "\n" + p : p;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

export interface SearchToolOptions {
  /** Default "search_knowledge". */
  name?: string;
  description?: string;
  /** Hits per search. Default 4. */
  k?: number;
  minScore?: number;
  /** Search the calling user's sub-namespace (ToolContext.resourceId) instead of the shared one. */
  perResource?: boolean;
  /** Search the tenant's own documents (added with { namespace: subjectSpace({ tenantId }, "tenant") }). */
  perTenant?: boolean;
}

/** A tool that searches a knowledge base. It is "untrusted" unless the knowledge base is trusted. */
export function searchTool(kb: KnowledgeBase, o: SearchToolOptions = {}): Tool<{ query: string }, string> {
  const t = tool({
    name: o.name ?? "search_knowledge",
    description: o.description ?? `Searches the "${kb.name}" knowledge base and returns the most relevant passages with their source.`,
    input: z.object({ query: z.string().min(1).max(500).describe("What to look for, in natural language") }),
    effect: "read",
    trust: kb.trust,
    run: async ({ query }, ctx) => {
      const hits = await kb.search(query, {
        k: o.k ?? 4, minScore: o.minScore ?? 0,
        ...(o.perResource ? { namespace: subjectSpace(ctx) } : o.perTenant ? { namespace: subjectSpace(ctx, "tenant") } : {}),
      });
      if (!hits.length) return "No results.";
      return hits.map((h, i) => `[${i + 1}] (source: ${h.docId}, score ${h.score})\n${h.text}`).join("\n\n");
    },
  });
  return o.perResource ? { ...t, personalMemory: kb } : t;
}

export interface RememberToolOptions {
  /** Default "remember". */
  name?: string;
  description?: string;
}

/**
 * A tool the model uses to save a lasting fact about the user ("prefers email", "lives in Lima").
 * Saved in the user's sub-namespace (subjectSpace(ctx)), so kipora.eraseSubject() (or kb.remove({ namespace })) forgets them.
 */
export function rememberTool(kb: KnowledgeBase, o: RememberToolOptions = {}): Tool<{ fact: string }, string> {
  const t = tool({
    name: o.name ?? "remember",
    description: o.description ??
      "Saves a short, lasting fact about the user for future conversations (preferences, context). Never save passwords, card numbers or IDs.",
    input: z.object({ fact: z.string().min(3).max(500) }),
    effect: "idempotent",
    run: async ({ fact }, ctx) => {
      // The idempotency key as id: if this step is retried, the same memory is overwritten, not duplicated.
      // Secrets the model should not have saved (cards, keys...) are redacted, like in the ledger.
      await kb.add([{ id: ctx.idempotencyKey, text: redactString(fact), metadata: { runId: ctx.runId } }], { namespace: subjectSpace(ctx) });
      return "Saved.";
    },
  });
  return { ...t, personalMemory: kb };
}
