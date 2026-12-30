import type { PluginServerContext } from "@getpaseo/plugin/server";
import { AISW_PROVIDERS, PASEO_PROVIDER, PROVIDER_TITLE, refreshUsageRpc, snapshotRpc, targetSchema, useAccountRpc } from "./shared/contracts";
import { aiswSettings } from "./shared/settings";
import { AiswCli } from "./server/cli";
import { discoverAccounts, toUsageReport } from "./server/report";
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

  // One usage source per provider listing the saved accounts that are not live
  // (Paseo's built-in sources already show the live login). Each check runs the
  // vendor's own CLI, so refreshes are manual, as the SDK recommends for paid checks.
  for (const provider of AISW_PROVIDERS) {
    server.registerUsageSource({
      id: `aisw-${provider}`,
      label: `aisw · ${PROVIDER_TITLE[provider]}`,
      icon: "assets/icon.svg",
      providers: [PASEO_PROVIDER[provider]],
      input: targetSchema,
      refresh: "manual",
      async discover(scope) {
        return discoverAccounts(await state.listAccounts(), provider, scope);
      },
      async fetch(input) {
        const entry = await state.fetchNow(targetSchema.parse(input));
        return toUsageReport(entry.result, entry.fetchedAt);
      },
    });
  }

  return () => state.dispose();
}
