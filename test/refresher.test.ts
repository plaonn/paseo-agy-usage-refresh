import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AntigravityUsageRefresher,
  resolvePaseoBin,
  type ExecFn,
  type RefresherSettings,
  type TimerHandle,
} from "../server/refresher.ts";

const baseSettings: RefresherSettings = {
  enabled: true,
  activeIntervalMinutes: 5,
  idleIntervalMinutes: 60,
  refreshOnStartupIfNotFetched: true,
  paseoBin: "/usr/local/bin/paseo",
};

interface FakeClock {
  now: () => number;
  advance: (ms: number) => void;
  setTime: (ms: number) => void;
  scheduleTimer: (fn: () => void, delayMs: number) => TimerHandle;
  clearTimer: (handle: TimerHandle) => void;
  pendingCount: () => number;
  fireNext: () => void;
  nextDelayMs: () => number | null;
}

function createFakeClock(initialIso: string): FakeClock {
  let currentMs = Date.parse(initialIso);
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; atMs: number; delayMs: number }>();

  return {
    now: () => currentMs,
    advance: (ms: number) => {
      currentMs += ms;
    },
    setTime: (ms: number) => {
      currentMs = ms;
    },
    scheduleTimer: (fn: () => void, delayMs: number) => {
      const id = nextId++;
      timers.set(id, { fn, atMs: currentMs + delayMs, delayMs });
      return id as unknown as TimerHandle;
    },
    clearTimer: (handle: TimerHandle) => {
      timers.delete(handle as unknown as number);
    },
    pendingCount: () => timers.size,
    nextDelayMs: () => {
      const first = [...timers.values()].sort((a, b) => a.atMs - b.atMs)[0];
      return first ? first.delayMs : null;
    },
    fireNext: () => {
      const entries = [...timers.entries()].sort((a, b) => a[1].atMs - b[1].atMs);
      const next = entries[0];
      if (!next) {
        throw new Error("No scheduled timer to fire");
      }
      const [id, entry] = next;
      timers.delete(id);
      currentMs = Math.max(currentMs, entry.atMs);
      entry.fn();
    },
  };
}

describe("resolvePaseoBin", () => {
  it("uses explicit configured path and expands ~/", () => {
    assert.equal(
      resolvePaseoBin("~/custom/paseo", () => false, "/Users/test"),
      "/Users/test/custom/paseo",
    );
  });

  it("falls back to first existing candidate", () => {
    const existing = new Set(["/Applications/Paseo.app/Contents/Resources/bin/paseo"]);
    assert.equal(
      resolvePaseoBin("", (p) => existing.has(p), "/Users/test"),
      "/Applications/Paseo.app/Contents/Resources/bin/paseo",
    );
  });

  it("falls back to PATH 'paseo' when no candidate exists", () => {
    assert.equal(resolvePaseoBin("", () => false, "/Users/test"), "paseo");
  });
});

describe("AntigravityUsageRefresher", () => {
  it("refreshes only not_fetched Antigravity reports on startup and schedules idle timer", async () => {
    const clock = createFakeClock("2026-12-08T01:10:00.000Z");
    const calls: string[][] = [];
    const exec: ExecFn = async (_cmd, args) => {
      calls.push(args);
      if (args[1] === "ls") {
        return {
          stdout: JSON.stringify([
            { id: "claude:1", sourceId: "claude", report: { status: "available" } },
            { id: "antigravity:a", sourceId: "antigravity", report: { status: "not_fetched" } },
            {
              id: "antigravity:b",
              sourceId: "antigravity",
              successfulAt: "2026-12-08T01:00:00.000Z",
              report: { status: "available" },
            },
          ]),
          stderr: "",
        };
      }
      return { stdout: "", stderr: "" };
    };

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => baseSettings,
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
    });

    const result = await refresher.trigger("startup");
    assert.equal(result.refreshed, true);
    assert.equal(result.reason, "refreshed");
    assert.equal(result.status.mode, "idle");
    assert.equal(result.status.nextRefreshAt, "2026-12-08T02:10:00.000Z");
    assert.deepEqual(calls, [
      ["usage", "ls", "--json"],
      ["usage", "inspect", "antigravity:a", "--refresh"],
    ]);
  });

  it("enters active mode on turn, waits out active interval, performs trailing refresh, then returns to idle", async () => {
    const clock = createFakeClock("2026-12-08T01:10:00.000Z");
    let remoteSuccessfulAt = "2026-12-08T01:08:00.000Z";
    const calls: string[][] = [];
    const exec: ExecFn = async (_cmd, args) => {
      calls.push(args);
      if (args[1] === "ls") {
        return {
          stdout: JSON.stringify([
            {
              id: "antigravity:a",
              sourceId: "antigravity",
              successfulAt: remoteSuccessfulAt,
              report: { status: "available" },
            },
          ]),
          stderr: "",
        };
      }
      remoteSuccessfulAt = new Date(clock.now()).toISOString();
      return { stdout: "", stderr: "" };
    };

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => baseSettings,
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
    });

    const startup = await refresher.trigger("startup");
    assert.equal(startup.reason, "already_fetched");
    assert.equal(startup.status.mode, "idle");
    // Idle timer scheduled 60m after remoteSuccessfulAt (01:08 -> 02:08).
    assert.equal(startup.status.nextRefreshAt, "2026-12-08T02:08:00.000Z");

    // Turn finishes 2 minutes after remoteSuccessfulAt -> within 5m active interval.
    await refresher.onTurnStart("agent-1");
    const turnEarly = await refresher.onTurnEnd("agent-1");
    assert.equal(turnEarly.refreshed, false);
    assert.equal(turnEarly.reason, "cooldown");
    assert.equal(turnEarly.status.mode, "active");
    assert.equal(turnEarly.status.dirty, true);
    // Scheduled for remaining 3 minutes (01:08 + 5m = 01:13).
    assert.equal(turnEarly.status.nextRefreshAt, "2026-12-08T01:13:00.000Z");

    // Fire the active_timer at 01:13 -> trailing refresh executes and transitions back to idle.
    clock.fireNext();
    await new Promise((r) => setImmediate(r));

    const afterTrailing = refresher.getStatus();
    assert.equal(afterTrailing.mode, "idle");
    assert.equal(afterTrailing.dirty, false);
    assert.equal(afterTrailing.lastTrigger, "active_timer");
    assert.equal(afterTrailing.lastReason, "refreshed");
    assert.equal(afterTrailing.nextRefreshAt, "2026-12-08T02:13:00.000Z");
    assert.deepEqual(calls.at(-1), ["usage", "inspect", "antigravity:a", "--refresh"]);
  });

  it("refreshes immediately on single turn when active interval already elapsed and returns to idle", async () => {
    const clock = createFakeClock("2026-12-08T01:20:00.000Z");
    const calls: string[][] = [];
    const exec: ExecFn = async (_cmd, args) => {
      calls.push(args);
      if (args[1] === "ls") {
        return {
          stdout: JSON.stringify([
            {
              id: "antigravity:a",
              sourceId: "antigravity",
              successfulAt: "2026-12-08T01:00:00.000Z",
              report: { status: "available" },
            },
          ]),
          stderr: "",
        };
      }
      return { stdout: "", stderr: "" };
    };

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => baseSettings,
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
    });

    await refresher.onTurnStart("agent-1");
    const result = await refresher.onTurnEnd("agent-1");
    assert.equal(result.refreshed, true);
    assert.equal(result.reason, "refreshed");
    assert.equal(result.status.mode, "idle");
    assert.equal(result.status.dirty, false);
    assert.equal(result.status.nextRefreshAt, "2026-12-08T02:20:00.000Z");
    assert.deepEqual(calls.at(-1), ["usage", "inspect", "antigravity:a", "--refresh"]);
  });

  it("stays active while a turn is still running and refreshes every active interval", async () => {
    const clock = createFakeClock("2026-12-08T01:00:00.000Z");
    let remoteSuccessfulAt = "2026-12-08T01:00:00.000Z";
    let inspectCount = 0;
    const exec: ExecFn = async (_cmd, args) => {
      if (args[1] === "ls") {
        return {
          stdout: JSON.stringify([
            {
              id: "antigravity:a",
              sourceId: "antigravity",
              successfulAt: remoteSuccessfulAt,
              report: { status: "available" },
            },
          ]),
          stderr: "",
        };
      }
      inspectCount += 1;
      remoteSuccessfulAt = new Date(clock.now()).toISOString();
      return { stdout: "", stderr: "" };
    };

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => baseSettings,
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
    });

    await refresher.trigger("startup");
    await refresher.onTurnStart("long-agent");
    assert.equal(refresher.getStatus().mode, "active");
    assert.equal(refresher.getStatus().activeTurnCount, 1);
    assert.equal(refresher.getStatus().nextRefreshAt, "2026-12-08T01:05:00.000Z");

    // 5 minutes pass while turn is still running -> refreshes and stays active.
    clock.fireNext();
    await new Promise((r) => setImmediate(r));
    assert.equal(inspectCount, 1);
    assert.equal(refresher.getStatus().mode, "active");
    assert.equal(refresher.getStatus().nextRefreshAt, "2026-12-08T01:10:00.000Z");

    // Agent closes without another turn -> returns to idle.
    await refresher.onAgentClosed("long-agent");
    assert.equal(refresher.getStatus().mode, "idle");
    assert.equal(refresher.getStatus().activeTurnCount, 0);
    assert.equal(refresher.getStatus().nextRefreshAt, "2026-12-08T02:05:00.000Z");
  });

  it("refreshes periodically in idle mode and respects external refreshes", async () => {
    const clock = createFakeClock("2026-12-08T01:00:00.000Z");
    let remoteSuccessfulAt = "2026-12-08T01:00:00.000Z";
    let inspectCount = 0;
    const exec: ExecFn = async (_cmd, args) => {
      if (args[1] === "ls") {
        return {
          stdout: JSON.stringify([
            {
              id: "antigravity:a",
              sourceId: "antigravity",
              successfulAt: remoteSuccessfulAt,
              report: { status: "available" },
            },
          ]),
          stderr: "",
        };
      }
      inspectCount += 1;
      remoteSuccessfulAt = new Date(clock.now()).toISOString();
      return { stdout: "", stderr: "" };
    };

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => baseSettings,
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
    });

    await refresher.trigger("startup");
    assert.equal(refresher.getStatus().nextRefreshAt, "2026-12-08T02:00:00.000Z");

    // External tool refreshes at 01:45 -> 02:00 idle timer sees cooldown and pushes to 02:45.
    remoteSuccessfulAt = "2026-12-08T01:45:00.000Z";
    clock.fireNext();
    await new Promise((r) => setImmediate(r));
    assert.equal(inspectCount, 0);
    assert.equal(refresher.getStatus().lastReason, "cooldown");
    assert.equal(refresher.getStatus().nextRefreshAt, "2026-12-08T02:45:00.000Z");

    // At 02:45 with no external refresh -> idle timer refreshes and schedules 03:45.
    clock.fireNext();
    await new Promise((r) => setImmediate(r));
    assert.equal(inspectCount, 1);
    assert.equal(refresher.getStatus().lastTrigger, "idle_timer");
    assert.equal(refresher.getStatus().lastReason, "refreshed");
    assert.equal(refresher.getStatus().mode, "idle");
    assert.equal(refresher.getStatus().nextRefreshAt, "2026-12-08T03:45:00.000Z");
  });

  it("respects cooldown after an error to avoid spamming agy", async () => {
    const clock = createFakeClock("2026-12-08T02:00:00.000Z");
    let attempts = 0;
    const exec: ExecFn = async (_cmd, args) => {
      if (args[1] === "ls") {
        return {
          stdout: JSON.stringify([
            { id: "antigravity:a", sourceId: "antigravity", report: { status: "not_fetched" } },
          ]),
          stderr: "",
        };
      }
      attempts += 1;
      throw new Error("timed out");
    };

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => baseSettings,
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
    });

    const first = await refresher.onTurnEnd("agent-1");
    assert.equal(first.refreshed, false);
    assert.equal(first.reason, "error");
    assert.equal(first.status.mode, "idle");
    assert.equal(attempts, 1);

    // 2 minutes later -> still blocked by active interval cooldown.
    clock.advance(2 * 60_000);
    const second = await refresher.onTurnEnd("agent-1");
    assert.equal(second.refreshed, false);
    assert.equal(second.reason, "cooldown");
    assert.equal(attempts, 1);
  });

  it("allows manual trigger even when disabled or in cooldown", async () => {
    const clock = createFakeClock("2026-12-08T02:01:00.000Z");
    const calls: string[][] = [];
    const exec: ExecFn = async (_cmd, args) => {
      calls.push(args);
      if (args[1] === "ls") {
        return {
          stdout: JSON.stringify([
            {
              id: "antigravity:a",
              sourceId: "antigravity",
              successfulAt: "2026-12-08T02:00:00.000Z",
              report: { status: "available" },
            },
          ]),
          stderr: "",
        };
      }
      return { stdout: "", stderr: "" };
    };

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => ({ ...baseSettings, enabled: false }),
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
    });

    const turnResult = await refresher.onTurnEnd("agent-1");
    assert.equal(turnResult.reason, "disabled");
    assert.equal(turnResult.status.nextRefreshAt, null);

    const manualResult = await refresher.trigger("manual");
    assert.equal(manualResult.refreshed, true);
    assert.equal(manualResult.status.inFlight, false);
    assert.equal(manualResult.status.nextRefreshAt, null);
    assert.deepEqual(calls.at(-1), ["usage", "inspect", "antigravity:a", "--refresh"]);
  });

  it("prevents overlapping concurrent refreshes", async () => {
    const clock = createFakeClock("2026-12-08T02:00:00.000Z");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const exec: ExecFn = async (_cmd, args) => {
      if (args[1] === "ls") {
        return {
          stdout: JSON.stringify([
            { id: "antigravity:a", sourceId: "antigravity", report: { status: "not_fetched" } },
          ]),
          stderr: "",
        };
      }
      await gate;
      return { stdout: "", stderr: "" };
    };

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => baseSettings,
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
    });

    const firstPromise = refresher.trigger("manual");
    const second = await refresher.trigger("manual");
    assert.equal(second.refreshed, false);
    assert.equal(second.reason, "in_flight");

    release();
    const first = await firstPromise;
    assert.equal(first.refreshed, true);
    assert.equal(first.status.inFlight, false);
  });

  it("reschedules immediately when settings change", async () => {
    const clock = createFakeClock("2026-12-08T01:00:00.000Z");
    let currentSettings: RefresherSettings = { ...baseSettings };
    const exec: ExecFn = async () => ({
      stdout: JSON.stringify([
        {
          id: "antigravity:a",
          sourceId: "antigravity",
          successfulAt: "2026-12-08T01:00:00.000Z",
          report: { status: "available" },
        },
      ]),
      stderr: "",
    });

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => currentSettings,
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
    });

    await refresher.trigger("startup");
    assert.equal(refresher.getStatus().nextRefreshAt, "2026-12-08T02:00:00.000Z");

    currentSettings = { ...baseSettings, idleIntervalMinutes: 30 };
    await refresher.onSettingsChanged();
    assert.equal(refresher.getStatus().nextRefreshAt, "2026-12-08T01:30:00.000Z");

    currentSettings = { ...baseSettings, enabled: false };
    await refresher.onSettingsChanged();
    assert.equal(refresher.getStatus().nextRefreshAt, null);
    assert.equal(clock.pendingCount(), 0);
  });
});
