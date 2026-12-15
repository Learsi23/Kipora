import { afterEach, describe, expect, it, vi } from "vitest";
import { openaiCompatible, recoverTextToolCalls } from "../src/index.ts";

const tools = [{ name: "look_up_order", description: "", parameters: { type: "object" } }];

/** Fakes the HTTP answer of an OpenAI-compatible server (Ollama). */
function fakeServer(message: Record<string, unknown>) {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ choices: [{ message, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("recoverTextToolCalls", () => {
  it("recovers a tool call written as text, surrounded by garbage (real case seen with qwen2.5 on Ollama)", () => {
    const text = 'SCII\n{"name": "look_up_order", "arguments": {"orderId": "1234"}}\nSCII';
    expect(recoverTextToolCalls(text, ["look_up_order"])).toEqual([
      { id: "recovered_0", name: "look_up_order", args: { orderId: "1234" } },
    ]);
  });

  it("ignores unknown tools, prose, broken JSON and braces inside strings", () => {
    expect(recoverTextToolCalls('{"name": "delete_everything", "arguments": {}}', ["look_up_order"])).toEqual([]);
    expect(recoverTextToolCalls("Your order {1234} has shipped", ["look_up_order"])).toEqual([]);
    expect(recoverTextToolCalls('{"name": "look_up_order", "arguments": {', ["look_up_order"])).toEqual([]);
    expect(recoverTextToolCalls('{"name": "look_up_order", "parameters": {"orderId": "a}b{"}}', ["look_up_order"]))
      .toEqual([{ id: "recovered_0", name: "look_up_order", args: { orderId: "a}b{" } }]);
  });
});

describe("openaiCompatible", () => {
  it("parses normal tool_calls and sends the request in OpenAI format", async () => {
    const fetchMock = fakeServer({
      content: "", tool_calls: [{ id: "c1", function: { name: "look_up_order", arguments: '{"orderId":"1"}' } }],
    });
    const p = openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1/" });
    const r = await p.generate({ model: "qwen2.5:14b", system: "be brief", messages: [{ role: "user", content: "hello" }], tools });
    expect(r.toolCalls).toEqual([{ id: "c1", name: "look_up_order", args: { orderId: "1" } }]);
    expect(r.stopReason).toBe("tool_calls");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://localhost:11434/v1/chat/completions");
    const body = JSON.parse(String(init.body));
    expect(body.messages[0]).toEqual({ role: "system", content: "be brief" });
    expect(body.tools[0].function.name).toBe("look_up_order");
  });

  it("local provider: a tool call leaked into the text becomes a real tool call", async () => {
    fakeServer({ content: 'SCII\n{"name": "look_up_order", "arguments": {"orderId": "1234"}}\nSCII' });
    const r = await openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" })
      .generate({ model: "m", messages: [{ role: "user", content: "x" }], tools });
    expect(r.text).toBe("");
    expect(r.toolCalls).toEqual([{ id: "recovered_0", name: "look_up_order", args: { orderId: "1234" } }]);
    expect(r.stopReason).toBe("tool_calls");
  });

  it("cloud provider: no recovery by default (the text is kept as is)", async () => {
    fakeServer({ content: '{"name": "look_up_order", "arguments": {"orderId": "1"}}' });
    const r = await openaiCompatible({ id: "openai", baseURL: "https://api.openai.com/v1", apiKey: "k" })
      .generate({ model: "m", messages: [{ role: "user", content: "x" }], tools });
    expect(r.toolCalls).toEqual([]);
  });
});

describe("Gemini thought signatures", () => {
  it("sends each tool call's extra_content back to the same provider and model, and to no other", async () => {
    const sig = { google: { thought_signature: "abc123" } };
    const fetchMock = fakeServer({ content: "", tool_calls: [{ id: "c1", function: { name: "look_up_order", arguments: "{}" }, extra_content: sig }] });
    const gemini = openaiCompatible({ id: "gemini", baseURL: "https://example.test/v1beta/openai" });
    const r = await gemini.generate({ model: "gemini-2.5-flash", messages: [{ role: "user", content: "hello" }], tools });
    const history = [
      { role: "user" as const, content: "hello" },
      { role: "assistant" as const, content: "", toolCalls: r.toolCalls, ...(r.raw ? { raw: r.raw } : {}) },
      { role: "tool" as const, toolCallId: "c1", name: "look_up_order", content: "{}" },
    ];
    await gemini.generate({ model: "gemini-2.5-flash", messages: history, tools });
    const sent = JSON.parse((fetchMock.mock.calls[1] as any)[1].body);
    expect(sent.messages[1].tool_calls[0].extra_content).toEqual(sig);

    const other = openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" });
    await other.generate({ model: "qwen2.5:14b", messages: history, tools });
    const toOther = JSON.parse((fetchMock.mock.calls[2] as any)[1].body);
    expect(toOther.messages[1].tool_calls[0].extra_content).toBeUndefined();
  });
});
