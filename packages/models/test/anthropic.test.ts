/**
 * Anthropic adapter: wire format checked against a fetch stub (no network, no key).
 * The live check is in anthropic.live.test.ts and only runs when you ask for it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { anthropic, ANTHROPIC_PRICING, toAnthropic, type Message } from "../src/index.ts";

function stubFetch(responseBody: unknown, status = 200) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    new Response(JSON.stringify(responseBody), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

const toolUseReply = {
  content: [
    { type: "thinking", thinking: "", signature: "sig-abc" },
    { type: "text", text: "Lo consulto." },
    { type: "tool_use", id: "toolu_1", name: "consultar_pedido", input: { pedidoId: "1234" } },
  ],
  stop_reason: "tool_use",
  usage: { input_tokens: 120, output_tokens: 40 },
};

describe("anthropic adapter", () => {
  it("sends the Messages API request: headers, model, max_tokens, system, tools as input_schema", async () => {
    const fetchMock = stubFetch(toolUseReply);
    const p = anthropic({ apiKey: "test-key" });
    await p.generate({
      model: "claude-haiku-5-5",
      system: "Eres soporte.",
      messages: [{ role: "user", content: "¿Dónde está mi pedido 1234?" }],
      tools: [{ name: "consultar_pedido", description: "Estado de un pedido", parameters: { type: "object", properties: { pedidoId: { type: "string" } } } }],
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("test-key");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 4096, system: "Eres soporte." });
    expect(body.tools[0]).toEqual({ name: "consultar_pedido", description: "Estado de un pedido", input_schema: { type: "object", properties: { pedidoId: { type: "string" } } } });
    expect(body).not.toHaveProperty("temperature");
  });

  it("parses text, tool calls, usage and keeps the raw blocks (thinking included)", async () => {
    stubFetch(toolUseReply);
    const r = await anthropic({ apiKey: "k" }).generate({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "hola" }] });
    expect(r).toMatchObject({
      text: "Lo consulto.",
      toolCalls: [{ id: "toolu_1", name: "consultar_pedido", args: { pedidoId: "1234" } }],
      usage: { inputTokens: 120, outputTokens: 40 },
      stopReason: "tool_calls",
    });
    expect(r.raw).toEqual({ provider: "anthropic", model: "claude-haiku-5-5", content: toolUseReply.content });
  });

  it("maps stop reasons, including refusal", async () => {
    const cases: Array<[string, string]> = [["end_turn", "end"], ["max_tokens", "max_tokens"], ["refusal", "refusal"], ["pause_turn", "other"]];
    for (const [api, ours] of cases) {
      stubFetch({ content: [], stop_reason: api, usage: {} });
      const r = await anthropic({ apiKey: "k" }).generate({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "x" }] });
      expect(r.stopReason).toBe(ours);
    }
  });

  it("4xx is not retryable, 429 and 5xx are", async () => {
    const p = anthropic({ apiKey: "k" });
    const req = { model: "claude-haiku-5-5", messages: [{ role: "user" as const, content: "x" }] };
    stubFetch({ error: { type: "invalid_request_error" } }, 400);
    await expect(p.generate(req)).rejects.toMatchObject({ status: 400, retryable: false });
    stubFetch({ error: { type: "rate_limit_error" } }, 429);
    await expect(p.generate(req)).rejects.toMatchObject({ status: 429, retryable: true });
    stubFetch({ error: { type: "overloaded_error" } }, 529);
    await expect(p.generate(req)).rejects.toMatchObject({ status: 529, retryable: true });
  });

  it("uses the built-in price table unless told otherwise", () => {
    expect(anthropic({ apiKey: "k" }).pricing).toBe(ANTHROPIC_PRICING);
    expect(ANTHROPIC_PRICING["claude-haiku-5-5"]).toEqual({ input: 0.1, output: 0.5 });
  });
});

describe("toAnthropic (message conversion)", () => {
  const raw = { provider: "anthropic", model: "claude-haiku-5-5", content: toolUseReply.content };
  const history: Message[] = [
    { role: "user", content: "¿Y mis pedidos 1 y 2?" },
    { role: "assistant", content: "Lo consulto.", toolCalls: [{ id: "a", name: "t", args: { n: 1 } }, { id: "b", name: "t", args: { n: 2 } }], raw },
    { role: "tool", toolCallId: "a", name: "t", content: "uno" },
    { role: "tool", toolCallId: "b", name: "t", content: "dos" },
  ];

  it("sends the same model's assistant turn back unchanged (thinking blocks preserved)", () => {
    const out = toAnthropic(history, "claude-haiku-5-5") as any[];
    expect(out[1]).toEqual({ role: "assistant", content: toolUseReply.content });
  });

  it("rebuilds the turn for a different model (e.g. after escalation) and merges tool results", () => {
    const out = toAnthropic(history, "claude-sonnet-5-5") as any[];
    expect(out[1].content).toEqual([
      { type: "text", text: "Lo consulto." },
      { type: "tool_use", id: "a", name: "t", input: { n: 1 } },
      { type: "tool_use", id: "b", name: "t", input: { n: 2 } },
    ]);
    expect(out).toHaveLength(3);
    expect(out[2]).toEqual({ role: "user", content: [
      { type: "tool_result", tool_use_id: "a", content: "uno" },
      { type: "tool_result", tool_use_id: "b", content: "dos" },
    ] });
  });

  it("never sends an empty assistant message", () => {
    const out = toAnthropic([{ role: "user", content: "x" }, { role: "assistant", content: "" }, { role: "user", content: "y" }], "m") as any[];
    expect(out[1].content).toEqual([{ type: "text", text: "(empty)" }]);
  });
});
