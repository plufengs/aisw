// Live smoke test against the real aisw CLI (read-only: list, doctor, usage).
// Run: npx tsx tests/live-smoke.ts [provider/name ...]
import contribute from "../index.server";

type Handler = (input: unknown, ctx: unknown) => unknown;
const handlers = new Map<string, Handler>();
const sources: any[] = [];
const server: any = {
  registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values: { aiswPath: process.env.AISW_BIN || "aisw", showInUsagePanel: process.env.SHOW !== "0", replaceNativeUsage: true, autoCheckLive: false, display: "used" } }), subscribe: () => () => {} }),
  handle: (contract: { name: string }, h: Handler) => handlers.set(contract.name, h),
  registerUsageSource: (s: unknown) => sources.push(s),
};
const stop = contribute(server);

async function main() {

// Read-only: the fake config API refuses writes, so the real daemon config is never changed.
const ctx = { paseo: { config: { get: async () => ({ config: { usage: { enabled: false } } }), patch: async () => { throw new Error("smoke test: read-only"); } } } };
const snap: any = await handlers.get("aisw.snapshot")!({}, ctx);
const ident: any = await handlers.get("aisw.identity")!({}, ctx);
console.log("identity:", ident.serverId, ident.hostname);
console.log("snapshot accounts:", snap.accounts.map((a: any) => `${a.active ? "*" : " "}${a.provider}/${a.name}`).join(", "));
console.log("snapshot error:", snap.error ?? "-", "| warnings:", snap.checks.flatMap((c: any) => c.warnings).length);
for (const s of sources) {
  const global = await s.discover({ kind: "global" });
  const session = await s.discover({ kind: "session", provider: s.id === "aisw-agy" ? "antigravity" : "codex", env: {} });
  console.log(`${s.id}: refresh=${s.refresh} global=[${global.map((a: any) => a.key).join(", ")}] session=[${session.map((a: any) => a.key).join(", ")}]`);
}
const targets = process.argv.slice(2).length ? process.argv.slice(2) : ["codex/ray", "agy/zobboat"];
for (const t of targets) {
  const [provider, name] = t.split("/");
  const src = sources.find((s) => s.id === `aisw-${provider}`);
  const t0 = Date.now();
  const rep = await src.fetch({ provider, name });
  console.log(`\n${t} (${Date.now() - t0} ms):`, JSON.stringify(rep, null, 1).slice(0, 1500));
}
stop();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
