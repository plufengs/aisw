import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createContext, useContext, useSyncExternalStore } from "react";
import type { input as ZodInput, output as ZodOutput, ZodType } from "zod";
import { callSubscription, identityRpc } from "../shared/contracts";

export type Call = <I extends ZodType, O extends ZodType>(contract: PluginRpcContract<I, O>, input: ZodInput<I>) => Promise<ZodOutput<O>>;

/** The aisw installation of one Paseo host, callable from any installation's UI. */
export interface HostApi {
  serverId: string;
  hostname?: string;
  call: Call;
}

/**
 * Calls this installation's server through the aisw.call subscription. client.subscribe is bound to
 * the installation's own host, so the call runs there even when another host's window makes it.
 */
export function makeCall(client: PluginClientContext): Call {
  return (contract, input) =>
    new Promise((resolve, reject) => {
      let settled = false;
      const handle = client.subscribe(
        callSubscription,
        { method: contract.name, input },
        (ev) => {
          if (settled) return;
          settled = true;
          handle.release().catch(() => {});
          if (!ev.ok) return reject(new Error(ev.error ?? "aisw call failed"));
          contract.output.parseAsync(ev.result).then(resolve, reject);
        },
        {
          onClosed: ({ error }) => {
            if (settled) return;
            settled = true;
            reject(error ?? new Error("aisw call closed without a result"));
          },
        },
      );
      handle.ready.catch((e: unknown) => {
        if (settled) return;
        settled = true;
        reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
}

// ---- registry shared by every aisw installation in this Paseo client (one per host) ----

interface Registry {
  hosts: Map<string, HostApi>;
  listeners: Set<() => void>;
  version: number;
}
const KEY = "__aiswHostRegistry_v1";
function registry(): Registry {
  const g = globalThis as unknown as Record<string, Registry | undefined>;
  return (g[KEY] ??= { hosts: new Map(), listeners: new Set(), version: 0 });
}
function changed() {
  const r = registry();
  r.version++;
  for (const l of r.listeners) l();
}

/** Registers this installation under its daemon's server id; returns the cleanup. */
export function registerHost(client: PluginClientContext): () => void {
  const call = makeCall(client);
  let id: string | null = null;
  let stopped = false;
  const add = (serverId: string, hostname?: string) => {
    if (stopped) return;
    id = serverId;
    registry().hosts.set(serverId, { serverId, hostname, call });
    changed();
  };
  call(identityRpc, {})
    .then((r) => r.serverId && add(r.serverId, r.hostname))
    .catch(() => {});
  return () => {
    stopped = true;
    if (id && registry().hosts.get(id)?.call === call) {
      registry().hosts.delete(id);
      changed();
    }
  };
}

/** Lets a rendered component register its host when the identity call is unavailable. */
export function ensureHost(serverId: string, call: Call) {
  if (!registry().hosts.has(serverId)) {
    registry().hosts.set(serverId, { serverId, call });
    changed();
  }
}

export function useRegisteredHosts(): ReadonlyMap<string, HostApi> {
  const r = registry();
  useSyncExternalStore(
    (l) => {
      r.listeners.add(l);
      return () => r.listeners.delete(l);
    },
    () => r.version,
    () => r.version,
  );
  return r.hosts;
}

// ---- the host the current window shows ----

const HostCtx = createContext<HostApi | null>(null);
export const HostApiProvider = HostCtx.Provider;

export function useHostApi(): HostApi {
  const api = useContext(HostCtx);
  if (!api) throw new Error("aisw: no host selected");
  return api;
}
