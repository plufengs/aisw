import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Account, Target, UsageResult } from "../shared/contracts";
import { AiswCli } from "../server/cli";
import { accountKey, discoverAccounts, toUsageAccount, toUsageReport, toUsageWindow } from "../server/report";
import { AiswState } from "../server/state";
import { windowLong, windowShort } from "../shared/format";

test("compact and long window names", () => {
  const g5 = { group: "Gemini Models", label: "Five Hour Limit Remaining" };
  const cwk = { group: "Claude and GPT models", label: "Weekly Limit Remaining" };
  const c5 = { group: "Codex", label: "5h limit remaining" };
  assert.deepEqual([windowShort("agy", g5), windowShort("agy", cwk), windowShort("codex", c5)], ["G5h", "Cwk", "5h"]);
  assert.deepEqual([windowLong("agy", g5), windowLong("agy", cwk), windowLong("codex", c5)], ["Gemini · 5 hour", "Claude/GPT · Weekly", "5 hour"]);
});

test("readings persist across restarts and are pruned with their accounts", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "aisw-cache-")), "sub", "usage-cache.json");
  const f = fakeCli();
  const st = new AiswState(f.cli, file);
  await st.fetchNow({ provider: "agy", name: "a" });
  await st.fetchNow({ provider: "agy", name: "gone" });
  assert.ok(existsSync(file));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const again = new AiswState(fakeCli().cli, file);
  assert.deepEqual([...again.usage.keys()].sort(), ["agy/a", "agy/gone"]);
  await again.listAccounts(); // fake list has agy/a and codex/b only
  assert.deepEqual([...again.usage.keys()], ["agy/a"]);
  assert.deepEqual([...new AiswState(fakeCli().cli, file).usage.keys()], ["agy/a"]);
});

test("agy windows get group-qualified ids, labels and durations", () => {
  const w = toUsageWindow("agy", {
    group: "Claude and GPT models",
    label: "Five Hour Limit Remaining",
    remaining_percent: 86,
    resets_at: "2026-12-30T07:51:16Z",
  });
  assert.equal(w.id, "claude-and-gpt-models-5-hour");
  assert.equal(w.label, "Claude and GPT models · 5 hour");
  assert.equal(w.shortLabel, "C5h");
  assert.equal(w.usedPct, 14);
  assert.equal(w.remainingPct, 86);
  assert.equal(w.durationSeconds, 18000);
  assert.equal(w.tone, "ok");
  const weekly = toUsageWindow("agy", { group: "Gemini Models", label: "Weekly Limit Remaining", remaining_percent: 5 });
  assert.equal(weekly.shortLabel, "Gwk");
  assert.equal(weekly.tone, "danger");
  assert.equal(weekly.resetsAt, null);
});

test("codex windows and credits", () => {
  const r: UsageResult = {
    provider: "codex",
    name: "ray",
    active: true,
    email: "a@b.c",
    plan: "plus",
    windows: [
      { group: "Codex", label: "5h limit remaining", remaining_percent: 47, resets_at: "2026-12-30T09:28:26Z" },
      { group: "Codex", label: "Weekly limit remaining", remaining_percent: 92 },
    ],
    notes: ["credits balance: 21756.80", "something else"],
  };
  const rep = toUsageReport(r, "2026-12-30T08:00:00Z");
  assert.equal(rep.status, "available");
  if (rep.status !== "available") return;
  assert.equal(rep.planLabel, "plus");
  assert.deepEqual(rep.windows.map((w) => [w.id, w.shortLabel, w.usedPct]), [["5-hour", "5h", 53], ["weekly", "wk", 8]]);
  assert.equal(rep.balances?.[0]?.remaining, 21756.8);
  assert.deepEqual(rep.details?.map((d) => d.value), ["something else"], "name/email live in the label, not details");
});

test("errors become error reports; keys never contain emails", () => {
  const rep = toUsageReport({ provider: "agy", name: "main", active: false, error: "Eligibility check failed" });
  assert.deepEqual(rep, { status: "error", error: "Eligibility check failed" });
  assert.equal(accountKey("agy", "a b/c"), "aisw.agy.a_b_c");
  const acct: Account = { provider: "agy", name: "jp", active: false, email: "x@y.z" };
  const ua = toUsageAccount(acct);
  assert.equal(ua.key, "aisw.agy.jp");
  assert.equal(ua.provider, "antigravity");
  assert.ok(!ua.key.includes("@"));
});

test("usage sources skip live logins, which Paseo's built-in sources already show", () => {
  const accounts: Account[] = [
    { provider: "agy", name: "jp", active: false },
    { provider: "agy", name: "zobboat", active: true },
    { provider: "codex", name: "ray", active: true },
    { provider: "codex", name: "work", active: false },
  ];
  assert.deepEqual(discoverAccounts(accounts, "agy", { kind: "global" }).map((a) => a.key), ["aisw.agy.jp"]);
  assert.deepEqual(discoverAccounts(accounts, "codex", { kind: "global" }).map((a) => a.key), ["aisw.codex.work"]);
  assert.deepEqual(discoverAccounts(accounts, "agy", { kind: "session" }), []);
});

function fakeCli(opts: { delayMs?: number } = {}) {
  let running = 0;
  let maxRunning = 0;
  const calls: string[] = [];
  const accounts: Account[] = [
    { provider: "agy", name: "a", active: true },
    { provider: "codex", name: "b", active: false },
  ];
  const cli = {
    list: async () => {
      calls.push("list");
      return accounts;
    },
    doctor: async () => [],
    use: async (t: Target) => ({ provider: t.provider, name: t.name, active: true }) as Account,
    usage: async (t: Target): Promise<UsageResult> => {
      calls.push(`usage ${t.provider}/${t.name}`);
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, opts.delayMs ?? 20));
      running--;
      if (t.name === "bad") throw new Error("boom");
      return { provider: t.provider, name: t.name, active: false, windows: [] };
    },
  };
  return { cli: cli as unknown as AiswCli, calls, max: () => maxRunning };
}

test("quota checks run one at a time and are deduplicated", async () => {
  const f = fakeCli();
  const st = new AiswState(f.cli);
  const queued = await st.refresh();
  assert.deepEqual(queued, ["agy/a", "codex/b"]);
  assert.deepEqual(await st.refresh(), [], "already queued/running targets are not queued twice");
  const [x, y] = await Promise.all([st.fetchNow({ provider: "agy", name: "a" }), st.fetchNow({ provider: "codex", name: "b" })]);
  assert.equal(x.result.name, "a");
  assert.equal(y.result.name, "b");
  assert.equal(f.max(), 1);
  assert.equal(f.calls.filter((c) => c.startsWith("usage")).length, 2);
  // fresh reading reused, no new vendor call
  await st.fetchNow({ provider: "agy", name: "a" });
  assert.equal(f.calls.filter((c) => c.startsWith("usage")).length, 2);
  const snap = await st.snapshot();
  assert.equal(snap.refreshing, null);
  assert.equal(Object.keys(snap.usage).length, 2);
});

test("failed checks are cached as errors and resolve waiters", async () => {
  const f = fakeCli();
  const st = new AiswState(f.cli);
  const e = await st.fetchNow({ provider: "agy", name: "bad" });
  assert.equal(e.result.error, "boom");
});

test("AiswCli surfaces aisw JSON errors and missing binaries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aisw-plugin-test-"));
  const bin = join(dir, "aisw");
  writeFileSync(bin, `#!/bin/sh\necho '{"error":"no saved agy account \\"x\\""}'\nexit 1\n`);
  chmodSync(bin, 0o755);
  await assert.rejects(new AiswCli(async () => bin).use({ provider: "agy", name: "x" }), /no saved agy account "x"/);
  await assert.rejects(new AiswCli(async () => join(dir, "missing")).list(), /aisw not found/);
  const ok = join(dir, "ok");
  writeFileSync(ok, `#!/bin/sh\n[ "$1" = "--json" ] && [ "$2" = "list" ] && echo '{"accounts":[{"provider":"codex","name":"w","active":true,"slots":["auth.json"],"email":"w@x.y"}]}'\n`);
  chmodSync(ok, 0o755);
  const list = await new AiswCli(async () => ok).list();
  assert.equal(list[0]?.email, "w@x.y");
});

test("live accounts are auto-checked only when their reading is stale", async () => {
  const f = fakeCli();
  const st = new AiswState(f.cli);
  const accounts: Account[] = [
    { provider: "agy", name: "a", active: true },
    { provider: "codex", name: "b", active: false },
  ];
  assert.deepEqual(st.autoRefreshLive(accounts, 600_000), ["agy/a"]);
  await st.fetchNow({ provider: "agy", name: "a" });
  assert.deepEqual(st.autoRefreshLive(accounts, 600_000), [], "fresh reading is reused");
  assert.deepEqual(st.autoRefreshLive(accounts, 0), ["agy/a"], "stale reading is re-checked");
});

test("native usage takeover switches Check usage only on transitions", async () => {
  const { NativeUsageTakeover } = await import("../server/takeover");
  const marker = join(mkdtempSync(join(tmpdir(), "aisw-takeover-")), "d", "marker.json");
  let enabled = true;
  const patches: boolean[] = [];
  const config = {
    get: async () => ({ config: { usage: { enabled } } }),
    patch: async (c: { usage: { enabled: boolean } }) => {
      enabled = c.usage.enabled;
      patches.push(enabled);
    },
  };
  const tk = new NativeUsageTakeover(marker);
  assert.deepEqual(await tk.sync(config, true), { replaced: true });
  assert.equal(enabled, false);
  enabled = true; // user turns Check usage back on in Paseo: respected
  await tk.sync(config, true);
  assert.equal(enabled, true);
  await tk.sync(config, false); // setting off: restore previous (true)
  assert.equal(enabled, true);
  assert.ok(!existsSync(marker));
  assert.deepEqual(patches, [false, true]);
  const broken = { get: async () => { throw new Error("no access"); }, patch: async () => {} };
  assert.deepEqual(await new NativeUsageTakeover(marker).sync(broken, true), { replaced: false, error: "no access" });
});

test("pin keys, window order, credits and compact numbers", async () => {
  const { pinKey, sortWindows, creditsOf, compactNumber, CREDITS_PIN } = await import("../shared/format");
  const ws = [
    { group: "Gemini Models", label: "Weekly Limit Remaining" },
    { group: "Claude and GPT models", label: "Five Hour Limit Remaining" },
    { group: "Gemini Models", label: "Five Hour Limit Remaining" },
    { group: "Claude and GPT models", label: "Weekly Limit Remaining" },
  ];
  assert.deepEqual(sortWindows(ws).map((w) => pinKey("agy", w)), ["agy:C5h", "agy:Cwk", "agy:G5h", "agy:Gwk"]);
  assert.equal(pinKey("codex", { group: "Codex", label: "Weekly limit remaining" }), "codex:wk");
  assert.equal(creditsOf(["x", "credits balance: 21756.80"]), 21756.8);
  assert.equal(creditsOf(["credits: unlimited"]), null);
  assert.deepEqual([compactNumber(21756.8), compactNumber(1500), compactNumber(12.345)], ["22k", "1.5k", "12.35"]);
  assert.equal(CREDITS_PIN, "codex:credits");
});
