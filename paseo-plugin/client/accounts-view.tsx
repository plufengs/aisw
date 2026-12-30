import type { PluginTheme } from "@getpaseo/plugin";
import { usePaseo, useRpc, useSettings, useTranslation, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { Icon, Modal, ProviderIcon, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  ACCOUNT_NAME_RE,
  AISW_PROVIDERS,
  PASEO_PROVIDER,
  PROVIDER_TITLE,
  refreshUsageRpc,
  snapshotRpc,
  targetKey,
  useAccountRpc,
  type Account,
  type AiswProvider,
  type AiswWindow,
  type CachedUsage,
  type Snapshot,
} from "../shared/contracts";
import { CREDITS_PIN, creditsOf, pinKey, sortWindows, windowLong, windowShort } from "../shared/format";
import { aiswDeviceSettings, aiswSettings } from "../shared/settings";
import { messages } from "./i18n";

type T = ReturnType<typeof useTranslation<typeof messages.resources.en>>["t"];

export const SNAPSHOT_KEY = ["aisw", "snapshot"] as const;

/** Shared snapshot query; polls fast while checks are running. */
export function useSnapshot(idleMs = 15000) {
  const call = useRpc(snapshotRpc);
  return useQuery({
    queryKey: SNAPSHOT_KEY,
    queryFn: () => call({}),
    refetchInterval: (q) => {
      const d = q.state.data as Snapshot | undefined;
      return d && (d.refreshing || d.refreshQueue.length) ? 2000 : idleMs;
    },
  });
}

export type Display = "used" | "remaining";

export function useDisplay(): Display {
  const settings = useSettings(aiswSettings);
  return settings.status === "ready" ? settings.values.display : "used";
}

/** Sidebar pins of this device: null = not chosen yet (everything shown). */
export function usePins() {
  const settings = useSettings(aiswDeviceSettings);
  const pins = settings.status === "ready" ? settings.values.pins : null;
  const isPinned = (key: string) => pins == null || pins.includes(key);
  const toggle = (key: string, allKeys: string[]) => {
    if (settings.status !== "ready") return;
    // First choice: start from "everything shown" so one tap unpins just that window.
    const base = pins ?? allKeys;
    const next = base.includes(key) ? base.filter((k) => k !== key) : [...base, key];
    void settings.save({ ...settings.values, pins: next }, settings.revision);
  };
  return { pins, isPinned, toggle };
}

/** Formats a remaining percent in the chosen display mode. */
export function fmtPct(remaining: number | undefined | null, display: Display): string {
  if (remaining == null) return "-";
  return `${Math.round(display === "used" ? 100 - remaining : remaining)}%`;
}

function relTime(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return iso;
  const m = Math.round(Math.abs(ms) / 60000);
  const text = m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
  return ms >= 0 ? text : `${text} ago`;
}

function clock(iso: string, now: number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.getTime() - now > 20 * 3600_000
    ? `${d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}, ${time}`
    : time;
}

function useStyles(theme: PluginTheme, compact: boolean) {
  return useMemo(() => {
    const c = theme.colors;
    return {
      c,
      screen: { flex: 1, backgroundColor: c.surface0 },
      content: { padding: compact ? 14 : 20, gap: 12, maxWidth: 920, width: "100%" as const, alignSelf: "center" as const },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      card: { backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 10, padding: 14, gap: 12 },
      h1: { color: c.foreground, fontSize: 16, fontWeight: "600" as const },
      h2: { color: c.foreground, fontSize: 14, fontWeight: "600" as const },
      label: { color: c.foreground, fontSize: 13, fontWeight: "500" as const },
      name: { color: c.foreground, fontSize: 13, fontWeight: "600" as const },
      text: { color: c.foreground, fontSize: 13 },
      small: { color: c.foreground, fontSize: 12 },
      muted: { color: c.foregroundMuted, fontSize: 12 },
      tiny: { color: c.foregroundMuted, fontSize: 11 },
      danger: { color: c.statusDanger, fontSize: 12 },
      warn: { color: c.statusWarning, fontSize: 12 },
      sub: { color: c.foregroundMuted, fontSize: 11, fontWeight: "600" as const, letterSpacing: 0.3 },
      other: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8, paddingVertical: 5 },
      dot: (live: boolean) => ({ width: 7, height: 7, borderRadius: 4, backgroundColor: live ? c.statusSuccess : c.border }),
      plan: { backgroundColor: c.surface2, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 },
      button: { backgroundColor: c.accent, borderRadius: 7, paddingHorizontal: 10, paddingVertical: 4 },
      buttonText: { color: c.accentForeground, fontSize: 12, fontWeight: "500" as const },
      ghost: { borderColor: c.border, borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 },
      ghostText: { color: c.foreground, fontSize: 12 },
      iconButton: { padding: 4, borderRadius: 6 },
      bar: { height: 5, borderRadius: 3, backgroundColor: c.surface2, overflow: "hidden" as const },
      input: {
        color: c.foreground,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 7,
        paddingHorizontal: 10,
        paddingVertical: 5,
        minWidth: 140,
        flex: 1,
      },
      chip: (active: boolean) => ({
        borderColor: active ? c.accent : c.border,
        backgroundColor: active ? c.accent : "transparent",
        borderWidth: 1,
        borderRadius: 7,
        paddingHorizontal: 9,
        paddingVertical: 4,
      }),
      chipText: (active: boolean) => ({ color: active ? c.accentForeground : c.foreground, fontSize: 12 }),
      /** Bar/number color from the remaining percent, like Paseo's usage tones. */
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

function IconButton({ s, name, label, onPress, disabled, color }: { s: Styles; name: string; label: string; onPress(): void; disabled?: boolean; color?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={[s.iconButton, disabled ? { opacity: 0.4 } : null]}>
      <Icon name={name} size={15} color={color ?? s.c.foregroundMuted} />
    </Pressable>
  );
}

function PinButton({ s, t, pinned, onPress }: { s: Styles; t: T; pinned: boolean; onPress(): void }) {
  return (
    <IconButton s={s} name="Pin" label={pinned ? t("unpin") : t("pin")} onPress={onPress} color={pinned ? s.c.foreground : s.c.border} />
  );
}

/** One quota window in the style of Paseo's usage panel. */
function WindowRow({ s, t, provider, w, display, now, pin }: {
  s: Styles;
  t: T;
  provider: AiswProvider;
  w: AiswWindow;
  display: Display;
  now: number;
  pin?: { pinned: boolean; onToggle(): void };
}) {
  const pct = w.remaining_percent;
  const shown = display === "used" && pct != null ? 100 - pct : pct;
  return (
    <View style={{ gap: 4 }}>
      <View style={s.row}>
        <Text style={[s.label, { flex: 1 }]} numberOfLines={1}>
          {windowLong(provider, w)}
        </Text>
        <Text style={[s.small, { fontVariant: ["tabular-nums"] }]}>
          {pct == null ? "-" : t(display === "used" ? "used" : "remaining", { pct: fmtPct(pct, display) })}
        </Text>
        {pin ? <PinButton s={s} t={t} pinned={pin.pinned} onPress={pin.onToggle} /> : null}
      </View>
      <View style={[s.bar, pin ? { marginRight: 27 } : null]}>
        <View style={{ width: `${Math.max(0, Math.min(100, shown ?? 0))}%`, height: 5, backgroundColor: s.tone(pct) }} />
      </View>
      {w.resets_at ? (
        <Text style={s.tiny}>
          {t("resetsIn", { time: relTime(w.resets_at, now) })} · {clock(w.resets_at, now)}
        </Text>
      ) : null}
    </View>
  );
}

function Windows({ s, t, a, entry, display, now, pins }: {
  s: Styles;
  t: T;
  a: Account;
  entry: CachedUsage | undefined;
  display: Display;
  now: number;
  /** Present for the live account: pin toggles for the sidebar summary. */
  pins?: ReturnType<typeof usePins> & { allKeys: string[] };
}) {
  const windows = sortWindows(entry?.result.windows ?? []);
  const credits = creditsOf(entry?.result.notes);
  return (
    <View style={{ gap: 12 }}>
      {windows.map((w) => {
        const key = pinKey(a.provider, w);
        return (
          <WindowRow
            key={key}
            s={s}
            t={t}
            provider={a.provider}
            w={w}
            display={display}
            now={now}
            pin={pins ? { pinned: pins.isPinned(key), onToggle: () => pins.toggle(key, pins.allKeys) } : undefined}
          />
        );
      })}
      {credits != null ? (
        <View style={s.row}>
          <Text style={[s.label, { flex: 1 }]}>{t("credits")}</Text>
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
    </View>
  );
}

/** Compact line for a non-live account; expands to its windows. */
function OtherAccount({ s, t, a, entry, display, now, checking, switching, onUse, onCheck }: {
  s: Styles;
  t: T;
  a: Account;
  entry?: CachedUsage;
  display: Display;
  now: number;
  checking: boolean;
  switching: boolean;
  onUse(): void;
  onCheck(): void;
}) {
  const [open, setOpen] = useState(false);
  const windows = sortWindows(entry?.result.windows ?? []);
  return (
    <View>
      <View style={s.other}>
        <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} style={[s.row, { flex: 1, minWidth: 0 }]}>
          <View style={s.dot(false)} />
          <Text style={s.name}>{a.name}</Text>
          <Text style={[s.tiny, { flex: 1, minWidth: 0 }]} numberOfLines={1}>
            {a.email ?? ""}
          </Text>
          {checking ? <Text style={s.tiny}>…</Text> : null}
          {entry?.result.error ? <Icon name="TriangleAlert" size={13} color={s.c.statusDanger} /> : null}
          {!entry?.result.error
            ? windows.map((w) => (
                <View key={pinKey(a.provider, w)} style={[s.row, { gap: 2 }]}>
                  <Text style={s.tiny}>{windowShort(a.provider, w)}</Text>
                  <Text style={[s.tiny, { color: s.tone(w.remaining_percent), fontVariant: ["tabular-nums"] }]}>
                    {fmtPct(w.remaining_percent, display)}
                  </Text>
                </View>
              ))
            : null}
        </Pressable>
        <IconButton s={s} name="RefreshCw" label={t("checkAccount", { name: a.name })} onPress={onCheck} disabled={checking} />
        <Button s={s} ghost label={t("use")} onPress={onUse} disabled={switching} />
      </View>
      {open ? (
        <View style={{ paddingLeft: 15, paddingBottom: 6, gap: 8 }}>
          {entry?.result.error ? <Text style={s.danger}>{entry.result.error}</Text> : null}
          {entry ? (
            <Windows s={s} t={t} a={a} entry={entry} display={display} now={now} />
          ) : (
            <Text style={s.tiny}>{t("neverChecked")}</Text>
          )}
          {entry ? <Text style={s.tiny}>{t("lastChecked", { when: relTime(entry.fetchedAt, now) })}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

/** One provider: the live account in Paseo's usage style, the other accounts below. */
function ProviderCard({ s, t, provider, data, display, now, pending, switching, onUse, onCheck }: {
  s: Styles;
  t: T;
  provider: AiswProvider;
  data: Snapshot | undefined;
  display: Display;
  now: number;
  pending: Set<string>;
  switching: boolean;
  onUse(a: Account): void;
  onCheck(a: Account): void;
}) {
  const pins = usePins();
  const accounts = (data?.accounts ?? []).filter((a) => a.provider === provider).sort((x, y) => x.name.localeCompare(y.name));
  const live = accounts.find((a) => a.active);
  const others = accounts.filter((a) => !a.active);
  const liveEntry = live ? data?.usage[targetKey(live)] : undefined;
  const allKeys = AISW_PROVIDERS.flatMap((p) => {
    const l = data?.accounts.find((a) => a.provider === p && a.active);
    const e = l ? data?.usage[targetKey(l)] : undefined;
    return [...(e?.result.windows ?? []).map((w) => pinKey(p, w)), ...(creditsOf(e?.result.notes) != null ? [CREDITS_PIN] : [])];
  });
  if (data && accounts.length === 0) return null;
  return (
    <View style={s.card}>
      <View style={s.row}>
        <ProviderIcon provider={PASEO_PROVIDER[provider]} size={16} />
        <Text style={s.h2}>{PROVIDER_TITLE[provider]}</Text>
        {live ? <Text style={s.name}>· {live.name}</Text> : null}
        {live?.plan ? (
          <View style={s.plan}>
            <Text style={s.tiny}>{live.plan}</Text>
          </View>
        ) : null}
        <View style={{ flex: 1 }} />
        {live ? (
          <IconButton s={s} name="RefreshCw" label={t("checkAccount", { name: live.name })} onPress={() => onCheck(live)} disabled={pending.has(targetKey(live))} />
        ) : null}
      </View>
      {live ? (
        <>
          {liveEntry?.result.error ? <Text style={s.danger}>{liveEntry.result.error}</Text> : null}
          {liveEntry ? (
            <Windows s={s} t={t} a={live} entry={liveEntry} display={display} now={now} pins={{ ...pins, allKeys }} />
          ) : (
            <Text style={s.tiny}>{pending.has(targetKey(live)) ? "…" : t("neverChecked")}</Text>
          )}
          <Text style={s.tiny}>
            {live.email ?? ""}
            {liveEntry ? ` · ${t("lastChecked", { when: relTime(liveEntry.fetchedAt, now) })}` : ""}
          </Text>
        </>
      ) : (
        <Text style={s.muted}>{t("noLive")}</Text>
      )}
      {others.length ? (
        <View style={{ gap: 2, borderTopColor: s.c.border, borderTopWidth: 1, paddingTop: 8 }}>
          <Text style={s.sub}>{t("otherAccounts")}</Text>
          {others.map((a) => (
            <OtherAccount
              key={a.name}
              s={s}
              t={t}
              a={a}
              entry={data?.usage[targetKey(a)]}
              display={display}
              now={now}
              checking={pending.has(targetKey(a))}
              switching={switching}
              onUse={() => onUse(a)}
              onCheck={() => onCheck(a)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function TerminalAdd({ workspaceId, aiswPath, provider, name, extra, s, label, onDone }: {
  workspaceId: string;
  aiswPath: string;
  provider: AiswProvider;
  name: string;
  extra: string[];
  s: Styles;
  label: string;
  onDone(): void;
}) {
  const paseo = usePaseo();
  const layout = useWorkspaceLayout(workspaceId);
  const toast = useToast();
  return (
    <Button
      s={s}
      label={label}
      disabled={!name}
      onPress={async () => {
        try {
          const term = await paseo.terminals.create({
            workspaceId,
            name: `aisw add ${provider}/${name}`,
            command: aiswPath,
            args: [provider, "add", name, ...extra],
          });
          layout.open({ panelId: "paseo/terminal", params: { terminalId: term.id } });
          onDone();
        } catch (e) {
          toast.error((e as Error).message);
        }
      }}
    />
  );
}

function AddAccount({ s, t, snapshot, workspaceId }: { s: Styles; t: T; snapshot: Snapshot | undefined; workspaceId?: string }) {
  const settings = useSettings(aiswSettings);
  const toast = useToast();
  const [provider, setProvider] = useState<AiswProvider>("agy");
  const [name, setName] = useState("");
  const [deviceAuth, setDeviceAuth] = useState(false);
  const aiswPath = (settings.status === "ready" && settings.values.aiswPath.trim()) || "aisw";
  const taken = snapshot?.accounts.some((a) => a.provider === provider && a.name === name) ?? false;
  const valid = ACCOUNT_NAME_RE.test(name) && !taken;
  const extra = provider === "codex" && deviceAuth ? ["--", "--device-auth"] : [];
  const command = [aiswPath, provider, "add", name || "<name>", ...extra].join(" ");
  return (
    <View style={s.card}>
      <Text style={s.h2}>{t("addTitle")}</Text>
      <Text style={s.muted}>{t("addHint")}</Text>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        {AISW_PROVIDERS.map((p) => (
          <Pressable key={p} accessibilityRole="button" onPress={() => setProvider(p)} style={s.chip(p === provider)}>
            <View style={s.row}>
              <ProviderIcon provider={PASEO_PROVIDER[p]} size={13} color={p === provider ? s.c.accentForeground : s.c.foreground} />
              <Text style={s.chipText(p === provider)}>{PROVIDER_TITLE[p]}</Text>
            </View>
          </Pressable>
        ))}
        <TextInput
          accessibilityLabel={t("accountName")}
          value={name}
          onChangeText={(v: string) => setName(v.trim())}
          placeholder={t("namePlaceholder")}
          placeholderTextColor={s.c.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          style={s.input}
        />
      </View>
      {name && !valid ? <Text style={s.danger}>{taken ? t("nameTaken") : t("nameInvalid")}</Text> : null}
      {provider === "codex" ? (
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: deviceAuth }} onPress={() => setDeviceAuth(!deviceAuth)} style={s.row}>
          <Text style={s.text}>{deviceAuth ? "☑" : "☐"}</Text>
          <Text style={s.text}>{t("deviceAuth")}</Text>
        </Pressable>
      ) : null}
      {workspaceId ? (
        <View style={s.row}>
          <TerminalAdd
            workspaceId={workspaceId}
            aiswPath={aiswPath}
            provider={provider}
            name={valid ? name : ""}
            extra={extra}
            s={s}
            label={t("openTerminal")}
            onDone={() => setName("")}
          />
        </View>
      ) : (
        <View style={{ gap: 6 }}>
          <Text style={s.muted}>{t("runInTerminal")}</Text>
          <View style={s.row}>
            <Text selectable style={[s.text, { fontFamily: "monospace", flex: 1 }]}>
              {command}
            </Text>
            <Button
              s={s}
              ghost
              label={t("copyCommand")}
              disabled={!valid}
              onPress={() => copyText(command).then(() => toast.show(t("copied"), { variant: "success" }))}
            />
          </View>
        </View>
      )}
    </View>
  );
}

export interface AccountsViewProps {
  theme: PluginTheme;
  layout: { compact: boolean };
  workspaceId?: string;
  /** "popover": the sidebar pop-up, styled like Paseo's usage panel. */
  variant?: "page" | "popover";
  /** Subtitle under the title (the host name in the pop-up). */
  subtitle?: string;
  onClose?(): void;
  /** Opens the page with the add-account form (pop-up only). */
  onAddAccount?(): void;
}

export function AccountsView({ theme, layout, workspaceId, variant = "page", subtitle, onClose, onAddAccount }: AccountsViewProps) {
  const { t } = useTranslation(messages);
  const popover = variant === "popover";
  const s = useStyles(theme, layout.compact || popover);
  const toast = useToast();
  const qc = useQueryClient();
  const refreshCall = useRpc(refreshUsageRpc);
  const useCall = useRpc(useAccountRpc);
  const [confirm, setConfirm] = useState<Account | null>(null);

  const snap = useSnapshot();
  const display = useDisplay();
  const refresh = useMutation({
    mutationFn: (targets?: { provider: AiswProvider; name: string }[]) => refreshCall(targets ? { targets } : {}),
    onSettled: () => qc.invalidateQueries({ queryKey: SNAPSHOT_KEY }),
  });
  const switchTo = useMutation({
    mutationFn: (a: Account) => useCall({ provider: a.provider, name: a.name }),
    onSuccess: ({ account }) => {
      toast.show(t("switched", { name: account.name, provider: PROVIDER_TITLE[account.provider] }), { variant: "success" });
    },
    onError: (e) => toast.error((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: SNAPSHOT_KEY }),
  });

  const data = snap.data;
  const now = Date.now();
  const pending = new Set([...(data?.refreshQueue ?? []), ...(data?.refreshing ? [data.refreshing] : [])]);
  const busy = pending.size > 0;
  const warnings = (data?.checks ?? []).flatMap((c) => c.warnings.map((w) => `${c.provider}: ${w}`));

  return (
    <ScrollView style={[s.screen, popover ? { maxHeight: 640 } : null]} contentContainerStyle={s.content}>
      <View style={s.row}>
        <View style={{ flex: 1 }}>
          <Text style={s.h1}>{t("title")}</Text>
          {subtitle ? <Text style={s.tiny}>{subtitle}</Text> : null}
          {busy ? (
            <Text style={s.tiny} numberOfLines={1}>
              {data?.refreshing ? t("refreshing", { target: data.refreshing }) : ""}
              {data && data.refreshQueue.length ? ` · ${t("queued", { count: data.refreshQueue.length })}` : ""}
            </Text>
          ) : null}
        </View>
        <IconButton s={s} name="RefreshCw" label={t("refreshAll")} onPress={() => refresh.mutate(undefined)} disabled={busy || refresh.isPending} />
        {popover && onAddAccount ? <IconButton s={s} name="Plus" label={t("addAccount")} onPress={onAddAccount} /> : null}
        {popover && onClose ? <IconButton s={s} name="X" label={t("close")} onPress={onClose} /> : null}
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

      {AISW_PROVIDERS.map((p) => (
        <ProviderCard
          key={p}
          s={s}
          t={t}
          provider={p}
          data={data}
          display={display}
          now={now}
          pending={pending}
          switching={switchTo.isPending}
          onUse={setConfirm}
          onCheck={(a) => refresh.mutate([{ provider: a.provider, name: a.name }])}
        />
      ))}
      {data && data.accounts.length === 0 && !data.error ? <Text style={s.muted}>{t("noAccounts", { provider: "agy|codex" })}</Text> : null}

      {popover ? null : (
        <>
          <AddAccount s={s} t={t} snapshot={data} workspaceId={workspaceId} />
          <Text style={s.tiny}>{t("safety")}</Text>
        </>
      )}

      <Modal title={t("switchTitle")} open={!!confirm} onOpenChange={(open) => !open && setConfirm(null)}>
        <Modal.Content>
          <Text style={s.text}>
            {confirm ? t("switchBody", { name: confirm.name, provider: PROVIDER_TITLE[confirm.provider] }) : ""}
          </Text>
          <View style={[s.row, { justifyContent: "flex-end" }]}>
            <Button s={s} ghost label={t("cancel")} onPress={() => setConfirm(null)} />
            <Button
              s={s}
              label={t("switchConfirm")}
              onPress={() => {
                if (confirm) switchTo.mutate(confirm);
                setConfirm(null);
              }}
            />
          </View>
        </Modal.Content>
      </Modal>
    </ScrollView>
  );
}
