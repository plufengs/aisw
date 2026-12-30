import type { PluginClientContext, PluginPopoverProps, PluginSidebarItemProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { SettingsInput, SettingsSection, SettingsSwitch, SidebarFooterIcon } from "@getpaseo/plugin/client/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { View } from "react-native";
import { AccountsView, liveMinRemaining, useSnapshot } from "./client/accounts-view";
import { messages } from "./client/i18n";
import { aiswSettings } from "./shared/settings";

const ICON = "KeyRound";
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });

function Providers({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function QuickView({ theme, layout, close, openScreen }: PluginPopoverProps) {
  return (
    <Providers>
      <View style={{ width: layout.compact ? undefined : 560 }}>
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

/** Footer key icon: opens the quick view; badge warns when a live account runs low. */
function SidebarIconInner({ currentScreen, openPopover }: PluginSidebarItemProps) {
  const { t } = useTranslation(messages);
  const snap = useSnapshot(60_000);
  const min = liveMinRemaining(snap.data);
  const badge =
    min != null && min <= 30
      ? { text: `${Math.round(min)}%`, tone: min <= 10 ? ("danger" as const) : ("warning" as const), accessibilityLabel: t("lowQuota", { pct: `${Math.round(min)}%` }) }
      : undefined;
  return (
    <SidebarFooterIcon icon={ICON} active={currentScreen?.screenId === "accounts"} badge={badge} onPress={() => openPopover(QuickView)} />
  );
}

function SidebarIcon(props: PluginSidebarItemProps) {
  return (
    <Providers>
      <SidebarIconInner {...props} />
    </Providers>
  );
}

function SettingsView({ theme }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  const settings = useSettings(aiswSettings);
  if (settings.status !== "ready") return null;
  const { values, revision } = settings;
  return (
    <View style={{ backgroundColor: theme.colors.surface0 }}>
      <SettingsSection title={t("settingsTitle")}>
        <SettingsInput
          label={t("aiswPath")}
          hint={t("aiswPathHint")}
          initialValue={values.aiswPath}
          placeholder="aisw"
          error={settings.saveError}
          onChangeText={(text) => void settings.save({ ...values, aiswPath: text.trim() || "aisw" }, revision)}
        />
        <SettingsSwitch
          label={t("showInUsagePanel")}
          hint={t("showInUsagePanelHint")}
          value={values.showInUsagePanel}
          disabled={settings.saving}
          onValueChange={(v) => void settings.save({ ...values, showInUsagePanel: v }, revision)}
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
    client.addSidebarFooterIcon({ id: "accounts", title, Component: SidebarIcon }),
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
