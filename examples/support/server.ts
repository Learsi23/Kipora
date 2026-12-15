/**
 * Kipora as a minimal HTTP service, to use it from ANY language (C#, Python, PHP...).
 * Only for your local network: it has no authentication (use @kipora/server for that, see api.ts).
 *
 *   pnpm --filter support-example server
 *
 *   POST /runs                 { "agent": "support", "input": "Where is my order 1234?" }
 *   GET  /runs/:id
 *   GET  /runs/:id/events
 *   GET  /runs/:id/verify
 *   POST /runs/:id/resume      { "unsafe": "retry" | "skip" }   (optional)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Kipora } from "@kipora/core";
import { openaiCompatible, router } from "@kipora/models";
import { sqliteStore } from "@kipora/store-sqlite";
import { createSupportAgent } from "./agent.ts";

const PORT = Number(process.env.PORT ?? 4310);

const kipora = new Kipora({
  store: sqliteStore("kipora.db"),
  providers: [openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" })],
  agents: [createSupportAgent(router({ tiers: [`local/${process.env.KIPORA_MODEL ?? "qwen2.5:14b"}`], timeoutMs: 120_000 }))],
});

async function readJson(req: IncomingMessage): Promise<any> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 100_000) throw new Error("Request too large");
  }
  // If the client did not send UTF-8, accents arrive as "�" and the model gets corrupted text.
  if (body.includes("�")) throw new Error("The body is not UTF-8: send JSON encoded as UTF-8");
  return body ? JSON.parse(body) : {};
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data, null, 2));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean); // ["runs", ":id", "events"]

    if (req.method === "POST" && parts.length === 1 && parts[0] === "runs") {
      const { agent, input } = await readJson(req);
      if (typeof agent !== "string" || input === undefined) return send(res, 400, { error: "Missing 'agent' or 'input'" });
      return send(res, 200, await kipora.run(agent, input));
    }
    if (parts[0] === "runs" && parts[1]) {
      const id = parts[1];
      if (req.method === "GET" && parts.length === 2) {
        const run = await kipora.getRun(id);
        return run ? send(res, 200, run) : send(res, 404, { error: "Not found" });
      }
      if (req.method === "GET" && parts[2] === "events") return send(res, 200, await kipora.events(id));
      if (req.method === "GET" && parts[2] === "verify") return send(res, 200, await kipora.verify(id));
      if (req.method === "POST" && parts[2] === "resume") {
        const { unsafe } = await readJson(req);
        if (unsafe !== undefined && unsafe !== "retry" && unsafe !== "skip") return send(res, 400, { error: "unsafe must be 'retry' or 'skip'" });
        return send(res, 200, await kipora.resume(id, { unsafe }));
      }
    }
    send(res, 404, { error: "Route not found" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const clientError = err instanceof SyntaxError || /UTF-8|too large/.test(message);
    send(res, clientError ? 400 : 500, { error: message });
  }
});

// Listens on localhost only: not exposed to the network.
server.listen(PORT, "127.0.0.1", () => console.log(`Kipora listening on http://127.0.0.1:${PORT}`));
