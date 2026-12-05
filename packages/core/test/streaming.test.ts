import { describe, expect, it } from "vitest";
import { z } from "zod";
import { callTool, mockProvider, router, say, type ModelRequest } from "@kipora/models";
import { Kipora, agent, tool, type StreamChunk } from "../src/index.ts";

const email = tool({
  name: "enviar_email", description: "Envía un email", input: z.object({ to: z.string() }), effect: "unsafe",
  policy: { approval: true }, run: async () => "enviado",
});

describe("streaming a run", () => {
  it("text arrives per model call, events arrive in order, and the result is unchanged", async () => {
    const llm = mockProvider({ id: "m", script: [say("Hola, te ayudo con eso.")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["m/x"] }) })] });
    const chunks: StreamChunk[] = [];
    const r = await k.run("a", "hola", { stream: (c) => chunks.push(c) });
    const text = chunks.filter((c) => c.type === "text");
    expect(text.length).toBeGreaterThan(1);
    expect(text.map((c) => c.type === "text" && c.delta).join("")).toBe(r.output);
    expect(text.every((c) => c.type === "text" && c.stepKey === "model:0" && c.runId === r.id)).toBe(true);
    const events = chunks.flatMap((c) => (c.type === "event" ? [c] : []));
    expect(events.map((e) => e.event)).toEqual(["run.started", "model.requested", "model.responded", "run.completed"]);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    // The heavy fields are not repeated in the stream.
    expect(events[2]!.data).not.toHaveProperty("response");
    expect(events[3]!.data).toMatchObject({ output: r.output });
  });

  it("an approval shows up live; a broken listener never breaks the run; without listeners nothing streams", async () => {
    const seen: ModelRequest[] = [];
    const llm = mockProvider({ id: "m", script: [(req) => { seen.push(req); return callTool("enviar_email", { to: "a@b.c" }); }, (req) => { seen.push(req); return say("hecho"); }] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [email], model: router({ tiers: ["m/x"] }) })] });
    const events: string[] = [];
    const r = await k.run("a", "manda el email", {
      stream: (c) => {
        if (c.type === "event") events.push(c.event);
        throw new Error("the browser tab was closed");
      },
    });
    expect(r.status).toBe("paused");
    expect(events).toContain("approval.requested");
    expect(typeof seen[0]!.onText).toBe("function");

    // Somebody else follows the same run while a human approves it.
    const later: string[] = [];
    const stop = k.subscribe(r.id, (c) => c.type === "event" && later.push(c.event));
    await k.decide(r.id, r.pause!.stepKey, { approved: true, by: "ana" });
    const done = await k.resume(r.id);
    stop();
    expect(done.status).toBe("completed");
    expect(later).toEqual(expect.arrayContaining(["approval.granted", "tool.completed", "run.completed"]));
    expect(seen[1]!.onText).toBeDefined(); // the second model call happened while someone was subscribed
    await expect(k.run("a", "x", { stream: "no" as never })).rejects.toThrow(/function/);
  });
});
