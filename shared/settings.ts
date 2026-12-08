import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_COOLDOWN_MINUTES = 15;
export const MIN_COOLDOWN_MINUTES = 1;
export const MAX_COOLDOWN_MINUTES = 1440;

export const agyUsageRefreshSettings = defineSettings({
  id: "agy_usage_refresh",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(true),
    cooldownMinutes: z
      .number()
      .int()
      .min(MIN_COOLDOWN_MINUTES)
      .max(MAX_COOLDOWN_MINUTES)
      .default(DEFAULT_COOLDOWN_MINUTES),
    refreshOnStartupIfNotFetched: z.boolean().default(true),
    paseoBin: z.string().trim().default(""),
  }),
});

export type AgyUsageRefreshSettings = z.infer<
  typeof agyUsageRefreshSettings.schema
>;

export const DEFAULT_SETTINGS: AgyUsageRefreshSettings = {
  enabled: true,
  cooldownMinutes: DEFAULT_COOLDOWN_MINUTES,
  refreshOnStartupIfNotFetched: true,
  paseoBin: "",
};
