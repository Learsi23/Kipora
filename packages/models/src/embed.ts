/**
 * Embedders: turn text into vectors, so texts with similar meaning end up close together.
 * Used by knowledge bases and memory (Phase 3).
 */
import { createHash } from "node:crypto";
import { postJson } from "./http.ts";

export interface Embedder {
  /** Short id, recorded with each vector ("ollama/all-minilm"). Vectors from different embedders are not comparable. */
  id: string;
  embed(texts: string[]): Promise<number[][]>;
}

export interface OpenAIEmbedderOptions {
  /** Ollama: http://localhost:11434/v1 · OpenAI: https://api.openai.com/v1 */
  baseURL: string;
  /** For example "all-minilm", "nomic-embed-text", "bge-m3" (multilingual) or "text-embedding-3-small". */
  model: string;
  apiKey?: string;
  /** Provider name used in the id. Default "openai-compatible". */
  id?: string;
  /** Texts per request. Default 64. */
  batchSize?: number;
  timeoutMs?: number;
}

/** Embedder for any OpenAI-compatible /embeddings endpoint (Ollama, OpenAI, LM Studio, vLLM...). */
export function openaiEmbedder(opts: OpenAIEmbedderOptions): Embedder {
  const base = opts.baseURL.replace(/\/+$/, "");
  const provider = opts.id ?? "openai-compatible";
  const headers: Record<string, string> = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};
  return {
    id: `${provider}/${opts.model}`,
    async embed(texts) {
      const out: number[][] = [];
      const size = opts.batchSize ?? 64;
      for (let i = 0; i < texts.length; i += size) {
        const batch = texts.slice(i, i + size);
        const data = await postJson(provider, `${base}/embeddings`, { model: opts.model, input: batch }, headers,
          AbortSignal.timeout(opts.timeoutMs ?? 60_000));
        const rows = [...(data?.data ?? [])].sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0));
        if (rows.length !== batch.length) throw new Error(`${provider} returned ${rows.length} embeddings for ${batch.length} texts`);
        out.push(...rows.map((r: any) => r.embedding as number[]));
      }
      return out;
    },
  };
}

/**
 * Offline embedder for tests and demos: a bag of words hashed into `dimensions` buckets.
 * Texts that share words are close; it knows nothing about synonyms. Never use it in production.
 */
export function mockEmbedder(dimensions = 256): Embedder & { calls: number } {
  const e = {
    id: `mock/bow-${dimensions}`,
    calls: 0,
    async embed(texts: string[]) {
      e.calls++;
      return texts.map((t) => {
        const v = new Array<number>(dimensions).fill(0);
        for (const w of t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").match(/[a-z0-9]{3,}/g) ?? []) {
          v[createHash("md5").update(w).digest().readUInt32LE(0) % dimensions]! += 1;
        }
        return v;
      });
    },
  };
  return e;
}
