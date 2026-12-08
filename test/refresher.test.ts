import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AntigravityUsageRefresher,
  resolvePaseoBin,
  type ExecFn,
  type RefresherSettings,
} from "../server/refresher.ts";

const baseSettings: RefresherSettings = {
  enabled: true,
  cooldownMinutes: 15,
  refreshOnStartupIfNotFetched: true,
  paseoBin: "/usr/local/bin/paseo",
};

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
  it("refreshes only not_fetched Antigravity reports on startup", async () => {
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
      now: () => Date.parse("2026-12-08T01:10:00.000Z"),
    });

    const result = await refresher.trigger("startup");
    assert.equal(result.refreshed, true);
    assert.equal(result.reason, "refreshed");
    assert.deepEqual(calls, [
      ["usage", "ls", "--json"],
      ["usage", "inspect", "antigravity:a", "--refresh"],
    ]);
  });

  it("skips startup refresh when already fetched and seeds cooldown", async () => {
    const calls: string[][] = [];
    let currentTime = Date.parse("2026-12-08T01:10:00.000Z");
    const exec: ExecFn = async (_cmd, args) => {
      calls.push(args);
      return {
        stdout: JSON.stringify([
          {
            id: "antigravity:a",
            sourceId: "antigravity",
            successfulAt: "2026-12-08T01:05:00.000Z",
            report: { status: "available" },
          },
        ]),
        stderr: "",
      };
    };

    const refresher = new AntigravityUsageRefresher({
      exec,
      readSettings: async () => baseSettings,
      now: () => currentTime,
    });

    const startup = await refresher.trigger("startup");
    assert.equal(startup.refreshed, false);
    assert.equal(startup.reason, "already_fetched");

    // 5 minutes after remote successfulAt -> still within 15m cooldown.
    const turnEarly = await refresher.trigger("turn");
    assert.equal(turnEarly.refreshed, false);
    assert.equal(turnEarly.reason, "cooldown");

    // 20 minutes after remote successfulAt -> refreshes.
    currentTime = Date.parse("2026-12-08T01:25:00.000Z");
    const turnAfter = await refresher.trigger("turn");
    assert.equal(turnAfter.refreshed, true);
    assert.deepEqual(calls.at(-1), ["usage", "inspect", "antigravity:a", "--refresh"]);
  });

  it("respects cooldown after an error to avoid spamming agy", async () => {
    let currentTime = Date.parse("2026-12-08T02:00:00.000Z");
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
      now: () => currentTime,
    });

    const first = await refresher.trigger("turn");
    assert.equal(first.refreshed, false);
    assert.equal(first.reason, "error");
    assert.equal(attempts, 1);

    // 2 minutes later -> still blocked by cooldown.
    currentTime += 2 * 60_000;
    const second = await refresher.trigger("turn");
    assert.equal(second.refreshed, false);
    assert.equal(second.reason, "cooldown");
    assert.equal(attempts, 1);
  });

  it("allows manual trigger even when disabled or in cooldown", async () => {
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
      now: () => Date.parse("2026-12-08T02:01:00.000Z"),
    });

    const turnResult = await refresher.trigger("turn");
    assert.equal(turnResult.reason, "disabled");

    const manualResult = await refresher.trigger("manual");
    assert.equal(manualResult.refreshed, true);
    assert.deepEqual(calls.at(-1), ["usage", "inspect", "antigravity:a", "--refresh"]);
  });

  it("prevents overlapping concurrent refreshes", async () => {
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
      now: () => Date.parse("2026-12-08T02:00:00.000Z"),
    });

    const firstPromise = refresher.trigger("manual");
    const second = await refresher.trigger("manual");
    assert.equal(second.refreshed, false);
    assert.equal(second.reason, "in_flight");

    release();
    const first = await firstPromise;
    assert.equal(first.refreshed, true);
  });
});
