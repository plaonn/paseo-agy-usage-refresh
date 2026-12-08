import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export type RefreshTrigger = "startup" | "turn" | "manual";

export interface RefresherSettings {
  enabled: boolean;
  cooldownMinutes: number;
  refreshOnStartupIfNotFetched: boolean;
  paseoBin: string;
}

export interface RefreshStatus {
  inFlight: boolean;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastTrigger: RefreshTrigger | null;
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

export interface RefresherDeps {
  exec: ExecFn;
  readSettings: () => Promise<RefresherSettings>;
  now?: () => number;
  exists?: (filePath: string) => boolean;
  homeDir?: string;
  logger?: { info?: (msg: string) => void; warn?: (msg: string) => void };
}

const LIST_TIMEOUT_MS = 15_000;
const REFRESH_TIMEOUT_MS = 25_000;
const MAX_BUFFER = 2 * 1024 * 1024;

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

export class AntigravityUsageRefresher {
  private readonly exec: ExecFn;
  private readonly readSettings: () => Promise<RefresherSettings>;
  private readonly now: () => number;
  private readonly exists: (filePath: string) => boolean;
  private readonly homeDir: string;
  private readonly logger: { info?: (msg: string) => void; warn?: (msg: string) => void };

  private inFlight = false;
  private lastAttemptAtMs: number | null = null;
  private lastSuccessAtMs: number | null = null;
  private lastTrigger: RefreshTrigger | null = null;
  private lastRefreshedCount = 0;
  private lastError: string | null = null;
  private disposed = false;

  constructor(deps: RefresherDeps) {
    this.exec = deps.exec;
    this.readSettings = deps.readSettings;
    this.now = deps.now ?? Date.now;
    this.exists = deps.exists ?? existsSync;
    this.homeDir = deps.homeDir ?? homedir();
    this.logger = deps.logger ?? {};
  }

  getStatus(): RefreshStatus {
    return {
      inFlight: this.inFlight,
      lastAttemptAt:
        this.lastAttemptAtMs === null ? null : new Date(this.lastAttemptAtMs).toISOString(),
      lastSuccessAt:
        this.lastSuccessAtMs === null ? null : new Date(this.lastSuccessAtMs).toISOString(),
      lastTrigger: this.lastTrigger,
      lastRefreshedCount: this.lastRefreshedCount,
      lastError: this.lastError,
    };
  }

  dispose(): void {
    this.disposed = true;
  }

  async trigger(kind: RefreshTrigger): Promise<RefreshResult> {
    if (this.disposed) {
      return { refreshed: false, reason: "disposed", status: this.getStatus() };
    }
    if (this.inFlight) {
      return { refreshed: false, reason: "in_flight", status: this.getStatus() };
    }

    this.inFlight = true;
    try {
      const settings = await this.readSettings();
      if (kind !== "manual" && !settings.enabled) {
        return { refreshed: false, reason: "disabled", status: this.getStatus() };
      }
      if (kind === "startup" && !settings.refreshOnStartupIfNotFetched) {
        return { refreshed: false, reason: "startup_disabled", status: this.getStatus() };
      }

      const cooldownMs = Math.max(1, settings.cooldownMinutes) * 60_000;
      const currentMs = this.now();
      if (
        kind === "turn" &&
        this.lastAttemptAtMs !== null &&
        currentMs - this.lastAttemptAtMs < cooldownMs
      ) {
        return { refreshed: false, reason: "cooldown", status: this.getStatus() };
      }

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
        return { refreshed: false, reason: "no_antigravity_reports", status: this.getStatus() };
      }

      const remoteLatestMs = latestAvailableReportMs(agyReports);
      if (remoteLatestMs !== null && (this.lastSuccessAtMs === null || remoteLatestMs > this.lastSuccessAtMs)) {
        this.lastSuccessAtMs = remoteLatestMs;
      }

      let targets: UsageReportSummary[];
      if (kind === "startup") {
        targets = agyReports.filter((entry) => entry.report?.status === "not_fetched");
        if (targets.length === 0) {
          return { refreshed: false, reason: "already_fetched", status: this.getStatus() };
        }
      } else if (kind === "turn") {
        const effectiveLastMs = Math.max(
          this.lastAttemptAtMs ?? Number.NEGATIVE_INFINITY,
          remoteLatestMs ?? Number.NEGATIVE_INFINITY,
        );
        if (Number.isFinite(effectiveLastMs) && this.now() - effectiveLastMs < cooldownMs) {
          return { refreshed: false, reason: "cooldown", status: this.getStatus() };
        }
        targets = agyReports;
      } else {
        targets = agyReports;
      }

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
      this.logger.info?.(
        `paseo-agy-usage-refresh: refreshed ${refreshedCount} Antigravity report(s) (trigger=${kind})`,
      );
      return { refreshed: refreshedCount > 0, reason: "refreshed", status: this.getStatus() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lastAttemptAtMs = this.now();
      this.lastTrigger = kind;
      this.lastError = message;
      this.logger.warn?.(`paseo-agy-usage-refresh: refresh failed (${kind}): ${message}`);
      return { refreshed: false, reason: "error", status: this.getStatus() };
    } finally {
      this.inFlight = false;
    }
  }
}
