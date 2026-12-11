import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export type RefreshTrigger =
  | "startup"
  | "turn"
  | "active_timer"
  | "idle_timer"
  | "manual";

export type RefresherMode = "idle" | "active";

export interface RefresherSettings {
  enabled: boolean;
  activeIntervalMinutes: number;
  idleIntervalMinutes: number;
  refreshOnStartupIfNotFetched: boolean;
  paseoBin: string;
}

export interface RefreshStatus {
  mode: RefresherMode;
  activeTurnCount: number;
  dirty: boolean;
  inFlight: boolean;
  nextRefreshAt: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastTrigger: RefreshTrigger | null;
  lastReason: string | null;
  lastRefreshedCount: number;
  lastError: string | null;
}

export interface RefreshResult {
  refreshed: boolean;
  reason: string;
  status: RefreshStatus;
}

export interface UsageReportSummary {
  id: string;
  sourceId?: string;
  fetchedAt?: string;
  successfulAt?: string;
  report?: {
    status?: string;
  };
}

export type ExecFn = (
  command: string,
  args: string[],
  options: { timeout: number; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface RefresherDeps {
  exec: ExecFn;
  readSettings: () => Promise<RefresherSettings>;
  now?: () => number;
  exists?: (filePath: string) => boolean;
  homeDir?: string;
  scheduleTimer?: (fn: () => void, delayMs: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
  logger?: { info?: (msg: string) => void; warn?: (msg: string) => void };
}

const LIST_TIMEOUT_MS = 15_000;
const REFRESH_TIMEOUT_MS = 25_000;
const MAX_BUFFER = 2 * 1024 * 1024;
const MIN_RESCHEDULE_DELAY_MS = 1_000;

function expandHome(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/")) return path.join(home, value.slice(2));
  return value;
}

export function resolvePaseoBin(
  configured: string,
  exists: (filePath: string) => boolean = existsSync,
  home: string = homedir(),
): string {
  const trimmed = configured.trim();
  if (trimmed.length > 0) {
    return expandHome(trimmed, home);
  }
  const candidates = [
    path.join(home, ".local", "bin", "paseo"),
    "/Applications/Paseo.app/Contents/Resources/bin/paseo",
    "/opt/homebrew/bin/paseo",
    "/usr/local/bin/paseo",
  ];
  for (const candidate of candidates) {
    if (exists(candidate)) {
      return candidate;
    }
  }
  return "paseo";
}

function parseTimestampMs(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function latestAvailableReportMs(reports: readonly UsageReportSummary[]): number | null {
  let latest: number | null = null;
  for (const entry of reports) {
    if (entry.report?.status !== "available") continue;
    const ts = parseTimestampMs(entry.successfulAt) ?? parseTimestampMs(entry.fetchedAt);
    if (ts !== null && (latest === null || ts > latest)) {
      latest = ts;
    }
  }
  return latest;
}

function defaultScheduleTimer(fn: () => void, delayMs: number): TimerHandle {
  const handle = setTimeout(fn, delayMs);
  handle.unref?.();
  return handle;
}

function defaultClearTimer(handle: TimerHandle): void {
  clearTimeout(handle);
}

export class AntigravityUsageRefresher {
  private readonly exec: ExecFn;
  private readonly readSettings: () => Promise<RefresherSettings>;
  private readonly now: () => number;
  private readonly exists: (filePath: string) => boolean;
  private readonly homeDir: string;
  private readonly scheduleTimer: (fn: () => void, delayMs: number) => TimerHandle;
  private readonly clearTimer: (handle: TimerHandle) => void;
  private readonly logger: { info?: (msg: string) => void; warn?: (msg: string) => void };

  private mode: RefresherMode = "idle";
  private readonly activeAgents = new Set<string>();
  private dirty = false;
  private turnSeq = 0;

  private inFlight = false;
  private timer: TimerHandle | null = null;
  private nextRefreshAtMs: number | null = null;

  private lastAttemptAtMs: number | null = null;
  private lastSuccessAtMs: number | null = null;
  private lastTrigger: RefreshTrigger | null = null;
  private lastReason: string | null = null;
  private lastRefreshedCount = 0;
  private lastError: string | null = null;
  private disposed = false;

  constructor(deps: RefresherDeps) {
    this.exec = deps.exec;
    this.readSettings = deps.readSettings;
    this.now = deps.now ?? Date.now;
    this.exists = deps.exists ?? existsSync;
    this.homeDir = deps.homeDir ?? homedir();
    this.scheduleTimer = deps.scheduleTimer ?? defaultScheduleTimer;
    this.clearTimer = deps.clearTimer ?? defaultClearTimer;
    this.logger = deps.logger ?? {};
  }

  getStatus(): RefreshStatus {
    return {
      mode: this.mode,
      activeTurnCount: this.activeAgents.size,
      dirty: this.dirty,
      inFlight: this.inFlight,
      nextRefreshAt:
        this.nextRefreshAtMs === null ? null : new Date(this.nextRefreshAtMs).toISOString(),
      lastAttemptAt:
        this.lastAttemptAtMs === null ? null : new Date(this.lastAttemptAtMs).toISOString(),
      lastSuccessAt:
        this.lastSuccessAtMs === null ? null : new Date(this.lastSuccessAtMs).toISOString(),
      lastTrigger: this.lastTrigger,
      lastReason: this.lastReason,
      lastRefreshedCount: this.lastRefreshedCount,
      lastError: this.lastError,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.clearScheduledTimer();
    this.activeAgents.clear();
  }

  async onTurnStart(agentId: string): Promise<void> {
    if (this.disposed) return;
    this.activeAgents.add(agentId);
    this.dirty = true;
    this.turnSeq += 1;
    if (this.mode !== "active") {
      this.mode = "active";
      this.logger.info?.("paseo-agy-usage-refresh: mode -> active (turn started)");
      if (!this.inFlight) {
        await this.reschedule();
      }
    }
  }

  async onTurnEnd(agentId: string): Promise<RefreshResult> {
    if (this.disposed) {
      return { refreshed: false, reason: "disposed", status: this.getStatus() };
    }
    this.activeAgents.delete(agentId);
    this.dirty = true;
    this.turnSeq += 1;
    if (this.mode !== "active") {
      this.mode = "active";
    }
    return this.trigger("turn");
  }

  async onAgentClosed(agentId: string): Promise<void> {
    if (this.disposed) return;
    if (!this.activeAgents.delete(agentId)) return;
    if (this.activeAgents.size === 0 && !this.dirty && this.mode === "active") {
      this.mode = "idle";
      this.logger.info?.("paseo-agy-usage-refresh: mode -> idle (agent closed)");
    }
    if (!this.inFlight) {
      await this.reschedule();
    }
  }

  async onSettingsChanged(): Promise<void> {
    if (this.disposed || this.inFlight) return;
    await this.reschedule();
  }

  async reschedule(prefetchedSettings?: RefresherSettings): Promise<void> {
    this.clearScheduledTimer();
    if (this.disposed) return;

    let settings: RefresherSettings;
    try {
      settings = prefetchedSettings ?? (await this.readSettings());
    } catch {
      return;
    }
    if (this.disposed || !settings.enabled) return;

    const intervalMinutes =
      this.mode === "active" ? settings.activeIntervalMinutes : settings.idleIntervalMinutes;
    const intervalMs = Math.max(1, intervalMinutes) * 60_000;
    const currentMs = this.now();
    const baseMs = this.latestKnownRefreshMs() ?? currentMs;
    const targetAtMs = Math.max(currentMs + MIN_RESCHEDULE_DELAY_MS, baseMs + intervalMs);
    const delayMs = targetAtMs - currentMs;

    this.nextRefreshAtMs = targetAtMs;
    this.timer = this.scheduleTimer(() => {
      this.timer = null;
      this.nextRefreshAtMs = null;
      const triggerKind: RefreshTrigger =
        this.mode === "active" ? "active_timer" : "idle_timer";
      void this.trigger(triggerKind);
    }, delayMs);
  }

  async trigger(kind: RefreshTrigger): Promise<RefreshResult> {
    if (this.disposed) {
      return { refreshed: false, reason: "disposed", status: this.getStatus() };
    }
    if (this.inFlight) {
      return { refreshed: false, reason: "in_flight", status: this.getStatus() };
    }

    this.inFlight = true;
    this.clearScheduledTimer();
    const turnSeqAtStart = this.turnSeq;
    let settings: RefresherSettings | undefined;
    let outcome: { refreshed: boolean; reason: string } = {
      refreshed: false,
      reason: "error",
    };

    try {
      settings = await this.readSettings();
      if (kind !== "manual" && !settings.enabled) {
        this.lastTrigger = kind;
        this.lastReason = "disabled";
        outcome = { refreshed: false, reason: "disabled" };
      } else if (kind === "startup" && !settings.refreshOnStartupIfNotFetched) {
        this.lastTrigger = kind;
        this.lastReason = "startup_disabled";
        outcome = { refreshed: false, reason: "startup_disabled" };
      } else if (kind === "active_timer" && !this.dirty && this.activeAgents.size === 0) {
        this.mode = "idle";
        this.lastTrigger = kind;
        this.lastReason = "idle_transition";
        this.logger.info?.("paseo-agy-usage-refresh: mode -> idle (no pending turns)");
        outcome = { refreshed: false, reason: "idle_transition" };
      } else {
        const activeMs = Math.max(1, settings.activeIntervalMinutes) * 60_000;
        const idleMs = Math.max(1, settings.idleIntervalMinutes) * 60_000;
        const requiredIntervalMs =
          kind === "turn" || kind === "active_timer"
            ? activeMs
            : kind === "idle_timer"
              ? idleMs
              : 0;

        const currentMs = this.now();
        if (
          requiredIntervalMs > 0 &&
          this.lastAttemptAtMs !== null &&
          currentMs - this.lastAttemptAtMs < requiredIntervalMs
        ) {
          this.lastTrigger = kind;
          this.lastReason = "cooldown";
          outcome = { refreshed: false, reason: "cooldown" };
        } else {
          const paseoBin = resolvePaseoBin(settings.paseoBin, this.exists, this.homeDir);
          const listOut = await this.exec(paseoBin, ["usage", "ls", "--json"], {
            timeout: LIST_TIMEOUT_MS,
            maxBuffer: MAX_BUFFER,
          });
          const parsed = JSON.parse(listOut.stdout) as unknown;
          if (!Array.isArray(parsed)) {
            throw new Error("Unexpected output from `paseo usage ls --json`");
          }

          const agyReports = (parsed as UsageReportSummary[]).filter(
            (entry) => entry && entry.sourceId === "antigravity" && typeof entry.id === "string",
          );

          if (agyReports.length === 0) {
            this.lastTrigger = kind;
            this.lastReason = "no_antigravity_reports";
            outcome = { refreshed: false, reason: "no_antigravity_reports" };
          } else {
            const remoteLatestMs = latestAvailableReportMs(agyReports);
            if (
              remoteLatestMs !== null &&
              (this.lastSuccessAtMs === null || remoteLatestMs > this.lastSuccessAtMs)
            ) {
              this.lastSuccessAtMs = remoteLatestMs;
            }

            let targets: UsageReportSummary[] | null = null;
            if (kind === "startup") {
              targets = agyReports.filter((entry) => entry.report?.status === "not_fetched");
              if (targets.length === 0) {
                this.lastTrigger = kind;
                this.lastReason = "already_fetched";
                outcome = { refreshed: false, reason: "already_fetched" };
                targets = null;
              }
            } else if (requiredIntervalMs > 0) {
              const effectiveLastMs = Math.max(
                this.lastAttemptAtMs ?? Number.NEGATIVE_INFINITY,
                remoteLatestMs ?? Number.NEGATIVE_INFINITY,
              );
              if (
                Number.isFinite(effectiveLastMs) &&
                this.now() - effectiveLastMs < requiredIntervalMs
              ) {
                this.lastTrigger = kind;
                this.lastReason = "cooldown";
                outcome = { refreshed: false, reason: "cooldown" };
              } else {
                targets = agyReports;
              }
            } else {
              targets = agyReports;
            }

            if (targets !== null) {
              this.lastAttemptAtMs = this.now();
              this.lastTrigger = kind;

              let refreshedCount = 0;
              for (const report of targets) {
                if (this.disposed) break;
                await this.exec(paseoBin, ["usage", "inspect", report.id, "--refresh"], {
                  timeout: REFRESH_TIMEOUT_MS,
                  maxBuffer: MAX_BUFFER,
                });
                refreshedCount += 1;
              }

              this.lastSuccessAtMs = this.now();
              this.lastRefreshedCount = refreshedCount;
              this.lastError = null;
              this.lastReason = refreshedCount > 0 ? "refreshed" : "no_targets";

              this.dirty = this.turnSeq !== turnSeqAtStart;
              if (this.mode === "active" && !this.dirty && this.activeAgents.size === 0) {
                this.mode = "idle";
                this.logger.info?.(
                  `paseo-agy-usage-refresh: refreshed ${refreshedCount} Antigravity report(s) (trigger=${kind}, mode -> idle)`,
                );
              } else {
                this.logger.info?.(
                  `paseo-agy-usage-refresh: refreshed ${refreshedCount} Antigravity report(s) (trigger=${kind}, mode=${this.mode})`,
                );
              }

              outcome = { refreshed: refreshedCount > 0, reason: this.lastReason };
            }
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lastAttemptAtMs = this.now();
      this.lastTrigger = kind;
      this.lastReason = "error";
      this.lastError = message;
      this.dirty = this.turnSeq !== turnSeqAtStart;
      if (this.mode === "active" && !this.dirty && this.activeAgents.size === 0) {
        this.mode = "idle";
      }
      this.logger.warn?.(`paseo-agy-usage-refresh: refresh failed (${kind}): ${message}`);
      outcome = { refreshed: false, reason: "error" };
    } finally {
      this.inFlight = false;
      if (!this.disposed) {
        await this.reschedule(settings);
      }
    }

    return {
      refreshed: outcome.refreshed,
      reason: outcome.reason,
      status: this.getStatus(),
    };
  }

  private clearScheduledTimer(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.nextRefreshAtMs = null;
  }

  private latestKnownRefreshMs(): number | null {
    if (this.lastAttemptAtMs !== null && this.lastSuccessAtMs !== null) {
      return Math.max(this.lastAttemptAtMs, this.lastSuccessAtMs);
    }
    return this.lastAttemptAtMs ?? this.lastSuccessAtMs;
  }
}
