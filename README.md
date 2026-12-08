<p align="center">
  <img src="assets/icon.png" alt="Antigravity Usage Auto-Refresh" width="96" />
</p>

# Antigravity Usage Auto-Refresh

A lightweight [Paseo](https://paseo.sh) plugin that automatically triggers Paseo's built-in manual Antigravity (`agy`) usage refresh after Antigravity turns, guarded by a configurable cooldown.

## Why

Starting in Paseo 0.19.x, the built-in `antigravity-provider` marks its usage source as `refresh: "manual"` because each `agy -p /usage` call refreshes quota on Google's backend and Google publishes no safe polling interval.

Instead of blind timer polling, this plugin refreshes Antigravity usage only when:

1. An Antigravity agent finishes a turn (`agent.turn.after` with `provider === "antigravity"`) and the cooldown window (default **15 minutes**) has elapsed since the last refresh (including manual UI refreshes).
2. Optionally, once shortly after Paseo starts if the Antigravity usage report is still `not_fetched`.

Under the hood it runs `paseo usage inspect <antigravity-report-id> --refresh`, updating Paseo's native Antigravity usage cache (visible in Paseo UI and `paseo usage ls --json`) without creating duplicate usage cards or refreshing other providers.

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
- **Minimum cooldown (minutes)** (default: `15`, range: `1–1440`)
- **Paseo CLI path** (optional override; auto-detected by default)
- **Refresh now** button and last refresh status

## Caution

Use a conservative cooldown (15+ minutes recommended). Because `agy -p /usage` hits Google's backend directly and Google does not publish a safe polling interval, aggressive refresh intervals are at your own risk.
