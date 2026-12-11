import {
  useRpc,
  useSettings,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/react-native";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { refreshNowRpc, statusRpc, type RefreshStatus } from "../shared/rpc";
import {
  agyUsageRefreshSettings,
  DEFAULT_ACTIVE_INTERVAL_MINUTES,
  DEFAULT_IDLE_INTERVAL_MINUTES,
  MAX_INTERVAL_MINUTES,
  MIN_INTERVAL_MINUTES,
} from "../shared/settings";

function formatTimestamp(value: string | null, fallback = "Never"): string {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function formatModeLabel(status: RefreshStatus): string {
  if (status.mode === "active") {
    const details: string[] = [];
    if (status.activeTurnCount > 0) {
      details.push(`${status.activeTurnCount} turn${status.activeTurnCount === 1 ? "" : "s"} running`);
    }
    if (status.dirty) {
      details.push("pending refresh");
    }
    return details.length > 0 ? `Active (${details.join(", ")})` : "Active";
  }
  return "Idle";
}

function formatLastEvent(status: RefreshStatus): string {
  if (!status.lastTrigger && !status.lastReason) return "None";
  if (status.lastTrigger && status.lastReason) {
    return `${status.lastTrigger} · ${status.lastReason}`;
  }
  return status.lastReason ?? status.lastTrigger ?? "None";
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(agyUsageRefreshSettings);
  const fetchStatus = useRpc(statusRpc);
  const runRefreshNow = useRpc(refreshNowRpc);

  const [activeIntervalDraft, setActiveIntervalDraft] = useState<string | null>(null);
  const [idleIntervalDraft, setIdleIntervalDraft] = useState<string | null>(null);
  const [paseoBinDraft, setPaseoBinDraft] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const [status, setStatus] = useState<RefreshStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const next = await fetchStatus({});
      setStatus(next);
    } catch {
      // Ignore transient RPC errors while plugin is reloading.
    }
  }, [fetchStatus]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const styles = useMemo(
    () => ({
      screen: { gap: 16, paddingBottom: 24 },
      fieldBlock: { gap: 6, paddingHorizontal: 14, paddingVertical: 10 },
      statusRow: {
        flexDirection: "row" as const,
        justifyContent: "space-between" as const,
        alignItems: "center" as const,
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 8,
      },
      label: { color: theme.colors.foreground, fontSize: 13, fontWeight: "500" as const },
      value: { color: theme.colors.foregroundMuted, fontSize: 13 },
      hint: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      input: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface0,
        fontSize: 13,
      },
      footer: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 10,
      },
      primary: {
        paddingHorizontal: 14,
        paddingVertical: 7,
        borderRadius: 8,
        backgroundColor: theme.colors.accent,
      },
      primaryText: {
        color: theme.colors.accentForeground,
        fontSize: 13,
        fontWeight: "600" as const,
      },
      error: { color: theme.colors.statusDanger, fontSize: 12 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
    }),
    [theme],
  );

  if (settings.status === "loading") {
    return <Text style={styles.muted}>Loading settings...</Text>;
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <View style={styles.screen}>
        <Text style={styles.error}>Failed to load settings: {settings.error}</Text>
        {settings.status === "invalid" ? (
          <SettingsCard>
            <SettingsAction
              label="Settings file is invalid"
              actionLabel="Reset"
              onPress={() => void settings.reset()}
            />
          </SettingsCard>
        ) : null}
      </View>
    );
  }

  const { values, revision } = settings;
  const activeIntervalText = activeIntervalDraft ?? String(values.activeIntervalMinutes);
  const idleIntervalText = idleIntervalDraft ?? String(values.idleIntervalMinutes);
  const paseoBinText = paseoBinDraft ?? values.paseoBin;

  const parseInterval = (raw: string, label: string): number | null => {
    const parsed = Number(raw.trim());
    if (
      !Number.isInteger(parsed) ||
      parsed < MIN_INTERVAL_MINUTES ||
      parsed > MAX_INTERVAL_MINUTES
    ) {
      setValidationError(
        `${label} must be a whole number between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES} minutes.`,
      );
      return null;
    }
    return parsed;
  };

  const saveFields = async () => {
    const parsedActive = parseInterval(activeIntervalText, "Active interval");
    if (parsedActive === null) return;
    const parsedIdle = parseInterval(idleIntervalText, "Idle interval");
    if (parsedIdle === null) return;

    setValidationError(null);
    const ok = await settings.save(
      {
        ...values,
        activeIntervalMinutes: parsedActive,
        idleIntervalMinutes: parsedIdle,
        paseoBin: paseoBinText.trim(),
      },
      revision,
    );
    if (ok) {
      setActiveIntervalDraft(null);
      setIdleIntervalDraft(null);
      setPaseoBinDraft(null);
      setSavedNotice(true);
      void loadStatus();
    }
  };

  const triggerManualRefresh = async () => {
    setRefreshing(true);
    setActionMessage(null);
    try {
      const result = await runRefreshNow({});
      setStatus(result.status);
      setActionMessage(
        result.refreshed
          ? "Antigravity usage refreshed."
          : `Skipped (${result.reason}).`,
      );
    } catch (error) {
      setActionMessage(
        error instanceof Error ? error.message : "Failed to refresh usage.",
      );
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <View style={styles.screen}>
      <SettingsSection title="Automatic Refresh">
        <SettingsCard>
          <SettingsSwitch
            label="Enable auto-refresh"
            hint="Refresh Antigravity quota frequently while active and periodically while idle."
            value={values.enabled}
            disabled={settings.saving}
            onValueChange={(enabled) => {
              setSavedNotice(false);
              void settings.save({ ...values, enabled }, revision).then((ok) => {
                if (ok) void loadStatus();
              });
            }}
          />
          <SettingsSwitch
            label="Initial refresh on startup"
            hint="Run one refresh after Paseo starts if Antigravity usage has not been fetched yet."
            value={values.refreshOnStartupIfNotFetched}
            disabled={settings.saving || !values.enabled}
            onValueChange={(refreshOnStartupIfNotFetched) => {
              setSavedNotice(false);
              void settings.save(
                { ...values, refreshOnStartupIfNotFetched },
                revision,
              );
            }}
          />
          <View style={styles.fieldBlock}>
            <Text style={styles.label}>Active interval (minutes)</Text>
            <Text style={styles.hint}>
              Refresh interval while Antigravity turns are running or awaiting a
              trailing refresh after the last turn (default: {DEFAULT_ACTIVE_INTERVAL_MINUTES}).
            </Text>
            <TextInput
              value={activeIntervalText}
              onChangeText={(text) => {
                setActiveIntervalDraft(text);
                setSavedNotice(false);
                setValidationError(null);
              }}
              keyboardType="number-pad"
              placeholder={String(DEFAULT_ACTIVE_INTERVAL_MINUTES)}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.input}
            />
          </View>
          <View style={styles.fieldBlock}>
            <Text style={styles.label}>Idle interval (minutes)</Text>
            <Text style={styles.hint}>
              Fallback refresh interval while idle so quota resets or external
              usage still appear (default: {DEFAULT_IDLE_INTERVAL_MINUTES}).
            </Text>
            <TextInput
              value={idleIntervalText}
              onChangeText={(text) => {
                setIdleIntervalDraft(text);
                setSavedNotice(false);
                setValidationError(null);
              }}
              keyboardType="number-pad"
              placeholder={String(DEFAULT_IDLE_INTERVAL_MINUTES)}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.input}
            />
          </View>
          <View style={styles.fieldBlock}>
            <Text style={styles.label}>Paseo CLI path (optional)</Text>
            <Text style={styles.hint}>
              Leave blank to auto-detect (~/.local/bin/paseo, Paseo.app, or PATH).
            </Text>
            <TextInput
              value={paseoBinText}
              onChangeText={(text) => {
                setPaseoBinDraft(text);
                setSavedNotice(false);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Auto-detect"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.input}
            />
          </View>
          {validationError || settings.saveError ? (
            <View style={styles.fieldBlock}>
              <Text style={styles.error}>
                {validationError ?? settings.saveError}
              </Text>
            </View>
          ) : null}
          <View style={styles.footer}>
            <Pressable
              accessibilityRole="button"
              disabled={settings.saving}
              onPress={() => void saveFields()}
              style={styles.primary}
            >
              <Text style={styles.primaryText}>
                {settings.saving ? "Saving..." : "Save"}
              </Text>
            </Pressable>
            {savedNotice ? <Text style={styles.muted}>Saved</Text> : null}
          </View>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Status">
        <SettingsCard>
          {status ? (
            <>
              <View style={styles.statusRow}>
                <Text style={styles.label}>State</Text>
                <Text style={styles.value}>{formatModeLabel(status)}</Text>
              </View>
              <View style={styles.statusRow}>
                <Text style={styles.label}>Next scheduled refresh</Text>
                <Text style={styles.value}>
                  {formatTimestamp(status.nextRefreshAt, "Not scheduled")}
                </Text>
              </View>
              <View style={styles.statusRow}>
                <Text style={styles.label}>Last success</Text>
                <Text style={styles.value}>
                  {formatTimestamp(status.lastSuccessAt)}
                </Text>
              </View>
              <View style={styles.statusRow}>
                <Text style={styles.label}>Last event</Text>
                <Text style={styles.value}>{formatLastEvent(status)}</Text>
              </View>
            </>
          ) : null}
          <SettingsAction
            label="Refresh Antigravity usage now"
            hint="Triggers `paseo usage inspect <id> --refresh` immediately."
            actionLabel={refreshing ? "Refreshing..." : "Refresh now"}
            disabled={refreshing}
            onPress={() => void triggerManualRefresh()}
          />
          {status?.lastError ? (
            <View style={styles.fieldBlock}>
              <Text style={styles.error}>Last error: {status.lastError}</Text>
            </View>
          ) : null}
          {actionMessage ? (
            <View style={styles.fieldBlock}>
              <Text style={styles.muted}>{actionMessage}</Text>
            </View>
          ) : null}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
