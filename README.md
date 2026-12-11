<p align="center">
  <img src="assets/icon.png" alt="Antigravity Usage Auto-Refresh" width="96" />
</p>

# Antigravity Usage Auto-Refresh

A lightweight [Paseo](https://paseo.sh) plugin that automatically triggers Paseo's built-in manual Antigravity (`agy`) usage refresh using an **active / idle** schedule.

## Why

Starting in Paseo 0.19.x, the built-in `antigravity-provider` marks its usage source as `refresh: "manual"` because each `agy -p /usage` call refreshes quota on Google's backend and Google publishes no safe polling interval.

Instead of polling aggressively all day or only refreshing on turns, this plugin separates **active** and **idle** states:

1. **Idle** (default **60 minutes**): periodically refreshes on a wide interval so 5-hour/weekly quota resets or usage from other devices still show up.
2. **Active** (default **5 minutes**): enters active mode when an Antigravity turn starts or finishes (`agent.turn.before` / `agent.turn.after` with `provider === "antigravity"`), refreshes at the shorter active interval while turns are occurring, and returns to **Idle** once a trailing refresh completes after the last turn.
3. **Startup** (optional): runs once shortly after Paseo starts if the Antigravity usage report is still `not_fetched`.

Under the hood it runs `paseo usage inspect <antigravity-report-id> --refresh`, updating Paseo's native Antigravity usage cache (visible in Paseo UI and `paseo usage ls --json`) without creating duplicate usage cards or refreshing other providers. External refreshes (such as manual UI clicks or other tools) are respected via Paseo's `successfulAt` timestamp.

## Install

```bash
paseo plugin install git:plaonn/paseo-agy-usage-refresh
```

Or from a local checkout:

```bash
paseo plugin install /path/to/paseo-agy-usage-refresh
```

## Settings

Open **Settings → Antigravity Usage Refresh** in Paseo to configure:

- **Enable auto-refresh** (default: on)
- **Initial refresh on startup** when status is `not_fetched` (default: on)
- **Active interval (minutes)** (default: `5`, range: `1–1440`)
- **Idle interval (minutes)** (default: `60`, range: `1–1440`)
- **Paseo CLI path** (optional override; auto-detected by default)
- **Status & Refresh now**: current state (`Active` / `Idle`), next scheduled refresh, last success, last event/skip reason, and manual refresh button

## Caution

Because `agy -p /usage` hits Google's backend directly and Google does not publish a safe polling interval, aggressive intervals are at your own risk. Keeping the active interval moderate and the idle interval wide minimizes unnecessary requests.
