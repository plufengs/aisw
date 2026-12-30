import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { PluginRpcContract, RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  AISW_PROVIDERS,
  PASEO_PROVIDER,
  callSubscription,
  identityRpc,
  PROVIDER_TITLE,
  loginCancelRpc,
  loginInputRpc,
  loginStartRpc,
  loginStatusRpc,
  refreshUsageRpc,
  removeRpc,
  renameRpc,
  snapshotRpc,
  targetSchema,
  useAccountRpc,
} from "./shared/contracts";
import { DEFAULT_SETTINGS, aiswSettings } from "./shared/settings";
import { AiswCli } from "./server/cli";
import { discoverAccounts, toUsageReport } from "./server/report";
import { AiswState } from "./server/state";
import { NativeUsageTakeover, type ConfigApi } from "./server/takeover";
import { LoginManager, suggestName } from "./server/login";

const LIVE_MAX_AGE_MS = 10 * 60_000;

/** This plugin's files, under the daemon home beside other plugins' data. */
function dataDir(): string {
  return join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "aisw");
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(aiswSettings);
  const values = async () => {
    const s = await settings.read();
    return s.status === "ready" ? s.values : DEFAULT_SETTINGS;
  };
  const cli = new AiswCli(async () => (await values()).aiswPath.trim() || "aisw");
  const state = new AiswState(cli, join(dataDir(), "usage-cache.json"));
  const takeover = new NativeUsageTakeover(join(dataDir(), "native-usage-replaced.json"));
  const logins = new LoginManager(
    async () => (await values()).aiswPath.trim() || "aisw",
    // A new login was saved under a temporary name: name it after its email (unique), note if the
    // same account is already saved, and take a first quota reading.
    async (provider, tempName) => {
      state.invalidateAccounts();
      const accounts = (await state.listAccounts()).filter((a) => a.provider === provider);
      const added = accounts.find((a) => a.name === tempName);
      const same = (a: (typeof accounts)[number]) =>
        !!added?.email && a.email?.toLowerCase() === added.email.toLowerCase() && (a.account_id ?? "") === (added.account_id ?? "");
      const duplicateOf = accounts.find((a) => a.name !== tempName && same(a))?.name;
      const name = suggestName(added?.email, added?.kind, new Set(accounts.map((a) => a.name)));
      await cli.rename(provider, tempName, name);
      state.invalidateAccounts();
      void state.refresh([{ provider, name }]);
      return { name, ...(duplicateOf ? { duplicateOf } : {}) };
    },
  );

  // Every RPC is served directly and through the aisw.call bridge (used when this host is picked
  // in a window opened from another host's installation).
  type Handler = (input: never, ctx: PluginHandlerContext) => unknown;
  const bridge = new Map<string, { contract: PluginRpcContract; handler: Handler }>();
  const rpc = <C extends PluginRpcContract>(contract: C, handler: (input: RpcInput<C>, ctx: PluginHandlerContext) => unknown) => {
    bridge.set(contract.name, { contract, handler: handler as Handler });
    server.handle(contract, handler as never);
  };

  rpc(identityRpc, async () => {
    let serverId: string | undefined;
    try {
      serverId = readFileSync(join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "server-id"), "utf8").trim() || undefined;
    } catch {
      // older daemons: the client falls back to the host it rendered for
    }
    return { ...(serverId ? { serverId } : {}), hostname: hostname() };
  });
  rpc(snapshotRpc, async (_input, ctx) => {
    const v = await values();
    const [snap, nativeUsage] = await Promise.all([
      state.snapshot(),
      takeover.sync(ctx.paseo.config as unknown as ConfigApi, v.replaceNativeUsage),
    ]);
    if (v.autoCheckLive && !snap.error && state.autoRefreshLive(snap.accounts, LIVE_MAX_AGE_MS).length) {
      return { ...(await state.snapshot()), nativeUsage };
    }
    return { ...snap, nativeUsage };
  });
  rpc(refreshUsageRpc, async ({ targets }) => ({ queued: await state.refresh(targets) }));
  rpc(useAccountRpc, async (target) => {
    const account = await state.use(target);
    // The new live account gets a fresh reading right away (it is the one in use now).
    state.autoRefreshLive([account], LIVE_MAX_AGE_MS);
    return { account };
  });

  rpc(loginStartRpc, ({ method }) => logins.start(method));
  rpc(loginStatusRpc, ({ id }) => logins.status(id));
  rpc(loginInputRpc, ({ id, text }) => logins.input(id, text));
  rpc(loginCancelRpc, ({ id }) => logins.cancel(id));
  rpc(renameRpc, async ({ provider, from, to }) => {
    if (from !== to) {
      await cli.rename(provider, from, to);
      state.moveReading(provider, from, to);
      state.invalidateAccounts();
      logins.renamed(provider, from, to);
    }
    return { ok: true };
  });
  rpc(removeRpc, async (t) => {
    await cli.remove(t);
    state.moveReading(t.provider, t.name, null);
    state.invalidateAccounts();
    return { ok: true };
  });

  server.handle(callSubscription, async ({ method, input }, ctx) => {
    const entry = bridge.get(method);
    try {
      if (!entry) throw new Error(`Unknown aisw method ${method}`);
      const result = await entry.handler(entry.contract.input.parse(input) as never, ctx);
      await ctx.push({ ok: true, result: result as never });
    } catch (e) {
      await ctx.push({ ok: false, error: (e as Error).message });
    }
  });

  // Optional: list saved accounts that are not live in Paseo's built-in usage panel. Off by
  // default; the AI accounts panel is the full view. Each check runs the vendor's own CLI, so
  // refreshes are manual, as the SDK recommends.
  for (const provider of AISW_PROVIDERS) {
    server.registerUsageSource({
      id: `aisw-${provider}`,
      label: `aisw · ${PROVIDER_TITLE[provider]}`,
      icon: "assets/icon.svg",
      providers: [PASEO_PROVIDER[provider]],
      input: targetSchema,
      refresh: "manual",
      async discover(scope) {
        if (!(await values()).showInUsagePanel) return [];
        return discoverAccounts(await state.listAccounts(), provider, scope);
      },
      async fetch(input) {
        const entry = await state.fetchNow(targetSchema.parse(input));
        return toUsageReport(entry.result, entry.fetchedAt);
      },
    });
  }

  return () => {
    logins.dispose();
    state.dispose();
  };
}
