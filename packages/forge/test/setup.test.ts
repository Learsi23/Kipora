import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findApiProject, looksLikeEmail, newSigningKey, passwordProblem, setup } from "../src/setup.ts";
import type { Runner } from "../src/run.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function generated(): string {
  const d = mkdtempSync(join(tmpdir(), "forge-setup-"));
  dirs.push(d);
  mkdirSync(join(d, "src", "Shop.Api"), { recursive: true });
  writeFileSync(join(d, "src", "Shop.Api", "Shop.Api.csproj"), "<Project />");
  mkdirSync(join(d, "src", "Shop.Web"), { recursive: true });
  return d;
}

describe("forge setup", () => {
  it("finds the API project of a generated folder", () => {
    const d = generated();
    expect(findApiProject(d)).toBe(join(d, "src", "Shop.Api", "Shop.Api.csproj"));
    expect(findApiProject(join(d, "src"))).toBeUndefined();
  });

  it("asks for the same password rules as the API", () => {
    expect(passwordProblem("short1A")).toBe("at least 10 characters");
    expect(passwordProblem("alllowercase1")).toBe("a capital letter");
    expect(passwordProblem("NoDigitsHere")).toBe("a digit");
    expect(passwordProblem("Good-Passphrase-1")).toBeNull();
    expect(looksLikeEmail("me@example.com")).toBe(true);
    expect(looksLikeEmail("me@example")).toBe(false);
    expect(Buffer.from(newSigningKey(), "base64")).toHaveLength(48);
  });

  it("changes nothing when everything is already set", async () => {
    const d = generated();
    const calls: string[][] = [];
    const run: Runner = async (_cmd, args) => {
      calls.push(args);
      return { ok: true, output: "Seed:AdminEmail = a@b.se\nSeed:AdminPassword = x\nJwt:SigningKey = y\n" };
    };
    expect(await setup([d], run)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toBe("list");
  });

  it("only adds the signing key when the administrator is set", async () => {
    const d = generated();
    const calls: string[][] = [];
    const run: Runner = async (_cmd, args) => {
      calls.push(args);
      return { ok: true, output: args[1] === "list" ? "Seed:AdminEmail = a@b.se\nSeed:AdminPassword = x\n" : "" };
    };
    expect(await setup([d], run)).toBe(0);
    expect(calls.map((c) => c.slice(1, 3))).toEqual([["list", "--project"], ["set", "Jwt:SigningKey"]]);
  });

  it("refuses a folder without an API project", async () => {
    expect(await setup([tmpdir()], async () => ({ ok: true, output: "" }))).toBe(2);
  });
});
