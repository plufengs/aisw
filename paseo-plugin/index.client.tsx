import type { PluginClientContext, PluginSidebarItemProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, SettingsInput, SettingsSection, SettingsSelect, SettingsSwitch, SidebarRow } from "@getpaseo/plugin/client/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Modal as RNModal, Pressable, Text, View, useWindowDimensions } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { AccountsView, fmtPct, useDisplay, usePins, useSnapshot } from "./client/accounts-view";
import { messages } from "./client/i18n";
import { AISW_PROVIDERS, PASEO_PROVIDER, targetKey } from "./shared/contracts";
import { CREDITS_PIN, compactNumber, creditsOf, pinKey, sortWindows } from "./shared/format";
import { aiswSettings } from "./shared/settings";

const ICON = "KeyRound";
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });

function Providers({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/**
 * The AI accounts window, floating over the whole page like Paseo's usage window but sized for
 * the list: up to 820 x 880 on wide screens; on phones a bottom sheet that fits its content.
 */
function FloatingWindow({ open, onClose, theme, compact, title, children }: {
  open: boolean;
  onClose(): void;
  theme: PluginTheme;
  compact: boolean;
  title: string;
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
            <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 20, paddingVertical: 12, borderBottomColor: c.border, borderBottomWidth: 1 }}>
              <Text style={{ color: c.foreground, fontSize: 17, fontWeight: "600", flex: 1 }}>{title}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ padding: 4 }}>
                <Icon name="X" size={20} color={c.foregroundMuted} />
              </Pressable>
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
          <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 20, paddingVertical: 14, borderBottomColor: c.border, borderBottomWidth: 1 }}>
            <Text style={{ color: c.foreground, fontSize: 17, fontWeight: "600", flex: 1 }}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ padding: 4 }}>
              <Icon name="X" size={18} color={c.foregroundMuted} />
            </Pressable>
          </View>
          <View style={{ flexShrink: 1 }}>{children}</View>
        </Pressable>
      </Pressable>
    </RNModal>
  );
}

/**
 * Sidebar footer summary in the style of Paseo's usage row: per provider, its icon and the live
 * account's pinned quota values. Pressing it opens the AI accounts window floating over the page.
 */
function SidebarSummaryInner({ theme, layout }: PluginSidebarItemProps) {
  const [windowOpen, setWindowOpen] = useState(false);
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
  const open = () => setWindowOpen(true);
  const floating = (
    <FloatingWindow open={windowOpen} onClose={() => setWindowOpen(false)} theme={theme} compact={layout.compact} title={t("title")}>
      <AccountsView theme={theme} layout={layout} />
    </FloatingWindow>
  );
  if (groups.length === 0)
    return (
      <>
        <SidebarRow icon={ICON} label={t("title")} onPress={open} />
        {floating}
      </>
    );
  const tone = (r: number | undefined) =>
    r == null ? c.foregroundMuted : r <= 10 ? c.statusDanger : r <= 30 ? c.statusWarning : c.foregroundMuted;
  return (
    <>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("title")}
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
  return (
    <Providers>
      <SidebarSummaryInner {...props} />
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
  const title = messages.message("title");
  const cleanups = [
    client.addSidebarFooterItem({ id: "usage", title, Component: SidebarSummary }),
    client.addSettingsScreen({ id: "settings", title: messages.message("settingsTitle"), icon: ICON, Component: SettingsView }),
  ];
  return () => {
    for (const c of cleanups) c();
  };
}
