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
  MAX_COOLDOWN_MINUTES,
  MIN_COOLDOWN_MINUTES,
} from "../shared/settings";

function formatTimestamp(value: string | null): string {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(agyUsageRefreshSettings);
  const fetchStatus = useRpc(statusRpc);
  const runRefreshNow = useRpc(refreshNowRpc);

  const [cooldownDraft, setCooldownDraft] = useState<string | null>(null);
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
      label: { color: theme.colors.foreground, fontSize: 13, fontWeight: "500" as const },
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
  const cooldownText = cooldownDraft ?? String(values.cooldownMinutes);
  const paseoBinText = paseoBinDraft ?? values.paseoBin;

  const saveFields = async () => {
    const parsedMinutes = Number(cooldownText.trim());
    if (
      !Number.isInteger(parsedMinutes) ||
      parsedMinutes < MIN_COOLDOWN_MINUTES ||
      parsedMinutes > MAX_COOLDOWN_MINUTES
    ) {
      setValidationError(
        `Cooldown must be a whole number between ${MIN_COOLDOWN_MINUTES} and ${MAX_COOLDOWN_MINUTES} minutes.`,
      );
      return;
    }
    setValidationError(null);
    const ok = await settings.save(
      {
        ...values,
        cooldownMinutes: parsedMinutes,
        paseoBin: paseoBinText.trim(),
      },
      revision,
    );
    if (ok) {
      setCooldownDraft(null);
      setPaseoBinDraft(null);
      setSavedNotice(true);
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
            hint="Refresh Antigravity quota after an Antigravity agent turn completes."
            value={values.enabled}
            disabled={settings.saving}
            onValueChange={(enabled) => {
              setSavedNotice(false);
              void settings.save({ ...values, enabled }, revision);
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
            <Text style={styles.label}>Minimum cooldown (minutes)</Text>
            <Text style={styles.hint}>
              Paseo marks Antigravity usage as manual because Google publishes no
              safe polling interval. Keep a conservative cooldown (15+ minutes
              recommended).
            </Text>
            <TextInput
              value={cooldownText}
              onChangeText={(text) => {
                setCooldownDraft(text);
                setSavedNotice(false);
                setValidationError(null);
              }}
              keyboardType="number-pad"
              placeholder="15"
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
          <SettingsAction
            label="Refresh Antigravity usage now"
            hint={
              status
                ? `Last success: ${formatTimestamp(status.lastSuccessAt)}${status.lastTrigger ? ` (${status.lastTrigger})` : ""}`
                : "Triggers `paseo usage inspect <id> --refresh` immediately."
            }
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
