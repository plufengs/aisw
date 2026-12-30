import type { PluginClientContext, PluginSidebarItemProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useHosts, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, SettingsInput, SettingsSection, SettingsSelect, SettingsSwitch, SidebarRow } from "@getpaseo/plugin/client/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Modal as RNModal, Pressable, Text, View, useWindowDimensions } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { AccountsView, fmtPct, useDisplay, usePins, useSnapshot } from "./client/accounts-view";
import { messages } from "./client/i18n";
import { HostApiProvider, ensureHost, makeCall, registerHost, useRegisteredHosts, type Call, type HostApi } from "./client/api";
import { AISW_PROVIDERS, PASEO_PROVIDER, targetKey } from "./shared/contracts";
import { CREDITS_PIN, compactNumber, creditsOf, pinKey, sortWindows } from "./shared/format";
import { aiswSettings } from "./shared/settings";

const ICON = "KeyRound";
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
/** This installation's own host API (module scope is per installation, i.e. per host). */
let ownCall: Call | null = null;

function Providers({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/**
 * The AI accounts window, floating over the whole page like Paseo's usage window but sized for
 * the list: up to 820 x 880 on wide screens; on phones a bottom sheet that fits its content.
 */
function FloatingWindow({ open, onClose, theme, compact, title, subtitle, headerExtra, children }: {
  open: boolean;
  onClose(): void;
  theme: PluginTheme;
  compact: boolean;
  title: string;
  subtitle?: string;
  /** Rendered under the title (the host picker). */
  headerExtra?: ReactNode;
  children: ReactNode;
}) {
  const { width, height } = useWindowDimensions();
  const c = theme.colors;
  if (compact || width < 640) {
    // Phones: a bottom sheet sized to its content (Paseo's own sheet is fixed at 92% height),
    // capped below the status bar, with room for the gesture bar.
    return (
      <RNModal visible={open} transparent statusBarTranslucent animationType="fade" onRequestClose={onClose}>
        <View style={{ flex: 1, justifyContent: "flex-end" }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.55)" }}
          />
          <View
            style={{
              maxHeight: Math.round(height * 0.88),
              backgroundColor: c.surface0,
              borderTopLeftRadius: 18,
              borderTopRightRadius: 18,
              borderColor: c.border,
              borderTopWidth: 1,
              paddingBottom: 24,
              overflow: "hidden",
            }}
          >
            <View style={{ alignItems: "center", paddingTop: 8 }}>
              <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: c.border }} />
            </View>
            <View style={{ paddingHorizontal: 20, paddingVertical: 12, gap: 10, borderBottomColor: c.border, borderBottomWidth: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: c.foreground, fontSize: 17, fontWeight: "600" }}>{title}</Text>
                  {subtitle ? <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{subtitle}</Text> : null}
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ padding: 4 }}>
                  <Icon name="X" size={20} color={c.foregroundMuted} />
                </Pressable>
              </View>
              {headerExtra}
            </View>
            <View style={{ flexShrink: 1 }}>{children}</View>
          </View>
        </View>
      </RNModal>
    );
  }
  const w = Math.min(820, Math.round(width * 0.92));
  const h = Math.min(880, Math.round(height * 0.88));
  return (
    <RNModal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        onPress={onClose}
        style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center" }}
      >
        <Pressable
          onPress={() => {}}
          style={{
            width: w,
            maxHeight: h,
            backgroundColor: c.surface0,
            borderColor: c.border,
            borderWidth: 1,
            borderRadius: 14,
            overflow: "hidden",
            cursor: "auto",
          } as object}
        >
            <View style={{ paddingHorizontal: 20, paddingVertical: 14, gap: 10, borderBottomColor: c.border, borderBottomWidth: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: c.foreground, fontSize: 17, fontWeight: "600" }}>{title}</Text>
                  {subtitle ? <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{subtitle}</Text> : null}
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ padding: 4 }}>
                  <Icon name="X" size={20} color={c.foregroundMuted} />
                </Pressable>
              </View>
              {headerExtra}
            </View>
          <View style={{ flexShrink: 1 }}>{children}</View>
        </Pressable>
      </Pressable>
    </RNModal>
  );
}

/** Host chips like Paseo's usage window: shown when more than one host is configured. */
function HostPicker({ theme, selected, onSelect }: { theme: PluginTheme; selected: string; onSelect(id: string): void }) {
  const { t } = useTranslation(messages);
  const hosts = useHosts();
  const c = theme.colors;
  if (hosts.length < 2) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{t("host")}</Text>
      {hosts.map((h) => {
        const active = h.serverId === selected;
        return (
          <Pressable
            key={h.serverId}
            accessibilityRole="button"
            onPress={() => onSelect(h.serverId)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: active ? c.accent : c.border,
              backgroundColor: active ? c.accent : "transparent",
            }}
          >
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: h.status === "online" ? c.statusSuccess : c.border }} />
            <Text style={{ color: active ? c.accentForeground : c.foreground, fontSize: 13 }}>{h.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Window body for the picked host: its aisw installation, or why it cannot be shown. */
function HostBody({ theme, layout, serverId }: { theme: PluginTheme; layout: { compact: boolean }; serverId: string }) {
  const { t } = useTranslation(messages);
  const hosts = useHosts();
  const registered = useRegisteredHosts();
  const api: HostApi | undefined = registered.get(serverId);
  const label = hosts.find((h) => h.serverId === serverId)?.label ?? serverId;
  if (!api) {
    const offline = hosts.find((h) => h.serverId === serverId)?.status !== "online";
    return (
      <View style={{ padding: 20 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}>{offline ? t("hostOffline", { host: label }) : t("notInstalled", { host: label })}</Text>
      </View>
    );
  }
  return (
    <HostApiProvider value={api}>
      <AccountsView theme={theme} layout={layout} />
    </HostApiProvider>
  );
}

/**
 * Sidebar footer summary in the style of Paseo's usage row: per provider, its icon and the live
 * account's pinned quota values. Pressing it opens the AI accounts window floating over the page.
 */
function SidebarSummaryInner({ theme, layout, host }: PluginSidebarItemProps) {
  const [windowOpen, setWindowOpen] = useState(false);
  const [selected, setSelected] = useState(host.id);
  const hosts = useHosts();
  const { t } = useTranslation(messages);
  const snap = useSnapshot(60_000);
  const display = useDisplay();
  const { isPinned } = usePins();
  const c = theme.colors;
  const data = snap.data;
  const groups = AISW_PROVIDERS.flatMap((p) => {
    const live = data?.accounts.find((a) => a.provider === p && a.active);
    const entry = live ? data?.usage[targetKey(live)] : undefined;
    if (!live || !entry || entry.result.error) return [];
    const values = sortWindows(entry.result.windows ?? [])
      .filter((w) => isPinned(pinKey(p, w)))
      .map((w) => ({ key: pinKey(p, w), text: fmtPct(w.remaining_percent, display), remaining: w.remaining_percent }));
    const credits = creditsOf(entry.result.notes);
    if (credits != null && isPinned(CREDITS_PIN)) values.push({ key: CREDITS_PIN, text: compactNumber(credits), remaining: undefined });
    return values.length ? [{ provider: p, values }] : [];
  });
  const open = () => {
    setSelected(host.id);
    setWindowOpen(true);
  };
  const selectedLabel = hosts.find((h) => h.serverId === selected)?.label ?? (selected === host.id ? host.label : selected);
  const floating = (
    <FloatingWindow
      open={windowOpen}
      onClose={() => setWindowOpen(false)}
      theme={theme}
      compact={layout.compact}
      title={t("usageTitle")}
      subtitle={selectedLabel}
      headerExtra={<HostPicker theme={theme} selected={selected} onSelect={setSelected} />}
    >
      <HostBody theme={theme} layout={layout} serverId={selected} />
    </FloatingWindow>
  );
  if (groups.length === 0)
    return (
      <>
        <SidebarRow icon={ICON} label={t("usageTitle")} onPress={open} />
        {floating}
      </>
    );
  const tone = (r: number | undefined) =>
    r == null ? c.foregroundMuted : r <= 10 ? c.statusDanger : r <= 30 ? c.statusWarning : c.foregroundMuted;
  return (
    <>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("usageTitle")}
      onPress={open}
      style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 12, rowGap: 4, paddingHorizontal: 12, paddingVertical: 6 }}
    >
      {groups.map((g) => (
        <View key={g.provider} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <ProviderIcon provider={PASEO_PROVIDER[g.provider]} size={14} color={c.foregroundMuted} />
          {g.values.map((v) => (
            <Text key={v.key} style={{ color: tone(v.remaining), fontSize: 12, fontVariant: ["tabular-nums"] }}>
              {v.text}
            </Text>
          ))}
        </View>
      ))}
    </Pressable>
    {floating}
    </>
  );
}

function SidebarSummary(props: PluginSidebarItemProps) {
  const call = ownCall!;
  useEffect(() => ensureHost(props.host.id, call), [props.host.id, call]); // fallback if the daemon cannot report its id
  return (
    <Providers>
      <HostApiProvider value={{ serverId: props.host.id, call }}>
        <SidebarSummaryInner {...props} />
      </HostApiProvider>
    </Providers>
  );
}

function SettingsView({ theme }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  const settings = useSettings(aiswSettings);
  if (settings.status !== "ready") return null;
  const { values, revision } = settings;
  const save = (patch: Partial<typeof values>) => void settings.save({ ...values, ...patch }, revision);
  return (
    <View style={{ backgroundColor: theme.colors.surface0 }}>
      <SettingsSection title={t("settingsTitle")}>
        <SettingsSwitch
          label={t("replaceNative")}
          hint={`${t("replaceNativeHint")} ${t("nativeHint")}`}
          value={values.replaceNativeUsage}
          disabled={settings.saving}
          onValueChange={(v) => save({ replaceNativeUsage: v })}
        />
        <SettingsSwitch
          label={t("autoCheckLive")}
          hint={t("autoCheckLiveHint")}
          value={values.autoCheckLive}
          disabled={settings.saving}
          onValueChange={(v) => save({ autoCheckLive: v })}
        />
        <SettingsSelect
          label={t("displayAs")}
          value={values.display}
          options={[
            { label: t("displayUsed"), value: "used" },
            { label: t("displayRemaining"), value: "remaining" },
          ]}
          disabled={settings.saving}
          onValueChange={(v) => save({ display: v })}
        />
        <SettingsSwitch
          label={t("showInUsagePanel")}
          hint={t("showInUsagePanelHint")}
          value={values.showInUsagePanel}
          disabled={settings.saving}
          onValueChange={(v) => save({ showInUsagePanel: v })}
        />
        <SettingsInput
          label={t("aiswPath")}
          hint={t("aiswPathHint")}
          initialValue={values.aiswPath}
          placeholder="aisw"
          error={settings.saveError}
          onChangeText={(text) => save({ aiswPath: text.trim() || "aisw" })}
        />
      </SettingsSection>
    </View>
  );
}

export default function contribute(client: PluginClientContext) {
  const title = messages.message("usageTitle");
  ownCall = makeCall(client);
  const cleanups = [
    registerHost(client),
    client.addSidebarFooterItem({ id: "usage", title, Component: SidebarSummary }),
    client.addSettingsScreen({ id: "settings", title: messages.message("settingsTitle"), icon: ICON, Component: SettingsView }),
  ];
  return () => {
    for (const c of cleanups) c();
  };
}
