import type { PluginServerContext } from "@getpaseo/plugin/server";
import { AISW_PROVIDERS, PASEO_PROVIDER, PROVIDER_TITLE, refreshUsageRpc, snapshotRpc, targetSchema, useAccountRpc } from "./shared/contracts";
import { aiswSettings } from "./shared/settings";
import { AiswCli } from "./server/cli";
import { toUsageAccount, toUsageReport } from "./server/report";
import { AiswState } from "./server/state";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(aiswSettings);
  const cli = new AiswCli(async () => {
    const s = await settings.read();
    return (s.status === "ready" && s.values.aiswPath.trim()) || "aisw";
  });
  const state = new AiswState(cli);

  server.handle(snapshotRpc, () => state.snapshot());
  server.handle(refreshUsageRpc, async ({ targets }) => ({ queued: await state.refresh(targets) }));
  server.handle(useAccountRpc, async (target) => ({ account: await state.use(target) }));

  // One usage source per provider, so every saved account (not only the live
  // login) shows up in Paseo's usage panel. Each check runs the vendor's own
  // CLI, so refreshes are manual, as the SDK recommends for paid checks.
  for (const provider of AISW_PROVIDERS) {
    server.registerUsageSource({
      id: `aisw-${provider}`,
      label: `aisw · ${PROVIDER_TITLE[provider]}`,
      icon: "assets/icon.svg",
      providers: [PASEO_PROVIDER[provider]],
      input: targetSchema,
      refresh: "manual",
      async discover(scope) {
        const accounts = (await state.listAccounts()).filter((a) => a.provider === provider);
        if (scope.kind === "global") return accounts.map(toUsageAccount);
        // In an agent session only the live login matters. Paseo's built-in Codex
        // source already covers live Codex sessions, so only Antigravity is added.
        if (provider !== "agy" || scope.provider !== PASEO_PROVIDER.agy) return [];
        return accounts.filter((a) => a.active).map(toUsageAccount);
      },
      async fetch(input) {
        const entry = await state.fetchNow(targetSchema.parse(input));
        return toUsageReport(entry.result, entry.fetchedAt);
      },
    });
  }

  return () => state.dispose();
}
