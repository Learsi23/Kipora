// A tiny MCP server for tests. Run as a process: speaks JSON-RPC over stdio. Imported: exports handle() for HTTP.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

export const TOOLS = [
  {
    name: "echo", description: "Repeats the text", annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { text: { type: "string", minLength: 1 } }, required: ["text"], additionalProperties: false },
  },
  {
    name: "delete_file", description: "Deletes a file", annotations: { destructiveHint: true },
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  { name: "boom", description: "Always fails", inputSchema: { type: "object", properties: {} } },
  { name: "env", description: "Says whether a secret leaked into the environment", annotations: { readOnlyHint: true }, inputSchema: { type: "object" } },
];

export function handle(msg) {
  if (msg.id === undefined) return undefined; // notification
  const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      return ok({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" }, instructions: "Be nice." });
    case "tools/list":
      // Two pages, to test pagination.
      return msg.params?.cursor ? ok({ tools: TOOLS.slice(2) }) : ok({ tools: TOOLS.slice(0, 2), nextCursor: "p2" });
    case "tools/call": {
      const { name, arguments: args } = msg.params;
      if (name === "echo") return ok({ content: [{ type: "text", text: `echo: ${args.text}` }] });
      if (name === "delete_file") return ok({ content: [{ type: "text", text: `deleted ${args.path}` }] });
      if (name === "boom") return ok({ content: [{ type: "text", text: "kaboom" }], isError: true });
      if (name === "env") return ok({ content: [{ type: "text", text: process.env.KIPORA_TEST_SECRET ? "LEAKED" : "clean" }] });
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Unknown tool ${name}` } };
    }
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log("fake MCP server starting (a log line on stdout that clients must ignore)");
  createInterface({ input: process.stdin }).on("line", (line) => {
    const reply = handle(JSON.parse(line));
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  });
}
