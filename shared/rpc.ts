import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const RefreshTriggerSchema = z.enum([
  "startup",
  "turn",
  "active_timer",
  "idle_timer",
  "manual",
]);
export type RefreshTrigger = z.infer<typeof RefreshTriggerSchema>;

export const RefresherModeSchema = z.enum(["idle", "active"]);
export type RefresherMode = z.infer<typeof RefresherModeSchema>;

export const RefreshStatusSchema = z.object({
  mode: RefresherModeSchema,
  activeTurnCount: z.number().int().nonnegative(),
  dirty: z.boolean(),
  inFlight: z.boolean(),
  nextRefreshAt: z.string().nullable(),
  lastAttemptAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  lastTrigger: RefreshTriggerSchema.nullable(),
  lastReason: z.string().nullable(),
  lastRefreshedCount: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
});
export type RefreshStatus = z.infer<typeof RefreshStatusSchema>;

export const statusRpc = defineRpc({
  name: "agy_usage_refresh.status",
  input: z.object({}),
  output: RefreshStatusSchema,
});

export const refreshNowRpc = defineRpc({
  name: "agy_usage_refresh.refresh_now",
  input: z.object({}),
  output: z.object({
    refreshed: z.boolean(),
    reason: z.string(),
    status: RefreshStatusSchema,
  }),
});
