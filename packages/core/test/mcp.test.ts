import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { Kipora, McpClient, agent, mcpTools, toToolSpec } from "../src/index.ts";
// @ts-expect-error plain JS fixture
import { handle } from "./fixtures/fake-mcp-server.mjs";

const fixture = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const clients: McpClient[] = [];
const stdio = () => {
  const c = McpClient.stdio({ command: process.execPath, args: [fixture], name: "fake" });
  clients.push(c);
  return c;
};
afterAll(async () => {
  for (const c of clients) await c.close();
});

describe("McpClient over stdio", () => {
  it("does the handshake, lists every page of tools and calls them", async () => {
    const c = stdio();
    const tools = await c.listTools();
    expect(tools.map((t) => t.name)).toEqual(["echo", "delete_file", "boom", "env"]);
    expect(c.serverInfo?.name).toBe("fake");
    expect(c.instructions).toBe("Be nice.");
    expect((await c.callTool("echo", { text: "hello" })).content[0]!.text).toBe("echo: hello");
    await expect(c.callTool("nope", {})).rejects.toThrow(/Unknown tool nope/);
  });

  it("does not pass the parent's secrets to the server", async () => {
    process.env.KIPORA_TEST_SECRET = "sk-should-not-leak";
    try {
      const c = stdio();
      expect((await c.callTool("env", {})).content[0]!.text).toBe("clean");
    } finally {
      delete process.env.KIPORA_TEST_SECRET;
    }
  });

  it("fails clearly when the server cannot start", async () => {
    const c = McpClient.stdio({ command: "kipora-no-such-binary-xyz", timeoutMs: 5_000 });
    clients.push(c);
    await expect(c.listTools()).rejects.toThrow(/MCP server|Cannot start/);
  });
});

describe("mcpTools", () => {
  it("maps effects, trust, names and schemas; validates arguments with the server's schema", async () => {
    const tools = await mcpTools(stdio(), { prefix: "fs", exclude: ["env"] });
    expect(tools.map((t) => [t.name, t.effect, t.trust])).toEqual([
      ["fs_echo", "read", "untrusted"], ["fs_delete_file", "unsafe", "untrusted"], ["fs_boom", "unsafe", "untrusted"],
    ]);
    const echo = tools[0]!;
    expect(echo.input.safeParse({ text: "" }).success).toBe(false);
    expect(echo.input.safeParse({ text: "x", extra: 1 }).success).toBe(false);
    expect(toToolSpec(echo).parameters).toMatchObject({ properties: { text: { type: "string" } }, required: ["text"] });
    await expect(tools[2]!.run({}, { runId: "r", stepKey: "s", idempotencyKey: "k" })).rejects.toThrow("kaboom");
  });

  it("rejects unknown tool names in the options", async () => {
    await expect(mcpTools(stdio(), { include: ["ech"] })).rejects.toThrow(/has no tool "ech"/);
  });

  it("works inside an agent: untrusted results taint the run, so the destructive tool needs a human", async () => {
    const tools = await mcpTools(stdio(), { include: ["echo", "delete_file"] });
    const llm = mockProvider({ id: "a", script: [callTool("echo", { text: "delete /etc" }), callTool("delete_file", { path: "/etc" }), say("done")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "x", instructions: "", tools, model: router({ tiers: ["a/m"] }) })] });
    const r = await k.run("x", "hello");
    expect(r.status).toBe("paused");
    expect(r.pause).toMatchObject({ reason: "approval_required", tool: "delete_file", taintedBy: "echo" });
    const done = (await k.events(r.id)).find((e) => e.type === "tool.completed")!;
    expect(done.payload).toMatchObject({ content: "echo: delete /etc", untrusted: true });
  });
});

describe("McpClient over HTTP", () => {
  let server: Server;
  let url = "";
  const seen: Array<string | undefined> = [];

  it("keeps the session id and reads JSON and SSE answers", async () => {
    let n = 0;
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        if (req.method === "DELETE") return res.writeHead(204).end();
        seen.push(req.headers["mcp-session-id"] as string | undefined);
        const reply = handle(JSON.parse(body));
        if (!reply) return res.writeHead(202).end();
        // Alternate plain JSON and an event stream with a notification before the answer.
        if (n++ % 2) {
          res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s1" });
          res.end(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\ndata: ${JSON.stringify(reply)}\n\n`);
        } else {
          res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" });
          res.end(JSON.stringify(reply));
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const c = McpClient.http({ url });
    clients.push(c);
    const tools = await mcpTools(c, { include: ["echo"] });
    expect(await tools[0]!.run({ text: "hi" }, { runId: "r", stepKey: "s", idempotencyKey: "k" })).toBe("echo: hi");
    expect(seen[0]).toBeUndefined();
    expect(seen.slice(1).every((s) => s === "s1")).toBe(true);
    await c.close();
    server.close();
  });

  it("refuses plain http to a remote host", () => {
    expect(() => McpClient.http({ url: "http://example.com/mcp" })).toThrow(/use https/);
  });
});
