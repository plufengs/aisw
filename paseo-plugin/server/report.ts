import type { UsageAccount, UsageBalance, UsageDetail, UsageReport, UsageWindow } from "@getpaseo/plugin/server/usage";
import type { Account, AiswProvider, AiswWindow, UsageResult } from "../shared/contracts";
import { PASEO_PROVIDER } from "../shared/contracts";

/** Same thresholds as Paseo's toneFromUsedPct, kept local so this module is pure. */
export function toneFor(usedPct: number | null | undefined): UsageWindow["tone"] {
  if (usedPct == null) return "default";
  if (usedPct >= 90) return "danger";
  if (usedPct >= 70) return "warning";
  return "ok";
}

/** Stable Paseo account key: [A-Za-z0-9._-]{1,128}, never an email or credential. */
export function accountKey(provider: AiswProvider, name: string): string {
  return `aisw.${provider}.${name}`.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "limit";
}

interface Period {
  label: string;
  short: string;
  seconds?: number;
}

function period(label: string): Period {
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

function groupShort(group: string): string {
  const g = group.toLowerCase();
  if (g.startsWith("gemini")) return "G";
  if (g.startsWith("claude")) return "C";
  return group.slice(0, 1).toUpperCase();
}

export function toUsageWindow(provider: AiswProvider, w: AiswWindow): UsageWindow {
  const p = period(w.label);
  const plainCodex = provider === "codex" && w.group === "Codex";
  const remaining = w.remaining_percent;
  const used = remaining == null ? null : Math.max(0, Math.min(100, 100 - remaining));
  return {
    id: slug(plainCodex ? p.label : `${w.group}-${p.label}`),
    label: plainCodex ? p.label : `${w.group} · ${p.label}`,
    shortLabel: plainCodex ? p.short : `${groupShort(w.group)}${p.short}`,
    summary: true,
    usedPct: used,
    remainingPct: remaining ?? null,
    resetsAt: w.resets_at ? w.resets_at : null,
    ...(p.seconds ? { durationSeconds: p.seconds } : {}),
    tone: toneFor(used),
  };
}

/** Maps one `aisw --json usage` result to Paseo's usage report. */
export function toUsageReport(r: UsageResult, fetchedAt?: string): UsageReport {
  if (r.error) return { status: "error", error: r.error };
  const balances: UsageBalance[] = [];
  // Name and email are already the account label; only extra notes become details.
  const details: UsageDetail[] = [];
  for (const note of r.notes ?? []) {
    const credit = /^credits balance:\s*([\d.]+)/i.exec(note);
    if (credit) {
      const remaining = Number(credit[1]);
      balances.push({
        id: "credits",
        label: "Credits",
        shortLabel: "cr",
        remaining,
        unit: "credits",
        tone: remaining > 0 ? "ok" : "danger",
      });
    } else {
      details.push({ id: `note-${details.length}`, label: "Note", value: note });
    }
  }
  return {
    status: "available",
    ...(r.plan ? { planLabel: r.plan } : {}),
    ...(fetchedAt ? { observedAt: fetchedAt } : {}),
    windows: (r.windows ?? []).map((w) => toUsageWindow(r.provider, w)),
    balances,
    details,
  };
}

/**
 * Accounts a usage source lists. Paseo's built-in Antigravity and Codex sources
 * already show the live login (globally and in agent sessions), so aisw only
 * adds the saved accounts that are not live, and nothing in session scope.
 */
export function discoverAccounts(accounts: Account[], provider: AiswProvider, scope: { kind: string }): UsageAccount[] {
  if (scope.kind !== "global") return [];
  return accounts.filter((a) => a.provider === provider && !a.active).map(toUsageAccount);
}

export function toUsageAccount(a: Account): UsageAccount {
  const label = a.email ? `${a.name} · ${a.email}` : a.name;
  return {
    key: accountKey(a.provider, a.name),
    label,
    harness: "aisw",
    provider: PASEO_PROVIDER[a.provider],
    input: { provider: a.provider, name: a.name },
  };
}
