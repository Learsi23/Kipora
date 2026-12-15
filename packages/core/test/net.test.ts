import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BlockedRequestError, htmlToText, isBlockedAddress, safeFetch, webFetchTool } from "../src/index.ts";

describe("isBlockedAddress", () => {
  it("blocks private, loopback, link-local, metadata and mapped addresses; allows public ones", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
      "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::a9fe:a9fe", "not-an-ip"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(isBlockedAddress(ip), ip).toBe(false);
  });
});

describe("safeFetch: refused before connecting", () => {
  const blocked = (url: string, opts = {}) => expect(safeFetch(url, { allowHttp: true, ...opts })).rejects.toThrow(BlockedRequestError);

  it("refuses private and metadata IPs, in every spelling", async () => {
    await blocked("http://169.254.169.254/latest/meta-data/");
    await blocked("http://127.0.0.1:5434/");
    await blocked("http://2130706433/"); // 127.0.0.1 as a decimal number
    await blocked("http://0x7f.0.0.1/");
    await blocked("http://[::1]/");
    await blocked("http://[::ffff:169.254.169.254]/");
    await blocked("http://10.0.0.5/admin");
  });

  it("refuses names that resolve to private addresses (checked at connect time)", async () => {
    await blocked("http://localhost:4320/runs");
  });

  it("refuses other schemes, plain http by default, credentials in the URL and hosts outside allowHosts", async () => {
    await expect(safeFetch("file:///etc/passwd")).rejects.toThrow(/Scheme file:/);
    await expect(safeFetch("http://example.com/")).rejects.toThrow(/allowHttp/);
    await expect(safeFetch("https://user:pw@example.com/")).rejects.toThrow(/credentials/);
    await expect(safeFetch("https://evil.com/", { allowHosts: ["example.com", "*.example.org"] })).rejects.toThrow(/allowHosts/);
    await expect(safeFetch("https://example.org.evil.com/", { allowHosts: ["*.example.org"] })).rejects.toThrow(/allowHosts/);
  });
});

describe("safeFetch against a local server (allowed with allowAddresses)", () => {
  let server: http.Server;
  let base = "";
  const opts = { allowHttp: true, allowAddresses: ["127.0.0.1/32"] };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/ok") return res.end("<html><script>x()</script><p>Hello &amp; goodbye</p></html>");
      if (req.url === "/to-metadata") return res.writeHead(302, { location: "http://169.254.169.254/" }).end();
      if (req.url === "/to-ok") return res.writeHead(301, { location: "/ok" }).end();
      if (req.url === "/loop") return res.writeHead(302, { location: "/loop" }).end();
      if (req.url === "/big") return res.end("x".repeat(5000));
      if (req.url === "/slow") return void setTimeout(() => res.end("late"), 2000);
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("reads the page and follows a safe redirect", async () => {
    const res = await safeFetch(`${base}/to-ok`, opts);
    expect(res).toMatchObject({ status: 200, url: `${base}/ok`, truncated: false });
    expect(htmlToText(res.body)).toBe("Hello & goodbye");
  });

  it("checks every redirect hop", async () => {
    await expect(safeFetch(`${base}/to-metadata`, opts)).rejects.toThrow(/169\.254\.169\.254/);
    await expect(safeFetch(`${base}/loop`, { ...opts, maxRedirects: 3 })).rejects.toThrow(/Too many redirects/);
  });

  it("cuts large bodies and times out slow servers", async () => {
    const big = await safeFetch(`${base}/big`, { ...opts, maxBytes: 100 });
    expect(big).toMatchObject({ truncated: true });
    expect(big.body).toHaveLength(100);
    await expect(safeFetch(`${base}/slow`, { ...opts, timeoutMs: 200 })).rejects.toThrow(/Timeout/);
  });

  it("webFetchTool is untrusted and reports blocked URLs to the model instead of failing", async () => {
    const t = webFetchTool(opts);
    expect(t).toMatchObject({ name: "fetch_url", effect: "read", trust: "untrusted" });
    const ctx = { runId: "r", stepKey: "s", idempotencyKey: "k" };
    expect(await t.run({ url: `${base}/ok` }, ctx)).toMatch(/^HTTP 200 .*\n\nHello & goodbye$/);
    expect(await t.run({ url: "http://169.254.169.254/" }, ctx)).toMatch(/^Not allowed: /);
  });
});
