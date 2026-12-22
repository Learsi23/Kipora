/**
 * The alert pop-up: how it looks (one design, chosen by the admin in Studio) and what it shows.
 * Studio shows it, and so does the admin panel of any system that adds the Guard widget.
 */
import { z } from "zod";
import type { Guard } from "./guard.ts";
import type { Severity } from "./rules.ts";

export const ALERT_ICONS = ["robot", "shield", "siren", "eye", "bell", "symbol", "image"] as const;
const IMAGE_DATA = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

export const alertStyleSchema = z.object({
  icon: z.enum(ALERT_ICONS),
  /** A symbol or emoji when icon is "symbol". */
  symbol: z.string().trim().max(8).default("!"),
  /** Your own picture when icon is "image" (PNG, JPEG, WebP, GIF or SVG, at most about 300 KB). */
  image: z.string().max(420_000).regex(IMAGE_DATA, "the picture must be a PNG, JPEG, WebP, GIF or SVG file").nullable().default(null),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  title: z.string().trim().min(1).max(60),
  button: z.string().trim().min(1).max(40),
  later: z.string().trim().min(1).max(40),
  /** The least serious incident that opens the pop-up. */
  minSeverity: z.enum(["low", "medium", "high", "critical"]),
  position: z.enum(["center", "corner"]),
  sound: z.boolean(),
  animate: z.boolean(),
}).refine((s) => s.icon !== "image" || !!s.image, { message: "choose a picture for the icon", path: ["image"] });

export type AlertStyle = z.infer<typeof alertStyleSchema>;

export const DEFAULT_ALERT_STYLE: AlertStyle = {
  icon: "robot", symbol: "!", image: null, color: "#a32d2d", title: "Kipora Guard", button: "See what happened", later: "Later",
  minSeverity: "high", position: "center", sound: false, animate: true,
};

export interface AlertItem {
  id: string;
  title: string;
  severity: Severity;
  /** Changes every time Guard alerts again (escalation, critical repeat): the pop-up then shows it again. */
  notifiedAt: string | null;
  lastAt: string;
  summary: string;
  explain: string;
}

export function alertStyle(guard: Guard): AlertStyle {
  return { ...DEFAULT_ALERT_STYLE, ...(guard.store.getSetting<Partial<AlertStyle>>("alertStyle") ?? {}) };
}

/** Saves a design (already checked with alertStyleSchema). A picture is kept only when it is the chosen icon. */
export function setAlertStyle(guard: Guard, style: AlertStyle): AlertStyle {
  guard.store.setSetting("alertStyle", style.icon === "image" ? style : { ...style, image: null });
  return alertStyle(guard);
}

/** Open incidents: all of them (Studio), or only those with events from one system (that system's admin panel). */
export function openAlerts(guard: Guard, source?: string, limit = 20): AlertItem[] {
  const list = source ? guard.store.openIncidentsOf(source, limit) : guard.store.incidents({ status: "open", limit });
  return list.map((i) => ({
    id: i.id, title: i.title, severity: i.severity, notifiedAt: i.notifiedAt, lastAt: i.lastAt, summary: guard.summary(i), explain: guard.explain(i.rule),
  }));
}
