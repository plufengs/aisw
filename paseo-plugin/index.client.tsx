import type { PluginClientContext, PluginSidebarItemProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { SettingsInput, SettingsSection, SidebarFooterIcon } from "@getpaseo/plugin/client/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { View } from "react-native";
import { AccountsView } from "./client/accounts-view";
import { messages } from "./client/i18n";
import { aiswSettings } from "./shared/settings";

const ICON = "KeyRound";
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });

function Providers({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function SidebarIcon({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarFooterIcon
      icon={ICON}
      active={currentScreen?.screenId === "accounts"}
      onPress={() => openScreen({ screenId: "accounts" })}
    />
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
