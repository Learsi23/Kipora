/**
 * safeFetch: HTTP(S) requests that cannot be turned against your own network (anti-SSRF).
 *
 * A model can be talked into asking for http://169.254.169.254/ (cloud credentials),
 * http://localhost:5434/ or http://10.0.0.5/admin. safeFetch:
 *  - allows only http/https (https only by default) and, optionally, a list of hosts;
 *  - checks the IP the connection REALLY uses (inside DNS lookup), so DNS rebinding does not work;
 *  - blocks private, loopback, link-local, metadata, CGNAT, multicast and reserved ranges (IPv4 and IPv6);
 *  - follows redirects by hand, checking every hop again;
 *  - has a timeout and a maximum response size; never uses proxy environment variables.
 */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { LookupFunction } from "node:net";

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Allow plain http:// (default false: https only). */
  allowHttp?: boolean;
  /** Only these hosts: "api.example.com" or "*.example.com". Default: any public host. */
  allowHosts?: string[];
  /** Exceptions to the blocked ranges, in CIDR ("10.0.0.5/32"). Use for a known internal service. */
  allowAddresses?: string[];
  /** Default 10000. */
  timeoutMs?: number;
  /** Default 1 MB. Larger responses are cut and `truncated` is true. */
  maxBytes?: number;
  /** Default 5. */
  maxRedirects?: number;
}

export interface SafeFetchResponse {
  status: number;
  /** Final URL, after redirects. */
  url: string;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
}

/** Thrown when a request is refused for safety (bad scheme, host not allowed, private address...). */
export class BlockedRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedRequestError";
  }
}

// Ranges that must never be reached from a tool.
const BLOCKED_V4 = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
  "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
  "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
];
const BLOCKED_V6 = [
  "::/128", "::1/128", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "2001::/32", "2001:db8::/32",
  "2002::/16", "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8",
];

const blocked = new net.BlockList();
for (const c of BLOCKED_V4) addCidr(blocked, c);
for (const c of BLOCKED_V6) addCidr(blocked, c);

function addCidr(list: net.BlockList, cidr: string) {
  const [ip, bits] = cidr.split("/");
  const type = net.isIPv6(ip!) ? "ipv6" : "ipv4";
  if (!net.isIP(ip!) || bits === undefined || !/^\d+$/.test(bits)) throw new Error(`Invalid CIDR "${cidr}"`);
  list.addSubnet(ip!, Number(bits), type);
}

/** "::ffff:127.0.0.1" → "127.0.0.1" (an IPv4 hidden inside IPv6). */
function unmapV4(ip: string): string {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m) return m[1]!;
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (hex) {
    const a = parseInt(hex[1]!, 16), b = parseInt(hex[2]!, 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return ip;
}

/** True if this IP is private, loopback, link-local, metadata... (and not in `allow`). */
export function isBlockedAddress(ip: string, allow?: net.BlockList): boolean {
  const addr = unmapV4(ip);
  const type = net.isIPv6(addr) ? "ipv6" : net.isIPv4(addr) ? "ipv4" : null;
  if (!type) return true;
  if (allow?.check(addr, type)) return false;
  return blocked.check(addr, type);
}

function hostAllowed(host: string, patterns: string[]): boolean {
  return patterns.some((p) => {
    const pat = p.toLowerCase();
    return pat.startsWith("*.") ? host.endsWith(pat.slice(1)) : host === pat;
  });
}

function checkUrl(raw: string | URL, opts: SafeFetchOptions, allow?: net.BlockList): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedRequestError(`Invalid URL: ${String(raw)}`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && opts.allowHttp)) {
    throw new BlockedRequestError(`Scheme ${url.protocol} not allowed${url.protocol === "http:" ? " (set allowHttp)" : ""}`);
  }
  if (url.username || url.password) throw new BlockedRequestError("URLs with credentials are not allowed");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (opts.allowHosts && !hostAllowed(host, opts.allowHosts)) {
    throw new BlockedRequestError(`Host "${host}" is not in allowHosts`);
  }
  // A literal IP skips DNS, so it is checked here.
  if (net.isIP(host) && isBlockedAddress(host, allow)) {
    throw new BlockedRequestError(`Address ${host} is private or reserved`);
  }
  return url;
}

/** DNS lookup that refuses blocked addresses: the IP checked is the IP the socket connects to. */
function safeLookup(allow?: net.BlockList): LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return (callback as any)(err);
      const list = addresses as dns.LookupAddress[];
      const bad = list.find((a) => isBlockedAddress(a.address, allow));
      if (bad || !list.length) {
        return (callback as any)(new BlockedRequestError(`Host "${hostname}" resolves to a private or reserved address (${bad?.address ?? "none"})`));
      }
      if ((options as dns.LookupOptions).all) return (callback as any)(null, list);
      (callback as any)(null, list[0]!.address, list[0]!.family);
    });
  };
}

/** Fetches a URL with the anti-SSRF checks described at the top of this file. */
export async function safeFetch(input: string | URL, opts: SafeFetchOptions = {}): Promise<SafeFetchResponse> {
  let allow: net.BlockList | undefined;
  if (opts.allowAddresses?.length) {
    allow = new net.BlockList();
    for (const c of opts.allowAddresses) addCidr(allow, c);
  }
  const maxRedirects = opts.maxRedirects ?? 5;
  let url = checkUrl(input, opts, allow);
  let method = (opts.method ?? "GET").toUpperCase();
  let body = opts.body;

  for (let hop = 0; ; hop++) {
    const res = await request(url, method, body, opts, allow);
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      if (hop >= maxRedirects) throw new BlockedRequestError(`Too many redirects (more than ${maxRedirects})`);
      url = checkUrl(new URL(res.headers.location, url), opts, allow);
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      continue;
    }
    return res;
  }
}

function request(url: URL, method: string, body: string | undefined, opts: SafeFetchOptions, allow?: net.BlockList): Promise<SafeFetchResponse> {
  const maxBytes = opts.maxBytes ?? 1_000_000;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const mod = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(url, {
      method,
      headers: { "user-agent": "kipora-safefetch", ...opts.headers, ...(body !== undefined ? { "content-length": Buffer.byteLength(body) } : {}) },
      lookup: safeLookup(allow),
      agent: false, // no shared sockets, no proxy
      timeout: timeoutMs,
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      const done = () => resolve({
        status: res.statusCode ?? 0, url: url.toString(), body: Buffer.concat(chunks).toString("utf8"), truncated,
        headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v ?? "")])),
      });
      res.on("data", (c: Buffer) => {
        if (truncated) return;
        if (size + c.length > maxBytes) {
          chunks.push(c.subarray(0, maxBytes - size));
          truncated = true;
          res.destroy();
          done();
          return;
        }
        size += c.length;
        chunks.push(c);
      });
      res.on("end", done);
      res.on("error", (e) => { if (!truncated) reject(e); });
    });
    const timer = setTimeout(() => req.destroy(new Error(`Timeout after ${timeoutMs} ms`)), timeoutMs);
    req.on("timeout", () => req.destroy(new Error(`Timeout after ${timeoutMs} ms`)));
    req.on("error", (e) => { clearTimeout(timer); reject(e); });
    req.on("close", () => clearTimeout(timer));
    if (body !== undefined) req.write(body);
    req.end();
  });
}
