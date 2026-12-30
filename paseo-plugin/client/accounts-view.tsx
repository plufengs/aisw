import type { PluginTheme } from "@getpaseo/plugin";
import { usePaseo, useRpc, useSettings, useTranslation, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { Modal, ProviderIcon, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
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
  type CachedUsage,
  type Snapshot,
} from "../shared/contracts";
import { aiswSettings } from "../shared/settings";
import { messages } from "./i18n";

type T = ReturnType<typeof useTranslation<typeof messages.resources.en>>["t"];

export const SNAPSHOT_KEY = ["aisw", "snapshot"] as const;

function relTime(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return iso;
  const abs = Math.abs(ms);
  const m = Math.round(abs / 60000);
  const text = m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
  return ms >= 0 ? text : `${text} ago`;
}

function useStyles(theme: PluginTheme, compact: boolean) {
  return useMemo(() => {
    const c = theme.colors;
    return {
      c,
      screen: { flex: 1, backgroundColor: c.surface0 },
      content: { padding: compact ? 12 : 24, gap: 16, maxWidth: 880, width: "100%" as const, alignSelf: "center" as const },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      card: { backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 10, padding: 12, gap: 10 },
      h1: { color: c.foreground, fontSize: 20, fontWeight: "600" as const },
      h2: { color: c.foreground, fontSize: 15, fontWeight: "600" as const },
      text: { color: c.foreground, fontSize: 13 },
      muted: { color: c.foregroundMuted, fontSize: 12 },
      danger: { color: c.statusDanger, fontSize: 12 },
      warn: { color: c.statusWarning, fontSize: 12 },
      account: { borderTopColor: c.border, borderTopWidth: 1, paddingTop: 10, gap: 6 },
      badge: { backgroundColor: c.accent, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 },
      badgeText: { color: c.accentForeground, fontSize: 11, fontWeight: "600" as const },
      button: { backgroundColor: c.accent, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 },
      buttonText: { color: c.accentForeground, fontSize: 13, fontWeight: "500" as const },
      ghost: { borderColor: c.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 },
      ghostText: { color: c.foreground, fontSize: 13 },
      bar: { height: 6, borderRadius: 3, backgroundColor: c.surface2, overflow: "hidden" as const, flex: 1 },
      input: {
        color: c.foreground,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 6,
        minWidth: 160,
        flex: 1,
      },
      chip: (active: boolean) => ({
        borderColor: active ? c.accent : c.border,
        backgroundColor: active ? c.accent : "transparent",
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 5,
      }),
      chipText: (active: boolean) => ({ color: active ? c.accentForeground : c.foreground, fontSize: 13 }),
      tone: (remaining: number | undefined) =>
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

function Quota({ s, t, entry, now }: { s: Styles; t: T; entry: CachedUsage | undefined; now: number }) {
  if (!entry) return <Text style={s.muted}>{t("neverChecked")}</Text>;
  const r = entry.result;
  return (
    <View style={{ gap: 4 }}>
      {r.error ? <Text style={s.danger}>{r.error}</Text> : null}
      {(r.windows ?? []).map((w) => {
        const pct = w.remaining_percent;
        return (
          <View key={`${w.group}/${w.label}`} style={s.row}>
            <Text style={[s.muted, { width: 210 }]} numberOfLines={1}>
              {w.group === "Codex" ? w.label.replace(/ limit remaining$/i, "") : `${w.group} · ${w.label.replace(/ limit remaining$/i, "")}`}
            </Text>
            <View style={s.bar}>
              <View style={{ width: `${pct ?? 0}%`, height: 6, backgroundColor: s.tone(pct) }} />
            </View>
            <Text style={[s.text, { width: 72, textAlign: "right" }]}>{pct == null ? "-" : t("remaining", { pct: `${Math.round(pct)}%` })}</Text>
            <Text style={[s.muted, { width: 120 }]} numberOfLines={1}>
              {w.resets_at ? t("resetsIn", { time: relTime(w.resets_at, now) }) : ""}
            </Text>
          </View>
        );
      })}
      {(r.notes ?? []).map((n) => (
        <Text key={n} style={s.muted}>
          {n}
        </Text>
      ))}
      <Text style={s.muted}>{t("lastChecked", { when: relTime(entry.fetchedAt, now) })}</Text>
    </View>
  );
}

function AccountRow({ s, t, a, entry, now, busy, onUse }: { s: Styles; t: T; a: Account; entry?: CachedUsage; now: number; busy: boolean; onUse(): void }) {
  const meta = [a.email, a.kind, a.plan].filter(Boolean).join(" · ");
  return (
    <View style={s.account}>
      <View style={[s.row, { justifyContent: "space-between" }]}>
        <View style={[s.row, { flexShrink: 1 }]}>
          <Text style={s.h2}>{a.name}</Text>
          {a.active ? (
            <View style={s.badge}>
              <Text style={s.badgeText}>{t("live")}</Text>
            </View>
          ) : null}
          <Text style={s.muted} numberOfLines={1}>
            {meta}
          </Text>
        </View>
        {a.active ? null : <Button s={s} label={t("use")} onPress={onUse} disabled={busy} ghost />}
      </View>
      <Quota s={s} t={t} entry={entry} now={now} />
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
              <ProviderIcon provider={PASEO_PROVIDER[p]} size={14} color={p === provider ? s.c.accentForeground : s.c.foreground} />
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
}

export function AccountsView({ theme, layout, workspaceId }: AccountsViewProps) {
  const { t } = useTranslation(messages);
  const s = useStyles(theme, layout.compact);
  const toast = useToast();
  const qc = useQueryClient();
  const snapshotCall = useRpc(snapshotRpc);
  const refreshCall = useRpc(refreshUsageRpc);
  const useCall = useRpc(useAccountRpc);
  const [confirm, setConfirm] = useState<Account | null>(null);

  const snap = useQuery({
    queryKey: SNAPSHOT_KEY,
    queryFn: () => snapshotCall({}),
    refetchInterval: (q) => {
      const d = q.state.data as Snapshot | undefined;
      return d && (d.refreshing || d.refreshQueue.length) ? 2000 : 15000;
    },
  });
  const refresh = useMutation({
    mutationFn: () => refreshCall({}),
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
  const busy = !!(data?.refreshing || data?.refreshQueue.length);
  const warnings = (data?.checks ?? []).flatMap((c) => c.warnings.map((w) => `${c.provider}: ${w}`));

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content}>
      <View style={[s.row, { justifyContent: "space-between", flexWrap: "wrap" }]}>
        <Text style={s.h1}>{t("title")}</Text>
        <View style={s.row}>
          {busy ? (
            <Text style={s.muted}>
              {data?.refreshing ? t("refreshing", { target: data.refreshing }) : ""}
              {data && data.refreshQueue.length ? ` · ${t("queued", { count: data.refreshQueue.length })}` : ""}
            </Text>
          ) : null}
          <Button s={s} label={t("refreshAll")} onPress={() => refresh.mutate()} disabled={busy || refresh.isPending} />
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
        const accounts = (data?.accounts ?? []).filter((a) => a.provider === p);
        return (
          <View key={p} style={s.card}>
            <View style={s.row}>
              <ProviderIcon provider={PASEO_PROVIDER[p]} size={16} />
              <Text style={s.h2}>{PROVIDER_TITLE[p]}</Text>
            </View>
            {accounts.length === 0 && data ? <Text style={s.muted}>{t("noAccounts", { provider: p })}</Text> : null}
            {accounts.map((a) => (
              <AccountRow
                key={a.name}
                s={s}
                t={t}
                a={a}
                entry={data?.usage[targetKey(a)]}
                now={now}
                busy={switchTo.isPending}
                onUse={() => setConfirm(a)}
              />
            ))}
          </View>
        );
      })}

      <AddAccount s={s} t={t} snapshot={data} workspaceId={workspaceId} />
      <Text style={s.muted}>{t("safety")}</Text>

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
