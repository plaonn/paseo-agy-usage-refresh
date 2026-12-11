import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import { AntigravityUsageRefresher } from "./server/refresher";
import { refreshNowRpc, statusRpc } from "./shared/rpc";
import {
  agyUsageRefreshSettings,
  DEFAULT_SETTINGS,
  type AgyUsageRefreshSettings,
} from "./shared/settings";

const STARTUP_DELAY_MS = 5_000;

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(agyUsageRefreshSettings);

  const readSettings = async (): Promise<AgyUsageRefreshSettings> => {
    const state = await settings.read();
    return state.status === "ready" ? state.values : DEFAULT_SETTINGS;
  };

  const refresher = new AntigravityUsageRefresher({
    exec: (command, args, options) => execCommand(command, args, options),
    readSettings,
    logger: {
      info: (msg) => console.log(msg),
      warn: (msg) => console.warn(msg),
    },
  });

  const removeHooks = [
    server.addHook("agent.turn.before", async ({ agent }) => {
      if (agent.provider !== "antigravity") return;
      await refresher.onTurnStart(agent.id);
    }),
    server.addHook("agent.turn.after", async ({ agent }) => {
      if (agent.provider !== "antigravity") return;
      void refresher.onTurnEnd(agent.id);
    }),
    server.addHook("agent.close.after", async ({ agent }) => {
      if (agent.provider !== "antigravity") return;
      await refresher.onAgentClosed(agent.id);
    }),
    server.addHook("agent.archive.after", async ({ agent }) => {
      if (agent.provider !== "antigravity") return;
      await refresher.onAgentClosed(agent.id);
    }),
  ];

  const unsubscribeSettings = settings.subscribe(() => {
    void refresher.onSettingsChanged();
  });

  server.handle(statusRpc, () => refresher.getStatus());
  server.handle(refreshNowRpc, () => refresher.trigger("manual"));

  const startupTimer = setTimeout(() => {
    void refresher.trigger("startup");
  }, STARTUP_DELAY_MS);
  startupTimer.unref?.();

  return () => {
    clearTimeout(startupTimer);
    unsubscribeSettings();
    for (const remove of removeHooks) {
      remove();
    }
    refresher.dispose();
  };
}
