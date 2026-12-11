import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_ACTIVE_INTERVAL_MINUTES = 5;
export const DEFAULT_IDLE_INTERVAL_MINUTES = 60;
export const MIN_INTERVAL_MINUTES = 1;
export const MAX_INTERVAL_MINUTES = 1440;

export const agyUsageRefreshSettings = defineSettings({
  id: "agy_usage_refresh",
  scope: "host",
  version: 2,
  schema: z.object({
    enabled: z.boolean().default(true),
    activeIntervalMinutes: z
      .number()
      .int()
      .min(MIN_INTERVAL_MINUTES)
      .max(MAX_INTERVAL_MINUTES)
      .default(DEFAULT_ACTIVE_INTERVAL_MINUTES),
    idleIntervalMinutes: z
      .number()
      .int()
      .min(MIN_INTERVAL_MINUTES)
      .max(MAX_INTERVAL_MINUTES)
      .default(DEFAULT_IDLE_INTERVAL_MINUTES),
    refreshOnStartupIfNotFetched: z.boolean().default(true),
    paseoBin: z.string().trim().default(""),
  }),
  migrate: (values, fromVersion) => {
    if (fromVersion < 2 && values && typeof values === "object") {
      const legacy = values as Record<string, unknown>;
      return {
        enabled: typeof legacy.enabled === "boolean" ? legacy.enabled : true,
        activeIntervalMinutes: DEFAULT_ACTIVE_INTERVAL_MINUTES,
        idleIntervalMinutes: DEFAULT_IDLE_INTERVAL_MINUTES,
        refreshOnStartupIfNotFetched:
          typeof legacy.refreshOnStartupIfNotFetched === "boolean"
            ? legacy.refreshOnStartupIfNotFetched
            : true,
        paseoBin: typeof legacy.paseoBin === "string" ? legacy.paseoBin : "",
      };
    }
    return values;
  },
});

export type AgyUsageRefreshSettings = z.infer<
  typeof agyUsageRefreshSettings.schema
>;

export const DEFAULT_SETTINGS: AgyUsageRefreshSettings = {
  enabled: true,
  activeIntervalMinutes: DEFAULT_ACTIVE_INTERVAL_MINUTES,
  idleIntervalMinutes: DEFAULT_IDLE_INTERVAL_MINUTES,
  refreshOnStartupIfNotFetched: true,
  paseoBin: "",
};
