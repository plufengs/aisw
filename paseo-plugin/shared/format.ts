import type { AiswProvider, AiswWindow } from "./contracts";

/** Display vocabulary for aisw quota windows, shared by the panel and the usage sources. */
export interface Period {
  label: string;
  short: string;
  seconds?: number;
}

export function period(label: string): Period {
  const l = label.replace(/\s*limit remaining$/i, "").trim();
  if (/week/i.test(l)) return { label: "Weekly", short: "wk", seconds: 7 * 86400 };
  if (/^five hour$/i.test(l)) return { label: "5 hour", short: "5h", seconds: 5 * 3600 };
  let m = /^(\d+)h$/i.exec(l);
  if (m) return { label: `${m[1]} hour`, short: `${m[1]}h`, seconds: Number(m[1]) * 3600 };
  m = /^(\d+)d$/i.exec(l);
  if (m) return { label: `${m[1]} day`, short: `${m[1]}d`, seconds: Number(m[1]) * 86400 };
  m = /^(\d+)m$/i.exec(l);
  if (m) return { label: `${m[1]} min`, short: `${m[1]}m`, seconds: Number(m[1]) * 60 };
  return { label: l || label, short: "" };
}

/** "Gemini Models" -> "Gemini", "Claude and GPT models" -> "Claude/GPT". */
export function groupName(group: string): string {
  const g = group.toLowerCase();
  if (g.startsWith("gemini")) return "Gemini";
  if (g.startsWith("claude")) return "Claude/GPT";
  return group;
}

export function groupShort(group: string): string {
  const g = group.toLowerCase();
  if (g.startsWith("gemini")) return "G";
  if (g.startsWith("claude")) return "C";
  return group.slice(0, 1).toUpperCase();
}

/** True for Codex's own limit, which needs no group prefix. */
export function isPlainCodex(provider: AiswProvider, w: AiswWindow): boolean {
  return provider === "codex" && w.group === "Codex";
}

export function windowShort(provider: AiswProvider, w: AiswWindow): string {
  const p = period(w.label);
  return isPlainCodex(provider, w) ? p.short || p.label : `${groupShort(w.group)}${p.short || ` ${p.label}`}`;
}

export function windowLong(provider: AiswProvider, w: AiswWindow): string {
  const p = period(w.label);
  return isPlainCodex(provider, w) ? p.label : `${groupName(w.group)} · ${p.label}`;
}

/** Stable id of a window across accounts of one provider, used for sidebar pins. */
export function pinKey(provider: AiswProvider, w: AiswWindow): string {
  return `${provider}:${windowShort(provider, w)}`;
}

export const CREDITS_PIN = "codex:credits";

/** Codex credit balance from aisw notes ("credits balance: 21756.80"), if any. */
export function creditsOf(notes: readonly string[] | null | undefined): number | null {
  for (const n of notes ?? []) {
    const m = /^credits balance:\s*([\d.]+)/i.exec(n);
    if (m) return Number(m[1]);
  }
  return null;
}

/** Window order inside a provider: by model group, shortest window first. */
export function sortWindows<W extends AiswWindow>(windows: readonly W[]): W[] {
  return [...windows].sort((x, y) => x.group.localeCompare(y.group) || (period(x.label).seconds ?? 0) - (period(y.label).seconds ?? 0));
}

export function compactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n * 100) / 100);
}
