import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** aisw provider ids and the Paseo provider each one logs in. */
export const AISW_PROVIDERS = ["agy", "codex"] as const;
export type AiswProvider = (typeof AISW_PROVIDERS)[number];
export const PASEO_PROVIDER: Record<AiswProvider, string> = { agy: "antigravity", codex: "codex" };
export const PROVIDER_TITLE: Record<AiswProvider, string> = { agy: "Antigravity", codex: "OpenAI Codex" };

/** `aisw --json list` account (see aisw docs/design.md). */
export const accountSchema = z.object({
  provider: z.enum(AISW_PROVIDERS),
  name: z.string(),
  active: z.boolean(),
  slots: z.array(z.string()).nullish(),
  email: z.string().optional(),
  account_id: z.string().optional(),
  kind: z.string().optional(),
  plan: z.string().optional(),
});
export type Account = z.infer<typeof accountSchema>;

export const windowSchema = z.object({
  group: z.string(),
  label: z.string(),
  remaining_percent: z.number().optional(),
  resets_at: z.string().optional(),
});
export type AiswWindow = z.infer<typeof windowSchema>;

/** `aisw --json usage` result. */
export const usageResultSchema = z.object({
  provider: z.enum(AISW_PROVIDERS),
  name: z.string(),
  active: z.boolean(),
  email: z.string().optional(),
  plan: z.string().optional(),
  windows: z.array(windowSchema).nullish(),
  notes: z.array(z.string()).nullish(),
  error: z.string().optional(),
});
export type UsageResult = z.infer<typeof usageResultSchema>;

export const cachedUsageSchema = z.object({
  result: usageResultSchema,
  fetchedAt: z.string(),
});
export type CachedUsage = z.infer<typeof cachedUsageSchema>;

export const doctorCheckSchema = z.object({
  provider: z.string(),
  binary: z.string(),
  warnings: z.array(z.string()),
});

export const snapshotSchema = z.object({
  /** Set when the aisw CLI could not be run at all (e.g. not installed). */
  error: z.string().optional(),
  accounts: z.array(accountSchema),
  /** Keyed by "<provider>/<name>". */
  usage: z.record(z.string(), cachedUsageSchema),
  checks: z.array(doctorCheckSchema),
  /** "<provider>/<name>" currently being queried, null when idle. */
  refreshing: z.string().nullable(),
  refreshQueue: z.array(z.string()),
  /** Whether aisw has taken over from Paseo's built-in usage ("Check usage" off). */
  nativeUsage: z.object({ replaced: z.boolean(), error: z.string().optional() }).optional(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const targetSchema = z.object({ provider: z.enum(AISW_PROVIDERS), name: z.string().min(1) });
export type Target = z.infer<typeof targetSchema>;

export const snapshotRpc = defineRpc({
  name: "aisw.snapshot",
  input: z.object({}),
  output: snapshotSchema,
});

/** Queues quota checks (sequential, via the official CLIs) and returns at once. */
export const refreshUsageRpc = defineRpc({
  name: "aisw.refresh-usage",
  input: z.object({ targets: z.array(targetSchema).optional() }),
  output: z.object({ queued: z.array(z.string()) }),
});

export const useAccountRpc = defineRpc({
  name: "aisw.use",
  input: targetSchema,
  output: z.object({ account: accountSchema }),
});

export function targetKey(t: { provider: string; name: string }): string {
  return `${t.provider}/${t.name}`;
}

/** Account names accepted by aisw (internal/store.ValidateName). */
export const ACCOUNT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Official sign-in options, in the order the official CLIs show them. */
export const LOGIN_METHODS = {
  agy: ["agy-google", "agy-api-key", "agy-agent-platform"],
  codex: ["codex-chatgpt", "codex-device", "codex-api-key"],
} as const;
export const loginMethodSchema = z.enum([...LOGIN_METHODS.agy, ...LOGIN_METHODS.codex]);
export type LoginMethod = z.infer<typeof loginMethodSchema>;
/** Options whose credentials live outside the CLI's login files, so aisw cannot switch them. */
export const UNSUPPORTED_METHODS: readonly LoginMethod[] = ["agy-api-key", "agy-agent-platform"];

/** An in-plugin sign-in run by the official CLI in an isolated home (via `aisw <provider> add`). */
export const loginStateSchema = z.object({
  id: z.string(),
  provider: z.enum(AISW_PROVIDERS),
  method: loginMethodSchema,
  /** Temporary name while signing in; the final (auto or user-chosen) name afterwards. */
  name: z.string(),
  status: z.enum(["running", "saving", "succeeded", "failed", "cancelled"]),
  /** Official CLI output (ANSI stripped), for the "show details" view. */
  output: z.string(),
  /** Sign-in link printed by the official CLI. */
  url: z.string().optional(),
  /** Codex device code to enter on the sign-in page. */
  code: z.string().optional(),
  /** agy is waiting for the authorization code (or landing URL). */
  needsCode: z.boolean(),
  /** codex browser sign-in: the callback page URL can be pasted when the browser is elsewhere. */
  needsCallback: z.boolean(),
  /** codex API key sign-in is waiting for the key. */
  needsSecret: z.boolean(),
  /** The new login is the same account as this saved one. */
  duplicateOf: z.string().optional(),
  error: z.string().optional(),
});
export type LoginState = z.infer<typeof loginStateSchema>;

export const loginStartRpc = defineRpc({ name: "aisw.login-start", input: z.object({ method: loginMethodSchema }), output: loginStateSchema });
export const loginStatusRpc = defineRpc({ name: "aisw.login-status", input: z.object({ id: z.string() }), output: loginStateSchema });
export const loginInputRpc = defineRpc({
  name: "aisw.login-input",
  input: z.object({ id: z.string(), text: z.string().min(1).max(8192) }),
  output: loginStateSchema,
});
export const loginCancelRpc = defineRpc({ name: "aisw.login-cancel", input: z.object({ id: z.string() }), output: loginStateSchema });

export const renameRpc = defineRpc({
  name: "aisw.rename",
  input: z.object({ provider: z.enum(AISW_PROVIDERS), from: z.string().min(1), to: z.string().regex(ACCOUNT_NAME_RE) }),
  output: z.object({ ok: z.boolean() }),
});
export const removeRpc = defineRpc({
  name: "aisw.remove",
  input: targetSchema,
  output: z.object({ ok: z.boolean() }),
});

/** Which daemon this plugin instance runs on (Paseo server id), for the host picker. */
export const identityRpc = defineRpc({
  name: "aisw.identity",
  input: z.object({}),
  output: z.object({ serverId: z.string().optional(), hostname: z.string() }),
});

/**
 * One RPC call delivered through a subscription: lets the window opened from one host's
 * installation talk to the aisw installation of another host (client.subscribe is bound to the
 * installation's own host). The handler pushes exactly one result event, then closes.
 */
export const callSubscription = defineSubscription({
  name: "aisw.call",
  input: z.object({ method: z.string(), input: z.unknown() }),
  event: z.object({ ok: z.boolean(), result: z.unknown().optional(), error: z.string().optional() }),
});
