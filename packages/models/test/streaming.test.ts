import { afterEach, describe, expect, it, vi } from "vitest";
import { anthropic, openaiCompatible, readSse } from "../src/index.ts";

const tools = [{ name: "consultar_pedido", description: "", parameters: { type: "object" } }];

/** A fake streaming server: sends the SSE messages split in awkward places, like a real network does. */
function fakeStream(messages: Array<{ event?: string; data: unknown }>) {
  const text = messages.map((m) => `${m.event ? `event: ${m.event}\r\n` : ""}data: ${typeof m.data === "string" ? m.data : JSON.stringify(m.data)}\r\n\r\n`).join("");
  const bytes = new TextEncoder().encode(": keep-alive\n\n" + text);
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

const chunk = (delta: Record<string, unknown>, finish?: string) => ({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] });

describe("streaming", () => {
  it("readSse joins pieces, multi-line data and CRLF", async () => {
    const enc = new TextEncoder();
    async function* body() {
      yield enc.encode("event: a\r\ndata: 1\r");
      yield enc.encode("\ndata: 2\r\n\r\ndata: tail");
    }
    const out = [];
    for await (const m of readSse(body())) out.push(m);
    expect(out).toEqual([{ event: "a", data: "1\n2" }, { event: undefined, data: "tail" }]);
  });

  it("OpenAI-compatible: text arrives piece by piece and the final response is the same as without streaming", async () => {
    const fetchMock = fakeStream([
      { data: chunk({ role: "assistant", content: "" }) },
      { data: chunk({ content: "Tu pedido " }) },
      { data: chunk({ content: "está enviado." }, "stop") },
      { data: { choices: [], usage: { prompt_tokens: 12, completion_tokens: 4 } } },
      { data: "[DONE]" },
    ]);
    const pieces: string[] = [];
    const r = await openaiCompatible({ id: "openai", baseURL: "https://api.example.com/v1", apiKey: "k" })
      .generate({ model: "m", messages: [{ role: "user", content: "hola" }], onText: (d) => pieces.push(d) });
    expect(pieces).toEqual(["Tu pedido ", "está enviado."]);
    expect(r).toMatchObject({ text: "Tu pedido está enviado.", toolCalls: [], usage: { inputTokens: 12, outputTokens: 4 }, stopReason: "end" });
    const body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it("OpenAI-compatible: tool calls arrive in pieces and are put back together", async () => {
    fakeStream([
      { data: chunk({ tool_calls: [{ index: 0, id: "c1", function: { name: "consultar_", arguments: '{"pedi' } }] }) },
      { data: chunk({ tool_calls: [{ index: 0, function: { name: "pedido", arguments: 'doId":"1234"}' } }] }, "tool_calls") },
      { data: "[DONE]" },
    ]);
    const r = await openaiCompatible({ id: "openai", baseURL: "https://api.example.com/v1" })
      .generate({ model: "m", messages: [{ role: "user", content: "x" }], tools, onText: () => {} });
    expect(r.toolCalls).toEqual([{ id: "c1", name: "consultar_pedido", args: { pedidoId: "1234" } }]);
    expect(r.stopReason).toBe("tool_calls");
  });

  it("a local model that writes its tool call as text does not show that JSON to the user", async () => {
    fakeStream([
      { data: chunk({ content: '{"name": "consultar_pedido", ' }) },
      { data: chunk({ content: '"arguments": {"pedidoId": "9"}}' }, "stop") },
      { data: "[DONE]" },
    ]);
    const pieces: string[] = [];
    const r = await openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" })
      .generate({ model: "qwen", messages: [{ role: "user", content: "x" }], tools, onText: (d) => pieces.push(d) });
    expect(pieces).toEqual([]);
    expect(r.toolCalls[0]).toMatchObject({ name: "consultar_pedido", args: { pedidoId: "9" } });
  });

  it("Anthropic: text, thinking with its signature and tool_use are rebuilt exactly", async () => {
    fakeStream([
      { event: "message_start", data: { type: "message_start", message: { usage: { input_tokens: 30, output_tokens: 1 } } } },
      { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Miro el pedido" } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig==" } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
      { event: "content_block_start", data: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Lo miro." } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
      { event: "content_block_start", data: { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "tu1", name: "consultar_pedido", input: {} } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"pedidoId":' } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"77"}' } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 2 } },
      { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 25 } } },
      { event: "message_stop", data: { type: "message_stop" } },
    ]);
    const pieces: string[] = [];
    const r = await anthropic({ apiKey: "k" }).generate({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "x" }], tools, onText: (d) => pieces.push(d) });
    expect(pieces).toEqual(["Lo miro."]);
    expect(r).toMatchObject({ text: "Lo miro.", stopReason: "tool_calls", usage: { inputTokens: 30, outputTokens: 25 } });
    expect(r.toolCalls).toEqual([{ id: "tu1", name: "consultar_pedido", args: { pedidoId: "77" } }]);
    expect(r.raw!.content).toEqual([
      { type: "thinking", thinking: "Miro el pedido", signature: "sig==" },
      { type: "text", text: "Lo miro." },
      { type: "tool_use", id: "tu1", name: "consultar_pedido", input: { pedidoId: "77" } },
    ]);
  });

  it("Anthropic: an error event in the stream becomes a provider error", async () => {
    fakeStream([{ event: "error", data: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } }]);
    await expect(anthropic({ apiKey: "k" }).generate({ model: "m", messages: [{ role: "user", content: "x" }], onText: () => {} }))
      .rejects.toThrow(/Overloaded/);
  });
});
