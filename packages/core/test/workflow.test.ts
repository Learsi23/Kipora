import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MemoryStore } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { SqliteStore } from "@kipora/store-sqlite";
import { Kipora, SignalError, StepError, agent, parseDuration, tool, workflow } from "../src/index.ts";

afterEach(() => vi.useRealTimers());

const types = async (k: Kipora, id: string) => (await k.events(id)).map((e) => e.type);

describe("workflows: steps", () => {
  it("runs steps once; a resume after a crash does not repeat finished steps", async () => {
    const calls: string[] = [];
    let crash = true;
    const wf = workflow({
      name: "alta",
      input: z.object({ cliente: z.string() }),
      run: async (ctx, input) => {
        const id = await ctx.step("crear", () => (calls.push("crear"), { id: `c-${input.cliente}` }));
        await ctx.step("bienvenida", () => {
          calls.push("bienvenida");
          if (crash) throw new Error("smtp caído");
          return "ok";
        }, { retries: 0 });
        return { id: id.id };
      },
    });
    const k = new Kipora({ agents: [], providers: [], workflows: [wf] });
    const r1 = await k.run("alta", { cliente: "ana" });
    expect(r1).toMatchObject({ status: "failed", error: 'Step "bienvenida" failed: smtp caído' });

    crash = false;
    // A failed step stays failed on replay (deterministic): the run is failed for good.
    const again = await k.resume(r1.id);
    expect(again.status).toBe("failed");
    expect(calls).toEqual(["crear", "bienvenida"]);
  });

  it("retries a step, returns JSON values, and validates the input", async () => {
    let n = 0;
    const wf = workflow({
      name: "reintento",
      run: async (ctx) => {
        const v = await ctx.step("inestable", ({ attempt }) => {
          n++;
          if (attempt < 3) throw new Error(`fallo ${attempt}`);
          return { when: new Date(0), attempt };
        }, { retries: 2 });
        return v;
      },
    });
    const k = new Kipora({ agents: [], providers: [], workflows: [wf, workflow({ name: "estricto", input: z.object({ x: z.number() }), run: async () => 1 })] });
    const r = await k.run("reintento", null);
    expect(r).toMatchObject({ status: "completed", output: { when: "1970-01-01T00:00:00.000Z", attempt: 3 } });
    expect(n).toBe(3);
    await expect(k.run("estricto", { x: "no" })).rejects.toThrow();
  });

  it("a step name used twice fails the run with a clear message; StepError can be caught", async () => {
    const k = new Kipora({
      agents: [], providers: [],
      workflows: [
        workflow({ name: "dup", run: async (ctx) => { await ctx.step("a", () => 1); await ctx.step("a", () => 2); } }),
        workflow({
          name: "atrapa",
          run: async (ctx) => {
            try {
              await ctx.step("cobrar", () => { throw new Error("tarjeta rechazada"); });
            } catch (err) {
              if (!(err instanceof StepError)) throw err;
              return await ctx.step("avisar", () => `aviso: ${err.message}`);
            }
          },
        }),
      ],
    });
    expect((await k.run("dup", null)).error).toMatch(/used twice/);
    expect((await k.run("atrapa", null)).output).toBe('aviso: Step "cobrar" failed: tarjeta rechazada');
  });

  it("an unsafe step left half-done pauses; resume { unsafe: 'skip' } does not repeat it", async () => {
    const sent: number[] = [];
    const wf = workflow({
      name: "pago",
      run: async (ctx) => {
        try {
          await ctx.step("cobrar", () => (sent.push(1), "cobrado"), { effect: "unsafe" });
        } catch (err) {
          if (err instanceof StepError) return "no cobrado";
          throw err;
        }
        return "cobrado";
      },
    });
    // A crash in the middle of the step leaves "step.started" with no end. We build that state by hand.
    const store = new MemoryStore();
    const k = new Kipora({ store, agents: [], providers: [], workflows: [wf] });
    const now = new Date().toISOString();
    await store.createRun({ id: "run_x", agent: "pago", status: "running", input: null, output: null, costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now, updatedAt: now });
    await k.ledger.append("run_x", "run.started", { workflow: "pago", input: null });
    await k.ledger.append("run_x", "step.started", { name: "cobrar", effect: "unsafe", attempt: 1 });

    expect(await k.resume("run_x")).toMatchObject({ status: "paused", pause: { reason: "unsafe_step_interrupted", tool: "cobrar" } });
    expect(sent).toEqual([]); // not repeated without a human
    expect(await k.resume("run_x", { unsafe: "skip" })).toMatchObject({ status: "completed", output: "no cobrado" });
    expect(sent).toEqual([]);
    expect((await k.verify("run_x")).ok).toBe(true);
  });
});

describe("workflows: sleep and scheduler", () => {
  it("sleeps durably: the run waits, wakeDue() continues it once the time has come", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00Z"), toFake: ["Date"] });
    const store = new SqliteStore();
    const log: string[] = [];
    const wf = workflow({
      name: "recordatorio",
      run: async (ctx) => {
        await ctx.step("antes", () => log.push("antes"));
        await ctx.sleep("esperar", "3d");
        await ctx.step("despues", () => log.push("después"));
        return "hecho";
      },
    });
    const k = new Kipora({ store, agents: [], providers: [], workflows: [wf] });
    const r = await k.run("recordatorio", null);
    expect(r).toMatchObject({ status: "waiting", wait: { reason: "sleep", name: "esperar", until: "2026-12-04T10:00:00.000Z" } });
    expect((await store.getRun(r.id))!.wakeAt).toBe("2026-12-04T10:00:00.000Z");

    expect(await k.wakeDue()).toEqual([]); // too early
    vi.setSystemTime(new Date("2026-12-04T10:00:01Z"));
    // A new process (another Kipora on the same database) picks it up.
    const k2 = new Kipora({ store, agents: [], providers: [], workflows: [wf] });
    const [done] = await k2.wakeDue();
    expect(done).toMatchObject({ id: r.id, status: "completed", output: "hecho" });
    expect(log).toEqual(["antes", "después"]);
    expect((await k2.verify(r.id)).ok).toBe(true);
  });

  it("parseDuration", () => {
    expect(parseDuration("90s")).toBe(90_000);
    expect(parseDuration("1.5h")).toBe(5_400_000);
    expect(parseDuration(250)).toBe(250);
    expect(() => parseDuration("mañana")).toThrow(/Invalid duration/);
  });
});

describe("workflows: signals", () => {
  const wf = workflow({
    name: "confirmar",
    run: async (ctx) => {
      const r = await ctx.waitForSignal<{ ok: boolean }>("respuesta", { timeout: "1h" });
      return r === null ? "sin respuesta" : r.ok ? "confirmado" : "rechazado";
    },
  });

  it("waits for a signal and continues when it arrives; a second delivery is refused", async () => {
    const k = new Kipora({ agents: [], providers: [], workflows: [wf] });
    const r = await k.run("confirmar", null);
    expect(r).toMatchObject({ status: "waiting", wait: { reason: "signal", name: "respuesta" } });
    expect(await k.signal(r.id, "respuesta", { ok: true })).toMatchObject({ status: "completed", output: "confirmado" });
    await expect(k.signal(r.id, "respuesta", { ok: false })).rejects.toThrow(SignalError);
  });

  it("times out and returns null; a late signal is refused", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00Z"), toFake: ["Date"] });
    const k = new Kipora({ agents: [], providers: [], workflows: [wf] });
    const r = await k.run("confirmar", null);
    vi.setSystemTime(new Date("2026-12-01T11:00:01Z"));
    const [done] = await k.wakeDue();
    expect(done).toMatchObject({ status: "completed", output: "sin respuesta" });
    await expect(k.signal(r.id, "respuesta", { ok: true })).rejects.toThrow(/already completed/);
  });

  it("a signal that arrives early is kept until the workflow asks for it", async () => {
    const early = workflow({
      name: "temprano",
      run: async (ctx) => {
        await ctx.sleep("pausa", "1m");
        return ctx.waitForSignal("dato");
      },
    });
    vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00Z"), toFake: ["Date"] });
    const k = new Kipora({ agents: [], providers: [], workflows: [early] });
    const r = await k.run("temprano", null);
    expect((await k.signal(r.id, "dato", 42)).status).toBe("waiting"); // still sleeping, signal kept
    vi.setSystemTime(new Date("2026-12-01T10:02:00Z"));
    expect((await k.wakeDue())[0]).toMatchObject({ status: "completed", output: 42 });
  });
});

describe("workflows: child agents", () => {
  it("runs an agent as a child; if the child waits for approval, the parent waits and continues after decide()", async () => {
    const pagos: number[] = [];
    const reembolsar = tool({
      name: "reembolsar", description: "Devuelve dinero", input: z.object({ monto: z.number() }), effect: "unsafe",
      policy: { approval: true }, run: ({ monto }) => void pagos.push(monto),
    });
    const llm = mockProvider({ id: "m", script: [callTool("reembolsar", { monto: 30 }), say("Reembolso hecho")] });
    const wf = workflow({
      name: "reclamacion",
      run: async (ctx, input: { monto: number }) => {
        const r = await ctx.agent("resolver", "soporte", `Devuelve ${input.monto} €`);
        await ctx.step("cerrar_ticket", () => "cerrado");
        return { estado: r.status, respuesta: r.output };
      },
    });
    const k = new Kipora({
      agents: [agent({ name: "soporte", instructions: "", tools: [reembolsar], model: router({ tiers: ["m/x"] }) })],
      providers: [llm], workflows: [wf],
    });
    const r = await k.run("reclamacion", { monto: 30 });
    expect(r).toMatchObject({ status: "waiting", wait: { reason: "child", name: "resolver" } });
    const [pending] = await k.pendingApprovals();
    expect(pending).toMatchObject({ runId: r.wait!.childRunId, tool: "reembolsar" });

    await k.decide(pending!.runId, pending!.stepKey, { approved: true, by: "ana" });
    const parent = await k.getRun(r.id);
    expect(parent).toMatchObject({ status: "completed", output: { estado: "completed", respuesta: "Reembolso hecho" } });
    expect(pagos).toEqual([30]);
    expect(await types(k, r.id)).toEqual([
      "run.started", "child.started", "run.paused", "run.resumed", "child.finished", "step.started", "step.completed", "run.completed",
    ]);
    expect((await k.events(pending!.runId))[0]!.payload.parent).toEqual({ runId: r.id, step: "resolver" });
  });
});
