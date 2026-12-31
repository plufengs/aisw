import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useHostApi } from "./api";
import { Icon, ProviderIcon, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";
import {
  ACCOUNT_NAME_RE,
  AISW_PROVIDERS,
  PASEO_PROVIDER,
  PROVIDER_TITLE,
  LOGIN_METHODS,
  UNSUPPORTED_METHODS,
  loginCancelRpc,
  loginInputRpc,
  loginStartRpc,
  loginStatusRpc,
  refreshUsageRpc,
  removeRpc,
  renameRpc,
  snapshotRpc,
  targetKey,
  useAccountRpc,
  type Account,
  type AiswProvider,
  type CachedUsage,
  type LoginMethod,
  type LoginState,
  type Snapshot,
} from "../shared/contracts";
import { CREDITS_PIN, creditsOf, pinKey, sortWindows, windowLong, windowShort } from "../shared/format";
import { aiswDeviceSettings, aiswSettings } from "../shared/settings";
import { messages } from "./i18n";

type T = ReturnType<typeof useTranslation<typeof messages.resources.en>>["t"];

/** Snapshot query key, per host (the window can show any host running aisw). */
export const snapshotKey = (serverId: string) => ["aisw", serverId, "snapshot"] as const;

/** Shared snapshot query; polls fast while checks are running. */
export function useSnapshot(idleMs = 15000) {
  const { serverId, call } = useHostApi();
  return useQuery({
    queryKey: snapshotKey(serverId),
    queryFn: () => call(snapshotRpc, {}),
    refetchInterval: (q) => {
      const d = q.state.data as Snapshot | undefined;
      return d && (d.refreshing || d.refreshQueue.length) ? 2000 : idleMs;
    },
  });
}

function relTime(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return iso;
  const m = Math.round(Math.abs(ms) / 60000);
  const text = m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
  return ms >= 0 ? text : `${text} ago`;
}

export type Display = "used" | "remaining";

export function useDisplay(): Display {
  const settings = useSettings(aiswSettings);
  return settings.status === "ready" ? settings.values.display : "used";
}

/** Formats a remaining percent in the chosen display mode. */
export function fmtPct(remaining: number | undefined | null, display: Display): string {
  if (remaining == null) return "-";
  return `${Math.round(display === "used" ? 100 - remaining : remaining)}%`;
}

/** Sidebar pins of this device: null = not chosen yet (everything shown). */
export function usePins() {
  const settings = useSettings(aiswDeviceSettings);
  const pins = settings.status === "ready" ? settings.values.pins : null;
  const isPinned = (key: string) => pins == null || pins.includes(key);
  const toggle = (key: string, allKeys: string[]) => {
    if (settings.status !== "ready") return;
    // First choice starts from "everything shown", so one tap unpins just that item.
    const base = pins ?? allKeys;
    const next = base.includes(key) ? base.filter((k) => k !== key) : [...base, key];
    void settings.save({ ...settings.values, pins: next }, settings.revision);
  };
  return { isPinned, toggle };
}
type Pins = ReturnType<typeof usePins> & { allKeys: string[] };

/** Tracks whether the user has acknowledged the first-time switch safety warning on this device. */
function useSwitchRiskAck() {
  const settings = useSettings(aiswDeviceSettings);
  const [ackLocal, setAckLocal] = useState(false);
  const acknowledged = ackLocal || (settings.status === "ready" && settings.values.switchRiskAck);
  const acknowledge = () => {
    setAckLocal(true);
    if (settings.status === "ready" && !settings.values.switchRiskAck) {
      void settings.save({ ...settings.values, switchRiskAck: true }, settings.revision);
    }
  };
  return { acknowledged, acknowledge };
}

function useStyles(theme: PluginTheme, compact: boolean) {
  return useMemo(() => {
    const c = theme.colors;
    const mono = { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" };
    return {
      c,
      /** Phone-width layout: rows stack instead of using fixed columns. */
      narrow: compact,
      content: { padding: compact ? 12 : 20, paddingBottom: compact ? 12 : 20, gap: 14 },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 10 },
      section: { backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 12, overflow: "hidden" as const },
      sectionHead: { flexDirection: "row" as const, alignItems: "center" as const, gap: 10, paddingHorizontal: 14, paddingVertical: 11 },
      card: { backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 12, padding: 16, gap: 12 },
      h1: { color: c.foreground, fontSize: 18, fontWeight: "600" as const },
      h2: { color: c.foreground, fontSize: 15, fontWeight: "600" as const },
      name: { color: c.foreground, fontSize: 14, fontWeight: "600" as const },
      text: { color: c.foreground, fontSize: 14 },
      small: { color: c.foreground, fontSize: 13 },
      muted: { color: c.foregroundMuted, fontSize: 13 },
      tiny: { color: c.foregroundMuted, fontSize: 12 },
      sub: { color: c.foregroundMuted, fontSize: 12, fontWeight: "600" as const },
      danger: { color: c.statusDanger, fontSize: 13 },
      warn: { color: c.statusWarning, fontSize: 13 },
      mono: { ...mono, color: c.foreground, fontSize: 13 },
      choice: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 10,
        padding: 14,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface0,
      },
      codeBox: { backgroundColor: c.surface0, borderColor: c.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
      bigCode: { ...mono, color: c.foreground, fontSize: 20, fontWeight: "600" as const, letterSpacing: 2 },
      account: (live: boolean) => ({
        borderTopColor: c.border,
        borderTopWidth: 1,
        paddingHorizontal: 14,
        paddingVertical: 10,
        gap: 6,
        backgroundColor: live ? c.surface2 : "transparent",
      }),
      confirm: { flexDirection: "row" as const, alignItems: "center" as const, gap: 10, padding: 10, borderRadius: 8, backgroundColor: c.surface0, borderColor: c.border, borderWidth: 1 },
      riskConfirm: { gap: 8, padding: 12, borderRadius: 10, backgroundColor: c.surface0, borderColor: c.statusWarning, borderWidth: 1 },
      dot: (live: boolean) => ({ width: 8, height: 8, borderRadius: 4, backgroundColor: live ? c.statusSuccess : c.border }),
      badge: { backgroundColor: c.accent, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
      badgeText: { color: c.accentForeground, fontSize: 12, fontWeight: "600" as const },
      plan: { borderColor: c.border, borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 },
      button: { backgroundColor: c.accent, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 7 },
      buttonText: { color: c.accentForeground, fontSize: 13, fontWeight: "600" as const },
      ghost: { borderColor: c.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 5 },
      ghostText: { color: c.foreground, fontSize: 13 },
      bar: (w: number | "flex") => ({
        height: 6,
        borderRadius: 3,
        backgroundColor: c.border,
        overflow: "hidden" as const,
        ...(w === "flex" ? { flex: 1 } : { width: w }),
      }),
      input: {
        color: c.foreground,
        fontSize: 14,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        minWidth: 160,
        flex: 1,
      },
      chip: (active: boolean) => ({
        borderColor: active ? c.accent : c.border,
        backgroundColor: active ? c.accent : "transparent",
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 12,
        paddingVertical: 7,
      }),
      chipText: (active: boolean) => ({ color: active ? c.accentForeground : c.foreground, fontSize: 13 }),
      tone: (remaining: number | undefined | null) =>
        remaining == null ? c.foregroundMuted : remaining <= 10 ? c.statusDanger : remaining <= 30 ? c.statusWarning : c.statusSuccess,
    };
  }, [theme, compact]);
}
type Styles = ReturnType<typeof useStyles>;

function Button({ s, label, onPress, ghost, disabled }: { s: Styles; label: string; onPress(): void; ghost?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[ghost ? s.ghost : s.button, disabled ? { opacity: 0.5 } : null]}
    >
      <Text style={ghost ? s.ghostText : s.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Bar({ s, pct, tonePct, width }: { s: Styles; pct: number | undefined; tonePct?: number; width: number | "flex" }) {
  return (
    <View style={s.bar(width)}>
      <View style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%`, height: 5, backgroundColor: s.tone(tonePct ?? pct) }} />
    </View>
  );
}

/** Inline quota values for one account row: "G5h 2%  Gwk 6%  C5h 24%  Cwk 21%". */
function QuotaInline({ s, a, entry, display }: { s: Styles; a: Account; entry: CachedUsage; display: Display }) {
  return (
    <View style={[s.row, s.narrow ? { flexWrap: "wrap", columnGap: 12, rowGap: 2 } : { gap: 7, flexShrink: 0 }]}>
      {sortWindows(entry.result.windows ?? []).map((w) => (
        <View key={`${w.group}/${w.label}`} style={[s.row, { gap: 2 }]}>
          <Text style={s.tiny}>{windowShort(a.provider, w)}</Text>
          <Text style={[s.small, { color: s.tone(w.remaining_percent), fontVariant: ["tabular-nums"] }]}>
            {fmtPct(w.remaining_percent, display)}
          </Text>
        </View>
      ))}
    </View>
  );
}

function PinButton({ s, t, pinned, onPress }: { s: Styles; t: T; pinned: boolean; onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={pinned ? t("unpin") : t("pin")} onPress={onPress} style={{ padding: 2 }}>
      <Icon name="Pin" size={15} color={pinned ? s.c.foreground : s.c.border} />
    </Pressable>
  );
}

function QuotaDetails({ s, t, a, entry, now, onCheck, onRename, checking, renaming, display, pins }: {
  s: Styles;
  t: T;
  display: Display;
  a: Account;
  entry: CachedUsage | undefined;
  now: number;
  onCheck(): void;
  onRename(to: string): Promise<void>;
  checking: boolean;
  renaming: boolean;
  /** Live account only: pins choose what the sidebar summary shows. */
  pins?: Pins;
}) {
  const credits = creditsOf(entry?.result.notes);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(a.name);
  const nameOk = ACCOUNT_NAME_RE.test(draftName);
  return (
    <View style={{ gap: s.narrow ? 12 : 8, paddingTop: 6, paddingLeft: s.narrow ? 0 : 18 }}>
      {sortWindows(entry?.result.windows ?? []).map((w) => {
        const key = pinKey(a.provider, w);
        const used = display === "used" && w.remaining_percent != null ? 100 - w.remaining_percent : w.remaining_percent;
        const pctText =
          w.remaining_percent == null ? "-" : t(display === "used" ? "used" : "remaining", { pct: fmtPct(w.remaining_percent, display) });
        if (s.narrow)
          return (
            <View key={key} style={{ gap: 5 }}>
              <View style={s.row}>
                <Text style={[s.small, { flex: 1 }]} numberOfLines={1}>
                  {windowLong(a.provider, w)}
                </Text>
                <Text style={[s.small, { fontVariant: ["tabular-nums"] }]}>{pctText}</Text>
                {pins ? <PinButton s={s} t={t} pinned={pins.isPinned(key)} onPress={() => pins.toggle(key, pins.allKeys)} /> : null}
              </View>
              <Bar s={s} pct={used} tonePct={w.remaining_percent} width="flex" />
              {w.resets_at ? <Text style={s.tiny}>{t("resetsIn", { time: relTime(w.resets_at, now) })}</Text> : null}
            </View>
          );
        return (
          <View key={key} style={s.row}>
            <Text style={[s.muted, { width: 190 }]} numberOfLines={1}>
              {windowLong(a.provider, w)}
            </Text>
            <Bar s={s} pct={display === "used" && w.remaining_percent != null ? 100 - w.remaining_percent : w.remaining_percent} tonePct={w.remaining_percent} width="flex" />
            <Text style={[s.small, { width: 86, textAlign: "right" }]}>
              {w.remaining_percent == null
                ? "-"
                : t(display === "used" ? "used" : "remaining", { pct: fmtPct(w.remaining_percent, display) })}
            </Text>
            <Text style={[s.tiny, { width: 130 }]} numberOfLines={1}>
              {w.resets_at ? t("resetsIn", { time: relTime(w.resets_at, now) }) : ""}
            </Text>
            {pins ? <PinButton s={s} t={t} pinned={pins.isPinned(key)} onPress={() => pins.toggle(key, pins.allKeys)} /> : null}
          </View>
        );
      })}
      {credits != null ? (
        <View style={s.row}>
          <Text style={[s.muted, { flex: 1 }]}>{t("credits")}</Text>
          <Text style={s.small}>{t("creditsLeft", { n: credits.toLocaleString(undefined, { maximumFractionDigits: 2 }) })}</Text>
          {pins ? <PinButton s={s} t={t} pinned={pins.isPinned(CREDITS_PIN)} onPress={() => pins.toggle(CREDITS_PIN, pins.allKeys)} /> : null}
        </View>
      ) : null}
      {(entry?.result.notes ?? [])
        .filter((n) => !/^credits balance:/i.test(n))
        .map((n) => (
          <Text key={n} style={s.tiny}>
            {n}
          </Text>
        ))}
      <View style={[s.row, { justifyContent: "space-between", flexWrap: "wrap" }]}>
        <Text style={s.tiny}>{entry ? t("lastChecked", { when: relTime(entry.fetchedAt, now) }) : t("neverChecked")}</Text>
        <View style={s.row}>
          {!editingName ? (
            <Button
              s={s}
              ghost
              label={t("renameAction")}
              onPress={() => {
                setDraftName(a.name);
                setEditingName(true);
              }}
              disabled={renaming || checking}
            />
          ) : null}
          <Button s={s} ghost label={t("checkOne")} onPress={onCheck} disabled={checking} />
        </View>
      </View>
      {editingName ? (
        <View style={{ gap: 6 }}>
          <View style={[s.row, s.narrow ? { flexWrap: "wrap" } : null]}>
            <TextInput
              accessibilityLabel={t("accountName")}
              value={draftName}
              onChangeText={(v: string) => setDraftName(v.trim())}
              autoCapitalize="none"
              autoCorrect={false}
              style={s.input}
            />
            <Button s={s} ghost label={t("cancel")} onPress={() => setEditingName(false)} disabled={renaming} />
            <Button
              s={s}
              label={t("rename")}
              disabled={!nameOk || draftName === a.name || renaming}
              onPress={() => {
                void onRename(draftName).then(() => setEditingName(false));
              }}
            />
          </View>
          {draftName && !nameOk ? <Text style={s.danger}>{t("nameInvalid")}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

function AccountRow(props: {
  s: Styles;
  t: T;
  a: Account;
  entry?: CachedUsage;
  now: number;
  display: Display;
  switching: boolean;
  checking: boolean;
  renaming: boolean;
  switchRiskAck: boolean;
  pins?: Pins;
  onAckSwitchRisk(): void;
  onUse(): void;
  onCheck(): void;
  onRename(to: string): Promise<void>;
}) {
  const { s, t, a, entry, now, display, switching, checking, renaming, switchRiskAck, onAckSwitchRisk, onUse } = props;
  const [open, setOpen] = useState(a.active);
  const [confirming, setConfirming] = useState(false);
  const hasQuota = !!entry && !entry.result.error && (entry.result.windows ?? []).length > 0;
  const action = a.active ? (
    <View style={s.badge}>
      <Text style={s.badgeText}>{t("live")}</Text>
    </View>
  ) : (
    <Button s={s} label={t("use")} onPress={() => setConfirming(true)} disabled={switching || confirming} ghost />
  );
  const head = s.narrow ? (
    <View style={{ gap: 4 }}>
      <View style={s.row}>
        <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} style={[s.row, { flex: 1, minWidth: 0 }]}>
          <View style={s.dot(a.active)} />
          <Text style={s.name} numberOfLines={1}>
            {a.name}
          </Text>
          {a.plan ? (
            <View style={s.plan}>
              <Text style={s.tiny}>{a.plan}</Text>
            </View>
          ) : null}
          {checking ? <Text style={s.tiny}>…</Text> : null}
        </Pressable>
        {action}
      </View>
      <Pressable onPress={() => setOpen(!open)} style={{ paddingLeft: 18, gap: 4 }}>
        {a.email ? (
          <Text style={s.tiny} numberOfLines={1}>
            {a.email}
          </Text>
        ) : null}
        {hasQuota && !open ? <QuotaInline s={s} a={a} entry={entry!} display={display} /> : null}
      </Pressable>
    </View>
  ) : null;
  return (
    <View style={s.account(a.active)}>
      {head ?? (
      <View style={s.row}>
        <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} style={[s.row, { flex: 1, minWidth: 0 }]}>
          <View style={s.dot(a.active)} />
          <Text style={s.name} numberOfLines={1}>
            {a.name}
          </Text>
          {a.plan ? (
            <View style={s.plan}>
              <Text style={s.tiny}>{a.plan}</Text>
            </View>
          ) : null}
          <Text style={[s.tiny, { flex: 1, minWidth: 0 }]} numberOfLines={1}>
            {a.email ?? ""}
          </Text>
          {checking ? <Text style={s.tiny}>…</Text> : null}
          {hasQuota ? <QuotaInline s={s} a={a} entry={entry!} display={display} /> : null}
          {!entry && !checking ? <Text style={s.tiny}>—</Text> : null}
        </Pressable>
        {action}
      </View>
      )}
      {entry?.result.error ? (
        <Pressable onPress={() => setOpen(!open)} style={{ paddingLeft: 18 }}>
          <Text style={s.danger} numberOfLines={open ? undefined : 1}>
            {entry.result.error}
          </Text>
        </Pressable>
      ) : null}
      {confirming ? (
        !switchRiskAck ? (
          <View style={[s.riskConfirm, s.narrow ? null : { marginLeft: 18 }]}>
            <View style={s.row}>
              <Icon name="TriangleAlert" size={16} color={s.c.statusWarning} />
              <Text style={[s.name, { color: s.c.statusWarning, flex: 1 }]}>{t("switchFirstTitle")}</Text>
            </View>
            <Text style={s.small}>{t("switchFirstBody", { name: a.name, provider: PROVIDER_TITLE[a.provider] })}</Text>
            <Text style={s.tiny}>{t("switchFirstWhy")}</Text>
            <View style={[s.row, { justifyContent: "flex-end", flexWrap: "wrap" }]}>
              <Button s={s} ghost label={t("cancel")} onPress={() => setConfirming(false)} />
              <Button
                s={s}
                label={t("switchFirstConfirm")}
                onPress={() => {
                  setConfirming(false);
                  onAckSwitchRisk();
                  onUse();
                }}
              />
            </View>
          </View>
        ) : (
          <View style={[s.confirm, s.narrow ? { flexDirection: "column", alignItems: "stretch" } : { marginLeft: 18 }]}>
            <Text style={[s.small, s.narrow ? null : { flex: 1 }]}>{t("switchBody", { name: a.name, provider: PROVIDER_TITLE[a.provider] })}</Text>
            <View style={[s.row, { justifyContent: "flex-end" }]}>
              <Button s={s} ghost label={t("cancel")} onPress={() => setConfirming(false)} />
              <Button
                s={s}
                label={t("switchConfirm")}
                onPress={() => {
                  setConfirming(false);
                  onUse();
                }}
              />
            </View>
          </View>
        )
      ) : null}
      {open ? (
        <QuotaDetails
          s={s}
          t={t}
          a={a}
          entry={entry}
          now={now}
          display={display}
          onCheck={props.onCheck}
          onRename={props.onRename}
          checking={checking}
          renaming={renaming}
          pins={a.active ? props.pins : undefined}
        />
      ) : null}
    </View>
  );
}

function CommandLine({ s, t, command }: { s: Styles; t: T; command: string }) {
  const toast = useToast();
  return (
    <View style={[s.row, s.codeBox]}>
      <Text selectable style={[s.mono, { flex: 1 }]}>
        {command}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t("copyCommand")} onPress={() => copyText(command).then(() => toast.show(t("copied"), { variant: "success" }))}>
        <Icon name="Copy" size={14} color={s.c.foregroundMuted} />
      </Pressable>
    </View>
  );
}

type MethodKey = `methods.${LoginMethod}` | `methods.${LoginMethod}-desc`;

/**
 * Add account, mirroring the official sign-in: choose the service, then one of its official sign-in
 * options, finish it (link / code / key), and the account is named automatically (editable).
 * Same as running `aisw <provider> add <name>` in a terminal.
 */
function AddAccount({ s, t, onDone }: { s: Styles; t: T; onDone(): void }) {
  const settings = useSettings(aiswSettings);
  const toast = useToast();
  const qc = useQueryClient();
  const { serverId, call } = useHostApi();
  const SNAPSHOT_KEY = snapshotKey(serverId);
  const start = (i: { method: LoginMethod }) => call(loginStartRpc, i);
  const status = (i: { id: string }) => call(loginStatusRpc, i);
  const input = (i: { id: string; text: string }) => call(loginInputRpc, i);
  const cancel = (i: { id: string }) => call(loginCancelRpc, i);
  const renameCall = (i: { provider: AiswProvider; from: string; to: string }) => call(renameRpc, i);
  const removeCall = (i: { provider: AiswProvider; name: string }) => call(removeRpc, i);
  const [provider, setProvider] = useState<AiswProvider | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [newName, setNewName] = useState("");
  const [details, setDetails] = useState(false);
  const [showCli, setShowCli] = useState(false);
  const [busy, setBusy] = useState(false);
  const aiswPath = (settings.status === "ready" && settings.values.aiswPath.trim()) || "aisw";
  const tm = (k: MethodKey) => t(k as never);

  const login = useQuery({
    queryKey: ["aisw", serverId, "login", sessionId],
    queryFn: () => status({ id: sessionId! }),
    enabled: !!sessionId,
    refetchInterval: (q) => {
      const d = q.state.data as LoginState | undefined;
      return !d || d.status === "running" || d.status === "saving" ? 1200 : false;
    },
  });
  const st = sessionId ? login.data : undefined;
  const running = st?.status === "running";
  const lastStatus = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (st?.status === "succeeded" && lastStatus.current !== "succeeded") {
      setNewName(st.name);
      void qc.invalidateQueries({ queryKey: SNAPSHOT_KEY });
    }
    lastStatus.current = st?.status;
  }, [st?.status, st?.name, qc]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const begin = (method: LoginMethod) =>
    run(async () => {
      const r = await start({ method });
      setAnswer("");
      setDetails(false);
      qc.setQueryData(["aisw", serverId, "login", r.id], r);
      setSessionId(r.id);
    });
  const submit = () => run(() => input({ id: st!.id, text: answer }).then(() => (setAnswer(""), login.refetch())));
  const restart = () => {
    setSessionId(null);
    setAnswer("");
  };
  const finish = () => {
    setSessionId(null);
    setProvider(null);
    onDone();
  };

  const copyButton = (label: string, value: string, done: string) => (
    <Button s={s} ghost label={label} onPress={() => copyText(value).then(() => toast.show(done, { variant: "success" }))} />
  );
  const answerBox = (placeholder: string, secure = false) => (
    <View style={[s.row, s.narrow ? { flexWrap: "wrap" } : null]}>
      <TextInput
        accessibilityLabel={placeholder}
        value={answer}
        onChangeText={setAnswer}
        placeholder={placeholder}
        placeholderTextColor={s.c.foregroundMuted}
        secureTextEntry={secure}
        autoCapitalize="none"
        autoCorrect={false}
        style={s.input}
      />
      <Button s={s} label={t("submit")} disabled={!answer.trim() || busy} onPress={submit} />
    </View>
  );

  let body: ReactNode;
  if (!st && !provider) {
    body = (
      <View style={{ gap: 10 }}>
        <Text style={s.muted}>{t("chooseProvider")}</Text>
        <View style={[s.row, { flexWrap: "wrap" }]}>
          {AISW_PROVIDERS.map((p) => (
            <Pressable key={p} accessibilityRole="button" onPress={() => setProvider(p)} style={[s.choice, { flexGrow: 1, flexBasis: 200 }]}>
              <ProviderIcon provider={PASEO_PROVIDER[p]} size={22} />
              <Text style={s.h2}>{PROVIDER_TITLE[p]}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    );
  } else if (!st && provider) {
    body = (
      <View style={{ gap: 10 }}>
        <View style={s.row}>
          <ProviderIcon provider={PASEO_PROVIDER[provider]} size={16} />
          <Text style={[s.name, { flex: 1 }]}>{t("chooseMethod")}</Text>
          <Button s={s} ghost label={t("back")} onPress={() => setProvider(null)} />
        </View>
        {LOGIN_METHODS[provider].map((m) => {
          const unsupported = UNSUPPORTED_METHODS.includes(m);
          return (
            <Pressable
              key={m}
              accessibilityRole="button"
              disabled={unsupported || busy}
              onPress={() => begin(m)}
              style={[s.choice, { flexDirection: "column", alignItems: "flex-start", gap: 4 }, unsupported ? { opacity: 0.5 } : null]}
            >
              <View style={s.row}>
                <Text style={s.name}>{tm(`methods.${m}`)}</Text>
                {unsupported ? (
                  <View style={s.plan}>
                    <Text style={s.tiny}>{t("notSupported")}</Text>
                  </View>
                ) : null}
              </View>
              <Text style={s.muted}>{tm(`methods.${m}-desc`)}</Text>
            </Pressable>
          );
        })}
      </View>
    );
  } else if (st) {
    const head = (
      <View style={s.row}>
        <ProviderIcon provider={PASEO_PROVIDER[st.provider]} size={16} />
        <Text style={[s.name, { flex: 1 }]}>{tm(`methods.${st.method}`)}</Text>
        {running ? <Button s={s} ghost label={t("cancel")} onPress={() => run(() => cancel({ id: st.id }).then(() => login.refetch()))} disabled={busy} /> : null}
      </View>
    );
    let step: ReactNode = null;
    if (running) {
      step = (
        <View style={{ gap: 10 }}>
          {!st.url && !st.needsSecret ? <Text style={s.muted}>{t("starting")}</Text> : null}
          {st.url ? (
            <View style={[s.row, { flexWrap: "wrap" }]}>
              <Button s={s} label={t("openLink")} onPress={() => void openExternalUrl(st.url!)} />
              {copyButton(t("copyLink"), st.url, t("linkCopied"))}
            </View>
          ) : null}
          {st.code ? (
            <View style={[s.row, { flexWrap: "wrap" }]}>
              <Text style={s.muted}>{t("oneTimeCode")}</Text>
              <Text selectable style={s.bigCode}>
                {st.code}
              </Text>
              {copyButton(t("copyCode"), st.code, t("codeCopied"))}
            </View>
          ) : null}
          {st.needsCode ? answerBox(t("pasteCode")) : null}
          {st.needsCallback ? (
            <View style={{ gap: 6 }}>
              <Text style={s.muted}>{t("waitingBrowser")}</Text>
              <Text style={s.tiny}>{t("callbackHint")}</Text>
              {answerBox(t("callbackPlaceholder"))}
            </View>
          ) : null}
          {st.method === "codex-device" && st.code ? <Text style={s.muted}>{t("waitingBrowser")}</Text> : null}
          {st.needsSecret ? (
            <View style={{ gap: 6 }}>
              {answerBox(t("apiKey"), true)}
              <Text style={s.tiny}>{t("apiKeyHint")}</Text>
            </View>
          ) : null}
        </View>
      );
    } else if (st.status === "saving") {
      step = <Text style={s.muted}>{t("saving")}</Text>;
    } else if (st.status === "succeeded") {
      const nameOk = ACCOUNT_NAME_RE.test(newName);
      step = (
        <View style={{ gap: 10 }}>
          <View style={[s.row, s.narrow ? { flexWrap: "wrap" } : null]}>
            <Icon name="CircleCheck" size={16} color={s.c.statusSuccess} />
            <Text style={s.text}>{t("savedAs")}</Text>
            <TextInput
              accessibilityLabel={t("accountName")}
              value={newName}
              onChangeText={(v: string) => setNewName(v.trim())}
              autoCapitalize="none"
              autoCorrect={false}
              style={s.input}
            />
            <Button
              s={s}
              ghost
              label={t("rename")}
              disabled={!nameOk || newName === st.name || busy}
              onPress={() =>
                run(async () => {
                  await renameCall({ provider: st.provider, from: st.name, to: newName });
                  toast.show(t("renamed", { name: newName }), { variant: "success" });
                  await login.refetch();
                  await qc.invalidateQueries({ queryKey: SNAPSHOT_KEY });
                })
              }
            />
          </View>
          {newName && !nameOk ? <Text style={s.danger}>{t("nameInvalid")}</Text> : null}
          {st.error ? <Text style={s.warn}>{st.error}</Text> : null}
          {st.duplicateOf ? (
            <View style={[s.row, { flexWrap: "wrap" }]}>
              <Text style={[s.warn, { flex: 1 }]}>{t("duplicate", { name: st.duplicateOf })}</Text>
              <Button
                s={s}
                ghost
                label={t("discard")}
                disabled={busy}
                onPress={() =>
                  run(async () => {
                    await removeCall({ provider: st.provider, name: st.name });
                    await qc.invalidateQueries({ queryKey: SNAPSHOT_KEY });
                    finish();
                  })
                }
              />
            </View>
          ) : null}
          <View style={[s.row, { justifyContent: "flex-end" }]}>
            <Button s={s} ghost label={t("addAnother")} onPress={() => (setSessionId(null), setProvider(null))} />
            <Button s={s} label={t("done")} onPress={finish} />
          </View>
        </View>
      );
    } else {
      step = (
        <View style={[s.row, { flexWrap: "wrap" }]}>
          <Text style={[s.danger, { flex: 1 }]}>{st.error}</Text>
          <Button s={s} label={t("tryAgain")} onPress={restart} />
        </View>
      );
    }
    body = (
      <View style={{ gap: 10 }}>
        {head}
        {step}
        <Pressable accessibilityRole="button" onPress={() => setDetails(!details)}>
          <Text style={s.tiny}>{details ? t("hideDetails") : t("showDetails")}</Text>
        </Pressable>
        {details ? (
          <Text selectable style={[s.mono, s.codeBox]}>
            {st.output.trim() || "…"}
          </Text>
        ) : null}
      </View>
    );
  }

  return (
    <View style={s.card}>
      <Text style={s.h2}>{t("addTitle")}</Text>
      {body}
      <View style={{ gap: 6, borderTopColor: s.c.border, borderTopWidth: 1, paddingTop: 10 }}>
        <Pressable accessibilityRole="button" onPress={() => setShowCli(!showCli)} style={s.row}>
          <Text style={[s.sub, { flex: 1 }]}>{t("cliTitle")}</Text>
          <Text style={s.tiny}>{showCli ? "▾" : "▸"}</Text>
        </Pressable>
        {showCli ? (
          <>
            <Text style={s.muted}>{t("cliInteractive")}</Text>
            <CommandLine s={s} t={t} command={`${aiswPath} agy add <name>`} />
            <Text style={s.muted}>{t("cliCodex")}</Text>
            <CommandLine s={s} t={t} command={`${aiswPath} codex add <name>`} />
            <CommandLine s={s} t={t} command={`${aiswPath} codex add <name> -- --device-auth`} />
            <Text style={s.tiny}>{t("cliNote")}</Text>
          </>
        ) : null}
      </View>
    </View>
  );
}

export interface AccountsViewProps {
  theme: PluginTheme;
  layout: { compact: boolean };
}

/** The AI accounts list, shown inside the floating window opened from the sidebar summary. */
export function AccountsView({ theme, layout }: AccountsViewProps) {
  const { t } = useTranslation(messages);
  const { width } = useWindowDimensions();
  const s = useStyles(theme, layout.compact || width < 640);
  const pinsApi = usePins();
  const switchRisk = useSwitchRiskAck();
  const toast = useToast();
  const qc = useQueryClient();
  const { serverId, call } = useHostApi();
  const SNAPSHOT_KEY = snapshotKey(serverId);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState(false);

  const snap = useSnapshot();
  const display = useDisplay();
  const refresh = useMutation({
    mutationFn: (targets?: { provider: AiswProvider; name: string }[]) => call(refreshUsageRpc, targets ? { targets } : {}),
    onSettled: () => qc.invalidateQueries({ queryKey: SNAPSHOT_KEY }),
  });
  const switchTo = useMutation({
    mutationFn: (a: Account) => call(useAccountRpc, { provider: a.provider, name: a.name }),
    onSuccess: ({ account }) => {
      toast.show(t("switched", { name: account.name, provider: PROVIDER_TITLE[account.provider] }), { variant: "success" });
    },
    onError: (e) => toast.error((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: SNAPSHOT_KEY }),
  });
  const renameAccount = useMutation({
    mutationFn: ({ a, to }: { a: Account; to: string }) => call(renameRpc, { provider: a.provider, from: a.name, to }),
    onSuccess: (_res, { to }) => {
      toast.show(t("renamed", { name: to }), { variant: "success" });
    },
    onError: (e) => toast.error((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: SNAPSHOT_KEY }),
  });

  const data = snap.data;
  const now = Date.now();
  const pending = new Set([...(data?.refreshQueue ?? []), ...(data?.refreshing ? [data.refreshing] : [])]);
  const busy = pending.size > 0;
  const warnings = (data?.checks ?? []).flatMap((c) => c.warnings.map((w) => `${c.provider}: ${w}`));
  const allKeys = AISW_PROVIDERS.flatMap((p) => {
    const live = data?.accounts.find((a) => a.provider === p && a.active);
    const e = live ? data?.usage[targetKey(live)] : undefined;
    return [...(e?.result.windows ?? []).map((w) => pinKey(p, w)), ...(creditsOf(e?.result.notes) != null ? [CREDITS_PIN] : [])];
  });
  const pins: Pins = { ...pinsApi, allKeys };

  return (
    <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={s.content}>
      <View style={[s.row, { justifyContent: "flex-end", flexWrap: "wrap" }]}>
        <View style={s.row}>
          {busy ? (
            <Text style={s.tiny} numberOfLines={1}>
              {data?.refreshing ? t("refreshing", { target: data.refreshing }) : ""}
              {data && data.refreshQueue.length ? ` · ${t("queued", { count: data.refreshQueue.length })}` : ""}
            </Text>
          ) : null}
          <Button s={s} label={t("refreshAll")} onPress={() => refresh.mutate(undefined)} disabled={busy || refresh.isPending} />
        </View>
      </View>

      {data?.error ? (
        <View style={s.card}>
          <Text style={s.h2}>{t("cliError")}</Text>
          <Text style={s.danger}>{data.error}</Text>
        </View>
      ) : null}
      {snap.error ? <Text style={s.danger}>{(snap.error as Error).message}</Text> : null}
      {warnings.length ? (
        <View style={s.card}>
          <Text style={s.h2}>{t("warnings")}</Text>
          {warnings.map((w) => (
            <Text key={w} style={s.warn}>
              {w}
            </Text>
          ))}
        </View>
      ) : null}

      {AISW_PROVIDERS.map((p) => {
        const accounts = (data?.accounts ?? [])
          .filter((a) => a.provider === p)
          .sort((x, y) => Number(y.active) - Number(x.active) || x.name.localeCompare(y.name));
        const isCollapsed = collapsed[p] ?? false;
        return (
          <View key={p} style={s.section}>
            <Pressable accessibilityRole="button" onPress={() => setCollapsed({ ...collapsed, [p]: !isCollapsed })} style={s.sectionHead}>
              <ProviderIcon provider={PASEO_PROVIDER[p]} size={17} />
              <Text style={s.h2}>{PROVIDER_TITLE[p]}</Text>
              <Text style={s.tiny}>{accounts.length}</Text>
              <View style={{ flex: 1 }} />
              <Text style={s.tiny}>{isCollapsed ? "▸" : "▾"}</Text>
            </Pressable>
            {!isCollapsed && accounts.length === 0 && data ? (
              <Text style={[s.muted, { paddingHorizontal: 12, paddingBottom: 10 }]}>{t("noAccounts", { provider: p })}</Text>
            ) : null}
            {!isCollapsed
              ? accounts.map((a) => (
                  <AccountRow
                    key={a.name}
                    s={s}
                    t={t}
                    a={a}
                    entry={data?.usage[targetKey(a)]}
                    now={now}
                    display={display}
                    switching={switchTo.isPending}
                    checking={pending.has(targetKey(a))}
                    renaming={renameAccount.isPending}
                    switchRiskAck={switchRisk.acknowledged}
                    pins={pins}
                    onAckSwitchRisk={switchRisk.acknowledge}
                    onUse={() => switchTo.mutate(a)}
                    onCheck={() => refresh.mutate([{ provider: a.provider, name: a.name }])}
                    onRename={async (to) => {
                      await renameAccount.mutateAsync({ a, to });
                    }}
                  />
                ))
              : null}
          </View>
        );
      })}

      <View style={s.row}>
        <Button s={s} ghost label={`${adding ? "−" : "+"} ${t("addAccount")}`} onPress={() => setAdding(!adding)} />
      </View>
      {adding ? <AddAccount s={s} t={t} onDone={() => setAdding(false)} /> : null}
      <Text style={s.tiny}>{t("safety")}</Text>
    </ScrollView>
  );
}
