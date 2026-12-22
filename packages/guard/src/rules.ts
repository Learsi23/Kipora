/**
 * The fixed rules: when enough matching events come from the same place in a short time, Guard opens an incident.
 * Neither the AI nor a sensor can change them; the admin can tune `count` and `windowMin` in Studio (G4).
 */
import type { EventType, GuardEvent } from "./events.ts";

export type Severity = "low" | "medium" | "high" | "critical";
export const SEVERITIES: Severity[] = ["low", "medium", "high", "critical"];

/** Who the incident is about. "actor" is the user, else the API key, else the IP. */
export type GroupBy = "ip" | "user" | "key" | "actor";
export type BlockKind = "ip" | "user" | "key";

export interface Rule {
  id: string;
  /** Shown to the admin. */
  title: string;
  /** What it means, in plain words. */
  explain: string;
  severity: Severity;
  match: { types: EventType[]; tag?: string };
  by: GroupBy;
  /** How many matching events within `windowMin` minutes open the incident. */
  count: number;
  windowMin: number;
  /** What Guard may block on its own, ONLY if the admin allowed that kind of block (permissions). */
  block?: { kind: BlockKind; minutes: number };
}

export const DEFAULT_RULES: Rule[] = [
  {
    id: "password-guessing-ip", title: "Password guessing from one address", severity: "high",
    explain: "Many failed logins from the same IP address, usually against several accounts: a program trying passwords.",
    match: { types: ["login.failed"] }, by: "ip", count: 20, windowMin: 5, block: { kind: "ip", minutes: 60 },
  },
  {
    id: "password-guessing-account", title: "Password guessing against one account", severity: "medium",
    explain: "Many failed logins for the same account. It may be the person who forgot the password, or someone guessing it.",
    match: { types: ["login.failed"] }, by: "user", count: 10, windowMin: 5,
  },
  {
    id: "attack-input", title: "Attack attempts in forms or URLs", severity: "high",
    explain: "Texts that try SQL injection, scripts (XSS) or reading files on the server. The app should already reject them; someone is testing it.",
    match: { types: ["input.suspicious", "http.request"], tag: "attack" }, by: "ip", count: 3, windowMin: 10, block: { kind: "ip", minutes: 60 },
  },
  {
    id: "prompt-injection", title: "Trying to trick an AI agent", severity: "medium",
    explain: "Someone wrote things like \"ignore your instructions\" to make an AI agent do what it should not.",
    match: { types: ["input.suspicious", "http.request"], tag: "prompt-injection" }, by: "ip", count: 1, windowMin: 10,
  },
  {
    id: "probing", title: "Looking for secret files and admin panels", severity: "high",
    explain: "Requests for .env, .git, wp-login, phpMyAdmin and the like: a scanner looking for a way in.",
    match: { types: ["http.request"], tag: "probe" }, by: "ip", count: 5, windowMin: 10, block: { kind: "ip", minutes: 60 },
  },
  {
    id: "scanning", title: "Scanning for pages that do not exist", severity: "medium",
    explain: "Many \"not found\" answers for the same address in a short time: a program mapping the site.",
    match: { types: ["http.request"], tag: "404" }, by: "ip", count: 60, windowMin: 5, block: { kind: "ip", minutes: 30 },
  },
  {
    id: "unauthorized-burst", title: "Many rejected keys or tokens", severity: "high",
    explain: "Many requests with a wrong, expired or forged token or API key from the same address.",
    match: { types: ["http.request", "token.rejected"], tag: "401" }, by: "ip", count: 30, windowMin: 5, block: { kind: "ip", minutes: 60 },
  },
  {
    id: "door-probing", title: "Trying things that are not allowed", severity: "high",
    explain: "Many \"forbidden\" answers: someone logged in is trying pages or actions their role does not allow.",
    match: { types: ["http.request", "access.denied"], tag: "403" }, by: "ip", count: 20, windowMin: 10,
  },
  {
    id: "flooding", title: "Too many requests", severity: "medium",
    explain: "The app kept answering \"slow down\" (429) to the same address.",
    match: { types: ["http.request", "rate.limited"], tag: "429" }, by: "ip", count: 30, windowMin: 10, block: { kind: "ip", minutes: 30 },
  },
  {
    id: "bot-forms", title: "A bot filling in forms", severity: "medium",
    explain: "A hidden field that people never see was filled in, or forms came back faster than anyone can type.",
    match: { types: ["form.bot"] }, by: "ip", count: 3, windowMin: 10, block: { kind: "ip", minutes: 60 },
  },
  {
    id: "admin-granted", title: "Someone was made admin", severity: "high",
    explain: "An account received the admin role. Check that it was you or someone you trust.",
    match: { types: ["user.role-changed"], tag: "to-admin" }, by: "user", count: 1, windowMin: 60,
  },
  {
    id: "api-key-new-ip", title: "An API key used from a new address", severity: "medium",
    explain: "An API key was used from an IP address it never used before. Fine if you moved a server; bad if the key leaked.",
    match: { types: ["apikey.new-ip"] }, by: "key", count: 1, windowMin: 60, block: { kind: "key", minutes: 60 },
  },
  {
    id: "bulk-data", title: "A lot of data read or exported", severity: "high",
    explain: "Much more data than usual was read, exported or deleted by the same person or key.",
    match: { types: ["data.bulk"] }, by: "actor", count: 1, windowMin: 60,
  },
  {
    id: "account-locked", title: "An account was locked", severity: "medium",
    explain: "The app locked an account after too many wrong passwords.",
    match: { types: ["account.locked"] }, by: "user", count: 1, windowMin: 60,
  },
];

/** Not counted rules: they are checked in code (guard.ts). Listed so Studio can show and explain them. */
export const SPECIAL_RULES = {
  loginAfterFailures: {
    id: "login-after-failures", title: "A login worked right after many failures", severity: "critical" as Severity,
    explain: "Someone got in after many wrong passwords from the same address or for the same account: they may have guessed it.",
    failures: 5, windowMin: 15, block: { kind: "user" as BlockKind, minutes: 60 },
  },
  silence: {
    id: "silence", title: "A sensor went quiet", severity: "high" as Severity,
    explain: "A system that should report regularly has sent nothing. It may be down, or someone may have turned its sensor off.",
  },
};

export function matches(rule: Rule, e: GuardEvent): boolean {
  return rule.match.types.includes(e.type) && (!rule.match.tag || e.tags.includes(rule.match.tag));
}

/** The value the incident groups by, or null if the event does not have it (then the rule does not apply). */
export function subjectOf(by: GroupBy, e: GuardEvent): { kind: BlockKind; value: string } | null {
  if (by === "actor") {
    if (e.user) return { kind: "user", value: e.user };
    if (e.key) return { kind: "key", value: e.key };
    return e.ip ? { kind: "ip", value: e.ip } : null;
  }
  const value = e[by];
  return value ? { kind: by, value } : null;
}

export const higher = (a: Severity, b: Severity): Severity => (SEVERITIES.indexOf(a) >= SEVERITIES.indexOf(b) ? a : b);
