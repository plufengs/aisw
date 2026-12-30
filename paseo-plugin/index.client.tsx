import type { PluginClientContext, PluginPopoverProps, PluginSidebarItemProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { ProviderIcon, SettingsInput, SettingsSection, SettingsSelect, SettingsSwitch, SidebarRow } from "@getpaseo/plugin/client/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { AccountsView, fmtPct, useDisplay, useSnapshot } from "./client/accounts-view";
import { messages } from "./client/i18n";
import { AISW_PROVIDERS, PASEO_PROVIDER, targetKey } from "./shared/contracts";
import { period } from "./shared/format";
import { aiswSettings } from "./shared/settings";

const ICON = "KeyRound";
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });

function Providers({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function QuickView({ theme, layout, close, openScreen }: PluginPopoverProps) {
  return (
    <Providers>
      <View style={{ width: layout.compact ? undefined : 460, maxWidth: "100%" }}>
        <AccountsView
          theme={theme}
          layout={layout}
          variant="popover"
          onOpenPage={() => {
            close();
            openScreen({ screenId: "accounts" });
          }}
        />
      </View>
    </Providers>
  );
}

/**
 * Sidebar footer summary in the style of Paseo's usage row: per provider, its icon and the live
 * account's quota values. Pressing it opens the AI accounts quick view.
 */
function SidebarSummaryInner({ theme, openPopover }: PluginSidebarItemProps) {
  const { t } = useTranslation(messages);
  const snap = useSnapshot(60_000);
  const display = useDisplay();
  const c = theme.colors;
  const data = snap.data;
  const groups = AISW_PROVIDERS.flatMap((p) => {
    const live = data?.accounts.find((a) => a.provider === p && a.active);
    const windows = live ? (data?.usage[targetKey(live)]?.result.windows ?? []) : [];
    if (!live || windows.length === 0) return [];
    // shortest window first within each model group, like the native summary
    const sorted = [...windows].sort(
      (x, y) => x.group.localeCompare(y.group) || (period(x.label).seconds ?? 0) - (period(y.label).seconds ?? 0),
    );
    return [{ provider: p, windows: sorted }];
  });
  const open = () => openPopover(QuickView);
  if (groups.length === 0) return <SidebarRow icon={ICON} label={t("title")} onPress={open} />;
  const tone = (r: number | undefined) =>
    r == null ? c.foregroundMuted : r <= 10 ? c.statusDanger : r <= 30 ? c.statusWarning : c.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("title")}
      onPress={open}
      style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 12, rowGap: 4, paddingHorizontal: 12, paddingVertical: 6 }}
    >
      {groups.map((g) => (
        <View key={g.provider} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <ProviderIcon provider={PASEO_PROVIDER[g.provider]} size={14} color={c.foregroundMuted} />
          {g.windows.map((w) => (
            <Text key={`${w.group}/${w.label}`} style={{ color: tone(w.remaining_percent), fontSize: 12, fontVariant: ["tabular-nums"] }}>
              {fmtPct(w.remaining_percent, display)}
            </Text>
          ))}
        </View>
      ))}
    </Pressable>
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
    client.addScreen({
      id: "accounts",
      title,
      Component: (props) => (
        <Providers>
          <AccountsView theme={props.theme} layout={props.layout} />
        </Providers>
      ),
    }),
    client.addSidebarFooterItem({ id: "usage", title, Component: SidebarSummary }),
    client.addWorkspacePanel({
      id: "accounts",
      title,
      icon: ICON,
      Component: (props) => (
        <Providers>
          <AccountsView theme={props.theme} layout={props.layout} workspaceId={props.workspaceId} />
        </Providers>
      ),
    }),
    client.addSettingsScreen({ id: "settings", title: messages.message("settingsTitle"), icon: ICON, Component: SettingsView }),
  ];
  return () => {
    for (const c of cleanups) c();
  };
}
