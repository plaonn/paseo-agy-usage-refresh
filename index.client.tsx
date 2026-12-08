import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  const removeSettings = client.addSettingsScreen({
    id: "agy-usage-refresh",
    title: "Antigravity Usage Refresh",
    icon: "RefreshCw",
    Component: SettingsScreen,
  });

  return () => {
    removeSettings();
  };
}
