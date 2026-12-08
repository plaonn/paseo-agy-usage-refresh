import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const RefreshTriggerSchema = z.enum(["startup", "turn", "manual"]);
export type RefreshTrigger = z.infer<typeof RefreshTriggerSchema>;

export const RefreshStatusSchema = z.object({
  inFlight: z.boolean(),
  lastAttemptAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  lastTrigger: RefreshTriggerSchema.nullable(),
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
