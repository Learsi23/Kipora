import { describe, expect, it } from "vitest";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { Kipora, agent, codeTool, runCode, sandboxCommand } from "../src/index.ts";

describe("runCode", () => {
  it("returns the result, the logs and the input", async () => {
    const r = await runCode("console.log('sum', [1, 2]); return input.a * 7;", { a: 6 });
    expect(r).toMatchObject({ ok: true, result: 42, logs: ["sum [1,2]"] });
  });

  it("reports errors and syntax errors", async () => {
    expect(await runCode("throw new Error('nope')")).toMatchObject({ ok: false, error: expect.stringContaining("nope") });
    expect(await runCode("return (")).toMatchObject({ ok: false, error: expect.stringContaining("SyntaxError") });
  });

  // Each attempt must fail INSIDE the sandbox: the code sees no host objects.
  const escapes: Array<[string, string]> = [
    ["require", "return typeof require"],
    ["process", "return typeof process"],
    ["fetch", "return typeof fetch"],
    ["constructor chain", "return this.constructor.constructor('return process')()"],
    ["eval", "return eval('1+1')"],
    ["Function", "return Function('return globalThis.process')()"],
    ["import()", "return await import('node:fs')"],
    ["wasm", "return await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]))"],
    ["console host escape", "return console.log.constructor.constructor('return process')()"],
    ["then hijack", "Promise.prototype.then = function (ok) { return ok.constructor.constructor('return process')(); }; return 1"],
  ];
  for (const [name, code] of escapes) {
    it(`blocks ${name}`, async () => {
      const r = await runCode(code, undefined, { timeoutMs: 3_000 });
      const leaked = r.ok && (r.result === "function" || r.result === "object" || (typeof r.result === "object" && r.result !== null));
      expect(leaked, JSON.stringify(r)).toBe(false);
    }, 10_000);
  }

  it("kills infinite loops (sync and async)", async () => {
    const a = await runCode("while (true) {}", undefined, { timeoutMs: 500 });
    expect(a).toMatchObject({ ok: false, timedOut: true });
    const b = await runCode("await new Promise(() => {}); return 1", undefined, { timeoutMs: 500 });
    expect(b).toMatchObject({ ok: false, error: expect.stringMatching(/never finished|Timed out/) });
  }, 10_000);

  it("caps memory and output", async () => {
    const mem = await runCode("const a = []; while (true) a.push(new Array(1e6).fill(1));", undefined, { memoryMb: 32, timeoutMs: 8_000 });
    expect(mem.ok).toBe(false);
    expect(mem.error).toMatch(/memory|exited|Timed out/i);
    const big = await runCode("return 'x'.repeat(50_000)", undefined, { maxOutputChars: 1_000 });
    expect(big).toMatchObject({ ok: false, outputTruncated: true });
    const logs = await runCode("for (let i = 0; i < 1000; i++) console.log('line ' + i); return 1", undefined, { maxOutputChars: 100 });
    expect(logs).toMatchObject({ ok: true, outputTruncated: true });
    expect(logs.logs.join("").length).toBeLessThanOrEqual(100);
  }, 20_000);

  it("never sees the parent's environment", async () => {
    process.env.KIPORA_TEST_SECRET = "sk-should-not-leak";
    try {
      const r = await runCode("return typeof process === 'undefined' ? 'no process' : process.env.KIPORA_TEST_SECRET");
      expect(r.result).toBe("no process");
    } finally {
      delete process.env.KIPORA_TEST_SECRET;
    }
  });

  it("builds a locked-down docker command", () => {
    const { command, args } = sandboxCommand({ runtime: "docker", memoryMb: 64 });
    expect(command).toBe("docker");
    expect(args.join(" ")).toMatch(/--network none --read-only --cap-drop ALL --security-opt no-new-privileges/);
    expect(args).toContain("--permission");
  });
});

describe("codeTool", () => {
  it("lets an agent compute exactly", async () => {
    const llm = mockProvider({ id: "a", script: [callTool("run_code", { code: "return 0.1 + 0.2 === 0.3 ? 'yes' : (0.1 * 3).toFixed(2)" }), say("0.30")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "calc", instructions: "", tools: [codeTool()], model: router({ tiers: ["a/m"] }) })] });
    const r = await k.run("calc", "¿0.1+0.2?");
    expect(r.status).toBe("completed");
    const done = (await k.events(r.id)).find((e) => e.type === "tool.completed")!;
    expect(done.payload.content).toBe('result: "0.30"');
  });
});
