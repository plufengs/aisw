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
