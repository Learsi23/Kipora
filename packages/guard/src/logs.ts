/**
 * The sensor that needs no code change: Guard READS the access log a web server already writes (nginx, Apache, IIS)
 * and turns each line into an "http.request" event. It only opens the file to read; it never writes, moves or
 * deletes it.
 *
 * Formats:
 *   nginx / apache / combined   the default "combined" format:  1.2.3.4 - - [18/Dec/2026:16:48:00 +0100] "GET /x HTTP/1.1" 404 153 "-" "curl/8"
 *   iis                         W3C extended (the IIS default); `path` may be the log folder: Guard follows the newest file
 *
 * Behind a proxy the address in the log may be the proxy's: configure the server to log the visitor's (X-Forwarded-For).
 */
import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GuardEventInput } from "./events.ts";

export type LogFormat = "combined" | "iis";

export function logFormat(name: string): LogFormat {
  const n = name.toLowerCase();
  if (n === "nginx" || n === "apache" || n === "combined") return "combined";
  if (n === "iis" || n === "w3c") return "iis";
  throw new Error(`Unknown log format "${name}": use nginx, apache or iis`);
}

const MONTHS: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
const COMBINED = /^(\S+) \S+ (\S+) \[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})\] "(\S+) (\S+)(?: [^"]*)?" (\d{3}) \S+(?: "[^"]*" "([^"]*)")?/;

/** One line of a combined (nginx/Apache) log, or null if it is not one. */
export function parseCombined(line: string): GuardEventInput | null {
  const m = COMBINED.exec(line);
  if (!m) return null;
  const [, ip, user, d, mon, y, time, tzh, tzm, method, path, status] = m;
  const month = MONTHS[mon!];
  if (!month) return null;
  return {
    type: "http.request",
    at: `${y}-${month}-${d}T${time}${tzh}:${tzm}`,
    ip: ip!,
    ...(user && user !== "-" ? { user } : {}),
    method: method!.slice(0, 10),
    path: path!.slice(0, 2000),
    status: Number(status),
  };
}

/** Reads W3C lines; the "#Fields:" line says which column is which. */
export class IisParser {
  private fields: string[] = [];

  line(line: string): GuardEventInput | null {
    if (line.startsWith("#Fields:")) {
      this.fields = line.slice(8).trim().split(/\s+/);
      return null;
    }
    if (line.startsWith("#") || !this.fields.length) return null;
    const v = line.split(" ");
    const get = (f: string) => {
      const i = this.fields.indexOf(f);
      const x = i < 0 ? undefined : v[i];
      return x && x !== "-" ? x : undefined;
    };
    const status = Number(get("sc-status"));
    const stem = get("cs-uri-stem");
    if (!stem || !(status >= 100 && status <= 599)) return null;
    const query = get("cs-uri-query");
    const date = get("date");
    const time = get("time");
    const user = get("cs-username");
    return {
      type: "http.request",
      // IIS writes UTC.
      ...(date && time ? { at: `${date}T${time}Z` } : {}),
      ...(get("c-ip") ? { ip: get("c-ip")! } : {}),
      ...(user ? { user: user.slice(0, 200) } : {}),
      method: (get("cs-method") ?? "GET").slice(0, 10),
      path: (query ? `${stem}?${query}` : stem).slice(0, 2000),
      status,
    };
  }
}

export interface LogWatcherOptions {
  /** A log file, or (IIS) the folder of its daily files. */
  path: string;
  format: LogFormat;
  onEvents: (events: GuardEventInput[]) => Promise<unknown>;
  /** Where to remember how far it read, so a restart does not read everything again. */
  position?: { load(): { file: string; pos: number } | undefined; save(p: { file: string; pos: number }): void };
  everyMs?: number;
  onError?: (err: unknown) => void;
}

/** Follows a log like `tail -f`: new lines only, through rotations, in read-only mode. */
export class LogWatcher {
  private timer: NodeJS.Timeout | null = null;
  private file: string | null = null;
  private pos = 0;
  private rest = "";
  private iis = new IisParser();
  private busy = false;

  constructor(private o: LogWatcherOptions) {}

  /** The file to read now: the path itself, or the newest *.log in the folder. */
  private current(): string | null {
    try {
      const st = statSync(this.o.path);
      if (st.isFile()) return this.o.path;
      if (!st.isDirectory()) return null;
      let best: { f: string; t: number } | null = null;
      for (const name of readdirSync(this.o.path)) {
        if (!/\.log$/i.test(name)) continue;
        const f = join(this.o.path, name);
        const t = statSync(f).mtimeMs;
        if (!best || t > best.t) best = { f, t };
      }
      return best?.f ?? null;
    } catch {
      return null;
    }
  }

  /** Reads what was added since last time. Returns how many events it sent. */
  async poll(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    try {
      const file = this.current();
      if (!file) return 0;
      const size = statSync(file).size;
      if (file !== this.file) {
        const saved = this.o.position?.load();
        // First time ever: start at the end (old history is not news). A new daily file: from its start.
        this.pos = saved && saved.file === file ? saved.pos : this.file === null && !saved ? size : 0;
        this.file = file;
        this.rest = "";
        this.iis = new IisParser();
        if (this.o.format === "iis" && this.pos > 0) this.readFieldsHeader(file);
      }
      if (size < this.pos) { this.pos = 0; this.rest = ""; } // truncated or replaced: read again from the start
      if (size === this.pos) return 0;
      const fd = openSync(file, "r");
      let text = "";
      try {
        const len = Math.min(size - this.pos, 8 * 1024 * 1024);
        const buf = Buffer.alloc(len);
        const n = readSync(fd, buf, 0, len, this.pos);
        this.pos += n;
        text = buf.subarray(0, n).toString("utf8");
      } finally {
        closeSync(fd);
      }
      const lines = (this.rest + text).split(/\r?\n/);
      this.rest = lines.pop() ?? "";
      const events: GuardEventInput[] = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        const e = this.o.format === "iis" ? this.iis.line(line) : parseCombined(line);
        if (e) events.push(e);
      }
      for (let i = 0; i < events.length; i += 500) await this.o.onEvents(events.slice(i, i + 500));
      this.o.position?.save({ file, pos: this.pos - Buffer.byteLength(this.rest) });
      return events.length;
    } catch (err) {
      this.o.onError?.(err);
      return 0;
    } finally {
      this.busy = false;
    }
  }

  /** When reading starts in the middle of an IIS file, the column names are at its top. */
  private readFieldsHeader(file: string): void {
    const fd = openSync(file, "r");
    try {
      const buf = Buffer.alloc(Math.min(64 * 1024, this.pos));
      const n = readSync(fd, buf, 0, buf.length, 0);
      for (const line of buf.subarray(0, n).toString("utf8").split(/\r?\n/)) if (line.startsWith("#Fields:")) this.iis.line(line);
    } finally {
      closeSync(fd);
    }
  }

  start(): void {
    if (this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.o.everyMs ?? 2000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** "web=nginx:C:/nginx/logs/access.log;shop=iis:C:/inetpub/logs/LogFiles/W3SVC1" -> the logs to follow. */
export function parseLogList(text: string): Array<{ name: string; format: LogFormat; path: string }> {
  return text.split(";").map((s) => s.trim()).filter(Boolean).map((entry) => {
    const m = /^([a-z0-9][a-z0-9-]{1,39})\s*=\s*([a-z0-9]+)\s*:\s*(.+)$/i.exec(entry);
    if (!m) throw new Error(`KIPORA_GUARD_LOGS: "${entry}" must be name=format:path (for example web=nginx:C:/nginx/logs/access.log)`);
    return { name: m[1]!.toLowerCase(), format: logFormat(m[2]!), path: m[3]!.trim() };
  });
}
